// 답 맨 아래의 링크 단추 (ticket reply-link-buttons, 사용자 2026-12-13). 모델이 글 어디에든 <slcode-link href="주소">이름</slcode-link> 를 쓰면
// 화면은 그 태그 글을 지우고 주소들을 답 말풍선 맨 아래(동작 단추 줄 위)에 여는 단추로 모은다. 에이전트에게 알리는 문구는 src/prompt.ts — 꼴을 바꾸면 같이 바꾼다.
// 코드 펜스(``` 로 시작하는 줄, markdown.js 와 같은 규칙)와 인라인 코드 안의 태그는 글이다. 이름이 없으면(<slcode-link href="…"/> 나 빈 이름) 화면이 주소에서 짓는다.

const TAG = /<slcode-link\s+href="([^"]*)"\s*(?:\/>|>([^<]*)<\/slcode-link>)/g;
const OPEN = '<slcode-link';
const unent = (s) => s.replace(/&(amp|lt|gt|quot);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"' }[e]));

/** 답 글 → { text: 태그를 뺀 글, links: [{ href, label }] } — 같은 주소는 한 번. 끝 줄의 닫히지 않은 태그(스트리밍 중)와 글 끝에 걸린 태그 머리(<slc…)는 글에서 뺀다 */
export function extractLinks(src) {
  const links = [], seen = new Set(), lines = src.split('\n'), out = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (l.startsWith('```')) fence = !fence;
    const last = i === lines.length - 1;
    if (fence || !(l.includes('<slc') || (last && /<sl?$/.test(l)))) { out.push(l); return; }
    let had = false;
    // 백틱 조각은 그대로 두고 그 밖에서만 태그를 찾는다
    const parts = l.split(/(`[^`]*`)/);
    const s = parts.map((part, k) => {
      if (k % 2) return part;
      let p = part.replace(TAG, (_, href, label) => {
        had = true;
        const h = unent(href.trim());
        if (h && !seen.has(h)) { seen.add(h); links.push({ href: h, label: unent((label ?? '').trim()) }); }
        return '';
      });
      if (last && k === parts.length - 1) { // 글의 맨 끝 — 덜 온 태그
        const o = p.lastIndexOf(OPEN);
        if (o >= 0) { p = p.slice(0, o); had = true; }
        else { const m = p.match(/<s?l?c?o?d?e?-?l?i?n?k?$/); if (m && m[0].length >= 2 && OPEN.startsWith(m[0])) p = p.slice(0, -m[0].length); }
      }
      return p;
    }).join('');
    if (had && !s.trim()) return; // 태그만 있던 줄은 줄째로 뺀다
    out.push(had ? s.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/, '') : s);
  });
  return { text: out.join('\n'), links };
}

/** 이름이 없을 때 — 웹 주소는 host + 경로, 파일은 마지막 조각(줄 번호 꼬리 포함) */
export function linkLabel(href) {
  const m = href.match(/^https?:\/\/([^/?#]+)([^?#]*)/);
  if (m) return m[1] + (m[2] === '/' ? '' : m[2]);
  return href.split(/[\\/]/).filter(Boolean).pop() ?? href;
}
