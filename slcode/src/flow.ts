// flow 실행기 (ticket slcode-flow-core, 조사 ws docs/report/slcode-loop-graph-research.md 안 A, 사용자 결정 2026-11-26~28) — 세션 하나에 flow 스택 하나.
// 에이전트가 `slcode flow next <flow>:<선>` 을 치면 그 선을 따라 스크립트 노드를 이 core 가 실행하고(판정은 종료 코드만) 다음 에이전트 노드나 끝에서 멈춘다.
// 가드레일: 스크립트는 next 안에서만, next 한 번에 노드마다 한 번(스크립트끼리의 고리는 flowDef 가 막는다), 중단된 노드는 다시 돌리지 않는다.
// 디스크(세션 폴더 flow/ — 형식은 잠정, 사용자 2026-11-28): state.json 과 스크립트 출력 <seq>-<노드>.log. 정의는 start 때 통째로 state.json 에 넣는다.
// 스택 (ticket slcode-flow-stack, 사용자 결정 2026-11-29): 맨 위가 메인 노드에서 기다릴 때의 start 는 그 위에 쌓는다. next·status·stop 은 맨 위에만.
// 맨 위가 끝나거나 stop 되면 빼고 바로 아래가 멈춘 메인 노드에서 이어진다. 선은 늘 <flow>:<선> — 바깥 flow 에 대고 친 명령이 맨 위의 같은 이름 선을 타지 않게
// 팀원 노드(ticket slcode-flow-team-node, 사용자 결정 2026-11-28): 들어갈 때마다 팀원을 새로 띄운다. 판정은 그 팀원의 next 만 받는다.
// 팀원이 판정 없이 끝나면 그대로 둔다. 팀원을 띄우고 닫는 일은 core 가 준 team 이 한다.
// 메인의 next 는 바로 돌아온다 (사용자 결정 2026-11-29) — 지나온 길(trail)을 모았다가 메인에게 할 일이 생기면(메인 노드·끝·막힘) 메시지 한 장으로.
// 중간에 팀원 노드에 닿을 때는 메인을 깨우지 않는다
// 동기 노드 (ticket slcode-builtin-orchestrate, 사용자 결정 2026-12-01): 고른 선 바로 뒤에 sync 스크립트 노드가 이어지면 next 가 답을 붙잡는다(hold).
// sync 노드만 지나 메인에게 할 일이 생기면 지나온 길을 메시지 대신 그 답으로. sync 아닌 노드에 들어갈 때·30초·요청이 끊길 때 풀려 그 뒤는 메시지로
// flow 변수 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — 부모 같은 값을 flow 에 고정된 정보가 아니라 변수로. 값은 flow 와 함께 살고 스크립트는 VAR_<이름> 으로 읽는다.
// status 에는 싣지 않는다 — 리더 줄을 뺀 결정 그대로.
// next·tool (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04): 메인 노드의 선은 next(다음 노드로)와 tool(스크립트 노드들을 돌리고 부른 노드로 돌아온다 — 방문 수를 세지 않고 호출마다 실행 수를 센다)로 나뉜다.
// 동사는 enter·next·tool·leave·status (옛 start·select·stop — 0.x 라 남기지 않는다)
// 선의 인자는 매핑 하나 (사용자 결정 2026-12-03) — `next <flow>:<선> '<JSON>'` 또는 stdin 의 YAML(heredoc). 빠진 `이름?` 은 ARG_<이름>="" 로
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { findFlow, flowAt, isFlowPath, listFlows, parseFlow, type FlowDef, type FlowExit, type FlowNode, type FlowPlugin } from './flowDef.js';
import { evalVarExpr, parseVarExpr, type FlowValue } from './flowExpr.js';
import { findAgent, type AgentDef } from './teamAgents.js';
import { CoreError, ERR, type FlowCall, type FlowEntry, type FlowRun, type FlowTrail, type FlowTrailStep, type FlowView } from './protocol.js';

/** 세션 폴더 안의 flow 폴더 */
export const FLOW_DIR = 'flow';
/** state.json 의 꼴 번호 — FlowState·FlowDef 의 꼴을 바꾸면 올린다. 다른 번호는 읽지 않는다 (ticket flow-old-state-crash) */
const STATE_FORMAT = 1;
/** 실패한 스크립트의 출력에서 보이는 끝 줄 수 */
const TAIL_LINES = 40;
/** stop 의 SIGTERM 뒤 SIGKILL 까지 */
const STOP_GRACE_MS = 5000;
/** 동기 노드를 기다리는 상한 — 넘으면 풀고 결과는 메시지로 */
const SYNC_WAIT_MS = 30_000;
/** tool 을 기다리는 상한 — 넘으면 먼저 답하고 결과는 메시지로 (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04: tool 은 꽤 길어도 된다) */
const TOOL_WAIT_MS = 5 * 60_000;
/** tool 호출 한 번이 돌리는 스크립트 수의 상한 — tool 의 노드는 고리를 이룰 수 있다 (사용자: 수백 개) */
const TOOL_STEP_LIMIT = 500;
/** tool 결과 글에서 단계가 이보다 많으면 앞·뒤만 보인다 */
const TOOL_SHOWN_STEPS = 12;

type FlowState = {
  flow: string; file: string; def: FlowDef; node: string; state: FlowView['state'];
  args: Record<string, string>;
  /** 도는 스크립트 노드 — from 은 이번 next 를 친 노드(중단되면 그리로 돌아간다) */
  running?: { node: string; from: string; seq: number; pid: number; startedAt: number };
  /** 도는 tool — node 는 부른 노드 그대로 (ticket slcode-flow-next-tool) */
  call?: FlowCall;
  /** 팀원 노드를 맡은 지금 팀원 — 띄우는 중이거나 판정을 받으면 없다 */
  team?: { id: string; startedAt: number };
  /** 메인이 next(또는 start)를 친 뒤 지나온 길 — 메인에게 할 일이 생기면 메시지로 보내고 비운다 */
  trail?: FlowTrail;
  notice?: string; startedAt: number;
  /** flow 변수 — 정의의 vars 마다 값 (ticket slcode-orchestrate-role-switch) */
  vars: Record<string, FlowValue>;
  /** 끝난 스크립트 노드 — 화면의 실행 기록 (ticket slcode-flow-status-line) */
  runs: FlowRun[];
};
/** state.json — 쌓인 flow 들(바깥 → 맨 위). seq 는 출력 파일 번호, 쌓인 flow 들이 같이 쓴다 (ticket slcode-flow-stack) */
type Saved = { format: number; seq: number; stack: FlowState[] };
export type ExitArgs = { flow: string; exit: string; args: Record<string, string> };
/** wait 면 이어 가는 결과가 메시지로 온다. decided 는 고른 선. trail 이면 동기 노드만 지나 멈췄다 — 메시지 대신 지나온 길, back 은 끝나서 이어진 바깥 flow */
type Result = { view: FlowView; decided?: string; wait?: boolean; trail?: FlowTrail; back?: FlowView };
/** 붙잡은 next — view 는 풀릴 때 돌려줄 친 노드의 view */
/** tool 의 답 — call 이면 끝난 결과, wait 면 5분이 지나거나 끊겨 먼저 답했다(결과는 메시지로). 둘 다 없으면 leave 로 멈췄다 */
type ToolResult = { view: FlowView; call?: FlowCall; wait?: boolean; tool?: string };
type Hold = { view: FlowView; decided?: string; resolve: (r: Result) => void; timer?: NodeJS.Timeout; off: () => void };
/** 찾아 읽은 flow — start 에 그대로 넘긴다 */
export type Prepared = { name: string; file: string; def: FlowDef };
export type TeamNode = Extract<FlowNode, { kind: 'team' }>;
/** 팀원 노드의 팀원을 띄우고 닫는 일 — core 가 준다. start 는 팀원 id 를 돌려준다. agent 는 as 의 팀원 정의(이 모듈이 찾는다, as 가 없으면 null) */
export type FlowTeam = { start: (node: string, n: TeamNode, prompt: string, agent: AgentDef | null) => Promise<string>; close: (id: string) => Promise<void> };

