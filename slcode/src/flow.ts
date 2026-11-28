// flow 실행기 (ticket slcode-flow-core, 조사 ws docs/report/slcode-loop-graph-research.md 안 A, 사용자 결정 2026-11-26~28) — 세션 하나에 진행 중인 flow 하나.
// 에이전트가 `slcode flow next [<선>]` 을 치면 그 선을 따라 스크립트 노드를 이 core 가 실행하고(판정은 종료 코드만) 다음 에이전트 노드나 끝에서 멈춘다.
// 가드레일: 스크립트는 next 안에서만, next 한 번에 노드마다 한 번(스크립트끼리의 고리는 flowDef 가 막는다), 방문 상한, 중단된 노드는 다시 돌리지 않는다.
// 디스크(세션 폴더 flow/ — 형식은 잠정, 사용자 2026-11-28): state.json 과 스크립트 출력 <seq>-<노드>.log. 정의는 start 때 통째로 state.json 에 넣는다.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findFlow, listFlows, parseFlow, type FlowDef, type FlowExit } from './flowDef.js';
import { CoreError, ERR, type FlowEntry, type FlowRun, type FlowStep, type FlowView } from './protocol.js';

/** 세션 폴더 안의 flow 폴더 */
export const FLOW_DIR = 'flow';
/** 실패한 스크립트의 출력에서 보이는 끝 줄 수 */
const TAIL_LINES = 40;
/** stop 의 SIGTERM 뒤 SIGKILL 까지 */
const STOP_GRACE_MS = 5000;

type FlowState = {
  flow: string; file: string; def: FlowDef; node: string; state: FlowView['state'];
  visits: Record<string, number>; args: Record<string, string>;
  /** 도는 스크립트 노드 — from 은 이번 next 를 친 노드(중단되면 그리로 돌아간다) */
  running?: { node: string; from: string; seq: number; pid: number; startedAt: number };
  notice?: string; seq: number; startedAt: number;
  /** 끝난 스크립트 노드 — 화면의 실행 기록 (ticket slcode-flow-status-line) */
  runs: FlowRun[];
};
export type NextArgs = { exit?: string; args: Record<string, string> };
type Result = { steps: FlowStep[]; view: FlowView };

const refuse = (msg: string): never => { throw new CoreError(ERR.flowRefused, msg); };
const live = (s: FlowState | null): s is FlowState => !!s && (s.state === 'waiting' || s.state === 'running' || s.state === 'blocked');
const exitCommand = (e: FlowExit) => `slcode flow next ${e.name}${e.args.map((a) => ` --${a} <text>`).join('')}`;
const exitList = (exits: FlowExit[]) => {
  const w = Math.max(...exits.map((e) => exitCommand(e).length));
  return exits.map((e) => `  ${exitCommand(e).padEnd(w)}   → ${e.to}${e.guide ? `: ${e.guide}` : ''}`).join('\n');
};

export class Flow {
  private st: FlowState | null = null;
  private child: ChildProcess | null = null;
  private ended: Promise<void> | null = null;
  private closed = false;
  /** onChange 는 상태를 저장할 때마다 지금 view — core 가 session.flow 로 방송한다 (ticket slcode-flow-status-line) */
  constructor(private o: { dir: string; cwd: string; stateDir: string; env: NodeJS.ProcessEnv; log: (m: string) => void; onIdle?: () => void; onChange?: (view: FlowView | null) => void }) {
    try { this.st = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { this.st = null; }
    const st = this.st, r = st?.running;
    if (st && st.state === 'running' && r) {
      // core 가 스크립트를 돌리다 죽었다 — 다시 돌리지 않는다 (쓰기가 두 번 일어나지 않게)
      const back = st.def.nodes[r.from]?.kind === 'agent';
      st.node = r.from; st.state = back ? 'waiting' : 'blocked'; st.running = undefined;
      st.notice = `${r.node} was interrupted (slcode stopped while it ran) and was not run again; it may or may not have finished. Its output is in ${this.logFile(r.seq, r.node)}.`;
      this.write(); // 아직 core 의 연결이 없다 — 화면은 붙을 때 status 로 받는다
      this.o.log(`flow ${st.flow}: ${r.node} was interrupted — back at ${st.node}`);
    }
  }

  private get stateFile() { return path.join(this.o.dir, 'state.json'); }
  private logFile(seq: number, node: string) { return path.join(this.o.dir, `${String(seq).padStart(4, '0')}-${node}.log`); }
  private write() {
    fs.mkdirSync(this.o.dir, { recursive: true });
    fs.writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(this.st));
    fs.renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }
  /** 상태가 바뀌는 곳은 모두 이리로 — 화면 방송도 여기 한 곳에서 (ticket slcode-flow-status-line) */
  private save() {
    this.write();
    this.o.onChange?.(this.view());
  }

