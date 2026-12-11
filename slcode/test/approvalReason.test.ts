// 승인 카드의 사유 (ticket approval-reason, 사용자 결정 2026-12-11) — 벤더가 승인 요청에 실어 보낸 것은 전부 approval.requested.vendor 로 기록에 남고,
// 화면은 어댑터가 뽑은 칸(reason·reasonKind·blockedPath·defaultToNo·noRemember)만 읽는다. 노란 박스는 안전 경고·기본 거절에만, 의도된 승인은 회색 글자.
// 실제 claude CLI 를 가짜 Messages API 로 돌린다 (가짜 키, API 비용 없음). 전체 액세스에서도 Claude Code 안전 검사가 묻는 명령은 'p.$$(1)' 이 든 heredoc 이다 ($$ 한 줄만으로는 묻지 않는다) (SDK 0.3.322 실측).
// 화면 쪽은 headless Chrome 이 있을 때만 본다. 도우미는 toolCard.test.ts 와 같은 꼴.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return false; } });

/** 대화 첫 글에 @@SEQ 가 있으면 SEQ 의 도구를 차례로 부르고(앞선 tool_use 수가 다음 차례, text 가 있으면 도구 앞에 그 글), 다 부르면 "done". 그 밖은 "hi" */
async function fakeApi(seq: { name: string; input: unknown; text?: string }[]) {
  let n = 0;
  const head = () => ['message_start', { type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }];
  const text = (t: string) => [head(),
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }]];
  const call = (c: { name: string; input: unknown; text?: string }) => { const i = c.text ? 1 : 0; return [head(),
    ...(c.text ? [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c.text } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }]] : []),
    ['content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: `toolu_${n}`, name: c.name, input: {} } }],
    ['content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } }],
    ['content_block_stop', { type: 'content_block_stop', index: i }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }]]; };
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":5}'); return; }
      let body: any = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 빈 몸 */ }
      const msgs: any[] = body.messages ?? [];
      const all = JSON.stringify(msgs);
      const used = msgs.filter((m) => m.role === 'assistant' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b: any) => b.type === 'tool_use').length;
      const events = Array.isArray(body.tools) && body.tools.length && all.includes('@@SEQ') ? (used < seq.length ? call(seq[used]) : text('done')) : text('hi');
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { srv, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
}

