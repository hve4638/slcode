// serve 교체 (ticket slcode-core-serve-split 2단계) — 실제 cli.ts 를 자식 프로세스로 띄우고 벤더는 가짜 codex 를 쓴다.
// 가짜 codex 의 턴은 명령 승인 요청에서 멈춘다 — 그동안 serve 를 바꿔도 턴이 이어지는지 본다. dist/ 가 빌드돼 있어야 한다 (core·serve 자식은 dist 에서 뜬다)
import { startupDefaults } from '../src/startupDefaults.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { connectSession, PKG, replacingMark } from '../src/client.ts';
import { sockAlive } from '../src/live.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';

const CLI = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = import.meta.resolve('tsx');
const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const ENV = (dir: string) => ({ ...process.env, SLCODE_DIR: dir, SLCODE_GRACE_SECS: '1', SLCODE_OWNER_GRACE_SECS: '1', SLCODE_CODEX_BIN: `${process.execPath} ${FAKE}`, SLCODE_SESSION_ID: undefined, SUPERLITE_SOCK: undefined });

/** 상한 없는 대기에 이름과 상한 — Actions 에서 이 파일이 가끔 멈추는데 어디서인지 남지 않았다 (ticket slcode-ci-swap-test-hang). 넘으면 기다린 자리와,
 *  띄운 cli 마다 종료 여부·stderr·core 로그 끝을 오류에 담는다 */
const runs: { dir: string; args: string[]; child: ChildProcess; stderr: () => string }[] = [];
async function within<T>(p: Promise<T>, what: string): Promise<T> {
  const err = new Error(`timed out waiting: ${what}`); // 부른 줄이 stack 에 남게 여기서 만든다
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const tail = (f: string) => { try { return fs.readFileSync(f, 'utf8').split('\n').slice(-25).join('\n'); } catch (e) { return String(e); } };
      for (const r of runs.slice(-4)) err.message += `\n--- cli ${r.args.join(' ')} pid ${r.child.pid} exit ${r.child.exitCode ?? r.child.signalCode}\nstderr: ${r.stderr().slice(-1500)}\ncore log: ${tail(corePaths(r.dir).coreLog)}`;
      reject(err);
    }, 90_000);
  });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer!); }
}

/** 이 패키지의 사본 (dist 복사, web·node_modules 는 링크) — dist/cli.js 의 mtime 을 올려 '새 빌드' 를 만들어도 병렬로 도는 다른 테스트 파일의 serve·core 에 닿지 않게.
 *  새 빌드를 본 serve 는 core 교체를 청한다 (3단계) */
function pkgCopy(): string {
  const d = tmp('slcode-pkg-');
  fs.cpSync(path.join(PKG, 'dist'), path.join(d, 'dist'), { recursive: true, preserveTimestamps: true });
  fs.copyFileSync(path.join(PKG, 'package.json'), path.join(d, 'package.json'));
  for (const n of ['web', 'node_modules']) fs.symlinkSync(path.join(PKG, n), path.join(d, n));
  return d;
}
/** 사본의 dist/cli.js mtime 을 올린다 — 이 뒤에 뜬 serve·core 의 BUILD 가 그 전 것보다 크다. 되돌리는 함수를 준다.
 *  되돌릴 때 st.mtime(Date)을 그대로 쓰면 초 단위 부동소수 변환으로 BUILD(ms 내림)가 1 어긋나는 일이 잦다 — 1ms 늦게 되돌아가면 다음 serve 가
 *  core 교체를 청한다. 그 ms 의 한가운데로 되돌려 같은 BUILD 를 지킨다 */
function bumpBuild(pkg: string): () => void {
  const cliJs = path.join(pkg, 'dist', 'cli.js'), st = fs.statSync(cliJs);
  fs.utimesSync(cliJs, st.atime, new Date(st.mtimeMs + 2000));
  return () => fs.utimesSync(cliJs, st.atime, (Math.floor(st.mtimeMs) + 0.5) / 1000);
}

/** cli 하나 — stdout 첫 줄을 기다린다. pkg 면 그 사본의 dist/cli.js 로 */
function cli(dir: string, args: string[], stdin: 'ignore' | 'pipe' = 'ignore', pkg?: string, env: NodeJS.ProcessEnv = {}): { child: ChildProcess; first: Promise<string>; exit: Promise<number | null>; stderr: () => string } {
  const child = spawn(process.execPath, pkg ? [path.join(pkg, 'dist', 'cli.js'), ...args] : ['--import', TSX, CLI, ...args], { env: { ...ENV(dir), ...env }, stdio: [stdin, 'pipe', 'pipe'] });
  child.stdout!.setEncoding('utf8');
  let err = ''; child.stderr!.setEncoding('utf8'); child.stderr!.on('data', (d: string) => (err += d));
  const first = new Promise<string>((resolve) => { let buf = ''; child.stdout!.on('data', (d: string) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) resolve(buf.slice(0, i)); }); });
  const exit = new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  runs.push({ dir, args, child, stderr: () => err });
  return { child, first, exit, stderr: () => err };
}
const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;

/** 웹 화면 연결 하나 — 요청·이벤트·닫힘. id 면 그 가족 세션(팀원)의 화면 */
async function screen(url: string, id?: string) {
  const u = new URL(url); u.protocol = 'ws:'; u.pathname = '/ws'; u.search = id ? `?id=${id}` : '';
  const ws = new WebSocket(u.toString());
  let n = 0;
  const pend = new Map<number, (m: any) => void>(), events: any[] = [];
  const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id !== undefined && pend.has(m.id)) { pend.get(m.id)!(m); pend.delete(m.id); } else events.push(m); };
  await within(new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }), `화면 열기 ${url}`);
  const call = (method: string, params?: unknown) => within(new Promise<any>((r) => { const id = ++n; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); }), `요청 ${method}`);
  await call('core.auth', {});
  const until = async (pred: (m: any) => boolean, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = events.find(pred); if (m) return m; await sleep(30); } throw new Error('event timeout'); };
  return { call, events, closed, until, close: () => ws.close() };
}

