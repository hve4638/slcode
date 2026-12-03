// raw 보기 (ticket slcode-inspect-raw-chat, 사용자 결정 2026-12-04) — 헤더의 raw 알약이 채팅 칸 위에 모델 API 로 보낸 요청 하나를 그대로 그린다.
// 요청 줄과 헤더, 본문의 낱값(model·max_tokens…), "system"·"tools", "messages"(Codex 는 "input"), 그 요청의 응답 순서. 요약하거나 고쳐 쓰지 않는다.
// 글은 inspect 기록(session.inspectTurn·inspectCall)이다 — 마지막으로 끝난 턴의 호출 중 도구가 실린 마지막 메시지 요청. inspect 가 꺼져 있던 턴은 기록이 없다.
// 블록마다 왼쪽에 넣은 곳(Claude Code·훅·slcode·직접 입력 …)과 블록 type. 넣은 곳은 inspect 창·세션 구성 창과 같은 판별(origin.js)이다.
// 보내지 않은 쪽(모델이 쓴 것)만 상자가 없다 — tool_result 가 user 메시지 안에 있다는 것이 상자로 보인다.
// 긴 글·덧붙인 글은 첫 줄들만 보이다 오른쪽 글자 수 단추로 펼친다. 접힌 동안은 앞부분만 DOM 에 둔다 (수백 개 메시지·수만 자 블록).

import { blockTag, codexName, ctxSplit, ctxTag, locate, toolTag, vendorTag } from './origin.js';

const BODY = ['text', 'thinking', 'arguments', 'output', 'input', 'content', 'summary']; // 블록의 본문이 든 키 — 앞의 것부터. 나머지 키는 본문 위 한 줄로
const HEAD = 600; // 접힌 글이 DOM 에 두는 앞부분
const num = (n) => Number(n).toLocaleString('ko-KR');
const uniq = (a) => [...new Set(a)];
const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
// base64 는 그리지 않는다 — 이미지 하나가 수 MB 다
const pretty = (v) => JSON.stringify(v, (k, x) => (k === 'data' && typeof x === 'string' && x.length > 2000 ? `(${num(x.length)}자 생략)` : x), 2);
const short = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 120 ? `(${num(s.length)}자)` : s; };
const list = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c ?? []);
const isModel = (type) => /call$|^reasoning$|thinking$/.test(type ?? '');

/** 요청 본문에 메시지가 있는가 — Anthropic 의 messages, OpenAI Responses(codex)의 input */
export const isChat = (req) => !!req && (Array.isArray(req.messages) || Array.isArray(req.input));

/** 턴의 호출들에서 그릴 것 — 도구가 실린 마지막 메시지 요청(메인·서브 에이전트), 없으면 마지막 메시지 요청. recs 는 번호 순 { rec, req } */
export function pickCall(recs) {
  const chat = recs.filter((x) => isChat(x.req));
  return [...chat].reverse().find((x) => x.req.tools?.length) ?? chat.at(-1) ?? null;
}

/** 글 하나를 넣은 곳 — [꼬리표, 종류]. c: { vendor, g, src, blocks } (origin.js 의 것) */
function textOrigin(text, c) {
  const s = text.trimStart();
  if (s.startsWith('<system-reminder>')) {
    const tags = uniq(ctxSplit(s, true).map((x) => (c.src || !x.file ? ctxTag(c.g, c.src, x) : vendorTag(c.vendor))));
    return [tags.join(' · ') || vendorTag(c.vendor), tags.length === 1 && tags[0] === '훅' ? 'hook' : 'added'];
  }
  if (s.startsWith('<slcode-')) return ['slcode', 'added'];
  const cx = c.vendor === 'codex' ? codexName(s) : null;
  if (cx) return [cx === 'AGENTS.md' ? '지시 파일' : vendorTag(c.vendor), 'added'];
  return ['직접 입력', 'human'];
}
const sysOrigin = (text, c) => (c.blocks ? uniq(locate(text, c.blocks).map((p) => blockTag(p, c.vendor) ?? p.source)).join(' · ') : '') || vendorTag(c.vendor);

