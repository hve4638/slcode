// flow (ticket slcode-flow-core, 사용자 결정 2026-11-28) — 정의 검사, 상태 기계(선 고르기·스크립트 실행·중단·stop), 세션 안의 slcode flow.
// 팀원 노드(ticket slcode-flow-team-node)는 가짜 team 으로 단위, 가짜 codex 팀원이 턴 안에서 slcode flow next 를 치는 통합으로.
// 단위는 parseFlow·Flow 를 바로, 통합은 실제 cli.ts 와 가짜 codex 리더 (core 는 dist/coreMain.js — 빌드한 뒤에 돈다)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { familyPrompt } from '../src/prompt.ts';
import { parseFlow, listFlows, findFlow, flowAt, isFlowPath, type FlowPlugin } from '../src/flowDef.ts';
import { enterText, Flow, flowText, parseExitArgs, whereText, type FlowTeam } from '../src/flow.ts';
import { connectSession } from '../src/client.ts';
import { sockAlive } from '../src/live.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';
import { CoreError, type FlowView } from '../src/protocol.ts';
import { flowTools } from '../src/teamTools.ts';

const CLI = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = import.meta.resolve('tsx');
const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const made: string[] = [];
const tmp = (p: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); }); // /tmp 에 시험 폴더를 남기지 않는다
async function until<T>(f: () => T | Promise<T>, ms = 10000): Promise<T> {
  const t0 = Date.now();
  for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(50); }
}
const refused = (re: RegExp) => (e: unknown) => e instanceof CoreError && e.code === 'flow_refused' && re.test(e.message);

/** 보고서 예시 2 의 꼴 — 명령은 시험 폴더의 파일로 결과를 남긴다. LINT·TEST 파일이 있으면 그 단계가 실패한다 */
const SHIP = `description: 커밋·머지·끝내기
start: work
nodes:
  work:
    agent: main
    guide: 변경을 만든다.
    next:
      commit: { to: lint, args: [message], guide: lint 뒤 커밋 }
      merge:  { to: test }
      finish: done
  lint:      { run: 'echo lint >> ran; [ ! -e LINT ]', on: { ok: commit-do, fail: work } }
  commit-do: { run: 'echo "commit $ARG_message" >> ran', on: { ok: work, fail: work } }
  test:      { run: 'echo test >> ran; echo "2 failed" ; [ ! -e TEST ]', on: { ok: merge-do, fail: work } }
  merge-do:  { run: 'echo merge >> ran', on: { ok: work, fail: work } }
  done:      { end: true }
`;
function project(def = SHIP, name = 'ship') {
  const work = tmp('slcode-flow-w-');
  fs.mkdirSync(path.join(work, '.slcode', 'flows', name), { recursive: true });
  fs.writeFileSync(path.join(work, '.slcode', 'flows', name, 'FLOW.yaml'), def);
  const session = tmp('slcode-flow-s-');
  const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates in this test'); }, close: async () => {} };
  const told: { from: string; text: string }[] = [];
  const make = (o: { team?: FlowTeam; onChange?: (v: FlowView | null) => void; plugins?: FlowPlugin[]; syncWaitMs?: number; toolWaitMs?: number; toolStepLimit?: number } = {}) =>
    new Flow({ dir: path.join(session, 'flow'), cwd: work, stateDir: path.join(session, 'state'), env: process.env, log: () => {}, team: o.team ?? noTeam, plugins: () => o.plugins ?? [], tell: (from, text) => { told.push({ from, text }); }, onChange: o.onChange, syncWaitMs: o.syncWaitMs, toolWaitMs: o.toolWaitMs, toolStepLimit: o.toolStepLimit });
  const ran = () => { try { return fs.readFileSync(path.join(work, 'ran'), 'utf8').trim().split('\n'); } catch { return []; } };
  /** 메인의 select(맨 위 flow 의 선) — 곧 돌아온 답(r)과, 메인에게 할 일이 생겨 온 메시지 (사용자 결정 2026-11-29: select 는 언제나 바로 돌아온다) */
  const step = async (f: Flow, exit: string, args?: Record<string, string>) => {
    const n = told.length;
    const r = await f.next(f.status().view!.flow, exit, args);
    const m = await until(() => told[n]);
    return { r, text: m.text, from: m.from, view: f.status().view! };
  };
  return { work, session, make, ran, told, step };
}

/** 보고서 예시 1 의 두 점검을 차례로 — 커밋 메시지는 메인, 변경은 팀원 reviewer (ticket slcode-flow-team-node) */
const REVIEW = `description: 구현 → lint → 커밋 메시지 점검 → 리뷰어 점검
start: implement
nodes:
  implement: { agent: main, guide: 이슈를 구현한다., next: { next: lint } }
  lint: { run: 'echo lint >> ran; [ ! -e LINT ]', on: { ok: commit-msg, fail: implement } }
  commit-msg: { agent: main, guide: 커밋 메시지를 점검한다., next: { ok: inspect, redo: implement } }
  inspect:
    agent: team
    as: reviewer
    guide: 변경을 점검한다.
    next:
      ok: done
      redo: { to: implement, args: [reason] }
  done: { end: true }
`;
const reviewerDef = (work: string) => {
  fs.mkdirSync(path.join(work, '.slcode', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(work, '.slcode', 'agents', 'reviewer.md'), '---\ndescription: 변경을 점검한다\n---\nYou review changes.\n');
};

test('parseFlow: 예시 2 를 읽는다 — 짧은 꼴 선, 인자', () => {
  const d = parseFlow(SHIP, 'F');
  assert.equal(d.start, 'work');
  assert.equal(d.description, '커밋·머지·끝내기');
  const w = d.nodes.work;
  assert.ok(w.kind === 'agent');
  assert.deepEqual(w.next, [
    { name: 'commit', to: 'lint', args: [{ name: 'message', optional: false }], guide: 'lint 뒤 커밋' },
    { name: 'merge', to: 'test', args: [] },
    { name: 'finish', to: 'done', args: [] },
  ]);
  assert.deepEqual(d.nodes.lint, { kind: 'script', run: 'echo lint >> ran; [ ! -e LINT ]', sync: false, cond: false, tool: false, ok: 'commit-do', fail: 'work' });
  assert.deepEqual(d.nodes.done, { kind: 'end' });
});

test('parseFlow: 틀린 정의는 파일 경로와 까닭으로 거절한다', () => {
  const bad = (yaml: string, re: RegExp) => assert.throws(() => parseFlow(yaml, '/x/FLOW.yaml'), (e: Error) => e.message.startsWith('/x/FLOW.yaml: ') && re.test(e.message), yaml);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: b } }\n', /missing node 'b'/);
  bad('start: z\nnodes:\n  a: { end: true }\n', /start points to a missing node 'z'/);
  bad('start: a\nnodes:\n  a: { end: true, run: x }\n', /exactly one of agent, run, end/);
  bad('start: a\nnodes:\n  a: { agent: main, next: {} }\n', /next must map/);
  bad('start: a\nnodes:\n  a: { agent: other, next: { go: a } }\n', /agent must be main or team/);
  bad('start: a\nnodes:\n  a: { agent: main, as: reviewer, next: { go: a } }\n', /node a: unknown field 'as'/);
  bad('start: a\nnodes:\n  a: { agent: team, as: ../x, next: { go: a } }\n', /as must be a teammate definition name/);
  bad('start: a\nnodes:\n  a: { run: x, on: { ok: a } }\n', /only a tool's nodes may leave a target out/);
  bad('start: a\nnodes:\n  a: { run: x, on: { ok: b, fail: b } }\n  b: { run: y, on: { ok: a, fail: c } }\n  c: { end: true }\n', /script nodes loop without an agent node: a → b → a/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: [Bad-Name] } } }\n', /'Bad-Name' is not an argument name/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: x } } }\n', /args must be a list/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: [{ wt: [] }] } } }\n', /wt must list one or more values/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: [{ wt: [a, a] }] } } }\n', /wt lists a value twice/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: [{ a: [x], b: [y] }] } } }\n', /with one name/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: { to: a, args: [dir, dir?] } } }\n', /listed twice/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: a } }\n  b: { end: true, extra: 1 }\n', /node b: unknown field 'extra'/);
  // max-visits 칸은 없다 — 어디에 적어도 모르는 칸 (ticket slcode-orchestrate-rules, 사용자 결정 2026-12-04)
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: b } }\n  b: { end: true, max-visits: 2 }\n', /node b: unknown field 'max-visits'/);
  bad('start: a\nnodes:\n  a: { agent: main, max-visits: 2, next: { go: b } }\n  b: { end: true }\n', /node a: unknown field 'max-visits'/);
  bad('start: a\nmax-visits: 5\nnodes:\n  a: { end: true }\n', /top level: unknown field 'max-visits'/);
  bad('start: [\n', /not valid YAML/);
  // 에이전트·팀원 노드를 거치는 고리는 된다
  assert.ok(parseFlow('start: a\nnodes:\n  a: { agent: main, next: { go: b } }\n  b: { run: x, on: { ok: a, fail: a } }\n', 'F'));
  assert.ok(parseFlow('start: a\nnodes:\n  a: { agent: team, next: { go: b } }\n  b: { run: x, on: { ok: a, fail: a } }\n', 'F'));
});

// ---- tool (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04) — 스크립트 노드들을 돌리고 부른 노드로 돌아온다. 단일·여러 개·분기·반복
const TOOLS = `start: work
nodes:
  work:
    agent: main
    guide: 일한다.
    next:
      finish: done
    tool:
      one: { to: hello, args: [who?], guide: 한 단계 }
      chain: c1
      branch: has-x
      loop: count
      forever: spin
      boom: bad
      slow: nap
  hello: { run: 'echo "hello $ARG_who" >> ran' }
  c1: { run: 'echo c1 >> ran', on: { ok: c2 } }
  c2: { run: 'echo c2 >> ran; echo last-out' }
  has-x: { run: '[ -e X ]', on: { yes: x-yes, no: x-no } }
  x-yes: { run: 'echo yes >> ran' }
  x-no: { run: 'echo no >> ran' }
  count: { run: 'echo n >> cnt; [ $(wc -l < cnt) -ge 3 ]', on: { fail: count } }
  spin: { run: 'false', on: { fail: spin } }
  bad: { run: 'echo oops; exit 3', on: { ok: c2 } }
  nap: { run: 'sleep 0.6; echo woke' }
  done: { end: true }
`;

test('parseFlow: tool — 꼴은 next 와 같고, tool 의 노드는 스크립트 노드만·갈 곳을 빼도 되고·고리를 이뤄도 된다. next 의 길에는 들어가지 않는다', () => {
  const d = parseFlow(TOOLS, 'F');
  const w = d.nodes.work;
  assert.ok(w.kind === 'agent');
  assert.deepEqual(w.tool[0], { name: 'one', to: 'hello', args: [{ name: 'who', optional: true }], guide: '한 단계' });
  assert.deepEqual(w.next.map((e) => e.name), ['finish']);
  assert.deepEqual(d.nodes.hello, { kind: 'script', run: 'echo "hello $ARG_who" >> ran', sync: false, cond: false, tool: true });
  assert.deepEqual(d.nodes.spin, { kind: 'script', run: 'false', sync: false, cond: false, tool: true, fail: 'spin' });
  const bad = (yaml: string, re: RegExp) => assert.throws(() => parseFlow(yaml, 'F'), (e: Error) => re.test(e.message), yaml);
  bad('start: a\nnodes:\n  a: { agent: main }\n', /needs next or tool/);
  bad('start: a\nnodes:\n  a: { agent: main, tool: { t: a } }\n', /goes to a, which is not a script node/);
  bad('start: a\nnodes:\n  a: { agent: main, tool: { t: s } }\n  s: { run: x, on: { ok: a } }\n', /node s on\.ok goes to a, which is not a script node/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: s }, tool: { t: s } }\n  s: { run: x }\n', /node a next go goes to s, a tool's node/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: n }, tool: { t: s } }\n  n: { run: x, on: { ok: s, fail: a } }\n  s: { run: y }\n', /node n on\.ok goes to s, a tool's node/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { t: b }, tool: { t: s } }\n  b: { end: true }\n  s: { run: y }\n', /'t' is both a next and a tool/);
  bad('start: a\nnodes:\n  a: { agent: team, next: { go: b }, tool: { t: s } }\n  b: { end: true }\n  s: { run: y }\n', /tool is only for main nodes/);
  bad('start: a\nnodes:\n  a: { agent: main, tool: { t: s } }\n  s: { run: y, sync: true }\n', /a tool's node takes no sync/);
  bad('start: a\nnodes:\n  a: { agent: main, next: { go: b } }\n  b: { end: true }\n  s: { run: y }\n', /only a tool's nodes may leave a target out/);
});

