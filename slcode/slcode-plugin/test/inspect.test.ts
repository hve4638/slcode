// 에이전트 플러그인 분석 (ticket plugin-inspect) — 폴더·설치한 이름·내장·애드온을 같은 꼴로, 든 것과 오류·경고·빠지는 것, 글 내용 자르기.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addPlugin } from '../src/agentPlugins.ts';
import { inspectPlugin, inspectText, isFolderArg, type InspectResult } from '../src/agentInspect.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-inspect-${p}-`));
function write(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
}
const msgs = (r: InspectResult, level: 'error' | 'warning') => r.problems.filter((p) => p.level === level).map((p) => `${p.file ?? '-'}: ${p.message}`);
const has = (list: string[], re: RegExp) => assert.ok(list.some((l) => re.test(l)), `${re} in\n${list.join('\n')}`);
const state = tmp('state'); // esbuild·typescript 캐시를 함께 쓴다

test('isFolderArg: / 나 \\ 가 들어가거나 . 으로 시작하면 폴더', () => {
  assert.deepEqual(['core', './core', '/a/b', 'a\\b', '.', 'my-plugin'].map(isFolderArg), [false, true, true, true, true, false]);
});

test('폴더: part 별로 든 것과 오류·경고 — 빌드가 빼는 것은 오류, 실리지만 고칠 것은 경고, 빠지는 것은 lost', async () => {
  const dir = tmp('bad');
  write(dir, {
    'slcode-plugin.json': JSON.stringify({ name: 'bad', version: '1.0.0', part: {}, options: { proactive: { type: 'boolean' } }, parts: { main: { required: true, requried: true }, extra: { default: false }, ghost: {} } }),
    'main/skills/s1/SKILL.md': '---\naliases: [s1]\n---\n# S1\n${CLAUDE_PLUGIN_ROOT}/nothing/here.md\n',
    'main/instructions/a.md': '---\nif: nope\ntitle: x\n---\nhello\n',
    'main/hooks/hooks.json': JSON.stringify({ hooks: [{ type: 'script', file: 'hooks/h.ts' }, { type: 'script' }, { type: 'command', event: 'Stop', command: '${CLAUDE_PLUGIN_ROOT}/bin/run.sh', compat: 'claude' }] }),
    'main/hooks/h.ts': "import { slcode } from 'slcode/api';\nslcode.on('Stop', (h) => { h.updateInput({}); });\nslcode.run();\n",
    'main/commands/hi/COMMAND.ts': "import { slcode } from 'slcode/api';\nslcode.command({ description: 'say hi', argumentHint: '<who>', run() {} });\n",
    'main/commands/Bad/COMMAND.ts': "import { slcode } from 'slcode/api';\nslcode.command({ description: 'x', run() {} });\n",
    'main/.mcp.json': '{ broken',
    'main/bin/run.sh': 'echo hi',
    'main/flows/f1/FLOW.yaml': 'description: first flow\nstart: a\nnodes: { a: { bogus: 1 } }\n',
    'main/raw/claude/agents/rev.md': '---\nname: rev\n---\nreview\n',
    'extra/skills/s2/SKILL.md': '---\ndescription: two\n---\nok\n',
    'extra/skills/s2/SKILL.ko.md': '둘\n',
    'extra/skills/s2/SKILL.ja.md': 'ni\n',
    'extra/skills/s2/SKILL.backup.md': 'not a language\n',
    'extra/skills/s2/refs/SKILL.ko.md': 'not beside SKILL.md\n',
    'extra/.mcp.json': JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['x.js'] }, old: { type: 'sse', url: 'https://x/sse' }, nocmd: { args: ['x'] } } }),
    'extra/bin/run.sh': 'echo hi2',
    'notes/a.md': 'not a part',
  });
  fs.chmodSync(path.join(dir, 'extra/bin/run.sh'), 0o755);
  const r = await inspectPlugin(dir, state, { checkFlow: (text) => { if (text.includes('bogus')) throw new Error(`${path.join(dir, 'main/flows/f1/FLOW.yaml')}: node a: bad`); } });
  assert.equal(r.from, 'folder');
  assert.deepEqual(r.parts.map((p) => [p.name, p.required, p.default]), [['main', true, true], ['extra', false, false], ['ghost', false, true]]);
  const main = r.parts[0].items;
  assert.deepEqual(main.map((i) => `${i.kind} ${i.name}`), ['skill s1', 'instruction a', 'hook hooks/h.ts', 'hook Stop', 'command /Bad', 'command /hi', 'flow f1', 'agent rev', 'bin run.sh', 'file .mcp.json']);
  assert.equal(main.find((i) => i.name === 'hooks/h.ts')!.detail, 'Stop', '스크립트가 등록한 이벤트');
  assert.deepEqual([main.find((i) => i.name === '/hi')!.description, main.find((i) => i.name === '/hi')!.detail], ['say hi', '<who>']);
  assert.equal(main.find((i) => i.kind === 'flow')!.description, 'first flow');
  assert.equal(main.find((i) => i.kind === 'agent')!.only, 'claude');
  assert.match(main.find((i) => i.kind === 'instruction')!.text!, /hello/);
  assert.equal(r.parts[1].items.find((i) => i.kind === 'mcp')!.detail, 'node x.js');
  assert.deepEqual(r.parts[1].items.find((i) => i.name === 's2')!.variants, [
    { file: 'extra/skills/s2/SKILL.backup.md', text: 'not a language\n' }, { file: 'extra/skills/s2/SKILL.ja.md', text: 'ni\n' }, { file: 'extra/skills/s2/SKILL.ko.md', text: '둘\n' },
  ], 'SKILL.md 옆의 SKILL.*.md 만, 파일 이름 순 — 번역본인지는 화면이 가린다');
  assert.equal(main.find((i) => i.name === 's1')!.variants, undefined);
  const errors = msgs(r, 'error'), warnings = msgs(r, 'warning');
  has(errors, /^main\/skills\/s1: alias s1 refers to the skill itself/);
  has(errors, /^main\/commands\/Bad: command name must match/);
  has(errors, /^main\/\.mcp\.json: is not a valid JSON object/);
  has(errors, /^extra\/\.mcp\.json: MCP server old: type sse: .*put an SSE or other Claude-only server in raw\/claude\/\.mcp\.json\): the build leaves this entry out$/);
  has(errors, /^extra\/\.mcp\.json: MCP server nocmd: stdio without command: .*with url: the build leaves this entry out$/);
  has(errors, /^main\/hooks\/hooks\.json: \[1\] script needs file/);
  has(errors, /^main\/flows\/f1\/FLOW\.yaml: node a: bad$/);
  has(warnings, /^slcode-plugin\.json: unknown key part /);
  has(warnings, /^slcode-plugin\.json: unknown key parts\.main\.requried /);
  has(warnings, /^-: part folder ghost does not exist/);
  has(warnings, /^-: folder notes is not a part/);
  has(warnings, /^extra\/bin\/run\.sh: overrides bin\/run\.sh of part main/);
  has(warnings, /^main\/instructions\/a\.md: if: nope \(no boolean option nope\)/);
  has(warnings, /^main\/instructions\/a\.md: only "if" is read/);
  has(warnings, /^main\/skills\/s1\/SKILL\.md: \$\{CLAUDE_PLUGIN_ROOT\}\/nothing\/here\.md does not exist/);
  has(warnings, /^main\/skills\/s1\/SKILL\.md: no description/);
  has(warnings, /^main\/raw\/claude\/agents\/rev\.md: Claude does not load a subagent/);
  has(warnings, /^main\/bin\/run\.sh: not executable/);
  has(warnings, /^main\/hooks\/h\.ts: line 2: .*updateInput/);
  assert.ok(!warnings.some((w) => /bin\/run\.sh does not exist/.test(w)), '빌드에 있는 경로는 알리지 않는다');
  assert.ok(r.problems.findIndex((p) => p.level === 'warning') > r.problems.findLastIndex((p) => p.level === 'error'), '오류가 먼저');
  assert.deepEqual(r.lost, { claude: [], codex: ['main/raw/claude'] }, '등급은 raw/ 만 본다 — 훅·명령은 넣지 않는다');
  const text = inspectText(r);
  assert.match(text, /^bad {2}1\.0\.0 {2}partial {2}folder /);
  assert.match(text, /problems {2}7 errors · \d+ warnings/);
  assert.ok(!text.includes('hello'), '사람용 출력에는 내용이 없다');
});