test('웹: 턴이 승인 대기 중일 때 serve 를 바꿔도 같은 포트로 다시 붙어 턴이 이어진다; update.run 은 dist/cli.js 가 바뀌면 restart-required', async (t) => {
  const dir = tmp('slcode-swap-'), pkg = pkgCopy();
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex'], 'ignore', pkg);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first');
  const a = await screen(url);
  const si = (await a.call('serve.info')).result;
  assert.notEqual(si.pid, e.child.pid, 'serve 는 진입 프로세스의 자식');
  const id = (await a.call('server.info')).result.session;
  const lastSeq = (await a.call('session.attach', { id, since: 0 })).result.history.at(-1)?.seq ?? 0;
  await a.call('session.send', { id, text: 'hello' });
  const req = (await a.until((m) => m.params?.ev?.kind === 'approval.requested')).params.ev.requestId;

  assert.deepEqual((await a.call('update.run')).result, { status: 'latest' });
  const restore = bumpBuild(pkg);
  try {
    const u = (await a.call('update.run')).result;
    assert.equal(u.status, 'restart-required');
    assert.equal((await a.call('serve.info')).result.update.status, 'restart-required', '다시 연 화면도 안다');
  } finally { restore(); }

  assert.deepEqual((await a.call('serve.restart')).result, { ok: true });
  assert.equal(await within(a.closed, 'a.closed'), 1012, '옛 serve 가 화면 연결을 끊는다');
  const b = await screen(url);
  const si2 = (await b.call('serve.info')).result;
  assert.notEqual(si2.pid, si.pid, '새 serve');
  assert.equal(si2.update, null);
  const att = (await b.call('session.attach', { id, since: lastSeq })).result;
  assert.deepEqual(att.pending.map((p: any) => p.requestId), [req], '대기 중인 승인이 그대로');
  assert.ok(att.history.some((x: any) => x.ev.kind === 'turn.start'), '끊긴 동안의 기록');
  await b.call('session.approve', { id, requestId: req, decision: 'allow' });
  assert.ok((await b.until((m) => m.params?.ev?.kind === 'turn.end')).params.ev.ok, '턴이 끝까지 간다');
  b.close();
  const gone = async (pid: number) => { for (let i = 0; i < 30; i++) { if (!fs.existsSync(`/proc/${pid}`)) return true; await sleep(100); } return fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); };
  assert.equal(await gone(si.pid), true, '옛 serve 는 끝났다');
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
  assert.ok(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.closedAt, 'Ctrl-C 는 세션을 닫는다');
});

test('웹: 교체 중이 아닐 때 serve 가 죽으면 한 번 다시 띄우고, 다시 띄운 것도 곧 죽으면 세션을 닫는다', async (t) => {
  const dir = tmp('slcode-swap-');
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex']);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first');
  const pidOf = async () => { for (let i = 0; i < 50; i++) { try { const s = await screen(url); const r = await s.call('serve.info'); s.close(); return r.result.pid as number; } catch { await sleep(100); } } throw new Error('no serve'); };
  const p1 = await pidOf();
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const c = await connectSession(EventLog.open(corePaths(dir).sessionsDir, m.id)!.sockPath);
  process.kill(p1, 'SIGKILL');
  await sleep(300);
  const p2 = await pidOf();
  assert.notEqual(p2, p1, '새 serve');
  assert.ok(alive(e.child), '세션은 산다');
  process.kill(p2, 'SIGKILL');
  assert.equal(await within(e.exit, 'e.exit'), 0, '두 번째면 진입 프로세스가 세션을 닫고 끝난다');
  await within(c.done, 'c.done');
});

test('카드: resume --stdio --takeover 는 떠 있는 세션의 소유권을 빼앗는다 — 옛 serve 가 SIGTERM 으로 끝나도 세션은 산다; 새 serve 가 SIGTERM 이면 owner gone 유예 없이 바로 닫는다', async (t) => {
  const dir = tmp('slcode-swap-');
  const a = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex', '--stdio', '--no-web'], 'pipe');
  t.after(() => { for (const x of [a, b]) if (x && alive(x.child)) x.child.kill('SIGKILL'); });
  const hello = JSON.parse(await within(a.first, 'a.first'));
  let b: ReturnType<typeof cli> | null = null;
  b = cli(dir, ['resume', hello.id, '--stdio', '--no-web', '--takeover'], 'pipe');
  assert.equal(JSON.parse(await within(b.first, 'b.first')).id, hello.id);
  const c = await connectSession(hello.sock);
  assert.equal((await c.request('server.info')).owner, b.child.pid, '새 serve 가 소유자');
  a.child.kill('SIGTERM');
  await within(a.exit, 'a.exit');
  await sleep(300);
  assert.ok(await sockAlive(hello.sock), '빼앗긴 serve 가 끝나도 세션은 산다');
  b.child.kill('SIGTERM');
  await within(b.exit, 'b.exit');
  await within(c.done, 'c.done');
  assert.ok(!(await sockAlive(hello.sock)), '소유자가 끝나면 세션도 닫힌다');
  const closing = fs.readFileSync(corePaths(dir).coreLog, 'utf8').split('\n').filter((l) => l.includes(`${hello.id}] closing: `)).map((l) => l.replace(/.*closing: /, ''));
  assert.equal(closing[0], 'closed by client', 'core 는 owner gone 유예를 기다리지 않고 session.close 로 닫힌다');
  assert.match(b.stderr(), /closing: signal/, '새 serve 는 시그널로 닫는다');
});

// ---- core 교체 (3단계) — 새 코드의 serve 가 core.retire 를 청하고, core 는 idle 에서 새 core 로 바뀐다. 화면 연결은 끊기지 않는다
const corePid = async (s: Awaited<ReturnType<typeof screen>>) => (await s.call('core.auth', {})).result.pid as number;
async function waitFor<T>(f: () => Promise<T | null | false>, ms = 15000): Promise<T> {
  const t0 = Date.now();
  for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout'); await sleep(100); }
}