test('Flow: tool — 스크립트 노드들을 돌리고 부른 노드로 돌아와 결과를 바로 준다. 방문 수·지나온 길은 그대로, 실패·한도도 같은 노드로, 동사를 잘못 고르면 맞는 동사를 알려 준다', async () => {
  const { make, ran, told, work } = project(TOOLS, 'tools');
  const f = make({ toolStepLimit: 4 });
  await f.enter('tools');
  const v0 = f.status().view!;
  assert.match(flowText({ view: v0 }), /\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next tools:finish +→ done\nTools \(each runs now and comes back to \[work\]\):\n {2}slcode flow tool tools:one \{who\?\} +한 단계\n {2}slcode flow tool tools:chain\n/);
  // ① 단일 — 빠진 ? 인자는 빈 글
  let r = await f.tool('tools', 'one', { who: 'a' });
  assert.deepEqual([r.call?.ok, r.call?.steps.map((s) => s.node), r.view.node, r.view.state], [true, ['hello'], 'work', 'waiting']);
  assert.match(flowText(r), /^flow tools: \[work\] used tool one \{"who":"a"\}\n\[hello\] echo "hello \$ARG_who" >> ran → exit 0 in \d+s \(output: .*-hello\.log\)\ntool one passed in 1 step\.$/);
  await f.tool('tools', 'one');
  // ② 여러 개 — 마지막 단계의 출력 끝은 성공에도
  r = await f.tool('tools', 'chain');
  assert.deepEqual(r.call?.steps.map((s) => s.node), ['c1', 'c2']);
  assert.match(flowText(r), /\n\[c2\] .* → exit 0 in \d+s \(output: .*\)\n {2}last-out\ntool chain passed in 2 steps\.$/);
  // ③ 분기 — 아니오는 실패가 아니다
  r = await f.tool('tools', 'branch');
  assert.deepEqual([r.call?.ok, r.call?.steps.map((s) => [s.node, s.code])], [true, [['has-x', 1], ['x-no', 0]]]);
  fs.writeFileSync(path.join(work, 'X'), '');
  assert.deepEqual((await f.tool('tools', 'branch')).call?.steps.map((s) => s.node), ['has-x', 'x-yes']);
  // ④ 반복 — fail 의 갈 곳이 있으면 실패가 아니라 이어 간다
  r = await f.tool('tools', 'loop');
  assert.deepEqual([r.call?.ok, r.call?.steps.map((s) => s.node)], [true, ['count', 'count', 'count']]);
  // 한도 — 그 호출만 실패하고 돌아온다
  r = await f.tool('tools', 'forever');
  assert.deepEqual([r.call?.ok, r.call?.limit, r.call?.steps.length, r.view.state], [false, true, 4, 'waiting']);
  assert.match(flowText(r), /\ntool forever stopped after 4 steps, the limit of one call\.$/);
  // 실패 — 갈 곳이 없는 실패에서 끝나고 출력 끝을 보인다
  r = await f.tool('tools', 'boom');
  assert.equal(r.call?.ok, false);
  assert.match(flowText(r), /\n\[bad\] echo oops; exit 3 → exit 3 in \d+s \(output: .*\)\n {2}oops\ntool boom failed at \[bad\]\.$/);
  const v = f.status().view!;
  assert.deepEqual([v.node, v.state, v.trail, v.call, v.notice], ['work', 'waiting', undefined, undefined, undefined], '지나온 길·notice 를 건드리지 않는다');
  assert.equal(v.runs.length, 1 + 1 + 2 + 2 + 2 + 3 + 4 + 1, '단계는 지난 실행에 남는다');
  assert.deepEqual(ran(), ['hello a', 'hello ', 'c1', 'c2', 'no', 'yes']);
  assert.deepEqual(told, [], 'tool 은 메시지를 보내지 않는다');
  await assert.rejects(f.next('tools', 'one'), refused(/^\[work\] has no next 'one'; one is a tool\. Run: slcode flow tool tools:one \{who\?\}$/));
  await assert.rejects(f.tool('tools', 'finish'), refused(/^\[work\] has no tool 'finish'; finish is a next\. Run: slcode flow next tools:finish$/));
  await assert.rejects(f.tool('tools', 'one', { x: '1' }), refused(/tool one takes no x/));
  await assert.rejects(f.tool('other', 'one'), refused(/no flow other in this session/));
  await f.close();
});

test('Flow: tool 이 기다리는 상한을 넘으면 먼저 답하고 결과는 메시지로 — 도는 동안 next·tool 은 거절, leave 는 스크립트를 끄고 멈춘다', async () => {
  const { make, told } = project(TOOLS, 'tools');
  const f = make({ toolWaitMs: 100 });
  await f.enter('tools');
  const r = await f.tool('tools', 'slow');
  assert.deepEqual([r.wait, r.tool, r.call, r.view.state], [true, 'slow', undefined, 'running']);
  assert.equal(flowText(r), '[work] tool slow is still running. Its result comes to this session as a message. End your turn now.');
  assert.equal(f.status().view!.call?.tool, 'slow');
  await assert.rejects(f.next('tools', 'finish'), refused(/\[work\] is still running tool slow\./));
  await assert.rejects(f.tool('tools', 'one'), refused(/is still running tool slow/));
  const m = await until(() => told[0]);
  assert.equal(m.from, 'flow:tools');
  assert.match(m.text, /^flow tools: \[work\] used tool slow\n\[nap\] sleep 0\.6; echo woke → exit 0 in \d+s \(output: .*\)\n {2}woke\ntool slow passed in 1 step\.$/);
  assert.equal(f.status().view!.state, 'waiting');
  // leave — 도는 tool 을 끈다. 결과도 메시지도 없다
  const g = make();
  const p = g.tool('tools', 'slow');
  await until(() => g.running);
  const left = await g.leave();
  assert.equal(left.view!.state, 'stopped');
  const pr = await p;
  assert.deepEqual([pr.call, pr.wait, pr.view.state], [undefined, undefined, 'stopped']);
  assert.equal(told.length, 1);
});

test('slcode flow tool·FlowTool: 세션 안에서 tool 을 쓰면 결과가 곧 출력으로 오고, 실패하면 종료 코드 1(도구는 isError), 동사를 잘못 고르면 종료 코드 2 (ticket slcode-flow-next-tool)', { timeout: 60000 }, async (t) => {
  const dir = tmp('slcode-flowi-');
  const { work } = project(TOOLS, 'tools');
  const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout!.setEncoding('utf8');
  await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const sock = new EventLog(corePaths(dir).sessionsDir, m).sockPath;
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (await sockAlive(sock)) { const c = await connectSession(sock); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); }
  });
  const id = m.id;
  assert.equal((await cli(dir, id, ['flow', 'enter', 'tools'])).code, 0);
  const one = await cli(dir, id, ['flow', 'tool', 'tools:one', '{"who": "cli"}']);
  assert.equal(one.code, 0, one.err);
  assert.match(one.out, /^flow tools: \[work\] used tool one \{"who":"cli"\}\n\[hello\] .* → exit 0 in \d+s \(output: .*\)\ntool one passed in 1 step\.\n$/);
  const boom = await cli(dir, id, ['flow', 'tool', 'tools:boom']);
  assert.equal(boom.code, 1, '실패한 tool 은 종료 코드 1');
  assert.match(boom.out, /\n {2}oops\ntool boom failed at \[bad\]\./);
  const wrong = await cli(dir, id, ['flow', 'next', 'tools:one']);
  assert.equal(wrong.code, 2); assert.match(wrong.err, /one is a tool\. Run: slcode flow tool tools:one \{who\?\}/);
  const [enter, , tool, leave, status] = flowTools({ cli: path.resolve(import.meta.dirname, '..', 'dist', 'cli.js'), env: baseEnv(dir, { SLCODE_SESSION_ID: id }) as NodeJS.ProcessEnv, cwd: work });
  const ok = await tool.handler({ tool: 'tools:chain' }, {});
  assert.equal(ok.isError, undefined); assert.match(ok.content[0].text, /\n {2}last-out\ntool chain passed in 2 steps\./);
  const bad = await tool.handler({ tool: 'tools:boom' }, {});
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /tool boom failed at \[bad\]/);
  assert.match((await status.handler({}, {})).content[0].text, /^You are in flow tools at \[work\]\.\n\[work\] main\n/);
  assert.equal(fs.readFileSync(path.join(work, 'ran'), 'utf8'), 'hello cli\nc1\nc2\n');
  assert.equal((await leave.handler({}, {})).content[0].text, 'flow tools was left at [work].');
  assert.match((await enter.handler({ flow: 'tools' }, {})).content[0].text, /^<slcode-flow-enter:tools>\n\[work\] main\n/);
});

test('listFlows·findFlow: 폴더에서 위로, 그다음 상태 폴더 — 가까운 것이 이기고 틀린 파일은 error 로 보인다', () => {
  const root = tmp('slcode-flow-l-'), sub = path.join(root, 'a', 'b'), state = path.join(root, 'state');
  const put = (dir: string, name: string, text: string) => { fs.mkdirSync(path.join(dir, name), { recursive: true }); fs.writeFileSync(path.join(dir, name, 'FLOW.yaml'), text); };
  put(path.join(root, '.slcode', 'flows'), 'ship', 'description: far\nstart: a\nnodes:\n  a: { end: true }\n');
  put(path.join(sub, '.slcode', 'flows'), 'ship', 'description: near\nstart: a\nnodes:\n  a: { end: true }\n');
  put(path.join(state, 'flows'), 'global', 'start: a\nnodes: 3\n');
  const l = listFlows(sub, state);
  assert.deepEqual(l.map((f) => [f.name, f.description]), [['global', ''], ['ship', 'near']]);
  assert.match(l[0].error!, /nodes must be a mapping/);
  assert.equal(findFlow(sub, state, 'ship'), path.join(sub, '.slcode', 'flows', 'ship', 'FLOW.yaml'));
  assert.equal(findFlow(sub, state, 'none'), null);
  assert.equal(findFlow(sub, state, '../ship'), null);
});

