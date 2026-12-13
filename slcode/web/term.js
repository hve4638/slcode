// 떠 있는 터미널 창 (ticket plugin-float-terminal, 사용자 결정 2026-12-13) — slcode 화면이 직접 그리고(xterm.js, web/vendor/xterm.min.js) pty 는 세션의 core 가 띄운다
// (session.termOpen). 웹과 superlite 카드가 같은 길. 첫 용도는 claude·codex·agy 로그인 (app.js loginBtn).
// 겉모습은 superlite 쪽 시안 B "터미널과 한 몸"(사용자 선택 2026-12-13): 제목 줄이 터미널 바탕색, 가운데 흐린 제목, 오른쪽 –·×. 손잡이 없이 가장자리·모서리를 끌어 크기를 바꾸고
// 제목 줄을 끌어 옮긴다. – 는 줄이기 — 화면 오른쪽 아래의 작은 알약이 되고 누르면 다시 펼친다.
// 끝남: 코드 0 이면 창을 저절로 닫고, 아니면 마지막 화면과 아래 띠(끝남 · code N, 닫기)를 남긴다. × 는 프로세스를 끝낸다(onExit null).
// 수명: 화면이 5초마다 termKeep 을 보낸다 — 화면이 사라지면(새로 고침·카드 닫기) core 가 TERM_KEEP_MS 뒤 끝낸다 (사용자 2026-12-13 "함께 종료")
import { h, glyph } from './settings.js';
import { vendorLib } from './visual.js';

const KEEP_MS = 5000, MIN_W = 360, MIN_H = 160, EDGE = 6;
const open = new Map(); // term id → 창 (core 의 session.term 을 받는다)
let tray = null; // 줄인 창들의 알약 자리

/** core 의 session.term 알림 — app.js 가 넘긴다 */
export function termEvent(p) { open.get(p.term)?.event(p); }
/** 그 세션의 연결이 끊겼거나 core 가 바뀌었다 — pty 는 연 연결·core 와 함께 끝났다. 한 문서에 세션 화면이 여럿(웹의 사이드챗·세션 전환)이라 그 세션의 창만 */
export function termsGone(sid) { for (const w of [...open.values()]) if (w.sid === sid) w.end(null, '연결이 끊겨 끝났습니다'); }

/** command 를 세션 폴더의 pty 에서 돌리는 창을 띄운다 — onExit(code | null) 는 한 번. openUrl 은 출력 속 주소를 외부 브라우저로, copy(text) 는 클립보드로.
 *  typed 는 셸이 첫 프롬프트를 낸 뒤(출력이 잠시 멎으면) 입력해 둘 글 — Enter 없이 (claude 로그인, 사용자 2026-12-14).
 *  at 은 창을 처음 놓을 화면 요소(그 가운데) — 사이드챗처럼 한 문서에 칸이 둘이면 연 칸 위에 */
