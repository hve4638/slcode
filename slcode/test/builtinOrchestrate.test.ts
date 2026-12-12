// 내장 orchestrate 플러그인 (ticket slcode-builtin-orchestrate 2차, 데모판 사용자 2026-11-30) — manifest 와 orchestrator·leader·worker flow 정의, land(부모에게 메일하고 자기 세션을 닫음)를 flow 엔진으로.
// land 의 slcode 호출은 PATH 앞의 가짜 slcode 가 받아 적는다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  assert.deepEqual(nodes('orchestrator'), ['end', 'list-team', 'orchestrate', 'start-leader', 'start-worker']);
  assert.deepEqual(nodes('leader'), ['abandon', 'end', 'fix', 'land', 'lead', 'list-team', 'merge', 'start-worker', 'sync', 'valid', 'wait']);
  assert.deepEqual(nodes('worker'), ['abandon', 'end', 'land', 'merge', 'sync', 'work']);
  // 세션 지시의 flow 목록에는 orchestrator 만 — leader·worker 는 팀원으로 띄울 때 쓴다 (사용자 2026-12-01)
  const hidden = (name: string) => parseFlow(fs.readFileSync(flowFile(name), 'utf8'), flowFile(name)).hidden;
  assert.deepEqual(['orchestrator', 'leader', 'worker'].map(hidden), [false, true, true]);
});

/** 가짜 slcode 를 PATH 앞에 두고 flow 를 띄운다 — 부른 인자는 calls 파일에 한 줄씩. parent 는 띄우는 쪽이 넣는 flow 변수 (ticket slcode-orchestrate-role-switch).
 *  mailFails 면 가짜 slcode 의 mail 이 실패한다 */
