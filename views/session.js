// slcode 세션 카드 (새 방식 화면, ticket slcode-plugin-v2) — 카드마다 sandbox iframe 하나에서 돈다. 카드 하나 = slcode 세션 하나.
//
// (1) 기동 — card 단위 owned 서비스로 slcode 를 띄운다 (owner 는 ctx.card: 카드를 제거하면 세션도 끝난다, 사용자 2026-10-11). 명령은
// main 이 짓는다(받은 바이너리가 그 머신에 있다). 카드를 두고 세션만 끄는 길은 slcode 웹의 "세션 종료"·사이드바 "Force close"·팔레트
// "slcode: Close session"·터미널 `slcode close`. (2) 화면 — slcode 가 stdout 첫 줄로 보내는 hello {id,sock} 로 세션을 알고, serve 가
// stdio 로 준 화면 파일(web.files)을 이 문서에 직접 그린다 (ticket slcode-card-iframe-flatten). 화면은 여기서 건넨 MessagePort 로만
// serve 와 말하고 이 카드가 stdio 로 중계한다 (ticket slcode-card-svc-token-dead). card.js 가 없는 옛 serve 는 전처럼 안쪽 iframe 에, web.files 가 없으면 /svc 주소(conn.webUrl)로.
// (3) 상태 — 같은 stdio 통로로 session.attach 를 걸어 알림(아래)에 반영한다. 선구독 services.onMessage 를 기동 전에 걸어 첫 줄을
// 놓치지 않는다. ctx 의 services 는 카드 세션에 묶여 배경 세션이어도 자기 데몬과 주고받는다.
// 알림은 superlite 의 ctx.notify (ticket slcode-agent-state-notify·slcode-notify-presets) — 턴 끝남·질문·권한 확인은 상자에 한 줄, 세션이 살아 있는
// 동안은 카드 동그라미에 idle·running. 보고 있으면 상자에 올리지 않고 카드를 보면 비활성으로 만드는 것은 superlite 가 한다.
// 화면 상태(사이드바 열림·inspect 남은 공간)는 sandbox 라 localStorage 가 없어 storage 'ui' 에 — 세션 머신에 저장되어 그 머신의
// 카드·브라우저가 같은 값을 본다 (사용자 2026-10-21).

const VIEW = 'session';
const SVC = 'session';
const SIDE = 'side'; // 카드 안 사이드챗 칸의 짝 세션에 붙는 서비스 (ticket card-side-pane)
const DEFAULT_NAME = 'SLCode'; // 이름 없는 세션의 카드 제목 (slcode 웹의 기본 이름과 같다)
const PICK_NAME = 'Resume'; // 고르기 전 resume 카드의 제목
const START_NAME = 'Start'; // 시작 화면 카드의 제목
const SETTINGS_NAME = 'Settings'; // 설정 카드의 제목 (renderer.js 와 같다)
const FAR = Number.MAX_SAFE_INTEGER; // attach since — 이력은 화면이 그린다, 여기선 pending 만
// 일부러 끝난 세션의 종료 사유 — 카드는 닫기 요청을 걸고 스스로 다시 띄우지 않는다. closed by client: land 한 팀원의 slcode close·리더가 닫은 팀원·사용자의 닫기,
// answered: 답하고 닫힌 서브에이전트(endWithAnswer), decided: 판정을 내고 닫힌 flow 팀원. 벤더가 죽은 것·소유자 유예 만료(owner gone)·signal 은 되살린다
// (ticket answered-subagent-revive — 답하고 닫힌 서브에이전트가 superlite 재시작 때 카드가 다시 붙으며 되살아나 idle 로 남았다)
const ENDED = new Set(['closed by client', 'answered', 'decided']);
// superlite plugin-api 의 오류 코드 — 백엔드 연결이 끊겨 실패한 호출. 기동 실패가 아니라 다시 붙으면 이어 붙는다 (ticket slcode-card-backend-drop-notice)
const BACKEND_DISCONNECTED = 'BACKEND_DISCONNECTED';
const HANDOFF_MS = 60_000; // [restart required] 의 숨긴 새 카드가 교체를 확정하기를 기다리는 시간
const ALIVE_MS = 60_000, ALIVE_SECS = 180; // 동그라미(idle·running) 다시 보내기 주기와 그 알림의 duration — 이 화면이 죽으면 duration 뒤 비활성
// 이 화면의 표 — 카드 서비스의 stdio 는 같은 폴더를 연 모든 superlite 창에 방송된다. 요청 id 앞에 붙여 다른 창의 응답을 가려낸다
const WIN = Math.random().toString(36).slice(2, 8);
const newKey = () => 's' + Math.random().toString(36).slice(2, 8);

