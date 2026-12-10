// 플러그인 겹침 판정 (pluginOverlap.ts, ticket profile-plugin-conflict) — 설정 파일로 켠 Claude 플러그인과 inline 에이전트 플러그인의 이름이 같을 때
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enabledClaudePlugins } from '../slcode-plugin/src/agentExport.ts';
import { pluginOverlaps } from '../src/pluginOverlap.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-po-${p}-`));
const write = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };

test('enabledClaudePlugins: 사용자 < 프로젝트 < 로컬 차례로 덮고, 설치되지 않은 id·끈 id 는 뺀다. cwd 가 없으면 사용자 것만', () => {
  const config = tmp('cfg'), cwd = tmp('cwd');
  write(path.join(config, 'plugins/installed_plugins.json'), { version: 2, plugins: { 'core@slcode': [{}], 'core@hve': [{}], 'x@m': [{}] } });
  write(path.join(config, 'settings.json'), { enabledPlugins: { 'core@slcode': true, 'core@hve': true, 'gone@m': true } });
  write(path.join(cwd, '.claude/settings.json'), { enabledPlugins: { 'x@m': true } });
  write(path.join(cwd, '.claude/settings.local.json'), { enabledPlugins: { 'core@hve': false } });
  const ids = (l: { id: string }[]) => l.map((c) => c.id).sort();
  assert.deepEqual(ids(enabledClaudePlugins(['user', 'project', 'local'], config, cwd)), ['core@slcode', 'x@m']);
  assert.deepEqual(ids(enabledClaudePlugins(['user'], config, cwd)), ['core@hve', 'core@slcode']);
  assert.deepEqual(ids(enabledClaudePlugins(['user', 'project', 'local'], config, null)), ['core@hve', 'core@slcode']);
  assert.deepEqual(enabledClaudePlugins([], config, cwd), []);
  const hve = enabledClaudePlugins(['user'], config, null).find((c) => c.id === 'core@hve')!;
  assert.deepEqual([hve.name, hve.market, hve.file], ['core', 'hve', path.join(config, 'settings.json')]);
});

const c = (id: string) => ({ id, name: id.split('@')[0], market: id.split('@')[1], file: '~/.claude/settings.json' });

test('pluginOverlaps: 싣는 에이전트 플러그인이 같은 이름의 다른 플러그인을 가린다 — 자기 export 사본은 알리지 않는다', () => {
  const r = pluginOverlaps(['core'], [c('core@slcode'), c('core@hve')]);
  assert.deepEqual(r.map((o) => [o.kind, o.ids, o.fix]), [['hidden', ['core@hve'], null]]);
  assert.equal(r[0].text, 'core@hve ignored, shadowed by agent plugin core (~/.claude/settings.json)');
  assert.deepEqual(pluginOverlaps(['core'], [c('core@slcode')]), []);
});

test('pluginOverlaps: 싣지 않으면 같은 이름 둘 이상은 섞인다 — export 사본이 끼면 고칠 명령', () => {
  const mixed = pluginOverlaps([], [c('core@slcode'), c('core@hve')]);
  assert.deepEqual(mixed.map((o) => [o.kind, o.ids, o.fix]), [['mixed', ['core@slcode', 'core@hve'], 'slcode plugin export core --to claude --remove']]);
  assert.equal(mixed[0].text, 'core@slcode and core@hve both loaded as core (~/.claude/settings.json)');
  assert.equal(pluginOverlaps([], [c('a@m'), c('a@n'), c('a@o')])[0].text, 'a@m, a@n and a@o both loaded as a (~/.claude/settings.json)');
  assert.deepEqual(pluginOverlaps([], [c('a@m'), c('a@n')]).map((o) => [o.kind, o.fix]), [['mixed', null]]);
  // 하나뿐이거나(사본만 실리는 것은 bare 의 뜻이다) 이름이 다르면 아무것도 없다
  assert.deepEqual(pluginOverlaps([], [c('core@slcode')]), []);
  assert.deepEqual(pluginOverlaps(['core'], [c('x@hve'), c('core2@hve')]), []);
});