const refuse = (msg: string): never => { throw new CoreError(ERR.flowRefused, msg); };
const live = (s: FlowState | null): s is FlowState => !!s && (s.state === 'waiting' || s.state === 'running' || s.state === 'blocked');
/** 지나온 길에 보이는 인자 — 준 매핑의 JSON 한 줄 (웹이 읽는다) */
const argText = (args: Record<string, string>) => (Object.keys(args).length ? ` ${JSON.stringify(args)}` : '');
/** 선의 인자 꼴 — `{name, dir?, wt?: squash|rebase}` */
const argsShape = (e: FlowExit) => `{${e.args.map((a) => `${a.name}${a.optional ? '?' : ''}${a.choices ? `: ${a.choices.join('|')}` : ''}`).join(', ')}}`;
type Verb = 'next' | 'tool';
const exitCommand = (verb: Verb, flow: string, e: FlowExit) => `slcode flow ${verb} ${flow}:${e.name}${e.args.length ? ` ${argsShape(e)}` : ''}`;
/** 노드의 next·tool 목록 (ticket slcode-flow-next-tool) — 웹(web/app.js flowHalt)이 머리 줄로 안내와 선을 가른다. next 는 가는 노드를, tool 은 guide 만 */
const exitLists = (flow: string, node: string, next: FlowExit[], tool: FlowExit[]) => {
  const all = [...next.map((e) => exitCommand('next', flow, e)), ...tool.map((e) => exitCommand('tool', flow, e))], w = Math.max(...all.map((c) => c.length));
  const out: string[] = [];
  if (next.length) out.push('Next (the flow moves on only when you take one):', ...next.map((e) => `  ${exitCommand('next', flow, e).padEnd(w)}   → ${e.to}${e.guide ? `: ${e.guide}` : ''}`));
  if (tool.length) out.push(`Tools (each runs now and comes back to [${node}]):`, ...tool.map((e) => `  ${e.guide ? `${exitCommand('tool', flow, e).padEnd(w)}   ${e.guide}` : exitCommand('tool', flow, e)}`));
  return out.join('\n');
};
const nodeTools = (n: FlowNode) => (n.kind === 'agent' ? n.tool : []);
/** flow 폴더 하나는 놓인 곳(repo·상태 폴더·플러그인·경로)과 상관없이 똑같이 돈다 (ticket slcode-flow-plugin, 사용자 2026-11-29) — 스크립트의 SLCODE_FLOW_DIR, 팀원 정의는 <flow 폴더>/agents 먼저 */
const flowDir = (file: string) => path.dirname(file);
const QUOTE_HINT = `Text needs double quotes inside the expression; in the shell: slcode flow var '<flow>:<var>="<text>"'.`;
const onTop = (flow: string) => `Another flow can be entered on top only while ${flow} waits at a main node; its result comes as a message.`;
const LEAVE_ONLY = 'Tell the user; only slcode flow leave ends this flow.';

export class Flow {
  /** 바깥 → 맨 위 (ticket slcode-flow-stack) */
  private stack: FlowState[] = [];
  private seq = 0;
  private child: ChildProcess | null = null;
  private ended: Promise<void> | null = null;
  private closed = false;
  private hold: Hold | null = null;
  /** onChange 는 상태를 저장할 때마다 지금 view — core 가 session.flow 로 방송한다 (ticket slcode-flow-status-line) */
  constructor(private o: {
    dir: string; cwd: string; stateDir: string; env: NodeJS.ProcessEnv; log: (m: string) => void; onIdle?: () => void; onChange?: (view: FlowView | null) => void;
    team: FlowTeam;
    /** 지금 세션에 실린 에이전트 플러그인 — 그 flows/ 도 찾는다 (ticket slcode-flow-plugin) */
    plugins: () => FlowPlugin[];
    /** 지나온 길을 메인에게 — from 은 flow:<이름> */
    tell: (from: string, text: string) => void;
    /** 성공하면 세션을 마칠 선만 결과까지 기다린다. end 를 저장한 뒤 호출해 마지막 답변 안내를 받는다 */
    finalExit?: (file: string, flow: string, exit: string) => (() => string) | undefined;
    /** 동기 노드·tool 을 기다리는 상한 — 시험만 바꾼다 */
    syncWaitMs?: number; toolWaitMs?: number; toolStepLimit?: number;
  }) {
    // 옛 꼴은 이어 쓰지 않는다 — 0.x (사용자 2026-11-20). 읽을 수 없으면 그 flow 를 blocked 로 보이고 leave 때 버린다 (ticket flow-old-state-crash, 사용자 결정 2026-12-05)
    let text: string | null = null;
    try { text = fs.readFileSync(this.stateFile, 'utf8'); } catch { /* 없다 */ }
    if (text !== null) {
      let s: Partial<Saved> | null = null;
      try { s = JSON.parse(text) as Partial<Saved>; } catch { /* 깨졌다 */ }
      if (s?.format === STATE_FORMAT && Array.isArray(s.stack)) { this.stack = s.stack; this.seq = s.seq ?? 0; }
      else this.stack = [this.unreadable(s)];
    }
    const st = this.top, r = st?.running;
    if (st && st.state === 'running' && r) {
      // core 가 스크립트를 돌리다 죽었다 — 다시 돌리지 않는다 (쓰기가 두 번 일어나지 않게)
      const back = st.def.nodes[r.from]?.kind === 'agent';
      st.node = r.from; st.state = back ? 'waiting' : 'blocked'; st.running = undefined; st.trail = undefined; st.call = undefined;
      st.notice = `${r.node} was interrupted (slcode stopped while it ran) and was not run again; it may or may not have finished. Its output is in ${this.logFile(r.seq, r.node)}.`;
      this.write(); // 아직 core 의 연결이 없다 — 화면은 붙을 때 status 로 받는다
      this.o.log(`flow ${st.flow}: ${r.node} was interrupted — back at ${st.node}`);
    }
  }

  /** 읽을 수 없는 상태 대신 스택에 두는 자리 — 끝 노드 하나뿐인 정의라 view·거절·leave 가 그대로 돈다. 디스크에는 leave 때 쓴다 */
  private unreadable(s: Partial<Saved> | null): FlowState {
    const old = Array.isArray(s?.stack) ? (s.stack.at(-1) as Partial<FlowState> | undefined) : undefined;
    const name = typeof old?.flow === 'string' ? old.flow : 'unknown', node = 'unreadable';
    this.o.log(`flow state ${this.stateFile} cannot be read (format ${String(s?.format)}) — flow ${name} is blocked until it is left`);
    return {
      flow: name, file: typeof old?.file === 'string' ? old.file : '', node, state: 'blocked', args: {}, startedAt: Date.now(), vars: {}, runs: [],
      def: { description: '', hidden: false, vars: {}, start: node, nodes: { [node]: { kind: 'end' } } },
      notice: `this slcode cannot read the saved state of flow ${name} (${this.stateFile}); another slcode version wrote it, or it is damaged. Leave it with slcode flow leave, then enter the flow again with slcode flow enter ${name}; it starts from the beginning.`,
    };
  }

