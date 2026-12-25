// slcode 프로토콜 — 유일한 계약 표면. 프런트(웹 모드·카드 모드)·CLI 가 전부 이 타입만 본다.
// 프레이밍은 superlite 와이어 꼴 (사용자 결정 2026-09-26): JSON 한 줄이 프레임이고
//   요청   {id, method, params}
//   응답   {id, result} | {id, error: {code?, message}}
//   이벤트 {event, params}
// 구조 (사용자 결정 2026-09-27, ticket agent-core-split): 세션 하나 = core 프로세스 하나가 자기 안에서 쥔다.
//   세션 소켓 sessions/<cwd 슬러그>/<id>/sock (Methods 의 session.*) — serve 가 웹·stdio 연결마다 이 소켓에 하나씩 붙어 같은 메서드를 중계한다
//   (ticket slcode-core-serve-split, 2026-10-15). 세션의 수명은 소유자(core.own 을 보낸 연결 하나)가 정한다.
//   세션 사이 메시지는 켜진 받는 세션의 소켓(session.deliver)으로 직접, 꺼진 세션에는 보내지 않는다 (mail.ts, ticket slcode-p2p-messaging 2026-10-19 — 우체국 없음).
// 이벤트 어휘는 벤더 중립 15종. 각 이벤트는 선택 필드 raw 에 벤더 원문(SDK 메시지)을 같은 봉투로 싣는다 (raw:true 일 때만).

import type { AgentCommandEvent, AgentHookEvent } from 'slcode-plugin/hookRunner';
import type { Worktree } from './worktree.js';

export const PROTOCOL_VERSION = 3;

/** 파일 위치 — $SLCODE_DIR, 없으면 ~/.local/state/slcode */
export const FILES = {
  coreLog: 'core.log',
  /** 활동 기록 원자료 — 세션 폴더 (activity.ts) */
  activity: 'activity.jsonl',
  token: 'slcode.token',
  sessionsDir: 'sessions',
  sessionSock: 'sock',
  /** 화면 설정 — 입구(SettingsKind)마다 하나 (settings.ts) */
  settingsWeb: 'settings-web.json',
  settingsSuperlite: 'settings-superlite.json',
  /** inspect 의 내부 플래그가 이 SDK 버전에서 듣지 않는다는 기록 (inspect.ts blockInspect) */
  inspectBlocked: 'inspect-blocked.json',
  /** inspect 전체 정리 — 마지막 정리 시각과 정리하는 core 의 잠금 (inspectDb.ts maybeSweep) */
  inspectSweep: 'inspect-sweep.json',
  inspectSweepLock: 'inspect-sweep.lock',
  /** custom provider — 브라우저·superlite 카드·CLI 가 같이 쓰는 하나, 키가 들어 있어 0600 (provider.ts, ticket slcode-custom-provider) */
  providers: 'providers.json',
  /** 벤더별 마지막 모델 목록 — 모델 메뉴의 벤더 토글이 곧바로 그린다 (modelCache.ts, ticket slcode-model-switch-wait) */
  models: 'models.json',
  contextWindows: 'context-windows',
  startupDefaults: 'startup-defaults.json',
} as const;

export type Vendor = 'claude' | 'codex' | 'antigravity';

/** 권한 모드 — 화면 이름 승인 요청·자동 승인·전체 액세스. acceptEdits·plan 은 뺐다: 옛 세션은 core 가 resume 때 auto 로 고쳐 쓴다 (ticket slcode-permission-modes-three) */
export const PERMISSION_MODES = ['default', 'auto', 'bypassPermissions'] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];

export type SessionState = 'starting' | 'idle' | 'running' | 'requires_action' | 'exited';

/** 세션 한 장 (attach 응답 info·session.changed·CLI list 항목) */
export type SessionInfo = {
  id: string;
  vendor: Vendor;
  cwd: string;
  title: string | null;
  /** 벤더 쪽 세션 id — Claude 는 ~/.claude/projects 의 세션. 벤더 CLI `--resume` 과 상호 호환 */
  vendorSessionId: string | null;
  state: SessionState;
  /** 세션 프로세스가 떠 있는가 (우체국 등록 기준). false 면 저장만 된 세션 — `slcode resume <id>` 로 되살린다 */
  live: boolean;
  /** 마지막 이벤트 seq (attach since 의 기준) */
  seq: number;
  createdAt: number;
  /** 마지막 턴이 끝난 시각 — --continue 의 최근 기준 (createdAt 이 아니다: --resume 으로 되살린 옛 세션이 최근일 수 있다) */
  updatedAt?: number;
  permissionMode: string | null;
  raw: boolean;
  /** Claude 벤더의 API 호출 원본 기록 (session.setInspect) — 한 번도 켠 적 없으면 없다. 새 세션은 입구 설정의 inspect 를 따른다 */
  inspect?: boolean;
  /** 시작 화면(동사 없는 slcode)에서 연 새 세션 — 첫 메시지 전엔 대화 화면에서 시작 화면으로 돌아갈 수 있다(그 빈 세션은 지운다, ticket slcode-session-profile) */
  fromStart?: boolean;
  /** 이 세션을 낳은 세션 (SessionMeta.parent) — child 는 link 팀원 (ticket slcode-team-agent), fork 는 복제, pair 는 side chat 의 짝 (ticket slcode-dual-chat) */
  parent?: { id: string; kind: 'child' | 'fork' | 'pair'; seq?: number };
  /** `slcode team new` 로 띄운 팀원의 관여 옵션 (ticket slcode-team-agent) — meta 에 남는다. 끊으면(cut) 입력 제어·출력 수신·질문 수신이 꺼진다 */
  team?: TeamOptions;
  /** custom 프로바이더 세션의 프로바이더 id (SessionMeta.provider, ticket slcode-custom-provider) — vendor 는 그 엔진이다. 화면은 벤더 로고 대신 프로바이더 표시를 쓴다 */
  provider?: string;
  /** 이 세션은 팀원을 만들지 못한다 — 설정의 "새 세션 팀원" 을 끄고 열었거나 noTeam 팀원 */
  noTeam?: boolean;
  /** 리더가 입력을 쥔 팀원이라 화면 입력을 받지 않는다 — 입력 제어가 켜져 있고 끊지 않았고 리더가 소유할(또는 소유자 유예 중일) 때 */
  locked?: boolean;
};

/** 팀원의 관여 옵션 (ticket slcode-team-agent, 사용자 2026-11-07~08) — 관계 프리셋 subagent 는 Claude 서브에이전트처럼(질문 수신만 끔), teammate 는 link 만, detached 는 모두 끔.
 *  link 가 꺼져 있으면 리더 옵션(inputControl·outputToLeader·askToLeader·endWithLeader·endWithAnswer)을 켤 수 없다 */
export type TeamOptions = {
  /** 관계 — meta.parent 에 리더를 적고 리더 core 가 소유 연결을 붙인다. `slcode mail leader`, 가족 메뉴 */
  link: boolean;
  /** 입력 제어 — 리더가 입력 파이프라인을 가져간다. 화면·다른 세션의 지시를 거절한다 */
  inputControl: boolean;
  /** 출력 수신 — 턴이 끝날 때마다 마지막 답을 kind=result 로 리더에게. 리더가 --wait 로 기다리면 리더 core 가 메시지 대신 그 명령의 출력으로 넘긴다 */
  outputToLeader: boolean;
  /** 질문 수신 — AskUserQuestion 을 kind=question 으로 리더에게, 리더 모델이 답한다 */
  askToLeader: boolean;
  /** 수명 연동 — 리더가 닫히면 같이 닫힌다. 끄면 소유자 없이도 산다 */
  endWithLeader: boolean;
  /** 답하면 닫힘 (사용자 2026-11-08) — 할 일을 다 하고 쉬게 되면 닫힌다. 리더가 다시 시키면 리더 core 가 다시 띄운다. 오래 켜 둔 세션의 메모리를 막으려고.
   *  사람을 기다리지 않는 세션이라 질문 도구(AskUserQuestion)를 쓰지 못한다 — Claude 서브에이전트와 같다 */
  endWithAnswer: boolean;
  /** 팀 생성 제한 — 이 팀원은 slcode team new 를 쓰지 못한다 */
  noTeam: boolean;
  /** 리더 닫힘 정리 (ticket slcode-team-worktree, 사용자 2026-11-11) — 리더가 닫힐 때 이 팀원의 worktree(`team new --worktree`)를 잃을 작업이 없으면 지운다.
   *  endWithLeader 가 있어야 켤 수 있다. worktree 가 없는 팀원에게는 아무 일도 없다. 없는 옛 meta 는 꺼짐 */
  cleanWithLeader: boolean;
  /** 끝남 알림 (ticket slcode-team-plugin-verb, 사용자 2026-11-11) — 리더가 닫지 않았는데 이 팀원이 끝나면 리더에게 kind=closed 메시지. 답하고 닫힌 것에는 가지 않는다.
   *  subagent 만 기본으로 켠다(답을 기다리는 리더가 알아야 한다). 없는 옛 meta 는 켜짐(전에는 모든 link 팀원에게 갔다) */
  notifyEnd: boolean;
  /** 스스로 닫기 (ticket slcode-builtin-orchestrate, 사용자 2026-12-01) — 이 팀원이 `slcode close <자기 id>` 로 자기 세션을 닫을 수 있다(flow 의 land).
   *  subagent·teammate 프리셋은 켜고 detached 는 끈다. 팀원이 아닌 세션(사용자가 연 세션)은 스스로 닫지 못한다 — 의도하지 않은 종료를 막으려고 */
  selfEnd: boolean;
  /** 사용자가 화면에서 끊었다 (일방향) — 입력 제어·출력 수신·질문 수신·답하면 닫힘이 꺼진 뒤다 */
  cut?: boolean;
};
/** 팀원의 에이전트 정의 (teamAgents.ts, 사용자 2026-11-09) — 띄운 때의 이름과 본문 지시문 */
export type TeamAgent = { name: string; instructions: string };
/** 관계 프리셋 — `slcode team new --subagent|--teammate|--detached`. 정해진 모드가 아니라 옵션 기본값이다 (사용자 2026-11-07) */
export const TEAM_PRESETS = {
  subagent: { link: true, inputControl: true, outputToLeader: true, askToLeader: false, endWithLeader: true, endWithAnswer: true, noTeam: true, cleanWithLeader: true, notifyEnd: true, selfEnd: true },
  teammate: { link: true, inputControl: false, outputToLeader: false, askToLeader: false, endWithLeader: false, endWithAnswer: false, noTeam: false, cleanWithLeader: false, notifyEnd: false, selfEnd: true },
  detached: { link: false, inputControl: false, outputToLeader: false, askToLeader: false, endWithLeader: false, endWithAnswer: false, noTeam: false, cleanWithLeader: false, notifyEnd: false, selfEnd: false },
} as const satisfies Record<string, TeamOptions>;

