// 프로필 창 (ticket slcode-profile-builtin-revamp 할 것 3, 사용자 2026-12-09) — 시작 화면의 프로필 창은 세션 구성 창(web/preview.js)을 그대로 쓰고, 세션이 없어 도구·스킬 목록을 profile.catalog 로 받는다.
// 세션 구성 창의 세션 탭에서 이 세션만 바꾼 것을 지금 프로필에 덮어쓰거나 새 프로필로 만든다. 실제 claude CLI 를 가짜 Messages API 로 돌린다 (가짜 키, API 비용 없음). 화면은 headless Chrome 이 있을 때만.
// 도우미는 slashHighlight.test.ts 와 같은 꼴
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

/** Messages API 흉내 — 무엇을 받든 "hi". tool 을 주면 메인 에이전트의 첫 요청에만 그 도구 호출 */
async function fakeApi(tool?: { name: string; input: unknown }) {
  let n = 0, called = false;
  const sse = (text: string) => ([
    ['message_start', { type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ] as [string, unknown][]).map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const call = (t: { name: string; input: unknown }) => ([
    ['message_start', { type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${n}`, name: t.name, input: {} } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ] as [string, unknown][]).map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":5}'); return; }
      let main = false;
      try { main = (JSON.parse(Buffer.concat(chunks).toString('utf8')).tools?.length ?? 0) > 5; } catch { /* 본문 없음 */ }
      const use = tool && main && !called;
      if (use) called = true;
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(use ? call(tool) : sse('hi'));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { srv, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
}

/** headless Chrome 과 CDP 탭 하나 (webSwitch.test.ts 와 같은 꼴) */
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
    const key = async (k: string) => {
      const code = { Enter: 13, Escape: 27, ArrowUp: 38 }[k]!;
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
    };
    await send('Page.enable'); await send('Runtime.enable');
    return { send, ev, until, key, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/** HOME 을 격리한다 — 사용자 스킬 하나와 CLAUDE.md. 로그인 정보·벤더 env 는 뺀다 */
function isolate() {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('CLAUDE') || k.startsWith('ANTHROPIC')) delete process.env[k];
  const home = tmp('slcode-pw-home-');
  fs.mkdirSync(path.join(home, '.claude/skills/my-skill'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/skills/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: test\n---\n\n# My skill body\n');
  fs.writeFileSync(path.join(home, '.claude/CLAUDE.md'), '# my rules\n');
  process.env.HOME = home;
  return () => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); };
}
const config = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'agent-plugins', 'config.json'), 'utf8'));

test('profile.catalog: 로그인 없이 빈 폴더에서 claude 를 한 번 돌려 도구·스킬·출처를 받고(프로젝트 것은 없다), 이름만 캐시한다(프롬프트 원문은 남기지 않는다)', { timeout: 120000 }, async () => {
  const restore = isolate();
  try {
    const { profileMethod } = await import('../src/profileMethods.ts');
    const dir = tmp('slcode-pw-');
    const fresh = await profileMethod(dir, 'profile.catalog', {}) as any;
    assert.ok(fresh.ready.tools.includes('Bash') && fresh.ready.tools.includes('WebSearch'));
    assert.deepEqual(fresh.skills.find((k: any) => k.name === 'my-skill'), { name: 'my-skill', source: 'user', plugin: null, path: path.join(process.env.HOME!, '.claude/skills/my-skill/SKILL.md') });
    assert.ok(fresh.memory.some((m: any) => m.path.endsWith('.claude/CLAUDE.md') && m.source === 'user'));
    assert.ok(!fresh.memory.some((m: any) => m.source === 'project' || m.source === 'local') && !fresh.skills.some((k: any) => k.source === 'project'), '프로젝트 것은 없다');
    assert.ok(fresh.prompt.blocks.some((b: any) => b.source === 'slcode') && fresh.prompt.blocks.some((b: any) => b.source === 'vendor'), '프롬프트 조각에 출처');
    const file = fs.readFileSync(path.join(dir, 'list-cache.json'), 'utf8'); // 목록 캐시 — 세션 구성 창과 같은 파일 (listCache, 사용자 2026-12-10)
    assert.ok(file.includes('my-skill') && !file.includes('# slcode display') && !file.includes('my rules'), '캐시는 이름·출처만');
    const t0 = Date.now(), cached = await profileMethod(dir, 'profile.catalog', {}) as any;
    assert.equal(cached.prompt, null, '캐시에는 프롬프트 글이 없다');
    assert.deepEqual(cached.ready, fresh.ready);
    assert.ok(Date.now() - t0 < 1000, '캐시는 claude 를 돌리지 않는다');
    // 키에 든 입력이 바뀌면(사용자 스킬 폴더에 새 스킬) 캐시가 맞지 않아 다시 받는다
    fs.mkdirSync(path.join(process.env.HOME!, '.claude/skills/new-skill'), { recursive: true });
    fs.writeFileSync(path.join(process.env.HOME!, '.claude/skills/new-skill/SKILL.md'), '---\ndescription: new\n---\nNew');
    const again = await profileMethod(dir, 'profile.catalog', {}) as any;
    assert.ok(again.prompt && again.ready.skills.includes('new-skill'), '키가 바뀌면 claude 를 다시 돌린다');
  } finally { restore(); }
});

test('웹 시작 화면의 프로필 창: 세션 구성 창과 같은 탭(첫 탭은 일반)·같은 줄로 프로필을 고치고 바로 저장한다. 기본 제공 프로필도 고치고 되돌린다', { skip: !chrome && 'chrome 없음', timeout: 180000 }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  const restore = isolate();
  const dir = tmp('slcode-pw-'), work = fs.realpathSync(tmp('slcode-pw-work-'));
  const { profileMethod } = await import('../src/profileMethods.ts');
  await profileMethod(dir, 'profile.add', { name: 'w', from: 'default' });
  const { startServer } = await import('../src/startPage.ts');
  const pick = startServer(dir, work);
  await new Promise<void>((r) => pick.server.listen(0, '127.0.0.1', () => r()));
  try {
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: `http://127.0.0.1:${(pick.server.address() as { port: number }).port}/` });
    await b.until(`[...document.querySelectorAll('button')].some((x) => x.textContent.trim() === '프로필')`, '시작 화면');
    await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '프로필').click()`);
    await b.until(`document.querySelector('.prpage .pvd .tabs button')`, '프로필 창');
    const tabs = `[...document.querySelectorAll('.pvd .tabs button')].map((x) => x.firstChild.textContent)`;
    assert.deepEqual(await b.ev(tabs), ['일반', '프롬프트', '도구', '스킬', '플러그인', '고급 설정'], 'AGENTS.md 탭은 없다(실릴 파일은 폴더마다 다르다)');
    assert.equal(await b.ev(`document.querySelector('.prpage .pvd > header .pvlead h2').textContent`), 'w', '사용자 프로필을 먼저 고른다 — 이름은 탭 앞에 (사용자 2026-12-12)');
    // 일반 탭 — 요약과 프롬프트·하위 세션. 기본값과 다르게 정한 항목 목록은 없다 (사용자 2026-12-12)
    assert.equal(await b.ev(`!!document.querySelector('.pvd .uown')`), false);
    assert.equal(await b.ev(`[...document.querySelectorAll('.pvd .prpart h3')].map((x) => x.textContent).join(',')`), 'system prompt,하위 세션');
    // 하위 세션 (ticket profile-child-default) — 드롭다운으로 조건별 규칙을 고르면 규칙 칸이 열리고, 규칙을 더하면 바로 저장한다
    const childSel = `document.querySelector('.pvd .cpane select[aria-label="프로필 정책"]')`;
    assert.equal(await b.ev(`${childSel}.value`), 'leader');
    await b.ev(`(() => { const s = ${childSel}; s.value = 'rules'; s.dispatchEvent(new Event('change')); })()`);
    // 조건별 규칙은 일반 탭에 요약과 '편집' 만 — 누르면 프로필 창 오른쪽이 규칙 편집 화면이 되고, Esc 로 돌아온다 (사용자 2026-12-12)
    const editBtn = `[...document.querySelectorAll('.pvd .cpane button.btn')].find((x) => x.textContent === '편집')`;
    await b.until(`${editBtn} && !document.querySelector('.pvd .cpane .crule')`, '조건별 규칙 요약');
    await b.ev(`${editBtn}.click()`);
    await b.until(`document.querySelector('.crpane .crule.fb') && !document.querySelector('.crpane .add').disabled`, '규칙 편집 화면');
    assert.equal(await b.ev(`document.querySelector('.prpage .phd .dim').textContent`), '하위 세션 · 조건별 규칙');
    await b.ev(`document.querySelector('.crpane .add').click()`);
    await b.until(`document.querySelectorAll('.crpane .crule:not(.chd):not(.fb)').length === 1`, '규칙 추가');
    assert.deepEqual(config(dir).profiles.w.child, { mode: 'rules', rules: [{}] });
    await b.ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await b.until(`!document.querySelector('.crpane') && ${editBtn}`, '일반 탭으로');
    await b.until(`document.querySelector('.pvsave').textContent === ''`, '저장 알림이 사라짐');
    // 관리 메뉴 — 탭 줄 끝(전체 보기 오른쪽) ⋮ 에 이름 바꾸기·복제·지우기, 고르면 그 창이 열린다
    await b.ev(`document.querySelector('.prpage .pvd > header .pvsave button.more').click()`);
    assert.deepEqual(await b.ev(`[...document.querySelectorAll('.prmenu button')].map((x) => x.textContent)`), ['이름 바꾸기', '복제', '지우기']);
    await b.ev(`document.querySelector('.prmenu button').click()`);
    assert.equal(await b.ev(`document.querySelector('dialog[open] h4').textContent`), 'w 이름 바꾸기');
    await b.ev(`document.querySelector('dialog[open]').close()`);
    assert.equal(await b.ev(`document.querySelector('.pvsave').textContent`), '', '프로필 창 머리에 저장 안내 글이 없다');
    // 전체 보기 — 오른쪽 칸이 창을 덮고, Esc 로 돌아온다
    await b.ev(`document.querySelector('.prpage .pvd > header button.full').click()`);
    assert.deepEqual(await b.ev(`(() => { const r = document.querySelector('.pright').getBoundingClientRect(); return [r.left, r.top, r.width === innerWidth, r.height === innerHeight]; })()`), [0, 0, true, true]);
    await b.ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await b.ev(`document.querySelector('.pright').classList.contains('full')`), false);
    assert.equal(await b.ev(`document.querySelector('.pvlead button.back')`), null, '‹ 는 전체 보기에만 — 평소에는 시작 화면 머리줄의 ‹');
    // 전체 보기에서 이름 왼쪽의 ‹ 로도 돌아온다 (사용자 2026-12-10)
    await b.ev(`document.querySelector('.prpage .pvd > header button.full').click()`);
    await b.ev(`document.querySelector('.pvlead button.back').click()`);
    assert.equal(await b.ev(`document.querySelector('.pright').classList.contains('full')`), false);
    // 고급 설정 — 첫 무리가 Claude 설정 읽기(사용자·프로젝트 설정과 그 CLAUDE.md)
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('고급')).click()`);
    await b.until(`document.querySelector('.uplist, .ufh')`, '고급 설정');
    await b.ev(`document.querySelector('.uplist[data-page="claude"]')?.click()`); // 첫 쪽이면 Claude 쪽으로
    assert.equal(await b.ev(`document.querySelector('.ufh .nm').textContent`), 'Claude 설정 읽기');
    await b.ev(`document.querySelector('.ufh').click()`);
    for (const k of ['claude.user', 'claude.userMd', 'claude.project']) assert.ok(await b.ev(`!!document.querySelector('[data-u="${k}"] input.sw')`), k);
    // 지침 파일 삽입은 스위치 대신 값 넷을 고르는 칸 (ticket profile-default-trim)
    assert.equal(await b.ev(`document.querySelectorAll('[data-u="claude.contextFiles"] select.usel option:not([disabled])').length`), 4);
    // 도구 탭 — profile.catalog 의 목록, 줄을 골라 오른쪽 스위치로 끄면 바로 저장
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('도구')).click()`);
    await b.until(`document.querySelector('.pvl .it[data-k="t:Bash"]')`, '도구 목록');
    assert.deepEqual(await b.ev(`(() => { const r = document.querySelector('.pvl .it[data-k="t:Bash"]'); return [!!r.querySelector('.rsw input.sw'), !!r.querySelector('.tag')]; })()`), [true, false], '도구 줄 끝은 출처 대신 스위치');
    await b.ev(`document.querySelector('.pvl .it[data-k="t:Bash"]').click()`);
    await b.until(`document.querySelector('.pvb .lbend input.sw')`, '스위치');
    await b.ev(`document.querySelector('.pvb .lbend input.sw').click()`);
    await b.until(`document.querySelector('.pvl .it[data-k="t:Bash"]').classList.contains('off') && document.querySelector('.pvsave').textContent === '저장했습니다'`, '저장');
    assert.equal(config(dir).profiles.w.units['claude.tool:Bash'], false);
    // 정한 값 지우기 — 기본값(켬)을 따른다
    await b.ev(`document.querySelector('.pvb .lbend .pback').click()`);
    await b.until(`!document.querySelector('.pvl .it[data-k="t:Bash"]').classList.contains('off')`, '되돌림');
    assert.equal('claude.tool:Bash' in config(dir).profiles.w.units, false);
    // 끄고 다시 켜면(기본값과 같다) 정한 값이 남지 않고 되돌리기 단추도 없다
    const swReady = `document.querySelector('.pvb .lbend input.sw') && !document.querySelector('.pvb .lbend input.sw').disabled`;
    await b.until(swReady, '스위치 풀림');
    await b.ev(`document.querySelector('.pvb .lbend input.sw').click()`);
    await b.until(`document.querySelector('.pvl .it[data-k="t:Bash"]').classList.contains('off') && document.querySelector('.pvb .lbend .pback')`, '끔');
    await b.until(swReady, '스위치 풀림');
    await b.ev(`document.querySelector('.pvb .lbend input.sw').click()`);
    await b.until(`!document.querySelector('.pvl .it[data-k="t:Bash"]').classList.contains('off') && !document.querySelector('.pvb .lbend .pback')`, '다시 켬');
    assert.equal('claude.tool:Bash' in config(dir).profiles.w.units, false);
    // 스킬 탭 — 출처와 함께
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('스킬')).click()`);
    await b.until(`document.querySelector('.pvl .it[data-k="smy-skill"] .tag')?.textContent === '사용자'`, '스킬 출처');
    // 기본 제공 프로필도 고친다 — 고친 값만 profiles.default 에 남고, 줄의 되돌리기와 ⋮ 메뉴의 되돌리기로 기본 제공 값에 돌아간다 (ticket builtin-profile-edit)
    await b.ev(`[...document.querySelectorAll('.prpage .pitem')].find((x) => x.querySelector('.nm').textContent === 'default').click()`);
    await b.until(`document.querySelector('.prpage .pvd > header .pvlead h2').textContent === 'default'`, 'default');
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('일반')).click()`);
    assert.equal(await b.ev(`document.querySelector('.pvd select[aria-label="쓸 프롬프트"] option:checked').textContent`), 'slcode 기본');
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('고급')).click()`);
    await b.ev(`document.querySelector('.uplist[data-page="claude"]')?.click()`); // 첫 쪽이면 Claude 쪽으로
    await b.ev(`(() => { const f = document.querySelector('.ufh'); if (f.getAttribute('aria-expanded') !== 'true') f.click(); })()`); // 펼친 무리는 프로필을 바꿔도 남는다
    const userSw = `document.querySelector('.pvd .urow input.sw[aria-label="사용자 설정 켜기"]')`;
    assert.equal(await b.ev(`${userSw}.disabled || ${userSw}.checked`), false, '잠기지 않고, 기본 제공 값은 꺼짐');
    await b.ev(`document.querySelector('.prpage .pvd > header .pvsave button.more').click()`);
    assert.deepEqual(await b.ev(`[...document.querySelectorAll('.prmenu button')].map((x) => [x.textContent, x.disabled])`), [['복제', false], ['기본 제공 값으로 되돌리기', true]], '고친 것이 없으면 되돌리기는 잠긴다');
    await b.ev(`document.querySelector('.prmenu').hidePopover()`);
    await b.ev(`${userSw}.click()`);
    await b.until(`[...document.querySelectorAll('.pvd .urow .pback')].some((x) => x.title === '기본 제공 값(끔)으로 되돌리기')`, '고침');
    await b.until(`[...document.querySelectorAll('.prpage .pitem')].some((x) => x.textContent.includes('기본 제공 · 1개 고침'))`, '목록의 고침 수');
    assert.deepEqual(config(dir).profiles.default, { units: { 'claude.user': true } }, '고친 값만 남는다');
    await b.ev(`[...document.querySelectorAll('.pvd .urow .pback')].find((x) => x.title.startsWith('기본 제공')).click()`);
    await b.until(`!document.querySelector('.pvd .urow .pback') && !${userSw}.checked`, '줄 되돌리기');
    assert.equal(config(dir).profiles.default, undefined, '다 되돌리면 항목째 지운다');
    await b.until(`!${userSw}.disabled`, '스위치 풀림');
    await b.ev(`${userSw}.click()`);
    await b.until(`!!document.querySelector('.pvd .urow .pback')`, '다시 고침');
    await b.ev(`document.querySelector('.prpage .pvd > header .pvsave button.more').click()`);
    await b.ev(`[...document.querySelectorAll('.prmenu button')].find((x) => x.textContent === '기본 제공 값으로 되돌리기').click()`);
    assert.equal(await b.ev(`document.querySelector('.prpage dialog[open] h4').textContent`), 'default 프로필을 기본 제공 값으로 되돌릴까요?');
    await b.ev(`[...document.querySelectorAll('.prpage dialog[open] button')].find((x) => x.textContent === '되돌리기').click()`);
    await b.until(`!document.querySelector('.pvd .urow .pback') && !${userSw}.checked`, '전체 되돌리기');
    assert.equal(config(dir).profiles.default, undefined);
  } finally { pick.server.closeAllConnections(); pick.server.close(); await b.close(); restore(); }
});