  private get top(): FlowState | null { return this.stack.at(-1) ?? null; }
  private get stateFile() { return path.join(this.o.dir, 'state.json'); }
  private logFile(seq: number, node: string) { return path.join(this.o.dir, `${String(seq).padStart(4, '0')}-${node}.log`); }
  private write() {
    fs.mkdirSync(this.o.dir, { recursive: true });
    fs.writeFileSync(`${this.stateFile}.tmp`, JSON.stringify({ format: STATE_FORMAT, seq: this.seq, stack: this.stack } satisfies Saved));
    fs.renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }
  /** 상태가 바뀌는 곳은 모두 이리로 — 화면 방송도 여기 한 곳에서 (ticket slcode-flow-status-line) */
  private save() {
    this.write();
    this.o.onChange?.(this.view());
  }

  /** 스크립트 노드가 도는 중 — core 가 교체를 미룬다 */
  get running(): boolean { return this.top?.state === 'running'; }

  /** 찾아 읽고 정의를 검사한다 — 거절은 던진다. team new --flow 팀원의 core 가 벤더를 띄우기 전에 부른다 (ticket slcode-team-new-flow) */
  prepare(arg: string): Prepared {
    let name: string, file: string;
    if (isFlowPath(arg)) {
      try { ({ name, file } = flowAt(path.resolve(this.o.cwd, arg))); } catch (e) { return refuse((e as Error).message); }
    } else {
      name = arg;
      const found = findFlow(this.o.cwd, this.o.stateDir, name, this.o.plugins());
      if (!found) {
        const all = listFlows(this.o.cwd, this.o.stateDir, this.o.plugins()).map((f) => f.name);
        return refuse(`no flow '${name}' (${all.length ? `flows: ${all.join(', ')}` : `none — add .slcode/flows/${name}/FLOW.yaml`})`);
      }
      file = found;
    }
    let def: FlowDef;
    try { def = parseFlow(fs.readFileSync(file, 'utf8'), file); } catch (e) { return refuse((e as Error).message); }
    for (const [node, n] of Object.entries(def.nodes)) {
      if (n.kind !== 'team' || !n.as) continue;
      const a = this.agent(file, n.as);
      if (!a) refuse(`${file}: node ${node}: no teammate definition '${n.as}' (agents/${n.as}.md beside it, or .slcode/agents/${n.as}.md)`);
      // 팀원 노드의 팀원은 리더 flow 의 판정만 한다 — 자기 flow 를 갖지 않는다 (ticket slcode-team-new-flow)
      if (a!.flow !== undefined) refuse(`${file}: node ${node}: teammate definition '${n.as}' has flow: ${a!.flow} — a teammate on a flow node only decides that node (${a!.file})`);
    }
    return { name, file, def };
  }

  /** arg 는 flow 이름·경로 또는 prepare 한 것. 맨 위가 메인 노드에서 기다리면 그 위에 쌓는다 (ticket slcode-flow-stack).
   *  vars 는 변수 처음 값 — 띄우는 쪽이 글로 넣고 선언 타입으로 바꾼다 (ticket slcode-orchestrate-role-switch) */
  async enter(arg: string | Prepared, signal?: AbortSignal, vars: Record<string, string> = {}): Promise<Result> {
    const top = live(this.top) ? this.top : null;
    if (top) {
      const n = top.def.nodes[top.node];
      if (top.state === 'blocked') refuse(`flow ${top.flow} is blocked at [${top.node}]: ${top.notice ?? ''} ${LEAVE_ONLY}`);
      if (top.state === 'running') refuse(`flow ${top.flow} is running [${top.node}]. ${onTop(top.flow)}`);
      if (n.kind === 'team') refuse(`flow ${top.flow} waits for ${top.team ? `teammate ${n.as ? `${n.as} ` : ''}(${top.team.id})` : 'its teammate'} at [${top.node}]. ${onTop(top.flow)}`);
    }
    const { name, file, def } = typeof arg === 'string' ? this.prepare(arg) : arg;
    const same = this.stack.find((s) => live(s) && s.flow === name);
    if (same) refuse(`flow ${name} is already in progress in this session (at [${same.node}]); a flow cannot be entered on top of itself.`);
    const st: FlowState = { flow: name, file, def, node: def.start, state: 'waiting', args: {}, startedAt: Date.now(), runs: [], vars: startVars({ name, file, def }, vars) };
    if (top) this.stack.push(st);
    else { fs.rmSync(this.o.dir, { recursive: true, force: true }); this.stack = [st]; this.seq = 0; } // 진행 중인 것이 없으면 비우고 시작
    this.o.log(`flow ${name} started (${file})${top ? ` on top of ${top.flow} at ${top.node}` : ''}`);
    if (def.nodes[def.start].kind === 'agent') { await this.advance(st, def.start, def.start, 'start'); return { view: this.view(st)! }; }
    // 처음이 스크립트·팀원 노드면 next 처럼 — 이어 가고 동기 노드면 기다린다
    st.trail = { from: def.start, args: {}, steps: [] };
    return this.walk(st, def.start, def.start, 'start', undefined, signal);
  }

  /** 맨 위 flow 가 이 flow 이고 노드에서 기다리는지 — next·tool 이 같이 본다. teammate 는 팀원 노드를 맡은 팀원 */
  private waitingAt(flow: string, teammate?: string): FlowState {
    const st = this.top;
    if (!st) return refuse('no flow is running in this session. Enter one with slcode flow enter <name>; slcode flow status lists them.');
    if (teammate !== undefined && (st.state !== 'waiting' || st.team?.id !== teammate)) refuse(`this session no longer works on a node of flow ${st.flow} (it is at [${st.node}], ${st.state}). There is nothing left for you to decide.`);
    const node = st.def.nodes[st.node];
    if (flow !== st.flow) {
      // 바깥 flow 에 대고 친 선 — 맨 위의 같은 이름 선을 타지 않게 거절한다 (사용자 결정 2026-11-29)
      const under = this.stack.find((s) => s !== st && s.flow === flow);
      const now = st.state === 'waiting' && node.kind === 'agent' ? `[${st.node}] of ${st.flow}:\n${exitLists(st.flow, st.node, node.next, node.tool)}` : `flow ${st.flow} is at [${st.node}] (${st.state}).`;
      refuse(`${under ? `flow ${flow} waits at [${under.node}] under flow ${st.flow}; it resumes when ${st.flow} ends or is left.` : `no flow ${flow} in this session; the current flow is ${st.flow}.`} ${now}`);
    }
    if (st.state === 'running') refuse(`[${st.node}] is still running${st.call ? ` tool ${st.call.tool}` : ''}. Wait for it, or end the flow with slcode flow leave.`);
    if (st.state === 'blocked') refuse(`the flow is blocked at [${st.node}]: ${st.notice ?? ''} ${LEAVE_ONLY}`);
    if (st.state !== 'waiting') refuse(`flow ${st.flow} has ${st.state === 'ended' ? 'ended' : 'been left'}. slcode flow enter <name> enters a new one.`);
    if (node.kind === 'team' && teammate === undefined) refuse(st.team
      ? `[${st.node}] waits for teammate ${node.as ?? ''} (${st.team.id}); it decides with slcode flow next, and the result comes to this session as a message. To talk to it: slcode mail ${st.team.id} <text>. slcode flow leave ends the flow.`
      : `[${st.node}] is starting its teammate. The result comes to this session as a message.`);
    if (node.kind !== 'agent' && node.kind !== 'team') return refuse(`[${st.node}] is not an agent node`);
    return st;
  }

