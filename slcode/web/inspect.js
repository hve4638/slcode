// inspect 모달 (ticket slcode-inspect-proxy, 사용자 결정 2026-10-18) — 턴 마지막 응답 아래 inspect 버튼이 연다.
// 왼쪽은 그 턴 동안 나간 API 호출 목록, 오른쪽은 고른 호출의 탭 대화 | 요약 | raw.
// 메시지 호출(요청 본문에 messages 가 있는 Anthropic, input 이 있는 OpenAI Responses — codex, ticket slcode-inspect-codex)이 아니면 요약과 raw 만 — 모르는 경로도 raw 는 늘 보인다.
// codex 의 WebSocket 호출(method WS)은 보낸 메시지 하나와 받은 이벤트들이고, 증분 요청은 core 가 다시 만든 전체 요청(requestFull)으로 그린다 (raw 는 보낸 그대로).
// 요약·대화는 core 가 저장할 때 만든 파싱된 정보(request·response — SSE 는 메시지 하나로)로, raw 탭만 원본으로 그린다 (ticket slcode-inspect-storage).
// 호출 하나는 카드를 고를 때 받는다 — 요청 하나가 수 MB 다.
// 대화 탭은 요청을 시스템·도구·첫 메시지·대화로 나누고, 지시문은 누가 넣었는지(출처)를 보인다 (ticket slcode-inspect-readability).
// 출처는 세션 구성 창과 같은 판별(origin.js, session.promptPreview·session.sources)이다.

import { closeOnBackdrop, glyph } from './settings.js';
import { blockLabel, blockTag, codexName, ctxSplit, ctxTag, locate, mcpTag, splitHeads, vendorTag } from './origin.js';