  /** 스크립트 노드가 도는 중 — core 가 교체를 미룬다 */
  get running(): boolean { return this.st?.state === 'running'; }

  async start(name: string): Promise<Result> {
    if (live(this.st)) refuse(`flow ${this.st.flow} is in progress at [${this.st.node}]. Finish it, or end it with slcode flow stop, before starting another.`);
    const file = findFlow(this.o.cwd, this.o.stateDir, name);
    if (!file) {
      const all = listFlows(this.o.cwd, this.o.stateDir).map((f) => f.name);
      refuse(`no flow '${name}' (${all.length ? `flows: ${all.join(', ')}` : `none — add .slcode/flows/${name}/FLOW.yaml`})`);
    }
    let def: FlowDef;
    try { def = parseFlow(fs.readFileSync(file!, 'utf8'), file!); } catch (e) { return refuse((e as Error).message); }
    fs.rmSync(this.o.dir, { recursive: true, force: true });
    this.st = { flow: name, file: file!, def, node: def.start, state: 'waiting', visits: {}, args: {}, seq: 0, startedAt: Date.now(), runs: [] };
    this.o.log(`flow ${name} started (${file})`);
    return this.advance(def.start, def.start, 'start');
  }

  async next(exit: string | undefined, args: Record<string, string> = {}): Promise<Result> {
    const st = this.st;
    if (!st) return refuse('no flow is running in this session. Start one with slcode flow start <name>; slcode flow status lists them.');
    if (st.state === 'running') refuse(`[${st.node}] is still running. Wait for it, or end the flow with slcode flow stop.`);
    if (st.state === 'blocked') refuse(`the flow is blocked at [${st.node}]: ${st.notice ?? ''} Tell the user; only slcode flow stop ends this flow.`);
    if (st.state !== 'waiting') refuse(`flow ${st.flow} has ${st.state === 'ended' ? 'ended' : 'been stopped'}. slcode flow start <name> starts a new one.`);
    const node = st.def.nodes[st.node];
    if (node.kind !== 'agent') return refuse(`[${st.node}] is not an agent node`);
    let e: FlowExit | undefined;
    if (exit === undefined) {
      if (node.exits.length > 1) refuse(`[${st.node}] has ${node.exits.length} exits, so pick one:\n${exitList(node.exits)}`);
      e = node.exits[0];
    } else {
      e = node.exits.find((x) => x.name === exit);
      if (!e) refuse(`[${st.node}] has no exit '${exit}'. Exits:\n${exitList(node.exits)}`);
    }
    const missing = e!.args.filter((a) => !Object.hasOwn(args, a));
    const extra = Object.keys(args).filter((a) => !e!.args.includes(a));
    if (missing.length || extra.length) refuse(`${missing.length ? `exit ${e!.name} needs ${missing.map((a) => `--${a} <text>`).join(' ')}` : `exit ${e!.name} takes no --${extra.join(', --')}`}. Run: ${exitCommand(e!)}`);
    st.args = { ...args };
    st.notice = undefined;
    return this.advance(e!.to, st.node, e!.name);
  }

  /** to 에 들어가 스크립트 노드를 차례로 실행하고 에이전트 노드·끝·상한에서 멈춘다. from 은 이번 걸음을 시작한 노드, label 은 고른 선 */
  private async advance(to: string, from: string, label: string): Promise<Result> {
    const st = this.st!;
    const steps: FlowStep[] = [];
    for (let target = to; ;) {
      const n = st.def.nodes[target];
      if ((st.visits[target] ?? 0) >= n.maxVisits) {
        st.node = from; st.state = 'blocked';
        st.notice = `${target} reached its visit limit (${n.maxVisits}), so the flow did not enter it.`;
        break;
      }
      st.visits[target] = (st.visits[target] ?? 0) + 1;
      if (n.kind === 'agent') { st.node = target; st.state = 'waiting'; break; }
      if (n.kind === 'end') { st.node = target; st.state = 'ended'; this.o.log(`flow ${st.flow} ended`); break; }
      st.seq++;
      st.node = target; st.state = 'running';
      const step = await this.run(target, n.run, from, st.seq);
      steps.push(step);
      if (this.closed) throw new CoreError('closed', `the session closed while [${target}] ran; it was stopped and will not run again`); // running 으로 두어 다음 기동이 중단으로 처리한다
      st.runs.push({ seq: st.seq, node: target, code: step.code, ...(step.signal ? { signal: step.signal } : {}), startedAt: st.running!.startedAt, endedAt: Date.now(), log: step.log });
      st.running = undefined;
      if ((st.state as FlowView['state']) === 'stopped') break;
      if (step.code !== 0) st.notice = `${label}: ${target} failed (${step.code !== null ? `exit ${step.code}` : `killed by ${step.signal}`}), so ${n.ok} did not run.`;
      target = step.code === 0 ? n.ok : n.fail;
    }
    this.save();
    this.o.onIdle?.();
    return { steps, view: this.view()! };
  }

