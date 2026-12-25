import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { windowScale } from '../web/contextWindow.js';
import { claudeWindow, claudeWindowModel, codexWindows, windowTokens, readWindows, writeWindow, selectedWindow } from '../src/contextWindow.ts';

test('Codex 모델의 기본값과 최대치가 450k 및 저장한 값보다 우선한다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-window-'));
  const file = path.join(home, 'models_cache.json');
  assert.equal(codexWindows(home).size, 0);
  fs.writeFileSync(file, '{');
  assert.equal(codexWindows(home).size, 0);
  fs.writeFileSync(file, JSON.stringify({ models: [
    { slug: 'a', context_window: 272000, max_context_window: 872000, effective_context_window_percent: 95 },
    { slug: 'b', context_window: 500000, max_context_window: 872000 },
    { slug: 'c', context_window: 120000, max_context_window: 200000, effective_context_window_percent: 90 },
    { slug: 'missing', context_window: 200000 }, { slug: 'invalid', context_window: 100000, max_context_window: 100 }, null,
  ] }));
  const ranges = codexWindows(home);
  assert.deepEqual([...ranges.keys()], ['a', 'b', 'c']);
  assert.deepEqual([...ranges.values()].map(r => windowTokens('codex', r)), [500000, 500000, 200000]);
  assert.equal(windowTokens('codex', ranges.get('a')!, 1200000), 872000);
  assert.equal(windowTokens('codex', ranges.get('b')!, 450000), 500000);
  assert.equal(ranges.get('c')!.percent, 90);
});

test('Claude 4.6의 확장 창은 200k 초과일 때만 요청하고 중복으로 붙이지 않는다', () => {
  for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6']) {
    assert.equal(windowTokens('claude', claudeWindow(model)), 483000);
    assert.equal(claudeWindowModel(model, 200000), model);
    assert.equal(claudeWindowModel(model + '[1m]', 200000), model);
    assert.equal(claudeWindowModel(model, 200001), model + '[1m]');
    assert.equal(claudeWindowModel(model + '[1m]', 450000), model + '[1m]');
    assert.equal(windowTokens('claude', claudeWindow(model, true)), 200000);
  }
});

