// 공용 ACP(Agent Client Protocol) 어댑터 — 세션 하나 = ACP 에이전트 자식 프로세스 하나 (ticket slcode-antigravity-vendor, 사용자 결정 2026-11-24 길 A).
// stdio 위 JSON-RPC 를 줄 단위로 주고받는다(codex.ts 와 같은 틀). initialize → session/new | session/resume → 턴마다 session/prompt.
// 벤더마다 다른 것은 AcpVendor 설정 하나 — 첫 벤더는 antigravity(`agy acp`, agy 1.5.16 실측 2026-11-24·27·29, 조사 ws docs/report/slcode-gemini-antigravity-research.md).
// 로그인은 사용자의 agy 로그인을 그대로 쓴다 — authenticate 로 로그인 흐름을 열지 않고, 로그인 필요(-32000)는 알리기만 한다 (사용자 결정 2026-11-24).
import { missingSession } from './handoff.js';
import { spawn, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalDecision, ApprovalRequest, Attachment, Limits, LimitWindow, McpStatus, Vendor } from './protocol.js';
import { AgentSession, type ApproveOpts, type Command, type ContextUsage, type ModelsResult, type VendorSources } from './base.js';
import type { EventLog } from './eventLog.js';
import { SLCODE_PROMPT } from './prompt.js';

export type AcpVendor = {
  vendor: Vendor;
  /** 화면·알림에 쓰는 이름 */
  label: string;
  /** 실행 파일과 ACP 서버 인자 — binEnv 가 있으면 그 값(공백으로 인자 분리, 테스트의 가짜 서버)이 실행 파일을 대신한다 */
  bin: string;
  args: string[];
  binEnv: string;
  /** 플랜 한도를 읽는 인자 — 같은 실행 파일을 따로 띄운다 (모델 턴을 쓰지 않는다) */
  usageArgs?: string[];
  /** 요청 모양 받기(세션 구성 창) — 격리 폴더의 에이전트를 공식 게이트웨이 설정으로 slcode 의 가짜 게이트웨이에 한 번 돌린다 (captureAcp) */
  capture?: { args: string[]; env: (url: string, model: string | null) => Record<string, string> };
};

/** Antigravity — 사용자가 설치한 PATH 의 agy (slcode 는 내려받지 않는다). /usage 는 한 번 약 6초 (1.5.16 실측) */
export const ANTIGRAVITY: AcpVendor = {
  vendor: 'antigravity', label: 'Antigravity', bin: 'agy', args: ['acp'], binEnv: 'SLCODE_AGY_BIN',
  usageArgs: ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'],
  // Antigravity Enterprise Gateway (Google 공식 문서 docs.cloud.google.com/gemini/enterprise/docs/ai-developer-tools/connect-enterprise-gateway) —
  // 게이트웨이와 Google 로그인은 함께 쓰지 않는다. 격리 HOME 이라 사용자 로그인·~/.gemini 를 보지 않는다 (agy 1.5.20 실측 2026-11-29: http 주소도 받는다)
  capture: {
    args: ['--disable-telemetry'],
    env: (url, model) => ({ AGY_LLM_GATEWAY_URL: url, AGY_LLM_GATEWAY_API_KEY: 'slcode-capture', AGY_CLI_DISABLE_AUTO_UPDATE: '1', ...(model ? { AGY_LLM_GATEWAY_MODELS: model } : {}) }),
  },
};

export function acpVendor(vendor: string | null | undefined): AcpVendor | null {
  return vendor === 'antigravity' ? ANTIGRAVITY : null;
}

/** 첫 명령 목록을 기다리는 한도 — 오지 않으면 있는 것(빈 목록)을 준다 */
const CMDS_WAIT_MS = 2000;

export type AcpMcpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

export type AcpOptions = {
  log: EventLog;
  checkModel?: boolean;
  vendor: AcpVendor;
  permissionMode?: string | null;
  raw?: boolean;
  env?: NodeJS.ProcessEnv;
  /** session/new·resume 에 넣을 stdio MCP 서버 — slcode 도구(mcpMain) */
  mcpServers?: AcpMcpServer[];
  /** 모드와 상관없이 허락할 도구 이름 — acpTool 의 이름 꼴 mcp:<서버>/<도구> (agy 판마다 보내는 이름이 달라 맞춘 이름으로 비교한다) */
  autoAllow?: string[];
  /** 팀 지시 (prompt.familyPrompt) — SLCODE_PROMPT 바로 뒤에 */
  family?: string;
  /** slcode 고정 지시 — 세션 구성에서 끈 절을 뺀 것 (ticket slcode-session-config-session-tab 2차). 없으면 SLCODE_PROMPT 그대로 */
  slcode?: string;
};

class RpcError extends Error { constructor(message: string, readonly code: number | null) { super(message); } }
/** 로그인 필요 — ACP 의 auth_required (t3code antigravityAuthSupport 기록, agy 1.5) */
const AUTH_REQUIRED = -32000;
const isAuth = (e: unknown) => e instanceof RpcError && e.code === AUTH_REQUIRED;
const LIMITS_TTL_MS = 10 * 60_000;

