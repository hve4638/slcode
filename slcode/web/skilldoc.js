// 스킬 문서(SKILL.md 와 번역본 SKILL.<언어>.md)를 보이는 공통 조각 — 채팅의 스킬 미리보기(app.js, ticket skill-hover-preview)와
// 플러그인 창의 든 것(plugins.js, ticket plugin-inspect)이 같이 쓴다. 번역본 인식·언어 탭·고른 언어·본문 그리기를 여기서만 고친다 (사용자 2026-12-11).
// h 는 부르는 쪽의 요소 도우미 (tag, attrs, ...kids) — 두 화면의 것이 꼴이 같다.
import { renderMarkdown } from './markdown.js';

/** 번역본 파일 이름 — SKILL.md 옆의 SKILL.<언어>.md. slcode plugin inspect 는 SKILL.*.md 를 모두 담아 주고 번역본인지는 여기서 가린다 */
const SKILL_LANG_FILE = /^SKILL\.([a-z]{2,3}(?:[-_][a-z0-9]{2,4})?)\.md$/i;
/** 경로나 파일 이름 → 언어 코드, 번역본이 아니면 null */
export const skillLangOf = (p) => SKILL_LANG_FILE.exec(p.slice(p.lastIndexOf('/') + 1))?.[1] ?? null;

/** 마지막에 고른 언어(null 은 원본) — 두 화면이 같은 값을 본다. 카드 iframe(sandbox)은 저장소가 막힐 수 있어 그때는 기억하지 않는다 */
const LANG_KEY = 'slcode.skillLang';
export const skillLang = {
  get: () => { try { return localStorage.getItem(LANG_KEY); } catch { return null; } },
  set: (code) => { try { if (code) localStorage.setItem(LANG_KEY, code); else localStorage.removeItem(LANG_KEY); } catch { /* 기억하지 않는다 */ } },
};

/** 본문 html — 앞의 머리말(--- 사이)을 뺀 마크다운. 이름·설명은 화면이 따로 보인다 */
export const skillBodyHtml = (text, base) => renderMarkdown(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(), base);

/** '…' 언어 메뉴 — 부르는 쪽이 el 을 제 화면 뿌리에 붙인다(.menu 꼴은 그 화면의 것) */
export function skillLangMenu(h) {
  const el = h('div', { class: 'menu sk-langs', popover: 'manual' });
  const isOpen = () => el.matches(':popover-open');
  return {
    el, isOpen,
    close: () => { if (isOpen()) el.hidePopover(); },
    /** 다시 누르면 닫는다 */
    open(anchor, items, cur, pick) {
      if (isOpen()) return el.hidePopover();
      el.replaceChildren(...items.map((l) => h('button', { class: 'item', 'aria-checked': String(l.code === cur), onclick: () => { el.hidePopover(); pick(l.code); } }, l.code.toUpperCase())));
      el.showPopover();
      const r = anchor.getBoundingClientRect();
      el.style.left = `${Math.min(r.left, innerWidth - el.offsetWidth - 8)}px`; el.style.top = `${r.bottom + 4}px`;
    },
  };
}

/** 원본 · 언어 탭(세그먼트, 사용자 2026-12-09 A안) — langs 는 [{ code }], cur 는 보고 있는 코드(원본이면 null). 언어가 셋 이상이면 앞의 둘만 탭, 나머지는 '…'(그중 하나를 보고 있으면 그 코드) 단추의 메뉴 */
export function skillLangTabs(h, langs, cur, pick, menu) {
  const tab = (code, label) => h('button', { class: 'sk-tab', 'aria-pressed': String(cur === code), onclick: () => pick(code) }, label);
  const inline = langs.length >= 3 ? langs.slice(0, 2) : langs, rest = langs.slice(inline.length);
  const inRest = rest.find((l) => l.code === cur);
  const more = rest.length ? h('button', { class: 'sk-tab sk-more', 'aria-pressed': String(!!inRest), onclick: (e) => menu.open(e.currentTarget, rest, cur, pick) },
    inRest ? `${inRest.code.toUpperCase()} …` : '…') : null;
  return [tab(null, '원본'), ...inline.map((l) => tab(l.code, l.code.toUpperCase())), ...(more ? [more] : [])];
}