test('hidden: 목록에는 hidden 으로 실리고 세션 지시의 flow 목록에서는 빠진다 — 팀과 상관없이 모든 세션에, true 만 받는다 (ticket slcode-builtin-orchestrate, 사용자 2026-12-01)', () => {
  const root = tmp('slcode-flow-h-'), state = path.join(root, 'state');
  const put = (name: string, text: string) => { fs.mkdirSync(path.join(root, '.slcode', 'flows', name), { recursive: true }); fs.writeFileSync(path.join(root, '.slcode', 'flows', name, 'FLOW.yaml'), text); };
  put('lead', 'description: talk and hand work out\nstart: a\nnodes:\n  a: { end: true }\n');
  put('plain', 'start: a\nnodes:\n  a: { end: true }\n');
  put('work', 'description: one task\nhidden: true\nstart: a\nnodes:\n  a: { end: true }\n');
  put('broken', 'start: a\nnodes: 3\n');
  const l = listFlows(root, state);
  assert.deepEqual(l.map((f) => [f.name, f.hidden]), [['broken', undefined], ['lead', undefined], ['plain', undefined], ['work', true]]);
  assert.throws(() => parseFlow('hidden: false\nstart: a\nnodes:\n  a: { end: true }\n', 'F'), /F: top level: hidden must be true/);
  const shown = l.filter((f) => !f.hidden && !f.error);
  for (const team of [true, false]) {
    const p = familyPrompt({ team, leader: null, options: null, tools: false, flows: shown });
    assert.match(p, /# slcode flows\n.*slcode flow enter <name>.*\n- lead: talk and hand work out\n- plain$/m, `team ${team}`);
    assert.doesNotMatch(p, /- work|- broken/);
  }
  assert.doesNotMatch(familyPrompt({ team: false, leader: null, options: null, tools: false, flows: [] }), /slcode flows/);
});

test('listFlows·findFlow: 플러그인 flow — repo·상태 폴더 다음, 플러그인끼리는 준 순서. 앞머리 없이 가까운 것이 이기고 목록에 plugin (ticket slcode-flow-plugin)', () => {
  const root = tmp('slcode-flow-p-'), work = path.join(root, 'work'), state = path.join(root, 'state');
  const put = (dir: string, name: string, desc: string) => { fs.mkdirSync(path.join(dir, name), { recursive: true }); fs.writeFileSync(path.join(dir, name, 'FLOW.yaml'), `description: ${desc}\nstart: a\nnodes:\n  a: { end: true }\n`); };
  const plugins = [{ name: 'superlite', dir: path.join(root, 'p1') }, { name: 'other', dir: path.join(root, 'p2') }];
  put(path.join(plugins[0].dir, 'flows'), 'submit', 'from superlite');
  put(path.join(plugins[0].dir, 'flows'), 'release', 'from superlite');
  put(path.join(plugins[1].dir, 'flows'), 'submit', 'from other');
  put(path.join(plugins[1].dir, 'flows'), 'tidy', 'from other');
  put(path.join(work, '.slcode', 'flows'), 'release', 'from repo');
  put(path.join(state, 'flows'), 'tidy', 'from state');
  fs.mkdirSync(work, { recursive: true });
  const l = listFlows(work, state, plugins);
  assert.deepEqual(l.map((f) => [f.name, f.description, f.plugin]), [['release', 'from repo', undefined], ['submit', 'from superlite', 'superlite'], ['tidy', 'from state', undefined]]);
  assert.equal(findFlow(work, state, 'submit', plugins), path.join(plugins[0].dir, 'flows', 'submit', 'FLOW.yaml'));
  assert.equal(findFlow(work, state, 'release', plugins), path.join(work, '.slcode', 'flows', 'release', 'FLOW.yaml'));
  assert.equal(findFlow(work, state, 'submit'), null, '플러그인을 주지 않으면 보지 않는다');
});

test('parseFlow: 선의 인자 — 이름 · 이름? · { 이름: [값] } · { 이름?: [값] } (ticket slcode-orchestrate-role-switch 사용자 결정 2026-12-03)', () => {
  const d = parseFlow('start: a\nnodes:\n  a:\n    agent: main\n    next:\n      go:\n        to: a\n        args: [name, dir?, { wt?: [squash, no-ff] }, { n: [1, 2] }]\n', 'F');
  assert.ok(d.nodes.a.kind === 'agent');
  assert.deepEqual(d.nodes.a.next[0].args, [
    { name: 'name', optional: false }, { name: 'dir', optional: true },
    { name: 'wt', optional: true, choices: ['squash', 'no-ff'] }, { name: 'n', optional: false, choices: ['1', '2'] },
  ]);
});

test('parseExitArgs: <flow>:<선> 과 인자 매핑 하나 — 둘째 낱말(한 줄 JSON) 또는 stdin 의 YAML. 값은 글로 (사용자 결정 2026-12-03)', () => {
  assert.deepEqual(parseExitArgs('next', ['ship:commit', '{"message": "fix: a b", "x": -1, "y": true}']), { flow: 'ship', exit: 'commit', args: { message: 'fix: a b', x: '-1', y: 'true' } });
  assert.deepEqual(parseExitArgs('next', ['ship:finish']), { flow: 'ship', exit: 'finish', args: {} });
  assert.deepEqual(parseExitArgs('next', ['ship:finish', '']), { flow: 'ship', exit: 'finish', args: {} });
  // heredoc — 따옴표·여러 줄을 그대로
  const yaml = `name: fix-login\ninstructions: |\n  "따옴표" 와 'apostrophe'\n  둘째 줄\n`;
  assert.deepEqual(parseExitArgs('next', ['o:worker'], yaml).args, { name: 'fix-login', instructions: `"따옴표" 와 'apostrophe'\n둘째 줄\n` });
  assert.deepEqual(parseExitArgs('next', ['o:worker'], '{"name": "a"}').args, { name: 'a' }, 'stdin 의 JSON 도 된다');
  assert.throws(() => parseExitArgs('next', []), /needs <flow>:<name>/);
  assert.throws(() => parseExitArgs('next', ['commit']), /'commit' is not <flow>:<name>/);
  assert.throws(() => parseExitArgs('next', [':commit']), /not <flow>:<name>/);
  assert.throws(() => parseExitArgs('next', ['ship:']), /not <flow>:<name>/);
  assert.throws(() => parseExitArgs('next', ['a:b', '{}', 'c']), /one mapping of arguments; got 'c'/);
  assert.throws(() => parseExitArgs('next', ['a:b', '{"m": 1}'], 'm: 2'), /not both/);
  assert.throws(() => parseExitArgs('next', ['a:b', '--m']), /must be one mapping/);
  assert.throws(() => parseExitArgs('next', ['a:b', '{"m": [1]}']), /m must be text or a number/);
  assert.throws(() => parseExitArgs('next', ['a:b', '{"m": null}']), /m must be text or a number; leave the key out/);
  assert.throws(() => parseExitArgs('next', ['a:b', '{"m": 1, "m": 2}']), /not valid JSON or YAML/);
});

test('isFlowPath·flowAt: / 가 있거나 .yaml 이면 경로 — 이름은 FLOW.yaml 의 폴더, 아니면 확장자를 뺀 파일 (ticket slcode-flow-stack)', () => {
  assert.deepEqual(['ship', './ship', '/a/b', 'x.yaml', 'x.YML', 'ship.v2'].map(isFlowPath), [false, true, true, true, true, false]);
  const d = tmp('slcode-flow-p-');
  fs.mkdirSync(path.join(d, 'fix-loop')); fs.writeFileSync(path.join(d, 'fix-loop', 'FLOW.yaml'), 'start: a\nnodes:\n  a: { end: true }\n');
  fs.writeFileSync(path.join(d, 'quick.yaml'), 'start: a\nnodes:\n  a: { end: true }\n');
  fs.writeFileSync(path.join(d, 'bad name.yaml'), '');
  assert.deepEqual(flowAt(path.join(d, 'fix-loop')), { name: 'fix-loop', file: path.join(d, 'fix-loop', 'FLOW.yaml') });
  assert.deepEqual(flowAt(path.join(d, 'fix-loop', 'FLOW.yaml')), { name: 'fix-loop', file: path.join(d, 'fix-loop', 'FLOW.yaml') });
  assert.deepEqual(flowAt(path.join(d, 'quick.yaml')), { name: 'quick', file: path.join(d, 'quick.yaml') });
  assert.throws(() => flowAt(path.join(d, 'none.yaml')), /no flow file/);
  assert.throws(() => flowAt(d), /no FLOW\.yaml in/);
  assert.throws(() => flowAt(path.join(d, 'bad name.yaml')), /'bad name' is not a usable flow name/);
});

test('Flow: 선을 고르면 곧 돌아오고, 그 길의 스크립트를 실행해 다음 에이전트 노드에서 멈추면 지나온 길을 메인에게 메시지로. 맨 위가 아닌 flow 의 선은 거절, 인자는 ARG_<이름>, 실패하면 ok 쪽은 돌지 않는다', async () => {
  const { work, session, make, ran, step } = project();
  const f = make();
  const s = await f.enter('ship');
  assert.equal(s.wait, undefined, '처음이 에이전트 노드면 그 안내를 곧 준다');
  assert.equal(s.view.node, 'work'); assert.equal(s.view.state, 'waiting');
  assert.match(flowText(s), /^\[work\] main\n변경을 만든다\.\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next ship:commit \{message\} {3}→ lint: lint 뒤 커밋\n {2}slcode flow next ship:merge {14}→ test\n {2}slcode flow next ship:finish {13}→ done$/);
  await assert.rejects(f.enter('ship'), refused(/flow ship is already in progress in this session \(at \[work\]\); a flow cannot be entered on top of itself\./));
  await assert.rejects(f.next('other', 'commit'), refused(/^no flow other in this session; the current flow is ship\. \[work\] of ship:\nNext \(.*\):\n {2}slcode flow next ship:commit/));
  await assert.rejects(f.next('ship', 'push'), refused(/no next 'push'/));
  await assert.rejects(f.next('ship', 'commit'), refused(/next commit needs message\. Arguments: \{message\} \(a key with \? may be left out\)\. Run: slcode flow next ship:commit \{message\}/));
  await assert.rejects(f.next('ship', 'merge', { force: '1' }), refused(/next merge takes no force/));
  assert.deepEqual(ran(), [], '거절은 아무것도 실행하지 않는다');

  const c = await step(f, 'commit', { message: "it's done" });
  assert.deepEqual([c.r.decided, c.r.wait, c.r.view.node], ['commit', true, 'work']);
  assert.equal(flowText(c.r), '[work] took commit. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.');
  assert.equal(c.from, 'flow:ship');
  assert.match(c.text, /^flow ship: \[work\] took commit \{"message":"it's done"\}\n\[lint\] echo lint >> ran; \[ ! -e LINT \] → exit 0 in \d+s \(output: .*0001-lint\.log\)\n\[commit-do\] .* → exit 0 in \d+s \(output: .*0002-commit-do\.log\)\n\[work\] main\n변경을 만든다\.\nNext \(the flow moves on only when you take one\):\n/);
  assert.ok(c.text.includes(`(output: ${path.join(session, 'flow', '0001-lint.log')})`));
  assert.deepEqual(ran(), ['lint', "commit it's done"]);
  assert.equal(c.view.node, 'work');
  assert.equal(fs.readFileSync(path.join(session, 'flow', '0001-lint.log'), 'utf8'), '', 'lint 의 출력 파일');

  fs.writeFileSync(path.join(work, 'TEST'), '');
  const m = await step(f, 'merge');
  assert.equal(m.view.notice, 'merge: test failed (exit 1), so merge-do did not run.');
  assert.ok(!ran().includes('merge'));
  assert.match(m.text, /^flow ship: \[work\] took merge\n\[test\] echo test >> ran; echo "2 failed" ; \[ ! -e TEST \] → exit 1 in \d+s \(output: .*0003-test\.log\)\n {2}2 failed\n\[work\] main\n변경을 만든다\.\n/, '실패한 스크립트는 출력 끝을 붙이고, 같은 말인 notice 는 뺀다');

  const disk = JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8'));
  assert.equal(disk.seq, 3); assert.equal(disk.stack.length, 1);
  const [st] = disk.stack;
  assert.equal(st.flow, 'ship'); assert.equal(st.node, 'work'); assert.equal(st.state, 'waiting'); assert.equal(st.def.start, 'work');
  assert.equal(st.visits, undefined, '방문 수를 적지 않는다');
  assert.equal(st.trail, undefined, '보낸 길은 비운다');

  const d = await step(f, 'finish');
  assert.equal(d.view.state, 'ended');
  assert.equal(d.text, 'flow ship: [work] took finish\n[done] flow ship ended.');
  await assert.rejects(f.next('ship', 'finish'), refused(/has ended/));
  const again = await f.enter('ship');
  assert.equal(again.view.node, 'work', '끝난 flow 뒤에는 새로 시작한다');
  assert.ok(!fs.existsSync(path.join(session, 'flow', '0001-lint.log')), 'start 가 지난 출력을 비운다');
});

test('Flow: 같은 노드에 몇 번을 들어가도 막지 않는다 — 방문 한도가 없다 (ticket slcode-orchestrate-rules)', async () => {
  const { work, make, ran, step } = project();
  fs.writeFileSync(path.join(work, 'LINT'), '');
  const f = make();
  await f.enter('ship');
  for (let i = 0; i < 25; i++) {
    const r = await step(f, 'commit', { message: `c${i}` });
    assert.equal(r.view.state, 'waiting'); assert.equal(r.view.node, 'work');
  }
  assert.equal(ran().length, 25);
});

test('Flow: 상태를 저장할 때마다 onChange 에 view — 도는 스크립트는 run, 끝난 스크립트는 runs 에 쌓이고 state.json 에도 남는다 (화면 방송)', async () => {
  const { work, session, make, step } = project();
  const seen: (FlowView | null)[] = [];
  const f = make({ onChange: (v) => seen.push(v) });
  const s = await f.enter('ship');
  assert.equal(s.view.description, '커밋·머지·끝내기');
  assert.deepEqual(s.view.runs, []); assert.equal(s.view.run, undefined);
  assert.deepEqual(seen.map((v) => [v!.node, v!.state]), [['work', 'waiting']], 'start 에 한 번');
  seen.length = 0;
  fs.writeFileSync(path.join(work, 'TEST'), '');
  const t0 = Date.now();
  const m = await step(f, 'merge');
  // test 가 시작할 때(running, run 있음) 한 번, work 에 돌아와 멈출 때 한 번
  assert.deepEqual(seen.map((v) => [v!.node, v!.state]), [['test', 'running'], ['work', 'waiting']]);
  const run = seen[0]!.run!;
  assert.match(run.command, /^echo test >> ran;/);
  assert.equal(run.seq, 1); assert.equal(run.log, path.join(session, 'flow', '0001-test.log'));
  assert.ok(run.startedAt >= t0);
  assert.equal(seen[1]!.run, undefined);
  { const { trail, ...rest } = seen[1]!; assert.deepEqual(rest, m.view); assert.deepEqual(trail?.steps.map((s) => s.node), ['test'], '멈춘 순간의 방송에는 지나온 길 전체'); }
  const [r] = m.view.runs;
  assert.deepEqual({ ...r, startedAt: 0, endedAt: 0 }, { seq: 1, node: 'test', code: 1, startedAt: 0, endedAt: 0, log: run.log });
  assert.equal(r.startedAt, run.startedAt); assert.ok(r.endedAt >= r.startedAt);
  // 스크립트 둘을 이어 가면 각각 시작할 때 방송하고 runs 는 순서대로
  seen.length = 0;
  const c = await step(f, 'commit', { message: 'a' });
  assert.deepEqual(seen.map((v) => [v!.node, v!.state, v!.runs.length]), [['lint', 'running', 1], ['commit-do', 'running', 2], ['work', 'waiting', 3]]);
  assert.deepEqual(seen.map((v) => v!.trail && [v!.trail.from, v!.trail.exit, ...v!.trail.steps.map((s) => s.node)]), [['work', 'commit'], ['work', 'commit', 'lint'], ['work', 'commit', 'lint', 'commit-do']], '지나온 길은 도는 동안 view.trail 에, 멈춘 순간의 방송에는 전체');
  assert.equal(c.view.trail, undefined, '메인에게 보낸 뒤의 view 에는 없다');
  assert.deepEqual(c.view.runs.map((x) => [x.seq, x.node, x.code]), [[1, 'test', 1], [2, 'lint', 0], [3, 'commit-do', 0]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8')).stack[0].runs, c.view.runs, '디스크에도');
  // 다시 띄운 Flow 도 같은 기록을 보인다. 중단 처리 없는 기동은 방송하지 않는다
  const again: unknown[] = [];
  assert.deepEqual(make({ onChange: (v) => again.push(v) }).status().view!.runs, c.view.runs);
  assert.deepEqual(again, []);
  seen.length = 0;
  await f.leave();
  assert.deepEqual(seen.map((v) => v!.state), ['stopped']);
});

test('Flow: core 가 스크립트를 돌리다 죽었으면 다시 돌리지 않고 select 를 친 에이전트 노드로 돌아가 알린다', async () => {
  const { session, make, ran } = project();
  const f = make();
  await f.enter('ship');
  const saved = JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8')), st = saved.stack[0];
  // commit-do 가 도는 중에 죽은 꼴
  Object.assign(st, { node: 'commit-do', state: 'running', running: { node: 'commit-do', from: 'work', seq: 2, pid: 0, startedAt: Date.now() }, trail: { from: 'work', exit: 'commit', args: { message: 'a' }, steps: [] } });
  fs.writeFileSync(path.join(session, 'flow', 'state.json'), JSON.stringify({ ...saved, seq: 2 }));
  const g = make();
  const v = g.status().view!;
  assert.equal(v.node, 'work'); assert.equal(v.state, 'waiting');
  assert.match(v.notice!, /^commit-do was interrupted \(slcode stopped while it ran\) and was not run again; it may or may not have finished\. Its output is in .*0002-commit-do\.log\.$/);
  assert.deepEqual(ran(), []);
  const [disk] = JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8')).stack;
  assert.equal(disk.state, 'waiting', '디스크에도');
  assert.equal(disk.trail, undefined, '끊긴 길은 버린다');
  assert.equal(g.status().flows[0].name, 'ship');
});

test('Flow: 읽을 수 없는 state.json(다른 꼴 번호·옛 꼴·깨진 JSON)은 그 flow 를 blocked 로 보이고 leave 만 받는다 — 죽지 않고, leave 뒤 다시 enter 한다 (ticket flow-old-state-crash)', async () => {
  const { session, make } = project();
  await make().enter('ship');
  const file = path.join(session, 'flow', 'state.json');
  // 0.11 이 쓴 꼴 — 꼴 번호가 없고, 에이전트 노드에 next·tool 대신 exits, runs 대신 visits
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.format, 1);
  delete saved.format;
  const st = saved.stack[0];
  for (const n of Object.values(st.def.nodes) as Record<string, unknown>[]) if (n.kind === 'agent') { n.exits = n.next; delete n.next; delete n.tool; }
  delete st.runs; st.visits = { work: 1 };
  const old = JSON.stringify(saved);
  fs.writeFileSync(file, old);

  const f = make();
  const v = f.status().view!;
  assert.equal(v.flow, 'ship'); assert.equal(v.node, 'unreadable'); assert.equal(v.state, 'blocked');
  assert.match(v.notice!, /^this slcode cannot read the saved state of flow ship \(.*state\.json\); another slcode version wrote it, or it is damaged\. Leave it with slcode flow leave, then enter the flow again with slcode flow enter ship; it starts from the beginning\.$/);
  assert.match(whereText(v), /^You are in flow ship at \[unreadable\]\.\n\[unreadable\] blocked: this slcode cannot read .* Tell the user; only slcode flow leave ends this flow\.$/);
  await assert.rejects(f.next('ship', 'commit', { message: 'a' }), refused(/blocked at \[unreadable\]: this slcode cannot read/));
  await assert.rejects(f.tool('ship', 'x'), refused(/blocked at \[unreadable\]/));
  await assert.rejects(f.enter('ship'), refused(/^flow ship is blocked at \[unreadable\]/));
  assert.equal(fs.readFileSync(file, 'utf8'), old, 'leave 전에는 디스크를 건드리지 않는다 — 다시 떠도 같은 자리');

  const left = await f.leave();
  assert.equal(left.view!.state, 'stopped');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).format, 1, 'leave 가 읽을 수 있는 꼴로 쓴다');
  assert.equal((await f.enter('ship')).view.node, 'work', '다시 들어간다');

  // 깨진 JSON — 이름을 모른다
  fs.writeFileSync(file, '{ not json');
  const g = make();
  assert.equal(g.status().view!.flow, 'unknown'); assert.equal(g.status().view!.state, 'blocked');
  assert.equal((await g.leave()).view!.state, 'stopped');
  // 다른 꼴 번호
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(old), format: 99 }));
  assert.equal(make().status().view!.node, 'unreadable');
});

