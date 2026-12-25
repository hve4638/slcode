// 세션 탭 프롬프트 칸의 항목 (ticket slcode-session-config-session-tab 2차, 사용자 2026-11-30) — 항목 하나를 바꾸면 모델이 받는 글이 어떻게 바뀌는지 미리 본다.
// 받은 글(captureSystem)을 문단으로 나눠 켠 쪽과 끈 쪽을 견주고, 양쪽에 남은 문단은 줄로 다시 견준다. 원문도 견준 결과도 디스크에 남기지 않는다(사용자 2026-11-30, 해시 기록은 2026-12-06 없앴다).
// 두 쪽을 받은 때가 다르면 claude.ai 동기화 스킬처럼 설정과 상관없이 몇 분 사이에 바뀌는 글이 섞인다 (ticket unit-preview-skill-list-noise, 2026-12-06 실측: 90초 간격 캡처에서
// 동기화 스킬 한 줄이 들어왔다 빠졌다 했다). 실행 횟수를 늘리지 않으려고 기준 글은 받아 둔 것을 쓰고, 섞인 것은 줄로 보이게 둔다 (사용자 2026-12-11)
import type { SystemCapture } from './promptCapture.js';
import type { ClaudeLoadSpec } from './profiles.js';
import type { UnitPiece } from './protocol.js';
import { SLCODE_PROMPT } from './prompt.js';

/** env: 값이 '1' 이면 꺼진 Claude Code env (enable 이면 '1' 이 켬). spec: 프로필 Claude 로드 키. section: 절 제목 — SLCODE_PROMPT 의 절이거나 팀 지시(familyPrompt)의 절, 그 절 하나만 뺀다 (사용자 2026-12-01).
 *  tools: disallowedTools 로 막는 도구. setting: Claude Code 설정 키, off 값이면 꺼진다 (기능 무리, 사용자 2026-12-01) */
export type UnitDef = { env: string; enable?: true } | { spec: Exclude<keyof ClaudeLoadSpec, 'contextFiles' | 'extraFiles'> } | { section: string } | { tools: string[] } | { setting: string; off: boolean }
  /** slcode 의 실행 요소 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04) — mcp 는 slcode MCP 서버(끄면 싣지 않는다, Claude·ACP), pin 은 프롬프트 고정(끄면 하지 않는다, Claude 만, 프로필 전용) */
  | { slcode: 'mcp' | 'pin' }
  /** 줄 하나가 항목인 것 (키 'claude.<종류>:<이름>') — skill 은 스킬 목록에서 빼기, agent 는 서브에이전트 하나 막기, sys 는 고정한 프롬프트의 '# <이름>' 절 빼기 */
  | { skill: string } | { agent: string } | { sys: string }
  /** 값을 고르는 항목 — 켬·끔 대신 values 중 하나를 적는다. 값이 없으면 벤더에 맡긴다 */
  | { choice: readonly string[] }
  /** 글 항목 — 여러 줄 글. 빈 글은 값이 없는 것과 같다 (slcode.extraContextFiles, ticket custom-context-files) */
  | { text: true };
