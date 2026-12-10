// 세션 탭 프롬프트 칸의 항목 (ticket slcode-session-config-session-tab 2차, 사용자 2026-11-30) — 항목 하나를 바꾸면 모델이 받는 글이 어떻게 바뀌는지 미리 본다.
// 받은 글(captureSystem)을 문단으로 나눠 켠 쪽과 끈 쪽을 견준다. 원문은 디스크에 남기지 않는다(사용자 2026-11-30) — unit-effects.json 에는 문단 해시만.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { SystemCapture } from './promptCapture.js';
import type { ClaudeLoadSpec } from './profiles.js';
import type { UnitPiece } from './protocol.js';
import { SLCODE_PROMPT } from './prompt.js';

/** env: 값이 '1' 이면 꺼진 Claude Code env (enable 이면 '1' 이 켬). spec: 프로필 Claude 로드 키. section: 절 제목 — SLCODE_PROMPT 의 절이거나 팀 지시(familyPrompt)의 절, 그 절 하나만 뺀다 (사용자 2026-12-01).
 *  tools: disallowedTools 로 막는 도구. setting: Claude Code 설정 키, off 값이면 꺼진다 (기능 무리, 사용자 2026-12-01) */
export type UnitDef = { env: string; enable?: true } | { spec: keyof ClaudeLoadSpec } | { section: string } | { tools: string[] } | { setting: string; off: boolean }
  /** slcode 의 실행 요소 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04) — mcp 는 slcode MCP 서버(끄면 싣지 않는다, Claude·ACP), pin 은 프롬프트 고정(끄면 하지 않는다, Claude 만, 프로필 전용) */
  | { slcode: 'mcp' | 'pin' }
  /** 줄 하나가 항목인 것 (키 'claude.<종류>:<이름>') — skill 은 스킬 목록에서 빼기, agent 는 서브에이전트 하나 막기, sys 는 고정한 프롬프트의 '# <이름>' 절 빼기 */
  | { skill: string } | { agent: string } | { sys: string };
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
  'claude.projectMd': { spec: 'projectMd' },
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

/** 항목 값을 실행 옵션으로 (사용자 2026-12-02) — 키가 이 하네스의 것(claude.* 는 Claude 만, slcode.* 는 모두)인 것만. 값이 없는 키는 건드리지 않는다(벤더·slcode 기본).
 *  env 는 덮을 값(null 은 지운다), disallow 는 막을 도구, settings 는 Claude Code 설정 키(skillOverrides·permissions.deny 포함), sections 는 뺄 slcode 절 제목, sys 는 고정한 글에서 뺄 절 제목 */
export type UnitOptions = { env: Record<string, string | null>; disallow: string[]; settings: Record<string, unknown>; sections: string[]; sys: string[]; /** slcode MCP 서버를 싣는가 */ tools: boolean; /** 프롬프트를 고정하는가 */ pin: boolean };
export function unitOptions(units: Record<string, boolean>, claude: boolean): UnitOptions {
  const o: UnitOptions = { env: {}, disallow: [], settings: {}, sections: [], sys: [], tools: true, pin: true };
  const skills: Record<string, string> = {}, deny: string[] = [];
  for (const [k, on] of Object.entries(units)) {
    const u = unitDef(k);
    if (!u || (!claude && !('section' in u) && !('slcode' in u))) continue;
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
 *  system 의 과금 표지 블록은 뺀다: cch·cc_prompt_id 가 요청마다 달라 늘 바뀐 것으로 보이고, 지문도 늘 달라 해시 기록이 맞지 않았다 (ticket unit-preview-volatile-header) */
export function pieces(cap: SystemCapture): UnitPiece[] {
  return [
    ...cap.system.filter((t) => !t.startsWith('x-anthropic-billing-header:')).flatMap((t) => paras('system', t)),
    ...cap.tools.flatMap((t) => [...paras(`tool:${t.name}`, t.description), ...t.params.map(([k, d]) => ({ where: `tool:${t.name}`, text: `${k}: ${d}` }))]),
    ...cap.context.flatMap((t) => paras('context', t)),
  ];
}

const keyOf = (p: UnitPiece) => `${p.where}\0${p.text}`;
const hash = (p: UnitPiece) => crypto.createHash('sha256').update(keyOf(p)).digest('hex').slice(0, 16);
/** a 에만 있는 문단 (같은 글이 여러 번이면 수만큼 짝을 지운다) — 순서대로 */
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
/** 켰을 때만·껐을 때만 들어가는 문단 */
export function effect(on: UnitPiece[], off: UnitPiece[]): { on: UnitPiece[]; off: UnitPiece[] } {
  return { on: only(on, off), off: only(off, on) };
}

type Hashes = Record<string, { base: string; on: string[]; off: string[] }>;
const read = (file: string): Hashes => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
/** 글 전체의 지문 — 문단이 하나라도 다르면 달라진다 */
const digest = (ps: UnitPiece[]) => crypto.createHash('sha256').update(ps.map(hash).join('')).digest('hex').slice(0, 16);

/** 해시 기록으로 지금 글(base)에서 영향을 찾는다 — 항목이 켜져 있고, 기록할 때의 글이 지금 글과 똑같고, 껐을 때만 들어가는 글이 없었을 때만. 아니면 null.
 *  꺼져 있으면 켠 쪽 글이 그 사이 바뀌었는지(CLAUDE.md 를 새로 만든 것 등) 지금 글로는 알 수 없어 다시 받는다 — 빈 기록이 "바뀌지 않음" 으로 남던 것을 막는다 */
export function cachedEffect(file: string, unit: string, now: boolean, base: UnitPiece[]): { on: UnitPiece[]; off: UnitPiece[] } | null {
  const h = read(file)[unit];
  if (!now || !h || h.base !== digest(base) || h.off.length) return null;
  const left = new Map<string, number>();
  for (const x of h.on) left.set(x, (left.get(x) ?? 0) + 1);
  return { on: base.filter((p) => { const n = left.get(hash(p)) ?? 0; if (n) left.set(hash(p), n - 1); return !!n; }), off: [] };
}

/** 지금 글(base)의 지문과, 이 항목의 켰을 때만·껐을 때만 문단(effect 의 것) 해시를 남긴다 — 원문 없이 */
export function saveEffect(file: string, unit: string, base: UnitPiece[], on: UnitPiece[], off: UnitPiece[]): void {
  const all = read(file);
  all[unit] = { base: digest(base), on: on.map(hash), off: off.map(hash) };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all));
  fs.renameSync(tmp, file);
}