test('Flow: stop 은 도는 스크립트 그룹을 끄고 그 뒤 노드로 넘어가지 않으며 메시지도 보내지 않는다. 시작 노드가 스크립트면 start 는 곧 돌아오고 이어 실행한다', { timeout: 20000 }, async () => {
  const def = `start: wait
nodes:
  wait: { run: 'sleep 30 & wait', on: { ok: after, fail: after } }
  after: { run: 'echo after >> ran', on: { ok: work, fail: work } }
  work: { agent: main, next: { done: end } }
  end: { end: true }
`;
  const { make, ran, told } = project(def, 'slow');
  const f = make();
  const s0 = await f.enter('slow');
  assert.equal(s0.wait, true);
  assert.equal(flowText(s0), 'flow slow entered at [wait]. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.');
  await until(() => f.running);
  const pid = JSON.parse(fs.readFileSync(path.join((f as unknown as { o: { dir: string } }).o.dir, 'state.json'), 'utf8')).stack[0].running.pid;
  await assert.rejects(f.next('slow', 'done'), refused(/\[wait\] is still running/));
  const t0 = Date.now();
  const s = await f.leave();
  assert.ok(Date.now() - t0 < 4000, 'SIGTERM 으로 바로 꺼진다');
  assert.equal(s.view!.state, 'stopped');
  await until(() => f.status().view!.runs.length === 1);
  assert.deepEqual(f.status().view!.runs.map((x) => [x.node, x.code, x.signal]), [['wait', null, 'SIGTERM']]);
  assert.equal(f.status().view!.state, 'stopped');
  assert.deepEqual(ran(), [], 'after 는 돌지 않았다');
  assert.deepEqual(told, [], '메인이 스스로 멈춘 flow 는 메시지를 보내지 않는다');
  assert.throws(() => process.kill(-pid, 0), '그룹이 비었다');
  assert.equal(f.running, false);
});

