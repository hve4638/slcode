// 세션 구성 (ticket slcode-sidebar-revamp, 사용자 결정 2026-11-26) — 사이드바의 한 줄을 누르면 뜨는 창. 이 세션의 모델이 무엇을 받는지와 각 기능이 어디서 왔는지를 보인다.
// 위의 네 탭: 세션(하네스·모델·프롬프트 출처·에이전트 플러그인 켜고 끄기·세션 상태, 창을 열면 먼저 — ticket slcode-session-config-session-tab) | 프롬프트(system prompt 조각, 보내는 순서대로 — 2026-11-30 지시문에서 이름만 바꿈) | AGENTS.md(첫 메시지에 붙는 CLAUDE.md 같은 지시 파일, 사용자 2026-11-26 — 벤더 중립 이름) | 기능(스킬·도구·서브에이전트·훅·플러그인).
// 왼쪽은 목록, 오른쪽은 고른 줄의 정보. 줄 끝의 출처를 누르면 그 출처의 것만 남는다(플러그인이 무엇을 넣었나도 이것으로).
// system prompt 글은 session.promptPreview (core 가 Claude Code 를 가짜 API 에 한 번 돌려 받는다 — 몇 초, 요금 없음), 출처·지시 파일은 session.sources, 파일 원문은 file.get, 스킬 하위 파일은 file.list.
// Claude Code 내장 스킬·도구·서브에이전트는 원문이 Claude Code 안에 있어 이름만, 한 줄로 접는다. 쓰는 프롬프트 고르기·에이전트 플러그인 다시 싣기·MCP 다시 연결은 그 줄의 정보에 app.js 가 만든 조각(parts)을 넣는다.
import { closeOnBackdrop, glyph } from './settings.js';
import { translateButton } from './translate.js';
import { blockTag, ctxSplit, ctxTag, mcpTag, splitHeads, styleFile, tagOf, vendorTag } from './origin.js';

const TABS = [['session', '세션'], ['prompt', '프롬프트'], ['memory', 'AGENTS.md'], ['feat', '기능']];
const GROUP_NOTE = { 'system prompt': '요청의 system 에 들어가는 글', '첫 메시지': '첫 사용자 메시지에 Claude Code 가 붙이는 글' };
const HOOK_FROM = { user: '사용자', project: '프로젝트', local: '프로젝트 local' };
const kchars = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k자` : `${n}자`);
const fmtSize = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)}KB` : `${n}B`);
const utf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
const mcpOf = (t) => /^mcp__(.+?)__/.exec(t)?.[1];

/** h: app.js 의 요소 생성기, rpc: transport.request,
 *  get(): { id, ready, vendor, key, mcp, agentPlugins, translator, copyBtn(text), parts: { prompt(), plugins(), mcp(name) } } — key 가 바뀌면(세션·모델) 받은 것을 버린다. parts 는 Node 또는 null */