/** 꺼진 시각 표기 — CLI 의 id 없는 resume 목록과 같은 YYYY-MM-DD HH:MM (이 브라우저의 시간대) */
export function stamp(t) {
  const d = new Date(t), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 번역 (ticket slcode-thinking-translate, 사용자 2026-11-20·21) — 화면의 번역 단추(web/translate.js)와 설정의 superlite 하위 창(web/settings.js)이 쓴다.
// superlite 설정 › AI Model 의 모델에 api.llm.experiment.chat 으로 묻는다 — sl llm 과 같은 함수지만 플러그인 API 라 허용 확인 창을 거치지 않는다.
// 답은 문단마다 {source, translation}. 지침(system 메시지)은 사용자가 설정에서 통째로 고친다 — 저장값이 없으면 기본 지침.
// 캐시는 플러그인 저장소(그 머신, 모든 카드 공용)의 목록 하나 — 지침과 원문이 같아야 쓰고(지침을 바꾸면 다시 묻는다), 새것이 뒤, CACHE_MAX 개를 넘으면 앞에서 버린다.
// 한 키에 두어 설정의 "모두 비우기" 가 한 번에 지운다 (storage 에는 키 목록이 없다). 세션 기록은 바꾸지 않는다
const DEFAULT_GUIDE = 'Translate the text into natural Korean. Split it into paragraphs; for each paragraph return the original paragraph unchanged as source and its Korean translation as translation. Keep code, identifiers, file names, paths and commands as they are.';
const TRANSLATE_SCHEMA = '{ pairs: { source: string, translation: string }[] }';
const CACHE_KEY = 'translateCache', GUIDE_KEY = 'translateGuide', CACHE_MAX = 300;
function translator(ctx) {
  const guide = async () => (await ctx.storage.get(GUIDE_KEY).catch(() => undefined)) ?? DEFAULT_GUIDE;
  const cache = async () => { const v = await ctx.storage.get(CACHE_KEY).catch(() => undefined); return Array.isArray(v) ? v : []; };
  return {
    defaultGuide: DEFAULT_GUIDE,
    guide,
    /** 기본 지침과 같거나 비우면 저장값을 지운다 — 기본 지침이 바뀌면 따라가게 */
    setGuide: (text) => ctx.storage.set(GUIDE_KEY, text.trim() === '' || text === DEFAULT_GUIDE ? null : text),
    cacheCount: async () => (await cache()).length,
    clearCache: () => ctx.storage.set(CACHE_KEY, []),
    /** fresh 면 캐시를 읽지 않고 묻는다 (단추 Ctrl+클릭) — 답은 캐시의 같은 자리를 바꾼다 */
    async translate(text, { fresh = false } = {}) {
      const g = await guide();
      const hit = fresh ? null : (await cache()).find((e) => e.text === text && e.guide === g);
      if (hit) return hit.pairs;
      const r = await ctx.llm.experiment.chat(text, { system: g, schema: TRANSLATE_SCHEMA });
      const { pairs } = JSON.parse(r.text);
      const rest = (await cache()).filter((e) => !(e.text === text && e.guide === g));
      await ctx.storage.set(CACHE_KEY, [...rest, { text, guide: g, pairs }].slice(-CACHE_MAX)).catch(() => {});
      return pairs;
    },
  };
}

// 임시 진단 (ticket slcode-card-switch-keyboard-focus, 사용자 2026-12-04) — 앱(WebView2)에서 Alt+↑/↓ 로 카드를 옮기면 새 카드에 포커스가 가지 않는다.
// 웹 Chromium 에서는 재현되지 않아, 설정 focusDiag 를 켠 사용자 실기의 기록으로 원인을 확정한다. 켜져 있으면 카드가 보이거나 숨은 뒤 1.5초 동안의 포커스 사건·표본과
// 숨은 동안 이 문서가 받은 포커스·키(값은 적지 않는다)를 main 이 파일에 적는다. 켜짐은 main 의 답으로 알고 카드가 보이거나 숨을 때마다 다시 묻는다. 원인 확정 뒤 지운다
const DIAG_MS = 1500, DIAG_SAMPLES = [0, 16, 50, 150, 500, 1000, 1500];
function focusDiag(host, label, root) {
  let on = false, until = 0, buf = [], timer = 0, samples = [];
  const shown = () => root.getClientRects().length > 0;
  const desc = (t) => {
    if (!t) return 'null';
    if (t === window) return 'window';
    if (t === document.body) return 'body';
    if (!(t instanceof Element)) return String(t);
    return t.tagName.toLowerCase() + (typeof t.className === 'string' && t.className ? `.${t.className.split(' ')[0]}` : '');
  };
  const ask = (lines) => host('focusDiag', lines).then((v) => { on = v === true; }, () => {});
  const flush = () => { timer = 0; const lines = buf; buf = []; if (lines.length) void ask(lines); };
  /** force — 1.5초 밖이어도 적는다 (숨은 카드가 받은 포커스·키) */
  const note = (what, force = false) => {
    if (!on || (!force && performance.now() > until)) return;
    buf.push(`${new Date().toISOString().slice(11, 23)} card=${label()} ${what} | shown=${shown() ? 1 : 0} hasFocus=${document.hasFocus() ? 1 : 0} ae=${desc(document.activeElement)}`);
    timer ||= setTimeout(flush, 300);
  };
  addEventListener('focus', (e) => { if (e.target === window) note('window focus', !shown()); });
  addEventListener('blur', (e) => { if (e.target === window) note('window blur', !shown()); });
  document.addEventListener('focusin', (e) => note(`focusin ${desc(e.target)}`, !shown()));
  document.addEventListener('focusout', (e) => note(`focusout ${desc(e.target)} related=${desc(e.relatedTarget)}`, !shown()));
  addEventListener('keydown', (e) => {
    const mods = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'].filter((k) => e[k]).map((k) => k.slice(0, -3)).join('+');
    note(`keydown ${mods ? `${mods}+` : ''}${e.key.length === 1 ? 'char' : e.key}`, !shown());
  }, true);
  void ask([]);
  return {
    note,
    /** IntersectionObserver 의 보임·숨음 — 1.5초 창을 열고 포커스를 표본으로 적는다 (앞선 보임·숨음의 남은 표본은 지운다) */
    seen(vis) {
      void ask([]);
      until = performance.now() + DIAG_MS;
      note(vis ? 'show' : 'hide');
      for (const t of samples) clearTimeout(t);
      samples = DIAG_SAMPLES.map((ms) => setTimeout(() => note(`${vis ? 'show' : 'hide'}+${ms}`), ms));
    },
  };
}

let cleanup = () => {};

/** @param {HTMLElement} el @param {import('@superlite/plugin').ViewCtx} ctx */
export function mount(el, ctx) {
  const st = ctx.state && typeof ctx.state === 'object' ? ctx.state : {};
  if (!st.key) { el.textContent = 'slcode: 카드 전용 뷰'; return; }
  const host = (method, ...args) => ctx.main.call('host', method, ...args);
  const tr = translator(ctx); // 대화의 생각 블록과 시작 화면의 system prompt 편집 창이 함께 쓴다
  const c = {
    key: st.key, id: st.id ?? null, savedId: st.id ?? null,
    pick: !st.id && typeof st.pick === 'string' ? st.pick : null, // 고르기 전 resume 카드 — 서비스를 띄우지 않는다
    spawn: !st.id && st.spawn ? st.spawn : null, // slcode.new 의 새 세션 — 세션 id 를 알면 main 에 알리고 state 에서 지운다
    // 동사 없는 `slcode` 의 시작 화면 카드 — 그 폴더 (ticket slcode-session-profile, 사용자 2026-10-30). 고르면 이 카드가 새 세션(spawn)이나 이어서 할 세션(id)이 된다
    start: !st.id && typeof st.start === 'string' ? st.start : null,
    // 설정 카드 (ticket profile-editor-anywhere, 사용자 2026-12-12) — 시작 화면 html 을 설정 화면(프로필·플러그인·프로바이더 탭)만으로 그린다. 세션과 무관하고 창마다 하나(renderer 의 key 'settings').
    // start 는 system prompt 가져오기를 돌릴 폴더. 고르는 것(go)이 없어 세션이 되지 않는다
    settings: !st.id && typeof st.start === 'string' && typeof st.settings === 'string' ? { page: st.settings, profile: typeof st.profile === 'string' ? st.profile : null } : null,
    takeover: !!st.takeover, from: st.from ?? null, // 핸드오프의 숨긴 새 카드 — 소유권을 가져오고, 붙으면 옛 카드(from)의 자리로 교체를 확정한다
    handoff: null, // 옛 카드 — 숨긴 새 카드를 기다리는 제한 시간
    seen: !!st.seen, // 사이드바가 눌러 연 새 카드 — 붙으면 "봤다" 신호를 한 번 (ticket slcode-sidebar-orca)
    title: null, state: null, dot: null, mailQueued: false, icon: null, conn: null, unsub: null, attached: false, hello: false, lost: false, closing: false,
    web: null, url: null, frame: null, shown: null, port: null, fwd: new Map(), portSeq: 0,
    nextId: 1, pending: new Map(), starting: null, note: null, error: null,
    kids: new Set(), // session.children 에서 본 팀원 id
    fatal: null, early: 0, // 이 시도에서 slcode 가 낸 {fatal}, 살아 있는 것을 보지 못한 채 연달아 끝난 횟수
  };
  const flat = { on: false }; // 이 문서에 화면을 그렸다 (enterFlat)
  const owner = ctx.card ?? c.key; // 서비스 owner — 코어가 카드 제거 때 이 값으로 owned 서비스를 끝낸다
  el.style.position = 'relative'; el.style.height = '100%'; el.style.overflow = 'hidden';
  const countLive = () => void ctx.post({ type: 'count' });

  // ---- 세션 id → 카드 key (storage 'owners') — 같은 세션을 다시 열 때 다른 브라우저가 연 그 카드를 renderer 가 활성화한다
  // 세션 id → 서비스 owner(카드 id, storage 'cards') — 사이드바 "이 세션" 이 지금 superlite 세션의 서비스 목록(owner)에서 세션을 고른다 (ticket slcode-sidebar-orca)
  // 기록은 renderer 가 쓴다 — 화면마다 따로 읽고 고쳐 쓰면 한꺼번에 뜬 카드의 기록이 서로를 덮었다 (ticket slcode-flow-superlite-robustness)
  const remember = () => void ctx.post({ type: 'known', id: c.id, key: c.key, owner });
  /** 사이드바에서 눌러 이 카드가 실제로 앞에 보였다 — 활동 기록에 강한 신호를 남겨 "봤다"로 (ticket slcode-sidebar-orca, 사용자 2026-10-28) */
  const seenNow = () => { if (c.id) void request('session.signal', { id: c.id, strength: 'strong', what: 'sidebar-open' }).then(countLive, () => {}); };
  /** 세션 id 를 알았다 — card state {key, id}(새로고침 복원, 보존 card 라 모든 브라우저가 같이 본다), slcode.new 면 main 에 */
  function known() {
    if (!c.id) return;
    remember();
    if (c.spawn) { c.spawn = null; void host('started', c.key, c.id).catch(() => {}); }
    if (c.savedId !== c.id) { c.savedId = c.id; void ctx.setState({ key: c.key, id: c.id }); }
  }

  // ---- 프레임 (slcode 프로토콜과 같은 꼴)
  function request(method, params) {
    const id = `${WIN}.${c.nextId++}`;
    return new Promise((resolve, reject) => {
      c.pending.set(id, { resolve, reject });
      ctx.services.send(SVC, { id, method, params }, { owner }).catch((e) => { c.pending.delete(id); reject(e); });
    });
  }
  function onMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (typeof m.fatal === 'string') { c.fatal = m.fatal; return; } // hello 전에 오류로 끝난다 — stderr 는 카드에 오지 않아 slcode 가 stdout 으로도 낸다
    if ('url' in m && 'sock' in m) { // hello
      c.hello = true; c.id = m.id ?? c.id;
      known(); applyTitle(); if (c.shown !== shownKey()) render();
      if (!c.attached) void attach();
      handedOver();
      return;
    }
    if (m.event) { onEvent(m.event, m.params); c.port?.postMessage(m); return; }
    if (m.id !== undefined && c.fwd.has(m.id)) { const id = c.fwd.get(m.id); c.fwd.delete(m.id); c.port?.postMessage({ ...m, id }); return; }
    if (m.id !== undefined && c.pending.has(m.id)) {
      const p = c.pending.get(m.id); c.pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message ?? 'error')) : p.resolve(m.result);
    }
  }
  // 벤더가 이미 받은 메일은 대기에서 거둘 수 없다. 같은 턴에 읽으면 turn.end 전에 큐에서 빠지고, 남아 있으면 다음 턴으로 이어진다.
  // 대기 명령은 턴을 열지 않을 수 있고 일반 입력은 거둘 수 있으므로 완료를 알린다.
  const hasMail = (items) => items.some((q) => q.kind === 'mail');
  function onEvent(event, p) {
    if (event === 'session.queue' && p.id === c.id) { c.mailQueued = hasMail(p.items); return; }
    if (event === 'session.changed') { c.state = p.state; c.title = p.title; applyTitle(); applyIcon(p); dot(); return; }
    // 이 세션에 팀원이 생겼다 — renderer 의 adopt 가 카드 없는 팀원을 이 카드 아래에 열게 다시 센다. team new 가 카드를 열지 못해도(SUPERLITE_SOCK 이 낡은 리더)
    // 곧바로 열린다. 팀원의 상태·승인이 바뀔 때도 오므로 처음 보는 팀원이 있을 때만 (ticket teammate-card-adopt-trigger)
    if (event === 'session.children') { if (p.id === c.id && p.children.some((k) => !c.kids.has(k.id))) { for (const k of p.children) c.kids.add(k.id); countLive(); } return; }
    if (event === 'session.closed') {
      c.state = 'exited'; dot(); countLive(); sideStop();
      // 일부러 끝났다(ENDED — land 한 팀원의 slcode close, 리더가 닫은 팀원, 답하고 닫힌 서브에이전트) — "연결 끊김" 으로 남기지 않고 닫기 요청([D], 사용자가 확인한다).
      // 벤더가 죽은 것은 남겨 본다. 카드에서 닫는 길(closing)은 그쪽이 이미 건다 (ticket slcode-builtin-orchestrate, 사용자 2026-12-01)
      if (ENDED.has(p?.reason) && !c.closing && ctx.tabId) void ctx.verbs.run('card.close', [ctx.tabId]).catch(() => {});
      return;
    }
    if (event !== 'session.event') return;
    const ev = p.ev;
    if (ev.kind === 'approval.requested') ask(ev);
    else if (ev.kind === 'approval.resolved') void ctx.notify.clear(`ask:${ev.requestId}`);
    else if (ev.kind === 'session.state') { c.state = ev.state; dot(); if (ev.state === 'running') void ctx.notify.clear('done'); }
    else if (ev.kind === 'turn.end' && !ev.interrupted) {
      if (ev.ok && c.mailQueued) return;
      void ctx.notify(ev.ok ? 'Finished' : `Error: ${brief(ev.error)}`, { color: ev.ok ? 'green' : 'red', id: 'done' });
    }
  }
  /** 오류 문구의 첫 줄 첫 문장 — 'API Error: 529 Overloaded. This is a server-side issue, …' 는 'API Error: 529 Overloaded' 로 */
  function brief(error) { return String(error || 'failed').split('\n')[0].split(/\.\s/)[0].slice(0, 120); }
  /** 질문·권한 확인 한 건의 노란 알림 — 요청마다 id 가 고정이라 다시 보내면 그 줄을 덮어쓴다. keep 이라 카드를 봐도 답할 때까지 동그라미가 노랗다
   *  (상자 줄도 남는다, 사용자 2026-12-04 ticket slcode-notify-ask-running) */
  function ask(q) {
    void ctx.notify(q.name === 'AskUserQuestion' ? q.input?.questions?.[0]?.question || 'Question' : `Permission: ${q.name}`, { color: 'yellow', id: `ask:${q.requestId}`, keep: true });
  }
  // 상자의 줄 (사용자 2026-11-21) — 터미널 claude·codex 와 같게 턴 끝남은 green, 질문·권한 확인은 yellow. 오류(API 오류·인증 실패)로 멈춘 턴은 red(사용자 2026-11-23),
  // 중단한 턴은 올리지 않는다. 끝남·오류는 카드마다 한 줄(id done, 마지막 턴 결과)이고 다시 돌기 시작하면 비활성이 된다, 질문은 요청마다 한 줄이고 다른 곳에서 답해도 비활성이 된다. attach 는 since FAR 라 카드를
  // 다시 읽어도 옛 일이 다시 오르지 않는다. 기록은 창마다라 같은 카드를 여러 창에 띄우면 창마다 한 줄이다

  /** 동그라미 (ticket slcode-notify-presets) — 세션이 살아 있으면 idle(회색), 도는 동안 running(파랑, 끝남·질문이 오면 yield 로 물러난다).
   *  둘 다 keep·silent 라 상자에 오르지 않고 카드를 봐도 남는다. ALIVE_MS 마다 같은 id 로 다시 보내(again) 이 화면이 죽으면 duration 뒤 비활성.
   *  세션이 닫히면 이 카드의 알림을 모두 비활성으로 */
  function dot(again = false) {
    const k = c.state === null || c.state === 'exited' ? null : c.state === 'running' ? 'running' : 'idle';
    if (k === c.dot && !(again && k)) return;
    c.dot = k;
    if (!k) { void ctx.notify.clear(); return; }
    void ctx.notify('Idle', { preset: 'idle', id: 'idle', duration: ALIVE_SECS });
    if (k === 'running') void ctx.notify('Running', { preset: 'running', id: 'running', duration: ALIVE_SECS });
    else void ctx.notify.clear('running');
  }
  const alive = setInterval(() => dot(true), ALIVE_MS);

  // ---- 카드 표면
  /** 카드·탭 아이콘 = 세션 벤더 + 관계 배지 (ticket slcode-card-vendor-icon·session-relation-badge, 사용자 2026-12-12). icons/<벤더>[-sub|-team].svg — 배지 규칙은
   *  대화 화면 머리 줄(web/app.js vendorMark)과 같다: 리더가 띄운 팀원(parent.kind child)만, 입력 제어가 켜져 있으면 서브에이전트, 아니면 팀원.
   *  custom 프로바이더 세션과 세션 없는 카드(시작 화면·고르기)는 agent. 값이 바뀔 때만 부른다 — 보존 card 의 보관소에 적힌다 */
  function applyIcon(info) {
    const rel = info?.parent?.kind === 'child' ? (info.team?.inputControl ? '-sub' : '-team') : '';
    const icon = !info || info.provider ? 'agent' : `icons/${info.vendor}${rel}.svg`;
    if (icon !== c.icon) { c.icon = icon; void ctx.setIcon(icon); }
  }
  function applyTitle() { void ctx.setTitle(c.title || (c.pick && !c.id ? PICK_NAME : c.settings ? SETTINGS_NAME : c.start ? START_NAME : DEFAULT_NAME)); } // 카드 제목 = 세션 이름, 없으면 SLCode
  /** 무엇을 띄우는가 — 카드 모드 화면(web.files, 주소 없음)이면 'port', 아니면 /svc 주소 */
  const shownKey = () => (c.web ? 'port' : c.url);
  function render() {
    c.shown = shownKey();
    // 이 문서에 그린 화면은 지울 수 없다 (mountAgentFront 에 unmount 가 없다). 새 화면 파일을 그릴 때는 문서를 다시 읽는다 — superlite 가 새 문서에 mount 를 다시 부른다.
    // 안내 문구로 바뀔 때(세션 닫힘)는 떼어 두기만 한다. 다시 읽으면 닫힌 세션을 되살린다
    if (flat.on && c.web) { location.reload(); return; }
    el.innerHTML = '';
    c.io?.disconnect(); c.frame = null;
    // 머리줄은 renderFlat 이 다시 알린다. 다시 읽은 문서에도 superlite 는 옛 값을 들고 있어 그리기마다 먼저 지운다
    c.inset?.disconnect(); c.inset = null; void ctx.setTopInset?.(0);
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;background:var(--vscode-editor-background,#1e1e1e);color:var(--vscode-foreground,#ccc)';
    if (c.pick && !c.id) renderPicker(wrap);
    else if (c.start) renderStart(wrap);
    else if (c.web?.files?.['card.js']) renderFlat(wrap);
    else if (c.web || c.url) {
      const f = document.createElement('iframe');
      f.title = 'slcode';
      // 옛 serve 의 카드 모드 화면 — serve 가 준 card.html 을 sandbox(출처 없음)로. 화면은 slcode.ready 로 포트를 청하고 그 포트로만 말한다.
      // 모델 출력을 그리는 화면이라 allow-same-origin 은 주지 않는다. 이 카드 화면도 sandbox="allow-scripts" 라 안쪽은 그 제한을 물려받는다 —
      // 팝업·다운로드·모달 허용은 지금은 듣지 않는다 (링크·로컬 파일 다운로드는 동사로)
      if (c.web) { f.sandbox = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals'; f.srcdoc = c.web.html; } else f.src = c.url;
      c.frame = f;
      f.allow = 'clipboard-read; clipboard-write';
      // 배경은 slcode 웹과 같은 색(시스템 라이트·다크) — 안쪽이 그려지기 전 흰 화면이 번쩍였다
      f.style.cssText = 'flex:1;border:0;width:100%;height:100%;color-scheme:light dark;background:light-dark(#f7f7f8,#18181b)';
      // 카드가 보이게 되면 입력창으로 — 메시지로 알린다
      const focusIn = () => requestAnimationFrame(() => { f.focus(); f.contentWindow?.postMessage({ type: 'slcode.focus' }, '*'); });
      c.io = new IntersectionObserver((es) => { if (es[0].isIntersecting) focusIn(); });
      c.io.observe(f);
      f.addEventListener('load', () => { if (f.offsetParent) focusIn(); });
      wrap.appendChild(f);
    } else {
      const p = document.createElement('div');
      p.style.cssText = 'margin:auto;font:13px system-ui;opacity:.8';
      p.textContent = c.error ? `slcode 를 준비하지 못했습니다: ${c.error}` : c.note ?? (c.state === 'exited' ? '세션이 닫혔습니다' : 'slcode 세션을 띄우는 중…');
      if (c.error) { // 받기·기동 실패 — 사유를 보이고 다시 시도 (설정을 고친 뒤 등)
        p.style.cssText += ';max-width:80%;text-align:center;white-space:pre-wrap';
        const b = document.createElement('button');
        b.textContent = '다시 시도'; b.style.cssText = 'display:block;margin:10px auto 0';
        b.onclick = () => { c.error = null; c.state = null; render(); void ensure(); };
        p.appendChild(b);
      }
      wrap.appendChild(p);
    }
    el.appendChild(wrap);
  }

  /** id 없는 `slcode resume` 의 카드 (ticket slcode-resume-like-new) — c.pick 폴더의 꺼진 세션을 꺼진 순서(최근 먼저)로 보이고, 고르면 이 카드가
   *  그 세션을 resume 해 대화 화면이 된다 */
  function renderPicker(wrap) {
    wrap.style.overflow = 'auto';
    const style = document.createElement('style');
    style.textContent = `.l{font:12px system-ui;padding:6px}.l button{display:block;width:100%;text-align:left;border:0;background:none;color:inherit;padding:4px 6px;border-radius:4px;cursor:pointer;font:inherit}.l button:hover{background:var(--vscode-list-hoverBackground,#2a2d2e)}.l .meta{opacity:.6;font-size:11px}`;
    const root = document.createElement('div'); root.className = 'l';
    const head = document.createElement('div'); head.className = 'meta'; head.textContent = `Closed sessions in ${c.pick}`;
    const list = document.createElement('div'); list.textContent = '…';
    root.append(head, list); wrap.append(style, root);
    host('closed', c.pick).then((rows) => {
      list.innerHTML = '';
      if (!rows.length) list.textContent = '(no closed sessions)';
      for (const s of rows) {
        const b = document.createElement('button');
        b.append(document.createTextNode(s.title ?? s.id));
        const m = document.createElement('div'); m.className = 'meta'; m.textContent = `${s.id} · ${s.vendor} · ${stamp(s.closedTime)}`;
        b.appendChild(m);
        b.onclick = () => { c.pick = null; c.id = s.id; known(); applyTitle(); render(); void ensure(); }; // state {key, id} — pick 을 지운다
        list.appendChild(b);
      }
    }, (e) => { list.textContent = `Failed to list sessions: ${e?.message ?? e}`; });
  }

  // ---- 이 문서에 직접 그리기 (ticket slcode-card-iframe-flatten, 사용자 2026-11-06). 안쪽 iframe 을 두면 포커스가 이 문서를 건너뛰어 superlite 가 카드를 활성으로 보지 못했다
  /** 모델 출력을 그리기 전에 한 번. CSP: 화면 코드는 blob 모듈이라 그대로 돌고, 소독이 뚫려 들어온 onerror·javascript:·인라인 스크립트·eval 은 실행되지 않는다.
   *  화면과 ctx 가 같은 문서라 주입 스크립트가 돌면 proc.run 까지 닿기 때문이다. 키: 우선 키는 부트가 capture 로 먼저 가져간다. 나머지가 window 까지 가면 부트가
   *  앱으로 넘겨 입력창의 Ctrl+W 가 카드를 닫는다 — 안쪽 iframe 때처럼 document 에서 멈춘다 */
  function enterFlat(wrap, html) {
    flat.on = true;
    // nonce: 답 글 속 html 그림(web/visual.js)의 스크립트만 이 값을 달고 돈다 (ticket slcode-inline-visuals, 사용자 2026-12-04). 그림 iframe 은 이 문서의 CSP 를 물려받는데,
    // blob 스크립트도 출처 없는 그림 문서에서는 읽히지 않아 nonce 말고는 길이 없다. 값은 문서마다 하나(시작 화면 뒤 세션 화면도 같은 문서면 같은 값 — CSP 가 둘 걸려도 둘 다 통과한다), 화면 코드에만 건넨다 — 그림은 blob 문서로 띄워 값이 속성에 드러나지 않는다
    flat.nonce ??= [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    wrap.style.background = 'light-dark(#f7f7f8,#18181b)'; wrap.style.colorScheme = 'light dark'; // 그려지기 전 번쩍이지 않게 slcode 웹과 같은 색
    const csp = document.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy'; csp.content = `script-src blob: 'nonce-${flat.nonce}'`;
    document.head.append(csp);
    document.addEventListener('keydown', (e) => e.stopPropagation());
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    for (const a of parsed.documentElement.attributes) document.documentElement.setAttribute(a.name, a.value); // 테마·버전·입구
    return parsed;
  }
  const addCss = (text) => { const st = document.createElement('style'); st.textContent = text; document.head.append(st); };
  const blobUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  /** 화면과 플러그인의 메시지 — 같은 문서라 함수로 받고, 답은 같은 창의 message 로 준다 */
  const flatHost = (d) => dispatch(d, (o) => window.postMessage(o, '*'));

  /** 세션 화면 — 받은 모듈의 상대 경로 import 를 blob 주소로 바꿔 잇는다 (주소 없는 문서라 상대 경로가 풀리지 않는다) */
  async function renderFlat(wrap) {
    enterFlat(wrap, c.web.html);
    const files = c.web.files, urls = {};
    addCss(files['style.css'] ?? '');
    const mod = (name) => (urls[name] ??= blobUrl(files[name].replace(/from '\.\/([\w.-]+\.js)'/g, (_, d) => `from '${mod(d)}'`)));
    try {
      const { mountCard } = await import(mod('card.js'));
      const ui = (await ctx.storage.get('ui').catch(() => null)) ?? {};
      const root = document.createElement('div');
      root.style.cssText = 'flex:1;min-height:0';
      wrap.appendChild(root);
      mountCard(root, openPort(), ui, { host: flatHost, reload: () => location.reload(), translator: tr, nonce: flat.nonce, side: sidePort, card: c.key }); // reload: serve 가 바뀌었다 — 새 문서가 새 화면 파일을 받는다
      if (c.conn) c.port.postMessage({ status: { connected: true } });
      // 머리줄 높이를 superlite 에 알려 카드 알림·떠 있는 창이 그 아래에 뜨게 한다 (ticket slcode-card-top-inset). 0.21.0 이하 superlite 에는 setTopInset 이 없다
      const hdr = root.querySelector('.acf > .hdr');
      if (hdr) {
        const report = () => void ctx.setTopInset?.(hdr.offsetHeight);
        c.inset = new ResizeObserver(report); c.inset.observe(hdr, { box: 'border-box' }); report(); // 알리는 값(offsetHeight)이 padding·border 를 넣은 높이라 그 상자를 본다
      }
      // 카드가 보이게 되면 입력창으로 — 숨은 뒤에 도는 예약은 건너뛴다
      const diag = focusDiag(host, () => c.title || c.id || c.key, root);
      const focusIn = () => requestAnimationFrame(() => {
        const vis = root.getClientRects().length > 0;
        diag.note(`focusIn ${vis ? 'post' : 'skip'}`);
        if (vis) window.postMessage({ type: 'slcode.focus' }, '*');
      });
      c.io = new IntersectionObserver((es) => { diag.seen(es[0].isIntersecting); if (es[0].isIntersecting) focusIn(); });
      c.io.observe(root);
    } catch (e) { c.web = null; startFailed(`화면을 그리지 못했습니다: ${e?.message ?? e}`); } // c.web 을 남기면 render 가 문서를 다시 읽어 되풀이한다
  }

  /** 시작 화면 — slcode 의 start-page html(web/start.js, 웹과 같은 화면)을 이 문서에 그린다. 화면의 list·add 는 HOST 가 main 에 넘기고,
   *  go 면 이 카드가 그 자리에서 새 세션(그 폴더·프로필)이나 꺼진 세션을 띄운다. 옛 slcode(start-page 없음)면 사유를 보인다. slcodeCardHost 를 모르는 옛 slcode 의 html 은 전처럼 안쪽 iframe 에 */
  function renderStart(wrap) {
    host('startPage', c.start).then(async (html) => {
      if (!wrap.isConnected) return;
      if (!html.includes('slcodeCardHost')) { startInFrame(wrap, html); return; }
      const parsed = enterFlat(wrap, html);
      if (c.settings) { document.documentElement.dataset.settings = c.settings.page; if (c.settings.profile) document.documentElement.dataset.profile = c.settings.profile; } // start.js 가 설정 화면만 그린다
      wrap.style.overflow = 'auto'; // 화면 문서의 body 는 스크롤하지 않는다
      for (const st of parsed.querySelectorAll('style')) addCss(st.textContent);
      const root = document.createElement('div');
      root.id = 'start';
      wrap.appendChild(root);
      globalThis.slcodeCardHost = flatHost;
      for (const sc of parsed.querySelectorAll('script')) await import(blobUrl(sc.textContent)); // 인라인 스크립트는 CSP 로 막히므로 blob 으로, 문서 순서대로
    }).catch((e) => {
      if (!wrap.isConnected) return;
      const p = document.createElement('div');
      p.style.cssText = 'margin:auto;font:13px system-ui;opacity:.8;max-width:80%;text-align:center;white-space:pre-wrap';
      p.textContent = `시작 화면을 열지 못했습니다: ${e?.message ?? e}`;
      wrap.appendChild(p);
    });
  }
  function startInFrame(wrap, html) {
    const f = document.createElement('iframe');
    f.title = 'slcode';
    f.sandbox = 'allow-scripts';
    f.style.cssText = 'flex:1;border:0;width:100%;height:100%;color-scheme:light dark;background:light-dark(#f7f7f8,#18181b)';
    c.frame = f;
    f.srcdoc = html;
    wrap.appendChild(f);
  }
  /** 시작 화면에서 골랐다 — {new} 면 그 폴더의 새 세션(시작 화면에서 연 표시 — 첫 메시지 전엔 돌아갈 수 있다), {resume} 이면 그 세션.
   *  시작 화면을 이 문서에 그렸으면 state 를 먼저 저장하고 문서를 다시 읽어 새 문서에서 세션을 띄운다 */
  async function begin(what) {
    if (!c.start || c.settings) return;
    const cwd = c.start;
    c.start = null;
    if (typeof what.resume === 'string') {
      if (flat.on) { await ctx.setState({ key: c.key, id: what.resume }); location.reload(); return; }
      c.id = what.resume; known();
    } else {
      c.spawn = { cwd, fromStart: true };
      const saved = ctx.setState({ key: c.key, id: null, spawn: c.spawn }); // 다시 로드되어도 시작 화면으로 돌아가지 않게
      if (flat.on) { await saved; location.reload(); return; }
    }
    applyTitle(); render(); void ensure();
  }
  /** 대화 화면의 '시작 화면으로' — 이 빈 세션을 지우고(slcode 가 시작 화면에서 연 첫 메시지 전 세션만 받아들인다) 이 카드에 그 폴더의 시작 화면을 다시 그린다.
   *  세션이 닫히며 끊긴 연결이 다시 붙지 않게 start 를 먼저 세운다 */
  async function backToStart(d) {
    if (!c.id || d.session !== c.id || typeof d.cwd !== 'string') throw new Error('이 카드의 세션이 아닙니다');
    const id = c.id;
    c.start = d.cwd;
    try { await host('discard', id); }
    catch (e) { c.start = null; throw e; }
    c.id = null; c.savedId = null; c.spawn = null; c.web = null; c.url = null; c.title = null; c.state = null;
    detach();
    const saved = ctx.setState({ key: c.key, id: null, start: c.start });
    if (flat.on) { await saved; location.reload(); return {}; }
    applyTitle(); applyIcon(null); render(); dot();
    return {};
  }

  // ---- 기동·연결 (attach-or-start). 선구독 → open(start+connect) → 이미 돌고 있었으면 hello 가 없으니 server.info 로 id
  async function ensure() {
    if (c.start) return;
    if (c.conn || c.starting) return c.starting;
    c.starting = (async () => {
      let dropped = false; // 이 시도에서 연 연결이 끊겼다
      let alive = false; // 이 시도에서 서비스가 응답하는 것을 봤다
      try {
        if (!c.unsub) c.unsub = ctx.services.onMessage(SVC, onMessage, { owner });
        c.error = null;
        // 처음이면 main 이 바이너리를 받는다 (진행률은 없다) — 오래 걸릴 때만 알린다. 다시 붙는 중(iframe 이 떠 있다)엔 문구로 덮지 않는다
        const slow = setTimeout(() => { c.note = 'slcode 를 준비하는 중… (처음이면 받는 데 시간이 걸립니다)'; if (!c.shown) render(); }, 1500);
        let command;
        try { command = await host('command', { id: c.id, spawn: c.spawn, takeover: c.takeover }); } finally { clearTimeout(slow); }
        c.note = null;
        c.hello = false; c.fatal = null;
        // 곧바로 끝난 프로세스(실행 파일 없음 등)는 붙기 전에 사라져 open 이 거절한다 — superlite 의 문구("실행 중이 아니다")보다 실제 사유를
        const conn = await ctx.services.open(SVC, { owner, command }).catch(async (e) => { if (e?.code === BACKEND_DISCONNECTED) throw e; throw new Error(await exitReason(String(e?.message ?? e))); });
        c.conn = conn; c.lost = false;
        conn.onClose((reason, code) => {
          c.conn = null; c.attached = false; c.mailQueued = false; c.url = null; c.lost = true; dropped = true; dot();
          portStatus(false); // 카드 모드 화면은 그대로 두고 끊겼다고만 — 다시 붙으면 같은 포트로 이어진다
          // 기다리던 응답(server.info·session.attach)은 이 연결로 오지 않는다 — 풀지 않으면 ensure 가 끝나지 않아 다시 붙지 못했다
          for (const p of c.pending.values()) p.reject(new Error('연결이 끊겼습니다'));
          c.pending.clear();
          // 서비스가 응답하기 전에 끝났다 — 다시 띄워도 같은 오류로 끝나 카드가 "띄우는 중" 에 머물렀다. {fatal} 이 있으면 바로, 없으면 한 번 더 띄워 보고 사유를 보인다.
          // 한 번은 봐주는 것은 끝나 가던 서비스에 붙은 경우가 있어서다. reason 이 null 이면 이 카드가 스스로 끊은 것이고, BACKEND_DISCONNECTED 면 서비스는 살아 있다
          if (reason !== null && code !== BACKEND_DISCONNECTED && !alive && !c.hello && (c.fatal || ++c.early > 1)) void exitReason('slcode 프로세스가 세션을 시작하기 전에 끝났습니다').then((why) => { c.web = null; c.url = null; startFailed(why); });
          else setTimeout(resume, 1000);
        });
        if (!c.hello) { // 떠 있던 서비스에 붙었다 — hello 는 지나갔다. 세션 id 는 server.info 로
          const info = await request('server.info', {});
          c.id = info.session; known();
          handedOver(); // 다른 브라우저가 먼저 새 카드의 서비스를 띄웠다 — 소유권은 이미 넘어왔다
        }
        alive = true; c.early = 0;
        // 카드 모드 화면 파일 — 이 serve 가 고정한 것. 옛 serve(web.files 없음)는 /svc 주소로
        const web = await request('web.files', {}).catch((e) => { if (dropped) throw e; return null; });
        if (web) c.web = web; else { c.web = null; c.url = await conn.webUrl(); }
        applyTitle(); if (c.shown !== shownKey()) render(); // 같은 화면이면 iframe 을 다시 만들지 않는다 (다시 로드된다)
        portStatus(true);
        countLive();
        if (!c.attached) await attach(); // 연결마다 한 번 — 이벤트 구독은 새 연결에 걸어야 한다
      } catch (e) {
        if (dropped) return; // 붙는 도중 연결이 끊겼다 — onClose 의 resume 이 다시 붙는다
        // 연결을 열기 전에 백엔드가 끊겼다 — 끊긴 동안 보낸 요청은 superlite 가 큐에 두었다 다시 붙으면 보내므로, 다음 시도는 백엔드가 돌아올 때 이어진다
        if (e?.code === BACKEND_DISCONNECTED) { c.lost = true; setTimeout(resume, 1000); return; }
        startFailed(c.fatal ?? String(e?.message ?? e));
      } finally { c.starting = null; }
    })();
    return c.starting;
  }
  /** 기동 실패 — 사유와 [다시 시도] 를 보인다. 다시 붙지 않는다(state exited). 핸드오프의 숨긴 새 카드면 사유를 옛 카드에 넘기고 교체를 취소한다 */
  function startFailed(reason) {
    if (c.from) { void ctx.post({ type: 'handoffFailed', key: c.from, reason }); c.from = null; void ctx.cancelReplace(); return; }
    c.state = 'exited'; c.note = null; c.error = reason; dot(); render();
    if (c.spawn) void host('failed', c.key, c.error).catch(() => {});
    void ctx.notify(`slcode: ${c.error}`, { color: 'red' });
  }
  /** 서비스가 응답 전에 끝난 사유 — slcode 가 낸 {fatal}. 없으면(실행조차 못 했거나 옛 slcode) 같은 slcode 를 --version 으로 돌려 본 stderr */
  async function exitReason(otherwise) {
    if (c.fatal) return c.fatal;
    const r = await host('checkUpdate', {}).catch(() => null);
    return r?.status === 'failed' ? r.reason : otherwise;
  }
  /** 끊긴 카드 다시 붙기 — 이 화면이 떠 있는 동안(배경 세션이어도 카드 세션의 연결로 붙는다) */
  function resume() { if (c.lost && !c.conn && c.state !== 'exited' && !c.closing) void reattach(); }
  /** 스스로 붙기(화면이 뜰 때·끊긴 뒤) — 일부러 닫은 세션은 다시 띄우지 않는다 (ticket slcode-flow-superlite-robustness, 사용자 2026-12-01). 서비스 명령이
   *  resume 이라 꺼진 세션을 새로 띄우는데, land 한 팀원의 카드가 창 새로고침·새 창·연결 복구 때마다 그 팀원을 되살렸다. session.closed 를 들었을 때와 같게
   *  닫힌 카드로 두고 닫기 요청을 건다. 일부러 끝났는지는 마지막 종료 사유로(ENDED), 닫힌 뒤에 누가 열라고 한 세션은 main 이 가려 준다(lastExit). 물을 수 없으면 지금까지처럼 띄운다 */
  async function reattach() {
    const gone = c.id && !c.spawn && !c.takeover ? await host('lastExit', c.id).catch(() => null) : null;
    if (!ENDED.has(gone?.exit)) return void ensure();
    c.state = 'exited'; c.title = gone.title ?? c.title; applyTitle(); dot();
    if (!flat.on && !c.frame) render(); // 대화 화면이 떠 있으면(끊긴 뒤) 그대로 둔다 — session.closed 를 들었을 때와 같다
    if (ctx.tabId) void ctx.verbs.run('card.close', [ctx.tabId]).catch(() => {});
  }
  async function attach() {
    if (!c.id || c.attached) return;
    c.attached = true;
    try {
      const r = await request('session.attach', { id: c.id, since: FAR });
      c.state = r.info.state; c.title = r.info.title; c.mailQueued = hasMail(r.queue);
      applyTitle(); applyIcon(r.info); dot();
      // 알림 기록은 창마다 메모리에 있다 — 나중에 연 창·새로 고친 창은 요청이 뜬 순간을 놓쳤으므로 붙을 때 기다리는 요청을 다시 알린다 (ticket slcode-attach-pending-approval-dot)
      for (const q of r.pending) ask(q);
      if (c.seen) { c.seen = false; seenNow(); void ctx.setState({ key: c.key, id: c.id }); }
    } catch { /* 닫히는 중 — onClose 가 처리 */ }
  }
  function detach() {
    c.unsub?.(); c.unsub = null;
    c.conn?.close().catch(() => {}); c.conn = null; c.attached = false;
    for (const p of c.pending.values()) p.reject(new Error('detached'));
    c.pending.clear();
  }

  // ---- 카드 모드 화면의 포트 (ticket slcode-card-svc-token-dead) — 화면 ↔ 이 카드 ↔ 서비스 stdio. 화면이 (다시) 로드될 때마다 새 포트를 만들고 화면 쪽 끝을 돌려준다.
  // 화면 요청의 id 는 이 화면의 표를 붙여 stdio 로 보내고, 응답은 원래 id 로 돌려준다
  function openPort() {
    c.port?.close();
    const ch = new MessageChannel();
    c.port = ch.port1; c.fwd = new Map(); c.portSeq++;
    const gen = c.portSeq;
    ch.port1.onmessage = (e) => {
      const m = e.data;
      if (m?.ui && typeof m.ui.key === 'string') { uiSet(m.ui.key, m.ui.value); return; }
      if (!m || m.id === undefined || typeof m.method !== 'string') return;
      if (!c.conn) { ch.port1.postMessage({ id: m.id, error: { code: 'closed', message: 'not connected' } }); return; }
      const id = `${WIN}.p${gen}.${m.id}`;
      c.fwd.set(id, m.id);
      ctx.services.send(SVC, { id, method: m.method, params: m.params }, { owner }).catch((err) => { c.fwd.delete(id); ch.port1.postMessage({ id: m.id, error: { code: 'closed', message: String(err?.message ?? err) } }); });
    };
    return ch.port2;
  }
  /** 옛 serve 의 안쪽 iframe 이 포트를 청했다 */
  async function portToFrame(f) {
    const ui = (await ctx.storage.get('ui').catch(() => null)) ?? {};
    if (c.frame !== f) return; // 그 사이 다시 그렸다
    const port = openPort();
    f.contentWindow.postMessage({ type: 'slcode.port', files: c.web.files, ui }, '*', [port]);
    if (c.conn && c.web) c.port.postMessage({ status: { connected: true } });
  }
  /** 화면 상태 한 칸 — storage 'ui' 를 다시 읽어 고친다 (같은 머신의 다른 카드가 다른 칸을 바꿨을 수 있다). 한 칸씩 차례로 — 사이드챗은 두 칸을 잇달아 바꿔,
   *  함께 읽고 쓰면 앞 칸이 사라졌다 (ticket card-side-pane) */
  let uiSaving = Promise.resolve();
  function uiSet(k, v) {
    uiSaving = uiSaving.then(async () => {
      const ui = (await ctx.storage.get('ui').catch(() => null)) ?? {};
      ui[k] = String(v);
      await ctx.storage.set('ui', ui).catch(() => {});
    });
  }
  function portStatus(connected) {
    if (!c.port) return;
    if (!connected) { for (const id of c.fwd.values()) c.port.postMessage({ id, error: { code: 'closed', message: 'connection closed' } }); c.fwd.clear(); }
    c.port.postMessage({ status: { connected } });
  }
  /** 옛 serve 의 iframe 화면이 다시 붙은 serve 가 자기를 낸 serve 와 다르다고 알렸다 — 연결마다 받아 둔 새 화면 파일(c.web)로 iframe 을 다시 만든다 */
  function reloadWeb() {
    if (!c.web) return;
    c.port?.close(); c.port = null;
    render();
  }

  // ---- 사이드챗 칸 (ticket card-side-pane, 사용자 2026-12-14) — 카드 화면(card.js)의 dual.js 가 이 카드 안 옆 칸에 짝 세션을 그린다. 이 카드의 서비스(SVC)는
  // 카드 세션의 소켓에만 중계하므로 짝에는 카드 단위 서비스(SIDE, `resume <짝> --stdio`)를 하나 더 띄워 붙는다. 짝 core 는 메인 칸의 serve.pair 가 띄워 메인 serve 가
  // 소유하고 SIDE 는 보기만 하는 중계다 (꺼져 있던 짝이면 resume 이 띄워 SIDE 가 소유한다 — 카드를 지우면 함께 끝난다). 칸은 하나라 다른 짝을 붙이면 SIDE 를 멈추고 다시 띄운다.
  // 카드 제목·동그라미·알림은 메인 세션만 따른다 — 짝의 프레임은 칸에 넘기기만 한다. 짝이 꺼지면 되살리지 않는다(칸은 화면이 닫는다)
  const side = { id: null, conn: null, port: null, fwd: new Map(), gen: 0, unsub: null, starting: null, hello: null, pending: new Map(), nextId: 1 };
  const sideSend = (id, method, params) => ctx.services.send(SIDE, { id, method, params }, { owner });
  function onSideMessage(m) {
    if (!m || typeof m !== 'object' || typeof m.fatal === 'string') return;
    if ('url' in m && 'sock' in m) { side.hello = m.id ?? null; return; }
    if (m.id !== undefined && side.pending.has(m.id)) { const p = side.pending.get(m.id); side.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message ?? 'error')) : p.resolve(m.result); return; }
    if (m.event) { side.port?.postMessage(m); return; }
    if (m.id !== undefined && side.fwd.has(m.id)) { const id = side.fwd.get(m.id); side.fwd.delete(m.id); side.port?.postMessage({ ...m, id }); }
  }
  function sideAsk(method, params) {
    const id = `${WIN}.s${side.nextId++}`;
    return new Promise((resolve, reject) => { side.pending.set(id, { resolve, reject }); sideSend(id, method, params).catch((e) => { side.pending.delete(id); reject(e); }); });
  }
  /** 화면이 짝 id 의 칸을 만든다 — 그 칸의 포트. 옛 칸의 포트는 닫는다 */
  function sidePort(id) {
    side.port?.close();
    const ch = new MessageChannel(), gen = ++side.gen;
    side.port = ch.port1; side.fwd = new Map();
    ch.port1.onmessage = (e) => {
      const m = e.data;
      if (!m || m.id === undefined || typeof m.method !== 'string') return;
      if (!side.conn) { ch.port1.postMessage({ id: m.id, error: { code: 'closed', message: 'not connected' } }); return; }
      const fid = `${WIN}.q${gen}.${m.id}`;
      side.fwd.set(fid, m.id);
      sideSend(fid, m.method, m.params).catch((err) => { side.fwd.delete(fid); ch.port1.postMessage({ id: m.id, error: { code: 'closed', message: String(err?.message ?? err) } }); });
    };
    const same = side.id === id && side.conn;
    side.id = id;
    if (same) ch.port1.postMessage({ status: { connected: true } }); else void sideConnect();
    return ch.port2;
  }
  function sideStatus(connected) {
    if (!side.port) return;
    if (!connected) { for (const id of side.fwd.values()) side.port.postMessage({ id, error: { code: 'closed', message: 'connection closed' } }); side.fwd.clear(); }
    side.port.postMessage({ status: { connected } });
  }
  /** side.id 에 붙는다. 떠 있던 SIDE 가 다른 짝을 중계하면(짝 칸의 /new, 다른 창에서 바꾼 짝) 멈추고 다시 띄운다 */
  function sideConnect() {
    if (side.starting) return side.starting;
    side.starting = (async () => {
      try {
        side.unsub ??= ctx.services.onMessage(SIDE, onSideMessage, { owner });
        const old = side.conn; side.conn = null;
        await old?.close().catch(() => {});
        for (let tries = 0; side.id && tries < 2; tries++) {
          const id = side.id;
          side.hello = null;
          const conn = await ctx.services.open(SIDE, { owner, command: await host('command', { id }) });
          const now = side.hello ?? (await sideAsk('server.info', {})).session;
          if (now === id && side.id === id) { sideAttached(conn, id); return; }
          await conn.close().catch(() => {});
          await ctx.services.stop(SIDE, { owner }).catch(() => {});
        }
        sideStatus(false);
      } catch (e) {
        sideStatus(false);
        if (e?.code === BACKEND_DISCONNECTED) setTimeout(() => void sideRetry(side.id), 1000);
      } finally { side.starting = null; }
    })();
    return side.starting;
  }
  function sideAttached(conn, id) {
    side.conn = conn;
    conn.onClose((reason) => {
      if (side.conn !== conn) return;
      side.conn = null; sideStatus(false);
      if (reason !== null) setTimeout(() => void sideRetry(id), 1000); // reason null — 이 카드가 닫았다
    });
    sideStatus(true);
  }
  /** 끊긴 칸 다시 붙기 — 짝이 꺼졌으면(lastExit) 되살리지 않는다 */
  async function sideRetry(id) {
    if (!id || side.id !== id || side.conn || side.starting) return;
    if (await host('lastExit', id).catch(() => null)) return;
    if (side.id === id) void sideConnect();
  }
  /** 이 화면이 내려간다 — 연결만 거둔다 (SIDE 는 다시 읽은 화면이 다시 붙는다) */
  function sideDetach() {
    side.unsub?.(); side.unsub = null;
    const conn = side.conn; side.conn = null; side.id = null;
    void conn?.close().catch(() => {});
    side.port?.close(); side.port = null;
  }
  /** 카드 세션이 닫혔다 — 짝 칸도 내린다. 짝이 SIDE 의 것이면 함께 끝난다 */
  function sideStop() {
    if (!side.id && !side.conn) return;
    sideDetach();
    void ctx.services.stop(SIDE, { owner }).catch(() => {});
  }

  // ---- serve 교체 (ticket slcode-core-serve-split 2단계, 사용자 확정 2026-10-14·2026-10-19) — 화면의 [업데이트]·[restart required] 가 부른다.
  // serve 의 stdio 를 거치지 않는 것은 그 카드를 띄운 모든 브라우저가 stdio 메시지를 받아 핸드오프가 여러 번 일어나기 때문이다
  /** [restart required] — 이 카드를 대상으로 숨긴 새 카드를 연다(superlite staged 교체, ticket slcode-card-replace-adopt). 새 카드의 serve 가 --takeover 로
   *  같은 세션의 소유권을 가져오면 새 카드가 교체를 확정해 이 카드 자리에 들어오고 이 카드는 닫힌다 — 이 카드의 serve 는 이미 소유자가 아니라 세션을 닫지 않는다.
   *  새 카드가 뜨지 못하면 새 카드가 사유를 보내고 스스로 취소한다. HANDOFF_MS 안에 확정되지 않으면 이 카드가 취소한다. 어느 쪽이든 이 카드는 그대로 (사용자 2026-12-04) */
  async function handoff() {
    if (!c.id || !ctx.tabId) throw new Error('세션이 아직 준비되지 않았습니다');
    if (c.handoff) throw new Error('새 카드를 띄우는 중입니다');
    const key = newKey();
    await ctx.views.open(VIEW, { key, id: c.id, takeover: true, from: c.key }, { as: 'card', key, title: c.title || DEFAULT_NAME, preserve: true, replace: ctx.tabId, staged: true });
    c.handoff = setTimeout(() => { void ctx.cancelStaged(); handoffFailed(`새 카드가 ${HANDOFF_MS / 1000}초 안에 뜨지 않았습니다`); }, HANDOFF_MS);
    return { ok: true };
  }
  /** 숨긴 새 카드가 뜨지 못했다 — 이 카드가 계속 세션을 보인다. 새 카드가 남긴 세션 기록(known)을 이 카드로 되돌린다 */
  function handoffFailed(reason) {
    clearTimeout(c.handoff); c.handoff = null;
    remember();
    void ctx.notify(`slcode: 새 판으로 바꾸지 못했습니다: ${reason}`, { color: 'red' });
  }
  /** 핸드오프의 새 카드에 serve 가 붙었다(소유권을 가져왔다) — 교체를 확정하고 state 의 takeover·from 은 지운다. 대상(옛 카드)이 그 사이 사라졌으면 superlite 가 이 카드를 거둔다 */
  function handedOver() {
    c.takeover = false; // 다시 띄울 때는 보통 resume — 그 사이 소유권이 다른 카드로 갔을 수 있다
    if (!c.from) return;
    c.from = null;
    void ctx.commitReplace().catch(() => {});
    c.savedId = c.id; void ctx.setState({ key: c.key, id: c.id });
  }

  // renderer 가 보낸 것 (renderer.js 머리말)
  ctx.onMessage((m) => {
    switch (m?.type) {
      case 'settings': if (m.key === c.key && c.settings) globalThis.slcodeSettingsOpen?.(m.page, m.profile); return; // 떠 있는 설정 카드를 다른 탭·프로필로
      case 'hello': void ctx.post({ type: 'tab', key: c.key }); return; // renderer 가 새로 떴다 — mount 때 보낸 tab 은 renderer 가 듣기 전이었을 수 있다
      case 'revive': // 닫힌 세션의 카드를 다시 열었다 — 다시 띄운다
        if (m.key === c.key && c.state === 'exited' && !c.conn && !c.starting && c.id) { c.state = null; c.error = null; dot(); render(); void ensure(); }
        return;
      case 'close': // 팔레트 "slcode: Close session (active card)"
        if (!c.id) { void ctx.notify('slcode: 열린 세션 카드가 없습니다'); return; }
        request('session.close', { id: c.id }).catch((e) => ctx.notify(`slcode: ${e.message}`, { color: 'red' }));
        return;
      case 'closing': if (m.id === c.id) c.closing = !!m.on; return;
      case 'closed': if (m.id === c.id) { c.state = 'exited'; c.url = null; c.web = null; dot(); sideStop(); render(); } return;
      case 'handoffFailed': if (m.key === c.key && c.handoff) handoffFailed(m.reason); return;
      case 'seen': if (m.key === c.key) { if (c.attached) seenNow(); else c.seen = true; } return; // 아직 붙기 전(숨긴 deck 을 다시 연 카드)이면 붙은 뒤에
    }
  });
  // 이 창의 탭 id 를 renderer 에 — 위의 구독 뒤에 보낸다. superlite 는 renderer 가 듣기 전에 온 것을 버리고 카드·renderer 의 메시지를 섞어 처리해서, 함께 뜬 renderer 가
  // 이것을 놓치고 hello 를 구독 전의 카드에 보내면 둘 다 빠졌다. 구독이 먼저면 이것이 닿거나 renderer 의 hello 가 닿는다 (ticket teammate-card-group-after-restart)
  void ctx.post({ type: 'tab', key: c.key });

  // 화면이 보낸 것 — serve 교체·링크 열기, 옛 iframe 화면이면 포트 청하기·다시 그리기. 링크(slcode.open)는 superlite 의 open 동사(웹 주소는 URL 탭, 파일은 에디터),
  // slcode.download 는 download 동사(로컬 파일을 Download 뷰 대기열에 — 사용자가 확인하면 이 PC 로) (ticket slcode-append-system-prompt)
  const VERB = { 'slcode.open': 'open', 'slcode.download': 'download' };
  const HOST = {
    'slcode.update': (d) => host('checkUpdate', { version: d.version, build: d.build }), 'slcode.restart': handoff,
    // 시작 화면 (renderStart) — 요청의 인자는 params 에. 메시지의 id 는 요청 번호라 인자의 id(provider.remove 의 프로바이더)와 섞이면 답이 화면에 닿지 않았다 (ticket slcode-provider-panel-slow)
    'slcode.start.list': () => host('startList', c.start),
    'slcode.start.go': ({ params: d }) => { void begin(typeof d?.resume === 'string' ? { resume: d.resume } : { new: true }); return {}; },
    // 에이전트 플러그인 관리 — slcode 의 입구는 시작 화면뿐이라 카드도 중계한다 (ticket slcode-agent-plugin-export-action)
    ...Object.fromEntries(['list', 'check', 'set', 'export', 'add', 'update'].map((m) => [`slcode.start.plugins.${m}`, ({ params }) => host('startCall', `plugins.${m}`, params)])),
    // system prompt 목록·편집 창 (ticket slcode-profile-system-prompt → slcode-prompt-library) — 가져오기는 이 카드가 연 폴더에서 돌린다
    ...Object.fromEntries(['list', 'create', 'remove', 'get', 'fetch', 'save', 'describe', 'copy', 'rename'].map((m) => [`slcode.start.prompt.${m}`, ({ params }) => host('startCall', `prompt.${m}`, params, c.start)])),
    // 편집 창 블록의 번역 단추 (ticket slcode-prompt-block-translate) — 대화의 번역 단추와 같은 translator·캐시
    'slcode.start.translate': ({ params: { text, fresh } }) => tr.translate(String(text), { fresh: !!fresh }).then((pairs) => ({ pairs })),
    // 프로필 관리 (ticket slcode-profile-manager)
    ...Object.fromEntries(['list', 'add', 'set', 'remove', 'rename', 'catalog', 'setChild'].map((m) => [`slcode.start.profile.${m}`, ({ params }) => host('startCall', `profile.${m}`, params)])),
    // 프로바이더 관리 (ticket slcode-custom-provider)
    ...Object.fromEntries(['list', 'save', 'remove', 'models', 'keySave', 'keyRemove'].map((m) => [`slcode.start.provider.${m}`, ({ params }) => host('startCall', `provider.${m}`, params)])),
    'slcode.back': backToStart,
    // 같은 가족의 세션으로 (ticket slcode-web-session-url) — renderer 가 그 세션의 카드로 옮긴다. 다른 터미널·다른 superlite 세션 탭에 있어도 찾아가고, 카드가 없으면 이 카드 옆에 연다
    'slcode.goto': (d) => { void ctx.post({ type: 'goto', id: String(d.target) }); return {}; },
    // 설정 카드 (ticket profile-editor-anywhere) — 대화 화면의 '프로필 편집'. renderer 가 창마다 하나인 설정 카드를 이 카드 옆에 열거나 그리로 간다. cwd 는 system prompt 가져오기 폴더
    'slcode.settings': (d) => { void ctx.post({ type: 'settings', page: String(d.page ?? 'profiles'), profile: typeof d.profile === 'string' ? d.profile : null, cwd: typeof d.cwd === 'string' ? d.cwd : null }); return {}; },
  };
  function dispatch(d, reply) {
    const fn = HOST[d?.type];
    if (fn) {
      const answer = (o) => reply({ re: d.id, ...o });
      (async () => fn(d))().then((result) => answer({ result }), (err) => answer({ error: String(err?.message ?? err) }));
      return;
    }
    const verb = VERB[d?.type];
    if (!verb || typeof d.target !== 'string') return;
    ctx.verbs.run(verb, [d.target]).catch((err) => ctx.notify(`slcode: ${err?.message ?? err}`, { color: 'red' }));
  }
  const onFrame = (e) => { // 옛 serve·옛 slcode 의 안쪽 iframe
    if (!c.frame || e.source !== c.frame.contentWindow) return;
    const d = e.data;
    if (d?.type === 'slcode.ready' && c.web) { void portToFrame(c.frame); return; }
    if (d?.type === 'slcode.reload') { reloadWeb(); return; }
    dispatch(d, (o) => e.source.postMessage(o, '*'));
  };
  window.addEventListener('message', onFrame);
  cleanup = () => { window.removeEventListener('message', onFrame); clearTimeout(c.handoff); c.io?.disconnect(); clearInterval(alive); detach(); sideDetach(); };

  render(); applyTitle(); dot();
  if (!c.pick && !c.start) void reattach();
}

/** 화면이 다시 로드되기 전 — 연결은 창이 닫지만 구독·관찰자도 거둔다 */
export function unmount() { cleanup(); cleanup = () => {}; }