/** 블록 하나를 줄로 — { who, kind, type, meta: [키, 값][], text, json, size }. role 은 'system'|'user'|'assistant'|그 밖(항목 type) */
function blockRow(b, role, c) {
  if (b == null || typeof b !== 'object') b = { type: 'text', text: String(b) };
  const key = BODY.find((k) => b[k] != null);
  const val = key ? b[key] : b;
  const json = typeof val !== 'string';
  const t = b.type ?? '?';
  const [who, kind] = role === 'system' ? [sysOrigin(typeof val === 'string' ? val : '', c), 'added']
    : /^(server_)?tool_use$|call$/.test(t) ? ['도구 호출', '']
    : /^tool_result$|_output$|_result$/.test(t) ? ['도구 결과', '']
    : /thinking$|^reasoning$/.test(t) ? ['모델 생각', '']
    : typeof b.text !== 'string' ? [t, '']
    : role === 'assistant' ? ['모델 답변', 'answer']
    : textOrigin(b.text, c);
  return { who, kind, type: t, meta: key ? Object.entries(b).filter(([k]) => k !== 'type' && k !== key).map(([k, v]) => [k, short(v)]) : [],
    text: json ? pretty(val) : val, json, size: (json ? JSON.stringify(val) : val).length };
}

/** 메시지 배열(messages·input·output)을 묶음으로 — { role, path, boxed, rows }. 역할이 있는 항목은 그 내용 블록마다, 없는 항목(function_call 등)은 항목 하나가 한 줄 */
function groups(items, name, c) {
  return items.map((it, i) => {
    const path = `${name}[${i}]`;
    if (it && typeof it === 'object' && it.role != null && (it.type == null || it.type === 'message')) {
      const sys = it.role === 'system' || it.role === 'developer';
      return { role: it.role, path, boxed: it.role !== 'assistant', rows: list(it.content).map((b) => blockRow(b, sys ? 'system' : it.role, c)) };
    }
    return { role: it?.type ?? '?', path, boxed: !isModel(it?.type), model: isModel(it?.type), rows: [blockRow(it, 'item', c)] };
  });
}

/** 호출 하나(InspectRecord)를 화면 모델로 — DOM 없이. c: { vendor?, g, src, blocks }. 메시지 요청이 아니면 null */
export function rawModel(rec, c) {
  const req = parse(rec.requestFull ?? rec.request);
  if (!isChat(req)) return null;
  const oa = !Array.isArray(req.messages);
  c = { ...c, vendor: oa ? 'codex' : 'claude' };
  const size = (v) => JSON.stringify(v).length;
  const sections = [];
  const sys = oa ? (typeof req.instructions === 'string' ? [{ type: 'text', text: req.instructions }] : null) : req.system != null ? list(req.system) : null;
  if (sys) sections.push({ key: oa ? 'instructions' : 'system', note: oa ? '' : `블록 ${sys.length}개`, size: size(oa ? req.instructions : req.system), rows: sys.map((b) => blockRow(b, 'system', c)) });
  if (Array.isArray(req.tools)) sections.push({ key: 'tools', note: `도구 ${req.tools.length}개`, size: size(req.tools),
    rows: req.tools.map((t, j) => ({ who: toolTag(c.g, c.vendor, t?.name), kind: '', type: `tools[${j}]`, meta: [], text: pretty(t), json: true, size: size(t), tool: true })) });
  const key = oa ? 'input' : 'messages';
  const res = parse(rec.response);
  const out = !res ? null : oa ? (Array.isArray(res.output) ? groups(res.output.filter(Boolean), 'output', c) : null)
    : Array.isArray(res.content) ? [{ role: res.role ?? 'assistant', path: 'response', boxed: false, rows: res.content.filter(Boolean).map((b) => blockRow(b, 'assistant', c)) }] : null;
  return {
    n: rec.n, at: rec.at, model: rec.model, method: rec.method, path: rec.path, status: rec.status, error: rec.error ?? null, reqBytes: rec.reqBytes,
    headers: Object.entries(rec.reqHeaders ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]),
    keys: Object.keys(req),
    params: Object.entries(req).filter(([k]) => k !== key && !sections.some((s) => s.key === k)).map(([k, v]) => [k, JSON.stringify(v)]),
    sections,
    messages: { key, size: size(req[key]), groups: groups(req[key], key, c) },
    response: { note: oa ? res?.status ?? '' : res?.stop_reason ? `stop_reason ${res.stop_reason}` : '', groups: out, text: out ? null : rec.response ?? '' },
  };
}