function spawnAgent(v: AcpVendor, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const spec = env[v.binEnv] || process.env[v.binEnv];
  const [bin, ...pre] = spec ? spec.split(' ') : [v.bin];
  return spawn(bin, [...pre, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
}

/** ACP 실행 파일이 뜨는지 — 띄워 보고 곧바로 내린다. 뜨면 null, 못 뜨면 사유. session.setVendor 가 이 벤더로 가기 전에 본다 */
export function acpRunnable(v: AcpVendor, env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try { proc = spawnAgent(v, v.args, process.cwd(), env); } catch (e) { resolve((e as Error).message); return; }
    proc.once('spawn', () => { proc.kill(); resolve(null); });
    proc.once('error', (e) => resolve(e.message));
  });
}

/** `agy -p /usage --output-format json` → Limits. 묶음(groups)마다 description 에 모델 표시 이름들, buckets 에 5h·weekly (agy 1.5.16 실측 2026-11-29).
 *  지금 모델이 든 묶음(못 찾으면 첫 묶음)의 5h·weekly 를 fiveHour·sevenDay 로. 아직 쓴 적 없는 창은 reset_time 이 1970 이다 */
export function agyUsageLimits(out: any, modelName: string | null): Limits {
  const groups: any[] = out?.command?.data?.groups;
  if (!Array.isArray(groups) || !groups.length) return null;
  const name = modelName?.toLowerCase();
  const g = (name && groups.find((x) => String(x?.description ?? '').toLowerCase().includes(name))) || groups[0];
  const win = (w: string): LimitWindow | null => {
    const b = (g?.buckets ?? []).find((x: any) => x?.window === w);
    if (!b || typeof b.remaining_fraction !== 'number') return null;
    const at = typeof b.reset_time === 'string' && !b.reset_time.startsWith('1970') ? b.reset_time : null;
    return { pct: Math.round((1 - b.remaining_fraction) * 1000) / 10, resetsAt: at };
  };
  return { fiveHour: win('5h'), sevenDay: win('weekly'), scoped: [] };
}

/** 도구 하나(tool_call·tool_call_update·request_permission 의 toolCall) → 화면 이름·입력. Claude 어휘에 가깝게 — 셸은 Bash, 편집은 Edit.
 *  agy 의 name 은 run_command 꼴, kind 는 ACP 표준 (1.5.16 실측). MCP 도구는 mcp:<서버>/<도구> — 1.5.16 은 name mcp_<서버>_<도구>,
 *  1.5.28 은 name call_mcp_tool·kind execute 에 {ServerName, ToolName, Arguments} (2026-12-11 실측, ticket slcode-dual-chat-reader) */
export function acpTool(u: any): { name: string; input: Record<string, unknown> } {
  const raw: Record<string, unknown> = u?.rawInput && typeof u.rawInput === 'object' ? u.rawInput : u?.args && typeof u.args === 'object' ? u.args : {};
  const n = typeof u?.name === 'string' ? u.name : '';
  if (n === 'call_mcp_tool' && typeof raw.ServerName === 'string' && typeof raw.ToolName === 'string')
    return { name: `mcp:${raw.ServerName}/${raw.ToolName}`, input: raw.Arguments && typeof raw.Arguments === 'object' ? raw.Arguments as Record<string, unknown> : {} };
  const mcp = /^mcp_([^_]+)_(.+)$/.exec(n);
  if (mcp) return { name: `mcp:${mcp[1]}/${mcp[2]}`, input: raw };
  const s = (...keys: string[]) => keys.map((k) => raw[k]).find((v) => typeof v === 'string') as string | undefined;
  const file = s('AbsolutePath', 'TargetFile', 'FilePath', 'File', 'Path', 'path') ?? u?.locations?.[0]?.path;
  const withFile = file ? { ...raw, file_path: file } : raw;
  switch (u?.kind) {
    case 'execute': return { name: 'Bash', input: { ...raw, command: s('CommandLine', 'command') ?? u.title ?? '' } };
    case 'edit': case 'delete': case 'move': return { name: 'Edit', input: withFile };
    case 'read': return { name: 'Read', input: withFile };
    case 'search': return { name: 'Grep', input: { ...raw, pattern: s('Query', 'Pattern', 'query') ?? u.title ?? '' } };
    case 'fetch': return { name: 'WebFetch', input: { ...raw, url: s('Url', 'url') ?? u.title ?? '' } };
    default: return { name: n || u?.title || 'tool', input: raw };
  }
}

