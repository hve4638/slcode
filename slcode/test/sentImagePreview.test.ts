// 같은 이름의 이미지를 여러 장 보내도 보낸 말풍선의 미리보기가 각자의 이미지고, 새로 고쳐도 남는다 (ticket sent-image-preview-same-name, 사용자 2026-12-17·21).
// 붙여넣은 이미지는 모두 image.png 라 이름으로 찾던 미리보기가 마지막 이미지로 겹쳤다. 모델이 받는 첨부도 서로 다른지 가짜 Messages API 의 요청 본문으로 본다.
// 실제 claude CLI 를 가짜 API 로 돌린다 (가짜 키, API 비용 없음). headless Chrome 이 있을 때만.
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

/** Messages API 흉내 — 늘 "ok". 본 대화 요청(tools 가 있는 것)의 messages 를 모은다 */
async function fakeApi() {
  let n = 0;
  const sse = () => [
    ['message_start', { type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const convos: any[][] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let j: any = null; try { j = JSON.parse(body); } catch {}
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(req.url?.includes('count_tokens') ? '{"input_tokens":5}' : '{}');
      if ((j?.tools?.length ?? 0) > 0) convos.push(j.messages);
      if (j?.stream) res.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse());
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'msg_x', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'title' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { srv, convos, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
}

/** headless Chrome 과 CDP 탭 하나 (questionEsc.test.ts 와 같은 꼴) */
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

test('웹: 같은 이름(image.png)의 이미지를 보내도 말풍선마다·칩마다 제 이미지가 보이고, 모델도 서로 다른 이미지를 받는다', { skip: !chrome && 'chrome 없음', timeout: 180000 }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  const api = await fakeApi();
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  Object.assign(process.env, { HOME: tmp('slcode-simg-home-'), ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  const { serveSession } = await import('../src/serve.ts');
  const h = await serveSession({ dir: tmp('slcode-simg-'), cwd: tmp('slcode-simg-work-'), web: true, permissionMode: 'default' });
  // 붙여넣기와 같은 길 — 클립보드의 이미지는 모두 image.png. 색이 다른 2x2 PNG 를 canvas 로 만든다
  const paste = (colors: string[]) => b.ev(`(async () => {
    const dt = new DataTransfer();
    for (const c of ${JSON.stringify(colors)}) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 2;
      const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 2, 2);
      dt.items.add(new File([await new Promise((r) => cv.toBlob(r, 'image/png'))], 'image.png', { type: 'image/png' }));
    }
    const ta = document.querySelector('textarea');
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
  const composerImgs = `[...document.querySelectorAll('.composer .chips img')].map((i) => i.src)`;
  const bubbleImgs = `[...document.querySelectorAll('.user .bubble')].map((b) => [...b.querySelectorAll('.chips img')].map((i) => i.src))`;
  const turns = () => b.ev(`document.querySelectorAll('.user .bubble').length`);
  try {
    await b.send('Page.navigate', { url: h.url });
    await b.until(`document.querySelector('.pill')?.textContent === '대기'`, '화면');

    // 한 메시지에 같은 이름 둘
    await paste(['#ff0000', '#0000ff']);
    await b.until(`${composerImgs}.length === 2`, '칩 둘');
    const first: string[] = await b.ev(composerImgs);
    assert.notEqual(first[0], first[1], '두 이미지는 다르다');
    await b.ev(`document.querySelector('textarea').value = 'two images'; document.querySelector('textarea').dispatchEvent(new Event('input'))`);
    await b.ev(`document.querySelector('.send').click()`);
    await b.until(`document.querySelectorAll('.user .bubble').length === 1 && document.querySelector('.pill')?.textContent === '대기'`, '첫 턴 끝');

    // 다음 메시지에 같은 이름 하나 더 — 앞 말풍선은 그대로, 새 말풍선은 새 이미지
    await paste(['#00ff00']);
    await b.until(`${composerImgs}.length === 1`, '칩 하나');
    const second: string[] = await b.ev(composerImgs);
    await b.ev(`document.querySelector('.send').click()`);
    await b.until(`document.querySelectorAll('.user .bubble').length === 2 && document.querySelector('.pill')?.textContent === '대기'`, '둘째 턴 끝');

    assert.equal(await turns(), 2);
    const shown = `JSON.stringify(${bubbleImgs}) === ${JSON.stringify(JSON.stringify([first, second]))}`;
    await b.until(shown, '칩마다 제 이미지');

    // 새로 고친 화면 — 세션 폴더에 남긴 본문으로 같은 미리보기
    await b.send('Page.reload');
    await b.until(`document.querySelectorAll('.user .bubble').length === 2 && document.querySelector('.pill')?.textContent === '대기'`, '새로 고친 화면');
    await b.until(shown, '새로 고친 뒤에도 칩마다 제 이미지');

    // 모델이 받은 첨부 — 사용자 메시지의 image 블록이 보낸 순서대로 서로 다르다
    const images = (msgs: any[]) => msgs.filter((m) => m.role === 'user' && Array.isArray(m.content)).map((m) => m.content.filter((x: any) => x.type === 'image').map((x: any) => `data:${x.source.media_type};base64,${x.source.data}`)).filter((l) => l.length);
    assert.deepEqual(images(api.convos.at(-1)!), [first, second], '모델도 각자의 이미지를 받는다');
  } finally {
    await b.close().catch(() => {});
    await h.close('test');
    api.srv.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
