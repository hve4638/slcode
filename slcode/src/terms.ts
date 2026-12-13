// 터미널 창의 pty (ticket plugin-float-terminal, 사용자 결정 2026-12-13) — superlite api.floats.terminal 대신 slcode 가 직접 한다: 창은 slcode 화면(web/term.js, xterm.js)이
// 그리고 pty 는 세션을 쥔 core 가 띄운다. 범용 터미널이고 첫 용도는 claude·codex·agy 로그인이다. pty 는 @lydell/node-pty — node-pty 의 갈래로 플랫폼별 prebuild 가
// optional 패키지라 release zip 에 그 플랫폼 것만 든다 (node-pty 본가는 Linux prebuild 가 없어 설치 때 컴파일해야 한다).
// 수명은 연 화면을 따른다: 창을 닫거나(close) 화면이 사라지면(keep 이 TERM_KEEP_MS 동안 끊김·연 연결이 끊김) 끝낸다 (사용자 2026-12-13 "함께 종료").
// 카드는 새로 고쳐도 serve 의 중계 연결이 남아 연결 끊김만으로는 화면이 사라진 것을 알 수 없어 keep 을 둔다. 세션 목록·기록에는 남기지 않는다
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type IPty } from '@lydell/node-pty';
import { CoreError, ERR, type Vendor } from './protocol.js';

export const TERM_KEEP_MS = 15_000;

type Term = { pty: IPty; timer: NodeJS.Timeout; closed: boolean };
export type TermSend = (p: { term: string; data: string } | { term: string; exit: number | null }) => void;

export class Terms {
  private terms = new Map<string, Term>();
  private n = 0;

  /** command 를 셸로 돌린다 — unix sh -c, Windows ComSpec /c. 출력·끝남은 send 로, signal 이 abort 되면(연 연결이 끊김) 끝낸다 */
  open(o: { command: string; cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number }, send: TermSend, signal?: AbortSignal): string {
    const id = `t${++this.n}`;
    const win = process.platform === 'win32';
    const [file, args] = win ? [process.env.ComSpec ?? 'cmd.exe', ['/c', o.command]] : ['/bin/sh', ['-c', o.command]];
    const pty = spawn(file, args, { name: 'xterm-256color', cols: size(o.cols, 80), rows: size(o.rows, 24), cwd: o.cwd, env: { ...o.env, TERM: 'xterm-256color' } as Record<string, string> });
    const t: Term = { pty, timer: setTimeout(() => this.close(id), TERM_KEEP_MS), closed: false };
    this.terms.set(id, t);
    pty.onData((data) => { if (!t.closed) send({ term: id, data }); });
    pty.onExit(({ exitCode, signal: sig }) => {
      clearTimeout(t.timer);
      this.terms.delete(id);
      if (!t.closed) send({ term: id, exit: sig ? null : exitCode });
    });
    signal?.addEventListener('abort', () => this.close(id), { once: true });
    return id;
  }
  input(id: string, data: string) { this.get(id).pty.write(data); }
  resize(id: string, cols: number, rows: number) { this.get(id).pty.resize(size(cols, 80), size(rows, 24)); }
  keep(id: string) { const t = this.get(id); t.timer.refresh(); }
  /** 끝내고 exit 를 보내지 않는다 (끝낸 쪽이 화면이다). 없는 id 는 무동작 */
  close(id: string) {
    const t = this.terms.get(id);
    if (!t) return;
    t.closed = true; clearTimeout(t.timer); this.terms.delete(id);
    try { t.pty.kill(); } catch {}
  }
  closeAll() { for (const id of [...this.terms.keys()]) this.close(id); }
  private get(id: string): Term {
    const t = this.terms.get(id);
    if (!t) throw new CoreError(ERR.badRequest, `no terminal ${id}`);
    return t;
  }
}

