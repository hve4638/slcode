// 세션 구성 (ticket slcode-sidebar-revamp, 사용자 결정 2026-11-26) — 사이드바의 한 줄을 누르면 뜨는 창. 이 세션의 모델이 무엇을 받는지와 각 기능이 어디서 왔는지를 보인다.
// 위의 일곱 탭: 세션(지금 상태만 보이는 읽기 전용 요약, 창을 열면 먼저 — ticket slcode-session-config-session-tab) | 프롬프트(system prompt 조각, 보내는 순서대로 — 2026-11-30 지시문에서 이름만 바꿈) | 컨텍스트 파일(대화에 실린 지침 파일) | 도구(도구·서브에이전트·훅) | 스킬 | 플러그인(에이전트 플러그인을 이 세션만 켜고 끄기, Claude Code 플러그인) | 고급 설정(켜고 끄는 항목 — 세션 탭에서 옮김, 사용자 2026-12-01).
// 왼쪽은 목록, 오른쪽은 고른 줄의 정보. 줄 끝의 출처를 누르면 그 출처의 것만 남는다(플러그인이 무엇을 넣었나도 이것으로).
// system prompt 글은 session.promptPreview (core 가 Claude Code 를 가짜 API 에 한 번 돌려 받는다 — 몇 초, 요금 없음), 출처·지시 파일은 세션 기록, 스킬 원문은 file.get, 스킬 하위 파일은 file.list.
// Claude Code 내장 스킬·도구·서브에이전트는 원문이 Claude Code 안에 있어 이름만, 한 줄로 접는다. 쓰는 프롬프트 고르기·에이전트 플러그인 다시 싣기·MCP 다시 연결은 그 줄의 정보에 app.js 가 만든 조각(parts)을 넣는다.
import { closeOnBackdrop, glyph } from './settings.js';
import { translateButton } from './translate.js';
import { blockTag, ctxSplit, ctxTag, mcpTag, splitHeads, styleFile, tagOf, vendorTag } from './origin.js';
// 요약과 세션 구성에서 같은 항목을 연다. 원문은 고른 파일만 기존 file.get으로 읽는다.
export const contextKey = (f) => 'm' + f.path;
export const contextName = (f) => f.path.split(/[\\/]/).pop();
export const contextSource = (f) => f.inferred ? 'Codex 경로 추정' : ({ claude: 'Claude', codex: 'Codex', slcode: 'slcode' })[f.via];
const contextNote = (f) => f.inferred ? 'Codex가 합쳐 기록한 지침과 파일 내용을 대조해 경로를 추정했습니다.'
  : f.via === 'slcode' ? '대화에 기록된 지침이 slcode가 준비한 글과 일치합니다.' : 'Claude의 대화 기록에 첨부된 경로입니다.';

// 폴더 이름도 같으면 구분되는 상위 폴더까지 보인다.
export function contextFolders(files) {
  const dirs = files.map((f) => f.path?.split(/[\\/]/).slice(0, -1) ?? []);
  return dirs.map((parts, i) => {
    if (!parts.length) return '경로 미확인';
    let n = 1;
    while (n < parts.length && dirs.some((d, j) => i !== j && contextName(files[i]) === contextName(files[j]) && d.slice(-n).join('/') === parts.slice(-n).join('/'))) n++;
    return parts.slice(-n).join('/') || '/';
  });
}

const TABS = [['session', '세션'], ['prompt', '프롬프트'], ['memory', '컨텍스트 파일'], ['tool', '도구'], ['skill', '스킬'], ['plug', '플러그인'], ['adv', '고급 설정']];
const SINGLE = ['memory', 'tool', 'skill', 'plug']; // 오른쪽에 고른 줄 하나만 보이는 탭 — 나머지는 묶음의 줄을 쌓는다
const GROUP_NOTE = { 'system prompt': '요청의 system 에 들어가는 글', '첫 메시지': '첫 사용자 메시지에 Claude Code 가 붙이는 글' };
const HOOK_FROM = { user: '사용자', project: '프로젝트', local: '프로젝트 local' };
const kchars = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k자` : `${n}자`);
const fmtSize = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`);
const utf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
const mcpOf = (t) => /^mcp__(.+?)__/.exec(t)?.[1];

/** h: settings.js 의 요소 생성기, rpc: transport.request,
 *  get(): { id, ready, vendor, key, mcp, agentPlugins, translator, copyBtn(text), parts: { prompt(), plugins(), mcp(name) } } — key 가 바뀌면(세션·모델) 받은 것을 버린다. parts 는 Node 또는 null.
 *  프로필 창 (ticket slcode-profile-builtin-revamp 할 것 3, 사용자 2026-12-09 — A안을 두 벌 만들지 않고 이 창을 같이 쓴다): get() 이 profile 을 주면 세션 대신 그 프로필을 보이고 고친다 (profView).
 *    { key, profile: profile.list 의 행, plugins: profile.list 의 플러그인, catalog: profile.catalog 결과 | null, fetch(which: 'prompt'|'src') → Promise, save({plugins, units}) → Promise<bool>,
 *      copyBtn, parts: { general() — 일반 탭 아래(프롬프트 고르기), lead() — 탭 앞(프로필 이름), head() — 탭 줄 끝(전체 보기·메뉴), plugin(name) — 에이전트 플러그인의 part·옵션 } } — web/profiles.js
 *  inline 이면 대화상자 대신 그 자리에 그린다(프로필 창의 오른쪽 칸) — 제목·닫기 단추가 없고 늘 열려 있다 */
