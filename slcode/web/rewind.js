// 되돌리기 창 (ticket slcode-rewind-esc-picker, 사용자 2026-11-03) — Esc 두 번으로 입력창 자리에 뜬다. 꼴과 키는 Claude Code 2.1.316 의 Rewind 실측을 따른다:
// 목록(오래된 요청이 위, 맨 아래 '지금' 에서 시작, ↑↓·j/k·Home/End, 끝에서 돌지 않음) → Enter → 확인 단계(요청 전문, ↑↓ 는 돈다, 숫자는 바로 실행, Esc·취소는 목록으로).
// 요약 2종은 slcode 에 대응 기능이 없어 뺐다. 코드 되돌리기도 없다 — 대화만 되돌리고 코드는 git 으로 (사용자 2026-12-02, ticket slcode-rewind-file-notice)
import { glyph } from './settings.js';

export const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
};
const OPTIONS = [{ label: '대화 되돌리기' }, { label: '취소', cancel: true }];

/** deps: rpc·getId, close()(창을 내린다), run(seq, text)(되돌리기 실행, Promise), head(turn)(목록 줄) */
export function rewindPicker(h, deps) {
  const el = h('div', { class: 'rewind', tabindex: -1 });
  let turns = [], sel = 0, confirm = null;
  const fail = (e) => { el.replaceChildren(h('div', { class: 'title' }, '되돌리기'), h('div', { class: 'err' }, e.message), h('div', { class: 'keys' }, 'Esc 닫기')); confirm = { failed: true, sel: 0 }; };

  function paintList() {
    const more = [h('div', { class: 'more up' }), h('div', { class: 'more down' })];
    const rows = h('div', { class: 'rows' }, ...turns.map((t, i) => h('button', { class: 'pt', 'aria-selected': String(i === sel), tabindex: -1, onclick: () => { sel = i; choose(); } },
      h('span', { class: 'mk' }, i === sel ? glyph('next') : ''), h('span', { class: 'tx' }, h('span', { class: 't' }, deps.head(t))))),
      h('button', { class: 'pt now', 'aria-selected': String(sel === turns.length), tabindex: -1, onclick: () => deps.close() }, h('span', { class: 'mk' }, sel === turns.length ? glyph('next') : ''), h('span', { class: 'tx' }, h('span', { class: 't' }, '(지금)'))));
    // 줄이 넘치면 위아래로 가려진 수를 보인다 — scrollIntoView 는 카드 iframe 의 바깥까지 굴린다
    const count = () => {
      const all = [...rows.children], top = rows.scrollTop, bot = top + rows.clientHeight;
      const up = all.filter((r) => r.offsetTop + r.offsetHeight <= top + 1).length, dn = all.filter((r) => r.offsetTop >= bot - 1).length;
      more[0].textContent = up ? `↑ ${up}개 더` : ''; more[1].textContent = dn ? `↓ ${dn}개 더` : '';
    };
    rows.onscroll = count;
    el.replaceChildren(h('div', { class: 'title' }, '되돌리기'), h('div', { class: 'sub' }, '대화를 이 요청을 보내기 전으로 되돌립니다'), more[0], rows, more[1], h('div', { class: 'keys' }, '↑↓ 고르기 · Enter 계속 · Esc 취소'));
    const cur = rows.children[sel];
    if (cur.offsetTop < rows.scrollTop) rows.scrollTop = cur.offsetTop;
    else if (cur.offsetTop + cur.offsetHeight > rows.scrollTop + rows.clientHeight) rows.scrollTop = cur.offsetTop + cur.offsetHeight - rows.clientHeight;
    count();
    el.focus({ preventScroll: true }); // 줄을 눌러 고른 뒤에도 키를 받는다 — 눌린 줄은 다시 그릴 때 사라진다
  }
  function paintConfirm() {
    const c = confirm, t = c.turn;
    el.replaceChildren(...[h('div', { class: 'title' }, '되돌리기'), h('div', { class: 'sub' }, '이 요청을 보내기 전으로 되돌립니다:'),
      h('blockquote', {}, h('div', { class: 'q' }, t.text || t.files.join(', ')), h('div', { class: 'at' }, ago(Date.now() - t.at))),
      c.busy ? h('div', { class: 'wait' }, c.busy) : h('div', { class: 'effects' }, '이 요청과 그 뒤의 대화가 사라집니다.'),
      c.busy ? null : h('div', { class: 'opts' }, ...OPTIONS.map((x, i) => h('button', { class: 'pt opt', 'aria-selected': String(i === c.sel), tabindex: -1, onclick: () => { c.sel = i; act(); } }, h('span', { class: 'mk' }, i === c.sel ? glyph('next') : ''), h('span', { class: 't' }, `${i + 1}. ${x.label}`)))),
      c.busy ? null : h('div', { class: 'keys' }, '↑↓ 고르기 · Enter 실행 · 숫자 바로 실행 · Esc 뒤로')].filter(Boolean));
    el.focus({ preventScroll: true });
  }
  function choose() {
    if (sel === turns.length) { deps.close(); return; }
    confirm = { turn: turns[sel], sel: 0, busy: null };
    paintConfirm();
  }
  async function act() {
    const c = confirm;
    if (!c || c.failed || c.busy) return;
    if (OPTIONS[c.sel].cancel) { back(); return; }
    c.busy = '되돌리는 중…'; paintConfirm();
    try { await deps.run(c.turn.seq, c.turn.text); deps.close(); }
    catch (e) { fail(e); }
  }
  const back = () => { confirm = null; paintList(); };
  el.onkeydown = (e) => {
    const k = e.key;
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (k !== 'Tab') e.stopPropagation();
    if (confirm) {
      const n = confirm.failed ? 0 : OPTIONS.length;
      if (k === 'Escape') { e.preventDefault(); if (confirm.failed) deps.close(); else back(); }
      else if (confirm.busy) e.preventDefault();
      else if (k === 'ArrowDown' || k === 'j') { e.preventDefault(); if (n) { confirm.sel = (confirm.sel + 1) % n; paintConfirm(); } }
      else if (k === 'ArrowUp' || k === 'k') { e.preventDefault(); if (n) { confirm.sel = (confirm.sel + n - 1) % n; paintConfirm(); } }
      else if (k === 'Enter') { e.preventDefault(); void act(); }
      else if (/^[1-9]$/.test(k) && Number(k) <= n) { e.preventDefault(); confirm.sel = Number(k) - 1; void act(); }
      return;
    }
    const last = turns.length;
    if (k === 'Escape') { e.preventDefault(); deps.close(); }
    else if (k === 'ArrowUp' || k === 'k') { e.preventDefault(); sel = Math.max(0, sel - 1); paintList(); }
    else if (k === 'ArrowDown' || k === 'j') { e.preventDefault(); sel = Math.min(last, sel + 1); paintList(); }
    else if (k === 'Home') { e.preventDefault(); sel = 0; paintList(); }
    else if (k === 'End') { e.preventDefault(); sel = last; paintList(); }
    else if (k === 'Enter') { e.preventDefault(); choose(); }
  };
  return {
    el,
    /** 목록을 받아 그린다 — 되돌릴 턴이 없으면 false (Claude Code 도 빈 세션에선 열지 않는다) */
    async load() {
      const list = await deps.rpc('session.prompts', { id: deps.getId() });
      turns = list.filter((t) => !t.command);
      if (!turns.length) return false;
      sel = turns.length; confirm = null;
      return true;
    },
    paint() { paintList(); },
  };
}
