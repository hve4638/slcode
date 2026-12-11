// 에이전트 플러그인 관리 (ticket slcode-agent-plugin-ui) — `slcode plugin list` 가 보이는 것: 플러그인마다 호환 등급과 하네스별 빠지는 것, part 켜고 끄기(필수 part 는 잠금),
// 옵션 값, 든 것과 오류·경고(plugins.inspect). 바꾸는 것은 plugins.set·add·update 가 `slcode plugin set·add·update` 로 한다.
// export 와 마지막 빌드의 report.json 은 CLI(`slcode plugin export`·`list`)에만 있다 (사용자 2026-12-06).
// 시작 화면(start.js)에서만 연다 — 세션 화면에는 입구가 없다 (ticket slcode-agent-plugin-export-action, 사용자 2026-11-01: export 는 다른 하네스로 내보내는 일이라
// slcode 세션 사용자의 관심사가 아니다). 웹은 시작 화면 서버의 api/, superlite 카드는 카드가 `slcode start-page --call` 로 중계한다 — call(method, params) 만 다르다.
// 만들기·고치기 (ticket plugin-editor, 사용자 2026-12-11·12): 편집과 설치를 나눈다 — 저장은 원본 폴더만 쓰고(plugins.itemSave·itemAdd·itemRemove·manifest),
// 원본이 설치본과 다르면(row.edited) 머리 아래 띠에 검사(plugins.inspect — 원본 폴더를 본다)와 업데이트(검사에 오류가 있으면 실패)가 나온다. 고칠 곳은 든 것 탭의 항목 화면(시안 A),
// part·옵션은 설정 탭 아래. 원본 폴더가 없는 플러그인(GitHub·내장·사라진 폴더)은 복사해서 고친다(plugins.copy). 새로 만들기(plugins.new)는 설치까지.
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
function human(msg, verb = '업데이트') {
  if (/^cannot fetch: git is not installed/.test(msg)) return 'GitHub 에서 받으려면 이 PC 에 git 이 있어야 합니다.';
  if (/^cannot fetch .*(not found|could not read Username|Authentication failed|terminal prompts disabled)/i.test(msg)) return '저장소를 받지 못했습니다. 주소를 확인해 주세요. 비공개 저장소는 이 PC 의 git 에 로그인해 두어야 받을 수 있습니다.';
  if (/^no slcode-plugin\.json in .*\/agent-plugins\/fetch\//.test(msg)) return 'slcode-plugin.json 이 없습니다. 저장소 안의 폴더라면 주소 끝에 /tree/<브랜치>/<폴더> 를 붙입니다.';
  if (/^no slcode-plugin\.json in /.test(msg)) return '이 폴더에 slcode-plugin.json 이 없습니다.';
  const nf = /^no folder (.+?)(?: in https:\/\/\S+)?$/.exec(msg);
  if (nf) return `${nf[1]} 폴더가 없습니다.`;
  if (/^plugins\.add \{source/.test(msg) || /^plugins\.(new|copy) \{/.test(msg)) return '폴더는 / 나 ~ 로 시작하는 경로만 됩니다.';
  const ni = /^not installed: (\d+) error/.exec(msg);
  if (ni) return `오류 ${ni[1]}개가 있어 ${verb}하지 않았습니다.`;
  if (/ is not an empty folder$/.test(msg)) return '폴더가 비어 있지 않습니다.';
  if (/ is already installed/.test(msg)) return '같은 이름의 플러그인이 이미 설치되어 있습니다.';
  if (/: name must match /.test(msg)) return '이름은 영문·숫자로 시작하고 영문·숫자와 . _ - 만 씁니다.';
  if (/^name must match /.test(msg)) return '이름은 소문자·숫자·- 만 씁니다.';
  const ex = /^(.+) already exists$/.exec(msg);
  if (ex) return `이미 있습니다: ${ex[1]}`;
  if (/^not JSON: /.test(msg)) return `JSON 형식이 아닙니다. ${msg.slice(10)}`;
  return msg;
}
const HARNESS = { claude: 'Claude', codex: 'Codex' };
/** plugin inspect 의 항목 종류 (ticket plugin-inspect) */
const KIND = { skill: 'skill', instruction: '지시문', hook: '훅', command: '명령', mcp: 'MCP', flow: 'flow', agent: '서브에이전트', bin: 'bin', raw: 'raw', file: '그 밖의 파일' };
const SHOWN = ['claude', 'codex']; // slcode 가 띄우는 하네스 — gpt 하네스는 아직 없다
/** 새 항목의 종류 (agentEdit.addItem) — 명령 훅은 이름 대신 이벤트를 고른다 */
const NEW_KINDS = [['skill', 'skill'], ['instruction', '지시문'], ['hook', '훅 (ts)'], ['hookCommand', '명령 훅'], ['command', '명령'], ['mcp', 'MCP'], ['flow', 'flow'], ['agent', '서브에이전트']];
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionEnd']; // hookApi.HOOK_EVENTS
const ITEM_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/; // hookApi.COMMAND_NAME
const TARGET = { skill: (n) => `skills/${n}/SKILL.md`, instruction: (n) => `instructions/${n}.md`, hook: (n) => `hooks/${n}.ts 와 hooks/hooks.json 항목`, hookCommand: (e) => `hooks/hooks.json 의 ${e} 항목`,
  command: (n) => `commands/${n}/COMMAND.ts`, mcp: (n) => `.mcp.json 의 서버 ${n}`, flow: (n) => `flows/${n}/FLOW.yaml`, agent: (n) => `raw/claude/agents/${n}.md (Claude 만)` };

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
  /** 편집 (ticket plugin-editor) — editing(고치는 항목의 key·저장된 글)·draft(편집 칸의 글)·saved(항목 줄의 알림)·creating(새 항목 칸)·confirmDel·copying(복사할 폴더)·
   *  partAdd·optAdd(구성 고치기의 입력)·manifest(slcode-plugin.json 글 편집: null 이면 닫힘)·stale(마지막 검사 뒤에 고쳤다)·checked(띠의 검사·업데이트 결과) */
  const of = (name) => { if (!st.has(name)) st.set(name, { busy: null, err: null, notes: [], ins: undefined, tab: 'set', query: '', selected: null, reading: false, wide: false, open: new Set(), pending: new Map(), up: null,
    editing: null, draft: '', saved: null, creating: null, confirmDel: false, copying: null, partAdd: null, optAdd: null, manifest: null, stale: false, checked: null }); return st.get(name); };
  /** 새로 만들기 칸 (추가 화면 아래) — 폴더는 만들 곳(parent) 아래 이름 폴더 */
  const mk = { name: '', parent: '~/slcode-plugins', busy: false, err: null };

  async function load() {
    try { [rows, profiles] = await Promise.all([call('plugins.list').then((r) => r.plugins), call('profile.list').then((r) => r.profiles, () => null)]); error = null; }
    catch (e) { error = `플러그인 목록을 읽지 못했습니다: ${e.message}`; }
    draw();
  }
  /** 든 것과 오류 (ticket plugin-inspect) — 고른 플러그인을 처음 볼 때와 내용이 바뀐 뒤(추가·업데이트) 한 번. 임시 빌드·tsc 검사라 몇 초 걸린다 */
  async function inspect(name) {
    const s = of(name);
    s.ins = null; draw();
    try { s.ins = await call('plugins.inspect', { name }); s.stale = false; } catch (e) { s.ins = { error: e.message }; }
    if (s.selected && s.ins.parts) s.selected = s.ins.parts.flatMap((p) => p.items).find((it) => key(it) === key(s.selected)) ?? null; // 고른 항목을 새 결과에서 다시 잡는다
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
    if (r.changed) Object.assign(s, { ins: undefined }); // 고른 항목은 다시 읽은 결과에서 다시 잡는다 (inspect)
    onChange?.();
  }
  /** 업데이트 — 창은 --strict 로 부른다: 검사에 오류가 있으면 설치하지 않는다 (ticket plugin-editor, 사용자 2026-12-12). 실패하면 원본 폴더를 다시 검사해 오류를 보인다 */
  const update = (r) => act(r.name, '검사하고 업데이트하는 중', async (s) => {
    s.up = null; s.checked = null;
    try { landed(s, await call('plugins.update', { name: r.name }), r.version, false); }
    catch (e) { if (/^not installed: /.test(e.message)) void inspect(r.name); throw e; }
    s.checked = { msg: '업데이트했습니다. 새 세션부터 반영됩니다.', ok: true };
  });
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
    } catch (e) { add.busy = false; add.err = human(e.message, '설치'); draw(); }
  }
  // 꼴 (사용자 2026-10-31): 왼쪽은 플러그인 목록(이름·판·export), 오른쪽은 고른 플러그인의 자세한 내용. 둘은 각자 스크롤한다.
  // 등급은 머리줄에만 (사용자 2026-12-12 시안 A). 좁으면 목록과 상세를 오간다 (시안 B) — reading 이 참이면 상세
  let reading = false, drawn = null; // drawn: 마지막에 그린 상세 — 같으면 상세의 스크롤을 남긴다
  function draw() {
    if (rows && !rows.some((r) => r.name === sel)) sel = rows[0]?.name ?? null;
    const showAdd = add.open || (rows && !rows.length); // 빈 목록이면 처음부터 추가 화면
    const cur = showAdd ? null : rows?.find((r) => r.name === sel);
    const what = showAdd ? '+' : sel;
    const listTop = root.querySelector('.plist')?.scrollTop ?? 0;
    const detailTop = what === drawn ? root.querySelector('.pdetail')?.scrollTop ?? 0 : 0;
    drawn = what;
    const open = (fn) => () => { fn(); reading = true; draw(); };
    const list = el('nav', { class: 'plist' }, ...(rows ?? []).map((r) => el('button', { class: 'pitem', 'aria-current': !showAdd && r.name === sel ? 'true' : null, onclick: open(() => { sel = r.name; add.open = false; }) },
        el('span', { class: 'nm' }, r.name),
        el('span', { class: 'sub' }, [r.builtin ? '내장' : null, r.version, r.exports.length ? `export ${r.exports.map((h) => HARNESS[h]).join('·')}` : null].filter(Boolean).join(' · ')))),
      rows && !rows.length ? el('p', { class: 'none' }, '설치한 플러그인이 없습니다') : null,
      !rows && !error ? el('p', { class: 'none' }, '읽는 중…') : null,
      rows ? el('button', { class: 'add', 'aria-current': showAdd ? 'true' : null, onclick: open(() => { add.open = true; }) }, plus(), '플러그인 추가') : null);
    const detail = el('div', { class: 'pdetail' },
      el('button', { class: 'pback', onclick: () => { reading = false; draw(); root.querySelector('.plist [aria-current]')?.focus(); } }, '‹ 목록'),
      error ? el('p', { class: 'err' }, error) : null,
      showAdd ? addForm() : null,
      cur ? plugin(cur) : null,
      cur ? applyBar(cur.name) : null);
    root.classList.toggle('reading', reading);
    root.replaceChildren(list, detail, langMenu.el);
    list.scrollTop = listTop; detail.scrollTop = detailTop;
  }
  /** 추가 화면 — 칸 하나와 추가 단추. 실패 사유는 칸 아래 */
  function addForm() {
    const btn = el('button', { class: 'solid', disabled: add.busy || !add.draft.trim(), onclick: () => void submit() }, add.busy ? '추가하는 중…' : '추가');
    const inp = el('input', { placeholder: '폴더 경로 또는 GitHub 주소', 'aria-label': '폴더 경로 또는 GitHub 주소', spellcheck: 'false', value: add.draft, disabled: add.busy,
      oninput: () => { add.draft = inp.value; btn.disabled = !add.draft.trim(); }, onkeydown: (e) => { if (e.key === 'Enter') void submit(); } });
    if (!add.busy) queueMicrotask(() => { if (inp.isConnected) { inp.focus(); inp.setSelectionRange(add.draft.length, add.draft.length); } });
    return el('div', {}, el('section', { class: 'addform' }, el('h3', {}, '플러그인 추가'), el('div', { class: 'row' }, inp, btn), add.err ? el('p', { class: 'err' }, add.err) : null),
      createForm());
  }
  /** 새로 만들기 (ticket plugin-editor) — 이름과 만들 곳. 빈 플러그인(slcode-plugin.json 과 part main)을 만들고 설치까지 한 뒤 든 것 탭을 연다 */
  function createForm() {
    const dirOf = () => `${mk.parent.trim().replace(/[\\/]+$/, '')}/${mk.name.trim()}`;
    const go = async () => {
      if (mk.busy || !mk.name.trim() || !mk.parent.trim()) return;
      mk.busy = true; mk.err = null; draw();
      try {
        const r = await call('plugins.new', { dir: dirOf() });
        Object.assign(mk, { name: '', busy: false });
        add.open = false; sel = r.name;
        Object.assign(of(r.name), { tab: 'items', up: { msg: '만들었습니다', ok: true } });
        await load();
      } catch (e) { mk.busy = false; mk.err = human(e.message); draw(); }
    };
    const hint = el('p', { class: 'note' });
    const btn = el('button', { class: 'solid', onclick: () => void go() }, mk.busy ? '만드는 중…' : '만들기');
    const paint = () => { btn.disabled = mk.busy || !mk.name.trim() || !mk.parent.trim(); hint.textContent = mk.name.trim() ? `${dirOf()} 에 만들고 설치합니다.` : '빈 플러그인(slcode-plugin.json 과 part main)을 만들고 바로 설치합니다.'; };
    const keys = (e) => { if (e.key === 'Enter') void go(); };
    const name = el('input', { placeholder: '이름', 'aria-label': '새 플러그인 이름', spellcheck: 'false', value: mk.name, disabled: mk.busy, oninput: () => { mk.name = name.value; paint(); }, onkeydown: keys });
    const parent = el('input', { placeholder: '만들 곳', 'aria-label': '만들 곳', spellcheck: 'false', value: mk.parent, disabled: mk.busy, oninput: () => { mk.parent = parent.value; paint(); }, onkeydown: keys });
    paint();
    return el('section', { class: 'addform mkform' }, el('h3', {}, '새로 만들기'),
      el('div', { class: 'row' }, name, parent, btn), hint, mk.err ? el('p', { class: 'err' }, mk.err) : null);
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
    // 내장 플러그인은 창에서 바꾸지 않는다 — 스위치 대신 상태만 (사용자 2026-12-12)
    const lines = r.parts.map((p) => line(p.name, [p.required ? '필수' : null, p.addon ? `애드온 ${p.addon}` : null, p.when ? `조건 ${p.when}` : null].filter(Boolean).join(' · ') || null, // 조건은 세션마다 본다 — 스위치는 사용자 설정 (ticket slcode-agent-plugin-part-when)
      r.builtin ? el('span', { class: 'state' }, p.on ? '켜짐' : '꺼짐')
      : sw(switched(p), off || p.required, (e) => stage(s, p.name, e.target.checked ? 'on' : 'off', p.on ? 'on' : 'off', e.target), p.name), s.pending.has(p.name) ? 'changed' : null));
    s.paintParts = () => r.parts.forEach((p, i) => {
      const blocked = !p.needs.every((t) => alive(spec.get(t)));
      lines[i].classList.toggle('blocked', blocked);
      const input = lines[i].querySelector('input');
      if (input) input.disabled = off || p.required || blocked;
    });
    if (!r.builtin) r.parts.forEach((p, i) => { if (!p.required) dflt(s, lines[i], { key: p.name, def: p.default ? 'on' : 'off', cur: () => (switched(p) ? 'on' : 'off'), label: (v) => (v === 'on' ? '켜짐' : '꺼짐'),
      set: (v) => { const input = lines[i].querySelector('input'); input.checked = v === 'on'; stage(s, p.name, v, p.on ? 'on' : 'off', input); }, off }); });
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
    const s = of(r.name); s.row = r;
    // 내장 플러그인(ticket slcode-builtin-orchestrate)은 설치하지 않아 업데이트·설정·export 가 없다 — 보기만, 켜고 끄기는 프로필 화면
    const off = !!s.busy || !!r.builtin;
    if (s.ins === undefined) queueMicrotask(() => { if (s.ins === undefined) inspect(r.name); });
    const head = el('header', {}, el('h3', {}, r.name), el('span', { class: 'ver' }, r.version),
      gradeBadge(r),
      s.busy ? el('span', { class: 'busy' }, `${s.busy}…`) : null);
    s.dflts = []; // 기본값 표시 (dflt) — 설정 탭을 그릴 때마다 다시 모은다
    const settings = () => [
      profilesOf(r),
      // 출처와 업데이트 (ticket slcode-plugin-manager-add) — 주소면 다시 받고 폴더면 다시 복사한다. 실리는 프로필과 함께 설정 탭 맨 위 (사용자 2026-12-06: 든 것 칸에 높이를 더 주려고 머리에서 뺐다)
      r.builtin ? el('div', { class: 'src' }, el('span', {}, '출처'), el('span', {}, 'slcode 내장. 켜고 끄기는 프로필 창에서 합니다.'))
      : el('div', { class: 'src' }, el('span', {}, '출처'), el('code', { title: r.source }, r.source),
        s.up?.msg ? el('span', { class: s.up.ok ? 'ok' : null }, s.up.msg) : null,
        el('button', { disabled: off, onclick: () => update(r) }, '업데이트')),
      r.builtin ? null : el('p', { class: 'note' }, '바꾼 설정은 새 세션부터 적용됩니다.'),
      r.parts.length ? el('div', { class: 'grp' }, el('h4', {}, 'part'), ...partLines(r, s, off)) : null,
      // 애드온 (ticket slcode-plugin-addon) — 켜고 끄는 단위가 아니라 스위치가 없다. part 는 위 목록에 함께 있다. 빠진 것은 사유를 보인다
      r.addons.length ? el('div', { class: 'grp' }, el('h4', {}, '애드온'), ...r.addons.map((a) => line(a.name, a.on ? a.version : `${a.version} · 빠짐: ${a.why}`, null, a.on ? null : 'blocked'))) : null,
      r.options.length ? el('div', { class: 'grp' }, el('h4', {}, '옵션'), ...r.options.map((o) => option(r, o, off))) : null,
      r.editable ? manifestEditor(r, s) : null];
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
    if (!r.editable && s.tab !== 'probs') main.unshift(copyBox(r, s));
    const band = editedBand(r, s);
    return el('section', { class: 'plug' }, head, band, nav, ...main,
      s.notes.length ? el('ul', { class: 'warns' }, ...s.notes.map((x) => el('li', {}, x))) : null,
      s.err && !band ? el('p', { class: 'err' }, s.err) : null);
  }

  // ---- 든 것과 오류 (ticket plugin-inspect)
  const forItem = (p, it) => p.file && (p.file === it.file || it.file.startsWith(`${p.file}/`));
  const back = (label, onclick) => el('button', { class: 'iback', onclick }, '‹ ', label);
  function problemTitle(msg) {
    if (msg.includes('is not a valid JSON object')) return 'JSON 형식이 아닙니다.';
    if (/^Could not resolve /.test(msg)) return '파일을 찾을 수 없습니다.';
    if (msg.includes('does not exist in the built plugin')) return '참조한 파일이 빌드 결과에 없습니다.';
    if (msg.includes('unknown key ')) return '설정에 알 수 없는 키가 있습니다.';
    if (msg.includes('no boolean option ')) return '조건에 쓰인 옵션이 없습니다.';
    if (msg.startsWith('overrides ')) return '다른 part의 파일을 덮어씁니다.';
    if (msg.startsWith('not executable:')) return '실행 권한이 없습니다.';
    if (msg.startsWith('no description:')) return '설명이 비어 있습니다.';
    if (msg.startsWith('Claude does not load a subagent without')) return '서브에이전트에 이름과 설명이 필요합니다.';
    if (/compat must be "claude"/.test(msg)) return '명령 훅에는 "compat": "claude" 가 있어야 합니다.';
    if (/description 이 비었습니다/.test(msg)) return '명령 설명이 비어 있습니다.';
    if (/^line \d+: Property .* does not exist/.test(msg)) return '이 타입에는 없는 속성입니다.';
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
      itemActions(s, it),
      s.editing?.key === key(it) ? editor(s, it) : source(it),
      ...['error', 'warning'].flatMap((lv) => {
        const issues = problems.filter((p) => p.level === lv);
        return issues.length ? [el('section', { class: 'iissues' }, el('h5', { class: lv }, `${lv === 'error' ? '오류' : '경고'} ${issues.length}`), ...issues.map(problemMessage),
          s.stale ? el('p', { class: 'note' }, '고치기 전 결과입니다. 위에서 다시 검사합니다.') : null)] : [];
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
      if (!leaveEditor(s)) return;
      s.selected = entry?.it ?? null; s.reading = true; s.creating = null;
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
        entries.length ? null : el('p', { class: 'none' }, s.row?.editable ? '등록된 항목이 없습니다. 아래에서 새 항목을 만듭니다.' : '등록된 항목이 없습니다.'));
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
        s.creating ? createItem(s, ins) : cur ? reader(s, cur.it, cur.part, ins) : overview());
    }
    /** 칸의 높이 = 상세 칸(.pdetail, 스크롤하는 곳)의 아래 끝 - 칸 위의 내용 - 그래도 넘치는 만큼(칸 아래 내용). 아주 낮으면 FIT_MIN 을 지키고 상세가 스크롤한다.
     *  다시 그려 떨어진 칸은 다음 resize 에 듣기를 그만둔다 */
    function fit() {
      if (!frame.isConnected) { removeEventListener('resize', fit); return; }
      const box = frame.closest('.pdetail');
      const h = box.getBoundingClientRect().bottom - parseFloat(getComputedStyle(box).paddingBottom) - frame.getBoundingClientRect().top;
      frame.style.height = `${Math.max(FIT_MIN, h)}px`;
      const over = box.scrollHeight - box.clientHeight;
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
    frame.append(el('div', { class: 'ibrowser' }, el('div', { class: 'isearch' }, search, wide), list,
      s.row?.editable ? el('button', { class: 'inew', onclick: () => { if (!leaveEditor(s)) return; s.creating = { kind: 'skill', name: '', event: 'Stop', part: ins.parts[0].name }; s.reading = true; render(); } }, plus(), '새 항목') : null), page);
    render();
    return frame;
  }

  // ---- 만들기·고치기 (ticket plugin-editor, 시안 A) — 저장은 원본 폴더만, 반영은 띠의 업데이트
  /** 항목의 정체 — 한 파일에 여럿이 든 항목은 at 까지 */
  const key = (it) => `${it.file}#${it.at ? JSON.stringify(it.at) : it.name}`;
  /** 저장하지 않은 편집이 있으면 묻고, 떠나도 되면 참 */
  function leaveEditor(s) {
    if (s.editing && s.draft !== s.editing.text && !confirm('저장하지 않은 내용을 버릴까요?')) return false;
    s.editing = null; s.confirmDel = false;
    return true;
  }
  /** 원본을 고친 뒤 — 검사 결과는 고치기 전의 것이 되고, 목록의 edited(띠)를 다시 읽는다 */
  const touched = (s) => { s.stale = true; s.checked = null; };
  function itemActions(s, it) {
    if (!s.row?.editable || s.editing) return null;
    const what = it.at ? `${it.file} 에서 이 항목을 뺍니다.` : /\/(SKILL\.md|COMMAND\.(ts|js)|FLOW\.ya?ml)$/.test(it.file) ? `${it.file.replace(/\/[^/]+$/, '/')} 폴더를 지웁니다.` : `지울 파일: ${it.file}`;
    if (s.confirmDel) return el('div', { class: 'iacts confirm' }, el('span', {}, what),
      el('button', { class: 'danger', onclick: () => act(s.row.name, '지우는 중', async () => {
        await call('plugins.itemRemove', { name: s.row.name, file: it.file, at: it.at ?? null });
        Object.assign(s, { confirmDel: false, selected: null, reading: false, ins: undefined }); touched(s); // 위치(at)가 당겨질 수 있어 다시 읽는다
      }) }, '지우기'),
      el('button', { onclick: () => { s.confirmDel = false; draw(); } }, '취소'));
    return el('div', { class: 'iacts' },
      s.saved?.key === key(it) ? el('span', { class: 'saved' }, s.saved.msg) : el('span', {}),
      it.truncated ? null : el('button', { onclick: () => { s.editing = { key: key(it), text: it.text ?? '' }; s.draft = it.text ?? ''; s.saved = null; draw(); queueMicrotask(() => root.querySelector('.ieditor textarea')?.focus()); } }, '고치기'),
      el('button', { class: 'ghost', onclick: () => { s.confirmDel = true; draw(); } }, '지우기'));
  }
  /** 고정폭 편집 칸 — Tab 은 두 칸, Ctrl+S 는 저장. 글에 맞춰 높이를 늘린다 */
  function textarea(value, oninput, onsave) {
    const t = el('textarea', { spellcheck: 'false', 'aria-label': '파일 내용', oninput: () => { oninput(t.value); fit(); },
      onkeydown: (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); onsave(); }
        if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end'); oninput(t.value); }
      } });
    t.value = value;
    const fit = () => { t.style.height = 'auto'; t.style.height = `${Math.max(200, t.scrollHeight + 4)}px`; };
    requestAnimationFrame(fit);
    return t;
  }
  function editor(s, it) {
    const save = () => act(s.row.name, '저장하는 중', async () => {
      await call('plugins.itemSave', { name: s.row.name, file: it.file, text: s.draft, at: it.at ?? null });
      it.text = s.draft;
      if (/\.md$/.test(it.file)) { const d = /^description:[ \t]*(.*)$/m.exec(s.draft.split(/\n---\s*\n/)[0] ?? ''); if (d) it.description = d[1].trim().replace(/^(['"])(.*)\1$/, '$2') || null; }
      s.editing = null; s.saved = { key: key(it), msg: '저장했습니다' }; touched(s);
    });
    return el('div', { class: 'ieditor' },
      el('div', { class: 'isrchead' }, el('code', {}, it.at ? `${it.file} · ${it.name}` : it.file),
        el('button', { onclick: () => { if (leaveEditor(s)) draw(); } }, '취소'),
        el('button', { class: 'solid', disabled: !!s.busy, onclick: save }, s.busy ? `${s.busy}…` : '저장')),
      textarea(s.draft, (v) => { s.draft = v; }, save),
      el('p', { class: 'note' }, '원본 폴더에만 저장됩니다(Ctrl+S). 세션에는 업데이트로 반영합니다.'));
  }
  /** 새 항목 칸 — 종류·이름(명령 훅은 이벤트)·part. 만들면 그 항목의 편집기를 연다 */
  function createItem(s, ins) {
    const c = s.creating;
    const isEvent = c.kind === 'hookCommand';
    const go = () => {
      if (s.busy || (!isEvent && !ITEM_NAME.test(c.name))) return;
      void act(s.row.name, '만드는 중', async () => {
        const made = await call('plugins.itemAdd', { name: s.row.name, part: c.part, kind: c.kind, item: isEvent ? c.event : c.name });
        const it = { kind: made.kind, name: made.name, description: null, detail: null, file: made.file, only: c.kind === 'agent' ? 'claude' : null, text: made.text, ...(made.at ? { at: made.at } : {}) };
        ins.parts.find((p) => p.name === c.part).items.push(it);
        Object.assign(s, { creating: null, selected: it, reading: true, editing: { key: key(it), text: it.text }, draft: it.text, saved: null });
        s.open.add(`kind.${it.kind}`); touched(s);
        queueMicrotask(() => root.querySelector('.ieditor textarea')?.focus());
      });
    };
    const hint = el('p', { class: 'note' });
    const make = el('button', { class: 'solid', onclick: go }, '만들기');
    const paint = () => {
      const ok = isEvent || ITEM_NAME.test(c.name);
      make.disabled = !ok || !!s.busy;
      hint.textContent = !isEvent && c.name && !ok ? '이름은 소문자·숫자·- 로 씁니다.' : `만들 항목: ${c.part}/${TARGET[c.kind](isEvent ? c.event : c.name || '<이름>')}`;
    };
    const name = isEvent
      ? el('select', { 'aria-label': '이벤트', onchange: (e) => { c.event = e.target.value; paint(); } }, ...HOOK_EVENTS.map((ev) => el('option', { value: ev, selected: ev === c.event }, ev)))
      : el('input', { placeholder: '이름 (소문자·숫자·-)', 'aria-label': '새 항목 이름', spellcheck: 'false', value: c.name, oninput: (e) => { c.name = e.target.value; paint(); },
        onkeydown: (e) => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { s.creating = null; draw(); } } });
    paint();
    if (!isEvent) queueMicrotask(() => { if (name.isConnected && document.activeElement?.tagName !== 'INPUT') name.focus(); });
    return el('article', { class: 'icreate', 'aria-label': '새 항목' },
      el('h4', { tabindex: '-1' }, '새 항목'),
      el('div', { class: 'kinds', role: 'radiogroup', 'aria-label': '종류' }, ...NEW_KINDS.map(([k, label]) => el('button', { role: 'radio', 'aria-checked': String(c.kind === k), onclick: () => { c.kind = k; draw(); } }, label))),
      el('div', { class: 'row' }, name,
        ins.parts.length > 1 ? el('select', { 'aria-label': 'part', onchange: (e) => { c.part = e.target.value; paint(); } }, ...ins.parts.map((p) => el('option', { value: p.name, selected: p.name === c.part }, `part ${p.name}`))) : null,
        make, el('button', { onclick: () => { s.creating = null; draw(); } }, '취소')),
      hint);
  }
  /** 구성 고치기 — part·옵션을 더하고 빼고, 그 밖의 칸(판·required·when·env)은 slcode-plugin.json 을 글로. 플러그인을 만드는 사람만 쓰므로 접어 둔다 (사용자 2026-12-12 시안 B).
   *  목록은 원본 폴더의 검사 결과(s.ins)다 — 위의 스위치는 설치본 기준이라 아직 설치하지 않은 바꿈이 보이지 않는다 */
  function manifestEditor(r, s) {
    const change = (label, op) => act(r.name, label, async () => { await call('plugins.manifest', { name: r.name, ...op }); Object.assign(s, { partAdd: null, optAdd: null, ins: undefined }); touched(s); });
    const src = s.ins?.parts ? s.ins : null;
    const box = (...kids) => fold(s, 'medit', '구성 고치기 (원본 폴더)', el('div', { class: 'grp medit' }, ...kids));
    if (!src) return box(el('p', { class: 'note' }, s.ins?.error ? `원본 폴더를 읽지 못했습니다. ${s.ins.error}` : '원본 폴더를 읽는 중…'));
    const own = src.parts.filter((p) => !p.addon);
    const partAdd = s.partAdd === null ? el('button', { class: 'madd', onclick: () => { s.partAdd = ''; draw(); } }, plus(), 'part 추가')
      : el('div', { class: 'mrow' },
        el('input', { placeholder: 'part 이름', 'aria-label': '새 part 이름', spellcheck: 'false', value: s.partAdd, oninput: (e) => { s.partAdd = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter' && s.partAdd.trim()) change('part 를 추가하는 중', { addPart: s.partAdd.trim() }); } }),
        el('button', { class: 'solid', onclick: () => s.partAdd.trim() && change('part 를 추가하는 중', { addPart: s.partAdd.trim() }) }, '추가'),
        el('button', { onclick: () => { s.partAdd = null; draw(); } }, '취소'));
    const o = s.optAdd;
    const optAdd = !o ? el('button', { class: 'madd', onclick: () => { s.optAdd = { name: '', type: 'boolean', default: '', label: '' }; draw(); } }, plus(), '옵션 추가')
      : el('div', { class: 'mrow' },
        el('input', { placeholder: '옵션 이름', 'aria-label': '옵션 이름', spellcheck: 'false', value: o.name, oninput: (e) => { o.name = e.target.value; } }),
        el('select', { 'aria-label': '꼴', onchange: (e) => { o.type = e.target.value; } }, ...['boolean', 'string', 'number'].map((t) => el('option', { value: t, selected: o.type === t }, t))),
        el('input', { placeholder: '기본값 (선택)', 'aria-label': '기본값', value: o.default, oninput: (e) => { o.default = e.target.value; } }),
        el('input', { placeholder: '표시 이름 (선택)', 'aria-label': '표시 이름', value: o.label, oninput: (e) => { o.label = e.target.value; } }),
        el('button', { class: 'solid', onclick: () => {
          if (!o.name.trim()) return;
          const d = o.default.trim() === '' ? undefined : o.type === 'boolean' ? o.default.trim() === 'true' : o.type === 'number' ? Number(o.default) : o.default;
          change('옵션을 추가하는 중', { addOption: { name: o.name.trim(), type: o.type, ...(d !== undefined ? { default: d } : {}), ...(o.label.trim() ? { label: o.label.trim() } : {}) } });
        } }, '추가'),
        el('button', { onclick: () => { s.optAdd = null; draw(); } }, '취소'));
    const m = s.manifest;
    const text = m ? el('div', { class: 'ieditor' },
      el('div', { class: 'isrchead' }, el('code', {}, 'slcode-plugin.json'),
        el('button', { onclick: () => { if (m.draft === m.text || confirm('저장하지 않은 내용을 버릴까요?')) { s.manifest = null; draw(); } } }, '취소'),
        el('button', { class: 'solid', disabled: !!s.busy, onclick: () => act(r.name, '저장하는 중', async () => { await call('plugins.itemSave', { name: r.name, file: 'slcode-plugin.json', text: m.draft }); Object.assign(s, { manifest: null, ins: undefined }); touched(s); }) }, '저장')),
      textarea(m.draft, (v) => { m.draft = v; }, () => {}))
      : el('button', { class: 'madd', onclick: () => act(r.name, '읽는 중', async () => { const { text: t } = await call('plugins.manifest', { name: r.name }); s.manifest = { text: t, draft: t }; }) }, 'slcode-plugin.json 고치기');
    return box(
      el('p', { class: 'note' }, '원본 폴더의 slcode-plugin.json 을 고칩니다. 세션에는 업데이트로 반영합니다.'),
      ...own.map((p) => line(p.name, p.required ? '필수' : null,
        own.length > 1 ? el('button', { class: 'ghost', disabled: !!s.busy, onclick: () => confirm(`${p.name} part 와 그 폴더를 지울까요?`) && change('part 를 지우는 중', { removePart: p.name }) }, '지우기') : null)),
      partAdd,
      ...src.options.map((op) => line(op.label ?? op.name, `${op.name} · ${op.type} · 기본 ${JSON.stringify(op.default)}`, el('button', { class: 'ghost', disabled: !!s.busy, onclick: () => change('옵션을 지우는 중', { removeOption: op.name }) }, '지우기'))),
      optAdd, text);
  }
  /** 기본값(slcode-plugin.json 의 default)과 다른 값의 표시와 되돌리기 (사용자 2026-12-12 시안 A: 줄마다 ↺) — 되돌리기는 기본값을 적용 전 바꿈에 넣는다 */
  function dflt(s, ln, d) {
    d.mark = el('span', { class: 'dflt' });
    d.btn = el('button', { class: 'reset', title: '기본값으로', 'aria-label': '기본값으로', disabled: d.off, onclick: () => d.set(d.def) }, '↺');
    ln.querySelector('.nm').append(d.mark);
    ln.insertBefore(d.btn, ln.lastChild);
    s.dflts.push(d);
    paintDefault(d);
  }
  function paintDefault(d) {
    const diff = d.cur() !== d.def;
    d.mark.textContent = diff ? `기본 ${d.label(d.def)}` : '';
    d.mark.hidden = d.btn.hidden = !diff;
  }
  /** 머리줄의 등급 (사용자 2026-12-12 시안 A: 목록에서는 뺀다). 설치 폴더를 읽지 못하면 값이 없어 감춘다.
   *  partial 은 마우스·초점을 두면 이유(하네스별로 빠지는 것)를 띄운다 (시안 A) */
  function gradeBadge(r) {
    if (!r.grade) return null;
    if (r.grade === 'full') return el('span', { class: 'grade full' }, 'full');
    const lost = SHOWN.filter((h) => r.lost[h]?.length);
    return el('span', { class: 'gtip', tabindex: '0' }, el('span', { class: 'grade partial' }, 'partial'),
      el('div', { class: 'gpop', role: 'tooltip' }, el('p', {}, '하네스 전용 부분(raw/)이 있어 일부 하네스에서 빠집니다.'),
        ...lost.map((h) => el('div', {}, el('strong', {}, `${HARNESS[h]} 에서 빠짐`), el('ul', {}, ...r.lost[h].map((x) => el('li', {}, x)))))));
  }
  /** 원본 폴더가 없는 플러그인 — 복사본을 만들어 고친다 (사용자 2026-12-11). 복사한 폴더로 다시 설치하고 그 뒤 업데이트는 그 폴더에서 */
  function copyBox(r, s) {
    const why = r.builtin ? 'slcode 내장 플러그인이라 고칠 원본 폴더가 없습니다.' : /^https?:\/\//.test(r.source) ? 'GitHub 에서 받은 플러그인이라 고칠 원본 폴더가 없습니다.' : `원본 폴더가 없습니다: ${r.source}`;
    if (!s.copying) return el('div', { class: 'copybox' }, el('span', {}, why), el('button', { disabled: !!s.busy, onclick: () => { s.copying = { dir: `~/slcode-plugins/${r.name}` }; draw(); } }, '복사해서 고치기'));
    const inp = el('input', { 'aria-label': '복사할 폴더', spellcheck: 'false', value: s.copying.dir, oninput: () => { s.copying.dir = inp.value; } });
    return el('div', { class: 'copybox open' },
      el('p', {}, r.builtin ? '이 폴더로 복사해 설치합니다. 복사본이 내장판 대신 쓰이고, 지우면 원래대로 돌아옵니다.' : '이 폴더로 복사해 다시 설치합니다. 이후 업데이트도 여기서 합니다.'),
      el('div', { class: 'mrow' }, inp,
        el('button', { class: 'solid', disabled: !!s.busy, onclick: () => act(r.name, '복사하는 중', async () => { await call('plugins.copy', { name: r.name, dir: s.copying.dir.trim() }); Object.assign(s, { copying: null, ins: undefined, up: { msg: '복사본으로 바꿨습니다', ok: true } }); }) }, '복사'),
        el('button', { onclick: () => { s.copying = null; draw(); } }, '취소')));
  }
  /** 고친 내용이 설치되지 않았을 때의 띠 — 검사(dry-run: 원본 폴더를 임시로 빌드해 본다)와 업데이트(검사에 오류가 있으면 실패) */
  function editedBand(r, s) {
    if (!r.editable || (!r.edited && !s.checked && !s.err)) return null;
    const check = async () => {
      if (s.busy) return;
      s.busy = '검사하는 중'; s.err = null; s.checked = null; draw();
      await inspect(r.name);
      s.busy = null;
      const e = s.ins?.problems?.filter((p) => p.level === 'error').length ?? 0, w = (s.ins?.problems?.length ?? 0) - e;
      s.checked = s.ins?.error ? { msg: `검사하지 못했습니다. ${s.ins.error}`, bad: true } : { msg: e ? `오류 ${e} · 경고 ${w} (업데이트 불가)` : `오류 없음 · 경고 ${w}`, bad: e > 0 };
      draw();
    };
    const probs = s.tab !== 'probs' && (s.checked?.bad || /하지 않았습니다\.$/.test(s.err ?? '')) ? el('button', { class: 'link', onclick: () => { s.tab = 'probs'; draw(); } }, '오류·경고 보기') : null;
    return el('div', { class: `eband${r.edited ? '' : ' done'}` },
      r.edited ? el('span', { class: 'what' }, '고친 내용이 아직 반영되지 않았습니다.') : null,
      s.checked ? el('span', { class: s.checked.bad ? 'errtxt' : 'oktxt' }, s.checked.msg) : null,
      r.edited ? el('button', { disabled: !!s.busy, onclick: check }, s.busy === '검사하는 중' ? '검사하는 중…' : '검사') : null,
      r.edited ? el('button', { class: 'solid', disabled: !!s.busy, onclick: () => update(r) }, s.busy === '검사하고 업데이트하는 중' ? '업데이트하는 중…' : '업데이트') : null,
      s.err ? el('span', { class: 'errtxt full' }, s.err) : null,
      probs);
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
      [severity('오류', errors, 'error', true), severity('경고', warnings, 'warning', !errors.length)] :
      el('p', { class: 'none' }, '오류와 경고가 없습니다.'),
      lost.length ? el('section', { class: 'icompat' }, el('h4', {}, '하네스별로 빠지는 항목'), ...lost.map((h) =>
        fold(s, `lost.${h}`, `${HARNESS[h]} · ${ins.lost[h].length}개`, el('ul', {}, ...ins.lost[h].map((x) => el('li', {}, x)))))) : null);
  }
  /** 적용 전 바꿈에 넣는다 — 저장된 값으로 돌아오면 뺀다. ctl 은 바꾼 입력 요소 (그 줄의 표시만 바꾼다) */
  function stage(s, key, v, saved, ctl) {
    if (v === saved) s.pending.delete(key); else s.pending.set(key, v);
    ctl.closest('.ln')?.classList.toggle('changed', s.pending.has(key));
    s.paintParts?.();
    s.dflts?.forEach(paintDefault);
    bar?.paint();
  }

  /** 옵션 한 줄 — boolean 은 스위치, 나머지는 입력칸(Enter·포커스를 뗄 때 바꿈에 넣는다) */
  function option(r, o, off) {
    const s = of(r.name);
    const name = o.label ?? o.name, sub = o.label ? o.name : null;
    const saved = String(o.value ?? '');
    const v = s.pending.has(o.name) ? s.pending.get(o.name) : saved;
    const cls = s.pending.has(o.name) ? 'changed' : null;
    const input = o.type === 'boolean' ? sw(v === 'true', off, (e) => stage(s, o.name, String(e.target.checked), saved, e.target), name)
      : el('input', { type: o.type === 'number' ? 'number' : 'text', value: v, placeholder: `기본값 ${o.default}`, disabled: off, 'aria-label': name,
        onkeydown: (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = saved; stage(s, o.name, saved, saved, input); input.blur(); } },
        oninput: () => stage(s, o.name, input.value, saved, input) });
    const ln = line(name, sub, input, cls);
    if (o.default !== undefined) dflt(s, ln, { key: o.name, def: String(o.default), cur: () => (s.pending.has(o.name) ? s.pending.get(o.name) : saved),
      label: (x) => (o.type === 'boolean' ? (x === 'true' ? '켜짐' : '꺼짐') : x === '' ? '빈 값' : x),
      set: (x) => { if (o.type === 'boolean') input.checked = x === 'true'; else input.value = x; stage(s, o.name, x, saved, input); }, off });
    return ln;
  }

  draw();
  return { el: root, load };
}
