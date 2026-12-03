// flow 변수 (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-02) — 식(flowExpr), 정의의 vars, Flow 의 var·inspect·start vars·VAR_ env
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evalVarExpr, parseVarExpr, type FlowValue } from '../src/flowExpr.ts';
import { parseFlow } from '../src/flowDef.ts';
import { Flow, startVars, trailText, type FlowTeam } from '../src/flow.ts';
import { CoreError } from '../src/protocol.ts';

const made: string[] = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const refused = (re: RegExp) => (e: unknown) => e instanceof CoreError && e.code === 'flow_refused' && re.test(e.message);

const calc = (text: string, vars: Record<string, FlowValue> = {}) =>
  evalVarExpr(parseVarExpr(text), (flow, name) => { const v = vars[`${flow}:${name}`]; if (v === undefined) throw new Error(`no ${flow}:${name}`); return v; });

test('식: 변수·수·글을 + · - 로 — 수는 더하고 빼고, 글은 + 로 잇는다. 공백은 무시한다', () => {
  const v = { 'leader:parent': 'claude:x', 'leader:abc': '-y', 'leader:count': 3 };
  assert.equal(calc('leader:parent', v), 'claude:x');
  assert.equal(calc('leader:parent+leader:abc', v), 'claude:x-y');
  assert.equal(calc('1'), 1);
  assert.equal(calc('leader:count+1', v), 4);
  assert.equal(calc('leader:count - 5', v), -2);
  assert.equal(calc('leader:count-1', v), 2);
  assert.equal(calc('-2+0.5'), -1.5);
  assert.equal(calc('"api-" + leader:parent', v), 'api-claude:x');
  assert.equal(calc('"a\\"b\\\\c"'), 'a"b\\c');
});

test('식: 넣기는 왼쪽 하나 — 오른쪽은 식, 쓴 변수는 바뀌지 않는다', () => {
  const e = parseVarExpr('leader:count=leader:count+1');
  assert.deepEqual(e.set, { flow: 'leader', name: 'count' });
  assert.equal(evalVarExpr(e, () => 1), 2);
  assert.deepEqual(parseVarExpr('leader:parent="claude:1234"').set, { flow: 'leader', name: 'parent' });
  assert.equal(parseVarExpr('leader:count+1').set, undefined);
});

test('식: 타입을 섞거나 글을 빼면, 꼴이 틀리면 던진다', () => {
  assert.throws(() => calc('leader:count+"a"', { 'leader:count': 1 }), /numbers and text do not mix/);
  assert.throws(() => calc('"a"-"b"'), /text takes only \+/);
  assert.throws(() => parseVarExpr('"abc'), /unclosed "/);
  assert.throws(() => parseVarExpr('leader:count+'), /a value is missing/);
  assert.throws(() => parseVarExpr('leader:count*2'), /is not \+ or -/);
  // 따옴표 없는 글 — claude:1234 는 변수 이름 규칙에 맞지 않는다
  assert.throws(() => parseVarExpr('leader:parent=claude:1234'), /'claude:1234' is not <flow>:<var>/);
  // flow 이름에 - 가 든다 — 수 바로 뒤의 - 는 플로우 이름으로 읽힌다
  assert.deepEqual(parseVarExpr('1-leader:count').terms[0].term, { ref: { flow: '1-leader', name: 'count' } });
});

const DEF = `vars:
  parent: string
  count: number
start: lead
nodes:
  lead:
    agent: main
    max-visits: 20
    guide: lead the work
    next:
      again: { to: bump }
      land: { to: land }
  bump: { run: 'echo "$VAR_parent|$VAR_count" >> seen', on: { ok: lead, fail: lead } }
  land: { run: 'true', on: { ok: done, fail: lead } }
  done: { end: true }
`;

test('정의: vars 는 이름 → string|number — 없으면 {}. once 칸은 없다(2026-12-03 에 지웠다, 노드로 짠다)', () => {
  assert.deepEqual(parseFlow(DEF, 'F').vars, { parent: 'string', count: 'number' });
  assert.deepEqual(parseFlow('start: a\nnodes:\n  a: { agent: main, next: { x: b } }\n  b: { end: true }\n', 'F').vars, {});
  const bad = (text: string, re: RegExp) => assert.throws(() => parseFlow(text, 'F'), re);
  bad('vars: { parent: text }\nstart: a\nnodes:\n  a: { end: true }\n', /vars: parent must be string or number/);
  bad('vars: { Parent: string }\nstart: a\nnodes:\n  a: { end: true }\n', /'Parent' is not a variable name/);
  bad('start: a\nnodes:\n  a: { agent: main, once: hi, next: { x: b } }\n  b: { end: true }\n', /unknown field 'once'/);
});

function flow(def = DEF) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-fvar-')); made.push(root);
  const file = path.join(root, 'lead.yaml');
  fs.writeFileSync(file, def);
  const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
  const told: string[] = [];
  const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env: process.env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
  return { f, file, root, told };
}

