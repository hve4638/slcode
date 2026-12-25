// 화면 설정 — 테마·context 경고 (ticket slcode-web-settings, 사용자 확정 2026-10-16. 글꼴 고르기는 사용자가 뺐다)·새 세션 inspect (ticket slcode-inspect-default-on)·inspect 캐시 정리 (ticket slcode-inspect-storage)·tool 숨기기 (ticket slcode-tool-run-collapse).
// 값은 상태 폴더에 입구마다 한 벌: 브라우저로 연 slcode 와 superlite 안의 slcode 탭이 따로 쓴다. 어느 벌인지는 serve 가 연결의 입구로 정하므로
// 이 파일은 모른다. serve 가 읽고 쓰고(settings.get·set), 파일이 바뀌면 같은 입구의 떠 있는 화면 모두에 settings.changed.
// 브라우저 저장소(localStorage)엔 두지 않는다. 고르면 바로 저장되고 모든 화면이 settings.changed 로 바뀐다 — 저장 버튼이 없다.
// 색 묶음은 style.css 의 [data-theme] 가, 목록과 이름은 여기가 정한다.

// 색 묶음은 라이트·다크를 따로 고른다: Graphite (light)·Graphite (dark) (사용자 2026-10-16). mode 는 설정 창의 분류 —
// 'auto'(시스템 라이트·다크를 따른다)는 라이트·다크 두 분류에 다 맨 앞, 라이트·다크로 가르기 애매한 것은 'other'(기타).
// Graphite·Clay·Cobalt·Slate 는 ChatGPT·Claude·Gemini·GitHub 의 색이다 — 다른 회사 상표를 테마 이름에 쓰지 않고(AI 셋은 벤더·모델 고르기와도
// 헷갈린다), 이름만 바꿨다. Superlite 는 VS Code Modern 의 짝 (사용자 2026-10-16)
const PALETTES = [['graphite', 'Graphite'], ['clay', 'Clay'], ['cobalt', 'Cobalt'], ['superlite', 'Superlite'], ['slate', 'Slate'], ['catppuccin', 'Catppuccin'], ['solarized', 'Solarized', ['light']]]; // 셋째 값이 있으면 그 모드만 — Solarized 다크는 대비가 낮아 뺐다
export const THEMES = [
  { id: 'system', label: '시스템', mode: 'auto' },
  ...['light', 'dark'].flatMap((m) => [{ id: m, label: `기본 (${m})`, mode: m }, ...PALETTES.filter(([, , only]) => !only || only.includes(m)).map(([id, name]) => ({ id: `${id}-${m}`, label: `${name} (${m})`, mode: m }))]),
];
const CATS = [['light', '라이트'], ['dark', '다크'], ['other', '기타']];
/** serve 의 DEFAULT_SETTINGS 와 같다 — 옛 serve(settings.get 이 없다)에 붙었을 때 이것으로 그린다 */
export const DEFAULTS = { theme: 'system', context: { warn: true, yellow: 30, red: 50, show: 'used' }, inspect: false, team: true, hideTools: false };

// 버튼 아이콘 — 닫기·뒤로·더하기·빼기·줄 표시를 글자(✕ ‹ › × +)로 쓰지 않는다. 글자는 글꼴마다 앉는 높이가 달라 Windows 에서 버튼·한글과 어긋났다 (ticket slcode-glyph-icons-to-svg, 사용자 2026-11-26).
// Lucide(ISC) x·check·plus·minus·chevron-left·chevron-right·square·rotate-ccw, 고지는 app.js 의 ICONS 위. 대화 화면의 모듈이 여기서 가져간다. 시작 화면 모듈(start·profiles·prompt)은 따로 실려 제 안에 둔다
const GLYPHS = {
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  back: '<path d="m15 18-6-6 6-6"/>', // chevron-left
  next: '<path d="m9 18 6-6-6-6"/>', // chevron-right
  square: '<rect width="18" height="18" x="3" y="3" rx="2"/>',
  undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>', // rotate-ccw
  term: '<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>', // lucide terminal — 터미널 창의 줄인 알약 (term.js)
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>', // lucide external-link — 터미널 창의 주소 메뉴
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.1"/>',
  warning: '<path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3Z"/><path d="M12 9v4M12 17v.1"/>',
  gauge: '<path d="M3.9 18a10 10 0 1 1 16.2 0M12 12l5-5M7 18h10"/><circle cx="12" cy="12" r="1.5"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>', // lucide rotate-cw — 로그인 상태 다시 확인 (app.js loginRow)
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>', // lucide copy
};
/** 글자 크기(1em)를 따르는 선 아이콘 — style.css svg.gi */
/** 요소 생성기 — 대화 화면(app.js)과 시작 화면의 프로필 창(profiles.js 가 세션 구성 창 preview.js 를 같이 쓴다)이 같은 것을 쓴다. on* 는 속성으로, null·undefined 는 빼고 '' 는 빈 속성 */
export const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el[k] = v; else if (v !== null && v !== undefined) el.setAttribute(k, v); }
  for (const c of children.flat()) if (c !== null && c !== undefined) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
