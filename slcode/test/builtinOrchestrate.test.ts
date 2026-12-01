// 내장 orchestrate 플러그인 (ticket slcode-builtin-orchestrate 2차, 데모판 사용자 2026-11-30) — manifest 와 orchestrator·leader·worker flow 정의, land(부모에게 메일하고 자기 세션을 닫음)를 flow 엔진으로.
// land 의 slcode 호출은 PATH 앞의 가짜 slcode 가 받아 적는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinPlugins } from 'slcode-plugin/agentPlugins';
import { PKG } from '../src/client.ts';
import { parseFlow } from '../src/flowDef.ts';
import { Flow, type FlowTeam } from '../src/flow.ts';

// test-env 가 세션용 내장 폴더를 끄므로 저장소의 builtin/ 을 직접 본다
const BUILTIN = path.join(PKG, 'builtin');
const flowFile = (name: string) => path.join(BUILTIN, 'orchestrate', 'main', 'flows', name, 'FLOW.yaml');

test('내장 orchestrate: 이름이 맞는 manifest 로 실리고 orchestrator·leader·worker flow 정의가 검사를 통과한다', () => {
  assert.ok(builtinPlugins(BUILTIN).some((b) => b.name === 'orchestrate'));
  const nodes = (name: string) => Object.keys(parseFlow(fs.readFileSync(flowFile(name), 'utf8'), flowFile(name)).nodes).sort();
  assert.deepEqual(nodes('orchestrator'), ['end', 'orchestrate', 'start-leader', 'start-worker']);
  assert.deepEqual(nodes('leader'), ['end', 'land', 'lead', 'start-worker']);
  assert.deepEqual(nodes('worker'), ['end', 'land', 'work']);
  // 세션 지시의 flow 목록에는 orchestrator 만 — leader·worker 는 팀원으로 띄울 때 쓴다 (사용자 2026-12-01)
  const hidden = (name: string) => parseFlow(fs.readFileSync(flowFile(name), 'utf8'), flowFile(name)).hidden;
  assert.deepEqual(['orchestrator', 'leader', 'worker'].map(hidden), [false, true, true]);
});

/** 가짜 slcode 를 PATH 앞에 두고 flow 를 띄운다 — 부른 인자는 calls 파일에 한 줄씩 */
async function landRun(name: string, parent: string | null, selfEnd = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
  const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\necho "$*" >> ${calls}\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234' };
  if (parent) env.SLCODE_PARENT_ID = parent; else delete env.SLCODE_PARENT_ID;
  if (selfEnd) env.SLCODE_SELF_END = '1'; else delete env.SLCODE_SELF_END;
  const told: string[] = [];
  const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
  const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
  await f.start(flowFile(name));
  await f.select(name, 'land', { summary: 'did it' });
  for (let i = 0; i < 120 && !(fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').includes('close')) && !(!selfEnd && told.length); i++) await new Promise((r) => setTimeout(r, 25));
  const out = { calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [], told, state: f.status().view };
  await f.close();
  return out;
}

test('worker land: 리더에게 "landed: <요약>" 메일을 보내고 flow 가 끝난 뒤 자기 세션을 닫는다', async () => {
  const r = await landRun('worker', 'lead0001');
  assert.deepEqual(r.calls, ['mail leader landed: did it', 'close self1234']);
  assert.equal(r.state?.state, 'ended');
});

test('leader land: worker 와 같은 land, 리더가 없는 세션은 메일 없이 닫기만 한다', async () => {
  let r = await landRun('leader', 'orch0001');
  assert.deepEqual(r.calls, ['mail leader landed: did it', 'close self1234']);
  r = await landRun('leader', null);
  assert.deepEqual(r.calls, ['close self1234']);
});

test('land: 스스로 닫을 수 없는 세션(SLCODE_SELF_END 없음 — 사용자가 연 세션·selfEnd 없는 팀원)은 메일도 닫기도 없이 일하던 노드로 돌아간다', async () => {
  for (const name of ['worker', 'leader']) {
    const r = await landRun(name, 'lead0001', false);
    assert.deepEqual(r.calls, [], name);
    assert.match(r.told.join('\n'), /cannot close itself/, name);
    assert.equal(r.state?.node, name === 'worker' ? 'work' : 'lead', name);
  }
});

test('팀원 띄우기는 선으로: orchestrator 의 leader·worker, leader 의 worker 선은 --flow 를 붙여 team new 를 부르고 일하던 노드로 돌아온다 — 동기 노드라 결과는 select 의 답으로', async () => {
  for (const [name, exit, flow, back] of [['orchestrator', 'leader', 'leader', 'orchestrate'], ['orchestrator', 'worker', 'worker', 'orchestrate'], ['leader', 'worker', 'worker', 'lead']]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
    const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\nfor a in "$@"; do printf '%s|' "$a" >> ${calls}; done\necho >> ${calls}\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234' };
    const told: string[] = [];
    const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
    const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
    await f.start(flowFile(name));
    const r = await f.select(name, exit, { name: 'NX', instructions: "do it's job" });
    assert.equal(r.trail?.steps.length, 1, `${name}:${exit}`);
    assert.deepEqual(told, [], `${name}:${exit} 메시지는 오지 않는다`);
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [`team|new|--flow|${flow}|-n|NX|--|do it's job|`], `${name}:${exit}`);
    assert.equal(f.status().view?.node, back, `${name}:${exit}`);
    await f.close();
  }
});

test('팀원 띄우기 노드의 방문 한도는 그 선을 고르는 노드의 한도보다 작지 않다 — 작으면 leader 가 11번째 worker 를 띄울 때 flow 가 blocked 가 되어 land 도 못 한다 (ticket slcode-flow-superlite-robustness)', () => {
  for (const [name, main, spawns] of [['orchestrator', 'orchestrate', ['start-leader', 'start-worker']], ['leader', 'lead', ['start-worker']]] as const) {
    const nodes = parseFlow(fs.readFileSync(flowFile(name), 'utf8'), flowFile(name)).nodes;
    for (const s of spawns) assert.ok(nodes[s].maxVisits >= nodes[main].maxVisits, `${name} ${s}: ${nodes[s].maxVisits} < ${main} ${nodes[main].maxVisits}`);
  }
});