/** inspect 기록의 호출 하나 요약 (inspect/inspect.db 의 calls 한 행). at 은 요청이 들어온 시각, ms 는 응답이 끝날 때까지 */
export type InspectCall = {
  n: number; at: number; ms: number; method: string; path: string; model: string | null; status: number | null;
  reqBytes: number; resBytes: number; error?: string;
};
/** 호출 하나 — 인증 헤더는 가렸다. 저장할 때부터 파싱된 정보와 raw 를 나눠 두고 화면은 늘 파싱된 정보로 그린다 (ticket slcode-inspect-storage, 사용자 확정 2026-10-20).
 *  request 는 요청 JSON (JSON 이 아니면 본문 그대로), requestFull 은 codex 증분 요청(method 'WS')을 다시 만든 전체 요청, response 는 SSE 응답·WebSocket 이벤트를
 *  메시지 하나로 조립한 JSON (그 밖은 본문 그대로). raw 는 보낸 요청 본문과 압축을 푼 응답 본문 (SSE 는 도착한 그대로, WS 는 보낸 메시지와 받은 이벤트를 SSE 꼴로 이은 것)
 *  — 7일·세션 100MB·캐시 정리로 지웠으면 없다 */
export type InspectRecord = InspectCall & {
  reqHeaders: Record<string, string | string[]>; resHeaders: Record<string, string | string[]>;
  request: string; requestFull?: string; response: string; raw?: { req: string; res: string };
};
/** inspect 캐시 정리 미리보기 (ticket slcode-inspect-storage, 사용자 확정 2026-10-20) — 상태 폴더의 모든 세션. bytes·sessions 는 떠 있는 세션까지 센 전체,
 *  live 는 떠 있어 정리에서 빼는 세션 수. 버튼마다 지울 양은 꺼진 세션만 — old: 마지막 기록에서 7일 지난 세션(폴더 크기), compact: 하루 지난 raw(호출 수·바이트), all: 꺼진 세션 전부 */
export type InspectUsage = {
  bytes: number; sessions: number; live: number;
  old: { sessions: number; bytes: number }; compact: { calls: number; bytes: number }; all: { sessions: number; bytes: number };
};

/** 턴에 딸린 파일 — 웹 프런트의 붙여넣기·끌어놓기. data 는 base64. 이미지·PDF 는 벤더 블록으로, 텍스트류는 본문에 인라인 */
export type Attachment = { name: string; mediaType: string; data: string };

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** 기록 전체의 합계 — 페이지로 받는 웹이 앞 기록 없이 사이드바·비용을 그린다 (ticket slcode-history-paging). 되돌린 턴도 센다.
 *  costUsd 는 비용 합계(turn.end 에 비용이 하나도 없으면 null), lastCostUsd 는 마지막 turn.end 의 costUsd — SDK 비용은 프로세스 누계라
 *  다음 turn.end 가 이보다 작으면 벤더가 새로 떴고 합계에 이어 붙인다. ready 는 마지막 session.ready 본문 */
export type HistorySummary = { turns: number; usage: Usage; costUsd: number | null; lastCostUsd: number | null; hooks: number; lastHook: string | null; ready: Extract<CoreEventBody, { kind: 'session.ready' }> | null };

/** system prompt 조각 (session.promptPreview) — vendor: 벤더가 넣은 글, prompt: 프로필이 고른 system prompt(name·version), slcode: slcode 고정 지시, team: 팀 지시, plugin: 에이전트 플러그인 지시문 */
export type PreviewBlock = { source: 'vendor' | 'prompt' | 'slcode' | 'team' | 'plugin'; text: string | null; name?: string; version?: number };
/** 프롬프트 칸 항목이 넣는 글 한 조각 (session.unitEffect) — where 는 들어가는 곳: 'system'(system prompt), 'tool:<이름>'(도구 설명), 'context'(첫 사용자 메시지에 붙은 글) */
export type UnitPiece = { where: string; text: string };
/** 추가 지침 파일 한 줄의 결과 — loaded 실림, duplicate 이미 실리거나 하네스가 스스로 읽는 파일, missing 찾지 못함 (contextFiles.extraFiles) */
export type ExtraFile = { line: string; path: string; state: 'loaded' | 'duplicate' | 'missing' };
/** 훅 한 줄 (session.sources) — source 는 실린 곳(설정 파일 user·project·local, Claude Code 플러그인, slcode 에이전트 플러그인), name 은 플러그인 이름. what 은 명령·프롬프트·URL, 에이전트 플러그인 js 훅은 'js' */
export type PreviewHook = { event: string; matcher: string | null; what: string; source: 'user' | 'project' | 'local' | 'plugin' | 'agent'; name: string | null };
/** 기능이 실린 곳 (세션 구성 창) — builtin: Claude Code 안, user·project·local: 그 설정 범위, managed: 관리 정책, plugin: Claude Code 플러그인, agent: slcode 에이전트 플러그인,
 *  slcode: slcode 가 넣은 것(slcode MCP 등 SDK 옵션으로 준 것), claudeai: claude.ai 커넥터, other: Claude Code 가 준 출처를 모를 때 */
export type Origin = 'builtin' | 'user' | 'project' | 'local' | 'managed' | 'plugin' | 'agent' | 'slcode' | 'claudeai' | 'other';
/** 스킬·서브에이전트·output style 하나의 출처 (session.sources) — 스킬·서브에이전트는 session.ready 의 이름마다, 출처는 Claude Code 가 준 것(getContextUsage), 거기 없으면 builtin.
 *  output style 은 설정 폴더의 파일(user·project). plugin 은 플러그인 이름, path 는 .md 의 절대 경로 — 화면이 file.get·file.list 로 원문·하위 파일을 읽는다 */
export type PreviewSkill = { name: string; source: Origin; plugin: string | null; path: string | null };
/** 지침 파일 하나. session.sources에서는 대화 기록을 기준으로 하며 slcode 합성 파일은 원래 경로로 돌려준다. Codex 자체 지침의 경로는 본문을 대조한 추정이다. */
export type PreviewMemory = { path: string; source: Origin };
/** 요청 목록 한 줄 (ticket slcode-prompt-outline) — 사용자가 친 turn.start(origin 없음)의 seq·앞 300자·첨부 이름 (ticket slcode-outline-user-only) */
export type OutlineItem = { seq: number; text: string; files: string[] };
/** 이 세션의 지난 입력 하나 (session.prompts) — 되돌린 턴을 뺀 turn.start 는 전문·시각, 에이전트 플러그인 명령은 친 글 그대로(command) */
export type PromptTurn = OutlineItem & { origin: string | null; at: number; command?: true };

/** 활동 기록 원자료 한 줄 (activity.ts, ticket slcode-activity-state) — 세션 폴더의 activity.jsonl. t 는 core 의 시계.
 *  agent 는 session.state 를 넷으로 접은 것(starting → idle, requires_action → asking), sent·answered 는 사람이 보낸 요청·처리한 질문(점),
 *  sig 는 화면이 보낸 신호, handoff 는 core 교체(이어진 것으로 본다) */
export type ActivityAgentState = 'running' | 'asking' | 'idle' | 'exited';
export type ActivityRecord =
  | { t: number; type: 'agent'; state: ActivityAgentState }
  | { t: number; type: 'sent' | 'answered' | 'handoff' }
  | { t: number; type: 'sig'; strength: 'weak' | 'strong'; what: string };
/** 활동 판정 결과 (activity.ts classify) — 에이전트 구간, 사람 구간(사용자 차례의 확인 중 active·AFK), 점, 잠깐 확인(AFK 를 끊지 않은 약한 신호).
 *  current 는 지금 상태 — label waiting 은 응답 대기, since 는 그 상태가 시작된 시각, agentSince 는 지금 에이전트 상태의 시작. start 는 첫 기록 시각(없으면 null) */
export type ActivityResult = {
  start: number | null; now: number;
  agent: { from: number; to: number; state: ActivityAgentState }[];
  user: { from: number; to: number; label: 'active' | 'afk' }[];
  points: { t: number; kind: 'sent' | 'answered' }[];
  peeks: { t: number }[];
  current: { agent: ActivityAgentState; label: 'waiting' | 'active' | 'afk'; since: number; agentSince: number } | null;
};

export type ApprovalDecision = 'allow' | 'deny';
export type ResolvedDecision = ApprovalDecision | 'cancelled';

/** 승인 요청 한 건 (approval.requested 이벤트 본문 = attach 응답 pending 항목) */
export type ApprovalRequest = {
  requestId: string;
  toolUseId: string | null;
  name: string;
  input: unknown;
  /** 벤더가 제안한 영구 규칙 — core 는 세션 한정으로만 되돌린다 (session.approve remember) */
  suggestions: unknown[];
  /** 벤더가 이 요청에 실어 보낸 것 전부 — 기록용. 화면은 읽지 않고 아래 칸만 읽는다 (ticket approval-reason, 사용자 2026-12-11: 보일지와 상관없이 받은 것은 다 남긴다) */
  vendor?: unknown;
  /** 사람이 읽는 사유 글 (Claude decisionReason, Codex reason) */
  reason?: string;
  /** 사유의 갈래 — Claude decisionReasonType 값 그대로 (safetyCheck·workingDir·rule·classifier …) */
  reasonKind?: string;
  /** 요청을 일으킨 경로 (허용 폴더 밖 등) */
  blockedPath?: string;
  /** 한 키로 허용되면 안 된다 — 거절에 초점 */
  defaultToNo?: true;
  /** 세션 동안 허용을 내지 않는다 (Claude suppressAlwaysAllowRule) */
  noRemember?: true;
};

/** 서브에이전트(작업) 한 단계 — task.started → progress(주기)… → ended. toolUseId 는 띄운 Agent 도구 호출 (그 카드 안에 그린다) */
export type TaskEvent = {
  kind: 'task'; phase: 'started' | 'progress' | 'ended'; taskId: string; toolUseId: string | null; description: string; agentType: string | null; background: boolean;
  /** progress: 벤더의 한 줄 진행 요약 / ended: 결과 요약 */
  summary: string | null; lastTool: string | null; status: 'completed' | 'failed' | 'stopped' | null;
  usage: { tokens: number; toolUses: number; durationMs: number } | null;
};

