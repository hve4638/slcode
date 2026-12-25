// 에이전트 프런트 — 한 프런트 두 모드. 이 파일은 core 프로토콜(protocol.ts)만 알고 superlite 유무를 모른다.
// 웹 모드(index.html, WsTransport)와 superlite 카드 모드(후속 agent-plugin-card)가 같은 mountAgentFront 를 쓴다.
// 화면 하나 = 세션 하나 (사용자 결정 2026-09-25/26): 세션 id 는 opts.sessionId(웹 주소 /s/<id>), 없으면 서버에 server.info 로 묻는다. 서버 하나는 메인 세션과 그 자손을 다룬다 (ticket slcode-web-session-url).
// 세션 목록·새 세션은 이 화면에 없다 — 새 세션은 새 `slcode` 명령(또는 superlite 의 새 카드).
// transport = { request(method, params), onEvent(fn), onStatus(fn) } (rpc.js 표면).
import { fileLink, linkTarget, renderInline, renderMarkdown } from './markdown.js';
import { extractLinks, linkLabel } from './links.js';
import { setVisualRequest, splitVisuals, visualCard } from './visual.js';
import { skillBodyHtml, skillLang, skillLangMenu, skillLangOf, skillLangTabs } from './skilldoc.js';
import { DEFAULTS, applySettings, closeOnBackdrop, ctxLevel, glyph, h, settingsDialog } from './settings.js';
import { windowEditor, windowLabel, windowScale } from './contextWindow.js';
import { inspectDialog } from './inspect.js';
import { rawView } from './raw.js';
import { activityPanel } from './activity.js';
import { openTerm, termEvent, termsGone } from './term.js';
import { previewDialog, contextFolders, contextKey, contextName, contextSource } from './preview.js';
import { bgTerm } from './bgterm.js';
import { escGate, inputHistory } from './inputkeys.js';
import { rewindPicker } from './rewind.js';
import { translateButton } from './translate.js';
import { providersPanel } from './providers.js';
import { failLabel, toolArg, toolIcon, toolLabel, toolName, toolView } from './tools.js';

// 플러그인에 묻는 요청 번호 — 문서에 하나. 카드 안 사이드챗 칸은 두 화면이 같은 창의 message 로 답을 받는다 (ticket card-side-pane)
let hostSeq = 0;

// core.ts의 session.notice도 error 이벤트로 온다. land 성공 안내만 일반 안내로 표시한다.
const LAND_NOTICE = 'land 처리가 완료됐습니다. 이번 턴이 끝나면 세션이 종료됩니다.';

export const STATE_LABEL = { starting: '시작 중', idle: '대기', running: '실행 중', requires_action: '응답 필요', exited: '종료', disconnected: '연결 끊김' };
const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function mountAgentFront(root, transport, opts = {}) {
  root.innerHTML = '';
  setVisualRequest((m, p) => transport.request(m, p)); // 그림 라이브러리 받기 (web.vendor) — serve 가 답하니 어느 화면의 연결이든 같다
  const el = h('div', { class: 'acf' });
  // 웹은 한 문서에 세션 화면을 여러 개 두고 안 보는 화면을 inert 로 숨긴다 (index.html, ticket slcode-web-session-url). document 에 건 처리는 숨은 화면이면 넘긴다
  const behind = () => !!root.closest('[inert]');
  // 문서에 건 키(Esc 중단, 아무 데서나 친 글자)를 이 화면이 받는가 — 웹의 side chat 은 두 화면이 함께 보여 마지막으로 누른 쪽만 받는다 (opts.ownsKeys, ticket slcode-dual-chat)
  const ownsKeys = () => !behind() && (!opts.ownsKeys || opts.ownsKeys());
  // 헤더 왼쪽은 세션 이름 — 없으면 SLCode, 더블클릭·옆 연필로 고친다(session.rename). superlite 카드 제목도 이 이름을 따른다.
  // id 는 오른쪽 '세션' 칸(올리면 복사 버튼, 사용자 2026-10-09), 경로는 작성창 위 폴더의 복사 버튼 (사용자 2026-10-07, 자리는 2026-10-13)
  const DEFAULT_NAME = 'SLCode';
  const title = h('span', { class: 'title' }, DEFAULT_NAME);
  const setTitle = (t) => { title.textContent = t || DEFAULT_NAME; };
  const nameRow = h('div', { class: 'name-row' }, title); // 연필 버튼은 iconBtn 정의 뒤에 붙인다
  const mark = h('span', { class: 'vmark', hidden: '' }); // 세션 이름 앞 하네스 아이콘 — paintMark
  const pill = h('span', { class: 'pill starting' }, STATE_LABEL.starting);
  // 화면 상태(요약 패널 켬·inspect 남은 공간)의 저장소 — 웹은 브라우저 localStorage. 카드는 opts.store: sandbox 화면엔 저장소가 없어
  // 플러그인이 superlite 저장소(세션 머신)에 대신 둔다 (card.html, ticket slcode-card-svc-token-dead·slcode-plugin-v2)
  // sandbox 안(출처 없음)에서 opts.store 없이 뜨면 localStorage 가 SecurityError — 기억하지 않고 기본값으로
  const store = opts.store ?? { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  // 요약 패널 (ticket slcode-side-panel-polish, 사용자 2026-12-20 시안 A) — 헤더 오른쪽 끝 단추로 여는 떠 있는 패널. 전엔 오른쪽 칸이었다.
  // 대화 열 오른쪽 빈자리에 패널이 들어가면(wideSide) 단추는 켜고 끄는 토글이고 켠 상태를 기억한다 — 바깥을 눌러도 닫히지 않는다 (사용자 2026-12-21).
  // 자리가 모자라면 대화 위에 겹치는 패널이라 바깥을 누르면 닫히고 기억하지 않는다. 기억해 둔 패널은 자리가 다시 나면 돌아온다.
  // 할 일(승인 대기·MCP 실패 등)이 있으면 닫혀 있어도 단추에 점이 뜬다 (renderSide)
  const SIDE_KEY = 'slcode.side';
  let sidePinned = store.get(SIDE_KEY) === 'open', sidePeek = false; // sidePinned: 넓을 때 켜 둔 것(기억), sidePeek: 좁을 때 잠깐 연 것
  const sideBtn = h('button', { class: 'ico side-tg', title: '요약', 'aria-label': '요약', 'aria-expanded': 'false', onclick: () => {
    const open = el.classList.contains('side-open');
    if (wideSide()) { sidePinned = !open; sidePeek = false; store.set(SIDE_KEY, sidePinned ? 'open' : 'closed'); } else sidePeek = !open;
    paintPanel();
  } });
  // 설정 — 헤더 오른쪽, 사이드바 버튼 왼쪽 (ticket slcode-web-settings). 같은 입구(브라우저·superlite 탭)의 다른 화면에서 바꿔도 settings.changed 로 온다
  // 바꾼 화면은 응답으로 바로 그린다 — 다른 화면은 settings.changed 로 (serve 의 파일 감시가 늦거나 못 걸려도 여기는 바로)
  // 세션 종료 (사용자 2026-10-11) — 카드는 두고 세션만 끈다(카드를 제거하면 세션도 끝난다). 꺼진 세션은 resume 으로 다시 띄운다.
  // 자리는 설정 창 맨 아래 줄의 빨간 '종료', 누르면 확인 창을 한 번 더 (사용자 2026-10-16 — 전엔 헤더 사이드바 버튼 옆)
  const endSession = () => { if (current) rpc('session.close', { id: current }).catch((e) => push(h('div', { class: 'meta err' }, e.message))); };
  const settingsUi = settingsDialog(h, (patch) => rpc('settings.set', { settings: patch }).then(setSettings), endSession, (m, p) => rpc(m, p), opts.translator, () => void restart());
  const gearBtn = h('button', { class: 'ico gear', title: '설정', 'aria-label': '설정', onclick: () => settingsUi.open() });
  // 업데이트 — 헤더 오른쪽, 설정 버튼 왼쪽 (ticket slcode-core-serve-split 2단계, 사용자 2026-10-19). 누를 때만 새 버전을 확인한다(폴링 없음).
  // 새 버전이 있으면 재시작 단추가 된다 — 누르면 serve 를 바꾼다. 웹은 serve 가 확인하고 같은 주소로 다시 붙은 뒤 새로고침된다(아래 onStatus 의 serve.info),
  // 카드는 플러그인이 확인하고 새 카드로 옮긴다 (serve 의 stdio 로 보내면 그 카드를 띄운 모든 브라우저의 플러그인이 받는다)
  const page = document.documentElement.dataset; // serve 가 넣는다: version·build·kind
  const viaHost = page.kind === 'superlite';
  const hostWait = new Map();
  // 카드 화면이 플러그인에 보내는 길. 1단 카드는 같은 문서의 플러그인 함수(opts.host)이고 답은 같은 창의 message 로 온다. 옛 플러그인의 iframe 카드는 parent 와 주고받는다 (ticket slcode-card-iframe-flatten)
  const hostPost = opts.host ?? ((m) => window.parent.postMessage(m, '*'));
  const hostSource = opts.host ? window : window.parent;
  window.addEventListener('message', (e) => { const w = e.source === hostSource && hostWait.get(e.data?.re); if (w) { hostWait.delete(e.data.re); w(e.data); } });
  const askHost = (type, ms, extra = {}) => new Promise((resolve, reject) => {
    const id = ++hostSeq;
    const t = setTimeout(() => { hostWait.delete(id); reject(new Error('플러그인이 답하지 않습니다')); }, ms);
    hostWait.set(id, (d) => { clearTimeout(t); d.error ? reject(new Error(d.error)) : resolve(d.result); });
    hostPost({ ...extra, type, id, version: page.version, build: page.build });
  });
  let update = null; // 찾은 새 버전 — 있으면 버튼이 강조색에 점 (재시작 필요)
  // 아이콘 단추 (ticket update-button-icon, 사용자 2026-12-20 — 시안 B, 새 버전은 강조색 + 점). 설정 톱니와 같은 크기·선 굵기이고, 글자가 없는 만큼 상태는 title·aria-label 로 알린다.
  // 원 + 위 화살표(Lucide circle-arrow-up). 확인·재시작 중에는 원이 3/4 호로 돌고, 최신은 체크(circle-check)·실패는 느낌표(circle-alert)를 2.5초 보인다. 고지는 아래 ICONS 위
  const UPD_IN = { up: '<path d="m16 12-4-4-4 4"/><path d="M12 16V8"/>', latest: '<path d="m16 9-5.5 5.5L8 12"/>', failed: '<path d="M12 8v4"/><path d="M12 16h.01"/>' };
  const updBtn = h('button', { class: 'ico upd', onclick: () => void (update ? restart() : checkUpdate()) });
  const paintUpd = (state = update ? 'hot' : 'idle', title) => {
    title ??= { idle: '새 버전 확인', hot: `slcode ${page.version ?? '?'} → ${update?.version}, 눌러서 재시작`, checking: '새 버전 확인 중…', restarting: '재시작 중…', latest: '최신 버전입니다' }[state];
    updBtn.className = `ico upd ${state}`; updBtn.title = title; updBtn.setAttribute('aria-label', title);
    updBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="ring" cx="12" cy="12" r="10"/>${UPD_IN[state] ?? UPD_IN.up}${state === 'hot' ? '<circle class="dot" cx="20" cy="4" r="3.6"/>' : ''}</svg>`;
  };
  const flashUpd = (state, title) => { paintUpd(state, title); setTimeout(() => { if (!updBtn.disabled) paintUpd(); }, 2500); };
  async function checkUpdate() {
    updBtn.disabled = true; paintUpd('checking');
    let r;
    try { r = viaHost ? await askHost('slcode.update', 120000) : await rpc('update.run'); } catch (e) { r = { status: 'failed', reason: e.message }; }
    updBtn.disabled = false;
    if (r.status === 'restart-required') { update = r; paintUpd(); }
    else if (r.status === 'latest') flashUpd('latest');
    else flashUpd('failed', `확인 실패: ${r.reason}`);
  }
  async function restart() {
    updBtn.disabled = true; paintUpd('restarting');
    try { await (viaHost ? askHost('slcode.restart', 15000) : rpc('serve.restart')); }
    catch (e) { updBtn.disabled = false; flashUpd('failed', `재시작 실패: ${e.message}`); return; }
    if (viaHost) { updBtn.disabled = false; paintUpd(); } // 새 카드가 열렸다 — 옮겨지면 이 화면은 플러그인이 덮는다
    // 새 serve 가 이미 새 연결을 받는다 — 같은 판이면 다시 붙어도 build 가 같아 새로고침하지 않으므로 여기서 (설정의 다시 실행, ticket slcode-settings-restart)
    else (opts.reload ?? (() => location.reload()))();
  }
  paintUpd();
  let settings = DEFAULTS;
  const setSettings = (s) => { const was = !!settings.hideTools; settings = s; applySettings(s); settingsUi.update(s); renderStat(); paintInsp(); if (!!s.hideTools !== was) regroup(); };
  const feed = h('div', { class: 'feed' });
  const liveCol = h('div', { class: 'col' });
  let col = liveCol; // 옛 턴을 그릴 땐 임시 div 로 바꿨다가 앞에 붙인다
  const older = h('div', { class: 'col older' }), sentinel = h('div');
  const hero = h('div', { class: 'hero', hidden: '' }); // 첫 메시지 전 시작 프로필 고르기 (paintHero)
  feed.append(sentinel, older, hero, liveCol);
  const input = h('textarea', { rows: 1 });
  // 슬래시 명령 강조 층 (ticket slcode-slash-command-highlight) — textarea 위에 같은 글을 같은 자리에 투명하게 그리고 명령 낱말만 칠한다.
  // 글·IME 조합·선택은 textarea 가 그대로 그린다. 크기는 textarea 를 덮어 따라가고, 스크롤만 맞춘다
  // 층은 넘치면 스크롤 상자라 Chrome 이 Tab 자리로 친다 — 보이지 않는 곳으로 포커스가 가지 않게 뺀다 (ticket slcode-input-wheel-tab)
  const inputHl = h('div', { class: 'input-hl', 'aria-hidden': 'true', tabindex: '-1' });
  input.addEventListener('scroll', () => { inputHl.scrollTop = input.scrollTop; });
  const sendBtn = h('button', { class: 'send primary', title: '전송', disabled: '', onclick: () => send() });
  const stopBtn = h('button', { class: 'stop primary', title: '중단', onclick: () => current && rpc('session.interrupt', { id: current }) });
  stopBtn.style.display = 'none';
  let busyNow = false; // running·requires_action — 보내기 자리에 중단 (canSend 가 바꾼다)
  // 첨부: 붙여넣기·끌어놓기·+ 버튼 → 칩으로 쌓였다가 전송에 실린다. 이미지·PDF·텍스트류만 (그 밖은 core 가 본문에 UTF-8 로 풀어 넣으므로 막는다)
  const chips = h('div', { class: 'chips' });
  const pendingFiles = [];
  const filePick = h('input', { type: 'file', multiple: '', hidden: '' });
  filePick.onchange = () => { addFiles(filePick.files); filePick.value = ''; };
  const addBtn = h('button', { class: 'ghost add', title: '파일 첨부', onclick: () => filePick.click() });
  async function addFiles(files) {
    for (const f of files) {
      const mediaType = f.type || 'text/plain';
      if (!/^image\/(png|jpeg|gif|webp)$|^application\/pdf$|^text\/|json$|xml$|javascript$/.test(mediaType)) { push(h('div', { class: 'meta err' }, `${f.name}: 이미지·PDF·텍스트만`)); continue; }
      const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      addChip({ name: f.name || `clipboard.${mediaType.split('/')[1]}`, mediaType, data: dataUrl.split(',')[1], dataUrl });
    }
    canSend();
  }
  // 인용 (ticket slcode-dual-chat, 사용자 2026-12-05) — 고른 글·답을 입력 상자 안 글 위에 첨부처럼 카드로 쌓았다가, 보낼 때 '> ' 인용 줄로 정리해 본문 앞에 붙인다.
  // 따로 가는 맥락은 없다 — 사용자 메시지 텍스트 하나. from 은 카드 머리의 출처 표시(짝 칸에서 온 인용), 없으면 이 대화에서 고른 것
  const quoteRow = h('div', { class: 'quotes' });
  const pendingQuotes = [];
  function addQuote(text, from = null) {
    text = String(text ?? '').trim();
    if (!text) return;
    const q = { text };
    pendingQuotes.push(q);
    const card = h('div', { class: 'qcard', title: text }, from ? h('span', { class: 'src' }, from) : null, h('span', { class: 'qbody' }, text),
      h('button', { class: 'x', title: '인용 빼기', 'aria-label': '인용 빼기', onclick: () => { pendingQuotes.splice(pendingQuotes.indexOf(q), 1); card.remove(); canSend(); } }, glyph('x')));
    quoteRow.append(card);
    canSend();
    if (!input.disabled) input.focus({ preventScroll: true });
  }
  const withQuotes = (text) => [...pendingQuotes.map((q) => q.text.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')), text].filter(Boolean).join('\n\n');
  function addChip(att) {
    pendingFiles.push(att);
    const chip = h('span', { class: 'chip' }, att.mediaType.startsWith('image/') ? h('img', { src: att.dataUrl }) : null, att.name, h('a', { onclick: () => { pendingFiles.splice(pendingFiles.indexOf(att), 1); chip.remove(); canSend(); } }, glyph('x')));
    chips.append(chip);
  }
  // 대기에서 꺼낸 글·첨부를 입력창 앞에 (ticket slcode-queued-message-bubble, 사용자 결정 2026-11-08) — 말풍선을 눌렀을 때, 중단(Esc)으로 거둬졌을 때
  function restoreInput(text, attachments = []) {
    if (text) setInputText(input.value ? `${text}\n${input.value}` : text);
    for (const a of attachments) addChip({ ...a, dataUrl: `data:${a.mediaType};base64,${a.data}` });
    canSend(); saveDraft(true);
  }
  // 모델 선택 — 작성창의 알약 버튼 + popover 메뉴 (네이티브 popover 라 바깥 클릭·Esc 로 닫힌다). 목록은 session.models, 고르면 session.setModel (다음 턴부터).
  // 위쪽엔 계열마다 버전이 가장 높은 것만, 나머지는 '더 많은 모델' 아래. 계열 = 표시 이름에서 버전 숫자를 뗀 것 ("Fable 5.1"→Fable, "GPT-5.6 Sol"→GPT Sol),
  // 버전 숫자가 없는 항목(Default, Opus (1M context))은 아래로. 벤더가 늘어도(Codex 등) 한 목록에 섞인다 (사용자 2026-09-27)
  // 메뉴 맨 위는 벤더 토글, 목록 아래는 effort 슬라이더 — 작성창의 effort 버튼은 없앴고 알약이 'Opus 5.5 · high' 로 effort 를 함께 보인다 (ticket slcode-vendor-model-picker, 사용자 2026-10-23)
  const modelLbl = h('span', {}, '');
  const modelBtn = h('button', { class: 'ghost pill-btn model', style: 'display:none' }, modelLbl);
  const modelMenu = h('div', { class: 'menu acf-models', popover: '' });
  modelBtn.popoverTargetElement = modelMenu; // id 로 잇지 않는다 — 웹은 한 문서에 세션 화면이 여러 개다 (ticket slcode-web-session-url)
  let modelName = '', modelKey = '', effortNow = null; // modelKey — 지금 모델의 이름·id 를 소문자로 이은 것, 모델별 한도 이름과 견준다
  const keyOf = (m, id) => [m?.displayName, m?.resolvedModel, m?.value, id].join(' ').toLowerCase();
  const paintModel = () => { modelLbl.textContent = effortNow ? `${modelName} · ${effortNow}` : modelName; };
  // 벤더 토글 — 턴 사이에도 같은 세션 id 로 core 를 새 벤더로 다시 띄운다.
  // custom (ticket slcode-custom-provider, 사용자 결정 2026-11-25) — 셋째 칸. 누르면 프로바이더별로 묶인 모델을 보이고, 모델을 고르면 그 프로바이더의 엔진으로 바꾼다.
  // claude·codex·antigravity 칸도 누르면 그 벤더의 기억해 둔 목록을 보이고, 모델을 고르면 공식 계정의 그 벤더로 바꾼다 — showVendor (antigravity 는 사용자가 로그인한 agy, ticket slcode-antigravity-vendor).
  // segTab 은 메뉴가 열린 동안 보고 있는 다른 칸 (닫으면 지금 세션의 칸으로)
  const vendorSeg = h('div', { class: 'vendor' });
  // ↻ — 기억해 둔 다른 벤더의 목록을 곧바로 다시 받는다 (session.refreshModels, ticket model-cache-stale 사용자 2026-12-16 안 A: 벤더 토글 줄 끝). 목록은 1시간이 지나면 새 세션이 뒤에서 다시 받는다
  const refreshBtn = h('button', { class: 'again', title: '모델 목록 새로 받기', 'aria-label': '모델 목록 새로 받기', onclick: () => void refreshModels() }, glyph('refresh'));
  const gauge = h('button', { class: 'again ctx-gauge', onclick: editWindow }, glyph('gauge'));
  const vendorRow = h('div', { class: 'vendorrow' }, vendorSeg, refreshBtn);
  let editingWindow = false;
  function editWindow() {
    const info = models?.contextWindow;
    if (!info || switching || !current) return;
    const id = current, expanded = !!modelMenu.querySelector('.more.open');
    const back = () => {
      editingWindow = false;
      modelMenu.style.width = '';
      renderModels();
      if (expanded) modelMenu.querySelector('.more')?.classList.add('open');
      gauge.focus({ preventScroll: true });
    };
    const save = async (scope, tokens) => {
      try {
        const updated = await rpc('session.setContextWindow', { id, model: info.model, scope, tokens });
        if (current === id && models?.contextWindow?.model === info.model) {
          models.contextWindow = updated;
          if (!editingWindow) paintVendor();
        }
        return updated;
      } catch (e) {
        push(h('div', { class: 'meta err' }, e.message));
        if (current === id) void loadModels();
      }
    };
    editingWindow = true;
    modelMenu.style.width = modelMenu.offsetWidth + 'px';
    const editor = windowEditor(info, vendorNow(), status?.context?.tokens, back, save);
    modelMenu.replaceChildren(editor);
    modelMenu.scrollTop = 0;
    editor.querySelector('.ctx-back').focus({ preventScroll: true });
  }
  modelMenu.addEventListener('keydown', (e) => {
    if (editingWindow && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      modelMenu.querySelector('.ctx-back').click();
    }
  });
  modelMenu.addEventListener('beforetoggle', (e) => {
    if (editingWindow && e.newState === 'closed') {
      editingWindow = false;
      modelMenu.style.width = '';
      renderModels();
    }
  });
  async function refreshModels() {
    if (switching || refreshBtn.disabled || !current) return;
    const sid = current;
    refreshBtn.disabled = true; refreshBtn.classList.add('spin');
    try { const r = await rpc('session.refreshModels', { id: sid }); if (sid === current && !switching) { models = r; renderModels(); paintMark(); } }
    catch (e) { push(h('div', { class: 'meta err' }, `모델 목록을 새로 받지 못했습니다: ${e.message}`)); }
    finally { refreshBtn.disabled = false; refreshBtn.classList.remove('spin'); }
  }
  // 칸은 단색 아이콘만이고 이름은 풍선(title)·aria-label 로 둔다 (ticket vendor-toggle-brand-color, 사용자 2026-12-13 — 고른 칸의 이름 글자를 뺐다). 아이콘은 VS Code codicons(CC BY 4.0, © Microsoft)의
  // claude·openai·plug. custom 은 브랜드가 없어 플러그. Antigravity 는 Gemini 별 대신 세션 목록과 같은 ∧ 도형 LOGOS.antigravity (ticket slcode-vendor-toggle-antigravity-mark, 사용자 2026-12-12·13)
  const VENDOR_NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', custom: 'Custom' };
  const VENDOR_ICON = {
    claude: 'M7.09001 14.3L7.29001 13.43L7.51001 12.31L7.69001 11.41L7.86001 10.3L7.96001 9.93998V9.90998L7.88001 9.91998L7.04001 11.07L5.77001 12.79L4.76001 13.85L4.52001 13.95L4.10001 13.74L4.14001 13.35L4.38001 13.01L5.77001 11.23L6.61001 10.12L7.16001 9.48998V9.40998H7.12001L3.42001 11.82L2.76001 11.9L2.47001 11.63L2.51001 11.2L2.65001 11.06L3.76001 10.29L6.52001 8.74998L6.56001 8.60998L6.52001 8.53998H6.38001L5.92001 8.50998L4.35001 8.46998L2.99001 8.40998L1.66001 8.33998L1.32001 8.26998L1.01001 7.84998L1.04001 7.63998L1.32001 7.45998L1.73001 7.48998L2.61001 7.55998L3.94001 7.63998L4.91001 7.69998L6.34001 7.84998H6.56001L6.59001 7.74998L6.52001 7.68998L6.46001 7.62998L5.07001 6.70998L3.59001 5.72998L2.81001 5.15998L2.39001 4.86998L2.18001 4.59998L2.10001 4.00998L2.48001 3.58998L3.00001 3.62998L3.13001 3.65998L3.65001 4.06998L4.76001 4.91998L6.22001 5.99998L6.43001 6.16998L6.53001 6.10998V6.06998L6.43001 5.91998L5.65001 4.48998L4.81001 3.02998L4.43001 2.42998L4.33001 2.06998C4.29001 1.93998 4.27001 1.79998 4.27001 1.64998L4.70001 1.05998L4.94001 0.97998L5.53001 1.05998L5.77001 1.26998L6.13001 2.09998L6.70001 3.39998L7.61001 5.15998L7.88001 5.68998L8.02001 6.16998L8.08001 6.31998H8.18001V6.23998L8.25001 5.22998L8.39001 4.00998L8.53001 2.43998L8.57001 1.98998L8.79001 1.45998L9.22001 1.17998L9.56001 1.32998L9.84001 1.73998L9.80001 1.98998L9.65001 3.06998L9.31001 4.75998L9.10001 5.90998H9.23001L9.37001 5.75998L9.94001 4.99998L10.91 3.79998L11.33 3.31998L11.83 2.78998L12.15 2.53998H12.75L13.18 3.19998L12.98 3.88998L12.36 4.66998L11.84 5.32998L11.1 6.31998L10.65 7.11998L10.69 7.17998H10.79L12.46 6.81998L13.37 6.66998L14.43 6.48998L14.92 6.70998L14.98 6.92998L14.78 7.40998L13.63 7.68998L12.29 7.95998L10.29 8.43998H10.26L10.29 8.49998L11.19 8.57998L11.58 8.60998H12.53L14.29 8.73998L14.75 9.04998L15.02 9.40998L14.98 9.69998L14.27 10.05L13.32 9.82998L11.08 9.29998L10.32 9.11998H10.21V9.17998L10.85 9.80998L12.01 10.86L13.48 12.22L13.55 12.56L13.37 12.84L13.17 12.81L11.88 11.83L11.38 11.4L10.26 10.46H10.19V10.56L10.44 10.94L11.81 13L11.88 13.63L11.78 13.83L11.42 13.96L11.04 13.89L10.23 12.77L9.40001 11.5L8.73001 10.37L8.66001 10.43L8.25001 14.66L8.07001 14.87L7.65001 15.04L7.30001 14.77L7.10001 14.34L7.09001 14.3Z',
    codex: 'M13.67 6.1C13.98 5.21 13.91 4.23 13.44 3.42C12.58 1.93 10.72 1.4 9.19996 2.14C8.58996 1.43 7.70996 1 6.75996 1C5.03996 1 3.63996 2.35 3.52996 4.04C2.60996 4.22 1.79996 4.77 1.31996 5.59C0.459957 7.08 0.929957 8.96 2.33996 9.9C2.02996 10.79 2.09996 11.77 2.56996 12.58C3.16996 13.62 4.26996 14.2 5.38996 14.2C5.86996 14.2 6.35996 14.08 6.81996 13.86C7.42996 14.57 8.30996 14.99 9.25996 14.99C10.98 14.99 12.38 13.64 12.49 11.95C13.41 11.77 14.22 11.22 14.7 10.4C15.56 8.91 15.09 7.03 13.68 6.09L13.67 6.1ZM12.57 3.92C12.86 4.43 12.93 5.02 12.8 5.58L10.25 4.11C10.1 4.02 9.89996 4.02 9.74996 4.11L6.49996 5.99V4.84L9.49996 3.11C10.57 2.49 11.95 2.86 12.57 3.93V3.92ZM9.49996 8.87L7.99996 9.74L6.49996 8.87V7.14L7.99996 6.27L9.49996 7.14V8.87ZM4.49996 4.25C4.49996 3.01 5.50996 2 6.74996 2C7.32996 2 7.87996 2.23 8.29996 2.63L5.74996 4.1C5.59996 4.19 5.49996 4.35 5.49996 4.53V8.28L4.49996 7.7V4.24V4.25ZM2.17996 6.08C2.46996 5.57 2.94996 5.22 3.49996 5.05V7.99C3.49996 8.17 3.59996 8.33 3.74996 8.42L6.99996 10.3L5.99996 10.88L2.99996 9.15C1.92996 8.53 1.55996 7.15 2.17996 6.08ZM3.42996 12.08C3.13996 11.57 3.06996 10.98 3.19996 10.42L5.74996 11.89C5.82996 11.93 5.90996 11.96 5.99996 11.96C6.08996 11.96 6.16996 11.94 6.24996 11.89L9.49996 10.01V11.16L6.49996 12.89C5.42996 13.51 4.04996 13.14 3.42996 12.07V12.08ZM11.5 11.75C11.5 12.99 10.49 14 9.24996 14C8.66996 14 8.11996 13.77 7.69996 13.37L10.25 11.9C10.4 11.81 10.5 11.65 10.5 11.47V7.72L11.5 8.3V11.76V11.75ZM13.82 9.92C13.53 10.43 13.05 10.78 12.5 10.95V8.01C12.5 7.83 12.4 7.67 12.25 7.58L8.99996 5.7L9.99996 5.12L13 6.85C14.07 7.47 14.44 8.85 13.82 9.92Z',
    custom: 'M10.723 4H10V1.5C10 1.224 9.776 1 9.5 1C9.224 1 9 1.224 9 1.5V4H7V1.5C7 1.224 6.776 1 6.5 1C6.224 1 6 1.224 6 1.5V4H5.277C4.573 4 4 4.573 4 5.278V8C4 10.036 5.529 11.722 7.5 11.969V14.5C7.5 14.776 7.724 15 8 15C8.276 15 8.5 14.776 8.5 14.5V11.969C10.471 11.722 12 10.037 12 8V5.278C12 4.573 11.427 4 10.723 4ZM11 8C11 9.654 9.654 11 8 11C6.346 11 5 9.654 5 8V5.278C5 5.125 5.124 5 5.277 5H10.722C10.875 5 10.999 5.125 10.999 5.278V8H11Z',
  };
  const vendorIcon = (v) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', v === 'antigravity' ? '0 0 24 24' : '0 0 16 16'); s.innerHTML = `<path d="${VENDOR_ICON[v] ?? LOGOS[v]}"/>`; return s; };
  let turned = false, switching = null, segTab = null, models = null; // turned: 이 세션에 첫 메시지가 들어갔다, switching: 바꾸는 중인 벤더(vendor)와 보일 이름(name), models: 마지막 session.models
  const vendorNow = () => (models?.provider ? 'custom' : info?.vendor ?? 'claude'); // 지금 세션의 칸
  const tabNow = () => segTab ?? vendorNow();
  const prvDlg = h('dialog', { class: 'settings prvdlg', onclose: () => { if (current) void loadModels(); } }); // 프로바이더 관리 창 — openProviders
  closeOnBackdrop(prvDlg);
  const vendorLocked = () => busyNow || info?.locked || switching;
  function paintVendor() {
    gauge.remove();
    const info = models?.contextWindow;
    if (info && info.max > info.min && !switching && tabNow() === vendorNow() && !models.provider) {
      const scale = windowScale(info, vendorNow());
      gauge.title = scale.label + ' ' + windowLabel(scale.current);
      gauge.setAttribute('aria-label', gauge.title + ' 변경');
      refreshBtn.before(gauge);
    }
    const cur = switching ? (switching.custom ? 'custom' : switching.vendor) : tabNow(), locked = !!vendorLocked();
    vendorSeg.classList.toggle('locked', locked);
    vendorSeg.title = busyNow ? '진행 중인 작업이 끝나면 벤더를 바꿀 수 있습니다' : switching ? `${switching.name} 로 바꾸는 중…` : '';
    // 잠겼을 때는 칸의 이름 풍선을 빼서 토글 전체의 사유(vendorSeg.title)가 보이게 한다
    vendorSeg.replaceChildren(...Object.keys(VENDOR_NAME).map((v) => h('button', { class: `seg ${v}`, title: locked ? null : VENDOR_NAME[v], 'aria-label': VENDOR_NAME[v], 'aria-pressed': String(v === cur), 'aria-disabled': String(locked), onclick: () => (v === 'custom' ? showCustom() : showVendor(v)) },
      vendorIcon(v))));
  }
  function showCustom() { if (vendorLocked() || !models) return; segTab = 'custom'; renderModels(); }
  // 벤더 칸은 보기만 한다 — 기억해 둔 그 벤더의 목록을 보이고, 모델을 고를 때 뒤에서 바꾼다 (ticket slcode-model-switch-wait, 사용자 결정 2026-11-29 안 1).
  // 기억해 둔 것이 없으면(Antigravity 처음 등) 목록을 받으려고 바로 바꾼다
  function showVendor(v) {
    if (vendorLocked() || !models) return;
    if (v !== vendorNow() && !models.cached?.[v]?.length) {
      // 처음 쓰는 벤더 — 설치·로그인이 필요하면 바꾸지 않고 그 칸에 설치·로그인 줄을 보인다 (없는 벤더로 바꾸면 뜨지 못하고 되돌아간다)
      switching = { name: VENDOR_NAME[v], vendor: v };
      paintVendor();
      loginInfo(v).catch(() => null).then((r) => {
        const pending = switching.send;
        switching = null;
        if (r) loginKnown.set(v, r);
        if (r && needsLogin(r)) { segTab = v; renderModels(); return; }
        switchVendor(v);
        if (switching) switching.send = pending;
        else paintVendor();
      });
      return;
    }
    segTab = v === vendorNow() ? null : v; renderModels();
  }
  // 열 때마다 목록을 다시 받는다 — 다른 세션이 뒤에서 새로 받아 둔 목록(cached)도 보이게 (ticket model-cache-stale)
  modelMenu.addEventListener('toggle', (e) => {
    if (e.newState === 'open') { if (current && models && !switching) void loadModels(); }
    else if (segTab) { segTab = null; if (models) renderModels(); }
  });
  /** prov 를 주면 그 프로바이더의 model 로 (엔진은 prov.vendor), 아니면 공식 계정의 v — pick 은 기억해 둔 목록에서 고른 모델(새 벤더가 뜬 뒤 넣는다) */
  function switchVendor(v, prov = null, model, pick = null) {
    if (vendorLocked() || !current || (v === (info?.vendor ?? 'claude') && (prov?.id ?? null) === (models?.provider?.id ?? null))) return;
    saveDraft(true);
    let readyToSend = false;
    switching = { name: prov?.name ?? VENDOR_NAME[v], vendor: v, custom: !!prov, pick }; segTab = null;
    if (pick) { modelName = pick.displayName; modelKey = keyOf(pick); effortNow = null; paintModel(); renderSide(); } // effort 는 새 벤더 기본으로 돌아간다
    // 그 벤더의 마지막 목록(session.models 의 cached)이 있으면 곧바로 그려 고를 수 있게 한다 — 고른 모델은 새 벤더가 뜬 뒤 그 목록에 있을 때 넣는다
    // (ticket slcode-model-switch-wait, 사용자 결정 2026-11-29). 없으면(그 계정으로 처음) 새 벤더가 뜰 때까지 한 줄
    const cached = !prov && models?.cached?.[v];
    if (cached?.length) { models = { ...models, current: null, effort: null, models: cached, provider: null }; renderModels(); }
    else { paintVendor(); modelMenu.replaceChildren(vendorRow, h('div', { class: 'note' }, `${switching.name} 로 바꾸는 중…`)); }
    // 응답 뒤 core 가 바뀐다 — 그 사이 보낸 요청은 serve 의 중계가 새 core 에 다시 보낸다. 모델 목록은 새 벤더가 뜬 뒤에 온다
    rpc('session.setVendor', { id: current, remember: !pick, vendor: v, ...(prov ? { provider: prov.id, model } : {}) })
      .then(async () => {
        loadStatus(); loadCommands(); loadMcp(); loadPlugins(); paintHero();
        const r = await rpc('session.models', { id: current }); // 새 벤더가 뜬 뒤에 온다 — 그때까지 고른 것을 넣는다
        if (info?.vendor !== v || (r.provider?.id ?? null) !== (prov?.id ?? null) || !r.models.length) return;
        const pick = switching.pick;
        if (!pick) { readyToSend = true; return; }
        // 같은 모델의 value 가 때마다 다르다 — Claude 는 fable 이었다가 claude-fable-5-2[1m] 로 온다 (2026-11-29 실측). 이름·풀린 id 로도 찾는다
        const base = (x) => (x ?? '').replace(/\[.*\]$/, '');
        const hit = r.models.find((m) => m.value === pick.value) ?? r.models.find((m) => m.displayName === pick.displayName)
          ?? r.models.find((m) => m.value !== 'default' && pick.resolvedModel && base(m.resolvedModel) === base(pick.resolvedModel));
        if (hit) {
          await rpc('session.setModel', { id: current, remember: true, model: hit.value });
          readyToSend = true;
        }
        else push(h('div', { class: 'meta' }, `${pick.displayName} 모델은 지금 계정의 ${switching.name} 목록에 없어 기본 모델로 돕니다`));
      })
      .catch((e) => { push(h('div', { class: 'meta err' }, e.message)); })
      .finally(() => {
        const pending = switching.send;
        switching = null;
        paintVendor();
        void loadModels();
        if (readyToSend && info?.vendor === v) pending?.();
      });
  }
  // 시작 프로필 — 첫 메시지 전에 채팅창 가운데에서 고른다 (ticket slcode-session-profile, 사용자 2026-10-30). session.setProfile 은 setVendor 처럼 같은 세션 id 로
  // core 를 그 프로필로 다시 띄운다. 첫 메시지 뒤엔 가운데 고르기를 감추고 사이드바의 프로필 줄(ticket chat-profile-switch)이나 세션 구성 창의 세션 탭에서 고른다 — 턴이 끝난 뒤 같은 대화로 다시 뜬다
  // (ticket slcode-profile-builtin-revamp, 사용자 결정 2026-12-04). 옛 core(session.profiles 없음)면 보이지 않는다
  let profilesNow = null, profWant = null, profSending = false, backing = false; // profWant: 누른 뒤 아직 core 가 받지 않은 프로필
  // 고르기를 열 때마다 다시 읽는다 (ticket profile-menu-stale) — superlite 는 프로필을 세션과 무관한 Settings 카드에서 고쳐 이 카드가 바뀐 것을 모른다. 열린 메뉴·창은 renderSide 가 다시 그린다
  async function loadProfiles() {
    if (!current) { paintHero(); return; }
    try { profilesNow = await rpc('session.profiles', { id: current }); } catch { profilesNow = null; }
    paintHero(); renderSide();
  }
  function paintHero() {
    const back = !!info?.fromStart; // 시작 화면(동사 없는 slcode)에서 연 새 세션 — 첫 메시지 전엔 돌아갈 수 있다
    // Antigravity 세션은 프로필(에이전트 플러그인·Claude 설정)을 따르지 않는다 — 고르기를 보이지 않는다 (ticket slcode-antigravity-vendor)
    const profiles = (info?.vendor ?? ready?.vendor) === 'antigravity' ? null : profilesNow;
    hero.hidden = turned || !!info?.locked || (!profiles && !back); // 입력 제어 중인 팀원은 리더가 정한다 — core 도 setProfile 을 거절한다
    if (hero.hidden) return;
    const cur = profWant ?? profiles?.current;
    hero.replaceChildren(
      ...(back ? [h('button', { class: 'ghost hero-back', disabled: backing || profSending ? '' : null, onclick: () => void backToStart() }, backing ? '시작 화면으로 돌아가는 중…' : '← 시작 화면')] : []),
      ...(profiles ? [h('div', { class: 'hero-h' }, '프로필'),
      h('div', { class: 'hero-seg' }, ...profiles.profiles.map((p) => h('button', { class: 'seg', 'aria-pressed': String(p.name === cur), title: p.summary, onclick: () => switchProfile(p.name) }, p.name))),
      h('div', { class: 'hero-sum' }, profiles.profiles.find((p) => p.name === cur)?.summary ?? ''),
      h('div', { class: 'hero-note' }, profWant && profWant !== profiles.current ? '첫 메시지를 보낼 때 이 프로필로 띄웁니다' : '첫 메시지 뒤에는 요약 패널의 프로필 줄에서 바꿉니다')] : []));
  }
  // 채팅 중 프로필 바꾸기 (ticket chat-profile-switch, 사용자 2026-12-12 '임시로 사이드바') — 사이드바의 '프로필' 줄을 누르면 그 아래에 고르기 메뉴.
  // 첫 메시지 뒤면 턴이 끝난 뒤 같은 대화로 다시 뜨고 프롬프트 캐시가 버려진다. 메뉴는 사이드바 밖에 둔다 — renderSide 가 사이드바를 다시 그리면 열린 popover 가 닫힌다
  const profMenu = h('div', { class: 'menu acf-prof', popover: '' });
  let profRow = null; // 메뉴를 붙일 사이드바 줄 — renderSide 마다 새로 만든다
  profMenu.ontoggle = () => {
    if (!profMenu.matches(':popover-open') || !profRow) return;
    const r = profRow.getBoundingClientRect();
    profMenu.style.top = `${r.bottom + 4}px`; profMenu.style.bottom = 'auto';
    profMenu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - profMenu.offsetWidth - 8))}px`;
  };
  function paintProfMenu() {
    if (!profilesNow) return;
    const cur = profWant ?? profilesNow.current;
    profMenu.replaceChildren(
      ...profilesNow.profiles.map((p) => h('button', { class: 'item', 'aria-checked': String(p.name === cur), onclick: () => { profMenu.hidePopover(); switchProfile(p.name); } },
        h('span', { class: 'pn' }, h('span', {}, p.name), p.summary ? h('span', { class: 's' }, p.summary) : null))),
      h('div', { class: 'note' }, turned ? '바꾸면 지금 턴이 끝난 뒤 같은 대화로 다시 뜹니다. 프롬프트 캐시는 버려집니다' : '첫 메시지를 보낼 때 고른 프로필로 띄웁니다'),
      // 프로필 편집 (ticket profile-editor-anywhere) — 고른 프로필로 설정 화면을 연다(superlite 설정 카드, 웹 설정 창)
      h('button', { class: 'item toggle', onclick: () => { profMenu.hidePopover(); void openProfileEditor(cur).catch((e) => push(h('div', { class: 'meta err' }, e.message))); } }, '프로필 편집…'));
  }
  // 시작 화면으로 — 이 빈 세션은 닫고 지운다. 카드는 플러그인이 같은 카드에 시작 화면을 다시 그리고, 웹은 진입 프로세스가 같은 주소에 시작 화면을 다시 연다
  async function backToStart() {
    if (backing || turned || !current) return;
    backing = true; paintHero();
    try {
      if (viaHost) { await askHost('slcode.back', 30000, { session: current, cwd: info?.cwd }); return; }
      await rpc('start.back');
      for (let t = Date.now(); Date.now() - t < 30000; await new Promise((r) => setTimeout(r, 300))) {
        const page = await fetch('./', { cache: 'no-store' }).then((r) => r.text(), () => '');
        if (page.includes('data-start=')) { location.reload(); return; }
      }
      throw new Error('시작 화면이 열리지 않았습니다');
    } catch (e) { backing = false; paintHero(); push(h('div', { class: 'meta err' }, e.message)); }
  }
  // 누르면 바로 그 프로필로 그리고 단추를 잠그지 않는다 — 요청은 뒤에서 하나씩, 보내는 사이 또 바꾸면 마지막 것만 보낸다. core 가 다시 뜨는 동안의
  // 요청은 serve 가 새 core 에 넘길 때까지 기다린다(실측: 첫 메시지 뒤 1.4초 안에 되돌리면 1.1초). 명령·모델 목록은 core.replaced 뒤에 새 core 에서 받는다.
  // 첫 메시지 전에는 화면만 바꾸고 core 는 첫 메시지를 보낼 때 한 번 바꾼다 (ticket profile-start-friction, 사용자 2026-12-09) — 누를 때마다 core 를 갈아
  // 여러 번 바꾸면 교체가 줄줄이 돌았다(실측 2초에 다섯 번, 무거운 ~/.claude 면 한 번에 1.5~5초). 그 대신 보내기 전의 명령 목록·세션 구성 창의 도구·스킬은 지금 core 의 것이다
  function switchProfile(name) {
    if (backing || !current || !profilesNow || name === (profWant ?? profilesNow.current)) return;
    profWant = !turned && name === profilesNow.current ? null : name; paintHero(); renderSide();
    if (turned && !profSending) void sendProfile();
  }
  let profPending = null; // 첫 메시지를 보낼 때 돌리는 sendProfile — 그사이 또 보내도 한 번만
  async function sendProfile() {
    profSending = true;
    const from = profilesNow.current;
    try {
      while (profWant && profWant !== profilesNow.current) {
        const name = profWant;
        await rpc('session.setProfile', { id: current, profile: name });
        profilesNow.current = name;
        if (!turned) { loadStatus(); loadMcp(); }
      }
      if (turned && profilesNow.current !== from) push(h('div', { class: 'meta' }, `프로필을 ${profilesNow.current} 로 바꿨습니다. 다음 턴부터 적용합니다`));
    } catch (e) { push(h('div', { class: 'meta err' }, e.message)); void loadProfiles(); }
    profWant = null; profSending = false; paintHero(); renderSide();
  }
  // 권한 모드 — effort 옆 알약 + 메뉴 (session.setMode, 즉시). 현재 값은 info.permissionMode (session.changed 로 갱신)
  const REVIEW = { approved: '허용', denied: '거부', timedOut: '시간 초과', aborted: '중단' };
  const RISK = { low: '낮음', medium: '보통', high: '높음', critical: '심각' };
  const MODES = [['default', '승인 요청', 'hand'], ['auto', '자동 승인', 'shieldCheck'], ['bypassPermissions', '전체 액세스', 'shieldAlert']];
  const modeIco = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); modeIco.setAttribute('viewBox', '0 0 24 24');
  const modeLbl = h('span', {}, '');
  const modeBtn = h('button', { class: 'ghost pill-btn mode' }, modeLbl);
  const modeMenu = h('div', { class: 'menu acf-mode', popover: '' });
  modeBtn.popoverTargetElement = modeMenu;
  // 모드별 색(auto 노랑·bypass 빨강, 2026-10-09)을 글자·알약까지 칠했다가 뺐고 (사용자 2026-10-13), 지금은 아이콘만 칠한다 — 자동 승인 노랑·전체 액세스 빨강, 알약과 메뉴 둘 다 (ticket slcode-mode-icon-color, 사용자 2026-11-26). 작성창 알약을 아이콘 하나로 줄였다가 이름·꺾쇠·바탕이 있는 알약으로 되돌렸다 (ticket slcode-mode-pill-label-restore, 사용자 2026-11-28). 메뉴는 승인 요청·자동 승인·전체 액세스 셋, 설명 없이 모드별 아이콘만 — 알약도 같은 아이콘 (사용자 2026-10-24) — 이름만 화면용이고 값은 그대로,
  // 옛 acceptEdits·plan 세션은 core 가 resume 때 auto 로 고쳐 쓴다 (ticket slcode-permission-modes-three)
  const modeName = (v) => MODES.find(([m]) => m === v)?.[1] ?? v;
  const paintMode = (v) => { modeLbl.textContent = modeName(v); modeIco.innerHTML = ICONS[MODES.find(([m]) => m === v)?.[2] ?? 'shieldCheck']; modeIco.setAttribute('class', `m-${v}`); };
  const modeIcon = (ico, v) => { const s = icon(ico); s.setAttribute('class', `m-${v}`); return s; };
  function renderMode() {
    const cur = info?.permissionMode ?? ready?.permissionMode ?? 'default';
    paintMode(cur);
    modeMenu.replaceChildren(...MODES.map(([v, label, ico]) => h('button', { class: 'item', 'aria-checked': String(v === cur), onclick: () => { modeMenu.hidePopover(); paintMode(v); rpc('session.setMode', { id: current, remember: true, mode: v }).catch((e) => { push(h('div', { class: 'meta err' }, e.message)); renderMode(); }); } }, modeIcon(ico, v), h('span', {}, label))));
  }
  // start: 버튼 왼쪽 끝에 맞춘다 — 왼쪽 아래 권한 모드 메뉴가 오른쪽 끝에 맞추면 화면 왼쪽 밖으로 나간다
  const anchor = (menu, btn, start = false) => () => { if (menu.matches(':popover-open')) { const r = btn.getBoundingClientRect(); menu.style.left = `${start ? r.left : r.right - menu.offsetWidth}px`; menu.style.bottom = `${innerHeight - r.top + 6}px`; } };
  modelMenu.ontoggle = anchor(modelMenu, modelBtn); modeMenu.ontoggle = anchor(modeMenu, modeBtn, true);
  // 슬래시 명령 자동완성 — 입력이 `/` 로 시작하면 입력창 위에 목록. ↑↓ 고르고 Tab·Enter 로 넣는다. 목록은 session.commands (2026-09-30)
  // 에이전트 플러그인 명령(kind 'command', ticket slcode-agent-plugin-command)은 '명령' 표지를 단다. 이름 뒤에 공백을 치면 인자 단계 — 맨 위에 argumentHint,
  // 그 아래 session.completeCommand 의 후보(50ms 간격, 입력이 바뀐 뒤 온 답·밀린 답은 버리고, 100ms 넘게 걸린 답이면 메뉴를 닫는다). 고르면 커서가 있는 낱말을 바꾼다
  let commands = [], slashSel = 0;
  let argRes = null, argSeq = 0, argTimer = null;
  const COMPLETE_LATE_MS = 100;
  const slashMenu = h('div', { class: 'menu slash', popover: 'manual' });
  // 플러그인 접두(core:)는 생략해도 된다: 짧은 이름으로도 맞추고, 짧은 이름이 정확히 같은 것을 앞에 둔다 (사용자 2026-09-30)
  const shortOf = (name) => name.slice(name.indexOf(':') + 1);
  function slashItems() {
    if (argRes) return argRes.items;
    const t = input.value; if (!t.startsWith('/') || /\s/.test(t)) return [];
    const q = t.slice(1).toLowerCase();
    const rank = (c) => { const n = c.name.toLowerCase(), sh = shortOf(n); return n === q || sh === q ? 0 : n.startsWith(q) ? 1 : sh.startsWith(q) ? 2 : 9; };
    return commands.map((c) => [rank(c), c]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0]).map(([, c]) => c).slice(0, 12);
  }
  /** 보낼 때 첫 토큰이 접두 없는 짧은 이름이고 한 명령에만 맞으면 전체 이름으로 바꾼다. 둘 이상이면(같은 스킬이 두 플러그인에) 그대로 둔다 */
  function resolveSlash(text) {
    const m = text.match(/^\/(\S+)([\s\S]*)$/); if (!m) return text;
    const tok = m[1].toLowerCase();
    if (commands.some((c) => c.name.toLowerCase() === tok)) return text;
    const hits = commands.filter((c) => shortOf(c.name.toLowerCase()) === tok);
    return hits.length === 1 ? `/${hits[0].name}${m[2]}` : text;
  }
  /** 입력의 첫 낱말이 플러그인 명령이고 그 뒤에 공백이 있으면 그 명령 — 전체 이름이거나, 짧은 이름으로 맞는 것이 그것 하나뿐일 때 (core 의 판정과 같다) */
  function argCommand(text) {
    const m = /^\/(\S+)\s/.exec(text); if (!m) return null;
    const tok = m[1].toLowerCase();
    const hits = commands.filter((c) => c.name.toLowerCase() === tok || (!tok.includes(':') && shortOf(c.name.toLowerCase()) === tok));
    return hits.length === 1 && hits[0].kind === 'command' ? hits[0] : null;
  }
  function argQuery() {
    clearTimeout(argTimer);
    const text = input.value, cursor = input.selectionStart ?? text.length;
    const c = argCommand(text);
    if (!c) { argRes = null; return; }
    if (argRes?.cmd !== c) argRes = { cmd: c, hint: c.argumentHint, items: [], start: cursor, end: cursor };
    const seq = ++argSeq;
    argTimer = setTimeout(async () => {
      const t0 = performance.now();
      const r = await rpc('session.completeCommand', { id: current, text, cursor }).catch(() => null);
      if (seq !== argSeq || input.value !== text || !r || r.stale || !argRes) return;
      const late = performance.now() - t0 > COMPLETE_LATE_MS; // 늦은 답은 쓰지 않고 메뉴를 닫는다 (사용자 2026-11-02)
      argRes = { cmd: c, hint: r.hint, items: late ? [] : r.items.map((x) => ({ ...x, arg: true })), start: r.start, end: r.end };
      slashSel = 0; slashDraw();
    }, 50);
  }
  function slashDraw() {
    const items = slashItems();
    const hint = argRes ? h('div', { class: 'item argh' }, h('span', { class: 'name' }, `/${argRes.cmd.name}`, argRes.hint ? h('span', { class: 'hint' }, ` ${argRes.hint}`) : null), h('span', { class: 'desc' }, argRes.cmd.description)) : null;
    // complete 가 있는 명령은 후보가 없으면(다 적었거나 맞는 것이 없다) 힌트 줄도 닫는다 — 힌트만 남기는 것은 complete 가 없는 명령 (사용자 2026-11-02)
    if (!items.length && !(hint && argRes.hint && !argRes.cmd.complete)) { if (slashMenu.matches(':popover-open')) slashMenu.hidePopover(); return; }
    slashSel = Math.min(slashSel, Math.max(0, items.length - 1));
    slashMenu.replaceChildren(...(hint ? [hint] : []), ...items.map((c, i) => h('button', { class: 'item', 'aria-selected': String(i === slashSel), onmousedown: (e) => { e.preventDefault(); slashPick(c); } },
      c.arg ? h('span', { class: 'name' }, c.label ?? c.value) : h('span', { class: 'name' }, `/${c.name}`, c.argumentHint ? h('span', { class: 'hint' }, ` ${c.argumentHint}`) : null),
      c.kind === 'command' ? h('span', { class: 'tag' }, '명령') : c.tag ? h('span', { class: 'tag' }, c.tag) : null, h('span', { class: 'desc' }, c.description ?? ''))));
    if (!slashMenu.matches(':popover-open')) slashMenu.showPopover();
    const r = input.getBoundingClientRect(); slashMenu.style.left = `${r.left}px`; slashMenu.style.bottom = `${innerHeight - r.top + 12}px`; slashMenu.style.width = `${r.width}px`;
  }
  function slashPick(c) {
    if (c.arg) {
      const t = input.value, { start, end } = argRes, tail = t.slice(end);
      input.value = `${t.slice(0, start)}${c.value}${tail.startsWith(' ') ? '' : ' '}${tail}`;
      const at = start + c.value.length + 1; input.setSelectionRange(at, at);
    } else input.value = `/${c.name} `;
    input.focus(); paintInputHl(); argQuery(); slashDraw();
  }
  // /fork 는 화면이 처리한다 (복제, ticket slcode-session-fork) — 벤더에 같은 이름이 있으면 가린다
  const FORK_CMD = { name: 'fork', description: '이 세션을 복제해 새 세션으로 엽니다 (끝난 턴까지, 같은 폴더)' };
  // /side(사이드챗, 옛 /dualchat — 사용자 2026-12-13) 도 화면이 처리한다 (ticket slcode-dual-chat, 사용자 2026-12-05) — 짝 세션(빈 새 채팅, ticket dualchat-any-vendor)을 만들거나 다시 열어 옆에 띄운다. 짝 쪽 세션에는 없다
  const DUAL_CMD = { name: 'side', description: '옆에 사이드챗을 엽니다 (이미 있으면 이어서 엽니다)' };
  // 짝 칸의 /exit (사용자 2026-12-06) — 사이드챗을 닫고 세션은 남긴다(메인 머리의 '사이드챗 열기' 로 다시 연다). 짝 칸에는 닫기 단추가 없다
  const EXIT_CMD = { name: 'exit', description: '사이드챗을 닫습니다 (세션은 남깁니다)' };
  // 짝 칸의 /new (ticket dualchat-any-vendor, 사용자 2026-12-13) — 막힌 짝을 빈 새 채팅으로 갈아 끼운다. 이 짝 세션은 지우지 않고 가족 메뉴에 남는다
  const NEW_CMD = { name: 'new', description: '현재 채팅은 남기고 새 사이드챗으로 바꿉니다' };
  // Antigravity 는 /fork 가 없고(복제 미지원), agy 자체 명령에 agy 꼬리표를 단다 — 쳐서 보내면 agy 가 처리한다 (ticket slcode-antigravity-vendor, 사용자 2026-11-29 C안)
  async function loadCommands() {
    const agy = (info?.vendor ?? ready?.vendor) === 'antigravity', own = [...(agy ? [] : [FORK_CMD]), ...(info?.parent?.kind !== 'pair' ? [DUAL_CMD] : [NEW_CMD, EXIT_CMD])];
    try { commands = [...own, ...(await rpc('session.commands', { id: current })).filter((c) => !own.some((o) => o.name === c.name)).map((c) => (agy && c.kind !== 'command' ? { ...c, tag: 'agy' } : c))]; } catch { commands = own; }
    paintSlashAll();
  }
  /** 글 맨 앞 낱말이 아는 명령이면 그 길이 — 전체 이름이거나 짧은 이름이 한 명령에만 맞을 때 (ticket slcode-slash-command-highlight) */
  function slashLen(text) {
    const m = /^\/(\S+)/.exec(text); if (!m) return 0;
    const tok = m[1].toLowerCase();
    return commands.some((c) => c.name.toLowerCase() === tok) || commands.filter((c) => shortOf(c.name.toLowerCase()) === tok).length === 1 ? m[0].length : 0;
  }
  const paintSlash = (span, text) => { const n = slashLen(text); span.replaceChildren(...(n ? [h('span', { class: 'slash' }, text.slice(0, n))] : []), text.slice(n)); return span; };
  /** 말풍선 글 — 맨 앞 명령을 칠한다. 명령 목록이 늦게 오면(세션을 열 때 기록이 먼저 그려진다) paintSlashAll 이 다시 칠한다 */
  const said = (text) => paintSlash(h('span', { class: 'said' }), text);
  /** 앞머리의 '> ' 인용 묶음(빈 줄로 나뉜다)은 말풍선 위에 인용 줄로, 나머지는 said (ticket slcode-dual-chat) */
  function saidQuoted(text) {
    const lines = text.split('\n'), qs = [];
    let cur = null, i = 0;
    for (; i < lines.length; i++) {
      if (/^>( |$)/.test(lines[i])) { (cur ??= []).push(lines[i].replace(/^> ?/, '')); continue; }
      if (lines[i] === '' && cur) { qs.push(cur.join('\n')); cur = null; continue; }
      break;
    }
    if (cur) qs.push(cur.join('\n'));
    if (!qs.length) return said(text);
    const rest = lines.slice(i).join('\n');
    return [h('div', { class: 'qsent' }, qs.map((q) => h('div', { class: 'qline' }, q))), rest ? said(rest) : null];
  }
  // textarea 끝의 빈 줄도 한 줄을 차지하게 '\n' 을 하나 더 붙인다
  // 명령이 있으면 글 전체를 층이 그리고 textarea 글자는 숨긴다 — 두 겹으로 그리면 파란 글자 밑에 원래 글자가 비쳐 굵어 보였다 (사용자 2026-12-04)
  const paintInputHl = () => { paintSlash(inputHl, `${input.value}\n`); input.classList.toggle('hl', !!inputHl.firstChild?.classList); inputHl.scrollTop = input.scrollTop; };
  function paintSlashAll() { for (const s of el.querySelectorAll('.bubble > .said')) paintSlash(s, s.textContent); paintInputHl(); }
  // 작성창 = 입력칸 위, 아래 한 줄: 왼쪽 끝 첨부·권한 모드, 오른쪽 모델(effort 포함)·보내기 (Codex Desktop 꼴, 사용자 2026-10-13). 상자 밖 아래에 폴더·repo·리밋·context·비용 한 줄(stat)
  const stat = h('div', { class: 'stat' });
  // 입력 큐 (ticket slcode-agent-plugin-command, 사용자 2026-11-02) — 턴 중에 친 명령과 그 뒤 메시지는 피드에 섞지 않고 입력창 바로 위에 보통 내 메시지와 같은 말풍선으로 순서대로 붙여 둔다. 처리되면 여기서 빠지고 피드에 보통 줄로 들어간다
  // 턴 중 보통 메시지도 여기 (ticket slcode-queued-message-bubble, 사용자 결정 2026-11-08) — 누르면 대기에서 빼서 입력창으로. 이미 읽히기 시작했으면 곧 피드로 옮겨 가므로 그대로 둔다
  const queueTray = h('div', { class: 'queue', hidden: '' });
  // 한 대기 항목에 여러 통이 들어온다. 아직 소비되지 않은 항목은 펼쳐 둔 본문도 그대로 쓴다.
  let queuedMail = new Map();
  const paintQueue = (items) => {
    const stick = atBottom();
    const inputs = [], mail = new Map();
    for (const q of items) {
      if (q.kind === 'mail') mail.set(q.id, queuedMail.get(q.id) ?? mailParts(q.text).map(envelope));
      else inputs.push(q);
    }
    queuedMail = mail;
    paintWk();
    queueTray.hidden = !inputs.length;
    placeBusy();
    if (stick) feed.scrollTop = feed.scrollHeight;
    queueTray.replaceChildren(...inputs.map((q) => h('div', { class: 'user' }, h('div', { class: 'bubble', title: '눌러서 입력창으로 꺼내기', onclick: () => unqueue(q) }, q.text ? said(q.text) : `첨부 ${q.attachments}개`))));
  };
  const unqueue = (q) => {
    if (!current || !q.id) return; // 옛 core 의 항목엔 id 가 없다
    rpc('session.unqueue', { id: current, item: q.id }).then((r) => restoreInput(r.text, r.attachments), () => {});
  };
  // 입력 상자 위 테두리의 '기록 4/5' (Claude Code 실측과 같은 자리)
  const inputHint = h('div', { class: 'input-hint', hidden: '' });
  // 입력칸 글 바꾸기 — 브라우저 편집 명령으로 바꿔야 Ctrl+Z 로 돌아온다 (사용자 2026-11-03). value 대입은 되돌리기 이력을 지운다
  const setInputText = (text) => {
    input.focus({ preventScroll: true });
    if (input.value === text) return;
    input.select();
    const ok = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
    if (!ok || input.value !== text) { input.value = text; input.oninput(); }
  };
  const hist = inputHistory(input, setInputText, (pos, total) => { inputHint.textContent = pos === null ? '' : `기록 ${pos}/${total}`; inputHint.hidden = pos === null; });
  // 팀원 세션 (ticket slcode-team-agent, 사용자 2026-11-08) — kidAsks: 리더의 입력창 위 "팀원" 승인 줄, lockOver: 입력 제어 중인 팀원의 흐린 입력 상자 위 자물쇠 (paintLock·paintKids).
  // kidAsks 는 composer 밖(dock 위)에 둔다 — 리더 자신의 승인 카드가 composer 를 가려도 남는다
  const kidAsks = h('div', { class: 'kid-asks', hidden: '' });
  // 플러그인 겹침 띠 (ticket profile-plugin-conflict, 사용자 2026-12-10: 입력창 바로 위에 짧게 한 번, X 로 닫는다) — 값은 session.plugins 의 overlaps.
  // 세션마다 한 번: 닫으면 그 세션에서는 다시 보이지 않는다(화면 저장소 store). 새 세션은 겹침이 남아 있으면 다시 보인다
  const warnBar = h('div', { class: 'warnbar', hidden: '' });
  const warnKey = () => `slcode.overlapClosed.${current}`;
  function paintWarn() {
    const ovs = plugs?.overlaps ?? [];
    warnBar.hidden = !ovs.length || store.get(warnKey()) === '1';
    if (warnBar.hidden) return;
    warnBar.replaceChildren(h('div', { class: 'wtx' }, ...ovs.map((o) => h('div', {}, `Plugin conflict: ${o.text}`, o.fix ? [' · fix: ', h('code', {}, o.fix)] : null))),
      h('button', { class: 'wx', title: '닫기', 'aria-label': '닫기', onclick: () => { store.set(warnKey(), '1'); warnBar.hidden = true; } }, icon('x')));
  }
  // 입력창 위 알약 줄 (ticket slcode-sidebar-revamp) — 세션 목록과 실행 중(에이전트·팀원·background). 채우는 쪽은 paintWk.
  // 큐와 함께 composer 밖(dock 위)에 둔다 — 승인 카드가 입력창 자리에 떠도 알약이 남는다 (사용자 2026-11-29)
  const wk = h('div', { class: 'wk' });
  // background 출력 창 (사용자 2026-11-25) — 알약 줄 위에 뜬다. icon·ago 는 아래에서 정의된다
  const term = bgTerm(h, (m, p) => rpc(m, p), { icon: (n) => icon(n), ago: (ms) => ago(ms) });
  const lockOver = h('div', { class: 'lockover', hidden: '' });
  // flow 단추 — 입력창 안 '자동 승인' 옆에 글자만 (ticket slcode-composer-pill-row, 사용자 2026-12-04 후보 G: 입력창 위 알약이 너무 많았다). 채우는 쪽은 paintWk, 목록은 알약 줄 위에 열린다.
  // 입력창 안이라 승인 카드가 입력창 자리에 뜨면 함께 숨는다 (알약 줄은 남는다)
  const flowBtn = h('button', { class: 'ghost flowb', hidden: '' });
  const box = h('div', { class: 'box' }, inputHint, quoteRow, chips, h('div', { class: 'field' }, input, inputHl), h('div', { class: 'row' }, addBtn, modeBtn, modeMenu, flowBtn, h('span', { class: 'gap' }), modelBtn, modelMenu, stopBtn, sendBtn), slashMenu, filePick, lockOver);
  const composer = h('div', { class: 'composer' }, box, stat);
  const side = h('aside', { class: 'side' });
  const dock = h('div', { class: 'dock' });
  // 실행 중 표시 — 피드 맨 끝(내 요청 바로 아래)에 한 줄: 맥동 점 · 지금 하는 일 · 경과. state 가 running 일 때만, 새 항목이 와도 늘 마지막 (사용자 2026-09-30)
  // claude·codex 의 줄과 같은 꼴: ✻ 작업 중… (1m 8s · effort · esc 중단). 글리프는 claude 처럼 돌아간다
  const SPIN = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
  const busyGlyph = h('i', {}, SPIN[0]), busyWhat = h('span', { class: 'what' }), busyInfo = h('span', { class: 'info' });
  const busy = h('div', { class: 'busy', hidden: '' }, busyGlyph, busyWhat, busyInfo);
  // busySince 는 서버 시각(e.at) — 브라우저 시계와 어긋나면 음수로 시작해서, 실시간 이벤트가 올 때마다 재는 skew 로 보정한다 (2026-10-01 -2s 지적)
  let busySince = 0, busyTimer = null, busyTick = 0, skew = 0;
  // 자리: 보통은 피드 끝. 큐가 있으면 큐 바로 위 — 출력이 나오는 자리(그 위 피드의 끝)를 보인다 (사용자 2026-11-02)
  const placeBusy = () => { if (queueTray.hidden) col.append(busy); else queueTray.before(busy); };
  const setBusy = (what) => { if (what && !replaying) busyWhat.textContent = `${what}…`; };
  const fmtDur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
  const busyRefresh = () => { busyGlyph.textContent = SPIN[busyTick++ % SPIN.length]; busyInfo.textContent = `(${[fmtDur(Math.max(0, Date.now() - skew - busySince)), effortNow ? `effort ${effortNow}` : null, 'esc 중단'].filter(Boolean).join(' · ')})`; };
  function showBusy(on) {
    busy.hidden = !on;
    if (on) { placeBusy(); if (follow) feed.scrollTop = feed.scrollHeight; }
    if (on && !busyTimer) { busySince = busySince || Date.now(); busyRefresh(); busyTimer = setInterval(busyRefresh, 200); }
    if (!on && busyTimer) { clearInterval(busyTimer); busyTimer = null; busySince = 0; }
  } // 승인·질문 카드는 입력창 자리에 뜬다 — 피드에는 호출 표식만 (사용자 2026-09-30)
  // 여는 동안의 단계·경과 — 헤더 상태 칸 옆(사이드바와 무관), 화면이 다 그려지면 사라진다 (ticket slcode-boot-progress, 사용자 2026-10-17).
  // 그리기(0.1초 안팎)는 따로 안 보인다 — 칠할 틈을 주려고 쉬면 그 사이 온 실시간 이벤트가 기록보다 먼저 그려진다.
  // 그 뒤의 '시작 중' 은 첫 메시지 전 Claude Code 상태(init 이 첫 프롬프트 뒤에 온다, 실측)라 단계에 넣지 않는다
  const bootEl = h('span', { class: 'boot', hidden: '' });
  // 내보내기 결과 — 헤더 빈 자리에 잠깐 (사용자 2026-11-27). 꼴은 bootEl 과 같다
  const exportNote = h('span', { class: 'boot', hidden: '' });
  let exportNoteTimer = null;
  const flashExport = (text, err = false) => {
    exportNote.textContent = text; exportNote.classList.toggle('err', err); exportNote.hidden = false;
    clearTimeout(exportNoteTimer); exportNoteTimer = setTimeout(() => { exportNote.hidden = true; }, err ? 6000 : 3000);
  };
  let bootStage = null, bootSince = 0, bootTimer = null;
  const bootPaint = () => { bootEl.hidden = !bootStage; bootEl.textContent = bootStage ? `${bootStage}… (${fmtDur(Date.now() - bootSince)})` : ''; };
  function boot(stage) {
    if (stage && !bootStage) { bootSince = Date.now(); bootTimer = setInterval(bootPaint, 500); }
    if (!stage) { clearInterval(bootTimer); bootTimer = null; }
    bootStage = stage; bootPaint();
  }
  boot('connecting');
  // 맨 위 헤더 = 세션 이름·상태 … 설정·사이드바 버튼, 폭이 좁아도 늘 보인다 (사용자 2026-10-13). 전엔 왼쪽 레일이라 1100px 아래에서 숨었다
  // inspect 알약 — 헤더 상태 칸 옆 (ticket slcode-sidebar-revamp, 사용자 2026-11-25·27. 전엔 사이드바 '세션' 칸). 설정의 '새 세션 inspect' 를 켰거나 이 세션이 켜져 있을 때만 보인다.
  // 상태 칸과 같은 알약이고 켬·끔은 글자 밝기로만. 마우스를 올리면 지금 상태·설명·켜기/끄기 단추가 든 팝오버가 떠 누를 수 있음을 알린다.
  // 누르면 확인 창 없이 바로 바꾼다(사용자 2026-11-27 — 경고는 팝오버가 이미 보인다). 켜고 끄면 벤더를 같은 대화로 다시 띄운다(대기 중일 때만). 값은 session.changed 로 온다
  // 아이콘(답변 아래 inspect 단추와 같은 것)은 ICONS 가 만들어진 뒤에 붙인다
  // 서버는 벤더를 다시 띄운 뒤에야 session.changed 를 보내므로(0.5초쯤) 화면은 먼저 바꾼다(inspWant). 서버는 바꾸는 중의 요청을 거절하므로
  // 그사이 또 누르면 원하는 값만 바꿔 두고, 앞 요청이 끝난 뒤 서버 값과 다르면 한 번 더 보낸다. 실패하면 서버 값으로 돌아간다
  let inspWant = null, inspBusy = false;
  const flipInsp = async () => {
    if (!info) return;
    inspWant = !(inspWant ?? !!info.inspect); paintInsp();
    if (inspBusy) return;
    inspBusy = true;
    const id = current;
    try { let real = !!info.inspect; while (inspWant !== real) { real = inspWant; await rpc('session.setInspect', { id, on: real }); } }
    catch (e) { push(h('div', { class: 'meta err' }, e.message)); renderSide(); }
    finally { inspBusy = false; inspWant = null; paintInsp(); }
  };
  const inspBtn = h('button', { class: 'insp', onclick: flipInsp }, h('span', { class: 'lb' }, 'inspect'));
  const inspHead = h('b'), inspDesc = h('p'), inspAct = h('button', { class: 'act', onclick: flipInsp });
  const inspWrap = h('span', { class: 'insp-wrap', hidden: '' }, inspBtn, h('div', { class: 'insp-pop' }, inspHead, inspDesc, inspAct));
  function paintInsp() {
    inspWrap.hidden = !info || info.vendor === 'antigravity' || (!settings.inspect && !info.inspect); // inspect 는 Claude·Codex 만
    if (inspWrap.hidden) return;
    const can = info.state === 'idle' || info.state === 'starting';
    const on = inspWant ?? !!info.inspect;
    inspBtn.classList.toggle('on', on);
    inspBtn.disabled = !can;
    inspHead.textContent = `inspect ${on ? '켜짐' : '꺼짐'}`;
    inspDesc.textContent = `요청 원문을 기록합니다. ${info.vendor === 'codex' ? '켜고 끄면 Codex 를 다시 띄웁니다.' : '켜고 끄면 이전 대화의 캐시가 깨질 수 있습니다.'}${can ? '' : ' 대기 중일 때만 바꿀 수 있습니다.'}`;
    inspAct.textContent = on ? '끄기' : '켜기';
    inspAct.hidden = !can;
  }
  // raw 알약 (ticket slcode-inspect-raw-chat, 사용자 결정 2026-12-04) — inspect 알약 옆. 켜면 채팅 칸 위에 모델 API 로 보낸 요청을 그대로 덮는다 (raw.js).
  // 그리는 것은 마지막으로 끝난 턴의 요청 — 켜 둔 동안 턴이 끝나면 그 턴의 것으로 바뀐다. inspect 를 켠 적 있는 세션에만 보인다 (.inspectable). 다시 그리면(새로 고침) 꺼진다
  let rawReqOn = false, lastEnd = 0; // lastEnd: 마지막 turn.end 의 seq
  const rawReqBtn = h('button', { class: 'insp rawtg', title: '모델에 보낸 요청 그대로 보기', 'aria-pressed': 'false', onclick: () => setRawReq(!rawReqOn) }, 'raw');
  function setRawReq(on) {
    rawReqOn = on; rawReqBtn.classList.toggle('on', on); rawReqBtn.setAttribute('aria-pressed', String(on));
    if (on) rawUi.show(current, lastEnd); else rawUi.hide();
  }
  // 입력창 쪽(팀원 승인·승인 카드·입력창)은 피드 아래 칸이 아니라 피드 바닥 위에 겹쳐 놓는다 — 대화가 알약 줄 뒤를 지나 입력 상자 뒤로 들어가 사라진다 (ticket slcode-feed-fade-under-composer, 사용자 2026-11-26: 흐림 없이).
  // 겹친 높이(--below)만큼 피드 아래 여백을 두어 맨 아래의 글이 가리지 않게 하고, 스크롤바 폭(--sbw)만큼 비켜 스크롤바는 끝까지 보인다.
  // 배경색은 입력 상자(승인 카드가 떠 있으면 그 카드) 윗변에서 모서리 반지름만큼 내려온 높이(--solid)부터 — 글이 잘리는 선이 상자 뒤에 숨는다
  // side chat 의 머리 자리 (ticket slcode-dual-chat) — 화면 틀의 dual.js(웹 index.html, 카드 card.js)가 채운다
  const dualLeft = h('span', { class: 'dual-left' }), dualRight = h('span', { class: 'dual-right' });
  const below = h('div', { class: 'below' }, kidAsks, queueTray, wk, warnBar, dock, composer);
  const center = h('div', { class: 'main' }, feed, below);
  // 패널 밖을 누르면 닫는다 — 패널에서 연 창(세션 구성·활동 기록·소스 목록)과 메뉴(프로필) 안은 빼고
  el.addEventListener('pointerdown', (e) => { if (sidePeek && !side.contains(e.target) && !sideBtn.contains(e.target) && !e.target.closest('dialog, [popover]')) closePeek(); });
  el.append(
    h('header', { class: 'hdr' }, mark, nameRow, dualLeft, pill, inspWrap, rawReqBtn, bootEl, exportNote, h('span', { class: 'gap' }), dualRight, updBtn, gearBtn, sideBtn),
    center,
    side,
    settingsUi.el, prvDlg, profMenu,
  );
  root.append(el);

  const rpc = (m, p) => transport.request(m, p);
  // 활동 기록 (ticket slcode-activity-state) — 사이드바 칸과 모달, 이 화면의 사람 행동 신호
  const act = activityPanel(h, rpc, { getId: () => current, root: el, feed, input });
  el.append(act.dialog);
  // 세션 구성 (ticket slcode-sidebar-revamp) — 사이드바의 한 줄로 여는 창. 모델을 바꾸면 system prompt 를 다시 받는다
  let context = null, contextOpen = true, contextAll = false;
  function loadContext() {
    if (!current || context || info?.vendor === 'antigravity') return;
    const pending = context = { loading: true };
    const vendor = info?.vendor ?? ready?.vendor;
    // 첫 실행 전에는 목록 캐시를 채우려고 벤더를 띄우지 않는다.
    const query = ready || info?.vendorSessionId ? rpc('session.sources', { id: current }) : Promise.resolve({ memory: [] });
    query.then(({ memory }) => ({ files: memory.map(({ path, source }) => ({
      path, via: source === 'slcode' ? 'slcode' : vendor, inferred: vendor === 'codex' && source !== 'slcode',
    })) }), (e) => ({ error: e.message })).then((result) => {
      if (context === pending) { context = result; renderSide(); }
    });
  }
  const pv = previewDialog(h, rpc, () => ({ id: current, ready, context, loadContext, vendor: info?.vendor ?? ready?.vendor, key: `${current}|${modelKey}`,
    mcp: mcpList(), agentPlugins: plugs?.plugins.map((p) => p.name) ?? [], translator: opts.translator, copyBtn: (text) => iconBtn('copy', '복사', copyOf(text)), parts: { prompt: promptPart, plugins: plugPart, mcp: mcpPart }, session: sessionView, profiles: info?.locked || (info?.vendor ?? ready?.vendor) === 'antigravity' ? null : profilesNow && { ...profilesNow, want: profWant, turned }, act: { saveConfig, setProfile: switchProfile, reloadProfiles: loadProfiles } }));
  el.append(pv.dialog);
  // 스킬 미리보기 (ticket skill-hover-preview, 사용자 2026-12-09 B안) — 말풍선·입력창 맨 앞 명령에 마우스를 올리면 이름·설명·본문 전체(카드 안 스크롤)
  // 이름·설명은 commands(session.commands), 본문은 session.sources 의 SKILL.md 경로를 file.get 으로 읽는다 — 지금 디스크의 판이다(그 턴에 주입된 글이 아니다).
  // 같은 폴더에 SKILL.<언어>.md 가 있으면 제목 줄 오른쪽 탭으로 바꿔 본다(사용자 2026-12-09). 마지막에 고른 언어를 기억해 그 번역이 있는 스킬은 그 언어로 연다.
  // 번역본 인식·탭·고른 언어·본문 그리기는 플러그인 창과 같이 쓰는 skilldoc.js (사용자 2026-12-11)
  const hoverPop = h('div', { class: 'menu skillpop', popover: 'manual' });
  const langMenu = skillLangMenu(h);
  const srcCache = new Map(); // 세션 id → session.sources 약속
  const textCache = new Map(); // 파일 경로 → 본문 약속
  const langCache = new Map(); // 스킬 폴더 → [{ code, path }] 약속
  const b64utf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  function cmdOf(tok) {
    const t = tok.slice(1).toLowerCase();
    return commands.find((c) => c.name.toLowerCase() === t) ?? commands.filter((c) => shortOf(c.name.toLowerCase()) === t).at(0);
  }
  const once = (map, k, make) => { if (!map.has(k)) map.set(k, make()); return map.get(k); };
  const fileText = (p) => once(textCache, p, () => rpc('file.get', { path: p }).then((r) => b64utf8(r.data), () => null));
  async function skillOf(name) {
    const k = (await once(srcCache, current, () => rpc('session.sources', { id: current }).catch(() => null)))?.skills.find((x) => x.name === name);
    if (!k?.path) return { src: k?.source ?? null, path: null, langs: [] };
    const dir = k.path.slice(0, k.path.lastIndexOf('/'));
    const langs = await once(langCache, dir, () => rpc('file.list', { path: dir }).then((r) => r.files.flatMap((f) => { const code = skillLangOf(f.path); return code ? [{ code, path: `${dir}/${f.path}` }] : []; }), () => []));
    return { src: k.source, path: k.path, langs };
  }
  let hoverT = null, hoverOn = null, showSeq = 0, pinned = false; // pinned: 명령이나 카드 안을 누른 뒤 — 밖을 누를 때까지 마우스가 떠나도 남는다 (사용자 2026-12-09)
  async function hoverShow(span) {
    const c = cmdOf(span.textContent); if (!c) return;
    hoverOn?.classList.remove('hov'); hoverOn = span; span.classList.add('hov');
    langMenu.close();
    const head = h('div', { class: 'sk-head' }, h('span', { class: 'sk-name' }, `/${c.name}`), c.argumentHint ? h('span', { class: 'sk-hint' }, c.argumentHint) : null);
    hoverPop.replaceChildren(head, h('div', { class: 'sk-desc' }, c.description || '(설명 없음)'));
    if (!hoverPop.matches(':popover-open')) hoverPop.showPopover();
    place(span);
    const name = c.name, s = await skillOf(name);
    if (hoverOn !== span) return;
    const tabs = h('div', { class: 'sk-tabs' }), body = h('div', { class: 'sk-body' }), foot = h('div', { class: 'sk-foot' });
    if (s.langs.length) head.append(tabs);
    hoverPop.append(body, foot);
    const pick = (code) => { skillLang.set(code); show(code); };
    async function show(code, first) {
      const seq = ++showSeq, lang = s.langs.find((l) => l.code === code) ?? null, file = lang?.path ?? s.path;
      tabs.replaceChildren(...skillLangTabs(h, s.langs, lang?.code ?? null, pick, langMenu));
      const text = file ? await fileText(file) : null;
      if (hoverOn !== span || seq !== showSeq) return;
      if (text) body.innerHTML = skillBodyHtml(text, info?.cwd ?? ready?.cwd);
      else body.replaceChildren(h('div', { class: 'sk-none' }, c.kind === 'command' ? '플러그인 명령 — 본문 파일이 없습니다' : s.src === 'builtin' ? 'Claude Code 내장 — 본문을 볼 수 없습니다' : '본문을 찾지 못했습니다'));
      body.scrollTop = 0;
      foot.replaceChildren(file ? h('span', { class: 'sk-path', title: file }, file.replace(/^.*\/(plugins|skills)\//, '…/$1/')) : h('span'),
        s.path ? h('button', { class: 'sk-open', title: '세션 구성에서 열기', 'aria-label': '세션 구성에서 열기', onclick: () => { hoverHide(); pv.open('skill', `s${name}`); } }, icon('openOut')) : null);
      // 처음에만 자리를 잡는다. 탭을 바꿀 때 다시 잡으면 위에 뜬 카드가 본문 높이만큼 움직여 누르던 탭이 포인터 밑에서 빠진다 (사용자 2026-12-09) — 위 끝을 두고 화면 안에서만 늘고 준다
      if (first) place(span); else hoverPop.style.maxHeight = `${Math.min(innerHeight * 0.6, innerHeight - hoverPop.offsetTop - 8)}px`;
    }
    await show(skillLang.get(), true);
  }
  function place(span) {
    const r = span.getBoundingClientRect(), w = hoverPop.offsetWidth, ph = hoverPop.offsetHeight;
    hoverPop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    const below = r.bottom + 6 + ph < innerHeight;
    hoverPop.style.top = below ? `${r.bottom + 6}px` : `${Math.max(8, r.top - 6 - ph)}px`;
    hoverPop.style.bottom = 'auto'; hoverPop.style.maxHeight = '';
  }
  const hoverHide = () => {
    clearTimeout(hoverT); hoverOn?.classList.remove('hov'); hoverOn = null; pinned = false;
    langMenu.close(); if (hoverPop.matches(':popover-open')) hoverPop.hidePopover();
  };
  // .slash 에 들어가면 500ms 뒤 연다. 나가면 200ms 안에 카드(·언어 메뉴)로 옮겨 가지 않을 때 닫는다. 명령을 누르면 바로 열고 고정한다 (사용자 2026-12-09)
  const hoverEnter = (s) => { if (pinned) return; clearTimeout(hoverT); if (hoverOn !== s) hoverT = setTimeout(() => hoverShow(s), 500); };
  const pinOpen = (s) => { clearTimeout(hoverT); if (hoverOn !== s) hoverShow(s); pinned = true; };
  const hit = (r, e) => !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  const hoverLeave = () => { if (!pinned && (hoverOn || hoverT)) { clearTimeout(hoverT); hoverT = setTimeout(hoverHide, 200); } };
  const inPop = (t) => t?.closest?.('.skillpop, .sk-langs');
  // 카드 안을 누르면 고정, 고정된 카드는 밖을 누르면 닫는다. 언어 메뉴는 그 밖을 누르면 닫는다('…' 단추는 제 onclick 이 열고 닫는다)
  document.addEventListener('pointerdown', (e) => {
    if (!hoverPop.matches(':popover-open')) return;
    if (inPop(e.target)) { pinned = true; clearTimeout(hoverT); } else if (pinned && !hit(hoverOn?.getBoundingClientRect(), e)) return hoverHide(); // 그 명령을 다시 누른 것은 밖이 아니다
    if (langMenu.isOpen() && !e.target.closest?.('.sk-langs, .sk-more')) langMenu.close();
  }, true);
  el.addEventListener('click', (e) => { const s = e.target.closest?.('.bubble > .said > .slash'); if (s && !s.closest('.queue')) pinOpen(s); }); // 대기 말풍선은 누르면 입력창으로 돌아간다
  el.addEventListener('mouseover', (e) => {
    if (e.target === input) return; // 입력창은 아래 mousemove 가 맡는다
    const s = e.target.closest?.('.bubble > .said > .slash');
    if (s) return hoverEnter(s);
    if (inPop(e.target)) { clearTimeout(hoverT); return; }
    hoverLeave();
  });
  // 입력창: textarea 가 마우스를 받으므로 같은 자리에 그린 강조 층(inputHl)의 .slash 칸 안에 포인터가 있는지로 본다. 명령 메뉴가 떠 있거나 치는 중이면 닫는다
  input.addEventListener('mousemove', (e) => {
    const s = inputHl.querySelector('.slash'), r = s?.getBoundingClientRect();
    const on = !slashMenu.matches(':popover-open') && hit(r, e);
    if (on) s.classList.add('hov'); else if (s && hoverOn !== s) s.classList.remove('hov');
    if (on) hoverEnter(s); else hoverLeave();
  });
  input.addEventListener('click', (e) => { const s = inputHl.querySelector('.slash'); if (!slashMenu.matches(':popover-open') && hit(s?.getBoundingClientRect(), e)) pinOpen(s); });
  input.addEventListener('mouseleave', (e) => { if (!inPop(e.relatedTarget)) hoverLeave(); });
  input.addEventListener('keydown', hoverHide);
  el.append(hoverPop, langMenu.el);
  let family = null, refused = null; // 같은 가족의 세션(serve.sessions), 주소가 가리켰지만 열지 못한 세션
  let current = null, lastSeq = 0, curSeq = 0, replaying = false, info = null, ready = null, connected = false, exitNote = null;
  // 스트리밍 상태는 범위마다 — 본문(main)과 서브에이전트(부모 tool_use id)마다 따로 (2026-09-30, 작업 카드)
  let main = { col: null, textEl: null, textBuf: '', thinkEl: null, thinkBuf: '' };
  const subs = new Map(); // parent toolUseId → scope
  const tasks = new Map(); // taskId → { card, ev } 실행 중인 서브에이전트 — 사이드바 목록 (claude 의 실행 중 에이전트 표시, 사용자 2026-09-30)
  // 부모 tool_use 의 카드가 있으면 그 안에 상태 줄 + 중첩 피드를 만들어 범위로 쓴다 (task 이벤트보다 하위 이벤트가 먼저 와도 된다)
  function scopeOf(parent) {
    if (!parent) return main;
    let sc = subs.get(parent);
    if (!sc) { const d = tools.get(parent); if (!d) return main; d._task = h('div', { class: 'tstat' }); const sub = h('div', { class: 'sub' }); d._detail.append(d._task, sub); sc = { col: sub, textEl: null, textBuf: '', thinkEl: null, thinkBuf: '' }; subs.set(parent, sc); }
    return sc;
  }
  const tools = new Map(), cards = new Map(), toolParent = new Map(); // toolParent: 서브에이전트 안 도구 → 부모 Agent 도구 (승인 카드 출처)
  // 보낸 이미지의 미리보기 — 본문은 core 가 세션 폴더에 두고 turn.start 의 첨부가 sha256 으로 가리킨다. 새로 고쳐도 보인다. 받은 것은 해시별로 기억한다
  // (ticket sent-image-preview-same-name, 사용자 2026-12-17·21: 이름으로 찾던 때는 붙여넣은 이미지(모두 image.png)가 서로를 덮었다). img 는 먼저 놓아 받는 동안 높이가 바뀌지 않게
  const sentImages = new Map(); // sha256 → Promise<dataUrl | null>
  function sentChip(a) {
    if (!a.sha256) return h('span', { class: 'chip' }, a.name);
    if (!sentImages.has(a.sha256)) sentImages.set(a.sha256, rpc('session.attachment', { id: current, sha256: a.sha256 }).then((r) => `data:${a.mediaType};base64,${r.data}`, () => { sentImages.delete(a.sha256); return null; }));
    const img = h('img', { alt: '' });
    void sentImages.get(a.sha256).then((url) => { if (url) img.src = url; else img.remove(); });
    return h('span', { class: 'chip' }, img, a.name);
  }
  const usage = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  let costBase = 0, costLast = 0, costKnown = false; // SDK total_cost_usd 는 프로세스 누계 — --resume 뒤 0 부터 다시 시작하므로 줄어드는 경계에서 기준선에 합친다
  let status = null; // session.status — 브랜치·플랜 리밋·커밋하지 않은 변경. attach 와 turn.end, 요약 패널을 열 때 (폴링 없음)
  // 요약 패널의 '소스' 중 웹 (ticket slcode-side-panel-polish) — 그린 기록의 WebSearch·WebFetch. toolUseId → { seq, url, text }.
  // ponytail: 화면이 받은 기록만 센다 — 아주 긴 세션의 아직 받지 않은 앞 페이지는 빠진다. 첨부는 서버가 기록 전체에서 주는 지난 요청 목록(outline)에서
  const webSrc = new Map();
  function tally(ev) { // 사용량 누계 — 옛 턴은 그리기 전에 미리 센다
    usage.turns++;
    if (ev.usage) { usage.input += ev.usage.input; usage.output += ev.usage.output; usage.cacheRead += ev.usage.cacheRead; usage.cacheWrite += ev.usage.cacheWrite; }
    if (ev.costUsd != null) { costKnown = true; if (ev.costUsd < costLast) costBase += costLast; costLast = ev.costUsd; usage.cost = costBase + costLast; }
  }
  async function loadStatus() { if (!current) return; try { status = await rpc('session.status', { id: current }); } catch { status = null; } renderSide(); }
  // MCP 의 지금 상태 — session.ready 의 mcp 는 기동 때 것이라 실패 사유가 없다. failed 가 있을 때만 묻는다 (폴링 없음, ticket slcode-mcp-failed-path)
  let mcp = null, mcpBusy = null; // mcp: session.mcp·mcpReconnect 결과, 없으면 ready.mcp 를 그린다. mcpBusy: 다시 연결 중인 서버 이름
  // 에이전트 플러그인 (ticket slcode-agent-plugin) — 실은 빌드와 지금 설정의 빌드가 다르면 다시 싣기를 켠다. attach·turn.end 때 묻는다 (폴링 없음)
  let plugs = null, plugBusy = false; // plugs: session.plugins 결과
  // system prompt (ticket slcode-prompt-library) — 같이 묻는다. Codex·옛 core 는 거절하므로 칸을 보이지 않는다
  let sysp = null; // session.systemPrompt 결과
  let units = null; // session.units — 세션 구성 항목마다 지금 켜져 있는가·저장만 해 둔 값·이 세션만 바꾼 것 (ticket slcode-session-config-session-tab 2차)
  async function loadPlugins() {
    if (!current) return;
    const id = current;
    [plugs, sysp, units] = await Promise.all([rpc('session.plugins', { id }).catch(() => null), rpc('session.systemPrompt', { id }).catch(() => null), rpc('session.units', { id }).catch(() => null)]);
    renderSide(); paintWarn();
  }
  // 이 세션의 system prompt 바꾸기 — 새 판으로 올리거나 다른 프롬프트로. core 가 턴이 끝난 뒤 다시 뜬다(core.replaced). 그때까지 기다린다고 보인다
  let promptBusy = false;
  async function setSystemPrompt(name) {
    if (promptBusy || !current) return;
    promptBusy = true; renderSide();
    try { await rpc('session.setSystemPrompt', { id: current, name }); }
    catch (e) { promptBusy = false; push(h('div', { class: 'meta err' }, e.message)); renderSide(); }
  }
  async function reloadPlugins() {
    if (plugBusy || !current) return;
    plugBusy = true; renderSide();
    try { await rpc('session.reloadPlugins', { id: current }); } // 결과는 plugins.reloaded 이벤트로, 턴 중이면 pending 으로 기다린다
    catch (e) { push(h('div', { class: 'meta err' }, e.message)); }
    plugBusy = false; loadPlugins();
  }
  // 이 세션만 에이전트 플러그인·세션 구성 항목 바꾸기 (ticket slcode-session-config-session-tab) — 세션 구성 창의 '저장' 이 바꾼 것을 한 번에 보낸다(사용자 2026-11-30: 바로 반영하지 않는다).
  // 실을 것이 바뀌면 core 가 턴이 끝난 뒤 다시 뜬다(core.replaced). 새 목록을 받을 때까지 plugSaving. later 면 값만 남긴다('저장', 사용자 2026-12-02)
  let plugSaving = false;
  async function saveConfig({ plugins = {}, units: set = {} }, later = false) {
    if (plugSaving || !current) return false;
    plugSaving = true; renderSide();
    try {
      const p = { id: current, ...(Object.keys(plugins).length ? { plugins } : {}), ...(Object.keys(set).length ? { units: set } : {}), ...(later ? { later: true } : {}) };
      if (!(await rpc('session.setConfig', p)).replace) { await loadPlugins(); plugSaving = false; renderSide(); } // 실을 것이 같으면 값만 남는다
      return true;
    } catch (e) { plugSaving = false; push(h('div', { class: 'meta err' }, e.message)); renderSide(); return false; }
  }
  /** 세션 탭(preview.js)에 보일 값 — 이미 받은 것만 모은다 */
  function sessionView() {
    const vendor = info?.vendor ?? ready?.vendor ?? 'claude';
    const builtin = plugs?.builtin ?? [], own = plugs?.own ?? {}, profileOff = plugs?.profileOff ?? [];
    const row = (name, extra) => ({ name, own: own[name], profileOn: !profileOff.includes(name), builtin: builtin.includes(name), ...extra });
    return {
      vendor, model: (models?.provider ? modelName.replace(`${models.provider.name} · `, '') : modelName) || ready?.model || null, provider: models?.provider?.name ?? null, effort: effortNow,
      mode: modeName(info?.permissionMode ?? ready?.permissionMode ?? 'default'), profile: plugs?.profile ?? null,
      id: current, vendorSessionId: info?.vendorSessionId ?? ready?.vendorSessionId ?? null, cwd: info?.cwd ?? ready?.cwd ?? null,
      // 프롬프트 — sysp 가 없으면(Codex·Antigravity) 벤더 기본. 이 세션에서 고친 것은 아직 없다(slcode-session-config-toggle 이 더할 자리)
      prompt: sysp ? { name: sysp.current?.name ?? null, version: sysp.current?.version ?? null, latest: sysp.latest, failed: sysp.failed } : null,
      plugins: plugs ? [
        ...plugs.plugins.map((p) => row(p.name, { version: p.version, on: p.current != null, stale: p.current !== p.build, gone: p.current == null })),
        ...plugs.added.map((n) => row(n, { on: true, later: true })),
        ...(plugs.off ?? []).map((n) => row(n, { on: false }))] : null,
      units: units?.units ?? null, unitsSaved: units?.saved ?? {}, unitsOwn: units?.own ?? {}, saving: plugSaving, running: info?.state === 'running',
    };
  }
  const LATER = { instructions: '지시문', env: 'env', 'session.json': 'session.json', mcp: 'MCP', bin: 'bin', installed: '새로 설치함' };
  async function loadMcp() { if (!current || !ready?.mcp?.some((m) => m.status === 'failed')) return; try { mcp = await rpc('session.mcp', { id: current }); } catch { return; } renderSide(); }
  async function retryMcp(name) {
    if (mcpBusy) return;
    mcpBusy = name; renderSide();
    try { mcp = await rpc('session.mcpReconnect', { id: current, name }); }
    catch (e) { mcp = (mcp ?? ready.mcp).map((m) => (m.name === name ? { ...m, error: e.message } : m)); }
    mcpBusy = null; renderSide();
  }

  // 따라가기 — 바닥에 있을 때만 새 항목을 따라 내려간다. 부드러운 스크롤 도중엔 위치 측정이 틀리므로(2026-09-30 실측) 값을 재지 않고 플래그를 든다:
  // 사용자가 스크롤하면 그때 바닥 여부를 재고, 보내기·바닥 도달 때 켠다
  let follow = true;
  // 맨 아래로 버튼 (ticket slcode-scroll-nav, 사용자 2026-10-23) — 따라가기가 꺼진 동안 피드 아래 가운데(작성창·승인 카드 바로 위)에 뜬다.
  // 그 사이 실시간으로 새로 시작한 답변 말풍선(서브에이전트 안은 빼고)을 세어 '새 메시지 N' 알약으로. 알림은 이 화면 안에서만 (superlite 알림으로 보내지 않는다)
  // 바닥으로는 즉시 간다 — 부드러운 스크롤 도중의 onscroll 이 follow 를 꺼서 버튼이 깜빡이고, 그 사이 온 항목을 따라가지 않는다
  let unread = 0;
  const jumpLbl = h('span', { class: 'n' });
  const jumpBtn = h('button', { title: '맨 아래로', 'aria-label': '맨 아래로', onclick: () => toBottom() }, jumpLbl); // 화살표는 icon 정의 뒤에 붙인다
  feed.append(h('div', { class: 'jump' }, jumpBtn));
  const paintJump = () => { if (follow) unread = 0; jumpBtn.classList.toggle('on', !follow); jumpBtn.classList.toggle('hot', unread > 0); jumpLbl.textContent = unread ? `새 메시지 ${unread}` : ''; };
  // 끄는 것은 위로 갈 때만 — 바닥으로 부드럽게 내려가는 도중의 위치(큰 도구 카드가 붙은 직후 등)로 끄면 버튼이 깜빡이고 그 사이 온 답변을 '새 메시지' 로 센다 (2026-10-23 실측)
  let lastTop = 0;
  feed.onscroll = () => {
    if (!feed.clientHeight) return; // 숨은 카드(display:none) — 높이가 모두 0 이라 바닥으로 읽혀 올려 둔 자리의 따라가기가 켜진다
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80) follow = true; else if (feed.scrollTop < lastTop) follow = false;
    lastTop = feed.scrollTop; paintJump();
  };
  const toBottom = () => { follow = true; jump(feed.scrollHeight); paintJump(); };
  const atBottom = () => follow;
  function push(node, sc = main) { const stick = atBottom(); node.dataset.seq = curSeq; (sc.col ?? col).append(node); if (!sc.col) runStep(sc, node); if (!busy.hidden && !replaying) placeBusy(); if (stick && !replaying) feed.scrollTop = feed.scrollHeight; return node; }
  // tool 숨기기 (ticket slcode-tool-run-collapse, 사용자 2026-12-04) — 켜 두면 본문 피드에서 도구·생각 줄만 이어진 구간을 'Tools (N)' 상자 하나로 접는다. 서브에이전트 피드(Agent 카드 안)는 묶지 않는다.
  // 구간의 도구 줄이 둘째로 올 때 상자를 만들고 그때까지의 줄을 옮겨 담는다. 다른 항목(글·승인 카드·알림 등)이 오면 구간이 끝난다. 훅 알림(.hk-note·.hk-ctx)은 구간을 끊지 않고 제 도구 옆에 남는다.
  // 아이콘은 렌치(사용자 2026-12-04, 모르는 도구 줄과 같다). 머리 줄은 마지막(실행 중이면 지금) 도구의 이름·인자, 실패가 섞이면 끝에 빨간 글자. 펼치면 상자 안에 지금 줄 그대로 (사용자 결정: 후보 B·E1·R1, 도구 2개부터).
  // 상자 자신에는 running·ok·err 를 달지 않는다 — .tool.running summary .ic 같은 규칙이 안의 줄에도 걸린다
  function runStep(st, node) {
    if (!settings.hideTools) return;
    if (node.matches('.hk-note, .hk-ctx')) { if (st.run?.box) st.run.box._inner.append(node); return; }
    if (!node.matches('details.tool:not(.run), details.thinking')) { st.run = null; return; }
    const r = st.run ??= { first: node, tools: 0, box: null };
    if (r.box) { r.box._inner.append(node); paintRun(r.box); return; }
    if (node.matches('.tool')) r.tools++;
    if (r.tools < 2) return;
    const box = runBox(); box.dataset.seq = r.first.dataset.seq;
    const range = []; for (let n = r.first; n; n = n.nextElementSibling) { if (n !== busy) range.push(n); if (n === node) break; }
    r.first.before(box); box._inner.append(...range); r.box = box; paintRun(box);
  }
  function runBox() {
    const name = h('span', { class: 'name' }), arg = h('span', { class: 'arg' }), fail = h('span', { class: 'fail', hidden: '' }), inner = h('div', { class: 'inner' });
    const d = h('details', { class: 'tool run' }, h('summary', {}, h('span', { class: 'ic' }, icon('wrench')), name, arg, fail), inner);
    Object.assign(d, { _inner: inner, _name: name, _arg: arg, _fail: fail });
    return d;
  }
  function paintRun(box) {
    const all = box._inner.querySelectorAll(':scope > .tool'), on = box._inner.querySelectorAll(':scope > .tool.running'), errs = box._inner.querySelectorAll(':scope > .tool.err');
    const cur = on[on.length - 1] ?? all[all.length - 1], sum = cur?.querySelector(':scope > summary');
    box._name.textContent = `Tools (${all.length})`;
    box._arg.textContent = sum ? `${sum.querySelector('.name')?.textContent ?? ''}  ${sum.querySelector('.arg')?.textContent ?? ''}` : '';
    box._fail.textContent = errs.length === 1 ? errs[0].querySelector(':scope > summary > .fail')?.textContent ?? '실패' : `실패 ${errs.length}`;
    box._fail.hidden = !errs.length;
    box.classList.toggle('live', on.length > 0);
  }
  /** 설정이 바뀌었다 — 그려 둔 피드를 풀고(끄면) 처음부터 다시 묶는다(켜면). 본문의 이어지는 구간 상태도 새로 잡는다 */
  function regroup() {
    for (const c of [older, liveCol]) {
      for (const b of c.querySelectorAll(':scope > .tool.run')) b.replaceWith(...b._inner.children);
      const st = {};
      for (const n of [...c.children]) if (n !== busy) runStep(st, n);
      if (c === liveCol) main.run = st.run ?? null;
    }
    if (follow) jump(feed.scrollHeight);
  }
  // 생각 블록이 끝났다(같은 자리에 글·도구가 오거나 턴이 끝났다) — superlite 카드면 번역 단추를 붙인다. 흐르는 중에는 붙이지 않는다 (ticket slcode-thinking-translate,
  // 사용자 2026-11-20). 끝난 블록은 놓아서 그 뒤에 오는 생각은 새 블록이 된다 — 단추가 든 원문이 바뀌지 않게
  function endThink(sc) {
    const d = sc.thinkEl;
    if (d && opts.translator) d._sum.append(translateButton({ text: sc.thinkBuf, body: d._t, translate: opts.translator.translate, keep: keepAt, before: () => { d.open = true; } }));
    sc.thinkEl = null; sc.thinkBuf = '';
  }
  // 도구 앞에서도 글은 닫힌다. 턴·서브에이전트가 끝날 때까지 쓰던 마지막 답에만 단추를 붙인다.
  function endText(sc = main) {
    endThink(sc);
    const t = sc.textEl;
    t?.classList.remove('streaming');
    sc.textEl = null; sc.textBuf = '';
    return t;
  }
  function answerActions(t, ...extra) {
    t._acts = acts(iconBtn('copy', '복사', copyOf(t._text)), rawBtn(), ...quoteBtns(t._text), ...extra);
    placeLinks(t);
  }
  // 원문 보기 (ticket slcode-response-raw-toggle, 사용자 2026-11-10) — 어느 응답의 버튼이든 이 채팅(화면 하나 = 세션 하나)의 모든 응답을 함께 바꾼다.
  // 켜 둔 동안 새로 오는 응답도 원문으로 그린다. 글꼴은 그대로 두고 마크다운만 그리지 않는다. 다시 그리면(새로 고침·이어받기) 꺼진다
  let rawMode = false;
  const rawTitle = () => (rawMode ? '마크다운으로 보기' : '원문 보기');
  // 링크 태그(web/links.js, ticket reply-link-buttons)는 글에서 빼고 맨 아래 단추 줄로 — 동작 단추 줄 바로 위. 원문 보기는 태그째 보이고 단추 줄이 없다.
  // 스트리밍 중 델타마다 다시 그리므로 주소·이름이 같으면 단추 줄을 그대로 둔다(호버·펼친 메뉴가 끊기지 않게)
  function paintText(t, text) {
    t._text = text;
    const { text: body, links } = rawMode ? { text, links: [] } : extractLinks(text);
    if (rawMode) { t._segs = null; t.replaceChildren(h('pre', { class: 'rawtext' }, text)); } else paintSegs(t, body);
    const key = JSON.stringify(links);
    if (t._links?.key !== key) { t._links?.remove(); t._links = links.length ? Object.assign(linkRow(links), { key }) : null; }
    placeLinks(t);
  }
  function placeLinks(t) {
    if (t._links) t.append(t._links);
    if (t._acts) t.append(t._acts);
  }
  // 옅은 테두리 칩, 아이콘만 강조색 (사용자 2026-12-13 — 시안 k·m 중 Gemini Neon 이 고른 m). 앞 LINKS_SHOWN 개는 바로, 나머지는 '+N' 메뉴(펼쳐도 답 높이가 늘지 않는다)
  const LINKS_SHOWN = 3;
  function linkItem({ href, label }, withPath) {
    const l = linkTarget(href, info?.cwd ?? ready?.cwd), web = /^https?:/.test(href), name = label || linkLabel(href);
    const kids = [icon(web ? 'globe' : 'file'), h('span', { class: 'n' }, name), withPath ? h('span', { class: 'p' }, web ? href.replace(/^https?:\/\//, '') : href) : null];
    return l ? h('a', { class: 'lk', href: l.href, 'data-open': l.open, target: '_blank', rel: 'noopener' }, ...kids) : h('span', { class: 'lk bad', title: href }, ...kids);
  }
  function linkRow(links) {
    const rest = links.length - LINKS_SHOWN, row = h('div', { class: 'links' }, ...links.slice(0, LINKS_SHOWN).map((x) => linkItem(x, false)));
    if (rest <= 0) return row;
    const menu = h('div', { class: 'menu' }, ...links.slice(LINKS_SHOWN).map((x) => linkItem(x, true)));
    const more = h('details', { class: 'more' }, h('summary', {}, `+${rest}`, icon('chevron')), menu);
    // 아래에 자리가 없으면(피드 맨 아래 답 — 입력창이 피드 위에 떠서 가린다) 위로 연다
    more.ontoggle = () => { if (!more.open) return; more.classList.remove('up'); more.classList.toggle('up', menu.getBoundingClientRect().bottom > Math.min(feed.getBoundingClientRect().bottom, composer.isConnected ? composer.getBoundingClientRect().top : Infinity) - 8); };
    row.append(more);
    return row;
  }
  // 답 글을 조각(글·그림, visual.js splitVisuals)으로 그린다 (ticket slcode-inline-visuals). 스트리밍 중 델타마다 다시 그리므로 바뀐 조각만 갈아 끼운다 —
  // 앞의 그림(특히 html iframe)을 옮기거나 다시 만들면 처음부터 다시 그려진다. 글 조각은 감싸지 않고 노드를 그대로 둔다(.assistant > :first-child 등의 여백 규칙)
  function paintSegs(t, text) {
    const cwd = info?.cwd ?? ready?.cwd, segs = splitVisuals(text);
    if (!segs.some((s) => s.kind)) { t._segs = null; t.innerHTML = renderMarkdown(text, cwd); return; }
    if (!t._segs) t.replaceChildren();
    const old = t._segs ?? [], cur = [];
    segs.forEach((s, i) => {
      const key = s.kind ? (s.done ? `v:${s.kind}:${s.src}` : `p:${s.kind}`) : `m:${s.md}`; // 닫히기 전 그림은 글이 늘어도 같은 '그리는 중' 카드
      if (old[i]?.key === key) { cur.push(old[i]); return; }
      const tp = document.createElement('template');
      if (!s.kind) tp.innerHTML = renderMarkdown(s.md, cwd);
      const nodes = s.kind ? [visualCard(s)] : [...tp.content.childNodes];
      const at = old.slice(i).flatMap((o) => o.nodes)[0] ?? [t._links, t._acts].find((n) => n?.parentNode === t) ?? null; // 빈 글 조각은 노드가 없다 — 뒤 조각의 첫 노드 앞에, 맨 끝 조각은 링크·동작 단추 줄 앞에
      for (const n of nodes) t.insertBefore(n, at);
      for (const n of old[i]?.nodes ?? []) n.remove();
      cur.push({ key, nodes });
    });
    for (const o of old.slice(segs.length)) for (const n of o.nodes) n.remove();
    t._segs = cur;
  }
  // 누른 버튼은 다시 그린 뒤에도 화면의 같은 높이에 남는다 (사용자 2026-11-10, 번역 단추 2026-11-21) — 위아래 글의 길이가 바뀐 만큼 스크롤을 옮기고,
  // 바닥 따라가기는 정확히 바닥일 때만 남긴다 — 손으로 내린 것이 아니라 80px 여유를 두지 않는다. 남기면 짧은 대화에서 처음 스크롤 막대가 생길 때
  // ResizeObserver 가 바닥으로 보내 단추가 움직인다
  function keepAt(b0, fn) {
    const y0 = b0.getBoundingClientRect().top;
    fn();
    jump(feed.scrollTop + b0.getBoundingClientRect().top - y0);
    follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 1; paintJump();
  }
  function toggleRaw(e) {
    keepAt(e.currentTarget, () => {
      rawMode = !rawMode; el.classList.toggle('rawmode', rawMode);
      for (const t of el.querySelectorAll('.assistant')) if (t._text != null) paintText(t, t._text);
      for (const b of el.querySelectorAll('.acts .rawbtn')) { b.title = rawTitle(); b.setAttribute('aria-label', rawTitle()); b.setAttribute('aria-pressed', rawMode); }
    });
  }
  function rawBtn() { const b = iconBtn('raw', rawTitle(), toggleRaw); b.classList.add('rawbtn'); b.setAttribute('aria-pressed', rawMode); return b; }
  // 훅 실행 하나 — 아무 일도 안 했으면 흔적 없음. 알림(message)은 대상 아래 제 줄(응답처럼), 추가 컨텍스트는 대상 아래 '겹 +N'(누르면 펼침),
  // 도구 훅의 block·ask·allow·updateInput 은 카드 표시 + 카드 안 사유, 실패·경고는 빨간 줄. 플러그인·이벤트·파일·시간은 title(호버)로만.
  // 대상: 도구 이벤트는 그 도구 카드, UserPromptSubmit·턴 안의 SessionStart(/clear) 는 이 턴의 내 요청, 나머지는 피드 끝 (Claude TUI 의 '⎿ … says:' 자리)
  // 세션을 열 때 돈 SessionStart(턴 밖, ticket slcode-session-open-notice 사용자 2026-11-01)는 피드 끝 — 첫 메시지 전에는 프로필 고르기 바로 아래에 대화 너비로,
  // 첫 메시지 뒤에는 대화 첫 줄로 남는다. 턴 없이 core 가 다시 뜨면(session.opened — 첫 메시지 전 프로필·벤더 바꾸기, 보내지 않고 닫았다 다시 열기) 앞서 그린 것은 지운다
  function hookRun(ev) {
    const who = `${ev.plugin} · ${ev.event} · ${ev.src.split('/').pop()} · ${ev.ms}ms`;
    const opening = ev.event === 'SessionStart' && !main.inTurn;
    const mark = (n) => { if (opening && n) (main.openNodes ??= []).push(n); return n; };
    if (ev.outcome !== 'ok') mark(push(h('div', { class: 'meta err', title: who }, `${ev.plugin} 훅 실패: ${ev.outcome === 'timeout' ? '시간 초과' : (ev.error ?? '').split('\n')[0]}`)));
    for (const w of ev.warnings) mark(push(h('div', { class: 'meta err', title: who }, `${ev.plugin} 훅: ${w}`)));
    const fx = ev.effects;
    const card = ev.toolUseId ? tools.get(ev.toolUseId) : null;
    const anchor = card ?? (/^(UserPromptSubmit|SessionStart)$/.test(ev.event) && !opening && main.turnEl?.isConnected ? main.turnEl : null);
    // message 마다 한 줄 — 아이콘·색(tone)은 플러그인이 목록 안에서 고른 것(ticket slcode-session-open-notice, 사용자 2026-11-02 옅은 배경). messages 가 없는 옛 기록은 message 한 줄
    const note = () => { for (const m of ev.messages ?? (ev.message ? [{ text: ev.message }] : [])) mark(hookAfter(anchor, h('div', { class: `hk-note${m.tone ? ` t-${m.tone}` : ''}`, title: who }, h('span', { class: 'ic' }, icon(NOTE_ICONS[m.icon] ?? 'bell')), h('span', { class: 't' }, m.text)))); };
    if (opening) note(); // 열 때는 알림 줄이 먼저, 추가 컨텍스트(겹 +N)는 그 아래
    if (fx?.context.length) mark(hookContext(anchor, fx.context, ev.event, who));
    if (card && fx) {
      const marks = [...new Set([...fx.block.map(() => 'block'), ...fx.ask.map(() => 'ask'), ...fx.allow.map(() => 'allow'), ...(fx.updateInput ? ['updateInput'] : []), ...fx.stop.map(() => 'stop')])];
      const why = [...fx.ask, ...fx.allow, ...fx.stop].filter(Boolean); // block 사유는 도구 결과(오류)에 이미 나온다
      if (marks.length) card.querySelector('summary').append(h('span', { class: `hk-mark${fx.block.length ? ' block' : ''}`, title: who }, marks.join(', ')));
      if (why.length) card._detail.append(h('div', { class: 'hk-why', title: who }, why.join('\n')));
    } else if (fx && (fx.block.length || fx.stop.length)) mark(push(h('div', { class: 'meta', title: who }, [...fx.block, ...fx.stop].filter(Boolean).join(' · ') || (fx.block.length ? 'block' : 'stop'))));
    if (!opening) note();
  }
  // 에이전트 플러그인 명령 (ticket slcode-agent-plugin-command) — 친 명령은 보통 내 메시지와 같은 말풍선(사용자 2026-11-02), 그 아래 알림 줄과 보관한 컨텍스트(겹 +N, 펼치면 글).
  // 보관분을 붙인 턴(attached)은 그 턴의 내 요청 아래 겹 +N 에 '/명령' 출처로 더한다. 실패·경고는 빨간 줄, 실패(outcome 이 ok 가 아닌 것)는 말풍선도 흐리게 (ticket slcode-command-failed-dimmed)
  function commandRun(ev, at, live) {
    if (ev.phase === 'attached') { if (main.turnEl?.isConnected) for (const x of ev.items) hookContext(main.turnEl, [x.text], `/${x.name}`, `${x.plugin} · /${x.name}`); return; }
    const who = `${ev.plugin} · /${ev.name} · ${ev.ms}ms`;
    const line = push(h('div', { class: `user${ev.outcome !== 'ok' ? ' failed' : ''}` }, h('div', { class: 'bubble', title: who }, said(`/${ev.name}${ev.args ? ` ${ev.args}` : ''}`))));
    if (ev.outcome !== 'ok') push(h('div', { class: 'meta err', title: who }, `/${ev.name} 실패: ${ev.outcome === 'timeout' ? '시간 초과' : (ev.error ?? '').split('\n')[0]}`));
    for (const w of ev.warnings) push(h('div', { class: 'meta err', title: who }, `/${ev.name}: ${w}`));
    for (const m of ev.messages ?? []) hookAfter(line, h('div', { class: `hk-note${m.tone ? ` t-${m.tone}` : ''}`, title: who }, h('span', { class: 'ic' }, icon(NOTE_ICONS[m.icon] ?? 'bell')), h('span', { class: 't' }, m.text)));
    // flow 를 시작한 명령(내장 /roleas worker, ticket slcode-builtin-orchestrate) — 보관분이 flow 진입 글이면 겹 +N 대신 말풍선 아래 진입 카드
    const enters = ev.context.map((t) => { const en = FLOW_ENTER.exec(t); return en && flowEnter(en[1], en[2], live); });
    for (const f of enters.filter(Boolean)) {
      const c = flowCard(new Date(at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      c._paint(f);
      hookAfter(line, h('div', { class: 'flowunder' }, c));
      flowShow(c);
      main.flowOpen = f.halt ? null : c;
      if (!f.halt) flowFill();
    }
    const rest = ev.context.filter((_, i) => !enters[i]);
    if (rest.length) hookContext(line, rest, `/${ev.name} · 다음 메시지에 붙음`, who);
    if (ev.cleared) push(h('div', { class: 'meta', title: who }, `/${ev.name} 이 보관한 컨텍스트를 지웠습니다`));
  }
  /** 대상(과 그 뒤에 이미 붙은 훅 줄들) 바로 뒤에 둔다 — 대상이 없으면 피드 끝 */
  function hookAfter(anchor, node) {
    if (!anchor) return push(node);
    let at = anchor; while (at.nextElementSibling?.matches('.hk-note, .hk-ctx')) at = at.nextElementSibling;
    node.dataset.seq = curSeq; at.after(node); return node;
  }
  /** 추가 컨텍스트 — 대상 아래 '겹 +N' 한 줄, 같은 대상이면 개수만 는다. 펼치면 '추가 컨텍스트' 제목 + 글 + from <이벤트> */
  function hookContext(anchor, texts, event, who) {
    const inUser = anchor?.matches('.user');
    let box = inUser ? anchor.querySelector(':scope > .hk-ctx') : anchor?.nextElementSibling?.matches('.hk-ctx') ? anchor.nextElementSibling : null;
    if (!box) {
      const n = h('span', { class: 'n' }), body = h('div', { class: 'body', hidden: '' }, h('div', { class: 'hd' }, '추가 컨텍스트'));
      const btn = h('button', { class: 'tg', type: 'button' }, h('span', { class: 'ic' }, icon('layers')), n);
      btn.onclick = () => { body.hidden = !body.hidden; btn.classList.toggle('on', !body.hidden); };
      box = h('div', { class: `hk-ctx${inUser ? '' : ' left'}` }, btn, body); box._n = n; box._body = body; box._count = 0;
      if (inUser) anchor.append(box); else hookAfter(anchor, box);
    }
    for (const t of texts) box._body.append(h('div', { class: 'it' }, h('div', { class: 'tx' }, t), h('div', { class: 'from', title: who }, `from ${event}`)));
    box._count += texts.length; box._n.textContent = `+${box._count}`;
    box.querySelector('.tg').title = `추가 컨텍스트 ${box._count}개`;
    return box;
  }
  // 답변 시작으로 (ticket slcode-scroll-nav, 사용자 2026-10-24) — 턴의 마지막 말풍선 아이콘 줄(복사 옆)에만, 누르면 그 턴의 응답 첫 항목
  // (내 요청 바로 아래 — 글·생각·도구 카드 무엇이든)이 화면 맨 위로. 턴 안에서 도구 사이로 쪼개진 마지막 말풍선의 처음이 아니다.
  // 말풍선마다 두는 안은 프로토타입으로 비교하고 뺐다. 즉시 간다 — 부드럽게 올라가는 도중 앞 턴이 붙으면 엉뚱한 곳에 멈춘다
  const toTop = (node) => jump(feed.scrollTop + node.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12);
  const startBtn = (node) => iconBtn('top', '답변 시작으로', () => toTop(node));
  // 말풍선 아래 아이콘 줄 (ChatGPT 꼴, 사용자 2026-09-27) — 복사, (사용자 턴엔) 돌아가기 = claude 의 Esc-Esc: 답변만 / 코드만 / 둘 다
  /* 아이콘(ICONS)은 Lucide(https://lucide.dev)의 것이거나 그 꼴을 따른 것이다. 일부(plus·copy·chevron 등)는 Lucide 가 Feather 에서 가져온 것이다.
   *
   * ISC License
   *
   * Copyright (c) 2026 Lucide Icons and Contributors
   *
   * Permission to use, copy, modify, and/or distribute this software for any
   * purpose with or without fee is hereby granted, provided that the above
   * copyright notice and this permission notice appear in all copies.
   *
   * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
   * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
   * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
   * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
   * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
   * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
   * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
   *
   * The MIT License (MIT) (for the icons derived from the Feather project)
   *
   * Copyright (c) 2013-present Cole Bemis
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE.
   */
  const ICONS = {
    quote: '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>', // lucide quote — 채팅에 인용 (ticket slcode-dual-chat)
    quoteDual: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/><path d="m8 9 3 3-3 3"/>', // lucide panel-right + 화살 — 사이드챗에 인용 (짝 칸으로)
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    raw: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>', // lucide code — 원문 보기 (ticket slcode-response-raw-toggle)
    up: '<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>',
    down: '<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>',
    top: '<path d="M5 3h14"/><path d="m18 13-6-6-6 6"/><path d="M12 7v14"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    flow: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>', // lucide workflow
    chevron: '<path d="M6 9l6 6 6-6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', // lucide link — 답 맨 아래의 링크 (ticket reply-link-buttons)
    passed: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>', // lucide circle-check — flow 목록의 지난 스크립트 (ticket slcode-flow-status-line)
    failed: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>', // lucide circle-x
    panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
    summary: '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><circle cx="5.5" cy="5" r="2.2"/><circle cx="5.5" cy="12" r="2.2"/><circle cx="5.5" cy="19" r="2.2"/>', // 요약 패널 단추 (ticket slcode-side-panel-polish)
    chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>', // lucide message-circle — 요약 패널의 사이드 채팅
    // 권한 모드 — lucide hand·shield-check·shield-alert (사용자 2026-10-24)
    hand: '<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
    shieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    shieldAlert: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    // 상태 아이콘 — claude 상태줄의 📁🌿⌛📦·비용(작성창 아래)·💻(사이드바 위) 자리, 외곽선만 — lucide 꼴
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    fork: '<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    hash: '<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3 8 21"/><path d="M16 3l-2 18"/>', // lucide hash — 사이드바의 세션 id
    cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
    coin: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    check: '<path d="M5 12l5 5L20 7"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', // 입력 제어 중인 팀원의 자물쇠 (ticket slcode-team-agent)
    download: '<path d="M12 4v12"/><path d="M6 11l6 6 6-6"/><path d="M5 20h14"/>',
    openOut: '<path d="M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"/><path d="m21 3-9 9"/><path d="M15 3h6v6"/>', // square-arrow-out-up-right
    x: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
    inspect: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/><path d="m16 16-1.9-1.9"/>',
    rewind: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    retry: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    // 훅 — 알림(bell)·추가 컨텍스트(layers: 대화에 쌓인 한 겹), lucide (ticket slcode-agent-plugin-hooks, 사용자 2026-10-30)
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    // 훅 알림이 고를 수 있는 아이콘(NOTE_ICONS) — lucide flag·info·triangle-alert·circle-check·star·zap·shield (ticket slcode-session-open-notice, 사용자 2026-11-02)
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    triangleAlert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    circleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    circleStop: '<circle cx="12" cy="12" r="10"/><rect x="9" y="9" width="6" height="6" rx="1"/>', // lucide circle-stop — 중지한 flow
    star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    // 도구 줄 아이콘(tools.js TOOL_ICONS) — lucide, 비슷한 도구는 한 모양 (ticket slcode-tool-card-polish, 사용자 2026-11-25)
    term: '<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>', // lucide terminal
    file: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/>', // lucide file
    pen: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>', // lucide pencil
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>', // lucide search
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>', // lucide globe
    listChecks: '<path d="M13 5h8"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/>', // lucide list-checks
    bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>', // lucide bot
    circleHelp: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>', // lucide circle-help
    plug: '<path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/>', // lucide plug
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>', // lucide wrench
  };
  /** hook.message() 의 icon(slcode-plugin hookApi.MESSAGE_ICONS) → ICONS 이름 */
  const NOTE_ICONS = { bell: 'bell', flag: 'flag', info: 'info', alert: 'triangleAlert', check: 'circleCheck', star: 'star', zap: 'zap', shield: 'shield' };
  // 벤더 로고 (ticket slcode-sidebar-revamp, 사용자 2026-11-25) — 세션 목록 행의 벤더 표지와 사이드바의 벤더 세션 id 줄에만 쓴다(Orca·Paseo 처럼). 모양·색은 바꾸지 않는다.
  // Claude: simple-icons 16.38.1 claude.svg (CC0, 상표는 Anthropic), OpenAI: @lobehub/icons-static-svg 1.106.0 openai.svg (MIT, 상표는 OpenAI). Codex 세션은 OpenAI 로고
  // Antigravity 는 상표 로고 대신 단순한 모양 하나 (ticket slcode-antigravity-vendor)
  const LOGOS = {
    antigravity: 'M12 2 2.5 21h4.2L12 10.4 17.3 21h4.2z',
    claude: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z',
    codex: 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z',
  };
  const logo = (vendor) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', `lg ${vendor}`); s.innerHTML = `<path${vendor === 'codex' ? ' fill-rule="evenodd"' : ''} d="${LOGOS[vendor] ?? LOGOS.claude}"/>`; return s; };
  // 머리 줄 하네스 아이콘 (ticket slcode-card-vendor-icon·session-relation-badge, 사용자 2026-12-12) — 세션 이름 앞에 세션 목록과 같은 LOGOS. custom 프로바이더는 벤더 토글과 같은 플러그.
  // 오른쪽 아래 관계 배지(사용자 후보 4J)는 리더가 띄운 팀원(parent.kind child)만 — 입력 제어가 켜져 있으면 서브에이전트(아래 쐐기), 아니면 팀원(이중 막대). 화면에서 끊은 서브에이전트는
  // 입력 제어가 꺼져 팀원이 된다. detached 는 parent 가 없고, 복제·짝에는 달지 않는다. 배지 둘레는 mask 로 파낸다 — 웹은 한 문서에 세션 화면이 여러 개라 mask id 를 화면마다 따로.
  // 카드·탭 아이콘(플러그인 icons/*.svg, views/session.js applyIcon)도 같은 모양·규칙이다 — 바꾸면 같이
  const BADGE = { sub: 'M14.6 14.5h7.8c1 0 1.5 1.1 1 1.9l-3.9 6.2c-.5.8-1.5.8-2 0l-3.9-6.2c-.5-.8 0-1.9 1-1.9z', team: 'M15.1 14.5h6.8a1.6 1.6 0 0 1 0 3.2h-6.8a1.6 1.6 0 0 1 0-3.2zM15.1 20.3h6.8a1.6 1.6 0 0 1 0 3.2h-6.8a1.6 1.6 0 0 1 0-3.2z' };
  const REL_NAME = { sub: '서브에이전트', team: '팀원' };
  const markId = () => `vm${Math.random().toString(36).slice(2, 10)}`;
  const relOf = () => (info.parent?.kind === 'child' ? (info.team?.inputControl ? 'sub' : 'team') : null);
  /** 하네스 아이콘 svg — 머리 줄(mark)과 사이드챗 집중 전환 단추(화면 틀의 vendorMark)가 같은 모양을 쓴다. mask id 는 그릴 때마다 새로 */
  function markSvg() {
    const v = info?.vendor;
    if (!v) return null;
    const custom = !!info.provider, rel = relOf(), id = markId();
    const body = custom ? `<path transform="scale(1.5)" d="${VENDOR_ICON.custom}"/>` : `<path${v === 'codex' ? ' fill-rule="evenodd"' : ''} d="${LOGOS[v] ?? LOGOS.claude}"/>`;
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', custom ? 'custom' : v);
    s.innerHTML = rel ? `<mask id="${id}"><rect width="24" height="24" fill="#fff"/><path d="${BADGE[rel]}" stroke="#000" stroke-width="3.6" stroke-linejoin="round"/></mask><g mask="url(#${id})">${body}</g><path class="bd" d="${BADGE[rel]}"/>` : body;
    return s;
  }
  function paintMark() {
    const s = markSvg();
    mark.hidden = !s;
    opts.onMark?.(); // 화면 틀이 전환 단추의 아이콘을 다시 그린다
    if (!s) return;
    mark.replaceChildren(s);
    const v = info.vendor, rel = relOf();
    const leader = rel && family?.sessions.find((x) => x.id === info.parent.id);
    mark.title = [info.provider ? models?.provider?.name ?? info.provider : VENDOR_NAME[v], rel ? `${REL_NAME[rel]} · 리더: ${leader ? famName(leader) : info.parent.id}` : null].filter(Boolean).join(' · ');
  }
  const icon = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = ICONS[name]; return s; };
  inspBtn.prepend(icon('inspect'));
  const iconBtn = (name, title, onclick) => h('button', { class: 'ico', title, 'aria-label': title, onclick }, icon(name));
  const acts = (...btns) => h('div', { class: 'acts' }, ...btns);
  // 인용 단추 (ticket slcode-dual-chat) — 이 대화의 입력창에, 짝이 있는 화면(웹의 side chat)이면 짝의 입력창에도
  // 다른 칸 인용의 이름은 받는 칸 — 사이드챗 칸에서는 메인으로 간다 (사용자 2026-12-13, Gemini Neon 문구 검수)
  const otherQuote = () => (info?.parent?.kind === 'pair' ? '메인에 인용' : '사이드챗에 인용');
  const quoteBtns = (text) => [iconBtn('quote', '채팅에 인용', () => addQuote(text)), iconBtn('quoteDual', otherQuote(), () => opts.dual.quote(current, text))];
  // 도구 줄 (ticket slcode-tool-card-polish, 사용자 2026-11-25) — 도구 아이콘(실행 중 깜박)·화면 이름·인자 한 줄, 실패면 줄 오른쪽 끝에 빨간 'exit N'·'실패'. 다른 MCP 는 흐린 '서버 · ' 뒤에 도구.
  // 펼치면 아는 도구는 정돈된 입력(tools.js toolView), 오른쪽 위 단추로 JSON 원문(입력·결과 라벨)과 오간다. 모르는 도구는 JSON 그대로. input 이 없으면(task 카드) 입력 칸이 없다
  function toolCard(name, arg = '', ic = toolIcon(name)) {
    const t = toolName(name), detail = h('div', { class: 'detail' }), preview = h('span', { class: 'arg' }, arg);
    const d = h('details', { class: 'tool running' }, h('summary', {}, h('span', { class: 'ic' }, icon(ic)),
      h('span', { class: 'name' }, t.server ? h('span', { class: 'srv' }, `${t.server} · `) : null, t.name), preview), detail);
    d._detail = detail;
    d._arg = preview;
    return d;
  }
  // 완료 때 입력이 바뀌어도 카드의 펼침 상태와 훅·하위 도구는 그대로 둔다.
  function toolInput(d, name, input) {
    const detail = d._detail, arg = toolArg(name, input);
    if (d._tool) detail.querySelectorAll(':scope > :is(.rawtg, .tv, .raw)').forEach((n) => n.remove());
    d._tool = { name, input };
    d._arg.textContent = arg;
    if (input === undefined || (name === 'WebSearch' && !arg)) return;
    const view = toolView(h, name, input);
    d.classList.toggle('quiet', !!view?.quiet);
    const raw = h('div', { class: 'raw' }, h('div', { class: 'lbl' }, '입력'), h('pre', {}, JSON.stringify(input, null, 2)));
    if (view) {
      const tg = h('button', { class: 'rawtg', title: 'JSON 원문', 'aria-label': 'JSON 원문', 'aria-pressed': String(detail.classList.contains('showraw')), onclick: () => tg.setAttribute('aria-pressed', detail.classList.toggle('showraw')) }, icon('raw'));
      detail.prepend(tg, h('div', { class: 'tv' }, ...view.nodes), raw);
    } else detail.prepend(raw);
  }
  function webSource(id, d) {
    const { name, input } = d._tool;
    if (name !== 'WebSearch' && name !== 'WebFetch') return;
    const text = name === 'WebFetch' ? input?.url : d._arg.textContent;
    if (!text) return;
    webSrc.set(id, { seq: Number(d.dataset.seq), url: input.url, text });
    if (replaying) return;
    if (el.classList.contains('side-open')) renderSide();
    if (srcDlg.open) openSources();
  }
  function editName() {
    if (!current) return;
    const inp = h('input', { class: 'title-edit', value: info?.title ?? '', placeholder: DEFAULT_NAME });
    nameRow.replaceChildren(inp); inp.focus(); inp.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      nameRow.replaceChildren(title, pencil);
      const v = inp.value.trim() || null;
      if (!save || v === (info?.title ?? null)) return;
      setTitle(v);
      try { await rpc('session.rename', { id: current, title: v }); } catch { setTitle(info?.title); } // 확정은 session.changed 가 준다
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void finish(true); } else if (e.key === 'Escape') void finish(false); });
    inp.addEventListener('blur', () => void finish(true));
  }
  const pencil = iconBtn('pencil', '이름 바꾸기', editName);
  title.addEventListener('dblclick', editName);
  nameRow.append(pencil);
  sendBtn.append(icon('up')); addBtn.append(icon('plus')); stopBtn.append(icon('stop')); modelBtn.append(icon('chevron')); modeBtn.prepend(modeIco); modeBtn.append(icon('chevron')); sideBtn.append(icon('summary')); gearBtn.append(icon('gear')); jumpBtn.prepend(icon('down'));
  // 보낼 게 없거나(빈 입력·첨부 없음) 세션이 끝났으면 보내기 버튼을 비활성처럼 (사용자 2026-09-27)
  // 실행 중엔 보내기 자리에 중단 (사용자 2026-10-09) — 입력이나 첨부가 생기면 다시 보내기, 작업 중에도 보낼 수 있으므로
  const canSend = () => {
    const empty = !input.value.trim() && !pendingFiles.length && !pendingQuotes.length;
    sendBtn.disabled = !current || input.disabled || empty;
    const stop = busyNow && empty;
    stopBtn.style.display = stop ? '' : 'none'; sendBtn.style.display = stop ? 'none' : '';
  };
  // 클립보드 API 는 https·localhost 에서만 있고 iframe 은 clipboard-write 권한도 필요하다 — 없으면 execCommand 로 (http://IP 로 열 때, 2026-09-27)
  // 모달(showModal) 안에서는 바깥이 inert 라 textarea 를 그 dialog 안에 둔다 (inspect 모달의 블록 복사)
  async function copyText(text, host = document.body) {
    try { if (navigator.clipboard) { await navigator.clipboard.writeText(text); return true; } } catch {}
    const ta = h('textarea', { style: 'position:fixed;top:0;left:0;opacity:0' }); ta.value = text; host.append(ta); ta.select();
    try { return document.execCommand('copy'); } finally { ta.remove(); }
  }
  const copyOf = (text) => async (e) => { const b = e.currentTarget; const ok = await copyText(text, b.closest('dialog') ?? document.body); b.replaceChildren(icon(ok ? 'check' : 'x')); setTimeout(() => b.replaceChildren(icon('copy')), 1200); };
  const runRewind = (seq, text) => rpc('session.rewind', { id: current, seq }).then(() => { hist.reset(); input.value = text; input.oninput(); input.focus(); });
  function rewindBtn(seq, text) {
    const row = acts(iconBtn('copy', '복사', copyOf(text)), iconBtn('rewind', '이 턴으로 되돌리기', () => ask()));
    function ask() {
      const orig = [...row.children]; // 취소는 원래 버튼을 되돌린다 — 새 줄의 버튼을 옮겨 오면 그 버튼은 떨어진 줄을 고쳐 먹통이 된다
      const go = () => runRewind(seq, text).catch((e) => push(h('div', { class: 'meta err' }, e.message)));
      row.replaceChildren(h('span', { class: 'q' }, '이 턴으로 되돌리기:'),
        h('button', { class: 'ghost', onclick: go }, '되돌리기'), h('button', { class: 'ghost', onclick: () => row.replaceChildren(...orig) }, '취소'));
    }
    return row;
  }
  // inspect (ticket slcode-inspect-proxy, 사용자 결정 2026-10-18) — 턴 마지막 응답 아래 '복사' 옆 버튼이 그 턴 동안 나간 API 호출 모달(inspect.js)을 연다.
  // 버튼은 inspect 를 한 번이라도 켠 세션에서만 보인다 (.inspectable). 응답 글이 없는 턴(오류·중단)은 버튼만 한 줄로
  const inspectUi = inspectDialog(h, rpc, () => status?.context?.max ?? null, (text) => iconBtn('copy', '복사', copyOf(text)), store,
    () => ({ vendor: info?.vendor ?? ready?.vendor, mcp: mcpList(), agentPlugins: plugs?.plugins.map((p) => p.name) ?? [] }));
  el.append(inspectUi.el);
  const rawUi = rawView(h, rpc, () => ({ vendor: info?.vendor ?? ready?.vendor, mcp: mcpList(), agentPlugins: plugs?.plugins.map((p) => p.name) ?? [] }));
  center.insertBefore(rawUi.el, below);
  // 복제 (ticket slcode-session-fork, 사용자 결정 2026-11-07) — 응답 아래 버튼은 그 응답까지, /fork 는 끝난 턴까지 전체. 복제본은 같은 폴더의 별도 세션이고
  // 만들면 그리로 간다: 카드는 플러그인이 이 카드 옆에 그 카드를 연다(slcode.goto), 웹은 serve 가 띄운 복제본 화면으로
  let forking = false;
  async function fork(seq) {
    if (forking || !current) return;
    forking = true;
    const note = push(h('div', { class: 'notice' }, '복제 중…'));
    try {
      const { id } = await rpc('serve.fork', { id: current, ...(seq != null ? { seq } : {}) });
      if (viaHost) hostPost({ type: 'slcode.goto', target: id });
      else if (opts.navigate) { await loadFamily(); opts.navigate(id); } else location.assign(`s/${encodeURIComponent(id)}`);
    } catch (e) { push(h('div', { class: 'meta err' }, `복제하지 못했습니다: ${e.message}`)); }
    finally { note.remove(); forking = false; }
  }
  const forkBtn = (endSeq) => iconBtn('fork', '이 응답까지 복제', () => fork(endSeq));
  // 세션 내보내기 모달 (ticket slcode-session-bundle, 사용자 2026-11-27) — 이름·경로 두 칸, serve 머신의 그 폴더에 쓴다(브라우저 다운로드 없음). 결과는 헤더에 잠깐(flashExport).
  // 이름 기본값은 serve.exportName('<세션 이름>.slsession', 있으면 -1·-2…) — 경로를 바꾸면 이름을 손대지 않았을 때만 그 폴더 기준으로 다시.
  // 경로는 폴더 자동완성(file.complete): 입력이 멈추고 COMPLETE_WAIT 뒤에 묻고, COMPLETE_TIMEOUT 을 넘기거나 늦게 온 옛 답은 버린다. ↑↓ 고르기, Tab·Enter 채우기
  const COMPLETE_WAIT = 150, COMPLETE_TIMEOUT = 1000;
  const expName = h('input', { spellcheck: 'false', autocomplete: 'off', oninput: () => { expNameTouched = true; } });
  const expDir = h('input', { spellcheck: 'false', autocomplete: 'off' });
  const expErr = h('p', { class: 'err', hidden: '' });
  const expGo = h('button', { class: 'primary', onclick: () => void doExport() }, '내보내기');
  const expDirs = h('div', { class: 'menu slash dirs', popover: 'manual' });
  const expDlg = h('dialog', { class: 'confirm export', onclose: () => hideDirs() },
    h('h2', {}, '세션 내보내기'),
    h('label', {}, h('span', {}, '이름'), expName),
    h('label', {}, h('span', {}, '경로'), expDir),
    expErr,
    h('div', { class: 'btns' }, h('button', { onclick: () => expDlg.close() }, '취소'), expGo),
    expDirs);
  closeOnBackdrop(expDlg);
  el.append(expDlg);
  let expNameTouched = false, expTimer = null, dirSeq = 0, nameSeq = 0, dirItems = [], dirSel = -1;
  const inTime = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), COMPLETE_TIMEOUT))]);
  const showErr = (msg) => { expErr.textContent = msg ?? ''; expErr.hidden = !msg; };
  function hideDirs() { clearTimeout(expTimer); dirSeq++; dirItems = []; dirSel = -1; if (expDirs.matches(':popover-open')) expDirs.hidePopover(); }
  function paintDirs() {
    if (!dirItems.length) { if (expDirs.matches(':popover-open')) expDirs.hidePopover(); return; }
    expDirs.replaceChildren(...dirItems.map((d, i) => h('button', { class: 'item', 'aria-selected': String(i === dirSel), onmousedown: (e) => { e.preventDefault(); pickDir(d); } },
      h('span', { class: 'name' }, `${d.slice(0, -1).split('/').pop()}/`))));
    if (!expDirs.matches(':popover-open')) expDirs.showPopover();
    const r = expDir.getBoundingClientRect();
    Object.assign(expDirs.style, { left: `${r.left}px`, top: `${r.bottom + 4}px`, minWidth: `${r.width}px` });
    expDirs.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }
  async function completeDir() {
    const seq = ++dirSeq, v = expDir.value;
    if (!v.startsWith('/')) { dirItems = []; paintDirs(); return; }
    try { const r = await inTime(rpc('file.complete', { path: v })); if (seq !== dirSeq) return; dirItems = r.dirs; dirSel = -1; paintDirs(); } catch { if (seq === dirSeq) { dirItems = []; paintDirs(); } }
  }
  async function suggestName() {
    const seq = ++nameSeq;
    if (expNameTouched || !expDir.value.startsWith('/')) return;
    try { const r = await inTime(rpc('serve.exportName', { id: current, dir: expDir.value })); if (seq === nameSeq && !expNameTouched) expName.value = r.name; } catch {}
  }
  const dirChanged = () => { showErr(null); clearTimeout(expTimer); expTimer = setTimeout(() => { void completeDir(); void suggestName(); }, COMPLETE_WAIT); };
  function pickDir(d) { expDir.value = d; expDir.focus(); dirChanged(); }
  expDir.addEventListener('input', dirChanged);
  expDir.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== expDir) hideDirs(); }, 0));
  expDir.addEventListener('keydown', (e) => {
    const open = dirItems.length > 0;
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); dirSel = e.key === 'ArrowDown' ? (dirSel + 1 < dirItems.length ? dirSel + 1 : -1) : (dirSel < 0 ? dirItems.length - 1 : dirSel - 1); paintDirs(); } // -1 은 고르지 않음
    else if (open && e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); pickDir(dirItems[Math.max(dirSel, 0)]); }
    else if (open && e.key === 'Enter' && dirSel >= 0) { e.preventDefault(); pickDir(dirItems[dirSel]); }
    else if (open && e.key === 'Escape') { e.preventDefault(); hideDirs(); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void doExport(); }
  });
  expName.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void doExport(); } });
  async function exportSession() {
    if (!current) return;
    expNameTouched = false; expName.value = ''; expDir.value = ''; showErr(null); hideDirs();
    expDlg.showModal();
    try { const r = await rpc('serve.exportName', { id: current }); if (!expDir.value) expDir.value = r.dir; if (!expNameTouched) expName.value = r.name; } catch (e) { showErr(e.message); }
    expName.focus(); expName.setSelectionRange(0, Math.max(0, expName.value.lastIndexOf('.slsession')));
  }
  async function doExport() {
    hideDirs(); showErr(null); expGo.disabled = true;
    try {
      const { path: p } = await rpc('serve.export', { id: current, dir: expDir.value, name: expName.value.trim() });
      expDlg.close();
      const cwd = info?.cwd ?? ready?.cwd;
      flashExport(`export as ${cwd && p.startsWith(`${cwd}/`) ? `./${p.slice(cwd.length + 1)}` : p}`);
    } catch (e) { showErr(e.message); }
    finally { expGo.disabled = false; }
  }
  const inspectBtn = (endSeq) => { const b = iconBtn('inspect', '이 턴의 API 호출 보기', () => inspectUi.open(current, endSeq)); b.classList.add('insp'); return b; };
  const syncInspect = () => el.classList.toggle('inspectable', info?.inspect != null);
  // 메시지 턴 — 내부적으로는 사용자 턴이지만 화면은 사용자 말풍선이 아니라 왼쪽의 봉투 카드 (프로토타입, 사용자 2026-09-27).
  // 본문은 src/mail.ts formatMail 꼴 (MAIL_RE 는 그 정규식의 사본): <slcode-message id from name kind at [via] [re]>\n본문\n</slcode-message> 를 빈 줄로 이은 것.
  // via 는 실제로 넘긴 쪽 — outside 면 "세션 밖에서 보냄", 세션 id 면 "실제 발신" (ticket slcode-p2p-messaging, 2026-10-19).
  // 2026-10-19 전의 턴은 옛 머리말 "[mail <id> from <세션 id> (<제목>) at <iso> kind=<kind> re=<id>]\n답장: …" (OLD_HEAD)
  const MAIL_RE = /<slcode-message ([^>]*)>\n([\s\S]*?)\n<\/slcode-message>/g;
  const OLD_HEAD = /^\[mail (\S+) from (\S+)(?: \((.*?)\))? at (\S+) kind=(\S+)(?: re=(\S+))?\]\n(?:답장: [^\n]*\n)?/;
  const unattr = (v) => v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  function mailParts(text) {
    const parts = [...text.matchAll(MAIL_RE)].map((m) => {
      const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], unattr(x[2])]));
      return { from: a.name || a.from || '?', at: a.at || '', kind: a.kind || 'message', via: a.via || '', body: m[2].replaceAll('<\\/slcode-message', '</slcode-message') };
    });
    if (parts.length) return parts;
    return text.split(/\n\n(?=\[mail )/).map((chunk) => { const m = chunk.match(OLD_HEAD); return m ? { from: m[3] || m[2], at: m[4], kind: m[5], via: '', body: chunk.slice(m[0].length) } : { from: '?', at: '', kind: 'message', via: '', body: chunk }; });
  }
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  // 메시지 한 통 — 도구 카드와 같은 틀 (ticket mail-card-at-consume, 사용자 2026-12-06 안 A): 접힌 한 줄에 보낸 이·본문 첫 줄·시각, 펼치면 본문 전체.
  const envelope = (m) => h('details', { class: 'tool envelope' },
    h('summary', {}, h('span', { class: 'ic' }, icon('mail')), h('span', { class: 'name' }, m.from), h('span', { class: 'arg' }, m.body.trim().split('\n')[0]),
      m.kind !== 'message' ? h('span', { class: 'kind' }, m.kind) : null, h('span', { class: 'at' }, when(m.at))),
    h('div', { class: 'detail' }, m.via ? h('div', { class: 'via' }, m.via === 'outside' ? '세션 밖에서 보냄' : `실제 발신 ${m.via}`) : null, h('div', { class: 'body' }, m.body)));
  function mailCard(text, seq) {
    const parts = mailParts(text).map((m) => ({ m, f: m.kind === 'flow' ? parseFlowMail(m.body) ?? parseToolText(m.body) : null }));
    // flow 결과 — 그 명령 아래의 열린 카드를 같은 내용으로 굳히고, 도착한 자리에도 카드를 둔다(앞 카드는 접힌다, 사용자 2026-11-29 안 2)
    const arrived = (f, m) => {
      // 5분이 지나 메시지로 온 tool 결과 — 열어 둔 카드를 굳히고 도착한 자리에도 둔다 (ticket slcode-flow-next-tool)
      if (f.tool) {
        const t = main.toolOpen;
        if (t && t._f.name === f.name) { t._paint(f, m.body); main.toolOpen = null; main.toolCall = null; }
        const c = flowToolCard(when(m.at)); c._paint(f, m.body);
        return c;
      }
      const open = main.flowOpen;
      if (open && open._f.flow === f.flow) { open._paint(f, m.body); main.flowOpen = null; }
      const c = flowCard(when(m.at)); c._paint(f, m.body); flowShow(c);
      if (f.back) flowBack(f.back, c);
      return c;
    };
    return h('div', { class: `mail${parts.every((p) => p.f) ? ' flowmail' : ''}` }, ...parts.map(({ m, f }) => f ? arrived(f, m) : envelope(m)), rewindBtn(seq, text));
  }
  // flow 메시지 카드 (ticket slcode-flow-team-node, 사용자 2026-11-29 프로토타입 안 A) — src/flow.ts trailText 의 꼴을 읽는다(꼴을 바꾸면 같이).
  // GitHub Actions 의 step 처럼 지나온 단계를 한 줄씩: 스크립트는 성공·실패 아이콘·명령·걸린 시간, 누르면 출력 파일을 줄 번호와 함께 아래에 펼친다(실패는 처음부터 펼침).
  // 팀원 판정은 고른 선과 그 인자(이유)를 아래에. 끝에 지금 노드의 안내 — 나가는 선은 보이지 않는다(에이전트가 고른다, 사용자 2026-11-30). 꼴이 맞지 않으면 봉투 그대로
  const FLOW_HEAD = /^flow (\S+)(?:: \[(\S+)\] took (\S+)(.*)| entered at \[(\S+)\])$/;
  // 조건 노드는 exit 대신 yes·no (src/flow.ts trailText, 사용자 2026-12-03 — 아니오는 실패로 보이지 않는다)
  const FLOW_RUN = /^\[(\S+)\] (.*) → (exit (-?\d+)|killed by .*|yes|no) in (\d+s|\d+m \d+s) \(output: (.*)\)$/;
  const FLOW_MATE = /^\[(\S+)\] teammate (?:(\S+) )?\((\S+)\) took (\S+)(.*) in (\d+s|\d+m \d+s)$/;
  // 스택 (ticket slcode-flow-stack) — 맨 위가 끝나 바깥 flow 로 돌아온 줄, 바깥이 기다린다는 꼬리 줄
  const FLOW_BACK = /^Back in flow (\S+) at \[(\S+)\]\.$/;
  const FLOW_OUTER = /^When \S+ ends or is left, flow \S+ resumes at \[\S+\]\.$/;
  // tool 결과 (ticket slcode-flow-next-tool, 사용자 2026-12-04) — src/flow.ts toolText 의 꼴. 머리 줄, 단계 줄(FLOW_RUN), 줄인 단계, 마지막 출력 끝, 끝 줄
  const TOOL_HEAD = /^flow (\S+): \[(\S+)\] used tool (\S+)(.*)$/;
  const TOOL_END = /^tool \S+ (?:(passed) in \d+ steps?|(failed) at \[\S+\]|stopped after \d+ steps, the (limit) of one call)\.$/;
  // flow 진입 표시 (ticket slcode-team-new-flow, 사용자 2026-11-30) — src/flow.ts enterText 의 꼴. flow enter 의 출력과 team new --flow 팀원의 첫 메시지.
  // 도구 결과는 잘려 올 수 있어 닫는 태그가 없어도 읽는다. 뒤(rest)는 팀원 첫 메시지의 지시
  const FLOW_ENTER = /^<slcode-flow-enter:([^>\s]+)>\n([\s\S]*?)(?:\n<\/slcode-flow-enter:\1>(?:\n\n([\s\S]*))?|$)/;
  /** 진입 글 → 카드의 꼴. live 면 방금 들어간 것 — 잘린 안내·선은 view 에서 */
  function flowEnter(name, inner, live) {
    let m;
    if (FLOW_HEAD.test(inner.split('\n')[0])) return flowDone(inner, live); // 처음 노드가 동기 노드였다
    if ((m = /^flow \S+ entered at \[(\S+)\]\. slcode runs/.exec(inner))) return { flow: name, from: m[1], steps: [] };
    if (!(m = /^\[(\S+)\] (?:main|teammate)(?:\n|$)/.exec(inner))) return null;
    const f = parseFlowMail(`flow ${name} entered at [${m[1]}]\n${inner}`), v = flowView;
    if (f && live && v?.flow === name && v.node === m[1] && v.state === 'waiting') f.halt = { kind: 'node', node: v.node, guide: v.guide };
    return f;
  }
  /** 동기 노드만 지나 멈춘 결과 — 메시지와 같은 꼴(src/flow.ts trailText)이 도구 결과로 왔다 (ticket slcode-builtin-orchestrate, 사용자 결정 2026-12-01).
   *  도구 결과는 400자에서 잘리므로 live 면 지나온 길과 멈춘 노드는 방금 받은 view(멈춘 순간의 방송은 trail 을 싣는다)에서 */
  function flowDone(text, live) {
    const f = parseFlowMail(text), v = flowView;
    if (!f || !live || v?.flow !== f.flow || v.trail?.from !== f.from) return f;
    f.steps = trailSteps(v.trail);
    if (v.state === 'waiting' && v.kind === 'agent') f.halt = { kind: 'node', node: v.node, guide: v.guide };
    return f;
  }
  // 인자는 JSON 한 줄 (src/flow.ts argText, 사용자 결정 2026-12-03) — 읽지 못하면 없는 것으로
  const flowArgs = (s) => { try { const o = JSON.parse(s.trim() || '{}'); return o && typeof o === 'object' ? Object.entries(o) : []; } catch { return []; } };
  function parseFlowMail(body) {
    const lines = body.split('\n'), head = FLOW_HEAD.exec(lines[0]);
    if (!head) return null;
    const steps = [];
    let i = 1;
    for (let m; i < lines.length; i++) {
      const l = lines[i];
      if ((m = FLOW_RUN.exec(l))) { const ans = m[3] === 'yes' || m[3] === 'no' ? m[3] : undefined; steps.push({ node: m[1], command: m[2], ok: m[4] === '0' || !!ans, ans, end: m[3], dur: m[5], log: m[6], tail: [] }); }
      else if ((m = FLOW_MATE.exec(l))) steps.push({ node: m[1], as: m[2], exit: m[4], args: flowArgs(m[5]), dur: m[6] });
      else if (l.startsWith('  ') && steps.at(-1)?.tail) steps.at(-1).tail.push(l.slice(2));
      else break;
    }
    const rest = lines.slice(i), b = rest.findIndex((l) => FLOW_BACK.test(l));
    // 맨 위가 끝나 돌아온 바깥 flow — 그 노드의 안내 (ticket slcode-flow-stack)
    const back = b < 0 ? undefined : (() => { const m = FLOW_BACK.exec(rest[b]); return { flow: m[1], node: m[2], halt: flowHalt(rest.slice(b + 1)) }; })();
    return { flow: head[1], from: head[2] ?? head[5], exit: head[3], steps, halt: flowHalt(b < 0 ? rest : rest.slice(0, b)), back };
  }
  /** tool 결과 글 → tool 카드의 꼴 {tool: true, flow, from, name, args, steps, result: passed|failed|limit|null}. 잘린 글(도구 결과 400자)이면 끝 줄이 없어 result 가 null */
  function parseToolText(body) {
    const lines = String(body).split('\n'), head = TOOL_HEAD.exec(lines[0]);
    if (!head) return null;
    const steps = [];
    let result = null;
    for (let i = 1, m; i < lines.length; i++) {
      const l = lines[i];
      if ((m = FLOW_RUN.exec(l))) { const ans = m[3] === 'yes' || m[3] === 'no' ? m[3] : undefined; steps.push({ node: m[1], command: m[2], ok: m[4] === '0' || !!ans, ans, end: m[3], dur: m[5], log: m[6], tail: [] }); }
      else if ((m = /^… (\d+) steps$/.exec(l))) steps.push({ skip: +m[1] });
      else if (l.startsWith('  ') && steps.at(-1)?.tail) steps.at(-1).tail.push(l.slice(2));
      else if ((m = TOOL_END.exec(l))) result = m[1] ?? m[2] ?? m[3];
    }
    return { tool: true, flow: head[1], from: head[2], name: head[3], args: flowArgs(head[4]), steps, result };
  }
  /** view.call → tool 카드의 꼴 — 도는 중이면 result 가 없고 live 에 지금 단계 */
  function callTool(v) {
    const c = v.call;
    return { tool: true, flow: v.flow, from: c.from, name: c.tool, args: Object.entries(c.args), steps: trailSteps({ steps: c.steps }),
      result: c.ok === undefined ? null : c.limit ? 'limit' : c.ok ? 'passed' : 'failed',
      live: c.ok === undefined && v.run ? { node: v.run.log.replace(/^.*\/\d+-(.+)\.log$/, '$1'), text: '실행 중', since: v.run.startedAt } : undefined };
  }
  /** 멈춘 곳 — src/flow.ts flowText 의 꼴. 바깥 flow 가 기다린다는 꼬리 줄은 뺀다 */
  function flowHalt(lines) {
    const rest = lines.filter((l) => !FLOW_OUTER.test(l)), now = /^\[(\S+)\] (main|teammate)$/.exec(rest[0] ?? '');
    if (now) {
      const x = rest.findIndex((l) => /^(Next|Tools) \(.*\):$/.test(l));
      return { kind: 'node', node: now[1], guide: rest.slice(1, x < 0 ? undefined : x).join('\n') };
    }
    if (/^\[\S+\] flow \S+ ended\.$/.test(rest[0] ?? '')) return { kind: 'ended' };
    return { kind: 'other', text: rest.join('\n').replace(/^\[\S+\] blocked: /, '') };
  }
  /** 스크립트 출력 — 처음 펼칠 때 파일을 읽는다. 못 읽으면(카드 화면 등) 메시지에 실린 출력 끝 */
  function flowLog(s) {
    const box = h('div', { class: 'flog' });
    const fill = (lines) => box.replaceChildren(...(lines.length ? lines : ['(출력 없음)']).map((l) => h('div', {}, l || ' ')));
    const href = fileLink(s.log).href;
    if (!href) fill(s.tail);
    else fetch(href).then((r) => (r.ok ? r.text() : Promise.reject())).then((t) => fill(t.replace(/\n$/, '').split('\n')), () => fill(s.tail));
    return box;
  }
  /** 막힌 까닭 — 에이전트용 영어 글을 알약 목록(flowNow)과 같은 말로. 모르는 꼴이면 '사용자에게 알려라' 꼬리만 떼고 그대로 */
  function blockedText(t) {
    const mate = /^could not start the teammate of (\S+): (.*?) Tell the user/.exec(t);
    if (mate) return `${mate[1]} 의 팀원을 띄우지 못했습니다: ${mate[2]}`;
    return t.replace(/ Tell the user; only slcode flow leave ends this flow\.$/, '');
  }
  // 카드 하나 — _paint(f, body) 로 다시 그린다. f 는 parseFlowMail 의 꼴에 live(지금 도는 것 {node, text, since?})를 더한 것, halt 가 없으면 아직 가는 중. body 는 에이전트가 받은 원문(있을 때만 <> 단추).
  // 머리 줄을 누르면 접는다 — 접힌 머리는 글 없이 맨 오른쪽 표시 하나: 통과 체크·실패 빨간 글자·중지·멈춤·도는 점 (사용자 2026-11-29)
  function flowCard(at) {
    const el = h('div', { class: 'fcard' });
    el._paint = (f, body) => {
      el._f = f; el._body = body;
      const rows = f.steps.map((s) => {
        if (!s.log) {
          const why = s.args.map(([k, v]) => h('div', { class: 'why' }, k === 'reason' ? `“${v}”` : `${k}: ${v}`));
          return [h('div', { class: 'fst mate' }, h('span', { class: 'chev' }), icon('bot'), h('span', { class: 'nd' }, s.node), h('span', { class: 'cmd' }, `팀원 ${s.as ?? ''} · ${s.exit} 선택`), h('span', { class: 'dur' }, s.dur)), ...why];
        }
        // next 길의 스크립트 노드는 ok·fail 모두 갈 곳이 있다(flowDef) — 0 아닌 종료도 갈림길이다
        return flowRunRow(s, 1, true);
      });
      if (f.live) rows.push(flowLiveRow(f.live));
      const x = f.halt;
      const now = !x ? null : x.kind === 'node'
        ? h('div', { class: 'fnow' }, h('div', { class: 'lbl' }, h('span', { class: 'dot' }), '지금 ', h('b', {}, x.node)),
          x.guide ? h('div', { class: 'guide' }, x.guide) : null)
        : x.kind === 'ended' ? h('div', { class: 'fnow' }, h('div', { class: 'lbl ok' }, icon('circleCheck'), `flow ${f.flow} 가 끝났습니다`))
        : x.kind === 'stopped' ? h('div', { class: 'fnow' }, h('div', { class: 'lbl' }, icon('circleStop'), `flow ${f.flow} 를 ${x.node} 에서 중지했습니다`))
        : h('div', { class: 'fnow' }, h('div', { class: 'lbl warn' }, icon('triangleAlert'), '멈춤'), h('div', { class: 'guide' }, blockedText(x.text)));
      // 맨 위가 끝나거나 멈춰 돌아온 바깥 flow — 이 카드 안에 그 노드의 안내 (ticket slcode-flow-stack, 사용자 2026-11-29 후보 B)
      const bk = f.back;
      const backEl = !bk ? null : h('div', { class: 'fnow fback' }, h('div', { class: 'lbl' }, icon('flow'), h('b', {}, bk.flow), ' 의 ', h('b', {}, bk.node), ' 로 돌아왔습니다'),
        bk.halt.kind === 'node' && bk.halt.guide ? h('div', { class: 'guide' }, bk.halt.guide) : null);
      const mark = !x ? (f.live ? h('span', { class: 'mk' }, h('span', { class: 'rd' })) : null)
        : x.kind === 'stopped' ? h('span', { class: 'mk', title: '중지됨' }, icon('circleStop'))
        : x.kind === 'other' ? h('span', { class: 'mk warn', title: '멈춤' }, icon('triangleAlert'))
        : h('span', { class: 'mk ok', title: x.kind === 'ended' ? '끝남' : `${x.node} 에서 메인 차례` }, icon('circleCheck'));
      // 에이전트가 받은 원문 — 머리 줄 오른쪽 <> 단추로만 (응답의 원문 보기와 같은 아이콘, 사용자 2026-11-29)
      const raw = body ? h('pre', { class: 'raw' }, body) : null;
      if (raw) raw.hidden = true;
      const rawB = raw ? iconBtn('raw', '에이전트가 받은 글 보기', () => { raw.hidden = !raw.hidden; rawB.setAttribute('aria-pressed', !raw.hidden); }) : null;
      rawB?.setAttribute('aria-pressed', false);
      el.replaceChildren(...[
        h('div', { class: 'fhd', onclick: (e) => { if (!e.target.closest('button')) el.classList.toggle('fold'); } },
          icon('flow'), f.back ? h('span', { class: 'fout' }, `${f.back.flow} ›`) : null, h('b', {}, `flow ${f.flow}`),
          h('span', { class: 'dim' }, f.exit ? `· ${f.from} 에서 ${f.exit} 이후` : '· 시작'), h('span', { class: 'at' }, at), mark, rawB),
        rows.length ? h('div', { class: 'fsts' }, rows.flat()) : null, now, backEl, raw].filter(Boolean));
    };
    return el;
  }
  /** 스크립트 단계 한 줄 — 누르면 출력을 펼친다, 실패는 처음부터 펼침. times 는 같은 노드가 이어 돈 횟수(tool 의 반복, ×N).
   *  routed 는 0 아닌 종료가 on.fail 의 갈 곳으로 이어졌다는 것 — 실패가 아니라 갈림길이라 조건 노드의 아니오처럼 회색으로, 펼치지 않는다.
   *  실패는 진행이 멈춘 것뿐이다: tool 에서 갈 곳 없이 끝난 단계 (사용자 2026-12-04) */
  function flowRunRow(s, times = 1, routed = false) {
    let log = null;
    const branch = s.ans || (routed && !s.ok);
    const row = h('div', { class: `fst run ${branch ? 'cond' : s.ok ? 'pass' : 'fail'}`, onclick: () => {
      row.classList.toggle('open');
      if (!log) row.after(log = flowLog(s));
      log.hidden = !row.classList.contains('open');
    } }, h('span', { class: 'chev' }, icon('chevron')), icon(branch ? 'flow' : s.ok ? 'passed' : 'failed'), h('span', { class: 'nd' }, s.node), times > 1 ? h('span', { class: 'ans' }, `×${times}`) : null, h('span', { class: 'cmd' }, s.command),
      s.ans ? h('span', { class: 'ans' }, s.ans === 'yes' ? '예' : '아니오') : s.ok ? null : h('span', { class: branch ? 'ans' : 'bad' }, s.end), h('span', { class: 'dur' }, s.dur));
    if (s.ok || branch) return [row];
    row.classList.add('open');
    return [row, log = flowLog(s)];
  }
  function flowLiveRow(lv) { return [h('div', { class: 'fst live' }, h('span', { class: 'chev' }), h('span', { class: 'rd' }), h('span', { class: 'nd' }, lv.node), h('span', { class: 'cmd' }, lv.text), lv.since ? h('span', { class: 'dur' }, since(lv.since)) : null)]; }
  // tool 카드 (ticket slcode-flow-next-tool, 사용자 2026-12-04 — GitHub Actions 검사 목록 모달처럼) — 머리 줄에 tool 이름과 부른 노드, 그 아래 결과 한 줄(모두 통과·실패·한도),
  // 단계마다 한 줄(같은 노드가 같은 결과로 이어 돌면 한 줄에 ×N). 노드 안내는 그리지 않는다 — 같은 노드에 남았다. f 는 parseToolText·callTool 의 꼴
  function flowToolCard(at) {
    const el = h('div', { class: 'fcard tcard' });
    el._paint = (f, body) => {
      el._f = f; el._body = body;
      const groups = [];
      for (const s of f.steps) {
        const g = groups.at(-1);
        if (g && !s.skip && !g.s.skip && g.s.node === s.node && g.s.ok === s.ok && g.s.ans === s.ans) { g.n++; g.s = s; } else groups.push({ s, n: 1 });
      }
      const res = f.result ?? (f.ok === false ? 'failed' : f.ok === true ? 'passed' : null);
      // 빨간 실패는 tool 이 갈 곳 없이 끝난 마지막 단계뿐 — 그 앞의 0 아닌 종료는 on.fail 로 이어진 갈림길 (사용자 2026-12-04). 잘린 카드는 마지막 단계가 보이지 않는다
      const rows = groups.map((g, i) => g.s.skip ? [h('div', { class: 'fst' }, h('span', { class: 'chev' }), h('span', { class: 'cmd' }, `… ${g.s.skip}단계`))]
        : flowRunRow(g.s, g.n, f.cut || !(i === groups.length - 1 && res === 'failed')));
      if (f.live) rows.push(flowLiveRow(f.live));
      const n = f.steps.reduce((a, s) => a + (s.skip ?? 1), 0), bad = [...f.steps].reverse().find((s) => s.log && !s.ok);
      const count = f.cut ? ' · 앞 단계만 보임' : ` · ${n}단계`;
      const sum = res === 'passed' ? h('div', { class: 'lbl ok' }, icon('circleCheck'), `모두 통과${count}`)
        : res === 'failed' ? h('div', { class: 'lbl err' }, icon('failed'), `실패${bad && !f.cut ? ` · ${bad.node} ${bad.end}` : ''}${count}`)
        : res === 'limit' ? h('div', { class: 'lbl warn' }, icon('triangleAlert'), `한 번에 돌 수 있는 ${n}단계에 닿아 멈춤`)
        : h('div', { class: 'lbl' }, h('span', { class: 'rd' }), `실행 중 · ${n}단계 끝남`);
      const mark = res === 'passed' ? h('span', { class: 'mk ok', title: '모두 통과' }, icon('circleCheck'))
        : res === 'failed' ? h('span', { class: 'mk bad' }, bad && !f.cut ? `${bad.node} ${bad.end}` : '실패')
        : res === 'limit' ? h('span', { class: 'mk warn', title: '한도' }, icon('triangleAlert')) : h('span', { class: 'mk' }, h('span', { class: 'rd' }));
      const raw = body ? h('pre', { class: 'raw' }, body) : null;
      if (raw) raw.hidden = true;
      const rawB = raw ? iconBtn('raw', '에이전트가 받은 글 보기', () => { raw.hidden = !raw.hidden; rawB.setAttribute('aria-pressed', !raw.hidden); }) : null;
      rawB?.setAttribute('aria-pressed', false);
      el.replaceChildren(...[
        h('div', { class: 'fhd', onclick: (e) => { if (!e.target.closest('button')) el.classList.toggle('fold'); } },
          icon('flow'), h('b', {}, `tool ${f.name}`), h('span', { class: 'dim' }, f.from ? `· ${f.flow} 의 ${f.from}` : `· ${f.flow}`), h('span', { class: 'at' }, at), mark, rawB),
        h('div', { class: 'fnow' }, sum),
        ...f.args.map(([k, v]) => h('div', { class: 'why' }, `${k}: ${v}`)),
        rows.length ? h('div', { class: 'fsts' }, rows.flat()) : null, raw].filter(Boolean));
    };
    return el;
  }
  /** tool 카드는 FlowTool 도구·slcode flow tool 명령 줄을 대신한다 (사용자 2026-12-04 — 부르고 끝날 때까지 기다리는 한 번의 호출이라 한 상자). 줄은 숨겨 두고 그 자리에 카드 */
  function toolAttach(d, card) {
    card._d = d;
    const box = h('div', { class: 'flowunder tbox' }, card);
    box.dataset.seq = curSeq; d.after(box); d.hidden = true;
  }
  /** tool 줄이 시작했다 — 인자의 <flow>:<tool> 로 빈 카드를 둔다. 거절되면 toolOnEnd 가 카드를 빼고 줄을 다시 보인다 */
  function toolStart(d, at) {
    const t = d._tool, target = typeof t.input?.tool === 'string' ? t.input.tool : /\bslcode flow tool ([^\s'"]+)/.exec(t.input?.command ?? '')?.[1] ?? '';
    const [flow, name] = target.includes(':') ? [target.slice(0, target.indexOf(':')), target.slice(target.indexOf(':') + 1)] : [flowView?.flow ?? '', target];
    const c = flowToolCard(new Date(at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    c._paint({ tool: true, flow, from: '', name, args: [], steps: [], result: null }, '');
    toolAttach(d, c);
    main.toolOpen = c;
  }
  /** 도는 tool 의 카드를 session.flow 의 view.call 로 채운다 */
  function toolFill() {
    const v = flowView, c = main.toolOpen;
    if (!v?.call || !c) return;
    c._paint(callTool(v), c._body);
    main.toolCall = v.call;
  }
  function isToolCall(d) { return /FlowTool$/.test(d._tool?.name ?? '') || /\bslcode flow tool /.test(d._tool?.input?.command ?? ''); }
  /** tool 줄이 끝났다 — 결과 글(잘렸으면 방금 받은 view.call)로 카드를 굳힌다. 5분이 지나 먼저 돌아왔으면 열어 두고 결과 메시지가 굳힌다 */
  function toolOnEnd(d, ev, at, live) {
    const out = ev.summary ?? '';
    let f = parseToolText(out);
    const open = main.toolOpen?._d === d ? main.toolOpen : null;
    // 거절(없는 tool·빠진 인자 등) — 카드를 빼고 도구 줄을 다시 보인다
    if (!f) { if (open && !/^\[\S+\] tool \S+ is still running\./.test(out)) { open.parentElement?.remove(); d.hidden = false; main.toolOpen = null; } return; }
    const c = main.toolCall;
    if (live && c && c.ok !== undefined && c.tool === f.name && c.from === f.from) f = { ...callTool({ flow: f.flow, call: c }), result: f.result ?? callTool({ flow: f.flow, call: c }).result };
    // 도구 결과는 400자에서 잘린다 — 끝 줄이 없으면 결과는 도구의 성공·실패로, 단계는 앞의 몇 개만 보이므로 수를 적지 않는다
    if (!f.result) { f.result = ev.ok ? 'passed' : 'failed'; f.cut = true; }
    const card = open ?? flowToolCard(new Date(at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    card._paint(f, out);
    if (!open) toolAttach(d, card);
    main.toolOpen = null; main.toolCall = null;
  }
  /** 돌아온 바깥 flow 는 맨 위 flow 의 카드 c 안에 보인다 (ticket slcode-flow-stack) — 바깥 flow 의 앞 카드를 접는다.
   *  c 는 맨 위 flow 의 것으로 남긴다 — 다음 바깥 flow 카드가 c 를 접지 않게 */
  function flowBack(b, c) {
    const m = (main.flows ??= new Map()), prev = m.get(b.flow);
    if (prev && prev !== c) prev.classList.add('fold');
    m.delete(b.flow);
  }
  // 같은 flow 의 가장 최근 카드만 펼친다 — 새 카드가 생기면 그 flow 의 앞 카드를 접는다 (사용자 2026-11-29). 앞 페이지를 붙일 때는 loadOlder 가 맞춘다
  function flowShow(c) {
    const m = (main.flows ??= new Map()), prev = m.get(c._f.flow);
    if (prev && prev !== c) prev.classList.add('fold');
    m.set(c._f.flow, c);
  }
  // 진입 표시로 시작하는 메시지 — team new --flow 팀원의 첫 메시지(사용자 2026-11-30). 진입 카드와, 지시가 있으면 그 아래 보통 말풍선. 꼴이 맞지 않으면 null(보통 말풍선)
  // 사용자가 치지 않은 말풍선의 머리표 — 리더의 지시 (ticket slcode-outline-user-only)
  const originTag = (origin) => origin ? h('span', { class: 'origin' }, origin === 'leader' ? '리더' : origin) : null;
  function enterCard(text, seq, at, live, origin) {
    const en = FLOW_ENTER.exec(text), f = en && flowEnter(en[1], en[2], live);
    if (!f) return null;
    const c = flowCard(new Date(at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    c._paint(f, text);
    flowShow(c);
    main.flowOpen = f.halt ? null : c;
    if (!f.halt) flowFill();
    const rest = en[3]?.trim();
    return h('div', { class: 'mail flowmail' }, c, rest ? h('div', { class: 'user' }, h('div', { class: 'bubble' }, originTag(origin), said(rest))) : null, rewindBtn(seq, text));
  }
  // 명령 아래 flow 카드 (사용자 2026-11-29) — flow 를 움직인 명령(slcode flow enter·next, FlowEnter·FlowNext 도구)이 끝나면 그 도구 줄 바로 아래에 카드를 붙인다.
  // 결과 글(src/flow.ts flowText 의 첫 줄, 꼴을 바꾸면 같이)로 알아본다: 이어 가는 중이면 열린 카드(main.flowOpen)로 두고 session.flow 의 view.trail 로 실시간으로 채우다가
  // 결과 메시지가 오면 그 내용으로 굳힌다(mailCard). 곧바로 메인 노드에 닿은 start 는 처음부터 굳은 카드. stop 은 그 flow 의 마지막 카드에 남긴다. 거절·status 는 카드를 만들지 않는다
  function flowOnTool(d, ev, at, live) {
    if (ev.parent) return;
    // tool 은 실패해도 카드로 (ticket slcode-flow-next-tool)
    if (isToolCall(d)) { toolOnEnd(d, ev, at, live); return; }
    if (!ev.ok) return;
    const out = ev.summary ?? '', cmd = d._tool?.input?.command ?? '', en = FLOW_ENTER.exec(out);
    // 선은 <flow>:<선> — 셸 명령이나 FlowNext 도구의 next 에서 flow 이름 (ticket slcode-flow-stack)
    const sel = /\bslcode flow next ([^:\s'"]+):/.exec(cmd)?.[1] ?? (typeof d._tool?.input?.next === 'string' ? d._tool.input.next.split(':')[0] : null);
    let m, f;
    if (en) f = flowEnter(en[1], en[2], live);
    else if (FLOW_HEAD.test(out.split('\n')[0])) f = flowDone(out, live); // 동기 노드만 지나 멈췄다 — 메시지가 오지 않으니 이 카드로 끝
    else if ((m = /^\[(\S+)\] took (\S+)\. slcode runs the flow from here/.exec(out))) f = { flow: sel ?? flowView?.flow ?? '', from: m[1], exit: m[2], steps: [] };
    else if ((m = /^flow (\S+) was left at \[(\S+)\]/.exec(out))) {
      const c = main.flowOpen ?? main.flows?.get(m[1]);
      // 맨 위를 멈춰 바깥 flow 로 돌아왔다 — 그 노드의 안내는 stop 출력에 (ticket slcode-flow-stack)
      const lines = out.split('\n'), b = lines.findIndex((l) => FLOW_BACK.test(l)), bm = b < 0 ? null : FLOW_BACK.exec(lines[b]);
      const back = bm ? { flow: bm[1], node: bm[2], halt: flowHalt(lines.slice(b + 1)) } : undefined;
      if (c?._f.flow === m[1]) c._paint({ ...c._f, live: undefined, halt: { kind: 'stopped', node: m[2] }, back }, c._body);
      main.flowOpen = null;
      if (back) flowBack(back, c);
      return;
    }
    if (!f) return;
    const c = flowCard(new Date(at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    c._paint(f);
    const box = h('div', { class: 'flowunder' }, c);
    box.dataset.seq = curSeq; d.after(box);
    flowShow(c);
    main.flowOpen = f.halt ? null : c;
    if (!f.halt) flowFill();
  }
  /** 열린 카드를 지금 view 로 — 지나온 단계와 도는 것. trail 이 없는 view(끊겼다 다시 열림 등)면 도는 줄만 지운다 */
  function flowFill() {
    const c = main.flowOpen, v = flowView;
    if (!c || !v || v.flow !== c._f.flow) return;
    if (!v.trail) { if (c._f.live) c._paint({ ...c._f, live: undefined }); return; }
    const steps = trailSteps(v.trail);
    const live = v.state === 'running' && v.run ? { node: v.node, text: '실행 중', since: v.run.startedAt }
      : v.state === 'waiting' && v.kind === 'team' ? { node: v.node, text: v.teammate ? `팀원 ${v.teammate.as ?? ''} 작업 중` : '팀원 띄우는 중', since: v.teammate?.startedAt } : undefined;
    c._paint({ flow: v.flow, from: v.trail.from, exit: v.trail.exit, steps, live });
  }
  /** view.trail 의 단계 → 카드의 단계 */
  function trailSteps(t) {
    return t.steps.map((s) => 'teammate' in s
      ? { node: s.node, as: s.as, exit: s.exit, args: Object.entries(s.args), dur: fmtDur(s.ms) }
      : { node: s.node, command: s.command, ok: s.code === 0 || (s.cond && s.code !== null), ans: s.cond && s.code !== null ? (s.code === 0 ? 'yes' : 'no') : undefined,
        end: s.code !== null ? `exit ${s.code}` : `killed by ${s.signal ?? 'an error'}`, dur: fmtDur(s.ms), log: s.log, tail: [] });
  }
  function setState(state) {
    pill.className = `pill ${state}`; pill.textContent = STATE_LABEL[state] ?? state;
    busyNow = state === 'running' || state === 'requires_action';
    paintVendor();
    if (popOpen === 'flow') paintWk(); // flow 목록의 메인 행 (ticket slcode-flow-status-line)
    showBusy(state === 'running');
    if (busyNow && picker.el.isConnected) showDock(); // 메시지 턴 등이 시작됐다 — session.rewind 는 idle 에서만 된다
    input.disabled = state === 'exited' || !!info?.locked; settingsUi.endable(state !== 'exited'); canSend();
    if (state !== 'exited' && exitNote) { exitNote.remove(); exitNote = null; }
    if (opts.onState) opts.onState(state);
    renderSide();
  }

  function render(e, live = false) {
    if (!replaying) { if (e.seq <= lastSeq) return; lastSeq = e.seq; }
    if (live && e.at) skew = Date.now() - e.at;
    curSeq = e.seq;
    const ev = e.ev;
    switch (ev.kind) {
      case 'turn.start': if (!turned) { turned = true; paintVendor(); paintHero(); } main.inTurn = true; main.openNodes = []; // 열 때 알림이 대화 기록으로 남는다
        if (!replaying) busySince = e.at || Date.now(); setBusy('작업 중');
        endText();
        // main.turnEl: 이 턴의 내 요청(메시지 카드) — 그 바로 다음 항목이 '답변 시작으로' 가 가는 곳 (실행 중 줄은 늘 맨 끝으로 옮겨지므로 사이에 끼지 않는다)
        { const en = ev.origin !== 'mail' && ev.text ? enterCard(ev.text, e.seq, e.at, live, ev.origin) : null; // team new --flow 팀원의 첫 메시지 (ticket slcode-team-new-flow)
          if (en) { outlineAdd(e.seq, ev, main.turnEl = push(en)); break; } }
        if (live && !ev.origin) hist.add(e.seq, ev.text);
        if (ev.origin === 'mail') { main.turnEl = push(mailCard(ev.text, e.seq)); break; }
        outlineAdd(e.seq, ev, main.turnEl = push(h('div', { class: 'user' }, h('div', { class: 'bubble' }, originTag(ev.origin),
          ev.attachments?.length ? h('div', { class: 'chips' }, ...ev.attachments.map(sentChip)) : null,
          ev.text ? saidQuoted(ev.text) : null), rewindBtn(e.seq, ev.text))));
        break;
      case 'text.delta': {
        const sc = scopeOf(ev.parent);
        if (!ev.parent) setBusy('작성 중');
        endThink(sc);
        if (!sc.textEl) {
          if (live && !ev.parent && !follow) { unread++; paintJump(); }
          sc.textEl = push(h('div', { class: 'assistant streaming' }), sc); sc.textBuf = '';
        }
        sc.textBuf += ev.text;
        const stick = atBottom();
        paintText(sc.textEl, sc.textBuf);
        if (stick) feed.scrollTop = feed.scrollHeight;
        break;
      }
      case 'thinking.delta': {
        if (!ev.parent) setBusy('생각 중');
        // 접힌 상태에선 summary 에 본문 첫 줄이 … 로 잘려 보이고, 펼치면 '생각' 라벨 + 전문 (사용자 2026-09-27)
        const sc = scopeOf(ev.parent);
        if (!sc.thinkEl) { const t = h('div', { class: 't' }); const pre = h('span', { class: 'pre' }); const sum = h('summary', {}, pre); sc.thinkEl = push(h('details', { class: 'thinking chev' }, sum, t), sc); sc.thinkEl._t = t; sc.thinkEl._pre = pre; sc.thinkEl._sum = sum; sc.thinkBuf = ''; }
        sc.thinkBuf += ev.text; sc.thinkEl._t.textContent = sc.thinkBuf; sc.thinkEl._pre.textContent = sc.thinkBuf.trimStart().split('\n')[0];
        break;
      }
      case 'tool.start': {
        const sc = scopeOf(ev.parent);
        if (!ev.parent) setBusy(ev.name === 'Agent' ? '에이전트 실행 중' : `${toolLabel(ev.name)} 실행 중`);
        endText(sc);
        const d = toolCard(ev.name);
        toolInput(d, ev.name, ev.input);
        push(d, sc);
        webSource(ev.toolUseId, d);
        tools.set(ev.toolUseId, d);
        if (!ev.parent && isToolCall(d)) toolStart(d, e.at);
        if (ev.parent) toolParent.set(ev.toolUseId, ev.parent);
        break;
      }
      case 'task': {
        // 서브에이전트 작업 — 띄운 Agent 도구 카드 안에 상태 줄 + 중첩 피드. 도구 카드가 없으면(백그라운드 등) 독립 카드
        let d = ev.toolUseId && tools.get(ev.toolUseId);
        if (!d) {
          d = push(toolCard(ev.agentType ?? 'task', ev.description, 'bot'));
          if (ev.toolUseId) tools.set(ev.toolUseId, d);
        }
        if (ev.toolUseId) scopeOf(ev.toolUseId); else if (!d._task) { d._task = h('div', { class: 'tstat' }); d._detail.append(d._task); }
        const u = ev.usage;
        if (ev.agentType) d._agent = ev.agentType; // ended 알림엔 종류·설명이 비어 온다 (2026-09-30 실측)
        const stat = [d._agent, ev.background ? '백그라운드' : null, u ? `${fmtTok(u.tokens)} · 도구 ${u.toolUses} · ${(u.durationMs / 1000).toFixed(0)}s` : null, ev.phase === 'progress' && ev.lastTool ? toolLabel(ev.lastTool) : null].filter(Boolean).join(' · ');
        d._task.replaceChildren(h('span', { class: 'dim' }, stat), ...(ev.summary ? [h('div', { class: 'sum' }, ev.summary)] : [])); // replaceChildren 은 null 을 글자로 넣는다 (B 워커 지적 2026-09-30)
        if (ev.phase === 'ended') {
          const sc = ev.toolUseId && subs.get(ev.toolUseId);
          const answer = sc && endText(sc);
          if (answer && ev.status === 'completed') answerActions(answer);
          tasks.delete(ev.taskId);
        }
        else { const prev = tasks.get(ev.taskId)?.ev; tasks.set(ev.taskId, { card: d, ev: { ...prev, ...ev, agentType: d._agent ?? null, description: prev?.description || ev.description, summary: ev.summary ?? (ev.phase === 'progress' ? ev.description : null), startedAt: prev?.startedAt ?? e.at } }); } // progress 의 description 은 지금 하는 일 — 요약 자리에
        if (!replaying) renderSide();
        break;
      }
      case 'tool.end': {
        const d = tools.get(ev.toolUseId);
        if (!ev.parent) setBusy('작업 중');
        if (d) {
          if (ev.input !== undefined && d._tool) {
            toolInput(d, d._tool.name, ev.input);
            webSource(ev.toolUseId, d);
          }
          d.classList.remove('running'); d.classList.add(ev.ok ? 'ok' : 'err');
          if (!ev.ok) d._arg.after(h('span', { class: 'fail' }, failLabel(ev.summary)));
          const run = d.parentElement?.closest('.tool.run'); if (run) paintRun(run);
          // Antigravity 는 MCP 도구의 결과를 보내지 않는다 — 결과가 빈 성공은 결과 칸을 그리지 않는다 (ticket slcode-antigravity-vendor, 사용자 2026-11-29 B안)
          if (ev.summary || !ev.ok || (info?.vendor ?? ready?.vendor) !== 'antigravity') d._detail.append(h('div', { class: 'res' }, h('div', { class: `lbl${ev.ok ? '' : ' err'}` }, ev.ok ? '결과' : '오류'), h('pre', {}, ev.summary || '—')));
          flowOnTool(d, ev, e.at, live); }
        break;
      }
      case 'question.asked': endText(); asyncQuestion(ev); break;
      case 'question.answered': answeredQuestion(ev); break;
      case 'approval.requested': endText(); renderCard(ev); break;
      case 'approval.resolved': resolveCard(ev.requestId, ev.decision, ev.answers); break;
      case 'turn.end': {
        const answer = endText(); main.inTurn = false;
        if (e.seq > lastEnd) { lastEnd = e.seq; if (rawReqOn && live) rawUi.show(current, lastEnd); }
        if (live) { context = null; tally(ev); loadStatus(); loadPlugins(); } // 기록의 턴은 replayHistory 가 센다 — 열 때 턴마다 status 를 부르지 않게
        // 실패한 턴은 빨간 오류 블록 — 벤더 문구, 인증 실패면 로그인 안내 한 줄. API 를 쓰지 못한 턴(통계 0)은 통계 줄을 뺀다 (ticket slcode-auth-error-shown-as-answer)
        const failed = !ev.ok && !ev.interrupted;
        if (failed) push(h('div', { class: 'errblock' }, h('div', { class: 'msg' }, h('b', {}, '오류'), ` · ${ev.error ?? ''}`),
          ev.errorKind === 'auth' ? authHint() : null));
        const u = ev.usage;
        const parts = [];
        if (ev.interrupted) parts.push('중단됨');
        if (!failed || (u && u.input + u.output + u.cacheRead + u.cacheWrite > 0)) {
          if (ev.durationMs != null) parts.push(`${(ev.durationMs / 1000).toFixed(1)}s`);
          if (u) parts.push(`↑${fmtTok(u.input + u.cacheRead + u.cacheWrite)} ↓${fmtTok(u.output)}`);
          if (e.at) parts.push(new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })); // 끝난 시각 — claude 의 "done 오후 9:14" 자리 (사용자 2026-10-15)
        }
        const buttons = [ev.uuid ? forkBtn(e.seq) : null, inspectBtn(e.seq)]; // 벤더 지점이 없는 턴은 복제할 자리가 없다
        if (answer && ev.ok && !ev.interrupted) answerActions(answer, startBtn(main.turnEl?.nextElementSibling ?? answer), ...buttons);
        else push(h('div', { class: 'acts solo' }, ...buttons));
        if (parts.length) push(h('div', { class: `meta${ev.interrupted ? ' err' : ''}` }, parts.join(' · ')));
        if (!replaying) renderSide();
        break;
      }
      case 'session.state': setState(ev.state); if (live) act.refresh(); break;
      // 마지막 턴 뒤의 열 때 알림(main.openNodes)은 다시 열리면 지운다 — 기록을 다시 그릴 때(앞 페이지 포함)도 같은 규칙
      case 'session.opened': main.inTurn = false; for (const n of main.openNodes ?? []) n.remove(); main.openNodes = []; break;
      case 'session.ready': ready = ev; mcp = null; renderMode(); if (live) { context = null; pv.reset(); } renderSide(); if (live) loadMcp(); break;
      case 'plugins.reloaded': {
        endText();
        push(h('div', { class: 'notice' }, ['플러그인 다시 실음', ...ev.plugins.map((p) => `${p.name} ${p.version}`), ev.removed.length ? `뗌 ${ev.removed.join(', ')}` : null].filter(Boolean).join(' · ')));
        if (ev.later.length) push(h('div', { class: 'meta' }, `새 세션부터 적용: ${ev.later.map((l) => `${l.name} ${l.what.map((w) => LATER[w] ?? w).join('·')}`).join(', ')}`));
        if (live && ready) { ready = { ...ready, plugins: ev.sdk.plugins, slashCommands: ev.sdk.commands, agents: ev.sdk.agents, mcp: ev.sdk.mcp }; mcp = null; renderSide(); }
        if (live) { loadCommands(); pv.reset(); } // 다시 실은 플러그인의 명령, 바뀐 훅
        break;
      }
      case 'session.imported': // 표지는 옮겨 온 대화 뒤에 선다 (사용자 2026-10-15: 짧게). slcode 복제본의 표지는 복제 지점 (ticket slcode-session-fork)
        push(ev.fork && info?.parent?.kind === 'fork' ? forkMark(info.parent.id) : h('div', { class: 'notice' }, `imported from ${ev.vendor} (${ev.vendorSessionId.slice(0, 8)})`)); break;
      case 'context.compacted': endText(); push(h('div', { class: 'notice' }, `컨텍스트 압축${ev.preTokens ? ` · ${fmtTok(ev.preTokens)}` : ''}`)); break;
      case 'hook': break;
      case 'agent.hook': { // 에이전트 플러그인 js/ts 훅 (ticket slcode-agent-plugin-hooks) — 한 일이 있을 때만 그린다 (사용자 2026-10-30, 프로토타입 D)
        const who = (x) => `${ev.plugin} · ${x}`;
        if (ev.phase === 'ready') { for (const x of ev.errors) push(h('div', { class: 'meta err', title: who('스크립트') }, `${ev.plugin} 훅: ${x}`)); break; }
        if (ev.phase === 'warn') { push(h('div', { class: 'meta err' }, `${ev.plugin} 훅: ${ev.text}`)); break; }
        hookRun(ev);
        break;
      }
      case 'agent.command': endText(); commandRun(ev, e.at, live); if (live && ev.phase !== 'attached') hist.add(e.seq, `/${ev.name}${ev.args ? ` ${ev.args}` : ''}`); break;
      case 'error': endText(); push(h('div', { class: ev.message === LAND_NOTICE ? 'notice' : 'meta err' }, ev.message)); break;
      case 'review': {
        endText();
        const what = [`AI 검토 ${REVIEW[ev.decision] ?? ev.decision}`, ev.risk && `위험 ${RISK[ev.risk] ?? ev.risk}`, ev.action, ev.rationale].filter(Boolean).join(' · ');
        push(h('div', { class: ev.decision === 'approved' ? 'notice' : 'meta err' }, what));
        break;
      }
      // 종료 줄은 꺼진 동안만 — 기록을 다시 그릴 땐 빼고, 세션이 다시 살아나면(setState) 지운다 (사용자 2026-10-11)
      // 벤더가 끝나면 서브에이전트도 같이 끝난다 — ended 가 오지 않으므로 여기서 비운다 (서버 historyPage 와 같은 규칙)
      case 'session.exit': endText(); tasks.clear(); if (!replaying) renderSide(); if (live) exitNote = push(h('div', { class: 'meta' }, `세션 종료: ${ev.reason}`)); break;
      case 'turn.rewound': {
        endText();
        for (const n of [...col.children, ...(replaying ? [] : older.children)]) if (Number(n.dataset.seq) >= ev.seq) n.remove();
        main.run = null; // 되돌린 턴의 앞은 사용자 글이라 구간이 이어지지 않는다
        if (!replaying) backlog = backlog.filter((b) => b.seq < ev.seq);
        outlineCut(ev.seq, e.seq);
        hist.cut(ev.seq, e.seq);
        for (const [k, w] of webSrc) if (w.seq >= ev.seq && w.seq < e.seq) webSrc.delete(k);
        for (const [k, sc] of subs) if (!sc.col.isConnected) subs.delete(k);
        for (const [k, t] of tasks) if (!t.card.isConnected) tasks.delete(k);
        break;
      }
    }
  }

  // 비동기 질문은 대화에 둔다. 입력창과 승인을 가리지 않고 포커스도 가져오지 않는다.
  const asyncCards = new Map();
  function asyncQuestion({ requestId, questions }) {
    if (asyncCards.has(requestId)) return;
    const submit = h('button', { type: 'submit', class: 'primary', disabled: '' }, '답변 보내기');
    const error = h('span', { class: 'meta err', role: 'alert' });
    const answers = questions.map(() => '');
    const update = (i, answer) => {
      answers[i] = answer;
      submit.disabled = answers.some(a => !a);
    };
    const panes = questions.map(({ title, options }, i) => {
      const other = h('input', { type: 'text', placeholder: '직접 입력', 'aria-label': title, autocomplete: 'off' });
      const radios = (options ?? []).map(label => h('input', { type: 'radio', name: `q${i}`, value: label, onchange: () => {
        other.value = ''; update(i, label);
      } }));
      other.oninput = () => { for (const r of radios) r.checked = false; update(i, other.value.trim()); };
      return h('div', { class: 'q', role: 'group', 'aria-label': title },
        questionText({ class: 'qt' }, title),
        ...radios.map(r => h('label', {}, r, questionText({}, r.value))), other);
    });
    const card = h('form', { class: 'card ask async live' }, ...panes, h('div', { class: 'btns' }, submit, error));
    // 카드의 allow-scripts 격리에서는 submit 이벤트가 막힌다. 입력칸의 Enter도 기본 버튼의 click으로 온다.
    submit.onclick = async e => {
      e.preventDefault();
      if (submit.disabled) return;
      error.textContent = '';
      for (const el of card.elements) el.disabled = true;
      try {
        const res = await rpc('session.answer', { id: current, requestId, answers });
        if (!res.ok) throw new Error('이미 답했거나 다른 화면에서 전송 중입니다.');
      } catch (err) {
        for (const el of card.elements) el.disabled = false;
        error.textContent = err.message;
      }
    };
    asyncCards.set(requestId, { card: push(card), questions });
  }
  function answeredQuestion({ requestId, answers }) {
    const pending = asyncCards.get(requestId);
    if (!pending) return;
    asyncCards.delete(requestId);
    const { card, questions } = pending;
    const mark = h('div', { class: 'mark ask allow' }, h('span', { class: 'kind' }, '질문'), h('span', { class: 'what' }), h('span', { class: 'res' }, '답변함'));
    mark.dataset.seq = card.dataset.seq;
    card.replaceWith(mark);
    const input = { questions: questions.map(q => ({ question: q.title, options: q.options?.map(label => ({ label })) })) };
    askDone(mark, { requestId, input }, '', answers.map(a => [a]));
  }

  // ---- 승인·질문 카드
  function renderCard(req) {
    if (cards.has(req.requestId)) return cards.get(req.requestId);
    const isQ = req.name === 'AskUserQuestion';
    // 서브에이전트가 낸 요청이면 어느 에이전트인지 — SDK 승인 콜백엔 부모가 없어 앞선 tool.start 의 parent 로 맞춘다 (2026-09-30)
    const parentCard = req.toolUseId && toolParent.has(req.toolUseId) ? tools.get(toolParent.get(req.toolUseId)) : null;
    const from = parentCard ? h('span', { class: 'from' }, `${parentCard._agent ?? 'Agent'} 서브에이전트`) : null;
    // 칩 줄 없이 — 승인은 도구 이름, 질문은 서브에이전트 출처가 있을 때만 머리 줄 (사용자 2026-11-08)
    const card = h('div', { class: isQ ? 'card ask' : 'card' }, !isQ || from ? h('div', { class: 'head' }, isQ ? null : h('span', {}, toolLabel(req.name)), isQ ? null : quietKind(req), from) : null);
    if (isQ) buildQuestion(card, req); else buildApproval(card, req);
    cards.set(req.requestId, card);
    card._req = req; card._who = parentCard ? `${parentCard._agent ?? 'Agent'} · ` : '';
    const mark = push(h('div', { class: `mark pending${isQ ? ' ask' : ''}`, onclick: () => showDock(card) }, h('span', { class: 'kind' }, isQ ? '질문' : '승인'), h('span', { class: 'what' }, `${parentCard ? `${parentCard._agent ?? 'Agent'} · ` : ''}${isQ ? `${req.input?.questions?.length ?? 1}개` : `${toolLabel(req.name)} ${toolArg(req.name, req.input)}`}`), h('span', { class: 'res' })));
    card._mark = mark;
    if (replaying) return card;
    showDock();
    if (opts.onApproval) opts.onApproval(req);
    renderSide();
    return card;
  }
  /** 입력창 자리에 대기 카드 하나를 올린다 — 지정한 카드 또는 가장 오래된 대기. 대기가 없으면 입력창으로 돌아간다 */
  function showDock(card) {
    const next = card && !card.classList.contains('resolved') ? card : [...cards.values()].find((c) => !c.classList.contains('resolved'));
    const hadFocus = document.activeElement === input || document.activeElement === document.body || dock.contains(document.activeElement);
    for (const c of cards.values()) c._mark?.classList.toggle('docked', c === next); // 떠 있는 카드의 피드 호출 표식은 숨긴다
    dock.replaceChildren(next ?? '');
    const was = composer.hidden;
    composer.hidden = !!next;
    if (was && !next) fitInput(); // 숨은 동안 들어온 글(되돌린 요청)은 높이를 잴 수 없었다 (ticket slcode-rewind-input-height)
    if (next) { next.classList.add('live'); if (hadFocus) (next._focus ?? next).focus({ preventScroll: true }); }
    else if (hadFocus) input.focus();
  }
  // 승인 사유 (ticket approval-reason, 사용자 2026-12-11 B안 + Q1) — 노란 박스는 사용자가 꼭 알아야 할 때만: Claude Code 안전 검사(전체 액세스에서도 묻는다)와
  // 기본 거절(자동 검토를 못 함). ask 규칙·작업 폴더 밖·Codex 가 쓴 이유처럼 의도된 승인은 갈래를 머리 줄 오른쪽 회색 글자로, 사유 글·경로는 머리 줄 아래 회색 한 줄로.
  // 사유 글은 벤더 원문 그대로 (번역하면 미묘한 보안 사유의 뜻이 틀어진다)
  const REASON_KINDS = { workingDir: '작업 폴더 밖', rule: 'ask 규칙', classifier: '자동 승인 검토', hook: '훅', mode: '권한 모드', sandboxOverride: '샌드박스 밖' };
  const loudReason = (req) => req.reasonKind === 'safetyCheck' || !!req.defaultToNo;
  function quietKind(req) {
    const k = loudReason(req) ? null : REASON_KINDS[req.reasonKind];
    return k ? h('span', { class: 'why-k' }, k) : null;
  }
  function reasonBlock(req) {
    const path = req.blockedPath ? h('code', {}, req.blockedPath) : null;
    if (loudReason(req)) {
      const safety = req.reasonKind === 'safetyCheck';
      return h('div', { class: 'why-warn' }, h('span', { class: 'k' }, icon(safety ? 'triangleAlert' : 'shieldAlert'), safety ? '안전 경고' : '자동 검토 불가'), req.reason ? h('span', { class: 't' }, req.reason) : null, path);
    }
    return req.reason || path ? h('div', { class: 'why' }, req.reason ? h('span', {}, req.reason) : null, path) : null;
  }
  function buildApproval(card, req) {
    const why = reasonBlock(req);
    if (why) card.append(why);
    const arg = toolArg(req.name, req.input);
    if (arg) card.append(h('pre', {}, arg));
    if (!(req.input && typeof req.input === 'object' && Object.keys(req.input).length === 1 && arg)) card.append(h('details', { class: 'chev in' }, h('summary', {}, '입력'), h('pre', {}, JSON.stringify(req.input, null, 2))));
    // 거절(Esc·버튼)은 Claude Code 처럼 턴도 끝낸다 (ticket slcode-question-esc-chat, 사용자 2026-11-08)
    const decide = (decision, remember) => rpc('session.approve', { id: current, requestId: req.requestId, decision, remember, ...(decision === 'deny' ? { interrupt: true } : {}) });
    card.tabIndex = 0;
    // defaultToNo — 한 키로 허용되지 않게: Enter 허용 없음, 허용 강조를 빼고 거절에 초점. noRemember — 세션 동안 허용을 내지 않는다
    const no = !!req.defaultToNo;
    card.onkeydown = (e) => { if (e.target !== card) return; if (e.key === 'Enter' && !no) { e.preventDefault(); decide('allow', e.shiftKey && !req.noRemember); } else if (e.key === 'Escape') { e.preventDefault(); decide('deny', false); } };
    const deny = h('button', { class: 'danger', title: 'Esc', onclick: () => decide('deny', false) }, '거절');
    card.append(h('div', { class: 'btns' },
      h('button', { class: no ? '' : 'primary', title: no ? null : 'Enter', onclick: () => decide('allow', false) }, '허용'),
      req.noRemember ? null : h('button', { title: no ? null : 'Shift+Enter', onclick: () => decide('allow', true) }, '세션 동안 허용'),
      deny,
    ));
    if (no) card._focus = deny;
  }
  // 질문·선택지 글 — 감싸지 않은 주소·경로도 답변처럼 링크로 (ticket auto-link-paths)
  function questionText(attrs, text) {
    const e = h('div', attrs);
    e.innerHTML = renderInline(text, info?.cwd ?? ready?.cwd ?? '');
    return e;
  }
  // 질문 카드 — Claude Code TUI 를 따른다 (사용자 2026-09-28): 질문마다 탭, 마지막 탭은 제출(답변 검토), 'Chat about this' 는 선택지 목록 맨 아래 구분선 밑 항목 (사용자 2026-11-08).
  // 질문이 하나면 탭 없이 헤더 칩만, 단일 선택은 고르는 즉시 제출.
  // answers 를 주면 읽기 전용 — 닫힌 질문 줄을 눌러 그 아래에 펼치는 같은 꼴의 카드, 고른 것(approval.resolved answers)이 골라져 있다 (ticket slcode-ask-card-compact, 사용자 2026-12-04)
  function buildQuestion(card, req, answers) {
    const qs = req.input?.questions ?? [];
    const ro = answers !== undefined;
    // otherSet — 단일 선택에서 직접 입력을 Enter 로 확정했다. 고른 것 중 선택지 label 이 아닌 것은 직접 입력
    const state = qs.map((q, qi) => { const a = answers?.[qi] ?? [], labels = new Set((q.options ?? []).map((o) => o.label)); return { picked: new Set(a.filter((x) => labels.has(x))), other: a.filter((x) => !labels.has(x)).join(', '), otherSet: false, cur: 0 }; });
    const answerOf = (qi) => { const a = [...state[qi].picked]; if (state[qi].other.trim()) a.push(state[qi].other.trim()); return a; };
    const picks = () => qs.map((_, qi) => answerOf(qi)); // 닫힐 때 core 에 넘겨 approval.resolved 에 남긴다 — 답변·채팅으로·취소 모두
    const multi = qs.length > 1;
    let tab = 0; // 0..qs.length-1 질문, qs.length = 제출
    const done = () => { card.classList.remove('live'); };
    const send = () => {
      const answers = {};
      qs.forEach((q, qi) => { answers[q.question] = answerOf(qi).join(', '); });
      rpc('session.approve', { id: current, requestId: req.requestId, decision: 'allow', updatedInput: { ...req.input, answers }, answers: picks() }); done();
    };
    // Esc — Claude Code 의 cancel: 질문을 닫고 턴을 끝낸다. 대기는 cancelled('취소됨'), 모델이 받는 글은 각 벤더의 중단 기록과 같다 (ticket slcode-question-esc-chat, 실측 2026-11-08)
    const cancel = () => { rpc('session.interrupt', { id: current, answers: { [req.requestId]: picks() } }); done(); };
    // 'Chat about this' — Claude Code 와 같은 피드백으로 deny 한다 (cli 2.1.319 Oht): 모델이 무엇을 명확히 할지 먼저 묻고 기다린다. 거절 앞말은 Claude 어댑터가 붙인다
    const chat = () => {
      if (card.classList.contains('resolved')) return;
      // 원본의 답 (2.1.319 실측): 다중 선택은 고른 순서 + 직접 입력(Enter 전이어도), 단일 선택은 Enter 로 확정한 직접 입력, 아니면 고른 선택지
      const told = (q, qi) => { const st = state[qi]; return q.multiSelect ? answerOf(qi).join(', ') : st.otherSet && st.other.trim() ? st.other.trim() : [...st.picked][0] ?? ''; };
      const asked = qs.map((q, qi) => `- "${q.question}"\n  ${told(q, qi) ? `Answer: ${told(q, qi)}` : '(No answer provided)'}`).join('\n');
      const message = `The user wants to clarify these questions.\n    This means they may have additional information, context or questions for you.\n    Take their response into account and then reformulate the questions if appropriate.\n    Start by asking them what they would like to clarify.\n\n    Questions asked:\n${asked}`;
      rpc('session.approve', { id: current, requestId: req.requestId, decision: 'deny', message, answers: picks() }); done();
    };
    const strip = h('div', { class: 'tabs' });
    const panel = h('div', { class: 'panel' });
    // 접기 (ticket slcode-ask-card-compact, 사용자 2026-12-04 F1안) — 접으면 지금 탭의 한 줄만 남고 입력창은 숨은 채다. 키는 계속 카드로 와서 펼친다, 한 줄을 눌러도 펼친다
    const fline = h('div', { class: 'fline' });
    const fold = h('button', { class: 'fold', tabindex: -1, title: '접기', 'aria-label': '접기', onclick: (e) => { e.stopPropagation(); setFold(!card.classList.contains('folded')); } }, icon('chevron'));
    const setFold = (on) => { card.classList.toggle('folded', on); fold.title = on ? '펼치기' : '접기'; fold.setAttribute('aria-label', fold.title); card.focus({ preventScroll: true }); };
    card.addEventListener('click', () => { if (card.classList.contains('folded')) setFold(false); });
    const show = (i) => { tab = Math.max(0, Math.min(i, multi ? qs.length : 0)); draw(); };
    let items = []; // 현재 패널에서 ↑↓ 로 오가는 것들 — 선택지 label 들 + 직접 입력 + Chat about this
    function draw() {
      strip.innerHTML = '';
      if (multi) {
        qs.forEach((q, qi) => strip.append(h('button', { class: `tab${tab === qi ? ' on' : ''}${answerOf(qi).length ? ' done' : ''}`, tabindex: -1, onclick: () => show(qi) }, h('i'), q.header || `질문 ${qi + 1}`)));
        strip.append(h('button', { class: `tab submit${tab === qs.length ? ' on' : ''}`, tabindex: -1, onclick: () => show(qs.length) }, '제출'));
      } else if (qs[0]?.header) strip.append(h('span', { class: 'tab on' }, qs[0].header));
      panel.innerHTML = '';
      if (tab < qs.length) panel.append(questionPane(tab)); else { items = []; panel.append(reviewPane()); }
      const q = qs[tab];
      fline.replaceChildren(...[h('span', { class: 'k' }, '질문'), q?.header ? h('span', { class: 'tab on' }, q.header) : null, h('span', { class: 't' }, q ? q.question : '답변 검토'), multi ? h('span', { class: 'n' }, q ? `${tab + 1}/${qs.length}` : '제출') : null].filter(Boolean)); // replaceChildren 은 null 을 글자로 넣는다
      if (!ro && document.activeElement !== card && !panel.contains(document.activeElement)) card.focus({ preventScroll: true });
    }
    const mark = (qi) => items.forEach((el, i) => el.classList.toggle('cur', i === state[qi].cur));
    function questionPane(qi) {
      const q = qs[qi], st = state[qi];
      const name = `q${req.requestId}-${qi}`;
      const opts = (q.options ?? []).map((o, oi) => {
        const inp = h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: ro ? `${name}-ro` : name, value: o.label, tabindex: -1, checked: st.picked.has(o.label) ? '' : null, disabled: ro ? '' : null });
        inp.onchange = () => {
          if (q.multiSelect) { if (inp.checked) st.picked.add(o.label); else st.picked.delete(o.label); }
          else { st.picked = new Set([o.label]); st.otherSet = false; if (!multi) return send(); show(qi + 1); }
        };
        return h('label', {}, inp, h('span', { class: 'n' }, `${oi + 1}.`), h('span', {}, questionText({}, o.label), o.description ? questionText({ class: 'd' }, o.description) : null));
      });
      const other = h('input', { type: 'text', placeholder: '직접 입력', value: st.other, disabled: ro ? '' : null });
      other.oninput = () => { st.other = other.value; };
      other.onkeydown = (e) => {
        if (e.key === 'Escape' || (e.key === 'ArrowUp' && !other.value)) { e.preventDefault(); card.focus(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); st.cur = opts.length + 1; mark(qi); card.focus(); } // 아래의 Chat about this 로
        else if (e.key === 'Enter' && other.value.trim()) { e.preventDefault(); st.otherSet = true; if (!multi) send(); else show(qi + 1); }
      };
      other.onfocus = () => { st.cur = opts.length; mark(qi); };
      const talk = h('div', { class: 'talk', onclick: chat }, 'Chat about this');
      items = [...opts, other, talk]; mark(qi);
      const pane = h('div', { class: 'q' }, questionText({ class: 'qt' }, q.question), ...opts, other, h('div', { class: 'sep' }), talk);
      if (!multi && q.multiSelect) pane.append(h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => { if (answerOf(0).length) send(); } }, '답변')));
      else if (!multi) pane.append(h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => { if (other.value.trim()) send(); } }, '답변')));
      else if (q.multiSelect) pane.append(h('div', { class: 'btns' }, h('button', { onclick: () => show(qi + 1) }, '다음')));
      return pane;
    }
    function reviewPane() {
      const missing = qs.filter((_, qi) => !answerOf(qi).length).length;
      // 머리말 | 답 두 칸 표, 줄을 누르면 그 질문 탭, 질문 글은 올리면 (ticket slcode-ask-card-compact, 사용자 2026-12-04 R1안)
      return h('div', { class: 'review' },
        h('div', { class: 'rows' }, ...qs.flatMap((q, qi) => {
          const a = answerOf(qi).join(', ');
          return [h('div', { class: 'hd', title: q.question, onclick: () => show(qi) }, q.header || `질문 ${qi + 1}`), h('div', { class: a ? 'a' : 'a none', title: q.question, onclick: () => show(qi) }, a || '답하지 않음')];
        })),
        h('div', { class: 'foot' }, missing ? h('span', { class: 'warn' }, `답하지 않은 질문 ${missing}개`) : null,
          h('div', { class: 'btns' }, h('button', { onclick: () => show(0) }, '처음'), h('button', { class: 'primary', onclick: send }, '제출'))),
      );
    }
    if (ro) { card.classList.add('ro'); draw(); card.append(strip, panel); return; }
    // 키보드 — 카드 자체에 포커스가 있을 때: ←→ 탭, ↑↓ 선택지, Enter 고르기·제출(Chat about this 면 채팅으로), Esc 질문 취소·턴 종료 (TUI 와 같게)
    card.tabIndex = 0; card.classList.add('live');
    card.onkeydown = (e) => {
      if (e.target !== card) return;
      const k = e.key;
      if (card.classList.contains('folded') && k !== 'Escape' && k !== 'Tab') { setFold(false); if (k.length !== 1) return void e.preventDefault(); } // 글자는 펼친 뒤 아래에서 직접 입력으로
      if (k === 'ArrowLeft' || k === 'ArrowRight') { if (multi) show(tab + (k === 'ArrowRight' ? 1 : -1)); }
      else if (k === 'ArrowUp' || k === 'ArrowDown') { if (tab < qs.length && items.length) { const st = state[tab]; st.cur = Math.max(0, Math.min(items.length - 1, st.cur + (k === 'ArrowDown' ? 1 : -1))); mark(tab); items[st.cur].scrollIntoView({ block: 'nearest' }); } }
      else if (k === 'Enter') { if (tab >= qs.length) return void send(); const el = items[state[tab].cur]; if (!el) return; if (el.tagName === 'LABEL') { const inp = el.querySelector('input'); if (inp.type === 'checkbox') inp.checked = !inp.checked; else inp.checked = true; inp.dispatchEvent(new Event('change')); } else if (el.tagName === 'INPUT') el.focus(); else el.click(); }
      else if (k === 'Escape') cancel();
      else if (k === 'Tab') return; // 브라우저 기본 포커스 이동
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { const el = items.find((x) => x.tagName === 'INPUT'); if (el) { el.focus(); return; } } // 글자를 치면 직접 입력으로
      else return;
      e.preventDefault();
    };
    draw();
    card.append(fold, fline, strip, panel);
  }
  function resolveCard(requestId, decision, answers) {
    const card = cards.get(requestId);
    if (!card) return;
    card.classList.add('resolved'); card.classList.remove('live'); card.removeAttribute('tabindex');
    card.querySelector('.btns')?.remove();
    card.querySelectorAll('input').forEach((i) => (i.disabled = true));
    const res = (card.classList.contains('ask') ? { allow: '답변함', deny: '채팅으로', cancelled: '취소됨' } : { allow: '허용됨', deny: '거절됨', cancelled: '취소됨' })[decision] ?? decision;
    if (card._mark) { card._mark.classList.remove('pending'); card._mark.classList.add(decision); card._mark.querySelector('.res').textContent = res; card._mark.onclick = null; if (card.classList.contains('ask')) askDone(card._mark, card._req, card._who, answers); }
    if (dock.contains(card)) showDock();
    renderSide();
  }

  // 닫힌 질문 줄 — 고른 것을 줄 안에 '머리말 답 · …' 로 적고(넘치면 …), 누르면 그 아래에 같은 꼴의 읽기 전용 질문 카드 (ticket slcode-ask-card-compact, 사용자 2026-12-04)
  function askDone(m, req, who, answers) {
    const qs = req.input?.questions ?? [], what = m.querySelector('.what');
    if (answers?.some((a) => a.length)) { what.classList.add('ans'); what.replaceChildren(...[who, ...qs.flatMap((q, qi) => [qi ? ' · ' : '', h('b', {}, q.header || `질문 ${qi + 1}`), ` ${answers[qi]?.length ? answers[qi].join(', ') : '답하지 않음'}`])].filter(Boolean)); }
    m.classList.add('done'); m.append(icon('chevron'));
    let ro = null;
    m.onclick = () => {
      if (!ro) { ro = h('div', { class: 'card ask' }); buildQuestion(ro, req, answers ?? []); m.after(ro); } else ro.hidden = !ro.hidden;
      m.classList.toggle('open', !ro.hidden);
    };
  }

  const fmtReset = (iso) => { // 남은 기간 — claude 상태줄과 같은 꼴 (55m · 4h55m · 2d10h)
    if (!iso) return '';
    const m = Math.max(0, Math.round((new Date(iso) - Date.now()) / 6e4));
    return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60)}h`;
  };
  // 작성창 아래 한 줄 — 📁폴더 🌿repo(브랜치) 플랜 리밋(5h·1w 고리·남은 시간) 📦ctx 누적 비용, 묶음 사이는 · 없이 간격만. 사이드바 위에서 옮겼다 (사용자 2026-10-13, 짧은 꼴은 2026-10-14).
  // 폴더는 올리면 전체 경로 복사, repo 는 git 안일 때만. 모르는 리밋·context 는 뺀다. % 는 올리면 작은 툴팁으로 (사용자 2026-09-30).
  // 리밋은 원 안에 5h·1w 를 쓰고 둘레 고리를 12시부터 시계 방향으로 쓴 양만큼 채운다, 60% 이상 노랑·90% 이상 빨강 (ticket slcode-plan-limit-ring, 사용자 2026-11-12 A1안)
  // 모델별 주간 한도(Fable 등)는 지금 모델에 걸린 것만 1w 고리 바로 뒤에 첫 글자 고리로 붙이고, 남은 시간은 그 묶음 뒤에 1w 것 하나 — (1w)(F) 6d4h, 초기화가 1w 와 같다(2026-11-13 실측). 툴팁은 한도 묶음 전체에 하나 — 5h·1w·모델별 한도를 한 줄씩(이름·%·남은 시간), 지금 모델 것은 굵게 (ticket slcode-limit-ring-order, 사용자 2026-11-26; 앞은 slcode-model-scoped-limits 2026-11-13 B안)
  // Fable 한도는 1w 의 절반 크기다 — Fable 100% = 1w 50%. 1w 고리 안 Fable 몫 = Fable % × 0.5 를 12시부터 진한 색으로 먼저, F 고리도 그 색. F 고리에 올리면 1w 안의 몫만 한 단계 더 진하게 (ticket slcode-fable-limit-ring, 사용자 2026-11-29).
  // 0.5 는 usage 응답의 weekly_scoped_shares[].allowance_percent_of_weekly(50, 2026-11-13 실측)와 같다. 그 칸은 SDK 타입 밖이라 읽지 않는다 (ticket slcode-model-scoped-limits)
  const FABLE_SHARE = 0.5;
  const isFable = (s) => /fable/i.test(s.name);
  function renderStat() {
    const cwd = info?.cwd ?? ready?.cwd ?? '';
    // deep = 12시부터 진한 색으로 먼저 칠할 양(%), 나머지는 보통 색으로 잇는다. 단계(노랑·빨강)는 고리 전체의 % 로 정한다
    const ring = (label, pct, deep = 0) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'ring'); s.setAttribute('viewBox', '0 0 16 16');
      const level = pct >= 90 ? ' hot' : pct >= 60 ? ' warn' : '';
      const p = Math.min(100, pct ?? 0), d = Math.min(p, deep ?? 0);
      const arc = (cls, from, len) => `<circle class="rf${cls}${level}" cx="8" cy="8" r="7.375" pathLength="100" stroke-dasharray="${len} 100" stroke-dashoffset="${-from}" transform="rotate(-90 8 8)"/>`;
      s.innerHTML = `<circle class="rt" cx="8" cy="8" r="7.375"/>${d > 0 ? arc(' deep', 0, d) : ''}${arc('', d, p - d)}<text x="8" y="10.9" text-anchor="middle">${label}</text>`;
      return s;
    };
    const pct = (w) => (w.pct != null ? `${Math.round(w.pct)}%` : '—');
    const track = (label, w, deep, cls = '') => h('span', { class: `track${cls}` }, ring(label, w.pct, deep));
    const lim = (w, ...tracks) => w && h('span', { class: 'lim' }, ...tracks, h('span', {}, fmtReset(w.resetsAt)));
    const scoped = status?.limits?.scoped ?? []; // 옛 core 엔 없다
    const mine = scoped.filter((s) => modelKey.includes(s.name.toLowerCase()));
    const week = status?.limits?.sevenDay;
    const grp = (name, ...kids) => h('span', { class: 'grp' }, icon(name), ...kids);
    const five = status?.limits?.fiveHour;
    const fable = scoped.find(isFable); // 지금 모델이 Fable 이 아니어도 1w 안의 몫은 칠한다
    const lims = [lim(five, five && track('5h', five)), lim(week ?? mine[0], week && track('1w', week, (fable?.pct ?? 0) * FABLE_SHARE, ' week'), ...mine.map((s) => (isFable(s) ? track(s.name.slice(0, 1), s, s.pct, ' fable') : track(s.name.slice(0, 1), s))))].filter(Boolean);
    const limTip = h('span', { class: 'v rows' }, [['5h', five], ['1w', week], ...scoped.map((s) => [s.name, s])].filter(([, w]) => w).flatMap(([k, w]) => [h('span', { class: mine.includes(w) ? 'cur' : '' }, k), h('span', {}, pct(w)), h('span', {}, fmtReset(w.resetsAt))]));
    const ctx = status?.context;
    // ctx 표시 (ticket ctx-percent-display, 사용자 2026-12-15) — 쓴 비율(ctx 38%)과 토큰 수(ctx 76k / 200k). 누르면 다른 쪽으로 바뀌고 이 입구의 설정 파일(context.show)에 남는다.
    // 색 단계는 어느 표시든 쓴 비율로 정한다. 토큰 수는 k 단위 정수 — 내림이라 999.9k 가 1000k 로 보이지 않는다
    const ctxTok = (n) => (n >= 1e6 ? fmtTok(n) : n >= 1000 ? `${Math.floor(n / 1000)}k` : String(n));
    const ctxStat = (c) => {
      const tokens = settings.context.show === 'tokens';
      const text = tokens ? `${ctxTok(c.tokens)} / ${ctxTok(c.max)}` : `${Math.round(c.pct)}%`;
      const tip = tokens ? `${Math.round(c.pct)}% · 누르면 비율로` : `${fmtTok(c.tokens)} / ${fmtTok(c.max)} · 누르면 토큰 수로`;
      const flip = () => void rpc('settings.set', { settings: { context: { show: tokens ? 'used' : 'tokens' } } }).then(setSettings, () => {});
      return h('button', { class: 'grp ctxshow', title: tip, onclick: flip }, icon('box'), h('span', {}, 'ctx ', h('b', { class: ctxLevel(c.pct, settings.context) }, text)));
    };
    // 비용에 올리면 총 소모 토큰 — 리밋처럼 작은 툴팁 (사용자 2026-10-13). 입력 = 캐시 읽기 + 캐시 쓰기 + 그 외.
    // Codex 의 input 은 캐시 읽기를 이미 포함한다 (OpenAI 계열 usage), Claude 의 input 은 캐시를 뺀 나머지다
    const other = (info?.vendor ?? ready?.vendor) === 'codex' ? Math.max(0, usage.input - usage.cacheRead) : usage.input;
    const kv = (k, n, sub) => [h('span', { class: sub ? 'sub' : '' }, k), h('span', {}, fmtTok(n))];
    const tok = h('span', { class: 'v tok' }, kv('입력', other + usage.cacheRead + usage.cacheWrite), kv('캐시 읽기', usage.cacheRead, true), kv('캐시 쓰기', usage.cacheWrite, true), kv('그 외', other, true), kv('출력', usage.output));
    // 줄 끝에 있으면 툴팁이 화면 오른쪽 밖으로 나간다 — 올릴 때 재서 안쪽으로 민다
    const fit = () => { tok.style.left = ''; const over = tok.getBoundingClientRect().right - (document.documentElement.clientWidth - 8); if (over > 0) tok.style.left = `${-over}px`; };
    stat.replaceChildren(...[
      cwd && h('span', { class: 'grp where' }, icon('folder'), h('span', { class: 'name', title: cwd }, cwd.split('/').filter(Boolean).pop() ?? cwd), iconBtn('copy', '전체 경로 복사', copyOf(cwd))),
      status?.repo && h('span', { class: 'grp where' }, icon('branch'), h('span', { class: 'name' }, status.repo, status.branch ? h('span', { class: 'dim' }, ` (${status.branch})`) : '')),
      lims.length && h('span', { class: 'grp lims' }, ...lims, limTip),
      ctx && ctxStat(ctx),
      !models?.provider && h('span', { class: 'grp cost', onmouseenter: fit }, icon('coin'), h('span', {}, usage.turns && !costKnown ? '—' : usage.cost ? `$${usage.cost.toFixed(2)}` : '$0'), tok), // 턴이 있는데 비용을 모르면(가격표에 없는 Codex 모델) —
    ].filter(Boolean));
  }
  // ---- 같은 가족의 세션 (ticket slcode-web-session-url) — 웹은 링크(같은 탭, Ctrl+클릭은 새 탭), 카드는 플러그인에 그 카드로 옮겨 달라고 한다
  const famName = (s) => s.title || s.id;
  const famGo = (s, cls, ...kids) => h('a', { class: cls, href: viaHost ? '#' : `s/${encodeURIComponent(s.id)}`, onclick: (e) => {
    if (!viaHost && (!opts.navigate || e.ctrlKey || e.metaKey || e.shiftKey)) return; // 새 탭·새 창은 브라우저 몫
    e.preventDefault();
    closePop();
    if (viaHost) hostPost({ type: 'slcode.goto', target: s.id }); else opts.navigate(s.id);
  } }, ...kids);
  // 복제본의 복제 지점 표지 (ticket slcode-session-fork, 사용자 2026-11-08) — forked from <원본 이름> (<원본 id>), id 는 가족 메뉴와 같은 링크.
  // 이름은 가족 목록에서 — 목록이 표지보다 늦게 오면 받은 뒤 다시 그린다. 이름이 없는 세션은 id 만
  const forkMarks = new Set();
  function paintForkMark(el) {
    const title = family?.sessions.find((s) => s.id === el._pid)?.title;
    el.replaceChildren('forked from ', ...(title ? [`${title} (`] : []), famGo({ id: el._pid }, 'fork-src', el._pid), ...(title ? [')'] : []));
  }
  function forkMark(pid) { const el = h('div', { class: 'notice' }); el._pid = pid; paintForkMark(el); forkMarks.add(el); return el; }
  function paintFamily() {
    for (const el of forkMarks) paintForkMark(el);
    paintWk();
  }
  async function loadFamily() {
    let r;
    try { r = await rpc('serve.sessions'); } catch { return; }
    if (JSON.stringify(r) === JSON.stringify(family)) return;
    family = r; paintFamily(); paintLock(); paintMark();
    if (refused && r.sessions.some((s) => s.id === refused && s.live)) location.reload(); // 안내를 보던 세션이 다시 켜졌다
  }
  setInterval(() => { if (connected && !document.hidden && !behind()) void loadFamily(); }, 5000);
  // ---- 팀원 세션 (ticket slcode-team-agent, 사용자 2026-11-08) — 입력 제어 중인 팀원: 입력 상자는 흐리고 가운데 자물쇠만 눌린다. 어느 세션이 쥐었는지는 세션 메뉴에서 본다
  //      (입력창 위의 리더 줄은 사용자가 뺐다 — "another session" 은 자물쇠에만).
  // 자물쇠 → 확인 창 → 끊기(session.unlock, 일방향 — 되돌리는 버튼은 없다). 끊은 뒤와 입력 제어가 없는 팀원은 보통 세션처럼 보인다. 승인 카드는 잠금 중에도 눌린다(입력창 자리에 뜬다).
  // 웹·카드·1단 카드가 이 화면을 같이 쓴다
  const confirmCut = h('dialog', { class: 'confirm cut' },
    h('h2', {}, 'Cut from another session?'),
    h('p', {}, '이 세션을 직접 다루게 됩니다. 되돌릴 수 없습니다.'),
    h('ul', {}, h('li', {}, 'another session 은 이 세션에 더 이상 지시하지 못합니다.'), h('li', {}, '이 세션의 답과 질문은 another session 에 가지 않습니다.'), h('li', {}, '메시지는 계속 주고받을 수 있습니다.')),
    h('div', { class: 'btns' },
      h('button', { onclick: () => confirmCut.close() }, '취소'),
      h('button', { class: 'danger', onclick: () => {
        confirmCut.close();
        rpc('session.unlock', { id: current }).catch((e) => push(h('div', { class: 'meta err' }, e.message)));
      } }, '끊기')));
  closeOnBackdrop(confirmCut);
  el.append(confirmCut);
  lockOver.append(h('button', { title: 'Cut from another session', onclick: () => confirmCut.showModal() }, icon('lock'), h('span', {}, 'Controlled by another session')));
  function paintLock() {
    const locked = !!info?.locked;
    composer.classList.toggle('locked', locked);
    for (const b of [addBtn, modeBtn, modelBtn, stopBtn]) b.disabled = locked;
    input.disabled = info?.state === 'exited' || locked;
    lockOver.hidden = !locked;
    canSend(); paintHero();
  }
  // 리더: 팀원의 대기 도구 승인 (사용자 결정 3) — 입력창 위에 "팀원 <이름>" 한 줄씩, 여기서 [허용]·[거부].
  // 질문(AskUserQuestion)은 띄우지 않는다 — card list·notification box 에 이미 보인다 (사용자 2026-12-04)
  let kids = []; // session.children — 실행 중 줄·사이드바가 작업 중인 팀원을 센다 (옛 core 의 ChildView 엔 state 가 없다)
  function paintKids(list) {
    kids = list ?? []; renderSide();
    const rows = [];
    for (const k of list ?? []) for (const req of k.pending) {
      if (req.name === 'AskUserQuestion') continue;
      const row = h('div', { class: 'kid-ask' });
      const decide = (decision) => () => {
        for (const b of row.querySelectorAll('button')) b.disabled = true;
        rpc('session.childApprove', { id: current, child: k.id, requestId: req.requestId, decision }).catch((e) => { for (const b of row.querySelectorAll('button')) b.disabled = false; push(h('div', { class: 'meta err' }, e.message)); });
      };
      row.append(h('span', { class: 'kind' }, '승인'), h('span', { class: 'who' }, `팀원 ${famName(k)}`),
        h('span', { class: 'what' }, `${toolLabel(req.name)} ${toolArg(req.name, req.input)}`), h('span', { class: 'gap' }),
        h('button', { class: 'primary', onclick: decide('allow') }, '허용'), h('button', { onclick: decide('deny') }, '거부'),
        famGo(k, 'kid-open', '열기'));
      rows.push(row);
    }
    kidAsks.hidden = !rows.length;
    kidAsks.replaceChildren(...rows);
  }
  const loadKids = () => rpc('session.children', { id: current }).then((r) => paintKids(r.children), () => paintKids([])); // 옛 core 엔 없다

  /** 주소가 가리키는 세션을 열 수 없다 — 그 세션을 열지 않고 사유와 메인 세션 링크를 보인다. 다른 세션으로 말없이 옮기지 않는다 */
  function refuseSession(id, me) {
    setState('exited');
    if (!me) pill.textContent = '열 수 없음'; // 그 세션이 끝난 것이 아니다
    if (refused === id) return; // 다시 붙을 때마다 쌓이지 않게
    refused = id;
    paintWk(); // 부모로 돌아가는 알약
    const main = family.sessions.find((s) => s.id === family.main);
    // 꺼진 사이드챗 칸 — 메인은 바로 옆이라 메인 링크 대신, 메인의 사이드챗을 serve.pair 로 다시 띄워 이 칸을 갈아 끼운다 (ticket dualchat-any-vendor, 사용자 2026-12-13 '되돌릴 방법')
    const side = me?.parent?.kind === 'pair';
    push(h('div', { class: 'meta err fam-refused' }, me ? `꺼진 세션입니다: ${famName(me)}` : `이 화면에서 열 수 없는 세션입니다: ${id}`, ' ',
      side ? h('a', { class: 'fam-back', href: '#', onclick: (e) => { e.preventDefault(); opts.dual.open(me.parent.id); } }, '사이드챗 다시 열기')
        : main ? famGo(main, 'fam-back', `메인 세션 열기 (${famName(main)})`) : null));
  }

  // ---- 입력창 위 알약 (ticket slcode-sidebar-revamp, 사용자 2026-11-25 — Paseo 의 "● 4 working" 을 참고한 후보 C).
  // 아이콘은 세션 알약이 로봇, 실행 중 알약이 >_ (ticket pill-icons-distinct, 사용자 2026-12-11 후보 B — 둘 다 동그라미라 구분되지 않았다).
  // "세션 N ▾" 은 아래 세션이 있으면 보이고 누르면 지금 세션 아래의 목록(전엔 헤더의 가족 메뉴), 작업 중인 팀원이 있으면 로봇이 파래지고 눈이 깜박인다. "N 실행 중" 은 벤더 서브에이전트(tasks)·background 가 있을 때만이고
  // 누르면 에이전트와 background 를 나눈 목록. 팀원 세션은 세지 않는다 — '세션 N' 목록에서 본다 (ticket slcode-small-fixes-1204-2, 사용자 2026-12-04). 목록은 알약 위로 열리고, 행 아이콘은 벤더 로고 + 오른쪽 아래 상태 점. 사이드바가 열려 있어도 보인다
  const workingKids = () => kids.filter((k) => k.state && k.state !== 'idle' && k.state !== 'exited');
  const goTask = (card) => { closePop(); card.open = true; const run = card.parentElement?.closest('.tool.run'); if (run) run.open = true; card.scrollIntoView({ block: 'center' }); };
  let popOpen = null; // 'fam' | 'run' | 'mail' | 'flow' | null
  // 세션 목록은 지금 세션과 그 아래만, 처음엔 바로 아래 자식만 보인다. 자식이 있는 줄은 왼쪽 › 로 그 아래를 펼친다 (ticket session-pill-own-subtree, 사용자 2026-12-11 후보 1).
  // 꺼진 세션은 깊이마다 맨 아래 한 줄로 접어 두고, 그 줄을 누르면 펼친다 (ticket session-pill-closed, 사용자 2026-12-05 후보 A). 목록을 닫으면 모두 다시 접힌다.
  // famOpen 은 아래를 펼친 세션, famMore 는 꺼진 세션 줄을 펼친 세션(그 줄의 부모)의 id
  const famOpen = new Set(), famMore = new Set();
  let famMoreJump = null;
  const closePop = () => { if (popOpen) { popOpen = null; paintWk(); } };
  // 목록과 알약 밖을 누르면 닫는다 — 알약 줄의 빈 곳·출력 창도 바깥 (사용자 2026-11-26). 알약은 제 click 으로 여닫는다
  el.addEventListener('pointerdown', (e) => { const k = e.target.closest?.('.pop, .pl'); if (popOpen && k?.parentNode !== wk && !flowBtn.contains(e.target)) closePop(); });
  // 목록이 열려 있으면 Esc 는 목록만 닫는다 (사용자 2026-11-26) — 입력창의 중단·비우기·되돌리기로 가지 않게 capture 에서 먼저 받는다
  document.addEventListener('keydown', (e) => { if (popOpen && e.key === 'Escape' && !e.isComposing && !behind()) { e.preventDefault(); e.stopPropagation(); closePop(); } }, true);
  const vendorOf = (s) => (s.id === current ? info?.vendor ?? ready?.vendor : s.vendor) ?? 'claude';
  /** 벤더 로고 + 상태 점(work·pend·idle·off, 없으면 점 없음) */
  const vic = (vendor, st) => h('span', { class: 'vi' }, logo(vendor), st ? h('span', { class: `bd ${st}` }) : null);
  const popRow = (tag, attrs, icn, title, sub, ...acts) => h(tag, { ...attrs, class: `r${attrs.class ? ` ${attrs.class}` : ''}` }, h('span', { class: 'ic' }, icn), h('span', { class: 't' }, title), h('span', { class: 's' }, sub), acts.length ? h('span', { class: 'act' }, ...acts) : null);
  const KIND = { child: '팀원', fork: '복제', pair: '사이드챗' };
  const KID_STATE = { running: ['work', '작업 중'], requires_action: ['pend', '승인 대기'], starting: ['work', '시작 중'], idle: ['idle', '대기'] };
  /** depth 는 지금 세션 아래 몇 단계인가(0 이 바로 아래), open 은 아래 세션이 있으면 펼쳤는가(없으면 null — › 를 두지 않는다) */
  function famRow(s, depth = 0, open = null) {
    const me = s.id === current, kid = kids.find((k) => k.id === s.id);
    const kind = s.id === family?.main ? '메인' : KIND[s.parent?.kind] ?? '';
    if (me) {
      const ctx = status?.context;
      const sub = [modelName || ready?.model, effortNow, modeName(info?.permissionMode ?? ready?.permissionMode), ctx ? `ctx ${fmtTok(ctx.tokens)} / ${fmtTok(ctx.max)} (${Math.round(ctx.pct)}%)` : null].filter(Boolean).join(' · ');
      return popRow('div', { class: 'cur' }, vic(vendorOf(s)), [famName(s), h('span', { class: 'tag' }, '지금 세션')], sub);
    }
    const [st, label] = !s.live ? ['off', '꺼짐'] : kid?.pending.length ? ['pend', '승인 대기'] : kid ? KID_STATE[kid.state] ?? ['idle', ''] : [null, ''];
    const fold = open === null ? null : h('button', { class: `subfold${open ? ' open' : ''}`, title: open ? '접기' : '아래 세션 펼치기', 'aria-expanded': String(open), onclick: (e) => {
      e.preventDefault(); e.stopPropagation(); // 줄(링크)은 그 세션으로 간다 — 단추는 펼치기만
      if (open) famOpen.delete(s.id); else { famOpen.add(s.id); opts.preload?.(family.sessions.filter((x) => x.parent?.id === s.id && x.live).map((x) => x.id)); }
      paintWk();
    } }, icon('chevron'));
    const a = famGo(s, `r${s.live ? '' : ' off'}`, fold, h('span', { class: 'ic' }, vic(vendorOf(s), st)), h('span', { class: 't' }, famName(s)),
      h('span', { class: 's' }, [kind, st === 'pend' ? h('span', { class: 'warn' }, label) : label].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))));
    if (depth) a.style.setProperty('--d', depth);
    return a;
  }
  const taskRow = ({ card, ev }) => {
    const u = ev.usage;
    return popRow('a', { onclick: () => goTask(card), title: ev.summary ?? null }, vic(info?.vendor ?? ready?.vendor ?? 'claude', 'work'), `${ev.agentType ?? 'task'} · ${ev.description ?? ''}`,
      [u ? `${(u.durationMs / 1000).toFixed(0)}s · ${fmtTok(u.tokens)} 토큰` : null, ev.lastTool].filter(Boolean).join(' · ') || '실행 중');
  };
  // Claude 의 Monitor·백그라운드 Bash 도 task 이벤트로 온다 (task_type local_bash, 서브에이전트는 local_agent — 2026-11-28 SDK 0.3.322 실측).
  // 이벤트에 종류를 싣지 않고 띄운 도구 카드 이름으로 갈라 background 칸에 둔다. 정지·출력 보기는 없고 누르면 피드의 그 도구 카드로 (ticket slcode-run-pop-monitor-as-bg, 사용자 2026-11-28)
  const isShell = (t) => t.card._tool?.name === 'Bash' || t.card._tool?.name === 'Monitor';
  const shellRow = ({ card, ev }) => {
    const { name, input } = card._tool, cmd = input?.command ?? input?.ws?.url;
    return popRow('a', { onclick: () => goTask(card), title: '도구 카드로' }, h('span', { class: 'term' }, icon('term')), ev.description || cmd || name,
      [name, ev.startedAt ? ago(ev.startedAt) : null, ev.description && cmd && cmd !== ev.description ? h('code', { class: 'cmd', title: cmd }, cmd) : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])));
  };
  function paintWk() {
    const mates = workingKids(), bg = bgRunning(), n = tasks.size + bg.length;
    const mail = [...queuedMail.values()].flat();
    if (popOpen === 'mail' && !mail.length) popOpen = null;
    const all = [...tasks.values()], shells = all.filter(isShell), agentTasks = all.filter((t) => !isShell(t));
    if (popOpen === 'run' && !n) popOpen = null;
    // 펼친 동안만 2초마다 background 목록을 다시 받는다 — 지난 시간·출력 크기 (생기고 끝나는 것은 session.bg 로 온다)
    term.sync(bgTasks, current);
    const tick = popOpen === 'run' && (bg.length || shells.length);
    if (tick && !bgTick) bgTick = setInterval(() => rpc('session.bgList', { id: current }).then((r) => paintBg(r.tasks, true), () => {}), 2000); else if (!tick && bgTick) { clearInterval(bgTick); bgTick = null; }
    const sessions = family?.sessions.length ? family.sessions : current ? [{ id: current, title: info?.title ?? null, parent: null, live: true }] : [];
    // 목록은 지금 세션 아래만 — 가족 목록(serve.sessions)은 부모·형제도 싣는다: '< 부모' 알약·forked from 표지의 이름과 flow 의 팀원 행이 쓴다 (ticket session-pill-own-subtree)
    const under = (id) => sessions.filter((s) => s.parent?.id === id);
    const mine = under(current);
    // 아래 세션이 없으면 세션 알약을 두지 않는다 (사용자 2026-11-26 — 혼자면 없다)
    const alone = !mine.length;
    if (popOpen === 'fam' && alone) popOpen = null;
    if (popOpen !== 'fam') { famOpen.clear(); famMore.clear(); }
    // 알약 숫자는 지금 세션과 바로 아래의 살아 있는 세션만 센다 — 손자부터는 세지 않는다. 살아 있는 것이 지금 세션 하나여도 꺼진 자식이 있으면 알약은 남는다 (ticket session-pill-closed)
    const liveN = 1 + mine.filter((s) => s.live).length;
    const fv = flowLive();
    if (popOpen === 'flow' && !fv) popOpen = null;
    const toggle = (key) => {
      popOpen = popOpen === key ? null : key;
      if (popOpen === 'fam') opts.preload?.(mine.filter((x) => x.live).map((x) => x.id));
      paintWk();
    };
    const pill = (key, cls, ...kids) => h('button', { class: `pl ${cls}${popOpen === key ? ' open' : ''}`, 'aria-expanded': String(popOpen === key), onclick: () => toggle(key) }, ...kids);
    let pop = null, moreRow = null;
    if (popOpen === 'fam') {
      pop = [famRow(sessions.find((s) => s.id === current) ?? { id: current, title: info?.title, live: true })];
      // 한 깊이: 살아 있는 세션, 그 아래 꺼진 세션 줄. 펼친 세션은 바로 아래에 그 아래 깊이를 잇는다
      const level = (id, depth) => {
        const ks = under(id), offs = ks.filter((s) => !s.live);
        for (const s of ks.filter((s) => s.live)) branch(s, depth);
        if (!offs.length) return;
        const open = famMore.has(id);
        const row = h('div', { class: `more${depth ? ' sub' : ''}${open ? ' open' : ''}`, onclick: () => { if (open) famMore.delete(id); else { famMore.add(id); famMoreJump = id; } paintWk(); } }, h('span', { class: 'chev' }, '›'), `꺼진 세션 ${offs.length}개`);
        if (depth) row.style.setProperty('--d', depth);
        if (famMoreJump === id) moreRow = row;
        pop.push(row);
        if (open) for (const s of offs) branch(s, depth);
      };
      const branch = (s, depth) => {
        const has = under(s.id).length > 0, open = has && famOpen.has(s.id);
        pop.push(famRow(s, depth, has ? open : null));
        if (open) level(s.id, depth + 1);
      };
      level(current, 0);
    }
    else if (popOpen === 'run') {
      const agents = agentTasks.map(taskRow);
      const back = [...shells.map(shellRow), ...bg.map(bgRow)];
      pop = [agents.length ? h('div', { class: 'gh' }, `에이전트 ${agents.length}`) : null, ...agents, back.length ? h('div', { class: 'gh' }, `background ${back.length}`) : null, ...back];
    } else if (popOpen === 'mail') pop = mail;
    else if (popOpen === 'flow') pop = flowPop(fv, sessions);
    // 팀원(자식) 세션은 맨 앞에 부모로 돌아가는 알약 (사용자 2026-11-25, Paseo 처럼). 복제본도 원본으로 (ticket session-pill-own-subtree, 사용자 2026-12-11 — 목록에 원본이 없어졌다)
    // 열지 못한 꺼진 팀원 화면(refuseSession)은 info 가 없다 — 관련 세션 목록의 parent 로
    const par = info?.parent ?? family?.sessions.find((x) => x.id === (current ?? refused))?.parent;
    const up = par?.kind === 'child' || par?.kind === 'fork' ? sessions.find((x) => x.id === par.id) ?? { id: par.id, title: null } : null;
    // 출력 창은 떼지 않는다 — 다시 붙이면 스크롤이 맨 위로 간다. 열린 목록은 다시 그려도 스크롤 자리를 지킨다 (펼친 꺼진 세션을 보는 동안 맨 위로 튀지 않게)
    const oldPop = wk.querySelector(':scope > .pop'), keepTop = oldPop?._key === popOpen ? oldPop.scrollTop : 0;
    for (const c of [...wk.children]) if (c !== term.el) c.remove();
    const popEl = pop ? h('div', { class: `pop${popOpen === 'flow' ? ' fpop' : ''}${popOpen === 'fam' && mine.some((s) => under(s.id).length) ? ' tree' : ''}` }, ...pop) : null;
    wk.prepend(...[
      up ? famGo(up, 'pl back', icon('chevron'), h('span', { class: 'nm' }, famName(up))) : null,
      alone ? null : pill('fam', `${mates.length ? 'busy' : 'calm'} fam-chip`, icon('bot'), `세션 ${liveN} ▾`),
      n ? pill('run', 'busy run-chip', icon('term'), `${n} 실행 중`) : null,
      mail.length ? pill('mail', 'busy mail-chip', icon('mail'), `읽기 전 ${mail.length}`) : null,
      popEl].filter(Boolean));
    if (popEl) {
      popEl._key = popOpen; popEl.scrollTop = keepTop;
      if (moreRow) popEl.scrollTop = moreRow.offsetTop - 5; // 막 펼쳤으면 접힌 줄을 목록 위쪽으로 올려 펼친 세션이 보이게
    }
    famMoreJump = null;
    if (!term.el.parentNode) wk.append(term.el);
    flowBtn.hidden = !fv;
    flowBtn.className = `ghost flowb${fv?.state === 'running' ? ' busy' : fv?.state === 'blocked' ? ' blk' : ''}${popOpen === 'flow' ? ' open' : ''}`;
    flowBtn.onclick = () => toggle('flow');
    flowBtn.replaceChildren(...(fv ? flowChip(fv) : []));
  }

  // ---- background 작업 (ticket slcode-background-run-tool) — session.bgList·session.bg 로 받는다. 끝난 것은 세지 않는다.
  // 행마다 설명(없으면 명령)·지난 시간·로그 크기·명령·중지, 행을 누르면 출력 창(bgterm.js) — 목록은 열린 채로, 바깥을 눌러야 닫힌다. 중지는 화면에서 사람이 끈 것 — 에이전트에게 메시지는 가지 않는다
  let bgTasks = [], bgTick = null;
  const bgRunning = () => bgTasks.filter((t) => t.endedAt === undefined);
  const fmtBytes = (n) => (n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
  const ago = (ms) => { const s = Math.max(0, Math.floor((Date.now() - ms) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; }; // 짧게 16h 2m (사용자 2026-11-26)
  // 중지는 두 번 눌러야 끈다 (사용자 2026-11-25) — 한 번 누르면 빨간 '중지' 로 바뀌고 4초 안에 다시 누르면 끈다. 다른 곳을 누르면 곧바로 네모로 돌아간다.
  // 목록·출력 창을 다시 그려도 남게 밖에 둔다. 되돌릴 때는 다시 그리지 않고 단추 모양만 바꾼다 — 누른 행이 pointerdown 에 바뀌면 그 click 이 사라진다
  let armed = null; const stopping = new Set();
  const stopLook = (b, on) => {
    b.classList.toggle('arm', on);
    b.title = on ? '한 번 더 누르면 끕니다' : '중지 — 프로세스 그룹을 끕니다 (SIGTERM, 5초 뒤 SIGKILL)';
    b.setAttribute('aria-label', on ? '중지 확인' : '중지');
    b.replaceChildren(on ? '중지' : icon('stop'));
  };
  const disarm = () => { clearTimeout(armed?.timer); armed = null; for (const b of el.querySelectorAll('.bgstop.arm')) stopLook(b, false); };
  el.addEventListener('pointerdown', (e) => { if (armed && !e.target.closest?.('.bgstop.arm')) disarm(); });
  function bgStopBtn(t) {
    if (stopping.has(t.id)) return h('button', { class: 'bgstop', disabled: '' }, '끄는 중…');
    const b = h('button', { class: 'bgstop', onclick: (e) => {
      e.stopPropagation();
      if (armed?.task !== t.id) { disarm(); armed = { task: t.id, timer: setTimeout(disarm, 4000) }; return paintWk(); }
      disarm(); stopping.add(t.id); paintWk();
      rpc('session.bgStop', { id: current, task: t.id, by: 'user' }).catch((err) => push(h('div', { class: 'meta err' }, err.message))).finally(() => { stopping.delete(t.id); paintWk(); });
    } });
    stopLook(b, armed?.task === t.id);
    return b;
  }
  function bgRow(t) {
    return popRow('div', { class: 'bgit', title: '출력 보기', onclick: () => term.open(t, current) }, h('span', { class: 'term' }, icon('term')), t.description || t.command,
      [ago(t.startedAt), t.size ? `로그 ${fmtBytes(t.size)}` : null, t.description ? h('code', { class: 'cmd', title: t.command }, t.command) : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])),
      bgStopBtn(t));
  }
  function paintBg(list, tick = false) {
    if (list) bgTasks = list;
    if (tick) paintWk(); else renderSide(); // renderSide 가 알약도 다시 그린다
  }
  const loadBg = () => rpc('session.bgList', { id: current }).then((r) => paintBg(r.tasks), () => paintBg([]));

  // ---- flow 알약 (ticket slcode-flow-status-line, 사용자 결정 2026-11-28 — 후보 A) — 진행 중인 flow 의 지금 노드. 도는 스크립트는 맥동 점과 지난 시간,
  // 멈춤(blocked)은 노란 글자, 직전 스크립트가 실패했으면 끝에 빨간 exit N. 붙을 때 session.flowStatus 한 번, 그 뒤는 core 의 session.flow 로만 다시 그린다(폴링 없음).
  // 누르면 위로 목록: 정의 파일, 지나온 스크립트 최근 셋(위쪽이 그라데이션으로 사라짐)과 지금 진행 중인 것 하나, '자세히' 로 전부. 끝내는 단추는 두지 않는다 — 에이전트에게 끄라고 말하면 된다(사용자 2026-11-28)
  let flowView = null, flowTick = null, flowMore = false;
  const flowLive = () => (flowView && ['waiting', 'running', 'blocked'].includes(flowView.state) ? flowView : null);
  const since = (ms) => h('span', { 'data-since': String(ms) }, ago(ms)); // 도는 스크립트의 지난 시간 — 1초마다 글자만 바꾼다
  const runEnd = (r) => (r.code !== null ? `exit ${r.code}` : `killed${r.signal ? ` ${r.signal}` : ''}`);
  // 조건 노드(cond)는 예·아니오를 회색으로 — 아니오는 실패가 아니다 (ticket slcode-orchestrate-role-switch)
  const runAns = (r) => (r.cond && r.code !== null ? (r.code === 0 ? '예' : '아니오') : null);
  function flowChip(v) {
    const pre = flowCrumb(v, ' › ');
    if (v.state === 'running') return [h('span', { class: 'rd' }), h('span', {}, pre, `${v.flow} · ${v.node} 실행 중 · `, since(v.run?.startedAt ?? Date.now()))];
    if (v.state === 'blocked') return [icon('flow'), h('span', {}, pre, `${v.flow} · ${v.node} 멈춤`)];
    // 방문 수(3/50)는 두지 않는다 — 피드의 flow 카드에 있다 (ticket slcode-composer-pill-row, 사용자 2026-12-04)
    // 마지막 스크립트의 0 아닌 종료는 붙이지 않는다 — next 길의 실패는 갈 곳으로 이어진 갈림길이고, 실패는 멈춤(blocked)뿐이다 (사용자 2026-12-04)
    return [icon('flow'), h('span', {}, pre, `${v.flow} · ${v.node}${v.teammate?.as ? ` · 팀원 ${v.teammate.as}` : ''}`)];
  }
  /** 바깥 flow 들 — 맨 아래부터 `a › b › ` 를 흐린 글자로 (ticket slcode-flow-stack, 사용자 2026-11-29 후보 B) */
  const flowCrumb = (v, end) => (v.outer?.length ? h('span', { class: 'fout' }, `${v.outer.map((x) => x.flow).reverse().join(' › ')}${end}`) : null);
  const flowFile = (p, cls, ...kids) => { const l = fileLink(p); return h('a', { class: cls, href: l.href, 'data-open': l.open, target: '_blank', rel: 'noopener', title: p }, ...kids); };
  /** 스크립트 한 번 — 누르면 그 로그 */
  const logRow = (p, title, sub) => flowFile(p, 'r', h('span', { class: 'ic' }, h('span', { class: 'term' }, icon('term'))), h('span', { class: 't' }, title), h('span', { class: 's' }, sub));
  // 목록 (사용자 2026-11-28 다시 정함) — 지금 진행 중인 것 하나만: 스크립트는 그 스크립트와 지난 시간(누르면 로그), 팀원 노드는 그 팀원 세션 행(누르면 그 세션),
  // 메인 노드는 이 세션 행과 진행 중·대기, 멈춤은 사유. 에이전트가 볼 선·안내는 두지 않는다. 오래된 실행 기록은 '자세히' 를 눌러야 보인다
  function flowNow(v, sessions) {
    if (v.state === 'blocked') {
      return popRow('div', { class: 'cur fblk' }, icon('flow'), `${v.node} 에서 멈춤`, '더 가지 않습니다');
    }
    if (v.state === 'running' && v.run) return logRow(v.run.log, v.node, ['실행 중 · ', since(v.run.startedAt)]);
    if (v.kind === 'team' && !v.teammate) return popRow('div', { class: 'cur' }, vic(vendorOf({ id: current })), `팀원 · ${v.node}`, '띄우는 중');
    if (v.teammate) return famRow(sessions.find((s) => s.id === v.teammate.id) ?? { id: v.teammate.id, title: v.teammate.as ?? null, parent: { kind: 'child' }, live: true });
    const st = info?.state ?? 'idle', [dot, label] = st === 'running' ? ['work', '진행 중'] : st === 'requires_action' ? ['pend', '승인 대기'] : ['idle', '대기'];
    return popRow('div', { class: 'cur' }, vic(vendorOf({ id: current }), dot), [`메인 · ${v.node}`], label);
  }
  // 지나온 스크립트 (사용자 2026-11-28) — GitHub Actions 의 step 처럼 한 줄: 성공·실패 아이콘, 이름, 실패면 exit N, 오른쪽에 걸린 시간. 누르면 로그.
  // 지금 행 위에 최근 셋을 오래된 것이 위로, 위쪽이 그라데이션으로 사라지게. '자세히' 는 전부를 스크롤로 보인다. notice 원문은 에이전트용이라 보이지 않는다(사용자 2026-11-28)
  const runRow = (r) => flowFile(r.log, `fstep ${runAns(r) ? 'cond' : r.code === 0 ? 'pass' : 'fail'}`,
    icon(runAns(r) ? 'flow' : r.code === 0 ? 'passed' : 'failed'), h('span', { class: 't' }, r.node), runAns(r) ? h('span', { class: 'ans' }, runAns(r)) : r.code === 0 ? null : h('span', { class: 'bad' }, runEnd(r)),
    h('span', { class: 'gap' }), h('span', { class: 'dur', title: `${ago(r.endedAt)} 전` }, ago(Date.now() - (r.endedAt - r.startedAt))));
  /** '자세히' 의 전부 — 최근 몇 줄 높이로 자르고 맨 아래(최근)에서 시작한다. 위로 가려진 줄이 있으면 위 끝을 서서히 가린다 */
  function flowSteps(runs) {
    const box = h('div', { class: 'fsteps all' }, runs.map(runRow));
    const cut = () => box.classList.toggle('cut', box.scrollTop > 0);
    box.onscroll = cut;
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; cut(); });
    return box;
  }
  function flowPop(v, sessions) {
    // 위쪽 그라데이션은 가려진 지난 실행이 있을 때만 — 셋 이하면 다 보이므로 흐리지 않는다 (사용자 2026-11-29)
    const past = flowMore ? flowSteps(v.runs) : v.runs.length ? h('div', { class: `fsteps${v.runs.length > 3 ? ' fade' : ''}` }, v.runs.slice(-3).map(runRow)) : null;
    const more = v.runs.length > 3 ? h('button', { class: 'fmore', onclick: (e) => { e.stopPropagation(); flowMore = !flowMore; paintWk(); } }, flowMore ? '접기' : '자세히') : null;
    return [
      h('div', { class: 'fh' }, icon('flow'), flowCrumb(v, ' ›'), h('b', {}, v.flow), v.description ? h('span', { class: 'dim' }, v.description) : null, h('span', { class: 'gap' }), flowFile(v.file, 'flk', '정의 보기')),
      past,
      flowNow(v, sessions),
      more ? h('div', { class: 'ffoot' }, more) : null];
  }

  function paintFlow(v) {
    flowView = v;
    flowFill();
    toolFill();
    const lv = flowLive(), tick = lv?.state === 'running' || !!lv?.teammate;
    if (tick && !flowTick) flowTick = setInterval(() => { for (const e of [...wk.querySelectorAll('[data-since]'), ...flowBtn.querySelectorAll('[data-since]'), ...feed.querySelectorAll('.fcard [data-since]')]) e.textContent = ago(+e.dataset.since); }, 1000);
    else if (!tick && flowTick) { clearInterval(flowTick); flowTick = null; }
    paintWk();
  }
  const loadFlow = () => rpc('session.flowStatus', { id: current }).then((r) => paintFlow(r.view), () => paintFlow(null));

  // ---- 사이드바 (ticket slcode-sidebar-revamp, 사용자 2026-11-26) — 맨 위에 고정한 글 줄(모델·세션 id·벤더 세션 id), 할 일이 있을 때만 붙는 줄,
  // 가로줄 아래 활동 기록, 그 아래 '세션 구성' 한 줄(누르면 창, preview.js). 접는 칸은 두지 않는다.
  // 뺀 것: 상태·연결(헤더 알약), 권한 모드(입력창), 사용량(입력창 아래 비용 툴팁), 슬래시 명령(입력창의 / 목록), raw
  const mcpList = () => mcp ?? ready?.mcp ?? [];
  const kv = (rows) => h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v ?? '—')]));
  // 창 안의 조각 — 쓰는 system prompt 고르기 (ticket slcode-prompt-library). 이 세션이 쓰는 프롬프트·판, 새 판이 있으면 올리기, 다른 프롬프트로 바꾸기. 세션은 스스로 따라가지 않는다(사용자 2026-11-17).
  // 바꾸면 턴이 끝난 뒤 core 가 같은 대화로 다시 뜨고 다음 턴부터 적용된다. 대화 전체가 캐시를 한 번 새로 쓴다. Codex·옛 core 는 없다
  function promptPart() {
    if (!sysp) return null;
    const fallback = plugs?.profile === 'default' ? '프로필 기본' : '벤더 기본';
    const cur = sysp.current, newer = cur && sysp.latest != null && sysp.latest > cur.version;
    return h('div', { class: 'plugs' },
      // 적용하지 못하고 벤더 기본으로 떴으면 그렇게 보이고 사유는 title 로
      kv([['쓰는 것', !cur ? fallback : sysp.failed ? h('span', { title: sysp.failed }, `벤더 기본 (${cur.name} 적용 못 함)`) : `${cur.name}${sysp.latest == null ? ' (지워짐)' : ''}`],
        ...(newer ? [['새로 저장됨', h('button', { disabled: promptBusy ? '' : null, onclick: () => setSystemPrompt(cur.name) }, promptBusy ? '턴이 끝나면 적용합니다' : '이 세션에 적용')]] : [])]),
      sysp.prompts.length ? h('select', { 'aria-label': '다른 프롬프트로 바꾸기', disabled: promptBusy ? '' : null, onchange: (e) => setSystemPrompt(e.target.value || null) },
        h('option', { value: '', selected: cur ? null : '' }, fallback),
        ...sysp.prompts.map((x) => h('option', { value: x.name, selected: cur?.name === x.name ? '' : null }, x.name))) : null);
  }
  // 에이전트 플러그인 — 실은 것과 지금 설정이 다르면 다시 싣기 (다음 턴 전에 적용, 지시문은 새 세션부터). 시작 프로필(ticket slcode-session-profile)은 default 가 아닐 때만 — 실은 플러그인이 없어도(minimal) 보인다
  const profileOf = () => (plugs?.profile && plugs.profile !== 'default' ? plugs.profile : null);
  function plugPart() {
    const profile = profileOf();
    if (!plugs || !(plugs.plugins.length || plugs.added.length || profile)) return null;
    const stale = plugs.plugins.some((p) => p.current !== p.build);
    return h('div', { class: 'plugs' },
      kv([...(profile ? [['프로필', profile]] : []), ...plugs.plugins.map((p) => [h('span', { title: p.values }, `${p.name} ${p.version}`), p.current == null ? '지워짐' : p.current === p.build ? '최신' : '설정 바뀜']),
        ...plugs.added.map((n) => [n, '새 세션부터'])]),
      plugs.plugins.length || plugs.added.length ? h('button', { disabled: !stale || plugBusy || plugs.pending ? '' : null, title: ready?.vendor === 'codex' ? '바뀐 skill 과 명령을 이 세션에 다시 싣습니다. MCP·지시문·bin·env 는 새 세션부터 적용됩니다' : '바뀐 part·옵션을 이 세션에 다시 싣습니다. 지시문은 새 세션부터 적용됩니다', onclick: reloadPlugins },
        plugs.pending ? '턴이 끝나면 다시 싣습니다' : plugBusy ? '다시 싣는 중…' : '다시 싣기') : null);
  }
  // MCP 서버 하나 — failed 는 사유(있으면)와 다시 연결 버튼. 다시 연결은 그 서버 하나만, 세션·대화는 그대로
  function mcpPart(name) {
    const m = mcpList().find((x) => x.name === name);
    if (!m) return null;
    return h('div', { class: `mcpf${m.status === 'failed' ? ' bad' : ''}` },
      h('span', { class: 'st' }, m.status !== 'failed' ? m.status : mcpBusy === m.name ? '다시 연결 중' : 'failed'),
      m.status === 'failed' ? h('button', { title: '다시 연결', disabled: mcpBusy ? '' : null, onclick: () => retryMcp(m.name) }, icon('retry'), '다시 연결') : null,
      m.error ? h('div', { class: 'why' }, m.error) : null);
  }
  function contextSection() {
    if (el.classList.contains('side-open')) loadContext();
    if (context?.files?.length === 0) return null;
    const limit = 4, files = context?.files ?? [], folders = contextFolders(files);
    const visible = contextAll ? files : files.slice(0, limit);
    const toggle = (more) => {
      if (more) contextAll = !contextAll;
      else { contextOpen = !contextOpen; contextAll = false; }
      renderSide();
      side.querySelector(more ? '.ctx-more' : '.ctx-toggle')?.focus({ preventScroll: true });
    };
    const label = context?.error ? '조회 실패' : context?.files ? String(files.length) : '…';
    return h('section', { class: 'sec ctx' },
      h('h4', {}, h('button', { class: 'ctx-toggle', 'aria-expanded': String(contextOpen), onclick: () => toggle(false) },
        '컨텍스트 파일', h('span', {}, label), icon('chevron'))),
      ...(contextOpen ? visible.map((f, i) => h('button', { class: 'row go', title: f.path, onclick: () => pv.open('memory', contextKey(f)) },
        h('span', { class: 'v' }, contextName(f), h('small', {}, folders[i])),
        h('span', { class: 'ctx-from' }, contextSource(f)), glyph('next'))) : []),
      contextOpen && files.length > limit ? h('button', { class: 'ctx-more', 'aria-expanded': String(contextAll), onclick: () => toggle(true) },
        contextAll ? '간략히 보기' : `${files.length - limit}개 더 보기`) : null,
      contextOpen && context?.error ? h('button', { class: 'row dim', title: context.error, onclick: () => { context = null; renderSide(); } }, '다시 시도') : null);
  }
  function renderSide() {
    renderStat(); paintWk(); paintInsp(); // 남은 시간도 사이드바를 다시 그릴 때 같이 다시 잰다
    const row = (ico, ...kids) => h('div', { class: 'row' }, ico, ...kids);
    const idRow = (ico, v, what) => (v ? row(ico, h('span', { class: 'v', title: what }, v), iconBtn('copy', `${what} 복사`, copyOf(v))) : null);
    // 할 일이 있을 때만 — 누르면 그 자리로(승인 카드) 또는 창의 그 항목으로
    const go = (cls, ico, text, onclick) => h('button', { class: `row go ${cls}`, onclick }, icon(ico), h('span', { class: 'v' }, text));
    const vendor = info?.vendor ?? ready?.vendor;
    // 지금 프로필 (ticket profile-start-friction, 사용자 2026-12-09) — default 도 늘 보이고 누르면 프로필 고르기 메뉴(ticket chat-profile-switch), 바꿀 수 없으면 세션 구성 창의 세션 탭. 첫 메시지 전에 고른 것은 고른 이름.
    // 올리면 요약 줄과 실린 에이전트 플러그인. 프로필을 따르지 않는 Antigravity 는 뺀다
    const profile = vendor === 'antigravity' ? null : profWant ?? profilesNow?.current ?? plugs?.profile;
    const profTip = profile && [profilesNow?.profiles.find((p) => p.name === profile)?.summary, profWant && profWant !== profilesNow?.current ? '첫 메시지를 보낼 때 적용합니다' : null,
      `실린 플러그인: ${(plugs?.plugins ?? []).filter((p) => p.current != null).map((p) => `${p.name} ${p.version}`).join(', ') || '없음'}`, profilesNow && !info?.locked ? '누르면 프로필 바꾸기' : '누르면 세션 구성'].filter(Boolean).join('\n');
    // 바꿀 수 있으면(입력 제어 중인 팀원이 아니고 session.profiles 를 받았으면) 고르기 메뉴, 아니면 전처럼 세션 구성 창의 세션 탭
    const canSwitch = !!profilesNow && !info?.locked;
    profRow = profile ? h('button', { class: 'row go', title: profTip, onclick: () => { if (canSwitch) { paintProfMenu(); profMenu.togglePopover(); if (profMenu.matches(':popover-open')) void loadProfiles(); } else pv.open('session'); } }, icon('layers'), h('span', { class: 'v' }, `프로필 ${profile}`)) : null;
    if (profMenu.matches(':popover-open')) { if (profRow && canSwitch) paintProfMenu(); else profMenu.hidePopover(); }
    const failed = mcpList().filter((m) => m.status === 'failed');
    const pend = [...cards.entries()].filter(([, c]) => !c.classList.contains('resolved'));
    const cur = sysp?.current, newer = cur && sysp.latest != null && sysp.latest > cur.version;
    // 할 일이 있으면 닫힌 패널의 단추에 점
    sideBtn.classList.toggle('alert', !!(pend.length || failed.length || (cur && sysp.failed) || newer || plugs?.plugins.some((p) => p.current !== p.build)));
    const sec = (title, extra, ...kids) => h('section', { class: 'sec' }, h('div', { class: 'sh' }, h('h4', {}, title), extra), ...kids);
    const nf = (n) => n.toLocaleString('en-US');
    // 변경 사항 — 커밋하지 않은 변경 (session.status diff). git repo 가 아니면 절째로 뺀다
    const changes = status?.repo ? sec('변경 사항', null, row(icon('branch'), h('span', { class: 'v', title: info?.cwd ?? '' }, status.branch ? `${status.repo} · ${status.branch}` : status.repo),
      status.diff ? h('span', { class: 'diff', title: '커밋하지 않은 변경 (추적하지 않는 새 파일 포함)' }, h('span', { class: 'add' }, `+${nf(status.diff.added)}`), h('span', { class: 'del' }, `-${nf(status.diff.removed)}`)) : null)) : null;
    // 사이드 채팅 — 이 세션의 짝(가장 늦게 만든 것, serve.pair 가 여는 것과 같다). 없으면 여는 줄. 짝 칸 자신에는 없다
    const pair = family?.sessions.filter((s) => s.parent?.kind === 'pair' && s.parent.id === current).pop();
    const sideChat = info?.parent?.kind === 'pair' ? null : sec('사이드 채팅', null,
      h('button', { class: `row go${pair ? '' : ' dim'}`, onclick: () => { closePeek(); openSide(); } }, icon('chat'), h('span', { class: 'v' }, pair ? famName(pair) : '사이드챗 열기')));
    // 소스 — 이 대화에 보낸 첨부(새것부터 셋)와 웹 검색·페이지 읽기 수. + 는 입력창의 파일 첨부, '모두 보기' 는 전체 목록 창
    const files = sourceFiles(), webs = [...webSrc.values()], nSearch = webs.filter((w) => !w.url).length;
    const sources = sec('소스', iconBtn('plus', '파일 첨부', () => { closePeek(); filePick.click(); }),
      ...files.slice(-3).reverse().map((f) => h('button', { class: 'row go', title: f.name, onclick: () => { closePeek(); void goPrompt(f.seq); } }, icon('file'), h('span', { class: 'v' }, f.name))),
      webs.length ? h('button', { class: 'row go', onclick: openSources }, icon('globe'), h('span', { class: 'v' }, [nSearch ? `웹 검색 ${nSearch}` : null, webs.length - nSearch ? `웹 페이지 ${webs.length - nSearch}` : null].filter(Boolean).join(' · '))) : null,
      files.length || webs.length ? h('button', { class: 'row go dim', onclick: openSources }, icon('listChecks'), h('span', { class: 'v' }, '모두 보기')) : h('div', { class: 'row dim' }, h('span', { class: 'v' }, '첨부·웹 검색이 아직 없습니다')));
    side.replaceChildren(
      ...[changes, sideChat, sources, vendor === 'antigravity' ? null : contextSection()].filter(Boolean),
      sec('세션', null, h('div', { class: 'top' },
        // 💻모델 — claude 상태줄과 같은 줄거리(폴더·repo·리밋·context·비용은 작성창 아래). 값은 SDK 가 주는 때(attach·turn.end)만 갱신 (사용자 2026-09-30)
        row(icon('cpu'), h('span', { class: 'v' }, modelName || ready?.model || '—')),
        idRow(icon('hash'), current, '세션 id'),
        idRow(logo(vendor ?? 'claude'), info?.vendorSessionId ?? ready?.vendorSessionId, vendor === 'codex' ? 'Codex thread id' : vendor === 'antigravity' ? 'Antigravity 대화 id' : 'Claude Code 세션 id'),
        profRow,
        ...pend.map(([, c]) => go('warn', 'hand', `승인 대기 · ${c._mark.querySelector('.kind').textContent} · ${c._mark.querySelector('.what').textContent}`, () => { closePeek(); showDock(c); })),
        failed.length ? go('err', 'triangleAlert', `MCP ${failed.map((m) => m.name).join(', ')} 실패`, () => pv.open('tool', `t${failed[0].name}`)) : null,
        cur && sysp.failed ? go('err', 'triangleAlert', `system prompt ${cur.name} 적용 못 함`, () => pv.open('prompt', 'sp')) : null,
        newer ? go('warn', 'info', `system prompt ${cur.name} 새 판`, () => pv.open('prompt', 'sp')) : null,
        plugs?.plugins.some((p) => p.current !== p.build) ? go('warn', 'info', '플러그인 설정 바뀜', () => pv.open('plug', `g${plugs.plugins.find((p) => p.current !== p.build).name}`)) : null)),
      // 활동 기록 (ticket slcode-activity-state) — 칸 안은 activity.js 가 따로 다시 그린다
      h('section', { class: 'sec act-sec' }, h('div', { class: 'sh' }, h('h4', {}, '활동 기록'), act.more), act.body),
      h('section', { class: 'sec' },
        h('button', { class: 'open-pv', onclick: () => pv.open() }, h('span', { class: 't' }, '세션 구성'), failed.length ? h('span', { class: 'n bad' }, 'MCP 실패') : null, icon('chevron')),
        // 세션 내보내기 (ticket slcode-session-bundle, 사용자 2026-11-27)
        h('button', { class: 'open-pv export', onclick: () => exportSession() }, h('span', { class: 't' }, '세션 내보내기'), icon('download'))));
    pv.paint();
  }
  // 요약 패널 — 대화 열 오른쪽 빈자리가 패널 폭(280px)·화면 끝 틈(16px)·대화 열 쪽 틈(24px)보다 넓은가. 웹의 나란히 배치·좁은 카드는 보통 모자란다
  function wideSide() { return (feed.clientWidth - liveCol.offsetWidth) / 2 >= 280 + 16 + 24; }
  // 보일지 정하고 그린다 — 새로 열릴 때만 다시 그리고 변경 수치를 새로 잰다. 창 크기가 바뀔 때(fit)도 부른다
  function paintPanel() {
    const was = el.classList.contains('side-open'), on = sidePeek || (sidePinned && wideSide());
    el.classList.toggle('side-open', on); sideBtn.setAttribute('aria-expanded', String(on));
    if (on && !was) { renderSide(); void loadStatus(); }
  }
  // 패널에서 다른 자리로 갈 때 — 잠깐 연 패널만 닫는다. 켜 둔 패널은 그대로
  function closePeek() { if (sidePeek) { sidePeek = false; paintPanel(); } }
  // 첨부 — 지난 요청 목록(기록 전체)의 파일 이름, 오래된 것부터
  const sourceFiles = () => outline.flatMap((it) => it.files.map((name) => ({ seq: it.seq, name })));
  // 소스 전체 목록 창 ('모두 보기') — 첨부는 누르면 그 요청으로, 웹 페이지는 주소를 열고, 웹 검색은 그린 도구 카드로
  const srcDlg = h('dialog', { class: 'srcdlg' });
  srcDlg.addEventListener('click', (e) => { if (e.target === srcDlg) srcDlg.close(); });
  el.append(srcDlg);
  function openSources() {
    const files = sourceFiles(), webs = [...webSrc.entries()].sort((a, b) => a[1].seq - b[1].seq);
    const toCard = (id) => { const d = tools.get(id); if (d?.isConnected) { srcDlg.close(); closePeek(); d.scrollIntoView({ block: 'center' }); } };
    srcDlg.replaceChildren(h('div', { class: 'hd' }, h('h3', {}, '소스'), iconBtn('x', '닫기', () => srcDlg.close())),
      h('div', { class: 'list' },
        files.length ? h('h4', {}, `첨부 ${files.length}`) : null,
        ...files.map((f) => h('button', { class: 'it', title: f.name, onclick: () => { srcDlg.close(); closePeek(); void goPrompt(f.seq); } }, icon('file'), h('span', { class: 'n' }, f.name))),
        webs.length ? h('h4', {}, `웹 ${webs.length}`) : null,
        ...webs.map(([id, w]) => (/^https?:/.test(w.url)
          ? linkItem({ href: w.url, label: w.text === w.url ? '' : w.text })
          : h('button', { class: 'it', title: w.text, onclick: () => toCard(id) }, icon(w.url ? 'globe' : 'search'), h('span', { class: 'n' }, w.text))))));
    if (!srcDlg.open) srcDlg.showModal();
  }

  // ---- 이력: 마지막 몇 턴만 먼저 그리고, 위로 올리면 앞 턴을 붙인다 (사용자 2026-10-04, 이력 2759건에 1.2s)
  // 옛 턴은 화면만 만든다 — 사용량·훅·상태는 미리 센다. 연속된 delta 는 한 조각으로 합친다 (조각마다 마크다운 전체를 다시 그렸다)
  // 기록은 서버에서 페이지로 받는다 (ticket slcode-history-paging, 사용자 2026-10-17): 처음엔 끝 PAGE 개(그릴 것 + 버퍼), 그 뒤로는 미리 받은 버퍼가
  // 화면 두 번 분량 아래로 줄면 그 앞 페이지를 받아 둔다. 합계는 서버 요약으로. 옛 core 는 limit 을 모르고 전체를 보낸다 (summary 없음)
  const CHUNK = 300; // ponytail: 이벤트 수로 자른다, 턴 하나가 아주 길면 그 턴은 통째로
  const PAGE = CHUNK * 2;
  let backlog = [];
  let more = false, oldest = 0, fetching = null; // more: 서버에 앞 기록이 더 있다, oldest: 받은 것 중 가장 앞 seq, fetching: 받는 중인 약속
  // 끝에서 CHUNK 개 안의 가장 앞 자름 지점, 없으면 그 너머의 첫 지점, 그것도 없으면 전부
  function pickCut(a) {
    let cut = 0;
    for (let i = a.length - 1, n = 0; i >= 0; i--, n++) { if (cuts.has(a[i].seq)) cut = i; if (n >= CHUNK && cut) break; }
    return cut;
  }
  const cuts = new Set(); // 자를 수 있는 turn.start 의 seq — 열린 도구·승인·서브에이전트가 없을 때만 (작업 중에 보낸 메시지는 앞 턴 카드를 이어 쓴다)
  // 받은 기록(전체 또는 자름 지점에서 시작하는 한 페이지)을 그릴 단위로 — 되돌린 턴을 빼고 delta 를 합치고 자름 지점을 모은다
  function prepare(history) {
    const evs = [];
    let exited = false; // 종료 뒤의 오류는 같이 죽은 벤더의 종료 코드(exit 143) — 옛 기록에 남아 있어 뺀다 (사용자 2026-10-11)
    for (const e of history) {
      const k = e.ev.kind, last = evs[evs.length - 1];
      if (k === 'session.exit') exited = true; else if (k !== 'session.state' && k !== 'error') exited = false;
      if (k === 'error' && exited) continue;
      // 되돌린 턴은 미리 뺀다. 끝 이벤트는 화면을 안 만들고 앞 카드를 갱신하므로 남긴다 (되살아난 승인 카드가 대기로 남았다)
      if (k === 'turn.rewound') { const keep = evs.filter((x) => x.seq < e.ev.seq || x.ev.kind === 'tool.end' || x.ev.kind === 'approval.resolved'); evs.length = 0; evs.push(...keep); }
      if ((k === 'text.delta' || k === 'thinking.delta') && last?.ev.kind === k && last.ev.parent === e.ev.parent) { evs[evs.length - 1] = { ...e, ev: { ...e.ev, text: last.ev.text + e.ev.text } }; continue; }
      evs.push(e);
    }
    const open = new Set(), questions = new Set();
    for (const { seq, ev } of evs) {
      if (ev.kind === 'turn.start' && !open.size && !questions.size) cuts.add(seq);
      else if (ev.kind === 'question.asked') questions.add(ev.requestId);
      else if (ev.kind === 'question.answered') questions.delete(ev.requestId);
      else if (ev.kind === 'session.exit') open.clear(); // 서버 historyPage 와 같은 규칙
      else if (ev.kind === 'tool.start') open.add(ev.toolUseId);
      else if (ev.kind === 'tool.end') open.delete(ev.toolUseId);
      else if (ev.kind === 'approval.requested') open.add(ev.requestId);
      else if (ev.kind === 'approval.resolved') open.delete(ev.requestId);
      else if (ev.kind === 'task') open[ev.phase === 'ended' ? 'delete' : 'add'](ev.taskId);
    }
    return evs;
  }
  function replayHistory(history, summary) {
    const evs = prepare(history);
    const cut = lastSeq ? 0 : pickCut(evs); // 재접속(since)이면 새 것만 오므로 전부 그린다
    backlog = backlog.concat(evs.slice(0, cut));
    for (const e of history) if (e.ev.kind === 'turn.end' && e.seq > lastEnd) lastEnd = e.seq; // 아직 그리지 않은 앞쪽 기록의 턴도 — raw 보기가 본다
    if (!summary) for (const e of history) { // 되돌려져 안 그리는 턴도 사용량엔 든다
      if (e.ev.kind === 'turn.end') tally(e.ev);
      else if (e.ev.kind === 'session.ready') { ready = e.ev; }
    }
    for (const e of evs.slice(cut)) render(e);
    if (summary?.turns || history.some((e) => e.ev.kind === 'turn.start')) { turned = true; paintVendor(); paintHero(); } // 되돌린 턴·그리지 않은 앞 페이지도 첫 메시지다
    if (summary) { // 서버가 센 기록 전체 — 그린 페이지의 session.ready 보다 뒤의 것(되돌린 턴 안)일 수 있어 그린 뒤에
      const u = summary.usage;
      Object.assign(usage, { turns: summary.turns, input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: summary.costUsd ?? 0 });
      costKnown = summary.costUsd != null; costLast = summary.lastCostUsd ?? 0; costBase = (summary.costUsd ?? 0) - costLast;
      if (summary.ready) { ready = summary.ready; context = null; }
    }
    lastSeq = Math.max(lastSeq, history.at(-1)?.seq ?? 0);
    if (follow) jump(feed.scrollHeight);
    rearm();
  }
  // 위치 잡기는 즉시 — smooth 애니메이션 도중의 onscroll 이 follow 를 끈다 (로드 직후 보낸 답이 바닥을 안 따라갔다)
  const jump = (y) => feed.scrollTo({ top: y, behavior: 'instant' });
  function loadOlder() {
    if (!backlog.length) return;
    const cut = pickCut(backlog);
    const evs = backlog.slice(cut); backlog = backlog.slice(0, cut);
    const box = h('div'), saved = main, h0 = feed.scrollHeight;
    replaying = true; col = box; main = { col: null, textEl: null, textBuf: '', thinkEl: null, thinkBuf: '' };
    let boxed;
    try { for (const e of evs) if (!['session.state', 'session.ready', 'hook'].includes(e.ev.kind)) render(e); endText(); boxed = main; }
    finally { replaying = false; col = liveCol; main = saved; }
    // 앞 페이지의 flow 카드 — 뒤에 같은 flow 의 카드가 있으면 접는다 (같은 flow 의 가장 최근 카드만 펼친다)
    for (const [name, c] of boxed?.flows ?? []) { if (saved.flows?.has(name)) c.classList.add('fold'); else (saved.flows ??= new Map()).set(name, c); }
    older.prepend(...box.children);
    jump(feed.scrollTop + feed.scrollHeight - h0); // 보던 자리 유지
    renderSide(); rearm(); prefetch();
  }
  // 버퍼가 화면 두 번 분량 아래면 그 앞 페이지를 받아 둔다 — 위로 올리는 동안 기다리지 않게. 받은 뒤 표지가 보이고 있으면 rearm 이 바로 붙인다
  // 받는 중이면 그 약속을 돌려준다 — 요청 목록의 옛 요청 이동(loadUntil)이 기다린다
  function prefetch() {
    if (!more || fetching || backlog.length >= PAGE || !current) return fetching;
    return fetching = (async () => {
      try {
        const r = await rpc('session.history', { id: current, before: oldest, limit: PAGE });
        more = r.more;
        if (r.history.length) { oldest = r.history[0].seq; backlog = prepare(r.history).concat(backlog); }
      } catch (e) { if (e.code !== 'closed') more = false; return; } // 끊김이면 재접속의 attach 가 다시 부른다. 그 밖의 실패는 다시 불러도 같으니 멈춘다
      finally { fetching = null; }
      rearm(); prefetch();
    })();
  }
  // 맨 위 표지가 보이면 앞 턴을 붙인다. 붙인 뒤에도 계속 보이면 교차 상태가 안 바뀌어 콜백이 없으므로 다시 건다
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) requestAnimationFrame(loadOlder); }, { root: feed, rootMargin: '600px 0px 0px 0px' });
  const rearm = () => { io.unobserve(sentinel); if (backlog.length) io.observe(sentinel); };

  // ---- 지난 요청 목록 (ticket slcode-prompt-outline, chatgpt.com 의 prompt navigator 참조) — 대화 열 왼쪽 여백에 사용자 요청을 줄마다 하나씩.
  // 목록은 서버가 attach 때 기록 전체에서 준다(prompts) — 아직 받지 않은 옛 요청도 보이고, 누르면 그 자리까지 앞 기록을 이어 그린 뒤 옮긴다.
  // 옛 core 는 prompts 가 없다 — 그린 요청만 모인다. 지금 항목 = 화면 위 35% 선을 마지막으로 지난 요청(지금 읽는 답의 질문), 바닥이면 마지막 요청
  const outline = []; // { seq, text, files, node } — seq 순, 사용자가 친 요청만 (ticket slcode-outline-user-only)
  const outlineAt = new Map();
  let outlineCur = -1, navTok = 0;
  // 접기 — 처음엔 접혀 제목줄만 보인다(대화 옆이 어수선하다). 펼침은 이 화면에서만 — 저장하지 않는다 (사용자 결정)
  const navCount = h('span', {});
  const navHead = h('button', { class: 'head', 'aria-expanded': 'false', onclick: () => setFolded(!nav.classList.contains('folded')) }, navCount, icon('chevron'));
  const navList = h('div', { class: 'list', role: 'list' });
  const nav = h('nav', { class: 'outline folded', 'aria-label': '지난 요청', hidden: '' }, navHead, navList);
  function setFolded(on) {
    nav.classList.toggle('folded', on); navHead.setAttribute('aria-expanded', String(!on));
    if (!on) centerCur(true);
  }
  center.append(nav);
  const promptHead = (it) => {
    if (it.origin === 'mail') { const m = mailParts(it.text)[0]; return { text: `${m.from}: ${m.body.trim().split('\n')[0]}` }; }
    const line = it.text.trim().split('\n').find((l) => l.trim()) ?? '';
    if (!line && it.files.length) return { files: true, text: `첨부 ${it.files.length}개 · ${it.files[0]}` };
    return { text: line, slash: /^\/\S+/.exec(line)?.[0] };
  };
  function itemEl(it, i) {
    const p = promptHead(it);
    const b = h('button', { class: `oitem${p.files ? ' files' : ''}`, role: 'listitem', tabindex: -1, title: it.text.trim().slice(0, 200) || it.files.join(', '), onclick: () => goPrompt(it.seq) },
      p.slash ? h('span', { class: 'slash' }, p.slash) : null, h('span', { class: 't' }, p.slash ? p.text.slice(p.slash.length) : p.text));
    b.dataset.i = i;
    return b;
  }
  function outlineDraw() {
    navCount.textContent = `기록 · ${outline.length}`;
    navList.replaceChildren(...outline.map(itemEl));
    outlineCur = -1; outlineLayout(); spy(true);
  }
  let drawQueued = false;
  const outlineRedraw = () => { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; outlineDraw(); }); } };
  function outlineSeed(list) { outline.length = 0; outlineAt.clear(); for (const p of list) { const it = { ...p, node: null }; outline.push(it); outlineAt.set(p.seq, it); } outlineRedraw(); }
  function outlineAdd(seq, ev, node) {
    if (ev.origin) return; // 메일·리더의 지시 — core outline 과 같은 규칙
    let it = outlineAt.get(seq);
    if (!it) {
      it = { seq, text: ev.text, files: ev.attachments?.map((a) => a.name) ?? [], node: null };
      outlineAt.set(seq, it);
      let i = outline.length; while (i > 0 && outline[i - 1].seq > seq) i--;
      outline.splice(i, 0, it); outlineRedraw();
    }
    it.node = node;
  }
  // 되돌리기 — from 부터 그 이벤트(at) 앞까지의 요청을 뺀다. 기록을 다시 그릴 땐 되돌림 뒤의 요청이 목록에 이미 있다
  function outlineCut(from, at) {
    const n = outline.length;
    for (let i = n - 1; i >= 0; i--) if (outline[i].seq >= from && outline[i].seq < at) { outlineAt.delete(outline[i].seq); outline.splice(i, 1); }
    if (outline.length !== n) outlineRedraw();
  }
  // 자리는 실제 왼쪽 여백으로 — 사이드바가 열리거나 카드가 좁아 여백이 232px 미만이면 감춘다(사용자 결정: 좁은 화면의 막대·헤더 버튼 안 기각). 요청이 셋 미만이어도 감춘다
  function outlineLayout() {
    const g = (feed.clientWidth - liveCol.offsetWidth) / 2;
    nav.hidden = outline.length < 3 || g < 232;
    if (nav.hidden) return;
    const w = Math.min(280, g - 32);
    nav.style.width = `${w}px`; nav.style.left = `${g - 24 - w}px`; nav.style.setProperty('--h', `${feed.clientHeight - below.offsetHeight - 48}px`);
  }
  // 따라가는 중이면 바닥을 다시 맞춘다 (ticket slcode-scroll-follow-fixes) — 입력창·큐·알약 목록이 늘 때, 창이 바뀔 때, 숨었던 카드가 다시 보일 때. 숨은 동안(display:none)은 레이아웃이 없어 바닥으로 내리기가 먹지 않아 그 사이 출력만큼 위에 남는다.
  // 입력창 쪽은 피드 위에 겹쳐 있어 늘어도 피드 크기가 그대로다 — 그 높이를 피드 아래 여백(--below)으로 옮기고 같이 맞춘다
  function fit() {
    if (!feed.clientHeight) return; // 숨은 카드(display:none) — 잴 것이 없다
    center.style.setProperty('--below', `${below.offsetHeight}px`);
    // 짧은 카드에서도 첫 메일이 잘리지 않게 버튼 줄 위의 남은 높이만 쓴다.
    wk.style.setProperty('--mail-space', `${feed.clientHeight - below.offsetHeight + wk.offsetTop - 12}px`);
    const lid = composer.hidden ? dock.firstElementChild : box;
    if (lid) below.style.setProperty('--solid', `${lid.getBoundingClientRect().top - below.getBoundingClientRect().top + parseFloat(getComputedStyle(lid).borderTopLeftRadius)}px`);
    center.style.setProperty('--sbw', `${feed.offsetWidth - feed.clientWidth}px`);
    outlineLayout(); paintPanel(); if (follow) jump(feed.scrollHeight);
  }
  const fitting = new ResizeObserver(fit);
  fitting.observe(feed); fitting.observe(below, { box: 'border-box' });
  // 실제 카드(별도 프로세스 iframe)는 숨을 때 크기 변화가 전달되지 않아 돌아와도 ResizeObserver 가 오지 않는다 — 보일 때 오는 IntersectionObserver 로 맞춘다 (2026-11-03 실측)
  new IntersectionObserver((es) => { if (es.at(-1).isIntersecting) fit(); }).observe(feed);
  // 지금 항목이 목록 가운데 오게 — 포인터가 목록 위에 있으면 옮기지 않는다(고르려는 항목이 손 밑에서 도망가지 않게). scrollIntoView 는 카드 iframe 의 바깥까지 굴린다
  function centerCur(force = false) {
    const b = navList.children[outlineCur];
    if (!b || (!force && nav.matches(':hover'))) return;
    navList.scrollTop = b.offsetTop - (navList.clientHeight - b.offsetHeight) / 2;
  }
  // 이분 탐색 — 그린 요청은 목록의 끝쪽 연속 구간이다(앞 기록은 이어 붙인다)
  function spy(force = false) {
    let cur = outline.length - 1;
    if (!follow) {
      const line = feed.getBoundingClientRect().top + feed.clientHeight * 0.35;
      let lo = outline.findIndex((it) => it.node?.isConnected), hi = outline.length - 1;
      if (lo < 0) cur = -1;
      else if (outline[lo].node.getBoundingClientRect().top > line) cur = lo;
      else { while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (outline[mid].node.getBoundingClientRect().top <= line) lo = mid; else hi = mid - 1; } cur = lo; }
    }
    if (cur === outlineCur) return;
    navList.children[outlineCur]?.classList.remove('cur'); navList.children[outlineCur]?.removeAttribute('aria-current'); navList.children[outlineCur]?.setAttribute('tabindex', '-1');
    outlineCur = cur;
    const b = navList.children[cur];
    if (b) { b.classList.add('cur'); b.setAttribute('aria-current', 'location'); b.setAttribute('tabindex', '0'); }
    centerCur(force);
  }
  let spyQueued = false;
  feed.addEventListener('scroll', () => { if (!spyQueued) { spyQueued = true; requestAnimationFrame(() => { spyQueued = false; spy(); }); } }, { passive: true });
  navList.addEventListener('keydown', (e) => {
    const i = Number(e.target.dataset?.i); if (Number.isNaN(i)) return;
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: outline.length - 1 }[e.key];
    if (e.key === 'Escape') { e.preventDefault(); input.focus(); return; }
    if (to === undefined) return;
    e.preventDefault(); const b = navList.children[Math.max(0, Math.min(outline.length - 1, to))]; b?.focus(); b && (navList.scrollTop = b.offsetTop - (navList.clientHeight - b.offsetHeight) / 2);
  });
  // 그린 적 없는 요청이면 그 자리까지 앞 기록을 이어 그린다 — 구간을 띄엄띄엄 두면 위로 올리기·되돌리기·미리 받기가 끊긴 구간을 다뤄야 한다
  async function loadUntil(it, tok) {
    while (!it.node?.isConnected && tok === navTok) {
      if (backlog.length) { loadOlder(); await new Promise(requestAnimationFrame); }
      else if (more) { await prefetch(); if (!backlog.length) return; }
      else return;
    }
  }
  // 바로 옮기고 그 말풍선 테두리를 잠깐 빛낸다 — 부드러운 스크롤은 먼 요청일수록 오래 굴러 도착 자리를 놓친다
  async function goPrompt(seq) {
    const it = outlineAt.get(seq), tok = ++navTok;
    if (!it) return;
    const b = navList.children[outline.indexOf(it)];
    if (!it.node?.isConnected) { b?.classList.add('loading'); await loadUntil(it, tok); b?.classList.remove('loading'); }
    if (tok !== navTok || !it.node?.isConnected) return;
    jump(feed.scrollTop + it.node.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12);
    const hit = it.node.querySelector('.bubble, .envelope') ?? it.node;
    hit.classList.remove('hit'); void hit.offsetWidth; hit.classList.add('hit');
  }

  // 입력창 history 는 이 세션의 사람 입력만 (사용자 2026-11-03) — 메시지 턴은 빼고, 되돌린 턴은 서버가 뺀다. 옛 core 면 비어 있다
  const loadInputHistory = () => rpc('session.prompts', { id: current }).then((list) => hist.seed(list.filter((p) => !p.origin && p.text).map((p) => ({ seq: p.seq, text: p.text }))), () => {});
  // ---- attach · 재접속
  let focusWanted = false; // shown() 이 붙기 전에 불렸다 — 붙으면 입력창으로
  async function attach(id) {
    current = id; context = null; renderSide();
    let r;
    const first = !lastSeq; // 처음이면 끝 한 페이지, 재접속이면 끊긴 동안의 것 전부
    attaching = true;
    try { r = await rpc('session.attach', first ? { id, limit: PAGE } : { id, since: lastSeq }); }
    catch (e) {
      if (e.code === 'no_session') { push(h('div', { class: 'meta err' }, `세션 없음: ${id}`)); setState('exited'); return; }
      else throw e;
    }
    finally { attaching = false; }
    if (first && r.summary) { more = !!r.more; oldest = r.history[0]?.seq ?? 0; }
    if (first && r.prompts) outlineSeed(r.prompts);
    info = r.info; setTitle(info.title); paintMark(); syncInspect(); paintLock(); loadKids(); loadBg(); loadFlow();
    if (r.draft && !input.value) { input.value = r.draft; input.oninput(); } // 다시 로드된 화면 — 쓰던 글을 되살린다 (치던 중이면 그대로)
    replayHistory(r.history, first ? r.summary : null);
    loadInputHistory();
    paintQueue(r.queue ?? []);
    for (const p of r.pending) renderCard(p);
    setState(info.state);
    loadModels(); loadStatus(); loadCommands(); loadMcp(); loadPlugins(); loadProfiles(); renderMode(); prefetch(); act.refresh();
    if (opts.onAttach) opts.onAttach(id, info);
    if (focusWanted) { focusWanted = false; if (!input.disabled && opts.ownsKeys?.() !== false) input.focus({ preventScroll: true }); }
  }
  // 기록을 청하고 응답을 기다리는 사이의 이벤트는 그리지 않는다 — 응답의 기록에 들어 있다. 카드에서는 플러그인이 같은 연결에 먼저 구독을 걸어 두어
  // 이벤트가 응답보다 먼저 온다. 그리면 lastSeq 가 올라가 응답으로 온 지난 기록이 이미 그린 것으로 걸러졌다 (ticket slcode-fork-card-empty-history)
  let attaching = false;
  transport.onEvent((m) => {
    if (m.event === 'session.event' && m.params.id === current) { if (!attaching) render(m.params, true); }
    else if (m.event === 'session.changed' && m.params.id === current) { info = m.params; setTitle(info.title); paintMark(); syncInspect(); renderMode(); renderSide(); paintVendor(); paintLock(); }
    else if (m.event === 'session.children' && m.params.id === current) paintKids(m.params.children);
    else if (m.event === 'session.bg' && m.params.id === current) paintBg(m.params.tasks);
    else if (m.event === 'session.term' && m.params.id === current) termEvent(m.params);
    else if (m.event === 'session.flow' && m.params.id === current) paintFlow(m.params.view);
    else if (m.event === 'session.queue' && m.params.id === current) paintQueue(m.params.items);
    else if (m.event === 'session.restored' && m.params.id === current) restoreInput(m.params.text, m.params.attachments);
    else if (m.event === 'core.replaced') { context = null; pv.reset(); termsGone(current); loadCommands(); void loadProfiles(); promptBusy = false; loadPlugins().then(() => { if (plugSaving) { plugSaving = false; renderSide(); } }); if (!switching) loadModels(); } // 새 벤더가 뜨지 못해 core 가 옛 벤더로 되돌렸을 때도 목록이 따라온다 // 옛 core 에서 받은 명령 목록을 새 core 의 것으로 — serve 가 다시 붙은 뒤에 알린다
    else if (m.event === 'session.closed' && m.params.id === current) paintQueue([]); // 큐는 메모리에만 있어 함께 사라진다. 나머지는 session.exit 이벤트가 이미 그렸다
    else if (m.event === 'settings.changed') setSettings(m.params);
  });
  transport.onStatus(async (s) => {
    connected = s.connected;
    if (!s.connected) termsGone(current); // pty 는 연 연결과 함께 끝났다
    if (s.connected) {
      rpc('settings.get').then(setSettings, () => {}); // 옛 serve 엔 없다 — 기본값으로 그린다
      // 다시 붙은 serve 가 이 페이지를 낸 serve 와 다르면(serve 교체) 새 웹으로 다시 로드한다 — 초안은 core 가 들고 있다. 옛 serve 엔 serve.info 가 없다
      rpc('serve.info').then((si) => {
        if (page.build && (si.version !== page.version || String(si.build) !== page.build)) { (opts.reload ?? (() => location.reload()))(); return; }
        if (si.update && !update) { update = si.update; paintUpd(); }
        settingsUi.inspectBlocked(si.inspectBlocked);
      }, () => {});
      boot('loading history');
      try {
        const si = await rpc('server.info');
        settingsUi.version(document.documentElement.dataset.version, si.version);
        const id = opts.sessionId ?? current ?? si.session;
        await loadFamily();
        if (page.kind === 'web' && family) {
          const me = family.sessions.find((s) => s.id === id);
          if (!me?.live) { refuseSession(id, me); return; }
        }
        await attach(id);
        paintFamily();
      } catch (e) { push(h('div', { class: 'meta err' }, e.message)); }
      finally { boot(null); }
    }
    else {
      boot(null);
      pill.className = 'pill disconnected'; pill.textContent = s.fatal ? `인증 실패` : STATE_LABEL.disconnected; renderSide();
      // 알약엔 '인증 실패' 한마디뿐이라 고칠 길은 피드에 남긴다 (사용자 2026-10-09, 그땐 좁은 화면에서 알약이 숨었다). fatal 은 재접속하지 않아 한 번만 온다
      if (s.fatal) push(h('div', { class: 'meta err' }, '인증 실패: 토큰(?token=)이 붙은 주소로 다시 여세요'));
    }
  });

  // 벤더 목록은 프로세스 시작 때 한 번 고정된다. 때때로 버전 없는 5개짜리 축약 목록이 온다 (SDK 0.3.282 실측, 원인 미상) — 그 꼴도 그대로 보인다
  async function loadModels() {
    // 옛 core(재기동 전) 는 session.models 가 없어 에러가 온다 — 빈 알약을 남기지 말고 숨긴다 (2026-09-27 실측)
    let r; try { r = await rpc('session.models', { id: current }); } catch { modelBtn.style.display = 'none'; return; }
    models = r; renderModels(); paintMark();
  }
  // ---- 로그인 (ticket plugin-float-terminal, 사용자 2026-12-13) — session.loginInfo 의 명령을 떠 있는 터미널 창(term.js)에서 돌린다. 실행 파일이 없으면 공식 설치 명령,
  // 있으면 로그인 명령(codex·agy 는 주소·코드 꼴 로그인, claude 는 셸에 'claude' 만 입력해 두고 사용자가 Enter — 사용자 2026-12-14).
  // 자리: 모델 메뉴의 벤더 칸(사용자 시안)과 인증 실패한 턴의 오류 블록. 창이 끝나면(어떻게 끝나든) 상태를 다시 묻고, 로그인됐으면 그 벤더가 이 세션의 벤더일 때
  // 벤더를 같은 대화로 다시 띄워(session.reopen) 새 로그인을 읽게 한다. 벤더 칸: 설치·로그인이 필요할 때만 목록 자리에 한 줄 (사용자 2026-12-13 — 시안 B 의 '한 줄', Gemini 4 Neon 의 다듬기 조언)
  const loginState = new Map(); // 벤더 → session.loginInfo 의 답 (Promise) — 다시 물을 때 지운다
  const loginInfo = (v) => { if (!loginState.has(v)) loginState.set(v, rpc('session.loginInfo', { id: current, vendor: v }).catch((e) => { loginState.delete(v); throw e; })); return loginState.get(v); };
  const openUrl = (url) => (inCard ? hostPost({ type: 'slcode.open', target: url }) : window.open(url, '_blank', 'noopener'));
  let loggingIn = false;
  async function login(v) {
    if (loggingIn) return;
    loggingIn = true;
    const sid = current, name = VENDOR_NAME[v];
    try {
      const { command, typed, installed } = await loginInfo(v);
      await openTerm({ rpc, sid, command, typed, title: `${name} ${installed ? '로그인' : '설치'}`, openUrl, copy: copyText, at: el, onExit: () => {
        loggingIn = false;
        recheck(v, sid);
      } });
    } catch (e) { loggingIn = false; push(h('div', { class: 'meta err' }, `${name} 터미널을 열지 못했습니다: ${e.message}`)); }
  }
  /** 로그인이 되었다 — 상태 기억을 지우고, 이 세션의 벤더면(Claude·Codex, custom 아님) 같은 대화로 다시 띄워
   *  새 로그인을 읽게 한 뒤 모델 목록을 다시 받는다. 다시 띄우지 못하는 agy 는 목록만 다시 받는다 */
  function loggedIn(v, sid) {
    const name = VENDOR_NAME[v];
    loginState.delete(v); loginKnown.delete(v);
    if (sid !== current) return;
    const mine = v === (info?.vendor ?? ready?.vendor) && !models?.provider && v !== 'antigravity';
    if (!mine) { push(h('div', { class: 'meta' }, `${name} 로그인을 마쳤습니다.`)); loadModels(); return; }
    rpc('session.reopen', { id: sid }).then(() => push(h('div', { class: 'meta' }, `${name} 로그인을 마쳤습니다. 새 로그인으로 ${name} 를 다시 띄웠습니다.`)),
      () => push(h('div', { class: 'meta' }, `${name} 로그인을 마쳤습니다.`))).finally(() => loadModels());
  }
  /** 다시 묻기 — 터미널 창이 끝났을 때와 ↻ (superlite 카드는 새로 고칠 수 없다, 사용자 2026-12-13). 로그인됐으면 loggedIn, 아니면 벤더 칸을 다시 그린다 */
  async function recheck(v, sid = current, btn) {
    if (btn) { btn.disabled = true; btn.classList.add('spin'); }
    loginState.delete(v);
    try {
      const r = await loginInfo(v);
      if (r.loggedIn) { loggedIn(v, sid); return; }
      loginKnown.set(v, r);
    } catch {}
    finally { if (btn) { btn.disabled = false; btn.classList.remove('spin'); } }
    if (sid === current) renderModels();
  }
  /** 인증 실패한 턴의 안내 — 이 세션의 벤더로 로그인 */
  function authHint() {
    const v = info?.vendor ?? ready?.vendor ?? 'claude';
    return h('div', { class: 'hint login' }, `${VENDOR_NAME[v]} 로그인이 필요합니다.`, h('button', { class: 'loginbtn', onclick: () => login(v) }, glyph('term'), `${VENDOR_NAME[v]} 로그인`));
  }
  /** 벤더 칸의 설치·로그인 — 실행 파일이 없거나 로그인이 없을 때만 목록 대신 (custom 칸에는 없다). 상태를 모르면(처음·못 물음) 목록 그대로 */
  function loginRow(v) {
    if (v === 'custom') return null;
    if (!loginKnown.has(v)) { loginInfo(v).then((r) => { loginKnown.set(v, r); renderModels(); }, () => {}); return null; }
    const r = loginKnown.get(v);
    if (!needsLogin(r)) return null;
    const what = r.installed ? '로그인' : '설치';
    const go = () => { modelMenu.hidePopover(); login(v); }; // 메뉴(popover)는 맨 위 층이라 열어 두면 터미널 창을 가린다
    // 줄 전체가 버튼, 아래에 실제로 돌릴 명령 (claude 는 셸에 입력해 둘 'claude')
    const again = h('button', { class: 'again', title: '상태 다시 확인', 'aria-label': '상태 다시 확인', onclick: (e) => { e.stopPropagation(); recheck(v, current, again); } }, glyph('refresh'));
    return h('div', { class: 'loginrow' },
      h('button', { class: 'row', onclick: go }, h('span', { class: 'mk' }, glyph('term')), h('span', { class: 'lt' }, `${what} 필요`), h('span', { class: 'lb' }, what, glyph('next'))),
      h('div', { class: 'foot' }, h('code', { class: 'lcmd', title: r.typed ?? r.command }, r.typed ?? r.command), again));
  }
  /** 설치·로그인 줄이 필요한가 — 로그인이 없거나, 실행 파일이 없고 로그인도 확인되지 않았다 (claude 는 SDK 의 claude 로 돌아 PATH 에 없어도 로그인돼 있으면 쓸 수 있다) */
  const needsLogin = (r) => r.loggedIn === false || (!r.installed && r.loggedIn !== true);
  const loginKnown = new Map(); // 벤더 → session.loginInfo 의 답 ({installed, loggedIn, command, typed?}). 로그인을 마치면 지운다
  function renderModels() {
    if (editingWindow) return;
    // 다른 벤더 칸을 보는 중 — 그 벤더의 기억해 둔 목록을 그리고, 고르면 그 벤더로 바꾼다 (showVendor)
    const peek = !switching && segTab && segTab !== 'custom' && segTab !== vendorNow() ? segTab : null;
    const src = peek ? { ...models, current: null, effort: null, models: models.cached?.[peek] ?? [], provider: null } : models;
    const r = { ...src, models: src.models.map((m) => ({ ...m })) };
    // 세션 모델이 [1m](1M 컨텍스트) 변형이면 CLI 가 버전 없는 5개 목록(Fable / Sonnet / Opus (1M context) …)을 준다 (2026-09-27 실측).
    // 표시 이름에 숫자가 없으면 모델 id 에서 버전을 뽑아 첫 단어 뒤에 붙인다: claude-fable-5-1 → Fable 5.1, claude-haiku-4-5-20251001 → Haiku 4.5
    const base = (v) => (v ?? '').replace(/\[.*\]$/, '');
    for (const m of r.models) {
      if (m.value === 'default' || /\d/.test(m.displayName.replace(/\(.*?\)/g, ''))) continue; // 괄호 안 '1M' 은 버전이 아니다
      const nums = base(m.resolvedModel).split('-').filter((p) => /^\d+$/.test(p) && p.length < 8);
      if (nums.length) m.displayName = m.displayName.replace(/^(\S+)/, `$1 ${nums.join('.')}`);
    }
    // 지금 모델 찾기는 core 의 effortMisfit 과 같다 — 모르면(첫 턴 전) default
    const cur = r.current == null ? r.models.find((m) => m.value === 'default')
      : r.models.find((m) => m.value === r.current) ?? r.models.find((m) => m.value !== 'default' && base(m.resolvedModel) === base(r.current));
    // 벤더를 바꾸는 중에 그린 마지막 목록(switchVendor)은 메뉴만 — 알약·effort 는 새 벤더가 뜬 뒤의 목록으로 (고른 모델은 알약에 바로 보인다)
    if (!switching && !peek) {
      modelName = cur?.displayName ?? r.current ?? '모델'; modelKey = keyOf(cur, r.current); effortNow = r.effort;
      if (r.provider) modelName = `${r.provider.name} · ${modelName}`; // custom 세션 — 알약에 프로바이더 이름 (ticket slcode-custom-provider)
      paintModel(); renderSide(); renderStat(); // 상단 요약의 모델 이름. 비용 칸은 custom 세션에서 숨는다 — Claude Code 가 모르는 모델을 Anthropic 가격으로 셈한다 (ticket slcode-custom-provider)
    }
    modelBtn.style.display = r.models.length || r.provider || r.providers?.length ? '' : 'none';
    // effort 슬라이더 — 단계는 고른 모델의 efforts(core 가 준다: Claude 는 supportedEffortLevels, 없으면 CLAUDE_EFFORTS · Codex 는 모델의 목록). 비었으면 없다
    // ChatGPT 꼴 (사용자 2026-09-27): 위에 단계 이름, 아래 range 한 칸 = 한 단계. 놓으면 session.setEffort (다음 턴부터)
    const efforts = switching || peek ? [] : cur?.efforts ?? [];
    let effortBox = null;
    if (efforts.length) {
      const span = Math.max(1, efforts.length - 1);
      const idx = Math.max(0, efforts.indexOf(r.effort));
      const lbl = h('div', { class: 'lbl' }, efforts[idx] ?? '');
      const range = h('input', { type: 'range', min: 0, max: efforts.length - 1, step: 1, value: idx, style: `--n:${efforts.length}` });
      const paint = () => { lbl.textContent = efforts[range.value]; range.style.setProperty('--p', `calc(16px + ${range.value / span} * (100% - 32px))`); };
      range.oninput = paint; paint();
      range.onchange = () => { effortNow = efforts[range.value]; paintModel(); return rpc('session.setEffort', { id: current, remember: true, effort: efforts[range.value] }).then(loadModels).catch((e) => push(h('div', { class: 'meta err' }, e.message))); };
      effortBox = h('div', { class: 'effort' }, lbl, h('div', { class: 'track' }, range, ...efforts.map((_, i) => h('i', { style: `left: calc(16px + ${i / span} * (100% - 32px) - 2px)` }))));
    }
    const VER = /-?\b(\d+(?:\.\d+)*)\b/;
    const ver = (m) => { const v = m.displayName.match(VER)?.[1]; return v ? v.split('.').map(Number) : []; };
    const fam = (m) => m.displayName.replace(VER, '').replace(/\s+/g, ' ').trim();
    const newer = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d > 0; } return false; };
    const best = new Map();
    for (const m of r.models) { if (!ver(m).length) continue; const f = fam(m); if (!best.has(f) || newer(ver(m), ver(best.get(f)))) best.set(f, m); }
    const top = r.models.filter((m) => best.get(fam(m)) === m), rest = r.models.filter((m) => !top.includes(m));
    // 골라도 메뉴는 열어 둔다 — 이어서 effort 를 고를 수 있게. 닫기는 바깥 클릭·Esc (사용자 2026-10-24)
    const item = (m) => h('button', { class: 'item', 'aria-checked': String(switching ? m.value === switching.pick?.value : !peek && m === cur), onclick: (e) => {
      if (peek) { switchVendor(peek, null, undefined, m); return; }
      for (const b of modelMenu.querySelectorAll('.item[aria-checked]')) b.setAttribute('aria-checked', String(b === e.currentTarget));
      modelName = m.displayName; modelKey = keyOf(m); paintModel(); renderSide();
      if (switching) { switching.pick = m; return; } // 새 벤더가 뜬 뒤 switchVendor 가 넣는다
      gauge.disabled = true;
      rpc('session.setModel', { id: current, remember: true, model: m.value }).then(loadModels).catch((e) => push(h('div', { class: 'meta err' }, e.message)));
    } }, m.displayName);
    const more = h('div', { class: 'more' }, ...rest.map(item));
    if (modelMenu.querySelector('.more.open')) more.classList.add('open'); // 다시 그려도 펼친 채로
    paintVendor();
    if (tabNow() === 'custom') { modelMenu.replaceChildren(vendorRow, ...customItems(r, cur, item), (r.provider && effortBox) || ''); return; } // 공식 세션에서 custom 칸을 볼 때는 지금 모델의 effort 를 감춘다
    const lg = switching ? null : loginRow(tabNow());
    if (lg) { modelMenu.replaceChildren(vendorRow, lg); return; } // 로그인이 없으면 목록 자리에 로그인
    modelMenu.replaceChildren(vendorRow, ...top.map(item), h('button', { class: 'item toggle', onclick: () => more.classList.toggle('open') }, '더 많은 모델'), more, effortBox ?? '',
      switching ? h('div', { class: 'note' }, `${switching.name} 시작 중…`) : '');
  }
  /** custom 칸 — 프로바이더마다 이름 줄 + 모델. 지금 프로바이더의 모델은 session.setModel(item), 다른 프로바이더의 모델은 그 엔진으로 바꾼다.
   *  맨 아래 "프로바이더 관리" 는 시작 화면과 같은 관리 창을 연다 */
  function customItems(r, cur, item) {
    const mine = r.provider?.id ?? null;
    const groups = r.providers ?? [];
    const out = [];
    for (const p of groups) {
      out.push(h('div', { class: 'grp' }, h('span', {}, p.name), h('span', { class: 'eng' }, p.vendor)));
      if (p.id === mine) { out.push(...r.models.map(item)); continue; }
      if (!p.models.length) out.push(h('div', { class: 'note' }, '모델이 없습니다 — 프로바이더 관리에서 넣습니다'));
      out.push(...p.models.map((m) => h('button', { class: 'item', 'aria-checked': 'false', onclick: () => switchVendor(p.vendor, p, m) }, m)));
    }
    if (!groups.length) out.push(h('div', { class: 'note' }, '추가한 프로바이더가 없습니다'));
    out.push(h('button', { class: 'item toggle', onclick: () => { modelMenu.hidePopover(); openProviders(); } }, '프로바이더 관리'));
    return out;
  }
  // 프로필 편집 (ticket profile-editor-anywhere, 사용자 2026-12-12) — superlite 는 세션과 무관한 설정 카드(플러그인이 창마다 하나를 이 카드 옆에 열거나 그리로 간다),
  // 웹은 이 화면 위의 설정 창. 둘 다 시작 화면과 같은 설정 화면(web/settingsPage.js — 프로필·플러그인·프로바이더 탭)이다. name 이면 프로필 탭에서 그 프로필을 고른다.
  // 웹의 창은 .acf 밖(body)에 둔다 — 창 모듈은 시작 화면처럼 .acf 밖의 꼴로 그린다. 요청은 serve 가 시작 화면과 같은 함수로 답하고, system prompt 가져오기는 이 세션의 폴더에서
  let stgDlg = null;
  async function openProfileEditor(name = null, page = 'profiles') {
    if (viaHost) { hostPost({ type: 'slcode.settings', page, profile: name, cwd: info?.cwd ?? null }); return; }
    if (!stgDlg) {
      const [{ settingsPage }, plugins, profiles, prompt] = await Promise.all([import('./settingsPage.js'), import('./plugins.js'), import('./profiles.js'), import('./prompt.js')]);
      const call = (m, p) => rpc(m, m.startsWith('prompt.') ? { ...p, cwd: info?.cwd } : p ?? {});
      const dlg = h('dialog', { class: 'stgdlg', onclose: () => { void loadProfiles(); if (current) void loadModels(); } }); // 고친 프로필·프로바이더가 프로필 고르기·모델 메뉴에 보이게
      const pg = settingsPage(call, { panels: { ...plugins, ...profiles, ...prompt, providersPanel, previewDialog, h }, page, close: () => dlg.close() });
      dlg.append(pg.el); closeOnBackdrop(dlg); document.body.append(dlg);
      stgDlg = { dlg, pg };
    }
    stgDlg.pg.open(page, name);
    stgDlg.dlg.showModal();
  }

  // 프로바이더 관리 창 (ticket slcode-custom-provider) — 시작 화면의 것과 같은 panel. 요청은 serve 가 답한다. 닫으면 모델 메뉴를 다시 읽는다
  function openProviders() {
    const panel = providersPanel((m, p) => rpc(m, p ?? {}));
    prvDlg.replaceChildren(h('header', {}, h('h2', {}, '프로바이더'), panel.status, h('button', { class: 'ghost x', title: '닫기', 'aria-label': '닫기', onclick: () => prvDlg.close() }, glyph('x'))), h('div', { class: 'body' }, panel.el));
    prvDlg.showModal();
    void panel.load();
  }

  // ---- 작성창
  // 입력 초안은 slcode 서버에 맡긴다 — 카드 iframe 이 다시 로드돼도(연결 끊김·relay 재기동) attach 의 draft 로 돌아온다
  // (ticket slcode-card-periodic-reload, 사용자 2026-10-10). 옛 서버는 메서드가 없어 실패한다 — 무시
  let draftTimer = null;
  function saveDraft(now = false) {
    clearTimeout(draftTimer);
    const go = () => { if (current) rpc('session.setDraft', { id: current, text: input.value }).catch(() => {}); };
    if (now) go(); else draftTimer = setTimeout(go, 300);
  }
  function send() {
    // 보내면 명령 메뉴를 닫는다 — Enter 든 전송 버튼이든 (ticket slcode-slash-menu-stays-open)
    if (slashMenu.matches(':popover-open')) slashMenu.hidePopover();
    const typed = resolveSlash(input.value.trim()), t = pendingQuotes.length ? withQuotes(typed) : typed; if ((!t && !pendingFiles.length) || !current) return;
    // 전환 도중 Enter를 눌러도 고른 모델이 준비된 뒤에만 보낸다. 실패하거나 초안을 수정하면 그대로 둔다.
    if (switching) {
      const id = current, value = input.value, files = [...pendingFiles], quotes = [...pendingQuotes];
      const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
      switching.send = () => {
        if (current === id && input.value === value && same(files, pendingFiles) && same(quotes, pendingQuotes)) send();
      };
      saveDraft(true);
      return;
    }
    if (t === '/fork' && !pendingFiles.length) { input.value = ''; input.style.height = ''; paintInputHl(); canSend(); hist.reset(); saveDraft(true); void fork(null); return; }
    if (t === '/exit' && !pendingFiles.length && info?.parent?.kind === 'pair') { input.value = ''; input.style.height = ''; paintInputHl(); canSend(); hist.reset(); saveDraft(true); opts.dual.exit(current); return; }
    if (t === '/new' && !pendingFiles.length && info?.parent?.kind === 'pair') { input.value = ''; input.style.height = ''; paintInputHl(); canSend(); hist.reset(); saveDraft(true); void newPair(); return; }
    if (t === '/side' && !pendingFiles.length && info?.parent?.kind !== 'pair') { input.value = ''; input.style.height = ''; paintInputHl(); canSend(); hist.reset(); saveDraft(true); void openSide(); return; }
    const attachments = pendingFiles.splice(0).map(({ dataUrl, ...a }) => a);
    chips.innerHTML = ''; pendingQuotes.length = 0; quoteRow.replaceChildren();
    input.value = ''; input.style.height = ''; paintInputHl(); canSend(); argRes = null; argSeq++; hist.reset();
    const go = () => rpc('session.send', { id: current, text: t, ...(attachments.length ? { attachments } : {}) }).catch((e) => {
      restoreInput(t, attachments);
      push(h('div', { class: 'meta err' }, e.message));
    });
    // 첫 메시지 전에 고른 프로필은 지금 core 에 넣는다 — 바꾼 뒤에 보낸다(serve 가 교체 중의 요청을 새 core 로 넘긴다). 바꾸지 못해도 메시지는 보낸다(사유는 sendProfile 이 알린다)
    if (!turned && profWant && !profPending) profPending = sendProfile().finally(() => { profPending = null; });
    if (profPending) void profPending.then(go); else void go();
    saveDraft(true);
    toBottom();
  }
  // 바깥(superlite 카드)이 탭을 다시 보일 때 입력창으로 — focus() 는 직전 커서·선택을 그대로 둔다 (사용자 2026-10-04). 사이드챗 칸이 함께 보이면 마지막으로 누른 칸만 (ticket card-side-pane)
  window.addEventListener('message', (e) => { if (e.data?.type === 'slcode.focus' && !input.disabled && ownsKeys()) input.focus(); });
  // 답변 속 링크·이미지(data-open, ticket slcode-append-system-prompt). superlite 카드면 링크는 superlite 가 연다 — 웹 주소는 URL 탭, 파일은 에디터
  // (main.js 의 open 동사). 브라우저로 연 웹은 그대로 새 탭. 이미지는 어디서든 보기 화면으로 (ChatGPT 꼴, 사용자 2026-10-17)
  const inCard = window.parent !== window;
  // 로컬 파일은 serve 가 실제로 있는 경로를 고른다 — 이름에 든 # 과 줄 번호 꼬리 (file.resolve, ticket slcode-link-hash-in-filename). 웹의 file?path= 는 serve 가 스스로 고른다
  const local = (t) => !/^https?:/.test(t);
  const realPath = (p) => rpc('file.resolve', { path: p }).then((r) => r.path ?? p, () => p);
  const openLink = async (a) => {
    if (!inCard) { window.open(a.href, '_blank', 'noopener'); return; }
    const t = a.dataset.open;
    hostPost({ type: 'slcode.open', target: local(t) ? await realPath(t) : t });
  };
  // 다운로드 — 카드의 로컬 파일은 superlite download 동사(Download 뷰 대기열, 앱 웹뷰에선 브라우저 다운로드가 안 될 수 있다). 그 밖은 브라우저 다운로드:
  // 로컬 파일은 같은 출처라 바로, 웹 이미지는 받아서 — 그 사이트가 막으면(CORS) 링크처럼 연다
  async function download(a) {
    const target = a.dataset.open, real = local(target) ? await realPath(target) : null;
    if (real && inCard) { hostPost({ type: 'slcode.download', target: real }); return; }
    let url = a.href, blob = null;
    if (!real) {
      try { const r = await fetch(url); if (r.ok) url = blob = URL.createObjectURL(await r.blob()); } catch {}
      if (!blob) { openLink(a); return; }
    }
    const d = h('a', { href: url, download: (real ?? target.split(/[?#]/)[0]).split(/[\\/]/).pop() || 'image' });
    document.body.append(d); d.click(); d.remove();
    if (blob) setTimeout(() => URL.revokeObjectURL(blob), 1000);
  }
  const viewImg = h('img', { alt: '' });
  let viewing = null;
  const viewer = h('dialog', { class: 'imgview' }, h('div', { class: 'bar' }, iconBtn('download', '다운로드', () => viewing && download(viewing)), iconBtn('x', '닫기', () => viewer.close())), viewImg);
  // 이미지 밖(여백)을 누르면 닫는다, Esc 는 dialog 가. 이 dialog 는 화면 전체라 사각형 밖을 보는 closeOnBackdrop 으로는 닫히지 않았다 (ticket slcode-small-fixes-1204-2).
  // 누른 곳과 뗀 곳이 둘 다 여백일 때만 — 이미지에서 끌다 여백에서 떼면 닫지 않는다
  let downOnBg = false;
  viewer.addEventListener('pointerdown', (e) => { downOnBg = e.target === viewer; });
  viewer.addEventListener('click', (e) => { if (downOnBg && e.target === viewer) viewer.close(); });
  el.append(viewer);
  el.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-open]');
    if (!a || e.button !== 0) return;
    const img = a.querySelector('img');
    if (img) { e.preventDefault(); viewing = a; viewImg.src = img.src; viewImg.alt = img.alt; viewer.showModal(); return; }
    if (inCard) { e.preventDefault(); openLink(a); }
  });
  // 링크 단추의 '+N' 메뉴는 밖을 누르거나 링크를 고르면 닫는다
  el.addEventListener('click', (e) => { for (const d of el.querySelectorAll('.links details.more[open]')) if (!d.contains(e.target) || e.target.closest('a')) d.open = false; });
  // 링크 대상 팝오버 (ticket slcode-link-hover-target, 사용자 2026-11-09) — 0.3초 머물면 링크 위에 data-open(적힌 그대로 푼 절대 경로, URL 전체)를 줄바꿈해 다 보인다, 위에 자리가 없으면 아래.
  // 카드에는 주소가 없어 상태 표시줄에도 안 뜬다. 보기만 해서 마우스를 받지 않는다. 누르거나 스크롤하면(따라가기 포함) 닫는다
  const tip = h('div', { class: 'linktip', popover: 'manual' });
  el.append(tip);
  let tipFor = null, tipTimer = 0;
  const hideTip = () => { clearTimeout(tipTimer); tipFor = null; if (tip.matches(':popover-open')) tip.hidePopover(); };
  const showTip = (a) => {
    if (!a.isConnected) return;
    tip.textContent = a.dataset.open; tip.showPopover();
    const r = (a.querySelector('img') ?? a).getBoundingClientRect(), up = r.top - tip.offsetHeight - 6;
    tip.style.left = `${Math.min(Math.max(8, r.left), innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${up >= 4 ? up : r.bottom + 6}px`;
  };
  el.addEventListener('mouseover', (e) => {
    const a = e.target.closest?.('a[data-open]');
    if (a === tipFor) return;
    hideTip();
    if (a) { tipFor = a; tipTimer = setTimeout(() => showTip(a), 300); }
  });
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('mousedown', hideTip); // 누르면 열리거나(새 탭·에디터) 이미지 보기가 뜬다
  el.addEventListener('scroll', hideTip, true);
  input.onpaste = (e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); addFiles(fs); } };
  el.ondragover = (e) => e.preventDefault();
  el.ondrop = (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); };
  input.onkeydown = (e) => {
    if (slashMenu.matches(':popover-open')) {
      const items = slashItems();
      if (items.length && e.key === 'ArrowDown') { e.preventDefault(); slashSel = (slashSel + 1) % items.length; slashDraw(); return; }
      if (items.length && e.key === 'ArrowUp') { e.preventDefault(); slashSel = (slashSel + items.length - 1) % items.length; slashDraw(); return; }
      // 인자 단계: Tab 은 고른 후보를 넣고, Enter 는 커서 낱말이 아직 그 후보와 다를 때만 넣는다(같으면 보낸다)
      if (argRes) {
        const cur = input.value.slice(argRes.start, argRes.end), pick = items[slashSel];
        if (pick && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing && cur !== pick.value))) { e.preventDefault(); slashPick(pick); return; }
      } else
      // Enter: 친 것이 전체 이름이거나 유일한 짧은 이름이면 그대로 보낸다, 아니면 고른 항목을 넣는다
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing && resolveSlash(input.value.trim()) === input.value.trim() && !commands.some((c) => c.name.toLowerCase() === input.value.trim().slice(1).toLowerCase()))) { e.preventDefault(); slashPick(items[slashSel]); return; }
      if (e.key === 'Escape') { e.preventDefault(); slashMenu.hidePopover(); return; }
    }
    // Tab·Shift+Tab 은 포커스를 입력창 밖으로 옮기지 않고 아무것도 하지 않는다 (ticket slcode-input-wheel-tab, 사용자 2026-11-24). 목록이 열려 있으면 위에서 후보를 넣었다
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); return; }
    if (hist.key(e)) { e.preventDefault(); argRes = null; argSeq++; if (slashMenu.matches(':popover-open')) slashMenu.hidePopover(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } else if (e.key === 'Escape' && !busy.hidden && current) { e.preventDefault(); esc.reset(); rpc('session.interrupt', { id: current }); } else if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); onEscape(); } };
  // 높이를 재려고 잠깐 기본 높이로 줄이면 그동안 피드가 늘어 scrollTop 이 그 높이의 바닥으로 깎인 채 남는다 — 재고 나서 자리를 되돌린다 (ticket slcode-scroll-follow-fixes)
  // 불러온 글로 `/` 메뉴를 열지 않는다 — 위·아래 키를 메뉴가 가져가 다음 기록으로 못 간다. 글을 고치면(nav 풀림) 다시 연다
  // 한 줄이면 높이를 적지 않고 rows=1 의 제 높이에 둔다 — px 로 적어 두면 폭이 좁아져 글꼴이 16px 로 바뀔 때 1px 넘쳐 화살표가 보이고 휠이 대화로 가지 않았다 (ticket slcode-narrow-textarea-overflow)
  function fitInput() { const top = feed.scrollTop; input.style.height = ''; if (input.scrollHeight > input.clientHeight) input.style.height = Math.min(input.scrollHeight, 220) + 'px'; jump(follow ? feed.scrollHeight : top); }
  input.oninput = () => { fitInput(); paintInputHl(); canSend(); if (!hist.nav) { slashSel = 0; argQuery(); slashDraw(); } saveDraft(); };
  input.addEventListener('mousedown', () => hist.unpin());
  // 입력창이 넘치지 않으면 그 위의 휠은 대화를 스크롤한다. 넘치면 브라우저대로 입력창만 — 끝에 닿아도 대화로 넘기지 않는다 (ticket slcode-input-wheel-tab, 사용자 2026-11-24).
  // instant: feed 의 scroll-behavior smooth 로 매 휠마다 애니메이션을 다시 걸면 도중 위치에서 다시 시작해 거리가 줄어든다. 줄 단위(Firefox 마우스 휠)는 16px 로 친다
  input.addEventListener('wheel', (e) => {
    if (e.ctrlKey || input.scrollHeight > input.clientHeight) return;
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? feed.clientHeight : 1;
    feed.scrollBy({ top: e.deltaY * k, behavior: 'instant' });
  }, { passive: true });
  // Esc 두 번 (ticket slcode-rewind-esc-picker, 사용자 2026-11-03, Claude Code 2.1.316 실측) — 글이 있으면 비운다(지운 글은 기록에 남고 Ctrl+Z 로 돌아온다). 첫 번째 누름의 안내 문구는 두지 않는다 (사용자 2026-11-03).
  // 빈 입력이면 되돌리기 창을 연다. 턴 중 Esc 는 위에서 중단만 하고 판정을 지운다 — 두 번 눌러도 창은 열리지 않는다 (session.rewind 는 idle 에서만 된다)
  const esc = escGate();
  const picker = rewindPicker(h, { rpc, getId: () => current, close: () => showDock(), run: runRewind,
    head: (t) => promptHead(t).text + (t.origin !== 'mail' && /\S\s*\n\s*\S/.test(t.text) ? '…' : '') });
  async function openRewind() {
    try { if (!await picker.load()) return; } catch (e) { push(h('div', { class: 'meta err' }, e.message)); return; }
    if (busyNow || composer.hidden || input.value) return; // 받는 사이 턴이 시작됐거나 승인 카드가 올라왔거나 글을 쳤다
    dock.replaceChildren(picker.el); composer.hidden = true; picker.paint();
  }
  function onEscape() {
    if (!current || busyNow) return;
    const text = input.value;
    if (!esc.press(performance.now(), text ? 'text' : 'empty')) return;
    if (!text) { void openRewind(); return; }
    hist.addCleared(lastSeq, text);
    setInputText('');
    hist.reset();
  }
  // 어디서 쳐도 입력창으로 (ticket slcode-input-type-anywhere, 사용자 2026-11-02 — chatgpt.com 실측을 따른다). 포커스가 입력창 밖(대화·헤더·사이드바·버튼)이면
  // 글자 키와 붙여넣기는 포커스만 입력창으로 옮겨 브라우저 기본 동작이 그 자리에 넣게 한다 — focus() 는 직전 커서·선택을 그대로 둔다.
  // Space·Enter·화살표·Ctrl 조합(복사 등)은 넘기지 않는다. 다른 입력 요소·dialog·메뉴가 키를 받는 중이거나 승인 카드가 입력창 자리를 차지하면 그대로 둔다.
  // superlite 우선 단축키는 카드 문서의 전달 스크립트가 window capture 에서 먼저 받아 전파를 끊으므로 여기 오지 않는다
  const typingIn = (t) => t instanceof Element && t.closest('input, textarea, select, [contenteditable]:not([contenteditable=false]), dialog, [popover]');
  const canTake = () => !input.disabled && !composer.hidden && !el.querySelector('.menu:popover-open:not(.slash)');
  document.addEventListener('keydown', (e) => { if (!behind() && e.key !== 'Escape' && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) esc.reset(); }, true);
  // 승인·질문 카드가 입력창 자리에 떠 있으면 키는 그 카드로 — 포커스가 카드 밖이어도 ↑↓·Enter·Esc·글자가 카드에 간다 (ticket slcode-question-esc-chat, 사용자 2026-11-08)
  const liveCard = () => (composer.hidden ? dock.querySelector('.card.live') : null);
  document.addEventListener('keydown', (e) => {
    const card = liveCard();
    if (!ownsKeys() || e.defaultPrevented || e.isComposing || !card || dock.contains(e.target) || typingIn(e.target) || el.querySelector('.menu:popover-open')) return;
    if (['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key) || ((e.ctrlKey || e.metaKey) && !e.getModifierState('AltGraph'))) return; // 복사 등 단축키는 그대로
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('a, button, summary, [tabindex]')) return; // 누른 버튼·접기의 Enter 는 그 자리에서
    card.focus({ preventScroll: true });
    const fwd = new KeyboardEvent('keydown', { key: e.key, code: e.code, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
    card.dispatchEvent(fwd);
    if (fwd.defaultPrevented) e.preventDefault(); // 글자는 막지 않는다 — 카드가 직접 입력으로 포커스를 옮겨 그 자리에 들어간다
  });
  document.addEventListener('keydown', (e) => {
    if (!ownsKeys() || e.defaultPrevented || e.isComposing || typingIn(e.target) || !canTake()) return;
    if (e.key === 'Escape') { onEscape(); return; }
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    const char = e.key.length === 1 && e.key !== ' ' && (!mod || e.getModifierState('AltGraph'));
    const paste = ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyV') || (e.shiftKey && !mod && e.key === 'Insert');
    if (char || paste) input.focus({ preventScroll: true });
  });
  // 빈 곳·글자 위를 누르면 입력창으로 — IME 가 첫 글자부터 켜진다 (chatgpt.com 과 같게, 사용자 2026-11-02). 누를 거리(버튼·링크·접기)와 끌어서 고른 글은 그대로.
  // 이렇게 옮긴 포커스는 치기 전까지 커서를 숨긴다(parked) — 입력창을 누르지 않았는데 커서가 깜빡이면 거기 포커스를 둔 것처럼 보인다 (사용자 2026-11-02)
  el.addEventListener('click', (e) => {
    if (e.button !== 0 || e.defaultPrevented || !getSelection().isCollapsed) return;
    if (typingIn(e.target) || e.target.closest('a, button, label, summary, [tabindex], [role=button]')) return;
    const card = liveCard(); // 카드가 떠 있으면 빈 곳을 눌러도 카드로 (사용자 2026-11-08)
    if (card) { card.focus({ preventScroll: true }); return; }
    if (!canTake()) return;
    input.focus({ preventScroll: true });
    input.classList.add('parked');
  });
  for (const t of ['keydown', 'input', 'mousedown', 'blur']) input.addEventListener(t, () => input.classList.remove('parked'));
  // 고른 글의 인용 막대 (ticket slcode-dual-chat, 사용자 2026-12-05) — 대화에서 글을 끌어 고르면 그 위에 '채팅에 인용'·'사이드챗에 인용'(사이드챗 칸에서는 '메인에 인용').
  const selText = () => { const s = getSelection(); return s && !s.isCollapsed && feed.contains(s.anchorNode) ? s.toString().trim() : ''; };
  const takeSel = (fn) => () => { const text = selText(); getSelection().removeAllRanges(); selBar.hidden = true; if (text) fn(text); };
  const selBar = h('div', { class: 'selbar', hidden: '' },
    h('button', { onmousedown: (e) => e.preventDefault(), onclick: takeSel((text) => addQuote(text)) }, '채팅에 인용'),
    h('button', { class: 'sel-other', onmousedown: (e) => e.preventDefault(), onclick: takeSel((text) => opts.dual.quote(current, text)) }, otherQuote()));
  el.append(selBar);
  const paintSelBar = () => {
    const r = selText() && getSelection().getRangeAt(0).getBoundingClientRect();
    selBar.hidden = !r;
    if (!r) return;
    const other = selBar.querySelector('.sel-other'); if (other) other.textContent = otherQuote(); // 막대는 붙기 전에 만든다 — 이름은 보일 때 정한다
    // fixed 의 기준이 창이 아닐 수 있다(세션 칸은 컨테이너라 그 칸이 기준) — 0,0 에 놓아 기준 자리를 잰 뒤 뺀다
    selBar.style.left = selBar.style.top = '0px';
    const o = selBar.getBoundingClientRect();
    selBar.style.left = `${Math.max(8, Math.min(innerWidth - selBar.offsetWidth - 8, r.left + r.width / 2 - selBar.offsetWidth / 2)) - o.left}px`;
    selBar.style.top = `${Math.max(8, r.top - selBar.offsetHeight - 6) - o.top}px`;
  };
  feed.addEventListener('mouseup', () => setTimeout(paintSelBar));
  document.addEventListener('selectionchange', () => { if (!selBar.hidden && !selText()) selBar.hidden = true; });
  feed.addEventListener('scroll', () => { selBar.hidden = true; }, { passive: true });
  // /side (ticket slcode-dual-chat) — 화면 틀(웹 index.html, 카드 card.js 의 dual.js)이 같은 화면 옆 칸에 연다 (카드도 옆 카드가 아니라 같은 카드 안에, ticket card-side-pane)
  const openSide = () => { if (current) opts.dual.open(current); };
  /** 짝 칸의 /new — 메인의 짝을 새로 만들어(serve.pair fresh) 이 칸을 갈아 끼운다 (화면 틀의 renew) */
  let pairing = false;
  async function newPair() {
    if (pairing || !current) return;
    pairing = true;
    try { await opts.dual.renew(current); }
    catch (e) { push(h('div', { class: 'meta err' }, `새 사이드챗을 만들지 못했습니다: ${e.message}`)); }
    finally { pairing = false; }
  }
  renderSide();
  return {
    rpc, get sessionId() { return current; }, get info() { return info; },
    /** side chat (ticket slcode-dual-chat) — 머리의 자리(화면 틀이 채운다), 인용 카드 넣기, 짝 세션 열기(serve.pair) */
    dualSlots: { left: dualLeft, right: dualRight },
    /** 머리 줄과 같은 하네스 아이콘 (사이드챗 집중 전환 단추, ticket side-focus-icon-tabs) — 아직 붙지 않았으면 null */
    vendorMark: markSvg,
    quote: addQuote,
    /** id(기본 이 세션)의 짝 — fresh 면 빈 새 짝 (serve.pair) */
    pair: (id = current, fresh = false) => rpc('serve.pair', { id, fresh }).then((r) => r.id),
    /** 숨겨 둔 화면이 다시 보인다 — 목록을 새로 받고(숨은 동안은 받지 않는다), 입력창으로 */
    shown() {
      void loadFamily();
      if (!input.disabled) input.focus({ preventScroll: true });
      focusWanted = !info; // 아직 붙지 않은 화면(방금 연 사이드챗 칸) — 붙은 뒤 입력창으로 (사용자 2026-12-13 '/side 를 쳤으면 포커스가 side 로')
    },
  };
}