test('정의·실행: 조건 노드 on: { yes, no } — 0 이 예, 그 밖은 아니오. 아니오는 실패가 아니라 notice·출력 끝 없이 → no (사용자 2026-12-03)', async () => {
  const COND = `vars:\n  parent: string\nstart: valid\nnodes:\n  valid: { run: '[ -n "$VAR_parent" ]', sync: true, on: { yes: lead, no: wait } }\n  wait: { agent: main, next: { go: lead } }\n  lead: { agent: main, next: { done: end } }\n  end: { end: true }\n`;
  const n = parseFlow(COND, 'F').nodes.valid;
  assert.ok(n.kind === 'script' && n.cond && n.ok === 'lead' && n.fail === 'wait');
  assert.throws(() => parseFlow(COND.replace('no: wait', 'fail: wait'), 'F'), /unknown field 'fail' \(yes, no\)/);
  assert.throws(() => parseFlow(COND.replace('yes: lead, no: wait', 'yes: lead'), 'F'), /only a tool's nodes may leave a target out/);
  let { f, file } = flow(COND);
  let r = await f.enter(file);
  assert.equal(r.view.node, 'wait');
  assert.equal(r.view.notice, undefined, '아니오는 실패 notice 가 아니다');
  assert.deepEqual(r.trail?.steps.map((s) => 'cond' in s && s.cond && s.code), [1]);
  assert.match(trailText('F', r.trail!, r.view), /^flow F entered at \[valid\]\n\[valid\] \[ -n "\$VAR_parent" \] → no in \d+s \(output: .*\)\n\[wait\] main/);
  assert.deepEqual(f.status().view?.runs.map((x) => x.cond), [true]);
  await f.close();
  ({ f, file } = flow(COND));
  r = await f.enter(file, undefined, { parent: 'p' });
  assert.equal(r.view.node, 'lead');
  assert.match(trailText('F', r.trail!, r.view), /→ yes in/);
  await f.close();
});

test('Flow: 처음 값은 "" · 0, start 의 vars 가 선언 타입으로 덮는다 — 선언하지 않은 이름·수가 아닌 글은 거절', async () => {
  const { f, file } = flow();
  await f.enter(file, undefined, { parent: 'orch0001', count: '7' });
  assert.deepEqual(f.inspect().vars, [{ name: 'parent', type: 'string', value: 'orch0001' }, { name: 'count', type: 'number', value: 7 }]);
  const def = parseFlow(DEF, 'F');
  assert.throws(() => startVars({ name: 'lead', file, def }, { who: 'x' }), refused(/flow lead has no variable 'who' \(parent, count\)/));
  assert.throws(() => startVars({ name: 'lead', file, def }, { count: 'x' }), refused(/lead:count is a number; got 'x'/));
  assert.deepEqual(startVars({ name: 'lead', file, def }), { parent: '', count: 0 });
  await f.close();
});

test('Flow: var 는 식의 값 — 넣기는 그 flow 의 변수를 바꿔 저장하고 같은 값을 돌려준다. 스크립트는 VAR_<이름> 으로 읽는다', async () => {
  const { f, file, root, told } = flow();
  await f.enter(file);
  assert.equal(f.var('lead:parent="claude:1234"'), 'claude:1234');
  assert.equal(f.var('lead:parent'), 'claude:1234');
  assert.equal(f.var('lead:count=lead:count+1'), 1);
  assert.equal(f.var('lead:count+1'), 2);
  assert.equal(f.var('lead:count'), 1);
  assert.equal(f.var('"x-"+lead:parent'), 'x-claude:1234');
  // 저장된다 — 새 Flow 가 state.json 에서 읽는다
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'flow', 'state.json'), 'utf8'));
  assert.deepEqual(saved.stack[0].vars, { parent: 'claude:1234', count: 1 });
  await f.next('lead', 'again');
  await until(() => told.length === 1);
  assert.equal(fs.readFileSync(path.join(root, 'seen'), 'utf8').trim(), 'claude:1234|1');
  await f.close();
});

test('Flow: var 의 거절 — 없는 flow·선언하지 않은 변수·타입 틀림·꼴 틀림, 글에 고칠 길', async () => {
  const { f, file } = flow();
  assert.throws(() => f.var('lead:count'), refused(/no flow lead is running in this session \(none is running\)/));
  assert.throws(() => f.inspect(), refused(/no flow is running/));
  await f.enter(file);
  assert.throws(() => f.var('lead:who'), refused(/flow lead has no variable 'who' \(lead:parent, lead:count\)/));
  assert.throws(() => f.var('lead:who=1'), refused(/no variable 'who'/));
  assert.throws(() => f.var('lead:count="a"'), refused(/lead:count is a number; the value is the text "a"/));
  assert.throws(() => f.var('lead:parent=3'), refused(/lead:parent is text; the value is the number 3/));
  assert.throws(() => f.var('lead:parent=claude:x'), refused(/no flow claude is running in this session \(running: lead\)\. Text needs double quotes/));
  assert.throws(() => f.var('lead:parent=claude:1234'), refused(/is not <flow>:<var>.*Text needs double quotes/));
  assert.throws(() => f.var('lead:count+"a"'), refused(/numbers and text do not mix/));
  await f.close();
});

async function until<T>(fn: () => T, ms = 10000): Promise<T> {
  const t0 = Date.now();
  for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); }
}
