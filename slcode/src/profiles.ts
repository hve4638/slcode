// 세션 시작 프로필 (ticket slcode-session-profile, 사용자 결정 2026-10-28 — ws docs/ticket/slcode-session-profile/TICKET.md).
// 새 세션을 띄울 때 고른다(`slcode new --profile <이름>`, 생략하면 default). 세션 meta 에는 이름만 남기고, 띄울 때마다(resume 포함) 그 프로필의 지금 값을 읽는다.
// 프로필은 두 가지를 정한다: 실을 slcode 에이전트 플러그인과 그 설정 값(기본 설정 < 프로필 < 세션), Claude 가 사용자·프로젝트 설정을 읽을지.
// 기본 제공 default·bare 의 값은 코드에 있다 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04) — 고친 값만 config.json 에 남긴다(아래 builtinEdits). 2026-11-18 의 minimal 은 없앴다 — 그 이름의 세션은
// 없는 프로필처럼 default 로 뜨고 알린다(0.x 구판 호환 없음). 사용자 프로필은 config.json 의 profiles 에 둔다.
// Codex 는 실을 플러그인과 그 값만 따르고 Claude 쪽 로드 설정(claude.*)에 해당하는 것은 없다 — 사용자 설정을 막을 옵션이 없고, pi 계열로 가기 전의
// 중간 단계라 우회책을 두지 않는다 (사용자 2026-10-28).
// 이름 바꾸기 (ticket slcode-profile-manager, 사용자 2026-11-18) — 옛 이름은 config.json 최상위 profileRenames 로 새 이름에 이어 준다. 세션 meta 는 고치지 않는다:
// 떠 있는 세션은 meta 를 메모리에서 다시 써서 바깥에서 고친 값이 덮인다. 읽는 길(getProfile·sessionProfile)만 옛 이름을 풀고 고치는 길은 지금 이름만 받는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAssignment } from 'slcode-plugin/agentFormat';
import { agentPaths, builtinPlugins, locked, pluginManifest, readConfig, writeConfig, type AgentConfig, type PluginLayer } from 'slcode-plugin/agentPlugins';
import { BUILTIN_DIR } from './client.js';
import { deletePrompt, latestVersion, movePrompt, promptNames } from './promptLibrary.js';
import { extraFiles, instructionBody, instructionFiles, slcodeFiles, type InstructionFile, type ExtraLoad } from './contextFiles.js';
import { isUnitKey, unitValue, type ContextFiles, type UnitValue } from './units.js';
import type { Vendor } from './protocol.js';

/** Claude 가 읽을 것 — 끄면 그 출처의 CLAUDE.md·skill·플러그인·MCP·훅·권한이 함께 빠진다 (SDK settingSources). userMd 는 사용자 CLAUDE.md —
 *  사용자 설정을 읽으면 그것만 따로 끄고, 읽지 않으면 slcode 가 싣는다. contextFiles 는 프로젝트 지침 파일을 slcode 가 실을 규칙(contextFiles.ts), null 은 Claude Code 에 맡긴다 */
export type ClaudeLoadSpec = { user: boolean; project: boolean; userMd: boolean; builtinSkills: boolean; autoContextFiles: boolean; contextFiles: ContextFiles | null;
  /** 추가 지침 파일(slcode.extraContextFiles, contextFiles.extraFiles) — 적은 것이 있을 때만 */
  extraFiles?: string };
/** 세션 구성 항목의 켜고 끔 (units.ts, ticket slcode-session-config-session-tab 2차) — 키는 하네스 이름으로 시작한다: claude.* 는 Claude Code 세션에만, slcode.* 는 모든 하네스에.
 *  없는 키는 켜짐(벤더 기본). 프로필과 세션 meta 가 같은 키를 쓰고 세션이 프로필을 덮는다 (사용자 2026-12-02) */
export type Units = Record<string, UnitValue>;
/** plugins 는 플러그인별 싣기(on)와 part·옵션 값(on 이 없으면 rest 를 따른다), rest 는 plugins 에서 on 을 정하지 않은 플러그인(나중에 설치한 것 포함)을 실을지 —
 *  세션에 싣는 쪽(slcode-plugin agentPlugins.PluginLayer)이 이 꼴을 받는다.
 *  prompt 는 고른 system prompt 의 이름 (promptLibrary.ts, ticket slcode-prompt-library) — 없으면 프로필 기본값(default는 짧은 지시, 나머지는 벤더 기본).
 *  0.6.x 의 claude.{user,…,prompt} 는 읽지 않는다 — units 의 claude.user 등과 prompt 로 옮겼다(0.x 구판 호환 없음, 사용자 2026-12-02) */