/** 이벤트 20종 — 벤더 중립. Codex 어댑터도 같은 kind 를 낸다. parent 는 서브에이전트 안에서 난 이벤트의 부모 tool_use id (없으면 본문) */
export type CoreEventBody =
  | { kind: 'session.ready'; vendor: Vendor; model: string; cwd: string; vendorSessionId: string; permissionMode: string;
      tools: string[]; skills: string[]; plugins: { name: string; path: string }[]; mcp: McpStatus[];
      slashCommands: string[]; agents: string[]; version: string | null }
  | { kind: 'session.state'; state: SessionState }
  /** attachments[].sha256 — 이미지면 세션 폴더에 남긴 본문의 해시, session.attachment 로 받는다 (ticket sent-image-preview-same-name) */
  | { kind: 'turn.start'; text: string; origin: string | null; attachments?: { name: string; mediaType: string; size: number; sha256?: string }[] }
  | { kind: 'text.delta'; text: string; parent?: string }
  | { kind: 'thinking.delta'; text: string; parent?: string }
  | { kind: 'tool.start'; toolUseId: string; name: string; input: unknown; parent?: string }
  /** input은 완료 때 확정된 입력이다. 생략하면 같은 toolUseId의 시작 입력을 유지한다. */
  | { kind: 'tool.end'; toolUseId: string; ok: boolean; summary: string; input?: unknown; parent?: string }
  | TaskEvent
  /** 비동기 질문은 승인이나 턴의 수명과 무관하다. 같은 제목도 순서로 구분한다. */
  | { kind: 'question.asked'; requestId: string; questions: { title: string; options: string[] | null }[] }
  | { kind: 'question.answered'; requestId: string; answers: string[] }
  | ({ kind: 'approval.requested' } & ApprovalRequest)
  /** answers — 질문(AskUserQuestion)에서 사용자가 고른 것, 질문 순서대로 고른 선택지 label 과 직접 입력 글. 답변·채팅으로·취소 모두 그때까지 고른 것이고, 화면이 넘기지 않았으면 없다 (ticket slcode-ask-card-compact, 사용자 2026-12-04) */
  | { kind: 'approval.resolved'; requestId: string; decision: ResolvedDecision; answers?: string[][] }
  | { kind: 'turn.end'; ok: boolean; error: string | null; interrupted: boolean; costUsd: number | null; durationMs: number | null; usage: Usage | null;
      /** 실패의 벤더 중립 분류 — 'auth' 는 그 머신에 로그인이 없거나 풀린 것 (웹이 로그인 안내를 붙인다). 그 밖의 실패·옛 세션은 null 또는 없음 */
      errorKind?: 'auth' | null;
      /** 벤더 쪽 이 턴의 마지막 항목 uuid(되돌리기의 유지 지점). Codex 의 uuid 는 turn id (다시 import 할 때 이어 붙일 기준) */
      uuid?: string | null }
  /** 되돌리기 — seq(turn.start) 부터의 턴을 버렸다. 화면은 그 seq 이후를 지운다. 로그는 그대로 쌓인다 */
  | { kind: 'turn.rewound'; seq: number }
  | { kind: 'context.compacted'; trigger: string; preTokens: number | null }
  | { kind: 'hook'; event: string; phase: 'started' | 'response'; ok: boolean | null }
  /** 에이전트 플러그인 js/ts 훅 (ticket slcode-agent-plugin-hooks) — ready 는 worker 가 스크립트를 싣고 등록한 콜백(errors 는 싣지 못한 스크립트·잘못된 on()),
   *  run 은 콜백 한 번(result 는 부른 메서드 요약, outcome 이 error·timeout 이면 error 에 사유, message 는 hook.message() 문구), warn 은 그 밖의 경고 */
  | AgentHookEvent
  /** 에이전트 플러그인 명령 (ticket slcode-agent-plugin-command) — run: 입력창에서 친 명령 한 번, attached: 보관한 컨텍스트를 이 턴에 붙임 */
  | AgentCommandEvent
  | { kind: 'error'; message: string }
  /** auto 모드에서 승인 요청을 사람 대신 모델이 판단한 결과 (지금은 Codex auto_review). action 은 대상의 사람이 읽는 한 줄, risk 는 low|medium|high|critical */
  | { kind: 'review'; toolUseId: string | null; decision: 'approved' | 'denied' | 'timedOut' | 'aborted'; risk: string | null; action: string; rationale: string | null }
  /** `slcode import` 가 벤더 기록에서 옮겨 쓴 이벤트들(모양은 실시간 것과 같다) 뒤에 남긴다. 다시 import 해서 늘어난 턴을 붙이면 또 남긴다.
   *  vendorSessionId 는 읽어 온 세션(처음 import 면 원본이고 fork true), uuid 는 그때 벤더 쪽 마지막 지점(Claude 메시지 uuid, Codex turn id).
   *  옛 import(2026-10-15 이전)는 seq 1 의 이것 하나뿐이고 앞 대화는 벤더 기록에만 있다 */
  | { kind: 'session.imported'; vendor: Vendor; vendorSessionId: string; uuid: string | null; fork?: boolean }
  /** 에이전트 플러그인 다시 싣기 (ticket slcode-agent-plugin) — Claude SDK reloadPlugins() 가 다음 턴부터 쓴다. Codex 는 skill 만 skills/extraRoots/set 으로 (slcode-agent-plugin-codex).
   *  plugins 는 다시 실은 slcode 플러그인, removed 는 그사이 지워 뗀 것, later 는 이 세션에 반영되지 않아 새 세션부터인 것(플러그인마다 instructions·env·session.json·mcp·bin·installed —
   *  mcp·bin 은 Codex, installed 는 세션이 뜬 뒤 설치한 플러그인). sdk 는 SDK 가 답한 지금 목록 — 화면의 '로드됨' 을 갱신한다. Codex 는 빈 목록 */
  | { kind: 'plugins.reloaded'; plugins: AgentPluginState[]; removed: string[]; later: { name: string; what: ('instructions' | 'env' | 'session.json' | 'mcp' | 'bin' | 'installed')[] }[]; sdk: { plugins: { name: string; source?: string }[]; commands: string[]; agents: string[]; mcp: McpStatus[] } }
  /** core 가 세션을 열었다 — core 기동마다(새 세션 startup, 이어받기·core 교체 resume). 카드·브라우저가 다시 붙을 때는 아니다. 열 때 돈 SessionStart 훅의 기록이 이 뒤에 온다 —
   *  화면은 이것을 만나면 마지막 턴 뒤에 그린 열 때 알림(바꾸기 전 프로필·벤더의 것, 보내지 않고 닫은 열기의 것)을 지운다 (ticket slcode-session-open-notice) */
  | { kind: 'session.opened'; source: 'startup' | 'resume' }
  | { kind: 'session.exit'; reason: string };

export type { AgentCommandEvent, AgentHookEvent, AgentHookEffects } from 'slcode-plugin/hookRunner';

/** 세션에 실은 에이전트 플러그인 하나 — build 는 실은 빌드, current 는 지금 설정으로 빌드하면 나올 식별자(같으면 다시 실을 것이 없다, 지웠으면 null) */
export type AgentPluginState = { name: string; version: string; build: string; values: string; current?: string | null };
/** 플러그인 겹침 하나 (pluginOverlap) — name 은 겹친 이름, ids 는 관계된 Claude 플러그인 id, text 는 화면·알림에 그대로 보이는 한 줄, fix 는 고칠 명령(없으면 null) */
export type PluginOverlap = { name: string; kind: 'hidden' | 'mixed'; ids: string[]; text: string; fix: string | null };
/** 고를 수 있는 시작 프로필 — summary 는 화면에 그대로 보이는 한 줄 (profiles.profileSummary) */
export type ProfileChoice = { name: string; builtin: boolean; summary: string };

export type CoreEventKind = CoreEventBody['kind'];

export type CoreEvent = CoreEventBody & { raw?: unknown };

/** 로그에 남고 attach 로 재생되는 단위 — seq 는 세션 안에서 단조 증가 (core 재기동 뒤에도 이어진다) */
export type LoggedEvent = { seq: number; at: number; ev: CoreEvent };

// ---- 요청·응답 (세션 소켓 · 웹 WebSocket)

/** 화면 설정 — 상태 폴더에 입구마다 한 벌 (ticket slcode-web-settings, 사용자 확정 2026-10-16). 같은 입구의 화면끼리 같이 쓴다.
 *  theme 은 id 이고 목록은 웹(web/settings.js)이 정한다 — 모르는 id 는 웹이 'system' 으로 읽는다.
 *  context: warn 이면 ctx % 를 yellow 미만 초록, red 미만 노랑, 그 이상 빨강. 끄면 색 없이. 0 ≤ yellow ≤ red ≤ 100.
 *  show 는 머리 줄 ctx 의 표시 — used 쓴 비율(ctx 38%), tokens 토큰 수(ctx 76k / 200k). 머리 줄의 ctx 를 누르면 바뀐다 (ticket ctx-percent-display).
 *  inspect: 이 입구에서 여는 새 Claude 세션이 inspect 로 시작한다 (ticket slcode-inspect-default-on, 기본 끔) — 떠 있는 세션은 사이드바 토글로 */
export type Settings = { theme: string; context: { warn: boolean; yellow: number; red: number; show: CtxShow }; inspect: boolean; /** 새 세션이 팀원을 만들 수 있다 (ticket slcode-team-agent) — 끄고 연 세션은 meta.noTeam */ team: boolean;
  /** tool 숨기기 — 대화에서 도구·생각 줄만 이어진 구간(도구 2개 이상)을 'Tools (N)' 한 줄로 접는다. 화면 표시만 바꾼다 (ticket slcode-tool-run-collapse) */ hideTools: boolean };
/** 설정 묶음 — 화면이 들어온 입구로 serve 가 정한다. web 은 slcode 가 연 웹(브라우저), superlite 는 superlite 안의 slcode 탭
 *  (서비스 웹 SUPERLITE_SERVICE_WEB·stdio). 두 벌은 완전히 따로다 — 한쪽에서 바꿔도 다른 쪽은 그대로 (사용자 결정 2026-10-16) */
export type SettingsKind = 'web' | 'superlite';
export type CtxShow = 'used' | 'tokens';
export type SettingsPatch = Partial<Omit<Settings, 'context'>> & { context?: Partial<Settings['context']> };

/** MCP 서버 하나의 지금 상태 — status 는 connected·failed·needs-auth·pending·disabled, error 는 failed 의 사유 (ticket slcode-mcp-failed-path) */
export type McpStatus = { name: string; status: string; error?: string; source?: Origin };

/** 플랜 리밋 창 하나 — pct 는 쓴 비율(0-100), resetsAt 은 ISO 8601 */
export type LimitWindow = { pct: number | null; resetsAt: string | null };
/** 모델 하나에만 걸린 주간 한도 — name 은 벤더가 붙인 이름(예: Fable) (ticket slcode-model-scoped-limits) */
export type ScopedLimit = LimitWindow & { name: string };
/** 플랜 리밋 — scoped 는 모델별 한도(Claude 만, Codex 는 빈 배열). 옛 core 의 답엔 scoped 가 없다 */
export type Limits = { fiveHour: LimitWindow | null; sevenDay: LimitWindow | null; scoped: ScopedLimit[] } | null;

export type WindowScope = 'model' | 'family' | 'global';
export type ContextWindowInfo = {
  model: string; min: number; max: number; percent: number; tokens: number; defaultTokens: number; autoCompact: boolean;
  /** 각 범위에 저장한 값을 현재 벤더의 창 크기로 표시한다. tokens에만 현재 모델의 한도를 적용한다. */
  scopes: Partial<Record<WindowScope, number>>;
};

