// 에이전트 플러그인 만들기·고치기 (ticket plugin-editor) — 원본 폴더만 쓰고 설치는 따로, 빈 틀, JSON 안의 항목, part·옵션, 복사해서 고치기, --strict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addPlugin, agentPaths, listPlugins, readConfig, updatePlugin } from '../src/agentPlugins.ts';
import { addItem, copyPlugin, editManifest, editRoot, newPlugin, removeItem, saveItem } from '../src/agentEdit.ts';
import { inspectPlugin } from '../src/agentInspect.ts';
import { pluginCommand } from '../src/cli.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-edit-${p}-`));
const read = (f: string) => fs.readFileSync(f, 'utf8');
const row = (state: string, name: string) => listPlugins(state).find((r) => r.name === name)!;
const cache = tmp('cache'); // esbuild(agent-plugins/tools)·typescript 캐시를 시험끼리 함께 쓴다 — 상태 폴더마다 다시 받지 않게
for (const d of ['tools', 'typescript']) fs.mkdirSync(path.join(cache, d));
const fresh = () => {
  const s = tmp('state');
  fs.mkdirSync(path.join(s, 'agent-plugins'));
  fs.symlinkSync(path.join(cache, 'tools'), path.join(s, 'agent-plugins', 'tools'));
  fs.symlinkSync(path.join(cache, 'typescript'), path.join(s, 'typescript'));
  return s;
};

test('new: 빈 템플릿을 만들고 설치까지 — 설치본에도 빈 part 폴더, 이름은 폴더 이름. 비지 않은 폴더·설치된 이름은 거절', async () => {
  const state = fresh(), dir = path.join(tmp('new'), 'my-tools');
  const r = await newPlugin(dir, state);
  assert.equal(r.name, 'my-tools');
  assert.deepEqual(JSON.parse(read(path.join(dir, 'slcode-plugin.json'))), { name: 'my-tools', version: '0.1.0', parts: { main: {} } });
  assert.ok(fs.statSync(path.join(agentPaths(state).installed, 'my-tools', 'main')).isDirectory(), '설치본의 빈 part 폴더');
  assert.deepEqual([row(state, 'my-tools').editable, row(state, 'my-tools').edited], [true, false]);
  assert.equal(editRoot('my-tools', state), dir);
  await assert.rejects(newPlugin(dir, state), /not an empty folder/);
  await assert.rejects(newPlugin(path.join(tmp('again'), 'my-tools'), state), /already installed/);
  await assert.rejects(newPlugin(path.join(tmp('bad'), '..x'), state), /name must match/);
});

test('편집은 원본만 쓴다 — edited 가 켜지고, 업데이트하면 꺼진다', async () => {
  const state = fresh(), dir = path.join(tmp('e'), 'p1');
  await newPlugin(dir, state);
  const it = addItem('p1', 'main', 'skill', 'review', state);
  assert.deepEqual([it.kind, it.name, it.file], ['skill', 'review', 'main/skills/review/SKILL.md']);
  assert.match(it.text, /^---\nname: review\ndescription: \n---/);
  assert.equal(fs.existsSync(path.join(agentPaths(state).installed, 'p1', 'main/skills')), false, '설치본은 그대로');
  assert.equal(row(state, 'p1').edited, true);
  saveItem('p1', it.file, '---\nname: review\ndescription: 바뀐 코드를 읽는다\n---\nbody\n', null, state);
  assert.match(read(path.join(dir, 'main/skills/review/SKILL.md')), /바뀐 코드를 읽는다/);
  await updatePlugin('p1', state);
  assert.equal(row(state, 'p1').edited, false);
  assert.match(read(path.join(agentPaths(state).installed, 'p1', 'main/skills/review/SKILL.md')), /바뀐 코드를 읽는다/);
});

