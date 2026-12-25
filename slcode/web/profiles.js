// 프로필 관리 (ticket slcode-profile-manager, 사용자 2026-11-18) — 시작 화면(start.js)의 "프로필" 단추로 연다. 지금까지 CLI(slcode profile add·set·remove·rename)로만 하던 일을 화면에서 한다.
// 꼴: 왼쪽 프로필 목록, 오른쪽은 세션 구성 창(web/preview.js)을 그대로 — 같은 탭·같은 줄·같은 스위치로 프로필을 고친다 (ticket slcode-profile-builtin-revamp 할 것 3, 사용자 2026-12-09 "A안, 대신 같이 관리할 수 있도록 재사용성을 높여").
// 도구·스킬·서브에이전트 목록은 세션이 없어 profile.catalog 로 받는다(캐시를 먼저 보이고 다시 받는다). 바꾸면 바로 저장한다(profile.set — config.json 만 고쳐 빠르다).
// 기본 제공 프로필도 같은 길로 고친다 (ticket builtin-profile-edit, 사용자 2026-12-13) — 고친 값만 남고(행의 edited), 줄마다 되돌리기는 그 항목을, ⋮ 메뉴의 '기본 제공 값으로 되돌리기' 는 전부를(profile.reset) 기본 제공 값으로.
// 이 파일은 프로필에만 있는 것을 세션 구성 창에 조각(parts)으로 건넨다: 일반 탭의 프롬프트 고르기, 플러그인 탭의 part·옵션. 이름 바꾸기·복제·지우기는 머리줄의 ⋮ 메뉴에 둔다(사용자 2026-12-09).
// 세션 구성 창은 .prpanel 밖(.acf)에 둔다 — 두 화면이 같은 class 이름(.tabs·.sw·.grp 등)을 따로 꾸민다.
// 요청은 call(method, params) — 웹은 시작 화면 서버의 api/, superlite 카드는 카드가 `slcode start-call` 로 중계한다.
// 일반 탭의 '하위 세션' (ticket profile-child-default, 사용자 2026-12-12) — 이 프로필로 뜬 세션이 서브에이전트·팀원을 띄울 때의 프로필 정책. 드롭다운 하나(리더 프로필·프로필 지정·조건별 규칙)로 고르고,
// 조건별 규칙은 방화벽처럼 위에서부터 처음 맞는 규칙. 맨 아래 '그 밖의 하위 세션' 이 fallback. 바꾸면 바로 저장한다(profile.setChild — 정책 통째로)

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'disabled' || k === 'value') n[k] = v;
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return n;
};
// 버튼 아이콘 — settings.js 의 glyph 와 같은 것(Lucide, ISC, 고지는 app.js 의 ICONS 위). 시작 화면 모듈은 따로 실려 거기서 가져오지 못한다.
// 글자(+ ‹ ›)는 글꼴마다 앉는 높이가 달라 Windows 에서 한글과 어긋났다 (ticket slcode-glyph-icons-to-svg, 사용자 2026-11-26)
const GLYPHS = { plus: '<path d="M5 12h14"/><path d="M12 5v14"/>', up: '<path d="m18 15-6-6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', next: '<path d="m9 18 6-6-6-6"/>', back: '<path d="m15 18-6-6 6-6"/>',
  max: '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>', min: '<path d="m14 10 7-7"/><path d="M20 10h-6V4"/><path d="m3 21 7-7"/><path d="M4 14h6v6"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>', check: '<path d="M20 6 9 17l-5-5"/>', x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>' };
const glyph = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'gi'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = GLYPHS[name]; return s; };

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 항목 값 — 값을 고르는 항목(claude.contextFiles)은 그 값 그대로 */
const onOff = (b) => (typeof b === 'string' ? b : b ? 'on' : 'off');
const plugOn = (p, n) => p.plugins[n]?.on ?? p.rest;