/** 지침 파일 삽입의 값 (contextFiles.ts, ticket profile-default-trim, 사용자 2026-12-12) */
export const CONTEXT_FILES = ['claude-first', 'agents-first', 'both', 'off'] as const;
export type ContextFiles = typeof CONTEXT_FILES[number];
/** 항목 값 — 켬·끔이거나 값을 고르는 항목의 값 */
export type UnitValue = boolean | string;
// env 는 조사서 prompt-units-survey.html 에서 글이 바뀐 것 (Claude Code 2.1.322 실측)
export const UNITS: Record<string, UnitDef> = {
  'claude.git': { env: 'CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS' },
  'claude.memory': { env: 'CLAUDE_CODE_DISABLE_AUTO_MEMORY' },
  'claude.background': { env: 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS' },
  'claude.workflow': { env: 'CLAUDE_CODE_DISABLE_WORKFLOWS' },
  'claude.attribution': { setting: 'attribution', off: false }, // 첫 메시지의 커밋 표기 안내 한 조각 (2.1.322 실측 −579자, 다른 글은 그대로)
  'claude.user': { spec: 'user' },
  'claude.project': { spec: 'project' },
  'claude.userMd': { spec: 'userMd' },
  // 프로젝트 CLAUDE.md 만 빼던 claude.projectMd 는 없앴다 — claude.contextFiles 의 off 와 같다 (사용자 2026-12-12, 0.x: 저장된 그 키는 모르는 키라 싣지 않는다)
  'claude.contextFiles': { choice: CONTEXT_FILES },
  'claude.builtinSkills': { spec: 'builtinSkills' },
  // 기능 — 글보다 기능을 켜고 끈다 (사용자 2026-12-01 "일단 다 추가"). 파일 스냅샷(DISABLE_FILE_CHECKPOINTING)은 slcode 가 늘 켜지 않으므로 뺀다
  'claude.agent': { tools: ['Agent'] },
  'claude.builtinAgents': { env: 'CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS' },
  'claude.web': { tools: ['WebFetch', 'WebSearch'] },
  'claude.schedule': { tools: ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'] },
  'claude.hooks': { setting: 'disableAllHooks', off: true },
  'claude.skillShell': { setting: 'disableSkillShellExecution', off: true },
  'claude.todo': { env: 'CLAUDE_CODE_ENABLE_TODO_TOOLS', enable: true },
  'claude.advisor': { env: 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL' },
  'claude.mcpTasks': { env: 'CLAUDE_CODE_DISABLE_MCP_TASKS' },
  'claude.thinking': { env: 'CLAUDE_CODE_DISABLE_THINKING' },
  'claude.ultrathink': { env: 'CLAUDE_CODE_DISABLE_ULTRATHINK' },
  'claude.attachments': { env: 'CLAUDE_CODE_DISABLE_ATTACHMENTS' },
  'claude.fileMentions': { env: 'CLAUDE_CODE_DISABLE_FILE_MENTIONS' },
  'claude.autoCompact': { setting: 'autoCompactEnabled', off: false },
  // 원격 기능 플래그(GrowthBook — 단계 공개·A/B 시험). 끄면 그 판에 든 기본값으로 돌아 같은 판이면 도구·프롬프트가 같다 (사용자 2026-12-10, 측정 2.1.322: 켜면 advisor·PushNotification 도구와 프롬프트 문단 셋이 더해진다)
  'claude.featureFlags': { env: 'CLAUDE_CODE_DISABLE_FEATURE_FLAGS' },
  'claude.apiSkill': { env: 'CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL' },
  'claude.ccSkill': { env: 'CLAUDE_CODE_DISABLE_CLAUDE_CODE_SKILL' },
  'claude.policySkills': { env: 'CLAUDE_CODE_DISABLE_POLICY_SKILLS' },
  'slcode.display': { section: 'slcode display' },
  'slcode.messaging': { section: 'slcode messaging' },
  'slcode.background': { section: 'slcode background commands' },
  'slcode.flow': { section: 'slcode flow' },
  'slcode.flows': { section: 'slcode flows' }, // 팀 지시(familyPrompt) 안의 flow 목록 절 (ticket slcode-builtin-orchestrate 가 넣음)
  'slcode.team': { section: 'slcode subagents and teammates' },
  'slcode.tools': { slcode: 'mcp' },
  'slcode.pin': { slcode: 'pin' },
  // 추가 지침 파일 — 한 줄에 경로 하나. 하네스와 상관없다(Claude·Codex) (ticket custom-context-files, 사용자 2026-12-12)
  'slcode.autoContextFiles': { spec: 'autoContextFiles' },
  'slcode.extraContextFiles': { text: true },
};

/** 키의 항목 — 표에 없으면 줄 하나가 항목인 것: 'claude.tool:<도구>'(그 도구 하나를 막는다, 도구 탭 줄의 스위치, 사용자 2026-12-01), 'claude.skill:<스킬>'·
 *  'claude.agent:<서브에이전트>'·'claude.sys:<절 제목>'. 설명만 빼는 'claude.skillDesc:' 는 없앴다 — 슬래시 명령용 스킬은 모델이 받는 목록에 없어 바뀌는 것이 없다(사용자 2026-12-10). 저장된 그 키는 모르는 키라 싣지 않는다 */
export function unitDef(key: string): UnitDef | null {
  if (Object.hasOwn(UNITS, key)) return UNITS[key];
  const m = /^claude\.(tool|skill|agent|sys):(.+)$/.exec(key);
  if (!m || (m[1] !== 'sys' && !/^[\w:.-]+$/.test(m[2]))) return null;
  const n = m[2];
  return m[1] === 'tool' ? { tools: [n] } : m[1] === 'skill' ? { skill: n } : m[1] === 'agent' ? { agent: n } : { sys: n };
}
export const isUnitKey = (key: string): boolean => unitDef(key) !== null;
/** 항목 값 하나 — 켬·끔 항목은 on|off|true|false(또는 boolean), 값을 고르는 항목은 그 값 중 하나. 틀리면 던진다 */
export function unitValue(key: string, raw: unknown): UnitValue {
  const u = unitDef(key);
  if (!u) throw new Error(`unknown item: ${key}`);
  if ('choice' in u) {
    if (typeof raw !== 'string' || !u.choice.includes(raw)) throw new Error(`${key} takes ${u.choice.join('|')}`);
    return raw;
  }
  if ('text' in u) {
    if (typeof raw !== 'string') throw new Error(`${key} takes text`);
    return raw;
  }
  if (typeof raw === 'boolean') return raw;
  if (raw === 'on' || raw === 'true') return true;
  if (raw === 'off' || raw === 'false') return false;
  throw new Error(`${key} takes on|off`);
}

/** 항목 값을 실행 옵션으로 (사용자 2026-12-02) — 키가 이 하네스의 것(claude.* 는 Claude 만, slcode.* 는 모두)인 것만. 값이 없는 키는 건드리지 않는다(벤더·slcode 기본).
 *  env 는 덮을 값(null 은 지운다), disallow 는 막을 도구, settings 는 Claude Code 설정 키(skillOverrides·permissions.deny 포함), sections 는 뺄 slcode 절 제목, sys 는 고정한 글에서 뺄 절 제목 */
export type UnitOptions = { env: Record<string, string | null>; disallow: string[]; settings: Record<string, unknown>; sections: string[]; sys: string[]; /** slcode MCP 서버를 싣는가 */ tools: boolean; /** 프롬프트를 고정하는가 */ pin: boolean };
export function unitOptions(units: Record<string, UnitValue>, claude: boolean): UnitOptions {
  const o: UnitOptions = { env: {}, disallow: [], settings: {}, sections: [], sys: [], tools: true, pin: true };
  const skills: Record<string, string> = {}, deny: string[] = [];
  for (const [k, on] of Object.entries(units)) {
    const u = unitDef(k);
    // 값을 고르는 항목(claude.contextFiles)은 로드 설정이라 profiles.loadSpec 이 읽는다. 켬·끔이 아닌 값도 여기서는 건너뛴다
    if (!u || 'choice' in u || 'text' in u || typeof on !== 'boolean' || (!claude && !('section' in u) && !('slcode' in u))) continue;
    if ('section' in u) { if (!on) o.sections.push(u.section); }
    else if ('slcode' in u) o[u.slcode === 'mcp' ? 'tools' : 'pin'] = on;
    else if ('env' in u) o.env[u.env] = on === !!u.enable ? '1' : null;
    else if ('tools' in u) { if (!on) o.disallow.push(...u.tools); }
    else if ('setting' in u) o.settings[u.setting] = on ? !u.off : u.off;
    else if ('skill' in u) { if (!on) skills[u.skill] = 'off'; }
    else if ('agent' in u) { if (!on) deny.push(`Agent(${u.agent})`); }
    else if ('sys' in u) { if (!on) o.sys.push(u.sys); }
  }
  if (Object.keys(skills).length) o.settings.skillOverrides = skills;
  if (deny.length) o.settings.permissions = { deny };
  return o;
}

/** text 에서 '# <제목>' 절들을 뺀다 (코드 울타리 안의 # 줄은 제목이 아니다 — 웹 origin.js splitHeads 와 같은 규칙) */
export function dropSections(text: string, titles: readonly string[]): string {
  if (!titles.length || !text) return text;
  const out: string[] = [];
  let fence = false, skip = false;
  for (const l of text.split('\n')) {
    if (/^```/.test(l)) fence = !fence;
    else if (!fence && /^# \S/.test(l)) skip = titles.includes(l.slice(2).trim());
    if (!skip) out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** '# <title>' 절 하나 — text 를 주지 않으면 SLCODE_PROMPT 에서 */
export function slcodeSection(title: string, text = SLCODE_PROMPT): string {
  return text.split(/\n(?=# )/).find((s) => s.startsWith(`# ${title}\n`))?.trim() ?? '';
}

const paras = (where: string, text: string): UnitPiece[] => text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean).map((t) => ({ where, text: t }));
/** 받은 글을 문단으로 — where 는 system, tool:<이름>(설명 문단과 인자 설명), context(첫 메시지에 붙은 글).
 *  system 의 과금 표지 블록은 뺀다: cch·cc_prompt_id 가 요청마다 달라 늘 바뀐 것으로 보였다 (ticket unit-preview-volatile-header) */
export function pieces(cap: SystemCapture): UnitPiece[] {
  return [
    ...cap.system.filter((t) => !t.startsWith('x-anthropic-billing-header:')).flatMap((t) => paras('system', t)),
    ...cap.tools.flatMap((t) => [...paras(`tool:${t.name}`, t.description), ...t.params.map(([k, d]) => ({ where: `tool:${t.name}`, text: `${k}: ${d}` }))]),
    ...cap.context.flatMap((t) => paras('context', t)),
  ];
}

const keyOf = (p: UnitPiece) => `${p.where}\0${p.text}`;
/** a 에만 있는 것 (같은 글이 여러 번이면 수만큼 짝을 지운다) — 순서대로 */
function only(a: UnitPiece[], b: UnitPiece[]): UnitPiece[] {
  const left = new Map<string, number>();
  for (const p of b) left.set(keyOf(p), (left.get(keyOf(p)) ?? 0) + 1);
  return a.filter((p) => { const n = left.get(keyOf(p)) ?? 0; if (n) left.set(keyOf(p), n - 1); return !n; });
}
/** 같은 곳의 이어진 문단을 한 조각으로 — 보일 때 */
export function join(ps: UnitPiece[]): UnitPiece[] {
  const out: UnitPiece[] = [];
  for (const p of ps) { const last = out.at(-1); if (last?.where === p.where) last.text += `\n\n${p.text}`; else out.push({ ...p }); }
  return out;
}
/** Claude Code 첫 메시지의 git 상태(gitStatus) 중 받을 때마다 바뀔 수 있는 문단 — 현재 브랜치·Status·Recent commits. 프롬프트를 고정한 세션에서 slcode 가 system 끝에 붙이는 것(pinnedPrompt.gitStatusText)도 같은 꼴 */
const gitSnapshot = (p: UnitPiece) => /^(Current branch: .*|Status:(\n[\s\S]*)?|Recent commits:(\n[\s\S]*)?)$/.test(p.text);
/** 켰을 때만·껐을 때만 들어가는 글 — 문단으로 견주고, 같은 곳에 양쪽 다 남은 문단은 줄로 다시 견줘 다른 줄만 남긴다.
 *  빈 줄 없는 긴 문단(스킬 목록 약 2만 자)은 한 줄만 달라도 통째로 바뀐 것으로 보였다 (ticket unit-preview-skill-list-noise) */
export function effect(on: UnitPiece[], off: UnitPiece[]): { on: UnitPiece[]; off: UnitPiece[] } {
  // 양쪽에 다 git 상태가 있으면 그 안의 때마다 바뀌는 문단은 견주지 않는다 — 기준 글을 받아 둔 뒤 커밋이 생기면 그 줄이 항목의 영향으로 보였다 (사용자 2026-12-11).
  // 한쪽에만 있으면(git 상태를 빼는 claude.git) 그대로 견준다
  if (on.some(gitSnapshot) && off.some(gitSnapshot)) { on = on.filter((p) => !gitSnapshot(p)); off = off.filter((p) => !gitSnapshot(p)); }
  const a = only(on, off), b = only(off, on);
  const both = new Set(a.filter((p) => b.some((q) => q.where === p.where)).map((p) => p.where));
  const lines = (ps: UnitPiece[]) => ps.map((p) => (both.has(p.where) ? p.text.split('\n').map((text) => ({ where: p.where, text })) : []));
  const narrow = (x: UnitPiece[], y: UnitPiece[]) => {
    const lx = lines(x), keep = new Set(only(lx.flat(), lines(y).flat()));
    return x.flatMap((p, i) => {
      if (!both.has(p.where)) return [p];
      const text = lx[i].filter((l) => keep.has(l)).map((l) => l.text).join('\n');
      return text ? [{ where: p.where, text }] : [];
    });
  };
  return { on: narrow(a, b), off: narrow(b, a) };
}
