// flow 정의 형식 (ticket slcode-flow-core, 사용자 결정 2026-11-28) — FLOW.yaml 의 칸 이름·짧은 꼴·검사 규칙은 이 모듈에만 둔다.
// 형식은 ticket slcode-flow-plugin 에서 확정했다(사용자 2026-11-29). 사람이 읽는 원본은 docs/flow.md — 바꿀 때는 이 모듈·flow.flowText 의 안내 꼴·docs/flow.md 를 같이 고친다.
// 찾는 곳은 폴더에서 위로 올라가며 .slcode/flows/<이름>/FLOW.yaml, 그다음 상태 폴더의 flows/, 그다음 세션에 실린 에이전트 플러그인의 flows/ — 같은 이름은 가까운 것이 이긴다 (teamAgents 와 같은 규칙).
// 플러그인 flow 에 앞머리를 붙이지 않는다 (사용자 결정 2026-11-29) — repo 가 같은 이름으로 플러그인 절차를 바꿔 쓰고, 가려진 것은 경로로 시작한다
// 등록하지 않은 파일은 경로로 시작한다 (ticket slcode-flow-stack, 사용자 결정 2026-11-29 — 에이전트가 즉석에서 짠 flow).
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import type { FlowEntry } from './protocol.js';

export const FLOW_FILE = 'FLOW.yaml';
export const DEFAULT_MAX_VISITS = 10;

/** 선의 인자 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-03) — optional 은 `이름?`, choices 는 `{이름: [값, ...]}` (값은 글로 바꿔 둔다) */
export type FlowArg = { name: string; optional: boolean; choices?: string[] };
export type FlowExit = { name: string; to: string; args: FlowArg[]; guide?: string };
/** flow 변수의 타입 — 처음 값은 string "" · number 0 */
export type FlowVarType = 'string' | 'number';
export type FlowNode =
  | { kind: 'agent'; guide: string; maxVisits: number; exits: FlowExit[] }
  /** 팀원 노드 (ticket slcode-flow-team-node) — as 는 팀원 정의(.slcode/agents/<as>.md), model 은 team new -m 처럼 */
  | { kind: 'team'; guide: string; maxVisits: number; exits: FlowExit[]; as?: string; model?: string }
  /** sync 는 동기 노드 — 메인 바로 뒤에 이어지면 select 가 기다린다 (flow.ts, ticket slcode-builtin-orchestrate 사용자 결정 2026-12-01) */
  /** cond 는 조건 노드 — `on: { yes, no }` 로 적고 종료 코드 0 이 예, 그 밖이 아니오. 아니오는 실패가 아니다 (ticket slcode-orchestrate-role-switch 사용자 2026-12-03). ok·fail 에 예·아니오 쪽을 둔다 */
  | { kind: 'script'; run: string; maxVisits: number; sync: boolean; cond: boolean; ok: string; fail: string }
  | { kind: 'end'; maxVisits: number };
/** hidden 은 세션 지시의 flow 목록에서 뺀다 — 팀원으로 띄울 때 쓰는 flow (prompt.familyPrompt, ticket slcode-builtin-orchestrate 사용자 결정 2026-12-01) */
/** vars 는 flow 변수 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — 값은 돌고 있는 flow 의 상태에 산다 (flow.ts) */
export type FlowDef = { description: string; hidden: boolean; vars: Record<string, FlowVarType>; start: string; nodes: Record<string, FlowNode> };
/** 세션에 실린 에이전트 플러그인 — dir 은 그 플러그인 폴더(세션 링크). part 의 flows/ 를 빌드가 그대로 복사한다 (ticket slcode-flow-plugin) */
export type FlowPlugin = { name: string; dir: string };

const FLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NODE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** env ARG_<이름>·VAR_<이름> 이 셸에서 읽히게 — flow 변수 이름도 같은 규칙 */
const ARG_NAME = /^[a-z][a-z0-9_]{0,63}$/;
/** 팀원 정의 이름 — teamAgents 와 같다 */
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseFlow(text: string, file: string): FlowDef {
  const bad = (why: string): never => { throw new Error(`${file}: ${why}`); };
  let doc: unknown;
  try { doc = parse(text); } catch (e) { bad(`not valid YAML: ${(e as Error).message.split('\n')[0]}`); }
  if (!isObj(doc)) bad('the file must be a mapping with start and nodes');
  const top = doc as Obj;
  const only = (o: Obj, keys: string[], where: string) => { for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${where}: unknown field '${k}' (${keys.join(', ')})`); };
  only(top, ['description', 'hidden', 'vars', 'start', 'max-visits', 'nodes'], 'top level');
  if (top.hidden !== undefined && top.hidden !== true) bad('top level: hidden must be true (leave it out to list the flow for the agent)');
  const visits = (v: unknown, where: string): number | undefined => {
    if (v === undefined) return undefined;
    if (!Number.isInteger(v) || (v as number) < 1) bad(`${where}: max-visits must be a positive integer`);
    return v as number;
  };
  const flowMax = visits(top['max-visits'], 'top level') ?? DEFAULT_MAX_VISITS;
  const vars: Record<string, FlowVarType> = {};
  if (top.vars !== undefined) {
    if (!isObj(top.vars)) bad('top level: vars must map variable names to string or number');
    for (const [k, t] of Object.entries(top.vars as Obj)) {
      if (!ARG_NAME.test(k)) bad(`vars: '${k}' is not a variable name ([a-z][a-z0-9_])`);
      if (t !== 'string' && t !== 'number') bad(`vars: ${k} must be string or number`);
      vars[k] = t as FlowVarType;
    }
  }
  /** 인자 하나 — `name` · `name?` · `{ name: [값, ...] }` · `{ name?: [값, ...] }` */
  const exitArg = (a: unknown, where: string): FlowArg => {
    let key: unknown = a, choices: string[] | undefined;
    if (isObj(a)) {
      const ks = Object.keys(a);
      if (ks.length !== 1) bad(`${where}: an argument with values is { name: [value, ...] } with one name`);
      key = ks[0];
      const vs = a[ks[0]];
      if (!Array.isArray(vs) || !vs.length || vs.some((v) => (typeof v !== 'string' || !v.trim()) && typeof v !== 'number')) bad(`${where}: ${ks[0]} must list one or more values (text or numbers)`);
      choices = (vs as (string | number)[]).map((v) => String(v).trim());
      if (new Set(choices).size !== choices.length) bad(`${where}: ${ks[0]} lists a value twice`);
    }
    if (typeof key !== 'string') bad(`${where}: args must be a list (name, name?, or { name: [value, ...] })`);
    const optional = (key as string).endsWith('?'), name = optional ? (key as string).slice(0, -1) : key as string;
    if (!ARG_NAME.test(name)) bad(`${where}: '${name}' is not an argument name ([a-z][a-z0-9_], ? at the end if it may be left out)`);
    return { name, optional, ...(choices ? { choices } : {}) };
  };
  const str = (v: unknown, where: string): string => { if (typeof v !== 'string' || !v.trim()) bad(`${where} must be text`); return (v as string).trim(); };
  const nodeName = (v: unknown, where: string): string => { const n = str(v, where); if (!NODE_NAME.test(n)) bad(`${where}: '${n}' is not a node name ([a-z0-9-])`); return n; };
  if (!isObj(top.nodes) || !Object.keys(top.nodes).length) bad('nodes must be a mapping of node names');
  const start = nodeName(top.start, 'start');
  const nodes: Record<string, FlowNode> = {};
  for (const [name, raw] of Object.entries(top.nodes as Obj)) {
    const at = `node ${name}`;
    if (!NODE_NAME.test(name)) bad(`${at}: not a node name ([a-z0-9-])`);
    if (!isObj(raw)) bad(`${at}: must be a mapping`);
    const n = raw as Obj;
    const kinds = (['agent', 'run', 'end'] as const).filter((k) => n[k] !== undefined);
    if (kinds.length !== 1) bad(`${at}: needs exactly one of agent, run, end`);
    const maxVisits = visits(n['max-visits'], at) ?? flowMax;
    if (kinds[0] === 'agent') {
      if (n.agent !== 'main' && n.agent !== 'team') bad(`${at}: agent must be main or team`);
      const team = n.agent === 'team';
      only(n, ['agent', 'guide', 'max-visits', 'exits', ...(team ? ['as', 'model'] : [])], at);
      if (n.as !== undefined && (typeof n.as !== 'string' || !AGENT_NAME.test(n.as))) bad(`${at}: as must be a teammate definition name (.slcode/agents/<name>.md)`);
      if (!isObj(n.exits) || !Object.keys(n.exits).length) bad(`${at}: exits must map exit names to nodes`);
      const exits: FlowExit[] = [];
      for (const [ex, e] of Object.entries(n.exits as Obj)) {
        const where = `${at} exit ${ex}`;
        if (!NODE_NAME.test(ex)) bad(`${where}: not an exit name ([a-z0-9-])`);
        if (typeof e === 'string') { exits.push({ name: ex, to: nodeName(e, where), args: [] }); continue; }
        if (!isObj(e)) bad(`${where}: must be a node name or { to, args, guide }`);
        only(e as Obj, ['to', 'args', 'guide'], where);
        const { to, args = [], guide } = e as Obj;
        if (!Array.isArray(args)) bad(`${where}: args must be a list (name, name?, or { name: [value, ...] })`);
        const list = (args as unknown[]).map((a) => exitArg(a, where));
        if (new Set(list.map((a) => a.name)).size !== list.length) bad(`${where}: an argument is listed twice`);
        exits.push({ name: ex, to: nodeName(to, `${where} to`), args: list, ...(guide !== undefined ? { guide: str(guide, `${where} guide`) } : {}) });
      }
      const guide = n.guide === undefined ? '' : str(n.guide, `${at} guide`);
      nodes[name] = team
        ? { kind: 'team', guide, maxVisits, exits, ...(n.as !== undefined ? { as: n.as as string } : {}), ...(n.model !== undefined ? { model: str(n.model, `${at} model`) } : {}) }
        : { kind: 'agent', guide, maxVisits, exits };
    } else if (kinds[0] === 'run') {
      only(n, ['run', 'max-visits', 'sync', 'on'], at);
      if (n.sync !== undefined && n.sync !== true) bad(`${at}: sync must be true (leave it out for a node that runs in the background)`);
      if (!isObj(n.on)) bad(`${at}: on must be { ok: <node>, fail: <node> }, or { yes: <node>, no: <node> } for a condition`);
      const on = n.on as Obj, cond = on.yes !== undefined || on.no !== undefined;
      only(on, cond ? ['yes', 'no'] : ['ok', 'fail'], `${at} on`);
      const [y, f] = cond ? ['yes', 'no'] : ['ok', 'fail'];
      nodes[name] = { kind: 'script', run: str(n.run, `${at} run`), maxVisits, sync: n.sync === true, cond, ok: nodeName(on[y], `${at} on.${y}`), fail: nodeName(on[f], `${at} on.${f}`) };
    } else {
      only(n, ['end'], at); // 닿으면 끝나므로 상한이 뜻이 없다 (사용자 결정 2026-11-29)
      if (n.end !== true) bad(`${at}: end must be true`);
      nodes[name] = { kind: 'end', maxVisits };
    }
  }
  const has = (to: string, where: string) => { if (!Object.hasOwn(nodes, to)) bad(`${where} points to a missing node '${to}'`); };
  has(start, 'start');
  for (const [name, n] of Object.entries(nodes)) {
    if (n.kind === 'agent' || n.kind === 'team') for (const e of n.exits) has(e.to, `node ${name} exit ${e.name}`);
    if (n.kind === 'script') { has(n.ok, `node ${name} on.${n.cond ? 'yes' : 'ok'}`); has(n.fail, `node ${name} on.${n.cond ? 'no' : 'fail'}`); }
  }
  // 스크립트 노드끼리 도는 고리(에이전트·팀원 노드를 거치지 않는다) — next 한 번에 노드 한 번이라는 규칙을 정의 단계에서 지킨다 (재시도로 쓰기가 두 번 일어나지 않게)
  const state = new Map<string, 'open' | 'done'>();
  const walk = (name: string, trail: string[]) => {
    const n = nodes[name];
    if (n.kind !== 'script') return;
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'open') bad(`script nodes loop without an agent node: ${[...trail.slice(trail.indexOf(name)), name].join(' → ')}`);
    state.set(name, 'open');
    for (const to of new Set([n.ok, n.fail])) walk(to, [...trail, name]);
    state.set(name, 'done');
  };
  for (const name of Object.keys(nodes)) walk(name, []);
  return { description: typeof top.description === 'string' ? top.description.trim() : '', hidden: top.hidden === true, vars, start, nodes };
}

function flowDirs(cwd: string, dir: string, plugins: FlowPlugin[]): { dir: string; plugin?: string }[] {
  const out: { dir: string; plugin?: string }[] = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    out.push({ dir: path.join(d, '.slcode', 'flows') });
    if (path.dirname(d) === d) break;
  }
  return [...out, { dir: path.join(dir, 'flows') }, ...plugins.map((p) => ({ dir: path.join(p.dir, 'flows'), plugin: p.name }))];
}

export function listFlows(cwd: string, dir: string, plugins: FlowPlugin[] = []): FlowEntry[] {
  const seen = new Map<string, FlowEntry>();
  for (const { dir: d, plugin } of flowDirs(cwd, dir, plugins)) {
    let names: string[];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const name of names) {
      const file = path.join(d, name, FLOW_FILE);
      if (!FLOW_NAME.test(name) || seen.has(name) || !fs.existsSync(file)) continue;
      const from = plugin ? { plugin } : {};
      try { const def = parseFlow(fs.readFileSync(file, 'utf8'), file); seen.set(name, { name, file, description: def.description, ...(def.hidden ? { hidden: true as const } : {}), ...from }); }
      catch (e) { seen.set(name, { name, file, description: '', error: (e as Error).message, ...from }); }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function findFlow(cwd: string, dir: string, name: string, plugins: FlowPlugin[] = []): string | null {
  if (!FLOW_NAME.test(name)) return null;
  for (const { dir: d } of flowDirs(cwd, dir, plugins)) {
    const file = path.join(d, name, FLOW_FILE);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** start 의 인자가 경로인가 — 플로우명에는 / 가 없다 */
export const isFlowPath = (arg: string) => arg.includes('/') || /\.ya?ml$/i.test(arg);

/** 경로(절대)의 flow — 폴더면 그 안의 FLOW.yaml. 이름은 FLOW.yaml 이면 폴더 이름, 아니면 확장자를 뺀 파일 이름 */
export function flowAt(p: string): { name: string; file: string } {
  let file = p;
  try { if (fs.statSync(p).isDirectory()) file = path.join(p, FLOW_FILE); } catch { throw new Error(`no flow file ${p}`); }
  if (!fs.existsSync(file)) throw new Error(`no ${FLOW_FILE} in ${p}`);
  const name = path.basename(file) === FLOW_FILE ? path.basename(path.dirname(file)) : path.basename(file).replace(/\.ya?ml$/i, '');
  if (!FLOW_NAME.test(name)) throw new Error(`${file}: '${name}' is not a usable flow name (letters, digits, . _ -; up to 64); rename the ${path.basename(file) === FLOW_FILE ? 'folder' : 'file'}`);
  return { name, file };
}