export type Profile = PluginLayer & { prompt?: string; units?: Units; child?: ChildPolicy };
export const DEFAULT_PROFILE = 'default';
// 기본 제공 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04, 조사 ws docs/report/slcode-profile-builtin-revamp/profile-units.html).
// default 는 slcode 가 추천하는 세팅 — 플러그인·slcode 요소를 전부 싣고, Claude 사용자·프로젝트 설정은 읽지 않는다(필요하면 claude.user·claude.project 를 켜 통째로 — 하나씩 싣는 우회로는 두지 않는다, 사용자 2026-12-11). Claude Code 도구 중 slcode 와 겹치는 것(Agent·Workflow ↔ Subagent·teammate·flow, ListAgents·SendMessage ↔ slcode mail)과
// slcode 안에서 부작용이 있는 것(EnterWorktree·ExitWorktree — Claude 작업 폴더만 바뀌고 slcode 세션 폴더는 그대로)을 뺀다. 원격 기능 플래그도 끈다(claude.featureFlags — A/B 시험으로 같은 판의 도구·프롬프트가 세션마다 바뀌지 않게, 사용자 2026-12-10).
// 설정을 읽지 않아 빠진 프로젝트 지침 파일은 slcode 가 Claude Code 와 같은 규칙으로 싣는다. 사용자 지침은 사용자 설정을 따라 싣지 않는다(claude.userMd 를 켜면 싣는다). slcode 화면·기능과 맞지 않는 도구·내장 스킬과
// 커밋 표기 안내도 뺀다 (ticket profile-default-trim, 사용자 2026-12-12, 표 ws docs/report/profile-default-trim/trim-table.html)
// bare 는 slcode 요소를 최대한 뺀다 — 에이전트 플러그인(내장 포함)·slcode 절·slcode 도구·프롬프트 고정 없음. Claude 쪽은 값을 넘기지 않아 ~/.claude·프로젝트 설정을 따른다:
// 늘 끄는 auto memory 도 claude.memory 켬으로 끄기 env 를 지워 설정에 맡긴다(설정이 없으면 Claude 기본, 켬)
const DEFAULT_TRIM: Units = {
  'claude.contextFiles': 'claude-first', 'claude.attribution': false,
  // 내장 스킬의 자동 안내만 숨긴다. 플러그인 스킬과 직접 입력한 슬래시 명령은 남긴다.
  'claude.builtinSkills': false,
  // 편집은 셸로 한다. 동적 루프만 끄고 고정 시각·주기 예약은 남긴다 (ticket default-profile-overhaul).
  ...Object.fromEntries(['Edit', 'Write', 'NotebookEdit', 'ScheduleWakeup'].map((t) => [`claude.tool:${t}`, false])),
  // plan 모드는 slcode 권한 모드에 없고, ReportFindings 는 화면이 그리지 않으며, DesignSync·RemoteTrigger 는 claude.ai 계정 기능
  ...Object.fromEntries(['EnterPlanMode', 'ExitPlanMode', 'ReportFindings', 'DesignSync', 'RemoteTrigger'].map((t) => [`claude.tool:${t}`, false])),
  // default 가 읽지 않는 설정·CLAUDE.md·스킬 폴더를 고치거나, Claude Code 터미널·claude.ai 전용이거나, 꺼 둔 Agent·EnterWorktree 로 도는 스킬
  ...Object.fromEntries(['update-config', 'fewer-permission-prompts', 'init', 'run-skill-generator', 'keybindings-help', 'plugin-authoring', 'doctor', 'design', 'design-sync', 'batch'].map((s) => [`claude.skill:${s}`, false])),
};
export const BUILTIN_PROFILES: Record<string, Profile> = {
  default: { plugins: {}, rest: true, units: { 'claude.user': false, 'claude.project': false, 'claude.agent': false, 'claude.workflow': false, 'claude.tool:ListAgents': false, 'claude.tool:SendMessage': false, 'claude.tool:EnterWorktree': false, 'claude.tool:ExitWorktree': false, 'claude.featureFlags': false,
    ...DEFAULT_TRIM } },
  bare: { plugins: {}, rest: false, units: { 'claude.memory': true, 'slcode.display': false, 'slcode.messaging': false, 'slcode.background': false, 'slcode.flow': false, 'slcode.flows': false, 'slcode.team': false, 'slcode.tools': false, 'slcode.pin': false, 'slcode.autoContextFiles': false } },
};
/** Claude 로드 설정의 항목 키 */
const LOAD_KEYS = new Set(['claude.user', 'claude.project', 'claude.userMd', 'claude.builtinSkills', 'claude.contextFiles']);
/** 항목 값에서 Claude 로드 설정을 — 없는 켬·끔 키는 켜짐, 사용자 CLAUDE.md 는 없으면 사용자 설정을 따른다(사용자 설정을 끈 프로필에 사용자 지침이 새로 실리지 않게),
 *  contextFiles 는 없거나 모르는 값이면 null */
export function loadSpec(u: Units = {}): ClaudeLoadSpec {
  const on = (k: string) => (typeof u[k] === 'boolean' ? u[k] as boolean : true);
  let contextFiles: ContextFiles | null = null;
  try { if (u['claude.contextFiles'] !== undefined) contextFiles = unitValue('claude.contextFiles', u['claude.contextFiles']) as ContextFiles; } catch { /* 모르는 값은 없는 것처럼 */ }
  const user = on('claude.user'), extra = u['slcode.extraContextFiles'];
  return { user, autoContextFiles: on('slcode.autoContextFiles'), project: on('claude.project'), userMd: typeof u['claude.userMd'] === 'boolean' ? u['claude.userMd'] as boolean : user, builtinSkills: on('claude.builtinSkills'), contextFiles, ...(typeof extra === 'string' && extra.trim() ? { extraFiles: extra } : {}) };
}
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** profile set 의 항목 키 — <키>=on|off(값을 고르는 항목은 그 값). 마디는 kebab 으로도 받는다(claude.user-md = claude.userMd) */
const unitKeyOf = (key: string): string | null => { const k = key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()); return isUnitKey(k) ? k : null; };
/** profile set 의 system prompt 키 — system-prompt=<프롬프트 이름>, --unset system-prompt 는 프로필 기본값으로 */
const PROMPT_KEY = 'system-prompt';

