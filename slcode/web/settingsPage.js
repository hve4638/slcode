// 설정 화면 (ticket profile-editor-anywhere, 사용자 2026-12-12) — 프로필·플러그인·프로바이더 창을 머리줄의 탭 셋으로 묶는다. 세 곳이 같은 화면을 쓴다:
// 시작 화면의 세 단추(start.js, ‹ 로 시작 화면에), superlite 의 설정 카드(start.js 설정 모드 — 세션과 무관한 카드 하나), 웹 대화 화면의 대화상자(app.js).
// 창 모듈은 받은 것(panels)을 쓴다 — 시작 화면 카드는 모듈을 이어 붙여 넣어 import 가 닿지 않는다. 탭마다 창을 처음 열 때 만들고, 탭을 바꿔도 두어 고치던 자리가 남는다.
// system prompt 편집 창은 프로필 탭 안의 한 단계 — ‹ 로 프로필 탭에 돌아간다.

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'on') for (const [ev, f] of Object.entries(v)) n.addEventListener(ev, f); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  n.append(...kids.flat().filter((k) => k != null && k !== false));
  return n;
};
// 버튼 아이콘 — settings.js 의 glyph 와 같은 것(Lucide, ISC, 고지는 app.js 의 ICONS 위). 시작 화면 카드에서는 따로 실려 거기서 가져오지 못한다
const svg = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'gi'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = d; return s; };
const back = () => svg('<path d="m15 18-6-6 6-6"/>'), cross = () => svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

export const SETTINGS_PAGES = [['profiles', '프로필'], ['plugins', '플러그인'], ['providers', '프로바이더']];

const STYLE = `
.stg,.stg *{box-sizing:border-box}
.stg{display:flex;flex-direction:column;height:100%;max-width:1040px;margin:0 auto;padding:16px 32px;font:14px/1.5 var(--acf-sans);color:var(--acf-fg)}
.stg .shead{flex:none;display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--acf-line)}
.stg .shead .grow{flex:1}
.stg .shead .pstat{font-size:12px;color:var(--acf-muted)}
.stg .shead .pstat.ok{color:var(--acf-ok)}
.stg .shead .pstat.err{color:var(--acf-err)}
.stg .sback{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 6px;border:0;border-radius:2px;background:none;color:var(--acf-muted);font-size:18px;cursor:pointer}
.stg .sback:hover{background:var(--acf-soft);color:var(--acf-fg)}
.stg .stitle{margin:0;font-size:15px;font-weight:600}
.stg .sname{color:var(--acf-muted);font-size:13px}
.stg .stabs{display:flex;gap:2px}
.stg .stab{border:0;background:none;color:var(--acf-muted);font:inherit;font-size:13px;cursor:pointer}
.stg .stab:hover{color:var(--acf-fg)}
.stg .stab[aria-selected="true"]{color:var(--acf-fg)}
.stg .stab:focus-visible{outline:2px solid var(--acf-accent);outline-offset:-2px}
/* 밑줄 탭 — 안쪽 창의 회색 알약 탭(세션 구성 창의 일반·도구…)과 갈리게 (사용자 2026-12-12, 시안 셋 가운데 A1) */
.stg .stab{height:36px;padding:0 12px;margin-bottom:-1px;border-bottom:2px solid transparent}
.stg .stab[aria-selected="true"]{border-bottom-color:var(--acf-accent);font-weight:600}
.stg .sbody{flex:1;min-height:0;overflow:auto;padding-top:12px}
/* 머리줄은 그대로 두고 아래 칸만 스크롤한다 (사용자 2026-12-12 "전체 범위로 상하 스크롤"). 프로필 창의 세션 구성 칸은 창 높이(100vh - 150px)로 잡혀 있어 이 칸을 채우게 바꾼다 —
   프로필 창은 바깥이 스크롤하지 않고 왼쪽 목록과 오른쪽 세션 구성 칸(안쪽 목록·글)이 각자 스크롤한다 */
.stg .sbody>.prpage{height:100%;min-height:0;grid-template-rows:minmax(0,1fr);grid-auto-rows:0} /* 셋째 자식(이름 바꾸기·지우기 창 자리)이 둘째 줄로 가 높이를 나눠 가졌다 */
.stg .prpage>.prpanel:first-child{min-height:0;overflow:auto} /* 왼쪽 목록과 오른쪽 칸은 따로 스크롤한다 (사용자 2026-12-12) */
.stg .prpage>.pright{min-height:0}
.stg .prpage .acf.pvhost{flex:1;min-height:0;display:flex;flex-direction:column}
.stg .prpage .pvd.pvin{flex:1;min-height:0;height:auto}
.stg .sbody.fill{overflow:hidden;display:flex;flex-direction:column}
.stg .sbody.fill>*{flex:1;min-height:0}
.stg .apply{background:var(--acf-bg)}
@container (max-width:640px){.stg{padding:12px 16px}}
/* 웹 대화 화면의 설정 창 (app.js) — .acf 밖(body)에 둔다: 창 모듈은 시작 화면처럼 .acf 밖의 꼴로 그린다 */
dialog.stgdlg{width:min(1100px,calc(100vw - 24px));height:min(860px,calc(100vh - 24px));max-width:none;max-height:none;padding:0;border:1px solid var(--acf-line);border-radius:8px;background:var(--acf-bg);color:var(--acf-fg);box-shadow:0 8px 32px var(--acf-shadow)}
dialog.stgdlg::backdrop{background:rgb(0 0 0 / .35)}
`;