test('기본 1M 모델은 접미사가 필요 없고 지원을 모르는 id는 200k까지만 허용한다', () => {
  for (const id of ['claude-opus-5-5', 'claude-opus-4-7', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']) {
    assert.equal(claudeWindow(id).max, 1000000);
    assert.equal(claudeWindowModel(id, 450000), id);
    assert.equal(claudeWindow(id, true).max, 200000);
  }
  for (const id of ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-test[1m]']) {
    assert.equal(windowTokens('claude', claudeWindow(id)), 200000);
    assert.equal(claudeWindowModel(id, 450000).includes('[1m]'), false);
  }
});

test('Claude SDK가 첫 턴 전에 보고한 실제 창과 선택값이 맞는다. 모델 id는 유지한다', { timeout: 30000 }, async () => {
  const { ClaudeSession } = await import('../src/session.ts');
  const { EventLog } = await import('../src/eventLog.ts');
  const { stripEnv } = await import('../src/childEnv.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-claude-window-'));
  const env = { HOME: home, PATH: process.env.PATH, ANTHROPIC_API_KEY: 'fake', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' };
  const cases = [
    ['claude-opus-4-6', undefined, false, 483000],
    ['claude-opus-4-6', 200000, false, 200000],
    ['claude-opus-4-6', 510000, false, 510000],
    ['claude-sonnet-4-6', 450000, true, 200000],
    ['claude-sonnet-5-5', 430000, false, 430000],
    ['claude-haiku-4-5', 450000, false, 200000],
  ] as const;
  for (const [i, [model, selected, disabled, expected]] of cases.entries()) {
    const log = EventLog.create(home, { id: 'window0' + i, vendor: 'claude', cwd: home, title: null, model, vendorSessionId: null, createdAt: Date.now(), permissionMode: null, raw: false });
    const session = new ClaudeSession({ log, env: disabled ? stripEnv({ ...env, CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }) : env,
      contextWindows: selected ? { models: { [model]: selected } } : undefined });
    try {
      assert.equal((await session.context())?.max, expected, model);
      assert.equal(log.meta.model, model);
    } finally { await session.close('test'); }
  }
});

test('기억한 Codex 모델이 사라지면 기본 모델의 창을 쓰고 전환 후에는 새 모델의 한도를 따른다', async () => {
  const { CodexSession } = await import('../src/codex.ts');
  const { EventLog } = await import('../src/eventLog.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-codex-window-'));
  const calls = path.join(home, 'calls');
  fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'fake-model', context_window: 272000, max_context_window: 872000 },
    { slug: 'small', context_window: 128000, max_context_window: 200000 },
  ] }));
  const log = EventLog.create(home, { id: 'window01', vendor: 'codex', model: 'small', cwd: home, title: null, vendorSessionId: null, createdAt: Date.now(), permissionMode: null, raw: false });
  const session = new CodexSession({ log, checkModel: true, env: { CODEX_HOME: home, PATH: process.env.PATH, FAKE_CODEX_CALLS: calls },
    bin: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}`, contextWindows: { models: { small: 450000 } } });
  try {
    await session.models();
    assert.equal(session.windowInfo()?.model, 'fake-model');
    assert.equal(session.windowChanged(), false);
    for (const id of ['small', 'unknown']) {
      await session.setModel(id);
      assert.equal(session.windowChanged(), true);
      await session.reopen([]);
      assert.equal(session.windowChanged(), false);
    }
    const requests = fs.readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(requests.map(r => r.config?.model_context_window), [500000, 200000, undefined]);
  } finally { await session.close('test'); }
});

test('모델, 계열, 전역 순으로 적용하고 전역 압축 시점은 벤더별 창으로 바꾼다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-windows-'));
  const get = (vendor: 'codex' | 'claude', model: string) => selectedWindow(readWindows(dir, vendor), model);
  writeWindow(dir, 'codex', 'a/b', 'model', 401000);
  writeWindow(dir, 'codex', 'b', 'family', 620000);
  writeWindow(dir, 'claude', 'b', 'global', 733000);
  assert.equal(get('codex', 'a/b'), 401000);
  assert.equal(get('codex', 'other'), 620000);
  assert.equal(get('claude', 'a/b'), 733000);
  writeWindow(dir, 'codex', 'b', 'family', null);
  assert.equal(get('codex', 'b'), 777778);
  writeWindow(dir, 'codex', 'b', 'global', 777778);
  assert.equal(get('claude', 'b'), 733000);
  assert.equal(windowTokens('claude', claudeWindow('claude-haiku-4-5'), get('claude', 'b')), 200000);
  writeWindow(dir, 'codex', 'b', 'global', null);
  assert.equal(get('codex', 'b'), undefined);
  assert.equal(get('codex', 'a/b'), 401000);
});

test('Claude 기본 모델과 별칭은 실제 id를 공유한다. 같은 대화를 다시 열어 선택값을 적용한다', { timeout: 30000 }, async () => {
  const { ClaudeSession } = await import('../src/session.ts');
  const { EventLog } = await import('../src/eventLog.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-claude-shared-'));
  const env = { HOME: home, PATH: process.env.PATH, ANTHROPIC_API_KEY: 'fake', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' };
  const log = EventLog.create(home, { id: 'shared01', vendor: 'claude', cwd: home, title: null, vendorSessionId: null, createdAt: Date.now(), permissionMode: null, raw: false });
  const session = new ClaudeSession({ log, env });
  try {
    const list = await session.models();
    const opus = list.models.find(m => m.value === 'opus')!;
    await session.setModel(opus.value);
    const model = session.windowInfo()!.model;
    assert.equal(model, opus.resolvedModel);
    assert.equal(session.windowChanged({ models: { unrelated: 123000 } }), false);
    const windows = { family: 173000, global: 233000 };
    assert.equal(session.windowChanged(windows), true);
    await session.reopen(env, undefined, windows);
    assert.equal((await session.context())?.max, 173000);
    assert.equal(session.windowChanged(windows), false);
    assert.equal(session.windowChanged({}), true);
  } finally { await session.close('test'); }
});

test('Codex 두 세션은 같은 상한을 쓴다. 진행 중인 턴은 유지하고 대기 중인 다음 턴에서 재개한다', { timeout: 30000 }, async () => {
  const { serveSession } = await import('../src/serve.ts');
  const { connectSession } = await import('../src/client.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-codex-shared-'));
  const calls = path.join(dir, 'calls');
  const saved = process.env;
  process.env = { ...saved, CODEX_HOME: dir, FAKE_CODEX_CALLS: calls, SLCODE_CODEX_BIN: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}` };
  const model = 'fake-model';
  fs.writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [
    { slug: model, context_window: 272000, max_context_window: 872000 },
    { slug: 'other', context_window: 500000, max_context_window: 600000 },
  ] }));
  const start = async () => {
    const h = await serveSession({ dir, cwd: dir, vendor: 'codex', web: false });
    const c = await connectSession(h.sock);
    const id = h.session.id;
    const view = async () => (await c.request('session.models', { id })).contextWindow;
    const set = (tokens: number | null, scope: 'model' | 'family' | 'global' = 'model') => c.request('session.setContextWindow', { id, model, scope, tokens });
    return { id, c, set, view, close: async () => { c.close(); await h.close('test'); } };
  };
  const sessions: Awaited<ReturnType<typeof start>>[] = [];
  try {
    const a = await start(); sessions.push(a);
    const b = await start(); sessions.push(b);
    assert.equal((await b.view())?.tokens, 500000);
    assert.equal((await a.view())?.percent, 95);
    for (const value of [271999, 872001, 450000.5]) await assert.rejects(a.set(value), /범위/);
    await assert.rejects(a.c.request('session.setContextWindow', { id: a.id, model: 'other', scope: 'model', tokens: 550000 }), /현재 모델/);
    await assert.rejects(a.set(500000, 'unknown' as any), /저장 범위/);
    const { id, c } = b;
    const approvals: string[] = [];
    c.onEvent(m => {
      if (m.event !== 'session.event') return;
      const ev = (m.params as any).ev;
      if (ev.kind === 'approval.requested') approvals.push(ev.requestId);
    });
    await c.request('session.attach', { id });
    const waitFor = async (count: number) => {
      for (let i = 0; i < 300 && approvals.length < count; i++) await new Promise(r => setTimeout(r, 25));
      assert.equal(approvals.length, count);
    };
    await c.request('session.send', { id, text: 'first' });
    await waitFor(1);
    const scale = windowScale((await a.view())!, 'codex');
    assert.equal(scale.current, 450000);
    const saved = await a.set(scale.windowFor(700000), 'family');
    assert.deepEqual(saved.scopes, { family: 777778 });
    assert.equal((await b.view())?.tokens, 777778);
    await c.request('session.send', { id, text: 'second' });
    const windows = () => fs.readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.method === 'thread/resume').map(r => r.config.model_context_window);
    assert.deepEqual(windows(), []);
    await c.request('session.approve', { id, requestId: approvals[0], decision: 'allow' });
    await waitFor(2);
    assert.deepEqual(windows(), [777778]);
    const fresh = await start(); sessions.push(fresh);
    assert.equal((await fresh.view())?.tokens, 777778);
    await a.c.request('session.setModel', { id: a.id, model: 'other' });
    assert.equal((await a.view())?.tokens, 600000); // 다른 모델의 최대치
    await b.set(550000);
    await b.set(700000, 'global');
    assert.equal((await fresh.view())?.tokens, 550000);
    assert.deepEqual((await fresh.view())?.scopes, { model: 550000, family: 777778, global: 700000 });
    await b.set(null);
    assert.equal((await fresh.view())?.tokens, 777778);
    await b.set(null, 'family');
    assert.equal((await fresh.view())?.tokens, 700000);
    await b.set(null, 'global');
    assert.equal((await fresh.view())?.tokens, 500000);
    // 새 세션은 압축 시점 700k로 시작했다. 초기화 뒤 메일이 첫 입력이면 500k 창으로 다시 열어야 한다.
    await fresh.c.request('session.deliver', { id: fresh.id, mail: { from: a.id, to: fresh.id, kind: 'message', body: 'next' } });
    for (let i = 0; i < 300 && windows().length < 2; i++) await new Promise(r => setTimeout(r, 25));
    assert.deepEqual(windows(), [777778, 500000]);
  } finally { process.env = saved; await Promise.all(sessions.map(s => s.close())); }
});

