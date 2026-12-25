// Claude 어댑터 — 세션 하나 = SDK query() 하나 (streaming input, 상시 프로세스, t3code ClaudeAdapter 와 같은 꼴).
// SDK 메시지를 protocol.ts 의 벤더 중립 이벤트로 정규화해 EventLog 에 남기고 구독자에게 낸다.
// 승인(canUseTool)은 Deferred 로 무기한 기다린다 — interrupt·close·프로세스 종료만 cancelled 로 푼다 (사용자 결정 2026-09-26).
import { rebuild } from './handoff.js';
import { DEFAULT_WINDOW, claudeWindow, claudeWindowModel, windowTokens, selectedWindow, type WindowSettings } from './contextWindow.js';
import { query, type Options, type Query, type SDKMessage, type SDKSystemMessage, type SDKUserMessage, type PermissionResult, type PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { captureOriginal, captureSystem, type Capture, type SystemCapture } from './promptCapture.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentCommandEvent, AgentHookEvent, ApprovalDecision, ApprovalRequest, Attachment, CoreEvent, Usage, Limits, LimitWindow, McpStatus } from './protocol.js';
import { EventLog, unrewound } from './eventLog.js';
import { AgentSession, CLAUDE_EFFORTS, effortMisfit, type ApproveOpts, type Command, type ModelsResult, type VendorSources } from './base.js';
import { listKey, type ListNames } from './listCache.js';
import { originOf } from './preview.js';
import { SLCODE_PROMPT } from './prompt.js';
import { instructionDir } from './contextFiles.js';
import type { UnitOptions } from './units.js';
import type { ClaudeLoad } from './profiles.js';
import { withoutConnection } from './provider.js';

/** push 와 비동기 순회를 잇는 무한 큐 — streaming input 의 프롬프트 공급원 */
class AsyncQueue<T> implements AsyncIterable<T> {
  private values: T[] = [];
  private waiters: ((v: T) => void)[] = [];
  push(v: T) { const w = this.waiters.shift(); if (w) w(v); else this.values.push(v); }
  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) yield this.values.length ? this.values.shift()! : await new Promise<T>((r) => this.waiters.push(r));
  }
}

type Pending = ApprovalRequest & { resolve: (r: PermissionResult) => void };

/** supportedModels → 모델 메뉴의 꼴. effort 단계가 없는 모델은 CLAUDE_EFFORTS */
function claudeModels(list: Awaited<ReturnType<Query['supportedModels']>>): ModelsResult['models'] {
  return list.map((m) => ({ value: m.value, resolvedModel: m.resolvedModel, displayName: m.displayName, description: m.description, efforts: (m.supportedEffortLevels as string[] | undefined) ?? CLAUDE_EFFORTS }));
}

/** 세션 없이 Claude Code 가 고를 수 있는 모델 목록만 받는다 — 모델 메뉴가 기억해 둘 목록 (modelCache.prefetchModels, ticket slcode-model-switch-wait).
 *  설정 파일·플러그인·훅·MCP 를 싣지 않고 대화 기록을 남기지 않는다. 프롬프트는 보내지 않는다 (요금 없음). signal 이면 그때 내린다 */
export async function claudeModelList(env: NodeJS.ProcessEnv, cwd: string, signal: AbortSignal): Promise<ModelsResult['models']> {
  const ac = new AbortController(), stop = () => ac.abort();
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) throw new Error('stopped');
    const q = query({ prompt: new AsyncQueue<SDKUserMessage>(), options: { cwd, env: { ...env, IS_SANDBOX: '1' }, settingSources: [], persistSession: false, abortController: ac } });
    return claudeModels(await q.supportedModels());
  } finally { signal.removeEventListener('abort', stop); ac.abort(); }
}

/** Claude Code TUI 가 거절에 사용자 피드백을 붙일 때의 앞말 (cli 2.1.282·2.1.319 같은 문구) */
const REJECT_WITH_FEEDBACK = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n";

/** 텍스트 + 첨부 → Messages API content 블록. 이미지·PDF 는 벤더 블록, 그 밖은 UTF-8 로 풀어 본문에 인라인 (ponytail: 바이너리 판별 없음 — 프런트가 이미지·PDF·텍스트류만 보낸다) */
export function buildContent(text: string, attachments: Attachment[] = []): string | unknown[] {
  if (!attachments.length) return text;
  const blocks: unknown[] = [];
  const inline: string[] = [];
  for (const a of attachments) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(a.mediaType)) blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    else if (a.mediaType === 'application/pdf') blocks.push({ type: 'document', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    else inline.push(`<file name="${a.name}">\n${Buffer.from(a.data, 'base64').toString('utf8')}\n</file>`);
  }
  const body = [...inline, text].filter(Boolean).join('\n\n');
  if (body) blocks.push({ type: 'text', text: body });
  return blocks;
}

export type SessionOptions = {
  log: EventLog;
  /** 공식 모델의 범위별 자동 압축 창. 기본 압축 시점은 모델 허용 범위 안에서 450k. */
  contextWindows?: WindowSettings;
  checkModel?: boolean;
  /** 벤더 세션 id 로 이어받기 (복원·벤더 CLI 에서 넘어온 세션) */
  resume?: string | null;
  permissionMode?: string | null;
  /** 이벤트에 SDK 원문을 raw 로 싣는다 */
  raw?: boolean;
  /** SDK 가 부모 세션의 표식을 물려받지 않게 정리된 env (core.ts STRIP_ENV) */
  env?: NodeJS.ProcessEnv;
  /** slcode 에이전트 플러그인 (agentPlugins.loadSessionPlugins) — 플러그인 폴더·지시문·session.json·env. 벤더를 다시 띄워도(rewind·reopen) 같은 값 */
  agent?: { plugins: { type: 'local'; path: string }[]; append: string; settings: Record<string, unknown> | null; env: Record<string, string> };
  /** 세션 시작 프로필의 Claude 쪽 (profiles.claudeLoad) — 없으면 CLI 와 같은 로드 */
  load?: ClaudeLoad;
  /** 에이전트 플러그인 js/ts 훅의 디스패처 (hookRunner.sdkHooks, ticket slcode-agent-plugin-hooks) — SDK options.hooks */
  hooks?: Options['hooks'];
  /** 프로필의 system prompt 설정으로 조립한 글 (promptCapture.promptOption, ticket slcode-profile-system-prompt) — 있으면 기본 프롬프트 대신 이것을 보낸다. slcode 지시는 그 뒤에 그대로 */
  prompt?: string[];
  /** 팀 지시 (prompt.familyPrompt, ticket slcode-team-agent) — SLCODE_PROMPT 바로 뒤에. 없으면 빈 문자열 */
  family?: string;
  /** 팀원 도구 (teamTools.teamMcp, ticket slcode-team-agent) — 팀원을 만들 수 있는 세션의 in-process MCP 서버. 벤더를 다시 띄울 때(rewind)마다 새 인스턴스로 */
  mcpServers?: () => Options['mcpServers'];
  /** 질문 도구(AskUserQuestion)를 끈다 — 답하면 닫히는 팀원은 사람을 기다리지 않는다 (Claude 서브에이전트와 같다) */
  noAsk?: boolean;
  /** 승인 없이 쓰는 도구 — 팀원 도구는 Claude 의 Agent 도구처럼 묻지 않는다 (사용자 2026-11-08) */
  allowedTools?: string[];
  /** custom provider 의 연결 env (provider.claudeConnection, ticket slcode-custom-provider) — 있으면 env·플러그인·프로필 env 의 연결 값을 지우고 이것을 맨 위에,
   *  같은 값을 플래그 settings.env 에도 (~/.claude/settings.json 의 env 가 프로세스 env 를 덮는다). inspect 토글로 주소가 바뀌면 reopen 이 새 값을 준다 */
  connection?: Record<string, string>;
  /** custom provider 의 thinking (provider.claudeThinking) — 없으면 adaptive */
  thinking?: Options['thinking'];
  /** 세션 구성 항목 (units.unitOptions, ticket slcode-session-config-session-tab 2차) — env·막을 도구·설정 키를 다른 값 위에 얹는다 */
  units?: UnitOptions;
  /** slcode 고정 지시 — 세션 구성에서 끈 절을 뺀 SLCODE_PROMPT. 없으면 SLCODE_PROMPT 그대로 */
  slcode?: string;
};