/** 끝난 도구의 결과 한 줄 — content 의 글, 없으면 rawOutput.output. agy 가 앞에 붙이는 Created At·Completed At 줄은 뗀다. MCP 도구는 결과가 오지 않는다(빈 글) */
export function acpToolResult(u: any): { ok: boolean; summary: string } {
  const text = (u?.content ?? []).map((c: any) => (c?.content?.type === 'text' ? c.content.text : c?.type === 'diff' ? `edit ${c.path ?? ''}` : '')).filter(Boolean).join('\n')
    || (typeof u?.rawOutput?.output === 'string' ? u.rawOutput.output : '');
  const code = u?.rawOutput?.exit_code;
  const ok = u?.status === 'completed' && (code == null || code === 0);
  return { ok, summary: text.replace(/^(Created At|Completed At): .*\n/gm, '').trim().slice(0, 400) };
}

export type AcpCapture = { system: string[]; context: string[]; tools: string[] };

/** 에이전트가 모델에 보내는 첫 본 요청의 모양 — 격리 HOME·--gemini-dir 의 에이전트를 공식 게이트웨이 설정으로 이 프로세스의 가짜 게이트웨이(genai 형식)에 돌린다.
 *  가짜 게이트웨이는 요청을 받기만 하고 오류로 답한다(삼킨다) — Google 로 가는 트래픽·사용자 토큰·모델 요금이 없다. 실제 세션과 따로라 그 세션은 느려지지 않는다.
 *  도구가 실린 요청(본 요청)이 오면 곧바로 내린다 — 제목 짓기 같은 곁 요청은 도구가 없다. 사용자 수준 설정(~/.gemini 의 GEMINI.md·skill)은 격리라 빠진다 */