// ---- 스택 (ticket slcode-flow-stack, 사용자 결정 2026-11-29)
const ORCH = `description: 오래 도는 오케스트레이션
start: delegate
nodes:
  delegate: { agent: main, guide: 다음 ticket 을 맡긴다., next: { ok: delegate, done: wrap } }
  wrap: { end: true }
`;
const HOTFIX = `start: build
nodes:
  build: { agent: main, guide: 판을 만든다., next: { ok: test } }
  test: { run: 'echo hotfix-test >> ran', on: { ok: done, fail: build } }
  done: { end: true }
`;
test('Flow: 스택 — 메인 노드에서 기다릴 때의 start 는 위에 쌓이고, 맨 위가 끝나면 빠지고 바깥이 그 노드에서 이어진다. 바깥 flow 이름의 선은 거절한다', async () => {
  const { work, session, make, told, step, ran } = project(ORCH, 'orch');
  const hot = path.join(work, 'tmp-flows', 'hotfix.yaml');
  fs.mkdirSync(path.dirname(hot)); fs.writeFileSync(hot, HOTFIX);
  const seen: (FlowView | null)[] = [];
  const f = make({ onChange: (v) => seen.push(v) });
  assert.deepEqual((await f.enter('orch')).view.outer, []);
  const h = await f.enter(hot);
  assert.equal(h.view.flow, 'hotfix'); assert.equal(h.view.file, hot);
  assert.deepEqual(h.view.outer, [{ flow: 'orch', node: 'delegate' }]);
  assert.match(flowText(h), /^\[build\] main\n판을 만든다\.\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next hotfix:ok {3}→ test\nWhen hotfix ends or is left, flow orch resumes at \[delegate\]\.$/);
  // status 의 글 (ticket slcode-flow-self-locate) — flow 와 노드 한 줄, 그 아래 지금까지의 글. 안내만 태그로 감싼다
  assert.equal(whereText(h.view), 'You are in flow hotfix at [build].\n[build] main\n<slcode-guide-message>\n판을 만든다.\n</slcode-guide-message>\nNext (the flow moves on only when you take one):\n  slcode flow next hotfix:ok   → test\nWhen hotfix ends or is left, flow orch resumes at [delegate].');
  // 안내가 보이지 않는 상태(스크립트가 도는 중)나 안내가 없는 노드에는 태그가 없다
  assert.equal(whereText({ ...h.view, state: 'running' }), 'You are in flow hotfix at [build].\n[build] is running. The result comes to this session as a message.\nWhen hotfix ends or is left, flow orch resumes at [delegate].');
  assert.equal(whereText({ ...h.view, guide: '' }), `You are in flow hotfix at [build].\n${flowText({ view: { ...h.view, guide: '' } })}`);
  const disk = JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8'));
  assert.deepEqual(disk.stack.map((x: { flow: string; node: string }) => [x.flow, x.node]), [['orch', 'delegate'], ['hotfix', 'build']]);
  await assert.rejects(f.enter('orch'), refused(/flow orch is already in progress in this session \(at \[delegate\]\)/));
  // 바깥 flow 에 대고 친 선 — 맨 위에도 ok 가 있지만 타지 않는다
  await assert.rejects(f.next('orch', 'ok'), refused(/^flow orch waits at \[delegate\] under flow hotfix; it resumes when hotfix ends or is left\. \[build\] of hotfix:\nNext \(.*\):\n {2}slcode flow next hotfix:ok/));
  assert.equal(f.status().view!.flow, 'hotfix');
  seen.length = 0;
  const r = await step(f, 'ok');
  assert.equal(r.from, 'flow:hotfix');
  assert.match(r.text, /^flow hotfix: \[build\] took ok\n\[test\] echo hotfix-test >> ran → exit 0 in \d+s \(output: .*0001-test\.log\)\n\[done\] flow hotfix ended\.\nBack in flow orch at \[delegate\]\.\n\[delegate\] main\n다음 ticket 을 맡긴다\.\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next orch:ok {5}→ delegate\n {2}slcode flow next orch:done {3}→ wrap$/);
  assert.deepEqual(seen.map((v) => [v!.flow, v!.state, v!.outer.length]), [['hotfix', 'running', 1], ['hotfix', 'ended', 1], ['orch', 'waiting', 0]], '빠지는 flow 의 마지막 view, 그다음 바깥');
  assert.deepEqual(seen[1]!.trail?.steps.map((x) => x.node), ['test']);
  assert.equal(r.view.flow, 'orch'); assert.deepEqual(r.view.outer, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(session, 'flow', 'state.json'), 'utf8')).stack.map((x: { flow: string }) => x.flow), ['orch']);
  assert.ok(fs.existsSync(path.join(session, 'flow', '0001-test.log')), '빠진 flow 의 출력은 남는다 — 메시지의 경로가 열린다');
  // 다시 쌓고 stop — 메시지 없이 stop 결과의 resumed 로 돌아온다
  await f.enter(hot);
  const n = told.length;
  seen.length = 0;
  const s = await f.leave();
  assert.equal(s.view!.state, 'stopped'); assert.equal(s.resumed!.flow, 'orch');
  assert.match(flowText(s), /^flow hotfix was left at \[build\]\.\nBack in flow orch at \[delegate\]\.\n\[delegate\] main\n/);
  assert.deepEqual(seen.map((v) => [v!.flow, v!.state]), [['hotfix', 'stopped'], ['orch', 'waiting']]);
  assert.equal(told.length, n, 'stop 은 메시지를 보내지 않는다');
  // 맨 아래는 끝나도 남고, 진행 중인 것이 없을 때의 start 가 비운다
  await step(f, 'done');
  assert.equal(f.status().view!.state, 'ended');
  await f.enter(hot);
  assert.deepEqual(f.status().view!.outer, []);
  assert.ok(!fs.existsSync(path.join(session, 'flow', '0001-test.log')));
  assert.deepEqual(ran(), ['hotfix-test']);
});

test('Flow: 스택 — 맨 위가 스크립트 실행 중이거나 팀원을 기다리면 쌓기를 거절한다', { timeout: 20000 }, async () => {
  const { work, make } = project(`start: wait\nnodes:\n  wait: { run: 'sleep 30 & wait', on: { ok: work, fail: work } }\n  work: { agent: main, next: { done: end } }\n  end: { end: true }\n`, 'slow');
  fs.mkdirSync(path.join(work, '.slcode', 'flows', 'review')); fs.writeFileSync(path.join(work, '.slcode', 'flows', 'review', 'FLOW.yaml'), REVIEW);
  reviewerDef(work);
  const f = make({ team: { start: async () => 't1', close: async () => {} } });
  await f.enter('slow');
  await until(() => f.running);
  await assert.rejects(f.enter('review'), refused(/^flow slow is running \[wait\]\. Another flow can be entered on top only while slow waits at a main node; its result comes as a message\.$/));
  await f.leave();
  await f.enter('review');
  await f.next('review', 'next');
  await until(() => f.status().view?.node === 'commit-msg' && f.status().view!.state === 'waiting');
  await f.next('review', 'ok');
  await until(() => f.status().view?.teammate);
  await assert.rejects(f.enter('slow'), refused(/^flow review waits for teammate reviewer \(t1\) at \[inspect\]\. Another flow can be entered on top only/));
  await f.leave();
});

// ---- 통합: 가짜 codex 리더 + 세션 안의 slcode flow
const baseEnv = (dir: string, extra: Record<string, string | undefined> = {}) => ({ ...process.env, SLCODE_DIR: dir, SLCODE_OWNER_GRACE_SECS: '1', SLCODE_CODEX_BIN: `${process.execPath} ${FAKE}`, FAKE_CODEX_MAIL_DONE: '1', SLCODE_SESSION_ID: undefined, SLCODE_PARENT_ID: undefined, SUPERLITE_SOCK: undefined, ...extra });
function cli(dir: string, me: string | undefined, args: string[], cwd?: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => execFile(process.execPath, ['--import', TSX, CLI, ...args], { env: baseEnv(dir, { SLCODE_SESSION_ID: me }), timeout: 30000, cwd },
    (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err })));
}

test('slcode flow: 세션 안에서 start·select·status·stop — select 는 곧 돌아오고 결과는 메시지 턴(kind=flow)으로. 거절과 틀린 인자는 종료 코드 2, 스크립트는 세션 폴더·세션 env 로 돈다', { timeout: 60000 }, async (t) => {
  const dir = tmp('slcode-flowi-');
  const { work } = project(SHIP.replace("echo \"commit $ARG_message\" >> ran", 'echo "commit $ARG_message $SLCODE_SESSION_ID $PWD" >> ran'));
  const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout!.setEncoding('utf8');
  await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const sock = new EventLog(corePaths(dir).sessionsDir, m).sockPath;
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (await sockAlive(sock)) { const c = await connectSession(sock); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); }
  });
  const id = m.id;
  const screen = await connectSession(sock); // 화면 연결 — flow 가 바뀔 때마다 session.flow
  const flowEvents: (FlowView | null)[] = [];
  screen.onEvent((e: any) => { if (e.event === 'session.flow' && e.params.id === id) flowEvents.push(e.params.view); });
  t.after(() => screen.close());
  assert.equal((await cli(dir, undefined, ['flow', 'status'])).code, 2, '세션 밖에서는 안 된다');
  const st0 = await cli(dir, id, ['flow', 'status']);
  assert.equal(st0.code, 0);
  assert.match(st0.out, /^no flow is running\.\nFlows \(slcode flow enter <name>\):\n {2}ship {2}커밋·머지·끝내기 {2}\/.*FLOW\.yaml\n$/);
  assert.equal((await cli(dir, id, ['flow', 'enter', 'nope'])).code, 2);
  const s = await cli(dir, id, ['flow', 'enter', 'ship']);
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /^<slcode-flow-enter:ship>\n\[work\] main\n[\s\S]*\n<\/slcode-flow-enter:ship>\n$/, '진입 표시로 감싼다 (ticket slcode-team-new-flow)');
  const none = await cli(dir, id, ['flow', 'next', 'commit']);
  assert.equal(none.code, 2);
  assert.match(none.err, /'commit' is not <flow>:<name>/);
  assert.equal((await cli(dir, id, ['flow', 'next', 'ship:commit', '--message'])).code, 2, '매핑이 아닌 인자');
  const c = await cli(dir, id, ['flow', 'next', 'ship:commit', '{"message": "fix: a"}']);
  assert.equal(c.code, 0, c.err);
  assert.equal(c.out, '[work] took commit. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.\n');
  const told = await until(() => mailTurns(dir, id, 'flow')[0]);
  assert.match(told, /from="flow:ship"/);
  assert.match(told, /\nflow ship: \[work\] took commit \{"message":"fix: a"\}\n\[lint\] .* → exit 0 in \d+s \(output: .*\)\n\[commit-do\] .* → exit 0 in \d+s \(output: .*\)\n\[work\] main\n/);
  assert.deepEqual(fs.readFileSync(path.join(work, 'ran'), 'utf8').trim().split('\n'), ['lint', `commit fix: a ${id} ${fs.realpathSync(work)}`]);
  await until(() => flowEvents.length >= 4);
  assert.deepEqual(flowEvents.map((v) => [v!.node, v!.state]), [['work', 'waiting'], ['lint', 'running'], ['commit-do', 'running'], ['work', 'waiting']], '거절은 방송하지 않는다');
  assert.deepEqual(flowEvents[3]!.runs.map((r) => [r.node, r.code]), [['lint', 0], ['commit-do', 0]]);
  assert.deepEqual(flowEvents.map((v) => v!.trail?.steps.map((s) => s.node)), [undefined, [], ['lint'], ['lint', 'commit-do']], '지나온 길은 session.flow 의 view.trail 로 — 화면이 명령 아래 카드를 채운다');
  const st = await cli(dir, id, ['flow', 'status']);
  // 진행 중이면 지금 위치 — 첫 줄에 flow 와 노드, 안내는 태그 안에 (ticket slcode-flow-self-locate)
  assert.match(st.out, /^You are in flow ship at \[work\]\.\n\[work\] main\n<slcode-guide-message>\n.*\n<\/slcode-guide-message>\nNext \(the flow moves on only when you take one\):\n/s);
  // FlowNext 도구 — 같은 CLI 를 부른다. 거절은 isError
  const [, select] = flowTools({ cli: path.resolve(import.meta.dirname, '..', 'dist', 'cli.js'), env: baseEnv(dir, { SLCODE_SESSION_ID: id }) as NodeJS.ProcessEnv, cwd: work });
  const bad = await select.handler({ next: 'ship:push' }, {});
  assert.equal(bad.isError, true); assert.match(bad.content[0].text, /no next 'push'/);
  const ok = await select.handler({ next: 'ship:commit', args: { message: 'by tool' } }, {});
  assert.equal(ok.isError, undefined); assert.match(ok.content[0].text, /^\[work\] took commit\. slcode runs the flow from here/);
  assert.match(await until(() => mailTurns(dir, id, 'flow')[1]), /\[commit-do\] .* → exit 0 in \d+s .*\n\[work\] main\n/);
  assert.match(fs.readFileSync(path.join(work, 'ran'), 'utf8'), /commit by tool /);
  const stop = await cli(dir, id, ['flow', 'leave']);
  assert.equal(stop.out.trim(), 'flow ship was left at [work].');
  await until(() => flowEvents.at(-1)?.state === 'stopped');
  assert.match((await cli(dir, id, ['flow', 'next', 'ship:merge'])).err, /been left/);
  assert.match((await cli(dir, id, ['flow', 'bogus'])).err, /flow enter <flow \| path> \[--var <name>=<value>\]\.\.\. \| next <flow>:<name>.* \| tool <flow>:<name>.* \| var <expression> \| inspect/);
  // flow 변수 (ticket slcode-orchestrate-role-switch) — 진행 중인 flow 가 없으면 거절, 선언하지 않은 --var 는 start 가 거절 (종료 코드 2)
  let v = await cli(dir, id, ['flow', 'var', 'ship:x']);
  assert.equal(v.code, 2); assert.match(v.err, /no flow ship is running in this session/);
  v = await cli(dir, id, ['flow', 'enter', 'ship', '--var', 'x=1']);
  assert.equal(v.code, 2); assert.match(v.err, /flow ship has no variable 'x' \(it declares none\)/);
  assert.equal((await cli(dir, id, ['flow', 'enter', 'ship', '--var', 'x'])).code, 2, '--var 는 <이름>=<값>');
  assert.equal((await cli(dir, id, ['flow', 'next', 'ship:merge'])).code, 2, 'next 는 없다');
  // 스택과 경로 (ticket slcode-flow-stack) — 상대 경로는 친 셸의 폴더 기준, stop 은 바깥으로 돌아온 글을 출력에
  fs.writeFileSync(path.join(work, 'hot.yaml'), HOTFIX);
  assert.equal((await cli(dir, id, ['flow', 'enter', 'ship'])).code, 0);
  const pushed = await cli(dir, id, ['flow', 'enter', './hot.yaml'], work);
  assert.equal(pushed.code, 0, pushed.err);
  assert.match(pushed.out, /^<slcode-flow-enter:hot>\n\[build\] main\n.*\nWhen hot ends or is left, flow ship resumes at \[work\]\.\n<\/slcode-flow-enter:hot>\n$/s);
  assert.equal((await cli(dir, id, ['flow', 'next', 'ship:merge'])).code, 2, '바깥 flow 의 선');
  const back = await cli(dir, id, ['flow', 'leave']);
  assert.match(back.out, /^flow hot was left at \[build\]\.\nBack in flow ship at \[work\]\.\n\[work\] main\n/);
  await until(() => flowEvents.at(-1)?.flow === 'ship' && flowEvents.at(-1)?.state === 'waiting');
});