export async function openTerm({ rpc, sid, command, typed, title, onExit = () => {}, openUrl = (u) => window.open(u, '_blank', 'noopener'), copy, at = document.documentElement }) {
  let term = null, done = false, timer = null, min = false, typeTimer = null;
  const titleEl = h('span', { class: 't' }, title || command);
  const band = h('div', { class: 'band', hidden: '' });
  // 출력 속 주소를 누르면 그 자리에 메뉴 "외부 브라우저에서 열기 | 클립보드에 복사" (사용자 2026-12-13 — 창 아래에 늘 보이는 주소 줄은 두지 않는다)
  const item = (icon, label, fn) => h('button', { role: 'menuitem', onclick: fn }, glyph(icon), h('span', {}, label));
  const linkActs = (url, after = () => {}) => [
    item('external', '외부 브라우저에서 열기', () => { openUrl(url); after(); }),
    item('copy', '클립보드에 복사', () => { void copy?.(url, el)?.finally(() => xt?.focus()); after(); }), // 탐색기의 복사처럼 누르면 복사하고 닫는다, 알림 글 없이 (사용자 2026-12-13). 복사 길(execCommand)이 잠깐 가져간 포커스는 되돌린다
  ];
  // 주소 메뉴 — 일반 컨텍스트 메뉴처럼 (사용자 2026-12-13, Gemini 4 Neon 조언 반영): 바로 뜨고 바로 닫힌다. 고른 줄은 하나(data-active) — 마우스와 ↑↓ 가 같은 값을 옮긴다.
  // Enter·Space 는 고른 것을 하고, Esc·바깥 누름·창 포커스 잃음·휠은 닫는다. 메뉴가 떠 있는 동안 이 키들은 터미널로 가지 않는다
  let menu = null, offMenu = null;
  const hideMenu = () => { if (!menu) return; menu.remove(); menu = null; offMenu?.(); offMenu = null; xt?.focus(); };
  function linkMenu(e, url) {
    hideMenu();
    const items = linkActs(url, hideMenu);
    let at = -1;
    const pick = (i) => { at = i; items.forEach((b, k) => b.toggleAttribute('data-active', k === i)); };
    items.forEach((b, k) => b.addEventListener('pointermove', () => { if (at !== k) pick(k); }));
    menu = h('div', { class: 'ftw-menu', role: 'menu', onpointerleave: () => pick(-1) }, h('div', { class: 'u', title: url }, url.replace(/^https?:\/\//, '')), h('div', { class: 'sep', role: 'separator' }), ...items);
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 8)}px`;
    menu.style.top = `${e.clientY + 14 + r.height > innerHeight ? e.clientY - r.height - 8 : e.clientY + 14}px`;
    const key = (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') pick(at < 0 ? (ev.key === 'ArrowDown' ? 0 : items.length - 1) : (at + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
      else if ((ev.key === 'Enter' || ev.key === ' ') && at >= 0) items[at].click();
      else if (ev.key === 'Escape') hideMenu();
      else return;
      ev.preventDefault(); ev.stopPropagation();
    };
    const down = (ev) => { if (!menu?.contains(ev.target)) hideMenu(); };
    setTimeout(() => {
      if (!menu) return;
      addEventListener('keydown', key, true); addEventListener('pointerdown', down, true); addEventListener('blur', hideMenu); addEventListener('wheel', hideMenu, true);
      offMenu = () => { removeEventListener('keydown', key, true); removeEventListener('pointerdown', down, true); removeEventListener('blur', hideMenu); removeEventListener('wheel', hideMenu, true); };
    });
  }
  const body = h('div', { class: 'xt' });
  const btn = (name, tip, fn) => h('button', { title: tip, 'aria-label': tip, onclick: fn }, glyph(name));
  const acts = h('span', { class: 'act' }, btn('minus', '줄이기', () => shrink(true)), btn('x', '닫기', () => close()));
  const head = h('div', { class: 'th' }, titleEl, acts);
  const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((k) => h('div', { class: `ed ${k}` }));
  const el = h('div', { class: 'ftw', role: 'dialog', 'aria-label': title || command }, head, body, band, ...edges);
  const pill = h('button', { class: 'ftw-pill', title: title || command, onclick: () => shrink(false) }, glyph('term'), h('span', {}, title || command));
  document.body.append(el);

  // 자리 — 처음엔 연 칸(at)의 가운데 720×420 (칸이 작으면 줄인다). 끌어 옮긴 뒤에는 그 자리
  const r = at.getBoundingClientRect(), box = r.width > 200 && r.height > 160 ? r : { left: 0, top: 0, width: innerWidth, height: innerHeight }; // 그릴 자리가 없으면 화면 가운데
  let x, y, w = Math.min(720, box.width - 24), ht = Math.min(420, box.height - 24);
  x = Math.round(box.left + (box.width - w) / 2); y = Math.round(box.top + (box.height - ht) / 2);
  const place = () => { Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${ht}px` }); };
  place();

  let xt = null, fit = null;
  const fitNow = () => {
    if (!fit || min) return;
    try { fit.fit(); } catch { return; }
    if (term && !done) rpc('session.termResize', { id: sid, term, cols: xt.cols, rows: xt.rows }).catch(() => {});
  };
  function grab(handle, move) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      const s = { x0: x, y0: y, w0: w, h0: ht, mx: e.clientX, my: e.clientY };
      const mv = (ev) => { move(ev.clientX - s.mx, ev.clientY - s.my, s); place(); };
      const up = () => { handle.removeEventListener('pointermove', mv); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); el.classList.remove('busy'); fitNow(); };
      handle.setPointerCapture(e.pointerId);
      handle.addEventListener('pointermove', mv); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
      el.classList.add('busy');
    });
  }
  // 제목 줄은 화면 밖으로 나가지 않는다
  grab(head, (dx, dy, s) => { x = Math.min(Math.max(s.x0 + dx, -w + 80), innerWidth - 80); y = Math.min(Math.max(s.y0 + dy, 0), innerHeight - head.offsetHeight); });
  for (const e of edges) {
    const k = e.classList[1];
    grab(e, (dx, dy, s) => {
      if (k.includes('e')) w = Math.max(MIN_W, s.w0 + dx);
      if (k.includes('s')) ht = Math.max(MIN_H, s.h0 + dy);
      if (k.includes('w')) { w = Math.max(MIN_W, s.w0 - dx); x = s.x0 + s.w0 - w; }
      if (k.includes('n')) { ht = Math.max(MIN_H, s.h0 - dy); y = Math.max(0, s.y0 + s.h0 - ht); }
    });
  }
  const onWin = () => fitNow();
  addEventListener('resize', onWin);

  function shrink(on) {
    min = on;
    el.hidden = on;
    if (on) { tray ??= document.body.appendChild(h('div', { class: 'ftw-tray' })); tray.append(pill); }
    else { pill.remove(); requestAnimationFrame(() => { fitNow(); xt?.focus(); }); }
  }
  function teardown() {
    clearInterval(timer); removeEventListener('resize', onWin);
    if (term) open.delete(term);
    hideMenu(); el.remove(); pill.remove();
    xt?.dispose();
  }
  /** 끝남 — 0 이면 닫고, 아니면 띠를 남긴다. why 는 띠의 글 (시작 실패·연결 끊김) */
  function end(code, why) {
    if (done) return;
    done = true; clearInterval(timer); if (term) open.delete(term);
    acts.firstChild.remove(); // 줄이기는 도는 동안만
    onExit(code);
    if (code === 0) { teardown(); return; }
    if (min) shrink(false);
    band.replaceChildren(h('span', {}, why ?? (code == null ? '끝남' : `끝남 · code ${code}`)), h('button', { onclick: teardown }, '닫기'));
    band.hidden = false;
    fitNow();
  }
  function close() {
    if (!done && term) rpc('session.termClose', { id: sid, term }).catch(() => {});
    if (!done) { done = true; clearInterval(timer); onExit(null); }
    teardown();
  }

  try {
    await vendorLib('xterm');
    const T = globalThis.Terminal, Fit = globalThis.FitAddon?.FitAddon, Links = globalThis.WebLinksAddon?.WebLinksAddon;
    // 출력 속 주소 — 글자 주소(web-links)와 터미널 하이퍼링크(OSC 8, claude 의 로그인 주소)를 누르면 같은 메뉴. OSC 8 은 처리기가 없으면 xterm 이 confirm 창을 띄웠다. http·https 만
    const go = (e, url) => { if (/^https?:/i.test(url)) linkMenu(e, url); };
    xt = new T({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--acf-mono').trim() || 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0b0c0e' }, linkHandler: { activate: go } });
    fit = new Fit(); xt.loadAddon(fit);
    if (Links) xt.loadAddon(new Links(go));
    xt.open(body);
    fit.fit();
    ({ term } = await rpc('session.termOpen', { id: sid, command, cols: xt.cols, rows: xt.rows }));
  } catch (e) {
    end(null, `시작하지 못했습니다: ${e?.message ?? e}`);
    return { close };
  }
  if (done) { rpc('session.termClose', { id: sid, term }).catch(() => {}); return { close }; } // 시작 중에 닫았다
  open.set(term, {
    sid,
    event: (p) => {
      if (!('data' in p)) { end(p.exit); return; }
      xt.write(p.data);
      // 셸이 준비되기 전에 넣으면 tty 가 먼저 메아리쳐 프롬프트 앞에 겹친다 — 첫 출력 뒤 150ms 조용하면 넣는다
      if (typed) { clearTimeout(typeTimer); typeTimer = setTimeout(() => { const t = typed; typed = null; if (!done) rpc('session.termInput', { id: sid, term, data: t }).catch(() => {}); }, 150); }
    },
    end,
  });
  xt.onData((data) => { if (!done) rpc('session.termInput', { id: sid, term, data }).catch(() => {}); });
  timer = setInterval(() => rpc('session.termKeep', { id: sid, term }).catch((e) => { if (e?.code !== 'closed') end(null); }), KEEP_MS);
  xt.focus();
  return { close };
}