const clone = (p: Profile): Profile => JSON.parse(JSON.stringify(p));
/** slcode-plugin 의 AgentConfig 는 profileRenames 를 모른다 — readConfig·writeConfig 가 모르는 항목을 그대로 두어 여기서만 읽고 쓴다 */
type Config = AgentConfig & { profileRenames?: Record<string, string> };
const stateOf = (ap: ReturnType<typeof agentPaths>) => path.dirname(ap.dir);
const readProfiles = (stateDir?: string): Config => readConfig(agentPaths(stateDir)) as Config;

// 기본 제공 프로필 고치기 (ticket builtin-profile-edit, 사용자 2026-12-13) — 사용자 프로필과 같은 자리 profiles.<이름> 에 기본 제공 값과 달라진 값만 같은 꼴로 남기고
// 읽을 때 기본 제공 값 위에 얹는다. 고치지 않은 항목은 새 판의 기본 제공 값을 따라간다. 같은 자리라 프롬프트·애드온·이름 바꾸기가 프로필 값을 고치는 길이 그대로 닿는다.
// 되돌리기(unset·resetProfile)는 그 값을 지운다 — 처음 상태는 늘 코드의 기본 제공 값이다
const layerOf = (c: Config, name: string): Profile => clone((c.profiles?.[name] as Profile | undefined) ?? { plugins: {} } as Profile);
/** 기본 제공 값 위에 고친 값을 — units·plugins 의 on·part·옵션은 키마다, rest·prompt·child 는 통째로 */
function overlay(base: Profile, l: Partial<Profile>): Profile {
  const p = clone(base);
  for (const [n, v] of Object.entries(l.plugins ?? {})) {
    const b = (p.plugins[n] ??= {});
    if (v.on !== undefined) b.on = v.on;
    if (v.parts) b.parts = { ...b.parts, ...v.parts };
    if (v.options) b.options = { ...b.options, ...v.options };
  }
  if (l.rest !== undefined) p.rest = l.rest;
  if (l.prompt !== undefined) p.prompt = l.prompt;
  if (l.units) p.units = { ...p.units, ...l.units };
  if (l.child) p.child = JSON.parse(JSON.stringify(l.child));
  return p;
}
/** 고친 값 층에서 기본 제공 값과 같은 것을 걷는다 (l 을 바꾼다). 다 걷히면 null */
function prune(l: Profile, base: Profile): Profile | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const [n, v] of Object.entries(l.plugins ?? {})) {
    const b = base.plugins[n] ?? {};
    if (v.on !== undefined && v.on === b.on) delete v.on;
    for (const kind of ['parts', 'options'] as const) {
      const vals = v[kind] as Record<string, unknown> | undefined;
      if (!vals) continue;
      for (const k of Object.keys(vals)) if (same(vals[k], (b[kind] as Record<string, unknown> | undefined)?.[k])) delete vals[k];
      if (!Object.keys(vals).length) delete v[kind];
    }
    if (!Object.keys(v).length) delete l.plugins[n];
  }
  if (l.rest === base.rest) delete (l as Partial<Profile>).rest;
  if (l.prompt === base.prompt) delete l.prompt;
  if (l.units) { for (const k of Object.keys(l.units)) if (l.units[k] === base.units?.[k]) delete l.units[k]; if (!Object.keys(l.units).length) delete l.units; }
  if (l.child && same(l.child, base.child)) delete l.child;
  if (!Object.keys(l.plugins ?? {}).length) delete (l as Partial<Profile>).plugins;
  return Object.keys(l).length ? l : null;
}
/** 고친 값 층을 쓴다 — 기본 제공 값과 같은 것은 걷고, 다 걷히면 항목째 지운다. 사용자 프로필은 그대로 */
function putProfile(c: Config, name: string, p: Profile) {
  const base = BUILTIN_PROFILES[name];
  const kept = base ? prune(p, base) : p;
  if (kept) c.profiles = { ...c.profiles, [name]: kept };
  else if (c.profiles) delete c.profiles[name];
}
/** 고친 값의 키 — profile set 의 키 꼴 */
function editKeys(l: Partial<Profile> | undefined): string[] {
  if (!l) return [];
  return [
    ...(l.rest !== undefined ? ['other-plugins'] : []), ...(l.prompt !== undefined ? [PROMPT_KEY] : []),
    ...Object.entries(l.plugins ?? {}).flatMap(([n, v]) => [...(v.on !== undefined ? [n] : []), ...Object.keys({ ...v.parts, ...v.options }).map((k) => `${n}.${k}`)]),
    ...Object.keys(l.units ?? {}), ...(l.child ? ['child'] : []),
  ];
}
/** 기본 제공 프로필에서 고친 값의 키 목록 — 사용자 프로필이면 빈 목록 */
export function builtinEdits(name: string, stateDir?: string): string[] {
  return BUILTIN_PROFILES[name] ? editKeys(readProfiles(stateDir).profiles?.[name] as Partial<Profile> | undefined) : [];
}
/** 기본 제공 프로필의 고친 값을 모두 지운다 — 지운 키를 돌려준다 */
export async function resetProfile(name: string, stateDir?: string): Promise<{ name: string; cleared: string[] }> {
  if (!BUILTIN_PROFILES[name]) throw new Error(`${name} is not a built-in profile (only ${Object.keys(BUILTIN_PROFILES).join(', ')} can be reset)`);
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    const cleared = editKeys(c.profiles?.[name] as Partial<Profile> | undefined);
    if (cleared.length || c.profiles?.[name]) { delete c.profiles![name]; writeConfig(ap, c); }
    return { name, cleared };
  });
}
/** 이름으로 지금 값 — 기본 제공이면 고친 값을 얹는다 */
function profileIn(c: Config, name: string): Profile | null {
  const own = c.profiles?.[name] as Profile | undefined, base = BUILTIN_PROFILES[name];
  return base ? overlay(base, own ?? {}) : own ? clone(own) : null;
}

