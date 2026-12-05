// 세션이 살아 있는지·어느 세션을 이을지·웹 주소 — core·serve·cli 가 같이 쓴다. Agent SDK 를 싣지 않는 가벼운 모듈이라
// 중계만 하는 serve 가 벤더 어댑터까지 불러오지 않는다 (ticket slcode-core-serve-split).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventLog, type SessionMeta, type SessionParent } from './eventLog.js';
import { connectSession, PKG } from './client.js';
import { corePaths, ensureDir } from './paths.js';
import { CoreError, ERR, type SessionInfo, type Vendor } from './protocol.js';
import type { CoreOptions } from './core.js';

export const isLoopback = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host);
/** 0.0.0.0 으로 열었으면 접속 가능한 주소로 바꾼다 — 첫 비내부 IPv4, 없으면 localhost. CLI 출력·--stdio hello·server.info 가 같은 값을 낸다 */
export function reachable(url: string): string {
  if (!url.includes('//0.0.0.0:')) return url;
  const ip = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? 'localhost';
  return url.replace('//0.0.0.0:', `//${ip}:`);
}

/** 소켓 파일이 살아 있는 프로세스 것인지 — 붙어 보면 안다 (cli close --force 도 쓴다) */
export function sockAlive(p: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!fs.existsSync(p)) return resolve(false);
    const s = net.createConnection(p);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

/** 꺼진 시각 — closedAt, 없으면(옛 세션) updatedAt. 다시 띄운 뒤 비정상 종료해 closedAt 이 옛 값이면 더 늦은 updatedAt 이 맞다 */
export const closedTime = (m: SessionMeta) => Math.max(m.closedAt ?? 0, m.updatedAt ?? m.createdAt);
/** 꺼진 세션의 마지막 종료 사유 (ticket slcode-flow-superlite-robustness) — events.jsonl 끝에서 거슬러 올라가 처음 만나는 session.exit 의 reason.
 *  그보다 뒤에 session.opened 가 있으면(다시 띄운 뒤 종료 기록 없이 죽었다) null, 끝 16KB 안에 둘 다 없어도 null.
 *  `slcode list --json` 의 exit — superlite 카드가 일부러 끝난 세션(closed by client·answered·decided)을 스스로 다시 띄우지 않으려고 본다 */
