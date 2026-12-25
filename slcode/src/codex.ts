// Codex 어댑터 — 세션 하나 = `codex app-server` 자식 프로세스 하나 (codex-cli 0.159 실측 2026-09-30, ticket agent-core-codex).
// stdio 위 JSON-RPC 를 줄 단위(개행)로 주고받는다. initialize → initialized → thread/start | thread/resume → 턴마다 turn/start.
// 알림을 protocol.ts 의 벤더 중립 이벤트로 정규화하고, 서버→클라이언트 요청(승인·질문)을 approval.requested 로 낸다.
// 권한 모드는 Codex 의 approvalPolicy·sandboxPolicy 로 턴마다 넘긴다 (t3code 선례 안: on-request/workspace-write 가 기본).
import { missingSession } from './handoff.js';
import { codexWindows, windowTokens, selectedWindow, type WindowSettings } from './contextWindow.js';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import type { ApprovalDecision, ApprovalRequest, Attachment, CoreEvent, Limits, LimitWindow, McpStatus, TaskEvent } from './protocol.js';
import { CoreError, ERR } from './protocol.js';
import { AgentSession, effortMisfit, type ApproveOpts, type Command, type ContextUsage, type ModelsResult, type VendorSources } from './base.js';
import type { EventLog } from './eventLog.js';
import { SLCODE_PROMPT } from './prompt.js';
import { codexRollout } from './vendor.js';

export type CodexOptions = {
  log: EventLog;
  /** 공식 모델의 범위별 컨텍스트 상한. custom provider의 한도는 args로 들어온다. */
  contextWindows?: WindowSettings;
  checkModel?: boolean;
  permissionMode?: string | null;
  raw?: boolean;
  env?: NodeJS.ProcessEnv;
  /** 실행 파일 — 기본 PATH 의 codex */
  bin?: string;
  /** app-server 에 덧붙일 인자 — inspect 의 -c openai_base_url (ticket slcode-inspect-codex) */
  args?: string[];
  /** initialize 뒤 thread 를 열기 전에 한 번 — 사용자가 정한 openai_base_url (args 로 덮기 전 값, 없으면 null). 못 읽어도 null 로 부른다 */
  onConfig?: (openaiBaseUrl: string | null) => void;
  /** skills/extraRoots/set 으로 건 skill 폴더 → 에이전트 플러그인 이름 */
  skillRoots?: Map<string, string>;
  /** 다음 사용자 턴에 붙일 플러그인 명령의 보관분을 한 번 꺼낸다 */
  takeCommandContext?: () => string | null;
  /** default 프로필의 짧은 기본 지시. 새 thread에만 보낸다. */
  baseInstructions?: string;
  /** 에이전트 플러그인의 지시문 — 새 thread 의 developerInstructions 에서 SLCODE_PROMPT 뒤에 */
  instructions?: string;
  /** 추가 지침 파일의 글 (contextFiles.extraFiles, ticket custom-context-files) — 새 thread 의 첫 턴 전에 user 역할 메시지로 넣는다(thread/inject_items) */
  context?: string;
  /** 팀 지시 (prompt.familyPrompt, ticket slcode-team-agent) — SLCODE_PROMPT 바로 뒤에 */
  family?: string;
  /** slcode 고정 지시 — 세션 구성에서 끈 절을 뺀 것 (ticket slcode-session-config-session-tab 2차). 없으면 SLCODE_PROMPT 그대로 */
  slcode?: string;
};

/** Codex 는 비용을 주지 않는다 — 공식 가격표(USD / 1M 토큰: 입력·캐시 입력·출력, developers.openai.com 2026-11-29 대조, gpt-5.6-sol 은 2026-11-30 할인 종료 뒤의 정가: ticket slcode-codex-price-after-discount)로 추정한다.
 *  캐시 쓰기는 입력의 1.25배. 272K 넘는 요청의 할증(입력 2배·출력 1.5배)은 요청 단위라 셈하지 않는다. 표에 없는 모델은 null */
const PRICES: Record<string, [number, number, number]> = {
  'gpt-5.6-sol': [5, 0.5, 30],
  'gpt-5.6-terra': [2, 0.2, 12],
  'gpt-5.6-luna': [0.2, 0.02, 1.2],
  'gpt-5.5': [5, 0.5, 30],
};
type TokenCounts = { inputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; outputTokens?: number };
/** inputTokens 는 캐시 읽기·쓰기를 포함하고 outputTokens 는 reasoning 을 포함한다 (rollout token_count 실측) */
export function estimateCostUsd(model: string | null, u: TokenCounts): number | null {
  const p = model ? PRICES[model] : undefined;
  if (!p) return null;
  const cached = u.cachedInputTokens ?? 0, write = u.cacheWriteInputTokens ?? 0;
  const fresh = Math.max(0, (u.inputTokens ?? 0) - cached - write);
  return (fresh * p[0] + cached * p[1] + write * p[0] * 1.25 + (u.outputTokens ?? 0) * p[2]) / 1e6;
}
const tokenDiff = (a: TokenCounts, b: TokenCounts): TokenCounts => ({
  inputTokens: (a.inputTokens ?? 0) - (b.inputTokens ?? 0), cachedInputTokens: (a.cachedInputTokens ?? 0) - (b.cachedInputTokens ?? 0),
  cacheWriteInputTokens: (a.cacheWriteInputTokens ?? 0) - (b.cacheWriteInputTokens ?? 0), outputTokens: (a.outputTokens ?? 0) - (b.outputTokens ?? 0),
});

type Pending = ApprovalRequest & { rpcId: number | string; kind: 'command' | 'file' | 'question' | 'permissions' | 'elicitation' };
type TurnInput = { key: string; text: string; attachments: Attachment[]; handoff: string; mail?: boolean; answering?: boolean };
type Waiter = { res: (v: any) => void; rej: (e: Error) => void };
type Questions = Extract<CoreEvent, { kind: 'question.asked' }>['questions'];
const questionId = (p: { threadId: string; turnId: string }, itemId: string) => `${p.threadId}:${p.turnId}:${itemId}`;