/** 옛 이름이면 이어 준 지금 이름, 아니면 그대로 */
function resolveName(name: string, c: Config): string {
  return BUILTIN_PROFILES[name] || c.profiles?.[name] ? name : c.profileRenames?.[name] ?? name;
}
/** 이름으로 — 옛 이름이면 이어 준 프로필, 없으면 null */
export function getProfile(name: string, stateDir?: string): Profile | null {
  const c = readProfiles(stateDir);
  return profileIn(c, resolveName(name, c));
}
/** 세션을 띄울 때 — meta 의 이름(없으면 default)으로. 옛 이름이면 지금 이름, 지운 프로필이면 default 와 사유 */
export function sessionProfile(name: string | undefined, stateDir?: string): { name: string; profile: Profile; missing: string | null } {
  const n = resolveName(name ?? DEFAULT_PROFILE, readProfiles(stateDir));
  const p = getProfile(n, stateDir);
  return p ? { name: n, profile: p, missing: null } : { name: DEFAULT_PROFILE, profile: getProfile(DEFAULT_PROFILE)!, missing: name ?? DEFAULT_PROFILE };
}

// 하위 세션(팀원)의 프로필 (ticket profile-child-default, 사용자 2026-12-12) — 프로필마다 child 에 둔다. 리더가 쓰는 프로필의 정책이 그 리더가 띄우는 하위 세션의 프로필을 정한다.
// 없으면 리더의 프로필을 물려받는다(모델·effort·권한 모드처럼). 기본 제공 default·bare 는 정책이 없고, 고치면 고친 값으로 남는다(builtinEdits).
// mode 는 화면의 드롭다운 하나: leader(기본) | profile(모두 한 프로필) | rules(조건별 규칙). 모드를 바꿔도 다른 모드의 값은 남긴다 — 정책을 잠깐 끄고 돌아와도 그대로.
// 조건별 규칙은 방화벽처럼 위에서부터 보아 처음 맞는 규칙의 프로필, 맞는 것이 없으면 fallback. 조건 없는 규칙은 무엇에나 맞는다(시험용으로 맨 위에 둔다), off 인 규칙은 건너뛴다.
// 프로필 이름이 없는 자리(profile·규칙의 profile·fallback)는 리더를 따른다. team new --profile·에이전트 정의의 profile 은 이 정책보다 앞선다(core spawnChild)
export type ChildRelation = 'subagent' | 'teammate' | 'detached';
export const CHILD_RELATIONS: readonly ChildRelation[] = ['subagent', 'teammate', 'detached'];
/** model 은 하위 세션이 실제로 쓸 모델 이름에 이 글이 들어 있으면(대소문자 무시) 맞는다 — 'haiku' 가 별칭과 전체 id 에 다 맞게 */
export type ChildRule = { relation?: ChildRelation; vendor?: Vendor; model?: string; profile?: string; off?: boolean };
export type ChildPolicy = { mode: 'leader' | 'profile' | 'rules'; profile?: string; rules?: ChildRule[]; fallback?: string };
/** 하위 세션 하나 — 관계는 화면의 배지와 같은 규칙: link 가 없으면 detached, 입력 제어가 있으면 subagent, 아니면 teammate. model 은 벤더 기본이면 없다 */
export type ChildSpec = { relation: ChildRelation; vendor: Vendor; model?: string };
const VENDORS: readonly Vendor[] = ['claude', 'codex', 'antigravity'];