test('세션 구성 창의 세션 탭: 이 세션만 바꾼 것을 현재 프로필에 덮어쓰고(세션만 바꾼 값은 지운다), 새 프로필로도 만든다. 세션의 프로필은 그대로', { skip: !chrome && 'chrome 없음', timeout: 180000 }, async (t) => {
  const b = await openChrome(chrome!).catch((e: Error) => e);
  if (b instanceof Error) { t.skip(b.message); return; }
  const api = await fakeApi();
  const restore = isolate();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'sk-ant-api03-FAKEKEYFAKEKEY', ANTHROPIC_BASE_URL: api.url, SLCODE_GRACE_SECS: '1' });
  const dir = tmp('slcode-pw-');
  const { profileMethod } = await import('../src/profileMethods.ts');
  await profileMethod(dir, 'profile.add', { name: 'w', from: 'default' });
  const { serveSession } = await import('../src/serve.ts');
  const h = await serveSession({ dir, cwd: tmp('slcode-pw-work-'), web: true, permissionMode: 'default', profile: 'w' });
  try {
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 800, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: h.url });
    await b.until(`document.querySelector('.side .open-pv')`, '화면');
    await b.ev(`document.querySelector('.side .open-pv').click()`);
    await b.until(`document.querySelector('.pvd .pvprof')`, '프로필에 저장 줄');
    const btns = `[...document.querySelectorAll('.pvd .pvprof button')].map((x) => [x.textContent, x.disabled])`;
    assert.deepEqual(await b.ev(btns), [['현재 프로필(w)에 덮어쓰기', true], ['새 프로필로 저장', false]], '바꾼 것이 없으면 덮어쓸 것이 없다');
    // 고급 설정에서 훅을 끈다(저장 전) → 세션 탭에서 덮어쓰기
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('고급')).click()`);
    await b.until(`document.querySelector('.uplist, .ufh')`, '고급 설정');
    await b.ev(`document.querySelector('.uplist[data-page="claude"]')?.click()`); // 첫 쪽이면 Claude 쪽으로
    await b.ev(`[...document.querySelectorAll('.ufh')].find((x) => x.textContent.includes('도구')).click()`);
    await b.until(`document.querySelector('[data-u="claude.hooks"] input.sw:not([disabled])')`, '훅 스위치');
    await b.ev(`document.querySelector('[data-u="claude.hooks"] input.sw').click()`);
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('세션')).click()`);
    assert.deepEqual(await b.ev(btns), [['현재 프로필(w)에 덮어쓰기', false], ['새 프로필로 저장', false]]);
    await b.ev(`document.querySelector('.pvd .pvprof button').click()`);
    await b.until(`document.querySelector('.pvd .pvprof .dim')?.textContent.startsWith('프로필 w 에 1개를 저장했습니다')`, '덮어쓰기');
    assert.equal(config(dir).profiles.w.units['claude.hooks'], false);
    assert.equal(await b.ev(`!!document.querySelector('.pvd .uown')`), false, '세션만 바꾼 것이 남지 않는다');
    // 새 프로필 — 이름을 묻고, 지금 프로필 위에 저장 전 값을 얹는다
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('고급')).click()`);
    await b.until(`document.querySelector('.uplist, .ufh')`, '고급 설정');
    await b.ev(`document.querySelector('.uplist[data-page="claude"]')?.click()`); // 첫 쪽이면 Claude 쪽으로
    await b.ev(`[...document.querySelectorAll('.ufh')].find((x) => x.textContent.includes('컨텍스트')).click()`);
    await b.until(`document.querySelector('[data-u="claude.git"] input.sw:not([disabled])')`, 'git 스위치');
    await b.ev(`document.querySelector('[data-u="claude.git"] input.sw').click()`);
    await b.ev(`[...document.querySelectorAll('.pvd .tabs button')].find((x) => x.textContent.startsWith('세션')).click()`);
    await b.ev(`[...document.querySelectorAll('.pvd .pvprof button')][1].click()`);
    await b.ev(`(() => { const i = document.querySelector('.pvd .pvname'); i.value = 'w2'; [...document.querySelectorAll('.pvd dialog.confirm[open] button')].find((x) => x.textContent === '만들기').click(); })()`);
    await b.until(`document.querySelector('.pvd .pvprof .dim')?.textContent.startsWith('프로필 w2 을 만들었습니다')`, '새 프로필');
    const c = config(dir).profiles;
    assert.equal(c.w2.units['claude.git'], false); assert.equal(c.w2.units['claude.hooks'], false, 'w 를 바탕으로');
    assert.equal('claude.git' in c.w.units, false, 'w 는 그대로');
    assert.equal(await b.ev(`document.querySelector('.ppick .seg[aria-pressed=true]').textContent`), 'w', '세션은 w 그대로');
  } finally { await h.close('test'); api.srv.close(); await b.close(); restore(); }
});