export type Methods = {
  /** 첫 요청. UDS 는 소켓 권한(0600)이 곧 인증이라 토큰을 보지 않는다. 루프백 밖 호스트의 웹은 serve 가 remote 를 붙여 넘기고 core 가 토큰을 검사한다.
   *  그 전까지 serve 는 다른 요청을 막고 core 의 프레임을 넘기지 않는다 */
  'core.auth': { params: { token?: string; remote?: boolean }; result: { ok: true; pid: number; protocol: number; session: string } };
  /** 이 연결이 세션 소유자가 된다 (protocol 3). 살아 있는 소유자가 따로 있으면 owned, takeover 면 빼앗고 옛 소유자에게 core.owner 를 보낸다.
   *  소유자가 session.close 없이 끊기면 core 는 SLCODE_OWNER_GRACE_SECS(기본 10초) 동안 새 소유자를 기다리고, 없으면 닫는다 (기동 직후도 같다).
   *  follows 는 이 소유자가 core.replaced 를 받으면 같은 소켓에 다시 붙는다는 뜻 — 없는 소유자가 있으면 core 는 교체를 거절한다 (3단계) */
  /** parent 는 자식 세션의 부모 core 가 보낸다 (ticket slcode-subagent-sessions) — 부모가 소유한 동안 다른 연결은 takeover 로도 가져가지 못하고(parent_owned),
   *  부모 쪽은 사람이 따로 소유한 자식을 takeover 로 가져가지 못한다(owned) */
  'core.own': { params: { pid?: number; takeover?: boolean; follows?: boolean; parent?: boolean }; result: { ok: true } };
  /** 새 코드의 serve 가 core 에 교체를 청한다 (ticket slcode-core-serve-split 3단계). pkg 는 그 serve 의 설치 폴더 — core 는 그 폴더의 새 빌드가 도는지 확인하고
   *  (깨졌으면 bad_request) idle 을 기다렸다가 그 폴더의 coreMain 으로 새 core 를 띄우고 내려간다. 보낸 연결이 그 전에 끊기면 취소된다 */
  'core.retire': { params: { pkg: string }; result: { ok: true } };
  /** serve 가 자기 TCP 웹 주소를 알린다 (protocol 3). 이 연결이 끊기면 지운다. url 은 core 가 토큰을 붙여 만든다 */
  'serve.register': { params: { host: string; port: number; version: string }; result: { url: string } };
  /** 이 core 가 쥔 세션과 웹 주소. host·port·url 은 처음 등록된 웹 serve 의 것, 없으면 null */
  /** url 은 접속 가능한 웹 주소(토큰 포함, 0.0.0.0 은 IPv4 로 바꾼 것) — superlite 카드가 iframe 에 넣는다. --no-web 이면 null (2026-10-04).
   *  owner 는 소유자 연결이 알린 pid, serves 는 등록된 웹 serve 들 (protocol 3) */
  'server.info': { params: Record<string, never>; result: { session: string; cwd: string; host: string | null; port: number | null; url: string | null; version: string; build?: number; owner?: number | null; serves?: { host: string; port: number; url: string; version: string }[] } };
  /** 이 연결에 세션의 이벤트 스트림을 켠다. since 뒤의 로그를 history 로, 대기 승인을 pending 으로 */
  /** draft 는 웹 입력창 초안 (session.setDraft 로 맡긴 것, 없으면 '') — 다시 붙은 웹이 비어 있는 입력창을 채운다 */
  /** limit 이 있으면 history 는 끝 한 페이지(되돌린 턴을 빼고 화면 항목 limit 개 안팎, 열린 도구·승인·작업·질문이 없는 turn.start 에서 자른 것)이고 more·summary 가 붙는다 — since 는 보지 않는다.
   *  옛 core 는 limit 을 모르고 전체를 보낸다 (summary 없음) (ticket slcode-history-paging, 2026-10-17).
   *  limit 응답의 prompts 는 되돌린 턴을 뺀 기록 전체의 요청 목록 — 웹 왼쪽 목록이 아직 받지 않은 옛 요청도 보인다 (ticket slcode-prompt-outline) */
  'session.attach': { params: { id: string; since?: number; limit?: number }; result: { info: SessionInfo; history: LoggedEvent[]; pending: ApprovalRequest[]; draft: string; queue: QueueItem[]; more?: boolean; summary?: HistorySummary; prompts?: OutlineItem[] } };
  /** seq before 앞의 한 페이지 (attach limit 과 같은 규칙). more 는 그 앞이 더 있는가 */
  'session.history': { params: { id: string; before: number; limit: number }; result: { history: LoggedEvent[]; more: boolean } };
  'session.detach': { params: { id: string }; result: { ok: true } };
  /** idle·running 가리지 않고 큐에 넣는다 — 한 호출. origin 은 발신자 표식 (메시지로 들어온 턴은 'mail', 리더의 지시는 'leader' — 없으면 사용자가 친 것) */
  /** 사람·리더가 보낸 글(origin 이 'mail' 이 아님)이 `/<명령>` 이고 에이전트 플러그인 명령이면 턴 없이 그 명령을 돌린다 — command 는 그 결과 (ticket slcode-agent-plugin-command) */
  'session.send': { params: { id: string; text: string; origin?: string; attachments?: Attachment[]; /** 리더의 기다림 표지 (childCall wait) — 이 지시가 연 턴의 답(kind=result)에 re 로 붙는다 */ ref?: string }; result: { ok: true; state: SessionState; command?: { plugin: string; name: string; outcome: 'ok' | 'error' | 'timeout'; error: string | null } | { plugin: string; name: string; queued: true } } };
  /** 벤더가 고를 수 있는 모델 목록과 지금 모델·effort */
  /** provider·providers (ticket slcode-custom-provider) — provider 는 custom 세션의 지금 프로바이더, providers 는 모델 메뉴의 custom 칸에 보일 프로바이더들.
   *  custom 세션의 models 는 프로바이더에 저장한 모델이고, 기능 표시에 effort 가 없으면 efforts 가 비어 있다 */
  'session.models': { params: { id: string }; result: { contextWindow?: ContextWindowInfo; current: string | null; effort: string | null; models: { value: string; resolvedModel?: string; displayName: string; description: string; efforts?: string[] }[]; provider?: { id: string; name: string } | null; providers?: { id: string; name: string; vendor: Vendor; models: string[] }[]; cached?: Partial<Record<Vendor, { value: string; resolvedModel?: string; displayName: string; description: string; efforts?: string[] }[]>> } };
  /** 공식 모델의 창 크기. null은 지정한 범위의 설정만 해제한다. */
  'session.setContextWindow': { params: { id: string; model: string; scope: WindowScope; tokens: number | null }; result: ContextWindowInfo };
  /** 다른 공식 벤더(Claude·Codex)의 목록을 기한(1시간)과 상관없이 곧바로 다시 받아 cached 를 덮어쓴 뒤 session.models 와 같은 답 — 모델 메뉴의 ↻ (ticket model-cache-stale) */
  'session.refreshModels': { params: { id: string }; result: Methods['session.models']['result'] };
  // setModel·setEffort·setVendor·setMode의 remember는 화면에서 직접 선택할 때만 보낸다.
  /** 다음 턴부터 쓸 모델 — meta 에 남아 --resume 뒤에도 유지 */
  'session.setModel': { params: { id: string; remember?: boolean; model: string }; result: { ok: true } };
  /** 다음 턴부터 쓸 effort (low·medium·high·xhigh·max, 모델마다 efforts 로 가능한 값) — 세션 한정 설정층(SDK applyFlagSettings)이라 설정 파일엔 안 남고 meta 에 남아 --resume 뒤에도 유지 */
  'session.setEffort': { params: { id: string; remember?: boolean; effort: string }; result: { ok: true } };
  /** 세션의 벤더를 바꾼다 — 첫 메시지 뒤에는 idle에서 다음 질문에 아직 전달하지 않은 대화를 붙인다. 같은 세션 id 로 core 를 새 벤더로 다시 띄운다(core.replaced 뒤 중계가 다시 붙는다).
   *  복귀할 때는 해당 벤더의 이전 모델·effort를 복원한다. codex 실행 파일이 뜨지 않으면 바꾸지 않고 bad_request (ticket slcode-vendor-model-picker, 사용자 결정 2026-10-23).
   *  provider 를 주면 그 프로바이더의 model 로 (vendor 는 그 프로바이더의 엔진), 주지 않거나 null 이면 공식 계정 (ticket slcode-custom-provider) */
  'session.setVendor': { params: { id: string; remember?: boolean; vendor: Vendor; provider?: string | null; model?: string }; result: { ok: true } };
  /** 진행 턴 중단 — 대기 항목(session.queue)도 거둬 session.restored 로 화면 입력창에 돌려준다 (ticket slcode-queued-message-bubble) */
  /** answers — 이 중단으로 취소되는 질문의 고른 것 (requestId → 질문별 답), approval.resolved 에 실린다 */
  'session.interrupt': { params: { id: string; answers?: Record<string, string[][]> }; result: { ok: true } };
  /** 대기 항목 하나를 빼서 그 글·첨부를 돌려준다 — 화면이 입력창에 넣는다. 이미 처리되기 시작했으면 bad_request */
  'session.unqueue': { params: { id: string; item: string }; result: { text: string; attachments: Attachment[] } };
  /** turn.start 첨부(sha256)의 본문 base64 — 화면의 보낸 이미지 미리보기. 없으면 bad_request */
  'session.attachment': { params: { id: string; sha256: string }; result: { data: string } };
  /** 권한 모드 전환 — 즉시 적용, meta 에 남아 --resume 뒤에도 유지. 현재 값은 SessionInfo.permissionMode (session.changed 로 갱신) */
  'session.setMode': { params: { id: string; remember?: boolean; mode: PermissionMode }; result: { ok: true } };
  /** 벤더 슬래시 명령 목록 — 입력창 `/` 자동완성. session.ready 전에도 답한다 */
  /** 벤더의 슬래시 명령 + 에이전트 플러그인 명령(kind 'command', 이름 <플러그인>:<명령>). 내장 명령과 겹쳐 쓸 수 없는 플러그인 명령은 빠진다 */
  'session.commands': { params: { id: string }; result: { name: string; description: string; argumentHint: string; builtin?: boolean; aliases?: string[]; kind?: 'command'; complete?: boolean }[] };
  /** 플러그인 명령의 인자 후보 — text 는 입력창 글 전체, cursor 는 그 안의 커서. 명령이 아니거나 complete 가 없으면 items 는 빈 목록.
   *  start·end 는 고른 후보로 바꿀 자리(text 기준), hint 는 argumentHint. stale 이면 더 새 요청에 밀렸다 */
  'session.completeCommand': { params: { id: string; text: string; cursor?: number }; result: { command: string | null; hint: string; items: { value: string; label?: string; description?: string }[]; start: number; end: number; error: string | null; stale?: boolean } };
  /** 사이드바 상단(claude 상태줄과 같은 정보) — cwd 의 git repo 이름·브랜치, 벤더 플랜 리밋 창(5시간·7일, 0-100 %), 컨텍스트 창 사용량. 플랜이 없거나 벤더가 답을 못 주면 그 항목은 null. 폴링 없이 attach·turn.end 때 한 번씩 (사용자 2026-09-29) */
  'session.status': { params: { id: string }; result: { repo: string | null; branch: string | null; limits: Limits; context: { tokens: number; max: number; pct: number } | null; /** 커밋하지 않은 변경(작업 트리 대 HEAD, 추적하지 않는 새 파일 포함)의 줄 수 — repo 가 아니면 null */ diff: { added: number; removed: number } | null } };
  /** MCP 서버 상태 — 벤더가 지금 아는 값. session.ready 의 mcp 는 기동 때 것이고 실패 사유가 없다. 벤더가 안 떠 있거나 Codex 면 [] */
  'session.mcp': { params: { id: string }; result: McpStatus[] };
  /** MCP 서버 하나를 다시 연결한 뒤의 상태 목록 — 다시 실패해도 오류가 아니라 목록의 error 로 온다 */
  'session.mcpReconnect': { params: { id: string; name: string }; result: McpStatus[] };
  /** 이 세션에 실은 slcode 에이전트 플러그인 (ticket slcode-agent-plugin) — added 는 세션이 뜬 뒤 설치해 새 세션부터 실리는 것, pending 은 다시 싣기가
   *  지금 턴이 끝나기를 기다리는 중, profile 은 시작 프로필 이름(ticket slcode-session-profile). Claude·Codex 세션 */
  /** off 는 설치했지만 지금 설정으로 싣지 않고 실려 있지도 않은 것, own 은 이 세션만의 켜짐·꺼짐(meta.agentPlugins.<이름>.on — 없으면 프로필을 따른다, ticket slcode-session-config-session-tab), profileOff 는 이 세션의 선택이 없으면 프로필이 싣지 않을 것, builtin 은 slcode 에 든 내장 플러그인 이름(ticket slcode-builtin-orchestrate) */
  'session.plugins': { params: { id: string }; result: { profile: string; plugins: AgentPluginState[]; added: string[]; off: string[]; own: Record<string, boolean>; profileOff: string[]; builtin: string[]; pending: boolean; overlaps: PluginOverlap[] } };
  /** 이 세션만 에이전트 플러그인(plugins: 이름 → 싣기)과 세션 구성 항목(units: 키 → 켬, units.ts)을 바꾼다 — true·false(값을 고르는 항목 claude.contextFiles 는 그 값), null 은 프로필대로. 세션 구성 창의 '저장' 한 번에 여러 개를 보낸다.
   *  실을 것이 달라지면 지금 턴이 끝난 뒤 같은 대화로 core 를 다시 띄운다(core.replaced, 지시문까지 다음 턴부터). replace 는 core 가 다시 뜨는가(이미 기다리던 교체 포함).
   *  없는 플러그인·모르는 키, ACP 세션의 plugins 는 bad_request. later 면 값만 남기고 다시 띄우지 않는다 — 다음 기동부터 (사용자 2026-12-02)
   *  (ticket slcode-session-config-session-tab) */
  'session.setConfig': { params: { id: string; plugins?: Record<string, boolean | null>; units?: Record<string, boolean | string | null>; later?: boolean }; result: { ok: true; replace: boolean } };
  /** 이 세션의 system prompt (ticket slcode-prompt-library) — current 는 쓰는 프롬프트와 판(null 은 벤더 기본), latest 는 그 프롬프트의 최신 판(지워졌으면 null),
   *  failed 는 기동 때 적용하지 못한 사유(벤더 기본으로 떴다), prompts 는 고를 수 있는 것. Claude 세션만 — Codex 는 bad_request */
  'session.systemPrompt': { params: { id: string }; result: { current: { name: string; version: number } | null; latest: number | null; failed: string | null; prompts: { name: string; latest: number }[] } };
  /** 이 세션에 들어가는 system prompt 원문 (ticket slcode-sidebar-revamp) — 출처 조각 순서대로. Claude 는 지금 실행의 옵션으로 Claude Code 를 가짜 API 에 한 번 돌려 받은 것
   *  (실행·모델마다 한 번, 몇 초 걸린다), Codex 는 벤더 기본 글을 알 수 없어 그 자리가 text null 이고 slcode 가 넣는 글만.
   *  context 는 같은 요청의 messages 에 Claude Code 가 붙인 글(system-reminder·system 역할 메시지 — CLAUDE.md·output style·MCP 안내·스킬 목록 등) 원문, 보낸 순서대로. Codex 는 slcode가 준비한 지침 파일의 합본만. */
  'session.promptPreview': { params: { id: string }; result: { blocks: PreviewBlock[]; context: string[] } };
  /** 세션 구성 항목마다 이 실행에서 켜져 있는가 (ticket slcode-session-config-session-tab 2차) — 이 세션의 하네스에 듣는 것만, 글을 받지 않는다. 줄 하나가 항목인 것(claude.skill:<이름> 등)은 적힌 것만.
   *  saved 는 지금 meta·프로필로 다시 띄우면 달라질 값(저장만 해 둔 것 — 적용 대기), own 은 이 세션만 바꾼 것(meta.units) */
  'session.units': { params: { id: string }; result: { units: Record<string, boolean | string | null>; saved: Record<string, boolean | string | null>; own: Record<string, boolean | string> } };
  /** 프롬프트 칸 항목 하나의 영향 (ticket slcode-session-config-session-tab 2차) — on: 켜졌을 때만, off: 꺼졌을 때만 들어가는 글, now: 지금 켜져 있는가 */
  'session.unitEffect': { params: { id: string; unit: string }; result: { now: boolean | string | null; on: UnitPiece[]; off: UnitPiece[];
    /** 추가 지침 파일의 줄마다 결과 (slcode.extraContextFiles, ticket custom-context-files) */ files?: ExtraFile[] } };
  /** 첫 턴 전의 도구·스킬·서브에이전트·플러그인·MCP 서버 이름 (목록 캐시 listCache, 사용자 2026-12-10) — session.ready 가 오기 전 세션 구성 창이 채운다.
   *  이 세션의 옵션에서 만든 키로 받아 둔 것, 없으면 Claude Code 를 가짜 API 에 한 번 돌려 받는다(요금 없음). 바깥 MCP 서버의 도구는 없다. Claude 세션만 — 그 밖은 null */
  'session.catalog': { params: { id: string }; result: { ready: { tools: string[]; skills: string[]; agents: string[]; plugins: { name: string; path: string }[] }; mcp: { name: string; status: string }[] } | null };
  /** 이 세션에 실린 것의 출처 (ticket slcode-sidebar-revamp) — 훅(설정 파일·플러그인·에이전트 플러그인 js 훅을 core 가 읽는다), 스킬·서브에이전트(Claude Code 가 준다, 벤더가 안 떠 있으면 목록 캐시 — session.catalog 와 같은 것),
   *  styles 는 사용자·프로젝트 설정 폴더의 output style 파일(core 가 읽는다).
   *  Codex 는 supported false여도 memory에 지침 경로가 있을 수 있다. */
  'session.sources': { params: { id: string }; result: { supported: boolean; hooks: PreviewHook[]; skills: PreviewSkill[]; agents: PreviewSkill[]; memory: PreviewMemory[]; styles: PreviewSkill[] } };
  /** 이 세션의 system prompt 를 바꾼다 — name 의 최신 판(null 은 벤더 기본). 같은 판이면 아무것도 하지 않는다. 턴이 끝나면 core 가 같은 대화로 다시 뜬다(core.replaced) */
  'session.setSystemPrompt': { params: { id: string; name: string | null }; result: { ok: true } };
  /** 시작 프로필 — 고를 수 있는 것과 지금 것 (ticket slcode-session-profile). 첫 메시지 뒤에 바꾸면 턴이 끝난 뒤 같은 대화로 다시 뜬다 (ticket slcode-profile-builtin-revamp) */
  'session.profiles': { params: { id: string }; result: { current: string; profiles: ProfileChoice[] } };
  /** 시작 프로필을 바꾼다 — 같은 세션 id 로 core 를 다시 띄운다. 첫 메시지 전이면 곧바로(옛 벤더를 기다리지 않는다), 뒤면 지금 턴이 끝난 뒤 같은 대화로 */
  'session.setProfile': { params: { id: string; profile: string }; result: { ok: true } };
  /** 에이전트 플러그인 다시 싣기 — idle 이면 바로, 턴 중이면 그 턴이 끝난 뒤 (deferred). 결과는 plugins.reloaded 이벤트로. Codex 는 skill 만 */
  'session.reloadPlugins': { params: { id: string }; result: { deferred: boolean } };
  /** 턴 되돌리기 (claude 의 Esc-Esc). seq 는 버릴 첫 턴의 turn.start seq. 벤더 세션을 그 앞 지점에서 다시 연다 — 파일은 되돌리지 않는다. idle 일 때만 */
  'session.rewind': { params: { id: string; seq: number }; result: { ok: true } };
  /** 웹 입력창 history·Esc 두 번 되돌리기 창의 목록 (ticket slcode-input-history-arrows, slcode-rewind-esc-picker) */
  'session.prompts': { params: { id: string }; result: PromptTurn[] };
  /** 비동기 질문에 순서대로 답한다. 이미 처리 중이거나 처리한 요청이면 ok: false */
  'session.answer': { params: { id: string; requestId: string; answers: string[] }; result: { ok: boolean } };
  /** remember 는 벤더 제안 규칙을 세션 한정으로 기억 (영구 설정 파일에 쓰지 않는다). AskUserQuestion 은 updatedInput.answers */
  'session.approve': { params: { id: string; requestId: string; decision: ApprovalDecision; remember?: boolean; updatedInput?: Record<string, unknown>; message?: string; interrupt?: boolean; answers?: string[][] }; result: { ok: boolean } };
  /** 대기 승인 cancel 뒤 벤더 프로세스 종료 — 프로세스도 내려간다 (Ctrl-C 와 같다). 로그는 남는다 */
  'session.close': { params: { id: string }; result: { ok: true } };
  'session.rename': { params: { id: string; title: string | null }; result: { ok: true } };
  /** 웹 입력창 초안을 맡긴다 — 프로세스 메모리에 하나(마지막 쓴 것), 디스크·방송 없음. 카드 iframe 이 다시 로드돼도 쓰던 글이 남게
   *  (ticket slcode-card-periodic-reload, 사용자 결정 2026-10-10) */
  'session.setDraft': { params: { id: string; text: string }; result: { ok: true } };
  // ---- 활동 기록 (ticket slcode-activity-state, 사용자 결정 2026-10-25~27)
  /** 화면이 사람 행동을 알린다 — weak 은 의도가 불확실한 것(키·클릭·스크롤), strong 은 분명한 것. 같은 종류가 2초 안에 몰린 것은 화면이 하나로 보낸다.
   *  what 은 영숫자·- 32자까지 (key·click·scroll·type·esc·copy·select·button·scroll-far·scroll-start) */
  'session.signal': { params: { id: string; strength: 'weak' | 'strong'; what: string }; result: { ok: true } };
  /** 지금 시각의 활동 판정 — from 이 있으면 그 뒤에 걸친 구간·점만 (사이드바는 최근 1시간) */
  'session.activity': { params: { id: string; from?: number }; result: ActivityResult };
  // ---- inspect (ticket slcode-inspect-proxy, 사용자 결정 2026-10-17) — Claude 벤더만
  /** 벤더의 API 호출 원본 기록을 켜고 끈다 — idle 일 때만, 벤더 프로세스를 같은 대화로 다시 띄운다. meta 에 남아 resume 뒤에도 유지.
   *  내부 플래그가 듣지 않는다고 기록된 SDK 버전(FILES.inspectBlocked)이면 켜기는 bad_request */
  'session.setInspect': { params: { id: string; on: boolean }; result: { ok: true } };
  /** seq end 의 turn.end 에 귀속되는 호출 요약 (앞 turn.end 뒤부터 이 turn.end 까지 시작한 것) */
  'session.inspectTurn': { params: { id: string; end: number }; result: { calls: InspectCall[] } };
  /** 호출 하나의 원본 — 상한으로 지웠으면 bad_request */
  'session.inspectCall': { params: { id: string; n: number }; result: InspectRecord };
  // ---- 메시징 (ticket superlite-agent-messaging 2026-10-02 → slcode-p2p-messaging 2026-10-19). 세션 안의 `slcode check/ask/reply` 가 자기 세션 소켓으로 부른다
  /** 이 세션 앞으로 한 통 — 다음 idle 에 턴으로 (메모리, 보관함 없음). 같은 id 를 다시 보내도 한 통. id·ts 는 mail.sendMail 이 정한다 */
  'session.deliver': { params: { id: string; mail: Omit<Mail, 'id' | 'ts'> & { id?: string; ts?: number } }; result: { mailId: string } };
  /** 밀린 메시지를 지금 꺼낸다 — 진행 중 턴 안에서 읽는 용도. 꺼낸 메시지는 턴으로 다시 오지 않는다. text 는 mail.ts formatMail 꼴 */
  'session.check': { params: { id: string }; result: { count: number; text: string } };
  /** kind=ask 메시지를 켜진 세션에 보내고 (아니면 no_session) kind=reply re=<그 id> 가 올 때까지 이 요청을 연다 — 기본 무기한, timeoutMs 로만 제한(ERR.timeout). 답장은 턴이 아니라 이 응답으로 온다 */
  'session.ask': { params: { id: string; to: string; text: string; timeoutMs?: number }; result: { mailId: string; reply: Mail; text: string } };
  /** 받은 메시지 id 로 그 보낸 이에게 kind=reply. 모르는 id(이 세션이 받은 적 없음)면 bad_request, 보낸 이가 켜진 세션이 아니면 no_session */
  'session.reply': { params: { id: string; re: string; text: string }; result: { id: string; to: string } };
  /** Claude Code 세션(등록 이름)에 한 통 — 이 세션의 core 가 자기 소켓을 from 으로 보낸다 (claudePeer.ts, ticket slcode-claude-peer-relay). 없는 이름은 no_session */
  'session.peerSend': { params: { id: string; to: string; text: string }; result: { id: string; to: string } };
  // ---- background 실행 (ticket slcode-background-run-tool, 사용자 결정 2026-11-23) — 세션 안의 `slcode bg` 가 자기 세션 소켓으로 부른다. 프로세스는 core 밖(따로 된 프로세스 그룹)이고 교체한 core 가 이어 맡는다
  /** 명령을 시간 제한 없이 띄운다 — 출력은 output 파일, 스스로 끝나면 이 세션이 메일 from="bg:<id>" kind="exited" 를 받는다. cwd 를 주지 않으면 세션 폴더 */
  'session.bgRun': { params: { id: string; command: string; description?: string; cwd?: string }; result: BgTask };
  /** 프로세스 그룹에 SIGTERM, 5초 안에 끝나지 않으면 SIGKILL — 끝난 기록을 돌려준다(메일은 없다). 이미 끝났으면 그 기록, 없는 작업은 bad_request.
   *  by 는 기록의 stoppedBy — 화면의 중지 단추는 user, 없으면 agent(`slcode bg stop`·BackgroundStop) */
  'session.bgStop': { params: { id: string; task: string; by?: 'user' }; result: BgTask };
  /** 이 세션의 작업 전부 (시작 순) */
  'session.bgList': { params: { id: string }; result: { tasks: BgTask[] } };
  /** 출력 파일의 from(바이트) 뒤 — 많으면 끝 128KB 만(그때 start > from), 다음 from 은 end. before 를 주면 그 앞 128KB 안에서 줄 머리부터(end = before).
   *  화면의 출력 창이 열린 동안 부른다 (ticket slcode-sidebar-revamp, 사용자 2026-11-25) */
  'session.bgTail': { params: { id: string; task: string; from?: number; before?: number }; result: { start: number; end: number; text: string } };
  /** 터미널 창 (terms.ts, ticket plugin-float-terminal, 사용자 2026-12-13) — 그 세션의 벤더 env·세션 폴더에서 pty 로 command 를 셸로 돌린다. 출력·끝남은 연 연결에만 session.term.
   *  연 화면이 TERM_KEEP_MS 동안 termKeep 을 보내지 않거나 연결이 끊기면 core 가 끝낸다 (카드는 새로 고쳐도 중계 연결이 남는다) */
  'session.termOpen': { params: { id: string; command: string; cols: number; rows: number }; result: { term: string } };
  'session.termInput': { params: { id: string; term: string; data: string }; result: { ok: true } };
  'session.termResize': { params: { id: string; term: string; cols: number; rows: number }; result: { ok: true } };
  'session.termKeep': { params: { id: string; term: string }; result: { ok: true } };
  /** 프로세스를 끝낸다 — exit 알림은 오지 않는다. 없는 터미널은 무동작 */
  'session.termClose': { params: { id: string; term: string }; result: { ok: true } };
  /** 그 벤더의 공식 로그인 명령(주소·코드 꼴)과 지금 로그인되어 있는가 (못 물으면 null) */
  'session.loginInfo': { params: { id: string; vendor: Vendor }; result: { installed: boolean; loggedIn: boolean | null; command: string; typed?: string } };
  /** 벤더를 같은 대화로 다시 띄운다 — idle 일 때만, antigravity 는 거절. 로그인 뒤 새 로그인을 읽게 */
  'session.reopen': { params: { id: string }; result: { ok: true } };
  // ---- flow (ticket slcode-flow-core, 사용자 결정 2026-11-28 — 형식은 잠정) — 세션 안의 `slcode flow` 가 자기 세션 소켓으로 부른다. 스크립트 노드는 이 core 가 실행한다.
  //      스택 (ticket slcode-flow-stack, 사용자 결정 2026-11-29): 맨 위가 메인 노드에서 기다릴 때의 start 는 그 위에 쌓고, next·tool·status·leave 는 맨 위에만.
  //      거절(맨 위가 메인 노드에서 기다리지 않는데 start, 같은 이름이 쌓였는데 start, 맨 위가 아닌 flow 의 선, waiting 이 아닌데 next·tool, 선·인자 틀림)은 flow_refused — 글에 칠 수 있는 명령을 넣는다
  /** flow 는 이름 또는 절대 경로 — FLOW.yaml 을 찾아 검사하고 시작 노드에 들어간다.
   *  처음 노드가 에이전트 노드면 그 view, 스크립트·팀원 노드면 select 와 같은 규칙으로 답하고 이어 간다 */
  'session.flowEnter': { params: { id: string; flow: string; vars?: Record<string, string> }; result: { view: FlowView; wait?: boolean; trail?: FlowTrail; back?: FlowView } };
  /** 선을 받으면 곧 decided(고른 선)로 답하고, 그 선을 따라 스크립트 노드를 실행하며 에이전트 노드·팀원 노드·끝에서 멈춘다. flow 는 그 선이 속한 flow — 맨 위가 아니면 거절한다.
   *  메인의 select 는 wait — 지나온 길은 메인에게 할 일이 생길 때(에이전트 노드·끝·막힘) 메시지(kind=flow, from flow:<이름>)로 간다 (사용자 결정 2026-11-29).
   *  동기 노드 (ticket slcode-builtin-orchestrate, 사용자 결정 2026-12-01): 고른 선 바로 뒤가 sync 스크립트 노드면 답을 미루고, sync 노드만 지나 멈추면 메시지 없이 trail(지나온 길)·back(끝나서 이어진 바깥 flow)과 멈춘 곳의 view 로 답한다.
   *  sync 아닌 노드에 들어가거나 30초가 지나거나 요청 연결이 끊기면 그때 wait 로 답하고 결과는 메시지로 (flow.ts)
   *  teammate 는 팀원 노드를 맡은 팀원의 판정 (ticket slcode-flow-core·slcode-flow-team-node) — 팀원 core 가 리더 core 에 넘길 때 붙인다 */
  'session.flowNext': { params: { id: string; flow: string; exit: string; args?: Record<string, string>; teammate?: string }; result: { view: FlowView; decided?: string; wait?: boolean; trail?: FlowTrail; back?: FlowView } };
  /** 맨 위 메인 노드의 tool (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04) — 그 tool 의 스크립트 노드들을 돌리고 부른 노드로 돌아온다. 방문 수는 세지 않는다.
   *  끝날 때까지(5분) 기다려 call(결과)로 답한다. 넘거나 요청 연결이 끊기면 wait·tool 로 먼저 답하고 결과는 kind=flow 메시지로. call 도 wait 도 없으면 도중에 leave 로 멈췄다 */
  'session.flowTool': { params: { id: string; flow: string; tool: string; args?: Record<string, string> }; result: { view: FlowView; call?: FlowCall; wait?: boolean; tool?: string } };
  /** 지금 flow(없으면 null — 끝난 flow 도 다음 start 까지 보인다)와 이 세션에서 쓸 수 있는 flow 목록. teammate 면 목록 없이 */
  'session.flowStatus': { params: { id: string; teammate?: string }; result: { view: FlowView | null; flows: FlowEntry[] } };
  /** 맨 위 flow 를 끝낸다 — 도는 스크립트가 있으면 끈다. resumed 는 그 아래에서 이어진 바깥 flow (ticket slcode-flow-stack) */
  'session.flowLeave': { params: { id: string }; result: { view: FlowView | null; resumed?: FlowView } };
  /** flow 변수 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — expr 는 flowExpr 의 식(넣기 `<flow>:<변수>=<합>` 또는 합), value 는 그 값.
   *  flowEnter·spawnChild 의 vars 는 변수 처음 값(글 — 선언 타입으로 바꾼다). inspect 는 진행 중인 그 flow(없으면 맨 위)의 변수 */
  'session.flowVar': { params: { id: string; expr: string }; result: { value: string | number } };
  'session.flowInspect': { params: { id: string; flow?: string }; result: { flow: string; vars: { name: string; type: 'string' | 'number'; value: string | number }[] } };
  // ---- 팀원 세션 (ticket slcode-team-agent, 사용자 결정 2026-11-07~08) — 리더 core 가 팀원 core 를 띄우고, link 팀원은 소유한다
  /** 리더 세션 안의 `slcode team new` 가 부른다 — 팀원을 띄우고(link 면 소유하고) id 를 돌려준다. vendor·model·effort·mode 는 주지 않으면 리더를 따른다(모델·effort 는 벤더가 같을 때만).
   *  team 은 관여 옵션 — 빠진 키는 teammate 프리셋 값. 이 세션이 팀원을 만들지 못하면(meta.noTeam) team_disabled. */
  'session.spawnChild': { params: { id: string; cwd: string; title?: string; vendor?: Vendor; model?: string; effort?: string; mode?: string; profile?: string; env?: Record<string, string>; params?: Record<string, string>; prompt?: string; team?: Partial<TeamOptions>; agent?: TeamAgent; worktree?: Worktree; flow?: string; vars?: Record<string, string> }; result: { id: string } };
  /** 리더 모델의 지시를 소유 연결로 팀원에게 (`slcode prompt·interrupt·respond·close <팀원>`). approve 는 질문 수신 팀원의 질문(AskUserQuestion)만 — 도구 승인은 사람이 답한다.
   *  답하면 닫힘 팀원이 닫혀 있으면 session.send 가 다시 띄운다. wait 는 session.send 만 — 결과는 { answer }, 요청 연결이 끊기면 그 답은 메시지로 간다 (`slcode team new --wait`·`slcode prompt --wait`, MCP 도구) */
  'session.childCall': { params: { id: string; child: string; method: 'session.send' | 'session.interrupt' | 'session.approve' | 'session.close'; params?: Record<string, unknown>; wait?: boolean }; result: unknown };
  /** 리더 화면의 팀원 승인 줄 — 사람이 팀원의 도구 승인·질문에 답한다 */
  'session.childApprove': { params: { id: string; child: string; requestId: string; decision: ApprovalDecision; updatedInput?: Record<string, unknown> }; result: { ok: boolean } };
  /** 이 세션이 소유한 켜진 팀원과 대기 승인 — 바뀔 때마다 session.children 방송 */
  'session.children': { params: { id: string }; result: { children: ChildView[] } };
  /** 팀원 화면의 자물쇠 → 확인 — 입력 제어·출력 수신·질문 수신을 끊는다 (일방향, 되돌리는 메서드는 없다). 리더에게 kind=unlocked 로 알린다 */
  'session.unlock': { params: { id: string }; result: { ok: true } };
};
/** 리더 화면에 보이는 팀원 하나 (children.ts). state 는 팀원 세션의 지금 상태 — 리더 입력창 위 "실행 중" 줄이 센다 */
export type ChildView = { id: string; title: string | null; state: SessionState; pending: ApprovalRequest[] };

