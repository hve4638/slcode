// 터미널 창 (ticket plugin-float-terminal, 사용자 결정 2026-12-13) — core 가 pty 로 명령을 돌리고 출력·끝남을 연 연결에만 보낸다.
// 단위는 Terms·loginCommand 를 바로, 통합은 가짜 codex 세션의 core (dist 를 빌드한 뒤에 돈다 — core 는 dist/coreMain.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Terms, TERM_KEEP_MS, loginCommand, loginStatus } from '../src/terms.ts';
import { serveSession } from '../src/serve.ts';
import { connectSession } from '../src/client.ts';
import type { EventFrame } from '../src/protocol.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures', 'fake-codex.mjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
async function until<T>(f: () => T, ms = 10000): Promise<T> {
  const t0 = Date.now();
  for (;;) { const v = f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(30); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('Terms: pty 에서 셸로 돌려 출력·종료 코드를 보낸다. 크기는 pty 에, 입력은 프로세스에. close 는 exit 를 보내지 않는다', async () => {
  const t = new Terms(), got: Record<string, { data: string; exit?: number | null }> = {};
  const send = (m: { term: string; data: string } | { term: string; exit: number | null }) => { const g = (got[m.term] ??= { data: '' }); if ('data' in m) g.data += m.data; else g.exit = m.exit; };
  const a = t.open({ command: 'stty size; read x; echo "got:$x"; exit 3', cwd: os.tmpdir(), env: process.env, cols: 91, rows: 17 }, send);
  await until(() => got[a]?.data.includes('17 91'));
  t.input(a, 'hello\r');
  await until(() => got[a]?.exit !== undefined);
  assert.match(got[a].data, /got:hello/);
  assert.equal(got[a].exit, 3);
  assert.throws(() => t.input(a, 'x'), /no terminal/, '끝난 터미널');
  // 화면이 닫는다 — 프로세스는 끝나고 exit 는 오지 않는다
  const b = t.open({ command: 'echo $$; sleep 30', cwd: os.tmpdir(), env: process.env, cols: 80, rows: 24 }, send);
  const pid = Number(await until(() => /(\d+)/.exec(got[b]?.data ?? '')?.[1]));
  t.close(b);
  await until(() => !alive(pid));
  await sleep(100);
  assert.equal(got[b].exit, undefined);
  t.close(b); // 없는 id 는 무동작
  // 연 연결이 끊긴다(signal) — 끝낸다
  const ac = new AbortController();
  const c = t.open({ command: 'echo $$; sleep 30', cwd: os.tmpdir(), env: process.env, cols: 80, rows: 24 }, send, ac.signal);
  const pid2 = Number(await until(() => /(\d+)/.exec(got[c]?.data ?? '')?.[1]));
  ac.abort();
  await until(() => !alive(pid2));
  assert.equal(TERM_KEEP_MS, 15_000);
});

test('loginCommand: 주소·코드 꼴 공식 명령 — claude 는 동봉된 claude 의 auth login. loginStatus 는 실행 파일이 없으면 null', async () => {
  assert.equal(loginCommand('codex'), 'codex login --device-auth');
  assert.equal(loginCommand('antigravity'), 'agy login --no-browser');
  const c = loginCommand('claude', 'linux');
  assert.match(c, /^'.*@anthropic-ai\/claude-agent-sdk-linux-[^/]+\/claude' auth login$/);
  assert.equal(await loginStatus('codex', { PATH: '/nonexistent' }), null);
  // 가짜 agy·codex — 종료 코드로
  const bin = tmp('slcode-login-');
  fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(await loginStatus('antigravity', { PATH: bin }), false);
  assert.equal(await loginStatus('codex', { PATH: bin }), true);
});

test('core: session.termOpen 의 출력·끝남은 연 연결에만, termKeep 이 끊기거나 연결이 끊기면 끝낸다. reopen 은 idle 에서 벤더를 다시 띄운다', async () => {
  const saved = { ...process.env };
  process.env.SLCODE_GRACE_SECS = '1';
  process.env.SLCODE_CODEX_BIN = `${process.execPath} ${FAKE}`;
  const dir = tmp('slcode-term-'), work = tmp('slcode-work-');
  const h = await serveSession({ dir, cwd: work, vendor: 'codex', web: false, env: { SE_TERM: 'from-session' } });
  const id = h.session.id;
  try {
    const a = await connectSession(h.sock), b = await connectSession(h.sock);
    const seen = (c: typeof a) => { const evs: EventFrame[] = []; c.onEvent((m) => { if (m.event === 'session.term') evs.push(m); }); return evs; };
    const ea = seen(a), eb = seen(b);
    const { term } = await a.request('session.termOpen', { id, command: 'echo "$SE_TERM in $(pwd)"; exit 4', cols: 80, rows: 24 });
    await until(() => ea.some((m) => 'exit' in (m.params as object)));
    const text = ea.map((m) => (m.params as { data?: string }).data ?? '').join('');
    assert.match(text, new RegExp(`from-session in ${fs.realpathSync(work)}`), '세션 env·세션 폴더');
    assert.deepEqual(ea.at(-1)!.params, { id, term, exit: 4 });
    assert.equal(eb.length, 0, '다른 연결에는 가지 않는다');
    await assert.rejects(a.request('session.termOpen', { id, command: ' ', cols: 80, rows: 24 }), /command required/);
    // 연결이 끊기면 끝낸다
    const { term: t2 } = await b.request('session.termOpen', { id, command: 'echo $$; sleep 60', cols: 80, rows: 24 });
    const pid = Number(await until(() => /(\d+)/.exec(eb.map((m) => (m.params as { data?: string }).data ?? '').join(''))?.[1]));
    await b.request('session.termKeep', { id, term: t2 });
    b.close();
    await until(() => !alive(pid));
    // reopen — idle 이면 벤더를 다시 띄운다
    await a.request('session.attach', { id });
    assert.deepEqual(await a.request('session.reopen', { id }), { ok: true });
    await assert.rejects(a.request('session.loginInfo', { id, vendor: 'x' as never }), /vendor claude\|codex\|antigravity/);
    a.close();
  } finally {
    await h.close('test');
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