test('파일 위치: part 밖·.. ·manifest 에 없는 part 는 거절, 깨진 manifest 는 쓰지 않는다', async () => {
  const state = fresh(), dir = path.join(tmp('w'), 'p2');
  await newPlugin(dir, state);
  for (const f of ['main/../x', '/etc/passwd', 'other/a.md', 'main', 'main//a.md']) assert.throws(() => saveItem('p2', f, 'x', null, state), /not a file of a part/, f);
  assert.throws(() => saveItem('p2', 'slcode-plugin.json', '{ "name": ', null, state), /not JSON/);
  assert.equal(JSON.parse(read(path.join(dir, 'slcode-plugin.json'))).name, 'p2');
  saveItem('p2', 'slcode-plugin.json', JSON.stringify({ name: 'p2', version: '0.2.0', parts: { main: {} } }), null, state);
  assert.equal(JSON.parse(read(path.join(dir, 'slcode-plugin.json'))).version, '0.2.0');
});

test('빈 틀: 종류마다 파일과 hooks.json·.mcp.json 항목 — 검사에 오류가 없고, 이름이 겹치면 거절', async () => {
  const state = fresh(), dir = path.join(tmp('t'), 'p3');
  await newPlugin(dir, state);
  const made = [
    addItem('p3', 'main', 'skill', 's1', state), addItem('p3', 'main', 'instruction', 'style', state), addItem('p3', 'main', 'hook', 'guard', state),
    addItem('p3', 'main', 'hookCommand', 'Stop', state), addItem('p3', 'main', 'command', 'note', state), addItem('p3', 'main', 'mcp', 'docs', state),
    addItem('p3', 'main', 'flow', 'release', state), addItem('p3', 'main', 'agent', 'rev', state),
  ];
  assert.deepEqual(made.map((x) => x.file), ['main/skills/s1/SKILL.md', 'main/instructions/style.md', 'main/hooks/guard.ts', 'main/hooks/hooks.json', 'main/commands/note/COMMAND.ts', 'main/.mcp.json', 'main/flows/release/FLOW.yaml', 'main/raw/claude/agents/rev.md']);
  assert.deepEqual(made[3].at, ['hooks', 1]);
  assert.deepEqual(made[5].at, ['mcpServers', 'docs']);
  assert.deepEqual(JSON.parse(read(path.join(dir, 'main/hooks/hooks.json'))).hooks, [{ type: 'script', file: 'hooks/guard.ts' }, { type: 'command', event: 'Stop', command: '', compat: 'claude' }]);
  const flowChecked: string[] = [];
  const r = await inspectPlugin(dir, state, { checkFlow: (_t, f) => { flowChecked.push(f); } });
  const at = (name: string) => r.parts[0].items.find((i) => i.name === name)!;
  assert.deepEqual(at('Stop').at, ['hooks', 1], 'inspect 가 같은 위치를 낸다');
  assert.deepEqual(at('docs').at, ['mcpServers', 'docs']);
  assert.equal(flowChecked.length, 1);
  assert.deepEqual(r.problems.filter((p) => p.level === 'error' && p.file !== 'main/.mcp.json').map((p) => `${p.file}: ${p.message}`), [], '빈 틀은 오류가 없다 (MCP 명령만 비어 있다)');
  assert.throws(() => addItem('p3', 'main', 'skill', 's1', state), /main\/skills\/s1 already exists/);
  assert.throws(() => addItem('p3', 'main', 'mcp', 'docs', state), /already exists/);
  assert.throws(() => addItem('p3', 'main', 'skill', 'Bad', state), /name must match/);
  assert.throws(() => addItem('p3', 'main', 'hookCommand', 'Nope', state), /event must be one of/);
  assert.throws(() => addItem('p3', 'nope', 'skill', 'x', state), /no part nope/);
});