test('slcode flow: 설치한 플러그인(애드온)의 flow — .slcode 가 없는 repo 에서 status 목록에 plugin 베이스 이름, start·select 는 플러그인 폴더의 스크립트를, 경로 flow 를 위에 쌓고 stop 하면 돌아온다 (ticket slcode-flow-plugin)', { timeout: 60000 }, async (t) => {
  const dir = tmp('slcode-flowp-'), src = tmp('slcode-flowp-src-'), work = tmp('slcode-flowp-w-');
  const plugin = (sub: string, manifest: object, file: string) => { fs.mkdirSync(path.join(src, sub), { recursive: true }); fs.writeFileSync(path.join(src, sub, file), JSON.stringify(manifest)); };
  plugin('base', { name: 'superlite', version: '0.4.0', parts: { main: { required: true } } }, 'slcode-plugin.json');
  fs.mkdirSync(path.join(src, 'base', 'main'), { recursive: true });
  plugin('orch', { name: 'orchestration', version: '0.5.0', addon: { base: 'superlite', version: '^0.4.0' }, parts: { orch: { when: { part: { main: true } } } } }, 'slcode-addon.json');
  flowFolder(path.join(src, 'orch', 'orch', 'flows', 'submit'));
  flowFolder(path.join(work, 'flow-123'));
  for (const s of ['base', 'orch']) { const r = await cli(dir, undefined, ['plugin', 'add', path.join(src, s)]); assert.equal(r.code, 0, r.err); }
  const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout!.setEncoding('utf8');
  await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const log = new EventLog(corePaths(dir).sessionsDir, m);
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (await sockAlive(log.sockPath)) { const c = await connectSession(log.sockPath); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); }
  });
  const id = m.id;
  const st0 = await cli(dir, id, ['flow', 'status']);
  assert.equal(st0.out, 'no flow is running.\nFlows (slcode flow enter <name>):\n  submit  -  plugin superlite\n');
  assert.match((await cli(dir, id, ['flow', 'enter', 'submit'])).out, /^<slcode-flow-enter:submit>\n\[work\] main\n/);
  assert.equal((await cli(dir, id, ['flow', 'next', 'submit:go'])).code, 0);
  // check 는 플러그인 폴더(세션 링크 아래)의 check.sh — 세션 폴더에서 돈다. 팀원 노드에서는 메인을 깨우지 않으므로 flow 상태로 본다
  const linkDir = path.join(log.dir, 'agent-plugins', 'superlite', 'flows', 'submit');
  await until(() => fs.existsSync(path.join(work, 'ran')));
  assert.equal(fs.readFileSync(path.join(work, 'ran'), 'utf8').trim(), `check in ${fs.realpathSync(work)} from ${linkDir}`);
  const mate = await until(() => EventLog.list(corePaths(dir).sessionsDir).find((x) => x.flowNode === 'inspect'));
  assert.deepEqual(mate.agent, { name: 'reviewer', instructions: 'You are the bundled reviewer.' }, '팀원 정의는 플러그인 flow 폴더의 agents/');
  assert.equal(mate.vendor, 'codex');
  assert.equal((await cli(dir, id, ['flow', 'leave'])).code, 0);
  // 메인 노드에서 기다릴 때 경로 flow 를 위에 쌓는다
  assert.equal((await cli(dir, id, ['flow', 'enter', 'submit'])).code, 0);
  const pushed = await cli(dir, id, ['flow', 'enter', './flow-123'], work);
  assert.match(pushed.out, /^<slcode-flow-enter:flow-123>\n\[work\] main\n.*\nWhen flow-123 ends or is left, flow submit resumes at \[work\]\.\n<\/slcode-flow-enter:flow-123>\n$/s);
  assert.match((await cli(dir, id, ['flow', 'leave'])).out, /^flow flow-123 was left at \[work\]\.\nBack in flow submit at \[work\]\.\n/);
});

test('slcode flow: 스크립트가 도는 동안 세션을 닫으면 그 그룹을 끄고, 다시 열면 그 노드를 다시 돌리지 않고 에이전트 노드에서 알린다', { timeout: 60000 }, async (t) => {
  const dir = tmp('slcode-flowi-');
  const { work } = project(SHIP.replace("{ run: 'echo test >> ran; echo \"2 failed\" ; [ ! -e TEST ]'", "{ run: 'echo test >> ran; sleep 30 & wait'"));
  const open = async (args: string[]) => {
    const child = spawn(process.execPath, ['--import', TSX, CLI, ...args, '--no-web'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout!.setEncoding('utf8');
    await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    return child;
  };
  await open(['new', work, '--vendor', 'codex', '--mode', 'default']);
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const log = new EventLog(corePaths(dir).sessionsDir, m);
  const id = m.id, state = path.join(log.dir, 'flow', 'state.json');
  const closeSession = async () => { if (await sockAlive(log.sockPath)) { const c = await connectSession(log.sockPath); await c.request('session.close', { id }).catch(() => {}); c.close(); } };
  t.after(closeSession);
  assert.equal((await cli(dir, id, ['flow', 'enter', 'ship'])).code, 0);
  assert.equal((await cli(dir, id, ['flow', 'next', 'ship:merge'])).code, 0, '끝나지 않는 test 노드 — select 는 곧 돌아온다');
  const pid = await until(() => { try { return JSON.parse(fs.readFileSync(state, 'utf8')).stack[0].running?.pid; } catch { return 0; } });
  process.kill(-pid, 0);
  await closeSession();
  await until(() => { try { process.kill(-pid, 0); return false; } catch { return true; } });
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).stack[0].state, 'running', '닫기는 상태를 그대로 둔다');
  assert.deepEqual(mailTurns(dir, id, 'flow'), [], '닫혀서 끊긴 길은 메시지로 보내지 않는다');
  await open(['resume', id]);
  const st = await cli(dir, id, ['flow', 'status']);
  assert.match(st.out, /^You are in flow ship at \[work\]\.\n\[work\] main\ntest was interrupted \(slcode stopped while it ran\) and was not run again;/);
  assert.deepEqual(fs.readFileSync(path.join(work, 'ran'), 'utf8').trim().split('\n'), ['test'], '다시 돌지 않았다');
});

// ---- 팀원 노드 (ticket slcode-flow-team-node, 사용자 결정 2026-11-28)
test('parseFlow: 팀원 노드 — agent: team 은 에이전트 노드의 칸에 as·model 을 더한다', () => {
  const d = parseFlow(REVIEW.replace('as: reviewer', 'as: reviewer\n    model: haiku'), 'F');
  assert.deepEqual(d.nodes.inspect, {
    kind: 'team', guide: '변경을 점검한다.', as: 'reviewer', model: 'haiku',
    next: [{ name: 'ok', to: 'done', args: [] }, { name: 'redo', to: 'implement', args: [{ name: 'reason', optional: false }] }],
  });
  assert.deepEqual(parseFlow('start: a\nnodes:\n  a: { agent: team, next: { go: b } }\n  b: { end: true }\n', 'F').nodes.a, { kind: 'team', guide: '', next: [{ name: 'go', to: 'b', args: [] }] });
});