export type MethodName = keyof Methods;

/** 화면 설정 (ticket slcode-web-settings) — serve 가 화면 연결(웹·stdio)에서 직접 답한다. core 로 넘기지 않아 세션 소켓에 바로 붙은 연결엔 없다.
 *  어느 묶음인지는 연결이 들어온 입구(SettingsKind)가 정한다 — 요청에 싣지 않는다 */
export type ServeMethods = {
  'settings.get': { params: Record<string, never>; result: Settings };
  /** 지금 설정에 겹쳐 쓴다 (context 는 항목별로). 결과는 겹친 뒤의 전체 — 같은 입구의 화면 모두에 settings.changed 도 간다 */
  'settings.set': { params: { settings: SettingsPatch }; result: Settings };
  /** 화면이 붙은 serve 의 버전·빌드(VERSION·BUILD)와 pid. update 는 update.run 이 찾은 새 버전(없으면 null) — 화면을 다시 열어도 restart required 가 남는다.
   *  화면은 연결할 때마다 묻고 자기 페이지의 data-version·data-build 와 다르면 다시 로드한다 (serve 가 바뀌었다).
   *  inspectBlocked 는 inspect 의 내부 플래그가 듣지 않는다고 기록된 SDK 버전 (없으면 null) — 설정 창이 새 세션 inspect 를 막고 사유를 보인다 */
  'serve.info': { params: Record<string, never>; result: { version: string; build: number; pid: number; update: UpdateCheck | null; inspectBlocked?: string | null } };
  /** 이 화면에서 갈 수 있는 세션 (ticket slcode-web-session-url). 웹은 그 serve 의 메인 세션과 자손, 카드는 그 세션이 속한 가족 전체. main 은 그 맨 앞 */
  'serve.sessions': { params: Record<string, never>; result: { main: string; sessions: { id: string; title: string | null; vendor: Vendor; parent: { id: string; kind: 'child' | 'fork' | 'pair'; seq?: number } | null; live: boolean }[] } };
  /** 세션 복제 (ticket slcode-session-fork) — id 의 기록을 seq(그 턴의 turn.end)까지, 없으면 마지막으로 끝난 턴까지 복제한 새 세션. 진행 중인 턴은 넣지 않는다.
   *  웹 입구는 그 core 를 띄워 이 serve 가 소유한다(가족 메뉴로 간다). 카드는 저장만 하고 화면이 플러그인에 그 카드를 열어 달라고 한다 */
  'serve.fork': { params: { id: string; seq?: number }; result: { id: string } };
  /** side chat 의 짝 (ticket slcode-dual-chat, 사용자 2026-12-05) — id 의 짝(meta.parent {id, kind 'pair'})을 돌려준다. 없으면 같은 폴더에 빈 새 세션으로 만든다
   *  (시작 화면에서 연 새 세션과 같은 기본값, 제목 없음 — 프로필·모델은 그 화면에서 고른다, ticket dualchat-any-vendor). 꺼져 있으면 다시 띄운다. 웹·카드 모두 그 core 를 이 serve 가 소유한다(웹을 닫으면 함께 닫힌다).
   *  카드는 화면이 플러그인에 그 카드를 열어 달라고 한다. id 가 짝 쪽이면 bad_request.
   *  fresh 면 있는 짝을 두고(지우지도 닫지도 않는다) 빈 새 짝을 만든다 — 짝 칸의 /new (ticket dualchat-any-vendor) */
  'serve.pair': { params: { id: string; fresh?: boolean }; result: { id: string } };
  /** 세션 내보내기 모달 (ticket slcode-session-bundle) — id 의 세션 파일을 serve 머신의 dir/name 에 쓴다. 있는 파일은 덮어쓰지 않는다 */
  'serve.export': { params: { id: string; dir: string; name: string }; result: { path: string } };
  /** 모달의 기본값 — dir(없으면 세션 폴더)과 그 폴더에 없는 '<세션 이름 또는 id>[-N].slsession' */
  'serve.exportName': { params: { id: string; dir?: string }; result: { dir: string; name: string } };
  /** 경로 자동완성 — path 가 '/' 로 끝나면 그 폴더 안, 아니면 마지막 조각으로 시작하는 폴더. 끝에 '/' 를 붙인 절대 경로, 최대 50개 */
  'file.complete': { params: { path: string }; result: { dirs: string[]; truncated: boolean } };
  /** [업데이트] — 웹(TCP) 입구만. 설치 폴더의 package.json version·dist/cli.js mtime 을 이 serve 가 뜰 때의 것과 견준다.
   *  카드는 serve 가 아니라 플러그인이 확인한다 (원격 deploy 경로는 내용 해시라 serve 가 자기 폴더를 봐서는 모른다) */
  'update.run': { params: Record<string, never>; result: UpdateCheck };
  /** [restart required] — 웹 모드 진입 프로세스가 같은 포트로 새 serve 를 띄우고 이 serve 를 내린다. 새 serve 가 준비된 뒤 답한다(못 뜨면 그 사유로 오류) */
  'serve.restart': { params: Record<string, never>; result: { ok: true } };
  /** 시작 화면으로 돌아가기 (웹 입구, ticket slcode-session-profile) — 시작 화면에서 연 새 세션이 첫 메시지 전이면 진입 프로세스가 그 세션을 닫고 지운 뒤 같은 포트에 시작 화면을 다시 연다 */
  'start.back': { params: Record<string, never>; result: { ok: true } };
  /** inspect 캐시 정리 미리보기 — 설정 창을 열 때 */
  'inspect.usage': { params: Record<string, never>; result: InspectUsage };
  /** inspect 캐시 정리 — old: 오래된 캐시 제거, compact: 압축(하루 지난 raw), all: 모든 캐시 제거. 떠 있는 세션은 뺀다. 결과는 정리 뒤의 미리보기 */
  'inspect.clean': { params: { what: 'old' | 'compact' | 'all' }; result: InspectUsage };
  /** 프로바이더 관리 (ticket slcode-custom-provider) — 모델 메뉴의 "프로바이더 관리" 가 여는 창. 시작 화면은 startPage api/·`slcode start-call` 로 같은 요청을 보낸다 (providerMethods.ts).
   *  키는 내보내지 않는다 — hasKey·keyTail 만. save 에 key 를 빼면 지금 키를 남긴다. models 는 프로바이더의 모델 목록 API 를 부른다 */
  'provider.list': { params: Record<string, never>; result: { providers: Record<string, unknown>[]; templates: Record<string, unknown> } };
  'provider.save': { params: { provider: Record<string, unknown> }; result: { provider: Record<string, unknown> } };
  'provider.remove': { params: { id: string }; result: { removed: boolean } };
  'provider.models': { params: { provider: Record<string, unknown> }; result: { models: { id: string; name?: string; context?: number }[] } };
  /** 카드 모드 화면 파일 (ticket slcode-card-svc-token-dead) — superlite 플러그인이 받아 카드 문서에 그린다(card.js, 옛 플러그인은 card.html 을 sandbox iframe 에). html 은 card.html
   *  (index.html 처럼 data-theme·version·build·kind 를 넣은), files 는 web/ 의 .js·.css 전부 (상대 경로 → 내용) */
  'web.files': { params: Record<string, never>; result: { html: string; files: Record<string, string> } };
  /** 카드 모드의 로컬 파일 — 웹의 file?path= 와 같은 범위(절대 경로, 적힌 그대로 없으면 # 뒤·줄 번호 꼬리를 뗀다). 본문은 base64, 32MB 까지 */
  'file.get': { params: { path: string }; result: { mediaType: string; size: number; data: string } };
  /** 카드 모드에서 링크를 열기 전에 — file.get 과 같은 규칙으로 찾은 실제 파일 경로, 없으면 null. superlite 의 open·download 동사에 이 경로를 넘긴다 (ticket slcode-link-hash-in-filename) */
  'file.resolve': { params: { path: string }; result: { path: string | null } };
  /** 폴더 아래 파일들 (세션 구성 창의 스킬 하위 파일) — file.get 과 같은 범위, 하위 폴더까지 상대 경로로, 숨김 항목·링크된 폴더는 빼고 FILE_LIST_MAX 개까지 (넘으면 truncated) */
  'file.list': { params: { path: string }; result: { files: { path: string; size: number }[]; truncated: boolean } };
};