test('이름: 설치한 플러그인은 설치 복사본을 애드온까지 합쳐서, 내장, 애드온은 그 폴더만. 없으면 던진다. manifest 를 읽지 못하면 오류 하나', async () => {
  const dir = tmp('state-names');
  const base = tmp('base'), addon = tmp('addon'), builtin = tmp('builtin');
  write(base, { 'slcode-plugin.json': JSON.stringify({ name: 'base', version: '1.0.0', parts: { main: {} } }), 'main/instructions/a.md': 'A' });
  write(addon, { 'slcode-addon.json': JSON.stringify({ name: 'ext', version: '0.1.0', addon: { base: 'base', version: '^1.0.0' }, parts: { more: {} } }), 'more/skills/x/SKILL.md': '---\ndescription: x\n---\nx' });
  write(path.join(builtin, 'orch'), { 'slcode-plugin.json': JSON.stringify({ name: 'orch', version: '0.2.0', parts: { main: {} } }), 'main/flows/w/FLOW.yaml': 'description: w\n' });
  await addPlugin(base, dir); await addPlugin(addon, dir);
  const b = await inspectPlugin('base', dir);
  assert.deepEqual([b.from, b.source, b.parts.map((p) => [p.name, p.addon]), b.addons.map((a) => a.name)], ['installed', base, [['main', null], ['more', 'ext']], ['ext']]);
  assert.equal(b.parts[1].items[0].file, 'more/skills/x/SKILL.md');
  assert.ok(fs.existsSync(path.join(b.parts[1].root, b.parts[1].items[0].file)), 'part root 기준 경로');
  const e = await inspectPlugin('ext', dir);
  assert.deepEqual([e.from, e.addon, e.parts.map((p) => p.name)], ['addon', { base: 'base', version: '^1.0.0' }, ['more']]);
  const o = await inspectPlugin('orch', dir, { builtinRoot: builtin });
  assert.deepEqual([o.from, o.version, o.parts[0].items.map((i) => `${i.kind} ${i.name} ${i.description}`)], ['builtin', '0.2.0', ['flow w w']]);
  await assert.rejects(inspectPlugin('nope', dir), /no agent plugin nope/);
  await assert.rejects(inspectPlugin(path.join(dir, 'nope'), dir), /no folder /);
  const broken = tmp('broken');
  write(broken, { 'slcode-plugin.json': '{ "name": 1 }' });
  const x = await inspectPlugin(broken, dir);
  assert.deepEqual([x.version, x.parts, x.problems.map((p) => [p.level, p.file])], [null, [], [['error', 'slcode-plugin.json']]]);
});

test('내용: 파일당 64KB 까지, 넘으면 truncated. 바이너리는 내용 없이', async () => {
  const dir = tmp('big');
  write(dir, { 'slcode-plugin.json': JSON.stringify({ name: 'big', parts: { main: {} } }), 'main/instructions/big.md': 'x'.repeat(70 * 1024), 'main/data.bin': 'a\0b' });
  const r = await inspectPlugin(dir, state);
  const [big, bin] = [r.parts[0].items.find((i) => i.kind === 'instruction')!, r.parts[0].items.find((i) => i.kind === 'file')!];
  assert.deepEqual([big.text!.length, big.truncated], [64 * 1024, true]);
  assert.deepEqual([bin.text, bin.truncated], [undefined, undefined]);
  assert.equal(r.problems.length, 0);
});