/** env 에 세션 구성 항목의 값을 얹는다 — null 은 지운다 */
function withUnitEnv(env: Record<string, string | undefined>, units: Record<string, string | null> | undefined): Record<string, string | undefined> {
  if (!units) return env;
  const out = { ...env };
  for (const [k, v] of Object.entries(units)) if (v === null) delete out[k]; else out[k] = v;
  return out;
}

/** custom provider 세션의 플래그 settings 파일 — 키가 들어 있어 0600 (providers.json 과 같은 권한) */
function connectionSettings(dir: string, settings: object): string {
  const file = path.join(dir, 'vendor-settings.json');
  fs.writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

export function summarize(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 400);
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === 'text' ? c.text : `[${c?.type}]`)).join('').slice(0, 400);
  return '';
}

/** 서브에이전트 안에서 난 메시지면 { parent } — 본문이면 빈 객체 (이벤트에 필드가 안 생긴다) */
function parentOf(m: any): { parent?: string } { return typeof m?.parent_tool_use_id === 'string' ? { parent: m.parent_tool_use_id } : {}; }

function usageOf(u: any): Usage | null {
  if (!u) return null;
  return { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 };
}

export class ClaudeSession extends AgentSession {
  private input = new AsyncQueue<SDKUserMessage>();
  private q: Query | null = null;
  private pending = new Map<string, Pending>();
  private ended = false;
  /** close(quiet) — core 교체로 내렸다. 끝난 뒤의 exited 도 남기지 않는다 */
  private quiet = false;
  private opts: SessionOptions;
  private preview: { key: string; p: Promise<SystemCapture>; names: Promise<{ names: ListNames; sources: VendorSources }> } | null = null;
  /** variantPreview 가 받은 것 — <모델|모드>|<이름> */
  private variants = new Map<string, Promise<SystemCapture>>();
  private running: Promise<void> = Promise.resolve();
  private restarting = false;
  /** 대화 되돌리기의 뒤에서 도는 재기동 — 옛 프로세스가 내려가고 새 run 이 뜨면 풀린다. 벤더에 묻는 rewind·reopen·interrupt 가 기다린다 */
  private restart: Promise<void> = Promise.resolve();
  /** 대화 되돌리기: 다음 run 의 resumeSessionAt */
  private resumeAt: string | null = null;
  /** 보냈는데 아직 어느 턴도 받지 않은 사용자 메시지 uuid (우리가 정해 보낸다 — SDK 의 submitMessage options.uuid 와 같은 자리). 턴이 끝날 때 그 턴이 받은 것을 뺀다 */
  private turnUuids: string[] = [];
  private lastUuid: string | null = null;
  /** 이 턴의 벤더 오류 — 본문 assistant 메시지의 error 칸(SDKAssistantMessageError)과 그 synthetic 문구. result 때 turn.end 로 옮기고 비운다 */
  private turnError: { code: string; text: string | null } | null = null;

  constructor(opts: SessionOptions) {
    super(opts.log, opts.raw);
    this.opts = opts;
    this.running = this.run(opts, opts.checkModel);
    // init 은 첫 프롬프트 뒤에야 온다 — 그 전도 보낼 수 있는 상태. starting 에 두면 첫 턴이 running 을 거치지 않고 idle 로만 보인다 (ticket slcode-first-turn-shows-idle)
    if (this.state === 'starting') this.emit({ kind: 'session.state', state: 'idle' }); // run 이 첫 await 전에 실패해 이미 exited 일 수 있다
  }

  pendingApprovals(): ApprovalRequest[] {
    return [...this.pending.values()].map(({ resolve: _r, ...p }) => p);
  }

  /** 턴 넣기 — 한 호출. 큐에 넣으면 CLI 가 집어간다. running 이면 SDK 가 다음 도구 결과와 함께 같은 턴에 넣는다 (도구 호출이 더 없으면 그 턴 뒤 새 턴 — SDK 0.3.282 실측 2026-11-07) */
  send(text: string, origin: string | null = null, attachments: Attachment[] = [], handoff = '') {
    const uuid = randomUUID();
    this.turnStart(uuid, text, origin, attachments); // 턴 중이면 CLI 가 꺼낼 때(command_lifecycle started)
    if (this.state === 'idle') this.emit({ kind: 'session.state', state: 'running' });
    this.turnUuids.push(uuid);
    this.input.push({ type: 'user', uuid, message: { role: 'user', content: buildContent(handoff + text, attachments) as any }, parent_tool_use_id: null } as unknown as SDKUserMessage);
  }

  private resolved = new Map<string, string>();

  /** 벤더 모델 목록 — SDK 가 init 뒤에 답한다 */
  async models() {
    const list = this.q ? await this.q.supportedModels() : [];
    // 첫 턴 전(init 전)엔 모델·effort 를 모른다 — SDK getSettings 의 applied 로 채운다 (--resume 직후, 2026-09-27 실측)
    if (this.q && (!this.model || !this.effort)) {
      const applied = (await (this.q as any).getSettings())?.applied ?? {}; // getSettings 는 0.3.282 의 Query 타입에 없다 (런타임엔 있다)
      this.model ??= applied.model ?? null; this.effort ??= applied.effort ?? null;
    }
    for (const m of list) if (m.resolvedModel) this.resolved.set(m.value, m.resolvedModel);
    return { current: this.model, effort: this.effort, models: claudeModels(list) };
  }

  /** 플랜 리밋 창 — SDK 의 /usage 자료(실험 메서드, 0.3.282). 벤더가 안 떠 있거나 플랜이 없으면 null. 한 번에 1.5초쯤 (2026-09-29 실측).
   *  모델별 주간 한도는 model_scoped 만 읽는다 — seven_day_sonnet·seven_day_opus 는 비어 오고 Fable 은 model_scoped 에 온다 (2026-11-13 실측, ticket slcode-model-scoped-limits) */
  async limits(): Promise<Limits> {
    if (!this.q) return null;
    try {
      const u = await (this.q as any).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      if (!u?.rate_limits_available || !u.rate_limits) return null;
      const w = (x: any): LimitWindow | null => (x ? { pct: x.utilization ?? null, resetsAt: x.resets_at ?? null } : null);
      return { fiveHour: w(u.rate_limits.five_hour), sevenDay: w(u.rate_limits.seven_day), scoped: (u.rate_limits.model_scoped ?? []).map((x: any) => ({ name: x.display_name, ...w(x)! })) };
    } catch { return null; }
  }

  /** 권한 모드 — 즉시. meta 에 남겨 복원 때 options.permissionMode 로 넘긴다 */
  async setMode(mode: string) {
    await this.q?.setPermissionMode(mode as any);
    this.log.updateMeta({ permissionMode: mode });
  }

