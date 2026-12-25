// core — 세션 하나를 쥔 프로세스 (ticket slcode-core-serve-split, 설계 ws docs/report/slcode-core-serve-split.md, 사용자 확정 2026-10-15).
// serve 가 detached 로 띄운다 (coreMain.ts). 세션(벤더 SDK)·이벤트 로그·세션 소켓·받은 메시지·입력 초안·웹 토큰 검사를 여기서 맡고,
// Methods 는 sessions/<슬러그>/<id>/sock UDS 하나로만 낸다 (소켓 0600 이 곧 인증). 웹·stdio·서비스 웹은 serve 가 연결마다 이 소켓에 하나씩 붙어 중계한다.
// 받은 메시지(session.deliver)는 메모리에 두었다가 다음 idle 에 한 턴으로 넣는다 (여러 통이면 한 번에, mail.ts 머리표).
// 보관함은 없다 — 꺼진 세션에는 보내지 않는다 (ticket slcode-p2p-messaging, 사용자 2026-10-19).
// 수명: session.close·벤더 종료 → 세션을 닫고 소켓을 지우고 끝난다. 소유자(core.own 을 보낸 연결 하나)가 close 없이 끊기면
// OWNER_GRACE 동안 새 소유자를 기다리고 없으면 닫는다 (기동 직후도 같다). 로그는 남아 --resume 으로 이어간다.
// 교체 (3단계): 새 코드의 serve 가 core.retire {pkg} 를 보내면 idle 을 기다렸다가 그 설치 폴더의 coreMain 으로 새 core 를 띄우고, core.replaced 를 알린 뒤 내려간다.
// 상태는 넘기지 않는다 — idle 이면 세션 내용은 디스크에 있고, 메모리에만 있는 입력 초안은 세션 폴더의 draft 파일로 넘긴다.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readWindows, writeWindow, windowTokens, selectedWindow, type WindowSettings, type WindowRange } from './contextWindow.js';
import { ClaudeSession } from './session.js';
import { CodexSession, codexRunnable } from './codex.js';
import { AcpSession, acpRunnable, acpVendor } from './acp.js';
import { CLAUDE_EFFORTS, PARAM_ENV, sessionEnvError, sessionParamsError, type AgentSession, type Command } from './base.js';
import { EventLog, historyPage, outline, promptTurns, summarize, type SessionMeta, type SessionParent } from './eventLog.js';
import { isLoopback, reachable, sockAlive, spawnCore } from './live.js';
import { BUILD, BUILTIN_DIR, PKG, VERSION, connectSession, replacing, replacingMark, type RpcClient } from './client.js';
import { corePaths, ensureDir, readOrCreateToken, sessionDir } from './paths.js';
import { formatMail, newMail, parseMails, sendMail, sessionMeta } from './mail.js';
import { CLAUDE_PREFIX, peerDir, peerName, startPeer } from './claudePeer.js';
import { ANSWERED, Children, teamOf, teamOptionsError } from './children.js';
import { DEFAULT_BASE_PROMPT, DEFAULT_CODEX_PROMPT, DEFAULT_SLCODE_PROMPT, familyPrompt, SLCODE_PROMPT } from './prompt.js';
import { listAgents, modelVendor } from './teamAgents.js';
import { FLOW_TOOL_NAMES, PAIR_TOOL_NAME, TEAM_TOOL_NAMES, slcodeMcp, slcodeToolDocs } from './teamTools.js';
import { enterText, Flow, FLOW_DIR, flowText, startVars, type Prepared } from './flow.js';
import { listFlows, type FlowPlugin } from './flowDef.js';
import { Background, BG_DIR, BG_STOP_TOOL, endText } from './background.js';
import { Terms, loginInfo } from './terms.js';
import { blockInspect, CODEX_ROUTE, codexArgs, codexUpstream, inspectBlocked, inspectEnv, keepsFirstParty, sdkVersion, startInspect, turnCalls, upstreamOf, type InspectProxy } from './inspect.js';
import { InspectStore, maybeSweep } from './inspectDb.js';
import { Activity } from './activity.js';
import { enabledClaudePlugins, MARKETPLACE } from 'slcode-plugin/agentExport';
import { pluginOverlaps } from './pluginOverlap.js';
import { childProfile, claudeLoad, DEFAULT_PROFILE, getProfile, listProfiles, loadSpec, profileSummary, sessionProfile, type Profile, type Units } from './profiles.js';
import { promptOption } from './promptCapture.js';
import { stripEnv } from './childEnv.js';
import { dropSections, effect, isUnitKey, join, pieces, slcodeSection, unitDef, unitOptions, UNITS, type UnitDef, type UnitValue } from './units.js';
import { gitStatusText, pinBasis, pinnedBlocks, readPinned, writePinned } from './pinnedPrompt.js';
import { normalizer } from './systemPrompt.js';
import { listEntry, readList, writeList, type ListEntry, type ListNames } from './listCache.js';
import { labelSystem, listHooks, listStyles, type LoadSources } from './preview.js';
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from '@anthropic-ai/claude-agent-sdk';
import { readScripts } from 'slcode-plugin/agentHooks';
import { BUILD_FILES } from 'slcode-plugin/agentBuild';
import { latestVersion, promptNames, sessionPrompt, type PromptRef } from './promptLibrary.js';
import { claudeSessionExists } from './vendor.js';
import { ContextHistory } from './contextHistory.js';
import { codexReads, extraFiles, instructionText, slcodeFiles } from './contextFiles.js';
import { claudeConnection, claudeThinking, codexProviderArgs, codexProviderEnv, getProvider, modelLimits, providerOpenError, readProviders, type Provider } from './provider.js';
import { cachedModels, loginDir, prefetchModels, saveModels } from './modelCache.js';
import { startupDefaults, rememberChoice } from './startupDefaults.js';
import { handoffInput, missingSession, rebuild, recoverHandoff, switchConversation } from './handoff.js';
import { agentPaths, currentBuilds, loadSessionPlugins, reloadSessionPlugins, sessionCandidates, sessionLoads, SESSION_LINKS, unlinkSessionPlugins, type Loaded, type SessionPlugins } from 'slcode-plugin/agentPlugins';
import { HookRunner, type LoadedCommand } from 'slcode-plugin/hookRunner';
import { commandTable, completeInput, fullName, resolveCommand } from './pluginCommands.js';
import { CoreError, ERR, FILES, PERMISSION_MODES, PROTOCOL_VERSION, TEAM_PRESETS, type AgentCommandEvent, type AgentHookEvent, type ApprovalRequest, type Attachment, type LoggedEvent, type Mail, type QueueItem, type MethodName, type TeamOptions, type TeamAgent, type Methods, type RequestFrame, type SessionInfo, type CoreEventBody, type PreviewBlock, type PluginOverlap, type PermissionMode, type Vendor } from './protocol.js';
import { parentBranch, type Worktree } from './worktree.js';

const SDK_ENV = stripEnv(process.env);
/** 커밋하지 않은 변경의 줄 수 (ticket slcode-side-panel-polish, 사용자 2026-12-20) — 작업 트리 대 HEAD(첫 커밋 전이면 빈 트리)와 추적하지 않는 새 파일의 줄.
 *  이진 파일은 세지 않는다. 새 파일은 1MB 넘는 것과 2000개 너머는 건너뛴다(ponytail: 큰 생성물 폴더에서 느려지지 않게) */
async function uncommitted(top: string, git: (args: string[]) => Promise<string | null>): Promise<{ added: number; removed: number }> {
  const base = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'])) ? 'HEAD' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const [stat, others] = await Promise.all([git(['diff', base, '--numstat']), git(['ls-files', '--others', '--exclude-standard', '--full-name', '--', ':/'])]);
  let added = 0, removed = 0;
  for (const l of stat?.split('\n') ?? []) { const [a, d] = l.split('\t'); if (a !== '-') { added += Number(a) || 0; removed += Number(d) || 0; } }
  for (const f of others?.split('\n').slice(0, 2000) ?? []) {
    try {
      const file = path.join(top, f);
      if ((await fs.promises.stat(file)).size > 1 << 20) continue;
      const b = await fs.promises.readFile(file);
      if (b.includes(0)) continue;
      let n = 0; for (const c of b) if (c === 10) n++;
      added += n + (b.length && b[b.length - 1] !== 10 ? 1 : 0);
    } catch { /* 그사이 지워진 파일 */ }
  }
  return { added, removed };
}

/** 세션 안의 `slcode` 가 이 core 를 띄운 판이 되게 — 벤더 env 의 PATH 맨 앞에 설치 폴더의 bin/ (ticket slcode-session-bin-path, 사용자 2026-10-24).
 *  플러그인은 ~/.local/bin 같은 일반 PATH 위치에 런처를 두지 않는다. 런처(bin/slcode, Windows 는 bin/slcode.cmd)가 없으면(소스 체크아웃의 dist) 그대로.
 *  Windows env 의 PATH 이름은 Path 처럼 대소문자가 섞여 온다 — 있는 이름에 넣는다 */
export function withBinPath(env: NodeJS.ProcessEnv, pkg: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const win = platform === 'win32';
  const bin = path.join(pkg, 'bin');
  if (!fs.existsSync(path.join(bin, win ? 'slcode.cmd' : 'slcode'))) return env;
  const key = (win && Object.keys(env).find((k) => k.toUpperCase() === 'PATH')) || 'PATH';
  return { ...env, [key]: env[key] ? `${bin}${win ? ';' : ':'}${env[key]}` : bin };
}
/** codex 명령의 PATH 를 이 env 의 PATH 로 고정하는 app-server 인자 (ticket slcode-session-path-rc-override, 사용자 2026-10-31).
 *  codex 의 셸 스냅숏은 rc 를 읽은 뒤의 PATH 를 저장해 명령마다 쓴다 — rc 가 ~/.local/bin 을 앞에 붙이면 옛 slcode 로 간다(0.165 실측).
 *  policy 의 set 은 스냅숏 뒤에 다시 export 된다. Claude Code 의 Bash 도구도 띄울 때 PATH 로 되돌리므로 같은 규칙 */
export function codexPathArgs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const key = (platform === 'win32' && Object.keys(env).find((k) => k.toUpperCase() === 'PATH')) || 'PATH';
  return env[key] ? ['-c', `shell_environment_policy.set.${key}=${JSON.stringify(env[key])}`] : [];
}
/** 소유자가 close 없이 끊긴 뒤(SIGKILL·크래시) 새 소유자를 기다리는 시간 — 카드 핸드오프·serve 재기동의 틈. 빈 값·숫자 아님은 기본값 */
const OWNER_GRACE_MS = (Number(process.env.SLCODE_OWNER_GRACE_SECS) > 0 ? Number(process.env.SLCODE_OWNER_GRACE_SECS) : 10) * 1000;
/** 벤더 종료를 기다리는 상한 — core 는 detached 라 superlite 의 SIGKILL(서비스 중지 3초 뒤)이 닿지 않는다. 넘으면 정리하고 끝낸다 */
const CLOSE_DEADLINE_MS = 5000;
/** 다른 벤더 목록 받기를 세션이 뜬 뒤 이만큼 미룬다 — 기동·첫 턴과 겹치지 않게 */
const PREFETCH_DELAY_MS = 3000;
const VENDOR_LABEL: Record<Vendor, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
/** 교체 중 표시의 기한 — 그동안 붙으려는 쪽(CLI·serve)이 새 core 를 기다린다. 벤더 종료(CLOSE_DEADLINE_MS)와 새 core 기동이 이 안에 든다 */
const REPLACE_MS = 30000;
/** 교체 때 입력 초안을 넘기는 세션 폴더의 파일 — 새 core 가 읽고 지운다 */
const DRAFT_FILE = 'draft';

/** serve 가 core 에 넘기는 것 — 세션을 고르고 띄우는 데 필요한 최소한 (어느 세션을 이을지는 CLI·serve 가 이미 골랐다) */
export type CoreOptions = {
  dir?: string;
  cwd: string;
  /** 새 세션의 부모 (SessionMeta.parent) */
  parent?: SessionParent;
  /** 이어받을 세션 id (저장 세션). 없으면 새 세션 */
  resume?: string;
  title?: string;
  raw?: boolean;
  permissionMode?: string;
  /** 새 세션의 모델 — meta.model 로 남겨 벤더가 기동 때 읽는다. 생략하면 시작 설정을 읽는다. 이어받는 세션은 meta 를 따른다 */
  model?: string;
  /** 새 세션의 effort — meta.effort 로 남겨 벤더가 기동 때 읽는다. 모델에 없는 값이면 어댑터가 알리고 벤더 기본으로 (effortMisfit) */
  effort?: string;
  /** 새 세션의 첫 프롬프트 — 세션을 만들자마자 넣는다. 벤더 준비 전이라도 첫 턴으로 돈다 (ticket slcode-new-effort-prompt) */
  prompt?: string;
  /** 새 세션의 벤더 — 기억한 값이 없으면 claude. 이어받는 세션은 meta.vendor 를 따른다 */
  vendor?: Vendor;
  /** 새 세션의 custom provider id (ticket slcode-custom-provider) — meta.provider 로 남긴다. vendor 는 그 프로바이더의 엔진이어야 한다 */
  provider?: string;
  /** 새 세션의 시작 프로필 이름 (ticket slcode-session-profile) — meta.profile 로 남긴다. 없으면 default. 이어받는 세션은 meta 를 따른다 */
  profile?: string;
  /** 시작 화면에서 연 새 세션 — meta.fromStart 로 남긴다 */
  fromStart?: boolean;
  /** 벤더 전환으로 뜬 core — 전환 뒤 첫 입력 전에 새 벤더가 뜨지 못하면 meta 를 이 옛 벤더 값으로 되돌려 다시 띄운다 (ticket slcode-model-switch-wait, 사용자 결정 2026-11-29) */
  revert?: Pick<SessionMeta, 'vendor' | 'provider' | 'model' | 'effort' | 'vendorSessionId' | 'handoff' | 'forkFrom' | 'forkAt' | 'inspect'>;
  /** 화면에서 고른 벤더로 교체한 경우에만, 기동 성공 후 기억한다. */
  rememberVendor?: boolean;
  /** 새 세션의 env (ticket slcode-new-session-env) — meta.env 로 남겨 띄울 때마다 벤더 env 에 넣는다. 이어받는 세션에 주면 bad_request */
  env?: Record<string, string>;
  /** 새 세션의 세션 인자 (ticket slcode-agent-plugin-part-when) — meta.params 로 남겨 띄울 때마다 SLCODE_PARAM_<이름> env·에이전트 플러그인 part 조건·js/ts 훅에 준다. 이어받는 세션에 주면 bad_request */
  params?: Record<string, string>;
  /** 새 세션을 inspect 로 — 입구 설정(Settings.inspect)을 CLI 가 읽어 넘긴다. 이어받는 세션은 meta.inspect 를 따르고, false 면 끈다 (--no-inspect) */
  inspect?: boolean;
  /** 새 세션이 팀원을 만들지 못한다 — 입구 설정(Settings.team)이 꺼졌을 때 CLI 가 넘긴다. meta.noTeam 으로 남긴다 (ticket slcode-team-agent) */
  noTeam?: boolean;
  /** 리더가 띄우는 팀원의 관여 옵션 (Children.spawn) — meta.team 으로 남기고, noTeam 이면 meta.noTeam 도 */
  team?: TeamOptions;
  /** 팀원의 에이전트 정의 (teamAgents.ts) — meta.agent 로 남긴다 */
  agent?: TeamAgent;
  /** flow 의 팀원 노드를 맡긴다 — meta.flowNode 로 남긴다 (ticket slcode-flow-team-node) */
  flowNode?: string;
  /** 팀원의 git worktree (worktree.ts, CLI 가 만든다) — meta.worktree 로 남긴다 */
  worktree?: Worktree;
  /** 새 세션이 뜨자마자 시작할 flow — 이름 또는 절대 경로 (ticket slcode-team-new-flow). 못 찾거나 틀리면 세션을 만들지 않는다. meta 에는 남기지 않는다 */
  flow?: string;
  /** 그 flow 의 변수 처음 값 — team new --var (ticket slcode-orchestrate-role-switch). 틀리면 세션을 만들지 않는다 */
  flowVars?: Record<string, string>;
  log?: (msg: string) => void;
};

export type CoreHandle = { sock: string; session: SessionInfo; close: (reason?: string) => Promise<void>; done: Promise<void> };

/** 없는 폴더로는 벤더가 뜨지 못한다 — core 가 뜬 뒤 죽기 전에 사유를 알려 거절한다 (ticket slcode-small-fixes-1025) */
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** 프로필이 고른 프롬프트 이름 → 세션에 적을 판(그 프롬프트의 최신). 고르지 않았거나 없는 이름이면 undefined — 벤더 기본 (ticket slcode-prompt-library) */
const promptRefOf = (name: string | undefined, dir: string): PromptRef | undefined => { if (!name) return undefined; const v = latestVersion(dir, name); return v === null ? undefined : { name, version: v }; };
/** 그 폴더에서 마지막으로 만든 세션의 프로필(지금 이름) — 팀원·자식·짝 세션은 사람이 고른 것이 아니라 빼고 fork 는 넣는다. 지운 프로필이면 undefined(default) */
function lastProfile(sessionsDir: string, cwd: string, dir: string): string | undefined {
  const last = EventLog.list(sessionsDir).filter((m) => m.cwd === cwd && !m.team && (!m.parent || m.parent.kind === 'fork')).sort((a, b) => b.createdAt - a.createdAt)[0];
  const p = last && sessionProfile(last.profile, dir);
  return p && !p.missing ? p.name : undefined;
}

/** 새 메인과 새 짝만 시작값을 읽는다. 연결하지 않은 팀원도 리더의 선택을 따른다. */
async function newSessionOptions(dir: string, opts: CoreOptions): Promise<{ opts: CoreOptions; checkModel?: boolean; notice?: string }> {
  if (opts.team || (opts.parent && opts.parent.kind !== 'pair')) return { opts };
  const saved = startupDefaults(dir, opts.parent ? 'side' : 'main');
  const permissionMode = opts.permissionMode ?? saved.permissionMode;
  // --vendor는 공식 계정으로 시작한다. 명시한 모델에는 다른 모델의 effort를 섞지 않는다.
  if (!saved.vendor || opts.provider || opts.model || (opts.vendor && (opts.vendor !== saved.vendor || saved.provider))) {
    return { opts: { ...opts, permissionMode } };
  }
  const custom = saved.provider ? getProvider(dir, saved.provider) : null;
  const env = { ...SDK_ENV, ...opts.env }, acp = acpVendor(saved.vendor);
  const missingProvider = saved.provider && (!custom || custom.vendor !== saved.vendor || !custom.models.length);
  const missingBin = !opts.vendor && !missingProvider && (acp ? await acpRunnable(acp, env) : saved.vendor === 'codex' && await codexRunnable(env));
  if (missingProvider || missingBin) {
    const why = `기억한 공급자(${saved.provider ?? saved.vendor})를 사용할 수 없습니다.`;
    // 다른 공급자에게 첫 프롬프트를 보내지 않는다.
    if (opts.prompt) throw new CoreError(ERR.badRequest, why);
    return { opts: { ...opts, permissionMode: opts.permissionMode ?? 'default' }, notice: why + ' Claude로 시작합니다.' };
  }
  const missingModel = custom && saved.model && !custom.models.includes(saved.model);
  return {
    opts: { ...opts, permissionMode, vendor: saved.vendor, provider: saved.provider, model: missingModel ? undefined : saved.model,
      effort: opts.effort ?? (missingModel ? undefined : saved.effort) },
    checkModel: !custom && !!saved.model,
    notice: missingModel ? `기억한 모델 ${saved.model}이 없어 ${custom.name}의 기본 모델로 시작합니다.` : undefined,
  };
}