async function landRun(name: string, parent: string | null, selfEnd = true, mailFails = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
  const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\necho "$*" >> ${calls}\n${mailFails ? '[ "$1" = mail ] && { echo "no live session $2" >&2; exit 1; }\n' : ''}`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234' };
  delete env.SLCODE_PARENT_ID; // 보고할 곳은 세션 env 가 아니라 flow 변수 parent
  if (selfEnd) env.SLCODE_SELF_END = '1'; else delete env.SLCODE_SELF_END;
  const told: string[] = [];
  const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
  const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
  await f.enter(flowFile(name), undefined, parent ? { parent } : {});
  await f.next(name, 'land', { summary: 'did it' });
  for (let i = 0; i < 120 && !(fs.existsSync(calls) && fs.readFileSync(calls, 'utf8').includes('close')) && !((!selfEnd || mailFails) && told.length); i++) await new Promise((r) => setTimeout(r, 25));
  const out = { calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [], told, state: f.status().view };
  await f.close();
  return out;
}

test('worker land: flow 변수 parent 에게 "landed: <요약>" 메일을 보내고 flow 가 끝난 뒤 자기 세션을 닫는다', async () => {
  const r = await landRun('worker', 'lead0001');
  assert.deepEqual(r.calls, ['mail lead0001 landed: did it', 'close self1234']);
  assert.equal(r.state?.state, 'ended');
});

test('leader land: worker 와 같은 land — parent 는 claude:<이름> 도 된다. worker 는 parent 가 비었으면 메일 없이 닫기만 한다', async () => {
  assert.deepEqual((await landRun('leader', 'claude:orchestrator-harness')).calls, ['mail claude:orchestrator-harness landed: did it', 'close self1234']);
  assert.deepEqual((await landRun('worker', null)).calls, ['close self1234']);
});

test('land: 스스로 닫을 수 없는 세션(SLCODE_SELF_END 없음 — 사용자가 연 세션·selfEnd 없는 팀원)은 보고만 하고 flow 를 끝낸다 — 세션은 사용자가 닫는다 (ticket slcode-orchestrate-role-switch)', async () => {
  for (const name of ['worker', 'leader']) {
    let r = await landRun(name, 'lead0001', false);
    assert.deepEqual(r.calls, ['mail lead0001 landed: did it'], name);
    assert.equal(r.state?.state, 'ended', name);
    // 여러 줄 land 명령은 메시지에서 첫 줄과 … 로 한 줄 — 웹 flow 카드가 성공한 단계로 읽는다
    assert.match(r.told.join('\n'), /^\[land\] if \[ -n "\$VAR_wt" \]; then … → exit 0 in \d+s \(output: .*\)\n\[end\] flow \w+ ended\.$/m, name);
    if (name === 'leader') continue; // leader 는 parent 없이 lead 에 닿지 않는다 (wait)
    r = await landRun(name, null, false);
    assert.deepEqual(r.calls, [], name);
    assert.equal(r.state?.state, 'ended', name);
  }
});

test('land: 보고가 실패하면(그 이름의 세션이 없다 등) 닫지 않고 일하던 노드로 돌아가 출력을 보인다', async () => {
  for (const name of ['worker', 'leader']) {
    const r = await landRun(name, 'claude:nobody', true, true);
    assert.deepEqual(r.calls, ['mail claude:nobody landed: did it'], name);
    assert.match(r.told.join('\n'), /no live session claude:nobody/, name);
    assert.equal(r.state?.node, name === 'worker' ? 'work' : 'lead', name);
  }
});

test('leader: 처음 구성 — parent 가 있으면 valid 를 지나 lead, 없으면(/roleas leader) wait 에서 사용자에게 묻고 fix 가 parent 를 넣어 lead 로. fix 가 실패하면 wait (사용자 그림 2026-12-03)', async () => {
  const run = async (vars: Record<string, string>, varFails = false) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
    const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\nfor a in "$@"; do printf '%s|' "$a" >> ${calls}; done\necho >> ${calls}\n${varFails ? 'echo "bad value" >&2; exit 2\n' : ''}`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234' };
    const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
    const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: () => {} });
    const r = await f.enter(flowFile('leader'), undefined, vars);
    return { f, r, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []) };
  };
  let { f, r } = await run({ parent: 'orch0001' });
  assert.equal(r.view.node, 'lead');
  assert.deepEqual(r.trail?.steps.map((s) => s.node), ['valid']);
  await f.close();
  // parent 없음 — wait 에서 멈추고, 안내는 사용자에게 묻게 한다. lead 의 선(worker·land)은 아직 없다
  let calls: () => string[];
  ({ f, r, calls } = await run({}));
  assert.equal(r.view.node, 'wait');
  assert.match(r.view.guide, /leader:parent is empty\. Tell the user/);
  assert.deepEqual(r.view.next.map((e) => e.name), ['fix']);
  const fixed = await f.next('leader', 'fix', { parent: 'claude:orch' });
  assert.equal(fixed.view.node, 'lead');
  assert.deepEqual(calls(), ['flow|var|leader:parent="claude:orch"|']);
  await f.close();
  // fix 가 실패하면(틀린 값) wait 로 돌아가 출력이 보인다
  ({ f } = await run({}, true));
  const back = await f.next('leader', 'fix', { parent: 'x' });
  assert.equal(back.view.node, 'wait');
  assert.match(back.trail ? JSON.stringify(back.trail) : '', /"code":2/);
  await f.close();
});

test('팀원 띄우기는 tool 로: orchestrator 의 leader·worker, leader 의 worker tool 은 --flow 와 --var parent=<자기 id> 를 붙여 team new 를 부르고 일하던 노드로 돌아온다 — 결과는 tool 의 답으로 (ticket slcode-flow-next-tool)', async () => {
  for (const [name, exit, flow, back] of [['orchestrator', 'leader', 'leader', 'orchestrate'], ['orchestrator', 'worker', 'worker', 'orchestrate'], ['leader', 'worker', 'worker', 'lead']]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
    const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\nfor a in "$@"; do printf '%s|' "$a" >> ${calls}; done\necho >> ${calls}\n`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234' };
    const told: string[] = [];
    const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
    const f = new Flow({ dir: path.join(root, 'flow'), cwd: root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
    await f.enter(flowFile(name), undefined, name === 'leader' ? { parent: 'orch0001' } : {});
    const r = await f.tool(name, exit, { name: 'NX', instructions: "do it's job" });
    assert.equal(r.call?.steps.length, 1, `${name}:${exit}`);
    assert.equal(r.call?.ok, true, `${name}:${exit}`);
    assert.deepEqual(told, [], `${name}:${exit} 메시지는 오지 않는다`);
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [`orchestrate|new|${flow}|-t|-n|NX|--|do it's job|`], `${name}:${exit}`);
    assert.equal(f.status().view?.node, back, `${name}:${exit}`);
    // team tool — 팀원 목록을 보이고 일하던 노드로 돌아온다 (ticket slcode-orchestrate-rules)
    fs.writeFileSync(calls, '');
    const l = await f.tool(name, 'team', {});
    assert.equal(l.call?.ok, true, `${name}:team`);
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ['team|list|'], `${name}:team`);
    assert.equal(f.status().view?.node, back, `${name}:team`);
    await f.close();
  }
});