test('JSON 안의 항목: 그 위치만 바꾸고 빼고, JSON 이 아니면 거절', async () => {
  const state = fresh(), dir = path.join(tmp('j'), 'p4');
  await newPlugin(dir, state);
  addItem('p4', 'main', 'hookCommand', 'Stop', state);
  const second = addItem('p4', 'main', 'hookCommand', 'SessionStart', state);
  saveItem('p4', second.file, JSON.stringify({ type: 'command', event: 'SessionStart', command: 'echo hi', compat: 'claude' }), second.at, state);
  assert.equal(JSON.parse(read(path.join(dir, 'main/hooks/hooks.json'))).hooks[1].command, 'echo hi');
  assert.throws(() => saveItem('p4', second.file, '{ broken', second.at, state), /not JSON/);
  removeItem('p4', 'main/hooks/hooks.json', ['hooks', 0], state);
  assert.deepEqual(JSON.parse(read(path.join(dir, 'main/hooks/hooks.json'))).hooks.map((h: { event: string }) => h.event), ['SessionStart'], '배열은 자리를 당긴다');
  assert.throws(() => removeItem('p4', 'main/hooks/hooks.json', ['hooks', 5], state), /no entry at hooks.5/);
});

test('지우기: skill 은 폴더째, 훅 스크립트는 파일과 그 hooks.json 항목, manifest 는 거절', async () => {
  const state = fresh(), dir = path.join(tmp('r'), 'p5');
  await newPlugin(dir, state);
  addItem('p5', 'main', 'skill', 's1', state);
  fs.writeFileSync(path.join(dir, 'main/skills/s1/SKILL.ko.md'), '번역\n');
  addItem('p5', 'main', 'hook', 'guard', state);
  addItem('p5', 'main', 'hookCommand', 'Stop', state);
  removeItem('p5', 'main/skills/s1/SKILL.md', null, state);
  assert.equal(fs.existsSync(path.join(dir, 'main/skills/s1')), false);
  removeItem('p5', 'main/hooks/guard.ts', null, state);
  assert.equal(fs.existsSync(path.join(dir, 'main/hooks/guard.ts')), false);
  assert.deepEqual(JSON.parse(read(path.join(dir, 'main/hooks/hooks.json'))).hooks.map((h: { type: string }) => h.type), ['command']);
  assert.throws(() => removeItem('p5', 'slcode-plugin.json', null, state), /cannot be removed/);
});

test('part·옵션: 더하고 빼고, manifest 가 깨지는 바꿈은 쓰지 않는다', async () => {
  const state = fresh(), dir = path.join(tmp('m'), 'p6');
  await newPlugin(dir, state);
  editManifest('p6', { addPart: 'extra' }, state);
  assert.ok(fs.statSync(path.join(dir, 'extra')).isDirectory());
  editManifest('p6', { addOption: { name: 'strict', type: 'boolean', default: true, label: '엄격' } }, state);
  assert.deepEqual(JSON.parse(read(path.join(dir, 'slcode-plugin.json'))).options, { strict: { type: 'boolean', default: true, label: '엄격' } });
  assert.throws(() => editManifest('p6', { addOption: { name: 'n', type: 'number', default: 'x' } }, state), /default must be a number/);
  assert.throws(() => editManifest('p6', { addPart: 'strict' }, state), /both a part and an option/);
  const m = JSON.parse(read(path.join(dir, 'slcode-plugin.json')));
  m.parts.extra = { when: { part: { main: true } } };
  fs.writeFileSync(path.join(dir, 'slcode-plugin.json'), JSON.stringify(m));
  assert.throws(() => editManifest('p6', { removePart: 'main' }, state), /main/, 'extra 의 when 이 main 을 가리킨다');
  assert.ok(fs.existsSync(path.join(dir, 'main')), '거절하면 폴더도 그대로');
  editManifest('p6', { removePart: 'extra' }, state);
  editManifest('p6', { removeOption: 'strict' }, state);
  assert.deepEqual(Object.keys(JSON.parse(read(path.join(dir, 'slcode-plugin.json'))).parts), ['main']);
  assert.equal(fs.existsSync(path.join(dir, 'extra')), false);
});