  /** 선 하나를 찾고 인자를 검사해 채운다 — 없으면 다른 동사의 같은 이름을 알려 준다 */
  private pick(st: FlowState, verb: Verb, name: string, args: Record<string, string>): { e: FlowExit; filled: Record<string, string> } {
    const n = st.def.nodes[st.node] as Extract<FlowNode, { kind: 'agent' | 'team' }>, tools = nodeTools(n);
    const [mine, other] = verb === 'next' ? [n.next, tools] : [tools, n.next];
    const e = mine.find((x) => x.name === name);
    if (!e) {
      const o = other.find((x) => x.name === name), ov: Verb = verb === 'next' ? 'tool' : 'next';
      return refuse(o ? `[${st.node}] has no ${verb} '${name}'; ${name} is a ${ov}. Run: ${exitCommand(ov, st.flow, o)}`
        : `[${st.node}] has no ${verb} '${name}'.${verb === 'tool' && n.kind === 'team' ? ' A teammate node has no tools.' : ''}\n${exitLists(st.flow, st.node, n.next, tools)}`);
    }
    const extra = Object.keys(args).filter((k) => !e.args.some((a) => a.name === k));
    const missing = e.args.filter((a) => !a.optional && !Object.hasOwn(args, a.name)).map((a) => a.name);
    const off = e.args.find((a) => a.choices && Object.hasOwn(args, a.name) && !a.choices.includes(args[a.name]));
    const why = extra.length ? `${verb} ${e.name} takes no ${extra.join(', ')}` : missing.length ? `${verb} ${e.name} needs ${missing.join(', ')}`
      : off ? `${off.name} must be one of ${off.choices!.join(', ')}; got ${JSON.stringify(args[off.name])}` : '';
    if (why) refuse(`${why}. Arguments: ${argsShape(e)} (a key with ? may be left out). Run: ${exitCommand(verb, st.flow, e)}`);
    // 빠진 ? 인자는 빈 글 — 스크립트가 [ -n "$ARG_x" ] 로 본다
    return { e, filled: { ...Object.fromEntries(e.args.map((a) => [a.name, ''])), ...args } };
  }

  /** 맨 위 flow 의 next — 선을 받으면 곧 답하고 그 길은 이어서 간다. teammate 는 팀원 노드를 맡은 팀원의 판정 */
  async next(flow: string, exit: string, args: Record<string, string> = {}, teammate?: string, signal?: AbortSignal): Promise<Result> {
    const st = this.waitingAt(flow, teammate), node = st.def.nodes[st.node];
    const { e, filled } = this.pick(st, 'next', exit, args);
    st.args = filled;
    st.notice = undefined;
    if (teammate === undefined) {
      st.trail = { from: st.node, exit: e.name, args: { ...args }, steps: [] };
      return this.walk(st, e.to, st.node, e.name, e.name, signal);
    }
    this.o.log(`flow ${st.flow}: [${st.node}] teammate ${teammate} took ${e.name}${argText(args)}`);
    st.trail!.steps.push({ node: st.node, teammate, ...(node.kind === 'team' && node.as ? { as: node.as } : {}), exit: e.name, args: { ...args }, ms: Date.now() - st.team!.startedAt });
    st.team = undefined;
    const view = this.view(st)!;
    this.go(st, e.to, st.node, e.name);
    return { view, decided: e.name };
  }

  /** 맨 위 메인 노드의 tool (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04) — 그 tool 의 노드를 돌리고 부른 노드로 돌아온다. 방문 수·trail 은 건드리지 않는다.
   *  끝날 때까지(5분) 기다려 결과로 답하고, 넘거나 signal 이 끊기면 먼저 답하고 결과는 메시지로 — 결과는 한 곳으로만 간다 */
  async tool(flow: string, name: string, args: Record<string, string> = {}, signal?: AbortSignal): Promise<ToolResult> {
    const st = this.waitingAt(flow);
    if (st.def.nodes[st.node].kind !== 'agent') refuse(`[${st.node}] is a teammate node; it has no tools.`);
    const { e, filled } = this.pick(st, 'tool', name, args);
    st.args = filled;
    st.notice = undefined;
    st.state = 'running';
    st.call = { tool: e.name, from: st.node, args: { ...args }, steps: [] };
    this.o.log(`flow ${st.flow}: [${st.node}] used tool ${e.name}${argText(args)}`);
    const done = this.call(st, e.to);
    return new Promise<ToolResult>((resolve) => {
      let answered = false;
      const answer = (r: ToolResult) => { if (answered) return false; answered = true; clearTimeout(timer); signal?.removeEventListener('abort', early); resolve(r); return true; };
      const early = () => { answer({ view: this.view(st)!, wait: true, tool: e.name }); };
      const timer = setTimeout(early, this.o.toolWaitMs ?? TOOL_WAIT_MS);
      signal?.addEventListener('abort', early, { once: true });
      if (signal?.aborted) early();
      done.then((r) => { if (!answer(r) && r.call) this.o.tell(`flow:${st.flow}`, toolText(st.flow, r.call)); },
        (err) => { this.o.log(`flow ${st.flow}: tool ${e.name}: ${(err as Error).message}`); answer({ view: this.view(st)! }); });
    });
  }

  /** tool 의 노드를 차례로 — 결과의 갈 곳이 없으면 끝난다. 한도를 넘거나 leave 로 멈추면 그 자리에서 */
  private async call(st: FlowState, to: string): Promise<ToolResult> {
    const c = st.call!;
    let ok = true;
    for (let target: string | undefined = to; target !== undefined;) {
      if (c.steps.length >= (this.o.toolStepLimit ?? TOOL_STEP_LIMIT)) { ok = false; c.limit = true; break; }
      const n = st.def.nodes[target] as Extract<FlowNode, { kind: 'script' }>;
      const seq = ++this.seq;
      const step = await this.run(st, target, n.run, c.from, seq);
      if (this.closed) throw new CoreError('closed', `the session closed while [${target}] ran; it was stopped and will not run again`); // running 으로 두어 다음 기동이 중단으로 처리한다
      const startedAt = st.running?.startedAt ?? Date.now();
      c.steps.push({ ...step, ...(n.cond ? { cond: true as const } : {}), ms: Date.now() - startedAt });
      st.runs.push({ seq, node: target, code: step.code, ...(step.signal ? { signal: step.signal } : {}), ...(n.cond ? { cond: true as const } : {}), startedAt, endedAt: Date.now(), log: step.log });
      st.running = undefined;
      // leave 가 끊었다 — 멈춘 것은 leave 가 이미 방송했다(빠졌으면 바깥 flow 까지). 끝난 단계만 디스크에
      if ((st.state as FlowView['state']) === 'stopped') { this.write(); this.o.onIdle?.(); return { view: this.view(st)! }; }
      const next = step.code === 0 ? n.ok : n.fail;
      if (next === undefined) { ok = step.code === 0 || (n.cond && step.code !== null); break; }
      target = next;
    }
    c.ok = ok;
    st.state = 'waiting'; st.call = undefined;
    this.o.log(`flow ${st.flow}: tool ${c.tool} ${c.limit ? 'hit its step limit' : ok ? 'passed' : 'failed'} in ${c.steps.length} steps`);
    // 끝난 순간의 방송에는 결과까지 — 화면의 tool 카드가 채워진 뒤 굳는다. 저장한 상태와 그 뒤의 view 에는 없다
    this.write();
    this.o.onChange?.({ ...this.view(st)!, call: c });
    this.o.onIdle?.();
    return { view: this.view(st)!, call: c };
  }