test('Flow: 팀원 노드 — 들어갈 때마다 새 팀원, 닿을 때는 메인을 깨우지 않는다. 판정은 그 팀원만 받고 이어 간 결과는 메인에게 메시지로', async () => {
  const { work, make, ran, told, step } = project(REVIEW, 'review');
  reviewerDef(work);
  const started: { node: string; as?: string; prompt: string }[] = [], seen: (FlowView | null)[] = [];
  const f = make({ team: { start: async (node, n, prompt) => { started.push({ node, as: n.as, prompt }); return `t${started.length}`; }, close: async () => {} }, onChange: (v) => seen.push(v) });
  await f.enter('review');
  assert.equal((await step(f, 'next')).view.node, 'commit-msg');
  seen.length = 0;
  const r = await f.next('review', 'ok');
  assert.equal(flowText(r), '[commit-msg] took ok. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.');
  const v = await until(() => f.status().view?.teammate && f.status().view!);
  // 화면 방송 (ticket slcode-flow-status-line) — 들어갈 때 팀원 없이 한 번(띄우는 중), 띄운 뒤 팀원과 함께 한 번
  assert.deepEqual(seen.map((x) => [x?.node, x?.kind, x?.teammate?.id]), [['inspect', 'team', undefined], ['inspect', 'team', 't1']]);
  assert.equal(v.kind, 'team'); assert.equal(v.state, 'waiting');
  assert.deepEqual({ ...v.teammate, startedAt: 0 }, { id: 't1', as: 'reviewer', startedAt: 0 });
  assert.ok(v.teammate!.startedAt > 0);
  // 지나온 길은 view.trail 에 — 화면이 select 명령 아래 카드를 채운다 (사용자 2026-11-29)
  assert.deepEqual([v.trail?.from, v.trail?.exit, v.trail?.steps.map((s) => s.node)], ['commit-msg', 'ok', []]);
  assert.equal(told.length, 1, '팀원 노드에 닿을 때는 메인을 깨우지 않는다');
  assert.match(flowText({ view: v }), /^\[inspect\] teammate reviewer \(t1\) is working on it and decides with slcode flow next\. The result comes to this session as a message, so end your turn and wait\. To talk to it: slcode mail t1 <text>\.$/);
  assert.equal(started[0].node, 'inspect'); assert.equal(started[0].as, 'reviewer');
  assert.match(started[0].prompt, /^You work on node \[inspect\] of the slcode flow review for the session that started you\.\n변경을 점검한다\.\n.*closes after the turn.*\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next review:ok {14}→ done\n {2}slcode flow next review:redo \{reason\} {3}→ implement$/s);
  assert.match(flowText({ view: v }, 't1'), /^\[inspect\] teammate\n변경을 점검한다\.\nNext \(the flow moves on only when you take one\):\n/, '맡은 팀원은 guide·선을 본다');
  await assert.rejects(f.next('review', 'ok'), refused(/^\[inspect\] waits for teammate reviewer \(t1\); .*slcode mail t1 <text>/));
  await assert.rejects(f.next('review', 'ok', {}, 't9'), refused(/no longer works on a node of flow review/));
  await assert.rejects(f.next('review', 'redo', {}, 't1'), refused(/next redo needs reason/));
  await assert.rejects(f.next('ship', 'ok', {}, 't1'), refused(/^no flow ship in this session; the current flow is review\. flow review is at \[inspect\] \(waiting\)\.$/), '팀원도 flow 이름을 맞춰야 한다');
  const d = await f.next('review', 'redo', { reason: 'null 검사가 빠졌다' }, 't1');
  assert.equal(d.decided, 'redo'); assert.equal(d.wait, undefined);
  assert.match(flowText(d), /^\[inspect\] took redo\. The flow goes on in the session that started you; your part is done/);
  await until(() => told.length === 2);
  assert.equal(told[1].from, 'flow:review');
  assert.deepEqual([seen.at(-1)?.node, seen.at(-1)?.teammate, seen.at(-1)?.trail?.steps.map((s) => s.node)], ['implement', undefined, ['inspect']], '판정 뒤 화면도 메인 노드로, 멈춘 순간의 방송에 지나온 길');
  assert.equal(f.status().view?.trail, undefined, '보낸 길은 비운다');
  assert.match(told[1].text, /^flow review: \[commit-msg\] took ok\n\[inspect\] teammate reviewer \(t1\) took redo \{"reason":"null 검사가 빠졌다"\} in \d+s\n\[implement\] main\n이슈를 구현한다\.\n/);
  await assert.rejects(f.next('review', 'ok', {}, 't1'), refused(/no longer works/), '판정한 팀원은 다시 못 한다');
  // 두 번째 점검 — 새 팀원
  await step(f, 'next');
  await f.next('review', 'ok');
  await until(() => f.status().view?.teammate?.id === 't2');
  assert.equal(started.length, 2);
  assert.equal((await f.next('review', 'ok', {}, 't2')).decided, 'ok');
  await until(() => told.length === 4);
  assert.match(told[3].text, /^flow review: \[commit-msg\] took ok\n\[inspect\] teammate reviewer \(t2\) took ok in \d+s\n\[done\] flow review ended\.$/);
  assert.equal(f.status().view?.state, 'ended');
  assert.deepEqual(ran(), ['lint', 'lint']);
});

test('Flow: 팀원 노드 — stop 은 지금 팀원을 닫는다. 팀원을 띄우지 못하면 blocked 로 메인에게 알리고, 팀원 정의가 없으면 start 가 거절한다', async () => {
  const { work, make, step } = project(REVIEW, 'review');
  const closed: string[] = [];
  let fail = false;
  const f = make({ team: { start: async () => { if (fail) throw new Error('no teammates here'); return 't1'; }, close: async (id) => { closed.push(id); } } });
  await assert.rejects(f.enter('review'), refused(/node inspect: no teammate definition 'reviewer'/));
  reviewerDef(work);
  await f.enter('review'); await step(f, 'next'); await f.next('review', 'ok');
  await until(() => f.status().view?.teammate);
  assert.deepEqual(f.status('t1').flows, [], '팀원에게는 flow 목록을 주지 않는다');
  assert.equal(f.status().flows.length, 1);
  assert.equal((await f.leave()).view?.state, 'stopped');
  assert.deepEqual(closed, ['t1']);
  await assert.rejects(f.next('review', 'ok', {}, 't1'), refused(/no longer works/));
  fail = true;
  await f.enter('review'); await step(f, 'next');
  const b = await step(f, 'ok');
  assert.equal(b.view.state, 'blocked'); assert.equal(b.view.node, 'inspect');
  assert.match(b.text, /^flow review: \[commit-msg\] took ok\n\[inspect\] blocked: could not start the teammate of inspect: no teammates here Tell the user; only slcode flow leave ends this flow\.$/);
  // 막힌 flow 는 next 와 enter 를 거절하고 leave 만 받는다
  await assert.rejects(f.next('review', 'ok'), refused(/blocked at \[inspect\]/));
  await assert.rejects(f.enter('review'), refused(/^flow review is blocked at \[inspect\]: .* only slcode flow leave ends this flow\.$/), '막힌 flow 위에는 쌓지 않는다');
  const s = await f.leave();
  assert.equal(s.view!.state, 'stopped');
  assert.equal(flowText({ view: s.view }), 'flow review was left at [inspect].');
  fail = false;
  assert.ok((await f.enter('review')).view.state === 'waiting');
});

/** flow 폴더 하나 — 스크립트는 SLCODE_FLOW_DIR 의 파일을 부르고 세션 폴더에 남기며, 팀원 노드는 폴더 안 agents/ 의 정의를 쓴다 (ticket slcode-flow-plugin) */
function flowFolder(dir: string) {
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'FLOW.yaml'), `start: work
nodes:
  work: { agent: main, next: { go: check } }
  check: { run: 'bash "$SLCODE_FLOW_DIR/check.sh"', on: { ok: inspect, fail: work } }
  inspect: { agent: team, as: reviewer, next: { ok: done } }
  done: { end: true }
`);
  fs.writeFileSync(path.join(dir, 'check.sh'), 'echo "check in $PWD from $SLCODE_FLOW_DIR" >> ran\n');
  fs.writeFileSync(path.join(dir, 'agents', 'reviewer.md'), '---\ndescription: bundled\n---\nYou are the bundled reviewer.\n'); // model 을 적지 않는다 — 통합 시험의 팀원이 리더의 가짜 codex 로 뜬다
}

test('Flow: flow 폴더는 플러그인·repo .slcode/flows·경로 어디에 있어도 같다 — SLCODE_FLOW_DIR 의 스크립트, 폴더 안 agents/ 의 팀원 정의가 repo 의 것보다 먼저 (ticket slcode-flow-plugin)', async () => {
  const plugin = tmp('slcode-flow-pl-');
  flowFolder(path.join(plugin, 'flows', 'submit'));
  const { work, make, ran, told } = project(SHIP);
  reviewerDef(work); // repo 의 reviewer 는 폴더 안 정의에 가려진다
  flowFolder(path.join(work, '.slcode', 'flows', 'local'));
  flowFolder(path.join(work, 'flow-123'));
  const started: { node: string; agent: string | undefined }[] = [];
  const f = make({ plugins: [{ name: 'superlite', dir: plugin }], team: { start: async (node, _n, _p, agent) => { started.push({ node, agent: agent?.instructions }); return `t${started.length}`; }, close: async () => {} } });
  assert.deepEqual(f.status().flows.map((x) => [x.name, x.plugin]), [['local', undefined], ['ship', undefined], ['submit', 'superlite']]);
  const cases: [string, string][] = [['submit', path.join(plugin, 'flows', 'submit')], ['local', path.join(work, '.slcode', 'flows', 'local')], [path.join(work, 'flow-123'), path.join(work, 'flow-123')]];
  for (const [i, [arg, dir]] of cases.entries()) {
    const name = (await f.enter(arg)).view.flow;
    await f.next(name, 'go');
    await until(() => f.status().view?.teammate);
    assert.equal(ran().at(-1), `check in ${work} from ${dir}`, arg);
    assert.deepEqual(started.at(-1), { node: 'inspect', agent: 'You are the bundled reviewer.' }, arg);
    await f.next(name, 'ok', {}, `t${i + 1}`);
    await until(() => f.status().view?.state === 'ended');
  }
  assert.equal(told.length, 3);
});

const DIST_CLI = path.resolve(import.meta.dirname, '..', 'dist', 'cli.js');
const metaOf = (dir: string, id: string) => EventLog.open(corePaths(dir).sessionsDir, id)!.meta;
const eventsOf = (dir: string, id: string) => EventLog.open(corePaths(dir).sessionsDir, id)!.all;
const mailTurns = (dir: string, id: string, kind: string) => eventsOf(dir, id).filter((e) => e.ev.kind === 'turn.start' && e.ev.origin === 'mail' && e.ev.text.includes(`kind="${kind}"`)).map((e) => (e.ev as { text: string }).text);

test('slcode flow: 팀원 노드 — 예시 1 의 두 점검을 차례로. 팀원이 턴 안에서 slcode flow next 로 판정하면 메인에게 결과 메시지가 가고 팀원은 그 턴 뒤 닫힌다', { timeout: 90000 }, async (t) => {
  const dir = tmp('slcode-flowi-');
  const { work } = project(REVIEW, 'review');
  reviewerDef(work);
  // 가짜 팀원은 VERDICT 파일이 있으면 그 판정을 친다 — 없으면 판정 없이 턴을 끝낸다
  const extra = { FAKE_CODEX_FLOW_CMD: `if [ -e VERDICT ]; then eval "${process.execPath} ${DIST_CLI} flow next $(cat VERDICT)"; else echo no verdict yet; fi` };
  const env = baseEnv(dir, extra);
  const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout!.setEncoding('utf8');
  await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const sock = new EventLog(corePaths(dir).sessionsDir, m).sockPath;
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (await sockAlive(sock)) { const c = await connectSession(sock); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); }
  });
  const id = m.id;
  const run = (me: string, args: string[]) => new Promise<{ code: number; out: string; err: string }>((resolve) => execFile(process.execPath, ['--import', TSX, CLI, ...args], { env: baseEnv(dir, { ...extra, SLCODE_SESSION_ID: me }), timeout: 30000 },
    (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err })));
  /** 팀원 노드를 맡은 팀원 — 메인의 status 에서 */
  const mate = (not?: string) => until(async () => { const k = (await run(id, ['flow', 'status'])).out.match(/^\[inspect\] teammate reviewer \((\w+)\) is working on it/m)?.[1]; return k !== not && k; });
  assert.equal((await run(id, ['flow', 'enter', 'review'])).code, 0);
  assert.match((await run(id, ['flow', 'next', 'review:next'])).out, /^\[implement\] took next\. slcode runs the flow/);
  assert.match(await until(() => mailTurns(dir, id, 'flow')[0]), /\nflow review: \[implement\] took next\n\[lint\] .* → exit 0 in \d+s .*\n\[commit-msg\] main\n/);
  const go = await run(id, ['flow', 'next', 'review:ok']);
  assert.equal(go.code, 0, go.err);
  const kid = await mate();
  const km = metaOf(dir, kid);
  assert.equal(km.flowNode, 'inspect'); assert.equal(km.title, 'reviewer'); assert.equal(km.agent?.name, 'reviewer'); assert.equal(km.parent?.id, id);
  assert.equal(km.team?.endWithLeader, true); assert.equal(km.team?.outputToLeader, false);
  // 판정 없이 턴을 끝냈다 — 그대로 둔다
  await until(() => eventsOf(dir, kid).some((e) => e.ev.kind === 'turn.end'));
  const kidSock = new EventLog(corePaths(dir).sessionsDir, km).sockPath;
  assert.equal(await sockAlive(kidSock), true, '판정 없이 끝난 팀원은 닫지 않는다');
  assert.equal(mailTurns(dir, id, 'flow').length, 1, '팀원 노드에 닿을 때는 메인을 깨우지 않는다');
  const wait = await run(id, ['flow', 'next', 'review:ok']);
  assert.equal(wait.code, 2); assert.match(wait.err, new RegExp(`waits for teammate reviewer \\(${kid}\\)`));
  const ks = await run(kid, ['flow', 'status']);
  assert.match(ks.out, /^You are in flow review at \[inspect\]\.\n\[inspect\] teammate\n<slcode-guide-message>\n변경을 점검한다\.\n<\/slcode-guide-message>\nNext \(the flow moves on only when you take one\):\n {2}slcode flow next review:ok /, ks.err);
  const kstart = await run(kid, ['flow', 'enter', 'review']);
  assert.equal(kstart.code, 2); assert.match(kstart.err, /only that session enters or leaves flows/);
  assert.equal((await run(kid, ['flow', 'leave'])).code, 2);
  // 판정하게 한다 — 그 턴 안에서 slcode flow next review:redo, 턴이 끝나면 닫힌다
  fs.writeFileSync(path.join(work, 'VERDICT'), `review:redo '{"reason": "null-check-missing"}'`);
  assert.equal((await run(id, ['mail', kid, 'Decide now: take an exit.'])).code, 0);
  const told = await until(() => mailTurns(dir, id, 'flow')[1]);
  assert.match(told, /from="flow:review"/);
  assert.match(told, new RegExp(`\\nflow review: \\[commit-msg\\] took ok\\n\\[inspect\\] teammate reviewer \\(${kid}\\) took redo \\{"reason":"null-check-missing"\\} in \\d+s\\n\\[implement\\] main\\n이슈를 구현한다\\.`));
  await until(async () => !(await sockAlive(kidSock)));
  assert.match((await run(id, ['flow', 'status'])).out, /^\[implement\] main\n/m);
  // 두 번째 점검 — 새 팀원이 첫 턴에 ok
  fs.writeFileSync(path.join(work, 'VERDICT'), 'review:ok');
  await run(id, ['flow', 'next', 'review:next']);
  await until(() => mailTurns(dir, id, 'flow')[2]);
  await run(id, ['flow', 'next', 'review:ok']);
  const told2 = await until(() => mailTurns(dir, id, 'flow')[3]);
  const kid2 = told2.match(/\[inspect\] teammate reviewer \((\w+)\) took ok in \d+s\n\[done\] flow review ended\./)?.[1];
  assert.ok(kid2 && kid2 !== kid, told2);
  await until(async () => !(await sockAlive(new EventLog(corePaths(dir).sessionsDir, metaOf(dir, kid2!)).sockPath)));
  assert.deepEqual(mailTurns(dir, id, 'closed'), [], '닫혀도 끝남 알림은 없다');
  assert.deepEqual(fs.readFileSync(path.join(work, 'ran'), 'utf8').trim().split('\n'), ['lint', 'lint']);
});

