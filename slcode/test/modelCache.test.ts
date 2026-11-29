// 벤더별 마지막 모델 목록 (modelCache.ts, ticket slcode-model-switch-wait)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedModels, loginDir, saveModels } from '../src/modelCache.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-mcache-'));
const m = (value: string) => ({ value, displayName: value, description: '' });

test('modelCache: 벤더·로그인 폴더마다 따로 남고, 지금 벤더와 다른 로그인 폴더의 것은 내지 않는다', () => {
  const dir = tmp(), a = { HOME: '/h/a' }, b = { HOME: '/h/a', CLAUDE_CONFIG_DIR: '/h/b/.claude' };
  assert.equal(loginDir('claude', a), '/h/a/.claude');
  assert.equal(loginDir('codex', { HOME: '/h/a', CODEX_HOME: '/x' }), '/x');
  assert.equal(loginDir('antigravity', a), '/h/a/.gemini');
  assert.deepEqual(cachedModels(dir, a, null), {}, '파일이 없으면 빈 것');
  saveModels(dir, 'claude', a, [m('opus'), m('sonnet')]);
  saveModels(dir, 'codex', a, [m('gpt')]);
  saveModels(dir, 'claude', b, [m('haiku')]);
  assert.deepEqual(cachedModels(dir, a, 'codex'), { claude: [m('opus'), m('sonnet')] });
  assert.deepEqual(cachedModels(dir, b, null), { claude: [m('haiku')], codex: [m('gpt')] }, 'codex 는 같은 로그인 폴더(/h/a/.codex)');
  const file = path.join(dir, 'models.json'), c = JSON.parse(fs.readFileSync(file, 'utf8'));
  c.claude['/h/a/.claude'].at = 1; fs.writeFileSync(file, JSON.stringify(c));
  saveModels(dir, 'claude', a, []);
  saveModels(dir, 'claude', a, [m('opus'), m('sonnet')]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).claude['/h/a/.claude'].at, 1, '빈 목록·같은 목록은 쓰지 않는다');
  saveModels(dir, 'claude', a, [m('fable')]);
  assert.deepEqual(cachedModels(dir, a, null).claude, [m('fable')], '새 목록으로 덮어쓴다');
  fs.writeFileSync(path.join(dir, 'models.json'), '{broken');
  assert.deepEqual(cachedModels(dir, a, null), {}, '깨진 파일은 없는 것으로');
});
