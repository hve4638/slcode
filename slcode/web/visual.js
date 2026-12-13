// 답 글 안의 그림 (ticket slcode-inline-visuals, 사용자 결정 2026-11-28, 설계 ws docs/report/slcode-a2ui-research.md 7절).
// 모델이 <slcode-visual:종류>…</slcode-visual> 로 쓴 줄을 옅은 카드로 그린다. 종류는 mermaid·svg·html·vega-lite 넷, 보기 전용(그림에서 모델로 가는 입력은 없다).
// 라이브러리(web/vendor/, mermaid·vega 묶음)는 그림이 처음 나올 때 serve 의 web.vendor 로 받아 blob 주소의 script 로 싣는다 — 웹과 카드(주소 없음)가 같은 길.
// 그리지 못하면(문법 오류 등) 카드 안에 오류 한 줄과 원문을 보인다. 태그가 닫히기 전(스트리밍 중)은 '그리는 중' 카드.

const KINDS = 'mermaid|svg|html|vega-lite';
const OPEN = new RegExp(String.raw`^\s*<slcode-visual:(${KINDS})>(.*)$`);
const CLOSE = '</slcode-visual>';

/** 답 글 → 조각 목록. { md } 는 마크다운 글, { kind, src, done } 은 그림(done 이 false 면 아직 닫히지 않음). 코드 펜스(``` 로 시작하는 줄, markdown.js 와 같은 규칙) 안의 태그는 글이다.
 *  여는 태그는 줄 머리(앞 공백 허용)에서만, 닫는 태그는 어디서든 — 같은 줄에 이어 쓴 꼴(<slcode-visual:mermaid>graph TD; A-->B</slcode-visual>)도 받는다. 닫는 태그 뒤의 글은 다음 글 조각 */
export function splitVisuals(text) {
  const lines = text.split('\n'), out = [];
  let md = [], fence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('```')) fence = !fence;
    const m = !fence && l.match(OPEN);
    if (!m) { md.push(l); continue; }
    const body = [];
    let rest = m[2], after = null;
    for (;;) {
      const k = rest.indexOf(CLOSE);
      if (k >= 0) { body.push(rest.slice(0, k)); after = rest.slice(k + CLOSE.length); break; }
      body.push(rest);
      if (++i >= lines.length) break;
      rest = lines[i];
    }
    if (md.length) out.push({ md: md.join('\n') });
    md = after?.trim() ? [after] : [];
    out.push({ kind: m[1], src: body.join('\n').trim(), done: after !== null });
  }
  if (md.length) out.push({ md: md.join('\n') });
  return out;
}

// 라이브러리 — 이름 → 싣는 중·실은 Promise. request 는 화면의 serve 요청 (app.js 가 setVisualRequest 로 넣는다)
let request = null;
export function setVisualRequest(fn) { request = fn; }
// superlite 카드 문서의 CSP 가 html 그림 스크립트에 허락한 값 (card.js 가 넣는다). 웹은 CSP 가 없어 비어 있다
let nonce = '';
export function setVisualNonce(v) { nonce = v ?? ''; }
const libs = new Map();
/** web/vendor/<name>.min.js 를 싣는다 — 그림 라이브러리와 터미널 창(term.js 의 xterm)이 같이 쓴다 */
export function vendorLib(name) {
  if (!libs.has(name)) libs.set(name, (async () => {
    if (!request) throw new Error('no connection');
    const { text } = await request('web.vendor', { name: `${name}.min.js` });
    const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    await new Promise((ok, fail) => { const s = document.createElement('script'); s.src = url; s.onload = ok; s.onerror = () => fail(new Error(`${name} 를 싣지 못했습니다`)); document.head.append(s); });
  })().catch((e) => { libs.delete(name); throw e; })); // 끊겨서 못 받았으면 다음 그림에서 다시
  return libs.get(name);
}