const size = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 1000 ? (v as number) : d);
const quote = (p: string, platform: NodeJS.Platform) => (platform === 'win32' ? `"${p}"` : `'${p.replaceAll("'", `'\\''`)}'`);

export type LoginInfo = { installed: boolean; loggedIn: boolean | null; command: string; typed?: string };

const BIN: Record<Vendor, string> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const STATUS: Record<Vendor, string[]> = { claude: ['auth', 'status', '--json'], codex: ['login', 'status'], antigravity: ['login', '--status'] };

/** 그 벤더의 공식 설치 명령 — Windows 의 install.cmd 는 세션 폴더를 더럽히지 않게 %TEMP% 에서 받는다 */
function installCommand(vendor: Vendor, platform: NodeJS.Platform): string {
  if (vendor === 'codex') return 'npm install -g @openai/codex';
  const base = vendor === 'claude' ? 'https://claude.ai/install' : 'https://antigravity.google/cli/install';
  return platform === 'win32' ? `cd /d "%TEMP%" && curl -fsSL ${base}.cmd -o install.cmd && install.cmd && del install.cmd` : `curl -fsSL ${base}.sh | bash`;
}

/** PATH 에서 실행 파일을 찾는다 (Windows 는 PATHEXT — npm 의 codex 는 codex.cmd) */
function which(bin: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const exts = platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of (key ? env[key] ?? '' : '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    for (const ext of exts) {
      const f = path.join(dir, bin + ext);
      try { if (fs.statSync(f).isFile()) { if (platform !== 'win32') fs.accessSync(f, fs.constants.X_OK); return f; } } catch {}
    }
  }
  return null;
}

/** 터미널 창에서 돌릴 명령과 상태 — 실행 파일이 없으면 공식 설치 명령, 있으면 로그인 명령(주소·코드 꼴, 사용자 2026-12-13). claude 는 셸만 띄우고 'claude' 를 입력해 둔다:
 *  Enter 는 사용자가 누르고 로그인은 그 Claude Code 안에서 한다 — slcode 는 claude.ai 로그인을 내지 않고 터미널만 연다 (사용자 2026-12-14). Google·agy 는 공식 명령만 */
export async function loginInfo(vendor: Vendor, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Promise<LoginInfo> {
  const bin = which(BIN[vendor], env, platform);
  // 상태는 세션이 실제로 쓰는 실행 파일로 — claude 세션은 Agent SDK 에 동봉된 claude 로 돌아 PATH 에 claude 가 없어도 로그인되어 있을 수 있다
  const statusBin = vendor === 'claude' ? sdkClaude(platform) ?? bin : bin;
  const loggedIn = statusBin ? await status(vendor, statusBin, env, platform) : null;
  if (!bin) return { installed: false, loggedIn, command: installCommand(vendor, platform) };
  if (vendor === 'codex') return { installed: true, loggedIn, command: 'codex login --device-auth' };
  if (vendor === 'antigravity') return { installed: true, loggedIn, command: 'agy login --no-browser' };
  return { installed: true, loggedIn, command: platform === 'win32' ? 'cmd' : 'exec "${SHELL:-/bin/sh}" -i', typed: 'claude' };
}

/** Agent SDK 에 동봉된 claude — 세션이 쓰는 바로 그 실행 파일. SDK 가 찾는 순서와 같다(glibc 먼저) */
function sdkClaude(platform: NodeJS.Platform): string | null {
  try {
    const req = createRequire(fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk')));
    const exe = platform === 'win32' ? '.exe' : '';
    const pkgs = platform === 'linux' ? [`linux-${process.arch}`, `linux-${process.arch}-musl`] : [`${platform}-${process.arch}`];
    for (const p of pkgs) {
      try { const f = req.resolve(`@anthropic-ai/claude-agent-sdk-${p}/claude${exe}`); if (fs.existsSync(f)) return f; } catch {}
    }
  } catch {}
  return null;
}

/** 로그인되어 있는가 — 10초 안에 답이 없으면 null */
function status(vendor: Vendor, bin: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<boolean | null> {
  const shell = platform === 'win32' && /\.(cmd|bat)$/i.test(bin); // Windows 의 .cmd 는 셸로만 돈다
  return new Promise((resolve) => {
    execFile(shell ? quote(bin, platform) : bin, STATUS[vendor], { env, timeout: 10_000, windowsHide: true, shell }, (err, stdout) => {
      if (err && (typeof err.code !== 'number' || err.killed)) { resolve(null); return; } // 실행 못 함·시간 초과
      if (vendor !== 'claude') { resolve(!err); return; }
      try { const j = JSON.parse(stdout); resolve(typeof j.loggedIn === 'boolean' ? j.loggedIn : null); } catch { resolve(null); }
    });
  });
}