test('컨텍스트 슬라이더는 5k 배수와 모델의 양 끝값을 고를 수 있다', async () => {
  const { windowSteps } = await import('../web/contextWindow.js');
  for (const [min, max] of [[272000, 872000], [100000, 1000000], [273000, 874000], [272000, 274000]]) {
    const s = windowSteps(min, max);
    const values = [];
    for (let pos = s.min; pos <= s.max; pos += s.step) values.push(s.tokens(pos));
    const expected = [min];
    for (let n = Math.floor(min / 5000) * 5000 + 5000; n < max; n += 5000) expected.push(n);
    assert.deepEqual(values, [...expected, max]);
    for (const n of values) assert.equal(s.tokens(s.position(n)), n);
  }
});

test('컨텍스트 표시는 소수점 한 자리까지 반올림하고 정수의 소수점은 생략한다', async () => {
  const { windowLabel } = await import('../web/contextWindow.js');
  assert.equal(windowLabel(432250), '432.3k');
  assert.equal(windowLabel(427500), '427.5k');
  assert.equal(windowLabel(450000), '450k');
  assert.equal(windowLabel(1000000), '1M');
});

test('자동 압축 시점은 두 벤더 모두 기본 450k이며 5k 단위 선택을 정확히 역산한다', () => {
  for (const [vendor, min, max, low, high, raw] of [
    ['codex', 272000, 872000, 244800, 784800, 777778],
    ['claude', 100000, 1000000, 67000, 967000, 733000],
  ] as const) {
    const defaultTokens = windowTokens(vendor, { min, max });
    const scale = (tokens: number) => windowScale({ min, max, tokens, defaultTokens, autoCompact: true }, vendor);
    const s = scale(defaultTokens);
    assert.deepEqual([s.min, s.defaultValue, s.max], [low, 450000, high]);
    assert.equal(s.windowFor(700000), raw);
    assert.equal(s.windowFor(low), min);
    assert.equal(s.windowFor(high), max);
    for (let n = Math.ceil(low / 5000) * 5000; n < high; n += 5000) {
      const window = s.windowFor(n);
      assert.equal(scale(window).current, n);
      assert.equal(scale(window - 1).current, n - 1);
    }
  }
});

test('저장된 805k 창은 724.5k로 보인다. 200k Claude의 최대 압축 시점은 167k이며 자동 압축을 끄면 창을 직접 고른다', () => {
  const codex = windowScale({ min: 272000, max: 872000, tokens: 805000, defaultTokens: 500000, autoCompact: true }, 'codex');
  assert.equal(codex.current, 724500);
  assert.equal(codex.windowFor(codex.current), 805000);
  const range = claudeWindow('claude-haiku-4-5');
  const info = { ...range, tokens: 160000, defaultTokens: windowTokens('claude', range) };
  const on = windowScale({ ...info, autoCompact: true }, 'claude');
  assert.equal(on.defaultValue, 167000);
  assert.equal(on.max, 167000);
  const off = windowScale({ ...info, autoCompact: false }, 'claude');
  assert.equal(off.current, 160000);
  assert.equal(off.windowFor(195000), 195000);
});