export function previewDialog(h, rpc, get, { inline = false } = {}) {
  let tab = 'session', filter = null, key = null, prompt = null, src = null; // prompt·src(session.sources): { loading } | { error } | 결과
  let cat = null; // 첫 턴 전 목록 (session.catalog — 목록 캐시, 사용자 2026-12-10): { loading } | { error } | { ready, mcp }
  const sel = new Map(); // 탭 → 고른 줄의 k
  const files = new Map(); // 파일 경로 → { loading } | { error } | { text } | { binary } (file.get)
  const dirs = new Map(); // 폴더 → { loading } | { error } | { files, truncated } (file.list)
  const pick = new Map(); // 스킬 이름 → 고른 하위 파일(상대 경로)
  let hideCut = false; // 오른쪽 글에서 끈 조각을 숨긴다 (사용자 2026-12-02) — 목록의 줄은 다시 켤 자리라 그대로
  const lead = h('div', { class: 'pvlead' }), tabs = h('div', { class: 'tabs' }), acts = h('div', { class: 'pvsave' }), list = h('div', { class: 'pvl' }), info = h('div', { class: 'pvb doc' }), body = h('div', { class: 'pvc' }, list, info);
  const dialog = inline ? h('div', { class: 'pvd pvin' }, h('header', {}, lead, tabs, acts), body)
    : h('dialog', { class: 'pvd' }, h('header', {}, h('h2', {}, '세션 구성'), tabs, acts, h('button', { class: 'ghost x', title: '닫기', 'aria-label': '닫기', onclick: () => dialog.close() }, glyph('x'))), body);
  const isOpen = () => (inline ? dialog.isConnected : dialog.open);
  if (!inline) closeOnBackdrop(dialog);
  // '!' 는 지금 대화의 프롬프트 캐시를 버리고 다시 띄우므로 한 번 묻는다 (사용자 2026-12-02). 창 안에 두어 세션 구성 창 위에 뜬다
  let nowOf = null;
  const askNow = h('dialog', { class: 'confirm' }, h('p', {}, '지금 대화의 프롬프트 캐시를 버리고 다음 턴부터 바로 적용합니다. 계속할까요?'), h('div', { class: 'btns' },
    h('button', { onclick: () => askNow.close() }, '취소'),
    h('button', { class: 'primary', onclick: () => { askNow.close(); if (nowOf) void save(nowOf, false); } }, '바로 적용')));
  closeOnBackdrop(askNow);
  dialog.append(askNow);
  // 새 프로필 이름 (ticket slcode-profile-builtin-revamp 할 것 3) — 세션 탭의 '새 프로필로 저장'
  let nameOf = null;
  const nameIn = h('input', { class: 'pvname', 'aria-label': '새 프로필 이름', onkeydown: (e) => { if (e.key === 'Enter') void toNew(); } }), nameErr = h('p', { class: 'err' });
  const askName = h('dialog', { class: 'confirm' }, h('p', {}, '지금 프로필에 이 세션만 바꾼 것을 얹어 새 프로필을 만듭니다. 이 세션은 지금 프로필을 그대로 씁니다.'), nameIn, nameErr, h('div', { class: 'btns' },
    h('button', { onclick: () => askName.close() }, '취소'),
    h('button', { class: 'primary', onclick: () => void toNew() }, '만들기')));
  closeOnBackdrop(askName);
  dialog.append(askName);
  // ---- 프로필 모드 — get() 이 profile 을 주면 세션처럼 보이게 바꾼다. 줄과 스위치는 세션 때와 같고, 값은 프로필이 정한 것(없으면 기본값), 바꾸면 바로 저장한다(save — 세션처럼 모았다가 저장하지 않는다. config.json 만 고쳐 빠르고 다시 띄울 것이 없다)
  // 정하지 않은 항목의 값 — 할 일 도구는 Claude Code 기본이 꺼짐(units.ts enable), 자동 메모리는 세션이 늘 끈다(session.ts CLAUDE_CODE_DISABLE_AUTO_MEMORY)
  // 값을 고르는 항목(claude.contextFiles)은 정하지 않으면 null — Claude Code 에 맡긴다 (ticket profile-default-trim)
  const defOf = (k) => (k in CHOICES || TEXTS.has(k) ? null : k !== 'claude.todo' && k !== 'claude.memory');
  function profView(g) {
    const r = g.profile, pu = r.profile.units ?? {}, c = g.catalog?.ready ? g.catalog : null;
    const keys = [...PROMPT_UNITS, ...UNITS.flatMap(([, , items]) => items)].map(([k]) => k);
    const units = Object.fromEntries([...keys, ...Object.keys(pu)].map((k) => [k, pu[k] ?? (k.includes(':') ? true : defOf(k))]));
    units['claude.userMd'] = pu['claude.userMd'] ?? units['claude.user']; // 정하지 않으면 사용자 설정을 따른다 (profiles.loadSpec)
    const plugins = (g.plugins ?? []).map((p) => { const own = r.profile.plugins?.[p.name]?.on; return { name: p.name, version: p.version, builtin: p.builtin, on: own ?? r.profile.rest, own, profileOn: r.profile.rest }; });
    const sv = { vendor: 'claude', units, plugins, prof: r, prompt: r.profile.prompt ? { name: r.profile.prompt } : null, saving: !!g.busy };
    return { ...g, vendor: 'claude', ready: c?.ready ?? null, mcp: c?.mcp ?? [], agentPlugins: sv.plugins.map((p) => p.name), translator: null, session: () => sv,
      act: { saveConfig: (x) => g.save(x) }, parts: { prompt: () => null, plugins: () => null, mcp: () => null, ...g.parts } };
  }
  // 세션은 session.ready 가 오기 전이면 목록 캐시로 채운다 — 첫 턴이 오면 그 목록(app.js 가 pv.reset)
  const viewOf = (g) => (g.profile ? profView(g) : g.ready || !cat ? g : { ...g, catalog: cat, ...(cat.ready ? { ready: cat.ready, mcp: g.mcp?.length ? g.mcp : cat.mcp } : {}) });
  /** 프로필이 정한 값을 지우는 단추 — 기본값을 따른다 */
  // 기본 제공 프로필은 고친 값(행의 edited)만 되돌린다 — 되돌리면 기본 제공 값 (ticket builtin-profile-edit)
  const unsetBtn = (sv, k) => {
    const r = sv.prof;
    if (!r || !(r.builtin ? r.edited?.includes(k) : k in (r.profile.units ?? {}))) return null;
    const title = r.builtin ? `기본 제공 값(${baseText(k, r.base?.units?.[k])})으로 되돌리기` : '정한 값 지우기 (기본값 따름)';
    return h('button', { class: 'pback', title, 'aria-label': title, onclick: (e) => { e.stopPropagation(); unitDraft.set(k, null); commit(); } }, glyph('undo'));
  };
  const baseText = (k, v) => { v ??= k.includes(':') ? true : defOf(k); return v === true ? '켬' : v === false ? '끔' : v == null ? 'Claude Code 기본' : TEXTS.has(k) ? '없음' : CHOICES[k]?.find(([x]) => x === v)?.[1] ?? v; };
  /** 프로필 모드면 바꾼 것을 바로 저장한다 */
  const commit = () => { const g = viewOf(get()); if (g.profile) void save(g, true); else paint(); };
  /** 프로필 모드의 일반 탭 — 요약과 프로필 창이 주는 조각(프롬프트 고르기·하위 세션). 이름 바꾸기·복제·지우기는 프로필 창 머리줄의 메뉴에.
   *  '기본값과 다르게 정한 항목' 목록은 뺐다 (사용자 2026-12-12 — 프로필 단위 diff 는 따로) */
  function profSheet(g) {
    const r = g.session().prof;
    return [kv([['요약', r.summary], ['적용', '바꾸면 바로 저장되고, 이 프로필로 여는 새 세션부터 적용됩니다']]),
      g.parts.general?.()];
  }
  // 지시문 탭은 줄을 차례로 쌓는다 — 목록의 줄을 누르면 그 자리로 스크롤하고(다른 묶음의 줄이면 그 묶음의 글로 바꾼다), 스크롤하면 지금 보는 줄을 목록에 표시한다 (사용자 2026-11-27)
  let jump = null, lock = null, shownTab = null; // jump: 다음 paint 뒤에 갈 줄, lock: 눌러서 가는 동안 스크롤이 표시를 바꾸지 않게
  const mark = (k) => { for (const b of list.querySelectorAll('.it[data-k]')) { const on = b.dataset.k === k; b.setAttribute('aria-current', String(on)); if (on) b.scrollIntoView({ block: 'nearest' }); } };
  const secs = () => [...info.querySelectorAll('section[data-k]')];
  /** 지금 보이는 묶음 안의 줄이면 그 자리로 간다 — smooth 가 false 면 바로(묶음을 바꾼 직후) */
  const goto = (k, smooth = true) => { const s = secs().find((x) => x.dataset.k === k); if (!s) return false; sel.set(tab, k); lock = k; mark(k); s.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }); return true; };
  for (const ev of ['wheel', 'pointerdown', 'keydown', 'touchstart']) info.addEventListener(ev, () => { lock = null; }, { passive: true });
  // 원문 상자에 포커스를 두고 Ctrl+A 를 누르면 그 상자의 글만 고른다
  info.addEventListener('keydown', (e) => {
    const p = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' ? e.target.closest?.('pre') : null;
    if (!p) return;
    e.preventDefault();
    getSelection().selectAllChildren(p);
  });
  info.addEventListener('scroll', () => {
    if (SINGLE.includes(tab) || lock) return;
    const top = info.getBoundingClientRect().top + 64;
    const cur = secs().filter((x) => x.getBoundingClientRect().top <= top).at(-1);
    if (cur && sel.get(tab) !== cur.dataset.k) { sel.set(tab, cur.dataset.k); mark(cur.dataset.k); }
  });

  function load(which) {
    const { id, fetch } = get();
    if (!id && !fetch) return;
    const k = key;
    const set = (v) => { if (key !== k) return; if (which === 'prompt') prompt = v; else src = v; paint(); };
    set({ loading: true });
    (fetch ? fetch(which) : rpc(which === 'prompt' ? 'session.promptPreview' : 'session.sources', { id })).then(set, (e) => set({ error: e.message }));
  }
  /** 첫 턴 전 목록 — core 가 캐시를, 없으면 Claude Code 를 가짜 API 에 한 번 돌려 준다 */
  function loadCat(id) {
    const k = key;
    cat = { loading: true };
    rpc('session.catalog', { id }).then((v) => v ?? { error: '목록이 없습니다' }, (e) => ({ error: e.message })).then((v) => { if (key === k) { cat = v; paint(); } });
  }
  /** 받은 것이 있으면 그것, 없으면 받기 시작하고 { loading } */
  function cached(map, k, method) {
    if (get().profile) return { off: true }; // 프로필 창은 시작 화면이라 파일을 읽는 길(file.get·file.list)이 없다
    const v = map.get(k);
    if (v) return v;
    const kk = key;
    map.set(k, { loading: true });
    rpc(method, { path: k }).then((r) => (method === 'file.list' ? r : /^text\/|json|xml|javascript/.test(r.mediaType) ? { text: utf8(r.data) } : { binary: `${r.mediaType} · ${fmtSize(r.size)}` }), (e) => ({ error: e.message }))
      .then((x) => { if (key === kk) { map.set(k, x); paint(); } });
    return { loading: true };
  }

  const empty = (t, err) => h('div', { class: `empty${err ? ' err' : ''}` }, t);
  // 프로필 창의 목록은 빈 폴더에서 받아 프로젝트 것이 없다 — 프로필은 어느 프로젝트에나 쓰인다 (사용자 2026-12-09)
  const projNote = (t) => empty(`프로젝트마다 다릅니다. ${t}`);
  const kv = (rows) => h('div', { class: 'kv' }, ...rows.filter(([, v]) => v != null).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]));
  // 글 상자 — superlite 카드로 열었으면(translator 가 있으면) 오른쪽 위에 대화와 같은 번역 단추 (사용자 2026-11-26)
  const pre = (t) => {
    const p = h('pre', {}, t);
    const tr = get().translator;
    return tr ? h('div', { class: 'tx' }, p, translateButton({ text: t, body: p, translate: tr.translate })) : p;
  };
  const wait = (v, f, msg = '불러오는 중…') => (!v || v.loading ? [empty(msg)] : v.error ? [empty(`받지 못했습니다: ${v.error}`, true)] : f(v));
  const fileBody = (p) => { const v = cached(files, p, 'file.get'); return v.off ? null : v.loading ? empty('불러오는 중…') : v.error ? empty(`받지 못했습니다: ${v.error}`, true) : v.binary ? empty(`글이 아닌 파일 (${v.binary})`) : pre(v.text); };
  const names = (l) => h('div', { class: 'names' }, ...l.map((n) => h('div', {}, n)));
  const home = (p) => p.replace(/^\/(root|home\/[^/]+)(?=\/)/, '~');
  // 목록 한 줄: { k, nm, tag?, side?, bad?, text?(복사 단추가 복사할 원문 또는 그것을 주는 함수), info: () => Node[], label?(목록에서 이름 자리에 보일 조각), short?(목록에서 nm 대신 보일 짧은 이름), off?(흐리게), sub?(들여 쓴다), end?(오른쪽 칸의 그 줄 머리에 둘 스위치 — 목록에는 스위치를 두지 않는다, 사용자 2026-12-02), rowSw?·sw()(목록 줄 끝의 스위치 — 도구·스킬 탭, 사용자 2026-12-10), kind?(오른쪽 칸 이름 줄에 tag 대신 보일 종류), paned?(정보에 스위치가 이미 있어 머리에 두지 않는다), solo?(오른쪽에 쌓지 않고 고르면 혼자 보인다) }, 묶음 이름은 { sec }, 묶음 안 소제목은 { part, note? }, 그 밖의 Node 는 그대로
  const it = (k, nm, tag, infoOf, more = {}) => ({ k, nm, tag, info: infoOf, ...more });

  /** 지시문 — system prompt 조각, 그 뒤 첫 메시지에 Claude Code 가 붙인 글 */
  function promptItems(g) {
    const { vendor } = g, sv = g.session(), seen = new Set();
    // 스위치는 system prompt 에만 — 그 조각만 깔끔하게 빠지는 것 (사용자 2026-12-01). 끄면 그 조각을 한 글 안에 그대로 두고 회색·취소선으로 보인다(cut).
    // slcode 절은 slcode 가 이어 붙이는 글이라 그대로 뺀다. 조각이 지금 글에 없으면(꺼져 있으면) 묶음 끝에 스위치 줄을 따로(다시 켤 자리) — 켜져 있는데 줄이 없으면 이 세션에 그 조각이 없는 것이라 두지 않는다
    const cutRow = (row, key, nm) => { const off = unitOn(sv, key) === false || locked(sv, key); return { ...row, off, cut: off, label: edName(row.short ?? row.nm, unitDraft.has(key)), end: unitSw(sv, key, nm, row.k) }; };
    const withUnit = (row) => {
      const u = PROMPT_UNITS.find((x) => x[4] === row.nm);
      if (!u || !(sv.units && u[0] in sv.units)) return row;
      seen.add(u[0]);
      return cutRow(row, u[0], u[1]);
    };
    // 프로필은 이 조각이 실린 세션이 아니라 켤 줄이 늘 있어야 한다 — 글에 없는 것은 모두 끝에
    const rest = () => PROMPT_UNITS.filter((u) => !seen.has(u[0]) && sv.units && u[0] in sv.units && (sv.prof || unitOn(sv, u[0]) === false)).map((u) => unitItem(g, u[0]));
    // Claude Code 기본 프롬프트는 늘 고정이다 (사용자 2026-12-02 "'고정'으로 고정") — 첫 턴 뒤에 받아 둔 글을 쓰고(core pinnedPrompt.ts), 벤더 조각은 머리글 절마다 뺄 수 있다.
    // 프로필 프롬프트를 쓰는 세션은 그 판의 글이라 해당하지 않는다. 묶음 안을 출처로 나눈 소제목(part) 줄만 둔다
    const pinned = vendor === 'claude' && !sv.prompt?.name;
    const part = (row) => ({ part: row.tag, note: row.src === 'slcode' ? 'slcode 가 이어 붙이는 글' : null });
    /** 소제목 아래 목록 이름 — slcode 묶음은 이름 앞 'slcode' 를 뺀다(소제목과 섞이지 않게, 사용자 2026-12-02 D안). 오른쪽 칸의 절 제목은 원문 그대로 */
    const short = (nm, tag) => (!pinned || tag !== 'slcode' ? undefined : nm === 'slcode 지시' ? '첫머리' : nm.replace(/^slcode /, ''));
    /** 출처가 바뀌는 자리마다 소제목 — 줄의 출처 꼬리표는 소제목과 겹쳐 목록에서 뺀다(notag) */
    const parted = (rows) => rows.flatMap((x, i) => (x.tag && x.tag !== rows[i - 1]?.tag ? [part(x), { ...x, notag: true }] : [{ ...x, notag: true }]));
    /** 고정한 글을 직접 넘기면 Claude Code 가 첫 메시지의 git 상태를 보내지 않는다 — 그 줄은 취소선으로, 같은 글은 slcode 가 system prompt 끝에 (core pinnedPrompt.gitStatusText) */
    const dropped = (row) => (pinned && row.nm === 'git 상태' ? { ...row, off: true, cut: true, info: () => [h('p', { class: 'note' }, 'Claude Code 는 이 조각을 보내지 않습니다. 같은 글을 slcode 가 system prompt 끝에 붙입니다.'), ...row.info()] } : row);
    // 첫 메시지의 조각은 끄면 다른 것도 같이 바뀐다 — 스위치 대신 그 설정이 있는 곳으로 가는 단추 (사용자 2026-12-01)
    const LINKS = { 'git 상태': ['고급 설정에서 끄기', 'claude.git'], '커밋 표기 안내': ['고급 설정에서 끄기', 'claude.attribution'], '스킬 목록': ['스킬 탭에서 고르기', 'skill'], '서브에이전트 목록': ['도구 탭에서 고르기', 'tool'], '나중에 불러오는 도구': ['도구 탭에서 고르기', 'tool'] };
    const withLink = (row) => {
      const [label, to] = LINKS[row.nm] ?? [];
      if (!to || vendor !== 'claude' || (to.includes('.') && !(sv.units && to in sv.units))) return row;
      return { ...row, link: h('button', { class: 'ghost lnk', onclick: () => { if (to.includes('.')) goUnit(to); else { tab = to; paint(); } } }, label) };
    };
    // 벤더 글은 잇닿은 것을 한 줄로 — 과금 표지·정체성 한 줄·정적·동적 블록은 누구 세션이든 같다
    const merge = (blocks) => blocks.reduce((a, b) => { const l = a.at(-1); if (l?.source === 'vendor' && b.source === 'vendor' && l.text != null && b.text != null) l.text += `\n\n${b.text}`; else a.push({ ...b }); return a; }, []);
    const out = [{ sec: 'system prompt' }, ...wait(prompt, (p) => {
      const bs = merge(p.blocks);
      const ctx = p.context.flatMap((t, i) => ctxSplit(t).map((x, j) => {
        const f = styleFile(src, /^Output Style: (.+)$/.exec(x.nm)?.[1]);
        return it(`c${i}.${j}`, x.nm, ctxTag(g, src, x), () => [f ? kv([['위치', h('code', {}, f.path)]]) : null, pre(x.text)], { side: kchars(x.text.length), text: x.text });
      }));
      // 프로필 프롬프트를 쓰는 세션이면 그 첫 줄의 정보에 새 판 적용·바꾸기(app.js 의 조각) — 무엇을 쓰는지는 꼬리표가 보인다, 벤더 기본이면 두지 않는다 (사용자 2026-11-26)
      const sys = bs.flatMap((b, i) => splitHeads(b, vendor).map((x, j) => ((row) => (pinned && b.source === 'vendor' && x.head ? cutRow(row, `claude.sys:${x.nm}`, x.nm) : withUnit(row)))(it(b.source === 'prompt' && j === 0 ? 'sp' : `b${i}.${j}`, x.nm, blockTag(b, vendor), () => [
        b.source === 'prompt' && j === 0 ? g.parts.prompt() : null,
        x.text == null ? empty(`${vendor === 'antigravity' ? 'Antigravity' : 'Codex'} 가 넣는 기본 지시문은 볼 수 없습니다`) : pre(x.text)], { side: x.text == null ? null : kchars(x.text.length), text: x.text, src: b.source, short: short(x.nm, blockTag(b, vendor)) }))));
      const first = ctx.map(withLink).map(dropped);
      return [...(pinned ? parted(sys) : sys), ...rest(), ...(first.length ? [{ sec: '첫 메시지', ...(vendor === 'antigravity' ? { note: '첫 사용자 메시지를 agy 가 감싸는 글' } : {}) }, ...first] : [])];
    }, vendor === 'codex' ? '불러오는 중…' : vendor === 'antigravity' ? '불러오는 중… agy 를 격리 폴더에서 가짜 게이트웨이로 한 번 돌려 받습니다 (요금 없음, 내 ~/.gemini 설정은 빠짐)' : '불러오는 중… Claude Code 를 한 번 돌려 받습니다 (요금 없음)')];
    return out;
  }

  // slcode가 준비한 글은 기록과 합본 전체가 일치할 때만 목록에 온다. 파일 안에도 머리글 예시가 있어 다시 쪼개지 않는다.
  function recordedInstructions(g) {
    if (g.vendor === 'codex' && !prompt) load('prompt');
    const body = g.vendor === 'codex' ? prompt?.context?.[0] : ensureEffect('claude.contextFiles').on?.[0]?.text;
    return body ? h('details', {}, h('summary', {}, '전달된 slcode 지침 전체'), pre(body)) : null;
  }
  function memoryItems(g) {
    return wait(g.context, ({ files: entries }) => {
      if (!entries.length) return [empty('기록에서 확인된 파일이 없습니다.')];
      const folders = contextFolders(entries);
      return entries.map((f, i) => it(contextKey(f), h('code', {}, f.path), null, () => {
        const body = fileBody(f.path), text = files.get(f.path)?.text;
        return [
          h('div', { class: 'lb' }, '현재 파일', h('span', { title: contextNote(f) }, contextSource(f)), text != null ? g.copyBtn(text) : null),
          body,
          f.via === 'slcode' ? recordedInstructions(g) : null,
        ];
      }, { label: contextName(f), side: folders[i] }));
    });
  }

  /** 플러그인 — 출처 자체. slcode 에이전트 플러그인은 꺼진 것도 나오고 줄 끝 스위치로 이 세션만 켜고 끄고, 프로필과 다르면 스위치 옆 아이콘으로 되돌린다 (세션 탭 → 기능 탭 → 따로 탭, 사용자 2026-12-01). 첫 턴 전에도 보인다.
   *  Claude Code 플러그인은 실린 것만. '이 플러그인이 넣은 것만 보기' 는 스킬 탭(그 출처의 스킬이 없으면 도구 탭)을 그 출처로 걸러 연다 */
  function plugItems(g) {
    const sv = g.session();
    const loaded = (g.ready?.plugins ?? []).map((p) => ({ ...p, name: p.name.replace(/@inline$/, '') }));
    const mine = (sv.plugins ?? []).map((raw) => [raw, drafted(raw)]), rest = loaded.filter((p) => !mine.some(([raw]) => raw.name === p.name));
    const only = (by) => h('button', { class: 'by', onclick: () => { tab = skillItems(g).some((x) => x.tag === by) ? 'skill' : 'tool'; filter = by; paint(); } }, '이 플러그인이 넣은 것만 보기');
    if (!mine.length && !rest.length) return [empty(g.ready || sv.prof ? '플러그인이 없습니다' : 'Claude Code 플러그인은 첫 턴 뒤에 보입니다')];
    // 프로필은 '나머지 플러그인'(따로 정하지 않은 것·나중에 설치하는 것)을 싣는지도 정한다 — 줄마다 되돌리기는 이 값으로
    const restRow = sv.prof ? it('grest', '나머지 플러그인', null, () => [h('p', { class: 'note' }, '아래에서 따로 정하지 않은 플러그인과 나중에 설치하는 플러그인을 싣는지 정합니다.')],
      { end: h('input', { type: 'checkbox', role: 'switch', class: 'sw', 'aria-label': '나머지 플러그인 켜기', checked: sv.prof.profile.rest ? '' : null, disabled: sv.saving ? '' : null, onchange: (e) => void g.act.saveConfig({ plugins: {}, units: {}, rest: e.target.checked }) }) }) : null;
    return [
      ...(mine.length ? [{ sec: `플러그인 ${mine.length}` }, restRow, ...mine.map(([raw, p]) => {
        const at = loaded.find((x) => x.name === raw.name);
        return it(`g${raw.name}`, raw.name, null, () => [
          kv([['종류', `slcode 플러그인${p.builtin ? ' (내장)' : ''}`], ['판', p.version], ['상태', `${plugState(p)}${p.own != null ? (sv.prof ? ' · 이 프로필이 정함' : ' · 이 세션만') : ''}`], ['위치', at ? h('code', {}, at.path ?? at.source) : null]]),
          busyNote(sv), at ? g.parts.plugins() : null, at ? only(tagOf('agent', raw.name)) : null, sv.prof ? g.parts.plugin?.(raw.name) : null],
        { label: edName(raw.name, draft.has(raw.name)), side: p.later || p.gone || p.stale ? plugState(p) : null, off: !p.on, end: [backBtn(sv, raw, p), sw(sv, raw, p)] });
      })] : []),
      ...(!mine.length && restRow ? [{ sec: '플러그인' }, restRow] : []),
      ...(rest.length ? [{ sec: `Claude Code 플러그인 ${rest.length}` }, ...rest.map((p) => {
        const inside = p.path === 'builtin';
        return it(`g${p.name}`, p.name, null, () => [
          kv([['종류', inside ? 'Claude Code 내장 플러그인' : 'Claude Code 플러그인'], ['위치', inside ? null : h('code', {}, p.path ?? p.source)]]),
          inside ? null : only(tagOf('plugin', p.name))], { side: inside ? '내장' : null });
      })] : [])];
  }

  // 스킬·도구 탭 — 이름은 session.ready, 출처는 session.sources. 기능 탭 하나였던 것을 둘로 나눴다 (사용자 2026-12-01)
  /** 아직 그릴 수 없으면 그 까닭 줄, 그릴 수 있으면 null */
  const notYet = (g) => (!g.ready ? [g.catalog?.error ? empty(`목록을 받지 못했습니다: ${g.catalog.error}`, true) : empty(g.profile || g.catalog?.loading ? '목록을 받는 중… Claude Code 를 한 번 돌려 받습니다 (요금 없음)' : '첫 턴 뒤')] : !src || src.loading || src.error ? wait(src, () => []) : null);
  /** Claude Code 안에 든 것 — 원문이 없어 한 줄로 접고 이름만 */
  const inside = (k, what, l, note) => it(k, `Claude Code 내장 ${what}`, 'Claude Code', () => [empty(note), names(l)], { side: String(l.length) });

  /** 줄 하나를 켜고 끄는 항목(스킬·서브에이전트·도구)의 목록 줄 꾸밈 — 줄 끝 스위치, 꺼지면 흐리게, 바꾸면 이름에 * (사용자 2026-12-01). Claude 세션에만 */
  const itemUnit = (sv, key, nm, rowK) => (sv.vendor !== 'claude' ? {} : {
    off: offOf(sv, key), label: edName(nm, unitDraft.has(key)), end: [unsetBtn(sv, key), unitSw(sv, key, nm, rowK)], sw: () => unitSw(sv, key, nm, rowK), paned: true });

  /** 스킬 — 스킬마다 한 줄. 줄 끝 스위치는 첫 메시지의 스킬 목록에 싣기(끄면 모델이 부르지 못한다), 정보에서는 설명만 뺄 수도 있다. 파일 스킬은 하위 파일 목록과 원문 */
  function skillItems(g) {
    const early = notYet(g);
    if (early) return early;
    const { ready } = g, s = src, sv = g.session(), can = sv.vendor === 'claude';
    if (!s.supported) return [{ sec: `스킬 ${ready.skills.length}` }, ...ready.skills.map((n) => it(`s${n}`, n, null, () => [empty('Codex 세션은 스킬의 출처를 보이지 않습니다')]))];
    // 도구·서브에이전트와 같은 꼴 (사용자 2026-12-10) — 목록 줄 끝과 이름 줄에 '스킬 목록에 싣기' 스위치, 이름 줄에 '스킬'. 설명만 빼는 스위치는 없앴다(슬래시 명령용 스킬은 목록에 없어 바뀌는 것이 없다)
    const units = (n) => (can ? unitPane(g, `claude.skill:${n}`, { title: '', top: true }) : []);
    const row = (k, body, more = {}) => it(`s${k.name}`, k.name, k.source === 'builtin' && can ? null : tagOf(k.source, k.plugin), () => [...units(k.name), ...body()], { ...itemUnit(sv, `claude.skill:${k.name}`, k.name, `s${k.name}`), ...(can ? { rowSw: true, paned: false, kind: '스킬' } : {}), ...more });
    const mine = s.skills.filter((k) => k.source !== 'builtin'), bi = s.skills.filter((k) => k.source === 'builtin');
    return [
      ...(sv.prof ? [projNote('프로젝트의 스킬은 여기에 보이지 않습니다.')] : []),
      ...(mine.length ? [{ sec: `스킬 ${mine.length}` }] : []),
      ...mine.map((k) => row(k, () => {
        if (!k.path) return [kv([['출처', tagOf(k.source, k.plugin)]]), empty('SKILL.md 를 찾지 못했습니다')];
        const dir = dirOf(k.path), d = cached(dirs, dir, 'file.list'), cur = pick.get(k.name) ?? 'SKILL.md';
        return [kv([['출처', tagOf(k.source, k.plugin)], ['위치', h('code', {}, dir)]]),
          d.off ? null : d.loading ? empty('불러오는 중…') : d.error ? empty(`받지 못했습니다: ${d.error}`, true)
            : h('div', { class: 'files' }, ...d.files.map((f) => h('button', { class: 'it', 'aria-current': String(f.path === cur), onclick: () => { pick.set(k.name, f.path); paint(); } }, h('span', { class: 'nm' }, f.path), h('span', { class: 'sz' }, fmtSize(f.size)))),
              d.truncated ? empty('파일이 많아 앞의 것만 보입니다') : null),
          fileBody(`${dir}/${cur}`)];
      }, { text: () => (k.path ? files.get(`${dirOf(k.path)}/${pick.get(k.name) ?? 'SKILL.md'}`)?.text : null) })),
      // Claude Code 안에 든 스킬 — 원문은 없지만 켜고 끄려면 줄이 있어야 해서 하나씩
      ...(bi.length ? [{ sec: `Claude Code 내장 ${bi.length}` }] : []),
      ...bi.map((k) => row(k, () => [empty('원문은 Claude Code 안에 있어 볼 수 없습니다.')]))];
  }

  /** 도구 — 도구·서브에이전트, 그리고 도구 호출에 걸리는 훅 */
  function toolItems(g) {
    const early = notYet(g);
    if (early) return early;
    const { ready } = g, s = src, sup = s.supported;
    // 도구 — MCP 서버마다 한 줄(그 서버의 도구는 정보에), 나머지는 내장 한 줄
    const out = [...(g.profile ? [projNote('프로젝트의 MCP 서버·서브에이전트·훅은 여기에 보이지 않습니다.')] : []), { sec: `도구 ${ready.tools.length}` }];
    for (const m of g.mcp) {
      const own = ready.tools.filter((t) => mcpOf(t) === m.name);
      // 이름 줄은 서버 이름 · MCP 서버, 목록에는 MCP 를 앞에 붙인 이름 (사용자 2026-12-10 — 서브에이전트와 같은 꼴)
      out.push(it(`t${m.name}`, m.name, mcpTag(g, m), () => [g.parts.mcp(m.name), own.length ? kv([['도구', own.map((t) => t.replace(/^mcp__.+?__/, '')).join('\n')]]) : null],
        { short: `MCP ${m.name}`, kind: 'MCP 서버', side: own.length ? String(own.length) : null, bad: m.status === 'failed' ? 'failed' : null }));
    }
    // 내장 도구는 하나씩 — 줄 끝 스위치로 그 도구를 막는다 (사용자 2026-12-01). 고르면 켜고 껐을 때 모델이 받는 글의 차이
    const sv = g.session(), can = sv.vendor === 'claude';
    const bt = ready.tools.filter((t) => !mcpOf(t));
    // 도구·스킬 탭은 줄 끝에 스위치를 둔다 — 'Claude Code' 출처 대신 (사용자 2026-12-10, 다른 탭은 12-02 결정대로 목록에 스위치를 두지 않는다)
    // 오른쪽 칸의 스위치도 항목 이름 줄에 (사용자 2026-12-10) — 스위치가 하나뿐인 도구·서브에이전트만, 스킬은 둘이라 그대로. 이름 줄에 '도구', 제목 줄은 없다
    if (can) out.push(...bt.map((t) => it(`t:${t}`, t, null, () => unitPane(g, `claude.tool:${t}`, { title: '', top: true }), { ...itemUnit(sv, `claude.tool:${t}`, t, `t:${t}`), rowSw: true, paned: false, kind: '도구' })));
    else if (bt.length) out.push(inside('tb', '도구', bt, 'Claude Code 안에 들어 있는 도구입니다.'));
    // 서브에이전트 — Task 도구가 부르는 것
    if (ready.agents.length) {
      out.push({ sec: `서브에이전트 ${ready.agents.length}` });
      if (!sup) out.push(...ready.agents.map((n) => it(`a${n}`, n, null, () => [])));
      else {
        // 이름 줄에 '서브에이전트' 를 두고 '서브에이전트 목록에 싣기' 제목은 뺀다 — 출처는 아래 출처 줄에 (사용자 2026-12-10)
        const units = (n) => (can ? unitPane(g, `claude.agent:${n}`, { title: '', top: true }) : []);
        out.push(...s.agents.filter((a) => a.source !== 'builtin').map((a) => it(`a${a.name}`, a.name, tagOf(a.source, a.plugin),
          () => [...units(a.name), kv([['출처', tagOf(a.source, a.plugin)], ['위치', a.path ? h('code', {}, a.path) : null]]), a.path ? fileBody(a.path) : null], { text: () => (a.path ? files.get(a.path)?.text : null), ...itemUnit(sv, `claude.agent:${a.name}`, a.name, `a${a.name}`), rowSw: true, paned: false, kind: '서브에이전트' })));
        const ba = s.agents.filter((a) => a.source === 'builtin').map((a) => a.name);
        if (can) out.push(...ba.map((n) => it(`a${n}`, n, null, () => units(n), { ...itemUnit(sv, `claude.agent:${n}`, n, `a${n}`), rowSw: true, paned: false, kind: '서브에이전트' })));
        else if (ba.length) out.push(inside('ab', '서브에이전트', ba, 'Claude Code 안에 들어 있는 서브에이전트입니다.'));
      }
    }
    // 훅
    if (!sup) out.push({ sec: '훅' }, empty('Codex 세션은 훅 목록을 보이지 않습니다'));
    else if (s.hooks.length) out.push({ sec: `훅 ${s.hooks.length}` }, ...s.hooks.map((x, i) => {
      const from = HOOK_FROM[x.source] ?? tagOf(x.source, x.name);
      return it(`h${i}`, x.matcher ? `${x.event} · ${x.matcher}` : x.event, from, () => [kv([['이벤트', x.event], ['matcher', x.matcher], ['출처', from]]), pre(x.what)], { text: x.what });
    }));
    return out;
  }

  // ---- 세션 탭·고급 설정 탭 (ticket slcode-session-config-session-tab, 사용자 2026-11-30) — 세션 탭은 하네스(벤더를 이 화면에서는 하네스라 부른다, 사용자 2026-11-30)·모델·프로바이더, 프롬프트 출처, 그 밖의 세션 상태를 읽기 전용으로. 켜고 끄는 것은 플러그인·AGENTS.md·고급 설정 탭에
  function promptText(sv) {
    if (sv.prompt?.failed) return `${vendorTag(sv.vendor)} 기본 (${sv.prompt.name} 적용 못 함)`;
    if (sv.prompt?.name) return `프로필 프롬프트 ${sv.prompt.name} v${sv.prompt.version}`;
    if (sv.profile === 'default' && (sv.vendor === 'claude' || sv.vendor === 'codex')) return '프로필 기본';
    return `${vendorTag(sv.vendor)} 기본`;
  }
  const promptNote = (sv) => (sv.prompt?.failed ? sv.prompt.failed : sv.prompt?.name && sv.prompt.latest == null ? '지워진 프롬프트입니다' : sv.prompt?.name && sv.prompt.latest > sv.prompt.version ? `새 판 v${sv.prompt.latest} 이 있습니다` : null);
  // on 은 저장된 값(다음에 뜰 때 실을 것) — 지금 실린 것과 다르면 gone(실려 있지만 빠질 것)·later(아직 안 실림). '저장' 은 다시 띄우지 않으므로 이 상태가 남는다 (사용자 2026-12-02)
  const plugState = (p) => (p.gone ? '다시 띄우면 빠짐' : !p.on ? '꺼짐' : p.later ? '다시 띄우면 실림' : p.stale ? '설정 바뀜' : '켜짐');
  // 바꾼 것은 저장하기 전까지 화면에만 (사용자 2026-11-30) — draft: 이름 → true·false·null(프로필대로). 저장하면 session.setConfig 한 번
  const draft = new Map();
  let draftOf = null; // draft 를 만든 세션 id — 세션이 바뀌면 버린다
  /** 저장 전 값을 얹은 줄 — on·own 은 저장하면 될 값 */
  const drafted = (p) => {
    if (!draft.has(p.name)) return p;
    const d = draft.get(p.name);
    return { ...p, on: d ?? p.profileOn, own: d ?? undefined, later: false, gone: false, stale: false };
  };
  /** 지금 저장된 것과 같아지면 draft 에서 뺀다 — 프로필을 따르던 줄을 프로필과 같은 값으로 되돌린 것도 같다 */
  const choose = (p, d) => { if (d === null ? p.own == null : p.own === d || (p.own == null && d === p.profileOn)) draft.delete(p.name); else draft.set(p.name, d); commit(); };
  // 프로필과 다르게 고른 줄은 딱지 없이, 스위치 바로 옆에 되돌리기 아이콘만 (사용자 2026-12-01)
  const backBtn = (sv, raw, p) => (p.own != null ? h('button', { class: 'pback', disabled: sv.saving ? '' : null, title: sv.prof ? '나머지 플러그인 따르기' : '프로필 기본값으로 되돌리기', 'aria-label': sv.prof ? '나머지 플러그인 따르기' : '프로필 기본값으로 되돌리기', onclick: () => choose(raw, null) }, glyph('undo')) : null);
  /** 켜고 끄는 스위치 — 저장 중이면 모두 잠근다. raw 는 저장된 줄 */
  const sw = (sv, raw, p) => h('input', { type: 'checkbox', role: 'switch', class: 'sw', 'aria-label': `${p.name} 켜기`, checked: p.on ? '' : null, disabled: sv.saving ? '' : null, onchange: (e) => choose(raw, e.target.checked) });
  const busyNote = (sv) => (sv.saving ? empty(sv.running ? '저장했습니다. 턴이 끝나면 다시 띄워 적용합니다' : '저장했습니다. 다시 띄우는 중…') : null);
  /** 되돌리기·저장 — 바꾼 것이 있을 때만 창 머리줄의 닫기 단추 옆에 (사용자 2026-11-30). 저장하면 어떻게 되는지도 이때만 그 앞에 (12-01) */
  /** '저장' 해 두고 아직 실리지 않은 것 — 다시 띄우면 빠지거나 실린다 */
  const waiting = (sv) => (sv.plugins ?? []).filter((p) => p.gone || p.later);
  /** 바꾼 것이 있거나, 저장만 해 두고 적용을 기다리는 것이 있을 때 창 머리줄의 닫기 단추 옆에 (사용자 2026-11-30·12-02) */
  const saveActs = (g, sv) => {
    const n = draft.size + unitDraft.size, w = [...waiting(sv).map((p) => p.name), ...Object.keys(sv.unitsSaved ?? {}).map((k) => unitOf(k)?.[1] ?? k)];
    // 프로필 창은 저장 알림 뒤에 프로필 창이 주는 단추(전체 보기·⋮ 메뉴)를 탭 줄 끝에 둔다 (사용자 2026-12-10·12-12).
    if (sv.prof) return [h('span', { class: 'pvhint' }, sv.saving ? '저장하는 중…' : g.saved ? '저장했습니다' : ''), ...[g.parts.head?.()].flat()];
    if (sv.saving || (!n && !w.length)) return [];
    // 저장은 두 칸 (사용자 2026-12-02) — '저장' 은 값만 남겨 지금 대화의 프롬프트 캐시를 깨지 않고, '!' 는 다시 띄워 다음 턴부터 바로.
    // 저장만 해 둔 것은 바꾼 것이 없어도 '!' 로 바로 적용할 수 있게 남긴다 — 이때 '저장' 칸은 이미 저장됐으므로 잠근다.
    // 캐시가 깨진 때를 알아 그때 적용하는 것은 후속 ticket(slcode-session-config-apply-on-cache-break) — 그 전에는 '저장' 한 것이 다음에 다시 시작할 때 들어간다
    return [
      h('span', { class: 'pvhint', title: w.length ? `적용을 기다리는 것: ${w.join(', ')}` : null }, [n ? `${n}개 바꿈` : null, w.length ? `${w.length}개 적용 대기` : null].filter(Boolean).join(' · ')),
      n ? h('button', { class: 'ghost', onclick: () => { draft.clear(); unitDraft.clear(); paint(); } }, '되돌리기') : null,
      h('div', { class: 'split' },
        h('button', { class: 'primary', disabled: n ? null : '', title: n ? '저장 — 지금 대화의 캐시를 깨지 않고, 다음에 다시 시작할 때 적용' : '저장했습니다 — 다음에 다시 시작할 때 적용', onclick: () => save(g, true) }, '저장'),
        h('button', { class: 'primary now', title: '다음 턴부터 바로 적용 (다시 시작합니다)', 'aria-label': '다음 턴부터 바로 적용', onclick: () => { nowOf = g; askNow.showModal(); } }, '!'))].filter(Boolean);
  };
  /** later 면 바꾼 것만 값으로 남기고, 아니면 적용을 기다리던 것까지 함께 보내 다시 띄운다 — 같은 값을 다시 보내면 core 는 실린 것과 견줘 다시 뜬다 */
  const save = async (g, later) => {
    const sv = g.session();
    const plugins = { ...(later ? {} : Object.fromEntries(waiting(sv).map((p) => [p.name, p.own ?? null]))), ...Object.fromEntries(draft) };
    let units = { ...(later ? {} : Object.fromEntries(Object.keys(sv.unitsSaved ?? {}).map((k) => [k, sv.unitsOwn?.[k] ?? null]))), ...Object.fromEntries(unitDraft) };
    // 프로필에서 기본값과 같은 값으로 되돌리면 정한 값을 지운다 — 켬→끔→켬 뒤에도 되돌리기 단추가 남았다 (사용자 2026-12-09). 플러그인은 나머지 플러그인 값이 기본값
    if (sv.prof) {
      const rest = sv.prof.profile.rest;
      for (const [k, v] of Object.entries(plugins)) if (v === rest) plugins[k] = null;
      // 기본 제공 프로필의 기본값은 기본 제공 값 — 그와 같으면 고친 값을 지운다 (ticket builtin-profile-edit)
      const base = (k) => (sv.prof.builtin && sv.prof.base?.units && k in sv.prof.base.units ? sv.prof.base.units[k] : k.includes(':') ? true : defOf(k));
      units = Object.fromEntries(Object.entries(units).map(([k, v]) => [k, v === base(k) ? null : v]));
    }
    // 프로필은 저장하지 못해도 바꾼 것을 버린다 — 스위치가 저장된 값으로 돌아가고 사유는 프로필 창이 보인다
    if ((!Object.keys(plugins).length && !Object.keys(units).length) || await g.act.saveConfig({ plugins, units }, later) || g.profile) { draft.clear(); unitDraft.clear(); }
    paint();
  };
  // 켜고 끄는 항목 (2차) — 조사서 prompt-units-survey.html 의 후보. 보이는 항목과 지금 값은 core 의 session.units, 저장은 session.setConfig(meta.units).
  // [무리 id, 무리 이름, [키, 이름, 끄는 장치, 상위 키][]] — 끄는 장치는 설명 대신 slcode 가 Claude Code 에 넘기는 값 그대로 (사용자 2026-11-30, src/units.ts 의 UNITS 와 같이 고친다), 오른쪽 칸 머리에만 보인다.
  // 상위 키가 있는 줄은 들여 쓰고, 상위가 꺼지면 쓰이지 않으므로 잠근다. 무리는 접힌 채로 시작한다 (사용자 2026-12-01 "난잡" — 한 줄기에 스위치 31개와 env 값이 다 펼쳐져 있었다)
  const UNITS = [
    // Claude 설정 읽기 — 출처를 끄면 그 CLAUDE.md 도 빠지므로(profiles.ts claudeLoad) CLAUDE.md 줄은 출처 줄의 하위. AGENTS.md 탭에서 옮겼다 (사용자 2026-12-10: 프로필 창에는 AGENTS.md 탭이 없다, 두 창 모두 고급 설정에)
    // 사용자 CLAUDE.md 는 사용자 설정을 꺼도 쓰인다 — 그때는 slcode 가 싣는다. 프로젝트 CLAUDE.md 스위치는 지침 파일 삽입의 '사용 안함' 으로 옮겼다 (ticket profile-default-trim, 사용자 2026-12-12)
    ['src', 'Claude 설정 읽기', [['claude.user', '사용자 설정', 'settingSources: ["user"]'], ['claude.userMd', '사용자 CLAUDE.md', '설정을 읽으면 claudeMdExcludes, 읽지 않으면 slcode 가 싣기'],
      ['claude.project', '프로젝트 설정', 'settingSources: ["project", "local"]'], ['claude.contextFiles', '지침 파일 삽입', 'slcode 가 CLAUDE.md·AGENTS.md 를 읽어 첫 유저 프롬프트의 맥락으로']]],
    ['ctx', '컨텍스트', [['claude.memory', '자동 메모리', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY=1'], ['claude.git', 'git 안내', 'CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=1'], ['claude.attribution', '커밋 표기 안내', 'attribution: false', 'claude.git']]],
    ['tools', '도구·실행', [['claude.agent', '하위 에이전트', 'disallowedTools: ["Agent"]'], ['claude.builtinAgents', '내장 Explore·Plan 에이전트', 'CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1', 'claude.agent'],
      ['claude.web', '웹', 'disallowedTools: ["WebFetch", "WebSearch"]'], ['claude.background', '백그라운드 실행', 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1'], ['claude.workflow', '워크플로 도구', 'CLAUDE_CODE_DISABLE_WORKFLOWS=1'],
      ['claude.hooks', '훅', 'disableAllHooks: true'], ['claude.skillShell', '스킬 안 셸 실행', 'disableSkillShellExecution: true'],
      ['claude.schedule', '예약', 'disallowedTools: ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup"]'], ['claude.todo', '할 일 도구', 'CLAUDE_CODE_ENABLE_TODO_TOOLS=1 (켜는 값)'],
      ['claude.advisor', 'advisor 도구', 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1'], ['claude.mcpTasks', 'MCP 긴 작업', 'CLAUDE_CODE_DISABLE_MCP_TASKS=1']]],
    ['talk', '모델·대화', [['claude.thinking', '생각(thinking)', 'CLAUDE_CODE_DISABLE_THINKING=1'], ['claude.ultrathink', 'ultrathink', 'CLAUDE_CODE_DISABLE_ULTRATHINK=1', 'claude.thinking'],
      ['claude.attachments', '첨부', 'CLAUDE_CODE_DISABLE_ATTACHMENTS=1'], ['claude.fileMentions', '@파일 언급', 'CLAUDE_CODE_DISABLE_FILE_MENTIONS=1', 'claude.attachments'],
      ['claude.autoCompact', '자동 compact', 'autoCompactEnabled: false'],
      // Anthropic 서버의 원격 기능 플래그 — default 프로필은 끈다(같은 판이면 세션마다 같게), bare 는 Claude Code 기본(켬) (사용자 2026-12-10)
      ['claude.featureFlags', '원격 기능 플래그 (A/B 시험)', 'CLAUDE_CODE_DISABLE_FEATURE_FLAGS=1']]],
    ['skills', '내장 스킬', [['claude.builtinSkills', '내장 스킬 전체', 'skills: [허용 목록]'], ['claude.apiSkill', 'Claude API 스킬', 'CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL=1', 'claude.builtinSkills'],
      ['claude.ccSkill', 'Claude Code 스킬', 'CLAUDE_CODE_DISABLE_CLAUDE_CODE_SKILL=1', 'claude.builtinSkills'], ['claude.policySkills', '정책 스킬', 'CLAUDE_CODE_DISABLE_POLICY_SKILLS=1', 'claude.builtinSkills']]],
    // slcode 도구 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-04) — 끄면 MCP 서버 slcode 를 싣지 않는다. 하네스와 상관없어 첫 쪽에 둔다. 프롬프트 고정(slcode.pin)은 프로필 전용이라 여기 없다
    ['slcode', 'slcode', [['slcode.tools', 'slcode 도구', 'mcpServers: { slcode } 빼기']]],
    // 추가 지침 파일 (ticket custom-context-files, 사용자 2026-12-12 "고급설정에 Claude 와 별도 옵션으로. 벤더 무관") — 첫 쪽. 줄 끝은 스위치 대신 적은 줄 수
    ['files', '지침 파일', [['slcode.autoContextFiles', '.slcode/AGENTS.md 자동 읽기', 'Claude · Codex'],
      ['slcode.extraContextFiles', '추가 지침 파일', '첫 유저 프롬프트의 맥락에 (Claude·Codex)']]]];
  // 글 항목 — 스위치 대신 오른쪽 칸의 여러 줄 글 (units.ts text)
  const TEXTS = new Set(['slcode.extraContextFiles']);
  // 고급 설정의 쪽 (사용자 2026-12-12) — 한 하네스 전용 무리는 그 이름 줄 하나로 묶고, 누르면 그 쪽으로 넘어간다. 다른 하네스·설정이 늘면 줄이 는다. 어느 쪽에도 없는 무리는 첫 쪽에 그대로
  const PAGES = { claude: ['Claude', ['src', 'ctx', 'tools', 'talk', 'skills']] };
  const pageOfGroup = (id) => Object.keys(PAGES).find((p) => PAGES[p][1].includes(id)) ?? null;
  let advPage = null; // 지금 보는 쪽 — null 은 첫 쪽
  // 값을 고르는 항목 — 스위치 대신 고르기 칸. [값, 이름]
  const CHOICES = { 'claude.contextFiles': [['claude-first', 'CLAUDE.md 우선'], ['agents-first', 'AGENTS.md 우선'], ['both', '둘 다 적용'], ['off', '사용 안함']] };
  // 프롬프트 탭 system prompt 묶음의 줄에 두는 것 (사용자 2026-12-01 "프롬프트에서 일부만 빼기") — slcode 가 이어 붙이는 절. 다섯째는 그 조각의 줄 이름
  const PROMPT_UNITS = [['slcode.display', 'slcode display', null, undefined, 'slcode display'], ['slcode.messaging', 'slcode messaging', null, undefined, 'slcode messaging'],
    ['slcode.background', 'slcode background commands', null, undefined, 'slcode background commands'], ['slcode.flow', 'slcode flow', null, undefined, 'slcode flow'],
    ['slcode.flows', 'slcode flows', null, 'slcode.flow', 'slcode flows'], ['slcode.team', 'slcode subagents and teammates', null, undefined, 'slcode subagents and teammates']];
  // 줄 하나가 항목인 것 — 키는 '<종류>:<이름>', 표 없이 이름에서 만든다. [이름, 끄는 장치, 상위 키]
  const DYN = { skill: (n) => [n, `skillOverrides: { "${n}": "off" }`],
    agent: (n) => [n, `permissions.deny: ["Agent(${n})"]`], tool: (n) => [n, `disallowedTools: ["${n}"]`], sys: (n) => [n, null] };
  const DYN_FEATURE = { skill: '모델이 이 스킬 부르기', agent: '이 서브에이전트 띄우기', tool: '이 도구 쓰기' };
  const kindOf = (k) => k.slice(k.indexOf('.') + 1, k.indexOf(':')); // 'claude.skill:pdf' → 'skill'
  // 무리 안에서 한 번 더 접는 줄 — 지금 세션에 그 도구가 있는지로 숨기면 꺼 둔 뒤 다시 켤 줄이 사라지므로 숨기지 않는다
  const RARE = new Set(['claude.schedule', 'claude.todo', 'claude.advisor', 'claude.mcpTasks']);
  const opened = new Set(); // 펼친 무리 — 창을 다시 열어도 남는다
  // 글만이 아니라 기능도 켜고 끄는 항목 — 오른쪽 칸에 스위치 값에서 이 기능이 있는지 보인다 (사용자 2026-12-01)
  const FEATURES = { 'claude.memory': '자동 메모리 읽기·쓰기', 'claude.background': 'Agent·Bash 백그라운드 실행', 'claude.workflow': 'Workflow 도구',
    'claude.user': '~/.claude 의 skill·Claude 플러그인·MCP 서버·훅·권한 규칙', 'claude.project': '.claude/ 의 skill·MCP 서버(.mcp.json)·훅·권한 규칙', 'claude.builtinSkills': 'Claude Code 내장 skill',
    'claude.agent': 'Agent 도구로 하위 에이전트 띄우기', 'claude.builtinAgents': '내장 Explore·Plan 하위 에이전트', 'claude.web': 'WebFetch·WebSearch 도구', 'claude.schedule': 'Cron·ScheduleWakeup 예약 도구',
    'claude.hooks': '설정 파일과 플러그인의 훅 실행', 'claude.skillShell': '스킬·사용자 명령 안의 셸 실행', 'claude.todo': 'TodoWrite 할 일 도구', 'claude.advisor': 'advisor 도구', 'claude.mcpTasks': 'MCP 서버의 긴 작업',
    'claude.thinking': '모델의 생각(thinking)', 'claude.ultrathink': 'ultrathink 키워드', 'claude.attachments': '첫 메시지·턴에 붙는 첨부', 'claude.fileMentions': '@파일 언급 첨부', 'claude.autoCompact': '컨텍스트가 차면 자동 compact', 'claude.featureFlags': 'Anthropic 서버가 정하는 단계 공개 기능·A/B 시험 (advisor·PushNotification 도구, 프롬프트 문단 몇 개)',
    'slcode.tools': 'Subagent·BackgroundRun·FlowNext 등 slcode 도구', 'claude.contextFiles': '작업 폴더와 그 위 폴더의 CLAUDE.md·AGENTS.md 를 slcode 가 싣기', 'claude.apiSkill': '내장 claude-api 스킬', 'claude.ccSkill': '내장 Claude Code 안내 스킬', 'claude.policySkills': '내장 정책 스킬' };
  const unitDraft = new Map();
  // 항목의 영향 (session.unitEffect) — 이름을 누르면 오른쪽 칸에 그 항목이 넣고 빼는 글. 받은 것은 core 가 다시 뜨거나 세션·모델이 바뀌면 버린다
  const effects = new Map(); // 키 → { loading } | { error } | { now, on, off }
  let unitSel = null;
  /** 받은 것이 없으면 받기 시작한다 — 오른쪽 칸을 그릴 때마다 불러, 모델이 바뀌어 버린 뒤에도 고른 항목을 다시 받는다 */
  const ensureEffect = (k) => {
    // 스킬·서브에이전트 줄은 첫 메시지의 목록에서 그 줄을 찾으면 된다 — Claude Code 를 다시 돌리지 않는다. 도구(tool:)만 core 가 잰다
    if (k.includes(':') && kindOf(k) !== 'tool') {
      if (!prompt || prompt.loading) return { loading: true };
      if (prompt.error) return { error: prompt.error };
      const name = k.slice(k.indexOf(':') + 1), list = prompt.context.flatMap((c) => ctxSplit(c)).find((x) => x.nm === (kindOf(k) === 'agent' ? '서브에이전트 목록' : '스킬 목록'))?.text ?? '';
      const line = list.split(/\n(?=- )/).find((l) => l === `- ${name}` || l.startsWith(`- ${name}: `)) ?? '';
      return { now: true, on: line ? [{ where: 'context', text: line }] : [], off: [] };
    }
    if (get().profile) return { nofx: true }; // 프로필은 돌고 있는 세션이 없어 견줄 미리 보기가 없다
    if (effects.has(k)) return effects.get(k);
    const { id } = get(), at = key;
    effects.set(k, { loading: true });
    rpc('session.unitEffect', { id, unit: k }).then((v) => v, (e) => ({ error: e.message })).then((v) => { if (key === at) { effects.set(k, v); paint(); } });
    return effects.get(k);
  };
  /** 스위치를 누른 항목을 고른다 — 목록 탭이면 그 줄(rowK), 고급 설정 탭이면 오른쪽 칸의 항목 */
  const pickUnit = (k, rowK) => { if (rowK) { sel.set(tab, rowK); jump = rowK; } else if (tab === 'adv') unitSel = k; paint(); };
  /** 지금 값 — 저장만 해 둔 값(적용 대기)이 있으면 그것. 줄 하나가 항목인 것(키에 ':')은 core 가 적힌 것만 주므로 없으면 켜짐. */
  const unitNow = (sv, k) => (k in CHOICES || TEXTS.has(k) ? (k in (sv.unitsSaved ?? {}) ? sv.unitsSaved[k] : sv.units?.[k]) : sv.unitsSaved?.[k] ?? sv.units?.[k] ?? (k.includes(':') ? true : undefined));
  /** 스위치 값 — 저장 전 값이 있으면 그것 */
  const unitOn = (sv, k) => (unitDraft.has(k) ? unitDraft.get(k) ?? defOf(k) : unitNow(sv, k));
  /** 꺼진 줄로 보이는가 — 값을 고르는 항목은 '사용 안함' */
  const offOf = (sv, k) => { const v = unitOn(sv, k); return TEXTS.has(k) ? !lineCount(v) : v === false || v === 'off'; };
  /** 글 항목의 줄 수 — 빈 줄·# 줄은 세지 않는다 (contextFiles.extraFiles 와 같은 규칙) */
  const lineCount = (v) => (typeof v === 'string' ? v.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length : 0);
  const unitOf = (k) => (k?.includes(':') ? [k, ...(DYN[kindOf(k)]?.(k.slice(k.indexOf(':') + 1)) ?? [])] : [...PROMPT_UNITS, ...UNITS.flatMap(([, , items]) => items)].find(([x]) => x === k));
  /** 상위 항목이 꺼져 쓰이지 않는 줄 */
  const locked = (sv, k) => { const up = unitOf(k)?.[3]; return !!up && unitOn(sv, up) === false; };
  /** 켜고 끄는 스위치 — 왼쪽 줄 끝과 오른쪽 칸 머리에 같은 것. 지금 값(sv.units)을 받기 전·저장 중·상위가 꺼졌을 때는 잠근다 */
  const unitSw = (sv, k, nm, rowK) => {
    const now = unitNow(sv, k);
    // 글 항목은 줄 끝에 적은 줄 수만 — 고치는 곳은 오른쪽 칸 (unitPane)
    if (TEXTS.has(k)) { const c = lineCount(unitOn(sv, k)); return h('span', { class: 'ucount' }, c ? `${c}개` : '없음'); }
    if (k in CHOICES) {
      // 값이 없으면 'Claude Code 기본' 이 보이고 고를 수는 없다 — 값을 지우는 것은 되돌리기 단추(프로필)
      const v = unitOn(sv, k);
      return h('select', { class: 'usel', 'aria-label': nm, disabled: sv.saving || now === undefined || locked(sv, k) ? '' : null,
        onclick: (e) => e.stopPropagation(),
        onchange: (e) => {
          if (e.target.value === now) unitDraft.delete(k); else unitDraft.set(k, e.target.value);
          pickUnit(k, rowK);
          if (sv.prof) commit();
        } },
        v == null ? h('option', { value: '', disabled: '', selected: '' }, 'Claude Code 기본') : null,
        ...CHOICES[k].map(([val, label]) => h('option', { value: val, selected: v === val ? '' : null }, label)));
    }
    return h('input', { type: 'checkbox', role: 'switch', class: 'sw', 'aria-label': `${nm} 켜기`, checked: (unitDraft.has(k) ? unitDraft.get(k) ?? defOf(k) : now) ? '' : null, disabled: sv.saving || now == null || locked(sv, k) ? '' : null,
      onchange: (e) => {
        if (e.target.checked === now) unitDraft.delete(k); else unitDraft.set(k, e.target.checked);
        pickUnit(k, rowK);
        if (sv.prof) commit();
      } });
  };
  /** 이름 — 저장 전에 바꿨으면 기울이고 * 를 붙인다. 저장하면 draft 가 비어 돌아온다 (사용자 2026-11-30, 플러그인 이름도 같이 12-01) */
  const edName = (nm, edited, tag = 'span') => h(tag, { class: `unm${edited ? ' edited' : ''}` }, edited ? `${nm}*` : nm);
  const unitName = (k, nm, tag) => edName(nm, unitDraft.has(k), tag);
  /** 목록 탭의 스위치 줄 — 고르면 오른쪽에 혼자(solo), 켜고 껐을 때의 차이. rowK 는 목록에서의 줄 키 */
  const unitItem = (g, k, rowK = `u${k}`, more = {}) => {
    const sv = g.session(), [, nm, , up] = unitOf(k);
    return it(rowK, nm, null, () => unitPane(g, k), { solo: true, sub: !!up, off: offOf(sv, k) || locked(sv, k), label: unitName(k, nm), end: unitSw(sv, k, nm, rowK), ...more });
  };
  /** 접히는 무리 — 머리줄 끝(side)에는 평소와 다른 것만 */
  const fold = (id, title, side, kids) => {
    const on = opened.has(id);
    return h('div', { class: 'ufold' },
      // 펼침 화살표는 줄 끝 — 첫 쪽 진입 줄과 같은 축. 모양(⌄·⌃)으로 넘어감(›)과 가른다 (사용자 2026-12-12, GPT·Gemini 의견)
      h('button', { class: 'ufh', 'aria-expanded': String(on), onclick: () => { if (on) opened.delete(id); else opened.add(id); paint(); } }, h('span', { class: 'nm' }, title), side ? h('span', { class: 'sd' }, side) : null, glyph('next')),
      on ? h('div', { class: 'ufb' }, ...kids) : null);
  };
  /** 이름을 누르면 오른쪽에 내용, 스위치는 줄 끝 (사용자 2026-11-30) */
  const unitRow = (sv, [k, nm, , up]) => h('div', { class: `urow${offOf(sv, k) || locked(sv, k) ? ' off' : ''}${up ? ' sub' : ''}`, 'data-u': k },
    h('button', { class: 'uopen', 'aria-current': String(unitSel === k), onclick: () => pickUnit(k) }, unitName(k, nm)), unitsetOr(sv, k), unitSw(sv, k, nm));
  const unitsetOr = (sv, k) => unsetBtn(sv, k);
  const changed = (items) => { const c = items.filter(([k]) => unitDraft.has(k)).length; return c ? `바꿈 ${c}` : null; };
  /** 그 쪽(page)의 무리 — 지금 세션에 있는 항목만 */
  const groupsOf = (sv, page) => UNITS.filter(([id]) => pageOfGroup(id) === page).map(([id, t, items]) => [id, t, items.filter(([k]) => (sv.units ? k in sv.units : sv.vendor === 'claude' || k.startsWith('slcode.')))]).filter(([, , items]) => items.length);
  const unitFolds = (sv, page) => groupsOf(sv, page)
    .map(([id, t, items]) => {
      const rare = items.filter(([k]) => RARE.has(k));
      return fold(id, t, changed(items), [...items.filter(([k]) => !RARE.has(k)).map((u) => unitRow(sv, u)),
        rare.length ? fold(`${id}.rare`, `드물게 쓰는 도구 ${rare.length}`, changed(rare), rare.map((u) => unitRow(sv, u))) : null]);
    });
  /** 무리를 펼치고 그 줄로 — '이 세션만 바꾼 것' 의 줄을 눌렀을 때 */
  const reveal = (ids, q) => { for (const i of ids) opened.add(i); paint(); const el = info.querySelector(q); el?.scrollIntoView({ block: 'nearest' }); el?.querySelector('input.sw')?.focus(); };
  /** 이 세션만 바꾼 것 — 저장된 것(플러그인의 own)과 저장 전에 바꾼 것. 스위치는 제자리(플러그인은 플러그인 탭, 나머지는 고급 설정 탭의 무리 안)에만 두고 여기서는 그 줄로 간다. [이름, 저장 전인가, 있는 곳, 가기] */
  const sessionOwn = (rows) => [
    ...rows.filter(([raw, p]) => draft.has(raw.name) || p.own != null).map(([raw]) => [raw.name, draft.has(raw.name), '플러그인', () => { tab = 'plug'; sel.set('plug', `g${raw.name}`); paint(); }]),
    ...PROMPT_UNITS.filter(([k]) => unitDraft.has(k)).map(([, nm]) => [nm, true, '프롬프트', () => { tab = 'prompt'; paint(); }]),
    ...[...unitDraft.keys()].filter((k) => k.includes(':')).map((k) => { const n = k.slice(k.indexOf(':') + 1), kind = kindOf(k), t = kind === 'sys' ? 'prompt' : kind.startsWith('skill') ? 'skill' : 'tool';
      return [unitOf(k)[1], true, { prompt: '프롬프트', skill: '스킬', tool: '도구' }[t], () => { tab = t; if (t !== 'prompt') sel.set(t, kind.startsWith('skill') ? `s${n}` : kind === 'agent' ? `a${n}` : `t:${n}`); paint(); }]; }),
    ...UNITS.flatMap(([, t, items]) => items.filter(([k]) => unitDraft.has(k)).map(([k, nm]) => [nm, true, `고급 설정 · ${t}`, () => goUnit(k)]))];
  /** 고급 설정 탭의 그 항목으로 — 무리를 펼치고 고른다 */
  const goUnit = (k) => { const [id] = UNITS.find(([, , items]) => items.some(([x]) => x === k)); tab = 'adv'; unitSel = k; advPage = pageOfGroup(id); reveal(RARE.has(k) ? [id, `${id}.rare`] : [id], `[data-u="${k}"]`); };
  const WHERE = { system: '시스템 프롬프트', context: '첫 유저 프롬프트' };
  const whereName = (w) => WHERE[w] ?? (w.startsWith('tool:') ? `도구 · ${w.slice(5)}` : w);
  const whereRank = (w) => (w === 'system' ? 0 : w === 'context' ? 2 : 1);
  const n = (ps) => ps.reduce((m, p) => m + p.text.length, 0).toLocaleString();
  /** diff 처럼 — 스위치 값에서 모델이 받는 글은 초록, 받지 않는 글은 빨강. 들어가는 곳마다 묶는다 */
  function diffView(g, e, on) {
    const pieces = [...(on ? e.on : e.off).map((p) => ({ ...p, add: true })), ...(on ? e.off : e.on).map((p) => ({ ...p, add: false }))];
    const wheres = [...new Set(pieces.map((p) => p.where))].sort((a, b) => whereRank(a) - whereRank(b));
    return wheres.map((w) => {
      const ps = pieces.filter((p) => p.where === w), add = ps.filter((p) => p.add), del = ps.filter((p) => !p.add);
      return h('section', { class: 'dgrp' },
        h('div', { class: 'dlb' }, h('span', { class: 'nm' }, whereName(w)),
          add.length ? h('span', { class: 'cadd' }, `+${n(add)}자`) : null, del.length ? h('span', { class: 'cdel' }, `−${n(del)}자`) : null),
        ...ps.map((p) => h('div', { class: `dblk ${p.add ? 'add' : 'del'}` }, h('pre', { tabindex: '0' }, p.text), g.copyBtn(p.text))));
    });
  }
  /** 오른쪽 칸 — 고른 항목의 스위치(오른쪽 위)와, 스위치 값에서 모델이 받는 글의 차이. top 이면 스위치는 그 줄 이름 줄(lbend)에 있어 여기 두지 않는다 */
  function unitPane(g, which = unitSel, { title, brief, top } = {}) {
    const u = which && unitOf(which);
    if (!u) return [h('div', { class: 'uidle' }, h('b', {}, '항목을 골라 보세요'), h('p', { class: 'note' }, '왼쪽에서 항목 이름을 누르면, 켰을 때와 껐을 때 모델이 받는 글을 비교할 수 있습니다.'))];
    const sv = g.session(), [k, nm, note] = u;
    if (TEXTS.has(k)) return textPane(g, sv, k, nm, note);
    const [, upName] = unitOf(u[3]) ?? [];
    const head = h('div', { class: 'uhead' }, h('div', { class: 'ut2' }, title === '' ? null : unitName(k, title ?? nm, 'b'), note ? h('code', { class: 'ukey' }, note) : null,
      locked(sv, k) ? h('p', { class: 'note' }, `'${upName}' 항목이 꺼져 있어 지금은 쓰이지 않습니다.`) : null), top ? null : h('span', { class: 'uend' }, unsetBtn(sv, k), unitSw(sv, k, nm)));
    if (k === 'slcode.autoContextFiles') return [head,
      h('p', { class: 'note' }, '기존 지침 다음에 홈, 프로젝트, 추가 지침 파일 순으로 읽습니다. 프로젝트는 가장 가까운 Git 루트이며 Git 밖에서는 작업 폴더입니다.'),
      sv.vendor === 'claude' && unitOn(sv, 'claude.contextFiles') === 'off' ? h('p', { class: 'note' }, 'Claude의 지침 파일 삽입이 꺼져 있어 자동 읽기가 적용되지 않습니다.') : null,
      !sv.prof && !unitOn(sv, k) ? h('p', { class: 'note' }, '이전 대화에 전달한 지침은 남습니다.') : null];
    const e = ensureEffect(k);
    if (e.nofx) { const fx = FEATURES[k] ?? (k.includes(':') ? DYN_FEATURE[kindOf(k)] : undefined), on = !!unitOn(sv, k) && !offOf(sv, k) && !locked(sv, k);
      // 기능 줄이 제목과 같으면(도구의 '이 도구 쓰기') 빼고, 세션 구성 창으로 가라는 안내도 뺀다 (사용자 2026-12-10)
      return [head, fx && fx !== (title ?? nm) ? h('dl', { class: 'utot' }, h('dt', {}, '기능'), h('dd', { class: on ? 'fon' : 'foff' }, glyph(on ? 'check' : 'x'), h('span', {}, fx))) : null]; }
    if (e.loading) return [head, h('div', { class: 'empty', role: 'status', 'aria-live': 'polite' }, k.startsWith('slcode.') ? '받아 오는 중…' : 'Claude Code 에서 받아 오는 중… 몇 초 걸릴 수 있고 요금은 들지 않습니다.')];
    if (e.error) return [head, empty('내용을 받아 오지 못했습니다.'), h('p', { class: 'note' }, e.error), h('button', { class: 'lnk-btn', onclick: () => { effects.delete(k); pickUnit(k); } }, '다시 시도')];
    // 지침 파일 삽입 — 지금 값으로 싣는 글 그대로. 바꾼 값은 다음 기동부터 (ticket profile-default-trim)
    if (k in CHOICES) return [head,
      h('dl', { class: 'utot' }, h('dt', {}, '싣는 글'), h('dd', {}, e.on.length ? h('span', { class: 'cadd' }, `+${n(e.on)}자`) : e.now == null ? 'Claude Code 가 자기 규칙으로 읽습니다' : '없음')),
      unitDraft.has(k) ? h('p', { class: 'note' }, '저장하면 다음 기동부터 바뀝니다. 아래는 지금 값으로 싣는 글입니다.') : null,
      ...(e.on.length ? diffView(g, e, true) : [])];
    const next = unitDraft.has(k) ? unitDraft.get(k) : e.now;
    const same = !e.on.length && !e.off.length, fx = FEATURES[k] ?? (k.includes(':') ? DYN_FEATURE[kindOf(k)] : undefined);
    if (same && !fx) return [head, empty('이 세션에서는 켜고 꺼도 모델이 받는 글이 바뀌지 않습니다')];
    // 프롬프트 전체 글자 수 — 스위치 값에서 받는 글(+)과 받지 않는 글(−) (사용자 2026-11-30), 그 아래 기능이 있는지 (12-01)
    const add = next ? e.on : e.off, del = next ? e.off : e.on, has = next && !locked(sv, k); // 상위가 꺼졌으면 켜 둬도 기능은 없다
    return [head,
      h('dl', { class: 'utot' },
        h('dt', {}, '프롬프트'), h('dd', {}, same ? '바뀌지 않음' : [add.length ? h('span', { class: 'cadd' }, `+${n(add)}자`) : null, del.length ? h('span', { class: 'cdel' }, `−${n(del)}자`) : null]),
        fx ? [h('dt', {}, '기능'), h('dd', { class: has ? 'fon' : 'foff' }, glyph(has ? 'check' : 'x'), h('span', {}, fx))] : null),
      ...(same || brief ? [] : diffView(g, e, next))];
  }
  const FILE_STATE = { loaded: ['check', '준비됨', 'fon'], duplicate: ['minus', '중복 제외', 'fdup'], missing: ['x', '찾지 못함', 'foff'] };
  /** 추가 지침 파일 칸 (ticket custom-context-files) — 여러 줄 글과, 세션이면 지금 값으로 줄마다 실렸는지. 글은 칸을 떠날 때 반영한다(입력마다 다시 그리면 커서를 잃는다) */
  function textPane(g, sv, k, nm, note) {
    const v = unitOn(sv, k) ?? '', e = g.profile || unitNow(sv, k) === undefined ? null : ensureEffect(k);
    const head = h('div', { class: 'uhead' }, h('div', { class: 'ut2' }, unitName(k, nm, 'b'), note ? h('code', { class: 'ukey' }, note) : null), h('span', { class: 'uend' }, unsetBtn(sv, k)));
    const ta = h('textarea', { class: 'uxta', rows: '6', spellcheck: 'false', 'aria-label': nm, placeholder: '~/.claude/CLAUDE.md\ndocs/RULES.md', disabled: sv.saving ? '' : null,
      onchange: (ev) => { const t = ev.target.value, now = unitNow(sv, k) ?? null, next = t.trim() ? t : null; if (next === now) unitDraft.delete(k); else unitDraft.set(k, next); pickUnit(k); if (sv.prof) commit(); } });
    ta.value = v;
    const files = e?.files ?? [];
    return [head,
      h('p', { class: 'note' }, '한 줄에 경로 하나를 적습니다. ~ 는 홈 폴더, 상대 경로는 세션의 작업 폴더 기준입니다. 이미 실리는 파일과 겹치면 빼고, 나머지를 다른 지침 파일 뒤에 함께 싣습니다.'),
      ta,
      unitDraft.has(k) ? h('p', { class: 'note' }, sv.prof ? '' : '저장하면 다음 기동부터 바뀝니다. 아래는 지금 값의 결과입니다.') : null,
      g.profile ? h('p', { class: 'note' }, '파일을 찾았는지는 이 프로필로 연 세션의 세션 구성 창에서 보입니다.')
      : e?.loading ? h('div', { class: 'empty', role: 'status' }, '확인하는 중…')
      : e?.error ? h('p', { class: 'note' }, e.error)
      : files.length ? h('ul', { class: 'uxfiles' }, ...files.map((f) => { const [gl, label, cls] = FILE_STATE[f.state]; return h('li', { class: cls, title: f.path }, glyph(gl), h('code', {}, f.line), h('span', { class: 'dim' }, label)); })) : null];
    // 더해지는 글(diffView)은 보이지 않는다 — 줄마다 결과만 (사용자 2026-12-12 "안 보고 싶어")
  }
  const toTab = (t, label) => h('button', { class: 'ghost lnk', onclick: () => { tab = t; paint(); } }, label);

  /** 프로필 줄 — 세션 탭에서 유일하게 바꾸는 값 (ticket slcode-profile-builtin-revamp, 사용자 결정 2026-12-04). 첫 메시지 뒤에 바꾸면 턴이 끝난 뒤 같은 대화로 다시 뜬다 */
  const profPick = (g) => {
    const ps = g.profiles, cur = ps.want ?? ps.current;
    return h('span', { class: 'ppick' },
      h('span', { class: 'hero-seg' }, ...ps.profiles.map((p) => h('button', { class: 'seg', 'aria-pressed': String(p.name === cur), title: p.summary, onclick: () => g.act.setProfile(p.name) }, p.name))),
      h('span', { class: 'dim' }, ps.profiles.find((p) => p.name === cur)?.summary ?? ''),
      ps.turned ? h('span', { class: 'dim' }, '바꾸면 지금 턴이 끝난 뒤 다시 띄웁니다. 도구와 지시문이 바뀌어 다음 턴은 프롬프트 캐시 없이 읽습니다')
      // 첫 메시지 전에 고른 프로필은 보낼 때 띄운다 — 그때까지 다른 탭은 지금 core 의 것 (ticket profile-start-friction)
      : ps.want && ps.want !== ps.current ? h('span', { class: 'dim' }, `첫 메시지를 보낼 때 적용합니다. 그 전의 도구·스킬·플러그인 탭은 지금 프로필(${ps.current})의 것입니다`) : null);
  };
  // ---- 세션에서 바꾼 것을 프로필에 (ticket slcode-profile-builtin-revamp 할 것 3, 사용자 2026-12-09) — 이 세션만 바꾼 값(저장한 것과 저장 전에 바꾼 것)을 지금 프로필에 덮어쓰거나 새 프로필로.
  // 세션의 프로필은 바꾸지 않는다(바꾸면 다시 띄워 다음 턴이 캐시 없이 읽는다) — 새 프로필은 다음 세션부터 고른다. 덮어쓰면 세션만 바꾼 값은 프로필과 같아져 지운다
  let profNote = null; // 저장한 뒤 세션 탭에 남기는 한 줄
  /** 이 세션만 바꾼 값 — 저장 전 값이 저장한 값을 덮는다. null(프로필대로)은 뺀다 */
  const ownValues = (sv) => {
    const plugins = {}, units = {};
    for (const p of sv.plugins ?? []) { const d = draft.has(p.name) ? draft.get(p.name) : p.own; if (d != null) plugins[p.name] = d; }
    for (const [k, v] of Object.entries({ ...(sv.unitsOwn ?? {}), ...Object.fromEntries(unitDraft) })) if (v != null) units[k] = v;
    return { plugins, units };
  };
  const setList = ({ plugins, units }) => Object.entries({ ...plugins, ...units }).map(([k, v]) => `${k}=${typeof v === 'string' ? v : v ? 'on' : 'off'}`);
  async function toProfile() {
    const g = viewOf(get()), sv = g.session(), name = g.profiles.current, own = ownValues(sv), set = setList(own);
    if (!set.length) return;
    try { await rpc('profile.set', { name, set }); } catch (e) { profNote = `저장하지 못했습니다: ${e.message}`; paint(); return; }
    // 세션만 바꾼 값은 이제 프로필 값과 같다 — 지워서 '이 세션만 바꾼 것' 에 남지 않게. 값만 남기므로(later) 다시 띄우지 않는다
    const clear = (o) => Object.fromEntries(Object.keys(o).map((k) => [k, null]));
    draft.clear(); unitDraft.clear();
    await g.act.saveConfig({ plugins: clear(Object.fromEntries((sv.plugins ?? []).filter((p) => p.own != null).map((p) => [p.name, 1]))), units: clear(sv.unitsOwn ?? {}) }, true);
    profNote = `프로필 ${name} 에 ${set.length}개를 저장했습니다. 이 프로필로 여는 새 세션부터 적용됩니다`;
    void g.act.reloadProfiles?.(); // 프로필 줄의 요약이 바뀌었다
    paint();
  }
  async function toNew() {
    const g = viewOf(get()), sv = g.session(), name = nameIn.value.trim(), set = setList(ownValues(sv));
    if (!name) { nameErr.textContent = '이름을 넣어 주세요'; return; }
    try {
      await rpc('profile.add', { name, from: g.profiles.current });
      if (set.length) await rpc('profile.set', { name, set });
    } catch (e) { nameErr.textContent = e.message; return; }
    askName.close();
    profNote = `프로필 ${name} 을 만들었습니다. 새 세션에서 고를 수 있습니다`;
    void g.act.reloadProfiles?.(); // 프로필 줄에 새 이름이 생긴다
    paint();
  }
  /** 세션 탭의 '프로필에 저장' 줄 */
  const profSave = (g, sv, n) => {
    const ps = g.profiles;
    return h('div', { class: 'pvprof' },
      h('button', { class: 'ghost', disabled: !n || sv.saving ? '' : null, title: n ? `이 세션만 바꾼 ${n}개를 프로필 ${ps.current} 에 씁니다` : '이 세션만 바꾼 것이 없습니다',
        onclick: () => void toProfile() }, `현재 프로필(${ps.current})에 덮어쓰기`),
      h('button', { class: 'ghost', disabled: sv.saving ? '' : null, title: '지금 프로필에 이 세션만 바꾼 것을 얹어 새 프로필을 만듭니다', onclick: () => { nameIn.value = ''; nameErr.textContent = ''; askName.showModal(); nameIn.focus(); } }, '새 프로필로 저장'),
      profNote ? h('span', { class: 'dim' }, profNote) : null);
  };
  /** 세션 탭 (사용자 2026-12-01) — 지금 상태만 보이는 읽기 전용 한 칸(프로필 줄만 고른다, 2026-12-04). 켜고 끄는 것은 수와 꺼진 이름만 보이고 그 탭으로 가는 단추를 둔다 */
  function sessionSheet(g) {
    const sv = g.session();
    const rows = (sv.plugins ?? []).map((raw) => [raw, drafted(raw)]);
    const own = sessionOwn(rows), code = (v) => (v ? h('code', {}, v) : null);
    const off = UNITS.flatMap(([, , items]) => items).filter(([k]) => sv.units && k in sv.units && (offOf(sv, k) || locked(sv, k))).map(([, nm]) => nm);
    return [
      kv([['모델', [vendorTag(sv.vendor), sv.provider ?? '공식 계정', sv.model ?? '—', sv.effort].filter(Boolean).join(' · ')], ['프로필', g.profiles ? profPick(g) : sv.profile], ['권한 모드', sv.mode], ['작업 폴더', code(sv.cwd && home(sv.cwd))],
        ['프롬프트', h('span', { class: 'pline' }, promptText(sv), toTab('prompt', '프롬프트 탭에서 보기'))], ['알림', promptNote(sv)],
        ['플러그인', rows.length ? h('span', { class: 'pline' }, `${rows.length}개 중 ${rows.filter(([, p]) => p.on).length}개 켜짐`, toTab('plug', '플러그인 탭에서 보기')) : null],
        ['고급 설정', sv.units ? h('span', { class: 'pline' }, off.length ? `꺼짐 ${off.length} · ${off.join(', ')}` : '모두 켜짐', toTab('adv', '고급 설정 탭에서 보기')) : null],
        ['세션 id', code(sv.id)], [`${vendorTag(sv.vendor)} 세션 id`, code(sv.vendorSessionId)]]),
      busyNote(sv),
      own.length ? h('div', { class: 'uown' }, h('h3', {}, `이 세션만 바꾼 것 ${own.length}`),
        ...own.map(([nm, edited, where, go]) => h('button', { class: 'uexc', onclick: go }, edName(nm, edited), h('span', { class: 'dim' }, `${where} · ${edited ? '저장 전' : '저장됨'}`), glyph('next')))) : null,
      g.profiles && sv.vendor === 'claude' ? profSave(g, sv, setList(ownValues(sv)).length) : null];
  }
  /** 고급 설정 탭의 왼쪽 칸 — 접히는 무리 안에 켜고 끄는 항목. 오른쪽 칸은 고른 항목의 영향(unitPane) */
  const advSheet = (g) => {
    const sv = g.session();
    if (advPage && !groupsOf(sv, advPage).length) advPage = null; // 그 하네스의 세션이 아니다(Codex 세션 등)
    // 쪽 머리 — 칸 위에 붙는 경로 바: [‹] 쪽 이름 · 무리 수(바꾼 수). 옅은 면과 아랫선으로 아래 목록과 가르고, 스크롤해도 남는다
    // (사용자 2026-12-12 — 무리 줄과 같은 꼴의 '‹ Claude', 작은 링크 + 큰 제목을 거쳐 GPT·Gemini 의 두 안 가운데 골랐다)
    if (advPage) {
      const groups = groupsOf(sv, advPage);
      return [h('div', { class: 'upage' }, h('button', { class: 'uback', title: '고급 설정으로', 'aria-label': '고급 설정으로', onclick: () => { advPage = null; paint(); } }, glyph('back')),
        h('h3', { class: 'utitle' }, PAGES[advPage][0]), h('span', { class: 'sd' }, changed(groups.flatMap(([, , items]) => items)) ?? `${groups.length}개 무리`)),
      busyNote(sv), h('div', { class: 'ufolds' }, ...unitFolds(sv, advPage))];
    }
    // 첫 쪽 (목록형, 사용자 2026-12-12 — 시안 넷 가운데) — '하네스' 아래 쪽마다 진입 줄(오른쪽에 무리 수나 바꾼 수), 그 밑에 어느 쪽에도 없는 무리의 줄을 무리 이름 소제목 아래 바로
    const pages = Object.entries(PAGES).filter(([p]) => groupsOf(sv, p).length).map(([p, [title]]) => {
      const groups = groupsOf(sv, p);
      return h('button', { class: 'uplist', 'data-page': p, onclick: () => { advPage = p; unitSel = null; paint(); } }, h('span', { class: 'nm' }, title),
        h('span', { class: 'sd' }, changed(groups.flatMap(([, , items]) => items)) ?? `${groups.length}개 무리`), glyph('next'));
    });
    const common = groupsOf(sv, null).map(([, title, items]) => h('section', { class: 'usec' }, h('div', { class: 'usect' }, title), ...items.map((u) => unitRow(sv, u))));
    return [busyNote(sv), pages.length ? h('section', { class: 'usec' }, h('div', { class: 'usect' }, '하네스'), ...pages) : null, ...common];
  };

  /** 탭 이름 옆의 수 (ticket slcode-session-config-tab-counts, 사용자 2026-12-04) — 셀 수 있는 탭만, 탭 안 묶음 제목과 같은 값. 아직 모르면(첫 턴 전·받는 중) 붙이지 않는다 */
  function tabCount(g, k) {
    if (k === 'tool') return g.ready ? g.ready.tools.length : null;
    if (k === 'skill') return g.ready ? g.ready.skills.length : null;
    if (k === 'memory') return g.context?.files?.length ?? null;
    // 플러그인은 켜진 것만 — 에이전트 플러그인은 켜 둔 것, Claude Code 플러그인은 실린 것(실린 것만 보인다). 꺼진 줄까지 세면 세션 탭의 'N개 중 M개 켜짐' 과 어긋나 보였다 (사용자 2026-12-09)
    if (k === 'plug') {
      const mine = g.session().plugins ?? [], loaded = (g.ready?.plugins ?? []).map((p) => p.name.replace(/@inline$/, ''));
      return mine.filter((p) => p.on).length + loaded.filter((n) => !mine.some((p) => p.name === n)).length;
    }
    return null;
  }
  function paint() {
    const g = viewOf(get());
    if (g.key !== key) { key = g.key; prompt = null; src = null; cat = null; filter = null; sel.clear(); files.clear(); dirs.clear(); pick.clear(); effects.clear(); }
    if (!isOpen()) return;
    if (['prompt', 'skill', 'tool'].includes(tab) && !prompt) load('prompt'); // 스킬·도구 탭은 줄마다 첫 메시지에서 빠질 글을 보인다
    if (!g.profile && tab === 'memory') g.loadContext();
    else if (!src) load('src');
    if (tab !== 'memory' && !cat && !g.profile && !g.ready && g.vendor === 'claude' && g.id) loadCat(g.id);
    // 프로필과 지침 파일 기록을 제공하지 않는 하네스에는 컨텍스트 파일 탭이 없다.
    tabs.replaceChildren(...TABS.filter(([k]) => k !== 'memory' || (!g.profile && g.vendor !== 'antigravity')).map(([k, t]) => { const n = tabCount(g, k); return h('button', { 'aria-current': String(tab === k), onclick: () => { tab = k; paint(); } }, k === 'session' && g.profile ? '일반' : t, n == null ? null : h('span', { class: 'n' }, String(n))); }));
    if (!inline && tabs.scrollWidth > tabs.clientWidth) tabs.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const sv = g.session();
    if (draftOf !== (sv.id ?? g.key)) { draft.clear(); unitDraft.clear(); unitSel = null; profNote = null; draftOf = sv.id ?? g.key; }
    for (const n of draft.keys()) if (sv.plugins && !sv.plugins.some((p) => p.name === n)) draft.delete(n); // 지워진 플러그인
    acts.replaceChildren(...saveActs(g, sv)); // 바꾼 것은 탭을 바꿔도 남는다
    lead.replaceChildren(...[g.parts?.lead?.()].flat().filter(Boolean)); // 프로필 창 — 탭 앞의 프로필 이름 (사용자 2026-12-12)
    // 세션·고급 설정 탭은 목록 없이(.one) — 세션은 한 칸, 고급 설정은 두 칸(.two: 왼쪽 무리, 오른쪽은 고른 항목의 영향)
    body.classList.toggle('one', tab === 'session' || tab === 'adv');
    body.classList.toggle('memory', tab === 'memory');
    body.classList.toggle('two', tab === 'adv');
    if (tab === 'session' || tab === 'adv') {
      const was = shownTab === tab ? [...info.children].map((c) => c.scrollTop) : [];
      const cols = tab === 'session' ? [h('div', { class: 'sxl' }, ...(sv.prof ? profSheet(g) : sessionSheet(g)).filter(Boolean))]
        : [h('div', { class: 'sxl' }, ...advSheet(g).filter(Boolean)), h('div', { class: 'sxr upane' }, ...unitPane(g).filter(Boolean))];
      info.replaceChildren(...cols); shownTab = tab;
      cols.forEach((c, i) => { c.scrollTop = was[i] ?? 0; });
      return;
    }
    // 거르면 출처가 다른 줄과, 줄이 없어진 묶음 이름을 뺀다
    const flt = tab === 'memory' || tab === 'plug' ? null : filter; // 플러그인 탭은 출처로 거르지 않는다 — 플러그인이 출처다
    const all = (tab === 'prompt' ? promptItems(g) : tab === 'memory' ? memoryItems(g) : tab === 'plug' ? plugItems(g) : tab === 'skill' ? skillItems(g) : toolItems(g)).filter((x) => x && (x.k == null || !flt || x.tag === flt));
    const shown = flt ? all.filter((x) => !x.part).filter((x, i, l) => !x.sec || (l[i + 1] && !l[i + 1].sec)) : all; // 소제목(part)은 출처라 거르면 뺀다
    const rows = shown.filter((x) => x.k != null);
    const cur = rows.find((x) => x.k === sel.get(tab)) ?? rows.find((x) => !x.solo); // 고른 것이 없으면 첫 줄 — 스위치 줄(solo)은 고르면 Claude Code 를 한 번 돌리므로 건너뛴다
    list.replaceChildren(...[
      flt ? h('div', { class: 'filter' }, h('span', {}, `출처: ${flt}`), h('button', { class: 'ghost', title: '거르기 풀기', 'aria-label': '거르기 풀기', onclick: () => { filter = null; paint(); } }, glyph('x'))) : null,
      // 안내 줄(empty 등 DOM)은 먼저 — DOM 요소에도 part 속성(DOMTokenList)이 있어 소제목으로 그려졌다
      ...shown.map((x) => (x instanceof Node ? x : x.sec ? h('div', { class: 'gl' }, x.sec) : x.part ? h('div', { class: 'gp' }, h('span', { class: 'nm' }, x.part)) : x.k == null ? x
        : (h('button', { class: `it${x.off ? ' off' : ''}${x.sub ? ' sub' : ''}`, 'data-k': x.k, 'aria-current': String(x === cur), onclick: () => { if (!SINGLE.includes(tab) && goto(x.k)) return; sel.set(tab, x.k); jump = x.k; paint(); } },
          h('span', { class: 'nm' }, x.label ?? x.short ?? x.nm), x.side ? h('span', { class: 'sz' }, x.side) : null, x.bad ? h('span', { class: 'bad' }, x.bad) : null,
          x.tag && !x.notag ? h('span', { class: 'tag', title: `이 출처만 보기 (${x.tag})`, onclick: (e) => { e.stopPropagation(); filter = x.tag; paint(); } }, x.tag.replace(/^플러그인 /, '')) : null, // 목록에는 플러그인 이름만 (사용자 2026-12-10)
          x.rowSw && x.sw ? h('span', { class: 'rsw', onclick: (e) => e.stopPropagation() }, x.sw()) : null)))),
      flt && !rows.length ? empty('이 탭에는 이 출처의 것이 없습니다') : null].filter(Boolean));
    // 오른쪽 칸은 세 탭 모두 같은 꼴 — 줄마다 작은 이름·출처·복사 단추와 그 아래 내용, 원문 상자는 눌러 포커스를 둘 수 있다(Ctrl+A).
    // 지시문은 고른 줄이 든 묶음의 줄을 모두 쌓고(지시문은 system prompt 와 첫 메시지를 한 화면에 잇지 않는다), 도구·스킬·플러그인은 고른 줄 하나만 (사용자 2026-11-27)
    const stack = !SINGLE.includes(tab) && !cur?.solo;
    let grp = null, curGrp = null;
    for (const x of shown) { if (x.sec) grp = x.sec; else if (x === cur) curGrp = grp; }
    const cuts = tab === 'prompt'; // 숨기기 단추는 끈 조각이 없어도 늘 보인다 (사용자 2026-12-02)
    const view = `${tab}|${stack ? curGrp : cur?.k}`, top = shownTab === view ? info.scrollTop : 0;
    const out = [];
    let box = null;
    grp = null;
    for (const x of rows.length ? shown : []) {
      if (x.sec) grp = x.sec;
      if (grp !== curGrp || (stack ? x.solo : x !== cur)) continue;
      if (x.cut && hideCut && stack) continue;
      if (x.sec) { out.push(h('div', { class: 'gh' }, h('b', {}, x.sec), h('span', {}, x.note ?? GROUP_NOTE[x.sec] ?? ''), cuts ? h('button', { class: 'ghost tgl', 'aria-pressed': String(hideCut), onclick: () => { hideCut = !hideCut; paint(); } }, '비활성화된 프롬프트 숨기기') : null)); box = null; }
      else if (x.part) { out.push(h('div', { class: 'gh2' }, h('b', {}, x.part), h('span', {}, x.note ?? ''))); box = null; }
      else if (x.solo) out.push(h('div', { class: 'upane' }, ...x.info().filter(Boolean)));
      else if (x.k != null) {
        if (!box) out.push(box = h('div', { class: 'grp' }));
        const text = typeof x.text === 'function' ? x.text() : x.text;
        box.append(h('section', { 'data-k': x.k, class: x.cut ? 'cut' : x.rowSw || x.kind ? 'unit' : null }, h('div', { class: 'lb' }, h('span', { class: 'nm' }, x.nm), (x.kind ?? x.tag) ? h('span', {}, x.kind ?? x.tag) : null, x.link || (x.end && !x.paned) ? h('span', { class: 'lbend' }, x.link, x.paned ? null : x.end) : null, text != null ? g.copyBtn(text) : null), ...x.info().filter(Boolean)));
      }
    }
    for (const p of out.flatMap((x) => [...x.querySelectorAll('pre')])) p.tabIndex = 0;
    const keepOpen = tab === 'memory' && shownTab === view && info.querySelector('details[open]');
    info.replaceChildren(...out);
    if (keepOpen) info.querySelector('details')?.setAttribute('open', '');
    shownTab = view;
    info.scrollTop = top;
    if (stack && jump && goto(jump, top > 0)) jump = null;
    if (tab === 'memory' && jump) mark(jump);
    if (!stack || hideCut) jump = null; // 숨긴 조각의 줄을 누르면 갈 자리가 없다
  }

  /** which 를 주면 그 탭으로, k 를 주면 목록에서 그 줄을 고른다 */
  // 창을 열 때 프로필 목록을 다시 읽는다 — 세션 탭의 프로필 줄이 다른 곳(superlite Settings 카드)에서 고친 것을 모른다 (ticket profile-menu-stale)
  const open = (which, k) => { if (!dialog.open) files.clear(); tab = which ?? 'session'; if (k) { sel.set(tab, k); jump = k; } filter = null; if (!inline && !dialog.open) { dialog.showModal(); void get().act?.reloadProfiles?.(); } paint(); };
  /** 새 벤더 프로세스·다시 싣기 — 받은 것을 버리고 보이면 다시 받는다 */
  const reset = () => { prompt = null; src = null; cat = null; files.clear(); dirs.clear(); effects.clear(); paint(); };
  return { dialog, open, paint, reset };
}
