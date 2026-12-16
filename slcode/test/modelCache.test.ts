// 벤더별 마지막 모델 목록 (modelCache.ts, ticket slcode-model-switch-wait·model-cache-stale)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedModels, loginDir, MODELS_TTL_MS, prefetchModels, saveModels } from '../src/modelCache.ts';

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
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).claude['/h/a/.claude'].at, 1, '빈 목록은 쓰지 않는다');
  saveModels(dir, 'claude', a, [m('opus'), m('sonnet')]);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).claude['/h/a/.claude'].at > 1, '같은 목록이어도 받은 때를 새로 한다 (기한)');
  saveModels(dir, 'claude', a, [m('fable')]);
  assert.deepEqual(cachedModels(dir, a, null).claude, [m('fable')], '새 목록으로 덮어쓴다');
  fs.writeFileSync(path.join(dir, 'models.json'), '{broken');
  assert.deepEqual(cachedModels(dir, a, null), {}, '깨진 파일은 없는 것으로');
});

test('modelCache: prefetchModels 는 기한(1시간)이 지났거나 없는 벤더만 다시 받고, all 이면 기한 안의 것도 — 가짜 codex·가짜 키의 Claude Code (ticket model-cache-stale)', async (t) => {
  const prev = process.env.SLCODE_CODEX_BIN;
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}`;
  t.after(() => { if (prev === undefined) delete process.env.SLCODE_CODEX_BIN; else process.env.SLCODE_CODEX_BIN = prev; });
  const dir = tmp(), home = tmp(), cwd = tmp(), signal = new AbortController().signal;
  const env = { PATH: process.env.PATH, HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' };
  const file = path.join(dir, 'models.json');
  const seed = (age: number) => fs.writeFileSync(file, JSON.stringify({
    claude: { [`${home}/.claude`]: { at: Date.now() - age, models: [m('opus-old')] } },
    codex: { [`${home}/.codex`]: { at: Date.now() - age, models: [m('gpt-old')] } },
  }));
  const now = () => Object.fromEntries(Object.entries(cachedModels(dir, env, null)).map(([v, l]) => [v, l!.map((x) => x.value)]));
  seed(MODELS_TTL_MS - 60_000);
  await prefetchModels(dir, env, cwd, null, signal);
  assert.deepEqual(now(), { claude: ['opus-old'], codex: ['gpt-old'] }, '기한 안이면 받지 않는다');
  await prefetchModels(dir, env, cwd, 'claude', signal, true);
  assert.deepEqual(now(), { claude: ['opus-old'], codex: ['fake-model'] }, 'all 이면 기한 안의 것도, except 는 빼고');
  seed(MODELS_TTL_MS + 60_000);
  await prefetchModels(dir, env, cwd, 'codex', signal);
  const r = now();
  assert.equal(r.codex[0], 'gpt-old', 'except(지금 벤더)는 받지 않는다');
  assert.ok(r.claude.includes('opus') && !r.claude.includes('opus-old'), `기한이 지난 Claude 목록은 Claude Code 의 목록으로: ${r.claude}`);
});