/** 프로필 name 의 하위 세션 정책을 통째로 바꾼다 — 꼴이 틀리거나 없는 프로필 이름이면 던진다(아무것도 바꾸지 않는다). leader 모드에 남길 값이 없으면 항목을 지운다 */
export async function setChildPolicy(name: string, v: unknown, stateDir?: string): Promise<{ name: string; profile: Profile }> {
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    if (!profileIn(c, name)) throw new Error(`no profile ${name} (slcode profile add ${name})`);
    const policy = childPolicyOf(v, (n) => !!BUILTIN_PROFILES[n] || !!c.profiles?.[n]);
    const { child: _old, ...rest } = layerOf(c, name);
    putProfile(c, name, policy.mode === 'leader' && !policy.profile && !policy.rules?.length && !policy.fallback ? rest : { ...rest, child: policy });
    writeConfig(ap, c);
    return { name, profile: profileIn(c, name)! };
  });
}
function childPolicyOf(v: unknown, exists: (name: string) => boolean): ChildPolicy {
  const o = (x: unknown, what: string): Record<string, unknown> => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(`${what} must be an object`); return x as Record<string, unknown>; };
  const name = (x: unknown, what: string): string | undefined => {
    if (x === undefined || x === null || x === '') return undefined;
    if (typeof x !== 'string' || !exists(x)) throw new Error(`${what}: no profile ${String(x)} (slcode profile list)`);
    return x;
  };
  const p = o(v, 'child');
  if (p.mode !== 'leader' && p.mode !== 'profile' && p.mode !== 'rules') throw new Error('child.mode must be leader|profile|rules');
  if (p.rules !== undefined && !Array.isArray(p.rules)) throw new Error('child.rules must be an array');
  const rules = ((p.rules ?? []) as unknown[]).map((x, i): ChildRule => {
    const at = `rule ${i + 1}`;
    // 빈 값('')·null 은 정하지 않은 것 — 화면이 고르기를 비우면 ''
    const r = Object.fromEntries(Object.entries(o(x, at)).filter(([, v]) => v !== '' && v !== null));
    if (r.relation !== undefined && !CHILD_RELATIONS.includes(r.relation as ChildRelation)) throw new Error(`${at}: relation must be ${CHILD_RELATIONS.join('|')}`);
    if (r.vendor !== undefined && !VENDORS.includes(r.vendor as Vendor)) throw new Error(`${at}: vendor must be ${VENDORS.join('|')}`);
    if (r.model !== undefined && (typeof r.model !== 'string' || !r.model.trim())) throw new Error(`${at}: model must be a non-empty string`);
    if (r.off !== undefined && typeof r.off !== 'boolean') throw new Error(`${at}: off must be true|false`);
    const profile = name(r.profile, at);
    return { ...(r.relation ? { relation: r.relation as ChildRelation } : {}), ...(r.vendor ? { vendor: r.vendor as Vendor } : {}), ...(r.model ? { model: (r.model as string).trim() } : {}),
      ...(profile ? { profile } : {}), ...(r.off ? { off: true } : {}) };
  });
  const profile = name(p.profile, 'child.profile'), fallback = name(p.fallback, 'child.fallback');
  return { mode: p.mode, ...(profile ? { profile } : {}), ...(rules.length ? { rules } : {}), ...(fallback ? { fallback } : {}) };
}
/** 리더 프로필의 정책이 고른 프로필 이름 — 정책이 없거나 이름이 없는 자리에 닿으면 리더의 것 */
export function childProfile(policy: ChildPolicy | undefined, leader: string, child: ChildSpec): string {
  if (!policy) return leader;
  if (policy.mode === 'profile') return policy.profile ?? leader;
  if (policy.mode !== 'rules') return leader;
  const model = child.model?.toLowerCase();
  const hit = policy.rules?.find((r) => !r.off && (!r.relation || r.relation === child.relation) && (!r.vendor || r.vendor === child.vendor)
    && (!r.model || (!!model && model.includes(r.model.toLowerCase()))));
  return (hit ? hit.profile : policy.fallback) ?? leader;
}


function editable(name: string) {
  if (BUILTIN_PROFILES[name]) throw new Error(`${name} is a built-in profile and cannot be changed`);
  if (!NAME.test(name)) throw new Error(`profile name must match ${NAME}`);
}

/** 사용자 프로필을 만든다 — from(기본 default)의 값을 복사해 시작하고 assignments(setProfile 과 같은 꼴)를 얹는다. 이미 있거나 값이 하나라도 틀리면 아무것도 만들지 않는다 */
export async function addProfile(name: string, from = DEFAULT_PROFILE, stateDir?: string, assignments: string[] = []): Promise<{ name: string; from: string }> {
  editable(name);
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    if (c.profiles?.[name]) throw new Error(`profile ${name} already exists`);
    const base = profileIn(c, from);
    if (!base) throw new Error(`no profile ${from} (slcode profile list)`);
    c.profiles = { ...c.profiles, [name]: assign(base, assignments, c, ap) };
    dropRenames(c, (old) => old === name); // 옛 이름으로 새 프로필을 만들면 그때부터 그 이름은 새 프로필이다
    writeConfig(ap, c);
    return { name, from };
  });
}

/** 사용자 프로필을 지운다. 없으면 removed false. 그 프로필로 띄운 세션은 다음 기동부터 default 로 뜬다 */
export async function removeProfile(name: string, stateDir?: string): Promise<{ name: string; removed: boolean }> {
  editable(name);
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    if (!c.profiles?.[name]) return { name, removed: false };
    delete c.profiles[name];
    dropRenames(c, (_old, to) => to === name);
    writeConfig(ap, c);
    return { name, removed: true };
  });
}

/** `<플러그인>=on|off`, `<플러그인>.<part>=on|off`, `<플러그인>.<옵션>=<값>`, `other-plugins=on|off`, `claude.<키>=on|off`. unset 은 그보다 먼저 `<플러그인>`·`<플러그인>.<part|옵션>` 의 값을
 *  지워 따름으로 되돌린다 (화면의 되돌리기, 사용자 2026-11-18). 기본 제공 프로필은 고친 값 층에 얹고, unset 은 기본 제공 값으로 되돌린다. 하나라도 틀리면 아무것도 바꾸지 않는다 */