  private go(st: FlowState, to: string, from: string, label: string, finish?: () => string) {
    this.advance(st, to, from, label, finish).catch((err) => { this.release(); this.o.log(`flow ${st.flow}: after ${label}: ${(err as Error).message}`); });
  }

  /** 메인이 고른 길(또는 start)을 이어 간다. 바로 뒤가 sync 스크립트 노드면 답을 붙잡고, 아니면 곧 wait 로 */
  private walk(st: FlowState, to: string, from: string, label: string, decided: string | undefined, signal?: AbortSignal): Promise<Result> {
    const view = this.view(st)!, next = st.def.nodes[to];
    const r: Result = { view, ...(decided !== undefined ? { decided } : {}), wait: true };
    const finish = decided === undefined ? undefined : this.o.finalExit?.(st.file, st.flow, decided);
    if (next.kind !== 'script' || (!next.sync && !finish)) { this.go(st, to, from, label); return Promise.resolve(r); }
    this.release();
    const held = new Promise<Result>((resolve) => {
      const onAbort = () => this.release();
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = finish ? undefined : setTimeout(onAbort, this.o.syncWaitMs ?? SYNC_WAIT_MS);
      this.hold = { view, ...(decided !== undefined ? { decided } : {}), resolve, timer, off: () => signal?.removeEventListener('abort', onAbort) };
    });
    if (signal?.aborted) this.release();
    this.go(st, to, from, label, finish);
    return held;
  }

  /** 붙잡은 next 를 비운다 — 결과가 답으로 갈지 메시지로 갈지는 이 한 자리에서 갈린다 */
  private take(): Hold | null {
    const h = this.hold;
    if (!h) return null;
    this.hold = null; clearTimeout(h.timer); h.off();
    return h;
  }

  /** 붙잡은 next 를 풀어 친 노드의 view 와 wait 로 답한다 — 그 뒤의 결과는 메시지로 */
  private release() {
    const h = this.take();
    if (h) h.resolve({ view: h.view, ...(h.decided !== undefined ? { decided: h.decided } : {}), wait: true });
  }

  /** to 에 들어가 스크립트 노드를 차례로 실행하고 에이전트·팀원 노드·끝에서 멈춘다. 노드에 들어가는 횟수는 세지 않는다 (ticket slcode-orchestrate-rules, 사용자 결정 2026-12-04 — 방문 한도를 없애고 대신하는 안전장치도 두지 않는다). from 은 이번 걸음을 시작한 노드, label 은 고른 선.
   *  메인에게 할 일이 생기는 곳(에이전트 노드·끝·막힘)에서 멈추면 지나온 길을 메인에게 보낸다. 끝났는데 바깥 flow 가 있으면 빼고 바깥으로 돌아간다 */
  private async advance(st: FlowState, to: string, from: string, label: string, finish?: () => string): Promise<void> {
    for (let target = to; ;) {
      const n = st.def.nodes[target];
      if (n.kind === 'agent') {
        st.node = target; st.state = 'waiting';
        break;
      }
      if (n.kind === 'team') {
        this.release(); // 팀원 노드는 오래 걸린다 — 기다리던 next 를 푼다
        // 들어갈 때마다 새 팀원 (사용자 결정 2026-11-28) — 띄우는 동안 메인의 next 는 거절된다
        st.node = target; st.state = 'waiting'; st.team = undefined;
        this.save();
        try {
          const agent = n.as ? this.agent(st.file, n.as) : null;
          if (n.as && !agent) throw new Error(`no teammate definition '${n.as}' (agents/${n.as}.md beside ${st.file}, or .slcode/agents/${n.as}.md)`);
          st.team = { id: await this.o.team.start(target, n, this.teammatePrompt(st, target, n), agent), startedAt: Date.now() }; this.o.log(`flow ${st.flow}: ${target} teammate ${st.team.id} started`); }
        catch (e) { st.state = 'blocked'; st.notice = `could not start the teammate of ${target}: ${(e as Error).message}`; }
        break;
      }
      if (n.kind === 'end') { st.node = target; st.state = 'ended'; this.o.log(`flow ${st.flow} ended`); break; }
      if (!n.sync && !finish) this.release(); // sync 가 아닌 스크립트 — 기다리던 next 를 푼다
      const seq = ++this.seq;
      st.node = target; st.state = 'running';
      const step = await this.run(st, target, n.run, from, seq);
      st.trail?.steps.push({ ...step, ...(n.cond ? { cond: true as const } : {}), ms: Date.now() - st.running!.startedAt });
      if (this.closed) throw new CoreError('closed', `the session closed while [${target}] ran; it was stopped and will not run again`); // running 으로 두어 다음 기동이 중단으로 처리한다
      st.runs.push({ seq, node: target, code: step.code, ...(step.signal ? { signal: step.signal } : {}), ...(n.cond ? { cond: true as const } : {}), startedAt: st.running!.startedAt, endedAt: Date.now(), log: step.log });
      st.running = undefined;
      if ((st.state as FlowView['state']) === 'stopped') break;
      // 조건 노드의 아니오는 실패가 아니다 — 끊긴 것(신호)만 알린다
      if (step.code !== 0 && !(n.cond && step.code !== null)) st.notice = `${label}: ${target} failed (${step.code !== null ? `exit ${step.code}` : `killed by ${step.signal}`}), so ${n.ok} did not run.`;
      target = (step.code === 0 ? n.ok : n.fail)!; // next 의 길의 스크립트 노드는 둘 다 있다 (flowDef)
    }
    if (this.top !== st) { this.o.onIdle?.(); return; } // stop 이 이미 스택에서 뺐다
    const t = st.trail, mainTurn = st.state === 'blocked' || st.state === 'ended' || (st.state === 'waiting' && st.def.nodes[st.node].kind === 'agent');
    if (mainTurn || (st.state as FlowView['state']) === 'stopped') st.trail = undefined;
    // 멈춘 순간의 방송에는 지나온 길 전체를 싣는다 — 화면의 카드가 마지막 단계까지 채워진 뒤 메시지를 받는다. 저장한 상태와 그 뒤의 view 에는 없다
    const last = { ...this.view(st)!, ...(t ? { trail: t } : {}) };
    const back = st.state === 'ended' && this.stack.length > 1;
    if (back) { this.stack.pop(); this.o.log(`flow ${st.flow} ended — back in ${this.top!.flow} at ${this.top!.node}`); }
    this.write();
    this.o.onChange?.(last);
    if (back) this.o.onChange?.(this.view()); // 바깥 flow 로 (ticket slcode-flow-stack)
    const finalGuide = st.state === 'ended' ? finish?.() : undefined;
    this.o.onIdle?.();
    if (!t || !mainTurn) return;
    // 붙잡은 next 가 있으면 메시지 대신 그 답으로 (동기 노드)
    const h = this.take(), v = this.view(st)!, b = back ? this.view()! : undefined;
    if (finalGuide) v.guide = finalGuide;
    if (h) h.resolve({ view: v, ...(h.decided !== undefined ? { decided: h.decided } : {}), trail: t, ...(b ? { back: b } : {}) });
    else if (!finalGuide) this.o.tell(`flow:${st.flow}`, trailText(st.flow, t, v, b));
  }

