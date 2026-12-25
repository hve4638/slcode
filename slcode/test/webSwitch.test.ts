// 웹의 세션 전환을 실제 브라우저로 (ticket slcode-web-session-url) — 한 문서에 세션 화면을 여러 개 두므로, 숨은 화면이 키 입력·포커스에 끼어들지 않는지는 DOM 이 있어야 본다.
// 실제 Claude 세션(프롬프트 없음, API 호출 없음)과 headless Chrome 을 쓴다. Chrome 이 없으면 건너뛴다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadWeb, serveSession, webFiles } from '../src/serve.ts';
import { connectSession } from '../src/client.ts';
import { spawnCore, sockAlive } from '../src/live.ts';
import { EventLog } from '../src/eventLog.ts';
import { pullHistory } from '../src/history.ts';
import { corePaths } from '../src/paths.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return false; } });

/** headless Chrome 과 CDP 탭 하나. 뜨지 못하면 프로세스·프로필을 치우고 던진다 — 이 테스트는 그 경우 건너뛴다.
 *  --disable-extensions: 새 프로필의 Chrome 은 뜬 뒤 3~6초쯤 기본 확장을 내려받아 설치하고, 그 순간 읽던 페이지의 js·css 요청이 끊겨 화면이 빈다 (ticket slcode-web-reload-blank-page) */
async function openChrome(bin: string) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-chrome-'));
  const proc = spawn(bin, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let err = '';
  proc.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
  let ws: WebSocket | undefined;
  // 이미 끝난 프로세스엔 exit 가 다시 오지 않는다 — 기다리면 테스트 파일이 끝나지 않는다.
  // 프로세스 그룹째 끈다: 본체만 끄면 자식이 프로필에 계속 써서 CI 에서 rmSync 가 ENOTEMPTY 로 던졌다. 지우기는 실패해도 넘어간다
  const close = async () => {
    ws?.close();
    if (proc.exitCode === null && proc.signalCode === null) { const out = new Promise((r) => proc.once('exit', r)); try { process.kill(-proc.pid!, 'SIGKILL'); } catch { proc.kill('SIGKILL'); } await out; }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더 — 남아도 테스트와 무관 */ }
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
    // 응답이 끊겨도 finally 의 정리까지 가도록 호출마다 시한을 둔다
    const send = (method: string, params: unknown = {}, sessionId?: string) => new Promise<any>((r, j) => {
      const id = ++n;
      const timer = setTimeout(() => { wait.delete(id); j(new Error(`cdp ${method} timed out`)); }, 15000);
      wait.set(id, (m) => { clearTimeout(timer); r(m); });
      sock.send(JSON.stringify({ id, method, params, sessionId }));
    });
    let frameSession: string | undefined, contextId: number | undefined;
    const ev = async (expression: string) => (await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true }, frameSession)).result.result?.value;
    // superlite의 pluginFrame과 같은 격리 조건. 같은 프로세스면 새 문맥에서 실행하고, 별도 프로세스면 그 타깃에 붙는다.
    const sandbox = async () => {
      // Chrome 158에서는 새 탭의 초기 about:blank에 붙인 srcdoc이 로드되지 않는다.
      await send('Page.navigate', { url: 'data:text/html,<!doctype html><body>' });
      await until("location.protocol === 'data:' && document.readyState === 'complete'", '카드 호스트 문서');
      const onContext = (e: MessageEvent) => {
        const { method, params } = JSON.parse(e.data);
        if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault) contextId = params.context.id;
      };
      sock.addEventListener('message', onContext);
      await ev(`new Promise(resolve => {
        const f = document.createElement('iframe');
        f.sandbox = 'allow-scripts'; f.srcdoc = '<!doctype html><body>';
        // 키보드 입력 전에 부모 문서에서 격리 프레임으로 포커스를 옮긴다.
        f.onload = () => { f.focus(); resolve(true); };
        document.body.append(f);
      })`);
      sock.removeEventListener('message', onContext);
      if (contextId !== undefined) return;
      const target = (await send('Target.getTargets')).result.targetInfos.find((t: any) => t.type === 'iframe' && t.url === 'about:srcdoc');
      assert.ok(target, '격리된 카드 iframe');
      frameSession = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).result.sessionId;
    };
    const until = async (expression: string, what: string) => { const t = Date.now(); while (Date.now() - t < 60000) { if (await ev(expression)) return; await sleep(30); } assert.fail(`timed out: ${what}`); };
    await send('Page.enable'); await send('Runtime.enable');
    return { send, ev, until, close, sandbox };
  } catch (e) {
    await close();
    throw e;
  }
}

test('컨텍스트 편집은 저장 전까지 취소할 수 있고 범위를 누르면 바로 저장한다', { skip: !chrome && 'chrome 없음' }, async t => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  t.after(() => b.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-context-ui-'));
  const model = 'fake-model';
  fs.writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: model, context_window: 272000, max_context_window: 872000 }] }));
  const saved = process.env;
  process.env = { ...saved, CODEX_HOME: dir, SLCODE_CODEX_BIN: `${process.execPath} ${path.join(import.meta.dirname, 'fixtures', 'fake-codex.mjs')}` };
  t.after(() => { process.env = saved; });
  const h = await serveSession({ dir, cwd: dir, vendor: 'codex', model, inspect: false });
  t.after(() => h.close('test'));
  const c = await connectSession(h.sock);
  t.after(() => c.close());
  const view = async () => (await c.request('session.models', { id: h.session.id })).contextWindow;
  await b.send('Page.navigate', { url: h.url });
  await b.until("document.querySelector('button.model')?.offsetWidth", '모델 선택기');
  await b.ev("document.querySelector('button.model').click()");
  await b.until("document.querySelector('.ctx-gauge')?.offsetWidth", '게이지');
  await b.ev("document.querySelector('.ctx-gauge').click()");
  const edit = (n: number) => b.ev(`{ const s = document.querySelector('.ctx-edit input'); s.value = ${n}; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); }`);
  const q = (selector: string) => `document.querySelector('.ctx-edit ${selector}')`;
  await edit(700000);
  assert.deepEqual((await view())?.scopes, {});
  await b.ev(`${q('.ctx-revert')}.click()`);
  assert.equal(await b.ev(`${q('strong')}.textContent`), '450k');
  await edit(650000);
  const y = `${q('input')}.getBoundingClientRect().y`;
  const before = await b.ev(y);
  await b.ev(`${q('.ctx-scope-toggle')}.click()`);
  await b.until(`${q('.ctx-scopes:popover-open')}?.getBoundingClientRect().x > 0`, '저장 범위 메뉴');
  assert.equal(await b.ev(y), before);
  await b.ev(`${q('.ctx-scopes button:nth-child(2) span')}.click()`);
  await b.until(`${q('[role=status]')}.textContent.includes('GPT 계열만 650k')`, '계열에 저장');
  assert.deepEqual((await view())?.scopes, { family: 722223 });
  await edit(700000);
  await b.ev(`${q('.ctx-save button')}.click()`);
  await b.until(`${q('[role=status]')}.textContent.includes('이 모델만 700k')`, '현재 모델에 저장');
  assert.deepEqual((await view())?.scopes, { family: 722223, model: 777778 });
});

