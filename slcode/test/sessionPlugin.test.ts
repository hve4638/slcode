// 세션 단위 에이전트 플러그인 켜고 끄기 (ticket slcode-session-config-session-tab, 사용자 결정 2026-11-30) — session.setPlugins(저장 한 번에 여러 개)가 meta.agentPlugins.<이름>.on 을 남기고,
// 실을 것이 달라지면 core 를 다시 띄워(core.replaced) 그 설정으로 싣는다. session.plugins 의 off·own, null 은 프로필대로, resume 도 같은 값. 벤더는 가짜 codex
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serveSession } from '../src/serve.ts';
import { connectSession } from '../src/client.ts';
import { EventLog } from '../src/eventLog.ts';
import { corePaths } from '../src/paths.ts';
import { addPlugin } from 'slcode-plugin/agentPlugins';

const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('codex: session.setPlugins 는 이 세션만 플러그인을 켜고 끄고, 실을 것이 바뀌면 core 를 한 번 다시 띄운다. off·own·profileOff 가 보이고 null 은 프로필대로, resume 도 유지', async () => {
  const saved = { ...process.env };
  process.env.SLCODE_GRACE_SECS = '1';
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${FAKE}`;
  const dir = tmp('slcode-spl-'), work = tmp('slcode-work-');
  for (const name of ['alpha', 'beta']) {
    const src = tmp('slcode-src-');
    fs.writeFileSync(path.join(src, 'slcode-plugin.json'), JSON.stringify({ name, parts: { main: { required: true } } }));
    fs.mkdirSync(path.join(src, 'main', 'instructions'), { recursive: true });
    fs.writeFileSync(path.join(src, 'main', 'instructions', 'main.md'), `${name} rule`);
    await addPlugin(src, dir);
  }
  const call = async (sock: string, id: string, method: string, params: object = {}) => {
    const c = await connectSession(sock);
    try { await c.request('session.attach', { id }); return await c.request(method, { id, ...params }) as any; } finally { c.close(); }
  };
  /** core 가 다시 뜨는 동안의 거절·끊김은 건너뛰고, f 가 참인 session.plugins 를 기다린다 */
  const until = async (sock: string, id: string, f: (p: any) => boolean) => {
    let last: any = null;
    for (const t0 = Date.now(); Date.now() - t0 < 20000; await sleep(100)) {
      try { last = await call(sock, id, 'session.plugins'); if (f(last)) return last; } catch {}
    }
    assert.fail(`timed out: ${JSON.stringify(last)}`);
  };
  const loaded = (p: any) => p.plugins.map((x: any) => x.name).join(',');
  /** setPlugins 를 보낸 연결을 다시 뜰 때까지 붙든다 — 요청한 쪽이 끊으면 core 는 교체를 거둔다(meta 는 남아 다음 기동부터) */
  const setAndWait = async (sock: string, id: string, plugins: Record<string, boolean | null>, f: (p: any) => boolean) => {
    const c = await connectSession(sock);
    try { await c.request('session.attach', { id }); assert.deepEqual(await c.request('session.setPlugins', { id, plugins }), { ok: true, replace: true }); return await until(sock, id, f); } finally { c.close(); }
  };
  let id = '';
  try {
    const h = await serveSession({ dir, cwd: work, vendor: 'codex', web: false });
    id = h.session.id;
    try {
      let p = await call(h.sock, id, 'session.plugins');
      assert.deepEqual([loaded(p), p.off, p.own, p.profileOff, p.builtin], ['alpha,beta', [], {}, [], []]);
      // 둘을 한 번에 — beta 를 끄고 alpha 를 켠 채로 두면 core 가 한 번 다시 떠서 beta 가 빠진다
      p = await setAndWait(h.sock, id, { beta: false, alpha: true }, (x) => loaded(x) === 'alpha');
      assert.deepEqual([p.off, p.own, p.profileOff], [['beta'], { alpha: true, beta: false }, []]);
      assert.deepEqual(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.agentPlugins, { alpha: { on: true }, beta: { on: false } });
      // 실린 것이 그대로면 값만 남고 다시 뜨지 않는다
      assert.deepEqual(await call(h.sock, id, 'session.setPlugins', { plugins: { alpha: null } }), { ok: true, replace: false });
      p = await call(h.sock, id, 'session.plugins');
      assert.deepEqual([loaded(p), p.own], ['alpha', { beta: false }]);
      // 하나라도 틀리면 아무것도 바꾸지 않는다
      await assert.rejects(call(h.sock, id, 'session.setPlugins', { plugins: { alpha: false, nope: true } }), /no agent plugin nope/);
      await assert.rejects(call(h.sock, id, 'session.setPlugins', { plugins: { alpha: 'yes' } }), /on must be/);
      await assert.rejects(call(h.sock, id, 'session.setPlugins', { plugins: {} }), /plugins required/);
      assert.deepEqual((await call(h.sock, id, 'session.plugins')).own, { beta: false });
    } finally { await h.close('test'); }
    // resume 도 이 세션의 선택을 쓴다
    const r = await serveSession({ dir, cwd: work, resume: id, web: false });
    try {
      let p = await call(r.sock, id, 'session.plugins');
      assert.equal(loaded(p), 'alpha');
      // null 은 프로필대로 — 다시 떠서 beta 가 돌아온다
      p = await setAndWait(r.sock, id, { beta: null }, (x) => loaded(x) === 'alpha,beta');
      assert.deepEqual([p.off, p.own], [[], {}]);
      assert.deepEqual(EventLog.open(corePaths(dir).sessionsDir, id)!.meta.agentPlugins, {});
    } finally { await r.close('test'); }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