  private run(node: string, command: string, from: string, seq: number): Promise<FlowStep> {
    const st = this.st!;
    const log = this.logFile(seq, node);
    fs.mkdirSync(this.o.dir, { recursive: true });
    const fd = fs.openSync(log, 'a');
    const env = { ...this.o.env, ...Object.fromEntries(Object.entries(st.args).map(([k, v]) => [`ARG_${k}`, v])) };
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
        resolve({ node, command, code, ...(signal ? { signal } : {}), log, tail: tail(log) });
      };
      child.on('error', (e) => { fs.appendFileSync(log, `${e.message}\n`); finish(null, null); });
      child.on('exit', (code, signal) => finish(code, signal));
    });
  }

  status(): { view: FlowView | null; flows: FlowEntry[] } {
    return { view: this.view(), flows: listFlows(this.o.cwd, this.o.stateDir) };
  }

  async stop(): Promise<{ view: FlowView | null }> {
    const st = this.st;
    if (!live(st)) return { view: this.view() };
    st.state = 'stopped';
    st.notice = `stopped at [${st.node}]${this.child ? ' while it ran' : ''}.`;
    this.save();
    this.o.log(`flow ${st.flow} stopped at ${st.node}`);
    await this.kill();
    return { view: this.view() };
  }

  /** 세션 닫기 — 도는 스크립트를 끈다. state 는 running 으로 남아 다음 기동이 중단으로 처리한다 */
  async close(): Promise<void> {
    this.closed = true;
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

  private view(): FlowView | null {
    const st = this.st;
    if (!st) return null;
    const n = st.def.nodes[st.node], r = st.running, rn = r && st.def.nodes[r.node];
    return {
      flow: st.flow, description: st.def.description, file: st.file, node: st.node, kind: n.kind, state: st.state,
      guide: n.kind === 'agent' ? n.guide : '', ...(st.notice ? { notice: st.notice } : {}),
      exits: n.kind === 'agent' ? n.exits.map((e) => ({ name: e.name, to: e.to, args: e.args, ...(e.guide ? { guide: e.guide } : {}) })) : [],
      visits: { ...st.visits }, maxVisits: Object.fromEntries(Object.entries(st.def.nodes).map(([k, v]) => [k, v.maxVisits])),
      ...(r && rn?.kind === 'script' ? { run: { command: rn.run, seq: r.seq, startedAt: r.startedAt, log: this.logFile(r.seq, r.node) } } : {}),
      runs: [...st.runs],
    };
  }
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

/** CLI 와 FlowNext 도구가 보이는 글 — 에이전트가 읽는다 */
export function flowText(r: { steps: FlowStep[]; view: FlowView | null }): string {
  const out: string[] = [];
  for (const s of r.steps) {
    out.push(`[${s.node}] ${s.command} → ${s.code !== null ? `exit ${s.code}` : `killed by ${s.signal ?? 'an error'}`}`);
    if (s.code !== 0) {
      if (s.tail) out.push(s.tail.split('\n').map((l) => `  ${l}`).join('\n'));
      out.push(`  full output: ${s.log}`);
    }
  }
  const v = r.view;
  if (!v) return out.join('\n');
  if (v.state === 'ended') out.push(`[${v.node}] flow ${v.flow} ended.`);
  else if (v.state === 'stopped') out.push(`flow ${v.flow} was ${v.notice ?? 'stopped.'}`);
  else if (v.state === 'running') out.push(`[${v.node}] is running.`);
  else if (v.state === 'blocked') out.push(`[${v.node}] blocked: ${v.notice ?? ''} Tell the user; only slcode flow stop ends this flow.`);
  else {
    out.push(`[${v.node}] main · visit ${v.visits[v.node] ?? 0}/${v.maxVisits[v.node]}`);
    if (v.notice) out.push(v.notice);
    if (v.guide) out.push(v.guide);
    out.push(`Exits:\n${exitList(v.exits)}`);
  }
  return out.join('\n');
}

export function parseNextArgs(argv: string[]): NextArgs {
  let exit: string | undefined;
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      if (exit !== undefined) throw new Error(`next takes one exit, got '${exit}' and '${a}'`);
      exit = a;
      continue;
    }
    const eq = a.indexOf('=');
    const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
    const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (!k) throw new Error(`'${a}' is not an argument`);
    if (v === undefined) throw new Error(`--${k} needs a value`);
    if (Object.hasOwn(args, k)) throw new Error(`--${k} is given twice`);
    args[k] = v;
  }
  return { exit, args };
}