/** 우리 권한 모드 → Codex 의 턴 파라미터 (t3code 의 runtimeMode 매핑 안에서, codex-ref 보고 §7):
 *  default = untrusted + readOnly(명령·편집 모두 묻는다, t3code approval-required), bypassPermissions = never + dangerFullAccess(t3code full-access),
 *  auto = on-request + workspaceWrite(t3code auto-accept-edits) + approvalsReviewer auto_review(승인 요청을 사용자 대신 Codex 의 검토 서브에이전트가 판단 — Claude 의 auto 에 대응, 사용자 결정 2026-10-09).
 *  옛 acceptEdits·plan 은 core 가 resume 때 auto 로 고쳐 써서 오지 않는다 (ticket slcode-permission-modes-three).
 *  approvalsReviewer 는 늘 명시한다 — resume 에서 생략하면 이전 값이 남는다 */
function policyOf(mode: string | null | undefined): { approvalPolicy: unknown; sandboxPolicy: unknown; approvalsReviewer: 'user' | 'auto_review' } {
  const ro = { type: 'readOnly', networkAccess: false };
  const ww = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  switch (mode) {
    case 'auto': return { approvalPolicy: 'on-request', sandboxPolicy: ww, approvalsReviewer: 'auto_review' };
    case 'bypassPermissions': return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
    default: return { approvalPolicy: 'untrusted', sandboxPolicy: ro, approvalsReviewer: 'user' };
  }
}
const sandboxModeOf = (mode: string | null | undefined) => (mode === 'auto' ? 'workspace-write' : mode === 'bypassPermissions' ? 'danger-full-access' : 'read-only');

/** ThreadItem → 도구 이름·입력 (Claude 어휘에 가깝게: 명령은 Bash, 패치는 Edit). 실시간 알림과 가져온 기록(history.ts)이 같이 쓴다 */
export function toolOf(item: any): { name: string; input: unknown } | null {
  switch (item?.type) {
    case 'commandExecution': return { name: 'Bash', input: { command: item.command, cwd: item.cwd } };
    case 'fileChange': return { name: 'Edit', input: { changes: (item.changes ?? []).map((c: any) => ({ path: c.path, kind: c.kind })) } };
    case 'mcpToolCall': return { name: `mcp:${item.server}/${item.tool}`, input: item.arguments ?? {} };
    case 'dynamicToolCall': return { name: item.tool, input: item.arguments ?? {} };
    case 'webSearch': {
      // 복수 검색의 item.query는 첫 검색어에서 잘린다. 페이지 작업의 실제 입력도 action에 있다.
      const a = item.action;
      const queries = a?.type === 'search' && a.queries?.filter((q: string) => q.trim());
      if (queries?.length) return { name: 'WebSearch', input: { queries } };
      if (a?.type === 'openPage' && a.url) return { name: 'WebSearch', input: { url: a.url } };
      if (a?.type === 'findInPage' && a.url) return { name: 'WebSearch', input: { url: a.url, pattern: a.pattern } };
      const query = a?.query?.trim() || item.query?.trim();
      return { name: 'WebSearch', input: query ? { query } : null };
    }
    case 'imageView': return { name: 'Read', input: { path: item.path } };
    default: return null;
  }
}

export function toolResult(item: any): { ok: boolean; summary: string } {
  const status: string = item.status ?? 'completed';
  const ok = status === 'completed' && (item.exitCode == null || item.exitCode === 0) && item.error == null && item.success !== false;
  let summary = '';
  if (item.type === 'commandExecution') summary = item.aggregatedOutput ?? (item.exitCode != null ? `exit ${item.exitCode}` : '');
  else if (item.type === 'fileChange') summary = (item.changes ?? []).map((c: any) => `${c.kind?.type ?? c.kind} ${c.path}`).join('\n'); // kind 는 { type: add|delete|update } (app-server PatchChangeKind)
  else if (item.type === 'mcpToolCall') summary = item.error?.message ?? JSON.stringify(item.result ?? '').slice(0, 400);
  else if (item.type === 'dynamicToolCall') summary = (item.contentItems ?? []).map((c: any) => c.text ?? `[${c.type}]`).join('');
  else summary = status;
  if (status === 'declined') summary = summary || 'declined';
  return { ok, summary: String(summary ?? '').slice(0, 400) };
}

/** collabAgentToolCall(부모 쪽 서브에이전트 항목) → task 이벤트 — 끝난 알림엔 status 만 실린다 */
export function collabTask(it: any, phase: 'started' | 'ended'): TaskEvent {
  return { kind: 'task', phase, taskId: it.id, toolUseId: it.id, description: it.prompt ?? '', agentType: it.model ?? null, background: false, summary: null, lastTool: null, status: phase === 'ended' ? (it.status === 'failed' ? 'failed' : 'completed') : null, usage: null };
}

/** codexErrorInfo 가 인증 실패인가 — unauthorized 이거나 HTTP 401 을 실은 변형 (httpConnectionFailed 등, codex-cli 0.159 스키마) */
export function isAuthError(info: unknown): boolean {
  if (info === 'unauthorized') return true;
  return !!info && typeof info === 'object' && Object.values(info).some((v: any) => v?.httpStatusCode === 401);
}

const isoOf = (secs: number | null | undefined) => (secs ? new Date(secs * 1000).toISOString() : null);
const INIT = { clientInfo: { name: 'slcode', title: null, version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } };

/** app-server 자식 — 실행 파일은 옵션 → SLCODE_CODEX_BIN(테스트의 가짜 서버, 공백으로 인자 분리) → PATH 의 codex */
function spawnAppServer(spec: string | undefined, cwd: string, env: NodeJS.ProcessEnv, args: string[] = []): ChildProcess {
  const [bin, ...pre] = (spec ?? process.env.SLCODE_CODEX_BIN ?? 'codex').split(' ');
  return spawn(bin, [...pre, ...(pre.length ? [] : ['app-server']), ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** app-server 실행 파일이 뜨는지 — 띄워 보고 곧바로 내린다. 뜨면 null, 못 뜨면 사유. 벤더 전환(session.setVendor)이 codex 로 가기 전에 본다 */
export function codexRunnable(env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try { proc = spawnAppServer(undefined, process.cwd(), env); } catch (e) { resolve((e as Error).message); return; }
    proc.once('spawn', () => { proc.kill(); resolve(null); });
    proc.once('error', (e) => resolve(e.message));
  });
}

/** config/read 의 층들에서 사용자가 정한 openai_base_url — 우리가 -c 로 준 층(sessionFlags)은 뺀다. 층은 우선순위가 높은 것부터 온다 (codex-cli 0.159 실측) */
export function userBaseUrl(layers: unknown): string | null {
  if (!Array.isArray(layers)) return null;
  for (const l of layers) if (l?.name?.type !== 'sessionFlags' && typeof l?.config?.openai_base_url === 'string' && l.config.openai_base_url.trim()) return l.config.openai_base_url;
  return null;
}

/** app-server 를 잠깐 띄워 thread/read(includeTurns) 로 그 thread 의 턴들을 받고 내린다 — `slcode import` 가 이전 대화를 옮길 때 (세션 프로세스와 따로) */
export function readThread(id: string, cwd: string): Promise<any[]> {
  return withAppServer(cwd, process.env, async (request) => (await request('thread/read', { threadId: id, includeTurns: true }))?.thread?.turns ?? []);
}

/** app-server 를 잠깐 띄워 고를 수 있는 모델 목록만 받고 내린다 — 모델 메뉴가 기억해 둘 목록 (modelCache.prefetchModels, ticket slcode-model-switch-wait) */
export function codexModelList(env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<ModelsResult['models']> {
  return withAppServer(cwd, env, async (request) => codexModels((await request('model/list', {}))?.data ?? []), signal);
}

/** model/list 의 data → 모델 메뉴의 꼴. 숨은 모델은 뺀다 */
function codexModels(data: any[]): ModelsResult['models'] {
  return data.filter((m) => !m.hidden).map((m) => ({ value: m.id, resolvedModel: m.model, displayName: m.displayName, description: m.description ?? '', efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort ?? e) }));
}

/** app-server 를 띄워 initialize 한 뒤 fn 의 요청들을 하고 내린다 (세션 프로세스와 따로). signal 이면 그때 내린다 */
async function withAppServer<T>(cwd: string, env: NodeJS.ProcessEnv, fn: (request: (method: string, params: unknown) => Promise<any>) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const proc = spawnAppServer(undefined, cwd, env);
  const waits = new Map<number, Waiter>();
  let n = 0;
  const fail = (e: Error) => { for (const w of waits.values()) w.rej(e); waits.clear(); };
  proc.on('error', fail); // PATH 에 codex 가 없다 (ENOENT)
  proc.stdin?.on('error', () => {}); // 그때 쓴 줄의 EPIPE — 실패는 위 fail 이 알린다
  proc.on('exit', () => fail(new Error('codex exited')));
  proc.stderr?.resume();
  readline.createInterface({ input: proc.stdout! }).on('line', (line) => {
    let m: any; try { m = JSON.parse(line); } catch { return; }
    const w = m.method === undefined ? waits.get(m.id) : undefined;
    if (w) { waits.delete(m.id); m.error ? w.rej(new Error(m.error.message ?? JSON.stringify(m.error))) : w.res(m.result); }
  });
  const request = (method: string, params: unknown) => new Promise<any>((res, rej) => { waits.set(++n, { res, rej }); proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  const stop = () => fail(new Error('stopped'));
  signal?.addEventListener('abort', stop);
  try {
    if (signal?.aborted) throw new Error('stopped');
    await request('initialize', INIT);
    proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n');
    return await fn(request);
  } finally { signal?.removeEventListener('abort', stop); proc.removeAllListeners('exit'); proc.stdin?.end(); proc.kill(); }
}

export class CodexSession extends AgentSession {
  private proc: ChildProcess | null = null;
  private rpcId = 0;
  private waits = new Map<number, Waiter>();
  private pending = new Map<string, Pending>();
  // null 은 이미 전송 중이거나 전송한 질문. 같은 항목 알림이 다시 와도 열지 않는다.
  private questions = new Map<string, Questions | null>();
  private threadId: string | null;
  private turnId: string | null = null;
  private queue: TurnInput[] = [];
  /** /compact 로 우리가 시킨 압축이 진행 중 — contextCompaction 항목을 manual 로 표시하기 위해 */
  private compacting = false;
  private ended = false;
  private mode: string | null;
  private lastUsage: any = null;
  // 추정 비용 — Claude 의 total_cost_usd 처럼 프로세스 누계. 이번 턴에 값을 매긴 사용량이 없으면 turn.end 는 null
  private costUsd = 0;
  private turnPriced = false;
  /** 진행 중 턴의 마지막 error 알림(willRetry false) — turn/completed 의 turn.error 가 비었을 때의 대체 */
  private turnError: any = null;
  private prevTotal: TokenCounts | null = null;
  private lastLimits: any = null;
  private modelList: any[] | null = null; // model/list 는 한 번만 — 목록은 세션 중 바뀌지 않는다
  private windows: ReturnType<typeof codexWindows> = new Map();
  private windowUp?: number;
  private streamed = new Set<string>();
  private ready: Promise<void>;
  private opts: CodexOptions;

  constructor(opts: CodexOptions) {
    super(opts.log, opts.raw);
    this.opts = opts;
    this.threadId = opts.log.meta.vendorSessionId;
    for (const { ev } of opts.log.all) {
      if (ev.kind === 'question.asked') this.questions.set(ev.requestId, ev.questions);
      if (ev.kind === 'question.answered') this.questions.set(ev.requestId, null);
    }
    this.mode = opts.permissionMode ?? opts.log.meta.permissionMode ?? null;
    this.ready = this.start();
  }

  pendingApprovals(): ApprovalRequest[] {
    return [...this.pending.values()].map(({ rpcId: _i, kind: _k, ...p }) => p);
  }

  // ---- 프로세스·RPC
  private async start() {
    const proc = spawnAppServer(this.opts.bin, this.cwd, this.opts.env ?? process.env, this.opts.args);
    this.proc = proc;
    proc.stderr?.on('data', () => {}); // 진단 출력은 버린다 (ponytail: 필요하면 파일로)
    readline.createInterface({ input: proc.stdout! }).on('line', (line) => { if (this.proc === proc) this.onLine(line); });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return; // reopen 이 내린 옛 프로세스
      for (const w of this.waits.values()) w.rej(new Error('codex exited')); this.waits.clear();
      if (!this.ended) { this.emit({ kind: 'session.exit', reason: `codex exited (${code})` }); this.emit({ kind: 'session.state', state: 'exited' }); }
    });
    try {
      const init = await this.request('initialize', INIT);
      this.notify('initialized', {});
      let config: { layers?: unknown; config?: { model?: string; model_provider?: string } } | undefined;
      if (this.opts.onConfig || !this.model) {
        try { config = await this.request('config/read', { includeLayers: true, cwd: this.cwd }); } catch {}
        this.opts.onConfig?.(userBaseUrl(config?.layers));
      }
      if (this.opts.checkModel && this.model) {
        await this.loadModels();
        if (this.modelList && !this.listed().models.some((m) => m.value === this.model)) {
          this.notice(`기억한 모델 ${this.model}이 없어 Codex 기본 모델로 시작합니다.`);
          this.model = null;
          this.log.updateMeta({ model: null });
        }
        this.opts.checkModel = false;
      }
      this.windows.clear();
      if (!this.log.meta.provider && (!config?.config?.model_provider || config.config.model_provider === 'openai')) {
        const env = this.opts.env ?? process.env;
        const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
        this.windows = codexWindows(home);
      }
      // 명시하지 않은 모델은 설정, 그 뒤 model/list의 기본 모델 순으로 본다. 모델 선택 자체는 Codex에 맡긴다.
      let target = this.model ?? config?.config?.model;
      if (!target && this.windows.size) {
        await this.loadModels();
        const def = this.modelList?.find((m) => m.isDefault);
        target = def?.model ?? def?.id;
      }
      this.windowUp = this.windowFor(target, this.opts.contextWindows);
      // 에이전트 플러그인 skill — 프로세스에 걸리는 값이라 다시 띄우면(reopen) 다시 건다. 못 걸어도 세션은 뜬다
      if (this.opts.skillRoots?.size) {
        try { await this.request('skills/extraRoots/set', { extraRoots: [...this.opts.skillRoots.keys()] }); }
        catch (e) { this.notice(`플러그인 skill 을 싣지 못했습니다: ${(e as Error).message}`); }
      }
      const developerInstructions = [this.opts.slcode ?? SLCODE_PROMPT, this.opts.family, this.opts.instructions?.trim()].filter(Boolean).join('\n\n');
      const instructions = { baseInstructions: this.opts.baseInstructions, developerInstructions };
      const pol = policyOf(this.mode);
      const base = { cwd: this.cwd, approvalPolicy: pol.approvalPolicy, approvalsReviewer: pol.approvalsReviewer, sandbox: sandboxModeOf(this.mode), ...(this.model ? { model: this.model } : {}),
        ...(this.windowUp ? { config: { model_context_window: this.windowUp } } : {}) };
      let r: any = null;
      if (this.threadId) {
        // rollout 이 지워졌으면(not found) 새 thread 로 — t3code 와 같은 대체 (codex-ref §2)
        try { r = await this.request('thread/resume', { threadId: this.threadId, ...base, excludeTurns: true }); }
        // 지난 턴이 있던 세션만 알린다 — 턴 없는 thread 는 rollout 이 없어 늘 여기로 온다(0.5.8 까지 thread/start 의 id 를 바로 남겼다). 죽은 id 는 지운다 (ticket slcode-resume-empty-claude)
        catch (e) {
          if (!/not found|no rollout/i.test((e as Error).message)) throw e;
          if (!missingSession(this.log)) {
            if (this.log.all.some((x) => x.ev.kind === 'turn.end')) this.notice(`이전 Codex 대화(thread ${this.threadId})를 찾지 못해 새 대화로 시작합니다 — 위의 지난 턴은 모델이 기억하지 못합니다`);
            this.log.updateMeta({ vendorSessionId: null });
          }
        }
      }
      // slcode import --fork — 원본은 두고 갈라 낸 새 thread 로 (원본이 없으면 새 thread 로 대체하지 않고 실패)
      // slcode 고정 지시는 새 thread 에만 — default는 기본 지시도 교체한다 (ticket slcode-append-system-prompt, 사용자 결정 2026-10-17: 새 세션부터).
      // 에이전트 플러그인의 지시문은 그 뒤에 (ticket slcode-agent-plugin-codex)
      // slcode fork 의 복제 지점(meta.forkAt)이 있으면 그 turn 까지만
      if (!r && this.log.meta.forkFrom) r = await this.request('thread/fork', { threadId: this.log.meta.forkFrom, ...base, ...instructions, excludeTurns: true, ...(this.log.meta.forkAt ? { lastTurnId: this.log.meta.forkAt } : {}) });
      const fresh = !r;
      r ??= await this.request('thread/start', { ...base, ...instructions });
      // 추가 지침 파일 — developer 역할(developerInstructions)이 아니라 Codex 가 AGENTS.md 를 싣는 것과 같은 user 역할 메시지로. 대화 기록(rollout)에 남아 resume 에도 있고,
      // 압축 뒤에도 user 메시지로 남는다(codex-cli 0.172 실측 2026-12-12). 화면 알림은 오지 않는다. 새 thread 면 넣고, resume·fork 면 rollout 에 같은 글이 없을 때만
      // (글이 바뀌었다 — 일반 Claude Code 의 CLAUDE.md 와 같은 규칙, 사용자 2026-12-13). rollout 을 찾지 못하면 넣지 않는다. 못 넣어도 세션은 뜬다
      if (this.opts.context?.trim() && (fresh || this.rolloutLacks(r.thread.id, this.opts.context.trim()))) {
        try { await this.request('thread/inject_items', { threadId: r.thread.id, items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: this.opts.context.trim() }] }] }); }
        catch (e) { this.notice(`추가 지침 파일을 싣지 못했습니다: ${(e as Error).message}`); }
      }
      this.threadId = r.thread.id;
      // thread/start 의 thread 는 첫 turn/start 전까지 rollout 이 없어 다시 띄우면 thread/resume 이 not found 다 — 첫 턴을 보낸 뒤에 남긴다.
      // thread/fork 는 rollout 을 바로 쓴다 (codex-cli 0.165 실측 2026-11-08, ticket slcode-resume-empty-claude)
      if (!fresh) this.log.updateMeta({ vendorSessionId: r.thread.id });
      this.model ??= r.model ?? null;
      this.effort ??= r.reasoningEffort ?? null;
      if (this.log.meta.effort) await this.fitEffort(r.reasoningEffort ?? null);
      this.emit({ kind: 'session.ready', vendor: 'codex', model: this.model ?? r.model, cwd: r.cwd ?? this.cwd, vendorSessionId: r.thread.id, permissionMode: this.mode ?? 'default',
        tools: [], skills: [], plugins: [], mcp: [], slashCommands: [], agents: [], version: String(init?.userAgent ?? '').match(/\/(\S+)/)?.[1] ?? null }, this.rawOn ? r : undefined);
      this.emit({ kind: 'session.state', state: 'idle' });
      const next = this.queue.shift(); // 기동 전에 온 턴 (첫 프롬프트·우편)
      if (next) { this.took(next.key); void this.startTurn(next); }
    } catch (e) {
      this.emit({ kind: 'error', message: `codex start failed: ${(e as Error).message}` });
      this.emit({ kind: 'session.exit', reason: 'codex start failed' });
      this.emit({ kind: 'session.state', state: 'exited' });
    }
  }

  private write(o: unknown) { this.proc?.stdin?.write(JSON.stringify(o) + '\n'); }
  private notify(method: string, params: unknown) { this.write({ jsonrpc: '2.0', method, params }); }
  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.rpcId;
    return new Promise((res, rej) => { this.waits.set(id, { res, rej }); this.write({ jsonrpc: '2.0', id, method, params }); });
  }
  private reply(id: number | string, result: unknown) { this.write({ jsonrpc: '2.0', id, result }); }

  private onLine(line: string) {
    let m: any; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
      const w = this.waits.get(m.id); this.waits.delete(m.id);
      if (w) m.error ? w.rej(new Error(m.error.message ?? JSON.stringify(m.error))) : w.res(m.result);
      return;
    }
    if (m.id !== undefined && m.method) return this.onServerRequest(m.id, m.method, m.params ?? {});
    if (m.method) this.onNotification(m.method, m.params ?? {}, m);
  }

  // ---- 알림 → 이벤트
  private onNotification(method: string, p: any, raw: unknown) {
    const r = this.rawOn ? raw : undefined;
    // 서브에이전트(multi-agent)는 자식 thread 로 뜬다 — 다른 threadId 의 알림은 본문에 섞지 않는다 (ponytail: 자식 thread 의 중첩 표시는 후속; 부모 쪽 collabAgentToolCall 만 task 로)
    if (typeof p?.threadId === 'string' && this.threadId && p.threadId !== this.threadId) return;
    // 0.177.3 은 started·completed 양쪽에 같은 질문을 싣는다. text 는 질문과 선택지를 글머리표로 반복한 것이다.
    if (method === 'item/started' || method === 'item/completed') {
      const it = p.item;
      if (it?.type === 'agentMessage' && it.delivery === 'async' && Array.isArray(it.questions) && it.questions.length) {
        const requestId = questionId(p, it.id);
        if (!this.questions.has(requestId)) {
          this.questions.set(requestId, it.questions);
          this.emit({ kind: 'question.asked', requestId, questions: it.questions }, r);
        }
        return;
      }
    }
    switch (method) {
      case 'item/agentMessage/delta':
        if (this.questions.size && this.questions.has(questionId(p, p.itemId))) return;
        this.streamed.add(p.itemId); this.emit({ kind: 'text.delta', text: p.delta }, r); return;
      case 'item/reasoning/textDelta': case 'item/reasoning/summaryTextDelta': this.emit({ kind: 'thinking.delta', text: p.delta }, r); return;
      case 'item/started': {
        const it = p.item; const t = toolOf(it);
        if (t) this.emit({ kind: 'tool.start', toolUseId: it.id, name: t.name, input: t.input }, r);
        else if (it?.type === 'collabAgentToolCall') this.emit(collabTask(it, 'started'), r);
        return;
      }
      case 'item/completed': {
        const it = p.item; const t = toolOf(it);
        if (t) {
          // Codex 웹 작업은 시작할 때 action이 other이고 완료할 때 실제 입력이 온다.
          const input = it.type === 'webSearch' && t.input ? { input: t.input } : {};
          this.emit({ kind: 'tool.end', toolUseId: it.id, ...toolResult(it), ...input }, r);
        } else if (it?.type === 'agentMessage' && it.text && !this.streamed.has(it.id)) this.emit({ kind: 'text.delta', text: it.text }, r); // 델타 없이 완성본만 온 경우
        else if (it?.type === 'contextCompaction') { this.emit({ kind: 'context.compacted', trigger: this.compacting ? 'manual' : 'auto', preTokens: null }, r); this.compacting = false; }
        else if (it?.type === 'collabAgentToolCall') this.emit(collabTask(it, 'ended'), r);
        return;
      }
      case 'thread/tokenUsage/updated': {
        const t = p.tokenUsage; this.lastUsage = t;
        // 비용은 total 이 늘어난 만큼 — 같은 total 이 다시 와도 0 이다. 처음 받은 것은 last 만 새 것으로 본다 (resume 한 thread 의 total 엔 이전 사용량이 들어 있을 수 있다)
        if (t?.total) {
          const c = estimateCostUsd(this.model, tokenDiff(t.total, this.prevTotal ?? tokenDiff(t.total, t.last ?? {})));
          if (c != null) { this.costUsd += c; this.turnPriced = true; }
          this.prevTotal = t.total;
        }
        return;
      }
      case 'account/rateLimits/updated': this.lastLimits = p.rateLimits; return;
      case 'thread/compacted': this.emit({ kind: 'context.compacted', trigger: 'manual', preTokens: null }, r); return;
      case 'turn/started': this.turnId = p.turn?.id ?? this.turnId; return;
      case 'turn/completed': {
        const turn = p.turn ?? {};
        const u = this.lastUsage?.last;
        const err = turn.status === 'failed' ? turn.error ?? this.turnError : null;
        this.emit({ kind: 'turn.end', ok: turn.status === 'completed', error: err ? err.message ?? 'failed' : turn.status === 'failed' ? 'failed' : null, ...(err ? { errorKind: isAuthError(err.codexErrorInfo) ? 'auth' : null } : {}),
          interrupted: turn.status === 'interrupted', costUsd: this.turnPriced ? this.costUsd : null, durationMs: turn.durationMs ?? null,
          usage: u ? { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheRead: u.cachedInputTokens ?? 0, cacheWrite: u.cacheWriteInputTokens ?? 0 } : null,
          uuid: turn.id ?? this.turnId }, r); // turn id — 다시 import 할 때 이어 붙일 기준 (history.ts)
        this.turnId = null; this.turnPriced = false; this.turnError = null;
        this.log.updateMeta({ updatedAt: Date.now() });
        if (this.state !== 'exited') this.emit({ kind: 'session.state', state: 'idle' });
        if (this.finalTurn) return;
        const next = this.queue.shift();
        if (next) { this.took(next.key); void this.startTurn(next); }
        return;
      }
      case 'error':
        // 재시도 중(willRetry) 알림은 오류 줄로 남기지 않는다 — 인증 실패면 "Reconnecting... N/5" 가 10줄 쌓였다 (codex-cli 0.159 실측 2026-10-15).
        // 진행 중 턴의 마지막 오류는 turn/completed 가 같은 문구를 turn.error 로 실어 오므로 turn.end 로만 낸다
        if (p.willRetry) return;
        if (p.turnId && p.turnId === this.turnId) { this.turnError = p.error ?? null; return; }
        this.emit({ kind: 'error', message: p.error?.message ?? 'error' }, r); return;
      // auto(auto_review) 의 검토 결과 — started 와 guardianWarning 은 같은 내용의 앞뒤라 버린다 (codex-cli 0.159 실측 2026-10-09)
      case 'item/autoApprovalReview/completed': {
        const a = p.action ?? {};
        const action = a.command ?? a.argv?.join(' ') ?? a.files?.join(', ') ?? a.target ?? (a.toolName ? `mcp:${a.server}/${a.toolName}` : a.reason ?? a.type ?? '');
        this.emit({ kind: 'review', toolUseId: p.targetItemId ?? null, decision: p.review?.status, risk: p.review?.riskLevel ?? null, action, rationale: p.review?.rationale ?? null }, r);
        return;
      }
      default: return;
    }
  }

  /** 비동기 질문은 이미 accepted 로 끝난 도구 호출이다. 같은 thread 에 새 사용자 입력으로 답한다. */
  async answer(requestId: string, answers: string[]): Promise<boolean> {
    await this.ready;
    const qs = this.questions.get(requestId);
    if (!qs) return false;
    const threadId = this.threadId;
    if (!threadId || this.ended || this.state === 'exited' || !requestId.startsWith(`${threadId}:`)) throw new CoreError(ERR.notLive, '질문을 보낸 대화에 연결할 수 없습니다');
    if (!Array.isArray(answers) || answers.length !== qs.length || !answers.every(a => typeof a === 'string' && a.trim())) throw new CoreError(ERR.badRequest, '각 질문에 답을 입력해 주세요');
    const callId = requestId.split(':').slice(2).join(':');
    const text = `Answers to request_user_input_async (${callId})\n` + qs.map((q, i) => `${i + 1}. ${q.title}\n${answers[i]}`).join('\n');
    this.questions.set(requestId, null); // 두 창에서 동시에 답해도 하나만 보낸다
    try {
      const expectedTurnId = this.turnId;
      let start = this.state === 'idle';
      if (!start) {
        if (!expectedTurnId) throw new CoreError(ERR.badRequest, '턴을 시작하고 있습니다. 잠시 후 다시 시도해 주세요');
        try {
          await this.request('turn/steer', { threadId, expectedTurnId, input: [{ type: 'text', text, text_elements: [] }] });
        } catch (e) {
          // 전송 중 턴 종료와 경합한 명시적 거절만 새 턴으로 보낸다. 결과가 불분명하면 재전송하지 않는다.
          if ((e as Error).message !== 'no active turn to steer' || this.state !== 'idle') throw e;
          start = true;
        }
      }
      if (start) {
        this.turnStart(requestId, answers.join('\n'), '답변', []);
        this.emit({ kind: 'session.state', state: 'running' });
        await this.startTurn({ key: requestId, text, attachments: [], handoff: '', answering: true });
      }
    } catch (e) {
      this.questions.set(requestId, qs);
      throw e;
    }
    this.emit({ kind: 'question.answered', requestId, answers });
    return true;
  }

  // ---- 서버 요청 → 승인
  private onServerRequest(id: number | string, method: string, p: any) {
    const requestId = randomUUID().slice(0, 8);
    // params 전체는 vendor 에 남기고 reason 은 화면용 칸으로 (ticket approval-reason)
    const put = (kind: Pending['kind'], name: string, toolUseId: string | null, input: unknown) => {
      const req: ApprovalRequest = { requestId, toolUseId, name, input, suggestions: [], vendor: p, ...(typeof p?.reason === 'string' && p.reason ? { reason: p.reason } : {}) };
      this.pending.set(requestId, { ...req, rpcId: id, kind });
      this.emit({ kind: 'approval.requested', ...req });
      this.emit({ kind: 'session.state', state: 'requires_action' });
    };
    switch (method) {
      case 'item/commandExecution/requestApproval': case 'execCommandApproval':
        return put('command', 'Bash', p.itemId ?? null, { command: p.command, cwd: p.cwd });
      case 'item/fileChange/requestApproval': case 'applyPatchApproval':
        return put('file', 'Edit', p.itemId ?? null, { ...(p.grantRoot ? { grantRoot: p.grantRoot } : {}) });
      case 'item/tool/requestUserInput':
        // AskUserQuestion 과 같은 꼴로 — 프런트의 질문 카드가 그대로 쓴다. 답은 updatedInput.answers {질문문: '답'} 로 돌아온다
        return put('question', 'AskUserQuestion', p.itemId ?? null, { questions: (p.questions ?? []).map((q: any) => ({ id: q.id, question: q.question, header: q.header, multiSelect: false, options: (q.options ?? []).map((o: any) => ({ label: o.label, description: o.description })) })) });
      case 'item/permissions/requestApproval':
        return put('permissions', 'Permissions', p.itemId ?? null, { permissions: p.permissions, cwd: p.cwd });
      case 'mcpServer/elicitation/request':
        return put('elicitation', 'Elicitation', null, p);
      default:
        this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `unsupported server request ${method}` } });
    }
  }

  approve(requestId: string, decision: ApprovalDecision, opts: ApproveOpts = {}): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    this.emit({ kind: 'approval.resolved', requestId, decision });
    if (this.pending.size === 0 && this.state === 'requires_action') this.emit({ kind: 'session.state', state: 'running' });
    // deny + interrupt — 취소로 답하고(명령·편집은 cancel: 거절 + 턴 중단) 턴을 끊는다 (ticket slcode-question-esc-chat)
    if (decision === 'deny' && opts.interrupt) { this.respond(p, 'cancelled'); void this.interrupt(); return true; }
    this.respond(p, decision, opts);
    return true;
  }

  private respond(p: Pending, decision: ApprovalDecision | 'cancelled', opts: ApproveOpts = {}) {
    const allow = decision === 'allow';
    switch (p.kind) {
      case 'command': case 'file':
        return this.reply(p.rpcId, { decision: decision === 'cancelled' ? 'cancel' : allow ? (opts.remember ? 'acceptForSession' : 'accept') : 'decline' });
      case 'question': {
        const qs = ((p.input as any)?.questions ?? []) as { id: string; question: string }[];
        const given = (opts.updatedInput as any)?.answers ?? {};
        const answers: Record<string, { answers: string[] }> = {};
        for (const q of qs) { const a = allow ? given[q.question] ?? '' : ''; answers[q.id] = { answers: a ? String(a).split(', ') : [] }; }
        return this.reply(p.rpcId, { answers });
      }
      case 'permissions':
        return this.reply(p.rpcId, allow ? { permissions: (p.input as any).permissions ?? {}, scope: opts.remember ? 'session' : 'turn' } : { permissions: {}, scope: 'turn' });
      case 'elicitation':
        return this.reply(p.rpcId, { action: allow ? 'accept' : 'cancel', content: null });
    }
  }

  private cancelPending(reason: string) {
    for (const [id, p] of this.pending) { this.respond(p, 'cancelled'); this.emit({ kind: 'approval.resolved', requestId: id, decision: 'cancelled' }); }
    this.pending.clear();
    void reason;
  }

  // ---- 턴
  send(text: string, origin: string | null = null, attachments: Attachment[] = [], handoff = '') {
    const key = randomUUID();
    this.turnStart(key, text, origin, attachments); // 턴 중이면 큐에서 꺼낼 때
    const turn = { key, text, attachments, handoff, mail: origin === 'mail' };
    if (this.state === 'idle') { this.emit({ kind: 'session.state', state: 'running' }); void this.startTurn(turn); }
    else this.queue.push(turn); // 진행 중이면 turn/completed 뒤에
  }

  /** rollout 에 이 글이 없는가 — 찾지 못하면 false (넣지 않는다) */
  private rolloutLacks(threadId: string, text: string): boolean {
    const env = this.opts.env ?? process.env, file = codexRollout(threadId, env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex'));
    if (!file) return false;
    try { return !fs.readFileSync(file, 'utf8').includes(JSON.stringify(text).slice(1, -1)); } catch { return false; }
  }

  private async startTurn({ text, attachments, handoff, mail, answering }: TurnInput) {
    await this.ready;
    if (!this.threadId || this.ended) {
      if (answering) throw new CoreError(ERR.notLive, 'session closed');
      return;
    }
    if (this.state !== 'running') this.emit({ kind: 'session.state', state: 'running' });
    if (!handoff && text.trim() === '/compact' && !attachments.length) {
      // 압축은 Codex 안에서 한 턴으로 돈다 (turn/started → contextCompaction 항목 → turn/completed, 2026-10-01 실측) — 나머지는 기존 매핑
      this.compacting = true;
      try { await this.request('thread/compact/start', { threadId: this.threadId }); }
      catch (e) { this.compacting = false; this.emit({ kind: 'turn.end', ok: false, error: (e as Error).message, interrupted: false, costUsd: null, durationMs: null, usage: null }); if (this.state !== 'exited') this.emit({ kind: 'session.state', state: 'idle' }); }
      return;
    }
    const input: unknown[] = [];
    const inline: string[] = [];
    for (const a of attachments) {
      if (/^image\/(png|jpeg|gif|webp)$/.test(a.mediaType)) input.push({ type: 'image', url: `data:${a.mediaType};base64,${a.data}` });
      else inline.push(`<file name="${a.name}">\n${Buffer.from(a.data, 'base64').toString('utf8')}\n</file>`);
    }
    const pol = policyOf(this.mode);
    try {
      // 화면이 짧은 이름을 전체 이름으로 넓힌다. 첨부·핸드오프를 붙이기 전 첫 낱말만 보고 원문은 그대로 보낸다.
      const slash = /^\s*\/(\S+:\S+)/.exec(text)?.[1].toLowerCase();
      if (slash) {
        const hit = (await this.pluginSkills()).find((s) => s.command.toLowerCase() === slash);
        if (this.ended) return;
        if (hit) input.push({ type: 'skill', name: hit.name, path: hit.path });
      }
      // 턴 기록·skill 판정은 원문 그대로 두고, 실제 사용자 입력에만 명령 보관분을 붙인다.
      const command = !mail && !answering && this.opts.takeCommandContext?.();
      const body = [...inline, handoff + (command ? `${command}\n\n` : '') + text].filter(Boolean).join('\n\n');
      if (body) input.unshift({ type: 'text', text: body, text_elements: [] });
      const r = await this.request('turn/start', { threadId: this.threadId, input, ...pol, ...(this.model ? { model: this.model } : {}), ...(this.effort ? { effort: this.effort } : {}) });
      if (this.state !== 'idle') this.turnId = r?.turn?.id ?? this.turnId;
      if (this.log.meta.vendorSessionId !== this.threadId) this.log.updateMeta({ vendorSessionId: this.threadId }); // rollout 은 turn/start 응답 때 이미 있다
    } catch (e) {
      this.emit({ kind: 'turn.end', ok: false, error: (e as Error).message, interrupted: false, costUsd: null, durationMs: null, usage: null });
      if (this.state !== 'exited') this.emit({ kind: 'session.state', state: 'idle' });
      if (answering) throw e;
    }
  }

  async interrupt() {
    this.cancelPending('interrupted');
    if (this.threadId && this.turnId) { try { await this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }); } catch {} }
  }

  // ---- 설정
  private async loadModels() {
    if (!this.modelList) { try { this.modelList = (await this.request('model/list', {}))?.data ?? []; } catch { this.modelList = null; } }
  }
  async models(): Promise<ModelsResult> {
    await this.ready;
    await this.loadModels();
    return this.listed();
  }
  private listed(): ModelsResult {
    return { current: this.model, effort: this.effort, models: codexModels(this.modelList ?? []) };
  }
  /** 기동 때 meta.effort 가 지금 모델에 없으면 알리고 thread 의 effort(벤더 기본)로 — 기동 전에 온 턴을 보내기 전에 (effortMisfit) */
  private async fitEffort(fallback: string | null) {
    await this.loadModels();
    const fit = this.effort ? effortMisfit(this.listed(), this.effort) : null;
    if (!fit) return;
    this.notice(`effort ${this.effort} 는 ${this.model} 모델에서 쓸 수 없습니다 (${fit.join('|')}) — 벤더 기본 effort 로 돕니다`);
    this.effort = fallback;
    this.log.updateMeta({ effort: null });
  }
  async setModel(model: string) { this.model = model; this.log.updateMeta({ model }); }
  private windowFor(model: string | undefined, windows?: WindowSettings) {
    if (!model) return;
    const range = this.windows.get(model);
    return range ? windowTokens('codex', range, selectedWindow(windows, model)) : undefined;
  }
  windowInfo() {
    const model = this.model;
    const range = model && this.windows.get(model);
    return model && range ? { model, ...range } : null;
  }
  windowChanged(windows = this.opts.contextWindows) {
    return this.state === 'idle' && this.model !== null && this.windowFor(this.model, windows) !== this.windowUp;
  }
  async setEffort(effort: string) { this.effort = effort; this.log.updateMeta({ effort }); }
  async setMode(mode: string) { this.mode = mode; this.log.updateMeta({ permissionMode: mode }); }
  // extra root 의 skill 은 pluginId 가 null 이다. <root>/<skill>/SKILL.md 경로로 현재 세션의 플러그인만 고른다 (codex-cli 0.177.3).
  private async pluginSkills() {
    const roots = this.opts.skillRoots;
    if (!roots?.size) return [];
    const { data } = await this.request('skills/list', { cwds: [this.cwd] });
    const skills: { name: string; path: string; description: string; enabled: boolean }[] = data[0]?.skills ?? [];
    return skills.flatMap((s) => {
      const plugin = roots.get(path.dirname(path.dirname(s.path)));
      return plugin && s.enabled ? [{ ...s, command: `${plugin}:${s.name}` }] : [];
    });
  }
  async commands(): Promise<Command[]> {
    await this.ready;
    const commands = [{ name: 'compact', description: '컨텍스트를 압축한다', argumentHint: '' }];
    try {
      for (const s of await this.pluginSkills()) commands.push({ name: s.command, description: s.description, argumentHint: '' });
    } catch (e) { this.notice(`플러그인 skill 목록을 읽지 못했습니다: ${(e as Error).message}`); }
    return commands;
  }
  async limits(): Promise<Limits> {
    if (!this.lastLimits) { try { this.lastLimits = (await this.request('account/rateLimits/read', {}))?.rateLimits ?? null; } catch { return null; } }
    const w = (x: any): LimitWindow | null => (x ? { pct: x.usedPercent ?? null, resetsAt: isoOf(x.resetsAt) } : null);
    const l = this.lastLimits; if (!l) return null;
    return { fiveHour: w(l.primary), sevenDay: w(l.secondary), scoped: [] };
  }
  async context(): Promise<ContextUsage> {
    // total 은 턴들의 누계라 계속 늘고, 지금 컨텍스트 크기는 last(마지막 턴의 입력+출력) 이다 (t3code 도 같다, 2026-10-01 실측 13.7k→27k→41k 누계)
    const u = this.lastUsage; if (!u?.last || !u.modelContextWindow) return null;
    return { tokens: u.last.totalTokens, max: u.modelContextWindow, pct: (u.last.totalTokens / u.modelContextWindow) * 100 };
  }
  async sources(): Promise<VendorSources> { return null; }
  async mcp(): Promise<McpStatus[]> { return []; }
  async reconnectMcp(): Promise<McpStatus[]> { throw new Error('mcp reconnect is not supported for codex sessions'); }
  async rewind(): Promise<void> { throw new Error('rewind is not supported for codex sessions'); }

  /** 에이전트 플러그인 skill 다시 싣기 — extra root 를 바꾸면 Codex 가 다음 턴에 바뀐 skill 목록을 developer 메시지로 덧붙인다 (2026-10-28 요청 본문 실측).
   *  빈 목록이면 플러그인 skill 을 뗀다 */
  async setSkillRoots(roots: Map<string, string>) {
    await this.ready;
    await this.request('skills/extraRoots/set', { extraRoots: [...roots.keys()] });
    this.opts = { ...this.opts, skillRoots: roots };
  }
  emitHook(ev: Extract<CoreEvent, { kind: 'agent.hook' | 'agent.command' }>) { if (!this.ended) this.emit(ev); }

  /** 다시 싣기의 결과를 기록에 — core 가 링크를 바꾸고 setSkillRoots 를 부른 뒤 */
  emitPlugins(body: Omit<Extract<CoreEvent, { kind: 'plugins.reloaded' }>, 'kind'>) { this.emit({ kind: 'plugins.reloaded', ...body }); }

  /** 기동 전에 온 턴 수 — core 가 inspect 를 바꾸며 다시 띄우기 전에 본다 */
  get queued(): number { return this.queue.length; }

  /** app-server 를 같은 thread 로 인자만 바꿔 다시 띄운다 — inspect 토글 (ticket slcode-inspect-codex). thread/resume 으로 잇는다 */
  async reopen(args: string[], contextWindows = this.opts.contextWindows) {
    if (this.state !== 'idle' && this.state !== 'starting') throw new Error('reopen needs an idle session');
    if (this.queue.length) throw new Error('reopen needs an idle session with no queued turn');
    await this.ready.catch(() => {});
    if (this.ended) return;
    this.opts = { ...this.opts, args, contextWindows };
    const old = this.proc;
    this.proc = null;
    for (const w of this.waits.values()) w.rej(new Error('codex restarted')); this.waits.clear();
    if (old) {
      const gone = new Promise<void>((r) => { if (old.exitCode !== null || old.signalCode !== null) r(); else old.once('exit', () => r()); });
      try { old.stdin?.end(); old.kill(); } catch {}
      await gone;
    }
    if (this.ended) return; // 내리는 사이에 닫혔다
    this.ready = this.start();
    await this.ready;
  }

  async close(reason = 'closed', quiet = false) {
    if (this.ended) return;
    this.ended = true;
    this.cancelPending('session closed');
    // 진행 턴은 끊되 2초 안에 답이 없으면 그냥 죽인다 (t3code 도 2초 뒤 강제 종료) — Ctrl-C 가 여기서 멈춰 프로세스가 안 내려가던 실측 2026-09-30
    try { if (this.threadId && this.turnId) await Promise.race([this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }), new Promise((r) => setTimeout(r, 2000))]); } catch {}
    // stdio 파이프를 우리 쪽에서 닫는다 — 열린 채 두면 부모 프로세스가 안 끝난다 (테스트 실측 2026-09-30)
    const gone = quiet && this.proc && this.proc.exitCode === null && this.proc.signalCode === null ? new Promise((r) => this.proc!.once('exit', r)) : null;
    try { this.proc?.stdin?.end(); this.proc?.stdout?.destroy(); this.proc?.stderr?.destroy(); this.proc?.kill(); } catch {}
    // 교체 — 새 core 가 같은 thread 를 resume 하기 전에 codex 가 내려가 있게 (상한은 core 의 CLOSE_DEADLINE_MS)
    if (gone) await gone;
    if (!quiet) {
      this.emit({ kind: 'session.exit', reason });
      this.emit({ kind: 'session.state', state: 'exited' });
    }
    this.log.close();
  }
}