test('Flow: prepare 는 찾기·읽기·정의 검사만 — start 는 prepare 한 것도 받는다. 팀원 노드의 정의에 flow 가 있으면 거절하고, enterText 는 진입 표시로 감싼다 (ticket slcode-team-new-flow)', async () => {
  const { work, make } = project(REVIEW, 'review');
  fs.mkdirSync(path.join(work, '.slcode', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(work, '.slcode', 'agents', 'reviewer.md'), '---\nflow: other\n---\nYou review changes.\n');
  const f = make({ team: { start: async () => 't1', close: async () => {} } });
  assert.throws(() => f.prepare('review'), refused(/node inspect: teammate definition 'reviewer' has flow: other — a teammate on a flow node only decides that node/));
  assert.throws(() => f.prepare('nope'), refused(/^no flow 'nope' \(flows: review\)$/));
  reviewerDef(work);
  const p = f.prepare('review');
  assert.equal(f.status().view, null, 'prepare 는 시작하지 않는다');
  const r = await f.enter(p);
  assert.equal(r.view.node, 'implement');
  assert.equal(enterText('review', flowText(r)), `<slcode-flow-enter:review>\n${flowText(r)}\n</slcode-flow-enter:review>`);
});

/** 동기 노드 (ticket slcode-builtin-orchestrate, 사용자 결정 2026-12-01) — sync 는 메인 바로 뒤에 이어질 때만 select 가 기다린다 */
const SYNC = `start: work
nodes:
  work:
    agent: main
    next: { both: a, mixed: b, late: c, slow: s, fin: f }
  a:  { run: 'echo a >> ran', sync: true, on: { ok: a2, fail: work } }
  a2: { run: 'echo a2 >> ran', sync: true, on: { ok: work, fail: work } }
  b:  { run: 'echo b >> ran', sync: true, on: { ok: b2, fail: work } }
  b2: { run: 'sleep 0.4; echo b2 >> ran', on: { ok: work, fail: work } }
  c:  { run: 'echo c >> ran', on: { ok: c2, fail: work } }
  c2: { run: 'echo c2 >> ran', sync: true, on: { ok: work, fail: work } }
  s:  { run: 'sleep 1; echo s >> ran', sync: true, on: { ok: work, fail: work } }
  f:  { run: 'echo f >> ran', sync: true, on: { ok: done, fail: work } }
  done: { end: true }
`;

test('flow 정의: sync 는 스크립트 노드에만, 값은 true 만', () => {
  const d = parseFlow(SYNC, 'F');
  assert.deepEqual([d.nodes.a, d.nodes.c].map((n) => n.kind === 'script' && n.sync), [true, false]);
  assert.throws(() => parseFlow(SYNC.replace("echo a >> ran', sync: true", "echo a >> ran', sync: false"), 'F'), /F: node a: sync must be true/);
  assert.throws(() => parseFlow(SYNC.replace('agent: main', 'agent: main\n    sync: true'), 'F'), /unknown/);
});

test('동기 노드: main → sync → sync → main 은 메시지 없이 지나온 길을 select 의 답으로, 끝 노드도 같다', async () => {
  const { make, ran, told } = project(SYNC, 'sy');
  const f = make();
  await f.enter('sy');
  const r = await f.next('sy', 'both');
  assert.deepEqual(ran(), ['a', 'a2'], '답이 올 때는 이미 다 돌았다');
  assert.equal(r.wait, undefined);
  assert.equal(r.view.node, 'work');
  assert.match(flowText(r), /^flow sy: \[work\] took both\n\[a\] echo a >> ran → exit 0 in \d+s \(output: .*0001-a\.log\)\n\[a2\] .* → exit 0 in \d+s \(output: .*0002-a2\.log\)\n\[work\] main\nNext \(the flow moves on only when you take one\):\n/);
  const e = await f.next('sy', 'fin');
  assert.equal(e.view.state, 'ended');
  assert.match(flowText(e), /^flow sy: \[work\] took fin\n\[f\] .*\n\[done\] flow sy ended\.$/);
  await sleep(100);
  assert.deepEqual(told, [], '메시지는 보내지 않는다');
});

test('동기 노드: main → sync → async 는 async 에 들어갈 때 풀리고, main → async → sync 의 sync 는 뜻이 없다 — 결과는 메시지로 한 번', async () => {
  const { make, ran, told, step } = project(SYNC, 'sy');
  const f = make();
  await f.enter('sy');
  const m = await step(f, 'mixed');
  assert.deepEqual([m.r.wait, m.r.decided, m.r.view.node], [true, 'mixed', 'work']);
  assert.equal(flowText(m.r), '[work] took mixed. slcode runs the flow from here, and the result comes to this session as a message. End your turn now.');
  assert.match(m.text, /^flow sy: \[work\] took mixed\n\[b\] .*\n\[b2\] .*\n\[work\] main/, '메시지에는 sync 였던 b 까지 지나온 길 전체');
  assert.deepEqual(ran(), ['b', 'b2']);
  const l = await step(f, 'late');
  assert.equal(l.r.wait, true, '바로 뒤가 async 면 곧 돌아온다');
  assert.match(l.text, /^flow sy: \[work\] took late\n\[c\] .*\n\[c2\] .*\n\[work\] main/);
  await sleep(100);
  assert.equal(told.length, 2);
});

test('동기 노드: 30초(시험은 짧게) 가 지나거나 signal 이 끊기면 풀리고 결과는 메시지로, stop 은 기다리던 select 에 멈춘 것을 답한다', async () => {
  const { make, told, step } = project(SYNC, 'sy');
  const f = make({ syncWaitMs: 150 });
  // 상한
  await f.enter('sy');
  let t0 = Date.now();
  const w = await step(f, 'slow');
  assert.ok(w.r.wait && Date.now() - t0 >= 900, '답은 상한에, 메시지는 끝난 뒤에');
  assert.match(w.text, /^flow sy: \[work\] took slow\n\[s\] /);
  // 끊김
  const ac = new AbortController();
  t0 = Date.now();
  const p = f.next('sy', 'slow', {}, undefined, ac.signal);
  setTimeout(() => ac.abort(), 50);
  const a = await p;
  assert.ok(a.wait && Date.now() - t0 < 900, '끊기면 곧 풀린다');
  const n = told.length;
  await until(() => told[n]);
  // stop
  const q = f.next('sy', 'slow');
  await sleep(100);
  await f.leave();
  const s = await q;
  assert.equal(s.view.state, 'stopped');
  assert.match(flowText(s), /^flow sy was left at \[s\] while it ran\.$/);
  await sleep(100);
  assert.equal(told.length, n + 1, 'stop 은 메시지를 보내지 않는다');
});

test('동기 노드: 처음 노드가 sync 스크립트면 start 도 기다려 지나온 길로 답한다', async () => {
  const { make, told } = project(SYNC.replace('start: work', 'start: a'), 'sy');
  const f = make();
  const r = await f.enter('sy');
  assert.equal(r.wait, undefined);
  assert.match(flowText(r), /^flow sy entered at \[a\]\n\[a\] .*\n\[a2\] .*\n\[work\] main\n/);
  await sleep(100);
  assert.deepEqual(told, []);
});

test('slcode flow 동기 노드: 세션 안의 select 가 지나온 길을 출력하고 메시지 턴은 없다, 기다리던 요청 연결이 끊기면 결과는 메시지 턴으로', { timeout: 60000 }, async (t) => {
  const dir = tmp('slcode-flowy-');
  const { work } = project(SYNC, 'sy');
  const child = spawn(process.execPath, ['--import', TSX, CLI, 'new', work, '--no-web', '--vendor', 'codex', '--mode', 'default'], { env: baseEnv(dir), stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout!.setEncoding('utf8');
  await new Promise<void>((resolve) => { child.stdout!.on('data', (d: string) => { if (d.includes('\n')) resolve(); }); });
  const [m] = EventLog.list(corePaths(dir).sessionsDir);
  const sock = new EventLog(corePaths(dir).sessionsDir, m).sockPath;
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (await sockAlive(sock)) { const c = await connectSession(sock); await c.request('session.close', { id: m.id }).catch(() => {}); c.close(); }
  });
  const id = m.id;
  assert.equal((await cli(dir, id, ['flow', 'enter', 'sy'])).code, 0);
  const b = await cli(dir, id, ['flow', 'next', 'sy:both']);
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /^flow sy: \[work\] took both\n\[a\] .*\n\[a2\] .*\n\[work\] main\nNext \(the flow moves on only when you take one\):\n/);
  // 끊김 — 기다리던 연결을 닫으면 core 가 풀고 메시지로
  const c = await connectSession(sock);
  void c.request('session.flowNext', { id, flow: 'sy', exit: 'slow' }).catch(() => {});
  await sleep(200);
  c.close();
  const told = await until(() => mailTurns(dir, id, 'flow')[0]);
  assert.match(told, /\nflow sy: \[work\] took slow\n\[s\] .*\n\[work\] main\n/);
  assert.equal(mailTurns(dir, id, 'flow').length, 1, 'both 의 결과는 메시지로 오지 않았다');
});