export async function runCore(opts: CoreOptions): Promise<CoreHandle> {
  const log = opts.log ?? (() => {});
  const P = corePaths(opts.dir);
  ensureDir(P.sessionsDir);
  const migrated = EventLog.migrate(P.sessionsDir);
  if (migrated) log(`moved ${migrated} session(s) under cwd folders`);

  // ---- 세션 로그: 새로 / --resume
  const isMode = (m: unknown) => (PERMISSION_MODES as readonly unknown[]).includes(m);
  if (opts.permissionMode !== undefined && !isMode(opts.permissionMode)) throw new CoreError(ERR.badRequest, `mode ${PERMISSION_MODES.join('|')}`);
  let logFile: EventLog;
  let checkModel = false, startupNotice: string | undefined;
  if (opts.resume) {
    if (opts.env && Object.keys(opts.env).length) throw new CoreError(ERR.badRequest, 'env is only for a new session — a resumed session keeps its own env');
    if (opts.params && Object.keys(opts.params).length) throw new CoreError(ERR.badRequest, 'params are only for a new session — a resumed session keeps its own params');
    const found = EventLog.open(P.sessionsDir, opts.resume);
    if (!found) throw new CoreError(ERR.noSession, `no session ${opts.resume}`);
    if (await sockAlive(found.sockPath)) throw new CoreError(ERR.badRequest, `session ${opts.resume} is live — another slcode is serving it`);
    if (!isDir(found.meta.cwd)) throw new CoreError(ERR.badRequest, `session folder is gone: ${found.meta.cwd}`);
    if (opts.title !== undefined) found.updateMeta({ title: opts.title });
    // --no-inspect 는 켜져 있던 세션만 끈다 — 켠 적 없는 세션엔 값을 남기지 않는다 (inspect 버튼은 켠 적 있는 세션에만 보인다)
    if (opts.inspect === false && found.meta.inspect) found.updateMeta({ inspect: false });
    // 메뉴에서 뺀 옛 모드(acceptEdits·plan)는 auto 로 고쳐 쓴다 — core 교체도 이 길이라 업데이트 뒤 첫 기동에서 바뀐다 (ticket slcode-permission-modes-three)
    if (found.meta.permissionMode && !isMode(found.meta.permissionMode)) found.updateMeta({ permissionMode: 'auto' });
    logFile = found;
    recoverHandoff(logFile);
  } else {
    if (!isDir(opts.cwd)) throw new CoreError(ERR.badRequest, `not a folder: ${opts.cwd}`);
    if (opts.profile !== undefined && !getProfile(opts.profile, P.dir)) throw new CoreError(ERR.badRequest, `no profile ${opts.profile} (slcode profile list)`);
    // 시작 화면에서 연 새 세션과 side chat 의 새 짝(빈 새 채팅, ticket dualchat-any-vendor)은 그 폴더에서 마지막으로 만든 세션의 프로필로 시작한다 (ticket profile-start-friction, 사용자 2026-12-06) — 프로필을 세션마다 다시 고르지 않게
    const profile = opts.profile ?? (opts.fromStart || opts.parent?.kind === 'pair' ? lastProfile(P.sessionsDir, opts.cwd, P.dir) : undefined);
    for (const k of Object.keys(opts.env ?? {})) { const why = sessionEnvError(k); if (why) throw new CoreError(ERR.badRequest, why); }
    { const why = sessionParamsError(opts.params ?? {}); if (why) throw new CoreError(ERR.badRequest, why); }
    ({ opts, checkModel = false, notice: startupNotice } = await newSessionOptions(P.dir, opts));
    // custom provider (ticket slcode-custom-provider) — 벤더는 그 프로바이더의 엔진.
    const prov = opts.provider !== undefined ? getProvider(P.dir, opts.provider) : null;
    if (opts.provider !== undefined && !prov) throw new CoreError(ERR.badRequest, `no provider ${opts.provider}`);
    if (prov && opts.vendor && opts.vendor !== prov.vendor) throw new CoreError(ERR.badRequest, `provider ${prov.id} runs on ${prov.vendor}, not ${opts.vendor}`);
    const meta: SessionMeta = {
      id: randomUUID().slice(0, 8), vendor: prov?.vendor ?? opts.vendor ?? 'claude', cwd: opts.cwd, title: opts.title ?? null, ...(prov ? { provider: prov.id } : {}),
      vendorSessionId: null, createdAt: Date.now(), permissionMode: opts.permissionMode ?? 'auto', raw: opts.raw ?? false,
      ...(opts.model || prov?.models[0] ? { model: opts.model || prov!.models[0] } : {}), ...(opts.effort && (!prov || prov.features.effort) ? { effort: opts.effort } : {}), ...(opts.inspect ? { inspect: true } : {}),
      ...(profile && profile !== DEFAULT_PROFILE ? { profile } : {}), ...(opts.fromStart ? { fromStart: true } : {}),
      // system prompt 는 만들 때 프로필이 고른 프롬프트의 최신 판을 적는다 — 그 뒤 새 판이 생겨도 이 세션은 올리기 전까지 그대로 (ticket slcode-prompt-library)
      ...((): { prompt?: PromptRef } => { const r = promptRefOf(sessionProfile(profile, P.dir).profile.prompt, P.dir); return r ? { prompt: r } : {}; })(),
      ...(opts.env && Object.keys(opts.env).length ? { env: opts.env } : {}),
      ...(opts.params && Object.keys(opts.params).length ? { params: opts.params } : {}),
      ...(opts.parent ? { parent: opts.parent } : {}),
      ...(opts.team ? { team: opts.team } : {}), ...(opts.agent ? { agent: opts.agent } : {}), ...(opts.flowNode ? { flowNode: opts.flowNode } : {}), ...(opts.noTeam || opts.team?.noTeam ? { noTeam: true } : {}),
      ...(opts.worktree ? { worktree: opts.worktree } : {}),
    };
    // 처음 시작하는 권한은 auto. 이미 있는 세션의 null(벤더 기본 = 승인 요청)은 건드리지 않는다.
    logFile = EventLog.create(P.sessionsDir, meta);
  }
  const cwd = logFile.meta.cwd;
  // custom provider (ticket slcode-custom-provider, 사용자 결정 2026-11-25) — 띄울 때마다 providers.json 의 지금 값. 지웠거나 엔진이 바뀌었으면 열지 않는다:
  // 공식 계정으로 몰래 넘어가 다른 곳에 대화를 보내지 않게
  { const why = providerOpenError(P.dir, logFile.meta); if (why) throw new CoreError(ERR.badRequest, why); }
  const provider: Provider | null = logFile.meta.provider ? getProvider(P.dir, logFile.meta.provider) : null;
  // 벤더 자식(과 그 Bash 도구가 띄우는 명령)이 자기 세션을 알게 — 세션 안의 `slcode mail/check/ask/reply` 가 이걸 읽는다 (사용자 확정 2026-10-02).
  // 그 `slcode` 는 이 판이다 (withBinPath). 세션 env(meta.env, ticket slcode-new-session-env)는 셸에서 물려받은 값 위·SLCODE_SESSION_ID 아래 —
  // 벤더를 다시 띄우는 길(rewind·reopen·교체)과 Codex env 가 모두 이 값에서 시작한다. 에이전트 플러그인 manifest env 는 그 위에 얹힌다
  // 세션 인자(meta.params, ticket slcode-agent-plugin-part-when)는 SLCODE_PARAM_<이름> 으로 — 물려받은 SLCODE_PARAM_* 는 지운다. leader 세션 안에서 친 slcode new 의
  // core 는 leader 의 env 를 물려받으므로, 지우지 않으면 worker 의 훅이 leader 의 값을 읽는다 (사용자 2026-11-02)
  const params = logFile.meta.params ?? {};
  // 팀원 세션 (ticket slcode-team-agent, 사용자 결정 2026-11-07~08) — 리더 core 가 띄운 팀원은 meta.team 에 관여 옵션, link 팀원은 meta.parent {kind: child}.
  // 옵션은 끊기(session.unlock)로 바뀌므로 쓸 때마다 meta 에서 읽는다 (team()). 팀원을 만들 수 있는지는 meta.noTeam — 설정의 "새 세션 팀원" 이나 noTeam 팀원.
  // link 팀원의 벤더 env 에는 SLCODE_PARENT_ID(`slcode mail leader`), selfEnd 팀원에는 SLCODE_SELF_END=1(flow 스크립트가 닫기 전에 본다) — 물려받은 값은 지운다
  const team = () => teamOf(logFile.meta);
  const parentId = team()?.link && logFile.meta.parent?.kind === 'child' ? logFile.meta.parent.id : null;
  const canTeam = !logFile.meta.noTeam;
  const shell = Object.fromEntries(Object.entries(SDK_ENV).filter(([k]) => !k.toUpperCase().startsWith(PARAM_ENV) && k !== 'SLCODE_PARENT_ID' && k !== 'SLCODE_SELF_END'));
  const env: NodeJS.ProcessEnv = withBinPath({ ...shell, ...logFile.meta.env, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [PARAM_ENV + k, v])), SLCODE_SESSION_ID: logFile.meta.id, ...(parentId ? { SLCODE_PARENT_ID: parentId } : {}), ...(team()?.selfEnd ? { SLCODE_SELF_END: '1' } : {}) }, PKG);
  // background 실행 (ticket slcode-background-run-tool, 사용자 결정 2026-11-23) — 명령은 벤더 env 로. 스스로 끝나면 메일로 스스로 받는다 (idle 이면 턴이 열린다).
  // 교체 때는 손만 떼고(release) 새 core 가 이어 맡는다(adopt). 닫기에는 끈다
  const terms = new Terms(); // 터미널 창 (ticket plugin-float-terminal) — 명령은 세션의 벤더 env·세션 폴더
  const bgs: Background = new Background({ dir: path.join(logFile.dir, BG_DIR), env, log, onEnd: (t) => take(newMail({ from: `bg:${t.id}`, to: sid, kind: 'exited', body: endText(t) })),
    onChange: () => { if (!closed) broadcast('session.bg', { id: sid, tasks: bgs.list() }); } }); // 화면의 background 표시
  // flow (ticket slcode-flow-core, 사용자 결정 2026-11-28) — 스크립트 노드는 이 core 가 벤더 env·세션 폴더로 실행한다. 도는 동안은 교체를 미루고 끝나면 다시 본다
  // 팀원 노드 (ticket slcode-flow-team-node, 사용자 결정 2026-11-28) — 노드에 들어갈 때마다 새 link 팀원. 메인이 닫히면 같이 닫히고(endWithLeader) 끝남 알림은 없다.
  // next 뒤 지나온 길은 메시지(kind=flow, from flow:<이름>)로 이 세션에 — 바로 넣는다(fast) (사용자 결정 2026-11-29)
  const flow = new Flow({
    dir: path.join(logFile.dir, FLOW_DIR), cwd, stateDir: P.dir, env, log, onIdle: () => maybeRetire(),
    team: {
      start: (node, n, prompt, def) => {
        if (def?.mode !== undefined && !(PERMISSION_MODES as readonly string[]).includes(def.mode)) throw new Error(`agent ${def.name}: unknown mode '${def.mode}' (${def.file})`);
        const m = n.model ?? def?.model, mv = m ? modelVendor(m) : null;
        return spawnChild({
          cwd, title: n.as ?? node, vendor: mv?.vendor, model: mv?.model, effort: def?.effort, mode: def?.mode, profile: def?.profile, prompt,
          team: { endWithLeader: true }, ...(def ? { agent: { name: def.name, instructions: def.instructions } } : {}), flowNode: node,
        });
      },
      close: (id) => children.call(id, 'session.close').then(() => {}),
    },
    plugins: () => flowPlugins(),
    tell: (from, text) => take(newMail({ from, to: sid, kind: 'flow', body: text })),
    finalExit: (file, name, exit) => {
      if (exit !== 'land' || (name !== 'worker' && name !== 'leader') || !team()?.selfEnd || session.finalTurn) return;
      // 같은 이름의 프로젝트 flow 나 설치한 orchestrate 가 내장판을 가릴 수 있다.
      const source = path.join(BUILTIN_DIR, 'orchestrate', 'main', 'flows', name, 'FLOW.yaml');
      const linked = path.join(linksDir, SESSION_LINKS, 'orchestrate', 'flows', name, 'FLOW.yaml');
      if (file !== source && file !== linked) return;
      if (file === linked && !sessionCandidates(P.dir, BUILTIN_DIR).some(c => c.name === 'orchestrate' && c.builtin)) return;
      return () => {
        session.finalTurn = true;
        // clean-worktree --self 가 다른 프로세스에서 남긴 removedAt 을 턴 끝의 meta 쓰기가 덮지 않게 한다.
        const wt = logFile.meta.worktree && sessionMeta(P.sessionsDir, sid)?.worktree;
        if (wt?.removedAt) logFile.meta.worktree = wt;
        session.notice('land 처리가 완료됐습니다. 이번 턴이 끝나면 세션이 종료됩니다.');
        if (calmForCommand()) setImmediate(closeAfterLand); // 이미 턴이 끝났으면 next 응답을 먼저 보낸다
        return 'Land succeeded. Give the user your final answer now. This session closes when this turn ends.';
      };
    },
    onChange: (view) => { if (!closed) broadcast('session.flow', { id: sid, view }); }, // 화면의 flow 알약 (ticket slcode-flow-status-line)
  });
  // flow 의 팀원 노드를 맡은 팀원 — slcode flow next·status 는 리더의 flow 로 넘긴다. 판정한 턴이 끝나 쉬면 닫는다 (사용자 결정 2026-11-28)
  const flowLeader = parentId && logFile.meta.flowNode ? parentId : null;
  let flowDecided = false;
  async function toLeader<K extends 'session.flowNext' | 'session.flowStatus'>(method: K, params: Omit<Methods[K]['params'], 'id' | 'teammate'>): Promise<Methods[K]['result']> {
    const m = sessionMeta(P.sessionsDir, flowLeader!);
    let c: RpcClient<Methods>;
    try { c = await connectSession(new EventLog(P.sessionsDir, m!).sockPath); }
    catch { throw new CoreError(ERR.flowRefused, `the session that started you (${flowLeader}) is not running, so its flow cannot hear from you now`); }
    try { return await c.request(method, { ...params, id: flowLeader!, teammate: sid } as Methods[K]['params']); } finally { c.close(); }
  }
  /** 요청 연결이 끊기면 끊기는 signal — 동기 노드를 기다리던 flow next·enter 나 tool 이 풀려 결과가 메시지로 간다 (ticket slcode-builtin-orchestrate, 사용자 결정 2026-12-01) */
  const gone = new WeakMap<Conn, AbortController>();
  /** 이름 → 글 — flow 변수 처음 값 (ticket slcode-orchestrate-role-switch) */
  const strings = (v: unknown, what: string): Record<string, string> | undefined => {
    if (v === undefined) return undefined;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'string')) throw new CoreError(ERR.badRequest, `${what} must map names to text`);
    return v as Record<string, string>;
  };
  const goneSignal = (c: Conn) => { let a = gone.get(c); if (!a) gone.set(c, (a = new AbortController())); return a.signal; };
  const notForTeammate = () => { if (flowLeader) throw new CoreError(ERR.flowRefused, `this session works on node [${logFile.meta.flowNode}] of the flow of session ${flowLeader}; only that session enters or leaves flows, and a teammate node has no tools. Decide with slcode flow next <flow>:<name>.`); };
  // inspect (ticket slcode-inspect-proxy·slcode-inspect-default-on) — 켜져 있으면 벤더를 띄우기 전에 proxy 를 세우고 벤더 env 의 ANTHROPIC_BASE_URL 을 그리로.
  // 기록은 세션 폴더 inspect/inspect.db. proxy 를 띄운 core 는 3일마다 상태 폴더의 꺼진 세션 raw 를 정리한다 (기록이 늘어나는 것은 proxy 가 떠 있을 때뿐)
  const inspectDir = path.join(logFile.dir, 'inspect');
  const blockedFile = path.join(P.dir, FILES.inspectBlocked);
  let inspect: InspectProxy | null = null;
  let store: InspectStore | null = null;
  let sweeper: NodeJS.Timeout | null = null;
  let switching = false; // session.setInspect 가 벤더를 다시 띄우는 중 — 겹친 토글은 거절한다
  const sweep = () => void maybeSweep(path.join(P.dir, FILES.inspectSweep), path.join(P.dir, FILES.inspectSweepLock), P.sessionsDir, { log })
    .catch((e) => log(`inspect sweep failed: ${(e as Error).message}`));
  // codex (ticket slcode-inspect-codex) — proxy 주소는 app-server 인자(-c openai_base_url)로. 사용자가 정한 openai_base_url 은 app-server 가 뜬 뒤
  // config/read 로 알게 되므로(onConfig) 그 전에 proxy 에 온 요청은 기다렸다가 넘긴다
  const codex = logFile.meta.vendor === 'codex';
  // ACP 벤더 (acp.ts, ticket slcode-antigravity-vendor) — inspect·custom provider·에이전트 플러그인·Claude 로드 설정·system prompt 판·js 훅은 Claude·Codex 만이라 켜지 않는다
  const acp = acpVendor(logFile.meta.vendor);
  const claude = !codex && !acp;
  if (acp && logFile.meta.inspect) logFile.updateMeta({ inspect: false });
  let gotBase: (base: string | null) => void = () => {};
  const userBase = new Promise<string | null>((r) => (gotBase = r));
  let watching = false; // codex 감시 — proxy 를 세웠고 아직 성공한 턴이 없다
  const startProxy = async () => {
    const blocked = codex || provider ? null : inspectBlocked(blockedFile);
    if (blocked) throw new Error(`inspect is blocked for this Claude Code (Agent SDK ${blocked}): it does not treat the proxy as first party, so prompt caching and other features would be lost`);
    store ??= InspectStore.open(inspectDir);
    if (!inspect) {
      // custom 세션은 프로바이더 주소로 넘긴다 — 내부 플래그를 넣지 않으므로 1st party 감시도 없다
      inspect = provider
        ? await startInspect(store, provider.baseUrl, { log })
        : codex
        ? await startInspect(store, async (req) => codexUpstream(await userBase, req.headers), { prefix: CODEX_ROUTE, log })
        : await startInspect(store, upstreamOf(env), { watch: keepsFirstParty(env), onLost: firstPartyLost, log });
      watching = codex;
    }
    if (!sweeper) { sweep(); sweeper = setInterval(sweep, 3600_000); sweeper.unref(); }
    return inspect;
  };
  const vendorEnv = async () => {
    if (!logFile.meta.inspect || codex || provider) return env;
    return inspectEnv(env, (await startProxy()).url);
  };
  // custom 세션의 연결 (provider.ts) — 주소는 inspect 면 proxy. Claude 는 ClaudeSession 의 connection, Codex 는 -c model_providers 인자
  const providerUrl = async () => (logFile.meta.inspect ? (await startProxy()).url : provider!.baseUrl);
  // 모델의 토큰 한도는 띄울 때마다 지금 값 (ticket slcode-provider-token-limits) — 세션 중에 창에서 고쳐도 다음에 띄울 때 맞는다. 띄운 값은 limitsUp
  const limited = () => ({ ...provider!, limits: (getProvider(P.dir, provider!.id) ?? provider!).limits });
  const limitsNow = () => (provider ? JSON.stringify(modelLimits(limited(), logFile.meta.model)) : '');
  let limitsUp = limitsNow();
  const connection = async () => (provider && !codex ? claudeConnection(limited(), logFile.meta.model, await providerUrl()) : undefined);
  // codex — 에이전트 플러그인의 MCP(-c mcp_servers…)는 inspect 를 바꿔 다시 띄울 때도 함께 (agent 는 아래에서 채운다)
  // codex 명령의 PATH 는 띄운 PATH 로 고정 (codexPathArgs) — inspect 를 바꿔 다시 띄울 때도
  const codexBaseArgs = () => [...(agent?.codex.args ?? []), ...codexPathArgs(codexEnv())];
  const vendorArgs = async () => [...(codex ? codexBaseArgs() : []), ...(codex && provider ? codexProviderArgs(limited(), logFile.meta.model, await providerUrl()) : []), ...(logFile.meta.inspect && codex && !provider ? codexArgs((await startProxy()).url) : [])];
  /** 지난 기록을 읽는 DB — 켠 적 없는 세션엔 만들지 않는다 */
  const readStore = () => {
    if (!store && InspectStore.exists(inspectDir)) {
      try { store = InspectStore.open(inspectDir); } catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); }
    }
    return store;
  };
  // 에이전트 플러그인 (ticket slcode-agent-plugin, Codex 는 slcode-agent-plugin-codex) — 기동 때의 설정(기본 설정 < 세션 값)으로 그 하네스의 빌드를 만들어 세션 폴더에 링크를 건다.
  // 싣지 못해도 세션은 뜬다 — 사유는 세션이 생긴 뒤 기록에 남긴다
  const harness = codex ? 'codex' : 'claude'; // acp 는 싣지 않는다 — 아래 loadSessionPlugins 를 건너뛴다
  // 시작 프로필 (ticket slcode-session-profile) — meta 의 이름으로 띄울 때마다 지금 값을 읽는다. 지운 프로필이면 default.
  // 실을 플러그인과 그 값(기본 설정 < 프로필 < 세션)은 두 하네스 모두, Claude 쪽 로드 설정(사용자·프로젝트 설정·CLAUDE.md·내장 skill)은 Claude 만
  const prof = sessionProfile(logFile.meta.profile, P.dir);
  /** 다시 싣기 때의 프로필 — 그사이 고쳤으면 고친 값, 지웠으면 기동 때 값 */
  const profileNow = () => getProfile(prof.name, P.dir) ?? prof.profile;
  // 세션 구성 항목 (ticket slcode-session-config-session-tab 2차, 사용자 2026-12-02) — 프로필의 units 위에 세션 meta 의 units. 이 하네스의 키만 싣는다(unitOptions).
  // 기동 때 값으로 싣고, 저장만 해 둔 값(세션 구성 창의 '저장')은 다음 기동에 — 적용 대기는 지금 meta·프로필로 다시 구한 값과 견준다(session.units)
  const unitsOf = (p: Profile): Units => ({ ...p.units, ...logFile.meta.units });
  const units = unitsOf(prof.profile), uo = unitOptions(units, claude), spec = loadSpec(units);
  const compact = !acp && prof.name === DEFAULT_PROFILE;
  const slcodeFull = compact ? DEFAULT_SLCODE_PROMPT : SLCODE_PROMPT;
  const slcodeText = dropSections(slcodeFull, uo.sections);
  // 명시한 판이나 직접 절을 뺀 Claude Code 글이 우선이다. 짧은 글은 이미 고정돼 있어 벤더 원문을 받지 않는다.
  let basePrompt: string | undefined;
  if (compact && codex) basePrompt = DEFAULT_CODEX_PROMPT;
  else if (compact && !logFile.meta.prompt && (!uo.pin || !uo.sys.length)) basePrompt = DEFAULT_BASE_PROMPT;
  /** 프롬프트 칸 항목이 이 실행에서 켜져 있는가 — env 는 넘기는 값('1' 이면 꺼짐), 로드 키는 로드 설정, slcode 절은 뺐는지. 줄 하나가 항목인 것(skill 등)은 적힌 값, 없으면 켜짐.
   *  l 은 ClaudeSession.loaded — bare(항목을 얹기 전) 값을 주면 항목의 기본 */
  const unitNow = (k: string, u: UnitDef, l: ReturnType<ClaudeSession['loaded']> | null, bare = false): boolean | string | null => {
    if ('choice' in u) return bare ? null : spec.contextFiles; // 값을 고르는 항목 — 없으면 null(Claude Code 에 맡긴다)
    if ('text' in u) return bare ? null : typeof units[k] === 'string' ? units[k] : null; // 글 항목 — 없으면 null
    if ('section' in u) return bare || !uo.sections.includes(u.section);
    if ('spec' in u) return bare ? true : spec[u.spec];
    if ('slcode' in u) return bare || uo[u.slcode === 'mcp' ? 'tools' : 'pin'];
    if (!l) return true;
    if ('env' in u) return (l.env[u.env] === '1') === !!u.enable;
    if ('tools' in u) return !u.tools.every((t) => l.disallowed.includes(t));
    if ('setting' in u) return (l.settings[u.setting] ?? !u.off) !== u.off;
    return bare ? true : units[k] ?? true;
  };
  let agent: SessionPlugins | null = null, agentFailed: string | null = null;
  // 링크는 옛 폴더의 세션이어도 이 상태 폴더 쪽에 둔다 — 빌드 정리(gcBuilds)가 상태 폴더의 sessions 만 훑어, 옛 폴더의 링크로는 쓰는 빌드를 지키지 못한다 (옛 폴더 호환, 1.0.0 에서 지운다: ticket slcode-remove-legacy-state-dir)
  const linksDir = sessionDir(P.sessionsDir, cwd, logFile.meta.id);
  if (!acp) try { agent = loadSessionPlugins(linksDir, env, logFile.meta.agentPlugins ?? {}, P.dir, harness, prof.profile, params, BUILTIN_DIR); } catch (e) { agentFailed = (e as Error).message; }
  // 에이전트 플러그인의 export 사본(<이름>@slcode)은 bare 가 아니면 끈다 (ticket profile-plugin-conflict, 사용자 2026-12-10 B안) — 켠 플러그인은 inline 으로만, 끈 플러그인은 어느 길로도 실리지 않고
  // 같은 이름의 다른 Claude 플러그인과 섞이지 않는다. bare 는 일반 claude 와 같게 사본도 싣는다(사용자 2026-12-09)
  const copiesOff = prof.name === 'bare' ? [] : sessionCandidates(P.dir, BUILTIN_DIR).map((c) => `${c.name}@${MARKETPLACE}`);
  const load = !claude ? undefined : claudeLoad(spec, cwd, env, (agent?.loaded ?? []).map((l, i) => ({ name: l.name, path: agent!.plugins[i].path })), copiesOff);
  // 추가 지침 파일 (ticket custom-context-files) — Claude 는 load 에 든다. Codex 는 스스로 읽는 AGENTS.md 와 겹치는 것을 빼고 새 thread 에 넣는다(CodexSession context)
  const home = env.HOME || os.homedir(), codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const known = codex ? codexReads(cwd, codexHome) : [];
  const auto = codex && spec.autoContextFiles ? slcodeFiles(cwd, home, known) : [];
  const extra = load?.extra ?? (codex ? extraFiles(spec.extraFiles ?? '', cwd, home, [...known, ...auto.map((f) => f.path)]) : null);
  const prepared = load?.files ?? [...auto, ...(extra?.files ?? [])];
  const history = new ContextHistory({ codex, cwd, env: { ...env, ...agent?.env, ...load?.env }, codexHome, sessionDir: logFile.dir, prepared });
  let agentLoaded: Loaded[] = agent?.loaded ?? [];
  // Codex skills/list 는 상태 폴더가 심볼릭 링크여도 실제 경로를 준다.
  function skillRoots(loaded: Loaded[]) {
    const roots = new Map<string, string>();
    for (const p of loaded) if (p.codex?.skills) roots.set(fs.realpathSync(p.codex.skills), p.name);
    return roots;
  }
  // flow 를 싣는 플러그인 (ticket slcode-flow-plugin) — 지금 실린 플러그인의 세션 링크. 다시 싣기 뒤에는 새 목록. flow 엔진과 세션 지시의 flow 목록이 같이 본다
  function flowPlugins(): FlowPlugin[] { return agentLoaded.map((l) => ({ name: l.name, dir: path.join(linksDir, SESSION_LINKS, l.name) })); }
  // 세션 구성 창의 목록과 출처 (session.sources·session.catalog) — 출처를 찾는 설정 범위·폴더, 실린 Claude Code 플러그인(plugins)과 에이전트 플러그인
  function loadSrc(plugins: { name: string; path: string }[]): LoadSources {
    const vEnv = { ...env, ...agent?.env, ...load?.env };
    return {
      settingSources: load?.settingSources ?? ['user', 'project', 'local'],
      configDir: path.resolve(vEnv.CLAUDE_CONFIG_DIR || path.join(vEnv.HOME || os.homedir(), '.claude')), cwd, plugins, agent: agentLoaded.map((l) => l.name),
      scripts: agentLoaded.map((l) => ({ plugin: l.name, regs: readScripts(path.join(agentPaths(P.dir).build, l.build, BUILD_FILES.scripts)).flatMap((x) => x.regs?.claude ?? []) })),
    };
  }
  const lastReady = () => [...logFile.all].reverse().find((e) => e.ev.kind === 'session.ready')?.ev as Extract<CoreEventBody, { kind: 'session.ready' }> | undefined;
  const readyNames = (r: Extract<CoreEventBody, { kind: 'session.ready' }> | undefined): ListNames =>
    ({ tools: r?.tools ?? [], skills: r?.skills ?? [], agents: r?.agents ?? [], plugins: r?.plugins ?? [], mcp: (r?.mcp ?? []).map((m) => ({ name: m.name, status: m.status })) });
  /** 목록 캐시 (listCache, 사용자 2026-12-10) — 이 세션의 옵션으로 만든 키로 받아 둔 것, 없으면 미리 보기 실행(systemPreview 와 같은 실행)으로 받아 쓴다 */
  async function catalog(s: ClaudeSession): Promise<ListEntry> {
    const key = s.listKey(), hit = readList(P.dir, key);
    if (hit) return hit;
    const { names, sources } = await s.previewNames();
    const e = listEntry(names, sources, loadSrc(names.plugins));
    writeList(P.dir, key, e);
    return e;
  }
  /** 플러그인 겹침 (pluginOverlap, ticket profile-plugin-conflict) — 지금 실린 에이전트 플러그인과 이 세션의 설정 범위로 켜지는 Claude 플러그인. Claude 세션만 */
  function overlaps(): PluginOverlap[] {
    if (!load) return [];
    const src = loadSrc([]), off = load.pluginsOff;
    return pluginOverlaps(agentLoaded.map((l) => l.name), enabledClaudePlugins(src.settingSources, src.configDir, cwd).filter((c) => !off.includes(c.id)));
  }
  // team new --flow (ticket slcode-team-new-flow, 사용자 2026-11-30) — 플러그인 flow 도 찾게 플러그인을 실은 뒤, 벤더를 띄우기 전에 거절을 가린다. 거절이면 팀원은 뜨지 않는다
  let entering: Prepared | null = null;
  if (!opts.resume && opts.flow) {
    try { entering = flow.prepare(opts.flow); startVars(entering, opts.flowVars); } catch (e) { EventLog.remove(P.sessionsDir, logFile.meta.id); throw e; }
  }
  // system prompt (ticket slcode-prompt-library, 사용자 2026-11-19) — 세션에 적힌 판의 저장 원본에 그 판의 설정을 입혀 보낸다. Claude Code 를 다시 돌리지 않는다:
  // 모델별 문단은 가져올 때 고른 모델의 것이다. 판이 없거나 원본이 없으면 벤더 기본으로 띄우고 사유를 남긴다.
  let prompt: string[] | undefined, promptFailed: string | null = null;
  // 프롬프트 고정 (pinnedPrompt.ts, 사용자 2026-12-02 B안) — 받아 둔 글이 지금 항목·모델로 받은 것이면 그 글을. 없거나 낡았으면 이번에는 Claude Code 기본으로 띄우고 첫 턴 뒤에 받는다
  let pinWanted: string | null = null, pinCutsLost = false, pinGit: string | null = null;
  const pinVEnv = { ...env, ...agent?.env, ...load?.env };
  const pinAt = { configDir: path.resolve(pinVEnv.CLAUDE_CONFIG_DIR || path.join(pinVEnv.HOME || os.homedir(), '.claude')), cwd: path.resolve(cwd), home: pinVEnv.HOME || os.homedir() };
  if (claude && logFile.meta.prompt) {
    const r = sessionPrompt(P.dir, logFile.meta.prompt, pinAt);
    if ('why' in r) promptFailed = r.why; else prompt = promptOption(r.blocks);
  } else if (claude && basePrompt) {
    prompt = [basePrompt];
  } else if (claude && uo.pin) { // slcode.pin 을 끈 세션(bare)은 고정하지 않고 받아 둔 글도 쓰지 않는다 — Claude Code 기본 글 (ticket slcode-profile-builtin-revamp)
    const basis = pinBasis({ env: uo.env, settings: uo.settings, spec, model: logFile.meta.model ?? null });
    const got = readPinned(logFile.dir);
    if (got?.basis === basis) { pinGit = gitStatusText(cwd); prompt = promptOption(pinnedBlocks(got, uo.sys, pinAt, pinGit)); }
    else { pinWanted = basis; pinCutsLost = uo.sys.length > 0; }
  }
  // Claude 빌드는 훅과 명령을, Codex 빌드는 명령만 담는다. 세션이 생기기 전의 기록은 모았다가 낸다
  let hookQueue: (AgentHookEvent | AgentCommandEvent)[] | null = [];
  function emitHook(ev: AgentHookEvent | AgentCommandEvent) {
    if (hookQueue) hookQueue.push(ev);
    else if (session instanceof ClaudeSession || session instanceof CodexSession) session.emitHook(ev);
  }
  const hooks = agentLoaded.length
    ? new HookRunner({ sessionDir: logFile.dir, buildDir: agentPaths(P.dir).build, sessionId: logFile.meta.id, params, harness, env: { ...env, ...agent?.env, ...load?.env }, emit: emitHook })
    : null;
  hooks?.load(agentLoaded);
  // 기록된 Claude 대화가 없으면 resume 하지 않고 새 대화로 (ticket slcode-resume-empty-claude, 사용자 결정 2026-11-08) — 0.5.8 까지는 첫 프롬프트 전의 id 를 남겼고(빈 세션),
  // claude 가 오래된 기록을 지우기도 한다. --resume 하면 "No conversation found" 로 세션이 닫힌다. 지난 턴이 있던 세션이면 세션이 생긴 뒤 알린다
  let lostVendor: string | null = null;
  if (claude && logFile.meta.vendorSessionId && !claudeSessionExists(logFile.meta.vendorSessionId, { ...env, ...agent?.env, ...load?.env })) {
    if (!missingSession(logFile)) {
      if (logFile.all.some((e) => e.ev.kind === 'turn.end')) lostVendor = logFile.meta.vendorSessionId;
      logFile.updateMeta({ vendorSessionId: null });
    }
  }
  // 세션을 열 때(core 기동마다) SessionStart 를 돌린다 — message 는 바로 화면에, context 는 첫 프롬프트에 (ticket slcode-session-open-notice, 사용자 2026-11-01)
  const openSource = logFile.meta.vendorSessionId ? 'resume' : 'startup';
  if (claude) hooks?.openSession(openSource, { cwd, permissionMode: opts.permissionMode ?? logFile.meta.permissionMode ?? null, vendorSessionId: logFile.meta.vendorSessionId ?? null });
  // codex 는 프로세스 env 로 — manifest env 와 PATH 앞의 플러그인 bin/ (Claude 는 ClaudeSession 이 agent.env 를 얹는다)
  const codexEnv = (): NodeJS.ProcessEnv => {
    const keyed = provider ? { ...env, ...codexProviderEnv(provider) } : env; // custom 세션의 키·추가 env (provider.ts)
    if (!agent) return keyed;
    const key = (process.platform === 'win32' && Object.keys(env).find((k) => k.toUpperCase() === 'PATH')) || 'PATH';
    return { ...keyed, ...agent.env, ...(agent.codex.bin.length ? { [key]: [...agent.codex.bin, ...(env[key] ? [env[key]] : [])].join(path.delimiter) } : {}) };
  };
  // 첫 기동에서 못 켜면(이 SDK 에서 막힘·node:sqlite 없음) 끄고 띄운다 — 사유는 세션이 생긴 뒤 기록에 남긴다
  let firstEnv = env, firstArgs: string[] = [], firstConn: Record<string, string> | undefined, inspectFailed: string | null = null;
  try { firstEnv = await vendorEnv(); firstArgs = await vendorArgs(); firstConn = await connection(); } catch (e) { logFile.updateMeta({ inspect: false }); inspectFailed = (e as Error).message; }
  if (inspectFailed) { firstArgs = await vendorArgs(); firstConn = await connection(); } // meta.inspect 를 끈 뒤라 proxy 없이
  // worktree 의 가른 브랜치 (git config slcodeparent) — 지시문의 사실 (ticket slcode-team-worktree-self)
  const wtNow = logFile.meta.worktree, wtParent = wtNow && !wtNow.removedAt ? parentBranch(wtNow) : null;
  // 팀 지시 — Codex 는 팀원 도구가 없다 (tools false). ACP 세션은 stdio MCP 서버(mcpMain)로 같은 도구를 받는다
  const familyFull = familyPrompt({ compact, team: canTeam, leader: parentId, options: team(), tools: !codex && canTeam && uo.tools, agent: logFile.meta.agent, pair: logFile.meta.parent?.kind === 'pair' ? logFile.meta.parent.id : null, pairTool: !codex && uo.tools ? (acp ? 'slcode MCP server' : PAIR_TOOL_NAME) : null, agents: canTeam ? listAgents(cwd, P.dir) : [], flows: listFlows(cwd, P.dir, flowPlugins()).filter((f) => !f.hidden && !f.error), worktree: logFile.meta.worktree, parentBranch: wtParent, ...(acp ? { subagentTool: 'mcp_slcode_Subagent' } : {}) });
  const family = dropSections(familyFull, uo.sections);
  // ACP 세션의 slcode 도구 — 에이전트가 이 판의 dist/mcpMain.js 를 stdio MCP 서버로 띄운다. 모델이 보는 도구 이름은 mcp_slcode_<도구>(agy 1.5.16) 또는 call_mcp_tool 의 ServerName·ToolName(1.5.28) — 자동 허락은 acp.acpTool 이 맞춘 mcp:slcode/<도구> 로 비교한다.
  // Claude 가 묻지 않는 것(팀원 도구·BackgroundStop·flow 도구·ReadPair)은 모드와 상관없이 허락한다 — BackgroundRun 은 Bash 처럼 모드대로
  // slcode.tools 를 끈 세션(bare)은 slcode MCP 서버를 싣지 않는다 — 팀 지시는 CLI 꼴 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04)
  const acpAllow = [...(canTeam ? TEAM_TOOL_NAMES : []), BG_STOP_TOOL, ...FLOW_TOOL_NAMES, PAIR_TOOL_NAME].map((n) => n.replace(/^mcp__slcode__/, 'mcp:slcode/')); // acp.acpTool 의 이름 꼴
  const windowVendor = codex ? 'codex' : 'claude';
  const currentWindows = (): WindowSettings => provider || acp ? {} : readWindows(P.dir, windowVendor);
  const session: AgentSession = acp
    ? new AcpSession({ log: logFile, vendor: acp, env, checkModel, permissionMode: opts.permissionMode ?? logFile.meta.permissionMode, raw: opts.raw, family, slcode: slcodeText, autoAllow: acpAllow,
      mcpServers: !uo.tools ? [] : [{ name: 'slcode', command: process.execPath, args: [path.join(PKG, 'dist', 'mcpMain.js'), JSON.stringify({ cli: path.join(PKG, 'dist', 'cli.js'), cwd, team: canTeam })],
        env: Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string').map(([name, value]) => ({ name, value })) }] })
    : codex
    ? new CodexSession({ baseInstructions: basePrompt, log: logFile, contextWindows: currentWindows(), env: codexEnv(), checkModel, permissionMode: opts.permissionMode ?? logFile.meta.permissionMode, raw: opts.raw, args: firstArgs, onConfig: (base) => gotBase(base), skillRoots: skillRoots(agentLoaded), takeCommandContext: () => hooks?.takeHeld() ?? null, instructions: agent?.append ?? '', context: instructionText(prepared), family, slcode: slcodeText })
    : new ClaudeSession({
      log: logFile, contextWindows: currentWindows(), env: firstEnv, checkModel, resume: logFile.meta.vendorSessionId, permissionMode: opts.permissionMode ?? logFile.meta.permissionMode, raw: opts.raw, ...(agent ? { agent } : {}),
      ...(firstConn && provider ? { connection: firstConn, thinking: claudeThinking(provider) } : {}), ...(load ? { load } : {}), ...(prompt ? { prompt } : {}), ...(hooks ? { hooks: hooks.sdkHooks() } : {}),
      family, slcode: slcodeText, units: uo,
      // MCP 서버 slcode — 도구는 이 판의 CLI 를 부른다. 팀원 도구(Subagent·ContinueSubagent)는 팀원을 만들 수 있는 세션에만, Agent 도구처럼 승인을 묻지 않는다 (사용자 2026-11-08).
      // background 도구는 모든 Claude 세션에 — BackgroundRun 은 Bash 처럼 권한 모드대로 승인을 묻고 (ticket slcode-background-run-tool, 사용자 2026-11-23),
      // BackgroundStop 은 이 세션이 띄운 작업만 멈추므로 묻지 않는다
      ...(uo.tools ? { mcpServers: () => ({ slcode: slcodeMcp({ cli: path.join(PKG, 'dist', 'cli.js'), env, cwd }, canTeam) }),
      allowedTools: [...(canTeam ? TEAM_TOOL_NAMES : []), BG_STOP_TOOL, ...FLOW_TOOL_NAMES, PAIR_TOOL_NAME] } : {}),
      ...(parentId && team()?.endWithAnswer ? { noAsk: true } : {}),
    });
  const official = !provider && (session instanceof ClaudeSession || session instanceof CodexSession) ? session : null;
  // 연 표지를 열 때의 훅 기록보다 먼저 — 화면은 이것을 만나면 마지막 턴 뒤의 앞선 열 때 알림(바꾸기 전 프로필·벤더의 것 등)을 지운다
  session.opened(openSource);
  const queuedHooks = hookQueue;
  hookQueue = null;
  for (const ev of queuedHooks) emitHook(ev);
  const sid = session.id;
  if (startupNotice) session.notice(startupNotice);
  if (checkModel && session instanceof ClaudeSession) await session.restoreModel();
  // 활동 기록 (ticket slcode-activity-state) — 첫 프롬프트가 상태를 바꾸기 전에 구독한다
  const activity = Activity.open(logFile.dir);
  activity.agent(session.state);
  session.onEvent((e) => { if (e.ev.kind === 'session.state') activity.agent(e.ev.state); });
  // 첫 턴의 init 으로 목록 캐시를 고친다 — 키에 넣지 못하는 변화(원격 기능 플래그 등)를 실제 실행이 바로잡는다. 이 core 에서 한 번만 (init 은 턴마다 온다)
  if (session instanceof ClaudeSession) {
    const cs = session;
    const off = cs.onEvent((e) => {
      if (e.ev.kind !== 'session.ready') return;
      off();
      const r = e.ev;
      void cs.sources().then((got) => { if (got) writeList(P.dir, cs.listKey(), listEntry(readyNames(r), got, loadSrc(r.plugins))); }, () => {});
    });
  }
  if (lostVendor) session.notice(`이전 Claude 대화(${lostVendor})를 찾지 못해 새 대화로 시작합니다 — 위의 지난 턴은 모델이 기억하지 못합니다`);
  if (inspectFailed) session.notice(`inspect 를 켜지 않았습니다: ${inspectFailed}`);
  if (promptFailed) session.notice(`벤더 기본 system prompt 로 띄웠습니다: ${promptFailed}`);
  if (pinCutsLost) session.notice('고정한 프롬프트 글을 다시 받아야 해서 이번에는 Claude Code 기본 글로 띄웠습니다 — 뺀 조각은 다음에 띄울 때부터 빠집니다');
  // 고정할 글은 첫 턴이 끝난 뒤에 받는다 — 띄우는 시간을 늘리지 않고, 첫 답과 겹치지 않게. 이번 실행이 보낸 글과 같은 옵션이다
  if (pinWanted) {
    const basis = pinWanted;
    const off = session.onEvent((e) => {
      if (e.ev.kind !== 'turn.end') return;
      off();
      (session as ClaudeSession).pinCapture().then((cap) => writePinned(logFile.dir, cap, basis, normalizer(pinAt)), (err) => log(`could not keep the pinned system prompt: ${(err as Error).message}`));
    });
  }
  if (prof.missing) session.notice(`프로필 ${prof.missing} 이 없어 default 로 띄웠습니다`);
  if (acp && prof.name !== DEFAULT_PROFILE) session.notice(`${acp.label} 세션은 프로필(${prof.name})을 따르지 않습니다 — 플러그인·Claude 설정은 Claude·Codex 세션에만 실립니다`);
  if (codex && prof.name !== DEFAULT_PROFILE) session.notice(`Codex 세션은 프로필(${prof.name})의 플러그인과 slcode 지침 설정을 따릅니다. Codex 자체 설정과 AGENTS.md는 그대로 읽습니다`);
  if (agentFailed) session.notice(`플러그인을 싣지 못했습니다: ${agentFailed}`);
  for (const n of agent?.notes ?? []) session.notice(`플러그인을 싣지 못했습니다 — ${n}`);
  // 에이전트 플러그인 명령 (ticket slcode-agent-plugin-command) — 벤더 명령 목록은 session.commands 때 새로 받고, 그 사이는 지난 것을 쓴다.
  // Claude 내장 명령과 겹치는 명령은 쓸 수 없다 — 열 때(와 다시 싣기 뒤) 한 번씩 알린다
  let vendorCmds: Promise<Command[]> | null = null;
  const vendorCommands = () => (vendorCmds ??= session.commands());
  const told = new Set<string>();
  const commandsNow = async () => {
    const vendor = await vendorCommands();
    const t = commandTable(hooks?.commands() ?? [], vendor);
    for (const b of t.blocked) { const k = `${fullName(b.cmd)} ${b.why}`; if (!told.has(k)) { told.add(k); session.notice(`플러그인 명령 /${b.cmd.name} (${b.cmd.plugin}) 을 쓸 수 없습니다: ${b.why}`); } }
    return { usable: t.usable, vendor };
  };
  if (hooks?.commands().length) void commandsNow().catch(() => {});
  // 팀원의 첫 지시는 리더가 쓴 것이다 — 사용자가 친 글과 가른다 (ticket slcode-outline-user-only)
  const firstOrigin = logFile.meta.parent?.kind === 'child' ? 'leader' : null;
  if (!opts.resume && opts.prompt?.trim() && !entering) session.send(opts.prompt, firstOrigin); // flow 로 시작하면 진입 표시와 함께 아래에서
  // codex 감시 (사용자 결정 2026-10-19) — proxy 를 세운 뒤 처음 성공한 턴까지 모델 호출(/responses)이 하나도 기록되지 않았으면 codex 가 proxy 를 거치지 않는다
  // (openai 가 아닌 model_provider·workspace routing 등). 알리고 이 세션만 끈다 — 새 세션은 막지 않는다
  if (codex) session.onEvent((e) => {
    if (e.ev.kind !== 'turn.end' || !e.ev.ok || !watching) return;
    watching = false;
    if (!logFile.meta.inspect || !inspect || [...inspect.seen].some((p) => p.endsWith('/responses'))) return;
    inspectOff('inspect 를 끕니다: 이 Codex 세션의 모델 호출이 proxy 를 거치지 않아 기록되지 않았습니다 (openai 가 아닌 model_provider 를 쓰는 설정 등). 지금 턴이 끝나면 proxy 없이 다시 띄웁니다.');
  });

  /** 켤 때는 proxy 를 먼저 세우고, 끌 때는 옛 벤더가 내려간 뒤에 닫는다. 실패하면 meta 와 새 proxy 를 되돌린다 */
  async function setInspect(on: boolean) {
    const s = session as ClaudeSession | CodexSession;
    if (on === !!logFile.meta.inspect) return;
    if (acp) throw new CoreError(ERR.badRequest, `inspect is not supported for ${acp.vendor} sessions`);
    if (s.state !== 'idle' && s.state !== 'starting') throw new CoreError(ERR.badRequest, 'inspect can be switched only while idle');
    if (switching) throw new CoreError(ERR.badRequest, 'inspect is already being switched');
    switching = true;
    logFile.updateMeta({ inspect: on });
    try { await reopenVendor(); }
    catch (e) { logFile.updateMeta({ inspect: !on }); if (on) { await inspect?.close(); inspect = null; } throw new CoreError(ERR.badRequest, (e as Error).message); }
    finally { switching = false; }
    if (!on) { await inspect?.close(); inspect = null; if (sweeper) { clearInterval(sweeper); sweeper = null; } }
    broadcast('session.changed', s.info());
  }
  /** 벤더를 같은 대화로 지금 env·인자로 다시 띄운다 (idle 일 때만) */
  async function reopenVendor(windows = currentWindows()) {
    const s = session as ClaudeSession | CodexSession, key = limitsNow();
    if (s instanceof CodexSession) await s.reopen(await vendorArgs(), windows); else await s.reopen(await vendorEnv(), await connection(), windows);
    limitsUp = key;
  }
  /** 모델의 토큰 한도가 띄운 값과 다르면 다시 띄운다 (ticket slcode-provider-token-limits) — 한도는 벤더 env·인자라 떠 있는 동안 바뀌지 않는다.
   *  공식 모델은 다른 세션에서 고친 상한도 다음 입력에 적용한다. 진행 중인 턴은 끊지 않는다. */
  async function freshLimits(windows = currentWindows()) {
    if (switching) return;
    if (provider ? limitsNow() === limitsUp : !official?.windowChanged(windows)) return;
    switching = true;
    try { await reopenVendor(windows); } catch (e) {
      if (official) throw new CoreError(ERR.badRequest, '컨텍스트 상한을 적용하지 못했습니다. ' + (e as Error).message);
      log(`token limits not applied: ${(e as Error).message}`);
    } finally { switching = false; }
  }
  /** 1st party 감시 (사용자 결정 2026-10-19) — 내부 플래그가 듣지 않는다. 이 SDK 버전을 기록해 새 세션은 inspect 없이 시작하게 하고,
   *  이 세션은 지금 턴이 끝나 idle 이 되면 proxy 없이 다시 띄운다 */
  function firstPartyLost() {
    blockInspect(blockedFile);
    inspectOff(`inspect 를 끕니다: 이 Claude Code(Agent SDK ${sdkVersion()})는 proxy 주소를 1st party 로 보지 않아 프롬프트 캐시 등 일부 기능이 꺼집니다. 지금 턴이 끝나면 proxy 없이 다시 띄우고, 이 버전에서는 새 세션도 inspect 없이 시작합니다.`);
  }
  /** 알리고, 이 세션을 다음 idle 에 proxy 없이 다시 띄운다 */
  function inspectOff(message: string) {
    session.notice(message);
    // 줄 선 턴까지 끝난 idle 에서만 — 실패하면(겹친 토글 등) 다음 idle 에 다시. 구독은 꺼진 뒤에 푼다
    let trying = false;
    const off = () => {
      const s = session as ClaudeSession | CodexSession;
      if (trying || closed || s.state !== 'idle' || switching || s.queued || waiting.length || draining) return;
      if (!logFile.meta.inspect) { stop(); return; } // 그사이 사이드바로 껐다
      trying = true;
      setInspect(false).then(() => stop(), (e) => { trying = false; log(`inspect off failed, retrying at the next idle: ${(e as Error).message}`); });
    };
    const stop = session.onEvent(off);
    off();
  }

  // ---- 디스패치 (UDS 연결마다 — CLI 동사, serve 의 중계 연결과 제어 연결)
  type Web = { host: string; port: number; url: string; version: string };
  /** parent — link 팀원의 리더 core 가 core.own {parent} 으로 붙은 소유 연결 */
  type Conn = { detach: (() => void) | null; send: (o: unknown) => void; ownerPid: number | null; web: Web | null; follows: boolean; parent: boolean };
  const conns = new Set<Conn>();
  let owner: Conn | null = null;
  let closed = false;
  // 웹 입력창 초안 (session.setDraft) — 메모리만. 교체로 뜬 core 면 옛 core 가 남긴 파일을 읽고 지운다
  const draftFile = path.join(logFile.dir, DRAFT_FILE);
  let draft = '';
  try { draft = fs.readFileSync(draftFile, 'utf8'); fs.unlinkSync(draftFile); } catch {}
  /** 질문의 고른 것(session.approve·interrupt 의 answers) — 질문별 글 목록이 아니면 bad_request */
  const answersOf = (a: unknown): string[][] => {
    if (!Array.isArray(a) || !a.every((q) => Array.isArray(q) && q.every((x) => typeof x === 'string'))) throw new CoreError(ERR.badRequest, 'answers must be a list of string lists, one per question');
    return a;
  };
  const mine = (id: unknown) => { if (id !== sid) throw new CoreError(ERR.badRequest, `this process serves session ${sid} only`); return session; };
  async function remember(what: 'model' | 'effort' | PermissionMode) {
    const m = logFile.meta;
    if (m.team || m.parent?.kind === 'child') return;
    const slot = m.parent?.kind === 'pair' ? 'side' : 'main';
    try {
      if (what !== 'model' && what !== 'effort') {
        await rememberChoice(P.dir, slot, what);
      } else {
        await rememberChoice(P.dir, slot, { vendor: m.vendor, provider: m.provider,
          ...(what === 'effort' ? { effort: m.effort ?? undefined } : { model: m.model ?? undefined }) });
      }
    } catch (e) { session.notice(`새 세션의 기본값을 저장하지 못했습니다. ${(e as Error).message}`); }
  }
  const webs = () => [...conns].flatMap((c) => (c.web ? [c.web] : []));
  /** 모델 목록을 미리 받을 때 뺄 벤더 — 공식 벤더 세션이면 지금 벤더(그 목록은 session.models 가 남긴다), custom 세션이면 없음 */
  const otherThan = (): Vendor | null => (provider ? null : logFile.meta.vendor ?? 'claude');
  function windowView(info: WindowRange & { model: string; percent: number }) {
    const settings = currentWindows();
    return {
      ...info, defaultTokens: windowTokens(windowVendor, info),
      tokens: windowTokens(windowVendor, info, selectedWindow(settings, info.model)),
      autoCompact: !claude || uo.settings.autoCompactEnabled !== false,
      scopes: { model: settings.models?.[info.model], family: settings.family, global: settings.global },
    };
  }
  /** session.models 의 답 — custom provider (ticket slcode-custom-provider): 모델 메뉴의 custom 칸에 보일 프로바이더들을 늘 함께. custom 세션의 목록은 그 프로바이더에 저장한 모델(지금 값)이다 */
  async function modelsView(s: AgentSession): Promise<Methods['session.models']['result']> {
    const providers = readProviders(P.dir).map((x) => ({ id: x.id, name: x.name, vendor: x.vendor, models: x.models }));
    // 다른 벤더의 마지막 목록 — 벤더 토글이 새 벤더가 뜨기 전에 그린다 (modelCache.ts, ticket slcode-model-switch-wait). custom 세션엔 공식 벤더 모두
    const vendor = logFile.meta.vendor ?? 'claude';
    if (!provider) {
      const r = await s.models();
      saveModels(P.dir, vendor, env, r.models);
      const info = official?.windowInfo();
      const contextWindow = info ? windowView(info) : undefined;
      return { ...r, contextWindow, provider: null, providers, cached: cachedModels(P.dir, env, vendor) };
    }
    const now = getProvider(P.dir, provider.id) ?? provider;
    const efforts = now.features.effort ? (codex ? ['low', 'medium', 'high'] : CLAUDE_EFFORTS) : [];
    const cur = logFile.meta.model ?? now.models[0] ?? null;
    return {
      current: cur, effort: now.features.effort ? logFile.meta.effort ?? null : null, provider: { id: now.id, name: now.name }, providers, cached: cachedModels(P.dir, env, null),
      models: [...new Set([...now.models, ...(cur ? [cur] : [])])].map((m) => ({ value: m, resolvedModel: m, displayName: m, description: now.name, efforts })),
    };
  }
  type Handler<K extends MethodName> = (conn: Conn, params: Methods[K]['params']) => Promise<Methods[K]['result']> | Methods[K]['result'];
  const openedAt = logFile.lastSeq;
  const scope = (v: Vendor, p: Provider | null) => createHash('sha256')
    .update(JSON.stringify([v, p?.id, p?.baseUrl, loginDir(v, env)])).digest('hex');
  // 벤더가 실제로 재개됐는지 확인한 뒤에만 차이를 넣는다. 메일과 로컬 명령은 준비해 둔 범위를 소모하지 않는다.
  async function sendInput(text: string, origin: string | null, attachments: Attachment[], relay = false) {
    if (logFile.meta.handoff?.pending && session.state === 'starting') await session.models();
    const h = logFile.meta.handoff;
    if (!h?.pending || h.pending.started || origin === 'mail' || (!attachments.length && text.trim() === '/compact')) {
      session.send(text, origin, attachments);
      return;
    }
    const usage = await session.context().catch(() => null);
    if (closed || session.state !== 'idle') throw new CoreError(ERR.badRequest, '벤더가 준비되지 않아 입력을 보내지 않았습니다');
    const max = provider && modelLimits(limited(), logFile.meta.model).context;
    const context = max ? { max, tokens: usage?.tokens ?? 0 } : usage;
    const prefix = handoffInput(logFile, context, text, attachments);
    // 메뉴에서 다른 크기의 모델을 골랐거나 입력·첨부를 더해 복귀 세션에 맞지 않는 경우.
    // 아직 보내지 않은 이 요청만 기존 교체 중계가 새 core에 한 번 넘긴다.
    if (!prefix.fits && h.pending.expected && h.pending.expected === session.vendorSessionId &&
        relay && !waiting.length && !pending.length && !asks.size && !bg.size && !flow.running) {
      logFile.updateMeta({ vendorSessionId: null, handoff: rebuild(h.pending.through, h.saved) });
      void replace(PKG, true);
      throw new CoreError(ERR.retiring, 'rebuilding the conversation in a fresh session');
    }
    if (prefix.turns && !prefix.text) throw new CoreError(ERR.badRequest, '이전 대화를 넣을 공간이 부족합니다. 입력이나 첨부를 줄여 주세요');
    if (!prefix.fits) session.compacted();
    logFile.updateMeta({ handoff: { ...h, pending: { ...h.pending, started: logFile.lastSeq + 1 } } });
    try { session.send(text, origin, attachments, prefix.text); }
    catch (e) { logFile.updateMeta({ handoff: h }); throw e; }
  }
  /** core 교체를 따라올 소유자여야 한다. 첫 턴 뒤에는 진행 중인 작업도 확인한다. */
  function checkSwitch(s: AgentSession, what: string) {
    if (s.log.all.some((e) => e.ev.kind === 'turn.start')) {
      if (what !== 'vendor') throw new CoreError(ERR.badRequest, `the ${what} is fixed after the first message`);
      if (!calm() || s.queued || s.unread().length) throw new CoreError(ERR.badRequest, '진행 중인 작업이 끝난 뒤 벤더를 바꿀 수 있습니다');
    }
    if (closed || retire || switching || (s.state !== 'idle' && s.state !== 'starting') || s.pendingApprovals().length || pending.length || asks.size || waiting.length || draining) throw new CoreError(ERR.badRequest, `the ${what} can be switched only while the session is idle`);
    if (owner && !owner.follows) throw new CoreError(ERR.badRequest, 'the session owner cannot follow a core replacement (an older slcode started it)');
  }
  const handlers: { [K in MethodName]: Handler<K> } = {
    'core.auth': (_c, p) => {
      // 루프백 밖 웹 — serve 가 remote 를 붙여 넘긴다. 토큰 파일은 core 가 든다
      if (p?.remote && p.token !== readOrCreateToken(P)) throw new CoreError(ERR.unauthorized, 'bad token');
      return { ok: true, pid: process.pid, protocol: PROTOCOL_VERSION, session: sid };
    },
    'core.own': (conn, p) => {
      if (p?.parent && !parentId) throw new CoreError(ERR.badRequest, `session ${sid} is not a linked teammate`);
      if (owner && owner !== conn) {
        // 리더가 소유한 팀원은 다른 연결이 가져가지 못한다(카드 핸드오프는 붙기만 한다), 리더 쪽은 사람이 따로 소유한 팀원을 가져가지 못한다 (ticket slcode-team-agent)
        if (owner.parent && !p?.parent) throw new CoreError(ERR.parentOwned, `session ${sid} is a teammate owned by its leader ${parentId}`);
        if (!owner.parent && p?.parent) throw new CoreError(ERR.owned, `session ${sid} is owned by pid ${owner.ownerPid ?? '?'}, not by its leader`);
        if (!p?.takeover) throw new CoreError(ERR.owned, `session ${sid} is owned by pid ${owner.ownerPid ?? '?'}`);
        owner.send({ event: 'core.owner', params: { pid: p.pid ?? null } });
      }
      owner = conn; conn.ownerPid = p?.pid ?? null; conn.follows = !!p?.follows; conn.parent = !!p?.parent;
      disarmOwnerGrace();
      if (parentId) broadcast('session.changed', session.info()); // 잠김이 바뀌었을 수 있다
      return { ok: true };
    },
    'core.retire': async (conn, p) => {
      if (typeof p?.pkg !== 'string' || !p.pkg) throw new CoreError(ERR.badRequest, 'pkg required');
      if (owner && !owner.follows) throw new CoreError(ERR.badRequest, 'the session owner cannot follow a core replacement (an older slcode started it)');
      // 새 빌드가 깨졌으면 교체하지 않고 이 core 가 계속 일한다 (사용자 결정 2026-10-19) — 내린 뒤에는 되돌릴 core 가 없다
      await new Promise<void>((resolve, reject) => execFile(process.execPath, [path.join(p.pkg, 'dist', 'cli.js'), '--version', '--json'], { timeout: 15000 }, (e, out) => {
        if (e) { reject(new CoreError(ERR.badRequest, `the new build does not run: ${e.message.split('\n')[0]}`)); return; }
        try { JSON.parse(out); resolve(); } catch { reject(new CoreError(ERR.badRequest, 'the new build does not run: bad --version output')); }
      }));
      retire = { conn, pkg: p.pkg };
      log(`replacement requested (${p.pkg}) — waiting for idle`);
      setImmediate(maybeRetire); // 응답이 먼저 나가게
      return { ok: true };
    },
    'serve.register': (conn, p) => {
      if (typeof p?.host !== 'string' || typeof p.port !== 'number') throw new CoreError(ERR.badRequest, 'host and port required');
      const url = reachable(`http://${p.host}:${p.port}/${isLoopback(p.host) ? '' : `?token=${readOrCreateToken(P)}`}`);
      conn.web = { host: p.host, port: p.port, url, version: String(p.version ?? '') };
      return { url };
    },
    'server.info': () => {
      const w = webs()[0];
      return { session: sid, cwd, host: w?.host ?? null, port: w?.port ?? null, url: w?.url ?? null, version: VERSION, build: BUILD, owner: owner?.ownerPid ?? null, serves: webs() };
    },
    'session.attach': (conn, p) => {
      const s = mine(p?.id);
      conn.detach?.();
      // limit 이면 끝 한 페이지와 합계 (ticket slcode-history-paging)·요청 목록 (ticket slcode-prompt-outline) — 구독과 같은 틱이라 페이지와 실시간 사이에 빠지는 이벤트가 없다
      const page = p.limit ? { ...historyPage(s.log.all, Infinity, Number(p.limit)), summary: summarize(s.log.all), prompts: outline(s.log.all) } : { history: s.since(Number(p.since ?? 0)) };
      conn.detach = s.onEvent((e: LoggedEvent) => conn.send({ event: 'session.event', params: { id: sid, ...e } }));
      return { info: s.info(), ...page, pending: s.pendingApprovals() as ApprovalRequest[], draft, queue: queueItems() };
    },
    'session.attachment': (_c, p) => {
      const buf = mine(p?.id).log.attachment(String(p.sha256));
      if (!buf) throw new CoreError(ERR.badRequest, `no attachment ${p.sha256}`);
      return { data: buf.toString('base64') };
    },
    'session.history': (_c, p) => {
      if (typeof p?.before !== 'number' || !(p.limit > 0)) throw new CoreError(ERR.badRequest, 'before and limit required');
      return historyPage(mine(p.id).log.all, p.before, p.limit);
    },
    'session.detach': (conn, p) => { mine(p?.id); conn.detach?.(); conn.detach = null; return { ok: true }; },
    'session.send': async (_c, p) => {
      const s = mine(p?.id);
      const att = Array.isArray(p.attachments) ? p.attachments : [];
      // origin: 'mail' 은 메시지 턴, 'leader' 는 리더의 지시(childCall). 리더의 지시는 명령·대기가 사람이 친 것과 같고, 목록·입력 기록·활동 기록의 '요청 보냄' 에서만 빠진다 (ticket slcode-outline-user-only)
      const origin = typeof p.origin === 'string' && p.origin ? p.origin : null, mail = origin === 'mail';
      // 사람·리더가 친 `/<명령>` 이 플러그인 명령이면 턴 없이 그것만 — 메시지 턴은 보지 않는다
      if (!mail && hooks && typeof p.text === 'string' && p.text.trimStart().startsWith('/') && hooks.commands().length) {
        const { usable, vendor } = await commandsNow();
        const hit = resolveCommand(p.text.trim(), usable, vendor);
        if (hit) {
          if (att.length) throw new CoreError(ERR.badRequest, `플러그인 명령 /${hit.cmd.name} 은 첨부와 함께 보낼 수 없습니다`);
          if (waiting.length || draining || !calmForCommand()) {
            waiting.push({ id: randomUUID(), cmd: hit.cmd, args: hit.args });
            queueChanged();
            return { ok: true, state: s.state, command: { plugin: hit.cmd.plugin, name: hit.cmd.name, queued: true as const } };
          }
          draining = true; // 도는 동안 친 것은 그 뒤에 선다
          try {
            const r = await hooks.runCommand(hit.cmd.plugin, hit.cmd.name, hit.args, { cwd });
            return { ok: true, state: s.state, command: { plugin: hit.cmd.plugin, name: hit.cmd.name, ...r } };
          } finally { draining = false; drainWaiting(); }
        }
      }
      if (typeof p.text !== 'string' || (!p.text.trim() && !att.length)) throw new CoreError(ERR.badRequest, 'text or attachments required');
      if (closed || (mail && session.finalTurn)) throw new CoreError(ERR.notLive, `session ${sid} is closing`); // 답하고 닫히는 팀원 — 리더 core 가 닫힌 뒤 다시 띄워 다시 보낸다
      for (const a of att) if (typeof a?.name !== 'string' || typeof a.mediaType !== 'string' || typeof a.data !== 'string') throw new CoreError(ERR.badRequest, 'attachment {name, mediaType, data}');
      // 기다리는 명령 뒤에, 턴 중이면 idle 까지 core 가 쥐고 있다가 하나씩 한 턴으로 (ticket slcode-queued-message-bubble, 사용자 결정 2026-11-08)
      const ref = typeof p.ref === 'string' ? p.ref : undefined;
      if (!mail && (waiting.length || draining || busy())) { waiting.push({ id: randomUUID(), text: p.text, att, ref, origin }); queueChanged(); if (!origin) activity.sent(); return { ok: true, state: s.state }; }
      if (!mail) {
        draining = true;
        try {
          await freshLimits();
          nextRef = ref ?? null;
          if (logFile.meta.handoff?.pending) await sendInput(p.text, origin, att, true);
          else s.send(p.text, origin, att);
        } finally { draining = false; drainWaiting(); flushMail(); }
      } else {
        nextRef = ref ?? null;
        s.send(p.text, origin, att);
      }
      if (!origin) activity.sent(); // 사람이 보낸 것만
      return { ok: true, state: s.state };
    },
    'session.models': (_c, p) => modelsView(mine(p?.id)),
    // ↻ — 다른 벤더(Claude·Codex)의 목록을 기한과 상관없이 곧바로 다시 받아 덮어쓴 뒤 session.models 와 같은 답 (ticket model-cache-stale, 사용자 2026-12-16)
    'session.refreshModels': async (_c, p) => {
      const s = mine(p?.id);
      await prefetchModels(P.dir, env, cwd, otherThan(), prefetching.signal, true);
      return modelsView(s);
    },
    'session.setContextWindow': (_c, p) => {
      mine(p?.id);
      const info = official?.windowInfo();
      if (!info || p.model !== info.model) throw new CoreError(ERR.badRequest, '현재 모델의 컨텍스트 상한을 다시 확인해 주세요.');
      if (p.tokens !== null && (!Number.isSafeInteger(p.tokens) || p.tokens < info.min || p.tokens > info.max)) {
        throw new CoreError(ERR.badRequest, `컨텍스트 상한은 ${info.min}~${info.max} 토큰 범위에서 고를 수 있습니다.`);
      }
      if (p.scope !== 'model' && p.scope !== 'family' && p.scope !== 'global') throw new CoreError(ERR.badRequest, '저장 범위를 확인해 주세요.');
      writeWindow(P.dir, windowVendor, info.model, p.scope, p.tokens);
      return windowView(info);
    },
    'session.setModel': async (_c, p) => {
      if (typeof p?.model !== 'string' || !p.model) throw new CoreError(ERR.badRequest, 'model required');
      await mine(p.id).setModel(p.model);
      if (p.remember === true) await remember('model');
      return { ok: true };
    },
    'session.setEffort': async (_c, p) => {
      if (typeof p?.effort !== 'string' || !p.effort) throw new CoreError(ERR.badRequest, 'effort required');
      if (provider && !(getProvider(P.dir, provider.id) ?? provider).features.effort) throw new CoreError(ERR.badRequest, `provider ${provider.id} does not take effort (turn it on in the provider's details)`);
      await mine(p.id).setEffort(p.effort);
      if (p.remember === true) await remember('effort');
      return { ok: true };
    },
    'session.setVendor': async (_c, p) => {
      const s = mine(p?.id);
      if (p.vendor !== 'claude' && p.vendor !== 'codex' && p.vendor !== 'antigravity') throw new CoreError(ERR.badRequest, 'vendor claude|codex|antigravity');
      // custom provider (ticket slcode-custom-provider) — 프로바이더를 고르면 그 엔진·모델로. 같은 프로바이더 안의 모델은 core 를 다시 띄우지 않는다
      const prov = p.provider ? getProvider(P.dir, p.provider) : null;
      if (p.provider && !prov) throw new CoreError(ERR.badRequest, `no provider ${p.provider}`);
      if (prov && prov.vendor !== p.vendor) throw new CoreError(ERR.badRequest, `provider ${prov.id} runs on ${prov.vendor}, not ${p.vendor}`);
      const model = prov ? p.model || prov.models[0] : undefined;
      if (prov && !model) throw new CoreError(ERR.badRequest, `provider ${prov.id} has no model — add one in its settings`);
      if (p.vendor === logFile.meta.vendor && (prov?.id ?? null) === (logFile.meta.provider ?? null)) {
        if (model && model !== logFile.meta.model) await s.setModel(model);
        if (p.remember === true) await remember('model');
        return { ok: true };
      }
      const check = () => checkSwitch(s, 'vendor');
      check();
      // 설치돼 있지 않은 codex 로 바꾸면 새 core 의 벤더 기동이 실패해 세션이 닫힌다 — 띄워 보고 못 뜨면 그대로 둔다
      if (p.vendor === 'codex') { const why = await codexRunnable(env); if (why) throw new CoreError(ERR.badRequest, `codex is not available: ${why}`); }
      const nextAcp = acpVendor(p.vendor);
      if (nextAcp) { const why = await acpRunnable(nextAcp, env); if (why) throw new CoreError(ERR.badRequest, `${nextAcp.bin} is not available: ${why}`); }
      const active = logFile.all.some(e => e.ev.kind === 'turn.start');
      const context = active ? await s.context().catch(() => null) : null;
      check(); // 띄워 보는 사이 턴이 들어왔을 수 있다
      const m = logFile.meta;
      const back = { vendor: m.vendor, provider: m.provider, model: m.model, effort: m.effort,
        vendorSessionId: m.vendorSessionId, forkAt: m.forkAt, forkFrom: m.forkFrom, handoff: m.handoff, inspect: m.inspect };
      const next = switchConversation(logFile, scope(m.vendor, provider), scope(p.vendor, prov), context);
      logFile.updateMeta({ ...next, vendor: p.vendor, provider: prov?.id, forkFrom: undefined, forkAt: undefined,
        model: model ?? next.model, effort: next.effort });
      log(`vendor switched to ${p.vendor} — replacing this core`);
      void replace(PKG, true, back, p.remember === true); // retiring 을 바로 세운다. 이 응답은 연결이 끝나기 전에 나간다
      return { ok: true };
    },
    // 시작 프로필 (ticket slcode-session-profile, 사용자 2026-10-30) — 새 세션의 채팅창 가운데에서 첫 메시지 전에 고른다. 바꾸면 meta.profile 을 고치고
    // setVendor 처럼 core 를 다시 띄운다 — 새 core 가 그 프로필로 플러그인·Claude 로드 설정을 다시 짠다. 그 전에 default 로 뜬 것(MCP·SessionStart 훅)은 한 번 돈 뒤다
    'session.profiles': (_c, p) => {
      mine(p?.id);
      // 이름은 부를 때 푼다 — 세션이 뜬 뒤 프로필 이름을 바꿔도 지금 이름이 골라져 보인다 (ticket slcode-profile-manager)
      return { current: sessionProfile(logFile.meta.profile, P.dir).name, profiles: listProfiles(P.dir).map((r) => ({ name: r.name, builtin: r.builtin, summary: profileSummary(r.profile) })) };
    },
    // 첫 메시지 뒤에도 바꾼다 (ticket slcode-profile-builtin-revamp, 사용자 결정 2026-12-04) — setConfig 처럼 턴이 끝난 뒤 같은 대화로 다시 띄운다.
    // 이 세션만 바꾼 값(meta.units·agentPlugins)은 그대로 프로필 위에 남는다
    'session.setProfile': async (conn, p) => {
      const s = mine(p?.id);
      const next = typeof p?.profile === 'string' ? getProfile(p.profile, P.dir) : null;
      if (!next) throw new CoreError(ERR.badRequest, `no profile ${p?.profile}`);
      // 다시 뜨기를 기다리는 사이 또 바꿀 수 있다 — 기동 때 값(prof)이 아니라 meta 와 견준다
      const now = sessionProfile(logFile.meta.profile, P.dir);
      if (p.profile === now.name && !now.missing) return { ok: true };
      const meta = { profile: p.profile === DEFAULT_PROFILE ? undefined : p.profile, prompt: promptRefOf(next.prompt, P.dir) };
      if (!s.log.all.some((e) => e.ev.kind === 'turn.start')) {
        checkSwitch(s, 'profile');
        // 벤더 세션은 옛 프로필의 로드 설정으로 열린 것이다 — 첫 메시지 전이라 버려도 잃는 것이 없고, 옛 벤더가 내려가기를 기다리지 않는다(fresh)
        logFile.updateMeta({ ...meta, vendorSessionId: null });
        log(`profile switched to ${p.profile} — replacing this core`);
        void replace(PKG, true);
        return { ok: true };
      }
      if (owner && !owner.follows) throw new CoreError(ERR.badRequest, 'the session owner cannot follow a core replacement (an older slcode started it)');
      logFile.updateMeta(meta);
      if (retire) return { ok: true };
      log(`profile switched to ${p.profile} — replacing this core after the turn`);
      retire = { conn, pkg: PKG };
      maybeRetire();
      return { ok: true };
    },
    // 대기 항목은 거둬 입력창으로 (사용자 결정 2026-11-08). 중단으로 idle 이 되면 drainWaiting 이 바로 보내므로 먼저 거둔다
    'session.interrupt': async (_c, p) => {
      const s = mine(p?.id);
      for (const [requestId, a] of Object.entries(p?.answers ?? {})) s.noteAnswers(requestId, answersOf(a));
      const rest = waiting.splice(0);
      await s.interrupt();
      giveBack(rest);
      return { ok: true };
    },
    'session.unqueue': (_c, p) => {
      mine(p?.id);
      const i = waiting.findIndex((w) => w.id === p.item);
      if (i < 0) throw new CoreError(ERR.badRequest, 'this message is already being processed');
      const { text, att } = waitingInput(waiting.splice(i, 1)[0]);
      queueChanged();
      return { text, attachments: att };
    },
    'session.setMode': async (_c, p) => {
      const s = mine(p?.id);
      if (!isMode(p.mode)) throw new CoreError(ERR.badRequest, `mode ${PERMISSION_MODES.join('|')}`);
      await s.setMode(p.mode);
      broadcast('session.changed', s.info());
      if (p.remember === true && logFile.meta.permissionMode === p.mode) await remember(p.mode);
      return { ok: true };
    },
    'session.commands': async (_c, p) => {
      const s = mine(p?.id);
      vendorCmds = s.commands();
      if (!hooks?.commands().length) return vendorCmds;
      const { usable, vendor } = await commandsNow();
      return [...vendor, ...usable.map((c) => ({ name: fullName(c), description: c.description, argumentHint: c.argumentHint, kind: 'command' as const, complete: c.complete }))];
    },
    'session.completeCommand': async (_c, p) => {
      mine(p?.id);
      if (typeof p?.text !== 'string') throw new CoreError(ERR.badRequest, 'text required');
      const cursor = typeof p.cursor === 'number' ? p.cursor : p.text.length;
      const none = { command: null, hint: '', items: [], start: cursor, end: cursor, error: null };
      if (!hooks?.commands().length) return none;
      const { usable, vendor } = await commandsNow();
      const hit = resolveCommand(p.text, usable, vendor);
      if (!hit || cursor < hit.argsAt) return none;
      const { start, end, ...input } = completeInput(p.text, cursor, hit.argsAt);
      const r = hit.cmd.complete ? await hooks.complete(hit.cmd.plugin, hit.cmd.name, input, { cwd }) : { items: [], error: null };
      return { command: fullName(hit.cmd), hint: hit.cmd.argumentHint, start, end, ...r };
    },
    'session.status': async (_c, p) => {
      const s = mine(p?.id);
      // repo·브랜치는 부를 때마다 git 에 묻는다 — 세션 중에 바뀔 수 있다. git 이 없거나 repo 가 아니면 null, detached 면 브랜치만 null (첫 커밋 전 브랜치도 보인다)
      const git = (args: string[]) => new Promise<string | null>((r) => execFile('git', ['-C', cwd, ...args], { timeout: 2000 }, (e, out) => r(e ? null : out.trim() || null)));
      const [top, branch, limits, context] = await Promise.all([git(['rev-parse', '--show-toplevel']), git(['branch', '--show-current']), s.limits(), s.context()]);
      return { repo: top ? path.basename(top) : null, branch, limits, context, diff: top ? await uncommitted(top, git) : null };
    },
    'session.mcp': (_c, p) => mine(p?.id).mcp(),
    'session.mcpReconnect': async (_c, p) => {
      if (typeof p?.name !== 'string' || !p.name) throw new CoreError(ERR.badRequest, 'name required');
      try { return await mine(p.id).reconnectMcp(p.name); }
      catch (e) { if (e instanceof CoreError) throw e; throw new CoreError(ERR.badRequest, (e as Error).message); }
    },
    'session.plugins': (_c, p) => {
      mine(p?.id);
      if (acp) return { profile: prof.name, plugins: [], added: [], off: [], own: {}, profileOff: [], builtin: [], pending: false, overlaps: [] };
      const vals = logFile.meta.agentPlugins ?? {};
      const cur = currentBuilds(vals, P.dir, harness, profileNow(), params, env, BUILTIN_DIR), cand = sessionCandidates(P.dir, BUILTIN_DIR);
      const own = Object.fromEntries(Object.entries(vals).flatMap(([n, v]) => (typeof v?.on === 'boolean' ? [[n, v.on]] : [])));
      // off — 설치했지만 지금 설정(세션의 on, 없으면 프로필)으로는 싣지 않는 것 중 실려 있지 않은 것 (ticket slcode-session-config-session-tab)
      const off = cand.map((c) => c.name).filter((n) => !(n in cur) && !agentLoaded.some((l) => l.name === n));
      // profileOff — 이 세션의 선택이 없으면 싣지 않을 것. 화면이 '프로필대로' 를 저장하기 전에 켜짐·꺼짐을 보인다
      const profileOff = cand.map((c) => c.name).filter((n) => !sessionLoads({}, profileNow(), n));
      return { profile: prof.name, plugins: agentLoaded.map((l) => ({ name: l.name, version: l.version, build: l.build, values: l.values, current: cur[l.name] ?? null })), added: Object.keys(cur).filter((n) => !agentLoaded.some((l) => l.name === n)), off, own, profileOff, builtin: cand.filter((c) => c.builtin).map((c) => c.name), pending: reloadWanted, overlaps: overlaps() };
    },
    // 이 세션만 에이전트 플러그인과 세션 구성 항목을 바꾼다 (ticket slcode-session-config-session-tab, 사용자 결정 2026-11-30·12-02) — 세션 구성 창의 저장 한 번에 여러 개.
    // plugins 는 meta.agentPlugins.<이름>.on, units 는 meta.units.<키>, null 은 프로필대로. 실을 것이 달라지면 setSystemPrompt 처럼 턴이 끝난 뒤 같은 대화로 core 를 다시 띄운다
    // (지시문까지 다음 턴부터). 이미 다시 뜨기를 기다리는 중이면 값만 더한다
    'session.setConfig': (conn, p) => {
      const s = mine(p?.id);
      const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
      const plugSet = p?.plugins ?? {}, unitSet = p?.units ?? {};
      if (!obj(plugSet) || !obj(unitSet) || (!Object.keys(plugSet).length && !Object.keys(unitSet).length)) throw new CoreError(ERR.badRequest, 'plugins or units required: { <name>: true | false | null }');
      if (acp && Object.keys(plugSet).length) throw new CoreError(ERR.badRequest, `agent plugins are not loaded in ${acp.vendor} sessions`);
      const cand = acp ? [] : sessionCandidates(P.dir, BUILTIN_DIR);
      for (const [name, on] of Object.entries(plugSet)) {
        if (on !== null && typeof on !== 'boolean') throw new CoreError(ERR.badRequest, `${name}: on must be true, false or null`);
        if (!cand.some((c) => c.name === name)) throw new CoreError(ERR.badRequest, `no agent plugin ${name}`);
      }
      for (const [k, on] of Object.entries(unitSet)) {
        if (!isUnitKey(k)) throw new CoreError(ERR.badRequest, `unknown item: ${k}`);
        const u = unitDef(k)!;
        if (on !== null && ('choice' in u ? !u.choice.includes(on as string) : 'text' in u ? typeof on !== 'string' : typeof on !== 'boolean')) throw new CoreError(ERR.badRequest, `${k}: must be ${'choice' in u ? u.choice.join(', ') : 'text' in u ? 'text' : 'true, false'} or null`);
      }
      const plugs = { ...logFile.meta.agentPlugins };
      for (const [name, on] of Object.entries(plugSet) as [string, boolean | null][]) {
        const { on: _, ...rest } = plugs[name] ?? {};
        plugs[name] = on === null ? rest : { ...rest, on };
        if (!Object.keys(plugs[name]!).length) delete plugs[name];
      }
      // 프로필(없으면 기본)과 같은 값은 적지 않는다 — meta 에는 이 세션만 바꾼 항목만 (사용자 2026-12-02)
      const own: Units = { ...logFile.meta.units }, bare = s instanceof ClaudeSession && load ? s.loaded(true) : null;
      const base = (k: string) => profileNow().units?.[k] ?? unitNow(k, unitDef(k)!, bare, true);
      for (const [k, on] of Object.entries(unitSet) as [string, UnitValue | null][]) if (on === null || on === base(k)) delete own[k]; else own[k] = on;
      logFile.updateMeta({ ...(Object.keys(plugSet).length ? { agentPlugins: plugs } : {}), ...(Object.keys(unitSet).length ? { units: Object.keys(own).length ? own : undefined } : {}) });
      const next = unitsOf(profileNow());
      const changed = [...Object.keys(plugSet).filter((n) => sessionLoads(plugs, profileNow(), n) !== agentLoaded.some((l) => l.name === n)), ...Object.keys(unitSet).filter((k) => next[k] !== units[k])];
      // later — 값만 남기고 다시 띄우지 않는다: 지금 대화의 프롬프트 캐시를 깨지 않고 다음 기동부터 (세션 구성 창의 '저장', '!' 가 바로 적용 — 사용자 2026-12-02)
      if (!changed.length || retire || p.later === true) return { ok: true, replace: !!retire };
      if (owner && !owner.follows) throw new CoreError(ERR.badRequest, 'the session owner cannot follow a core replacement (an older slcode started it)');
      log(`session config ${changed.join(', ')} changed — replacing this core`);
      retire = { conn, pkg: PKG };
      maybeRetire();
      return { ok: true, replace: true };
    },
    // 이 세션의 system prompt (ticket slcode-prompt-library) — 새 판 알림·바꾸기는 사이드바. 세션은 스스로 따라가지 않는다(사용자 2026-11-17·18)
    'session.systemPrompt': (_c, p) => {
      mine(p?.id);
      if (!claude) throw new CoreError(ERR.badRequest, 'system prompt is for Claude sessions');
      const cur = logFile.meta.prompt ?? null;
      return { current: cur, latest: cur ? latestVersion(P.dir, cur.name) : null, failed: promptFailed, prompts: promptNames(P.dir).map((name) => ({ name, latest: latestVersion(P.dir, name) ?? 0 })) };
    },
    // 세션 구성 (ticket slcode-sidebar-revamp) — 사이드바에서 여는 창. system prompt 는 slcode 가 넣은 글을 찾아 출처를 단다
    'session.promptPreview': async (_c, p) => {
      const s = mine(p?.id);
      const cur = logFile.meta.prompt;
      const ours = [
        ...(basePrompt ? [{ source: 'slcode' as const, text: basePrompt }] : []),
        { source: 'slcode' as const, text: slcodeText }, { source: 'team' as const, text: family }, { source: 'plugin' as const, text: agent?.append ?? '' },
        // 프로필 프롬프트의 글만 'prompt' — 고정한 글은 Claude Code 의 글이고, 끝에 붙인 git 상태만 slcode 것
        ...(logFile.meta.prompt ? prompt ?? [] : []).filter((t) => t !== SYSTEM_PROMPT_DYNAMIC_BOUNDARY).map((text) => ({ source: 'prompt' as const, text })),
        ...(pinGit ? [{ source: 'slcode' as const, text: pinGit }] : []),
      ];
      const tag = (b: PreviewBlock): PreviewBlock => (b.source === 'prompt' && cur ? { ...b, name: cur.name, version: cur.version } : b);
      // ACP — 격리한 에이전트를 공식 게이트웨이 설정으로 가짜 게이트웨이에 한 번 돌려 받는다 (acp.captureAcp, 사용자 2026-11-29 B안). 첫 메시지 글이 context
      if (s instanceof AcpSession) {
        try { const { system, context } = await s.systemPreview(); return { blocks: labelSystem(system, ours).map(tag), context }; }
        catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); }
      }
      if (s instanceof CodexSession) return { blocks: [...(basePrompt ? [] : [{ source: 'vendor' as const, text: null }]), ...ours.filter((o) => o.source !== 'prompt' && o.text.trim()).map((o) => ({ source: o.source, text: o.text.trim() }))], context: prepared.length ? [instructionText(prepared)] : [] };
      try { const { system, context } = await (s as ClaudeSession).systemPreview(); return { blocks: labelSystem(system, ours).map(tag), context }; }
      catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); }
    },
    // 프롬프트 칸 항목 하나의 영향 (ticket slcode-session-config-session-tab 2차) — slcode 절은 글 그대로, Claude 항목은 지금 미리 보기와 그 항목만 뒤집은 미리 보기를 견준다.
    // 미리 보기는 세션이 받아 둔 것을 쓴다 — Claude Code 실행 횟수를 늘리지 않는다 (사용자 2026-12-11). 그래서 받아 둔 뒤 원격에서 바뀐 글(claude.ai 동기화 스킬 등)이
    // 항목의 영향에 섞일 수 있지만, 줄로 견주므로 바뀐 줄만 보인다 (ticket unit-preview-skill-list-noise). 원문도 견준 결과도 디스크에 남기지 않는다 (사용자 2026-11-30·12-06)
    // units 는 이 실행에 실린 값, saved 는 지금 meta·프로필로 다시 띄우면 달라질 값(세션 구성 창의 '적용 대기'), own 은 이 세션만 바꾼 것(meta.units)
    'session.units': (_c, p) => {
      const s = mine(p?.id);
      const c = s instanceof ClaudeSession && load ? s : null, l = c?.loaded() ?? null;
      // slcode 실행 요소는 쓰는 하네스만 — MCP 서버는 Claude·ACP, 프롬프트 고정은 Claude
      const ours = (k: string) => { const u = unitDef(k); return !!u && ('slcode' in u ? (u.slcode === 'mcp' ? !codex : claude) : 'text' in u || k === 'slcode.autoContextFiles' ? !!extra : k.startsWith('slcode.') || !!c); }; // 추가 지침 파일은 Claude·Codex
      const keys = [...Object.keys(UNITS), ...Object.keys(units)].filter((k, i, a) => ours(k) && a.indexOf(k) === i);
      const now: Record<string, UnitValue | null> = Object.fromEntries(keys.map((k) => [k, unitNow(k, unitDef(k)!, l)]));
      const next = unitsOf(profileNow()), bare = c?.loaded(true) ?? null, saved: Record<string, UnitValue | null> = {};
      for (const k of new Set([...Object.keys(units), ...Object.keys(next)])) {
        if (units[k] === next[k] || !ours(k)) continue;
        const u = unitDef(k)!, v = next[k] ?? unitNow(k, u, bare, true);
        if (v !== (now[k] ?? ('choice' in u || 'text' in u ? null : true))) saved[k] = v;
      }
      return { units: now, saved, own: logFile.meta.units ?? {} };
    },
    'session.unitEffect': async (_c, p) => {
      const s = mine(p?.id);
      const u = typeof p?.unit === 'string' ? unitDef(p.unit) : null;
      if (!u) throw new CoreError(ERR.badRequest, `unknown item: ${p?.unit}`);
      if ('section' in u) {
        const text = slcodeSection(u.section, slcodeFull) || slcodeSection(u.section, familyFull); // slcode 절이거나 팀 지시의 절
        return { now: !uo.sections.includes(u.section), on: text ? [{ where: 'system', text }] : [], off: [] };
      }
      // slcode 도구 — 서버를 싣지 않았어도 도구 설명을 그대로 보인다 (ACP 의 이름은 mcp_slcode_<도구>). 프롬프트 고정은 글을 바꾸지 않는다
      if ('slcode' in u) {
        if (u.slcode === 'pin' || codex) throw new CoreError(ERR.badRequest, `no preview for ${p.unit}`);
        const pre = acp ? 'mcp_slcode_' : 'mcp__slcode__';
        return { now: uo.tools, on: slcodeToolDocs({ cli: path.join(PKG, 'dist', 'cli.js'), env, cwd }, canTeam).map((t) => ({ where: `tool:${pre}${t.name}`, text: t.description })), off: [] };
      }
      // 추가 지침 파일 — 지금 값으로 싣는 글과 줄마다 결과 (ticket custom-context-files). Claude·Codex
      if ('text' in u) {
        if (!extra) throw new CoreError(ERR.badRequest, 'this item is for Claude and Codex sessions');
        return { now: unitNow(p.unit, u, null), on: extra.text ? [{ where: 'context', text: extra.text }] : [], off: [], files: extra.report };
      }
      if (!(s instanceof ClaudeSession) || !load) throw new CoreError(ERR.badRequest, 'this item is for Claude sessions');
      // 지침 파일 삽입 — 지금 값으로 slcode 가 싣는 글 그대로 (Claude Code 를 다시 돌리지 않는다)
      if ('choice' in u) return { now: spec.contextFiles, on: load.instructions ? [{ where: 'context', text: load.instructions }] : [], off: [] };
      if (!('env' in u || 'tools' in u || 'setting' in u || 'spec' in u)) throw new CoreError(ERR.badRequest, `no preview for ${p.unit}`);
      const now = unitNow(p.unit, u, s.loaded());
      const change = 'env' in u ? { env: { [u.env]: now === !u.enable ? '1' : null } }
        : 'tools' in u ? (now ? { disallow: u.tools } : { allow: u.tools })
        : 'setting' in u ? { settings: { [u.setting]: now ? u.off : !u.off } }
        : { load: claudeLoad({ ...spec, [u.spec]: !now }, cwd, env, (agent?.loaded ?? []).map((l, i) => ({ name: l.name, path: agent!.plugins[i].path })), copiesOff) };
      try {
        const base = pieces(await s.systemPreview()), other = pieces(await s.variantPreview(p.unit, change));
        const got = now ? effect(base, other) : effect(other, base);
        return { now, on: join(got.on), off: join(got.off) };
      } catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); }
    },
    'session.catalog': async (_c, p) => {
      const s = mine(p?.id);
      if (!(s instanceof ClaudeSession)) return null;
      const { ready, mcp } = await catalog(s);
      return { ready, mcp };
    },
    'session.sources': async (_c, p) => {
      const s = mine(p?.id);
      const memory = acp ? [] : await history.read(logFile.meta.vendorSessionId);
      if (!claude) return { supported: false, hooks: [], skills: [], agents: [], memory, styles: [] };
      // 스킬·서브에이전트는 session.ready 의 이름마다, 출처는 실행 중 query 의 getContextUsage (listEntry). 첫 턴 전(session.ready 가 없다)이나 query 가 없으면 목록 캐시 (사용자 2026-12-10)
      const r = lastReady(), got = r ? await s.sources() : null;
      const e = r && got ? listEntry(readyNames(r), got, loadSrc(r.plugins)) : await catalog(s as ClaudeSession);
      const src = loadSrc(e.ready.plugins);
      return { supported: true, hooks: listHooks(src), skills: e.skills, agents: e.agents, memory, styles: listStyles(src) };
    },
    // 바꾸면 세션에 적고 core 를 다시 띄운다(같은 대화를 resume). 턴 중이면 끝난 뒤에 — core.retire 와 같은 길
    'session.setSystemPrompt': (conn, p) => {
      mine(p?.id);
      if (!claude) throw new CoreError(ERR.badRequest, 'system prompt is for Claude sessions');
      if (p?.name !== null && typeof p?.name !== 'string') throw new CoreError(ERR.badRequest, 'name must be a prompt name or null');
      const next = p.name === null ? undefined : promptRefOf(p.name, P.dir);
      if (p.name !== null && !next) throw new CoreError(ERR.badRequest, `no system prompt ${p.name}`);
      const cur = logFile.meta.prompt;
      if (cur?.name === next?.name && cur?.version === next?.version) return { ok: true };
      if (retire || retiring) throw new CoreError(ERR.badRequest, 'this core is already being replaced');
      if (owner && !owner.follows) throw new CoreError(ERR.badRequest, 'the session owner cannot follow a core replacement (an older slcode started it)');
      logFile.updateMeta({ prompt: next });
      log(`system prompt set to ${next ? `${next.name} v${next.version}` : 'the profile default'} — replacing this core`);
      retire = { conn, pkg: PKG };
      maybeRetire();
      return { ok: true };
    },
    'session.reloadPlugins': async (_c, p) => {
      const s = mine(p?.id);
      if (acp) throw new CoreError(ERR.badRequest, `agent plugins are not loaded in ${acp.vendor} sessions`);
      // 다음 턴 전에 — 턴 중이면 그 턴이 끝난 idle 에서
      if (s.state === 'idle' || s.state === 'starting') { await reloadPlugins(); return { deferred: false }; }
      reloadWanted = true;
      return { deferred: true };
    },
    'session.rewind': async (_c, p) => {
      if (typeof p?.seq !== 'number') throw new CoreError(ERR.badRequest, 'seq required');
      try { await mine(p.id).rewind(p.seq); return { ok: true }; }
      catch (e) { if (e instanceof CoreError) throw e; throw new CoreError(ERR.badRequest, (e as Error).message); }
    },
    'session.prompts': (_c, p) => promptTurns(mine(p?.id).log.all),
    'session.answer': async (_c, p) => {
      const s = mine(p?.id);
      if (closed || switching) throw new CoreError(ERR.notLive, 'session unavailable');
      if (!(s instanceof CodexSession)) throw new CoreError(ERR.badRequest, 'no async question');
      const ok = await s.answer(p.requestId, p.answers);
      if (ok) activity.answered();
      return { ok };
    },
    'session.approve': (_c, p) => {
      const s = mine(p?.id);
      if (p.decision !== 'allow' && p.decision !== 'deny') throw new CoreError(ERR.badRequest, 'decision allow|deny');
      if (p.answers !== undefined) s.noteAnswers(p.requestId, answersOf(p.answers));
      const ok = s.approve(p.requestId, p.decision, { remember: p.remember, updatedInput: p.updatedInput, message: p.message, interrupt: p.interrupt === true });
      // 거절해 턴을 끝내면 Stop 처럼 대기 항목을 입력창으로 — 끝난 턴의 idle 은 벤더에서 나중에 오니 drainWaiting 보다 먼저다
      if (ok && p.decision === 'deny' && p.interrupt === true) giveBack(waiting.splice(0));
      if (ok) activity.answered();
      return { ok };
    },
    'session.close': (_c, p) => { mine(p?.id); setImmediate(() => void close('closed by client')); return { ok: true }; },
    'session.rename': (_c, p) => { const s = mine(p?.id); s.log.updateMeta({ title: p.title ?? null }); broadcast('session.changed', s.info()); syncPeer(); return { ok: true }; },
    'session.setInspect': async (_c, p) => {
      const s = mine(p?.id);
      if (typeof p.on !== 'boolean') throw new CoreError(ERR.badRequest, 'on required');
      await setInspect(p.on);
      return { ok: true };
    },
    'session.inspectTurn': (_c, p) => ({ calls: turnCalls(readStore(), mine(p?.id).log.all, Number(p.end)) }),
    'session.inspectCall': (_c, p) => {
      mine(p?.id);
      const rec = readStore()?.read(Number(p.n)) ?? null;
      if (!rec) throw new CoreError(ERR.badRequest, `no inspect call ${p.n} (cleared or never recorded)`);
      return rec;
    },
    'session.setDraft': (_c, p) => { mine(p?.id); if (typeof p.text !== 'string') throw new CoreError(ERR.badRequest, 'text required'); draft = p.text; return { ok: true }; },
    'session.signal': (_c, p) => { mine(p?.id); if (!activity.signal(p.strength, p.what)) throw new CoreError(ERR.badRequest, 'strength weak|strong and what [a-z0-9-]{1,32}'); return { ok: true }; },
    'session.activity': (_c, p) => { mine(p?.id); return activity.result(typeof p.from === 'number' ? p.from : undefined); },
    // ---- 메시징 (ticket slcode-p2p-messaging, 2026-10-19)
    'session.bgRun': (_c, p) => {
      mine(p?.id);
      if (typeof p.command !== 'string') throw new CoreError(ERR.badRequest, 'command required');
      return bgs.run(p.command, typeof p.description === 'string' ? p.description : '', typeof p.cwd === 'string' && p.cwd ? path.resolve(cwd, p.cwd) : cwd);
    },
    // 터미널 창 (terms.ts, ticket plugin-float-terminal) — 출력·끝남은 연 연결에만. 연 연결이 끊기면 끝낸다
    'session.termOpen': (c, p) => {
      mine(p?.id);
      if (typeof p.command !== 'string' || !p.command.trim()) throw new CoreError(ERR.badRequest, 'command required');
      return { term: terms.open({ command: p.command, cwd, env, cols: p.cols, rows: p.rows }, (t) => c.send({ event: 'session.term', params: { id: sid, ...t } }), goneSignal(c)) };
    },
    'session.termInput': (_c, p) => { mine(p?.id); if (typeof p.data !== 'string') throw new CoreError(ERR.badRequest, 'data required'); terms.input(String(p.term), p.data); return { ok: true }; },
    'session.termResize': (_c, p) => { mine(p?.id); terms.resize(String(p.term), p.cols, p.rows); return { ok: true }; },
    'session.termKeep': (_c, p) => { mine(p?.id); terms.keep(String(p.term)); return { ok: true }; },
    'session.termClose': (_c, p) => { mine(p?.id); terms.close(String(p.term)); return { ok: true }; },
    'session.loginInfo': async (_c, p) => {
      mine(p?.id);
      if (p.vendor !== 'claude' && p.vendor !== 'codex' && p.vendor !== 'antigravity') throw new CoreError(ERR.badRequest, 'vendor claude|codex|antigravity');
      return loginInfo(p.vendor, env);
    },
    'session.reopen': async (_c, p) => {
      const s = mine(p?.id);
      if (acp) throw new CoreError(ERR.badRequest, `${acp.vendor} sessions cannot be reopened`);
      if ((s.state !== 'idle' && s.state !== 'starting') || switching) throw new CoreError(ERR.badRequest, 'reopen needs an idle session');
      switching = true;
      try { await reopenVendor(); } catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); } finally { switching = false; }
      return { ok: true };
    },
    'session.bgStop': (_c, p) => { mine(p?.id); return bgs.stop(String(p.task ?? ''), p.by === 'user' ? 'user' : 'agent'); },
    'session.bgList': (_c, p) => { mine(p?.id); return { tasks: bgs.list() }; },
    'session.bgTail': (_c, p) => { mine(p?.id); return bgs.tail(String(p.task ?? ''), Number(p.from) || 0, typeof p.before === 'number' ? p.before : undefined); },
    // ---- flow (ticket slcode-flow-core) — 거절은 flow_refused
    'session.flowEnter': (c, p) => { mine(p?.id); notForTeammate(); if (typeof p.flow !== 'string' || !p.flow) throw new CoreError(ERR.badRequest, 'flow required'); return flow.enter(p.flow, goneSignal(c), strings(p.vars, 'vars')); },
    'session.flowNext': (c, p) => {
      mine(p?.id);
      const args = strings(p.args, 'args') ?? {};
      if (typeof p.flow !== 'string' || !p.flow || typeof p.exit !== 'string' || !p.exit) throw new CoreError(ERR.badRequest, 'flow and exit required');
      if (typeof p.teammate === 'string') return flow.next(p.flow, p.exit, args, p.teammate); // 이 세션 flow 의 팀원이 넘긴 판정
      if (!flowLeader) return flow.next(p.flow, p.exit, args, undefined, goneSignal(c));
      return toLeader('session.flowNext', { flow: p.flow, exit: p.exit, args }).then((r) => { if (r.decided !== undefined) flowDecided = true; return r; });
    },
    // tool (ticket slcode-flow-next-tool) — 팀원 노드에는 tool 이 없으므로 팀원 노드를 맡은 팀원은 거절
    'session.flowTool': (c, p) => {
      mine(p?.id); notForTeammate();
      const args = strings(p.args, 'args') ?? {};
      if (typeof p.flow !== 'string' || !p.flow || typeof p.tool !== 'string' || !p.tool) throw new CoreError(ERR.badRequest, 'flow and tool required');
      return flow.tool(p.flow, p.tool, args, goneSignal(c));
    },
    'session.flowStatus': (_c, p) => { mine(p?.id); return typeof p.teammate === 'string' ? flow.status(p.teammate) : flowLeader ? toLeader('session.flowStatus', {}) : flow.status(); },
    'session.flowLeave': (_c, p) => { mine(p?.id); notForTeammate(); return flow.leave(); },
    // flow 변수 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — 팀원 노드를 맡은 팀원은 자기 flow 가 없다
    'session.flowVar': (_c, p) => { mine(p?.id); notForTeammate(); if (typeof p.expr !== 'string' || !p.expr.trim()) throw new CoreError(ERR.badRequest, 'expr required'); return { value: flow.var(p.expr) }; },
    'session.flowInspect': (_c, p) => { mine(p?.id); notForTeammate(); if (p.flow !== undefined && typeof p.flow !== 'string') throw new CoreError(ERR.badRequest, 'flow must be a flow name'); return flow.inspect(p.flow); },
    'session.deliver': (_c, p) => {
      mine(p?.id);
      const m = p.mail;
      if (typeof m?.from !== 'string' || !m.from) throw new CoreError(ERR.badRequest, 'mail.from required');
      // 팀원도 누구의 메시지든 받는다 — 잠김(입력 제어)은 지시만 막는다 (사용자 2026-11-07)
      const mail = newMail({ id: typeof m.id === 'string' && /^[\w-]{1,40}$/.test(m.id) ? m.id : undefined, ts: Number(m.ts) || undefined, from: m.from, to: sid, kind: typeof m.kind === 'string' && m.kind ? m.kind : 'message', body: m.body ?? '', ...(m.re ? { re: String(m.re) } : {}), ...(m.via ? { via: String(m.via) } : {}), ...(m.lazy === true ? { lazy: true } : {}) });
      take(mail);
      return { mailId: mail.id };
    },
    'session.check': (_c, p) => {
      mine(p?.id);
      const batch = pending.splice(0);
      for (const m of batch) received.set(m.id, m.from);
      return { count: batch.length, text: batch.map(renderMail).join('\n\n') };
    },
    'session.ask': async (_c, p) => {
      mine(p?.id);
      if (typeof p.to !== 'string' || !p.to) throw new CoreError(ERR.badRequest, 'to required');
      if (p.to.startsWith(CLAUDE_PREFIX)) throw new CoreError(ERR.badRequest, 'ask does not reach Claude Code sessions — use: slcode mail claude:<name> <text>');
      // 받는 이는 켜진 세션 — 아니면 sendMail 이 no_session
      const { id: mailId } = await sendMail(P.sessionsDir, p.to, { from: sid, kind: 'ask', body: String(p.text ?? '') });
      const reply = await new Promise<Mail>((resolve, reject) => {
        const timer = p.timeoutMs ? setTimeout(() => { asks.delete(mailId); reject(new CoreError('timeout', `no reply to ${mailId} in ${p.timeoutMs}ms`)); }, p.timeoutMs) : null;
        asks.set(mailId, { resolve: (m) => { if (timer) clearTimeout(timer); resolve(m); }, reject: (e) => { if (timer) clearTimeout(timer); reject(e); } });
      });
      return { mailId, reply, text: renderMail(reply) };
    },
    'session.reply': async (_c, p) => {
      mine(p?.id);
      const to = received.get(String(p.re));
      if (!to) throw new CoreError(ERR.badRequest, `unknown mail ${p.re} — this session did not receive it (use: slcode mail <to> <text>)`);
      if (to.startsWith(CLAUDE_PREFIX)) return peer.send(to.slice(CLAUDE_PREFIX.length), String(p.text ?? ''));
      return sendMail(P.sessionsDir, to, { from: sid, kind: 'reply', body: String(p.text ?? ''), re: String(p.re) });
    },
    // Claude Code 세션에 (ticket slcode-claude-peer-relay) — 보류·거절 통보가 이 core 의 소켓으로 돌아오게 CLI 가 아니라 core 가 보낸다
    'session.peerSend': (_c, p) => {
      mine(p?.id);
      if (typeof p.to !== 'string' || !p.to) throw new CoreError(ERR.badRequest, 'to required');
      return peer.send(p.to, String(p.text ?? ''));
    },
    // ---- 팀원 세션 (ticket slcode-team-agent, 사용자 결정 2026-11-07~08)
    'session.spawnChild': async (_c, p) => { mine(p?.id); return { id: await spawnChild(p) }; },
    'session.childCall': async (_c, p) => {
      mine(p?.id);
      if (!['session.send', 'session.interrupt', 'session.approve', 'session.close'].includes(p.method)) throw new CoreError(ERR.badRequest, `${p.method} is not a teammate instruction`);
      if (p.wait && p.method !== 'session.send') throw new CoreError(ERR.badRequest, 'wait works only with session.send');
      // 리더 모델은 질문 수신 팀원의 질문에만 답한다 — 도구 승인은 사람이 화면에서 (사용자 결정 3)
      if (p.method === 'session.approve') {
        const req = children.pendingOf(p.child, p.params?.requestId);
        if (req && req.name !== 'AskUserQuestion') throw new CoreError(ERR.badRequest, `${req.requestId} is a tool approval (${req.name}) — the user answers it in the screen, not the leader session`);
        if (req && !teamOf(sessionMeta(P.sessionsDir, String(p.child)))?.askToLeader) throw new CoreError(ERR.badRequest, `teammate ${p.child} does not pass its questions to the leader (askToLeader off) — the user answers ${req.requestId} in its screen`);
      }
      if (p.method !== 'session.send' || typeof p.child !== 'string') return children.call(p.child, p.method, p.params ?? {});
      const child = p.child;
      if (p.wait && !teamOf(sessionMeta(P.sessionsDir, child))?.outputToLeader) throw new CoreError(ERR.badRequest, `teammate ${child} does not report its answers (outputToLeader off) — wait works only for a teammate that does (a subagent)`);
      // 답하고 닫힌 팀원(답하면 닫힘)은 다시 시키면 다시 띄운다 (사용자 2026-11-08). 닫히는 중에 보냈으면(not_live) 다 닫힌 뒤 다시 띄워 한 번 더
      // 기다리면 지시에 표지(ref)를 붙인다 — 팀원은 그 지시가 연 턴의 답에만 re 로 단다. 턴 중인 팀원에게 보낸 지시는 큐에서 기다리므로 지금 턴의 답을 받지 않는다.
      // 기다림은 보내기 전에 건다 (표지로 맞추니 순서가 상관없다), 보내기가 실패하면 뺀다. 팀원이 끝나서 푸는 것은 지시가 닿은 뒤부터다 (arm) —
      // 닫히는 중인 팀원에게 보내 다시 띄우는 동안 앞 팀원의 끝남이 이 기다림을 풀지 않게
      const ref = p.wait ? randomUUID().slice(0, 8) : undefined;
      const params = { ...(p.params ?? {}), origin: 'leader', ...(ref ? { ref } : {}) };
      const answer = ref ? waitAnswer(_c, child, ref) : null;
      const send = async () => { await children.reopen(child); return children.call(child, 'session.send', params); };
      let r: unknown;
      try {
        try { r = await send(); }
        catch (e) { if ((e as CoreError).code !== ERR.notLive && (e as CoreError).code !== 'closed') throw e; await children.ended(child); r = await send(); }
      } catch (e) { if (ref) dropRef(child, ref); throw e; }
      if (!answer) return r;
      arm(child, ref!);
      return { answer: await answer };
    },
    'session.childApprove': async (_c, p) => {
      mine(p?.id);
      if (p.decision !== 'allow' && p.decision !== 'deny') throw new CoreError(ERR.badRequest, 'decision allow|deny');
      return children.call(p.child, 'session.approve', { requestId: p.requestId, decision: p.decision, ...(p.updatedInput ? { updatedInput: p.updatedInput } : {}) }) as Promise<{ ok: boolean }>;
    },
    'session.children': (_c, p) => { mine(p?.id); return { children: children.list() }; },
    'session.unlock': (_c, p) => { mine(p?.id); cut(); return { ok: true }; },
  };
  // ---- 팀원의 잠김 (ticket slcode-team-agent) — 입력 제어가 켜진 팀원은 리더가 소유하는 동안(소유자 유예 중 포함) 화면·CLI 의 지시를 받지 않는다.
  // 사람이 따로 소유하면(리더 없이 resume) 잠기지 않는다. 끊은 뒤(team.cut)에는 반대로 리더의 지시를 거절한다. 도구 승인과 닫기는 잠김과 상관없다
  const locked = () => !!parentId && !!team()?.inputControl && (!owner || owner.parent);
  const lockedWhy = () => `session ${sid} is a teammate whose input its leader ${parentId} controls — cut it loose in its screen (the lock icon) to give it instructions yourself`;
  const unlockedWhy = () => `the user cut teammate ${sid} loose from its leader — instructions from the leader are refused (send it a message instead: slcode mail ${sid} <text>)`;
  session.extraInfo = () => (parentId ? { locked: locked() } : {});
  /** 끊기 (사용자 2026-11-08) — 입력 제어·출력 수신·질문 수신을 끈다. 일방향이라 되돌리는 길이 없다. 관계(메시지·가족 메뉴)와 수명 연동은 그대로 */
  function cut() {
    const t = team();
    if (!parentId || !t) throw new CoreError(ERR.badRequest, `session ${sid} is not a teammate`);
    if (t.cut) return;
    logFile.updateMeta({ team: { ...t, inputControl: false, outputToLeader: false, askToLeader: false, endWithAnswer: false, cut: true } });
    broadcast('session.changed', session.info());
    tellParent('unlocked', 'The user cut this teammate loose. It no longer takes your instructions, reports its turns or passes its questions to you. You can still exchange messages with it (slcode mail).');
  }
  /** 리더에게 메시지 — 리더가 꺼졌으면 그만 */
  /** 팀원 띄우기 — session.spawnChild 와 flow 의 팀원 노드(flowNode)가 같이 쓴다 */
  async function spawnChild(p: Omit<Methods['session.spawnChild']['params'], 'id'> & { flowNode?: string }): Promise<string> {
    if (!canTeam) throw new CoreError(ERR.teamDisabled, `session ${sid} cannot start teammates (the new-session teammate setting was off, or it is a teammate started with noTeam)`);
    if (typeof p.cwd !== 'string' || !path.isAbsolute(p.cwd)) throw new CoreError(ERR.badRequest, 'cwd must be an absolute folder');
    if (p.vendor !== undefined && p.vendor !== 'claude' && p.vendor !== 'codex' && p.vendor !== 'antigravity') throw new CoreError(ERR.badRequest, 'vendor claude|codex|antigravity');
    // 빠진 옵션은 teammate 프리셋 값 (사용자 2026-11-08: 모든 옵션은 선택, 없으면 teammate 프리셋)
    const { cut: _cut, ...given } = p.team ?? {};
    const options: TeamOptions = { ...TEAM_PRESETS.teammate, ...given };
    { const why = teamOptionsError(options); if (why) throw new CoreError(ERR.badRequest, why); }
    if (p.worktree !== undefined && (typeof p.worktree?.path !== 'string' || path.resolve(p.worktree.path) !== path.resolve(p.cwd))) throw new CoreError(ERR.badRequest, 'worktree.path must be the cwd');
    if (p.flow !== undefined && (typeof p.flow !== 'string' || !p.flow)) throw new CoreError(ERR.badRequest, 'flow must be a flow name or path');
    const flowVars = strings(p.vars, 'vars');
    if (flowVars && p.flow === undefined) throw new CoreError(ERR.badRequest, 'vars go with flow — they are the starting values of its variables');
    // 주지 않은 벤더·모델·effort·권한 모드는 리더를 따른다 — 모델·effort 는 벤더가 같을 때만 (사용자 결정 5-1·3)
    // custom 세션의 팀원은 벤더를 주지 않으면 리더의 프로바이더도 따른다 (ticket slcode-custom-provider)
    const vendor = p.vendor ?? logFile.meta.vendor;
    const same = vendor === logFile.meta.vendor;
    const model = p.model ?? (same ? session.model ?? undefined : undefined);
    // 프로필 (ticket profile-child-default, 사용자 2026-12-12) — 준 것(team new --profile·에이전트 정의)이 먼저, 아니면 리더 프로필의 하위 세션 정책(없으면 리더의 프로필). 지운 프로필은 default
    const relation = !options.link ? 'detached' : options.inputControl ? 'subagent' : 'teammate';
    const lead = sessionProfile(logFile.meta.profile, P.dir);
    const profile = p.profile ?? sessionProfile(childProfile(lead.profile.child, lead.name, { relation, vendor, ...(model ? { model } : {}) }), P.dir).name;
    return children.spawn({
      cwd: p.cwd, vendor, ...(p.vendor === undefined && logFile.meta.provider ? { provider: logFile.meta.provider } : {}), title: p.title, model, effort: p.effort ?? (same ? session.effort ?? undefined : undefined),
      permissionMode: p.mode ?? logFile.meta.permissionMode ?? undefined, profile, env: p.env, params: p.params, prompt: p.prompt, raw: opts.raw, team: options, ...(p.agent ? { agent: p.agent } : {}), ...(p.worktree ? { worktree: p.worktree } : {}), ...(p.flowNode ? { flowNode: p.flowNode } : {}), ...(p.flow ? { flow: p.flow } : {}), ...(flowVars ? { flowVars } : {}),
      ...(logFile.meta.inspect ? { inspect: true } : {}),
    });
  }
  function tellParent(kind: string, body: string, re?: string | null): Promise<void> {
    if (!parentId) return Promise.resolve();
    return sendMail(P.sessionsDir, parentId, { from: sid, kind, body, ...(re ? { re } : {}) }).then(() => {}, (e) => log(`could not tell the leader (${kind}): ${(e as Error).message}`));
  }
  /** 리더가 지시하는 메서드 — 잠긴 동안 리더 밖의 연결은 거절, 끊은 뒤에는 리더를 거절 */
  const LOCKED_METHODS = new Set(['session.send', 'session.interrupt', 'session.unqueue', 'session.setModel', 'session.setContextWindow', 'session.setEffort', 'session.setVendor', 'session.setProfile', 'session.setSystemPrompt', 'session.setConfig', 'session.setMode', 'session.rewind']);
  function gate(conn: Conn, method: string) {
    if (!parentId) return;
    if (LOCKED_METHODS.has(method) && locked() && !conn.parent) throw new CoreError(ERR.locked, lockedWhy());
    if (conn.parent && team()?.cut && (LOCKED_METHODS.has(method) || method === 'session.approve')) throw new CoreError(ERR.unlocked, unlockedWhy());
  }
  const children = new Children({
    dir: P.dir, sessionsDir: P.sessionsDir, parent: sid, log,
    changed: () => broadcast('session.children', { id: sid, children: children.list() }),
    // 끝남 알림은 notifyEnd 팀원만 (ticket slcode-team-plugin-verb) — 키가 없는 옛 meta 는 전처럼 알린다
    exited: (id, reason) => { if (teamOf(sessionMeta(P.sessionsDir, id))?.notifyEnd !== false) take(newMail({ from: id, to: sid, kind: 'closed', body: `Teammate ${id} ended (${reason}) without this session closing it.` })); },
    // 답 없이 끝난 팀원을 기다리던 요청 — 답이 오면 그 전에 풀린다 (답 메시지는 팀원이 닫기 전에 보낸다)
    gone: (id, reason) => { endWaits(id, `(teammate ${id} ended before answering: ${reason})`); },
  });
  function broadcast(event: string, params: unknown) { for (const c of conns) c.send({ event, params }); }

  // ---- 에이전트 플러그인 다시 싣기 (ticket slcode-agent-plugin) — 링크를 지금 설정의 빌드로 바꾸고 SDK reloadPlugins(). 결과는 plugins.reloaded 이벤트로.
  // Codex 는 skill 과 명령을 다시 싣는다. 지시문·env·bin·MCP 변경은 later
  let reloadWanted = false;
  function updatePlugins(loaded: Loaded[]) {
    agentLoaded = loaded;
    hooks?.load(loaded);
    vendorCmds = null;
    if (hooks?.commands().length) void commandsNow().catch(() => {});
  }
  async function reloadPlugins() {
    reloadWanted = false;
    try {
      const r = reloadSessionPlugins(linksDir, agentLoaded, env, logFile.meta.agentPlugins ?? {}, P.dir, harness, profileNow(), params, BUILTIN_DIR);
      for (const n of r.notes) session.notice(`플러그인을 싣지 못했습니다 — ${n}`);
      if (session instanceof CodexSession) {
        await session.setSkillRoots(skillRoots(r.loaded));
        updatePlugins(r.loaded);
        session.emitPlugins({ plugins: r.loaded.map((l) => ({ name: l.name, version: l.version, build: l.build, values: l.values })), removed: r.removed, later: r.later, sdk: { plugins: [], commands: [], agents: [], mcp: [] } });
        return;
      }
      const s = session as ClaudeSession;
      const sdk = await s.reloadPlugins();
      updatePlugins(r.loaded);
      s.emitPlugins({
        plugins: r.loaded.map((l) => ({ name: l.name, version: l.version, build: l.build, values: l.values })), removed: r.removed, later: r.later,
        sdk: { plugins: sdk.plugins.map((x) => ({ name: x.name, ...(x.source ? { source: x.source } : {}) })), commands: sdk.commands.map((c) => c.name), agents: sdk.agents.map((a) => a.name), mcp: sdk.mcpServers.map((m) => ({ name: m.name, status: m.status, ...(m.error ? { error: m.error } : {}) })) },
      });
    } catch (e) { session.notice(`플러그인을 다시 싣지 못했습니다: ${(e as Error).message}`); }
  }
  session.onEvent((e) => { if (reloadWanted && e.ev.kind === 'session.state' && e.ev.state === 'idle') void reloadPlugins(); });

  async function onLine(conn: Conn, line: string) {
    let msg: RequestFrame;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined || typeof msg.method !== 'string') return;
    // 내려가기로 정했다 — 받은 척하고 버리지 않는다. 보낸 쪽이 새 core 에 다시 보낸다 (serve 의 중계·sendMail)
    if (retiring) { conn.send({ id: msg.id, error: { code: ERR.retiring, message: 'this core is being replaced — send it again' } }); return; }
    try {
      const h = (handlers as Record<string, Handler<MethodName>>)[msg.method];
      if (!h) throw new CoreError(ERR.badRequest, `unknown method ${msg.method}`);
      gate(conn, msg.method);
      conn.send({ id: msg.id, result: await h(conn, msg.params as never) });
    } catch (e) {
      conn.send({ id: msg.id, error: { code: e instanceof CoreError ? e.code : 'error', message: e instanceof Error ? e.message : String(e) } });
    }
  }
  // 벤더가 기동 중(아래 listen 을 기다리는 사이)에 죽으면 close 가 아직 없다 — 사유를 들고 있다가 끝에서 던진다 (2026-10-04 실측: TDZ 'close' 로 진짜 사유가 묻혔다)
  let closeFn: ((reason?: string) => Promise<void>) | null = null;
  let earlyExit: string | null = null;
  let revertPending = false, reverted = false;
  const prefetching = new AbortController(); // 다른 벤더 목록 받기 — 닫히거나 교체되면 멈춘다
  session.onEvent((e) => {
    if (e.ev.kind === 'session.state') broadcast('session.changed', session.info());
    if (e.ev.kind === 'session.state' && (e.ev.state === 'idle' || e.ev.state === 'starting')) { drainWaiting(); flushMail(); }
    if (parentId) reportToParent(e);
    if (parentId && e.ev.kind === 'turn.start') { turnRef = nextRef; nextRef = null; }
    if (parentId && e.ev.kind === 'turn.end') answered = true;
    if (e.ev.kind === 'turn.end' && session.finalTurn) closeAfterLand();
    if (e.ev.kind === 'session.state' && e.ev.state === 'idle' && !session.finalTurn) { maybeEndWithAnswer(); maybeEndDecided(); }
    if (e.ev.kind === 'turn.end' && logFile.meta.handoff?.pending?.started) {
      const h = logFile.meta.handoff;
      const rejected = !e.ev.ok && !e.ev.interrupted && (!e.ev.uuid || e.ev.errorKind === 'auth');
      logFile.updateMeta({ handoff: { ...h, pending: rejected ? { ...h.pending!, started: undefined } : undefined } });
    }
    // 전환 뒤 첫 입력 전에 기동이 실패하면 옛 벤더로 되돌린다.
    if (e.ev.kind === 'session.exit' && opts.revert && !logFile.since(openedAt).some((x) => x.ev.kind === 'turn.start')) { revertPending = true; if (closeFn) revertVendor(); }
    else if (e.ev.kind === 'session.exit') { broadcast('session.closed', { id: sid, reason: e.ev.reason }); const r = `session exited: ${e.ev.reason}`; if (closeFn) void closeFn(r); else earlyExit = r; }
    if (e.ev.kind === 'task') { if (e.ev.phase === 'ended') bg.delete(e.ev.taskId); else if (e.ev.background) bg.add(e.ev.taskId); }
    if (retire) setImmediate(maybeRetire); // idle 에서 밀린 메시지가 턴으로 들어갔는지 본 뒤에
  });

  // ---- 팀원의 보고 (사용자 결정 2026-11-07) — 출력 수신이면 턴이 끝날 때 마지막 답 전체를 kind=result 로, 질문 수신이면 질문(AskUserQuestion)을 kind=question 으로 리더에게.
  // 끊은 뒤에는 둘 다 꺼져 있다. 도구 승인은 리더 화면이 소유 연결로 본다
  function reportToParent(e: LoggedEvent) {
    const t = team(), ev = e.ev;
    if (!t || closed) return; // 닫히는 중의 턴 끝(Codex 는 닫을 때 끝난 턴에도 interrupt 를 보내 turn.end 가 한 번 더 온다)은 보고하지 않는다
    if (ev.kind === 'turn.end' && t.outputToLeader) {
      const answer = lastAnswer(logFile.all);
      const head = ev.ok ? '' : ev.interrupted ? '(the turn was interrupted)\n' : `(the turn failed: ${ev.error ?? 'unknown error'})\n`;
      reported = tellParent('result', `${head}${answer || '(no answer text)'}`, turnRef);
    } else if (ev.kind === 'approval.requested' && ev.name === 'AskUserQuestion' && t.askToLeader) {
      tellParent('question', `Request ${ev.requestId}: ${JSON.stringify(ev.input)}\nAnswer with: slcode respond ${sid} ${ev.requestId} --answer <text>`);
    }
  }

  // ---- 답하면 닫힘 (사용자 2026-11-08) — 턴을 마치고 할 일 없이 쉬게 되면 답(kind=result)을 리더에게 보낸 뒤 닫는다. 오래 켜 둔 세션의 메모리를 막으려고.
  // 기동 직후의 idle(다시 띄운 직후 포함)에는 닫지 않는다 — 턴이 끝난 뒤의 idle 만. 리더가 다시 시키면 리더 core 가 다시 띄운다(Children.reopen)
  let answered = false;
  let reported: Promise<void> = Promise.resolve();
  // 중단·오류도 이번 턴의 끝이다. 구독자에게 turn.end 를 전하고 기존 부모 보고까지 마친 뒤 카드가 아는 종료 사유로 닫는다.
  function closeAfterLand() {
    void reported.then(() => close(team()?.endWithAnswer ? ANSWERED : 'closed by client'));
  }
  /** 리더의 기다림 표지 — nextRef 는 지금 넣는 지시의 것, turnRef 는 그 지시가 연 턴의 것 (turn.start 에서 옮긴다). 턴 중에 보낸 지시는 큐에서 기다리므로
   *  지금 턴의 답이 그 지시의 답으로 가지 않게 한다 (ticket slcode-team-agent) */
  let nextRef: string | null = null, turnRef: string | null = null;
  function maybeEndWithAnswer() {
    if (!answered || closed || !team()?.endWithAnswer) return;
    answered = false;
    const r = reported;
    void r.then(() => setImmediate(() => {
      if (r !== reported) return; // 그 사이 다음 턴이 끝났다 — 그 턴의 답을 보낸 뒤 그 턴의 확인이 닫는다
      const calm = session.state === 'idle' && !pending.length && !waiting.length && !draining && !session.pendingApprovals().length;
      if (calm && team()?.endWithAnswer) void close(ANSWERED);
    }));
  }

  /** flow 팀원 노드의 판정을 낸 팀원 — 그 턴이 끝나 할 일 없이 쉬면 닫는다 (ticket slcode-flow-team-node, 사용자 결정 2026-11-28) */
  function maybeEndDecided() {
    if (!flowDecided || closed) return;
    setImmediate(() => {
      const calm = session.state === 'idle' && !pending.length && !waiting.length && !draining && !session.pendingApprovals().length;
      if (calm && !closed) void close('decided');
    });
  }

  // ---- 소유권 — 소유자가 없는 동안은 유예 시계가 돈다 (기동 직후, 소유자가 close 없이 끊긴 뒤)
  let ownerGrace: NodeJS.Timeout | null = null;
  /** 팀원의 리더 core 가 교체 중이다 — 새 리더 core 가 다시 소유할 때까지 유예를 늘린다 (교체는 소유자 유예보다 길 수 있다) */
  const parentReplacing = () => { const m = parentId ? sessionMeta(P.sessionsDir, parentId) : null; return !!m && replacing(new EventLog(P.sessionsDir, m).sockPath); };
  /** 수명 연동이 꺼진 팀원(link·detached 프리셋)은 소유자 없이도 산다 — slcode close·화면의 종료로만 닫힌다 (ticket slcode-team-agent) */
  const ownerless = () => { const t = team(); return !!t && !t.endWithLeader; };
  function armOwnerGrace() {
    if (ownerGrace || closed || ownerless()) return;
    ownerGrace = setTimeout(() => { ownerGrace = null; if (owner) return; if (parentReplacing()) armOwnerGrace(); else void close('owner gone'); }, OWNER_GRACE_MS);
  }
  function disarmOwnerGrace() { if (ownerGrace) { clearTimeout(ownerGrace); ownerGrace = null; } }

  // ---- UDS
  const sockPath = logFile.sockPath;
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o700 }); // 긴 경로 폴백(<dir>/sock/<id>)의 폴더
  try { fs.unlinkSync(sockPath); } catch {} // 죽은 프로세스의 소켓 (위에서 살아 있지 않음을 확인했다)
  const socks = new Set<net.Socket>();
  const uds = net.createServer((sock) => {
    socks.add(sock);
    const conn: Conn = { detach: null, send: (o) => { if (!sock.destroyed) sock.write(JSON.stringify(o) + '\n'); }, ownerPid: null, web: null, follows: false, parent: false };
    conns.add(conn);
    let buf = '';
    sock.setEncoding('utf8'); // 청크 경계에 걸린 한글이 깨지지 않게 — 웹·stdio 프레임이 모두 이 스트림을 거친다
    sock.on('data', (d: string) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) void onLine(conn, l); } });
    sock.on('close', () => {
      socks.delete(sock); conn.detach?.(); conns.delete(conn); dropWait(conn); gone.get(conn)?.abort();
      if (owner === conn) { owner = null; armOwnerGrace(); }
      if (retire?.conn === conn && !retiring) { retire = null; log('replacement cancelled: the requester is gone'); }
    });
    sock.on('error', () => {});
  });
  await new Promise<void>((resolve, reject) => { uds.once('error', reject); uds.listen(sockPath, () => { fs.chmodSync(sockPath, 0o600); resolve(); }); })
    .catch(async (e) => { await session.close('listen failed'); throw e; });

  // ---- 받은 메시지 → 다음 idle 에 한 턴
  const pending: Mail[] = [];
  /** 팀원의 답을 기다리는 요청 (`slcode team new·prompt --wait`, MCP 도구) — 팀원 id → 먼저 온 요청부터. 요청 연결이 끊기면 빠지고, 그 뒤의 답은 메시지로 온다 */
  /** 답은 보낸 지시의 표지(ref)로 맞춘다 — 팀원이 턴 중일 때 보낸 지시가 지금 턴의 답을 받지 않게. 팀원이 끝나거나 끊기면 그 팀원의 기다림을 모두 푼다 */
  const answerWaits = new Map<string, { conn: Conn; ref: string; armed: boolean; resolve: (answer: string) => void }[]>();
  function waitAnswer(conn: Conn, child: string, ref: string): Promise<string> {
    return new Promise((resolve) => { const l = answerWaits.get(child) ?? []; l.push({ conn, ref, armed: false, resolve }); answerWaits.set(child, l); });
  }
  /** 지시가 팀원에게 닿았다 — 이제부터 팀원이 끝나면 이 기다림도 푼다 */
  function arm(child: string, ref: string) { const w = answerWaits.get(child)?.find((x) => x.ref === ref); if (w) w.armed = true; }
  function dropRef(child: string, ref: string) {
    const rest = (answerWaits.get(child) ?? []).filter((w) => w.ref !== ref);
    if (rest.length) answerWaits.set(child, rest); else answerWaits.delete(child);
  }
  /** 지시가 닿은 기다림만 푼다 (아직 보내는 중인 것은 남긴다) — 푼 것이 있으면 true */
  function endWaits(child: string, answer: string) {
    const l = answerWaits.get(child) ?? [], done = l.filter((w) => w.armed), rest = l.filter((w) => !w.armed);
    if (rest.length) answerWaits.set(child, rest); else answerWaits.delete(child);
    for (const w of done) w.resolve(answer);
    return done.length > 0;
  }
  function dropWait(conn: Conn) {
    for (const [k, l] of answerWaits) {
      const rest = l.filter((w) => w.conn !== conn);
      if (rest.length) answerWaits.set(k, rest); else answerWaits.delete(k);
    }
  }
  const seen = new Set<string>();
  /** 받은 메시지 id → 보낸 이 (session.reply 의 대상). 재기동 뒤에는 로그의 mail 턴 머리표에서 복원 */
  const received = new Map<string, string>();
  for (const e of logFile.all) if (e.ev.kind === 'turn.start' && e.ev.origin === 'mail') for (const h of parseMails(e.ev.text)) if (h.id && h.from) received.set(h.id, h.from);
  /** session.ask 대기 — 메시지 id → 답장이 오면 푼다 */
  const asks = new Map<string, { resolve: (m: Mail) => void; reject: (e: Error) => void }>();
  /** name 은 보낸 세션의 제목 (세션이 아니거나 제목이 없으면 null) */
  const renderMail = (m: Mail) => formatMail(m, sessionMeta(P.sessionsDir, m.from)?.title ?? null);
  function take(m: Mail) {
    if (closed || seen.has(m.id)) return; // 같은 id 를 다시 보내도 한 통
    seen.add(m.id);
    // 대기 중인 ask 의 답장은 턴이 아니라 그 요청의 응답으로
    const waiter = m.kind === 'reply' && m.re ? asks.get(m.re) : undefined;
    if (waiter) { asks.delete(m.re!); waiter.resolve(m); return; }
    // --wait 로 기다리는 팀원의 답(과 끝남)은 턴이 아니라 그 요청의 응답으로 — 한 답은 한 길로만 (사용자 2026-11-08)
    const body = typeof m.body === 'string' ? m.body : JSON.stringify(m.body);
    const l = m.kind === 'result' && m.re ? answerWaits.get(m.from) : undefined, i = l?.findIndex((w) => w.ref === m.re) ?? -1;
    if (l && i >= 0) { const [w] = l.splice(i, 1); if (!l.length) answerWaits.delete(m.from); w.resolve(body); return; }
    // 끝남·끊김은 그 팀원을 기다리던 요청 모두에 — 기다리던 요청이 있었으면 턴으로 넣지 않는다 (한 답은 한 길로만)
    if ((m.kind === 'closed' || m.kind === 'unlocked') && endWaits(m.from, `(${m.kind === 'closed' ? body : `the user cut teammate ${m.from} loose before it answered`})`)) return;
    // fast(기본, ticket slcode-team-agent 사용자 2026-11-07) — 턴 중이어도 바로 넣는다. Claude 는 다음 도구 결과와 함께 같은 턴에, Codex 는 지금 턴 뒤에 줄 선다.
    // lazy 는 밀려 있다가 idle 에 한 턴으로
    if (!session.finalTurn && !m.lazy && busy()) { deliverMail([m]); return; }
    pending.push(m);
    flushMail();
  }
  // 턴 중에 친 에이전트 플러그인 명령 (사용자 결정 2026-11-02) — 바로 돌리지 않고 idle(첫 프롬프트 전 starting 포함)로 돌아온 뒤 친 순서대로 돌린다. 화면은 입력창 위 대기 영역(session.queue)으로 보인다.
  // 기다리는 명령이 있는 동안 사람이 보낸 메시지도 그 뒤에 선다 — '/roleas lead' 다음에 친 요청이 바뀐 역할로 돌게. 메시지 하나를 넣으면 턴이 시작되니 다음 idle 까지 멈춘다
  // 턴 중 메시지(ticket slcode-queued-message-bubble, 사용자 결정 2026-11-08): 벤더와 상관없이 여기서 idle 을 기다렸다가 하나씩 한 턴으로 — 도구 호출 중간에 끼우지 않는다.
  // Claude SDK 에 바로 넣으면 다음 도구 결과에 끼고, 턴 끝에 줄 선 것은 한 턴으로 합쳐진다(priority later 도 같다, 2026-11-08 실측)
  type Waiting = { id: string } & ({ cmd: LoadedCommand; args: string } | { text: string; att: Attachment[]; ref?: string; origin: string | null });
  const waiting: Waiting[] = [];
  /** 입력창에 되돌릴 글 — 명령은 친 꼴 그대로 */
  const waitingInput = (w: Waiting) => ('cmd' in w ? { text: `/${w.cmd.name}${w.args ? ` ${w.args}` : ''}`, att: [] as Attachment[] } : { text: w.text, att: w.att });
  let draining = false; // 명령 하나가 도는 중
  const calmForCommand = () => session.state === 'idle' || session.state === 'starting';
  /** 턴이 돌거나 벤더에 넣은 메시지가 남았다 — 첫 프롬프트 전 starting 에 넣은 것은 state 를 바꾸지 않는다.
   *  Codex·ACP 는 턴이 끝나면 idle 을 알린 뒤에 제 큐를 꺼낸다 — 그 idle 에 넣으면 줄 선 턴과 겹쳐 두 턴이 함께 시작됐다 (ticket mail-card-at-consume) */
  const busy = () => session.finalTurn || !calmForCommand() || session.queued > 0;
  // 벤더에 넣었지만 아직 읽지 않은 것(메시지)이 앞에 — 벤더 쪽에 먼저 서 있다. 빼낼 수는 없다 (ticket mail-card-at-consume, 사용자 2026-12-06)
  const queueItems = (): QueueItem[] => [...session.unread().map((u): QueueItem => ({ id: u.id, kind: u.origin === 'mail' ? 'mail' : 'message', text: u.text })),
    ...waiting.map((w): QueueItem => ('cmd' in w ? { id: w.id, kind: 'command', text: waitingInput(w).text } : { id: w.id, kind: 'message', text: w.text, ...(w.att.length ? { attachments: w.att.length } : {}) }))];
  const queueChanged = () => broadcast('session.queue', { id: sid, items: queueItems() });
  session.onUnread = queueChanged;
  /** 거둔 대기 항목을 입력창으로 (사용자 결정 2026-11-08) — 줄바꿈으로 이어 초안 앞에 붙이고 session.restored 로 알린다 */
  function giveBack(rest: Waiting[]) {
    const items = rest.map(waitingInput);
    if (!items.length) return;
    queueChanged();
    const text = items.map((i) => i.text).join('\n');
    draft = draft ? `${text}\n${draft}` : text;
    broadcast('session.restored', { id: sid, text, attachments: items.flatMap((i) => i.att) });
  }
  function drainWaiting() {
    if (draining || closed || !waiting.length || busy()) return;
    draining = true;
    void (async () => {
      try {
        while (waiting.length && !closed && !busy()) {
          const w = waiting.shift()!;
          queueChanged();
          if ('cmd' in w) await hooks!.runCommand(w.cmd.plugin, w.cmd.name, w.args, { cwd });
          else {
            nextRef = w.ref ?? null;
            try { if (!provider) await freshLimits(); await sendInput(w.text, w.origin, w.att); }
            catch (e) { giveBack([w]); session.notice((e as Error).message); }
          }
        }
      } finally { draining = false; flushMail(); }
    })();
  }
  const mailCalm = () => session.state === 'idle' || session.state === 'starting';
  // 밀린 것(lazy): idle(첫 프롬프트 전 starting 포함)이고 벤더에 줄 선 턴이 없으면 즉시, 아니면 다음 idle 에. 여러 통은 한 턴으로 (사용자 결정 2026-09-27)
  function flushMail() {
    if (closed || !pending.length || busy() || (draining && (switching || logFile.meta.handoff?.pending))) return;
    const windows = currentWindows();
    if (!draining && !switching && official?.windowChanged(windows)) {
      draining = true;
      void freshLimits(windows).catch(e => session.notice(e.message)).finally(() => {
        draining = false;
        if (!closed && !busy() && pending.length) deliverMail(pending.splice(0));
        drainWaiting();
      });
      return;
    }
    deliverMail(pending.splice(0));
  }
  function deliverMail(batch: Mail[]) {
    for (const m of batch) received.set(m.id, m.from);
    session.send(batch.map(renderMail).join('\n\n'), 'mail');
  }
  logFile.updateMeta({ pid: process.pid });
  // ---- Claude Code 세션 목록에 오르기 (claudePeer.ts, ticket slcode-claude-peer-relay) — 온 글은 지금의 메일 길로, 보낸 이는 claude:<이름>
  const peer = startPeer({
    dir: peerDir(env), id: sid, cwd, name: peerName(logFile.meta.title, sid), log,
    onMessage: (from, body) => take(newMail({ from: CLAUDE_PREFIX + (from ?? 'unknown'), to: sid, kind: 'message', body })),
    onStatus: (from, status, reason) => take(newMail({ from: CLAUDE_PREFIX + (from ?? 'unknown'), to: sid, kind: 'notice', body: `Message ${status}${reason ? `: ${reason}` : ''}` })),
    onStop: (why) => session.notice(`Claude Code 세션과 메시지를 주고받지 않습니다: ${why}`),
  });
  function syncPeer() { peer.sync(peerName(logFile.meta.title, sid), mailCalm() ? 'idle' : 'busy'); }
  session.onEvent((e) => { if (e.ev.kind === 'session.state') syncPeer(); });
  void children.adoptLive(); // 교체 전의 core 가 띄운 켜진 link 팀원

  // ---- 수명
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  // 닫는 중에 다시 부르면 같은 종료를 기다린다. 바로 돌아오면 호출자의 process.exit 이 종료를 끊어 closedAt·session.exit 가 남지 않았다 (2026-10-11 실측)
  let closing: Promise<void> | null = null;
  const close = (reason = 'closed'): Promise<void> => (closing ??= retiring ? done : (async () => {
    closed = true;
    prefetching.abort();
    disarmOwnerGrace();
    log(`closing: ${reason}`);
    activity.exited();
    // 꺼진 시각은 먼저 — 벤더 종료가 길어 SIGKILL 을 맞아도 남는다
    try { logFile.updateMeta({ closedAt: Date.now() }); } catch { /* delete 가 세션 폴더를 먼저 지웠다 */ }
    for (const [id, w] of asks) { asks.delete(id); w.reject(new CoreError('closed', `session closed: ${reason}`)); }
    children.closeAll(); // 리더가 닫히면 수명 연동 팀원도 닫는다 (사용자 결정 4-1), 나머지는 놓는다
    // 처리되지 않은 대기 항목은 입력 초안 앞에 붙여 파일로 — 다시 열면 입력창에 들어 있고 보내지 않는다 (사용자 결정 2026-11-08)
    const left = waiting.map((w) => waitingInput(w).text);
    if (left.length) try { fs.writeFileSync(draftFile, [...left, ...(draft ? [draft] : [])].join('\n')); } catch {}
    let deadline: NodeJS.Timeout | undefined;
    // 리더 닫힘 정리 (ticket slcode-team-worktree) — 팀원이 닫히기를 기다려 worktree 를 지우는 일은 벤더 닫기와 함께
    const cleaned = children.cleanWorktrees();
    terms.closeAll();
    const stopped = Promise.all([bgs.closeAll(), flow.close()]); // background 작업·flow 의 스크립트는 끈다 (사용자 결정 2026-11-23)
    await Promise.race([session.close(reason), new Promise<void>((r) => { deadline = setTimeout(() => { log(`vendor did not close in ${CLOSE_DEADLINE_MS / 1000}s — leaving it`); r(); }, CLOSE_DEADLINE_MS); })]);
    clearTimeout(deadline);
    await cleaned;
    await stopped;
    await hooks?.close(); // worker 와 hook.exec 가 띄운 프로세스 그룹도
    await inspect?.close();
    if (sweeper) clearInterval(sweeper);
    store?.close();
    peer.close();
    uds.close();
    for (const s of socks) s.end(); // serve 의 중계·제어 연결이 닫힘을 본다
    try { fs.unlinkSync(sockPath); } catch {}
    try { unlinkSessionPlugins(linksDir); if (linksDir !== logFile.dir) fs.rmdirSync(linksDir); } catch {} // 이 세션이 쓰던 빌드를 정리 대상으로
    resolveDone();
  })());
  closeFn = close;

  // ---- 교체 (ticket slcode-core-serve-split 3단계, 설계 "core 교체", 사용자 2026-10-19)
  let retire: { conn: Conn; pkg: string } | null = null;
  let retiring = false;
  /** 돌고 있는 background task — 끝날 때까지 교체를 미룬다 */
  const bg = new Set<string>();
  /** 내려도 잃는 것이 초안뿐인 때 — 진행 턴·대기 승인·줄 선 턴·밀린 메시지·대기 ask·background task·inspect 토글·도는 flow 스크립트가 없다 */
  const calm = () => !closed && !session.finalTurn && !switching && session.state === 'idle' && !session.pendingApprovals().length
    && !(session instanceof ClaudeSession && session.queued) && !pending.length && !asks.size && !bg.size && !waiting.length && !draining && !flow.running;
  function maybeRetire() {
    if (!retire || retiring || !calm()) return;
    if (owner && !owner.follows) { log('replacement cancelled: the session owner cannot follow it'); retire = null; return; }
    void replace(retire.pkg);
  }
  function revertVendor() {
    if (reverted) return;
    reverted = true;
    const r = opts.revert!, name = (v: Vendor, prov?: string) => (prov ? getProvider(P.dir, prov)?.name ?? prov : VENDOR_LABEL[v]);
    session.notice(`${name(logFile.meta.vendor ?? 'claude', logFile.meta.provider)} 를 띄우지 못해 ${name(r.vendor, r.provider)} 로 되돌렸습니다`);
    log(`vendor ${logFile.meta.vendor} did not start — back to ${r.vendor}`);
    logFile.updateMeta({ vendor: r.vendor, provider: r.provider, vendorSessionId: r.vendorSessionId, model: r.model,
      effort: r.effort, forkFrom: r.forkFrom, forkAt: r.forkAt, handoff: r.handoff, inspect: r.inspect });
    void replace(PKG, true); // 되돌린 벤더도 못 뜨면 그때는 닫는다 — revert 를 넘기지 않는다
  }
  /** fresh — 새 core 가 옛 벤더 대화를 이어받지 않는다(벤더 전환). 옛 벤더가 내려가기를 기다리지 않고 새 core 를 띄운다. revert — 새 core 가 새 벤더를 못 띄우면 돌아갈 값 */
  async function replace(pkg: string, fresh = false, revert?: CoreOptions['revert'], rememberVendor = false) {
    retiring = true; closed = true;
    prefetching.abort();
    // background 작업은 지금 놓는다 — closed 뒤에 끝난 것은 take 가 버리는데 기록은 끝남으로 남아 새 core 도 알리지 않았다 (ticket slcode-flaky-tests). 놓으면 새 core 가 exit 파일로 알린다
    bgs.release();
    terms.closeAll();
    disarmOwnerGrace();
    activity.handoff(); // 새 core 가 이어 적는다 — 세션 꺼짐이 아니다
    log(`replacing this core with ${pkg}`);
    // 소켓을 지우기 전에 표시부터 — 그 사이 붙으려는 쪽이 꺼진 세션으로 보지 않고 기다린다
    const mark = replacingMark(sockPath);
    try { fs.writeFileSync(mark, String(Date.now() + REPLACE_MS)); } catch {}
    uds.close();
    try { fs.unlinkSync(sockPath); } catch {}
    peer.close(); // 새 core 가 자기 pid 로 다시 오른다
    if (draft) try { fs.writeFileSync(draftFile, draft); } catch {}
    let deadline: NodeJS.Timeout | undefined;
    const closing = Promise.race([session.close('replaced', true), new Promise<void>((r) => { deadline = setTimeout(() => { log(`vendor did not close in ${CLOSE_DEADLINE_MS / 1000}s — leaving it`); r(); }, CLOSE_DEADLINE_MS); })])
      .finally(() => clearTimeout(deadline));
    // 벤더 전환은 옛 Claude CLI 가 내려가는 0.3~0.9초를 기다리지 않는다 (ticket slcode-model-switch-wait 실측, 사용자 결정 2026-11-29). 새 core 가 같은 events.jsonl 에
    // 쓰므로 내려가는 사이에 옛 벤더가 낸 기록(훅 알림 등)은 버린다. 같은 대화를 resume 하는 교체는 claude 자식이 먼저 내려가 있어야 한다
    if (fresh) session.mute();
    else await closing;
    await hooks?.close(); // 상태는 파일에 있다 — 새 core 가 이어 쓴다
    children.release(); // 새 core 가 다시 소유한다 (Children.adoptLive)
    await inspect?.close();
    if (sweeper) clearInterval(sweeper);
    store?.close();
    try {
      // 권한 모드·모델·inspect 는 meta 를 따른다 — 기동 때의 opts.permissionMode 를 넘기면 그 뒤 바꾼 모드가 되돌아간다
      const start = { dir: P.dir, cwd, resume: sid, raw: opts.raw };
      const next = await spawnCore({ ...start, revert, rememberVendor }, pkg).catch((e) => {
        if (!revert) throw e;
        // 세션 소켓을 열기 전에 새 core가 실패했다. 기존 대화와 초안으로 복귀한다.
        log(`vendor startup failed: ${(e as Error).message}`);
        logFile.updateMeta(revert);
        return spawnCore(start, pkg);
      });
      log(`replaced by core ${next.pid}`);
      broadcast('core.replaced', { pid: next.pid ?? 0, version: next.version ?? '' });
    } catch (e) {
      // 벤더는 이미 내렸다 — 되돌릴 core 가 없어 세션을 닫는다 (빌드는 core.retire 에서 확인했으니 띄운 뒤의 실패다)
      const reason = `core replacement failed: ${(e as Error).message}`;
      log(reason);
      try { logFile.updateMeta({ closedAt: Date.now() }); } catch {}
      try { fs.unlinkSync(draftFile); } catch {}
      broadcast('session.closed', { id: sid, reason });
    }
    try { fs.unlinkSync(mark); } catch {}
    for (const s of socks) s.end();
    await closing; // 옛 벤더 자식을 남기고 끝나지 않게
    resolveDone();
  }
  // 교체 전의 core(또는 죽은 core)가 띄운 background 작업. 이미 끝난 것은 여기서 바로 메일 → session.send → onEvent 가 retire 를 읽으므로
  // 그 선언 뒤에 둔다 — 앞에 두면 TDZ 로 기동이 죽어 resume·교체가 실패하고 끝 알림이 사라졌다 (ticket slcode-flaky-tests)
  bgs.adopt();
  if (revertPending) revertVendor();
  else if (earlyExit) { await close(earlyExit); throw new CoreError('vendor_exit', earlyExit); }
  armOwnerGrace();
  if (opts.rememberVendor && opts.revert) {
    void session.models().then(() => {
      if (!reverted && !closed && session.state !== 'exited') return remember('model');
    }).catch(() => {}); // 로그인 실패 등으로 이전 벤더에 복귀하면 선택을 남기지 않는다.
  }
  // 첫 메시지는 진입 표시, 지시가 있으면 빈 줄 뒤에 (사용자 2026-11-30). 모든 선언 뒤에 둔다 — start 가 방송하고 스크립트 노드의 결과를 메일로 받는다
  if (entering) {
    const r = await flow.enter(entering, undefined, opts.flowVars), intro = enterText(r.view.flow, flowText(r, sid));
    session.send(opts.prompt?.trim() ? `${intro}\n\n${opts.prompt}` : intro, firstOrigin);
  }
  // 새 세션(첫 메시지 전)은 다른 벤더의 목록이 없거나 기한(1시간)이 지났으면 뒤에서 받아 둔다 (modelCache.prefetchModels, ticket model-cache-stale). 기동·첫 턴과 겹치지 않게 조금 뒤,
  // 팀원은 하지 않는다. 이어 연 세션은 하지 않는다 — slcode 를 업데이트하면 열린 core 가 한꺼번에 다시 떠 벤더 프로세스가 세션 수만큼 같이 뜬다. 기다릴 수 없으면 메뉴의 ↻
  if (!parentId && !logFile.all.some((x) => x.ev.kind === 'turn.start') && process.env.SLCODE_MODEL_PREFETCH !== '0') {
    setTimeout(() => void prefetchModels(P.dir, env, cwd, otherThan(), prefetching.signal), PREFETCH_DELAY_MS).unref();
  }
  return { sock: sockPath, session: session.info(), close, done };
}

/** 마지막 턴의 답 — 본문(서브에이전트 밖)의 마지막 도구 뒤 글, 없으면 그 턴의 본문 글 전부 (팀원의 보고, ticket slcode-team-agent) */
function lastAnswer(events: readonly LoggedEvent[]): string {
  let start = -1;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].ev.kind === 'turn.start') { start = i; break; }
  if (start < 0) return '';
  let all = '', tail = '';
  for (const e of events.slice(start + 1)) {
    const ev = e.ev;
    if (ev.kind === 'text.delta' && !ev.parent) { all += ev.text; tail += ev.text; }
    else if ((ev.kind === 'tool.start' || ev.kind === 'tool.end') && !ev.parent) tail = '';
  }
  return (tail.trim() || all).trim();
}