export async function setProfile(name: string, assignments: string[], stateDir?: string, unset: string[] = []): Promise<{ name: string; profile: Profile }> {
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    if (!profileIn(c, name)) throw new Error(`no profile ${name} (slcode profile add ${name})`);
    putProfile(c, name, assign(unassign(layerOf(c, name), unset, c, ap), assignments, c, ap));
    writeConfig(ap, c);
    return { name, profile: profileIn(c, name)! };
  });
}
/** 사용자 프로필의 이름을 바꾼다 — 옛 이름은 profileRenames 로 새 이름에 이어 준다. 옛 이름으로 이어 주던 기록도 새 이름으로 고친다 */
export async function renameProfile(from: string, to: string, stateDir?: string): Promise<{ from: string; to: string }> {
  editable(from); editable(to);
  if (from === to) throw new Error(`profile ${from} already has that name`);
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    if (!c.profiles?.[from]) throw new Error(`no profile ${from} (slcode profile list)`);
    if (c.profiles[to]) throw new Error(`profile ${to} already exists`);
    const { [from]: p, ...others } = c.profiles;
    c.profiles = { ...others, [to]: p };
    const renames = Object.fromEntries(Object.entries(c.profileRenames ?? {}).filter(([old]) => old !== to).map(([old, cur]) => [old, cur === from ? to : cur]));
    c.profileRenames = { ...renames, [from]: to };
    // 프로필들의 하위 세션 정책도 새 이름으로 — 화면의 고르기가 지금 이름을 보이게
    const re = (n?: string) => (n === from ? to : n);
    for (const q of Object.values(c.profiles) as Profile[]) {
      const ch = q.child;
      if (ch) q.child = JSON.parse(JSON.stringify({ ...ch, profile: re(ch.profile), fallback: re(ch.fallback), rules: ch.rules?.map((r) => ({ ...r, profile: re(r.profile) })) }));
    }
    writeConfig(ap, c);
    return { from, to };
  });
}
/** 기록 중 drop 이 참인 것을 지운다. 비면 항목째 뺀다 */
function dropRenames(c: Config, drop: (old: string, to: string) => boolean) {
  if (!c.profileRenames) return;
  for (const [old, to] of Object.entries(c.profileRenames)) if (drop(old, to)) delete c.profileRenames[old];
  if (!Object.keys(c.profileRenames).length) delete c.profileRenames;
}
/** 프롬프트를 지운다 — 고른 프로필이 있으면 던진다. 옛 판도 함께 지워져, 그 판으로 돌던 세션은 다음 기동에 벤더 기본으로 뜬다 */
export async function removePrompt(name: string, stateDir?: string): Promise<{ name: string; removed: boolean }> {
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const users = Object.entries((readConfig(ap) as Config).profiles ?? {}).filter(([, p]) => (p as Profile).prompt === name).map(([n]) => n);
    if (users.length) throw new Error(`prompt ${name} is used by profile ${users.join(', ')}`);
    return { name, removed: deletePrompt(stateOf(ap), name) };
  });
}
/** 프롬프트 이름을 바꾸고 고른 프로필도 새 이름으로 고친다. 세션 meta 는 고치지 않는다 — 옛 이름으로 돌던 세션은 다음 기동에 벤더 기본으로 뜨고 알린다 */
export async function renamePrompt(from: string, to: string, stateDir?: string): Promise<{ from: string; to: string }> {
  const ap = agentPaths(stateDir);
  return locked(ap, () => {
    const c = readConfig(ap) as Config;
    movePrompt(stateOf(ap), from, to);
    let changed = false;
    for (const p of Object.values(c.profiles ?? {})) if ((p as Profile).prompt === from) { (p as Profile).prompt = to; changed = true; }
    if (changed) writeConfig(ap, c);
    return { from, to };
  });
}
/** unset 키의 값을 p 에서 지운다 (p 를 바꾼다) — `<플러그인>` 은 on, `<플러그인>.<part|옵션>` 은 그 값. 빈 칸은 걷는다. 틀린 키는 던진다 */
function unassign(p: Profile, unset: string[], c: AgentConfig, ap: ReturnType<typeof agentPaths>): Profile {
  for (const key of unset) {
    if (key === PROMPT_KEY) { delete p.prompt; continue; }
    if (key === 'other-plugins') throw new Error(`${key} always has a value: set it with ${key}=on|off`);
    const u = unitKeyOf(key);
    if (u) { if (p.units) { delete p.units[u]; if (!Object.keys(p.units).length) delete p.units; } continue; }
    const dot = key.indexOf('.');
    const plugin = dot < 0 ? key : key.slice(0, dot);
    const v = p.plugins[plugin];
    if (dot < 0) {
      if (!v && !known(c, plugin)) throw new Error(`no agent plugin ${plugin} (slcode plugin list)`);
      if (v) delete v.on;
    } else {
      // 프로필에 남은 값은 플러그인을 지웠거나 manifest 에서 빠졌어도 지울 수 있다 — 그 밖의 키만 manifest 로 본다
      const k = key.slice(dot + 1);
      let kind: 'parts' | 'options' | null = v?.parts && k in v.parts ? 'parts' : v?.options && k in v.options ? 'options' : null;
      if (!kind) {
        if (!known(c, plugin)) throw new Error(`no agent plugin ${plugin} (slcode plugin list)`);
        const m = pluginManifest(ap, c, plugin, BUILTIN_DIR);
        kind = k in m.parts ? 'parts' : k in m.options ? 'options' : null;
      }
      if (!kind) throw new Error(`${plugin} has no part or option named ${k}`);
      const vals = v?.[kind] as Record<string, unknown> | undefined;
      if (vals) { delete vals[k]; if (!Object.keys(vals).length) delete v![kind]; }
    }
    if (v && !Object.keys(v).length) delete p.plugins[plugin];
  }
  return p;
}
/** 설치했거나 slcode 에 든(내장, ticket slcode-builtin-orchestrate) 플러그인 이름 — 프로필이 켜고 끌 수 있는 것 */
const known = (c: AgentConfig, name: string) => !!c.plugins[name] || builtinPlugins(BUILTIN_DIR).some((b) => b.name === name);
/** assignments 를 p 에 얹는다 (p 를 바꾼다). 틀린 값은 던진다 */
function assign(p: Profile, assignments: string[], c: AgentConfig, ap: ReturnType<typeof agentPaths>): Profile {
  const onOff = (key: string, raw: string) => { if (raw !== 'on' && raw !== 'off') throw new Error(`${key} takes on|off`); return raw === 'on'; };
  for (const a of assignments) {
    const i = a.indexOf('=');
    if (i <= 0) throw new Error(`expected <key>=<value>: ${a}`);
    const key = a.slice(0, i), raw = a.slice(i + 1);
    if (key === 'other-plugins') { p.rest = onOff(key, raw); continue; }
    if (key === PROMPT_KEY) {
      if (latestVersion(stateOf(ap), raw) === null) throw new Error(`no system prompt ${raw}${promptNames(stateOf(ap)).length ? ` (${promptNames(stateOf(ap)).join(', ')})` : ''}`);
      p.prompt = raw; continue;
    }
    const u = unitKeyOf(key);
    if (u) { (p.units ??= {})[u] = unitValue(u, raw); continue; }
    const dot = key.indexOf('.');
    const plugin = dot < 0 ? key : key.slice(0, dot);
    if (c.addons?.[plugin]) throw new Error(`${plugin} is an addon of ${c.addons[plugin].base} and loads with it: use ${c.addons[plugin].base}.<part>=on|off`);
    if (!known(c, plugin)) throw new Error(`no agent plugin ${plugin} (slcode plugin list; item keys like claude.user, claude.git, claude.tool:<tool>, slcode.display; ${PROMPT_KEY})`);
    const v = (p.plugins[plugin] ??= {});
    if (dot < 0) { v.on = onOff(key, raw); continue; }
    const r = parseAssignment(pluginManifest(ap, c, plugin, BUILTIN_DIR), `${key.slice(dot + 1)}=${raw}`);
    ((v[r.kind] ??= {}) as Record<string, unknown>)[r.key] = r.value;
  }
  return p;
}

