// 최소 마크다운 → HTML. 스트리밍 중 매 델타마다 전체를 다시 그리므로 가볍게 둔다.
// 지원: 제목, 코드 펜스, 인라인 코드, 굵게·기울임, 목록(-, *, 1. 중첩·항목 안 블록 포함), 인용, 링크, 이미지, 표, 단락.
// 링크·이미지는 웹 주소와 로컬 파일 절대 경로 — 에이전트에게 알리는 문구는 src/prompt.ts (ticket slcode-append-system-prompt). 형식을 바꾸면 같이 바꾼다.
// 상대 경로(./ ../ 맨 이름)와 <…> 로 감싼 주소도 받는다 — 고정 지시 없는 세션이 쓴다. 상대 경로는 세션 cwd 기준 절대 경로로 풀고, cwd 를 모르면 원문 (ticket slcode-markdown-relative-links).
// [글](주소) 로 감싸지 않은 웹 주소·host:port·파일 경로도 꼴만 보고 링크로 그린다 (실존은 보지 않는다, ticket auto-link-paths). 인라인 코드는 내용 전체가 주소·경로 하나일 때만 코드 모양 그대로 링크, 코드 펜스는 원문.

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const unesc = (s) => s.replace(/&(amp|lt|gt|quot);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"' }[e]));

// 로컬 파일은 serve 의 file 경로로 — 상대 주소라 superlite /svc/<토큰>/ 아래에서도 돈다. 루프백 밖 웹이면 토큰을 붙인다 (index.html 이 넣는다)
let fileToken = '';
export function setFileToken(t) { fileToken = t; }
// 카드 모드(card.html)는 주소가 없다 — href 를 비우고(이미지는 src 없이) 화면이 data-open 경로로 file.get 을 불러 채운다
let fileUrls = true;
export function setNoFileUrls() { fileUrls = false; }
/** 로컬 파일 절대 경로 → { href, open } — 화면이 직접 그리는 파일 링크 (background 작업의 출력 파일). 답변 속 링크와 같은 길(data-open 가로채기) */
export function fileLink(p) { return { href: fileUrls ? `file?path=${encodeURIComponent(p)}${fileToken ? `&token=${encodeURIComponent(fileToken)}` : ''}` : '', open: p }; }
// <…> 는 공백까지 받는다 (이스케이프된 꼴로 맞춘다). 꺾쇠 없는 주소는 공백·) 에서 끝난다 — 문장 속 괄호는 대개 공백이 있어 원문으로 남는다
// 인라인 코드 자리표시(\uFDD0, inline 참고)는 주소에 들지 않는다
const URL_RE = String.raw`(?:&lt;([^\uFDD0]*?)&gt;|([^)\s\uFDD0]+))`;
let cwd = '';
// cwd 기준으로 풀고 . .. 를 정리한다. Windows cwd 면 \ 로 잇는다
function resolve(rel) {
  const sep = cwd.includes('\\') ? '\\' : '/', out = cwd.split(/[\\/]+/).filter((x, i) => !i || x);
  for (const seg of rel.split(/[\\/]+/)) {
    if (seg === '..') { if (out.length > 1) out.pop(); }
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.length > 1 ? out.join(sep) : out[0] + sep;
}
/** 이스케이프된 주소 → { href, open } (모두 이스케이프된), 그릴 수 없으면(다른 scheme·앵커·cwd 모르는 상대 경로) null. href 는 브라우저가 여는 주소, open 은 superlite 카드가 열 대상이자
 *  호버 팝오버에 보일 대상 (app.js 가 data-open 으로 가로챈다 — 웹 주소는 URL 탭, 파일은 에디터). 로컬 경로는 %23 까지 풀고 # 도 줄 번호도 떼지 않는다 — 이름에 # 이 들 수 있어서
 *  serve 가 실제로 있는 파일을 고른다(serve.ts existingFile, ticket slcode-link-hash-in-filename) */
function target(raw) {
  const u = unesc(raw);
  if (/^https?:\/\//.test(u)) return { href: raw, open: raw };
  const sandbox = u.startsWith('sandbox:/mnt/data/');
  let p = u;
  try { p = decodeURIComponent(u); } catch { if (sandbox) return null; }
  if (sandbox) {
    // sandbox: 는 /mnt/data/ 아래 파일에만 허용한다. 인코딩된 경로 조각도 풀고 검사한다.
    if (/[\\\x00-\x1f]/.test(p) || p.split('/').some((s) => !s || s === '.' || s === '..')) return null;
    p = p.slice('sandbox:'.length);
  }
  const abs = /^(\/|[A-Za-z]:[\\/])/.test(p);
  if (!abs && (/^[A-Za-z][\w+.-]*:|^#/.test(p) || !cwd)) return null;
  if (!abs) p = resolve(p);
  return { href: fileUrls ? esc(`file?path=${encodeURIComponent(p)}${fileToken ? `&token=${encodeURIComponent(fileToken)}` : ''}`) : '', open: esc(p) };
}
/** 꾸밈 없는 주소 하나 → { href, open } (이스케이프하지 않은), 그릴 수 없으면 null — 화면이 직접 그리는 링크(답 맨 아래의 링크 단추, web/links.js). 본문 링크와 같은 규칙 */
export function linkTarget(u, base = '') {
  cwd = base;
  const t = target(esc(u));
  return t && { href: unesc(t.href), open: unesc(t.open) };
}
const IMG = new RegExp(String.raw`!\[([^\]]*)\]\(${URL_RE}\)`, 'g');
const LINK = new RegExp(String.raw`\[([^\]]+)\]\(${URL_RE}\)`, 'g');

// 자동 링크 — 이스케이프된 글에서 찾는다(& 는 &amp; 로만 받아 &quot; &lt; 에서 끊긴다). 한글·공백에서 끝나 붙은 조사가 들지 않는다.
// 경로: 절대(/a/b — 조각 둘 이상이라 /side 같은 명령은 빼고, C:\a), ./ ../, 맨 상대 경로는 마지막 조각에 확장자가 있을 때만(a/b.ts — and/or, 브랜치 이름은 빼고). 꼬리 :12 :12:5 #L12
const URLCH = String.raw`(?:&amp;|[\w\-.~:/?#\[\]@!$'()*+,;=%])`;
const PCH = String.raw`[\w.@%+~=,-]`;
const SUFFIX = String.raw`(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?`;
const AUTO_SRC = [
  String.raw`(?<!\w)https?://${URLCH}+`,
  String.raw`(?<![\w.:/@-])(?:localhost|(?:\d{1,3}\.){3}\d{1,3}):\d{1,5}(?!\d|\.\d)(?:/${URLCH}*)?`,
  String.raw`(?:(?<![\w/.:~\\-])/(?:${PCH}+/)+${PCH}*|(?<!\w)[A-Za-z]:[\\/](?:${PCH}+[\\/])*${PCH}+|(?<![\w/.~-])\.\.?/(?:${PCH}+/)*${PCH}+|(?<![\w/.~@:-])\.?[\w-]+/(?:${PCH}+/)*${PCH}*\.[A-Za-z]\w*)${SUFFIX}`,
].join('|');
// 이미 그린 <a>…</a> 는 건너뛴다. <…> 로 감싼 웹 주소는 꺾쇠를 뗀다
const AUTO = new RegExp(String.raw`(<a [^>]*>[\s\S]*?</a>)|&lt;(https?://${URLCH}+)&gt;|(${AUTO_SRC})`, 'g');
const WHOLE = new RegExp(`^(?:${AUTO_SRC})$`);
const autoLink = (u, body) => { const t = target(/^(localhost|[\d.]+):\d/.test(u) ? `http://${u}` : u); return t ? `<a href="${t.href}" data-open="${t.open}" target="_blank" rel="noopener">${body}</a>` : null; };
// 끝의 문장 부호와 짝 없는 닫는 괄호는 링크 밖으로
function trimTail(u) {
  for (;;) {
    if (/[.,;:!?'*]$/.test(u)) { u = u.slice(0, -1); continue; }
    const c = u.at(-1), o = { ')': '(', ']': '[' }[c];
    if (o && u.split(c).length > u.split(o).length) { u = u.slice(0, -1); continue; }
    return u;
  }
}
const autoLinks = (s) => s.replace(AUTO, (m, a, angled, raw) => {
  if (a) return a;
  if (angled) return autoLink(angled, angled) ?? m;
  const u = trimTail(raw);
  const l = u && autoLink(u, u);
  return l ? l + raw.slice(u.length) : m;
});

// 인라인 코드는 먼저 자리표시(\uFDD0 번호 \uFDD1 — 유니코드 비문자라 사용자 글에 나오지 않는다)로 바꿔 두고 굵게·기울임·이미지·링크를 한 번에 바꾼 뒤 되돌린다.
// 조각마다 바꾸면 코드를 사이에 둔 ** 짝을 못 맞춘다 (ticket bold-with-inline-code). 링크 글 안의 코드는 다시 링크로 감싸지 않고, 이미지 alt 에는 글자만
const SLOT = /\uFDD0(\d+)\uFDD1/g;
function inline(s) {
  const codes = [];
  const text = esc(s.replace(/`([^`]*)`/g, (_, c) => { codes.push(esc(c)); return `\uFDD0${codes.length - 1}\uFDD1`; }));
  const put = (t, f) => t.replace(SLOT, (m, i) => (codes[i] === undefined ? m : f(codes[i])));
  const code = (e) => `<code>${e}</code>`;
  return put(autoLinks(text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(IMG, (m, alt, a, b) => { const t = target(a ?? b); if (!t) return m; return `<a class="img" href="${t.href}" data-open="${t.open}" target="_blank" rel="noopener"><img${t.href ? ` src="${t.href}"` : ''} alt="${put(alt, (e) => e)}"></a>`; })
    .replace(LINK, (m, s, a, b) => { const t = target(a ?? b); if (!t) return m; return `<a href="${t.href}" data-open="${t.open}" target="_blank" rel="noopener">${put(s, code)}</a>`; })),
  (e) => (WHOLE.test(e) && autoLink(e, code(e))) || code(e));
}

// 표 — `|` 로 시작하는 줄 바로 아래가 구분 줄(|---|:--:|)일 때만. ponytail: 셀 안의 `|` 는 \\| 로만 (인라인 코드 안의 | 도 칸을 나눈다)
const SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
const isTable = (lines, i) => lines[i].trimStart().startsWith('|') && i + 1 < lines.length && lines[i + 1].includes('-') && SEP.test(lines[i + 1]);

// 목록 — 표지보다 깊게 들여쓴 줄(빈 줄 뒤라도)은 그 항목에 속해 블록으로 다시 그린다. CommonMark 는 내용 칸(1. 이면 3칸)까지 들여써야 하위로 보지만,
// 모델이 흔히 쓰는 2칸 하위 목록도 하위로 보도록 표지보다 한 칸이라도 깊으면 받는다 (ticket slcode-markdown-nested-list)
const LI = /^(\s*)([-*]|\d+\.)\s+/;
const indent = (l) => l.match(/^\s*/)[0].length;
const startsBlock = (l) => /^(```|#{1,4}\s|\s*([-*]|\d+\.)\s|>)/.test(l);
function list(lines, i, html) {
  const m0 = lines[i].match(LI), base = m0[1].length, ordered = /\d/.test(m0[2]);
  const items = [];
  for (let m; i < lines.length && (m = lines[i].match(LI)) && m[1].length <= base && /\d/.test(m[2]) === ordered;) {
    const head = [lines[i++].slice(m[0].length)], body = [];
    for (let j = i; j < lines.length; j++) {
      if (!lines[j].trim()) continue;
      if (indent(lines[j]) <= base) break;
      while (i <= j) body.push(lines[i++]);
    }
    const cut = body.length ? indent(body.find((l) => l.trim())) : 0;
    const rest = body.map((l) => l.slice(Math.min(cut, indent(l))));
    while (rest.length && rest[0].trim() && !startsBlock(rest[0])) head.push(rest.shift());
    items.push(`<li>${inline(head.join('\n')).replace(/\n/g, '<br>')}${blocks(rest)}</li>`);
    // 빈 줄 뒤라도 같은 꼴의 다음 항목이면 한 목록으로 잇는다 — 끊으면 번호가 1. 부터 다시 시작한다 (사용자 결정 2026-11-02)
    let k = i;
    while (k < lines.length && !lines[k].trim()) k++;
    const n = lines[k]?.match(LI);
    if (n && n[1].length <= base && /\d/.test(n[2]) === ordered) i = k;
  }
  // 번호 목록은 원문의 첫 번호부터 — 사이에 다른 블록이 끼어 끊겨도 번호가 이어진다 (사용자 결정 2026-11-02)
  const start = ordered ? parseInt(m0[2], 10) : 1;
  html.push(ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
  return i;
}

/** base: 세션 cwd — 상대 경로 링크·이미지를 풀 기준. 그리는 동안만 쓴다 */
export function renderMarkdown(src, base = '') {
  cwd = base;
  return blocks(src.split('\n'));
}

/** 한 줄 글(질문 카드의 질문·선택지) — 블록 없이 인라인 꾸밈과 링크만 */
export function renderInline(src, base = '') {
  cwd = base;
  return inline(src).replace(/\n/g, '<br>');
}

function blocks(lines) {
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      const buf = []; i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      html.push(`<pre><code${fence[1] ? ` class="lang-${esc(fence[1])}"` : ''}>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) { html.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); i++; continue; }
    if (LI.test(line)) { i = list(lines, i, html); continue; }
    if (isTable(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      const cell = (tag) => (c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
      const rows = []; i += 2;
      while (i < lines.length && lines[i].trimStart().startsWith('|')) rows.push(cells(lines[i++]));
      html.push(`<table><thead><tr>${head.map(cell('th')).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => cell('td')(r[k] ?? '', k)).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (line.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].startsWith('>')) buf.push(lines[i++].replace(/^>\s?/, ''));
      html.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]) && !(buf.length && isTable(lines, i))) buf.push(lines[i++]);
    html.push(`<p>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }
  return html.join('');
}
