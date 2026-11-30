// 내장 플러그인 (ticket slcode-builtin-orchestrate) — builtinRoot 아래 폴더를 설치하지 않고 세션에 싣는다. 같은 이름이면 설치한 것이 이긴다, 프로필로 끈다, 상태 폴더에 쓰지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addPlugin, agentPaths, builtinPlugins, currentBuilds, listPlugins, loadSessionPlugins, pluginManifest, readConfig, reloadSessionPlugins, removePlugin } from '../src/agentPlugins.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-bi-${p}-`));
function write(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
}
/** 이름 하나짜리 플러그인 원본 — 지시문·skill·flow 하나씩 */
function plugin(dir: string, name: string, rule: string, version = '0.1.0') {
  write(dir, {
    'slcode-plugin.json': JSON.stringify({ name, version, parts: { main: {}, extra: { default: false } } }),
    'main/instructions/rule.md': rule,
    'main/skills/hi/SKILL.md': '---\ndescription: hi\n---\nhi',
    'main/flows/w/FLOW.yaml': 'start: a\nnodes:\n  a: { agent: main, exits: { done: b } }\n  b: { end: true }\n',
    'extra/instructions/extra.md': 'Extra rule.',
  });
}
/** 내장 폴더 — orch·tools 두 플러그인, 이름이 다른 폴더·manifest 없는 폴더·파일은 빠진다 */
function builtinRoot() {
  const root = tmp('builtin');
  plugin(path.join(root, 'orch'), 'orch', 'Builtin orch rule.');
  plugin(path.join(root, 'tools'), 'tools', 'Builtin tools rule.');
  plugin(path.join(root, 'misnamed'), 'other', 'never');
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(root, 'README.md'), 'not a plugin');
  return root;
}

test('builtinPlugins: 폴더 이름과 manifest 이름이 같은 폴더만, 이름순. root 가 없으면 빈 목록', () => {
  const root = builtinRoot();
  assert.deepEqual(builtinPlugins(root).map((b) => [b.name, b.version, b.dir]), [['orch', '0.1.0', path.join(root, 'orch')], ['tools', '0.1.0', path.join(root, 'tools')]]);
  assert.deepEqual(builtinPlugins(undefined), []);
  assert.deepEqual(builtinPlugins(path.join(root, 'nope')), []);
});

test('세션에 싣기: 내장이 설치한 것 앞에 실리고 상태 폴더의 config·installed 에는 쓰지 않는다. builtinRoot 가 없으면 지금 그대로', async () => {
  const dir = tmp('state'), root = builtinRoot(), user = tmp('user');
  plugin(user, 'mine', 'User rule.');
  await addPlugin(user, dir);
  const before = fs.readFileSync(agentPaths(dir).config, 'utf8');
  const sess = tmp('sess');
  const r = loadSessionPlugins(sess, {}, {}, dir, 'claude', undefined, {}, root);
  assert.deepEqual(r.loaded.map((l) => l.name), ['orch', 'tools', 'mine']);
  assert.deepEqual(r.notes, []);
  assert.equal(r.append, 'Builtin orch rule.\n\nBuiltin tools rule.\n\nUser rule.');
  assert.ok(fs.existsSync(path.join(sess, 'agent-plugins', 'orch', 'skills', 'hi', 'SKILL.md')), 'skill 이 링크 아래 빌드에 있다');
  assert.equal(fs.readFileSync(agentPaths(dir).config, 'utf8'), before, 'config.json 은 그대로');
  assert.deepEqual(fs.readdirSync(agentPaths(dir).installed), ['mine']);
  assert.deepEqual(Object.keys(readConfig(agentPaths(dir)).plugins), ['mine']);
  // builtinRoot 를 주지 않는 쪽(superlite-for-agents 사본)은 설치한 것만
  assert.deepEqual(loadSessionPlugins(tmp('sess'), {}, {}, dir).loaded.map((l) => l.name), ['mine']);
});