test('웹 세션 전환: 페이지를 새로 읽지 않고 바뀌고, 숨은 화면은 키 입력·포커스·활동 신호에 끼어들지 않는다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  // 세션보다 먼저 띄운다 — 못 뜨면 열어 둔 core·연결 없이 건너뛴다 (CI 에서 열린 연결이 남아 파일이 끝나지 않았다)
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  process.env.SLCODE_GRACE_SECS = '30';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-switch-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const h = await serveSession({ dir, cwd: work, title: 'main' });
  const kid = await spawnCore({ dir, cwd: work, title: 'kid', parent: { id: h.session.id, kind: 'child' } });
  const owner = await connectSession(kid.sock);
  await owner.request('core.own', { pid: process.pid, follows: true });
  // 꺼진 팀원 — 세션 알약은 세지 않고 목록 맨 아래 한 줄로 접어 둔다 (ticket session-pill-closed)
  EventLog.create(corePaths(dir).sessionsDir, { id: 'offkid01', vendor: 'claude', cwd: work, title: 'gone', createdAt: 2, permissionMode: 'default', raw: false, parent: { id: h.session.id, kind: 'child' } }).close();
  // 켜진 팀원의 꺼진 팀원(손자) — 메인의 알약은 세지 않고, 팀원 줄의 › 로 펼쳐야 보인다. 팀원 화면의 목록은 자기 아래만 (ticket session-pill-own-subtree)
  EventLog.create(corePaths(dir).sessionsDir, { id: 'grand001', vendor: 'claude', cwd: work, title: 'grand', createdAt: 3, permissionMode: 'default', raw: false, parent: { id: kid.id, kind: 'child' } }).close();
  try {
    // 화면이 보낸 프레임을 연결 주소와 함께 남긴다 — 숨은 화면의 활동 신호를 보려고
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__sent = []; { const s = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { window.__sent.push([this.url, String(d)]); return s.call(this, d); }; }` });
    await b.send('Page.navigate', { url: h.url });
    const visible = `document.querySelector('.session-slot:not([inert])')`;
    const titleIs = (t: string) => `${visible}?.querySelector('.hdr .title')?.textContent === ${JSON.stringify(t)} && ${visible}?.querySelector('.pill')?.textContent === '대기'`;
    await b.until(titleIs('main'), 'main 화면');
    await b.until(`location.pathname === '/s/${h.session.id}'`, '/ 가 메인 주소로');
    await b.ev(`window.__sameDocument = true`);
    // 메뉴를 열면 켜진 자손을 미리 불러 둔다
    await b.until(`!${visible}.querySelector('.fam-chip').hidden`, '메뉴 표시');
    await b.ev(`${visible}.querySelector('.fam-chip').click()`);
    await b.until(`document.querySelectorAll('.session-slot').length === 2`, '미리 불러오기');
    await b.until(`[...document.querySelectorAll('.session-slot[inert] .hdr .title')].some((t) => t.textContent === 'kid')`, '자손 화면 준비');
    const rows = `[...${visible}.querySelectorAll('.wk .pop .r .t')].map((t) => t.textContent)`;
    assert.equal(await b.ev(`${visible}.querySelector('.fam-chip').textContent`), '세션 2 ▾', '꺼진 세션은 세지 않는다');
    assert.deepEqual(await b.ev(rows), ['main지금 세션', 'kid']);
    assert.equal(await b.ev(`${visible}.querySelector('.wk .pop .more').textContent`), '›꺼진 세션 1개');
    await b.ev(`${visible}.querySelector('.wk .pop .more').click()`);
    assert.deepEqual(await b.ev(rows), ['main지금 세션', 'kid', 'gone'], '펼치면 꺼진 세션');
    await b.ev(`${visible}.querySelector('.fam-chip').click()`);
    await b.ev(`${visible}.querySelector('.fam-chip').click()`);
    assert.deepEqual(await b.ev(rows), ['main지금 세션', 'kid'], '다시 열면 접혀 있다');
    // 손자는 팀원 줄의 › 로 — 그 깊이의 꺼진 세션도 한 줄로 접혀 있다
    const mores = `[...${visible}.querySelectorAll('.wk .pop .more')].map((m) => m.textContent)`;
    assert.equal(await b.ev(`${visible}.querySelectorAll('.wk .pop .subfold').length`), 1, '아래가 있는 줄만 › 가 있다');
    await b.ev(`${visible}.querySelector('.wk .pop .subfold').click()`);
    assert.deepEqual(await b.ev(mores), ['›꺼진 세션 1개', '›꺼진 세션 1개']);
    await b.ev(`${visible}.querySelector('.wk .pop .more.sub').click()`);
    assert.deepEqual(await b.ev(rows), ['main지금 세션', 'kid', 'grand'], '펼친 팀원 아래의 꺼진 세션');
    assert.equal(await b.ev(`location.pathname`), `/s/${h.session.id}`, '› 는 그 세션으로 가지 않는다');
    assert.equal(await b.ev(`${visible}.querySelector('.fam-chip').textContent`), '세션 2 ▾', '손자는 세지 않는다');
    // 같은 탭 이동 — 같은 문서, 주소가 바뀌고, 입력창에 포커스
    await b.ev(`[...${visible}.querySelectorAll('.wk .pop a.r')].find((a) => a.textContent.includes('kid')).click()`);
    await b.until(titleIs('kid'), '자손 화면');
    assert.equal(await b.ev(`location.pathname`), `/s/${kid.id}`);
    assert.equal(await b.ev(`window.__sameDocument`), true, '페이지를 새로 읽지 않는다');
    assert.equal(await b.ev(`document.title`), 'kid');
    assert.equal(await b.ev(`document.activeElement === ${visible}.querySelector('textarea')`), true, '보이는 화면의 입력창으로');
    // 팀원 화면: 부모는 '< 부모' 알약, 목록은 자기와 그 아래만
    await b.until(`${visible}.querySelector('.fam-chip')?.textContent === '세션 1 ▾'`, '팀원 화면의 세션 알약');
    assert.equal(await b.ev(`${visible}.querySelector('.wk .pl.back').textContent`), 'main');
    await b.ev(`${visible}.querySelector('.fam-chip').click()`);
    assert.deepEqual(await b.ev(rows), ['kid지금 세션']);
    assert.deepEqual(await b.ev(mores), ['›꺼진 세션 1개']);
    await b.ev(`${visible}.querySelector('.fam-chip').click()`);
    // 뒤로 가기
    await b.ev(`history.back()`);
    await b.until(titleIs('main'), '뒤로 가기');
    assert.equal(await b.ev(`window.__sameDocument`), true);
    assert.equal(await b.ev(`location.pathname`), `/s/${h.session.id}`);
    // 입력창 밖에서 친 글자는 보이는 화면의 입력창으로만, 활동 신호도 보이는 세션만
    await b.ev(`document.activeElement.blur(); window.__sent.length = 0`);
    for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'x', code: 'KeyX', text: type === 'keyDown' ? 'x' : undefined, windowsVirtualKeyCode: 88 });
    await b.until(`${visible}.querySelector('textarea').value === 'x'`, '보이는 입력창에 글자');
    assert.equal(await b.ev(`document.querySelector('.session-slot[inert] textarea').value`), '', '숨은 입력창은 그대로');
    const sent = await b.ev(`window.__sent.filter(([u, d]) => d.includes('session.signal')).map(([u]) => u)`) as string[];
    assert.ok(!sent.some((u) => u.includes(kid.id)), `숨은 세션의 활동 신호가 나갔다: ${sent}`);
    // 메뉴 버튼은 자기 화면의 메뉴를 연다 — 고정 id 로 이으면 먼저 만든 화면의 메뉴가 열린다
    await b.ev(`${visible}.querySelector('.pill-btn.mode').click()`);
    assert.equal(await b.ev(`${visible}.querySelector('.menu.acf-mode').matches(':popover-open')`), true, '보이는 화면의 메뉴');
    assert.equal(await b.ev(`document.querySelector('.session-slot[inert] .menu.acf-mode').matches(':popover-open')`), false);
  } finally {
    // 정리 하나가 던져도 나머지를 닫는다 — 남은 연결이 있으면 파일이 끝나지 않고, 본래 실패도 가려진다
    await b.close().catch(() => {});
    const gone = owner.done;
    owner.request('session.close', { id: kid.id }).catch(() => {});
    await gone;
    await h.close('test');
  }
});

test('웹 복제 (ticket slcode-session-fork): 응답 아래 복제 버튼은 그 응답까지, /fork 는 끝난 턴까지 — 복제본 화면으로 옮겨 가고 가족 메뉴에 "복제", 웹을 닫으면 복제본도 닫힌다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  process.env.SLCODE_GRACE_SECS = '30';
  // 원본: 실제 Claude 기록(두 턴, test/fixtures)을 옮겨 쓴 세션 — 프롬프트를 보내지 않아 API 호출이 없다
  const CID = 'eca2ea0c-cd14-4216-b88c-558435351e88';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-wfork-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-wfork-claude-'));
  const pd = path.join(home, 'projects', work.replace(/[^A-Za-z0-9-]/g, '-'));
  fs.mkdirSync(pd, { recursive: true });
  fs.writeFileSync(path.join(pd, `${CID}.jsonl`), fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-session.jsonl'), 'utf8').replaceAll('__CWD__', work));
  const prevHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  const { sessionsDir } = corePaths(dir);
  const src = EventLog.create(sessionsDir, { id: 'wsrc0001', vendor: 'claude', cwd: work, title: 'A', vendorSessionId: CID, createdAt: 1, permissionMode: 'auto', raw: false });
  await pullHistory(src, CID);
  src.close();
  const h = await serveSession({ dir, cwd: work, resume: 'wsrc0001' });
  const forks = () => EventLog.list(sessionsDir).filter((m) => m.parent?.kind === 'fork');
  try {
    await b.send('Page.navigate', { url: h.url });
    const visible = `document.querySelector('.session-slot:not([inert])')`;
    const shown = (title: string, users: number) => `${visible}?.querySelector('.hdr .title')?.textContent === ${JSON.stringify(title)} && ${visible}.querySelectorAll('.user').length === ${users}`;
    await b.until(shown('A', 2), '원본 화면');
    await b.until(`!!${visible}.querySelector('.wk')`, '입력창 위 줄');
    assert.equal(await b.ev(`!${visible}.querySelector('.fam-chip')`), true, '혼자면 세션 알약이 없다');
    await b.until(`${visible}.querySelectorAll('button[title="이 응답까지 복제"]').length === 2`, '응답마다 복제 버튼');
    await b.ev(`${visible}.querySelectorAll('button[title="이 응답까지 복제"]')[0].click()`);
    await b.until(shown('A (forked)', 1), '첫 응답까지 복제한 화면');
    const f1 = forks().find((m) => m.title === 'A (forked)')!;
    assert.equal(await b.ev(`location.pathname`), `/s/${f1.id}`);
    // 복제본 아래엔 세션이 없어 세션 알약이 없고, 원본으로는 '< 원본' 알약 (ticket session-pill-own-subtree)
    await b.until(`${visible}.querySelector('.wk .pl.back')?.textContent === 'A'`, '원본 알약');
    assert.equal(await b.ev(`!${visible}.querySelector('.fam-chip')`), true, '아래 세션이 없으면 세션 알약이 없다');
    // 복제 지점 표지 — forked from 원본 이름 (원본 id), id 를 누르면 원본 화면으로
    await b.until(`${visible}.querySelector('.notice')?.textContent === 'forked from A (wsrc0001)'`, '복제 표지');
    await b.ev(`${visible}.querySelector('.notice a.fork-src').click()`);
    await b.until(shown('A', 2), '표지의 링크로 원본');
    assert.equal(await b.ev(`location.pathname`), '/s/wsrc0001');
    await b.ev(`history.back()`);
    await b.until(shown('A (forked)', 1), '뒤로 가기로 복제본');
    // 원본으로 돌아가 /fork — 끝난 턴까지 전체
    await b.ev(`history.back()`);
    await b.until(shown('A', 2), '원본으로');
    await b.ev(`{ const i = ${visible}.querySelector('textarea'); i.focus(); i.value = '/fork'; i.oninput(); }`);
    for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    await b.until(shown('A (forked 2)', 2), '/fork 한 화면');
    assert.equal(EventLog.open(sessionsDir, 'wsrc0001')!.all.filter((e) => e.ev.kind === 'turn.start').length, 2, '/fork 는 원본에 턴을 보내지 않는다');
  } finally {
    await b.close().catch(() => {});
    await h.close('test');
    if (prevHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevHome;
  }
  // 이 웹이 띄운 복제본은 웹을 닫을 때 함께 닫힌다 — 연결이 끊긴 뒤 core 가 소켓을 지우기까지 잠깐 걸린다
  for (const m of forks()) { const sock = new EventLog(sessionsDir, m).sockPath; for (let i = 0; i < 25 && await sockAlive(sock); i++) await sleep(200); assert.ok(!(await sockAlive(sock)), `${m.title} 이 떠 있다`); }
  assert.equal(forks().length, 2);
});

// 카드에서는 플러그인(views/session.js)이 배지를 위해 같은 연결에 먼저 구독을 걸고, 그 연결로 오는 이벤트를 모두 화면 포트로 넘긴다.
// 화면이 기록을 청한 뒤 응답이 오기 전에 세션이 이벤트를 내면(resume 직후의 SessionStart 훅, 돌고 있는 턴) 그 이벤트가 기록보다 먼저 화면에 닿는다
test('카드 화면 (ticket slcode-fork-card-empty-history): 기록 응답보다 먼저 실시간 이벤트가 닿아도 다시 연 세션의 지난 턴이 그려진다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  process.env.SLCODE_GRACE_SECS = '30';
  const CID = 'eca2ea0c-cd14-4216-b88c-558435351e88';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-cardrace-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-cardrace-claude-'));
  const pd = path.join(home, 'projects', work.replace(/[^A-Za-z0-9-]/g, '-'));
  fs.mkdirSync(pd, { recursive: true });
  fs.writeFileSync(path.join(pd, `${CID}.jsonl`), fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude-session.jsonl'), 'utf8').replaceAll('__CWD__', work));
  const prevHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  const { sessionsDir } = corePaths(dir);
  const src = EventLog.create(sessionsDir, { id: 'csrc0001', vendor: 'claude', cwd: work, title: 'A', vendorSessionId: CID, createdAt: 1, permissionMode: 'auto', raw: false });
  await pullHistory(src, CID);
  const last = src.all.at(-1)!; // 화면이 기록을 청하는 사이 세션이 낸 것으로 칠 이벤트 — 기록 응답에도 들어 있다
  src.close();
  const h = await serveSession({ dir, cwd: work, resume: 'csrc0001' });
  try {
    const origin = new URL(h.url!).origin;
    await b.send('Page.navigate', { url: `${origin}/card.html` });
    await b.until(`document.readyState === 'complete'`, 'card.html');
    // 플러그인 대역 — 먼저 구독하고, 화면의 session.attach 를 넘기기 직전에 이벤트 하나를 포트로 보낸다
    await b.ev(`(async () => {
      const files = {};
      for (const f of ${JSON.stringify(Object.keys(webFiles(loadWeb(), dir, 'superlite').files))}) files[f] = await (await fetch('/' + f)).text();
      const ws = new WebSocket('${origin.replace('http', 'ws')}/ws?id=csrc0001');
      await new Promise((r) => { ws.onopen = r; });
      const ch = new MessageChannel(), port = ch.port1, mine = new Map();
      const call = (method, params) => new Promise((r) => { const id = 'plugin' + mine.size; mine.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (mine.has(m.id)) mine.get(m.id)(m); else port.postMessage(m); };
      await call('core.auth', { token: '' });
      await call('session.attach', { id: 'csrc0001', since: Number.MAX_SAFE_INTEGER });
      port.onmessage = (e) => {
        const m = e.data;
        if (m.id === undefined) return;
        if (m.method === 'session.attach') port.postMessage({ event: 'session.event', params: { id: 'csrc0001', ...${JSON.stringify(last)} } });
        ws.send(JSON.stringify(m));
      };
      postMessage({ type: 'slcode.port', files, ui: {} }, '*', [ch.port2]);
      port.postMessage({ status: { connected: true } });
    })()`);
    await b.until(`document.querySelector('.hdr .title')?.textContent === 'A' && document.querySelector('.pill')?.textContent === '대기'`, '카드 화면이 붙음');
    assert.equal(await b.ev(`document.querySelectorAll('.user').length`), 2, '지난 두 턴의 요청이 그려진다');
  } finally {
    await b.close().catch(() => {});
    await h.close('test');
    if (prevHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevHome;
  }
});

// 사이드챗 겹친 창의 숨기기는 메인 세션별로 기억한다 (ticket side-mini-persist, 사용자 2026-12-16) — 새로 고쳐도 숨긴 채, 펼치기·/exit 면 기억도 지운다
test('사이드챗 숨기기 기억 (ticket side-mini-persist): 겹친 창을 숨기면 새로 고쳐도 숨긴 채이고, 펼치거나 /exit 로 닫으면 잊는다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  process.env.SLCODE_GRACE_SECS = '30';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-mini-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const h = await serveSession({ dir, cwd: work, title: 'main' });
  const mid = h.session.id;
  try {
    const pairTa = `document.querySelector('.dual-pair textarea')`;
    const mainTa = `document.querySelector('.dual-main textarea, .session-slot:not([inert]) textarea')`;
    const enter = async (ta: string, text: string) => {
      await b.ev(`(() => { const ta = ${ta}; ta.focus(); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
    };
    const pairBtn = (title: string) => `document.querySelector('.dual-pair .hdr button[title="${title}"]')`;
    const load = async () => { await b.send('Page.navigate', { url: `${new URL(h.url!).origin}/s/${mid}` }); await b.until(`!!${mainTa} && document.querySelector('.pill')?.textContent === '대기'`, '메인 화면'); };
    await b.send('Page.navigate', { url: h.url });
    await b.until(`document.readyState === 'complete'`, '첫 화면');
    await b.ev(`localStorage.setItem('slcode.dual.layout', 'float')`);
    await load();
    await enter(mainTa, '/side');
    await b.until(`document.querySelector('.dual-root.dual-float') && !!${pairBtn('숨기기')}`, '겹친 창 사이드챗');
    await b.ev(`${pairBtn('숨기기')}.click()`);
    await b.until(`document.querySelector('.dual-root.dual-mini') && !!${pairBtn('펼치기')}`, '숨김');
    assert.deepEqual(JSON.parse(await b.ev(`localStorage.getItem('slcode.dual.mini')`)), [mid]);
    await load();
    await b.until(`document.querySelector('.dual-root.dual-mini') && !!${pairBtn('펼치기')}`, '새로 고쳐도 숨긴 채');
    await b.ev(`${pairBtn('펼치기')}.click()`);
    await b.until(`!document.querySelector('.dual-root.dual-mini') && !!${pairBtn('숨기기')}`, '펼침');
    assert.deepEqual(JSON.parse(await b.ev(`localStorage.getItem('slcode.dual.mini')`)), []);
    await load();
    await b.until(`document.querySelector('.dual-root.dual-float') && !!${pairBtn('숨기기')}`, '펼친 채로 다시 열림');
    assert.equal(await b.ev(`!!document.querySelector('.dual-root.dual-mini')`), false);
    // 새로 고친 뒤 사이드챗 칸은 메인보다 늦게 붙는다. 붙기 전('시작 중')에 친 /exit 는 짝 칸의 /exit 로 처리되지 않는다(Actions 에서 가끔 '/exit 로 닫힘' 시간 초과)
    await b.until(`document.querySelector('.dual-pair .pill')?.textContent === '대기'`, '사이드챗 준비');
    // 숨긴 채 닫히면(카드는 짝 세션이 끝날 때 dual.exit) 잊는다. 숨긴 칸엔 입력창이 안 보여 화면의 숨김 표시만 걷고 /exit 를 친다
    await b.ev(`${pairBtn('숨기기')}.click()`);
    await b.until(`!!document.querySelector('.dual-root.dual-mini')`, '다시 숨김');
    assert.deepEqual(JSON.parse(await b.ev(`localStorage.getItem('slcode.dual.mini')`)), [mid]);
    await b.ev(`document.querySelector('.dual-root').classList.remove('dual-mini')`);
    await enter(pairTa, '/exit');
    await b.until(`!document.querySelector('.dual-root.dual')`, '/exit 로 닫힘');
    assert.deepEqual(JSON.parse(await b.ev(`localStorage.getItem('slcode.dual.mini')`)), []);
  } finally {
    await b.close().catch(() => {});
    await h.close('test');
  }
});

// 카드(card.js) — 숨김은 플러그인 저장소 'ui' 에 카드마다 남는다. 다시 그린 카드가 그 ui 로 뜨면 숨긴 채 (ticket side-mini-persist)
test('카드 사이드챗 숨기기 기억 (ticket side-mini-persist): 숨김이 ui 에 카드마다 남고, 그 ui 로 다시 그리면 숨긴 채', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  process.env.SLCODE_GRACE_SECS = '30';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-cardmini-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-work-'));
  const h = await serveSession({ dir, cwd: work, title: 'main' });
  const mid = h.session.id;
  const origin = new URL(h.url!).origin;
  try {
    // 플러그인 대역 — 세션마다 ws 하나를 포트로 잇고, 화면이 보낸 {ui} 를 window.__ui 에 모은다
    const mount = async (ui: Record<string, string>) => {
      await b.send('Page.navigate', { url: `${origin}/card.html` });
      await b.until(`document.readyState === 'complete'`, 'card.html');
      await b.ev(`(async () => {
        window.__ui = ${JSON.stringify(ui)};
        const portFor = (id) => {
          const ch = new MessageChannel(), port = ch.port1, ws = new WebSocket('${origin.replace('http', 'ws')}/ws?id=' + id), q = [];
          let ready = false;
          ws.onopen = () => ws.send(JSON.stringify({ id: 'auth', method: 'core.auth', params: { token: '' } }));
          ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 'auth') { ready = true; for (const x of q) ws.send(x); port.postMessage({ status: { connected: true } }); return; } port.postMessage(m); };
          port.onmessage = (e) => { const m = e.data; if (m.ui) { window.__ui[m.ui.key] = String(m.ui.value); return; } if (m.id === undefined) return; const s = JSON.stringify(m); if (ready) ws.send(s); else q.push(s); };
          return ch.port2;
        };
        const { mountCard } = await import('/card.js');
        mountCard(document.getElementById('root'), portFor('${mid}'), window.__ui, { side: portFor, card: 'c1', host: () => {}, reload: () => {} });
      })()`);
      await b.until(`document.querySelector('.dual-main .pill, .session-slot .pill')?.textContent === '대기'`, '카드 화면이 붙음');
    };
    const pairBtn = (title: string) => `document.querySelector('.dual-pair .hdr button[title="${title}"]')`;
    await mount({ 'slcode.dual.layout': 'float' });
    await b.ev(`(() => { const ta = document.querySelector('.session-slot textarea'); ta.focus(); ta.value = '/side'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
    await b.until(`document.querySelector('.dual-root.dual-float') && !!${pairBtn('숨기기')}`, '카드 안 겹친 창 사이드챗');
    await b.ev(`${pairBtn('숨기기')}.click()`);
    await b.until(`!!document.querySelector('.dual-root.dual-mini')`, '숨김');
    const ui = await b.ev(`window.__ui`) as Record<string, string>;
    assert.deepEqual(JSON.parse(ui['slcode.dual.mini:c1']), [mid], '카드마다의 칸에 남는다');
    assert.equal(ui['slcode.dual.mini'], undefined);
    await mount(ui);
    await b.until(`document.querySelector('.dual-root.dual-mini') && !!${pairBtn('펼치기')}`, '다시 그려도 숨긴 채');
    await b.ev(`${pairBtn('펼치기')}.click()`);
    await b.until(`!document.querySelector('.dual-root.dual-mini')`, '펼침');
    assert.deepEqual(JSON.parse((await b.ev(`window.__ui`) as Record<string, string>)['slcode.dual.mini:c1']), []);
  } finally {
    await b.close().catch(() => {});
    await h.close('test');
  }
});

// 카드 포트에서 대기열만 흉내 낸다. 목록을 본 것과 벤더가 메일을 소비한 것은 별개다 (ticket slcode-unread-mail-menu).
test('읽기 전 메일: 통수·스크롤·실시간 갱신과 입력 회수', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  try {
    const web = loadWeb();
    const files = webFiles(web, fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-mail-')), 'superlite').files;
    await b.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 820, mobile: false, deviceScaleFactor: 1 });
    await b.send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(web.get('card.html')!.toString()) });
    await b.until("location.protocol === 'data:' && document.readyState === 'complete'", '카드');
    await b.ev(`{
      const ch = new MessageChannel(), port = ch.port1, id = 'demo';
      const info = { id, state: 'running', title: 'demo', vendor: 'codex', cwd: '/demo' };
      const mail = (n) => '<slcode-message from="worker-' + n + '">\\n첫 줄 ' + n + '\\n본문\\n</slcode-message>';
      const items = [{ kind: 'mail', id: 'a', text: mail(1) }, { kind: 'command', id: 'cmd', text: '/check' }, { kind: 'message', id: 'msg', text: '입력' }];
      const replies = { 'server.info': { session: id }, 'session.attach': { info, history: [], pending: [], queue: items },
        'serve.sessions': { main: id, sessions: [info, { id: 'kid', live: true, parent: { id } }] },
        'session.bgList': { tasks: [{ id: 'job', startedAt: Date.now(), command: 'test' }] } };
      const refresh = () => port.postMessage({ event: 'session.queue', params: { id, items } });
      window.arrive = () => {
        items.push({ kind: 'mail', id: 'b', text: Array.from({ length: 23 }, (_, i) => mail(i + 2)).join('\\n') });
        refresh();
      };
      window.consume = () => { items.shift(); refresh(); };
      window.calls = [];
      port.onmessage = ({ data: m }) => {
        if (!m.method) return;
        if (m.method === 'session.unqueue') {
          calls.push(m.params.item);
          const [q] = items.splice(items.findIndex(q => q.id === m.params.item), 1);
          replies[m.method] = { text: q.text, attachments: [] };
          refresh();
        }
        port.postMessage(m.method in replies ? { id: m.id, result: replies[m.method] } : { id: m.id, error: { message: m.method } });
      };
      postMessage({ type: 'slcode.port', files: ${JSON.stringify(files)} }, '*', [ch.port2]);
      port.postMessage({ status: { connected: true } });
    }`);
    const chip = `document.querySelector('.wk .mail-chip')`, pop = `document.querySelector('.wk .pop')`;
    await b.until(`${chip}?.textContent === '읽기 전 1' && !!document.querySelector('.run-chip')`, '붙을 때 받은 메일');
    assert.deepEqual(await b.ev(`[...document.querySelectorAll('.queue .bubble')].map(x => x.textContent)`), ['/check', '입력']);
    const height = await b.ev(`document.querySelector('.below').offsetHeight`);
    await b.ev(`${chip}.click()`);
    const row = await b.ev(`${pop}.firstElementChild.offsetHeight`);
    await b.ev(`${pop}.querySelector('summary').click(); arrive()`);
    await b.until(`${chip}?.textContent === '읽기 전 24'`, '한 항목에 여러 통');
    assert.equal(await b.ev(`document.querySelector('.below').offsetHeight`), height);
    assert.equal(await b.ev(`${pop}.querySelector('details[open] .body').innerText`), '첫 줄 1\n본문');
    assert.equal(await b.ev(`${pop}.querySelectorAll('.envelope').length`), 24);
    assert.ok(await b.ev(`${pop}.scrollHeight > ${pop}.clientHeight && ${pop}.scrollWidth === ${pop}.clientWidth && ${chip}.getBoundingClientRect().right <= innerWidth`));
    assert.equal(await b.ev(`${pop}.lastElementChild.offsetHeight`), row);
    await b.ev(`document.querySelector('.fam-chip').click()`);
    assert.equal(await b.ev(`!!${pop}.querySelector('.envelope')`), false);
    assert.deepEqual(await b.ev('calls'), []);
    await b.ev(`document.querySelector('.queue .bubble').click()`);
    await b.until(`document.querySelector('.composer textarea').value === '/check'`, '명령 회수');
    await b.ev(`document.querySelector('.queue .user:last-child .bubble').click()`);
    await b.until(`document.querySelector('.composer textarea').value === '입력\\n/check'`, '글 회수');
    assert.deepEqual(await b.ev('calls'), ['cmd', 'msg']);
    await b.ev(`${chip}.click(); ${pop}.scrollTop = 120; consume()`);
    await b.until(`${chip}?.textContent === '읽기 전 23'`, '첫 항목 소비');
    assert.equal(await b.ev(`${pop}.scrollTop`), 120);
    assert.equal(await b.ev(`${pop}.querySelector('.name').textContent`), 'worker-2');
    await b.ev('consume()');
    await b.until(`!${chip} && !${pop}`, '소비되면 닫힌다');
  } finally { await b.close(); }
});

// 카드의 알림 구독과 화면이 같은 이벤트를 받는다. 서비스만 대역으로 두고 벤더·core 없이 실시간과 새로고침을 비교한다.
async function openTestCard(t: TestContext) {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  t.after(b.close);
  const web = webFiles(loadWeb(), fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-actions-')), 'superlite');
  const view = fs.readFileSync(path.resolve(import.meta.dirname, '../../views/session.js'), 'utf8');
  const mount = async (history: unknown[] = [], queue: object[] = []) => {
    await b.ev(`(async () => {
      const { mount } = await import(URL.createObjectURL(new Blob([${JSON.stringify(view)}], { type: 'text/javascript' })));
      const id = 'demo', log = ${JSON.stringify(history)}, web = ${JSON.stringify(web)};
      const info = { id, title: 'demo', vendor: 'codex', cwd: '/demo', state: '${queue.length ? 'running' : 'idle'}', inspect: true };
      window.log = log; window.notices = []; window.calls = [];
      const notify = (text, opts) => notices.push([text, opts.id]);
      notify.clear = () => {};
      const noop = async () => {};
      let receive;
      window.setInspect = inspect => receive({ event: 'session.changed', params: { ...info, inspect } });
      window.queue = items => receive({ event: 'session.queue', params: { id, items } });
      window.emit = (...events) => {
        for (const ev of events) {
          const e = { seq: log.length + 1, at: Date.now(), ev };
          log.push(e);
          if (ev.kind === 'session.state') info.state = ev.state;
          if (window.disconnect) receive({ event: 'session.event', params: { id, ...e } });
        }
      };
      const services = {
        onMessage(_, fn) { receive = fn; },
        open: async () => ({ onClose(fn) { window.disconnect = () => { window.disconnect = null; fn(null); }; } }),
        async send(_, { id: key, method, params }) {
          calls.push([method, params]);
          if (method === 'session.answer') {
            window.reply = response => receive({ id: key, ...response });
            return;
          }
          const result = method === 'web.files' ? web
            : method === 'server.info' ? { session: id }
            : method === 'session.attach' ? { info, history: log.slice(params.since ?? 0), pending: [], queue: ${JSON.stringify(queue)} }
            : method === 'settings.get' ? { theme: 'system', context: {}, hideTools: true }
            : method === 'session.inspectTurn' ? { calls: [] }
            : method === 'serve.fork' ? { id: 'fork' } : null;
          receive(result ? { id: key, result } : { id: key, error: { message: method } });
        },
      };
      mount(document.body, { services, notify, state: { key: id, id }, main: { call: noop }, storage: { get: noop, set: noop },
        onMessage: noop, post: noop, setTitle: noop, setIcon: noop });
    })()`);
    await b.until(`document.querySelector('.hdr .title')?.textContent === 'demo' && document.querySelector('.pill.${queue.length ? 'running' : 'idle'}')`, '카드 연결');
  };
  return { b, mount };
}

test('카드: land 성공은 일반 안내로, 실패는 오류로 표시한다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const card = await openTestCard(t);
  if (!card) return;
  const { b, mount } = card;
  await mount();
  const messages = ['land 처리가 완료됐습니다. 이번 턴이 끝나면 세션이 종료됩니다.', 'land 실패'];
  await b.ev(`emit(...${JSON.stringify(messages.map(message => ({ kind: 'error', message })))})`);
  await b.until(`document.querySelector('.col .meta.err')?.textContent === 'land 실패'`, 'land 실패 표시');
  assert.deepEqual(await b.ev(`[...document.querySelectorAll('.col .notice, .col .meta.err')].map(n => [n.className, n.textContent])`),
    [['notice', messages[0]], ['meta err', messages[1]]]);
});

test('카드: allow-scripts 안에서 비동기 질문에 답한다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const card = await openTestCard(t);
  if (!card) return;
  const { b, mount } = card;
  await b.sandbox();
  assert.equal(await b.ev('location.href'), 'about:srcdoc');
  await mount();
  const questions = [{ title: '이름?', options: null }, { title: '범위?', options: ['여기', '전체'] }];
  const asked = (requestId: string) => ({ kind: 'question.asked', requestId, questions });
  await b.ev(`emit(...${JSON.stringify([asked('one'), asked('two'), { kind: 'turn.end', ok: true }])})`);
  await b.until(`document.querySelectorAll('.card.async').length === 2`, '비동기 질문 두 장');
  await b.ev(`
    const [first, second] = document.querySelectorAll('.card.async');
    const btn = first.querySelector('button'), input = first.querySelector('input[type=text]');
    first.querySelector('label').click();
    second.querySelectorAll('label')[1].click();
    input.addEventListener('keydown', e => { window.composing = e.isComposing; }, { once: true });
    input.focus();
  `);
  assert.equal(await b.ev('btn.disabled'), true, '직접 입력이 비었다');
  assert.equal(await b.ev('document.querySelectorAll(".card.async :checked").length'), 2, '카드별 라디오 그룹');
  await b.send('Input.insertText', { text: ' 바다, ' });
  await b.send('Input.imeSetComposition', { text: '산', selectionStart: 1, selectionEnd: 1 });
  for (const type of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 });
  assert.equal(await b.ev('window.composing && !btn.disabled'), true, '한글 조합 중 Enter');
  await b.send('Input.insertText', { text: '산 ' });
  assert.equal(await b.ev('btn.disabled'), false);
  assert.equal(await b.ev(`btn.click(); btn.click(); !first.querySelector('input:enabled, button:enabled')`), true, '전송 중 잠금');
  const sent = "calls.filter(([m]) => m === 'session.answer').map(([, p]) => p)";
  const params = { id: 'demo', requestId: 'one', answers: ['바다, 산', '여기'] };
  await b.until(`${sent}.length === 1`, '답변 요청');
  assert.deepEqual(await b.ev(sent), [params]);
  await b.ev(`reply({ error: { message: '전송 실패' } })`);
  await b.until(`!btn.disabled && first.querySelector('[role=alert]').textContent === '전송 실패'`, '오류 후 재시도');
  await b.ev('input.focus()');
  for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : undefined });
  await b.until(`${sent}.length === 2`, '입력칸의 Enter로 재시도');
  await b.ev(`reply({ result: { ok: true } }); emit({ kind: 'question.answered', ...${JSON.stringify(params)} })`);
  await b.until(`document.querySelector('.mark.ask .res')?.textContent === '답변함'`, '답변 완료');
  assert.deepEqual(await b.ev(sent), [params, params]);
  assert.equal(await b.ev('second.querySelector(":checked").value'), '전체');
});

test('카드 한 턴: 도구 사이 진행 글에는 버튼·완료 알림이 없고 마지막 답에만 한 번 붙는다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const card = await openTestCard(t);
  if (!card) return;
  const { b, mount } = card;
  await mount();
  const rows = `[...document.querySelectorAll('.assistant')].map(n => n.querySelectorAll('.acts').length)`;
  const start = { kind: 'turn.start', text: '확인' }, running = { kind: 'session.state', state: 'running' };
  const end = { kind: 'turn.end', ok: true, uuid: 'turn1' }, idle = { kind: 'session.state', state: 'idle' };
  const text = (text: string) => ({ kind: 'text.delta', text });
  const tool = (toolUseId: string, ok = true) => [
    { kind: 'tool.start', toolUseId, name: 'Bash', input: { command: 'check' } },
    { kind: 'tool.end', toolUseId, ok, summary: ok ? 'ok' : 'exit 1' },
  ];
  const emit = (...events: object[]) => b.ev(`emit(...${JSON.stringify(events)})`);
  await emit(start, running, text('진행 1'), ...tool('a'), ...tool('b', false), text('진행 2'), ...tool('c'), ...tool('d'), text('최종 '), text('**답**'));
  await b.until(`document.querySelector('.assistant.streaming strong')?.textContent === '답'`, '도구 실패 뒤 답변 중');
  assert.deepEqual(await b.ev(rows), [0, 0, 0]);
  assert.deepEqual(await b.ev(`notices`), [['Idle', 'idle'], ['Idle', 'idle'], ['Running', 'running']]);
  await emit(end, idle);
  await b.until(`!document.querySelector('.assistant.streaming')`, '답변 완료');
  assert.deepEqual(await b.ev(rows), [0, 0, 1]);
  assert.deepEqual(await b.ev(`notices.filter(([, id]) => id === 'done')`), [['Finished', 'done']]);
  const history = await b.ev('log');
  await b.send('Page.reload');
  await b.until(`!window.log && document.readyState === 'complete'`, '새로고침');
  await mount(history);
  assert.deepEqual(await b.ev(rows), [0, 0, 1]);
  assert.deepEqual(await b.ev(`notices`), [['Idle', 'idle']]);
  assert.deepEqual(await b.ev(`[...document.querySelectorAll('.col > .assistant, .col > .run')].map(n => n.matches('.run') ? n.querySelectorAll('.tool.err').length : n.innerText.trim())`), ['진행 1', 1, '진행 2', 0, '최종 답']);
  const click = (title: string) => b.ev(`document.querySelector('.assistant .acts [title="${title}"]').click()`);
  await b.ev(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: s => window.copied = s } })`);
  await click('복사');
  assert.equal(await b.ev('copied'), '최종 **답**');
  await click('원문 보기');
  assert.equal(await b.ev(`document.querySelector('.assistant:has(.acts) .rawtext').textContent`), '최종 **답**');
  await click('마크다운으로 보기');
  assert.deepEqual(await b.ev(rows), [0, 0, 1]);
  await click('채팅에 인용');
  assert.equal(await b.ev(`document.querySelector('.qbody').textContent`), '최종 **답**');
  await click('이 응답까지 복제');
  await click('이 턴의 API 호출 보기');
  await b.until(`calls.some(([m]) => m === 'session.inspectTurn')`, 'API 호출 보기');
  assert.deepEqual(await b.ev(`calls.filter(([m]) => ['serve.fork', 'session.inspectTurn'].includes(m))`), [
    ['serve.fork', { id: 'demo', seq: history.length - 1 }], ['session.inspectTurn', { id: 'demo', end: history.length - 1 }],
  ]);
  await b.ev(`document.querySelector('dialog.inspect').close()`);

  // 끊긴 동안 끝난 턴은 since 로 이어 그린다. 마지막 항목이 도구이면 진행 글 대신 별도 줄에 복제·inspect 만 둔다.
  await emit(start, running, text('작업 중'));
  await b.until(`document.querySelector('.assistant.streaming')?.textContent === '작업 중'`, '둘째 턴 진행');
  await b.ev('disconnect()');
  await emit(...tool('last'), end, idle);
  await b.until(`document.querySelector('.acts.solo')`, '재접속 후 도구로 끝난 턴');
  assert.deepEqual(await b.ev(rows), [0, 0, 1, 0]);
  assert.deepEqual(await b.ev(`notices.filter(([, id]) => id === 'done')`), []);
  assert.deepEqual(await b.ev(`[...document.querySelectorAll('.solo button')].map(n => n.title)`), ['이 응답까지 복제', '이 턴의 API 호출 보기']);
  await b.ev('setInspect(null)');
  await b.until(`!document.querySelector('.acf.inspectable')`, 'inspect 기록 없음');
  assert.deepEqual(await b.ev(`[...document.querySelectorAll('.solo button')].map(n => !!n.offsetWidth)`), [true, false]);

  const request = { kind: 'approval.requested', suggestions: [], toolUseId: null };
  const allowed = { kind: 'approval.resolved', decision: 'allow' };
  await emit(start, running, text('확인 중'),
    { ...request, requestId: 'q', name: 'AskUserQuestion', input: { questions: [{ question: '계속?', options: [{ label: '예' }] }] } },
    { ...allowed, requestId: 'q', answers: [['예']] },
    { ...request, requestId: 'p', name: 'Bash', input: { command: 'check' } }, { ...allowed, requestId: 'p' },
    text('중단 전'), { kind: 'turn.end', ok: false, interrupted: true }, idle,
    start, running, text('오류 전'), { kind: 'turn.end', ok: false, error: '실패' }, idle);
  await b.until(`document.querySelector('.errblock')`, '오류 표시');
  assert.deepEqual(await b.ev(rows), [0, 0, 1, 0, 0, 0, 0]);
  assert.match(await b.ev(`document.querySelector('.meta.err').textContent`), /중단됨/);
  assert.deepEqual(await b.ev(`notices.filter(([, id]) => id === 'done' || id.startsWith('ask:'))`),
    [['계속?', 'ask:q'], ['Permission: Bash', 'ask:p'], ['Error: 실패', 'done']]);

  const task = { kind: 'task', taskId: 'child', toolUseId: 'agent', description: '확인' };
  const sub = (ev: object) => ({ ...ev, parent: 'agent' });
  await emit(start, running, { kind: 'tool.start', toolUseId: 'agent', name: 'Agent', input: {} }, { ...task, phase: 'started' },
    sub(text('팀원 진행')), ...tool('child-tool').map(sub), sub(text('팀원 답')), { ...task, phase: 'ended', status: 'completed' },
    { kind: 'tool.end', toolUseId: 'agent', ok: true, summary: 'ok' }, text('메인 답'), end, idle);
  await b.until(`document.querySelectorAll('.col > .assistant .acts').length === 2`, '메인 답변 완료');
  assert.deepEqual(await b.ev(`[...document.querySelectorAll('.sub .assistant')].map(n => n.querySelectorAll('.acts').length)`), [0, 1]);
});

test('카드 알림: 이미 줄 선 메일이 있으면 마지막 성공만 알린다', { skip: !chrome && 'chrome 없음' }, async (t) => {
  const card = await openTestCard(t);
  if (!card) return;
  const { b, mount } = card;
  const mail = { kind: 'mail', id: 'm', text: '메일' };
  await mount([], [mail]); // 메일이 대기 중인 카드에 새로 붙었다
  const alerts = () => b.ev(`notices.filter(([, id]) => id === 'done' || id.startsWith('ask:')).map(([text]) => text)`);
  await b.ev(`
    window.mail = ${JSON.stringify(mail)};
    window.start = { kind: 'turn.start', text: '요청' };
    window.running = { kind: 'session.state', state: 'running' };
    window.done = { kind: 'turn.end', ok: true };
    window.idle = { kind: 'session.state', state: 'idle' };
    emit(done, idle);
  `);
  assert.deepEqual(await alerts(), [], 'attach.queue 의 메일');
  await b.ev(`
    window.readMail = { ...start, origin: 'mail', text: mail.text };
    emit(readMail); queue([]); emit(running);
    queue([mail]); emit(done, idle);
    emit(readMail); queue([]); emit(running, done, idle);
  `);
  assert.deepEqual(await alerts(), ['Finished'], 'session.queue 의 메일도 소진된 뒤 한 번');
  await b.ev(`
    notices.length = 0;
    emit(start, running); queue([mail]); emit(readMail); queue([]); emit(done, idle);
    emit(start, running); queue([{ ...mail, kind: 'command' }]); emit(done, idle);
    emit(start, running); queue([{ ...mail, kind: 'message' }]); emit(done, idle);
  `);
  assert.deepEqual(await alerts(), ['Finished', 'Finished', 'Finished'], '같은 턴에 읽은 메일·대기 명령·일반 메시지는 완료를 막지 않는다');
  await b.ev(`
    notices.length = 0;
    emit(start, running); queue([mail]);
    const req = { kind: 'approval.requested', suggestions: [] };
    emit({ ...req, name: 'AskUserQuestion', requestId: 'q', input: { questions: [{ question: '진행?' }] } },
      { ...req, name: 'Bash', requestId: 'p', input: { command: 'check' } },
      { kind: 'turn.end', ok: false, error: '실패' }, idle);
  `);
  assert.deepEqual(await alerts(), ['진행?', 'Permission: Bash', 'Error: 실패']);
});