/** h: app.js 의 요소 생성기, rpc: transport.request, get(): { vendor, mcp, agentPlugins } — 출처 꼬리표에 쓰는 지금 세션의 정보 */
export function rawView(h, rpc, get) {
  const sc = h('div', { class: 'rscroll' }); // 스크롤 칸 — 입력창 쪽 위에서 끝난다 (style.css)
  const el = h('div', { class: 'rawpane', hidden: '' }, sc);
  const opened = new Map(); // 펼친 줄 — 다시 그려도(턴이 끝나 새 요청) 그대로
  let sid = null, shown = null, gen = 0, cur = null; // shown: 그린 턴(turn.end seq), cur: 그린 호출의 기록
  let meta = { id: null, prompt: null, src: null };
  const note = (t, cls = 'rnote') => h('div', { class: cls }, t);

  // 출처에 쓰는 세션 정보 — 오면 다시 그린다 (inspect 창과 같은 것)
  function loadMeta(id) {
    if (meta.id === id) return;
    const m = meta = { id, prompt: null, src: null };
    const redraw = () => { if (meta === m && cur && !el.hidden) draw(); };
    rpc('session.promptPreview', { id }).then((p) => { m.prompt = p; redraw(); }, () => {});
    rpc('session.sources', { id }).then((s) => { m.src = s; redraw(); }, () => {});
  }

  /** 턴(turn.end seq)의 요청을 그린다 — end 가 없으면(끝난 턴이 없다) 안내만. 같은 턴을 다시 부르면 그대로 둔다 */
  async function show(id, end) {
    el.hidden = false;
    if (id === sid && end === shown) return;
    if (id !== sid) { opened.clear(); cur = null; }
    sid = id; shown = end;
    const my = ++gen;
    if (!end) { cur = null; sc.replaceChildren(note('아직 끝난 턴이 없습니다. 턴이 끝나면 그 턴의 마지막 요청을 보입니다.')); return; }
    if (!cur) sc.replaceChildren(note('불러오는 중…'));
    loadMeta(id);
    try {
      const { calls } = await rpc('session.inspectTurn', { id, end });
      // 뒤에서부터 받는다 — 호출 하나가 수 MB 라, 도구가 실린 메시지 요청을 찾으면 멈춘다
      const recs = [];
      for (const c of [...calls].reverse()) {
        const rec = await rpc('session.inspectCall', { id, n: c.n });
        if (my !== gen) return;
        recs.unshift({ rec, req: parse(rec.requestFull ?? rec.request) });
        if (recs[0].req?.tools?.length && isChat(recs[0].req)) break;
      }
      if (my !== gen) return;
      const hit = pickCall(recs);
      if (!hit) { cur = null; sc.replaceChildren(note('이 턴에 기록된 요청이 없습니다. inspect 가 꺼져 있었거나 캐시 정리로 지운 턴입니다.')); return; }
      cur = hit.rec;
      draw();
    } catch (e) { if (my === gen) sc.replaceChildren(note(e.message, 'rnote err')); }
  }

  function draw() {
    const top = sc.scrollTop;
    const m = rawModel(cur, { g: get(), src: meta.src, blocks: meta.prompt?.blocks });
    const pad = (x) => String(x).padStart(2, '0'), d = new Date(m.at);
    const jump = h('select', { class: 'rjump', 'aria-label': '메시지로 이동' }, h('option', { value: '', disabled: '', selected: '' }, '메시지로 이동'));
    const body = h('div', { class: 'rbody' },
      h('div', { class: 'rline' }, h('b', {}, m.method), h('span', {}, m.path),
        h('span', { class: 'rcall' }, `마지막으로 끝난 턴의 요청 #${m.n} · ${m.model ?? ''} · ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${m.error ? ` · ${m.error}` : ''}`),
        h('details', {}, h('summary', {}, h('code', {}, 'headers'), `${m.headers.length}개`), h('pre', {}, m.headers.map(([k, v]) => `${k}: ${v}`).join('\n')))),
      h('div', { class: 'rhead' }, h('b', {}, '요청 본문'), `JSON · 키 ${m.keys.length}개 · 보낸 순서: ${m.keys.join(', ')}`),
      h('div', { class: 'rparams' }, ...m.params.map(([k, v]) => h('div', {}, h('code', {}, `"${k}"`), h('pre', {}, v)))),
      ...m.sections.map((s) => fold(s)),
      h('div', { class: 'rbar' }, h('code', {}, `"${m.messages.key}"`), h('span', { class: 'cnt' }, `메시지 ${m.messages.groups.length}개 · ${num(m.messages.size)}자`), jump),
      ...m.messages.groups.map((g) => group(g, jump)),
      h('div', { class: 'rsep' }, `이 요청의 응답${m.response.note ? ` · ${m.response.note}` : ''}`),
      ...(m.response.groups ? m.response.groups.map((g) => group(g, jump)) : [h('pre', { class: 'rtext' }, m.response.text || (m.status == null ? '응답 없음' : ''))]));
    jump.onchange = () => { body.querySelector(`[data-path="${jump.value}"]`)?.scrollIntoView({ block: 'start' }); jump.selectedIndex = 0; };
    sc.replaceChildren(body);
    sc.scrollTop = top;
  }

  // "system"·"tools" — 접어 둔다. 펼친 것은 다시 그려도 그대로
  function fold(s) {
    const d = h('details', { class: 'rfold' }, h('summary', {}, h('code', {}, `"${s.key}"`), [s.note, `${num(s.size)}자`].filter(Boolean).join(' · ')));
    const key = `fold:${s.key}`;
    const fill = () => { if (!d.querySelector('.rlist')) d.append(h('div', { class: 'rlist' }, ...s.rows.map((r, j) => row(r, `${s.key}[${j}]`)))); };
    if (opened.get(key)) { d.open = true; fill(); }
    d.ontoggle = () => { opened.set(key, d.open); if (d.open) fill(); };
    return d;
  }

  function group(g, jump) {
    jump.append(h('option', { value: g.path }, `${g.path} · ${g.role}`));
    return h('section', { class: `rmsg${g.boxed ? ' boxed' : ''}`, 'data-path': g.path },
      h('div', { class: 'rmh' }, h('span', { class: `rrole${g.boxed ? '' : ' model'}` }, g.role), h('code', {}, g.path), h('span', { class: 'gap' }), g.rows.length > 1 ? `블록 ${g.rows.length}개` : null),
      ...g.rows.map((r, j) => row(r, `${g.path}.${j}`)));
  }

  // 줄 하나 — 넣은 곳·type | 본문 | 글자 수(접을 수 있으면 단추). 덧붙인 글·긴 글·도구 정의는 접힌 채로
  function row(r, key) {
    const pre = h('pre', {});
    const can = r.kind === 'added' || r.kind === 'hook' || r.tool || r.text.length > 260 || r.text.split('\n', 6).length > 5;
    const size = `${num(r.size)}자`;
    const tagged = r.kind === 'added' || r.kind === 'hook';
    const put = (t) => {
      // 감싼 태그는 흐리게 — 글자는 그대로
      if (!tagged) { pre.textContent = t; return; }
      pre.replaceChildren(...t.split(/(<\/?(?:system-reminder|slcode-[a-z-]+)\b[^>]*>)/g).map((p, i) => (i % 2 ? h('span', { class: 'tg' }, p) : p)));
    };
    const side = h('div', { class: 'rsize' });
    const el = h('div', { class: `rrow${r.kind ? ` ${r.kind}` : ''}${r.json ? ' json' : ''}` },
      h('div', { class: 'rwho' }, h('span', { class: 'org' }, r.who), h('code', {}, r.type)),
      h('div', { class: 'rtxt' }, r.meta.length ? h('div', { class: 'rmeta' }, ...r.meta.map(([k, v]) => h('span', {}, `${k} ${v}`))) : null, pre),
      side);
    if (!can) { put(r.text); side.textContent = size; return el; }
    const btn = h('button', { class: 'rexp' }, size, h('i', {}));
    const set = (open) => {
      btn.setAttribute('aria-expanded', String(open)); btn.title = open ? '접기' : '펼치기';
      el.classList.toggle('shut', !open);
      put(open ? r.text : r.text.slice(0, HEAD));
    };
    set(opened.get(key) ?? false);
    btn.onclick = () => { const open = btn.getAttribute('aria-expanded') !== 'true'; opened.set(key, open); set(open); if (!open && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' }); };
    side.append(btn);
    return el;
  }

  return { el, show, hide: () => { el.hidden = true; } };
}