/** 화면(시작 화면·채팅창의 프로필 고르기)에 보이는 한 줄 */
export function profileSummary(p: Profile): string {
  const named = Object.entries(p.plugins);
  const on = named.filter(([, v]) => v.on === true).map(([n]) => n), off = named.filter(([, v]) => v.on === false).map(([n]) => n);
  const which = p.rest ? (off.length ? `플러그인 전부 (${off.join(', ')} 빼고)` : '플러그인 전부') : on.length ? `플러그인 ${on.join(', ')}` : '플러그인 없음';
  const c = loadSpec(p.units);
  const src = (k: string, set: boolean, md: boolean) => (set ? (md ? k : `${k} (CLAUDE.md 끔)`) : null);
  const claude = [src('사용자 설정', c.user, c.userMd), src('프로젝트 설정', c.project, true)].filter(Boolean);
  const offNames = [...new Set(Object.entries(p.units ?? {}).filter(([k, v]) => !LOAD_KEYS.has(k) && v === false && isUnitKey(k)).map(([k]) => unitLabel(k)))];
  const offLine = offNames.length ? `끈 항목 ${offNames.slice(0, 3).join(', ')}${offNames.length > 3 ? ` 외 ${offNames.length - 3}` : ''}` : null;
  const files = c.contextFiles ? `지침 파일 ${CONTEXT_LABELS[c.contextFiles]}` : null;
  const ch = p.child, child = ch?.mode === 'profile' ? `하위 세션 ${ch.profile ?? '리더 프로필'}` : ch?.mode === 'rules' ? '하위 세션 조건별 규칙' : null; // ticket profile-child-default
  return [which, claude.length ? `Claude ${claude.join(' · ')}` : 'Claude 설정 끔', files, c.builtinSkills ? null : '내장 skill 숨김', offLine, p.prompt ? `system prompt ${p.prompt}` : null, child].filter(Boolean).join(' · ');
}
// 요약 줄의 끈 항목 이름 (ticket profile-start-friction, 사용자 2026-12-06) — 개수만으로는 무엇을 껐는지 몰라 창을 열어야 했다. 도구는 도구 이름, slcode 절은 하나로 묶는다
const UNIT_LABELS: Record<string, string> = {
  'claude.agent': 'Agent', 'claude.workflow': 'Workflow', 'claude.web': 'WebFetch·WebSearch', 'claude.schedule': '예약 도구', 'claude.memory': 'auto memory', 'claude.featureFlags': '원격 기능 플래그',
  'slcode.display': 'slcode 지시문', 'slcode.messaging': 'slcode 지시문', 'slcode.background': 'slcode 지시문', 'slcode.flow': 'slcode 지시문', 'slcode.flows': 'slcode 지시문', 'slcode.team': 'slcode 지시문',
  'slcode.autoContextFiles': '.slcode 지침', 'slcode.tools': 'slcode 도구', 'slcode.pin': '프롬프트 고정',
};
const CONTEXT_LABELS: Record<ContextFiles, string> = { 'claude-first': 'CLAUDE.md 우선', 'agents-first': 'AGENTS.md 우선', both: 'CLAUDE.md·AGENTS.md 둘 다', off: '끔' };
const unitLabel = (k: string): string => UNIT_LABELS[k] ?? (k.startsWith('claude.tool:') ? k.slice(12) : k.replace(/^claude\./, ''));

/** 기본 제공 행의 edited 는 고친 값의 키(builtinEdits), base 는 기본 제공 값 — 화면의 줄마다 되돌리기와 'N개 고침' */
export type ProfileRow = { name: string; builtin: boolean; profile: Profile; edited?: string[]; base?: Profile };
/** 기본 제공 먼저, 그 뒤 만든 순서 */
export function listProfiles(stateDir?: string): ProfileRow[] {
  const c = readProfiles(stateDir);
  return [
    ...Object.entries(BUILTIN_PROFILES).map(([name, base]) => ({ name, builtin: true, profile: profileIn(c, name)!, edited: editKeys(c.profiles?.[name] as Partial<Profile> | undefined), base: clone(base) })),
    ...Object.entries((c.profiles ?? {}) as Record<string, Profile>).filter(([name]) => !BUILTIN_PROFILES[name]).map(([name, profile]) => ({ name, builtin: false, profile })),
  ];
}

