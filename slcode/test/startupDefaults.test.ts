import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectSession } from '../src/client.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';
import { FILES } from '../src/protocol.ts';
import { serveSession } from '../src/serve.ts';
import { rememberChoice, startupDefaults } from '../src/startupDefaults.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-default-'));
function setup(t: TestContext) {
  const dir = tmp(), cwd = tmp(), home = tmp();
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  process.env.HOME = home;
  process.env.SLCODE_CODEX_BIN = process.execPath + ' ' + path.resolve(import.meta.dirname, 'fixtures/fake-codex.mjs');
  process.env.SLCODE_AGY_BIN = process.execPath + ' ' + path.resolve(import.meta.dirname, 'fixtures/fake-agy.mjs');
  const meta = (id: string) => EventLog.open(corePaths(dir).sessionsDir, id)!.meta;
  const file = path.join(dir, FILES.startupDefaults);
  return { dir, cwd, meta, file };
}

test('전역 시작값: 명시한 옵션, 일반 RPC, 자식 상속, 재개는 화면에서 고른 값을 덮어쓰지 않는다', async (t) => {
  const { dir, cwd, file, meta } = setup(t);
  const h = await serveSession({ dir, cwd, web: false, vendor: 'codex', permissionMode: 'bypassPermissions' });
  const id = h.session.id, c = await connectSession(h.sock);
  try {
    await c.request('session.models', { id });
    assert.ok(!fs.existsSync(file));
    await c.request('session.setModel', { id, model: 'fake-model', remember: true });
    await c.request('session.setEffort', { id, effort: 'high', remember: true });
    assert.equal(startupDefaults(dir, 'main').permissionMode, undefined, '모델을 고를 때 실행 옵션의 전체 액세스를 기억하지 않는다');
    await c.request('session.setMode', { id, mode: 'default', remember: true });
    await c.request('session.setMode', { id, mode: 'bypassPermissions' });
    await c.request('session.setModel', { id, model: 'only-here' });
    await c.request('session.setEffort', { id, effort: 'high', remember: true });
    assert.equal(startupDefaults(dir, 'main').model, 'fake-model', 'effort만 고르면 이 세션에서만 쓴 모델은 따라가지 않는다');
    await c.request('session.setEffort', { id, effort: 'low' });
    const kid = await c.request('session.spawnChild', { id, cwd, team: { endWithLeader: true } });
    assert.equal(meta(kid.id).model, 'only-here');
    assert.equal(meta(kid.id).effort, 'low');
    assert.equal(meta(kid.id).permissionMode, 'bypassPermissions');
    const next = await serveSession({ dir, cwd: tmp(), web: false });
    try {
      const m = meta(next.session.id);
      assert.deepEqual([m.vendor, m.model, m.effort, m.permissionMode], ['codex', 'fake-model', 'high', 'default']);
    } finally { await next.close('test'); }
  } finally { c.close(); await h.close('test'); }

  const resumed = await serveSession({ dir, cwd, web: false, resume: id });
  try {
    assert.equal(meta(id).model, 'only-here');
    assert.equal(meta(id).permissionMode, 'bypassPermissions');
  } finally { await resumed.close('test'); }
  const explicit = await serveSession({ dir, cwd, web: false, vendor: 'antigravity', model: 'fake-pro', effort: 'low', permissionMode: 'auto' });
  try {
    const m = meta(explicit.session.id);
    assert.deepEqual([m.vendor, m.model, m.effort, m.permissionMode], ['antigravity', 'fake-pro', 'low', 'auto']);
  } finally { await explicit.close('test'); }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { main: { vendor: 'codex', model: 'fake-model', effort: 'high', permissionMode: 'default' } });
  assert.deepEqual(startupDefaults(tmp(), 'main'), {});
});

test('전역 시작값: 사라진 모델과 지원하지 않는 권한을 적용하지 않고 자동 대체 값도 저장하지 않는다', async (t) => {
  const { dir, cwd, file, meta } = setup(t);
  for (const [vendor, fallback] of [['codex', 'fake-model'], ['antigravity', 'fake-flash']] as const) {
    const original = JSON.stringify({ main: { vendor, model: 'gone', effort: 'gone', permissionMode: 'obsolete' } });
    fs.writeFileSync(file, original);
    const h = await serveSession({ dir, cwd, web: false });
    const id = h.session.id, c = await connectSession(h.sock);
    try {
      assert.equal((await c.request('session.models', { id })).current, fallback);
      assert.equal(meta(id).permissionMode, 'default');
      assert.ok(!meta(id).model && !meta(id).effort);
      assert.equal(fs.readFileSync(file, 'utf8'), original);
    } finally { c.close(); await h.close('test'); }
  }
  fs.writeFileSync(file, '{');
  assert.equal(startupDefaults(dir, 'main').permissionMode, 'default');
  fs.writeFileSync(file, JSON.stringify({ main: { vendor: 'gone', permissionMode: 'bypassPermissions' } }));
  assert.equal(startupDefaults(dir, 'main').permissionMode, 'default');
  await rememberChoice(dir, 'side', 'bypassPermissions');
  await rememberChoice(dir, 'side', { vendor: 'codex', model: 'fake-model', effort: 'high' });
  await rememberChoice(dir, 'side', { vendor: 'antigravity', model: 'fake-pro' });
  assert.equal(startupDefaults(dir, 'side').effort, undefined, '벤더를 바꾸면 이전 effort를 섞지 않는다');
  assert.equal(startupDefaults(dir, 'side').permissionMode, 'bypassPermissions');
});

test('전역 시작값: 지워진 공급자 대신 다른 곳으로 첫 프롬프트를 보내지 않는다', async (t) => {
  const { dir, cwd } = setup(t);
  await rememberChoice(dir, 'main', { vendor: 'codex', provider: 'deleted', model: 'private-model' });
  await rememberChoice(dir, 'main', 'bypassPermissions');
  await assert.rejects(serveSession({ dir, cwd, web: false, prompt: 'private' }), /deleted/);
  const h = await serveSession({ dir, cwd, web: false });
  try {
    assert.equal(h.session.permissionMode, 'default');
    assert.equal(startupDefaults(dir, 'main').provider, 'deleted');
  } finally { await h.close('test'); }
});

test('전역 시작값: Claude는 기억한 모델을 SDK의 지원 목록과 대조한 뒤 첫 입력 전에 적용한다', async (t) => {
  const { dir, cwd, meta } = setup(t);
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-FAKEKEYFAKEKEY';
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
  for (const model of ['opus', 'no-such-model']) {
    await rememberChoice(dir, 'main', { vendor: 'claude', model, effort: 'high' });
    const h = await serveSession({ dir, cwd, web: false, profile: 'bare' });
    const id = h.session.id, c = await connectSession(h.sock);
    try {
      const r = await c.request('session.models', { id });
      assert.equal(meta(id).model, model === 'opus' ? model : null);
      if (model === 'opus') assert.equal(r.current, model);
      else assert.notEqual(r.current, model);
      assert.equal(startupDefaults(dir, 'main').model, model);
    } finally { c.close(); await h.close('test'); }
  }
});