export function previewDialog(h, rpc, get) {
  let tab = 'session', filter = null, key = null, prompt = null, src = null; // prompt·src(session.sources): { loading } | { error } | 결과
  const sel = new Map(); // 탭 → 고른 줄의 k
  const files = new Map(); // 파일 경로 → { loading } | { error } | { text } | { binary } (file.get)
  const dirs = new Map(); // 폴더 → { loading } | { error } | { files, truncated } (file.list)
  const pick = new Map(); // 스킬 이름 → 고른 하위 파일(상대 경로)
  const tabs = h('div', { class: 'tabs' }), acts = h('div', { class: 'pvsave' }), list = h('div', { class: 'pvl' }), info = h('div', { class: 'pvb doc' }), body = h('div', { class: 'pvc' }, list, info);
  const dialog = h('dialog', { class: 'pvd' },
    h('header', {}, h('h2', {}, '세션 구성'), tabs, acts, h('button', { class: 'ghost x', title: '닫기', 'aria-label': '닫기', onclick: () => dialog.close() }, glyph('x'))),
    body);
  closeOnBackdrop(dialog);
  // 지시문·AGENTS.md 탭은 줄을 차례로 쌓는다 — 목록의 줄을 누르면 그 자리로 스크롤하고(다른 묶음의 줄이면 그 묶음의 글로 바꾼다), 스크롤하면 지금 보는 줄을 목록에 표시한다 (사용자 2026-11-27)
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
    if (tab === 'feat' || lock) return;
    const top = info.getBoundingClientRect().top + 64;
    const cur = secs().filter((x) => x.getBoundingClientRect().top <= top).at(-1);
    if (cur && sel.get(tab) !== cur.dataset.k) { sel.set(tab, cur.dataset.k); mark(cur.dataset.k); }
  });

  function load(which) {
    const { id } = get();
    if (!id) return;
    const k = key;
    const set = (v) => { if (key !== k) return; if (which === 'prompt') prompt = v; else src = v; paint(); };
    set({ loading: true });
    rpc(which === 'prompt' ? 'session.promptPreview' : 'session.sources', { id }).then(set, (e) => set({ error: e.message }));
  }
  /** 받은 것이 있으면 그것, 없으면 받기 시작하고 { loading } */
  function cached(map, k, method) {
    const v = map.get(k);
    if (v) return v;
    const kk = key;
    map.set(k, { loading: true });
    rpc(method, { path: k }).then((r) => (method === 'file.list' ? r : /^text\/|json|xml|javascript/.test(r.mediaType) ? { text: utf8(r.data) } : { binary: `${r.mediaType} · ${fmtSize(r.size)}` }), (e) => ({ error: e.message }))
      .then((x) => { if (key === kk) { map.set(k, x); paint(); } });
    return { loading: true };
  }

  const empty = (t, err) => h('div', { class: `empty${err ? ' err' : ''}` }, t);
  const kv = (rows) => h('div', { class: 'kv' }, ...rows.filter(([, v]) => v != null).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]));
  // 글 상자 — superlite 카드로 열었으면(translator 가 있으면) 오른쪽 위에 대화와 같은 번역 단추 (사용자 2026-11-26)
  const pre = (t) => {
    const p = h('pre', {}, t);
    const tr = get().translator;
    return tr ? h('div', { class: 'tx' }, p, translateButton({ text: t, body: p, translate: tr.translate })) : p;
  };
  const wait = (v, f, msg = '불러오는 중…') => (!v || v.loading ? [empty(msg)] : v.error ? [empty(`받지 못했습니다: ${v.error}`, true)] : f(v));
  const fileBody = (p) => { const v = cached(files, p, 'file.get'); return v.loading ? empty('불러오는 중…') : v.error ? empty(`받지 못했습니다: ${v.error}`, true) : v.binary ? empty(`글이 아닌 파일 (${v.binary})`) : pre(v.text); };
  const names = (l) => h('div', { class: 'names' }, ...l.map((n) => h('div', {}, n)));
  const home = (p) => p.replace(/^\/(root|home\/[^/]+)(?=\/)/, '~');
  // 목록 한 줄: { k, nm, tag?, side?, bad?, text?(복사 단추가 복사할 원문 또는 그것을 주는 함수), info: () => Node[] }, 묶음 이름은 { sec }, 그 밖의 Node 는 그대로
  const it = (k, nm, tag, infoOf, more = {}) => ({ k, nm, tag, info: infoOf, ...more });

  /** 지시문 — system prompt 조각, 그 뒤 첫 메시지에 Claude Code 가 붙인 글 */
  function promptItems(g) {
    const { vendor } = g;
    // 벤더 글은 잇닿은 것을 한 줄로 — 과금 표지·정체성 한 줄·정적·동적 블록은 누구 세션이든 같다
    const merge = (blocks) => blocks.reduce((a, b) => { const l = a.at(-1); if (l?.source === 'vendor' && b.source === 'vendor' && l.text != null && b.text != null) l.text += `\n\n${b.text}`; else a.push({ ...b }); return a; }, []);
    const out = [{ sec: 'system prompt' }, ...wait(prompt, (p) => {
      const bs = merge(p.blocks);
      const ctx = p.context.flatMap((t, i) => ctxSplit(t).map((x, j) => {
        const f = styleFile(src, /^Output Style: (.+)$/.exec(x.nm)?.[1]);
        return it(`c${i}.${j}`, x.nm, ctxTag(g, src, x), () => [f ? kv([['위치', h('code', {}, f.path)]]) : null, pre(x.text)], { side: kchars(x.text.length), text: x.text });
      }));
      // 프로필 프롬프트를 쓰는 세션이면 그 첫 줄의 정보에 새 판 적용·바꾸기(app.js 의 조각) — 무엇을 쓰는지는 꼬리표가 보인다, 벤더 기본이면 두지 않는다 (사용자 2026-11-26)
      return [...bs.flatMap((b, i) => splitHeads(b, vendor).map((x, j) => it(b.source === 'prompt' && j === 0 ? 'sp' : `b${i}.${j}`, x.nm, blockTag(b, vendor), () => [
        b.source === 'prompt' && j === 0 ? g.parts.prompt() : null,
        x.text == null ? empty(`${vendor === 'antigravity' ? 'Antigravity' : 'Codex'} 가 넣는 기본 지시문은 볼 수 없습니다`) : pre(x.text)], { side: x.text == null ? null : kchars(x.text.length), text: x.text }))),
        ...(ctx.length ? [{ sec: '첫 메시지', ...(vendor === 'antigravity' ? { note: '첫 사용자 메시지를 agy 가 감싸는 글' } : {}) }, ...ctx] : [])];
    }, vendor === 'codex' ? '불러오는 중…' : vendor === 'antigravity' ? '불러오는 중… agy 를 격리 폴더에서 가짜 게이트웨이로 한 번 돌려 받습니다 (요금 없음, 내 ~/.gemini 설정은 빠짐)' : '불러오는 중… Claude Code 를 한 번 돌려 받습니다 (요금 없음)')];
    return out;
  }

  /** AGENTS.md — Claude Code 가 첫 메시지에 원문 그대로 붙이는 지시 파일(CLAUDE.md, @ 로 부른 파일), 붙는 순서대로 */
  function memoryItems(g) {
    if (g.vendor === 'codex' || g.vendor === 'antigravity') return [empty(`${g.vendor === 'codex' ? 'Codex' : 'Antigravity'} 세션은 지시 파일 목록을 보이지 않습니다`)];
    return wait(src, (s) => (!s.memory.length ? [empty(g.ready ? '없음' : '첫 턴 뒤')]
      : s.memory.map((m) => it(`m${m.path}`, m.path.split('/').pop(), tagOf(m.source), () => [kv([['위치', h('code', {}, m.path)], ['출처', tagOf(m.source)]]), fileBody(m.path)],
        { side: home(dirOf(m.path)), text: () => files.get(m.path)?.text }))));
  }

  /** 기능 — 스킬·도구·서브에이전트·훅·플러그인. 이름은 session.ready, 출처는 session.sources */
  function featItems(g) {
    const { ready } = g;
    if (!ready) return [empty('첫 턴 뒤')];
    if (!src || src.loading || src.error) return wait(src, () => []);
    const s = src, sup = s.supported;
    const fold = (k, what, l, note) => it(k, `Claude Code 내장 ${what}`, 'Claude Code', () => [empty(note), names(l)], { side: String(l.length) });
    const out = [{ sec: `스킬 ${ready.skills.length}` }];
    if (!sup) out.push(...ready.skills.map((n) => it(`s${n}`, n, null, () => [empty('Codex 세션은 스킬의 출처를 보이지 않습니다')])));
    else {
      out.push(...s.skills.filter((k) => k.source !== 'builtin').map((k) => it(`s${k.name}`, k.name, tagOf(k.source, k.plugin), () => {
        if (!k.path) return [kv([['출처', tagOf(k.source, k.plugin)]]), empty('SKILL.md 를 찾지 못했습니다')];
        const dir = dirOf(k.path), d = cached(dirs, dir, 'file.list'), cur = pick.get(k.name) ?? 'SKILL.md';
        return [kv([['출처', tagOf(k.source, k.plugin)], ['위치', h('code', {}, dir)]]),
          d.loading ? empty('불러오는 중…') : d.error ? empty(`받지 못했습니다: ${d.error}`, true)
            : h('div', { class: 'files' }, ...d.files.map((f) => h('button', { class: 'it', 'aria-current': String(f.path === cur), onclick: () => { pick.set(k.name, f.path); paint(); } }, h('span', { class: 'nm' }, f.path), h('span', { class: 'sz' }, fmtSize(f.size)))),
              d.truncated ? empty('파일이 많아 앞의 것만 보입니다') : null),
          fileBody(`${dir}/${cur}`)];
      }, { text: () => (k.path ? files.get(`${dirOf(k.path)}/${pick.get(k.name) ?? 'SKILL.md'}`)?.text : null) })));
      const bi = s.skills.filter((k) => k.source === 'builtin').map((k) => k.name);
      if (bi.length) out.push(fold('sb', '스킬', bi, '원문은 Claude Code 안에 있어 볼 수 없습니다.'));
    }
    // 도구 — MCP 서버마다 한 줄(그 서버의 도구는 정보에), 나머지는 내장 한 줄
    out.push({ sec: `도구 ${ready.tools.length}` });
    for (const m of g.mcp) {
      const own = ready.tools.filter((t) => mcpOf(t) === m.name);
      out.push(it(`t${m.name}`, `MCP ${m.name}`, mcpTag(g, m), () => [g.parts.mcp(m.name), own.length ? kv([['도구', own.map((t) => t.replace(/^mcp__.+?__/, '')).join('\n')]]) : null],
        { side: own.length ? String(own.length) : null, bad: m.status === 'failed' ? 'failed' : null }));
    }
    const bt = ready.tools.filter((t) => !mcpOf(t));
    if (bt.length) out.push(fold('tb', '도구', bt, 'Claude Code 안에 들어 있는 도구입니다.'));
    // 서브에이전트 — Task 도구가 부르는 것
    if (ready.agents.length) {
      out.push({ sec: `서브에이전트 ${ready.agents.length}` });
      if (!sup) out.push(...ready.agents.map((n) => it(`a${n}`, n, null, () => [])));
      else {
        out.push(...s.agents.filter((a) => a.source !== 'builtin').map((a) => it(`a${a.name}`, a.name, tagOf(a.source, a.plugin),
          () => [kv([['출처', tagOf(a.source, a.plugin)], ['위치', a.path ? h('code', {}, a.path) : null]]), a.path ? fileBody(a.path) : null], { text: () => (a.path ? files.get(a.path)?.text : null) })));
        const ba = s.agents.filter((a) => a.source === 'builtin').map((a) => a.name);
        if (ba.length) out.push(fold('ab', '서브에이전트', ba, 'Claude Code 안에 들어 있는 서브에이전트입니다.'));
      }
    }
    // 훅
    if (!sup) out.push({ sec: '훅' }, empty('Codex 세션은 훅 목록을 보이지 않습니다'));
    else if (s.hooks.length) out.push({ sec: `훅 ${s.hooks.length}` }, ...s.hooks.map((x, i) => {
      const from = HOOK_FROM[x.source] ?? tagOf(x.source, x.name);
      return it(`h${i}`, x.matcher ? `${x.event} · ${x.matcher}` : x.event, from, () => [kv([['이벤트', x.event], ['matcher', x.matcher], ['출처', from]]), pre(x.what)], { text: x.what });
    }));
    // 플러그인 — 출처 자체. 그 플러그인이 넣은 것만 보기로 이어진다
    const plug = ready.plugins.map((p) => ({ ...p, name: p.name.replace(/@inline$/, '') }));
    if (plug.length) out.push({ sec: `플러그인 ${plug.length}` }, ...plug.map((p) => {
      const agent = g.agentPlugins.includes(p.name), inside = p.path === 'builtin', by = tagOf(agent ? 'agent' : 'plugin', p.name);
      return it(`g${p.name}`, p.name, inside ? 'Claude Code' : null, () => [
        kv([['종류', inside ? 'Claude Code 내장 플러그인' : agent ? 'slcode 에이전트 플러그인' : 'Claude Code 플러그인'], ['위치', inside ? null : h('code', {}, p.path ?? p.source)]]),
        agent ? g.parts.plugins() : null,
        inside ? null : h('button', { class: 'by', onclick: () => { filter = by; paint(); } }, '이 플러그인이 넣은 것만 보기')]);
    }));
    return out;
  }

  // ---- 세션 탭 (ticket slcode-session-config-session-tab, 사용자 2026-11-30) — 하네스(벤더를 이 화면에서는 하네스라 부른다, 사용자 2026-11-30)·모델·프로바이더, 프롬프트 출처, 에이전트 플러그인(이 세션만 켜고 끄기), 그 밖의 세션 상태
  const promptText = (sv) => (!sv.prompt || !sv.prompt.name ? `${vendorTag(sv.vendor)} 기본` : sv.prompt.failed ? `${vendorTag(sv.vendor)} 기본 (${sv.prompt.name} 적용 못 함)` : `프로필 프롬프트 ${sv.prompt.name} v${sv.prompt.version}`);
  const promptNote = (sv) => (sv.prompt?.failed ? sv.prompt.failed : sv.prompt?.name && sv.prompt.latest == null ? '지워진 프롬프트입니다' : sv.prompt?.name && sv.prompt.latest > sv.prompt.version ? `새 판 v${sv.prompt.latest} 이 있습니다` : null);
  const plugState = (p) => (!p.on ? '꺼짐' : p.later ? '새 세션부터' : p.gone ? '다시 띄우면 빠짐' : p.stale ? '설정 바뀜' : '켜짐');
  // 바꾼 것은 저장하기 전까지 화면에만 (사용자 2026-11-30) — draft: 이름 → true·false·null(프로필대로). 저장하면 session.setPlugins 한 번
  const draft = new Map();
  let draftOf = null; // draft 를 만든 세션 id — 세션이 바뀌면 버린다
  /** 저장 전 값을 얹은 줄 — on·own 은 저장하면 될 값 */
  const drafted = (p) => {
    if (!draft.has(p.name)) return p;
    const d = draft.get(p.name);
    return { ...p, on: d ?? p.profileOn, own: d ?? undefined, later: false, gone: false, stale: false };
  };
  /** 지금 저장된 것과 같아지면 draft 에서 뺀다 — 프로필을 따르던 줄을 프로필과 같은 값으로 되돌린 것도 같다 */
  const choose = (p, d) => { if (d === null ? p.own == null : p.own === d || (p.own == null && d === p.profileOn)) draft.delete(p.name); else draft.set(p.name, d); paint(); };
  const badges = (p) => [p.builtin ? h('span', { class: 'bdg' }, '내장') : null, p.own != null ? h('span', { class: 'bdg own' }, '이 세션만') : null];
  /** 켜고 끄는 스위치 — 저장 중이면 모두 잠근다. raw 는 저장된 줄 */
  const sw = (sv, raw, p) => h('input', { type: 'checkbox', role: 'switch', class: 'sw', 'aria-label': `${p.name} 켜기`, checked: p.on ? '' : null, disabled: sv.saving ? '' : null, onchange: (e) => choose(raw, e.target.checked) });
  const backBtn = (sv, raw, p) => (p.own != null ? h('button', { class: 'ghost lnk', disabled: sv.saving ? '' : null, title: '이 세션의 선택을 지우고 프로필 설정을 따릅니다', onclick: () => choose(raw, null) }, '프로필대로') : null);
  const busyNote = (sv) => (sv.saving ? empty(sv.running ? '저장했습니다. 턴이 끝나면 다시 띄워 적용합니다' : '저장했습니다. 다시 띄우는 중…') : null);
  const plugHint = '바꾼 뒤 저장해야 이 세션에 적용됩니다. 저장하면 턴이 끝난 뒤 같은 대화로 다시 떠서 지시문까지 다음 턴부터 적용되고, 대화 전체가 캐시를 한 번 새로 씁니다.';
  /** 되돌리기·저장 — 바꾼 것이 있을 때만 창 머리줄의 닫기 단추 옆에 (사용자 2026-11-30) */
  const saveActs = (g, sv) => (!draft.size || sv.saving ? [] : [
    h('button', { class: 'ghost', onclick: () => { draft.clear(); paint(); } }, '되돌리기'),
    h('button', { class: 'primary', onclick: async () => { if (await g.act.savePlugins(Object.fromEntries(draft))) { draft.clear(); paint(); } } }, '저장')]);
  const reloadRow = (g, sv) => (sv.plugins?.some((p) => p.on && p.stale && !p.gone) ? h('button', { disabled: sv.reloading ? '' : null, onclick: () => g.act.reloadPlugins() }, sv.reloading ? '다시 싣는 중…' : '바뀐 설정 다시 싣기') : null);
  const others = (sv) => [['프로필', sv.profile], ['권한 모드', sv.mode], ['세션 id', sv.id ? h('code', {}, sv.id) : null], [`${vendorTag(sv.vendor)} 세션 id`, sv.vendorSessionId ? h('code', {}, sv.vendorSessionId) : null], ['작업 폴더', sv.cwd ? h('code', {}, home(sv.cwd)) : null]];
  const toPrompt = () => h('button', { class: 'ghost lnk', onclick: () => { tab = 'prompt'; paint(); } }, '프롬프트 탭에서 보기');

  /** 한 칸 요약 (사용자 2026-11-30, 프로토타입 B) — 절마다 이름·값 표, 플러그인은 스위치가 앞에 붙은 표 */
  function sessionSheet(g) {
    const sv = g.session();
    const rows = (sv.plugins ?? []).map((raw) => [raw, drafted(raw)]);
    const sec = (t, ...kids) => h('section', { class: 'sx' }, h('h3', {}, t), ...kids);
    return [
      sec('모델', kv([['하네스', vendorTag(sv.vendor)], ['프로바이더', sv.provider ?? '공식 계정'], ['모델', sv.model ?? '—'], ['effort', sv.effort]])),
      sec('프롬프트', kv([['기본 시스템 프롬프트', promptText(sv)], ['알림', promptNote(sv)]]), h('div', { class: 'row' }, toPrompt())),
      sv.plugins ? sec(`에이전트 플러그인 ${rows.filter(([, p]) => p.on).length}/${rows.length}`,
        rows.length ? h('table', { class: 'ptab' }, h('tbody', {}, ...rows.map(([raw, p]) => h('tr', { class: p.on ? '' : 'off' },
          h('td', {}, sw(sv, raw, p)), h('td', { class: 'nm' }, p.name, ...badges(p)), h('td', { class: 'dim' }, p.version ?? ''), h('td', { class: p.on && (p.gone || p.stale) && !p.later ? 'warn' : 'dim' }, plugState(p)), h('td', {}, backBtn(sv, raw, p)))))) : empty('설치한 플러그인이 없습니다'),
        busyNote(sv), h('p', { class: 'note' }, plugHint), reloadRow(g, sv)) : null,
      sec('그 밖', kv(others(sv)))];
  }

  function paint() {
    const g = get();
    if (g.key !== key) { key = g.key; prompt = null; src = null; filter = null; sel.clear(); files.clear(); dirs.clear(); pick.clear(); }
    if (!dialog.open) return;
    if (tab === 'prompt' && !prompt) load('prompt');
    if (!src) load('src');
    tabs.replaceChildren(...TABS.map(([k, t]) => h('button', { 'aria-current': String(tab === k), onclick: () => { tab = k; paint(); } }, t)));
    const sv = g.session();
    if (draftOf !== sv.id) { draft.clear(); draftOf = sv.id; }
    for (const n of draft.keys()) if (sv.plugins && !sv.plugins.some((p) => p.name === n)) draft.delete(n); // 지워진 플러그인
    acts.replaceChildren(...saveActs(g, sv)); // 바꾼 것은 탭을 바꿔도 남는다
    // 세션 탭은 목록 없이 한 칸
    body.classList.toggle('one', tab === 'session');
    if (tab === 'session') { const top = shownTab === 'session' ? info.scrollTop : 0; info.replaceChildren(...sessionSheet(g).filter(Boolean)); shownTab = 'session'; info.scrollTop = top; return; }
    // 거르면 출처가 다른 줄과, 줄이 없어진 묶음 이름을 뺀다
    const all = (tab === 'prompt' ? promptItems(g) : tab === 'memory' ? memoryItems(g) : featItems(g)).filter((x) => x && (x.k == null || !filter || x.tag === filter));
    const shown = filter ? all.filter((x, i) => !x.sec || (all[i + 1] && !all[i + 1].sec)) : all;
    const rows = shown.filter((x) => x.k != null);
    const cur = rows.find((x) => x.k === sel.get(tab)) ?? rows[0]; // 고른 것이 없으면 첫 줄
    list.replaceChildren(...[
      filter ? h('div', { class: 'filter' }, h('span', {}, `출처: ${filter}`), h('button', { class: 'ghost', title: '거르기 풀기', 'aria-label': '거르기 풀기', onclick: () => { filter = null; paint(); } }, glyph('x'))) : null,
      ...shown.map((x) => (x.sec ? h('div', { class: 'gl' }, x.sec) : x.k == null ? x
        : h('button', { class: 'it', 'data-k': x.k, 'aria-current': String(x === cur), onclick: () => { if (tab !== 'feat' && goto(x.k)) return; sel.set(tab, x.k); jump = x.k; paint(); } },
          h('span', { class: 'nm' }, x.nm), x.side ? h('span', { class: 'sz' }, x.side) : null, x.bad ? h('span', { class: 'bad' }, x.bad) : null,
          x.tag ? h('span', { class: 'tag', title: '이 출처만 보기', onclick: (e) => { e.stopPropagation(); filter = x.tag; paint(); } }, x.tag) : null))),
      filter && !rows.length ? empty('이 탭에는 이 출처의 것이 없습니다') : null].filter(Boolean));
    // 오른쪽 칸은 세 탭 모두 같은 꼴 — 줄마다 작은 이름·출처·복사 단추와 그 아래 내용, 원문 상자는 눌러 포커스를 둘 수 있다(Ctrl+A).
    // 지시문·AGENTS.md 는 고른 줄이 든 묶음의 줄을 모두 쌓고(지시문은 system prompt 와 첫 메시지를 한 화면에 잇지 않는다), 기능은 고른 줄 하나만 (사용자 2026-11-27)
    const stack = tab !== 'feat';
    let grp = null, curGrp = null;
    for (const x of shown) { if (x.sec) grp = x.sec; else if (x === cur) curGrp = grp; }
    const view = `${tab}|${stack ? curGrp : cur?.k}`, top = shownTab === view ? info.scrollTop : 0;
    const out = [];
    let box = null;
    grp = null;
    for (const x of rows.length ? shown : []) {
      if (x.sec) grp = x.sec;
      if (grp !== curGrp || (!stack && x !== cur)) continue;
      if (x.sec) { out.push(h('div', { class: 'gh' }, h('b', {}, x.sec), h('span', {}, x.note ?? GROUP_NOTE[x.sec] ?? ''))); box = null; }
      else if (x.k != null) {
        if (!box) out.push(box = h('div', { class: 'grp' }));
        const text = typeof x.text === 'function' ? x.text() : x.text;
        box.append(h('section', { 'data-k': x.k }, h('div', { class: 'lb' }, h('span', { class: 'nm' }, x.nm), x.tag ? h('span', {}, x.tag) : null, text != null ? g.copyBtn(text) : null), ...x.info().filter(Boolean)));
      }
    }
    for (const p of out.flatMap((x) => [...x.querySelectorAll('pre')])) p.tabIndex = 0;
    info.replaceChildren(...out);
    shownTab = view;
    info.scrollTop = top;
    if (stack && jump && goto(jump, top > 0)) jump = null;
    if (!stack) jump = null;
  }

  /** which 를 주면 그 탭으로, k 를 주면 목록에서 그 줄을 고른다 */
  const open = (which, k) => { tab = which ?? 'session'; if (k) { sel.set(tab, k); jump = k; } filter = null; if (!dialog.open) dialog.showModal(); paint(); };
  /** 새 벤더 프로세스·다시 싣기 — 받은 것을 버리고 보이면 다시 받는다 */
  const reset = () => { prompt = null; src = null; files.clear(); dirs.clear(); paint(); };
  return { dialog, open, paint, reset };
}