  private run(st: FlowState, node: string, command: string, from: string, seq: number): Promise<{ node: string; command: string; code: number | null; signal?: string | null; log: string }> {
    const log = this.logFile(seq, node);
    fs.mkdirSync(this.o.dir, { recursive: true });
    const fd = fs.openSync(log, 'a');
    const env = { ...this.o.env, ...Object.fromEntries(Object.entries(st.args).map(([k, v]) => [`ARG_${k}`, v])), ...Object.fromEntries(Object.entries(st.vars).map(([k, v]) => [`VAR_${k}`, String(v)])), SLCODE_FLOW_DIR: flowDir(st.file) };
    let child: ChildProcess;
    try { child = spawn('bash', ['-c', command], { cwd: this.o.cwd, env, detached: true, stdio: ['ignore', fd, fd] }); }
    finally { fs.closeSync(fd); }
    st.running = { node, from, seq, pid: child.pid ?? 0, startedAt: Date.now() };
    this.save();
    this.o.log(`flow ${st.flow}: ${node} started (pid ${child.pid}): ${command}`);
    this.child = child;
    let done!: () => void;
    this.ended = new Promise<void>((r) => (done = r));
    return new Promise((resolve) => {
      const finish = (code: number | null, signal: string | null) => {
        this.child = null; done();
        this.o.log(`flow ${st.flow}: ${node} ended: code ${code} signal ${signal}`);
        resolve({ node, command, code, ...(signal ? { signal } : {}), log });
      };
      child.on('error', (e) => { fs.appendFileSync(log, `${e.message}\n`); finish(null, null); });
      child.on('exit', (code, signal) => finish(code, signal));
    });
  }

  /** 팀원의 첫 지시 — 팀원 정의의 지시문은 core 가 따로 싣는다 */
  private teammatePrompt(st: FlowState, node: string, n: TeamNode): string {
    return [
      `You work on node [${node}] of the slcode flow ${st.flow} for the session that started you.`,
      ...(n.guide ? [n.guide] : []),
      'When you have decided, take one next with the FlowNext tool if you have it, or else the shell command. This session closes after the turn in which you take it. Until then the flow waits for you.',
      exitLists(st.flow, node, n.next, []),
    ].join('\n');
  }

  status(teammate?: string): { view: FlowView | null; flows: FlowEntry[] } {
    return { view: this.view(), flows: teammate !== undefined ? [] : listFlows(this.o.cwd, this.o.stateDir, this.o.plugins()) };
  }

  /** flow 변수의 식 — 넣기면 그 flow 의 변수를 바꾸고 저장한다. 값은 넣기도 읽기도 식의 값 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) */
  var(expr: string): FlowValue {
    let e: ReturnType<typeof parseVarExpr>;
    try { e = parseVarExpr(expr); } catch (err) { return refuse(`${(err as Error).message}. ${QUOTE_HINT}`); }
    const read = (flow: string, name: string) => { const st = this.owner(flow), v = st.vars[name]; return v !== undefined ? v : this.noVar(st, name); };
    let v: FlowValue;
    try { v = evalVarExpr(e, read); } catch (err) { if (err instanceof CoreError) throw err; return refuse((err as Error).message); }
    if (!e.set) return v;
    const st = this.owner(e.set.flow), type = st.def.vars[e.set.name];
    if (!type) return this.noVar(st, e.set.name);
    if (typeof v !== type) refuse(`${st.flow}:${e.set.name} is ${type === 'number' ? 'a number' : 'text'}; the value is ${typeof v === 'number' ? `the number ${v}` : `the text ${JSON.stringify(v)}`}`);
    st.vars[e.set.name] = v;
    this.write();
    this.o.log(`flow ${st.flow}: ${e.set.name} = ${JSON.stringify(v)}`);
    return v;
  }

  /** 진행 중인 그 flow(없으면 맨 위)의 변수 */
  inspect(flow?: string): { flow: string; vars: { name: string; type: 'string' | 'number'; value: FlowValue }[] } {
    const top = this.top;
    const st = flow !== undefined ? this.owner(flow) : live(top) ? top : refuse('no flow is running in this session.');
    return { flow: st.flow, vars: Object.entries(st.def.vars).map(([name, type]) => ({ name, type, value: st.vars[name] })) };
  }

  /** 변수를 가진 flow — 스택에서 진행 중인 것을 이름으로 (이름은 스택 안에서 하나다) */
  private owner(flow: string): FlowState {
    const st = this.stack.find((s) => live(s) && s.flow === flow);
    if (st) return st;
    const going = this.stack.filter(live).map((s) => s.flow);
    return refuse(`no flow ${flow} is running in this session (${going.length ? `running: ${going.join(', ')}` : 'none is running'}). ${QUOTE_HINT}`);
  }

  private noVar(st: FlowState, name: string): never {
    const names = Object.keys(st.def.vars);
    return refuse(`flow ${st.flow} has no variable '${name}' (${names.length ? names.map((k) => `${st.flow}:${k}`).join(', ') : 'it declares none'})`);
  }

  private agent(file: string, as: string): AgentDef | null { return findAgent(this.o.cwd, this.o.stateDir, as, path.join(flowDir(file), 'agents')); }

  /** 맨 위에서 나간다(옛 stop) — 바깥 flow 가 있으면 빼고 resumed 로 그 view (메시지는 보내지 않는다, 사용자 결정 2026-11-29) */
  async leave(): Promise<{ view: FlowView | null; resumed?: FlowView }> {
    const st = this.top;
    if (!live(st)) return { view: this.view() };
    st.state = 'stopped';
    st.notice = `left at [${st.node}]${this.child ? ' while it ran' : ''}.`;
    const mate = st.team?.id;
    st.team = undefined; st.trail = undefined; st.call = undefined;
    const view = this.view(st)!, back = this.stack.length > 1;
    if (back) this.stack.pop();
    this.write();
    this.o.onChange?.(view);
    if (back) this.o.onChange?.(this.view());
    this.o.log(`flow ${st.flow} stopped at ${st.node}${back ? ` — back in ${this.top!.flow} at ${this.top!.node}` : ''}`);
    // 기다리던 next 에는 멈춘 것을 답한다 (메시지는 보내지 않는다)
    this.take()?.resolve({ view, ...(back ? { back: this.view()! } : {}) });
    await this.kill();
    if (mate) await this.o.team.close(mate).catch((e) => this.o.log(`flow ${st.flow}: could not close teammate ${mate}: ${(e as Error).message}`));
    return { view, ...(back ? { resumed: this.view()! } : {}) };
  }

  /** 세션 닫기 — 도는 스크립트를 끈다. state 는 running 으로 남아 다음 기동이 중단으로 처리한다 */
  async close(): Promise<void> {
    this.closed = true;
    this.release();
    await this.kill();
  }