test('복사해서 고치기: 내장 원본을 폴더로 복사해 설치하고 출처가 그 폴더가 된다. 원본 폴더가 없는 플러그인은 고칠 수 없다', async () => {
  const state = fresh(), builtin = tmp('builtin');
  fs.mkdirSync(path.join(builtin, 'orch/main/skills/a'), { recursive: true });
  fs.writeFileSync(path.join(builtin, 'orch/slcode-plugin.json'), JSON.stringify({ name: 'orch', version: '0.1.0', parts: { main: {}, empty: {} } }));
  fs.writeFileSync(path.join(builtin, 'orch/main/skills/a/SKILL.md'), '---\ndescription: a\n---\nA\n');
  assert.throws(() => editRoot('orch', state), /no installed agent plugin orch/);
  const to = path.join(tmp('copy'), 'orch');
  await copyPlugin('orch', to, state, process.env, builtin);
  assert.equal(read(path.join(to, 'main/skills/a/SKILL.md')), '---\ndescription: a\n---\nA\n');
  assert.ok(fs.statSync(path.join(to, 'empty')).isDirectory());
  assert.equal(readConfig(agentPaths(state)).plugins.orch.source, to);
  assert.equal(editRoot('orch', state), to);
  await assert.rejects(copyPlugin('orch', to, state, process.env, builtin), /not an empty folder/);
  fs.rmSync(to, { recursive: true });
  assert.throws(() => editRoot('orch', state), /folder of orch is gone/);
  assert.equal(row(state, 'orch').editable, false);
});

test('--strict: 검사에 오류가 있으면 설치하지 않는다. 없으면 add 와 같다', async () => {
  const state = fresh(), dir = path.join(tmp('s'), 'p7');
  fs.mkdirSync(path.join(dir, 'main/hooks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'slcode-plugin.json'), JSON.stringify({ name: 'p7', version: '0.1.0', parts: { main: {} } }));
  fs.writeFileSync(path.join(dir, 'main/hooks/hooks.json'), JSON.stringify({ hooks: [{ type: 'command', event: 'Stop', command: 'echo' }] }));
  const usage = (m: string): never => { throw new Error(`usage ${m}`); };
  const out: string[] = [];
  const log = console.log; console.log = (s: string) => out.push(s);
  try {
    await assert.rejects(pluginCommand('add', [dir], { strict: true }, state, usage), /not installed: 1 error\(s\) — main\/hooks\/hooks.json: \[0\] compat must be "claude"/);
    assert.equal(readConfig(agentPaths(state)).plugins.p7, undefined);
    await pluginCommand('add', [dir], {}, state, usage);
    assert.ok(readConfig(agentPaths(state)).plugins.p7, '플래그가 없으면 고장 난 항목만 빼고 설치한다');
    fs.writeFileSync(path.join(dir, 'main/hooks/hooks.json'), JSON.stringify({ hooks: [{ type: 'command', event: 'Stop', command: 'echo', compat: 'claude' }] }));
    await pluginCommand('update', ['p7'], { strict: true }, state, usage);
    assert.equal(row(state, 'p7').edited, false);
  } finally { console.log = log; }
});

test('addPlugin 의 check 는 주소에서 받은 폴더에도 — 던지면 설치하지 않는다', async () => {
  const state = fresh(), dir = path.join(tmp('c'), 'p8');
  fs.mkdirSync(path.join(dir, 'main'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'slcode-plugin.json'), JSON.stringify({ name: 'p8', version: '0.1.0', parts: { main: {} } }));
  const seen: string[] = [];
  await assert.rejects(addPlugin(dir, state, process.env, undefined, async (d) => { seen.push(d); throw new Error('no'); }), /no/);
  assert.deepEqual(seen, [dir]);
  assert.equal(readConfig(agentPaths(state)).plugins.p8, undefined);
});
