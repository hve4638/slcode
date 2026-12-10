// 에이전트 플러그인 관리 (ticket slcode-agent-plugin-ui) — `slcode plugin list` 가 보이는 것: 플러그인마다 호환 등급과 하네스별 빠지는 것, part 켜고 끄기(필수 part 는 잠금),
// 옵션 값, 든 것과 오류·경고(plugins.inspect). 바꾸는 것은 plugins.set·add·update 가 `slcode plugin set·add·update` 로 한다.
// export 와 마지막 빌드의 report.json 은 CLI(`slcode plugin export`·`list`)에만 있다 (사용자 2026-12-06).
// 시작 화면(start.js)에서만 연다 — 세션 화면에는 입구가 없다 (ticket slcode-agent-plugin-export-action, 사용자 2026-11-01: export 는 다른 하네스로 내보내는 일이라
// slcode 세션 사용자의 관심사가 아니다). 웹은 시작 화면 서버의 api/, superlite 카드는 카드가 `slcode start-page --call` 로 중계한다 — call(method, params) 만 다르다.
// 요소 도우미·스타일(style.css .ppanel)은 이 파일의 것.

import { skillBodyHtml, skillLang, skillLangMenu, skillLangOf, skillLangTabs } from './skilldoc.js';

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value') n[k] = v;
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x != null && x !== false));
  return n;
};
/** 넓게 보기 단추의 그림 — 바깥으로 펼친 모서리, 켜져 있으면 안으로 접은 모서리 */
const expandIcon = (on) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = on ? '<path d="M9 4v5H4"/><path d="M15 4v5h5"/><path d="M9 20v-5H4"/><path d="M15 20v-5h5"/>' : '<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>'; return s; };
const plus = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<path d="M12 5v14"/><path d="M5 12h14"/>'; return s; };
/** 추가·업데이트 오류(slcode-plugin 의 영어 error: 줄)를 한 줄 한국어로 — 모르는 오류는 원문 그대로 (ticket slcode-plugin-manager-add, 사용자 2026-11-27 문구) */
function human(msg) {
  if (/^cannot fetch: git is not installed/.test(msg)) return 'GitHub 에서 받으려면 이 PC 에 git 이 있어야 합니다.';
  if (/^cannot fetch .*(not found|could not read Username|Authentication failed|terminal prompts disabled)/i.test(msg)) return '저장소를 받지 못했습니다. 주소를 확인해 주세요. 비공개 저장소는 이 PC 의 git 에 로그인해 두어야 받을 수 있습니다.';
  if (/^no slcode-plugin\.json in .*\/agent-plugins\/fetch\//.test(msg)) return 'slcode-plugin.json 이 없습니다. 저장소 안의 폴더라면 주소 끝에 /tree/<브랜치>/<폴더> 를 붙입니다.';
  if (/^no slcode-plugin\.json in /.test(msg)) return '이 폴더에 slcode-plugin.json 이 없습니다.';
  const nf = /^no folder (.+?)(?: in https:\/\/\S+)?$/.exec(msg);
  if (nf) return `${nf[1]} 폴더가 없습니다.`;
  if (/^plugins\.add \{source/.test(msg)) return '폴더는 / 나 ~ 로 시작하는 경로로 넣어 주세요.';
  return msg;
}
const HARNESS = { claude: 'Claude', codex: 'Codex' };
/** plugin inspect 의 항목 종류 (ticket plugin-inspect) */
const KIND = { skill: 'skill', instruction: '지시문', hook: '훅', command: '명령', mcp: 'MCP', flow: 'flow', agent: '서브에이전트', bin: 'bin', raw: 'raw', file: '그 밖의 파일' };
const SHOWN = ['claude', 'codex']; // slcode 가 띄우는 하네스 — gpt 하네스는 아직 없다

/** call(method, params) → Promise. onChange 는 설정을 바꾼 뒤 (대화 화면이 사이드바의 다시 싣기 상태를 다시 묻는다) */
export function pluginsPanel(call, { onChange } = {}) {
  const root = el('div', { class: 'ppanel' });
  /** 스킬 번역본의 '…' 언어 메뉴 (skilldoc.js) — 그 밖을 누르면 닫는다('…' 단추는 제 onclick 이 열고 닫는다) */
  const langMenu = skillLangMenu(el);
  document.addEventListener('pointerdown', (e) => { if (langMenu.isOpen() && !e.target.closest?.('.sk-langs, .sk-more')) langMenu.close(); }, true);
  let rows = null, error = null, sel = null; // sel: 오른쪽에 보이는 플러그인 이름
  let profiles = null; // 실리는 프로필 (profile.list 의 profiles) — 읽지 못하면 그 줄을 감춘다
  /** 추가 화면 (ticket slcode-plugin-manager-add, 사용자 2026-11-27 시안 C: 목록의 "플러그인 추가" 가 오른쪽을 추가 화면으로) — draft 는 넣은 값(실패해도 남긴다) */
  const add = { open: false, draft: '', busy: false, err: null };
  /** 플러그인별 화면 상태 — busy(하는 중인 일), err, notes(마지막 export 결과), ins(plugins.inspect 결과: undefined 면 아직, null 이면 읽는 중, {error} 면 실패),
   *  pending(아직 적용하지 않은 바꿈 — 'part 이름' | 'opt 이름' → 값. 적용을 눌러야 plugin set 을 한 번 돌린다, 사용자 2026-10-31: 바꿀 때마다 빌드·export·검사가 돌아 느렸다) */
  const st = new Map();
  /** up: 마지막 업데이트·다시 add 의 결과 { msg, ok } — 출처 줄 끝에 */
  const of = (name) => { if (!st.has(name)) st.set(name, { busy: null, err: null, notes: [], ins: undefined, tab: 'set', query: '', selected: null, reading: false, wide: false, open: new Set(), pending: new Map(), up: null }); return st.get(name); };

  async function load() {
    try { [rows, profiles] = await Promise.all([call('plugins.list').then((r) => r.plugins), call('profile.list').then((r) => r.profiles, () => null)]); error = null; }
    catch (e) { error = `플러그인 목록을 읽지 못했습니다: ${e.message}`; }
    draw();
  }
  /** 든 것과 오류 (ticket plugin-inspect) — 고른 플러그인을 처음 볼 때와 내용이 바뀐 뒤(추가·업데이트) 한 번. 임시 빌드·tsc 검사라 몇 초 걸린다 */
  async function inspect(name) {
    const s = of(name);
    s.ins = null; draw();
    try { s.ins = await call('plugins.inspect', { name }); } catch (e) { s.ins = { error: e.message }; }
    draw();
  }
  async function act(name, label, fn) {
    const s = of(name);
    if (s.busy) return;
    s.busy = label; s.err = null; draw();
    try { await fn(s); } catch (e) { s.err = human(e.message); }
    s.busy = null;
    await load();
  }
  const apply = (name) => act(name, '적용하는 중', async (s) => {
    const r = await call('plugins.set', { name, set: [...s.pending].map(([k, v]) => `${k}=${v}`) });
    s.pending.clear();
    s.notes = (r.exports ?? []).flatMap((x) => x.notes);
    onChange?.();
  });
  /** add·update 결과를 그 플러그인 칸에 — 판이 바뀌면 옛 판 → 새 판, 내용만 바뀌면 업데이트했습니다, 같으면 바뀐 것 없음, 처음 설치면 없음(목록에 보인다). old 는 그 전의 판(없으면 처음). 경고는 적용(set) 뒤와 같은 자리 */
  function landed(s, r, old, fresh) {
    s.up = !r.changed ? { msg: fresh ? '이미 설치되어 있고 바뀐 것이 없습니다' : '바뀐 것이 없습니다' }
      : old && old !== r.version ? { msg: `${old} → ${r.version}`, ok: true } : old ? { msg: '업데이트했습니다', ok: true } : null;
    s.notes = [...(r.leftOut ?? []), ...(r.exports ?? []).flatMap((x) => x.notes)];
    if (r.changed) Object.assign(s, { ins: undefined, selected: null, reading: false });
    onChange?.();
  }
  const update = (r) => act(r.name, '업데이트하는 중', async (s) => { s.up = null; landed(s, await call('plugins.update', { name: r.name }), r.version, false); });
  async function submit() {
    const source = add.draft.trim();
    if (!source || add.busy) return;
    add.busy = true; add.err = null; draw();
    try {
      const r = await call('plugins.add', { source });
      const name = r.base ?? r.name; // 애드온이면 합쳐진 플러그인을 연다
      landed(of(name), r, rows?.find((x) => x.name === r.name)?.version ?? null, true);
      Object.assign(add, { open: false, draft: '', busy: false });
      sel = name;
      await load();
    } catch (e) { add.busy = false; add.err = human(e.message); draw(); }
  }
  // 꼴 (사용자 2026-10-31): 왼쪽은 플러그인 목록(이름·판·등급·export), 오른쪽은 고른 플러그인의 자세한 내용. 좁으면 목록이 위로
  function draw() {
    if (rows && !rows.some((r) => r.name === sel)) sel = rows[0]?.name ?? null;
    const showAdd = add.open || (rows && !rows.length); // 빈 목록이면 처음부터 추가 화면
    const cur = showAdd ? null : rows?.find((r) => r.name === sel);
    root.replaceChildren(...[
      el('nav', { class: 'plist' }, ...(rows ?? []).map((r) => el('button', { class: 'pitem', 'aria-current': !showAdd && r.name === sel ? 'true' : null, onclick: () => { sel = r.name; add.open = false; draw(); } },
        el('span', { class: 'nm' }, r.name), el('span', { class: `grade ${r.grade}` }, r.grade),
        el('span', { class: 'sub' }, [r.builtin ? '내장' : null, r.version, r.exports.length ? `export ${r.exports.map((h) => HARNESS[h]).join('·')}` : null].filter(Boolean).join(' · ')))),
        rows && !rows.length ? el('p', { class: 'none' }, '설치한 플러그인이 없습니다') : null,
        !rows && !error ? el('p', { class: 'none' }, '읽는 중…') : null,
        rows ? el('button', { class: 'add', 'aria-current': showAdd ? 'true' : null, onclick: () => { add.open = true; draw(); } }, plus(), '플러그인 추가') : null),
      el('div', { class: 'pdetail' },
        error ? el('p', { class: 'err' }, error) : null,
        showAdd ? addForm() : null,
        cur ? plugin(cur) : null,
        cur ? applyBar(cur.name) : null),
      langMenu.el].filter(Boolean));
  }
  /** 추가 화면 — 칸 하나와 추가 단추. 실패 사유는 칸 아래 */
  function addForm() {
    const btn = el('button', { class: 'solid', disabled: add.busy || !add.draft.trim(), onclick: () => void submit() }, add.busy ? '추가하는 중…' : '추가');
    const inp = el('input', { placeholder: '폴더 경로 또는 GitHub 주소', 'aria-label': '폴더 경로 또는 GitHub 주소', spellcheck: 'false', value: add.draft, disabled: add.busy,
      oninput: () => { add.draft = inp.value; btn.disabled = !add.draft.trim(); }, onkeydown: (e) => { if (e.key === 'Enter') void submit(); } });
    if (!add.busy) queueMicrotask(() => { if (inp.isConnected) { inp.focus(); inp.setSelectionRange(add.draft.length, add.draft.length); } });
    return el('section', { class: 'addform' }, el('h3', {}, '플러그인 추가'), el('div', { class: 'row' }, inp, btn), add.err ? el('p', { class: 'err' }, add.err) : null);
  }

  /** 적용 막대 — 바꾼 것이 있을 때만 보인다. 바꿀 때는 화면을 다시 그리지 않고 이것만 바꾼다(다시 그리면 입력칸을 떠나며 누른 다음 스위치의 클릭이 사라진다) */
  let bar = null;
  function applyBar(name) {
    const s = of(name);
    const count = el('span', { class: 'sub' });
    bar = el('div', { class: 'apply' }, count,
      el('button', { disabled: !!s.busy, onclick: () => { s.pending.clear(); draw(); } }, '되돌리기'),
      el('button', { class: 'solid', disabled: !!s.busy, onclick: () => apply(name) }, '적용'));
    bar.paint = () => { bar.hidden = !s.pending.size; count.textContent = `바꾼 항목 ${s.pending.size}`; };
    bar.paint();
    return bar;
  }

  /** 펼침 상태를 다시 그려도 남긴다 */
  const fold = (s, key, summary, ...body) => {
    const d = el('details', { open: s.open.has(key) }, el('summary', {}, summary), ...body);
    d.addEventListener('toggle', () => { if (d.open) s.open.add(key); else s.open.delete(key); });
    return d;
  };
  const sw = (on, disabled, onchange, label) => el('input', { type: 'checkbox', role: 'switch', checked: on, disabled, 'aria-label': label, onchange });
  const line = (name, sub, control, cls) => el('div', { class: `ln${cls ? ` ${cls}` : ''}` }, el('span', { class: 'nm' }, name, sub ? el('span', { class: 'sub' }, sub) : null), control);

  /** part 줄들 — 조건 when part 의 대상이 꺼지면(사슬 포함) 그 줄은 비활성으로 보인다 (사용자 2026-11-03, ticket slcode-agent-plugin-part-when-part). 스위치 값은 사용자 설정 그대로라
   *  대상을 다시 켜면 돌아온다. 아직 적용하지 않은 바꿈까지 본다 — 다시 그리면 다음 스위치의 클릭이 사라지므로(applyBar) 줄의 모양만 바꾼다. param·env 는 세션마다 달라 여기서 보지 않는다 */
  function partLines(r, s, off) {
    const spec = new Map(r.parts.map((p) => [p.name, p]));
    const switched = (p) => (s.pending.has(p.name) ? s.pending.get(p.name) === 'on' : p.on);
    const alive = (p) => switched(p) && p.needs.every((t) => alive(spec.get(t)));
    const lines = r.parts.map((p) => line(p.name, [p.required ? '필수' : null, p.addon ? `애드온 ${p.addon}` : null, p.when ? `조건 ${p.when}` : null].filter(Boolean).join(' · ') || null, // 조건은 세션마다 본다 — 스위치는 사용자 설정 (ticket slcode-agent-plugin-part-when)
      sw(switched(p), off || p.required, (e) => stage(s, p.name, e.target.checked ? 'on' : 'off', p.on ? 'on' : 'off', e.target), p.name), s.pending.has(p.name) ? 'changed' : null));
    s.paintParts = () => r.parts.forEach((p, i) => {
      const blocked = !p.needs.every((t) => alive(spec.get(t)));
      lines[i].classList.toggle('blocked', blocked);
      lines[i].querySelector('input').disabled = off || p.required || blocked;
    });
    s.paintParts();
    return lines;
  }

  /** 실리는 프로필 (ticket profile-start-friction) — 설치한 플러그인이 어느 프로필에 실리는지 보이기만 한다. 켜고 끄기는 프로필 창에서 한다
   *  (사용자 2026-12-09: 플러그인이 프로필을 고르는 것이 아니라 프로필이 플러그인을 고른다) */
  function profilesOf(r) {
    if (!profiles) return null;
    const on = profiles.filter((p) => p.profile.plugins[r.name]?.on ?? p.profile.rest).map((p) => p.name);
    return el('div', { class: 'src' }, el('span', {}, '실리는 프로필'),
      el('span', { title: '켜고 끄기는 프로필 창에서 합니다' }, on.length ? on.join(', ') : '없음'));
  }

  function plugin(r) {
    const s = of(r.name);
    // 내장 플러그인(ticket slcode-builtin-orchestrate)은 설치하지 않아 업데이트·설정·export 가 없다 — 보기만, 켜고 끄기는 프로필 화면
    const off = !!s.busy || !!r.builtin;
    if (s.ins === undefined) queueMicrotask(() => { if (s.ins === undefined) inspect(r.name); });
    const head = el('header', {}, el('h3', {}, r.name), el('span', { class: 'ver' }, r.version),
      el('span', { class: `grade ${r.grade}` }, r.grade),
      s.busy ? el('span', { class: 'busy' }, `${s.busy}…`) : null);
    const settings = () => [
      profilesOf(r),
      // 출처와 업데이트 (ticket slcode-plugin-manager-add) — 주소면 다시 받고 폴더면 다시 복사한다. 실리는 프로필과 함께 설정 탭 맨 위 (사용자 2026-12-06: 든 것 칸에 높이를 더 주려고 머리에서 뺐다)
      r.builtin ? el('div', { class: 'src' }, el('span', {}, '출처'), el('span', {}, 'slcode 내장 — 켜고 끄기는 프로필에서'))
      : el('div', { class: 'src' }, el('span', {}, '출처'), el('code', { title: r.source }, r.source),
        s.up?.msg ? el('span', { class: s.up.ok ? 'ok' : null }, s.up.msg) : null,
        el('button', { disabled: off, onclick: () => update(r) }, '업데이트')),
      el('p', { class: 'note' }, '바꾼 설정은 새 세션부터 적용됩니다.'),
      r.parts.length ? el('div', { class: 'grp' }, el('h4', {}, 'part'), ...partLines(r, s, off)) : null,
      // 애드온 (ticket slcode-plugin-addon) — 켜고 끄는 단위가 아니라 스위치가 없다. part 는 위 목록에 함께 있다. 빠진 것은 사유를 보인다
      r.addons.length ? el('div', { class: 'grp' }, el('h4', {}, '애드온'), ...r.addons.map((a) => line(a.name, a.on ? a.version : `${a.version} · 빠짐: ${a.why}`, null, a.on ? null : 'blocked'))) : null,
      r.options.length ? el('div', { class: 'grp' }, el('h4', {}, '옵션'), ...r.options.map((o) => option(r, o, off))) : null];
    const ins = s.ins?.parts ? s.ins : null;
    const tabs = [['set', '설정'], ['items', '든 것', ins && ins.parts.reduce((n, p) => n + p.items.length, 0)], ['probs', '오류·경고', ins?.problems.length]];
    const nav = el('nav', { class: 'ptabs', 'aria-label': '플러그인 상세' }, ...tabs.map(([key, label, n]) => el('button', {
      'aria-current': s.tab === key ? 'page' : null, onclick: () => { s.tab = key; draw(); root.querySelector('.ptabs [aria-current]')?.focus(); }
    }, label, n != null ? el('span', {}, String(n)) : null)));
    let main;
    if (s.tab === 'set') main = settings();
    else if (!ins) main = [s.ins?.error ? el('p', { class: 'err' }, `분석하지 못했습니다. ${s.ins.error}`) : el('p', { class: 'note' }, '분석하는 중…')];
    else if (s.tab === 'probs') main = [diagnostics(s, ins)];
    else if (!ins.parts.length) main = [el('p', { class: 'none' }, '등록된 part가 없습니다.')];
    else main = [explorer(s, ins)];
    return el('section', { class: 'plug' }, head, nav, ...main,
      s.notes.length ? el('ul', { class: 'warns' }, ...s.notes.map((x) => el('li', {}, x))) : null,
      s.err ? el('p', { class: 'err' }, s.err) : null);
  }

  // ---- 든 것과 오류 (ticket plugin-inspect)
  const forItem = (p, it) => p.file && (p.file === it.file || it.file.startsWith(`${p.file}/`));
  const back = (label, onclick) => el('button', { class: 'iback', onclick }, '‹ ', label);
  function problemTitle(msg) {
    if (msg.includes('is not a valid JSON object')) return 'JSON 형식을 확인해야 합니다.';
    if (/^Could not resolve /.test(msg)) return '파일을 찾을 수 없습니다.';
    if (msg.includes('does not exist in the built plugin')) return '빌드 결과에 참조한 파일이 없습니다.';
    if (msg.includes('unknown key ')) return '설정에 알 수 없는 키가 있습니다.';
    if (msg.includes('no boolean option ')) return '조건에 쓰인 옵션이 없습니다.';
    if (msg.startsWith('overrides ')) return '다른 part의 파일을 덮어씁니다.';
    if (msg.startsWith('not executable:')) return '실행 권한이 없습니다.';
    if (msg.startsWith('no description:')) return '설명이 비어 있습니다.';
    if (msg.startsWith('Claude does not load a subagent without')) return '서브에이전트에 이름과 설명이 필요합니다.';
    if (/^line \d+: Property .* does not exist/.test(msg)) return '이 타입에는 해당 속성이 없습니다.';
    return null;
  }
  function problemMessage(p) {
    const title = problemTitle(p.message);
    return el('div', { class: 'imessage' }, title ? el('div', {}, title) : null,
      el('div', { class: title ? 'ioriginal' : null }, p.message));
  }
  /** 파일 경로 줄과 내용 — skill 에 번역본(SKILL.<언어>.md)이 있으면 경로 줄 오른쪽에서 원본·언어를 바꾼다. 고른 언어는 다른 skill 로 넘어가도 남는다 (사용자 2026-12-06) */
  /** 파일 경로 줄과 내용 — .md 는 머리말을 빼고 마크다운으로 그린다. skill 에 번역본(SKILL.<언어>.md)이 있으면 경로 줄 오른쪽 탭으로 바꾼다.
   *  번역본 인식·탭·고른 언어(채팅과 같이 기억)·본문 그리기는 채팅의 스킬 미리보기와 같은 skilldoc.js (사용자 2026-12-11) */
  const MD = /\.(md|markdown)$/i;
  function source(it) {
    const langs = (it.variants ?? []).flatMap((v) => { const code = skillLangOf(v.file); return code ? [{ code, ...v }] : []; });
    const box = el('div', { class: 'isource' });
    const paint = () => {
      const v = langs.find((x) => x.code === skillLang.get()) ?? { code: null, file: it.file, text: it.text, truncated: it.truncated };
      const pick = (code) => { skillLang.set(code); paint(); box.querySelector('.sk-tab[aria-pressed=true]')?.focus(); };
      box.replaceChildren(...[el('div', { class: 'isrchead' }, el('code', {}, v.file),
        langs.length ? el('div', { class: 'sk-tabs' }, ...skillLangTabs(el, langs, v.code, pick, langMenu)) : null),
        v.text && MD.test(v.file) ? Object.assign(el('div', { class: 'sk-body' }), { innerHTML: skillBodyHtml(v.text) })
        : v.text ? el('pre', { tabindex: '0', 'aria-label': '파일 내용' }, v.text)
        : el('p', { class: 'note' }, v.text === '' ? '빈 파일입니다.' : '표시할 수 있는 본문이 없습니다.'),
        v.truncated ? el('p', { class: 'note' }, '파일의 앞부분만 표시합니다.') : null].filter(Boolean)); // replaceChildren 은 null 을 "null" 글자로 넣는다
    };
    paint();
    return box;
  }
  function reader(s, it, part, ins) {
    const problems = ins.problems.filter((p) => forItem(p, it));
    return el('article', { class: 'ireader', 'aria-label': it.name },
      el('div', { class: 'imeta' }, [part.name, KIND[it.kind], it.only && `${it.only} 전용`].filter(Boolean).join(' / ')),
      el('h4', { tabindex: '-1' }, it.name),
      it.description ? el('p', { class: 'idesc' }, it.description) : null,
      it.detail ? el('p', { class: 'idetail' }, it.detail) : null,
      source(it),
      ...['error', 'warning'].flatMap((lv) => {
        const issues = problems.filter((p) => p.level === lv);
        return issues.length ? [el('section', { class: 'iissues' }, el('h5', { class: lv }, `${lv === 'error' ? '오류' : '경고'} ${issues.length}`), ...issues.map(problemMessage))] : [];
      }));
  }

  // 든 것 (사용자 2026-12-06): 왼쪽은 요약과 종류별로 접히는 목록, 오른쪽은 요약(종류마다 개수와 이름) 또는 고른 항목의 본문.
  // 처음에는 요약이 보이고 종류는 모두 접혀 있다. 검색하면 맞는 종류를 펼친다. 좁은 카드에서는 목록과 본문을 오간다.
  // 칸은 창 아래 끝까지 채우고 목록과 본문이 각자 스크롤한다. 페이지 전체 스크롤로는 목록 위치를 잃는다 (사용자 2026-12-06)
  const NAMES_MAX = 12, FIT_MIN = 360;
  function explorer(s, ins) {
    const entries = ins.parts.flatMap((part) => part.items.map((it) => ({ part, it })));
    const kinds = Object.keys(KIND).filter((k) => entries.some(({ it }) => it.kind === k));
    const list = el('div', { class: 'itree' });
    const page = el('div', { class: 'ipreview' });
    const frame = el('div', { class: 'iexplorer' });
    const search = el('input', { type: 'search', placeholder: '이름 또는 경로 검색', 'aria-label': '이름 또는 경로 검색', value: s.query, oninput: () => { s.query = search.value; render(); } });
    const narrow = () => !!page.querySelector('.iback')?.offsetWidth;
    function pick(entry) {
      s.selected = entry?.it ?? null; s.reading = true;
      if (entry) s.open.add(`kind.${entry.it.kind}`);
      render();
      page.scrollTop = 0;
      if (narrow()) page.querySelector('h4')?.focus({ preventScroll: true });
    }
    /** 요약의 '외 N개' — 그 종류를 목록에서 펼친다 (좁으면 목록으로 돌아간다) */
    function expand(k) { s.open.add(`kind.${k}`); s.reading = false; render(); list.querySelector(`[data-key="kind.${k}"]`)?.focus(); }
    function overview() {
      return el('article', { class: 'ioverview', 'aria-label': '요약' },
        el('h4', { tabindex: '-1' }, `항목 ${entries.length}개`),
        ins.parts.length > 1 ? el('p', { class: 'imeta' }, `part ${ins.parts.length}개: ${ins.parts.map((p) => p.name).join(', ')}`) : null,
        el('div', { class: 'ikinds' }, ...kinds.map((k) => {
          const g = entries.filter(({ it }) => it.kind === k);
          return el('section', { class: 'ikind' }, el('div', { class: 'k' }, KIND[k], el('strong', {}, String(g.length))),
            el('div', { class: 'inames' }, ...g.slice(0, NAMES_MAX).map((e) => el('button', { title: e.it.description || e.it.file, onclick: () => pick(e) }, e.it.name)),
              g.length > NAMES_MAX ? el('button', { class: 'more', onclick: () => expand(k) }, `외 ${g.length - NAMES_MAX}개`) : null));
        })),
        entries.length ? null : el('p', { class: 'none' }, '등록된 항목이 없습니다.'));
    }
    function render() {
      const q = s.query.trim().toLowerCase();
      const hits = entries.filter(({ it }) => !q || [it.name, it.file].some((x) => x.toLowerCase().includes(q)));
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const top = list.scrollTop;
      const row = (key, current, onclick, ...kids) => el('button', { class: 'itreeitem', 'data-key': key, 'aria-current': current ? 'true' : null, onclick }, ...kids);
      list.replaceChildren(row('all', !s.selected, () => pick(null), el('span', {}, '요약')),
        ...kinds.flatMap((k) => {
          const g = hits.filter(({ it }) => it.kind === k);
          if (!g.length) return [];
          const open = !!q || s.open.has(`kind.${k}`);
          return [el('section', { class: 'igroup' },
            el('button', { class: 'igrouphead', 'data-key': `kind.${k}`, 'aria-expanded': String(open), onclick: () => {
              if (q) return;
              if (open) s.open.delete(`kind.${k}`); else s.open.add(`kind.${k}`);
              render();
            } }, el('span', {}, KIND[k]), el('span', { class: 'n' }, String(g.length))),
            ...(open ? g.map((e) => row(`item.${entries.indexOf(e)}`, e.it === s.selected, () => pick(e), el('span', {}, e.it.name), ins.parts.length > 1 ? el('small', {}, e.part.name) : null)) : []))];
        }),
        ...(q && !hits.length ? [el('p', { class: 'none' }, '검색 결과가 없습니다.')] : []));
      list.scrollTop = top;
      if (focused) list.querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
      const cur = s.selected && entries.find(({ it }) => it === s.selected);
      frame.classList.toggle('reading', s.reading);
      page.replaceChildren(back('목록', () => { s.reading = false; frame.classList.remove('reading'); list.querySelector('[aria-current]')?.focus(); }),
        cur ? reader(s, cur.it, cur.part, ins) : overview());
    }
    /** 칸의 높이 = 창 높이 - 칸 위의 페이지 - 그래도 넘치는 만큼(칸 아래 여백). 창이 아주 낮으면 FIT_MIN 을 지키고 페이지가 스크롤한다.
     *  다시 그려 떨어진 칸은 다음 resize 에 듣기를 그만둔다 */
    function fit() {
      if (!frame.isConnected) { removeEventListener('resize', fit); return; }
      const h = innerHeight - (frame.getBoundingClientRect().top + scrollY);
      frame.style.height = `${Math.max(FIT_MIN, h)}px`;
      const over = document.scrollingElement.scrollHeight - innerHeight;
      if (over > 0) frame.style.height = `${Math.max(FIT_MIN, h - over)}px`;
    }
    addEventListener('resize', fit);
    requestAnimationFrame(fit);
    /** 넓게 보기 — 든 것 칸(목록과 본문)이 창 전체를 덮는다. 다시 누르거나 Esc 로 제자리. 다른 항목·요약으로 가도 남는다 (사용자 2026-12-06) */
    const wide = el('button', { class: 'iwide', onclick: () => setWide(!s.wide) });
    function setWide(on) {
      s.wide = on;
      frame.classList.toggle('wide', on);
      wide.setAttribute('aria-pressed', String(on));
      wide.title = on ? '원래 크기 (Esc)' : '넓게 보기'; wide.setAttribute('aria-label', wide.title);
      wide.replaceChildren(expandIcon(on));
    }
    frame.addEventListener('keydown', (e) => { if (e.key === 'Escape' && s.wide && !e.defaultPrevented) { setWide(false); wide.focus(); } });
    setWide(!!s.wide);
    frame.append(el('div', { class: 'ibrowser' }, el('div', { class: 'isearch' }, search, wide), list), page);
    render();
    return frame;
  }

  function diagnostics(s, ins) {
    const entries = ins.parts.flatMap((part) => part.items.map((it) => ({ part, it })));
    const report = ins.problems;
    const errors = report.filter((p) => p.level === 'error');
    const warnings = report.filter((p) => p.level === 'warning');
    function source(p) {
      const entry = entries.find(({ it }) => forItem(p, it));
      return entry && el('button', { class: 'isourcelink', onclick: () => {
        s.tab = 'items'; s.query = ''; s.reading = true; s.selected = entry.it; s.open.add(`kind.${entry.it.kind}`);
        draw(); root.querySelector('.ireader h4')?.focus();
      } }, '항목 보기');
    }
    function severity(title, ps, level, open) {
      if (!ps.length) return null;
      return el('details', { class: 'iseverity', open }, el('summary', {}, el('strong', { class: level }, title), el('span', {}, `${ps.length}건`)),
        ...ps.map((p) => el('div', { class: 'ireportrow' }, problemMessage(p), el('div', { class: 'ifile' }, el('code', {}, p.file || '플러그인 전체'), source(p)))));
    }
    const lost = SHOWN.filter((h) => ins.lost[h]?.length);
    return el('div', { class: 'idiagnostics' }, report.length ?
      [severity('먼저 고칠 오류', errors, 'error', true), severity('확인할 경고', warnings, 'warning', !errors.length)] :
      el('p', { class: 'none' }, '발견된 오류와 경고가 없습니다.'),
      lost.length ? el('section', { class: 'icompat' }, el('h4', {}, '하네스별로 빠지는 항목'), ...lost.map((h) =>
        fold(s, `lost.${h}`, `${HARNESS[h]} · ${ins.lost[h].length}개`, el('ul', {}, ...ins.lost[h].map((x) => el('li', {}, x)))))) : null);
  }
  /** 적용 전 바꿈에 넣는다 — 저장된 값으로 돌아오면 뺀다. ctl 은 바꾼 입력 요소 (그 줄의 표시만 바꾼다) */
  function stage(s, key, v, saved, ctl) {
    if (v === saved) s.pending.delete(key); else s.pending.set(key, v);
    ctl.closest('.ln')?.classList.toggle('changed', s.pending.has(key));
    s.paintParts?.();
    bar?.paint();
  }

  /** 옵션 한 줄 — boolean 은 스위치, 나머지는 입력칸(Enter·포커스를 뗄 때 바꿈에 넣는다) */
  function option(r, o, off) {
    const s = of(r.name);
    const name = o.label ?? o.name, sub = o.label ? o.name : null;
    const saved = String(o.value ?? '');
    const v = s.pending.has(o.name) ? s.pending.get(o.name) : saved;
    const cls = s.pending.has(o.name) ? 'changed' : null;
    if (o.type === 'boolean') return line(name, sub, sw(v === 'true', off, (e) => stage(s, o.name, String(e.target.checked), saved, e.target), name), cls);
    const input = el('input', { type: o.type === 'number' ? 'number' : 'text', value: v, placeholder: `기본값 ${o.default}`, disabled: off, 'aria-label': name,
      onkeydown: (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = saved; stage(s, o.name, saved, saved, input); input.blur(); } },
      oninput: () => stage(s, o.name, input.value, saved, input) });
    return line(name, sub, input, cls);
  }

  draw();
  return { el: root, load };
}