export async function captureAcp(v: AcpVendor, o: { cwd: string; env: NodeJS.ProcessEnv; model: string | null; append: string; mcpServers: AcpMcpServer[]; timeoutMs?: number }): Promise<AcpCapture> {
  if (!v.capture) throw new Error(`${v.vendor} cannot show its request`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-acp-capture-'));
  let got!: (c: AcpCapture) => void;
  const main = new Promise<AcpCapture>((r) => (got = r));
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let j: any = null; try { j = JSON.parse(body); } catch {}
      if (j?.tools?.length) got({
        system: (j.systemInstruction?.parts ?? []).map((p: any) => String(p?.text ?? '')).filter(Boolean),
        context: (j.contents ?? []).flatMap((c: any) => (c?.parts ?? []).map((p: any) => p?.text).filter((t: unknown) => typeof t === 'string')),
        tools: j.tools.flatMap((t: any) => (t?.functionDeclarations ?? []).map((d: any) => String(d?.name ?? ''))),
      });
      res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"code":503,"message":"captured by slcode","status":"UNAVAILABLE"}}');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  // 사용자 env 는 넘기지 않는다(키·로그인) — 실행 파일을 찾는 PATH 와 언어, 테스트의 가짜 실행 파일만
  const bin = o.env[v.binEnv] ?? process.env[v.binEnv];
  const env: NodeJS.ProcessEnv = { PATH: o.env.PATH, ...(o.env.LANG ? { LANG: o.env.LANG } : {}), HOME: home, TMPDIR: home, ...(bin ? { [v.binEnv]: bin } : {}), ...v.capture.env(url, o.model) };
  const proc = spawnAgent(v, [...v.args, '--gemini-dir', path.join(home, '.gemini'), ...v.capture.args], o.cwd, env);
  let n = 0;
  const waits = new Map<number, (m: any) => void>();
  const req = (method: string, params: unknown) => new Promise<any>((res, rej) => {
    const id = ++n; waits.set(id, (m) => (m.error ? rej(new Error(m.error.message ?? 'error')) : res(m.result)));
    proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  proc.stdin?.on('error', () => {});
  proc.stderr?.resume();
  readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
    let m: any; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && !m.method) { waits.get(m.id)?.(m); waits.delete(m.id); }
    else if (m.id !== undefined) proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(m.method === 'session/request_permission' ? { result: { outcome: { outcome: 'cancelled' } } } : { error: { code: -32601, message: 'no' } }) }) + '\n');
  });
  let timer: NodeJS.Timeout | undefined;
  const failed = new Promise<never>((_, rej) => {
    proc.once('error', (e) => rej(e));
    proc.once('exit', (code) => rej(new Error(`${v.bin} exited (${code}) before sending a request`)));
    timer = setTimeout(() => rej(new Error(`${v.bin} sent no request in ${(o.timeoutMs ?? 30000) / 1000}s`)), o.timeoutMs ?? 30000);
  });
  try {
    const run = (async () => {
      await req('initialize', { protocolVersion: 1, clientInfo: { name: 'slcode', version: '0' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const s = await req('session/new', { cwd: o.cwd, mcpServers: o.mcpServers, _meta: { antigravity: { systemPrompt: { append: o.append } } } });
      void req('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'x' }] }).catch(() => {});
      return main;
    })();
    return await Promise.race([run, failed]);
  } finally {
    clearTimeout(timer);
    proc.removeAllListeners('exit');
    // 내려가며 격리 폴더에 쓰는 것이 있어(agy 1.5.20 실측) 내려간 뒤에 지운다 — 3초 안에 안 내려가면 SIGKILL
    const gone = proc.exitCode !== null || proc.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => proc.once('exit', () => r()));
    try { proc.stdin?.end(); proc.kill(); } catch {}
    const kill = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 3000);
    await gone;
    clearTimeout(kill);
    srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

type Option = { optionId: string; name?: string; kind?: string };
type Pending = ApprovalRequest & { rpcId: number | string; options: Option[]; question: boolean };
type Waiter = { res: (v: any) => void; rej: (e: Error) => void };
type ConfigOption = { id: string; category?: string; currentValue?: string; options?: { value: string; name?: string; description?: string }[] };

export class AcpSession extends AgentSession {
  private proc: ChildProcess | null = null;
  private rpcId = 0;
  private waits = new Map<number, Waiter>();
  private pending = new Map<string, Pending>();
  private sessionId: string | null;
  private turning = false;
  private queue: { key: string; text: string; attachments: Attachment[] }[] = [];
  private ended = false;
  private mode: string | null;
  /** 에이전트에 지금 걸린 mode (default·auto) */
  private agentMode: string | null = null;
  /** session/set_mode 를 받는가 — 아니면 configOption mode */
  private hasModes = false;
  private config: ConfigOption[] = [];
  private cmds: Command[] = [];
  /** 첫 available_commands_update(또는 프로세스 끝) — agy 는 session/new 응답 뒤에 따로 보낸다 */
  private cmdsSeen: Promise<void>;
  private cmdsGot: () => void = () => {};
  private ctx: { used: number; size: number } | null = null;
  private tools = new Set<string>(); // tool.start 를 낸 toolCallId
  private lim: { at: number; value: Limits } | null = null;
  private limFetch: Promise<void> | null = null;
  private ready: Promise<void>;
  private opts: AcpOptions;
  private v: AcpVendor;

  constructor(opts: AcpOptions) {
    super(opts.log, opts.raw);
    this.opts = opts;
    this.v = opts.vendor;
    this.sessionId = opts.log.meta.vendorSessionId;
    this.mode = opts.permissionMode ?? opts.log.meta.permissionMode ?? null;
    this.cmdsSeen = new Promise((r) => { this.cmdsGot = r; });
    this.ready = this.start();
  }

  pendingApprovals(): ApprovalRequest[] {
    return [...this.pending.values()].map(({ rpcId: _i, options: _o, question: _q, ...p }) => p);
  }

  // ---- 프로세스·RPC
  private async start() {
    const proc = spawnAgent(this.v, this.v.args, this.cwd, this.opts.env ?? process.env);
    this.proc = proc;
    proc.stderr?.on('data', () => {});
    proc.stdin?.on('error', () => {}); // 못 뜬 프로세스에 쓴 줄의 EPIPE — 실패는 exit·error 가 알린다
    readline.createInterface({ input: proc.stdout! }).on('line', (line) => this.onLine(line));
    const gone = (why: string) => {
      for (const w of this.waits.values()) w.rej(new RpcError(why, null)); this.waits.clear();
      this.cmdsGot();
      if (!this.ended) { this.ended = true; this.emit({ kind: 'session.exit', reason: why }); this.emit({ kind: 'session.state', state: 'exited' }); }
    };
    proc.on('error', (e) => gone(`${this.v.bin} failed to start: ${e.message}`));
    proc.on('exit', (code) => gone(`${this.v.bin} exited (${code})`));
    try {
      const init = await this.request('initialize', {
        protocolVersion: 1, clientInfo: { name: 'slcode', version: '0' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      });
      const append = init?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
      const base = { cwd: this.cwd, mcpServers: this.opts.mcpServers ?? [] };
      let r: any = null;
      if (this.sessionId) {
        try { r = await this.request('session/resume', { ...base, sessionId: this.sessionId }); }
        catch (e) {
          if (isAuth(e)) throw e;
          // 대화를 찾지 못했다 — 새 대화로 (Codex 의 thread/resume not found 와 같은 대체). 지난 턴이 있던 세션만 알린다
          if (!missingSession(this.log)) {
            if (this.log.all.some((x) => x.ev.kind === 'turn.end')) this.notice(`이전 ${this.v.label} 대화(${this.sessionId})를 이어 가지 못해 새 대화로 시작합니다 (${(e as Error).message}) — 위의 지난 턴은 모델이 기억하지 못합니다`);
            this.log.updateMeta({ vendorSessionId: null });
          }
          this.sessionId = null;
        }
      }
      // slcode 고정 지시·팀 지시는 새 대화에만 — 에이전트 기본 프롬프트 뒤에 덧붙는다 (Codex 의 developerInstructions 와 같은 자리)
      const prompt = [this.opts.slcode ?? SLCODE_PROMPT, this.opts.family].filter(Boolean).join('\n\n');
      if (!r) {
        r = await this.request('session/new', { ...base, ...(append ? { _meta: { antigravity: { systemPrompt: { append: prompt } } } } : {}) });
        this.sessionId = r.sessionId;
        this.log.updateMeta({ vendorSessionId: r.sessionId });
      }
      this.hasModes = Array.isArray(r?.modes?.availableModes);
      this.agentMode = r?.modes?.currentModeId ?? null;
      this.applyConfig(r?.configOptions);
      // 기동 때의 모델·effort (meta) — 지금 목록에 없으면 알리고 벤더 기본으로
      const want = this.log.meta.model, wantEffort = this.log.meta.effort;
      if (want && want !== this.opt('model')?.currentValue) {
        try {
          if (this.opts.checkModel && !this.opt('model')?.options?.some((o) => o.value === want)) throw new Error('모델 목록에 없음');
          await this.setConfig('model', want);
        }
        catch (e) { this.notice(`모델 ${want} 를 쓸 수 없어 ${this.v.label} 기본 모델로 돕니다: ${(e as Error).message}`); this.log.updateMeta({ model: null }); }
      }
      if (wantEffort && wantEffort !== this.opt('thought_level')?.currentValue) {
        const ok = this.opt('thought_level')?.options?.some((o) => o.value === wantEffort);
        if (ok) { try { await this.setConfig('thought_level', wantEffort); } catch {} }
        else { this.notice(`effort ${wantEffort} 는 ${this.model} 모델에서 쓸 수 없습니다 — 벤더 기본 effort 로 돕니다`); this.log.updateMeta({ effort: null }); }
      }
      await this.applyMode(this.mode);
      this.emit({ kind: 'session.ready', vendor: this.v.vendor, model: this.model ?? '', cwd: this.cwd, vendorSessionId: this.sessionId!, permissionMode: this.mode ?? 'default',
        tools: [], skills: [], plugins: [], mcp: [], slashCommands: [], agents: [], version: init?.agentInfo?.version ?? null }, this.rawOn ? r : undefined);
      this.emit({ kind: 'session.state', state: 'idle' });
      const next = this.queue.shift(); // 기동 전에 온 턴 (첫 프롬프트·우편)
      if (next) { this.took(next.key); void this.startTurn(next.text, next.attachments); }
    } catch (e) {
      if (this.ended) return;
      const auth = isAuth(e);
      const message = auth ? `${this.v.label} 로그인이 필요합니다 — 터미널에서 ${this.v.bin} 를 실행해 로그인한 뒤 이 세션을 다시 여세요` : `${this.v.bin} start failed: ${(e as Error).message}`;
      // 기동 전에 온 턴이 있으면 그 턴의 실패로 — 화면이 로그인 안내를 붙인다 (errorKind auth)
      if (this.queue.length) { this.queue = []; this.emit({ kind: 'turn.end', ok: false, error: message, ...(auth ? { errorKind: 'auth' as const } : {}), interrupted: false, costUsd: null, durationMs: null, usage: null }); }
      else this.emit({ kind: 'error', message });
      this.ended = true;
      this.emit({ kind: 'session.exit', reason: `${this.v.bin} start failed` });
      this.emit({ kind: 'session.state', state: 'exited' });
      try { proc.stdin?.end(); proc.kill(); } catch {}
    }
  }

  private write(o: unknown) { try { this.proc?.stdin?.write(JSON.stringify(o) + '\n'); } catch {} }
  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.rpcId;
    return new Promise((res, rej) => { this.waits.set(id, { res, rej }); this.write({ jsonrpc: '2.0', id, method, params }); });
  }
  private reply(id: number | string, result: unknown) { this.write({ jsonrpc: '2.0', id, result }); }

  private onLine(line: string) {
    let m: any; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && !m.method) {
      const w = this.waits.get(m.id); this.waits.delete(m.id);
      if (w) m.error ? w.rej(new RpcError(m.error.message ?? JSON.stringify(m.error), typeof m.error.code === 'number' ? m.error.code : null)) : w.res(m.result);
      return;
    }
    if (m.id !== undefined && m.method === 'session/request_permission') return this.onPermission(m.id, m.params ?? {}, m);
    // fs·terminal 은 능력을 끄고 열었다
    if (m.id !== undefined && m.method) return this.write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unsupported client method ${m.method}` } });
    if (m.method === 'session/update' && (!this.sessionId || m.params?.sessionId === this.sessionId)) this.onUpdate(m.params?.update ?? {}, m);
  }

  // ---- 알림 → 이벤트
  private onUpdate(u: any, raw: unknown) {
    const r = this.rawOn ? raw : undefined;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': if (u.content?.type === 'text' && u.content.text) this.emit({ kind: 'text.delta', text: u.content.text }, r); return;
      case 'agent_thought_chunk': if (u.content?.type === 'text' && u.content.text) this.emit({ kind: 'thinking.delta', text: u.content.text }, r); return;
      case 'tool_call': case 'tool_call_update': {
        const id = u.toolCallId;
        if (typeof id !== 'string') return;
        if (!this.tools.has(id) && (u.sessionUpdate === 'tool_call' || u.name || u.kind)) {
          this.tools.add(id);
          const t = acpTool(u);
          this.emit({ kind: 'tool.start', toolUseId: id, name: t.name, input: t.input }, r);
        }
        if ((u.status === 'completed' || u.status === 'failed') && this.tools.has(id)) {
          this.tools.delete(id);
          const res = acpToolResult(u);
          this.emit({ kind: 'tool.end', toolUseId: id, ok: res.ok, summary: res.summary }, r);
        }
        return;
      }
      case 'usage_update': if (typeof u.used === 'number' && typeof u.size === 'number') this.ctx = { used: u.used, size: u.size }; return;
      case 'available_commands_update':
        this.cmds = (u.availableCommands ?? []).map((c: any) => ({ name: String(c.name), description: String(c.description ?? ''), argumentHint: String(c.input?.hint ?? '') }));
        this.cmdsGot();
        return;
      case 'config_option_update': this.applyConfig(u.configOptions); return;
      case 'current_mode_update': this.agentMode = u.currentModeId ?? this.agentMode; return;
      default: return; // plan·session_info_update·user_message_chunk
    }
  }

  private opt(id: string): ConfigOption | undefined { return this.config.find((o) => o.id === id || o.category === id); }
  private applyConfig(list: unknown) {
    if (!Array.isArray(list)) return;
    this.config = list as ConfigOption[];
    this.model = this.opt('model')?.currentValue ?? this.model;
    this.effort = this.opt('thought_level')?.currentValue ?? null;
    const mode = this.opt('mode')?.currentValue;
    if (mode) this.agentMode = mode;
  }
  private async setConfig(configId: string, value: string) {
    const r = await this.request('session/set_config_option', { sessionId: this.sessionId, configId, value });
    this.applyConfig(r?.configOptions);
  }
  /** slcode 권한 모드 → 에이전트 mode. bypass 는 default 에 slcode 가 모두 허락한다 (agy 는 ACP 에서 yolo 를 거부한다, t3code 기록) */
  private async applyMode(mode: string | null, save = false): Promise<void> {
    const want = mode === 'auto' ? 'auto' : 'default';
    if (this.agentMode !== want) {
      try {
        if (this.hasModes) await this.request('session/set_mode', { sessionId: this.sessionId, modeId: want });
        else if (this.opt('mode')) await this.setConfig('mode', want);
        else if (want === 'auto') throw new Error('auto is not available');
        this.agentMode = want;
      } catch (e) {
        if (want !== 'auto') throw e;
        this.notice(`${this.v.label}에서 자동 승인을 사용할 수 없어 승인 요청으로 전환합니다. ${(e as Error).message}`);
        return this.applyMode('default', true);
      }
    }
    this.mode = mode;
    if (save) this.log.updateMeta({ permissionMode: mode });
  }

  // ---- 승인
  private onPermission(rpcId: number | string, p: any, raw: unknown) {
    const tc = p.toolCall ?? {};
    const options: Option[] = Array.isArray(p.options) ? p.options : [];
    const question = typeof tc.toolCallId === 'string' && tc.toolCallId.startsWith('interaction_');
    // 전체 액세스와 묻지 않는 slcode 도구는 바로 허락 — 질문은 늘 사람에게
    if (!question && (this.mode === 'bypassPermissions' || this.opts.autoAllow?.includes(acpTool(tc).name))) {
      const pick = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind?.startsWith('allow'));
      if (pick) return this.reply(rpcId, { outcome: { outcome: 'selected', optionId: pick.optionId } });
    }
    const requestId = randomUUID().slice(0, 8);
    const t = acpTool(tc);
    // interaction_ 은 승인이 아니라 선택지 질문이다 (t3code AntigravityProtocol 기록) — 화면의 질문 카드(AskUserQuestion 꼴)로
    const name = question ? 'AskUserQuestion' : t.name;
    const input = question
      ? { questions: [{ question: String(tc.title ?? tc.rawInput?.question ?? 'Question'), header: '', multiSelect: false, options: options.map((o) => ({ label: o.name ?? o.optionId, description: '' })) }] }
      : t.input;
    const toolUseId = question ? null : tc.toolCallId ?? null;
    // params 전체는 vendor 에 — ACP 에는 사유 칸이 없다 (ticket approval-reason)
    this.pending.set(requestId, { requestId, toolUseId, name, input, suggestions: [], vendor: p, rpcId, options, question });
    this.emit({ kind: 'approval.requested', requestId, toolUseId, name, input, suggestions: [], vendor: p }, this.rawOn ? raw : undefined);
    this.emit({ kind: 'session.state', state: 'requires_action' });
  }

  approve(requestId: string, decision: ApprovalDecision, opts: ApproveOpts = {}): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    this.emit({ kind: 'approval.resolved', requestId, decision });
    if (this.pending.size === 0 && this.state === 'requires_action') this.emit({ kind: 'session.state', state: 'running' });
    if (decision === 'deny' && opts.interrupt) { this.answer(p, null); void this.interrupt(); return true; }
    let pick: Option | undefined;
    if (p.question) {
      const q = ((p.input as any).questions?.[0]?.question) as string;
      const label = decision === 'allow' ? String((opts.updatedInput as any)?.answers?.[q] ?? '') : '';
      pick = p.options.find((o) => (o.name ?? o.optionId) === label);
    } else if (decision === 'allow') {
      pick = (opts.remember ? p.options.find((o) => o.kind === 'allow_always') : undefined) ?? p.options.find((o) => o.kind === 'allow_once') ?? p.options.find((o) => o.kind?.startsWith('allow'));
    } else pick = p.options.find((o) => o.kind === 'reject_once') ?? p.options.find((o) => o.kind?.startsWith('reject'));
    this.answer(p, pick ?? null);
    return true;
  }
  private answer(p: Pending, pick: Option | null) {
    this.reply(p.rpcId, { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } });
  }
  private cancelPending() {
    for (const [id, p] of this.pending) { this.answer(p, null); this.emit({ kind: 'approval.resolved', requestId: id, decision: 'cancelled' }); }
    this.pending.clear();
  }

  // ---- 턴
  send(text: string, origin: string | null = null, attachments: Attachment[] = [], handoff = '') {
    const key = randomUUID();
    this.turnStart(key, text, origin, attachments); // 턴 중이면 큐에서 꺼낼 때
    text = handoff + text;
    if (this.state === 'idle' && !this.turning) { this.emit({ kind: 'session.state', state: 'running' }); void this.startTurn(text, attachments); }
    else this.queue.push({ key, text, attachments }); // 기동 전·턴 중이면 턴 끝 뒤에
  }

  private async startTurn(text: string, attachments: Attachment[]) {
    await this.ready;
    if (!this.sessionId || this.ended) return;
    this.turning = true;
    if (this.state !== 'running') this.emit({ kind: 'session.state', state: 'running' });
    const prompt: unknown[] = [];
    const inline: string[] = [];
    for (const a of attachments) {
      if (/^image\/(png|jpeg|gif|webp)$/.test(a.mediaType)) prompt.push({ type: 'image', mimeType: a.mediaType, data: a.data });
      else inline.push(`<file name="${a.name}">\n${Buffer.from(a.data, 'base64').toString('utf8')}\n</file>`);
    }
    const body = [...inline, text].filter(Boolean).join('\n\n');
    if (body) prompt.unshift({ type: 'text', text: body });
    const t0 = Date.now();
    try {
      const r = await this.request('session/prompt', { sessionId: this.sessionId, prompt });
      const u = r?.usage;
      const stop = r?.stopReason;
      const ok = stop === 'end_turn' || stop === 'max_tokens' || stop === 'max_turn_requests';
      this.emit({ kind: 'turn.end', ok, error: ok || stop === 'cancelled' ? null : `stopped: ${stop ?? 'unknown'}`, interrupted: stop === 'cancelled', costUsd: null, durationMs: Date.now() - t0,
        // agy 1.5 의 inputTokens 에는 캐시 읽기가 빠져 있다 (t3code adapter 기록) — Claude 의 input 과 같은 뜻
        usage: u ? { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheRead: u.cachedReadTokens ?? 0, cacheWrite: u.cachedWriteTokens ?? 0 } : null }, this.rawOn ? r : undefined);
    } catch (e) {
      if (this.ended) return;
      const auth = isAuth(e);
      this.emit({ kind: 'turn.end', ok: false, error: auth ? `${this.v.label} 로그인이 필요합니다 — 터미널에서 ${this.v.bin} 를 실행해 로그인하세요` : (e as Error).message, ...(auth ? { errorKind: 'auth' as const } : {}),
        interrupted: false, costUsd: null, durationMs: Date.now() - t0, usage: null });
    }
    this.turning = false;
    this.tools.clear();
    this.log.updateMeta({ updatedAt: Date.now() });
    if (this.ended) return;
    this.emit({ kind: 'session.state', state: 'idle' });
    if (this.finalTurn) return;
    const next = this.queue.shift();
    if (next) { this.took(next.key); void this.startTurn(next.text, next.attachments); }
  }

  /** 턴이 도는 동안에만 session/cancel — 턴 뒤 cancel 은 실행 중 명령까지 죽인다 (t3code 기록) */
  async interrupt() {
    this.cancelPending();
    if (this.turning && this.sessionId) this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
  }

  // ---- 설정
  async models(): Promise<ModelsResult> {
    await this.ready.catch(() => {});
    const efforts = (this.opt('thought_level')?.options ?? []).map((o) => o.value);
    return { current: this.model, effort: this.effort, models: (this.opt('model')?.options ?? []).map((o) => ({ value: o.value, displayName: o.name ?? o.value, description: o.description ?? '', ...(o.value === this.model && efforts.length ? { efforts } : {}) })) };
  }
  async setModel(model: string) { await this.ready; await this.setConfig('model', model); this.log.updateMeta({ model }); }
  async setEffort(effort: string) { await this.ready; await this.setConfig('thought_level', effort); this.log.updateMeta({ effort }); }
  async setMode(mode: string) { await this.ready; await this.applyMode(mode, true); }
  /** 화면은 붙을 때 한 번 묻는다 — 첫 목록을 CMDS_WAIT_MS 까지 기다린다 (ticket agy-commands-late A안, agy 1.5.30 은 session/new 응답 12ms 뒤) */
  async commands(): Promise<Command[]> {
    await this.ready.catch(() => {});
    let t: NodeJS.Timeout | undefined;
    await Promise.race([this.cmdsSeen, new Promise<void>((r) => { t = setTimeout(r, CMDS_WAIT_MS); })]);
    clearTimeout(t);
    return this.cmds;
  }
  /** 플랜 한도 — 이 프로세스에서 10분에 한 번까지만 읽고 그사이엔 사본. 낡았으면 뒤에서 새로 받고 지금은 있는 것을 돌려준다 (/usage 는 약 6초) */
  async limits(): Promise<Limits> {
    if (this.v.usageArgs && !this.limFetch && (!this.lim || Date.now() - this.lim.at > LIMITS_TTL_MS)) {
      this.limFetch = this.readUsage().then((value) => { this.lim = { at: Date.now(), value: value ?? this.lim?.value ?? null }; }, () => { this.lim = { at: Date.now(), value: this.lim?.value ?? null }; })
        .finally(() => { this.limFetch = null; });
    }
    return this.lim?.value ?? null;
  }
  private readUsage(): Promise<Limits> {
    return new Promise((resolve) => {
      const proc = spawnAgent(this.v, this.v.usageArgs!, this.cwd, this.opts.env ?? process.env);
      let out = '';
      const timer = setTimeout(() => proc.kill(), 30_000); timer.unref();
      proc.stdout?.setEncoding('utf8').on('data', (d: string) => { out += d; });
      proc.stderr?.resume();
      proc.stdin?.end();
      proc.on('error', () => { clearTimeout(timer); resolve(null); });
      proc.on('close', () => {
        clearTimeout(timer);
        const name = this.opt('model')?.options?.find((o) => o.value === this.model)?.name ?? null;
        try { resolve(agyUsageLimits(JSON.parse(out), name)); } catch { resolve(null); }
      });
    });
  }
  async context(): Promise<ContextUsage> {
    const c = this.ctx; if (!c || !c.size) return null;
    return { tokens: c.used, max: c.size, pct: (c.used / c.size) * 100 };
  }
  /** 세션 구성 창의 system prompt — captureAcp 를 지금 모델마다 한 번 (같은 모델이면 지난 것) */
  private previews = new Map<string, Promise<AcpCapture>>();
  systemPreview(): Promise<AcpCapture> {
    const key = this.model ?? '';
    let p = this.previews.get(key);
    if (!p) {
      p = captureAcp(this.v, { cwd: this.cwd, env: this.opts.env ?? process.env, model: this.model, append: [this.opts.slcode ?? SLCODE_PROMPT, this.opts.family].filter(Boolean).join('\n\n'), mcpServers: this.opts.mcpServers ?? [] });
      this.previews.set(key, p);
      p.catch(() => this.previews.delete(key)); // 실패는 다음에 다시
    }
    return p;
  }
  async sources(): Promise<VendorSources> { return null; }
  async mcp(): Promise<McpStatus[]> { return []; }
  async reconnectMcp(): Promise<McpStatus[]> { throw new Error(`mcp reconnect is not supported for ${this.v.vendor} sessions`); }
  async rewind(): Promise<void> { throw new Error(`rewind is not supported for ${this.v.vendor} sessions`); }

  /** 기동 전·턴 중에 줄 선 턴 수 */
  get queued(): number { return this.queue.length; }

  async close(reason = 'closed', quiet = false) {
    if (this.ended) return;
    this.ended = true;
    this.cancelPending();
    if (this.turning && this.sessionId) this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
    const proc = this.proc;
    const gone = quiet && proc && proc.exitCode === null && proc.signalCode === null ? new Promise((r) => proc.once('exit', r)) : null;
    try { proc?.stdin?.end(); proc?.stdout?.destroy(); proc?.stderr?.destroy(); proc?.kill(); } catch {}
    // 교체 — 새 core 가 같은 대화를 resume 하기 전에 내려가 있게 (상한은 core 의 CLOSE_DEADLINE_MS)
    if (gone) await gone;
    if (!quiet) {
      this.emit({ kind: 'session.exit', reason });
      this.emit({ kind: 'session.state', state: 'exited' });
    }
    this.log.close();
  }
}