/** 새 버전 확인 결과 — restart-required 면 새 것의 version·build, failed 면 reason */
export type UpdateCheck = { status: 'latest' | 'restart-required' | 'failed'; version?: string; build?: number; reason?: string };

/** 턴 중에 친 명령과 그 뒤에 보낸 메시지 — idle 로 돌아오면 앞에서부터 하나씩 처리한다. text 는 화면에 보일 글(명령은 /<이름> <인자>), attachments 는 첨부 개수 */
/** id 는 session.unqueue 로 그 항목을 뺄 때 쓴다 (ticket slcode-queued-message-bubble) */
/** mail 은 턴 중에 받아 벤더에 넣었지만 아직 읽지 않은 메시지 — text 는 그 turn.start 글(<slcode-message> 꼴), 맨 앞에 선다. 읽히면 빠지고 그 자리에 turn.start 가 기록된다. unqueue 로 뺄 수 없다 (ticket mail-card-at-consume) */
export type QueueItem = { id: string; kind: 'command' | 'message' | 'mail'; text: string; attachments?: number };

/** 세션 소켓·웹의 이벤트 — 붙은 세션의 이벤트와 세션 상태 */
export type Broadcasts = {
  'session.event': { id: string } & LoggedEvent;
  'session.changed': SessionInfo;
  'session.closed': { id: string; reason: string };
  /** 입력 큐가 바뀔 때마다 큐 전체 — 메모리에만 있으므로 이벤트 로그에 남기지 않는다 (ticket slcode-agent-plugin-command) */
  'session.queue': { id: string; items: QueueItem[] };
  /** 중단으로 거둔 대기 항목 — 줄바꿈으로 이은 글과 첨부. 화면이 입력창 앞에 넣는다 (core 의 입력 초안에도 붙어 있다) */
  'session.restored': { id: string; text: string; attachments: Attachment[] };
  /** 이 세션이 소유한 자식 목록·대기 승인이 바뀌었다 (ticket slcode-subagent-sessions) */
  'session.children': { id: string; children: ChildView[] };
  /** 이 세션의 background 작업 전부 (session.bgList 와 같은 꼴) — 작업이 생기거나 끝날 때 (ticket slcode-background-run-tool) */
  'session.bg': { id: string; tasks: BgTask[] };
  /** 터미널 창의 출력 또는 끝남 (session.termOpen) — 연 연결에만. exit 는 스스로 끝났을 때만(신호면 null), 화면이 끝낸 것엔 오지 않는다 */
  'session.term': { id: string; term: string; data: string } | { id: string; term: string; exit: number | null };
  /** flow 상태가 바뀔 때마다 지금 view (ticket slcode-flow-status-line, 사용자 결정 2026-11-28) — 화면은 붙을 때 session.flowStatus 로 한 번 받고 그 뒤는 이것으로만 그린다 */
  'session.flow': { id: string; view: FlowView | null };
  /** 소유권을 빼앗긴 연결에만 — 새 소유자의 pid (protocol 3) */
  'core.owner': { pid: number | null };
  /** 내려가는 core 가 연결을 끊기 직전에 모든 연결에 — 새 core 의 pid·version. 받은 쪽은 닫힘이 아니라 같은 소켓에 다시 붙기로 다룬다 (3단계). 화면은 serve 중계가 새 core 에 다시 붙은 뒤에 받는다 */
  'core.replaced': { pid: number; version: string };
  /** 설정 파일이 바뀌었다 (어느 serve 가 썼든, 손으로 고쳤든) — 각 serve 가 파일을 감시해 그 입구로 들어온 자기 화면 연결에만 보낸다 */
  'settings.changed': Settings;
};