/** Claude SDK 에 넘길 로드 설정 — settingSources·claudeMdExcludes(플래그 settings)·skills 허용 목록(null 이면 거르지 않는다)·벤더 env */
export type ClaudeLoad = { settingSources: ('user' | 'project' | 'local')[]; claudeMdExcludes: string[]; skills: string[] | null; env: Record<string, string>; pluginsOff: string[];
  /** slcode 가 실을 지침 파일의 글(contextFiles.instructionText) — 세션이 세션 폴더의 CLAUDE.md 로 써 Claude Code 가 직접 읽게 한다(contextFiles.instructionDir). 없으면 빈 글 */
  instructions: string;
  files: InstructionFile[];
  /** 추가 지침 파일 — instructions 에 이미 든 것. 세션 구성 창이 줄마다 결과를 보인다 */
  extra: ExtraLoad };

const subdirs = (d: string) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

/** 프로필의 Claude 쪽을 SDK 옵션으로. plugins 는 실은 slcode 플러그인(이름·폴더) — 내장 skill 을 숨길 때 허용 목록에 그 skill 을 넣는다.
 *  SDK 0.3.282 실측(2026-10-28): settingSources 에서 user 를 빼면 ~/.claude 의 CLAUDE.md·skill·~/.claude.json MCP 가, project 를 빼면 프로젝트
 *  CLAUDE.md·.claude/skills·.mcp.json 이 빠지고 inline 플러그인은 남는다. claudeMdExcludes 는 CLAUDE.md 만 뺀다. skills 허용 목록은 그 밖의 skill 을
 *  모델 요청에서 뺀다 — 이름은 디렉터리 이름, 플러그인 것은 <플러그인>:<skill>. 사용자가 ~/.claude 에 설치한 Claude 플러그인의 skill 은 미리 알 수 없어
 *  내장 skill 을 숨기면 함께 빠진다. claude.ai 계정의 MCP 커넥터(Gmail·Drive 등)는 settingSources 와 상관없이 실려(실측) 사용자 설정을 끌 때
 *  ENABLE_CLAUDEAI_MCP_SERVERS=false 로 함께 끈다 */
export function claudeLoad(c: ClaudeLoadSpec, cwd: string, env: NodeJS.ProcessEnv, plugins: { name: string; path: string }[], pluginsOff: string[] = []): ClaudeLoad {
  const config = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.claude'));
  const settingSources: ClaudeLoad['settingSources'] = [...(c.user ? ['user' as const] : []), ...(c.project ? ['project' as const, 'local' as const] : [])];
  const claudeMdExcludes: string[] = [];
  if (c.user && !c.userMd) claudeMdExcludes.push(path.join(config, 'CLAUDE.md'), path.join(config, 'rules/**'));
  if (c.project && c.contextFiles) {
    // 프로젝트 지침 파일은 slcode 가 싣거나(off 면 싣지 않는다) — Claude Code 가 읽지 않게 cwd 아래 전부와 cwd 에서 / 까지의 조상을 뺀다. AGENTS.md 도 이 값으로 빠진다(2.1.322 실측).
    // 조상의 .claude 가 사용자 설정 폴더면 그 안은 사용자 것이라 남긴다. .claude/rules 는 slcode 가 싣지 않으므로 빼지 않는다(Claude Code 가 그대로 싣는다)
    claudeMdExcludes.push(...['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'].map((n) => path.join(cwd, `**/${n}`)));
    for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
      claudeMdExcludes.push(path.join(d, 'CLAUDE.md'), path.join(d, 'CLAUDE.local.md'), path.join(d, 'AGENTS.md'));
      if (path.join(d, '.claude') !== config) claudeMdExcludes.push(path.join(d, '.claude/CLAUDE.md'), path.join(d, '.claude/AGENTS.md'));
      if (path.dirname(d) === d) break;
    }
  }
  const skills = c.builtinSkills ? null : [
    ...plugins.flatMap((p) => subdirs(path.join(p.path, 'skills')).map((s) => `${p.name}:${s}`)),
    ...(c.user ? subdirs(path.join(config, 'skills')) : []),
    ...(c.project ? subdirs(path.join(cwd, '.claude/skills')) : []),
  ];
  // 사용자 지침은 사용자 설정을 읽지 않을 때만 slcode 가 싣는다 — 읽으면 Claude Code 가 읽는다
  const files = instructionFiles(c.contextFiles, cwd, config, !c.user && c.userMd);
  // 추가 지침 파일은 그 뒤에 — slcode 가 실은 것과 Claude Code 가 스스로 읽는 것(사용자 설정의 CLAUDE.md, slcode 가 맡지 않은 프로젝트 지침 파일)은 뺀다 (ticket custom-context-files)
  const ccReads = [...(c.user && c.userMd ? [path.join(config, 'CLAUDE.md')] : []), ...(c.project && !c.contextFiles ? instructionFiles('both', cwd, config, false).map((f) => f.path) : [])];
  const home = env.HOME || os.homedir();
  if (c.autoContextFiles && c.contextFiles !== 'off') files.push(...slcodeFiles(cwd, home, [...files.map((f) => f.path), ...ccReads]));
  const extra = extraFiles(c.extraFiles ?? '', cwd, home, [...files.map((f) => f.path), ...ccReads]);
  files.push(...extra.files);
  const instructions = instructionBody(files);
  return { settingSources, claudeMdExcludes, skills, env: c.user ? {} : { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, pluginsOff, instructions, files, extra };
}