/** call(method, params) → Promise. openPrompt(name) 은 system prompt 편집 창을 그 프롬프트로 연다(start.js). previewDialog·h 는 세션 구성 창(preview.js·settings.js) */
export function profilesPanel(call, { openPrompt, previewDialog, h } = {}) {
  // 대화상자는 panel 에 두고 그리기는 body 만 바꾼다 — 저장이 끝나 다시 그려도 열린 창이 닫히지 않는다
  const panel = el('div', { class: 'prpanel' }), head = el('div', { class: 'phd' }), host = el('div', { class: 'acf pvhost' });
  const dlgs = el('div', { class: 'prpanel' }); // 이름 바꾸기·지우기 창 — .prpanel dialog 꼴
  const rulesHost = el('div', { class: 'prpanel' }); // 조건별 규칙 편집 화면 — 열려 있으면 세션 구성 창 대신
  const right = el('div', { class: 'pright' }, el('div', { class: 'prpanel' }, head), host, rulesHost);
  const root = el('div', { class: 'prpage' }, panel, right, dlgs);
  // 전체 보기 (사용자 2026-12-09) — 오른쪽 칸(머리줄 + 세션 구성 창)이 창 전체를 덮는다. 머리줄을 함께 올려 프로필 이름과 돌아오는 단추가 보이게 한다. Esc 로도 돌아온다
  let full = false;
  const fullBtn = () => el('button', { class: 'ico full', title: full ? '전체 보기 끝내기 (Esc)' : '전체 보기', 'aria-label': full ? '전체 보기 끝내기' : '전체 보기', 'aria-pressed': String(full), onclick: () => setFull(!full) }, glyph(full ? 'min' : 'max'));
  function setFull(on) { full = on; right.classList.toggle('full', on); draw(); }
  // 관리 메뉴 (⋮) — 이름 바꾸기·복제·지우기. 일반 탭 맨 아래에 있던 것을 머리줄로 옮겼다 (사용자 2026-12-09). 팝오버라 바깥을 누르거나 Esc 면 닫힌다
  const menu = el('div', { class: 'prmenu', popover: 'auto', role: 'menu' });
  root.append(menu);
  let moreBtn = null;
  menu.addEventListener('toggle', (e) => {
    if (e.newState !== 'open' || !moreBtn) return;
    const b = moreBtn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, b.right - menu.offsetWidth)}px`; menu.style.top = `${b.bottom + 4}px`;
  });
  function moreOf(r) {
    const item = (label, fn, cls) => el('button', { role: 'menuitem', class: cls, onclick: () => { menu.hidePopover(); fn(); } }, label);
    // 기본 제공 프로필은 이름 바꾸기·지우기 대신 기본 제공 값으로 되돌리기 — 고친 것이 없으면 잠근다
    const reset = el('button', { role: 'menuitem', disabled: !r.edited?.length, onclick: () => { menu.hidePopover(); resetDialog(r); } }, '기본 제공 값으로 되돌리기');
    menu.replaceChildren(...(r.builtin ? [item('복제', () => newDialog(r.name)), reset] : [item('이름 바꾸기', () => renameDialog(r)), item('복제', () => newDialog(r.name)), item('지우기', () => removeDialog(r), 'danger')]));
    moreBtn = el('button', { class: 'ico more', title: '관리', 'aria-label': '관리', 'aria-haspopup': 'menu' }, glyph('more'));
    moreBtn.popoverTargetElement = menu;
    return moreBtn;
  }
  // 열린 대화상자·메뉴가 있으면 Esc 는 그것만 닫는다
  // 문서에 단다 — 단추를 누르면 다시 그려져 초점이 body 로 가므로 root 에 달면 Esc 가 닿지 않는다. 창을 닫은 뒤(root 가 빠지면) 스스로 뗀다
  const onKey = (e) => { if (!root.isConnected) { document.removeEventListener('keydown', onKey); return; } if (e.key !== 'Escape' || document.querySelector('dialog[open], :popover-open')) return; if (S.rules) openRules(false); else if (full) setFull(false); };
  document.addEventListener('keydown', onKey);
  const status = el('span', { class: 'pstat' });
  const S = { rows: null, plugins: [], prompts: [], sel: null, rules: false, error: null, saved: false, busy: false };
  let savedTimer;
  // 도구·스킬 목록 (profile.catalog) — 캐시를 먼저, 그 뒤 다시 받은 것(프롬프트 글도 이때만 온다). 프로필과 상관없이 하나 — 빈 폴더에서 받아 프로젝트 것은 없다
  const C = { cat: null, first: null, fresh: null };
  function loadCatalog() {
    if (C.first) return;
    const got = (r) => { C.cat = r; view.reset(); return r; };
    const failed = (e) => { if (!C.cat?.ready) { C.cat = { error: e.message }; view.paint(); } throw e; };
    C.first = call('profile.catalog', {}).then(got, failed);
    C.fresh = C.first.then((r) => (r.prompt ? r : call('profile.catalog', { fresh: true }).then(got, failed)));
    C.fresh.catch(() => {});
  }
  const fetchOf = (which) => { loadCatalog(); return which === 'prompt' ? C.fresh.then((r) => r.prompt)
    : C.first.then((r) => ({ supported: true, hooks: r.hooks, skills: r.skills, agents: r.agents, memory: r.memory, styles: r.styles })); };

  async function load() {
    try {
      const [r, pr] = await Promise.all([call('profile.list'), call('prompt.list')]);
      S.rows = r.profiles; S.plugins = r.plugins; S.prompts = pr.prompts; S.error = null;
      if (!S.rows.some((x) => x.name === S.sel)) S.sel = (S.rows.find((x) => !x.builtin) ?? S.rows[0]).name;
    } catch (e) { S.error = `프로필을 읽지 못했습니다: ${e.message}`; }
    draw();
    loadCatalog();
  }
  /** 고치는 요청 하나 → 목록을 다시 읽는다. 저장 알림·오류는 머리줄 고정 자리에만. 성공하면 true */
  async function change(method, params) {
    S.busy = true; view.paint();
    let ok = true;
    try { await call(method, params); S.saved = true; clearTimeout(savedTimer); savedTimer = setTimeout(() => { S.saved = false; drawStatus(); view.paint(); }, 2200); }
    catch (e) { ok = false; S.error = e.message; S.saved = false; }
    const err = S.error;
    S.busy = false;
    await load();
    if (!ok) { S.error = err; drawStatus(); } // load 가 성공하면 오류를 지우므로 그 뒤에 둔다 — 값은 저장된 것으로 돌아가고 사유가 남는다
    return ok;
  }
  const set = (r, keyValue) => change('profile.set', { name: r.name, set: [keyValue] });
  const unset = (r, key) => change('profile.set', { name: r.name, unset: [key] });
  /** 세션 구성 창의 저장 — 값이 null 이면 정한 것을 지운다(따름), rest 는 나머지 플러그인 */
  function save(r, { plugins = {}, units = {}, rest }) {
    const s = [], u = [];
    for (const [k, v] of [...Object.entries(plugins), ...Object.entries(units)]) { if (v == null) u.push(k); else s.push(`${k}=${onOff(v)}`); }
    if (rest !== undefined) s.push(`other-plugins=${onOff(rest)}`);
    return s.length || u.length ? change('profile.set', { name: r.name, ...(s.length ? { set: s } : {}), ...(u.length ? { unset: u } : {}) }) : Promise.resolve(true);
  }
  // 세션 구성 창(preview.js)의 스위치와 같은 꼴 — part·옵션 칸이 그 창 안에 그려진다 (사용자 2026-12-10 "위 스위치와 아래 색이 달라")
  const sw = (on, disabled, onclick, label) => el('input', { type: 'checkbox', role: 'switch', class: 'sw', checked: !!on, 'aria-label': `${label} 켜기`, disabled, onchange: onclick });
  const row = ({ cls = '', label, meta, path, desc, ctl }) => el('div', { class: `row ${cls}` },
    el('div', { class: 'tx' },
      el('div', { class: 'nm' }, el('span', {}, label), path ? el('span', { class: 'path' }, path) : null, meta ? el('span', { class: 'meta' }, meta) : null),
      desc ? el('div', { class: 'desc' }, desc) : null),
    ctl);

  // ---------- 세션 구성 창에 건네는 조각 ----------
  /** 일반 탭 — 이름으로 고른 프롬프트가 없으면 프로필의 기본 지시를 쓴다 */
  function general(r) {
    const compact = r.name === 'default';
    const cur = r.profile.prompt ?? '', chosen = S.prompts.find((x) => x.name === cur);
    return el('div', { class: 'prpanel prpart' },
      el('section', {}, el('h3', {}, 'system prompt'),
        row({ label: '쓸 프롬프트', desc: chosen ? chosen.description || null : compact ? 'Claude와 Codex는 시작할 때 짧은 지시 전체를 받습니다. 프롬프트 탭에는 설정 가능한 전체 원문이 보입니다.' : '벤더의 기본 프롬프트가 사용됩니다.',
          ctl: [el('select', { class: 'val', 'aria-label': '쓸 프롬프트', onchange: (e) => void (e.target.value ? set(r, `system-prompt=${e.target.value}`) : unset(r, 'system-prompt')) },
            el('option', { value: '', selected: !cur }, compact ? 'slcode 기본' : '벤더 기본'),
            S.prompts.map((x) => el('option', { value: x.name, selected: x.name === cur }, x.name))),
          el('button', { class: 'btn', onclick: () => openPrompt?.(chosen?.name ?? null) }, '편집')] })),
      childPart(r));
  }
  /** 플러그인 탭 — 고른 에이전트 플러그인의 part·옵션 (켜고 끄기는 세션 구성 창의 줄 끝 스위치) */
  const plugPart = (r, name) => { const x = S.plugins.find((y) => y.name === name); return x ? el('div', { class: 'prpanel prpart' }, pluginDetail(r, x)) : null; };
  function pluginDetail(r, x) {
    const p = r.profile, v = p.plugins[x.name] ?? {}, on = plugOn(p, x.name);
    // 정한 값 지우기는 세션 구성 창처럼 스위치 옆의 되돌리기 아이콘
    const by = (has) => (has ? '이 프로필이 정함' : '플러그인 설정을 따름');
    const end = (has, key, ctl) => el('span', { class: 'pend' }, has ? el('button', { class: 'pback', title: r.builtin ? '기본 제공 값으로 되돌리기' : '정한 값 지우기 (플러그인 설정 따름)', 'aria-label': '정한 값 지우기', onclick: () => void unset(r, key) }, glyph('undo')) : null, ctl);
    const opt = (o) => {
      const cur = v.options?.[o.name], plugin = o.value ?? o.default, key = `${x.name}.${o.name}`;
      if (o.type === 'boolean') return sw(cur ?? plugin, false, () => set(r, `${key}=${(cur ?? plugin) ? 'false' : 'true'}`), o.name);
      // 비우면 값을 지워 플러그인 설정을 따른다
      return el('input', { class: 'val', value: cur ?? '', placeholder: `${plugin === '' ? '없음' : plugin} (플러그인 설정)`, 'aria-label': o.name,
        onchange: (e) => { const t = e.target.value.trim(); void (t === '' ? (cur === undefined ? null : unset(r, key)) : set(r, `${key}=${t}`)); } });
    };
    return el('div', { class: 'pd' },
      !on ? el('div', { class: 'none' }, 'part·옵션은 실을 때만 적용됩니다')
        : !(x.parts.length + x.options.length) ? el('div', { class: 'none' }, '정할 part·옵션이 없습니다')
          : [x.parts.length ? [el('h4', {}, 'part'), x.parts.map((pt) => {
            const cur = v.parts?.[pt.name], plugin = pt.on ?? pt.default;
            return row({ cls: 'sub', label: pt.name, desc: pt.required ? '필수' : by(cur !== undefined),
              ctl: end(!pt.required && cur !== undefined, `${x.name}.${pt.name}`, sw(pt.required || (cur ?? plugin), pt.required, () => set(r, `${x.name}.${pt.name}=${onOff(!(cur ?? plugin))}`), pt.name)) });
          })] : null,
          x.options.length ? [el('h4', {}, '옵션'), x.options.map((o) => row({ cls: 'sub', label: o.label ?? o.name, meta: o.label ? o.name : null,
            desc: by(v.options?.[o.name] !== undefined), ctl: end(v.options?.[o.name] !== undefined, `${x.name}.${o.name}`, opt(o)) }))] : null]);
  }

  // ---------- 대화상자 ----------
  let dlg = null;
  function showDialog(...kids) { dlg?.remove(); dlg = el('dialog', {}, ...kids); dlgs.append(dlg); dlg.showModal(); return dlg; }
  const cancel = () => el('button', { class: 'btn', onclick: () => dlg.close() }, '취소');
  const nameError = (name, self) => (!NAME.test(name) ? '영문·숫자로 시작하고 영문·숫자·. _ - 만 씁니다.' : name !== self && S.rows.some((x) => x.name === name) ? `${name} 이 이미 있습니다.` : null);
  /** 대화상자의 확인 — 요청이 실패하면 창을 닫지 않고 사유를 보인다 */
  async function submit(err, method, params, after) {
    try { const r = await call(method, params); dlg.close(); after(r); await load(); } catch (e) { err.textContent = e.message; }
  }
  function newDialog(from) {
    let name = '', src = from; const err = el('div', { class: 'err' });
    const ok = () => { const why = nameError(name); if (why) { err.textContent = why; return; } void submit(err, 'profile.add', { name, from: src }, () => { S.sel = name; }); };
    showDialog(el('h4', {}, '새 프로필'),
      el('label', {}, '이름', el('input', { oninput: (e) => { name = e.target.value.trim(); }, onkeydown: (e) => { if (e.key === 'Enter') ok(); } })),
      el('label', {}, '복사할 프로필', el('select', { onchange: (e) => { src = e.target.value; } }, S.rows.map((p) => el('option', { value: p.name, selected: p.name === from }, p.name)))),
      err, el('div', { class: 'acts' }, cancel(), el('button', { class: 'btn solid', onclick: ok }, '만들기')));
    dlg.querySelector('input').focus();
  }
  function renameDialog(r) {
    let name = r.name; const err = el('div', { class: 'err' });
    const ok = () => { if (name === r.name) { dlg.close(); return; } const why = nameError(name, r.name); if (why) { err.textContent = why; return; } void submit(err, 'profile.rename', { from: r.name, to: name }, () => { S.sel = name; }); };
    showDialog(el('h4', {}, `${r.name} 이름 바꾸기`),
      el('label', {}, '새 이름', el('input', { value: r.name, oninput: (e) => { name = e.target.value.trim(); }, onkeydown: (e) => { if (e.key === 'Enter') ok(); } })),
      el('p', {}, `${r.name} 으로 띄운 세션과 --profile ${r.name} 도 새 이름을 따릅니다.`),
      err, el('div', { class: 'acts' }, cancel(), el('button', { class: 'btn solid', onclick: ok }, '바꾸기')));
    dlg.querySelector('input').select();
  }
  function resetDialog(r) {
    const err = el('div', { class: 'err' });
    showDialog(el('h4', {}, `${r.name} 프로필을 기본 제공 값으로 되돌릴까요?`),
      el('p', {}, '고친 값이 모두 지워집니다.'), el('ul', { class: 'keys' }, (r.edited ?? []).map((k) => el('li', {}, el('code', {}, k)))),
      err, el('div', { class: 'acts' }, cancel(), el('button', { class: 'btn solid', onclick: () => void submit(err, 'profile.reset', { name: r.name }, () => {}) }, '되돌리기')));
  }
  function removeDialog(r) {
    const err = el('div', { class: 'err' });
    showDialog(el('h4', {}, `${r.name} 을 지울까요?`),
      el('p', {}, '이 프로필을 쓰던 세션은 다음에 열 때 default 로 뜹니다.'),
      err, el('div', { class: 'acts' }, cancel(), el('button', { class: 'btn danger', onclick: () => void submit(err, 'profile.remove', { name: r.name }, () => { S.sel = null; }) }, '지우기')));
  }

  // ---------- 하위 세션 ----------
  const MODES = [['leader', '리더 프로필 (기본값)'], ['profile', '프로필 지정'], ['rules', '조건별 규칙']];
  const RELS = [['', '모든 관계'], ['subagent', '서브에이전트'], ['teammate', '팀원'], ['detached', '독립 세션']];
  const VENDORS = [['', '모든 벤더'], ['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']];
  const pick = (opts, cur, onchange, label, cls = 'val') => el('select', { class: cls, 'aria-label': label, disabled: S.busy, onchange: (e) => onchange(e.target.value) },
    opts.map(([v, t]) => el('option', { value: v, selected: v === (cur ?? '') }, t)));
  /** 프로필 고르기 — 비운 값은 리더 프로필. 지운 프로필 이름이 남아 있으면 그 이름을 보이고 default 로 뜬다고 적는다 */
  const profPick = (cur, onchange, label, cls) => pick([['', '리더 프로필'], ...S.rows.map((x) => [x.name, x.name]),
    ...(cur && !S.rows.some((x) => x.name === cur) ? [[cur, `${cur} (없음 · default 로 뜸)`]] : [])], cur, onchange, label, cls);
  /** 그 프로필의 정책과 통째로 저장하는 put */
  const policyOf = (r) => { const c = r.profile.child ?? { mode: 'leader' }; return { c, rules: c.rules ?? [], put: (patch) => void change('profile.setChild', { name: r.name, child: { ...c, ...patch } }) }; };
  /** 일반 탭의 '하위 세션' — 모드 고르기와 프로필 지정. 조건별 규칙은 한 줄 요약과 '편집' 으로 따로 연다 (사용자 2026-12-12) */
  function childPart(r) {
    const { c, rules, put } = policyOf(r), on = rules.filter((x) => !x.off).length;
    return el('div', { class: 'cpane' },
      el('section', {}, el('h3', {}, '하위 세션'),
        row({ label: '프로필 정책', desc: '이 프로필로 뜬 세션이 하위 세션(서브에이전트·팀원·독립 세션)을 띄울 때 적용됩니다. team new --profile 이나 에이전트 정의의 profile 이 우선합니다.',
          ctl: pick(MODES, c.mode, (v) => put({ mode: v }), '프로필 정책') }),
        c.mode === 'profile' ? row({ label: '프로필', desc: '모든 하위 세션이 이 프로필로 뜹니다.', ctl: profPick(c.profile, (v) => put({ profile: v }), '프로필') }) : null,
        c.mode === 'rules' ? row({ label: '규칙', desc: `규칙 ${rules.length}개${on < rules.length ? ` (켜진 것 ${on}개)` : ''} · 그 밖의 하위 세션 → ${c.fallback ?? '리더 프로필'}`,
          ctl: el('button', { class: 'btn', onclick: () => openRules(true) }, '편집') }) : null));
  }
  /** 조건별 규칙 편집 화면 — 프로필 창 오른쪽을 차지한다. 머리줄의 ‹ 나 Esc 로 일반 탭에 돌아간다 */
  function rulesPane(r) {
    const { c, rules, put } = policyOf(r);
    const putRule = (i, patch) => put({ rules: rules.map((x, j) => { if (j !== i) return x; const n = { ...x, ...patch }; for (const k of Object.keys(n)) if (n[k] === '' || n[k] === false) delete n[k]; return n; }) });
    const move = (i, d) => { const rs = [...rules]; [rs[i], rs[i + d]] = [rs[i + d], rs[i]]; put({ rules: rs }); };
    const ib = (name, title, onclick, disabled) => el('button', { class: 'ico', title, 'aria-label': title, disabled: disabled || S.busy, onclick }, glyph(name));
    const ruleRow = (x, i) => el('div', { class: `crule${x.off ? ' off' : ''}` },
      el('button', { class: `sw${x.off ? '' : ' on'}`, role: 'switch', 'aria-checked': String(!x.off), title: x.off ? '꺼짐 · 건너뜀' : '켜짐', 'aria-label': `규칙 ${i + 1} 켜기`, disabled: S.busy, onclick: () => putRule(i, { off: !x.off }) }),
      pick(RELS, x.relation, (v) => putRule(i, { relation: v }), `규칙 ${i + 1} 관계`, 'val'),
      pick(VENDORS, x.vendor, (v) => putRule(i, { vendor: v }), `규칙 ${i + 1} 벤더`, 'val'),
      el('input', { class: 'val', value: x.model ?? '', placeholder: '모든 모델', title: '모델 이름에 입력한 문자열이 포함되면 맞습니다 (대소문자 무시, 예: haiku)', 'aria-label': `규칙 ${i + 1} 모델`, disabled: S.busy,
        onchange: (e) => putRule(i, { model: e.target.value.trim() }) }),
      el('span', { class: 'to' }, '→'),
      profPick(x.profile, (v) => putRule(i, { profile: v }), `규칙 ${i + 1} 프로필`, 'val'),
      el('span', { class: 'cacts' }, ib('up', '위로', () => move(i, -1), i === 0), ib('down', '아래로', () => move(i, 1), i === rules.length - 1),
        ib('x', '규칙 지우기', () => put({ rules: rules.filter((_, j) => j !== i) }))));
    return el('div', { class: 'cpane crpane' },
      el('div', { class: 'cnote' }, '위에서부터 처음 맞는 규칙을 적용하며, 끈 규칙은 건너뜁니다. 모델은 하위 세션의 실제 모델 이름에 입력한 문자열이 포함되면 맞습니다.'),
      el('div', { class: 'crules' },
        el('div', { class: 'crule chd' }, el('span'), el('span', {}, '관계'), el('span', {}, '벤더'), el('span', {}, '모델'), el('span'), el('span', {}, '프로필'), el('span')),
        rules.map(ruleRow),
        el('div', { class: 'crule fb' }, el('span', { class: 'fbl' }, '그 밖의 하위 세션'), el('span', { class: 'to' }, '→'),
          profPick(c.fallback, (v) => put({ fallback: v }), '그 밖의 하위 세션 프로필', 'val'), el('span', { class: 'cacts' }))),
      el('button', { class: 'add', disabled: S.busy, onclick: () => put({ rules: [...rules, {}] }) }, glyph('plus'), '규칙 추가'));
  }
  function openRules(on) { S.rules = on; if (on) { full = false; right.classList.remove('full'); } draw(); }

  // ---------- 그리기 ----------
  // 세션 구성 창(app.js)의 복사 단추와 같은 꼴 — 아이콘 단추라야 원문 상자 오른쪽 위에 앉는다(글자 단추는 상자 아래로 떨어졌다, 사용자 2026-12-10)
  const copyBtn = (text) => el('button', { class: 'ico', title: '복사', 'aria-label': '복사', onclick: async (e) => {
    const b = e.currentTarget, ok = await navigator.clipboard?.writeText(typeof text === 'function' ? text() ?? '' : text).then(() => true, () => false);
    b.replaceChildren(glyph(ok ? 'check' : 'x')); setTimeout(() => b.replaceChildren(glyph('copy')), 1200);
  } }, glyph('copy'));
  const cur = () => S.rows?.find((x) => x.name === S.sel) ?? S.rows?.[0];
  const view = previewDialog(h, () => Promise.reject(new Error('no session')), () => {
    const r = cur();
    return { key: `profile:${r?.name}`, profile: r, plugins: S.plugins, catalog: C.cat, fetch: fetchOf, busy: S.busy, saved: S.saved, copyBtn,
      save: (c) => save(r, c), parts: { general: () => general(r), lead: () => leadOf(r), head: () => [fullBtn(), r && moreOf(r)], plugin: (name) => plugPart(r, name) } };
  }, { inline: true });
  host.append(view.dialog);
  function drawStatus() {
    status.className = `pstat${S.error ? ' err' : ''}`;
    status.textContent = S.error ?? ''; // 저장했다는 알림은 세션 구성 창의 머리줄에
  }
  /** 탭 앞 — 프로필 이름 (사용자 2026-12-12). 전체 보기에서는 시작 화면 머리줄의 ‹ 가 가려진다 — 이름 왼쪽의 ‹ 로 전체 보기를 끝내고 프로필 목록으로 (사용자 2026-12-10) */
  const leadOf = (r) => (r ? [...(full ? [el('button', { class: 'ico back', title: '프로필 목록 (Esc)', 'aria-label': '프로필 목록으로', onclick: () => setFull(false) }, glyph('back'))] : []),
    el('h2', { title: r.name }, r.name)] : []); // '기본 제공' 은 목록 줄과 탭 줄 끝의 알림이 말한다
  function draw() {
    drawStatus();
    if (!S.rows) { panel.replaceChildren(el('div', { class: 'none' }, S.error ? '' : '읽는 중…')); return; }
    const r = cur();
    panel.replaceChildren(el('div', { class: 'plist' },
      S.rows.map((p) => el('button', { class: 'pitem', 'aria-current': String(p === r), onclick: () => { S.sel = p.name; S.rules = false; S.error = null; draw(); } },
        el('span', { class: 'nm' }, p.name), p.builtin ? el('span', { class: 'kind' }, p.edited?.length ? `기본 제공 · ${p.edited.length}개 고침` : '기본 제공') : null)),
      el('button', { class: 'add', onclick: () => newDialog(r.name) }, glyph('plus'), '새 프로필')));
    // 조건별 규칙 편집 화면 — 정책이 조건별 규칙이 아니게 되면(다른 곳에서 바꿈) 닫는다. .acf.pvhost 의 display 가 hidden 을 덮어 style 로 가린다
    if (S.rules && r.profile.child?.mode !== 'rules') S.rules = false;
    host.style.display = S.rules ? 'none' : ''; rulesHost.replaceChildren();
    if (S.rules) {
      head.replaceChildren(el('button', { class: 'ico back', title: '일반 탭으로 (Esc)', 'aria-label': '일반 탭으로', onclick: () => openRules(false) }, glyph('back')),
        el('h2', { title: r.name }, r.name), el('span', { class: 'dim' }, '하위 세션 · 조건별 규칙'));
      rulesHost.replaceChildren(rulesPane(r));
      return;
    }
    // 이름과 ⋮ 메뉴는 세션 구성 창의 탭 줄 양 끝에 둔다(leadOf·parts.head) — 위 칸은 조건별 규칙 화면만 쓴다 (사용자 2026-12-12)
    head.replaceChildren();
    view.paint();
  }
  draw();
  view.open('session');
  return { el: root, status, load, /** system prompt 편집 창에서 돌아올 때, 설정 화면을 그 프로필로 열 때 — 그 프로필의 일반 탭으로 */ show: (name) => { if (name) S.sel = name; S.rules = false; if (S.rows) view.open('session'); return load(); } }; // 목록을 읽기 전(설정 화면을 그 프로필로 막 연 때)에는 그릴 프로필이 없다
}