test('같은 노드로 돌아오는 팀원 띄우기·sync·merge 는 tool, 끝으로 가는 land·abandon·finish 는 next (ticket slcode-flow-next-tool, 사용자 2026-12-04)', () => {
  for (const [name, main, tools, next] of [['orchestrator', 'orchestrate', ['leader', 'worker', 'team'], ['finish']], ['leader', 'lead', ['worker', 'team', 'sync', 'merge'], ['land', 'abandon']], ['worker', 'work', ['sync', 'merge'], ['land', 'abandon']]] as const) {
    const n = parseFlow(fs.readFileSync(flowFile(name), 'utf8'), flowFile(name)).nodes[main];
    assert.ok(n.kind === 'agent');
    assert.deepEqual([n.tool.map((e) => e.name), n.next.map((e) => e.name)], [tools, next], name);
  }
});

// ---- 팀원 등록·sync·merge·land·abandon (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-03)
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env: GIT_ENV, encoding: 'utf8' }).trim();

/** 가짜 slcode(부른 인자를 | 로 이어 한 줄씩 적는다)를 PATH 앞에 두고 cwd 에서 flow 를 띄운다. fail 에 맞는 첫 인자면 그 slcode 호출이 실패한다.
 *  orchestrate merge 는 진짜처럼 결과 줄(merged)을 낸다 — merge 선이 그 줄을 보고 부모에게 알린다 */