/** call(method, params) → Promise. panels: {profilesPanel, pluginsPanel, providersPanel, promptPanel, previewDialog, h}. translator: system prompt 편집 창의 블록 번역(없으면 단추가 없다).
 *  back: 머리줄 맨 앞 ‹ 의 동작(없으면 단추가 없다). title: 탭 앞의 제목(없으면 없다). page: 처음 탭. close: 머리줄 끝 닫기 단추의 동작(웹 대화 화면의 창 — 없으면 단추가 없다)
 *  → {el, open(page, profile?) — 그 탭으로(프로필 탭이면 그 프로필을 골라), page — 지금 탭} */
export function settingsPage(call, { panels, translator = null, back: onBack = null, title = null, page = 'profiles', close = null } = {}) {
  const head = el('div', { class: 'shead' }), body = el('div', { class: 'sbody' });
  const root = el('div', { class: 'stg' }, el('style', {}, STYLE), head, body);
  const made = {}; // 탭 → 창
  let prompt = null; // 열려 있는 system prompt 편집 창
  let cur = SETTINGS_PAGES.some(([k]) => k === page) ? page : 'profiles';

  function make(k) {
    if (made[k]) return made[k];
    const p = k === 'profiles' ? panels.profilesPanel(call, { openPrompt: (name) => openPrompt(name), previewDialog: panels.previewDialog, h: panels.h })
      : k === 'plugins' ? panels.pluginsPanel(call) : panels.providersPanel(call);
    made[k] = p;
    void p.load();
    return p;
  }
  function openPrompt(name) {
    prompt = panels.promptPanel(call, { name, translator });
    draw();
    void prompt.load();
  }
  const closeBtn = () => (close ? el('button', { class: 'sback', title: '닫기', 'aria-label': '닫기', on: { click: close } }, cross()) : null);
  function draw() {
    if (prompt) {
      head.replaceChildren(el('button', { class: 'sback', title: '프로필', on: { click: () => prompt.leave(() => { prompt = null; draw(); void made.profiles?.show(null); }) } }, back()),
        el('h1', { class: 'stitle' }, 'system prompt'), el('span', { class: 'sname' }, prompt.name), ...(close ? [el('span', { class: 'grow' }), closeBtn()] : []));
      body.className = 'sbody';
      body.replaceChildren(prompt.el);
      return;
    }
    const p = make(cur);
    head.replaceChildren(...[
      onBack ? el('button', { class: 'sback', title: '시작 화면', on: { click: onBack } }, back()) : null,
      title ? el('h1', { class: 'stitle' }, title) : null,
      el('div', { class: 'stabs', role: 'tablist' }, SETTINGS_PAGES.map(([k, label]) => el('button', { class: 'stab', role: 'tab', 'aria-selected': String(k === cur), on: { click: () => open(k) } }, label))),
      el('span', { class: 'grow' }), p.status, closeBtn()].filter(Boolean));
    body.className = cur === 'plugins' ? 'sbody fill' : 'sbody';
    // 플러그인 창은 높이를 채우고 목록과 상세가 각자 스크롤한다 (ticket slcode-agent-plugin-ui-design)
    body.replaceChildren(p.el);
  }
  /** 그 탭으로 — 편집 중인 system prompt 는 묻고 닫는다. profile 이면 프로필 탭에서 그 프로필을 고른다 */
  function open(k, profile = null) {
    const go = () => { prompt = null; cur = SETTINGS_PAGES.some(([x]) => x === k) ? k : cur; draw(); if (profile && cur === 'profiles') void made.profiles.show(profile); };
    if (prompt) prompt.leave(go); else go();
  }
  draw();
  return { el: root, open, get page() { return cur; } };
}
