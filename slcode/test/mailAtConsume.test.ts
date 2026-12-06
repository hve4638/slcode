// 메시지 카드를 읽은 자리에 (ticket mail-card-at-consume, 사용자 2026-12-06) — 턴 중에 받은 메시지는 벤더가 꺼낼 때 turn.start 로 기록한다.
// 그때까지는 session.queue 맨 앞에 kind 'mail' 로 보인다. Claude 는 CLI 의 command_lifecycle started 가 그 때, Codex 는 지금 턴이 끝나 큐에서 꺼낼 때다.
// core 는 SDK 에 넘길 env 를 처음 불러올 때 붙잡는다(core.ts SDK_ENV) — 가짜 API 를 쓰는 Claude 시험은 파일마다 하나.
// Claude 는 실제 claude CLI 를 가짜 Messages API 로 돌린다 (가짜 키, API 비용 없음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');

/** Messages API 흉내 — 마지막 assistant 뒤의 user 글에 TOOL 이 있으면 Bash(sleep 2) 도구를 부르고, 도구 결과 뒤엔 "done", SLOW 면 2초 늦게 "hi", 그 밖은 바로 "hi". 요청마다 그 user 글을 모은다 */
async function fakeApi() {
  let m = 0; // 응답마다 다른 id — 같으면 CLI 가 한 assistant 메시지로 합친다
  const sse = (content: any[], stop: string) => {
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { id: `msg_${++m}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }]];
    content.forEach((c, i) => {
      if (c.type === 'text') ev.push(['content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: c.text } }]);
      else ev.push(['content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: c.id, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } }]);
      ev.push(['content_block_stop', { type: 'content_block_stop', index: i }]);
    });
    ev.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }], ['message_stop', { type: 'message_stop' }]);
    return ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  };
  const turns: string[][] = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let j: any = null; try { j = JSON.parse(body); } catch {}
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":5}'); return; }
      if (!j?.stream || !j.tools?.length) { res.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse([{ type: 'text', text: 'title' }], 'end_turn')); return; }
      const tail = j.messages.slice(j.messages.map((m: any) => m.role).lastIndexOf('assistant') + 1)
        .flatMap((m: any) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content));
      const texts = tail.map((c: any) => c.text ?? `[${c.type}]`);
      turns.push(texts);
      const all = texts.join('\n');
      let out: string, delay = 0;
      const lastTool = texts.findLastIndex((x: string) => /\bTOOL\b/.test(x)), lastResult = texts.lastIndexOf('[tool_result]');
      if (lastResult > lastTool) out = sse([{ type: 'text', text: 'done' }], 'end_turn');
      else if (lastTool >= 0) out = sse([{ type: 'tool_use', id: `toolu_${++n}`, input: { command: 'sleep 2; echo ok', description: 'wait' } }], 'tool_use');
      else { out = sse([{ type: 'text', text: 'hi' }], 'end_turn'); if (/\bSLOW\b/.test(all)) delay = 2000; }
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/event-stream' }).end(out), delay);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { srv, turns, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
}

async function open(opts: Record<string, unknown>) {
  const { runCore } = await import('../src/core.ts');
  const { connectSession } = await import('../src/client.ts');
  const h = await runCore(opts as any);
  const c = await connectSession(h.sock);
  await c.request('core.own', { pid: process.pid }); // 테스트가 소유자다 — 소유자가 없으면 core 는 기동 10초 뒤 'owner gone' 으로 닫혀 부하에서 턴이 끊겼다 (ticket slcode-tests-flaky-under-load)
  const id = h.session.id;
  const evs: any[] = [], queues: any[][] = [], kinds: any[][] = [];
  let wake: (() => void) | null = null;
  c.onEvent((m: any) => {
    if (m.event === 'session.queue') { queues.push(m.params.items.map((q: any) => q.text)); kinds.push(m.params.items.map((q: any) => q.kind)); }
    if (m.event === 'session.event') evs.push(m.params.ev);
    wake?.();
  });
  const until = async (ok: () => boolean, what = '') => { const t = Date.now(); while (!ok()) { if (Date.now() - t > 60000) throw new Error(`timeout ${what} ${JSON.stringify(evs.slice(-12).map((e) => [e.kind, e.text ?? e.state ?? e.name ?? e.error ?? ""]))}`); await new Promise<void>((r) => { wake = r; setTimeout(r, 100); }); } };
  const att = await c.request('session.attach', { id });
  return { h, c, id, evs, queues, kinds, until, att };
}

const env = (url: string, home: string) => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  Object.assign(process.env, { HOME: home, ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: url, SLCODE_GRACE_SECS: '1' });
  return () => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); };
};

test('claude: 턴 중에 받은 메시지는 읽을 때 기록된다 — 그때까지 대기에 mail 로, 도구 결과에 끼면 tool.end 뒤, 중단하면 그 메시지가 연 턴의 맨 앞', { timeout: 240000 }, async () => {
  const api = await fakeApi();
  const restore = env(api.url, tmp('slcode-mc-home-'));
  const s = await open({ dir: tmp('slcode-mc-'), cwd: tmp('slcode-mc-work-'), permissionMode: 'bypassPermissions' });
  const { id } = s;
  try {
    const at = (f: (e: any) => boolean) => s.evs.findIndex(f);
    const ends = () => s.evs.filter((e) => e.kind === 'turn.end').length;
    const idle = () => s.evs.filter((e) => e.kind === 'session.state').at(-1)?.state === 'idle';
    const start = (t: string) => at((e) => e.kind === 'turn.start' && e.text === t);

    // 1. 도구가 도는 중 — 대기에 보였다가 도구 결과와 함께 읽힌다
    await s.c.request('session.send', { id, text: 'TOOL one' });
    await s.until(() => s.evs.some((e) => e.kind === 'tool.start'), 'tool.start');
    await s.c.request('session.send', { id, text: 'MAIL-1', origin: 'mail' });
    assert.equal(start('MAIL-1'), -1, '넣은 때는 기록하지 않는다');
    assert.deepEqual([s.queues.at(-1), s.kinds.at(-1)], [['MAIL-1'], ['mail']]);
    const q = (await s.c.request('session.attach', { id })).queue;
    assert.deepEqual(q.map((x: any) => [x.kind, x.text]), [['mail', 'MAIL-1']], '다시 붙어도 보인다');
    await assert.rejects(s.c.request('session.unqueue', { id, item: q[0].id }), /already being processed/, '뺄 수 없다');
    await s.until(() => ends() === 1 && idle(), 'turn 1');
    const toolEnd = at((e) => e.kind === 'tool.end');
    assert.ok(toolEnd < start('MAIL-1') && start('MAIL-1') < at((e) => e.kind === 'turn.end'), '도구 결과 뒤, 같은 턴 안');
    assert.ok(api.turns.find((t) => t.includes('[tool_result]'))!.some((x) => x.includes('MAIL-1')), '도구 결과와 함께 갔다');
    assert.deepEqual(s.queues.at(-1), [], '읽히면 대기에서 빠진다');

    // 2. 중단 — 메시지가 다음 턴을 연다. 기록은 중단된 턴의 끝 뒤에
    await s.c.request('session.send', { id, text: 'TOOL two' });
    await s.until(() => s.evs.filter((e) => e.kind === 'tool.start').length === 2, 'tool.start 2');
    await s.c.request('session.send', { id, text: 'MAIL-2', origin: 'mail' });
    assert.deepEqual(s.kinds.at(-1), ['mail']);
    await s.c.request('session.interrupt', { id });
    await s.until(() => ends() === 3 && idle(), 'mail turn');
    const cut = s.evs.map((e, i) => [e, i] as const).filter(([e]) => e.kind === 'turn.end')[1];
    assert.equal(cut[0].interrupted, true);
    assert.ok(cut[1] < start('MAIL-2'), '중단된 턴 뒤');
    assert.deepEqual(s.queues.at(-1), []);
  } finally {
    s.c.close(); await s.h.close('test');
    api.srv.close();
    restore();
  }
});

test('codex: 턴 중에 받은 메시지는 지금 턴이 끝나 꺼낼 때 기록된다 — 그때까지 대기에 mail 로', { timeout: 90000 }, async () => {
  const restore = env('http://127.0.0.1:9', tmp('slcode-mcc-home-'));
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${FAKE_CODEX}`;
  const s = await open({ dir: tmp('slcode-mcc-'), cwd: tmp('slcode-mcc-work-'), vendor: 'codex' });
  const { id } = s;
  try {
    const asked = () => s.evs.filter((e) => e.kind === 'approval.requested');
    const at = (f: (e: any) => boolean) => s.evs.findIndex(f);
    await s.c.request('session.send', { id, text: 'one' });
    await s.until(() => asked().length === 1, 'ask1');
    await s.c.request('session.send', { id, text: 'MAIL', origin: 'mail' });
    assert.equal(at((e) => e.kind === 'turn.start' && e.text === 'MAIL'), -1, '넣은 때는 기록하지 않는다');
    assert.deepEqual([s.queues.at(-1), s.kinds.at(-1)], [['MAIL'], ['mail']]);
    await s.c.request('session.approve', { id, requestId: asked()[0].requestId, decision: 'allow' });
    await s.until(() => at((e) => e.kind === 'turn.start' && e.text === 'MAIL') >= 0, 'mail turn');
    assert.ok(at((e) => e.kind === 'turn.end') < at((e) => e.kind === 'turn.start' && e.text === 'MAIL'), '앞 턴이 끝난 뒤');
    assert.deepEqual(s.queues.at(-1), []);
  } finally {
    delete process.env.SLCODE_CODEX_BIN;
    s.c.close(); await s.h.close('test');
    restore();
  }
});