// 색 — 테마 변수(--acf-*)는 light-dark() 라 값을 그대로 읽을 수 없다. 숨은 견본의 color 로 풀어 #rrggbb 로
function themeColors(at) {
  const probe = document.createElement('span');
  probe.hidden = true; at.append(probe);
  const get = (v) => { probe.style.color = `var(--acf-${v})`; const m = getComputedStyle(probe).color.match(/[\d.]+/g) ?? ['0', '0', '0']; return '#' + m.slice(0, 3).map((x) => Math.round(+x).toString(16).padStart(2, '0')).join(''); };
  const t = Object.fromEntries(['bg', 'panel', 'fg', 'muted', 'line', 'soft', 'accent'].map((v) => [v, get(v)]));
  probe.remove();
  t.dark = hex2oklch(t.panel)[0] < 0.6;
  t.font = getComputedStyle(at).fontFamily;
  return t;
}
// OKLCH 변환 (Björn Ottosson 의 OKLab 식) — 시안 화면 colors.js 에서 옮겼다
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function hex2oklch(h) {
  const [r, g, b] = hex2rgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), (Math.atan2(B, A) * 180) / Math.PI];
}
function oklch2hex([L, C, H]) {
  const A = C * Math.cos((H * Math.PI) / 180), B = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return '#' + rgb.map((c) => Math.round(clamp(gam(c), 0, 1) * 255).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, t) { const x = hex2rgb(a), y = hex2rgb(b); return '#' + x.map((v, i) => Math.round((v + (y[i] - v) * t) * 255).toString(16).padStart(2, '0')).join(''); }

// vega-lite 차트 스타일 — 시안 B (사용자 결정 2026-11-28, 시안 화면 newConfig). 계열이 여럿이면 검사기를 통과한 고정 묶음, 하나면 테마 강조색을 밝기 띠 안으로 맞춘 색
const CAT = { true: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
              false: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'] };
function vegaConfig(t) {
  const surface = t.panel;
  const [L, C, H] = hex2oklch(t.accent);
  const one = oklch2hex([t.dark ? clamp(L, 0.56, 0.66) : clamp(L, 0.5, 0.64), clamp(C, 0.12, 0.17), H]);
  const seq = [mix(surface, one, t.dark ? 0.12 : 0.1), mix(one, t.dark ? '#ffffff' : '#000000', 0.25)];
  return {
    background: 'transparent', font: t.font,
    padding: { left: 0, right: 4, top: 4, bottom: 0 },
    view: { stroke: null },
    mark: { color: one, tooltip: true },
    axis: { domain: false, ticks: false, gridColor: t.line, gridWidth: 1,
      labelColor: t.muted, labelFontSize: 12, labelPadding: 8, labelLimit: 120, labelOverlap: 'greedy',
      titleColor: t.muted, titleFontSize: 12, titleFontWeight: 400, titlePadding: 10 },
    axisX: { grid: false, labelAngle: 0, labelFontSize: 12, domain: true, domainColor: t.line },
    axisY: { grid: true, tickCount: 5, labelFontSize: 12 },
    axisBand: { grid: false, domain: false, labelFontSize: 12 },
    bar: { cornerRadiusEnd: 4, discreteBandSize: 24, stroke: surface, strokeWidth: 2 },
    line: { strokeWidth: 2, strokeCap: 'round', strokeJoin: 'round', point: true },
    point: { filled: true, size: 64, stroke: surface, strokeWidth: 2, opacity: 1 },
    area: { line: true, fillOpacity: 0.12 },
    rect: { stroke: surface, strokeWidth: 2, cornerRadius: 4 },
    legend: { orient: 'top', direction: 'horizontal', padding: 0, offset: 10,
      labelColor: t.muted, labelFontSize: 12, titleColor: t.muted, titleFontSize: 12, titleFontWeight: 400, titlePadding: 8, titleOrient: 'left',
      symbolSize: 80, symbolStrokeWidth: 2, columnPadding: 14, gradientLength: 180, gradientThickness: 8 },
    range: { category: CAT[t.dark], heatmap: seq, ramp: seq },
  };
}

// mermaid 스타일 (사용자 2026-12-11 "못생겼다" → Gemini 4 Neon·GPT-6.2 astra 가 따로 만든 안을 합쳤다, 시험 페이지 /tmp/slcode-inline-visuals/mm-merge).
// vega-lite 시안 B 와 같은 결: 그림자·그라데이션 없음(look classic), 1px 흐린 선, 6px 둥근 모서리, 선 위 글자는 흐린 색에 panel 바탕, 화살촉은 작게.
// 글자는 12.5px 하나로 — mermaid 는 순서도의 글자 크기를 최상위 fontSize 로 덮어쓰고, 흐름도는 기본 간격이 넓어 카드에 맞추면 글자가 작아진다.
// subgraph 제목은 왼쪽으로 비켜 가운데로 들어오는 선과 겹치지 않게 한다
function mermaidConfig(t) {
  const ink = (w) => mix(t.line, t.muted, w);
  const border = ink(t.dark ? 0.38 : 0.30), subtle = ink(t.dark ? 0.24 : 0.14), edge = ink(t.dark ? 0.85 : 0.82);
  return {
    startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
    theme: 'base', look: 'classic', layout: 'dagre',
    fontFamily: t.font, fontSize: 12.5,
    flowchart: { useMaxWidth: true, minNodeWidth: 0, padding: 7, nodeSpacing: 22, rankSpacing: 28, subGraphTitleMargin: { top: 6, bottom: 8 } },
    sequence: { useMaxWidth: true, width: 108, height: 36, actorMargin: 32, diagramMarginX: 16, boxMargin: 8, messageMargin: 28, noteMargin: 8, actorFontWeight: 500 },
    state: { useMaxWidth: true, padding: 10, minNodeWidth: 76 },
    themeVariables: {
      darkMode: t.dark, fontFamily: t.font, fontSize: '12.5px', background: t.panel,
      primaryColor: t.soft, primaryTextColor: t.fg, primaryBorderColor: border,
      secondaryColor: t.panel, tertiaryColor: t.bg, textColor: t.fg,
      lineColor: edge, edgeLabelBackground: t.panel,
      clusterBkg: t.bg, clusterBorder: subtle, titleColor: t.muted,
      actorLineColor: subtle, signalColor: edge,
      activationBkgColor: t.soft, activationBorderColor: border, loopTextColor: t.muted,
      noteBkgColor: t.bg, noteTextColor: t.muted, noteBorderColor: subtle,
    },
    themeCSS: `
      .node > rect.label-container:not([rx]), .statediagram-state > rect.basic, .cluster > rect, rect.actor, rect.note { rx: 6px; ry: 6px; }
      .cluster > rect, .actor-line, .edge-pattern-dotted { stroke-dasharray: 3 3; }
      .actor-line, .messageLine0, .messageLine1, .loopLine { stroke-width: 1px; }
      .messageLine1, .loopLine { stroke-dasharray: 4 3; }
      .loopLine { stroke: ${subtle}; }
      .cluster-label span { font-size: 11.5px; font-weight: 500; }
      .cluster-label > foreignObject > div { display: inline-grid !important; grid-template-columns: repeat(2, 1fr); column-gap: 12px; }
      .edgeLabel span, .edgeLabel p { color: ${t.muted}; font-size: 11.5px; }
      .edgeLabel .labelBkg { background-color: ${t.panel}; padding: 1px 4px; }
      .node circle.state-start { fill: ${edge}; stroke: ${t.panel}; stroke-width: 2px; }
      marker[id$="-pointEnd"] path, marker[id$="-pointStart"] path, marker[id$="-arrowhead"] path, marker[id$="-barbEnd"] path {
        stroke: none; transform-box: fill-box; transform-origin: right center; transform: scale(.82, .6); }
      marker[id$="-pointStart"] path { transform-origin: left center; }`,
  };
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let seq = 0;

/** 그림 조각 → 카드(figure). 닫히지 않았으면 '그리는 중' 카드. 카드는 _draw 로 다시 그린다(테마가 바뀌면) */
export function visualCard(v) {
  wire();
  const fig = el('figure', `vis k-${v.kind}`);
  const hd = el('div', 'vis-hd'), tt = el('div', 'tt'), bt = el('div', 'bt');
  const body = el('div', 'vis-body'), err = el('div', 'vis-err'), table = el('table'), raw = el('pre', 'vis-raw');
  hd.append(tt, bt); fig.append(hd, body, err, table, raw);
  err.hidden = table.hidden = raw.hidden = tt.hidden = true;
  raw.textContent = `<slcode-visual:${v.kind}>\n${v.src}\n${v.done ? CLOSE : ''}`;
  if (!v.done) { body.append(el('div', 'vis-wait', `${v.kind} 그리는 중…`)); return fig; }
  const bTable = el('button', null, '표'), bRaw = el('button', null, '원문');
  bTable.type = bRaw.type = 'button'; bTable.hidden = true;
  bt.append(bTable, bRaw);
  const show = (which) => {
    const on = which === 'table' ? table.hidden : raw.hidden;
    table.hidden = !(which === 'table' && on); raw.hidden = !(which === 'raw' && on);
    body.hidden = !(table.hidden && raw.hidden) || !err.hidden;
    bTable.setAttribute('aria-pressed', String(!table.hidden)); bRaw.setAttribute('aria-pressed', String(!raw.hidden));
  };
  bTable.onclick = () => show('table'); bRaw.onclick = () => show('raw');
  const fail = (e) => { err.textContent = `그리지 못했습니다: ${String(e?.message ?? e).split('\n')[0]}`; err.hidden = false; body.hidden = true; raw.hidden = false; bRaw.setAttribute('aria-pressed', 'true'); };
  const n = ++seq;
  fig._draw = () => {
    if (!fig.isConnected) return;
    err.hidden = true; body.hidden = !(table.hidden && raw.hidden);
    DRAW[v.kind](v.src, body, fig, { n, tt, bTable, table }).catch(fail);
  };
  // 붙은 뒤에 그린다 — 테마 색·글꼴·폭을 붙은 자리에서 읽는다
  queueMicrotask(fig._draw);
  return fig;
}

const DRAW = {
  async mermaid(src, body, fig, { n }) {
    await vendorLib('mermaid');
    const mm = globalThis.mermaid;
    mm.initialize(mermaidConfig(themeColors(fig)));
    // render 는 문서 body 에 임시 요소(#d<id>)를 붙여 그린다. 실패하면 그 요소가 남아 대화 밖(문서 맨 아래)에 보인다 — 오류 그림은 끄고(suppressErrorRendering) 남은 것은 지운다
    try { body.innerHTML = (await mm.render(`slcode-vis-${n}`, src)).svg; }
    finally { document.getElementById(`dslcode-vis-${n}`)?.remove(); }
    // 크기: 좁은 그림은 원래 크기(늘리지 않는다, useMaxWidth), 넓은 그림은 0.75배까지만 줄이고 그보다 넓으면 카드 안에서 가로로 민다
    const svg = body.querySelector('svg'), w = svg?.viewBox.baseVal?.width;
    if (w > 0) svg.style.minWidth = `${0.75 * w}px`;
  },
  async svg(src, body) {
    const img = el('img');
    await new Promise((ok, fail) => {
      img.onload = ok; img.onerror = () => fail(new Error('SVG 를 읽지 못했습니다'));
      // data 주소의 SVG 는 xmlns 가 없으면 그려지지 않는다 — 모델이 흔히 빼먹는다
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src.replace(/<svg(?![^>]*\sxmlns=)/, '<svg xmlns="http://www.w3.org/2000/svg"'))}`;
    });
    body.replaceChildren(img);
  },
  async html(src, body, fig) {
    const t = themeColors(fig), f = el('iframe');
    f.setAttribute('sandbox', 'allow-scripts'); // 출처가 없어 slcode 화면·세션에 닿지 못한다. 조작은 그림 안에서 끝난다 (사용자 결정 2026-11-28)
    f.title = 'html';
    frames.add(f);
    // 외부 네트워크는 막는다(인라인 스크립트·스타일과 data·blob 만). color-scheme 을 화면과 맞춰야 Chrome 이 iframe 을 불투명하게 칠하지 않는다. 높이는 그림이 알린다
    const head = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">`
      + `<style>:root{color-scheme:${t.dark ? 'dark' : 'light'};color:${t.fg};font:14px/1.5 ${t.font.replace(/[<>]/g, '')}}body{margin:0}</style>`
      + `<script>(()=>{const s=()=>parent.postMessage({slcodeVisualHeight:Math.ceil(document.documentElement.getBoundingClientRect().height)},'*');new ResizeObserver(s).observe(document.documentElement);addEventListener('load',s)})()</script>`;
    const dt = src.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? '';
    let doc = dt + head + src.slice(dt.length);
    // superlite 카드의 CSP(script-src blob: 'nonce-…', views/session.js)를 그림 문서가 물려받는다 — 스크립트 태그마다 그 값을 단다. 앞에 단 속성이 이긴다.
    // srcdoc 이 아니라 blob 문서로 띄운다: srcdoc 이면 nonce 가 화면 요소의 속성에 글자로 남는다
    if (nonce) doc = doc.replace(/<script\b/gi, `<script nonce="${nonce}"`);
    const url = URL.createObjectURL(new Blob([doc], { type: 'text/html;charset=utf-8' })); // blob 문서는 srcdoc 과 달리 글자 판을 따로 정해야 한글이 깨지지 않는다
    f.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
    f.src = url;
    body.replaceChildren(f);
  },
  async 'vega-lite'(src, body, fig, { tt, bTable, table }) {
    const spec = JSON.parse(src);
    // 제목·부제는 HTML 로 빼고, 모델이 쓴 config 는 버린다 — 스타일은 slcode 가 (설계 7절)
    const { title, config, $schema, ...rest } = spec;
    const tObj = typeof title === 'string' || Array.isArray(title) ? { text: title } : title ?? {};
    const line = (x) => (Array.isArray(x) ? x.join(' ') : x ?? '');
    tt.replaceChildren(el('b', null, line(tObj.text)), ...(tObj.subtitle ? [el('span', null, line(tObj.subtitle))] : []));
    tt.hidden = !line(tObj.text);
    // 한 장짜리 차트면 카드 폭에 맞춘다 (facet·concat 은 container 폭을 못 쓴다)
    const single = rest.mark || rest.layer;
    if (single && rest.width == null) { rest.width = 'container'; rest.autosize = { type: 'fit-x', contains: 'padding' }; }
    if (single && rest.height == null) rest.height = 220;
    // 표 — 안에 적힌 data.values 가 객체 목록일 때만. 값은 글자로만 넣는다
    const rows = Array.isArray(rest.data?.values) && rest.data.values.every((r) => r && typeof r === 'object') ? rest.data.values : null;
    bTable.hidden = !rows?.length;
    if (rows?.length) {
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      const hr = el('tr'); for (const k of keys) hr.append(el('th', null, k));
      const tb = el('tbody'); for (const r of rows) { const tr = el('tr'); for (const k of keys) tr.append(el('td', null, r[k] == null ? '' : String(r[k]))); tb.append(tr); }
      const th = el('thead'); th.append(hr); table.replaceChildren(th, tb);
    }
    await vendorLib('vega'); await vendorLib('vega-lite'); await vendorLib('vega-embed');
    const chart = el('div', 'vis-chart');
    body.replaceChildren(chart);
    // ast: 식을 Function 으로 만들지 않고 해석기로 돈다
    await globalThis.vegaEmbed(chart, rest, { actions: false, renderer: 'svg', ast: true, config: vegaConfig(themeColors(fig)), tooltip: { theme: 'custom' } });
  },
};

// html 그림의 높이 — 그림이 알린 문서 높이(상한 720px, 넘으면 그림 안에서 스크롤)
const frames = new Set();
// 첫 그림이 나올 때 한 번 건다 — 그림 없는 화면(과 node 의 시험)에는 걸지 않는다
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  addEventListener('message', (e) => {
    const h = e.data?.slcodeVisualHeight;
    if (typeof h !== 'number') return;
    for (const f of frames) {
      if (!f.isConnected) { frames.delete(f); continue; }
      if (f.contentWindow === e.source) f.style.height = `${clamp(h, 24, 720)}px`;
    }
  });
  // 테마가 바뀌면(설정의 data-theme, 시스템 밝기) 그려 둔 그림을 새 색으로 다시 그린다
  const redraw = () => { for (const f of document.querySelectorAll('figure.vis')) f._draw?.(); };
  new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
}