const CTX_DEFAULT = 200000; // 컨텍스트 창을 모르는 호출(부수 호출 등)의 막대 끝
const FREE_KEY = 'slcode.inspect.free'; // request 막대에 남은 공간을 보일지 — 브라우저에 기억한다
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
const num = (n) => (n == null ? null : Number(n).toLocaleString());
const pad = (n) => String(n).padStart(2, '0');
const stamp = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const clock = (t) => stamp(t).slice(11);
const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
const hdr = (o, k) => { const v = o?.[k]; return Array.isArray(v) ? v.join(', ') : v; };
const heads = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\n');
const ok = (c) => !c.error && c.status != null && c.status < 400;
const kchars = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k자` : `${n}자`);

/** h: app.js 의 요소 생성기, rpc: transport.request, ctxMax: 지금 세션의 컨텍스트 창 크기(session.status, 모르면 null), copyBtn(text): 복사 아이콘 버튼,
 *  get(): { vendor, mcp, agentPlugins } — 출처 꼬리표에 쓰는 지금 세션의 정보 */
export function inspectDialog(h, rpc, ctxMax, copyBtn, store, get) {
  const count = h('span', { class: 'cnt' });
  const list = h('div', { class: 'ilist' });
  const tabs = h('div', { class: 'itabs' });
  const pane = h('div', { class: 'ipane' });
  const dlg = h('dialog', { class: 'inspect' },
    h('header', {}, h('h2', {}, 'inspect'), count, tabs, h('button', { class: 'ghost x', title: '닫기', 'aria-label': '닫기', onclick: () => dlg.close() }, glyph('x'))),
    h('div', { class: 'ibody' }, h('div', { class: 'ileft' }, list), h('div', { class: 'idetail' }, pane)));
  closeOnBackdrop(dlg);
  const dim = (t) => h('div', { class: 'dim' }, t);
  const errEl = (t) => h('div', { class: 'err' }, t);
  let sid = null, tab = null, gen = 0, showFree = store.get(FREE_KEY) !== 'hide', cur = null;
  const recs = new Map();
  // 출처에 쓰는 세션 정보 — session.promptPreview(system prompt 조각의 출처, core 가 세션마다 받아 둔다)와 session.sources(지시 파일·output style). 오면 지금 탭을 다시 그린다
  let meta = { prompt: null, src: null };

  async function open(id, end) {
    sid = id; recs.clear(); cur = null; const my = ++gen;
    count.textContent = '';
    list.replaceChildren(dim('불러오는 중…')); tabs.replaceChildren(); pane.replaceChildren();
    dlg.showModal();
    loadMeta(id);
    try {
      const { calls } = await rpc('session.inspectTurn', { id, end });
      if (my !== gen) return;
      count.textContent = `호출 ${calls.length}개`;
      if (!calls.length) { list.replaceChildren(dim('이 턴에 기록된 호출이 없습니다. inspect 가 꺼져 있었거나 캐시 정리로 지운 턴입니다.')); return; }
      const cards = calls.map((c, i) => card(c, i, calls[i - 1]));
      list.replaceChildren(...cards);
      cards[0].click();
    } catch (e) { if (my === gen) list.replaceChildren(errEl(e.message)); }
  }
  function loadMeta(id) {
    if (meta.id === id) return;
    const m = meta = { id, prompt: null, src: null };
    const redraw = () => { if (meta === m && cur && dlg.open && tab !== '요약' && tab !== 'raw') select(cur.c, cur.b, true); };
    rpc('session.promptPreview', { id }).then((p) => { m.prompt = p; redraw(); }, () => { m.prompt = { blocks: [], context: [], failed: true }; redraw(); });
    rpc('session.sources', { id }).then((s) => { m.src = s; redraw(); }, () => {});
  }

  // 호출 한 줄 — 번호·경로 끝·상태, 그 아래 시각·크기·소요. 모델은 앞 호출과 다를 때만
  function card(c, i, prev) {
    const path = c.path.split('?')[0].split('/').filter(Boolean).slice(-1)[0] ?? c.path;
    const st = ok(c) ? h('span', { class: 'st ok', title: `${c.status} 성공` }, String(c.status)) : h('span', { class: 'st bad', title: c.error ?? '' }, `${c.status ?? ''} 실패`.trim());
    const b = h('button', { class: 'icard', title: `${c.method} ${c.path}${c.model ? `\n${c.model}` : ''}` },
      h('div', { class: 'top' }, h('span', { class: 'no' }, String(i + 1)), h('span', { class: 'path' }, `${c.method === 'WS' ? 'WS ' : ''}${path}`), st),
      h('div', { class: 'bot' }, `${clock(c.at)} · ↑${kb(c.reqBytes)} · ${(c.ms / 1000).toFixed(1)}s`),
      c.model && c.model !== prev?.model ? h('div', { class: 'model' }, c.model) : null,
      c.error ? h('div', { class: 'cerr' }, c.error) : null);
    b.onclick = () => select(c, b);
    return b;
  }

  async function select(c, b, keep = false) {
    for (const x of list.children) x.classList.toggle('sel', x === b);
    cur = { c, b };
    const my = ++gen, top = pane.scrollTop;
    if (!keep) { pane.replaceChildren(dim('불러오는 중…')); tabs.replaceChildren(); }
    let rec = recs.get(c.n);
    if (!rec) {
      try { rec = await rpc('session.inspectCall', { id: sid, n: c.n }); } catch (e) { if (my === gen) pane.replaceChildren(errEl(e.message)); return; }
      recs.set(c.n, rec);
    }
    if (my !== gen) return;
    const req = parse(rec.requestFull ?? rec.request);
    const oa = Array.isArray(req?.input) && !Array.isArray(req?.messages);
    const isMsg = Array.isArray(req?.messages) || oa;
    const v = { rec, req: isMsg ? req : null, res: isMsg ? parse(rec.response) : null, oa };
    const views = isMsg ? { 대화: talk, 요약: summary, raw } : { 요약: summary, raw };
    if (!views[tab]) tab = Object.keys(views)[0];
    const show = (name, keepTop) => { tab = name; for (const t of tabs.children) t.setAttribute('aria-pressed', String(t.textContent === name)); pane.replaceChildren(...views[name](v).filter((x) => x != null)); pane.scrollTop = keepTop ? top : 0; };
    tabs.replaceChildren(...Object.keys(views).map((name) => h('button', { class: 'tab', onclick: () => show(name) }, name)));
    show(tab, keep);
  }

  // ---- 요약 — 요청·응답 본문과 헤더에서 뽑은 값. 없는 값은 줄을 뺀다 (모델·max_tokens·temperature·thinking·stream 은 '보내지 않음' 으로 남긴다)
  const kv = (rows) => h('dl', { class: 'kv' }, ...rows.filter(([, val]) => val != null && val !== '').flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val)]));
  const sec = (name, ...kids) => h('section', {}, h('h4', {}, name), ...kids);
  const jsonShort = (x) => (typeof x === 'object' ? JSON.stringify(x) : String(x));
  function summary(v) {
    const { rec, req, res, oa } = v;
    // 컨텍스트 사용량 — 대화 탭의 가운데 칸과 같은 구간. 구간을 누르면 대화 탭의 그 줄로 (사용자 2026-11-30, 왼쪽 칸에서 옮김)
    const ctx = req ? sec('컨텍스트', h('div', { class: 'sctx' }, bar(v, split(v).rows, (r) => { dsel = r.bar; dgo = r.bar === 'chat' ? r.k : null; [...tabs.children].find((t) => t.textContent === '대화')?.click(); }))) : null;
    const out = [...(ctx ? [ctx] : []), sec('호출', kv([
      ['요청', `${rec.method} ${rec.path}`], ['상태', rec.status != null ? `${rec.status}${ok(rec) ? ' 성공' : ' 실패'}` : '응답 없음'], ['오류', rec.error],
      ['시각', stamp(rec.at)], ['소요', `${(rec.ms / 1000).toFixed(2)}s`], ['보낸 크기', kb(rec.reqBytes)], ['받은 크기', kb(rec.resBytes)],
      ['content-type', hdr(rec.resHeaders, 'content-type')], ['request-id', hdr(rec.resHeaders, 'request-id')],
    ]))];
    if (oa) out.push(...oaSummary(rec, req, res));
    else if (req) {
      const roles = {};
      for (const m of req.messages) roles[m.role] = (roles[m.role] ?? 0) + 1;
      const th = req.thinking;
      const known = new Set(['model', 'max_tokens', 'temperature', 'top_p', 'top_k', 'thinking', 'stream', 'tool_choice', 'system', 'tools', 'messages', 'stop_sequences']);
      out.push(sec('요청', kv([
        ['모델', req.model ?? '보내지 않음'], ['max_tokens', num(req.max_tokens) ?? '보내지 않음'], ['temperature', req.temperature ?? '보내지 않음'],
        ['top_p', req.top_p], ['top_k', req.top_k], ['thinking', th ? [th.type, th.budget_tokens != null ? `budget ${num(th.budget_tokens)}` : null, th.display].filter(Boolean).join(' · ') : '보내지 않음'],
        ['stream', req.stream != null ? String(req.stream) : '보내지 않음'], ['tool_choice', req.tool_choice && jsonShort(req.tool_choice)], ['stop_sequences', req.stop_sequences && jsonShort(req.stop_sequences)],
        ['system', Array.isArray(req.system) ? `블록 ${req.system.length}개` : req.system ? '문자열' : null], ['tools', req.tools ? `${req.tools.length}개` : null],
        ['messages', `${req.messages.length}개 (${Object.entries(roles).map(([r, n]) => `${r} ${n}`).join(' · ')})`],
        ...Object.keys(req).filter((k) => !known.has(k)).map((k) => [k, jsonShort(req[k])]),
        ['요청 분류', hdr(rec.reqHeaders, 'x-claude-code-request-class')], ['anthropic-beta', hdr(rec.reqHeaders, 'anthropic-beta')?.split(',').join('\n')],
      ])));
    }
    if (res && !oa) {
      const u = res.usage ?? {};
      const blocks = {};
      for (const b of (res.content ?? []).filter(Boolean)) blocks[b.type] = (blocks[b.type] ?? 0) + 1;
      const cw = u.cache_creation;
      out.push(sec('응답', kv([
        ['id', res.id], ['모델', res.model], ['stop_reason', res.stop_reason], ['stop_sequence', res.stop_sequence],
        ['블록', Object.entries(blocks).map(([t, n]) => `${t} ${n}`).join(' · ')], ['오류', res.error && `${res.error.type}: ${res.error.message}`],
      ])), sec('토큰', kv([
        ['입력', num(u.input_tokens)], ['캐시 읽기', num(u.cache_read_input_tokens)],
        ['캐시 쓰기', num(u.cache_creation_input_tokens) && `${num(u.cache_creation_input_tokens)}${cw ? ` (5분 ${num(cw.ephemeral_5m_input_tokens ?? 0)} · 1시간 ${num(cw.ephemeral_1h_input_tokens ?? 0)})` : ''}`],
        ['입력 합계', u.input_tokens != null ? num((u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)) : null],
        ['출력', num(u.output_tokens) && `${num(u.output_tokens)}${u.output_tokens_details?.thinking_tokens ? ` (thinking ${num(u.output_tokens_details.thinking_tokens)})` : ''}`], ['service_tier', u.service_tier],
      ])));
    }
    // 플랜 리밋 — reset 은 시각, utilization 은 % 로. codex(ChatGPT 로그인)는 x-codex-primary·secondary-* (reset-at 은 초 단위 시각, used-percent 는 %)
    const LIMIT = /^(anthropic-ratelimit-|x-codex-(?=primary|secondary|credits))/;
    const limits = Object.keys(rec.resHeaders ?? {}).filter((k) => LIMIT.test(k)).sort();
    if (limits.length) out.push(sec('rate limit', kv(limits.map((k) => {
      const val = hdr(rec.resHeaders, k), name = k.replace(LIMIT, '');
      return [name, /reset(-at)?$/.test(name) && /^\d+$/.test(val) ? stamp(Number(val) * 1000) : /utilization$/.test(name) && !isNaN(val) ? `${Math.round(Number(val) * 100)}%` : /percent$/.test(name) && !isNaN(val) ? `${val}%` : val];
    }))));
    return out;
  }

  // OpenAI Responses (codex) — input 은 항목 배열(message·function_call·reasoning…), 토큰은 input_tokens 가 캐시 읽기를 포함한다
  const kindOf = (it) => (it?.type === 'message' || !it?.type ? it?.role ?? 'message' : it.type);
  function oaSummary(rec, req, res) {
    const out = [];
    const counts = {};
    for (const it of req.input) counts[kindOf(it)] = (counts[kindOf(it)] ?? 0) + 1;
    const sent = rec.requestFull ? parse(rec.request) : null;
    const r = req.reasoning;
    const known = new Set(['type', 'model', 'instructions', 'input', 'tools', 'reasoning', 'stream', 'store', 'tool_choice', 'parallel_tool_calls', 'include', 'prompt_cache_key', 'previous_response_id', 'text', 'client_metadata']);
    out.push(sec('요청', kv([
      ['모델', req.model ?? '보내지 않음'], ['reasoning', r ? [r.effort, r.summary && `summary ${r.summary}`].filter(Boolean).join(' · ') : '보내지 않음'],
      ['stream', req.stream != null ? String(req.stream) : '보내지 않음'], ['store', req.store != null ? String(req.store) : null],
      ['tool_choice', req.tool_choice && jsonShort(req.tool_choice)], ['parallel_tool_calls', req.parallel_tool_calls != null ? String(req.parallel_tool_calls) : null],
      ['instructions', typeof req.instructions === 'string' ? `${num(req.instructions.length)}자` : null], ['tools', req.tools ? `${req.tools.length}개` : null],
      ['input', `${req.input.length}개 (${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(' · ')})`],
      ['보낸 input', sent ? `${(sent.input ?? []).length}개 (WebSocket 증분, 앞 응답 ${sent.previous_response_id} 에 이어서)` : null],
      ['previous_response_id', !sent ? req.previous_response_id : null], ['prompt_cache_key', req.prompt_cache_key], ['include', req.include && jsonShort(req.include)], ['text', req.text && jsonShort(req.text)],
      ...Object.keys(req).filter((k) => !known.has(k)).map((k) => [k, jsonShort(req[k])]),
    ])));
    if (res) {
      const u = res.usage ?? {};
      const items = {};
      for (const it of (res.output ?? []).filter(Boolean)) items[kindOf(it)] = (items[kindOf(it)] ?? 0) + 1;
      out.push(sec('응답', kv([
        ['id', res.id], ['모델', res.model], ['status', res.status], ['출력', Object.entries(items).map(([k, n]) => `${k} ${n}`).join(' · ')],
        ['incomplete', res.incomplete_details?.reason], ['오류', res.error && (res.error.message ?? jsonShort(res.error))], ['service_tier', res.service_tier],
      ])), sec('토큰', kv([
        ['입력 합계', num(u.input_tokens)], ['캐시 읽기', num(u.input_tokens_details?.cached_tokens)],
        ['출력', num(u.output_tokens) && `${num(u.output_tokens)}${u.output_tokens_details?.reasoning_tokens ? ` (reasoning ${num(u.output_tokens_details.reasoning_tokens)})` : ''}`],
        ['합계', num(u.total_tokens)],
      ])));
      // codex 의 사용량 한도 (ChatGPT 로그인 — codex.rate_limits 이벤트)
      const rl = res.codex_rate_limits;
      const win = (w) => w && `${w.used_percent}% 사용 · ${w.window_minutes >= 1440 ? `${w.window_minutes / 1440}일` : `${w.window_minutes / 60}시간`} 창 · ${w.reset_at ? `${stamp(w.reset_at * 1000)} 리셋` : ''}`;
      if (rl) out.push(sec('rate limit', kv([['plan', rl.plan_type], ['primary', win(rl.primary)], ['secondary', win(rl.secondary)], ['limit_reached', rl.limit_reached ? 'true' : null],
        ['credits', rl.credits && (rl.credits.unlimited ? 'unlimited' : rl.credits.has_credits ? rl.credits.balance : null)]])));
    }
    return out;
  }

  // ---- 요청을 줄로 나눈다: 지시문(system 과 벤더·플러그인이 메시지에 붙인 글)·도구 목록·대화(사용자 입력·LLM 응답)·도구 사용(호출·결과). 줄마다 출처 꼬리표
  const WHO = { user: '사용자 입력', assistant: 'LLM 응답', thinking: 'LLM 생각', call: '도구 호출', result: '도구 결과' };
  const BAR_NAME = { sys: '시스템', tools: '도구', first: '첫 메시지', chat: '대화' };
  const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
  const isSys = (r) => r.kind === 'sys' || r.kind === 'inject' || r.kind === 'tools';

  /** 줄: { k, kind, who(꼬리표 — 문자열·배열, 출처를 아직 모르면 null), nm, text(복사·크기), body(): Node[], msg(메시지 번호, system·tools 는 없음), role, cache, bad } */
  function rowsOf({ req, oa }) {
    const g = get(), vendor = oa ? 'codex' : 'claude', blocks = meta.prompt?.blocks;
    const rows = [];
    let at = {};
    const add = (r) => rows.push({ ...at, ...r, k: rows.length, size: r.size ?? (r.text ?? '').length });
    const txt = (t) => () => [h('div', { class: 'txt' }, t)];
    const json = (x) => JSON.stringify(x, null, 2);
    // system 글 — core 가 출처를 정한 조각(slcode·팀·에이전트 플러그인·프로필)을 찾아 자르고, 벤더 글은 머리글마다. Codex 가 붙인 태그 글은 그 이름으로
    const sysText = (text, cache) => {
      let first = true;
      for (const p of blocks ? locate(text, blocks) : [{ source: 'vendor', text }]) {
        const named = oa && p.source === 'vendor' ? codexName(p.text) : null;
        for (const x of named ? [{ nm: named, text: p.text }] : splitHeads(p, vendor)) {
          add({ kind: 'sys', who: blocks ? blockTag(p, vendor) : null, src: p, nm: x.nm, text: x.text, cache: first ? cache : null, body: txt(x.text) });
          first = false;
        }
      }
    };
    const injected = (t) => { for (const x of ctxSplit(t, true)) add({ kind: 'inject', who: meta.src || !x.file ? ctxTag(g, meta.src, x) : null, nm: x.nm, text: x.text, body: txt(x.text) }); };
    const plain = (s) => { const t = s.trim(); if (t) add({ kind: 'user', who: WHO.user, nm: '', text: t, body: txt(t) }); };
    // 사용자 메시지의 글 — system-reminder 는 Claude Code 가 붙인 글이라 떼고, 나머지가 사용자가 쓴 글
    const userText = (t) => { let pos = 0; for (const m of t.matchAll(REMINDER)) { plain(t.slice(pos, m.index)); injected(m[0]); pos = m.index + m[0].length; } plain(t.slice(pos)); };
    const toolTag = (name) => {
      const srv = /^mcp__(.+?)__/.exec(name ?? '')?.[1];
      if (!srv) return vendorTag(vendor);
      const m = g.mcp?.find((y) => y.name === srv);
      return (m && mcpTag(g, m)) || (srv === 'slcode' ? 'slcode' : `MCP ${srv}`);
    };
    const toolsRow = (tools) => {
      const by = {};
      for (const t of tools) { const k = toolTag(t.name); by[k] = (by[k] ?? 0) + 1; }
      add({ kind: 'tools', who: Object.keys(by), tools, tagOf: toolTag, nm: `도구 ${tools.length}개`, note: Object.entries(by).map(([k, n]) => `${k} ${n}`).join(' · '), text: json(tools) });
    };
    const names = new Map(); // 도구 호출 id → 이름 (결과 줄의 이름)
    if (!oa) {
      for (const b of typeof req.system === 'string' ? [{ type: 'text', text: req.system }] : req.system ?? []) sysText(b?.text ?? '', b?.cache_control);
      if (req.tools?.length) toolsRow(req.tools);
      req.messages.forEach((m, i) => {
        at = { msg: i, role: m.role };
        for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content ?? []) {
          const t = b?.type;
          if (m.role === 'system') { if (t === 'text') injected(b.text); else add({ kind: 'inject', who: vendorTag(vendor), nm: t ?? '?', text: json(b), body: () => [blockEl(b, true)] }); }
          else if (m.role === 'assistant') {
            if (t === 'text') add({ kind: 'assistant', who: WHO.assistant, nm: '', text: b.text, body: txt(b.text), cache: b.cache_control });
            else if (t === 'thinking' || t === 'redacted_thinking') add({ kind: 'thinking', who: WHO.thinking, nm: '', text: b.thinking ?? '', body: () => [blockEl(b, true)] });
            else if (t === 'tool_use' || t === 'server_tool_use') { names.set(b.id, b.name); add({ kind: 'call', cid: b.id, who: WHO.call, nm: b.name, text: json(b.input), body: () => [blockEl(b, true)] }); }
            else add({ kind: 'assistant', who: WHO.assistant, nm: t ?? '?', text: json(b), body: () => [blockEl(b, true)] });
          } else if (t === 'text') userText(b.text);
          else if (t === 'tool_result') {
            const s = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c?.text ?? '').join('\n\n');
            const rem = [...s.matchAll(REMINDER)].map((x) => x[0]), clean = s.replace(REMINDER, '').trim();
            add({ kind: 'result', cid: b.tool_use_id, who: WHO.result, nm: names.get(b.tool_use_id) ?? '', text: clean, bad: b.is_error, cache: b.cache_control, body: () => (rem.length ? [h('div', { class: 'txt' }, clean)] : [blockEl(b, true)]) });
            rem.forEach(injected);
          } else add({ kind: 'user', who: WHO.user, nm: t ?? '?', text: json(b), body: () => [blockEl(b, true)] });
        }
      });
    } else {
      // OpenAI Responses (codex): instructions·developer 메시지는 지시문, user 메시지 중 Codex 가 붙인 태그 글(환경 정보·AGENTS.md)도 지시문, 도구 결과(*_output)는 도구 사용
      if (typeof req.instructions === 'string' && req.instructions) sysText(req.instructions);
      if (req.tools?.length) toolsRow(req.tools);
      req.input.forEach((it, i) => {
        const t = it?.type, role = t === 'message' || !t ? it?.role ?? 'message' : t;
        at = { msg: i, role };
        if (t === 'message' || !t) {
          for (const p of typeof it?.content === 'string' ? [{ type: 'input_text', text: it.content }] : it?.content ?? []) {
            const s = p?.text ?? '';
            if (role === 'developer' || role === 'system') { if (p?.text != null) sysText(s); else add({ kind: 'sys', who: vendorTag(vendor), nm: p?.type ?? '?', text: json(p), body: () => [blockEl(p, true)] }); }
            else if (role === 'assistant') add({ kind: 'assistant', who: WHO.assistant, nm: '', text: s || p?.refusal || json(p), body: () => [blockEl(p, true)] });
            else if (p?.type === 'input_text') { const nm = codexName(s); if (nm) add({ kind: 'inject', who: nm === 'AGENTS.md' ? '지시 파일' : vendorTag(vendor), nm, text: s, body: txt(s) }); else plain(s); }
            else add({ kind: 'user', who: WHO.user, nm: p?.type ?? '?', text: json(p), body: () => [blockEl(p, true)] });
          }
        } else if (t === 'additional_tools') toolsRow(Array.isArray(it.tools) ? it.tools : []);
        else if (t === 'reasoning') add({ kind: 'thinking', who: WHO.thinking, nm: '', text: (it.summary ?? []).map((x) => x?.text ?? '').join('\n\n'), size: JSON.stringify(it).length, body: () => [blockEl(it, true)] });
        else if (/_output$/.test(t)) add({ kind: 'result', cid: it.call_id, who: WHO.result, nm: names.get(it.call_id) ?? '', text: typeof it.output === 'string' ? it.output : json(it.output), body: () => [blockEl(it, true)] });
        else if (/call$/.test(t)) { names.set(it.call_id, it.name ?? t); add({ kind: 'call', cid: it.call_id, who: WHO.call, nm: it.name ?? t, text: it.arguments ?? it.input ?? json(it), body: () => [blockEl(it, true)] }); }
        else add({ kind: 'assistant', who: WHO.assistant, nm: t, text: json(it), body: () => [blockEl(it, true)] });
      });
    }
    return rows;
  }

  const first = (t, n = 90) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
  const rowName = (r) => r.nm || first(r.text) || '(빈 글)';

  /** 막대 — 이웃한 같은 묶음(r.bar)의 줄을 한 구간으로. 구간 길이는 글 길이 비율을 응답의 입력 토큰 합에 맞춘 추정. 구간을 누르면 그 첫 줄로 간다(reveal) */
  function bar({ rec, req, res, oa }, rows, reveal) {
    const u = res?.usage;
    const chars = rows.reduce((s, r) => s + r.size, 0) || 1;
    const total = u?.input_tokens != null ? u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : Math.round(chars / 3.5);
    // 컨텍스트 창은 메인 요청만 안다 — Claude 는 request-class 헤더, codex 는 도구가 있는 요청(메인·서브 에이전트)
    const main = oa ? !!req.tools?.length || req.input.some((it) => it?.type === 'additional_tools') : hdr(rec.reqHeaders, 'x-claude-code-request-class') === 'main';
    const max = Math.max(total, (main && ctxMax()) || CTX_DEFAULT);
    const tok = (n) => Math.round((n / chars) * total);
    const segs = [];
    for (const r of rows) { const c = r.bar; const l = segs.at(-1); if (l?.cat === c) l.size += r.size; else segs.push({ cat: c, size: r.size, row: r }); }
    const sums = {};
    for (const s of segs) sums[s.cat] = (sums[s.cat] ?? 0) + tok(s.size);
    // 남은 공간을 숨기면 막대가 쓴 만큼만 채운다 (사용자 2026-10-18). % 는 지금 막대의 끝 기준 — 보이면 컨텍스트 창, 숨기면 쓴 합계
    const wrap = h('div', { class: 'cbarwrap' });
    const draw = () => {
      const free = showFree && max > total, base = free ? max : total || 1;
      const pct = (n) => { const p = (n / base) * 100; return `${p >= 10 ? Math.round(p) : p.toFixed(1)}%`; };
      wrap.replaceChildren(h('div', { class: 'cbar' },
        ...segs.map((s) => h('span', { class: `seg k-${s.cat}`, style: `flex-grow:${tok(s.size)}`, title: `${BAR_NAME[s.cat]} · ${rowName(s.row)} · 약 ${num(tok(s.size))} 토큰 (${pct(tok(s.size))})`, onclick: () => reveal(s.row) })),
        free ? h('span', { class: 'seg k-free', style: `flex-grow:${max - total}`, title: `남은 공간 · ${num(max - total)} 토큰 (${pct(max - total)})` }) : null),
      h('div', { class: 'legend' },
        ...['sys', 'tools', 'first', 'chat'].filter((c) => sums[c] != null).map((c) => h('span', {}, h('i', { class: `seg k-${c}` }), `${BAR_NAME[c]} ${num(sums[c])}`, h('span', { class: 'dim' }, ` ${pct(sums[c])}`))),
        h('span', { class: 'dim' }, `${num(total)} / ${num(max)} 토큰${u?.input_tokens != null ? '' : ' (추정)'}`),
        max > total ? h('button', { class: 'ghost freebtn', onclick: () => { showFree = !showFree; store.set(FREE_KEY, showFree ? 'show' : 'hide'); draw(); } }, showFree ? '남은 공간 숨기기' : '남은 공간 보기') : null));
    };
    draw();
    return wrap;
  }

  const flash = (el) => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); };
  // ---- 대화 탭 (사용자 스케치 2026-11-29) — 가운데 칸은 시스템·도구·첫 메시지·대화·이 호출의 응답 상자, 오른쪽은 고른 것.
  // 컨텍스트 사용량은 요약 탭. 첫 메시지는 첫 LLM 응답 앞에 벤더가 붙인 글(CLAUDE.md·스킬 목록·환경 정보 등), 그 뒤에 붙은 글은 대화 사이에 남긴다
  let dsel = null; // 'sys' | 'tools' | 'first' | 'res' | 대화 줄의 k
  let dgo = null; // 요약 탭의 막대에서 누른 줄 — 대화 탭이 열리며 그 줄로
  const dopen = new Set(); // 가운데 칸에서 하위 항목을 펼친 줄 — 호출을 바꿔도 그대로 (사용자 2026-11-30)
  /** 요청의 줄을 가운데 칸의 묶음(시스템·도구·첫 메시지·대화)으로. 줄마다 r.bar 에 막대·범례의 구간 */
  function split(v) {
    const rows = rowsOf(v);
    const firstAt = rows.findIndex((r) => r.kind === 'assistant' || r.kind === 'call' || r.kind === 'thinking');
    const cut = firstAt < 0 ? rows.length : firstAt;
    const groups = { sys: rows.filter((r) => r.kind === 'sys'), tools: rows.filter((r) => r.kind === 'tools'), first: rows.filter((r, i) => r.kind === 'inject' && i < cut) };
    for (const r of rows) r.bar = r.kind === 'sys' ? 'sys' : r.kind === 'tools' ? 'tools' : groups.first.includes(r) ? 'first' : 'chat';
    return { rows, groups, chatRows: rows.filter((r, i) => !isSys(r) || (r.kind === 'inject' && i >= cut)) };
  }
  function talk(v) {
    const { groups, chatRows } = split(v);
    const res = v.res && (v.oa ? { input: v.res.output ?? [] } : { messages: [{ role: 'assistant', content: v.res.content ?? [] }] });
    const resRows = res ? rowsOf({ req: res, oa: v.oa }).map((r) => ({ ...r, k: `r${r.k}`, msg: null })) : [];
    const mid = h('div', { class: 'dmid' }), right = h('div', { class: 'dright' });
    const sum = (rs) => kchars(rs.reduce((a, r) => a + r.size, 0));
    const boxes = [], lists = {};
    // 시스템·도구·첫 메시지는 > 로 하위 항목(오른쪽 칸의 줄)을 펼친다. 항목을 누르면 오른쪽이 그 줄로 (사용자 2026-11-30)
    const box = (key, name, rs, note, tip, expand = false) => {
      const b = h('button', { class: `dbox c-${key}`, 'data-s': key, title: tip, onclick: () => pick(key) },
        h('div', { class: 'dt' }, h('b', {}, name), h('span', { class: 'sz' }, note ?? (rs.length ? `${rs.length}개 · ${sum(rs)}` : '없음'))));
      boxes.push(b);
      if (!expand || !rs.length) return b;
      const list = lists[key] = h('div', { class: 'dsub' });
      const chev = h('button', { class: 'dchev', title: '펼치기', 'aria-label': `${name} 펼치기`, 'aria-expanded': String(dopen.has(key)), onclick: () => {
        if (dopen.has(key)) dopen.delete(key); else dopen.add(key);
        chev.setAttribute('aria-expanded', String(dopen.has(key)));
        fill(key);
      } });
      return h('div', { class: `dgrp c-${key}` }, b, chev, list);
    };
    const tcount = groups.tools.reduce((a, r) => a + (Number(/\d+/.exec(r.nm)?.[0]) || 0), 0);
    const cnt = (k) => chatRows.filter((r) => k.includes(r.kind)).length;
    const chatTip = `사용자 ${cnt(['user'])} · LLM ${cnt(['assistant'])} · 도구 ${cnt(['call'])}`;
    const lastRes = resRows.find((r) => r.kind === 'assistant') ?? resRows[0];
    mid.append(h('div', { class: 'dtop' }, box('sys', '시스템', groups.sys, null, null, true), box('tools', '도구', groups.tools, groups.tools.length ? `${tcount}개 · ${sum(groups.tools)}` : null, null, true),
      box('first', '첫 메시지', groups.first, null, null, true), box('chat', '대화', [], sum(chatRows), chatTip),
      box('res', '이 호출의 응답', resRows, lastRes ? first(lastRes.text, 60) || rowName(lastRes) : '응답 없음')));
    // 오른쪽 — 시스템·툴·첫 메시지는 줄 목록(출처로 거르기), 대화와 응답은 한 흐름으로 그리고 고른 자리로
    // 줄 목록은 세션 구성 창의 목록처럼 — 이름 · 크기 · 출처(누르면 그 출처만), 누르면 그 자리에 원문 (사용자 2026-11-29 꾸밈 덜기)
    // 기본은 펼친 채로. 복사는 이름 줄 끝에 — 눌러도 접히지 않게
    const prow = (r, paint, open = true) => {
      const copy = copyBtn(r.text ?? '');
      copy.addEventListener('click', (e) => e.preventDefault());
      const d = h('details', { class: `prow${r.desc != null ? ' wd' : ''}`, 'data-k': r.k, open: open || null }, h('summary', {}, h('span', { class: 'nm' }, rowName(r)), r.desc != null ? h('span', { class: 'desc' }, r.desc) : null, r.note ? h('span', { class: 'sz' }, r.note) : null,
        r.cache ? h('span', { class: 'sz' }, `cache ${r.cache.ttl ?? r.cache.type}`) : null, h('span', { class: 'sz' }, kchars(r.size)),
        ...(Array.isArray(r.who) ? r.who : [r.who]).map((t) => h('span', { class: 'tag', title: '이 출처만 보기', onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (t) paint(t); } }, t ?? '출처 확인 중')), copy),
        h('div', { class: 'pbody' }, ...r.body()));
      return d;
    };
    const listOf = (rs) => {
      const box = h('div', { class: 'plist' });
      const paint = (f) => box.replaceChildren(...[f ? h('div', { class: 'pfilter' }, h('span', {}, `출처: ${f}`), h('button', { class: 'ghost', title: '거르기 풀기', 'aria-label': '거르기 풀기', onclick: () => paint(null) }, glyph('x'))) : null,
        ...rs.filter((r) => !f || (Array.isArray(r.who) ? r.who.includes(f) : r.who === f)).map((r) => prow(r, paint))].filter(Boolean));
      paint(null);
      return [box];
    };
    // 대화 — 한 줄기로 흐른다 (사용자 2026-11-30 갈아엎기, GPT 검토 안 1). 역할이 바뀌는 자리에만 작은 표식(사용자 빨강·에이전트 초록),
    // 사용자 입력과 LLM 응답은 역할 색을 옅게 섞은 상자, 생각은 상자 없이 흐린 글, 도구 호출과 그 결과는 중립 상자 하나, 벤더가 붙인 글은 회색 상자
    const em = (...kids) => h('div', { class: 'em' }, ...kids);
    const sizeCopy = (r) => [h('span', { class: 'sz' }, kchars(r.size)), copyBtn(r.text ?? '')];
    const msgEl = (r, role) => h('section', { class: `ev msg r-${role}`, 'data-k': r.k }, em(r.nm ? h('span', {}, r.nm) : null, ...sizeCopy(r)), ...r.body());
    const thinkEl = (r) => h('section', { class: 'ev think', 'data-k': r.k }, em(h('span', {}, '생각'), ...sizeCopy(r)), ...r.body());
    const vendEl = (r) => h('section', { class: 'ev vend', 'data-k': r.k }, em(h('b', {}, r.nm), r.who ? h('span', {}, r.who) : null, ...sizeCopy(r)), ...r.body());
    const part = (r, name) => h('div', { class: `part${r.bad ? ' bad' : ''}`, 'data-k': r.k }, em(h('span', {}, name), r.bad ? h('span', { class: 'err' }, '오류') : null, ...sizeCopy(r)), ...r.body());
    const toolEl = (call, res) => h('section', { class: 'ev tuse', 'data-k': (call ?? res).k }, h('div', { class: 'tn' }, (call ?? res).nm || '도구'),
      call ? part(call, '호출') : null, res ? part(res, '결과') : null);
    const roleOf = (r) => (r.kind === 'user' ? 'user' : r.kind === 'inject' ? null : 'agent');
    const stream = (rs, start) => {
      const out = [], byCid = new Map(rs.filter((r) => r.kind === 'result' && r.cid).map((r) => [r.cid, r])), used = new Set();
      let role = start;
      for (const r of rs) {
        if (used.has(r)) continue;
        const ro = roleOf(r);
        if (ro && ro !== role) { out.push(h('div', { class: `rmark r-${ro}` }, ro === 'user' ? '사용자' : '에이전트')); role = ro; }
        if (r.kind === 'call') { const res = r.cid && byCid.get(r.cid); if (res) used.add(res); out.push(toolEl(r, res)); }
        else if (r.kind === 'result') out.push(toolEl(null, r));
        else if (r.kind === 'thinking') out.push(thinkEl(r));
        else if (r.kind === 'inject') out.push(vendEl(r));
        else out.push(msgEl(r, ro));
      }
      return out;
    };
    const flow = () => {
      const out = stream(chatRows, null);
      if (resRows.length) out.push(h('div', { class: 'rdiv', 'data-k': 'res' }, h('span', {}, '이 호출의 응답')), ...stream(resRows, null));
      return out;
    };
    let shownFlow = false;
    // 기본·덧붙인 글 — 이웃한 같은 출처 조각(벤더 기본·slcode 지시·팀 지시·에이전트 플러그인·프로필)을 한 줄로
    const bySource = (rs) => rs.reduce((a, r) => {
      const l = a.at(-1);
      if (l && l.src && r.src && l.src.source === r.src.source) { l.text += `\n\n${r.text}`; l.size += r.size; }
      else a.push({ ...r, nm: r.src ? blockLabel(r.src, v.oa ? 'codex' : 'claude') : r.nm, text: r.text });
      return a;
    }, []).map((r) => ({ ...r, body: () => [h('div', { class: 'txt' }, r.text)] }));
    const toolItems = (r) => r.tools.map((t, i) => { const j = JSON.stringify(t, null, 2); return { k: `${r.k}t${i}`, nm: t.name ?? t.type, desc: t.type === 'namespace' ? `도구 ${(t.tools ?? []).length}개` : String(t.description ?? '').split('\n')[0], who: [r.tagOf(t.name)], text: j, size: j.length, body: () => [h('pre', {}, j)] }; });
    // 도구 목록 — 시스템과 같은 줄(이름 · 설명 첫 줄 · 출처 · 복사), 원문 JSON 은 눌러서. 수가 많아 접어 둔다
    const toolList = (r) => {
      const box = h('div', { class: 'plist' });
      const paint = (f) => box.replaceChildren(...[f ? h('div', { class: 'pfilter' }, h('span', {}, `출처: ${f}`), h('button', { class: 'ghost', title: '거르기 풀기', 'aria-label': '거르기 풀기', onclick: () => paint(null) }, glyph('x'))) : null,
        ...toolItems(r).filter((t) => !f || t.who[0] === f).map((t) => prow(t, paint, false))].filter(Boolean));
      paint(null);
      return box;
    };
    // raw — 요청에 실린 그대로. Codex 는 instructions 와 developer 메시지
    const rawRow = (key) => {
      const x = key === 'tools' ? (v.oa ? [...(v.req.tools ?? []), ...v.req.input.filter((it) => it?.type === 'additional_tools')] : v.req.tools)
        : v.oa ? [...(v.req.instructions ? [{ instructions: v.req.instructions }] : []), ...v.req.input.filter((it) => it?.role === 'developer' || it?.role === 'system')] : v.req.system;
      const t = JSON.stringify(x, null, 2);
      return prow({ nm: key === 'tools' ? (v.oa ? 'tools · additional_tools' : 'tools') : v.oa ? 'instructions · developer' : 'system', who: [], text: t, size: t.length, body: () => [h('pre', {}, t)] }, () => {});
    };
    // 정리 수준 — 시스템: 머리글마다 | 벤더 기본과 slcode 등이 덧붙인 글만 나눠 | 요청에 실린 그대로(JSON), 도구: 목록 | JSON (사용자 2026-11-29)
    const MODES = { sys: [['heads', '머리글마다'], ['source', '기본·덧붙인 글'], ['raw', 'raw']], tools: [['list', '목록'], ['raw', 'raw']] };
    const modeOf = (key) => { const ms = MODES[key], m = store.get(`slcode.inspect.view.${key}`); return ms && (ms.some(([x]) => x === m) ? m : ms[0][0]); };
    // 하위 항목 — 오른쪽 칸의 줄과 같은 것. raw 에서는 기본 정리 수준의 줄
    const subRows = (key) => (key === 'tools' ? groups.tools.flatMap(toolItems) : key === 'sys' && modeOf('sys') === 'source' ? bySource(groups.sys) : groups[key]);
    let dat = null; // 고른 하위 항목의 k
    function fill(key) {
      const list = lists[key];
      if (!list) return;
      list.replaceChildren(...(dopen.has(key) ? subRows(key).map((r) => h('button', { class: 'ditem dsi', 'data-k': r.k, 'aria-current': String(dsel === key && dat === r.k), onclick: () => pick(key, r.k) },
        h('span', { class: 'nm' }, rowName(r)), h('span', { class: 'sz' }, kchars(r.size)))) : []));
    }
    /** key: 'sys' | 'tools' | 'first' | 'chat' | 'res', at: 갈 줄의 k (없으면 대화는 마지막 사용자 입력, 응답은 그 머리글, 나머지는 맨 위) */
    function pick(key, at, smooth = true) {
      dsel = key;
      dat = at ?? null;
      for (const b of boxes) b.setAttribute('aria-current', String(b.dataset.s === key));
      for (const k of Object.keys(lists)) fill(k);
      if (key === 'sys' || key === 'tools' || key === 'first') {
        shownFlow = false;
        const rs = groups[key];
        const modes = MODES[key], mkey = `slcode.inspect.view.${key}`;
        if (at && modeOf(key) === 'raw') store.set(mkey, modes[0][0]); // 하위 항목은 raw 에 없다
        const mode = modeOf(key);
        const seg = modes ? h('div', { class: 'dseg' }, ...modes.map(([m, t]) => h('button', { 'aria-pressed': String(m === mode), onclick: () => { store.set(mkey, m); pick(key); } }, t))) : null;
        const body = !rs.length ? [dim('없음')] : mode === 'raw' ? [rawRow(key)] : key === 'tools' ? rs.flatMap((r) => [h('div', { class: 'dim tsum' }, r.note), toolList(r)])
          : listOf(mode === 'source' ? bySource(rs) : rs);
        right.replaceChildren(h('div', { class: 'dhead' }, h('b', {}, { sys: '시스템', tools: '도구', first: '첫 메시지' }[key]),
          h('span', { class: 'dim' }, { sys: '요청의 system 에 들어간 글', tools: '모델에게 준 도구 목록', first: '첫 사용자 메시지에 벤더·플러그인이 붙인 글' }[key]), seg), ...body);
        const el = at && right.querySelector(`[data-k="${at}"]`);
        if (el) { el.open = true; right.scrollTop += el.getBoundingClientRect().top - right.getBoundingClientRect().top - 8; flash(el); } else right.scrollTop = 0;
        return;
      }
      if (!shownFlow) { right.replaceChildren(...flow()); shownFlow = true; }
      let el = right.querySelector(`[data-k="${at ?? (key === 'res' ? 'res' : lastUser?.k ?? 'res')}"]`);
      if (el?.previousElementSibling?.classList.contains('rmark')) el = el.previousElementSibling; // 역할 표식부터
      if (el) { right.scrollTo({ top: right.scrollTop + el.getBoundingClientRect().top - right.getBoundingClientRect().top - 8, behavior: smooth ? 'smooth' : 'auto' }); flash(el); }
    }
    // 처음엔 마지막 사용자 입력 — 이번 턴의 질문이 보이게
    const lastUser = [...chatRows].reverse().find((r) => r.kind === 'user');
    const note = v.rec.requestFull ? dim(`WebSocket 증분 요청 — 실제로 보낸 input 은 마지막 ${(parse(v.rec.request)?.input ?? []).length}개, 앞부분은 같은 연결의 앞 요청과 응답으로 다시 만든 것`) : null;
    const go = dgo; dgo = null;
    requestAnimationFrame(() => pick(['sys', 'tools', 'first', 'res'].includes(dsel) ? dsel : 'chat', go ?? undefined, false));
    return [h('div', { class: 'dview' }, mid, h('div', { class: 'dwrap' }, note, right))];
  }

  // ---- raw — HTTP 요청·응답 전문. 응답 본문은 기록할 때 압축을 푼 것이다. raw 를 지운 호출(7일·세션 100MB·캐시 정리)은 'raw 삭제됨' 만 (사용자 확정 2026-10-20)
  function raw({ rec }) {
    if (!rec.raw) return [dim('raw 삭제됨')];
    // WebSocket 호출의 헤더는 연결을 연 업그레이드 요청·101 응답의 것이고, 본문은 보낸 메시지·받은 이벤트다
    const ws = rec.method === 'WS';
    return [
      ws ? dim('WebSocket 메시지입니다. 헤더는 연결을 연 업그레이드 요청과 응답의 것입니다.') : null,
      h('section', {}, h('h4', {}, '요청'), rec.reqHeaders?.['content-encoding'] ? dim(`본문은 ${rec.reqHeaders['content-encoding']} 압축을 푼 것입니다.`) : null,
        h('pre', { class: 'raw' }, `${ws ? 'GET' : rec.method} ${rec.path} HTTP/1.1\n${heads(rec.reqHeaders)}${rec.raw.req ? `\n\n${rec.raw.req}` : ''}`)),
      h('section', {}, h('h4', {}, '응답'), rec.resHeaders?.['content-encoding'] ? dim(`본문은 ${rec.resHeaders['content-encoding']} 압축을 푼 것입니다.`) : null,
        h('pre', { class: 'raw' }, `HTTP/1.1 ${rec.status ?? '—'}${rec.error ? ` (${rec.error})` : ''}\n${heads(rec.resHeaders)}${rec.raw.res ? `\n\n${rec.raw.res}` : ''}`)),
    ];
  }

  // 블록 머리 줄 — type 라벨(끌어 선택해도 본문만 잡히게 선택 불가)과 cache 배지, 오른쪽 끝에 본문 복사 (사용자 2026-10-18)
  function blockEl(b, bare = false) {
    if (!b || typeof b !== 'object') return h('div', { class: 'blk' }, h('div', { class: 'txt' }, String(b ?? '')));
    const cache = b.cache_control ? h('span', { class: 'badge' }, `cache ${b.cache_control.ttl ?? b.cache_control.type}`) : null;
    const media = (s) => `[${s?.media_type ?? s?.type ?? '?'}${s?.data ? ` · ${kb(Math.round(s.data.length * 0.75))}` : s?.url ? ` · ${s.url}` : ''}]`;
    // bare: 줄 머리가 이미 이름·복사를 보이는 자리(request 의 줄) — 본문만
    const blk = (cls, label, copy, ...body) => h('div', { class: `blk${cls}` }, bare ? null : h('div', { class: 'bh' }, ...label, cache, h('span', { class: 'gap' }), copyBtn(copy)), ...body);
    const json = (x) => JSON.stringify(x, null, 2);
    switch (b.type) {
      case 'text': return blk('', ['text'], b.text, h('div', { class: 'txt' }, b.text));
      case 'thinking': return blk('', ['thinking'], b.thinking ?? '', h('div', { class: 'txt dim' }, b.thinking || '(내용 없음)'));
      case 'redacted_thinking': return blk('', ['redacted_thinking'], b.data ?? '', h('div', { class: 'txt dim' }, '(가려진 생각)'));
      case 'tool_use': case 'server_tool_use': return blk('', [`${b.type} · `, h('b', {}, b.name), h('span', { class: 'dim' }, ` ${b.id ?? ''}`)], json(b.input), h('pre', {}, json(b.input)));
      case 'tool_result': {
        const text = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c?.text ?? json(c)).join('\n\n');
        return blk(b.is_error ? ' bad' : '', [`tool_result${b.is_error ? ' · 오류' : ''}`, h('span', { class: 'dim' }, ` ${b.tool_use_id ?? ''}`)], text,
          ...(typeof b.content === 'string' ? [h('div', { class: 'txt' }, b.content)] : (b.content ?? []).map((x) => blockEl(x))));
      }
      case 'image': case 'document': return blk('', [b.type], json(b), h('div', { class: 'txt dim' }, media(b.source)));
      // OpenAI Responses (codex) — 메시지 안의 조각과 input·output 항목
      case 'input_text': case 'output_text': return blk('', [b.type], b.text ?? '', h('div', { class: 'txt' }, b.text ?? ''));
      case 'refusal': return blk(' bad', ['refusal'], b.refusal ?? '', h('div', { class: 'txt' }, b.refusal ?? ''));
      case 'input_image': return blk('', ['input_image'], json(b), h('div', { class: 'txt dim' }, `[${String(b.image_url ?? '').startsWith('data:') ? `${String(b.image_url).slice(5).split(';')[0]} · ${kb(Math.round(String(b.image_url).length * 0.75))}` : b.image_url ?? b.file_id ?? '?'}]`));
      case 'message': return blk('', [`message · ${b.role ?? ''}`], json(b), ...(typeof b.content === 'string' ? [h('div', { class: 'txt' }, b.content)] : (b.content ?? []).map((x) => blockEl(x))));
      case 'reasoning': {
        const text = (b.summary ?? []).map((x) => x?.text ?? '').join('\n\n');
        return blk('', ['reasoning', h('span', { class: 'dim' }, b.encrypted_content ? ` · 암호화된 추론 ${kb(b.encrypted_content.length)}` : '')], text, h('div', { class: 'txt dim' }, text || '(요약 없음)'));
      }
      case 'function_call': {
        const args = parse(b.arguments);
        return blk('', ['function_call · ', h('b', {}, b.name), h('span', { class: 'dim' }, ` ${b.call_id ?? ''}`)], args ? json(args) : String(b.arguments ?? ''), h('pre', {}, args ? json(args) : String(b.arguments ?? '')));
      }
      case 'custom_tool_call': return blk('', ['custom_tool_call · ', h('b', {}, b.name), h('span', { class: 'dim' }, ` ${b.call_id ?? ''}`)], String(b.input ?? ''), h('pre', {}, String(b.input ?? '')));
      case 'additional_tools': {
        const tools = Array.isArray(b.tools) ? b.tools : [];
        const tool = (t) => h('details', { class: 'tool' }, h('summary', {}, h('b', {}, t.name ?? t.type), ' ', h('span', { class: 'dim' }, t.type === 'namespace' ? `도구 ${(t.tools ?? []).length}개` : String(t.description ?? t.type ?? '').split('\n')[0])),
          ...(t.type === 'namespace' ? (t.tools ?? []).map(tool) : [h('pre', {}, json(t))]));
        return blk('', [`additional_tools · ${b.role ?? ''}`], json(tools), ...tools.map(tool));
      }
      case 'function_call_output': case 'custom_tool_call_output': {
        const out = typeof b.output === 'string' ? b.output : Array.isArray(b.output) ? b.output.map((c) => c?.text ?? json(c)).join('\n\n') : json(b.output);
        return blk('', [b.type, h('span', { class: 'dim' }, ` ${b.call_id ?? ''}`)], out, h('div', { class: 'txt' }, out));
      }
      default: return blk('', [b.type ?? '?'], json(b), h('pre', {}, json(b)));
    }
  }

  return { el: dlg, open };
}