const MERGED = 'merged feat-x into main as 1a2b3c4d (test)';
async function scriptRun(name: string, vars: Record<string, string>, cwd?: string, fail?: string, merged = MERGED) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-'));
  const bin = path.join(root, 'bin'), calls = path.join(root, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'slcode'), `#!/bin/sh\nfor a in "$@"; do printf '%s|' "$a" >> ${calls}; done\necho >> ${calls}\n${fail ? `case "$*" in ${fail}*) echo "refused: $*" >&2; exit 1;; esac\n` : ''}case "$*" in "orchestrate merge"*) printf '%s\\n' '${merged}';; esac\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = { ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, SLCODE_SESSION_ID: 'self1234', SLCODE_SELF_END: '1' };
  const told: string[] = [];
  const noTeam: FlowTeam = { start: async () => { throw new Error('no teammates'); }, close: async () => {} };
  const f = new Flow({ dir: path.join(root, 'flow'), cwd: cwd ?? root, stateDir: path.join(root, 'state'), env, log: () => {}, team: noTeam, plugins: () => [], tell: (_from, text) => { told.push(text); } });
  await f.enter(flowFile(name), undefined, vars);
  const read = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : []);
  // 닫기는 1초 늦춰 따로 돈다 (land·abandon 스크립트)
  const settle = async () => { for (let i = 0; i < 160 && !read().some((c) => c.startsWith('close|')); i++) await new Promise((r) => setTimeout(r, 25)); };
  const output = () => (f.status().view?.runs ?? []).map((x) => fs.readFileSync(x.log, 'utf8')).join('');
  // land·abandon 은 동기 노드가 아니라 select 가 기다리지 않는다 — 실패하면 일하던 노드로 돌아가며 메시지가 온다
  const failed = async () => { for (let i = 0; i < 160 && !told.length; i++) await new Promise((r) => setTimeout(r, 25)); return { node: f.status().view?.node, text: told.join('\n') + output() }; };
  return { f, root, calls: read, told, settle, output, failed };
}

/** main 에 커밋 하나인 repo 와 그 위의 worktree (팀원이 일하는 곳) */
function repoWithWorktree(): { work: string; wt: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-orch-git-'));
  const work = path.join(root, 'repo');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'README.md'), 'hi\n');
  git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'init');
  git(work, 'worktree', 'add', '-q', '-b', 'feat-x', path.join(root, 'repo.worktrees', 'feat-x'));
  git(work, 'config', 'branch.feat-x.slcodeparent', 'main');
  return { work, wt: path.join(root, 'repo.worktrees', 'feat-x') };
}

test('등록 tool 의 dir·wt: dir 은 없으면 만들고 --cwd 로, wt 는 --worktree 와 팀원 flow 의 wt=true 로. 둘 다 주면 띄우지 않고 일하던 노드로', async () => {
  for (const [name, exit, flow, back] of [['orchestrator', 'leader', 'leader', 'orchestrate'], ['orchestrator', 'worker', 'worker', 'orchestrate'], ['leader', 'worker', 'worker', 'lead']]) {
    const vars = name === 'leader' ? { parent: 'orch0001' } : {};
    let r = await scriptRun(name, vars);
    const dir = path.join(r.root, 'new', 'place');
    await r.f.tool(name, exit, { name: 'NX', instructions: 'go', dir });
    assert.ok(fs.statSync(dir).isDirectory(), `${name}:${exit} dir 을 만든다`);
    assert.deepEqual(r.calls(), [`orchestrate|new|${flow}|-t|--cwd|${dir}|-n|NX|--|go|`], `${name}:${exit}`);
    await r.f.close();
    r = await scriptRun(name, vars);
    await r.f.tool(name, exit, { name: 'NX', instructions: 'go', wt: 'true' });
    assert.deepEqual(r.calls(), [`orchestrate|new|${flow}|-t|--worktree|-n|NX|--|go|`], `${name}:${exit}`);
    await r.f.close();
    r = await scriptRun(name, vars);
    const both = await r.f.tool(name, exit, { name: 'NX', instructions: 'go', dir, wt: 'true' });
    assert.deepEqual(r.calls(), [], `${name}:${exit} 둘 다면 띄우지 않는다`);
    assert.equal(both.view.node, back);
    assert.equal(both.call?.ok, false);
    assert.match(r.output(), /give dir or wt, not both/);
    // wt 는 "true" 만 받는다
    await assert.rejects(r.f.tool(name, exit, { name: 'NX', instructions: 'go', wt: 'squash' }), /wt/);
    await r.f.close();
  }
});

test('worktree 가 아닌 팀원: sync·merge 는 할 것이 없다고만 하고, abandon 은 아무것도 지우지 않고 보고한 뒤 닫는다', async () => {
  for (const [name, node] of [['worker', 'work'], ['leader', 'lead']]) {
    const r = await scriptRun(name, { parent: 'p1' });
    assert.equal((await r.f.tool(name, 'sync', {})).view.node, node);
    assert.equal((await r.f.tool(name, 'merge', { message: 'm' })).view.node, node);
    assert.match(r.output(), /nothing to sync[\s\S]*nothing to merge/);
    await r.f.next(name, 'abandon', { reason: 'wrong way' });
    await r.settle();
    assert.deepEqual(r.calls(), ['mail|p1|abandoned: wrong way|', 'close|self1234|'], name);
    await r.f.close();
  }
});

test('worktree 팀원의 land: 합치고(worker squash, leader no-ff) → 보고 → worktree 정리 → 닫기. 커밋하지 않은 변경이나 이 브랜치에서 갈라진 브랜치가 있으면 아무것도 하지 않고 일하던 노드로', async () => {
  for (const [name, node] of [['worker', 'work'], ['leader', 'lead']]) {
    const { work, wt } = repoWithWorktree();
    let r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt);
    await r.f.next(name, 'land', { summary: 'done', message: 'feat: x' });
    await r.settle();
    assert.deepEqual(r.calls(), [`orchestrate|merge|${name}|--|feat: x|`, 'mail|p1|landed: done|', 'team|clean-worktree|--self|', 'close|self1234|'], name);
    await r.f.close();
    // 커밋하지 않은 변경
    fs.writeFileSync(path.join(wt, 'wip.txt'), 'x\n');
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt);
    await r.f.next(name, 'land', { summary: 'done', message: 'm' });
    let back = await r.failed();
    assert.equal(back.node, node);
    assert.deepEqual(r.calls(), [], name);
    assert.match(back.text, /commit or remove these first/);
    await r.f.close();
    fs.rmSync(path.join(wt, 'wip.txt'));
    // 이 브랜치에서 갈라진 브랜치가 남아 있다
    git(work, 'branch', 'kid', 'feat-x'); git(work, 'config', 'branch.kid.slcodeparent', 'feat-x');
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt);
    await r.f.next(name, 'land', { summary: 'done', message: 'm' });
    back = await r.failed();
    assert.equal(back.node, node);
    assert.deepEqual(r.calls(), [], name);
    assert.match(back.text, /branches started from feat-x are still open: kid/);
    await r.f.close();
    // 합치기가 거절되면 보고하지 않는다
    git(work, 'branch', '-D', 'kid');
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt, 'orchestrate merge');
    await r.f.next(name, 'land', { summary: 'done', message: 'm' });
    back = await r.failed();
    assert.equal(back.node, node);
    assert.deepEqual(r.calls(), [`orchestrate|merge|${name}|--|m|`], name);
    await r.f.close();
  }
});

test('worktree 팀원의 sync·merge 는 자기 worktree 명령을 부르고, merge 는 합친 결과와 커밋 제목을 부모에게 알린다. abandon 은 key 를 넘겨 정리한다 — 정리가 거절되면(잃을 작업) 보고하지 않고 일하던 노드로', async () => {
  for (const [name, node] of [['worker', 'work'], ['leader', 'lead']]) {
    const { wt } = repoWithWorktree();
    let r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt);
    await r.f.tool(name, 'sync', {});
    await r.f.tool(name, 'merge', { message: 'part one\n\n<reason>\nwhy\n</reason>' });
    assert.deepEqual(r.calls().slice(0, 2), ['team|sync-worktree|--self|', `orchestrate|merge|${name}|--|part one`], name);
    // 여러 줄 메시지는 첫 줄(제목)만 알린다
    assert.equal(r.calls().at(-1), `mail|p1|${MERGED}: part one|`, name);
    // report 를 주면 결과 줄 아래에 붙여 보낸다 — 완료 보고를 따로 보내지 않아도 된다 (ticket slcode-orchestrate-rules)
    await r.f.tool(name, 'merge', { message: 'part two', report: 'changed: x\nleft: y' });
    assert.deepEqual(r.calls().slice(-3), [`mail|p1|${MERGED}: part two`, "changed: x", "left: y|"], name);
    const before = r.calls().length;
    await r.f.next(name, 'abandon', { reason: 'wrong', key: 'a1b2c' });
    await r.settle();
    assert.deepEqual(r.calls().slice(before), ['team|clean-worktree|--self|--key|a1b2c|', 'mail|p1|abandoned: wrong|', 'close|self1234|'], name);
    await r.f.close();
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt, 'team clean-worktree');
    await r.f.next(name, 'abandon', { reason: 'wrong' });
    const back = await r.failed();
    assert.equal(back.node, node);
    assert.deepEqual(r.calls(), ['team|clean-worktree|--self|'], name);
    assert.match(back.text, /show the user what would be lost; take abandon again with that key only when the user says so/);
    await r.f.close();
  }
});

test('merge 의 보고: 합칠 것이 없었으면 알리지 않고, parent 가 비었으면 보내지 않고, 보고가 실패해도 합친 것은 그대로라 일하던 노드로 돌아가 글만 남긴다. 합치기가 거절되면 알리지 않는다', async () => {
  for (const [name, node] of [['worker', 'work'], ['leader', 'lead']]) {
    const { wt } = repoWithWorktree();
    const merge = `orchestrate|merge|${name}|--|m|`;
    // 합칠 것이 없다
    let r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt, undefined, 'nothing to merge: feat-x adds no changes to main');
    assert.equal((await r.f.tool(name, 'merge', { message: 'm' })).view.node, node);
    assert.deepEqual(r.calls(), [merge], name);
    assert.match(r.output(), /nothing to merge: feat-x/);
    await r.f.close();
    // 보고가 실패한다 (그 이름의 세션이 없다)
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt, 'mail');
    assert.equal((await r.f.tool(name, 'merge', { message: 'm' })).view.node, node);
    assert.deepEqual(r.calls(), [merge, `mail|p1|${MERGED}: m|`], name);
    assert.match(r.output(), /merged, but could not tell p1/);
    await r.f.close();
    // 합치기가 거절된다
    r = await scriptRun(name, { parent: 'p1', wt: 'true' }, wt, 'orchestrate merge');
    assert.equal((await r.f.tool(name, 'merge', { message: 'm' })).view.node, node);
    assert.deepEqual(r.calls(), [merge], name);
    await r.f.close();
  }
  // parent 가 빈 worker (사용자가 /roleas worker 로 연 세션) — leader 는 parent 없이 lead 에 닿지 않는다
  const { wt } = repoWithWorktree();
  const r = await scriptRun('worker', { wt: 'true' }, wt);
  await r.f.tool('worker', 'merge', { message: 'm' });
  assert.deepEqual(r.calls(), ['orchestrate|merge|worker|--|m|']);
  assert.match(r.output(), /no parent set, so nobody was told/);
  await r.f.close();
});