  /** 슬래시 명령 목록 — SDK supportedCommands (중간에 바뀌면 SDK 가 최신을 준다) */
  async commands(): Promise<Command[]> {
    if (!this.q) return [];
    try { return (await this.q.supportedCommands()).map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.argumentHint ?? '', ...(c.builtin ? { builtin: true } : {}), ...(c.aliases?.length ? { aliases: c.aliases } : {}) })); } catch { return []; }
  }

  /** 컨텍스트 창 사용량 — SDK getContextUsage(summary). 벤더가 안 떠 있으면 null */
  async context(): Promise<{ tokens: number; max: number; pct: number } | null> {
    if (!this.q) return null;
    try { const c = await this.q.getContextUsage({ detail: 'summary' }); return { tokens: c.totalTokens, max: c.maxTokens, pct: c.percentage }; }
    catch { return null; }
  }

  /** 실린 스킬·서브에이전트·지시 파일의 출처 — SDK getContextUsage(summary, 토큰 세는 요청 없이). 서브에이전트는 Claude Code 내장이 아닌 것만 온다 */
  async sources(): Promise<VendorSources> {
    if (!this.q) return null;
    try { return sourcesOf(await this.q.getContextUsage({ detail: 'summary' })); } catch { return null; }
  }

  /** MCP 서버 상태 — SDK mcpServerStatus (failed 면 error 에 사유, source 는 실린 곳). 벤더가 안 떠 있으면 [] */
  async mcp(): Promise<McpStatus[]> {
    if (!this.q) return [];
    try { return (await this.q.mcpServerStatus()).map((m) => ({ name: m.name, status: m.status, ...(m.error ? { error: m.error } : {}), source: originOf(m.source ?? m.scope, null, []) })); }
    catch { return []; }
  }

  /** MCP 서버 하나 다시 연결 — SDK 는 실패면 던진다. 결과는 목록으로 돌려주고, 목록에 사유가 없으면 던진 메시지를 싣는다. 목록에 없는 이름이면 던진다 */
  async reconnectMcp(name: string): Promise<McpStatus[]> {
    if (!this.q) throw new Error('vendor is not running');
    let thrown: string | null = null;
    try { await this.q.reconnectMcpServer(name); } catch (e) { thrown = e instanceof Error ? e.message : String(e); }
    const list = await this.mcp();
    if (thrown && !list.some((m) => m.name === name)) throw new Error(thrown);
    return thrown ? list.map((m) => (m.name === name && !m.error ? { ...m, error: thrown } : m)) : list;
  }

  /** 다음 턴부터 쓸 effort. SDK 의 세션 한정 설정층이라 설정 파일엔 안 쓴다. meta 에 남겨 복원 때 options.effort 로 넘긴다 */
  async setEffort(effort: string) {
    await this.q?.applyFlagSettings({ effortLevel: effort as any });
    this.effort = effort;
    this.log.updateMeta({ effort });
  }

  /** 기동 때 meta.effort 가 지금 모델에 없으면 알리고 모델 기본 effort 로 (effortMisfit). 첫 프롬프트와 나란히 돌아 첫 턴은 SDK 가
   *  그 모델에 맞게 조용히 낮춘 값으로 돌 수 있다 */
  private async fitEffort(q: Query) {
    try {
      const fit = this.effort ? effortMisfit(await this.models(), this.effort) : null;
      if (!fit || this.q !== q) return;
      this.notice(`effort ${this.effort} 는 ${this.model} 모델에서 쓸 수 없습니다 (${fit.join('|')}) — 벤더 기본 effort 로 돕니다`);
      await q.applyFlagSettings({ effortLevel: null as any }); // null 은 모델 기본으로 (SDK applyFlagSettings)
      this.effort = null;
      this.log.updateMeta({ effort: null });
    } catch { /* 벤더가 내려갔다 — 다음 기동 때 다시 본다 */ }
  }

  private disabled1m() {
    const key = 'CLAUDE_CODE_DISABLE_1M_CONTEXT';
    return (this.opts.load?.env?.[key] ?? this.opts.agent?.env?.[key] ?? (this.opts.env ?? process.env)[key]) === '1';
  }
  windowInfo() {
    if (this.opts.connection) return null;
    const key = this.model ?? 'default';
    const model = (this.resolved.get(key) ?? key).replace(/\[1m\]$/i, '');
    if (!model.startsWith('claude-')) return null;
    return { model, ...claudeWindow(model, this.disabled1m()), percent: 100 };
  }
  windowChanged(windows: WindowSettings) {
    const info = this.windowInfo();
    if (info) {
      const applied = (settings?: WindowSettings) => windowTokens('claude', info, selectedWindow(settings, info.model));
      return applied(windows) !== applied(this.opts.contextWindows);
    }
    // 첫 입력 전에 SDK가 기본 모델의 이름을 아직 알려주지 않은 경우
    return JSON.stringify(windows) !== JSON.stringify(this.opts.contextWindows ?? {});
  }

  /** 4.6의 1M 변형은 SDK에만 넘긴다. 사용자가 고른 id는 모델 메뉴와 복원에 그대로 쓴다. */
  private sdkModel(model: string) {
    if (this.opts.connection) return model;
    const id = (this.resolved.get(model) ?? model).replace(/\[1m\]$/i, '');
    const n = windowTokens('claude', claudeWindow(id, this.disabled1m()), selectedWindow(this.opts.contextWindows, id));
    const selected = claudeWindowModel(id, n);
    return model.startsWith('claude-') || selected !== id ? selected : model;
  }

  /** 새 세션에서만 첫 입력 전에 고른 모델을 적용한다. */
  async restoreModel() {
    const q = this.q, model = this.log.meta.model;
    if (!q || !model) return;
    const list = await q.supportedModels();
    for (const m of list) if (m.resolvedModel) this.resolved.set(m.value, m.resolvedModel);
    const hit = list.find((m) => m.value === model) ?? list.find((m) => m.value !== 'default' && m.resolvedModel === model);
    if (hit) await this.setModel(hit.value);
    else {
      this.model = null;
      this.log.updateMeta({ model: null });
      this.notice(`기억한 모델 ${model}이 없어 Claude 기본 모델로 시작합니다.`);
    }
    if (this.log.meta.effort) await this.fitEffort(q);
  }

  /** 다음 턴부터 쓸 모델. meta 에 남겨 복원 때 options.model 로 넘긴다 */
  async setModel(model: string) {
    await this.q?.setModel(this.sdkModel(model));
    this.model = model;
    this.log.updateMeta({ model });
  }

  async interrupt() {
    // 진행 턴을 끊으면 그 턴의 승인 대기도 뜻을 잃는다 — cancelled 로 푼다
    this.cancelPending('interrupted');
    await this.restart; // 되돌린 직후 보낸 턴은 새 프로세스가 받는다
    await this.q?.interrupt();
  }

  /** 승인 응답 — requestId 로 대기 중인 canUseTool 을 깨운다 */
  approve(requestId: string, decision: ApprovalDecision, opts: ApproveOpts = {}): boolean {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    this.emit({ kind: 'approval.resolved', requestId, decision });
    if (this.pending.size === 0 && this.state === 'requires_action') this.emit({ kind: 'session.state', state: 'running' });
    if (decision === 'allow') {
      const result: PermissionResult = { behavior: 'allow', updatedInput: (opts.updatedInput ?? p.input) as Record<string, unknown> };
      if (opts.remember) result.updatedPermissions = sessionScoped(p.suggestions as PermissionUpdate[], p.name);
      p.resolve(result);
    } else if (opts.interrupt) {
      // Claude Code 의 Esc·거절 — SDK deny interrupt 는 TUI 와 같은 기록(거절 문구 + [Request interrupted by user for tool use])을 남기고 턴을 끝낸다. message 는 쓰이지 않는다 (2.1.282·2.1.319 실측 2026-11-08)
      p.resolve({ behavior: 'deny', message: '', interrupt: true });
      this.cancelPending('interrupted');
    } else {
      // SDK 는 message 를 tool_result 에 그대로 쓴다 — TUI 가 피드백을 붙일 때의 앞말을 같이 넘긴다 (Chat about this 등, 2.1.319 실측)
      p.resolve({ behavior: 'deny', message: opts.message ? `${REJECT_WITH_FEEDBACK}${opts.message}` : 'denied by user' });
    }
    return true;
  }

  private cancelPending(reason: string) {
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: reason });
      this.emit({ kind: 'approval.resolved', requestId: id, decision: 'cancelled' });
    }
    this.pending.clear();
  }

  /** 턴 되돌리기 — seq 의 turn.start 부터 버리고 벤더 세션을 앞 턴의 마지막 uuid 에서 다시 연다(첫 턴이면 새 벤더 세션). 파일은 되돌리지 않는다 — 벤더 체크포인트는 Bash·하위 에이전트 편집을 담지 않아 코드가 일부만 돌아갔다 (사용자 2026-12-02, ticket slcode-rewind-file-notice) */
  async rewind(seq: number): Promise<void> {
    await this.restart;
    if (this.state !== 'idle') throw new Error('rewind needs an idle session');
    // 되돌림을 반영한 로그 — 앞선 turn.rewound 가 버린 턴은 벤더 쪽에도 없으므로 유지 지점 후보에서 뺀다 (2026-09-27 실측: 버린 턴의 uuid 로 다시 열면 No message found)
    const evs = unrewound(this.log.since(0));
    const i = evs.findIndex((e) => e.seq === seq && e.ev.kind === 'turn.start');
    if (i < 0) throw new Error(`no turn at seq ${seq}`);
    // 유지 지점: 앞 턴의 끝, 또는 가져온 표지(slcode import) — 표지는 가져온 턴들 뒤에 서고 uuid 는 그때 벤더 쪽 마지막 항목이다. 대상보다 앞의 것만 본다
    const before = evs.slice(0, i).reverse();
    const boundary = this.log.meta.handoff?.boundary ?? 0;
    const prev = before.filter(e => e.seq > boundary).find((e) => e.ev.kind === 'turn.end' || e.ev.kind === 'session.imported')?.ev as Extract<CoreEvent, { kind: 'turn.end' | 'session.imported' }> | undefined;
    // 표지에 uuid 가 없으면 새 벤더 세션으로 갈 수밖에 없다 — 가져온 대화가 사라진다
    if (!boundary && prev?.kind === 'session.imported' && !prev.uuid) throw new Error('cannot rewind before the imported conversation');
    this.resumeAt = prev?.uuid ?? null;
    if (!this.resumeAt) {
      const through = before.find(e => e.ev.kind === 'turn.end')?.seq;
      this.log.updateMeta({ vendorSessionId: null, handoff: boundary && through ? rebuild(through) : undefined });
    }
    this.lastUuid = this.resumeAt; // 벤더 쪽 마지막 항목은 이제 유지 지점 — 다음 turn.end 가 옛 uuid 를 물지 않게
    // 재기동은 기다리지 않는다 (ticket slcode-rewind-latency) — 옛 claude 는 stdin 을 닫고 0.5초쯤 뒤에 내려가 기다리면 화면이 그만큼 늦다.
    // 큐를 먼저 바꾼다 — 옛 생성기의 대기자가 큐에 남아 새 프롬프트를 삼킨다 (2026-09-27 실측). 그사이 보낸 프롬프트는 새 큐에 쌓여 새 프로세스가 받는다.
    // q 도 먼저 비운다 — 내려가는 옛 프로세스에 제어 요청을 보내지 않게
    this.input = new AsyncQueue();
    this.restarting = true;
    const old = this.q;
    this.q = null;
    try { (old as any)?.return?.(); } catch {}
    // 새 프로세스는 옛 것이 내려간 뒤에 — 옛 claude 가 나가면서 기록 파일에 last-prompt·cost-state 를 쓴다 (2026-11-12 실측). 그사이 닫혔으면 띄우지 않는다
    this.restart = this.running.then(() => { if (!this.ended) this.running = this.run({ ...this.opts, resume: null }); });
    this.emit({ kind: 'session.state', state: 'idle' }); // 새 프로세스의 init 은 다음 프롬프트 뒤에 온다 — 보낼 수 있는 상태
    this.emit({ kind: 'turn.rewound', seq });
  }

  /** 벤더 프로세스를 같은 대화로 env 만 바꿔 다시 띄운다 — inspect 토글 (ticket slcode-inspect-proxy). rewind 의 재기동과 같은 길이고, 세션 한정 승인 규칙은 잃는다 */
  /** 보냈지만 아직 turn.end 가 오지 않은 턴 수 — idle 경계에서도 다음 턴이 줄 서 있을 수 있다 (CLI 가 곧 집어간다) */
  get queued(): number { return this.turnUuids.length; }

  async reopen(env: NodeJS.ProcessEnv, connection?: Record<string, string>, contextWindows = this.opts.contextWindows) {
    await this.restart;
    if (this.state !== 'idle' && this.state !== 'starting') throw new Error('reopen needs an idle session');
    // 줄 선 턴이 있으면 옛 프로세스와 함께 사라진다 (그 턴의 turn.end 가 오지 않는다) — 그 턴이 끝난 뒤에
    if (this.queued) throw new Error('reopen needs an idle session with no queued turn');
    this.opts = { ...this.opts, env, contextWindows, ...(connection ? { connection } : {}) };
    this.restarting = true;
    // 큐를 먼저 바꾼다 — 옛 프로세스가 내려가는 사이에 온 프롬프트는 새 큐에 쌓여 새 프로세스가 받는다 (옛 생성기의 대기자가 삼키지 않게)
    this.input = new AsyncQueue();
    try { (this.q as any)?.return?.(); } catch {}
    await this.running;
    if (this.ended) return; // 기다리는 사이에 닫혔다
    this.running = this.run({ ...this.opts, resume: null });
  }

  /** 에이전트 플러그인을 디스크에서 다시 싣는다 — SDK reloadPlugins(). 링크는 부른 쪽이 먼저 바꾼다. 지시문은 바뀌지 않는다 (시스템 프롬프트는 첫 요청 때 고정) */
  async reloadPlugins() {
    if (!this.q) throw new Error('vendor is not running');
    return this.q.reloadPlugins();
  }

  /** 다시 싣기의 결과를 기록에 — core 가 링크를 바꾸고 reloadPlugins() 를 부른 뒤 */
  emitPlugins(body: Omit<Extract<CoreEvent, { kind: 'plugins.reloaded' }>, 'kind'>) { this.emit({ kind: 'plugins.reloaded', ...body }); }
  /** init 의 skill 목록에서 프로필이 숨긴 것을 뺀다 — SDK 는 허용 목록 밖의 skill 도 init 에 그대로 보고한다 (0.3.282 실측) */
  private shownSkills(skills: string[]): string[] {
    const allow = this.opts.load?.skills;
    return allow ? skills.filter((s) => allow.includes(s)) : skills;
  }
  /** init 의 이름들 (목록 캐시 listCache — 첫 턴의 session.ready 와 미리 보기 실행이 같이 쓴다) */
  private namesOf(s: any): ListNames {
    return { tools: s.tools ?? [], skills: this.shownSkills(s.skills ?? []), agents: s.agents ?? [], plugins: (s.plugins ?? []).map((p: { name: string; path: string }) => ({ name: p.name, path: p.path })),
      mcp: (s.mcp_servers as { name: string; status: string }[] ?? []).map((m) => ({ name: m.name, status: m.status })) };
  }

  /** js/ts 훅의 기록 (hookRunner) */
  emitHook(ev: AgentHookEvent | AgentCommandEvent) { if (!this.ended) this.emit(ev); }

  async close(reason = 'closed', quiet = false) {
    if (this.ended) return;
    this.ended = true;
    this.quiet = quiet;
    this.cancelPending('session closed');
    try { await this.q?.interrupt(); } catch {}
    try { (this.q as any)?.return?.(); } catch {}
    if (!quiet) {
      this.emit({ kind: 'session.exit', reason });
      this.emit({ kind: 'session.state', state: 'exited' });
    }
    // 교체 — 새 core 가 같은 대화를 resume 하기 전에 claude 자식이 내려가 있게 (상한은 core 의 CLOSE_DEADLINE_MS)
    else await this.running.catch(() => {});
    this.log.close();
  }

  /** 무엇을 싣는가 — 작업 폴더·system prompt·플러그인·설정·MCP·도구 제한·로드 범위·env·모델. 실제 실행(run)과 미리 보기(systemPreview)가 같이 쓴다 */
  /** preview 면 custom provider 의 연결을 싣지 않는다 — 설정 파일의 env 가 가짜 API 주소를 덮어 미리 보기가 실제 프로바이더로 나가지 않게 (captureSystem 이 주소를 바꾼다) */
  private loadOptions(opts: SessionOptions, preview = false): Options {
    // 플러그인 session.json 위에 프로필의 CLAUDE.md 빼기 — 플러그인이 정한 것과 합친다
    const excludes = [...((opts.agent?.settings?.claudeMdExcludes as string[] | undefined) ?? []), ...(opts.load?.claudeMdExcludes ?? [])];
    // Remote Control 은 늘 자동으로 켜지 않는다 — 사용자 설정을 끈 프로필이면 ~/.claude 의 false 가 안 실려 계정 기본값으로 켜질 수 있다 (사용자 결정 2026-10-30)
    const conn = preview ? undefined : opts.connection;
    // 세션 구성 항목의 설정 키는 플러그인 것 위에 — 막는 규칙(permissions.deny)만 합친다
    const { permissions: unitPerm, ...unitSettings } = opts.units?.settings ?? {};
    const agentPerm = opts.agent?.settings?.permissions as { deny?: string[] } | undefined;
    const permissions = unitPerm ? { permissions: { ...agentPerm, deny: [...(agentPerm?.deny ?? []), ...((unitPerm as { deny: string[] }).deny)] } } : {};
    // 프로필이 끄는 Claude 플러그인(에이전트 플러그인의 export 사본 — profiles.claudeLoad pluginsOff)
    const off = opts.load?.pluginsOff.length ? { enabledPlugins: { ...(opts.agent?.settings?.enabledPlugins as object | undefined), ...Object.fromEntries(opts.load.pluginsOff.map((id) => [id, false])) } } : {};
    const settings: Record<string, unknown> = { ...opts.agent?.settings, ...(excludes.length ? { claudeMdExcludes: excludes } : {}), ...off, remoteControlAtStartup: false, ...unitSettings, ...permissions, ...(conn ? { env: { ...(opts.agent?.settings?.env as object | undefined), ...conn } } : {}) };
    if (!opts.connection) {
      // SDK가 기본 모델과 별칭을 풀고 실제 모델 한도로 제한한다. 다른 모델로 전환해도 선택값이 섞이지 않게 모델별로 넘긴다.
      settings.autoCompactWindow = opts.contextWindows?.family ?? opts.contextWindows?.global ?? DEFAULT_WINDOW.claude;
      if (opts.contextWindows?.models) {
        const byModel = { ...(settings.modelSettings as Record<string, object> | undefined) };
        for (const [id, tokens] of Object.entries(opts.contextWindows.models)) {
          byModel[id] = { ...byModel[id], autoCompactWindow: windowTokens('claude', claudeWindow(id, this.disabled1m()), tokens) };
        }
        settings.modelSettings = byModel;
      }
    }
    // slcode 고정 지시, 그 뒤에 팀 지시와 에이전트 플러그인의 지시문 (ticket slcode-append-system-prompt·slcode-agent-plugin).
    // slcode 가 읽은 지침 파일은 system prompt 가 아니라 대화 맥락으로 — 세션 폴더의 CLAUDE.md 를 Claude Code 가 추가 폴더의 지침 파일로 읽는다 (ticket instructions-as-reminder)
    const append = [opts.slcode ?? SLCODE_PROMPT, opts.family, opts.agent?.append].filter(Boolean).join('\n\n');
    const ctxDir = instructionDir(this.log.dir, opts.load?.instructions ?? '');
    const ctxEnv = ctxDir ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } : {};
    const disallowedTools = [...(opts.noAsk ? ['AskUserQuestion'] : []), ...(opts.units?.disallow ?? [])];
    return {
      cwd: this.cwd,
      // slcode 지시를 기본 프롬프트 뒤에.
      // 프로필이 프롬프트를 고쳤으면 조립한 글을 보내고 slcode 지시는 CLI 의 append 플래그로 — SDK 는 직접 준 프롬프트에 append 를 받지 않고,
      // 플래그로 주면 정체성 한 줄이 preset 때와 같다 (SDK 0.3.322 실측, ticket slcode-profile-system-prompt)
      systemPrompt: opts.prompt ?? { type: 'preset', preset: 'claude_code', append },
      // snapshot 을 끈다 — 켜 두면 첫 요청 때 기록한 시스템 프롬프트를 resume 이 그대로 보내 바뀐 지시문이 안 들어가고, import 한 세션은 그쪽 기록이라 위 append 가 빠진다.
      // SDK 옵션 systemPromptSnapshot:false 는 resume 에 듣지 않아 CLI 플래그로 (CLI 2.1.282 실측, ticket slcode-agent-plugin-instructions-resume, 사용자 결정 2026-11-02)
      extraArgs: { 'system-prompt-snapshot': 'off', ...(opts.prompt ? { 'append-system-prompt': append } : {}) },
      // slcode 에이전트 플러그인 — 세션 폴더의 링크 경로를 <이름>@inline 으로 싣는다. 사용자 설정·설치 기록은 건드리지 않는다
      ...(opts.agent?.plugins.length ? { plugins: opts.agent.plugins } : {}),
      // custom provider 면 파일로 — SDK 는 객체를 --settings <JSON> 명령줄 인자로 넘겨 키가 ps 에 보인다 (2026-11-25 실측). 세션 폴더에 0600 으로, 띄울 때마다 새로 쓴다
      settings: conn ? connectionSettings(this.log.dir, settings) : settings as any,
      ...(opts.mcpServers ? { mcpServers: opts.mcpServers() } : {}),
      ...(ctxDir ? { additionalDirectories: [ctxDir] } : {}),
      ...(disallowedTools.length ? { disallowedTools } : {}),
      ...(opts.allowedTools?.length ? { allowedTools: opts.allowedTools } : {}),
      // 기본은 CLI 와 같은 로드 — user/project/local (스파이크 (a) 실측: 플러그인·스킬·훅·MCP 가 CLI 와 같다). 프로필이 줄이고 skill 을 거른다 (ticket slcode-session-profile)
      settingSources: opts.load?.settingSources ?? ['user', 'project', 'local'],
      ...(opts.load?.skills ? { skills: opts.load.skills } : {}),
      // IS_SANDBOX=1 을 늘 얹는다 — uid 0 이면 CLI 가 이것 없이는 아래 skip 플래그나 bypass 모드만으로 첫 턴 전에 exit 1 한다 (CLI 2.1.282, 2026-10-08 실측, 값은 '1' 만).
      // root 에서도 bypass 를 쓰게 Claude Code 의 이 안전 장치를 slcode 가 끈다 (사용자 결정 2026-10-09).
      // CLAUDE_CODE_DISABLE_ARTIFACT=1 도 늘 — 셸의 같은 값은 STRIP_ENV(CLAUDE_*)가 지우므로 여기서 다시 넣는다 (사용자 결정 2026-10-30)
      // CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 도 늘 — auto memory(# Memory 절·MEMORY.md·메모리 쓰기·autoDream)를 끈다. 세션 내용이 전역 메모리에 쓰이지 않게 (사용자 결정 2026-11-25, CLI 2.1.322 확인)
      // custom provider 면 어디서 온 연결 값이든 지우고 프로바이더 값을 맨 위에 (provider.ts, ticket slcode-custom-provider)
      // 세션 구성 항목의 env 는 맨 위에 — 늘 끄는 auto memory 도 항목(claude.memory)을 켜면 풀린다 (사용자 2026-11-25 "고급 옵션에서만 켬")
      env: withUnitEnv(conn
        ? { ...withoutConnection({ ...(opts.env ?? process.env), ...opts.agent?.env, ...opts.load?.env }), ...conn, IS_SANDBOX: '1', CLAUDE_CODE_DISABLE_ARTIFACT: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...ctxEnv }
        : { ...(opts.env ?? process.env), ...opts.agent?.env, ...opts.load?.env, IS_SANDBOX: '1', CLAUDE_CODE_DISABLE_ARTIFACT: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...ctxEnv }, opts.units?.env),
      ...(this.log.meta.model ? { model: this.sdkModel(this.log.meta.model) } : {}),
    };
  }

  /** 이 세션이 보내는 system 글들과 messages 에 붙는 글 (ticket slcode-sidebar-revamp, 세션 구성) — 지금 실행의 옵션으로 Claude Code 를 가짜 API 에 한 번 돌려 받는다.
   *  모델·권한 모드마다 한 번 받아 둔다(모델별 문단, 모드별 안내가 다르다). 요금·대화 기록 없음, 훅은 끄고 돈다 */
  systemPreview(): Promise<SystemCapture> { return this.previewRun().p; }
  /** 같은 미리 보기 실행의 init 이름들과 출처(getContextUsage) — 첫 턴 전 세션 구성 창의 목록 (listCache, 사용자 2026-12-10) */
  previewNames(): Promise<{ names: ListNames; sources: VendorSources }> { return this.previewRun().names; }
  private previewRun() {
    const key = this.previewKey();
    if (this.preview?.key !== key) {
      const seen: { init?: SDKSystemMessage; sources?: VendorSources } = {};
      const p = this.capture(this.loadOptions(this.opts, true), {
        init: (m) => { seen.init ??= m; },
        after: async (q) => { seen.sources = await q.getContextUsage({ detail: 'summary' }).then(sourcesOf, () => null); },
      });
      const names = p.then(() => ({ names: this.namesOf(seen.init ?? {}), sources: seen.sources ?? null }));
      names.catch(() => {});
      this.preview = { key, p, names };
      p.catch(() => { if (this.preview?.p === p) this.preview = null; }); // 실패는 다음에 다시
    }
    return this.preview!;
  }
  /** 목록 캐시의 키 (listCache) — 미리 보기 옵션에서 결정적인 것만. slcode MCP 서버는 만들지 않고 싣는가만 */
  listKey(): string { return listKey(this.loadOptions({ ...this.opts, mcpServers: undefined }, true), { slcodeMcp: !!this.opts.mcpServers }); }

  /** 옵션 하나를 바꾼 systemPreview (ticket slcode-session-config-session-tab 2차, 프롬프트 칸 항목의 영향) — env 는 덮어쓸 값(null 은 지운다), load 는 바꾼 로드 설정. name 마다 받아 둔다 */
  variantPreview(name: string, change: { env?: Record<string, string | null>; load?: ClaudeLoad; disallow?: string[]; allow?: string[]; settings?: Record<string, unknown> }): Promise<SystemCapture> {
    const key = `${this.previewKey()}|${name}`;
    let p = this.variants.get(key);
    if (!p) {
      const o = this.loadOptions(change.load ? { ...this.opts, load: change.load } : this.opts, true);
      const env = { ...o.env };
      for (const [k, v] of Object.entries(change.env ?? {})) if (v == null) delete env[k]; else env[k] = v;
      // 기능 무리 — 도구를 막거나 풀고, 설정 키를 덮는다 (preview 의 settings 는 늘 객체: 연결 파일은 preview 에서 쓰지 않는다)
      const disallowedTools = [...(o.disallowedTools ?? []).filter((t) => !change.allow?.includes(t)), ...(change.disallow ?? [])];
      const settings = change.settings ? { ...(o.settings as object), ...change.settings } : o.settings;
      const got = this.capture({ ...o, env, settings, ...(disallowedTools.length ? { disallowedTools } : {}) });
      this.variants.set(key, got);
      got.catch(() => { if (this.variants.get(key) === got) this.variants.delete(key); });
      p = got;
    }
    return p;
  }

  /** 프롬프트 고정이 받아 둘 글 — 이 실행의 옵션 그대로, 기본 프롬프트로 (pinnedPrompt.ts) */
  pinCapture(): Promise<Capture> {
    return captureOriginal(this.loadOptions(this.opts, true));
  }

  /** 이 실행이 Claude Code 에 넘기는 env·막는 도구·설정 키(flag 설정만 — 사용자·프로젝트 설정 파일의 값은 보지 않는다) — 프롬프트 칸 항목이 지금 켜져 있는지.
   *  bare 면 세션 구성 항목을 얹기 전 값(항목의 기본) */
  loaded(bare = false): { env: Record<string, string | undefined>; disallowed: string[]; settings: Record<string, unknown> } {
    const o = this.loadOptions(bare ? { ...this.opts, units: undefined } : this.opts, true);
    return { env: o.env ?? {}, disallowed: o.disallowedTools ?? [], settings: o.settings as Record<string, unknown> };
  }

  private previewKey(): string {
    return `${this.log.meta.model ?? null}|${this.log.meta.permissionMode ?? this.opts.permissionMode ?? null}`;
  }

  /** 권한 모드와 승인 콜백도 실행처럼 — 콜백이 없으면 Claude Code 가 EnterPlanMode 같은 도구를 빼서 messages 의 도구 목록이 달라진다. 가짜 API 라 도구를 부르지 않는다 */
  private capture(o: Options, more?: Parameters<typeof captureSystem>[2]): Promise<SystemCapture> {
    const mode = this.log.meta.permissionMode ?? this.opts.permissionMode ?? null;
    return captureSystem({ ...o, ...(mode ? { permissionMode: mode as any } : {}), allowDangerouslySkipPermissions: true, canUseTool: async () => ({ behavior: 'deny', message: 'preview' }) }, undefined, more);
  }

  private async run(opts: SessionOptions, checkModel = false) {
    const resume = opts.resume ?? this.log.meta.vendorSessionId ?? undefined;
    const permissionMode = opts.permissionMode ?? this.log.meta.permissionMode ?? undefined;
    this.preview = null; this.variants.clear(); // 이 실행의 옵션으로 다시 받는다
    const q = query({
      prompt: this.input,
      options: {
        ...this.loadOptions(opts),
        // SDK는 --model 값을 지원 목록에도 추가한다. 기억한 모델은 restoreModel에서 목록을 먼저 확인한다.
        ...(checkModel ? { model: undefined } : {}),
        includePartialMessages: true,
        includeHookEvents: true,
        forwardSubagentText: true,      // 서브에이전트의 텍스트·thinking 도 parent_tool_use_id 를 달고 온다 — 작업 카드 안에 중첩해 그린다
        agentProgressSummaries: true,   // task_progress 에 한 줄 진행 요약 (약 30초마다 짧은 포크, 비용은 작다)
        thinking: opts.thinking ?? { type: 'adaptive', display: 'summarized' },
        ...(opts.hooks ? { hooks: opts.hooks } : {}),
        ...(permissionMode ? { permissionMode: permissionMode as any } : {}),
        allowDangerouslySkipPermissions: true, // bypassPermissions 로 바꿀 수 있게 (그 자체로 우회하지 않는다 — 모드는 위 permissionMode)
        ...(this.log.meta.effort ? { effort: this.log.meta.effort as any } : {}),
        ...(resume ? { resume, ...(this.resumeAt ? { resumeSessionAt: this.resumeAt } : {}) } : {}),
        canUseTool: (toolName, input, { signal: _signal, ...o }) =>
          new Promise<PermissionResult>((resolve) => {
            const requestId = randomUUID().slice(0, 8);
            const req: ApprovalRequest = { requestId, toolUseId: o.toolUseID ?? null, name: toolName, input, suggestions: o.suggestions ?? [], vendor: o, ...reasonOf(o) };
            this.pending.set(requestId, { ...req, resolve });
            this.emit({ kind: 'approval.requested', ...req });
            this.emit({ kind: 'session.state', state: 'requires_action' });
          }),
      },
    });
    this.q = q;
    this.resumeAt = null;
    if (this.log.meta.effort && !checkModel) void this.fitEffort(q);
    try {
      for await (const m of q) this.onMessage(m);
      // ended 를 먼저 세운다 — session.exit 를 받은 serve 가 곧바로 close() 를 부르는데, 그때 ended 가 아니면 종료 줄이 한 번 더 남는다 (2026-10-08 실측)
      if (!this.ended && !this.restarting) { this.ended = true; this.emit({ kind: 'session.exit', reason: 'vendor process ended' }); }
    } catch (err) {
      if (this.restarting) return; // rewind 가 생성기를 닫은 것 — finally 가 처리
      // close() 뒤에 죽은 벤더 — superlite 서비스 중지·터미널 Ctrl-C 는 프로세스 그룹에 시그널을 보내 claude 도 같이 죽는다(exit 143). 종료는 close 가 이미 남겼다 (사용자 2026-10-11)
      if (this.ended) return;
      this.emit({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      if (!this.ended) { this.ended = true; this.emit({ kind: 'session.exit', reason: 'vendor process error' }); }
    } finally {
      this.q = null;
      if (this.restarting) { this.restarting = false; return; } // rewind 의 재기동 — 세션은 계속 산다
      this.ended = true;
      this.cancelPending('session ended');
      if (this.state !== 'exited' && !this.quiet) this.emit({ kind: 'session.state', state: 'exited' });
      this.log.close();
    }
  }

  private onMessage(m: SDKMessage) {
    // 벤더 세션 id 는 대화 기록이 생긴 뒤에만 남긴다 — 첫 프롬프트 전의 훅 알림(system hook_*)에도 session_id 가 실려 오지만 claude 는 아직 기록을 쓰지 않았고,
    // init 때도 아직 없다 (2026-11-08 실측). 그 id 로 --resume 하면 "No conversation found" 로 세션이 닫힌다 (ticket slcode-resume-empty-claude)
    if (m.type !== 'system' && 'session_id' in m && typeof m.session_id === 'string' && m.session_id !== this.log.meta.vendorSessionId) {
      this.log.updateMeta({ vendorSessionId: m.session_id });
    }
    const raw = this.rawOn ? m : undefined;
    // CLI 가 줄 선 입력을 꺼냈다 — 도구 결과에 끼워 같은 턴에, 또는 다음 턴을 열며. SDK 타입에 없는 메시지다 (CLI 2.1.322 실측, ticket mail-card-at-consume)
    const life = m as unknown as { type: string; command_uuid?: string; state?: string };
    if (life.type === 'command_lifecycle') { if (life.state === 'started' && life.command_uuid) this.took(life.command_uuid); return; }
    switch (m.type) {
      case 'system': {
        const s: any = m;
        if (s.subtype === 'init') {
          // init 은 턴마다 맨 앞에 온다. idle 에서 오면 send() 를 거치지 않은 턴이다 — background task 가 끝나 CLI 가 스스로 연 턴(task_notification 뒤).
          // 아래 session_state_changed 는 SDK 가 CLAUDE_CODE_SDK_READS_SESSION_STATE 로 받아 자기만 읽고 넘기지 않아 이 턴의 running 을 알 길이 이것뿐이다 (SDK 0.3.322 실측, ticket slcode-background-task-rerun-state)
          if (this.state === 'idle') this.emit({ kind: 'session.state', state: 'running' });
          this.model = this.log.meta.model ?? s.model ?? null;
          this.effort = this.log.meta.effort ?? s.effort ?? null;
          this.emit({
            kind: 'session.ready', vendor: 'claude', model: s.model, cwd: s.cwd, vendorSessionId: s.session_id, permissionMode: s.permissionMode,
            tools: s.tools ?? [], skills: this.shownSkills(s.skills ?? []), plugins: s.plugins ?? [], mcp: (s.mcp_servers as { name: string; status: string; source?: string }[] ?? []).map((m) => ({ name: m.name, status: m.status, ...(m.source ? { source: originOf(m.source, null, []) } : {}) })),
            slashCommands: s.slash_commands ?? [], agents: s.agents ?? [], version: s.claude_code_version ?? null,
          }, raw);
        } else if (s.subtype === 'session_state_changed') this.emit({ kind: 'session.state', state: s.state }, raw);
        else if (s.subtype === 'compact_boundary') this.emit({ kind: 'context.compacted', trigger: s.compact_metadata?.trigger ?? 'unknown', preTokens: s.compact_metadata?.pre_tokens ?? null }, raw);
        else if (s.subtype === 'hook_started') this.emit({ kind: 'hook', event: s.hook_event, phase: 'started', ok: null }, raw);
        else if (s.subtype === 'hook_response') this.emit({ kind: 'hook', event: s.hook_event, phase: 'response', ok: s.outcome !== 'error' }, raw);
        else if (s.subtype === 'local_command_output') { if (typeof s.content === 'string' && s.content) this.emit({ kind: 'text.delta', text: s.content }, raw); } // 슬래시 명령의 로컬 출력 — 답변처럼
        else if (s.subtype === 'worker_shutting_down') this.emit({ kind: 'error', message: `worker_shutting_down: ${s.reason}` }, raw);
        else if (s.subtype === 'task_started' || s.subtype === 'task_progress' || s.subtype === 'task_notification') {
          const usage = s.usage ? { tokens: s.usage.total_tokens ?? 0, toolUses: s.usage.tool_uses ?? 0, durationMs: s.usage.duration_ms ?? 0 } : null;
          const phase = s.subtype === 'task_started' ? 'started' : s.subtype === 'task_progress' ? 'progress' : 'ended';
          this.emit({ kind: 'task', phase, taskId: s.task_id, toolUseId: s.tool_use_id ?? null, description: s.description ?? '', agentType: s.subagent_type ?? null, background: !!s.is_backgrounded,
            summary: s.summary ?? null, lastTool: s.last_tool_name ?? null, status: phase === 'ended' ? s.status ?? null : null, usage }, raw);
        }
        return;
      }
      case 'stream_event': {
        const ev: any = (m as any).event;
        const parent = parentOf(m);
        if (ev?.type === 'content_block_delta') {
          if (ev.delta?.type === 'text_delta') this.emit({ kind: 'text.delta', text: ev.delta.text, ...parent }, raw);
          else if (ev.delta?.type === 'thinking_delta') this.emit({ kind: 'thinking.delta', text: ev.delta.thinking, ...parent }, raw);
        }
        return;
      }
      case 'assistant':
        if (typeof (m as any).uuid === 'string') this.lastUuid = (m as any).uuid;
        const synthetic = (m as any).message?.model === '<synthetic>';
        // 인증 실패·API 오류는 error 칸이 붙은 synthetic 메시지로 온다 ("Not logged in · Please run /login", 2026-10-15 실측) — 답변이 아니라 이 턴의 실패 사유다
        if (typeof (m as any).error === 'string' && !parentOf(m).parent) {
          const text = synthetic ? ((m as any).message.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('') || null : null;
          this.turnError = { code: (m as any).error, text };
          if (synthetic) return;
        }
        for (const b of (m as any).message.content as any[]) {
          const parent = parentOf(m);
          if (b.type === 'tool_use') this.emit({ kind: 'tool.start', toolUseId: b.id, name: b.name, input: b.input, ...parent }, raw);
          // 서브에이전트의 텍스트·thinking 은 스트림이 아니라 완성 블록으로 온다 (forwardSubagentText, 2026-09-30 실측) — 델타 하나로 낸다.
          // 슬래시 명령의 로컬 출력(/context·/cost 등)과 API 오류 문구도 model '<synthetic>' 인 assistant 메시지로 스트림 없이 온다 (2026-09-30 실측) — 같은 길
          else if ((parent.parent || synthetic) && b.type === 'text' && b.text) this.emit({ kind: 'text.delta', text: b.text, ...parent }, raw);
          else if (parent.parent && b.type === 'thinking' && b.thinking) this.emit({ kind: 'thinking.delta', text: b.thinking, ...parent }, raw);
        }
        return;
      case 'user': {
        const c = (m as any).message?.content;
        if (Array.isArray(c)) for (const b of c) if (b.type === 'tool_result') this.emit({ kind: 'tool.end', toolUseId: b.tool_use_id, ok: !b.is_error, summary: summarize(b.content), ...parentOf(m) }, raw);
        if (typeof (m as any).uuid === 'string') this.lastUuid = (m as any).uuid;
        return;
      }
      case 'result': {
        const r: any = m;
        // 이 턴이 받은 사용자 메시지 전부 — 턴 끝에 줄 서 한 턴으로 합쳐진 것과 도구 결과와 함께 들어간 것까지 (SDK 0.3.322 의 user_message_uuids).
        // 하나씩 꺼내면 합쳐진 턴마다 하나가 남아 core 가 끝없이 턴 중으로 보고 사람 메시지를 대기에 묶어 뒀다 (ticket slcode-queue-while-idle, 2026-12-02)
        const took: string[] = r.user_message_uuids ?? [];
        this.turnUuids = this.turnUuids.filter((u) => !took.includes(u));
        const base = { costUsd: r.total_cost_usd ?? null, durationMs: r.duration_ms ?? null, usage: usageOf(r.usage), uuid: this.lastUuid };
        const te = this.turnError; this.turnError = null;
        // subtype 은 인증 실패에도 success 다 (is_error true, 2026-10-15 실측) — 성공은 is_error·error 칸이 둘 다 없을 때만
        if (r.subtype === 'success' && !r.is_error && !te) this.emit({ kind: 'turn.end', ok: true, error: null, interrupted: false, ...base }, raw);
        else if (r.terminal_reason === 'aborted_streaming' || r.terminal_reason === 'aborted_tools') this.emit({ kind: 'turn.end', ok: false, error: null, interrupted: true, ...base }, raw);
        else {
          const error = te?.text || r.errors?.join('; ') || (typeof r.result === 'string' && r.result) || te?.code || r.subtype || 'error';
          const errorKind = te?.code === 'authentication_failed' || r.api_error_status === 401 ? 'auth' : null;
          this.emit({ kind: 'turn.end', ok: false, error, errorKind, interrupted: false, ...base }, raw);
        }
        this.log.updateMeta({ updatedAt: Date.now() }); // --continue 의 최근 기준
        // 다음 턴이 큐에 있으면 CLI 가 곧 집어간다 — 그래도 경계는 idle 로 보인다
        if (this.state !== 'exited') this.emit({ kind: 'session.state', state: 'idle' });
        return;
      }
      default:
        return;
    }
  }
}

/** 벤더 제안 규칙을 세션 한정으로 (t3code acceptForSession) — 제안이 없으면 도구 전체 허용 규칙 하나 */
/** canUseTool 옵션 → 화면용 사유 칸 (ticket approval-reason). decisionReasonType 은 SDK 가 보내지만 타입에 없다 (0.3.322 실측) */
function reasonOf(o: { decisionReason?: string; blockedPath?: string; defaultToNo?: boolean; suppressAlwaysAllowRule?: boolean }): Partial<ApprovalRequest> {
  const kind = (o as { decisionReasonType?: unknown }).decisionReasonType;
  return {
    ...(o.decisionReason ? { reason: o.decisionReason } : {}),
    ...(typeof kind === 'string' ? { reasonKind: kind } : {}),
    ...(o.blockedPath ? { blockedPath: o.blockedPath } : {}),
    ...(o.defaultToNo ? { defaultToNo: true as const } : {}),
    ...(o.suppressAlwaysAllowRule ? { noRemember: true as const } : {}),
  };
}

function sessionScoped(suggestions: PermissionUpdate[], toolName: string): PermissionUpdate[] {
  const scoped = suggestions
    .filter((s: any) => s && typeof s === 'object')
    .map((s: any) => ({ ...s, destination: 'session' })) as PermissionUpdate[];
  if (scoped.length) return scoped;
  return [{ type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination: 'session' } as PermissionUpdate];
}

/** getContextUsage 의 출처 글 (세션 구성 창) — 실행 중 query 와 미리 보기 실행이 같이 쓴다 */
function sourcesOf(c: Awaited<ReturnType<Query['getContextUsage']>>): VendorSources {
  return {
    memory: c.memoryFiles.map((m) => ({ path: m.path, type: m.type })),
    skills: (c.skills?.skillFrontmatter ?? []).map((k) => ({ name: k.name, source: k.source, plugin: k.pluginName ?? null, path: k.path ?? null })),
    agents: c.agents.map((a) => ({ name: a.agentType, source: a.source, plugin: a.pluginId?.replace(/@.*$/, '') ?? null, path: a.path ?? null })),
  };
}