export const glyph = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'gi'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = GLYPHS[name]; return s; };

/** 바깥(배경)을 누르면 닫는다 — 누른 곳과 뗀 곳이 둘 다 배경일 때만. click 은 둘의 공통 조상에서 나므로, 창 안에서 끌다가 밖에서 떼도 target 이 dialog 라 닫혔다 (사용자 2026-10-20) */
export function closeOnBackdrop(dlg) {
  // 배경은 dialog 사각형 밖 — target 만 보면 dialog 자신의 안쪽 여백·칸 사이를 누른 것도 dialog 라 닫혔다 (확인 창·내보내기 모달, 사용자 2026-11-27)
  const out = (e) => { if (e.target !== dlg) return false; const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  let down = false, up = false;
  dlg.addEventListener('pointerdown', (e) => { down = out(e); });
  dlg.addEventListener('pointerup', (e) => { up = out(e); });
  dlg.addEventListener('click', (e) => { if (down && up && out(e)) dlg.close(); });
}

const known = (id) => (THEMES.some((x) => x.id === id) ? id : 'system');

/** 문서에 입힌다 — <html data-theme>. 모르는 id(손으로 고친 파일·새 버전이 쓴 값)는 system */
export function applySettings(s) { document.documentElement.dataset.theme = known(s.theme); }

/** ctx % 의 색 단계 — 화면에 보이는 정수로 잰다 (19.6% 는 20% 로 보이므로 20 의 색). 경고를 껐으면 '' */
export function ctxLevel(pct, c) {
  if (!c.warn) return '';
  const p = Math.round(pct);
  return p < c.yellow ? 'ok' : p < c.red ? 'warn' : 'err';
}

const size = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(n >= 100 * 1048576 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
/** 캐시 정리 줄 — what, 이름, 버튼, 미리보기(InspectUsage) → [지울 것이 있는가, 이름 아래 양, 확인 창 물음 (세션 종료처럼 한 줄 — 사용자 2026-10-20)] */
const CLEANS = [
  ['old', '오래된 캐시', '삭제', (u) => [u.old.sessions > 0, `세션 ${u.old.sessions}개 · ${size(u.old.bytes)}`, `오래된 캐시 ${size(u.old.bytes)} 를 삭제할까요?`]],
  ['compact', 'raw 압축', '압축', (u) => [u.compact.calls > 0, `raw 호출 ${u.compact.calls}개 · ${size(u.compact.bytes)}`, `raw ${size(u.compact.bytes)} 를 압축할까요?`]],
  ['all', '모든 캐시', '삭제', (u) => [u.all.sessions > 0, `세션 ${u.all.sessions}개 · ${size(u.all.bytes)}`, `캐시 ${size(u.all.bytes)} 를 모두 삭제할까요?`]],
];

/** 설정 창 — <dialog>. set(patch) 는 settings.set 을 부르고, 바뀐 값은 settings.changed 로 와서 update 가 다시 그린다.
 *  end 는 세션 종료 (확인 창에서 '종료'를 눌렀을 때), rpc 는 serve 요청 (inspect 캐시). h 는 app.js 의 요소 도우미.
 *  translator 는 superlite 카드만 준다 (views/session.js) — 있으면 superlite 하위 창을 둔다. restart 는 업데이트 단추의 다시 띄우기(serve 교체)와 같은 길 */
export function settingsDialog(h, set, end, rpc, translator, restart) {
  const close = h('button', { class: 'ghost x', title: '닫기', 'aria-label': '닫기', onclick: () => dlg.close() }, glyph('x'));
  const err = h('div', { class: 'meta err', hidden: '' });
  /** 설정 한 줄 — [이름 ··· 버튼] (사용자 2026-10-20) */
  const row = (name, control) => h('div', { class: 'row' }, name, control);
  const save = (patch) => set(patch).then(() => { err.hidden = true; }, (e) => { err.textContent = `저장하지 못했습니다: ${e.message}`; err.hidden = false; });

  // 테마 — 위의 분류(라이트·다크·기타)를 누르면 그 분류의 테마만. 테마가 없는 분류는 보이지 않는다.
  // 견본마다 자기 data-theme 로 그 테마 색을 그린다. 시스템은 라이트·다크 반씩
  const swatch = (id) => h('span', { class: 'sw', 'data-theme': id }, h('span', { class: 'bar' }), h('span', { class: 'ln' }), h('span', { class: 'ln short' }), h('span', { class: 'dot' }));
  const card = (t) => h('button', { class: 'theme', 'data-id': t.id, onclick: () => save({ theme: t.id }) },
    t.mode === 'auto' ? h('span', { class: 'split' }, swatch('light'), swatch('dark')) : swatch(t.id), h('span', { class: 'name' }, t.label));
  const themes = h('div', { class: 'themes' });
  const catBtns = CATS.filter(([c]) => THEMES.some((t) => t.mode === c)).map(([c, label]) => h('button', { class: 'cat', 'data-cat': c, onclick: () => showCat(c) }, label));
  const cats = h('div', { class: 'cats' }, ...catBtns);
  let cur = DEFAULTS.theme;
  const mark = () => { for (const b of themes.children) b.setAttribute('aria-checked', String(b.dataset.id === cur)); };
  function showCat(c) {
    for (const b of catBtns) b.setAttribute('aria-pressed', String(b.dataset.cat === c));
    themes.replaceChildren(...THEMES.filter((t) => t.mode === c || (t.mode === 'auto' && c !== 'other')).map(card));
    mark();
  }
  /** 창을 열 때의 분류 — 지금 테마가 든 곳. 시스템을 따르는 테마면 지금 시스템 쪽 */
  const catOf = (id) => { const m = THEMES.find((t) => t.id === id).mode; return m !== 'auto' ? m : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; };

  // context 경고 — 켜기·끄기 + 손잡이 두 개 (첫째 ≤ 둘째). 꺼도 경계 값은 남는다. 손잡이는 놓을 때 저장하고, 끌고 있는 동안엔 이 창만 따라간다.
  // 경계 % 는 손잡이에 올리거나 잡거나 키보드로 고를 때만 그 위에 (사용자 2026-10-16 — 설명·범례 줄은 두지 않는다)
  const warn = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ context: { warn: warn.checked } }) });
  const lo = h('input', { type: 'range', class: 'lo', min: 0, max: 100, step: 1, 'aria-label': '노랑 시작' });
  const hi = h('input', { type: 'range', class: 'hi', min: 0, max: 100, step: 1, 'aria-label': '빨강 시작' });
  const tipLo = h('span', { class: 'tip lo' }), tipHi = h('span', { class: 'tip hi' });
  const range = h('div', { class: 'dual' }, lo, hi, tipLo, tipHi);
  function paintRange() {
    const y = +lo.value, r = +hi.value;
    range.style.setProperty('--y', `${y}%`); range.style.setProperty('--r', `${r}%`);
    tipLo.textContent = `${y}%`; tipHi.textContent = `${r}%`;
    // 두 손잡이가 겹치면 움직일 수 있는 쪽을 위로 — 오른쪽 끝이면 노랑(왼쪽으로), 아니면 빨강(오른쪽으로)
    lo.style.zIndex = y === r && y > 50 ? 2 : 1;
  }
  lo.oninput = () => { if (+lo.value > +hi.value) lo.value = hi.value; paintRange(); };
  hi.oninput = () => { if (+hi.value < +lo.value) hi.value = lo.value; paintRange(); };
  lo.onchange = hi.onchange = () => save({ context: { yellow: +lo.value, red: +hi.value } });
  const ctxBody = h('div', { class: 'ctxbody' }, range);

  // 새 세션 inspect (사용자 2026-10-19) — 이 입구에서 여는 새 세션(Claude·Codex)의 시작값. 떠 있는 세션은 헤더의 inspect 스위치로 켜고 끈다 (이 값이 켜져 있을 때만 보인다, ticket slcode-sidebar-revamp).
  // 내부 플래그가 듣지 않는 SDK 로 기록돼 있으면(serve.info inspectBlocked) 끄고 사유를 보인다
  const insp = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ inspect: insp.checked }) });
  const inspNote = h('p', { class: 'note' }, '새로 여는 세션이 API 요청·응답을 세션 폴더에 기록합니다. 켜 두면 세션 화면 위쪽의 inspect 스위치로 세션마다 켜고 끕니다.');
  let inspBlocked = null;

  // 새 세션 팀원 (ticket slcode-team-agent, 사용자 2026-11-07) — 이 입구에서 여는 새 세션의 모델이 slcode team new 로 팀원을 띄울 수 있는지. 기본 켜짐, 떠 있는 세션은 바뀌지 않는다
  const team = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ team: team.checked }) });
  const teamNote = h('p', { class: 'note' }, '새로 여는 세션의 에이전트가 팀원 세션을 띄워 일을 나눌 수 있습니다. 지금 세션은 바뀌지 않습니다.');

  // tool 숨기기 (ticket slcode-tool-run-collapse, 사용자 2026-12-04) — 대화에서 도구·생각 줄만 이어진 구간(도구 2개 이상)을 'Tools (N)' 한 줄로 접는다. 기본 끔, 바꾸면 열린 대화가 바로 다시 묶인다
  const hideTools = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ hideTools: hideTools.checked }) });
  const hideNote = h('p', { class: 'note' }, '대화에서 도구와 생각만 이어진 구간을 Tools (N) 한 줄로 접습니다. 누르면 펼쳐집니다.');

  // inspect 캐시 정리 (사용자 확정 2026-10-20) — 전체 용량, 줄마다 이름 아래 지울 양을 늘 보이고 누르면 확인 창을 한 번 더. inspect 창을 열 때마다 serve 에 묻는다 (inspect.usage).
  // 대상은 상태 폴더의 모든 세션이고, 떠 있는 세션(이 창의 세션·다른 창·카드)은 뺀다
  const total = h('span', { class: 'total' });
  const liveNote = h('p', { class: 'note', hidden: '' });
  const cleanRows = CLEANS.map(([what, label, act]) => {
    const amt = h('span', { class: 'amt' });
    const btn = h('button', { onclick: () => askClean(what) }, act);
    return { what, btn, amt, el: row(h('div', { class: 'name' }, h('h3', {}, label), amt), btn) };
  });
  let usage = null, cleaning = false;
  function paintUsage(err) {
    total.textContent = err ? `용량을 읽지 못했습니다: ${err}` : usage ? `${size(usage.bytes)} · 세션 ${usage.sessions}개` : '계산 중…';
    for (const r of cleanRows) {
      const [any, text] = usage ? CLEANS.find(([w]) => w === r.what)[3](usage) : [false, ''];
      r.amt.textContent = cleaning ? '지우는 중…' : text;
      r.btn.disabled = !any || cleaning;
    }
    liveNote.hidden = !usage?.live;
    liveNote.textContent = usage?.live ? `실행 중인 세션 ${usage.live}개는 정리되지 않습니다.` : '';
  }
  const loadUsage = () => { usage = null; paintUsage(); rpc('inspect.usage').then((u) => { usage = u; paintUsage(); }, (e) => paintUsage(e.message)); };
  let cleanWhat = null;
  const cleanMsg = h('p', {});
  const cleanGo = h('button', { class: 'danger solid', onclick: () => { confirmClean.close(); clean(cleanWhat); } });
  const confirmClean = h('dialog', { class: 'confirm' }, cleanMsg, h('div', { class: 'btns' },
    h('button', { onclick: () => confirmClean.close() }, '취소'), cleanGo));
  closeOnBackdrop(confirmClean);
  /** 확인 창의 양은 누를 때 다시 묻는다 — 창을 연 뒤에 다른 세션이 기록하거나 꺼졌을 수 있다 */
  function askClean(what) {
    if (!usage) return;
    cleanWhat = what;
    rpc('inspect.usage').then((u) => {
      usage = u; paintUsage();
      const [, , act, of] = CLEANS.find(([w]) => w === what);
      const [any, , msg] = of(u);
      if (!any) return;
      cleanMsg.textContent = msg; cleanGo.textContent = act;
      confirmClean.showModal();
    }, (e) => paintUsage(e.message));
  }
  function clean(what) {
    cleaning = true; paintUsage();
    rpc('inspect.clean', { what }).then((u) => { usage = u; err.hidden = true; }, (e) => { err.textContent = `지우지 못했습니다: ${e.message}`; err.hidden = false; })
      .finally(() => { cleaning = false; paintUsage(); });
  }

  // superlite 하위 창 (ticket slcode-thinking-translate, 사용자 2026-11-21) — superlite 카드에서만. 번역 지침(모델에 주는 지시 전체, 처음엔 기본 지침)을 고치고
  // 기본값으로 되돌리며, 번역 캐시를 모두 비운다. 값은 superlite 플러그인 저장소에 있다 — slcode 설정 파일이 아니다. 지침은 치는 동안 0.4초 쉬면 저장한다
  let guideTimer = null, edits = 0; // edits — 읽어 오는 사이에 고쳤으면 읽은 값으로 덮지 않는다
  const guide = h('textarea', { class: 'guide', rows: 7, spellcheck: 'false', 'aria-label': '번역 지침', oninput: () => { edits++; clearTimeout(guideTimer); guideTimer = setTimeout(saveGuide, 400); } });
  const fail = (what) => (e) => { err.textContent = `${what}: ${e?.message ?? e}`; err.hidden = false; };
  function saveGuide() { clearTimeout(guideTimer); guideTimer = null; translator.setGuide(guide.value).then(() => { err.hidden = true; }, fail('지침을 저장하지 못했습니다')); }
  const trCount = h('span', { class: 'amt' });
  const trClear = h('button', { onclick: () => translator.clearCache().then(loadSuperlite, fail('캐시를 비우지 못했습니다')) }, '모두 비우기');
  function loadSuperlite() {
    const at = edits;
    translator.guide().then((g) => { if (edits === at) guide.value = g; }, fail('지침을 읽지 못했습니다'));
    translator.cacheCount().then((n) => { trCount.textContent = `${n}개`; trClear.disabled = n === 0; }, fail('캐시를 읽지 못했습니다'));
  }
  const slBody = translator ? h('div', { class: 'body', hidden: '' },
    h('section', {}, row(h('h3', {}, '번역 지침'), h('button', { onclick: () => { edits++; guide.value = translator.defaultGuide; saveGuide(); } }, '기본값으로')), guide),
    h('section', { class: 'cache' }, row(h('div', { class: 'name' }, h('h3', {}, '번역 캐시'), trCount), trClear))) : null;

  // 세션 종료 — 맨 아래 줄, 왼쪽 이름 · 오른쪽 끝 빨간 '종료' (context 경고 줄과 같은 꼴). 누르면 확인 창을 한 번 더 (사용자 2026-10-16). 끝난 세션이면 숨긴다(endable)
  const confirmEnd = h('dialog', { class: 'confirm' }, h('p', {}, '세션을 종료할까요?'), h('div', { class: 'btns' },
    h('button', { onclick: () => confirmEnd.close() }, '취소'),
    h('button', { class: 'danger solid', onclick: () => { confirmEnd.close(); dlg.close(); end(); } }, '종료')));
  closeOnBackdrop(confirmEnd);
  const endRow = h('section', { class: 'end' }, row(h('h3', {}, '세션 종료'), h('button', { class: 'danger solid', onclick: () => confirmEnd.showModal() }, '종료')));
  // 다시 실행 — 세션 종료 줄 바로 위 (ticket slcode-settings-restart, 사용자 결정 2026-12-02). 새 버전이 없어도 같은 판의 화면 서버(serve)를 다시 띄운다.
  // 세션(core)과 도는 턴은 그대로라 확인 창 없이 바로. 진행·실패는 머리줄 업데이트 단추에 보인다. 끝난 세션이면 종료 줄과 함께 숨긴다
  const restartRow = h('section', { class: 'restart' }, row(h('h3', {}, 'slcode 다시 실행'), h('button', { onclick: () => { dlg.close(); restart(); } }, '다시 실행')));

  // 버전 — 맨 아래 오른쪽 구석에 흐리게 (사용자 2026-10-18, ticket slcode-web-version-display). 화면(serve)과 세션(core)이 같으면 하나, 다르면 core 를 괄호로 (사용자 2026-10-18 — '화면·세션' 이름은 뺐다).
  // 업데이트는 떠 있는 core 를 두므로 다시 연 카드가 옛 세션에 붙으면 갈린다. 벤더(Claude Code·Codex) 버전과 디스크 최신 안내는 두지 않는다 (사용자 결정)
  const ver = h('div', { class: 'ver' });
  const sec = (title, ...kids) => h('section', {}, h('h3', {}, title), ...kids);
  // Inspect 는 설정 안의 하위 창 (사용자 2026-10-20) — 설정의 'inspect' 줄을 누르면 본문이 바뀌고 머리의 ‹ 로 돌아온다. 새 세션 inspect 토글과 캐시 정리를 둔다.
  // 들어가는 줄은 줄 전체가 버튼이고 오른쪽 끝에 지금 값(새 세션 inspect 켜짐·꺼짐)과 › — iOS·macOS 설정의 하위 창 줄과 같은 꼴 (사용자 2026-10-20)
  const inspState = h('span', { class: 'val' });
  const title = h('h2', {}, '설정');
  const back = h('button', { class: 'ghost x', title: '뒤로', 'aria-label': '뒤로', hidden: '', onclick: () => show('main') }, glyph('back'));
  const mainBody = h('div', { class: 'body' },
    sec('테마', cats, themes),
    h('section', {}, h('label', { class: 'switch' }, h('h3', {}, 'context 경고'), warn), ctxBody),
    h('section', {}, h('label', { class: 'switch' }, h('h3', {}, 'tool 숨기기'), hideTools), hideNote),
    h('section', {}, h('label', { class: 'switch' }, h('h3', {}, '새 세션 팀원'), team), teamNote),
    h('section', { class: 'nav' }, h('button', { class: 'nav', onclick: () => show('inspect') }, h('h3', {}, 'inspect'), h('span', { class: 'go' }, inspState, glyph('next')))),
    translator ? h('section', { class: 'nav' }, h('button', { class: 'nav', onclick: () => show('superlite') }, h('h3', {}, 'superlite'), h('span', { class: 'go' }, glyph('next')))) : null,
    restartRow,
    endRow,
    err,
    ver);
  const inspBody = h('div', { class: 'body', hidden: '' },
    h('section', {}, h('label', { class: 'switch' }, h('h3', {}, '새 세션 inspect'), insp), inspNote),
    h('section', { class: 'cache' }, row(h('h3', {}, '캐시 사용량'), total), ...cleanRows.map((r) => r.el), liveNote));
  /** view: main | inspect | superlite */
  function show(view) {
    mainBody.hidden = view !== 'main'; inspBody.hidden = view !== 'inspect'; back.hidden = view === 'main';
    if (slBody) slBody.hidden = view !== 'superlite';
    title.textContent = { main: '설정', inspect: 'inspect', superlite: 'superlite' }[view];
    if (view === 'inspect') loadUsage();
    if (view === 'superlite') loadSuperlite();
  }
  const dlg = h('dialog', { class: 'settings' },
    h('header', {}, back, title, close),
    mainBody, inspBody, slBody,
    confirmEnd, confirmClean);
  closeOnBackdrop(dlg);
  dlg.addEventListener('close', () => { if (guideTimer !== null) saveGuide(); }); // 쉬기 전에 닫아도 친 지침을 남긴다

  function update(s) {
    cur = known(s.theme); mark();
    warn.checked = s.context.warn; ctxBody.classList.toggle('off', !s.context.warn); lo.disabled = hi.disabled = !s.context.warn;
    insp.checked = !!s.inspect && !inspBlocked;
    team.checked = s.team !== false; // 옛 serve 의 설정엔 없다 — 기본 켜짐
    hideTools.checked = !!s.hideTools;
    inspState.textContent = insp.checked ? '켜짐' : '꺼짐';
    // 손잡이를 잡고 끌고 있으면 그 값을 그대로 둔다
    if (!range.matches(':active')) { lo.value = s.context.yellow; hi.value = s.context.red; paintRange(); }
  }
  update(DEFAULTS);
  /** screen 은 index.html 의 data-version(serve 가 넣는다 — 디스크의 웹을 그대로 보내는 0.1.8 이하 serve 엔 없다), core 는 server.info.version */
  const version = (screen, core) => { ver.textContent = !screen || screen === core ? `slcode ${core}` : `slcode ${screen} (core ${core})`; };
  /** sdk 는 내부 플래그가 듣지 않는다고 기록된 Agent SDK 버전 (없으면 null) */
  const inspectBlocked = (sdk) => {
    inspBlocked = sdk ?? null;
    insp.disabled = !!inspBlocked;
    if (inspBlocked) { insp.checked = false; inspState.textContent = '꺼짐'; inspNote.textContent = `이 Claude Code(Agent SDK ${inspBlocked})는 inspect proxy 를 1st party 로 보지 않아 프롬프트 캐시 등 일부 기능이 꺼집니다. 그래서 이 버전에서는 inspect 를 켜지 않습니다.`; }
  };
  return { el: dlg, open: (view = 'main') => { showCat(catOf(cur)); show(view); dlg.showModal(); }, update, endable: (on) => { endRow.hidden = restartRow.hidden = !on; }, version, inspectBlocked };
}