test('웹: 새 serve 가 core 교체를 청하면 진행 중인 턴이 끝난 뒤 새 core 로 바뀐다 — 화면 연결은 그대로, seq 가 이어지고 초안이 넘어간다', async (t) => {
  const dir = tmp('slcode-swap-'), pkg = pkgCopy();
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex'], 'ignore', pkg);
  let restore = () => {};
  t.after(() => { restore(); if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first');
  const a = await screen(url);
  const id = (await a.call('server.info')).result.session;
  await a.call('session.attach', { id, since: 0 });
  await a.call('session.setDraft', { id, text: '쓰던 글' });
  await a.call('session.send', { id, text: 'hello' });
  const req = (await a.until((m) => m.params?.ev?.kind === 'approval.requested')).params.ev.requestId;
  const oldCore = await corePid(a);

  restore = bumpBuild(pkg);
  assert.deepEqual((await a.call('serve.restart')).result, { ok: true });
  await within(a.closed, 'a.closed');
  const b = await screen(url);
  const att = (await b.call('session.attach', { id, since: 0 })).result;
  assert.deepEqual(att.pending.map((p: any) => p.requestId), [req]);
  await sleep(500);
  assert.equal(await corePid(b), oldCore, '승인 대기 중에는 바꾸지 않는다');

  let closed = false;
  void b.closed.then(() => (closed = true));
  await b.call('session.approve', { id, requestId: req, decision: 'allow' });
  await b.until((m) => m.params?.ev?.kind === 'turn.end');
  const newCore = await waitFor(async () => { const p = await corePid(b); return p !== oldCore && p; });
  restore(); restore = () => {};
  assert.equal(closed, false, '화면 연결은 끊기지 않는다');
  // 화면은 새 core 에 다시 붙은 뒤 core.replaced 를 받아 옛 core 에서 받은 목록을 새로 받는다 (ticket slcode-update-command-menu-stale)
  const replaced = await b.until((m) => m.event === 'core.replaced');
  assert.equal(replaced.params.pid, newCore);
  assert.ok(b.events.findIndex((m) => m.event === 'session.changed' && m.params.id === id) < b.events.indexOf(replaced), '다시 붙은(session.changed) 뒤에 온다');
  // 옛 core 는 core.replaced 를 알린 뒤 연결을 닫고 내려간다 — 부하에서는 그 사이에 이 줄에 닿았다 (ticket slcode-tests-flaky-under-load)
  const gone = () => { try { return fs.readFileSync(`/proc/${oldCore}/stat`, 'utf8').split(' ')[2] === 'Z'; } catch { return true; } };
  assert.ok(await waitFor(async () => gone()).catch(() => false), '옛 core 는 끝났다');
  // 소유자는 core.replaced 를 받은 뒤 새 core 에 다시 붙어 core.own 을 보낸다 — 새 core 가 보인 직후엔 아직일 수 있다
  const owner = await waitFor(async () => { const o = (await b.call('server.info')).result.owner; return o === e.child.pid && o; }, 5000).catch(() => null);
  assert.equal(owner, e.child.pid, '진입 프로세스가 새 core 의 소유자로 다시 붙었다');

  // 같은 화면 연결로 다음 턴 — seq 가 이어지고, 옛 core 의 종료 줄은 없다
  const before = b.events.filter((m) => m.event === 'session.event').map((m) => m.params.seq);
  await b.call('session.send', { id, text: 'again' });
  const req2 = (await b.until((m) => m.params?.ev?.kind === 'approval.requested' && m.params.ev.requestId !== req)).params.ev.requestId;
  await b.call('session.approve', { id, requestId: req2, decision: 'allow' });
  await b.until((m) => m.params?.ev?.kind === 'turn.end' && m.params.seq > Math.max(...before));
  const seqs = b.events.filter((m) => m.event === 'session.event').map((m) => m.params.seq);
  assert.deepEqual(seqs, [...new Set(seqs)].sort((x, y) => x - y), 'seq 는 겹치지 않고 오름차순');
  const log = EventLog.open(corePaths(dir).sessionsDir, id)!;
  assert.ok(!log.all.some((x) => x.ev.kind === 'session.exit'), '교체는 세션 종료로 남지 않는다');
  assert.ok(!log.meta.closedAt);

  const c = await screen(url);
  assert.equal((await c.call('session.attach', { id, limit: 50 })).result.draft, '쓰던 글', '초안이 새 core 로 넘어갔다');
  c.close(); b.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
  assert.ok(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.closedAt, 'Ctrl-C 는 새 core 의 세션을 닫는다');
  assert.ok(newCore);
});

test('카드: --takeover 로 붙은 새 serve 가 core 교체를 청하고, stdio 중계는 새 core 로 이어진다; 깨진 빌드·따라오지 못하는 소유자는 거절', async (t) => {
  const dir = tmp('slcode-swap-'), pkg = pkgCopy();
  const a = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex', '--stdio', '--no-web'], 'pipe', pkg);
  let b: ReturnType<typeof cli> | null = null;
  let restore = () => {};
  t.after(() => { restore(); for (const x of [a, b]) if (x && alive(x.child)) x.child.kill('SIGKILL'); });
  const hello = JSON.parse(await within(a.first, 'a.first'));
  const c = await connectSession(hello.sock);
  const oldCore = (await c.request('core.auth', {})).pid;
  await assert.rejects(c.request('core.retire', { pkg: '/nonexistent' }), /new build does not run/, '깨진 빌드는 교체하지 않는다');

  // 따라오지 못하는 소유자(follows 없음 — 2단계 진입 프로세스 꼴)가 쥐고 있으면 거절
  await c.request('core.own', { pid: process.pid, takeover: true });
  await assert.rejects(c.request('core.retire', { pkg: PKG }), /cannot follow/);
  assert.equal((await c.request('core.auth', {})).pid, oldCore);

  restore = bumpBuild(pkg);
  b = cli(dir, ['resume', hello.id, '--stdio', '--no-web', '--takeover'], 'pipe', pkg);
  await within(b.first, 'b.first');
  const lines: any[] = [];
  let buf = '';
  b.child.stdout!.on('data', (d: string) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const ask = (id: number, method: string, params: unknown) => { b!.child.stdin!.write(JSON.stringify({ id, method, params }) + '\n'); return waitFor(async () => lines.find((m) => m.id === id)); };
  await ask(1, 'session.attach', { id: hello.id, since: 0 });
  const p2 = await waitFor(async () => { try { const x = await connectSession(hello.sock); const p = (await x.request('core.auth', {})).pid; x.close(); return p !== oldCore && p; } catch { return false; } });
  restore(); restore = () => {};
  assert.ok(p2);
  // 새 serve 도 core.replaced 뒤에 다시 붙어 core.own 을 보낸다 — 붙을 때까지 묻는다 (요청 id 는 100 부터)
  let n = 100;
  const owner = await waitFor(async () => { const o = (await ask(++n, 'server.info', {})).result.owner; return o === b!.child.pid && o; }, 5000).catch(() => null);
  assert.equal(owner, b.child.pid, '새 serve 가 새 core 의 소유자로 다시 붙었다');
  await ask(3, 'session.send', { id: hello.id, text: 'after' });
  await waitFor(async () => lines.find((m) => m.params?.ev?.kind === 'approval.requested'));
  c.close();
  b.child.kill('SIGTERM');
  await within(b.exit, 'b.exit');
  await waitFor(async () => !(await sockAlive(hello.sock)));
});

// ---- 판이 섞인 팀 (ticket slcode-team-agent C 단계) — serve 는 교체를 리더 core 에만 청하고, 새 리더 core 가 옛 빌드의 팀원 core 를 이 판으로 바꾼다
test('팀: 새 빌드로 serve 를 바꾸면 리더 core 에 이어 팀원 core 도 바뀐다 — 승인 대기 중인 팀원은 그 턴이 끝난 뒤, 새 리더 core 가 다시 소유하고 팀원 화면은 이어진다', async (t) => {
  const dir = tmp('slcode-swap-'), pkg = pkgCopy(), work = tmp('slcode-work-');
  const MAIL = { FAKE_CODEX_MAIL_DONE: '1' }; // 팀원의 답(메시지 턴)이 리더를 승인 대기로 세우지 않게
  const e = cli(dir, ['new', work, '--vendor', 'codex'], 'ignore', pkg, MAIL);
  let restore = () => {};
  const kids: string[] = [];
  t.after(async () => { restore(); for (const id of kids) await within(cli(dir, ['close', id], 'ignore', pkg).exit, 'close'); if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first');
  const a = await screen(url);
  const lid = (await a.call('server.info')).result.session;
  const team = async (args: string[]) => {
    const x = cli(dir, ['team', 'new', '--cwd', work, ...args], 'ignore', pkg, { ...MAIL, SLCODE_SESSION_ID: lid });
    assert.equal(await within(x.exit, 'x.exit'), 0, x.stderr());
    const id = (await within(x.first, 'x.first')).trim(); kids.push(id); return id;
  };
  const sockOf = (id: string) => EventLog.open(corePaths(dir).sessionsDir, id)!.sockPath;
  /** 그 세션 core 의 pid·소유자·빌드 — 교체 중이라 연결이 끊기면 null */
  const info = async (id: string) => { try { const c = await connectSession(sockOf(id)); try { return { pid: (await c.request('core.auth', {})).pid as number, ...(await c.request('server.info')) }; } finally { c.close(); } } catch { return null; } };
  const sub = await team(['-s', '-o', '{"endWithAnswer":false}', '--', 'no-call']);
  const mate = await team(['-t', '--', 'touch it']); // 가짜 codex 의 보통 턴은 명령 승인에서 멈춘다
  const req = await waitFor(async () => (await a.call('session.children', { id: lid })).result.children.find((k: any) => k.id === mate && k.pending.length)?.pending[0].requestId);
  const old = { lead: (await info(lid))!.pid, sub: (await info(sub))!.pid, mate: (await info(mate))!.pid };

  restore = bumpBuild(pkg);
  await a.call('serve.restart');
  await within(a.closed, 'a.closed');
  const b = await screen(url);
  const k = await screen(url, sub);
  await k.call('session.attach', { id: sub, since: 0 });
  let kClosed = false;
  void k.closed.then(() => (kClosed = true));
  const lead2 = await waitFor(async () => { const p = (await info(lid))?.pid; return !!p && p !== old.lead && p; });
  await waitFor(async () => { const p = (await info(sub))?.pid; return !!p && p !== old.sub && p; });
  await k.until((m) => m.event === 'core.replaced');
  assert.equal(kClosed, false, '팀원 화면은 끊기지 않는다');
  await sleep(1000);
  assert.equal((await info(mate))?.pid, old.mate, '승인 대기 중인 팀원은 바꾸지 않는다');
  const pend = (await b.call('session.children', { id: lid })).result.children.find((x: any) => x.id === mate).pending;
  assert.deepEqual(pend.map((p: any) => p.requestId), [req], '새 리더 core 도 팀원의 승인 대기를 본다');
  await b.call('session.childApprove', { id: lid, child: mate, requestId: req, decision: 'allow' });
  await waitFor(async () => { const p = (await info(mate))?.pid; return !!p && p !== old.mate && p; });
  const build = (await b.call('server.info')).result.build;
  for (const id of [sub, mate]) {
    const owner = await waitFor(async () => { const o = (await info(id))?.owner; return o === lead2 && o; }, 5000).catch(() => null);
    assert.equal(owner, lead2, `새 리더 core 가 ${id} 를 다시 소유한다`);
    assert.equal((await info(id))?.build, build, '팀원도 리더와 같은 빌드');
  }
  const again = cli(dir, ['prompt', sub, '--wait', '--', 'no-call'], 'ignore', pkg, { ...MAIL, SLCODE_SESSION_ID: lid });
  assert.equal(await within(again.exit, 'again.exit'), 0, again.stderr());
  assert.equal((await within(again.first, 'again.first')).trim(), 'done', '바뀐 뒤에도 리더가 팀원에게 시키고 답을 받는다');
  restore(); restore = () => {};
  k.close(); b.close();
});

// ---- 벤더 전환 (ticket slcode-vendor-model-picker) — 턴 사이에 core 교체와 같은 길로 같은 세션 id 의 core 를 새 벤더로
test('벤더 전환: 첫 메시지 전 claude → codex 는 같은 세션 id 로 core 를 바꾼다 — 화면 연결·초안은 그대로, effort 는 비우고, 진행 중엔 거절', async (t) => {
  const dir = tmp('slcode-vendor-');
  const e = cli(dir, ['new', tmp('slcode-work-'), '--effort', 'high']);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first');
  const a = await screen(url);
  const id = (await a.call('server.info')).result.session;
  assert.equal((await a.call('session.attach', { id, since: 0 })).result.info.vendor, 'claude');
  await a.call('session.setDraft', { id, text: '쓰던 글' });
  const oldCore = await corePid(a);
  assert.deepEqual((await a.call('session.setVendor', { id, vendor: 'claude' })).result, { ok: true }, '같은 벤더는 아무것도 하지 않는다');
  assert.equal(await corePid(a), oldCore);
  await a.call('session.setVendor', { id, vendor: 'bogus' }).then((r) => assert.match(r.error.message, /claude\|codex/));

  const claudeModels = (await a.call('session.models', { id })).result.models;
  let closed = false;
  void a.closed.then(() => (closed = true));
  assert.deepEqual((await a.call('session.setVendor', { id, vendor: 'codex' })).result, { ok: true });
  // 응답 뒤 바로 보낸 요청은 내려가는 core 가 retiring 으로 돌려보내고 중계가 새 core 에 다시 보낸다
  const models = (await a.call('session.models', { id })).result;
  assert.deepEqual(models.models.map((m: any) => [m.value, m.efforts]), [['fake-model', ['low', 'high']]], '새 벤더(가짜 codex)의 모델 목록');
  // 벤더별 마지막 목록 — 벤더 토글이 새 벤더가 뜨기 전에 그린다 (ticket slcode-model-switch-wait)
  assert.deepEqual(models.cached?.claude, claudeModels.length ? claudeModels : undefined, '앞 벤더(claude)의 마지막 목록이 함께 온다');
  assert.equal(models.cached?.codex, undefined, '지금 벤더의 것은 싣지 않는다');
  const newCore = await corePid(a);
  assert.notEqual(newCore, oldCore);
  assert.equal(closed, false, '화면 연결은 끊기지 않는다');
  const changed = await a.until((m) => m.event === 'session.changed' && m.params.vendor === 'codex');
  assert.equal(changed.params.id, id, '세션 id 는 그대로');
  const meta = EventLog.open(corePaths(dir).sessionsDir, id)!.meta;
  assert.equal(meta.vendor, 'codex');
  assert.equal(meta.effort, undefined, '옛 벤더의 effort 는 비운다');
  assert.equal(meta.vendorSessionId, null, '첫 턴 전의 codex thread 는 남기지 않는다 (ticket slcode-resume-empty-claude)');
  // 옛 벤더가 내려가기를 기다리지 않고 새 core 를 띄운다 — 내려가는 사이의 옛 기록이 새 core 의 기록과 섞이지 않는다
  const seqs = EventLog.open(corePaths(dir).sessionsDir, id)!.all.map((x) => x.seq);
  assert.ok(seqs.every((q, i) => i === 0 || q > seqs[i - 1]), `기록 seq 가 늘기만 한다: ${seqs.join(',')}`);
  assert.equal((await a.call('session.attach', { id, limit: 50 })).result.draft, '쓰던 글', '초안이 새 core 로 넘어갔다');
  // 소유자(진입 프로세스의 serve)가 새 core 에 다시 붙었다
  await waitFor(async () => (await a.call('server.info')).result.owner === e.child.pid, 5000);

  await a.call('session.send', { id, text: 'hello' });
  const r = await a.call('session.setVendor', { id, vendor: 'claude' });
  assert.match(r.error?.message ?? '', /진행 중인 작업/);
  assert.equal(await corePid(a), newCore);
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('시작 프로필 전환: 첫 메시지 전엔 곧바로, 뒤엔 턴이 끝난 뒤 같은 대화로 — 같은 세션 id 로 core 를 바꾸고 meta.profile 을 남긴다 (ticket slcode-session-profile, slcode-profile-builtin-revamp)', async (t) => {
  const dir = tmp('slcode-profile-');
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex']);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  await a.call('session.attach', { id, since: 0 });
  const before = (await a.call('session.profiles', { id })).result;
  assert.equal(before.current, 'default');
  assert.deepEqual(before.profiles.map((p: any) => [p.name, p.builtin]), [['default', true], ['bare', true]]);
  assert.match(before.profiles[1].summary, /플러그인 없음 · Claude 사용자 설정 · 프로젝트 설정 · 끈 항목 slcode 지시문, slcode 도구, 프롬프트 고정 외 1$/);
  const oldCore = await corePid(a);
  assert.deepEqual((await a.call('session.setProfile', { id, profile: 'default' })).result, { ok: true }, '같은 프로필은 아무것도 하지 않는다');
  assert.match((await a.call('session.setProfile', { id, profile: 'nope' })).error.message, /no profile nope/);
  assert.equal(await corePid(a), oldCore);
  assert.deepEqual((await a.call('session.setProfile', { id, profile: 'bare' })).result, { ok: true });
  assert.equal((await a.call('session.profiles', { id })).result.current, 'bare', '새 core 는 그 프로필로 떴다');
  assert.notEqual(await corePid(a), oldCore);
  assert.equal(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.profile, 'bare');
  await waitFor(async () => (await a.call('server.info')).result.owner === e.child.pid, 5000);
  await a.call('session.send', { id, text: 'no-call' }); // 가짜 codex 가 API 없이 턴을 마친다
  // 첫 메시지 뒤 (사용자 결정 2026-12-04) — 벤더 대화는 그대로 두고 턴이 끝난 뒤 다시 띄운다
  const log = () => EventLog.open(corePaths(dir).sessionsDir, id)!;
  await waitFor(async () => log().all.some((x) => x.ev.kind === 'turn.end') && !!log().meta.vendorSessionId);
  const thread = log().meta.vendorSessionId, midCore = await corePid(a);
  assert.deepEqual((await a.call('session.setProfile', { id, profile: 'default' })).result, { ok: true });
  assert.equal(log().meta.profile, undefined, 'default 는 meta 에 남기지 않는다');
  await waitFor(async () => (await corePid(a).catch(() => midCore)) !== midCore);
  await waitFor(async () => (await a.call('session.profiles', { id })).result?.current === 'default');
  assert.equal(log().meta.vendorSessionId, thread, '같은 벤더 대화를 이어 간다');
  assert.deepEqual((await a.call('session.setProfile', { id, profile: 'default' })).result, { ok: true }, '같은 프로필은 아무것도 하지 않는다');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('벤더 전환: 새 벤더가 뜨지 못하면(로그인 없는 agy) 세션을 닫지 않고 옛 벤더로 되돌린다 (ticket slcode-model-switch-wait)', async (t) => {
  const dir = tmp('slcode-vendor-');
  const agy = path.resolve(import.meta.dirname, 'fixtures', 'fake-agy.mjs');
  const e = cli(dir, ['new', tmp('slcode-work-'), '--model', 'haiku'], 'ignore', undefined, { SLCODE_AGY_BIN: `${process.execPath} ${agy}`, FAKE_AGY_NOAUTH: '1' });
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  await a.call('session.attach', { id, since: 0 });
  let closed = false;
  void a.closed.then(() => (closed = true));
  assert.deepEqual((await a.call('session.setVendor', { id, vendor: 'antigravity', remember: true })).result, { ok: true });
  const back = (l: EventLog) => l.all.some((x) => x.ev.kind === 'error' && /되돌렸습니다/.test((x.ev as any).message));
  await waitFor(async () => back(EventLog.open(corePaths(dir).sessionsDir, id)!), 20000);
  await waitFor(async () => (await a.call('session.models', { id })).result?.current === 'haiku', 20000); // 되돌린 core 가 답한다
  const log = EventLog.open(corePaths(dir).sessionsDir, id)!;
  assert.equal(log.meta.vendor, 'claude');
  assert.equal(log.meta.model, 'haiku', '옛 벤더의 모델도 돌아온다');
  assert.deepEqual(startupDefaults(dir, 'main'), {}, '기동 실패와 자동 복귀는 기억하지 않는다');
  const msgs = log.all.filter((x) => x.ev.kind === 'error').map((x) => (x.ev as any).message);
  assert.ok(msgs.some((m) => /Antigravity 로그인이 필요합니다/.test(m)), msgs.join(' / '));
  assert.ok(msgs.some((m) => /Antigravity 를 띄우지 못해 Claude 로 되돌렸습니다/.test(m)), msgs.join(' / '));
  assert.equal(closed, false, '화면 연결은 끊기지 않는다');
  assert.ok(alive(e.child), '세션이 닫히지 않았다');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('벤더 전환: 되돌리는 교체가 곧바로 이어져도(codex → 못 뜨는 agy → codex) 세션 소유자가 다음 core 에 다시 붙는다 — 세션이 닫히지 않는다', async (t) => {
  const dir = tmp('slcode-vendor-');
  const agy = path.resolve(import.meta.dirname, 'fixtures', 'fake-agy.mjs');
  // 되돌리기가 소유자의 다시 붙기와 겹치는 때를 훑는다 — 가짜 agy 가 실패를 알리는 시점을 바꿔 가며 (사용자 데모 2026-11-29: 새 core 가 뜬 지 36ms 만에 되돌리기)
  const delays = [0, 10, 20, 30, 40, 60, 80, 120];
  const flag = path.join(dir, 'agy-delay');
  const wrap = path.join(dir, 'agy.sh');
  fs.writeFileSync(wrap, `#!/bin/sh\nFAKE_AGY_NOAUTH=$((1 + $(cat ${flag}))) exec ${process.execPath} ${agy} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(flag, '0');
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex'], 'ignore', undefined, { SLCODE_AGY_BIN: wrap });
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  await a.call('session.attach', { id, since: 0 });
  const backs = () => EventLog.open(corePaths(dir).sessionsDir, id)!.all.filter((x) => x.ev.kind === 'error' && /되돌렸습니다/.test((x.ev as any).message)).length;
  for (let i = 1; i <= delays.length; i++) {
    fs.writeFileSync(flag, String(delays[i - 1]));
    await waitFor(async () => { const r = await a.call('session.setVendor', { id, vendor: 'antigravity' }); return !r.error && r; }, 20000);
    await waitFor(async () => backs() >= i, 20000);
    await waitFor(async () => { const r = await a.call('session.models', { id }); return r.result?.current === 'fake-model' && r; }, 20000);
    await waitFor(async () => (await a.call('server.info')).result?.owner === e.child.pid, 20000).catch(() => {});
    assert.ok(alive(e.child), `${i} 번째 되돌리기 뒤에도 세션이 살아 있다: ${e.stderr()}`);
  }
  assert.equal((await a.call('server.info')).result.owner, e.child.pid, '진입 프로세스가 마지막 core 도 소유한다');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

/** 모델 목록 시험의 env — HOME 을 격리하고 Claude 는 가짜 키(목록은 네트워크 없이 온다, 닿을 곳 없는 주소), codex 는 가짜 서버 (ENV) */
function modelEnv(dir: string, models: Record<string, Record<string, { at: number; models: { value: string; displayName: string; description: string }[] }>>) {
  const home = tmp('slcode-mhome-');
  fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify(models).replaceAll('$HOME', home));
  return { HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined };
}
const old = (value: string) => ({ value, displayName: value, description: 'old' });

test('모델 목록 미리 받기: 새 세션은 기한(1시간)이 지난 다른 벤더(codex)의 목록을 뒤에서 다시 받고, ↻(session.refreshModels)는 기한 안의 것도 곧바로 덮어쓴다 (ticket model-cache-stale)', async (t) => {
  const dir = tmp('slcode-vendor-');
  const env = modelEnv(dir, { codex: { '$HOME/.codex': { at: Date.now() - 2 * 3600_000, models: [old('gpt-5.5')] } } });
  const e = cli(dir, ['new', tmp('slcode-work-')], 'ignore', undefined, { ...env, SLCODE_MODEL_PREFETCH: '1' });
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  const fresh = await waitFor(async () => { const c = (await a.call('session.models', { id })).result?.cached?.codex; return c?.[0]?.value === 'fake-model' && c; }, 20000);
  assert.deepEqual(fresh.map((m: any) => [m.value, m.efforts]), [['fake-model', ['low', 'high']]], '낡은 목록이 가짜 codex 의 목록으로 바뀐다');
  // 기한 안의 낡은 목록 — 그대로 보이다가 ↻ 로 바뀐다
  const file = path.join(dir, 'models.json'), c = JSON.parse(fs.readFileSync(file, 'utf8'));
  c.codex[path.join(env.HOME, '.codex')] = { at: Date.now(), models: [old('gpt-5.5')] };
  fs.writeFileSync(file, JSON.stringify(c));
  assert.deepEqual((await a.call('session.models', { id })).result.cached.codex.map((m: any) => m.value), ['gpt-5.5'], '기한 안이면 기억한 목록');
  const r = await a.call('session.refreshModels', { id });
  assert.deepEqual(r.result?.cached?.codex?.map((m: any) => m.value), ['fake-model'], `↻ 는 곧바로 다시 받는다: ${JSON.stringify(r)}`);
  assert.ok(r.result.models.length && r.result.cached.claude === undefined, '지금 벤더(claude)의 목록은 세션이 준 것, cached 에는 없다');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('모델 목록 ↻: Codex 세션에서 기억한 Claude 목록을 Claude Code 의 목록으로 덮어쓴다 (ticket model-cache-stale)', async (t) => {
  const dir = tmp('slcode-vendor-');
  const env = modelEnv(dir, { claude: { '$HOME/.claude': { at: Date.now(), models: [old('opus-old')] } } });
  const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex'], 'ignore', undefined, env);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  assert.deepEqual((await a.call('session.models', { id })).result.cached.claude.map((m: any) => m.value), ['opus-old']);
  const r = await a.call('session.refreshModels', { id });
  const claude = r.result?.cached?.claude?.map((m: any) => m.value) ?? [];
  assert.ok(claude.includes('opus') && !claude.includes('opus-old'), `Claude Code 의 목록으로 바뀐다: ${JSON.stringify(r)}`);
  assert.deepEqual(r.result.models.map((m: any) => m.value), ['fake-model'], '지금 벤더(codex)의 목록');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('벤더 전환: codex 실행 파일이 뜨지 않으면 바꾸지 않고 거절한다', async (t) => {
  const dir = tmp('slcode-vendor-');
  const e = cli(dir, ['new', tmp('slcode-work-')], 'ignore', undefined, { SLCODE_CODEX_BIN: path.join(dir, 'no-such-codex') });
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const a = await screen(await within(e.first, 'e.first'));
  const id = (await a.call('server.info')).result.session;
  const oldCore = await corePid(a);
  const r = await a.call('session.setVendor', { id, vendor: 'codex' });
  assert.match(r.error?.message ?? '', /codex is not available/);
  assert.equal(await corePid(a), oldCore);
  assert.equal(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.vendor, 'claude');
  a.close();
  e.child.kill('SIGINT');
  assert.equal(await within(e.exit, 'e.exit'), 0);
});

test('중계: 다시 붙은 core 가 곧바로 또 교체 중이라 session.attach 를 retiring 으로 거절해도 화면 연결을 끊지 않고 그다음 core 에 붙는다 (ticket slcode-ci-swap-test-hang)', async (t) => {
  // 가짜 core — 소켓 하나로 세 core 를 흉내 낸다. retiring 이면 모두 거절하고, next() 는 core.replaced 를 알린 뒤 연결을 끊는다
  const net = await import('node:net');
  const dir = tmp('slcode-swap-'), sock = path.join(dir, 'fake.sock'), id = 'fake0001';
  const conns = new Set<import('node:net').Socket>();
  let core = 1, retiring = false, refused = 0;
  const srv = net.createServer((s) => {
    conns.add(s); s.on('close', () => conns.delete(s)); s.on('error', () => {});
    let buf = '';
    s.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        if (retiring) { if (m.method === 'session.attach') refused++; s.write(JSON.stringify({ id: m.id, error: { code: 'retiring', message: 'x' } }) + '\n'); continue; }
        const result = m.method === 'session.attach' ? { info: { id }, history: [], pending: [] }
          : m.method === 'serve.register' ? { url: `http://${m.params.host}:${m.params.port}/` } : { core, pid: core, build: Number.MAX_SAFE_INTEGER };
        s.write(JSON.stringify({ id: m.id, result }) + '\n');
      }
    });
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  const next = () => { core++; for (const s of conns) s.end(JSON.stringify({ event: 'core.replaced', params: { pid: core, version: '' } }) + '\n'); };
  const { serveSession } = await import('../src/serve.ts');
  // 웹은 진입 프로세스처럼 연결을 넘겨 연다 (attach 는 스스로 listen 하지 않는다)
  let give: (c: import('node:net').Socket) => void = () => {};
  const web = net.createServer((c) => give(c));
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  const port = (web.address() as import('node:net').AddressInfo).port;
  const h = await serveSession({ dir, cwd: dir, attach: { id, sock, url: null }, feed: { host: '127.0.0.1', port, onConn: (cb) => { give = cb; } } } as Parameters<typeof serveSession>[0]);
  t.after(async () => { web.close(); srv.close(); for (const s of conns) s.destroy(); await h.close('test'); });
  const a = await screen(`http://127.0.0.1:${port}/`);
  let closed = false;
  void a.closed.then(() => (closed = true));
  await a.call('session.attach', { id, since: 0 });
  retiring = true;
  next();
  await waitFor(async () => refused > 0); // 중계가 두 번째 core 에 다시 붙으려다 거절됐다
  retiring = false;
  next();
  const r = await Promise.race([a.call('session.models', { id }), a.closed]);
  assert.equal(closed, false, '화면 연결은 끊기지 않는다');
  assert.equal(r.result.core, 3, '세 번째 core 가 답한다');
  a.close();
});

test('교체 중 표시가 있으면 connectSession 이 새 소켓을 기다리고, 없으면 바로 no_session', async () => {
  const d = tmp('slcode-mark-'), sock = path.join(d, 'sock');
  await assert.rejects(connectSession(sock), /no live session/);
  fs.writeFileSync(replacingMark(sock), String(Date.now() + 5000));
  const net = await import('node:net');
  const srv = net.createServer((s) => s.end());
  setTimeout(() => srv.listen(sock), 300);
  const c = await connectSession(sock);
  c.close();
  srv.close();
});

test('웹(진입 프로세스가 넘긴 연결): 다른 출처 페이지의 WS·Host 를 바꾼 /file 은 거절, 자기 화면은 그대로 (ticket slcode-loopback-origin-check)', async (t) => {
  const dir = tmp('slcode-swap-'), work = tmp('slcode-work-');
  const secret = path.join(work, 'secret.txt');
  fs.writeFileSync(secret, 'TOP-SECRET');
  const e = cli(dir, ['new', work, '--vendor', 'codex']);
  t.after(() => { if (alive(e.child)) e.child.kill('SIGKILL'); });
  const url = await within(e.first, 'e.first'), port = Number(new URL(url).port);
  const { WebSocket: WS } = await import('ws');
  const upgrade = (headers: { origin?: string; host?: string }) => new Promise<number>((resolve, reject) => {
    const ws = new WS(`ws://127.0.0.1:${port}/ws`, { ...(headers.origin ? { origin: headers.origin } : {}), headers: headers.host ? { host: headers.host } : {} });
    ws.on('open', () => { ws.close(); resolve(101); });
    ws.on('unexpected-response', (_q, r) => { resolve(r.statusCode ?? 0); r.resume(); });
    ws.on('error', (er) => { if (!/Unexpected server response/.test(er.message)) reject(er); });
  });
  assert.equal(await upgrade({ origin: `http://127.0.0.1:${port + 1}` }), 403);
  assert.equal(await upgrade({ host: `evil.example:${port}` }), 403);
  assert.equal(await upgrade({ origin: `http://localhost:${port}`, host: `localhost:${port}` }), 101);
  assert.equal(await upgrade({ origin: `http://127.0.0.1:${port + 1}`, host: `127.0.0.1:${port + 1}` }), 101, 'superlite 포트 포워드로 연 화면');
  const http = await import('node:http');
  const file = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: `/file?path=${encodeURIComponent(secret)}`, headers }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject);
  });
  assert.equal(await file({ host: `evil.example:${port}` }), 403);
  assert.equal(await file({}), 200);
  const a = await screen(url);
  assert.ok((await a.call('server.info')).result.session, '자기 화면은 그대로');
  a.close();
  e.child.kill('SIGTERM');
  await within(e.exit, 'e.exit');
});

for (const scenario of ['왕복', '원래 세션 삭제', '첨부로 재개 공간 부족', '기동 실패']) {
  test('핸드오프 ' + scenario + ' 중에도 같은 화면과 원본 입력을 유지한다', async (t) => {
    const dir = tmp('slcode-handoff-'), agy = path.resolve(import.meta.dirname, 'fixtures', 'fake-agy.mjs');
    const e = cli(dir, ['new', tmp('slcode-work-'), '--vendor', 'codex'], 'ignore', undefined, {
      SLCODE_AGY_BIN: process.execPath + ' ' + agy, FAKE_AGY_LOG: path.join(dir, 'agy'),
      FAKE_CODEX_INPUT: path.join(dir, 'input'), FAKE_CODEX_CALLS: path.join(dir, 'calls'),
      FAKE_AGY_NOAUTH: scenario === '기동 실패' ? '100' : undefined,
      FAKE_CODEX_NEAR_FULL: scenario === '첨부로 재개 공간 부족' ? '1' : undefined,
      FAKE_CODEX_LOST: scenario === '원래 세션 삭제' ? '1' : undefined,
    });
    t.after(() => { if (alive(e.child)) e.child.kill('SIGINT'); });
    const a = await screen(await within(e.first, 'e.first'));
    t.after(() => a.close());
    const id = (await a.call('server.info')).result.session;
    const log = () => EventLog.open(corePaths(dir).sessionsDir, id)!;
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    const call = async (method: string, params = {}) => {
      const r = await a.call('session.' + method, { id, ...params });
      assert.ifError(r.error);
      return r.result;
    };
    const turn = async (text: string) => {
      const before = log().lastSeq;
      const attachments = text === 'A2' && scenario === '첨부로 재개 공간 부족' ? [{ name: '새 그림', mediaType: 'image/png', data: 'eA==' }] : [];
      await call('send', { text, attachments });
      if (text === 'A2') {
        const req = await a.until(m => m.params?.seq > before && m.params.ev?.kind === 'approval.requested');
        await call('approve', { requestId: req.params.ev.requestId, decision: 'deny' });
      }
      await a.until(m => m.params?.seq > before && m.params.ev?.kind === 'turn.end' && m.params.ev.ok);
    };
    const change = async (vendor: string) => {
      await call('setVendor', { vendor });
      await call('models');
      const { info } = await call('attach', { since: log().lastSeq });
      assert.equal(info.vendor, vendor);
      assert.ok(!('handoff' in info));
    };
    await call('attach');
    await call('models');
    await turn('no-call');
    const original = log().meta.vendorSessionId;
    assert.ok(original);
    if (scenario === '기동 실패') {
      await call('setDraft', { text: '초안' });
      await call('setVendor', { vendor: 'antigravity' });
      await waitFor(async () => log().meta.vendor === 'codex');
      const r = await call('attach');
      assert.equal(r.draft, '초안');
      assert.equal(r.info.vendorSessionId, original);
      assert.equal(log().meta.handoff, undefined);
    } else {
      await change('antigravity');
      await turn('B1');
      await change('codex');
      await turn('A2');
      assert.ok(read('calls').some(r => r.method === 'thread/resume'));
      const sent = read('input')[1];
      assert.match(sent, /User: B1[\s\S]*<\/slcode-handoff>\n\nA2$/);
      assert.equal(sent.includes('User: no-call'), scenario !== '왕복');
      assert.equal(read('input').length, 2);
      if (scenario === '첨부로 재개 공간 부족') assert.ok(log().all.some(x => x.ev.kind === 'turn.start' && x.ev.attachments?.[0]?.name === '새 그림'));
      await change('antigravity');
      await turn('B2');
      assert.ok(read('agy').some(r => r.method === 'session/resume' && r.params.sessionId === 'conv-1'));
      const prompts = read('agy').filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text);
      assert.match(prompts[0], /User: no-call[\s\S]*B1$/);
      assert.match(prompts[1], /User: A2[\s\S]*B2$/);
      assert.doesNotMatch(prompts[1], /no-call|User: B1/);
      for (const text of [...prompts, sent]) assert.equal(text.split('<slcode-handoff>').length, 2);
      assert.deepEqual(log().all.flatMap(x => x.ev.kind === 'turn.start' ? [x.ev.text] : []), ['no-call', 'B1', 'A2', 'B2']);
      assert.equal(log().meta.handoff?.pending, undefined);
    }
    a.close();
    e.child.kill('SIGINT');
    assert.equal(await within(e.exit, 'e.exit'), 0);
  });
}