  private async kill() {
    const c = this.child, ended = this.ended;
    if (!c?.pid || !ended) return;
    const sig = (s: NodeJS.Signals) => { try { process.kill(-c.pid!, s); } catch { /* 이미 없다 */ } };
    sig('SIGTERM');
    let t: NodeJS.Timeout | undefined;
    const inTime = await Promise.race([ended.then(() => true), new Promise<boolean>((r) => { t = setTimeout(() => r(false), STOP_GRACE_MS); })]);
    clearTimeout(t);
    if (!inTime) { sig('SIGKILL'); await ended; }
  }

  /** st 의 view — outer 는 st 아래에 쌓인 flow 들(가까운 것부터). 이미 뺀 st 면 지금 스택 전체가 그 아래다 */
  private view(st: FlowState | null = this.top): FlowView | null {
    if (!st) return null;
    const n = st.def.nodes[st.node], r = st.running, rn = r && st.def.nodes[r.node];
    const i = this.stack.indexOf(st), below = i < 0 ? this.stack : this.stack.slice(0, i);
    return {
      flow: st.flow, description: st.def.description, file: st.file, node: st.node, kind: n.kind, state: st.state,
      guide: n.kind === 'agent' || n.kind === 'team' ? n.guide : '', ...(st.notice ? { notice: st.notice } : {}),
      next: n.kind === 'agent' || n.kind === 'team' ? n.next.map(exitView) : [], tool: nodeTools(n).map(exitView),
      outer: below.map((s) => ({ flow: s.flow, node: s.node })).reverse(),
      ...(r && rn?.kind === 'script' ? { run: { command: rn.run, seq: r.seq, startedAt: r.startedAt, log: this.logFile(r.seq, r.node) } } : {}),
      runs: [...st.runs],
      ...(n.kind === 'team' && st.team ? { teammate: { id: st.team.id, ...(n.as ? { as: n.as } : {}), startedAt: st.team.startedAt } } : {}),
      ...(st.trail ? { trail: { ...st.trail, steps: [...st.trail.steps] } } : {}),
      ...(st.call ? { call: { ...st.call, steps: [...st.call.steps] } } : {}),
    };
  }
}

const exitView = (e: FlowExit) => ({ name: e.name, to: e.to, args: e.args, ...(e.guide ? { guide: e.guide } : {}) });

/** 변수 처음 값 — 정의의 vars 마다 "" · 0 에 띄우는 쪽이 준 글을 선언 타입으로 바꿔 덮는다. 선언하지 않은 이름·수가 아닌 글은 거절.
 *  team new --flow 팀원의 core 가 벤더를 띄우기 전에도 불러 거절을 가린다 (ticket slcode-orchestrate-role-switch) */
export function startVars(p: Prepared, vars: Record<string, string> = {}): Record<string, FlowValue> {
  const { name, def } = p;
  const values: Record<string, FlowValue> = Object.fromEntries(Object.entries(def.vars).map(([k, t]) => [k, t === 'number' ? 0 : '']));
  for (const [k, v] of Object.entries(vars)) {
    if (!Object.hasOwn(def.vars, k)) refuse(`flow ${name} has no variable '${k}' (${Object.keys(def.vars).join(', ') || 'it declares none'})`);
    if (def.vars[k] === 'number' && (!v.trim() || !Number.isFinite(Number(v)))) refuse(`variable ${name}:${k} is a number; got '${v}'`);
    values[k] = def.vars[k] === 'number' ? Number(v) : v;
  }
  return values;
}

/** 출력 파일의 끝 TAIL_LINES 줄 — 큰 파일은 끝 64KB 만 읽는다 */
function tail(file: string): string {
  let fd: number;
  try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').replace(/\n$/, '').split('\n');
    return lines.slice(-TAIL_LINES).join('\n');
  } finally { fs.closeSync(fd); }
}

/** flow 진입 표시 (ticket slcode-team-new-flow, 사용자 2026-11-30) — flow enter 의 출력과 team new --flow 팀원의 첫 메시지. 웹(web/app.js FLOW_ENTER)이 이 꼴을 읽는다 */
export const enterText = (flow: string, text: string) => `<slcode-flow-enter:${flow}>\n${text}\n</slcode-flow-enter:${flow}>`;

/** CLI 와 FlowNext 도구가 보이는 글 — 에이전트가 읽는다. self 는 보는 세션 — 팀원 노드를 맡은 팀원이면 그 노드의 guide·선을 보인다.
 *  resumed 는 stop 으로 맨 위를 빼고 이어진 바깥 flow (ticket slcode-flow-stack) */
export function flowText(r: { view: FlowView | null; decided?: string; wait?: boolean; resumed?: FlowView; trail?: FlowTrail; back?: FlowView; call?: FlowCall; tool?: string }, self?: string, tagGuide = false): string {
  const v = r.view;
  if (!v) return '';
  // tool 이 끝났다 — 결과만 (ticket slcode-flow-next-tool)
  if (r.call) return toolText(v.flow, r.call);
  if (r.wait && r.tool !== undefined) return `[${v.node}] tool ${r.tool} is still running. Its result comes to this session as a message. End your turn now.`;
  // 동기 노드만 지나 멈췄다 — 메시지로 갈 글을 그대로 (ticket slcode-builtin-orchestrate)
  if (r.trail) return trailText(v.flow, r.trail, v, r.back) + (v.state === 'ended' && v.guide ? `\n${v.guide}` : '');
  const text = viewText(r, v, self, tagGuide);
  // 바깥 flow 가 기다리는 것을 맨 위의 글 끝에 (사용자 결정 2026-11-29)
  const going = v.state === 'waiting' || v.state === 'running' || v.state === 'blocked';
  const outer = going && !r.wait && r.decided === undefined && v.outer[0] ? `\nWhen ${v.flow} ends or is left, flow ${v.outer[0].flow} resumes at [${v.outer[0].node}].` : '';
  const back = r.resumed ?? r.back; // back 은 붙잡힌 next 가 leave 으로 풀렸을 때
  return `${text}${outer}${back ? `\n${backText(back)}` : ''}`;
}

function viewText(r: { decided?: string; wait?: boolean }, v: FlowView, self?: string, tagGuide = false): string {
  if (r.wait) return `${r.decided !== undefined ? `[${v.node}] took ${r.decided}` : `flow ${v.flow} entered at [${v.node}]`}. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.`;
  if (r.decided !== undefined) return `[${v.node}] took ${r.decided}. The flow goes on in the session that started you; your part is done, and this session closes when this turn ends.`;
  if (v.state === 'ended') return `[${v.node}] flow ${v.flow} ended.`;
  if (v.state === 'stopped') return `flow ${v.flow} was ${v.notice ?? 'left.'}`;
  if (v.state === 'running') return v.call ? `[${v.node}] is running tool ${v.call.tool}. Wait for its result.` : `[${v.node}] is running. The result comes to this session as a message.`;
  if (v.state === 'blocked') return `[${v.node}] blocked: ${v.notice ?? ''} ${LEAVE_ONLY}`;
  if (v.kind === 'team' && v.teammate?.id !== self) {
    return v.teammate
      ? `[${v.node}] teammate ${v.teammate.as ? `${v.teammate.as} ` : ''}(${v.teammate.id}) is working on it and decides with slcode flow next. The result comes to this session as a message, so end your turn and wait. To talk to it: slcode mail ${v.teammate.id} <text>.`
      : `[${v.node}] is starting its teammate. The result comes to this session as a message.`;
  }
  const out = [`[${v.node}] ${v.kind === 'team' ? 'teammate' : 'main'}`];
  if (v.notice) out.push(v.notice);
  if (v.guide) out.push(tagGuide ? `<slcode-guide-message>\n${v.guide}\n</slcode-guide-message>` : v.guide);
  out.push(exitLists(v.flow, v.node, v.next, v.tool));
  return out.join('\n');
}