export type EventName = keyof Broadcasts;

/** 봉투 — body 는 문자열 또는 JSON. kind 는 message·ask·reply. via 는 실제로 넘긴 쪽 (보내는 CLI 가 자동으로: from 과 다른 세션 id 또는 outside) */
/** background 작업 하나 (background.ts, ticket slcode-background-run-tool) — 디스크 기록 bg/<id>.json 에 출력 파일 경로(output)·크기(size)를 붙인 것.
 *  pid 는 감싸는 sh 의 pid 이자 프로세스 그룹 id. 끝나면 endedAt 과 code(exit code, 모르면 null)·signal(exit 파일 없이 시그널로 죽었을 때). stoppedBy 는 slcode 가 끈 까닭 */
export type BgTask = { id: string; command: string; description: string; cwd: string; pid: number; startedAt: number; endedAt?: number; code?: number | null; signal?: string | null; stoppedBy?: 'agent' | 'user' | 'close'; output: string; /** 출력 파일 크기(바이트) — 알려 줄 때의 값 */ size: number };

/** flow 의 스크립트 노드 한 번 (ticket slcode-flow-core) — code 는 시그널로 끝나면 null, tail 은 출력 끝 40줄, log 는 전체 출력 파일 */
/** 지금 flow 의 모양 — node 는 멈춘 노드(running 이면 도는 노드), next·tool 은 그 노드의 선 (ticket slcode-flow-core, 형식 잠정).
 *  run 은 state running 일 때 도는 스크립트, runs 는 이 flow 에서 끝난 스크립트 노드 — 화면의 flow 알약 목록 (ticket slcode-flow-status-line).
 *  teammate 는 팀원 노드를 맡은 지금 팀원 (ticket slcode-flow-team-node) — 띄우는 중이거나 띄우지 못했으면 없다.
 *  trail 은 메인의 start·select 뒤 지금까지 지나온 길 — 화면이 그 명령 아래 카드를 실시간으로 채운다. 메인에게 메시지로 보내면 비운다 (사용자 2026-11-29) */