/** headless Chrome 과 CDP 탭 하나 (slashHighlight.test.ts 와 같은 꼴) */
async function openChrome(bin: string) {
  const profile = tmp('slcode-chrome-');
  const proc = spawn(bin, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let err = '';
  proc.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
  let ws: WebSocket | undefined;
  const close = async () => {
    ws?.close();
    if (proc.exitCode === null && proc.signalCode === null) { const out = new Promise((r) => proc.once('exit', r)); try { process.kill(-proc.pid!, 'SIGKILL'); } catch { proc.kill('SIGKILL'); } await out; }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더 */ }
  };
  try {
    const t0 = Date.now();
    let browserWs = '';
    while (!browserWs && proc.exitCode === null && Date.now() - t0 < 15000) { browserWs = /DevTools listening on (ws:\S+)/.exec(err)?.[1] ?? ''; await sleep(50); }
    if (!browserWs) throw new Error(`chrome did not start (exit ${proc.exitCode}): ${err.trim().slice(-400)}`);
    const base = new URL(browserWs); base.protocol = 'http:'; base.pathname = '';
    const target = await (await fetch(`${base.origin}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(15000) })).json() as { webSocketDebuggerUrl: string };
    const sock = new WebSocket(target.webSocketDebuggerUrl);
    ws = sock;
    await new Promise((r, j) => { sock.onopen = r; sock.onerror = () => j(new Error('cdp socket did not open')); });
    let n = 0;
    const wait = new Map<number, (m: any) => void>();
    sock.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id && wait.has(m.id)) { wait.get(m.id)!(m); wait.delete(m.id); } };
    const send = (method: string, params: unknown = {}) => new Promise<any>((r, j) => {
      const id = ++n;
      const timer = setTimeout(() => { wait.delete(id); j(new Error(`cdp ${method} timed out`)); }, 15000);
      wait.set(id, (m) => { clearTimeout(timer); r(m); });
      sock.send(JSON.stringify({ id, method, params }));
    });
    const ev = async (expression: string) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.result?.value;
    const until = async (expression: string, what: string) => { const t = Date.now(); while (Date.now() - t < 60000) { if (await ev(expression)) return; await sleep(30); } assert.fail(`timed out: ${what}`); };
    await send('Page.enable'); await send('Runtime.enable');
    return { send, ev, until, close };
  } catch (e) {
    await close();
    throw e;
  }
}

test('승인 사유: 전체 액세스의 ask 규칙은 회색 갈래, 안전 검사는 노란 박스·세션 동안 허용 없음, 받은 옵션은 기록에 전부', { skip: !chrome && 'chrome 없음', timeout: 180000 }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  const cwd = tmp('slcode-apreason-work-');
  fs.mkdirSync(path.join(cwd, '.claude'));
  fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { ask: ['Bash(echo ask-me:*)'] } }));
  const api = await fakeApi([
    { name: 'Bash', input: { command: 'echo ask-me now' } },
    { name: 'Bash', input: { command: `cat > ${path.join(cwd, 'm.txt')} <<'EOF'\nawait p.$$(1);\nEOF` } },
  ]);
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  Object.assign(process.env, { HOME: tmp('slcode-apreason-home-'), ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  const { serveSession } = await import('../src/serve.ts');
  const { connectSession } = await import('../src/client.ts');
  const dir = tmp('slcode-apreason-');
  // default 는 프로젝트 설정(.claude/settings.json 의 ask 규칙)을 읽지 않는다 (사용자 2026-12-11) — 읽는 프로필로 띄운다
  await (await import('../src/profiles.ts')).addProfile('reads', 'default', dir, ['claude.project=on']);
  const h = await serveSession({ dir, cwd, web: true, permissionMode: 'bypassPermissions', profile: 'reads' });
  const c = await connectSession(h.sock);
  const id = h.session.id;
  let ended = false;
  await c.request('session.attach', { id });
  c.onEvent((m: any) => { if (m.event === 'session.event' && m.params.ev.kind === 'turn.end') ended = true; });
  const card = `document.querySelector('.card.live:not(.resolved)')`;
  const look = `(() => { const c = ${card}; if (!c) return null; return {
    kind: c.querySelector('.head .why-k')?.textContent ?? null,
    warn: c.querySelector('.why-warn .k')?.textContent ?? null, warnText: c.querySelector('.why-warn .t')?.textContent ?? null,
    why: c.querySelector('.why')?.textContent ?? null,
    btns: [...c.querySelectorAll('.btns button')].map((x) => x.textContent) }; })()`;
  const click = (label: string) => b.ev(`[...${card}.querySelectorAll('.btns button')].find((x) => x.textContent === '${label}').click()`);
  try {
    await b.send('Page.navigate', { url: h.url });
    await b.until(`document.querySelector('.pill')?.textContent === '대기'`, '화면');
    await c.request('session.send', { id, text: '@@SEQ 승인' });
    // ask 규칙 — 의도된 승인: 노란 박스 없이 머리 줄 오른쪽 회색 갈래, SDK 가 사유 글을 주지 않아 아래 줄도 없다
    await b.until(`${card}?.querySelector('pre')?.textContent === 'echo ask-me now'`, 'ask 규칙 카드');
    assert.deepEqual(await b.ev(look), { kind: 'ask 규칙', warn: null, warnText: null, why: null, btns: ['허용', '세션 동안 허용', '거절'] });
    await click('허용');
    // 안전 검사 — 노란 박스에 원문 사유, suppressAlwaysAllowRule 이라 세션 동안 허용이 없다
    await b.until(`${card}?.querySelector('pre')?.textContent.includes('<<')`, '안전 검사 카드');
    const v = await b.ev(look);
    assert.equal(v.kind, null);
    assert.equal(v.warn, '안전 경고');
    assert.match(v.warnText, /^Dangerous rm operation not ruled out/);
    assert.deepEqual(v.btns, ['허용', '거절']);
    // Shift+Enter 도 세션 동안 허용이 되지 않는다 — 카드에 키를 보낸다
    await b.ev(`(() => { const c = ${card}; c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); })()`);
    const t0 = Date.now();
    while (!ended) { if (Date.now() - t0 > 60000) assert.fail('turn did not end'); await sleep(30); }
    // 기록 — 받은 옵션 전부(signal 만 뺀다)가 vendor 에, 화면용 칸은 뽑아서
    const file = (fs.readdirSync(dir, { recursive: true }) as string[]).find((f) => f.endsWith('events.jsonl'))!;
    const asks = fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l).ev).filter((e: any) => e.kind === 'approval.requested');
    assert.equal(asks.length, 2);
    assert.equal(asks[0].reasonKind, 'rule');
    assert.equal(asks[0].reason, undefined);
    assert.equal(asks[0].vendor.decisionReasonType, 'rule');
    assert.equal(asks[1].reasonKind, 'safetyCheck');
    assert.equal(asks[1].noRemember, true);
    assert.equal(asks[1].reason, asks[1].vendor.decisionReason);
    assert.equal(asks[1].vendor.suppressAlwaysAllowRule, true);
    assert.equal(asks[1].vendor.toolUseID, asks[1].toolUseId);
    assert.ok(!('signal' in asks[1].vendor));
    const res = fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l).ev).filter((e: any) => e.kind === 'approval.resolved');
    assert.deepEqual(res.map((e: any) => e.decision), ['allow', 'allow']);
  } finally {
    await b.close().catch(() => {});
    c.close();
    await h.close('test');
    api.srv.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