test('같은 이름이면 설치한 것이 이긴다 — 지우면 내장판이 돌아온다', async () => {
  const dir = tmp('state'), root = builtinRoot(), user = tmp('user');
  plugin(user, 'orch', 'User orch rule.', '9.0.0');
  await addPlugin(user, dir);
  let r = loadSessionPlugins(tmp('sess'), {}, {}, dir, 'claude', undefined, {}, root);
  assert.deepEqual(r.loaded.map((l) => [l.name, l.version]), [['tools', '0.1.0'], ['orch', '9.0.0']]);
  assert.match(r.append, /User orch rule\./);
  assert.doesNotMatch(r.append, /Builtin orch rule\./);
  assert.deepEqual(listPlugins(dir, root).map((x) => [x.name, x.builtin ?? false]), [['tools', true], ['orch', false]]);
  await removePlugin('orch', dir);
  r = loadSessionPlugins(tmp('sess'), {}, {}, dir, 'claude', undefined, {}, root);
  assert.deepEqual(r.loaded.map((l) => [l.name, l.version]), [['orch', '0.1.0'], ['tools', '0.1.0']]);
});

test('프로필: 내장도 플러그인마다 끄고, part 값을 프로필 층에서 받는다. rest=false 면 정하지 않은 내장은 실리지 않는다', () => {
  const dir = tmp('state'), root = builtinRoot();
  const r = loadSessionPlugins(tmp('sess'), {}, {}, dir, 'claude', { plugins: { tools: { on: false }, orch: { parts: { extra: true } } }, rest: true }, {}, root);
  assert.deepEqual(r.loaded.map((l) => l.name), ['orch']);
  assert.equal(r.append, 'Builtin orch rule.\n\nExtra rule.');
  assert.deepEqual(loadSessionPlugins(tmp('sess'), {}, {}, dir, 'claude', { plugins: {}, rest: false }, {}, root).loaded, []);
});

test('목록·manifest·빌드 비교·다시 싣기도 내장을 함께 본다', () => {
  const dir = tmp('state'), root = builtinRoot(), sess = tmp('sess');
  const rows = listPlugins(dir, root);
  assert.deepEqual(rows.map((x) => [x.name, x.builtin, x.installedAt, x.parts.map((p) => `${p.name}:${p.on}`).join(',')]), [['orch', true, 0, 'main:true,extra:false'], ['tools', true, 0, 'main:true,extra:false']]);
  assert.deepEqual(listPlugins(dir), []);
  const c = readConfig(agentPaths(dir));
  assert.deepEqual(Object.keys(pluginManifest(agentPaths(dir), c, 'orch', root).parts), ['main', 'extra']);
  assert.throws(() => pluginManifest(agentPaths(dir), c, 'orch'), /no agent plugin orch/);
  const loaded = loadSessionPlugins(sess, {}, {}, dir, 'claude', undefined, {}, root).loaded;
  const cur = currentBuilds({}, dir, 'claude', undefined, {}, {}, root);
  assert.deepEqual(Object.fromEntries(loaded.map((l) => [l.name, l.build])), cur, '같은 설정이면 빌드 식별자가 같다');
  // 내장 원본이 바뀌면(소스 체크아웃에서 고침) 빌드 식별자가 달라지고, 다시 싣기가 새 빌드로 링크를 바꾸며 지시문은 새 세션부터
  fs.writeFileSync(path.join(root, 'orch/main/instructions/rule.md'), 'Builtin orch rule v2.');
  assert.notEqual(currentBuilds({}, dir, 'claude', undefined, {}, {}, root).orch, cur.orch);
  const re = reloadSessionPlugins(sess, loaded, {}, {}, dir, 'claude', undefined, {}, root);
  assert.deepEqual(re.removed, []);
  assert.deepEqual(re.later, [{ name: 'orch', what: ['instructions'] }]);
  // builtinRoot 없이 다시 실으면 내장은 빠진다
  assert.deepEqual(reloadSessionPlugins(sess, re.loaded, {}, {}, dir).removed, ['orch', 'tools']);
});

test('Codex 세션도 내장 플러그인의 skill 폴더를 extra root 로 받는다', () => {
  const dir = tmp('state'), root = builtinRoot();
  const r = loadSessionPlugins(tmp('sess'), {}, {}, dir, 'codex', undefined, {}, root);
  assert.deepEqual(r.loaded.map((l) => l.name), ['orch', 'tools']);
  assert.equal(r.codex.roots.length, 2);
  assert.match(r.append, /Builtin orch rule\./);
});