export function lastExit(dir: string): string | null {
  let text: string;
  try {
    const file = EventLog.eventsPath(dir), size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(Math.min(size, 16 * 1024));
    try { fs.readSync(fd, buf, 0, buf.length, size - buf.length); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return null; }
  for (const l of text.split('\n').reverse()) {
    if (!l.includes('"session.')) continue;
    try {
      const ev = JSON.parse(l).ev;
      if (ev?.kind === 'session.opened') return null;
      if (ev?.kind === 'session.exit') return typeof ev.reason === 'string' ? ev.reason : null;
    } catch { /* 잘린 첫 줄 */ }
  }
  return null;
}
/** 그 cwd 의 꺼진 세션 — 꺼진 순서(최근 먼저). 소켓이 살아 있는 세션은 뺀다 (continue·id 없는 resume). 슬러그가 같은 다른 폴더(/a-b·/a/b)는 cwd 로 거른다 */
export async function closedSessions(sessionsDir: string, cwd: string): Promise<SessionMeta[]> {
  const out: SessionMeta[] = [];
  // 서브에이전트(리더가 입력을 쥔 팀원, meta.team.inputControl)는 뺀다 — 리더와 함께 꺼지며 리더보다 늦게 꺼져 continue·목록 맨 위가 그 세션이었다.
  // 사용자가 직접 대화하는 팀원(worker·leader)·detached·fork 는 남긴다 (ticket session-exit-resume-new, 사용자 2026-12-05)
  for (const m of EventLog.list(sessionsDir, cwd)) if (m.cwd === cwd && !m.team?.inputControl && !(await sockAlive(new EventLog(sessionsDir, m).sockPath))) out.push(m);
  return out.sort((a, b) => closedTime(b) - closedTime(a));
}

export type FamilySession = { id: string; title: string | null; vendor: Vendor; parent: SessionParent | null; live: boolean; sock: string };
/** 세션과 그 자손 — 부모 다음에 자식이 오는 순서(형제는 만든 순서), 맨 앞이 그 세션. 없는 세션이면 빈 목록 (ticket slcode-web-session-url).
 *  up 이면 부모를 따라 맨 위까지 올라간 세션부터 (superlite 카드 — 주소가 없어 잘못 들어갈 일이 없고, 자식 카드에서 부모로 돌아가야 한다) */
export async function familySessions(sessionsDir: string, id: string, up = false): Promise<FamilySession[]> {
  const metas = EventLog.list(sessionsDir);
  const byId = new Map(metas.map((m) => [m.id, m]));
  let root = byId.get(id);
  if (up) for (const seen = new Set<string>(); root?.parent && byId.has(root.parent.id) && !seen.has(root.id); root = byId.get(root.parent.id)) seen.add(root.id);
  const kids = new Map<string, SessionMeta[]>();
  for (const m of metas) if (m.parent) kids.set(m.parent.id, [...(kids.get(m.parent.id) ?? []), m]);
  const tree: SessionMeta[] = [], seen = new Set<string>();
  const walk = (m: SessionMeta) => { if (seen.has(m.id)) return; seen.add(m.id); tree.push(m); for (const k of kids.get(m.id) ?? []) walk(k); };
  if (root) walk(root);
  return Promise.all(tree.map(async (m) => {
    const sock = new EventLog(sessionsDir, m).sockPath;
    return { id: m.id, title: m.title ?? null, vendor: m.vendor, parent: m.parent ?? null, live: await sockAlive(sock), sock };
  }));
}

/** dual chat 의 짝 (ticket slcode-dual-chat) — 짝 쪽(meta.parent kind 'pair')이면 그 메인, 메인 쪽이면 가장 늦게 만든 짝. 없으면 null */
export function pairOf(metas: SessionMeta[], id: string): string | null {
  const me = metas.find((m) => m.id === id);
  if (me?.parent?.kind === 'pair') return me.parent.id;
  return metas.filter((m) => m.parent?.kind === 'pair' && m.parent.id === id).sort((a, b) => b.createdAt - a.createdAt)[0]?.id ?? null;
}

/** 시작 화면으로 돌아가며 버릴 수 있는 세션인가 — 시작 화면에서 연 새 세션이고 첫 메시지 전. 아니면 사유 (ticket slcode-session-profile) */
export function undiscardable(sessionsDir: string, id: string): string | null {
  const log = EventLog.open(sessionsDir, id);
  if (!log) return `no session ${id}`;
  if (!log.meta.fromStart) return 'only a session opened from the start screen can go back to it';
  if (log.all.some((e) => e.ev.kind === 'turn.start')) return 'the session has a message — it is kept';
  return null;
}
/** 시작 화면으로 돌아가며 그 빈 세션을 닫고 지운다 — 떠 있으면 닫고 core 가 끝나기를(최대 15초) 기다린 뒤. 버릴 수 없으면 던진다 */
export async function discardSession(sessionsDir: string, id: string): Promise<void> {
  const why = undiscardable(sessionsDir, id);
  if (why) throw new CoreError(ERR.badRequest, why);
  const log = EventLog.open(sessionsDir, id)!;
  try {
    const c = await connectSession(log.sockPath);
    c.request('session.close', { id }).catch(() => {});
    let t: NodeJS.Timeout | undefined;
    await Promise.race([c.done, new Promise((r) => (t = setTimeout(r, 15000)))]);
    clearTimeout(t); c.close();
  } catch {} // 이미 꺼졌다
  EventLog.remove(sessionsDir, id);
}

/** core 의 준비 줄 — pid·version 은 3단계부터 (옛 core 엔 없다) */
export type CoreHello = { id: string; sock: string; session: SessionInfo; pid?: number; version?: string };

/** <pkg>/dist/coreMain.js(기본 이 설치)를 detached 로 띄우고 stdout 첫 줄(준비·실패)을 기다린다. 그 뒤 파이프를 놓아 core 가 이 프로세스와 따로 산다.
 *  serve 가 세션을 열 때, 내리는 core 가 새 core 를 띄울 때(pkg 는 core.retire 를 보낸 serve 의 설치 폴더) 같이 쓴다.
 *  setsid 라 serve 의 프로세스 그룹 밖이다 — 터미널 Ctrl-C·superlite 서비스 중지(그룹 SIGTERM)가 core 에 닿지 않는다 */
export function spawnCore(opts: CoreOptions & { dir: string }, pkg = PKG): Promise<CoreHello> {
  const P = corePaths(opts.dir);
  ensureDir(P.dir);
  const err = fs.openSync(P.coreLog, 'a');
  const child = spawn(process.execPath, [path.join(pkg, 'dist', 'coreMain.js'), JSON.stringify(opts)], { detached: true, stdio: ['ignore', 'pipe', err], windowsHide: true });
  fs.closeSync(err);
  return new Promise((resolve, reject) => {
    let buf = '', settled = false;
    const settle = (f: () => void) => { if (settled) return; settled = true; child.stdout!.destroy(); child.unref(); f(); };
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let m: Partial<CoreHello> & { error?: string; code?: string };
      try { m = JSON.parse(buf.slice(0, i)); } catch { m = { error: `bad core hello: ${buf.slice(0, i)}` }; }
      settle(() => (m.error ? reject(new CoreError(m.code ?? 'error', m.error)) : resolve(m as CoreHello)));
    });
    child.once('error', (e) => settle(() => reject(e)));
    // exit 가 아니라 close — stdout 이 다 읽힌 뒤라 core 가 낸 실패 사유({error})가 일반 문구에 묻히지 않는다
    child.once('close', (code) => settle(() => reject(new CoreError('core_exit', `core exited (${code}) before it was ready — see ${P.coreLog}`))));
  });
}