export type FlowView = {
  flow: string; description: string; file: string; node: string; kind: 'agent' | 'team' | 'script' | 'end'; state: 'waiting' | 'running' | 'blocked' | 'ended' | 'stopped';
  /** next·tool 은 그 노드의 선 (ticket slcode-flow-next-tool) — args 는 선의 인자, optional 은 `이름?`, choices 는 고를 값 (flowDef.FlowArg, ticket slcode-orchestrate-role-switch 2026-12-03) */
  guide: string; notice?: string; next: FlowExitView[]; tool: FlowExitView[];
  /** 이 flow 아래에 쌓인 바깥 flow 들, 가까운 것부터 — 혼자면 빈 목록 (ticket slcode-flow-stack) */
  outer: { flow: string; node: string }[]; teammate?: { id: string; as?: string; startedAt: number };
  run?: { command: string; seq: number; startedAt: number; log: string }; runs: FlowRun[]; trail?: FlowTrail;
  /** 도는 tool — 끝난 순간의 방송에만 ok·limit 가 붙는다 */
  call?: FlowCall;
};
export type FlowExitView = { name: string; to: string; args: { name: string; optional: boolean; choices?: string[] }[]; guide?: string };
/** tool 호출 한 번 (ticket slcode-flow-next-tool) — from 은 부른 노드, steps 는 끝난 스크립트 단계. ok 는 끝났을 때 결과, limit 는 실행 수 한도(500)에 닿았다 */
export type FlowCall = { tool: string; from: string; args: Record<string, string>; steps: Extract<FlowTrailStep, { command: string }>[]; ok?: boolean; limit?: true };
/** 끝난 스크립트 노드 한 번 — code 는 시그널로 끝나면 null, log 는 전체 출력 파일 (ticket slcode-flow-status-line) */
/** cond 는 조건 노드의 실행 — 0 이 아닌 종료는 실패가 아니라 아니오 (flowDef, ticket slcode-orchestrate-role-switch) */
export type FlowRun = { seq: number; node: string; code: number | null; signal?: string | null; cond?: true; startedAt: number; endedAt: number; log: string };
/** 메인의 start·next 뒤 지나온 길 — exit 가 없으면 start 로 시작한 길. steps 는 스크립트 노드(ms 는 걸린 시간) 또는 팀원 판정(teammate 는 그 세션 id) */
export type FlowTrail = { from: string; exit?: string; args: Record<string, string>; steps: FlowTrailStep[] };
export type FlowTrailStep =
  | { node: string; command: string; code: number | null; signal?: string | null; cond?: true; log: string; ms: number }
  | { node: string; teammate: string; as?: string; exit: string; args: Record<string, string>; ms: number };
/** 쓸 수 있는 flow — 읽지 못하거나 틀린 파일이면 error */
/** plugin 은 그 flow 를 실은 에이전트 플러그인 (ticket slcode-flow-plugin) */
export type FlowEntry = { name: string; file: string; description: string; /** 세션 지시의 flow 목록에서 빠진다 (FLOW.yaml hidden) */ hidden?: true; error?: string; plugin?: string };

export type Mail = { id: string; from: string; to: string; ts: number; kind: string; body: unknown; /** 답장이 가리키는 원 메시지 id (kind=reply) */ re?: string; via?: string; /** 받는 세션이 idle 이 된 뒤에 넣는다 — 없으면 받는 즉시 (ticket slcode-team-agent) */ lazy?: boolean };

export type RequestFrame = { id: number | string; method: string; params?: unknown };
export type ResponseFrame = { id: number | string; result?: unknown; error?: { code?: string; message: string } };
export type EventFrame = { event: string; params: unknown };
export type Frame = RequestFrame | ResponseFrame | EventFrame;

export const ERR = {
  unauthorized: 'unauthorized',
  noSession: 'no_session',
  notLive: 'not_live',
  badRequest: 'bad_request',
  owned: 'owned',
  /** 내려가기로 정한 core 가 그 뒤 온 요청에 — 새 core 에 다시 보내면 된다 (3단계) */
  retiring: 'retiring',
  /** 리더가 입력을 쥔 팀원 (입력 제어, ticket slcode-team-agent) — 화면에서 끊기 전에는 리더만 지시한다 */
  locked: 'locked',
  /** 사용자가 끊은 팀원 — 리더의 지시를 거절한다 */
  unlocked: 'unlocked',
  /** 리더가 소유한 팀원 — 다른 연결이 소유권을 가져가지 못한다 (카드 핸드오프는 붙기만 한다) */
  parentOwned: 'parent_owned',
  /** 팀원을 만들지 못하는 세션 (설정의 "새 세션 팀원" 을 끄고 열었거나 noTeam 팀원) */
  teamDisabled: 'team_disabled',
  /** flow 가 지금 그 동작을 받지 않는다 (ticket slcode-flow-core) — 글에 칠 수 있는 명령이 있다. CLI 는 종료 코드 2 */
  flowRefused: 'flow_refused',
} as const;

export class CoreError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export function isRequest(f: Frame): f is RequestFrame { return 'method' in f && typeof (f as RequestFrame).method === 'string'; }
export function isEvent(f: Frame): f is EventFrame { return 'event' in f && typeof (f as EventFrame).event === 'string'; }