/** `slcode flow status` 가 진행 중인 flow 에 보이는 글 (ticket slcode-flow-self-locate, 사용자 결정 2026-12-02) — 에이전트가 자기 위치와 지금 노드의 안내를 언제든 다시 본다.
 *  첫 줄에 flow 와 노드, 그 아래는 flowText 그대로이되 노드의 guide 만 태그로 감싼다 — slcode 가 붙인 줄과 flow 가 준 안내를 가른다.
 *  노드에 닿을 때의 메시지·도구 결과는 감싸지 않는다 — 웹 flow 카드가 그 꼴을 읽는다 */
export function whereText(v: FlowView, self?: string): string {
  // 처음 한 번 글은 닿을 때 한 번만 — 다시 보이면 이미 처리한 경고가 낡은 채 남는다 (ticket slcode-orchestrate-role-switch, 사용자 2026-12-02)
  return `You are in flow ${v.flow} at [${v.node}].\n${flowText({ view: v }, self, true)}`;
}

/** 바깥 flow 로 돌아왔다 — 끝 메시지와 stop 출력이 같이 쓴다 (ticket slcode-flow-stack) */
function backText(v: FlowView): string {
  return `Back in flow ${v.flow} at [${v.node}].\n${flowText({ view: v })}`;
}

/** 메인에게 가는 메시지 — 고른 선, 지나온 스크립트·팀원 판정(실패한 스크립트는 출력 끝), 그리고 멈춘 곳의 flowText. back 은 맨 위가 끝나 이어진 바깥 flow.
 *  웹은 이 꼴을 읽어 flow 카드로 그린다 (web/app.js flowCard — 꼴을 바꾸면 같이) */
export function trailText(flow: string, t: FlowTrail, v: FlowView, back?: FlowView): string {
  const out = [t.exit === undefined ? `flow ${flow} entered at [${t.from}]` : `flow ${flow}: [${t.from}] took ${t.exit}${argText(t.args)}`];
  for (const s of t.steps) {
    if ('teammate' in s) { out.push(`[${s.node}] teammate ${s.as ? `${s.as} ` : ''}(${s.teammate}) took ${s.exit}${argText(s.args)} in ${duration(s.ms)}`); continue; }
    out.push(scriptLine(s));
    const tl = s.code !== 0 && !(s.cond && s.code !== null) ? tail(s.log) : '';
    if (tl) out.push(tl.split('\n').map((l) => `  ${l}`).join('\n'));
  }
  // 에이전트 노드의 notice(어느 스크립트가 실패해 어디로 왔는지)는 위 줄들과 같은 말이라 뺀다 — blocked 는 notice 가 곧 까닭이라 둔다
  out.push(flowText({ view: v.state === 'waiting' ? { ...v, notice: undefined } : v }));
  if (back) out.push(backText(back));
  return out.join('\n');
}

type ScriptStep = Exclude<FlowTrailStep, { teammate: string }>;
/** 스크립트 단계 한 줄 — 지나온 길과 tool 결과가 같이 쓴다. 웹 flow 카드가 읽는다 */
function scriptLine(s: ScriptStep): string {
  // 여러 줄 명령은 첫 줄과 … — 한 단계가 한 줄이어야 웹 flow 카드가 읽는다 (전문은 FLOW.yaml·출력 파일, ticket slcode-orchestrate-role-switch)
  const cmd = s.command.trim().split('\n'), shown = cmd.length > 1 ? `${cmd[0]} …` : cmd[0];
  // 조건 노드는 exit 대신 yes·no — 아니오는 실패가 아니라 갈림길이다 (사용자 2026-12-03)
  const end = s.code === null ? `killed by ${s.signal ?? 'an error'}` : s.cond ? (s.code === 0 ? 'yes' : 'no') : `exit ${s.code}`;
  return `[${s.node}] ${shown} → ${end} in ${duration(s.ms)} (output: ${s.log})`;
}

/** tool 결과 (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04) — 도구 결과와 5분 뒤 메시지가 같은 꼴. 마지막 단계의 출력 끝은 성공에도 붙인다.
 *  노드의 안내·선 목록과 남은 노드는 보이지 않는다 — tool 은 부른 노드를 떠나지 않고 첫 줄에 그 노드가 있다 (사용자 2026-12-04). 웹 tool 카드(web/app.js)가 이 꼴을 읽는다 */
export function toolText(flow: string, c: FlowCall): string {
  const lines = c.steps.map(scriptLine), n = c.steps.length;
  const out = [`flow ${flow}: [${c.from}] used tool ${c.tool}${argText(c.args)}`,
    ...(n > TOOL_SHOWN_STEPS ? [...lines.slice(0, 5), `… ${n - 10} steps`, ...lines.slice(-5)] : lines)];
  const last = c.steps.at(-1), tl = last ? tail(last.log) : '';
  if (tl) out.push(tl.split('\n').map((l) => `  ${l}`).join('\n'));
  const end = c.limit ? `tool ${c.tool} stopped after ${n} steps, the limit of one call.` : c.ok ? `tool ${c.tool} passed in ${n} step${n === 1 ? '' : 's'}.` : `tool ${c.tool} failed at [${last?.node ?? c.from}].`;
  out.push(end);
  return out.join('\n');
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** `next`·`tool` 뒤의 낱말과 stdin 글 — <flow>:<선> 하나와 인자 매핑 (사용자 결정 2026-12-03). 매핑은 둘째 낱말(한 줄 JSON) 또는 input(heredoc 의 YAML).
 *  YAML 로 읽는다 — JSON 도 YAML 이고, 긴 지시는 `|` 블록으로 셸 따옴표·JSON 이스케이프 없이 넣는다 */
export function parseExitArgs(verb: Verb, argv: string[], input?: string): ExitArgs {
  const [target, given, ...more] = argv;
  if (target === undefined) throw new Error(`${verb} needs <flow>:<name>, for example release:ok`);
  const c = target.indexOf(':');
  if (c <= 0 || c === target.length - 1) throw new Error(`'${target}' is not <flow>:<name>, for example release:ok`);
  if (more.length) throw new Error(`${verb} takes <flow>:<name> and one mapping of arguments; got '${more[0]}' after it. Put the arguments in one JSON object, or in YAML on stdin`);
  if (given !== undefined && input?.trim()) throw new Error('give the arguments either as one JSON argument or on stdin, not both');
  const text = given ?? input ?? '';
  const args: Record<string, string> = {};
  if (text.trim()) {
    let doc: unknown;
    try { doc = parseYaml(text); } catch (e) { throw new Error(`the arguments are not valid JSON or YAML: ${(e as Error).message.split('\n')[0]}`); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('the arguments must be one mapping, for example \'{"message": "fix: …"}\'');
    for (const [k, v] of Object.entries(doc)) {
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw new Error(`${k} must be text or a number; leave the key out to give no value`);
      args[k] = String(v);
    }
  }
  return { flow: target.slice(0, c), exit: target.slice(c + 1), args };
}
