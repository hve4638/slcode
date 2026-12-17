// side chat (ticket slcode-dual-chat, 사용자 2026-12-05) — 화면 틀이 메인 세션 화면 옆에 짝 세션 화면을 함께 보인다. 웹은 index.html, superlite 카드는 card.js 가 같은 틀을 쓴다 (ticket card-side-pane, 사용자 2026-12-14).
// 배치는 나란히(side)와 겹친 창(float) 둘 중 하나다 — 나란히는 가운데 경계선을 눌러, 겹친 창은 그 창 머리의 배치 단추로 배치 창을 연다.
// 나란히의 짝 칸 폭은 경계선을 끌어 정한다(좁게 배치는 끌기와 겹쳐 뺐다, 사용자 2026-12-06).
// 겹친 창은 숨기면 그 자리에 머리 줄만 남는다. 화면 밖으로 치워 둘 수도 있다.
// 배치와 별개로 한 칸에 집중(focus)하면 다른 칸을 숨기고 머리 줄 왼쪽 끝의 전환 단추(두 칸의 하네스 아이콘을 사선으로 나눈 것, ticket side-focus-icon-tabs)로 오간다.
// 짝은 입력창의 /side 가 serve.pair 로 만든다(meta.parent {id, kind 'pair'}, 사용자 2026-12-05). 닫기는 짝 칸 입력창의 /exit, 막힌 짝을 빈 새 짝으로 갈아 끼우기는 /new(serve.pair fresh), 닫은 뒤에만 메인 머리에 '짝 열기'.
// 짝은 빈 새 채팅으로 시작한다 — 벤더·프로필·모델은 그 칸에서 고른다 (ticket dualchat-any-vendor, 사용자 2026-12-12).
// 머리 줄 (Fable·Astra 합의안, 사용자 2026-12-05): 업데이트·설정은 두 칸 중 한 곳에만(어느 칸인지는 style.css), 짝 칸은 이름 없이 비운다(사용자 2026-12-13).
// 아는 짝·열어 둔 짝·숨긴 짝 창·배치·폭(비율)은 브라우저에 기억하고, 집중은 기억하지 않는다.
// 카드에서 보이는 화면은 늘 그 카드의 세션이다(visible). 옆 칸 부품은 짝의 뜻을 모른 채 '메인 + 옆 화면' 만 다룬다.
// host = { root, slots: Map<id, slot>, mount(id) → slot, visible() → slot, navigate(id), store: {get, set} }. slot = { el, front, info, state }

const KEY = { pairs: 'slcode.dual.pairs', open: 'slcode.dual.open', layout: 'slcode.dual.layout', ratio: 'slcode.dual.ratio', mini: 'slcode.dual.mini' };
const LAYOUTS = [['side', '나란히'], ['float', '겹친 창']];
const MIN_W = 380; // 나란히 짝 칸의 가장 좁은 폭 — 더 줄면 머리 줄(업데이트·설정을 뺀)이 넘쳤다
const MAX_R = 0.75; // 나란히 짝 칸의 가장 넓은 폭(전체 대비)
const SLIM_W = 480; // 나란히 짝 칸이 이보다 좁으면 업데이트·설정을 메인 칸 머리로 ('restart required' 글자까지 들어가는 폭)
const KEEP = 120; // 겹친 창을 화면 밖으로 치워도 좌우로 이만큼은 남긴다 — 다시 잡아 온다
const SVG = {
  // 배치 아이콘 — 크롬 개발자 도구의 Dock side 처럼 짝이 차지하는 자리를 칠한다
  side: '<rect x="3" y="4" width="18" height="16" rx="2"/><path class="fill" d="M12 4h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7z"/>',
  float: '<rect x="3" y="4" width="18" height="16" rx="2"/><rect class="fill" x="12" y="11" width="7" height="7" rx="1"/>',
  mini: '<path d="M5 12h14"/>',
  restore: '<path d="M6 9l6 6 6-6"/>', // 펼치기 — 배치 단추의 겹친 창 아이콘과 헷갈리지 않게 꺾쇠 (사용자 2026-12-06)
  focus: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>',
  unfocus: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10l7-7"/><path d="M3 21l7-7"/>',
};

export function dualLayout(host) {
  const { root, store } = host;
  root.classList.add('dual-root'); // style.css 의 배치 규칙이 이 이름을 본다
  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else if (v !== null && v !== undefined) e.setAttribute(k, v); }
    for (const c of kids.flat()) if (c !== null && c !== undefined) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  };
  const svg = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = SVG[name]; return s; };
  const btn = (name, title, onclick, cls = 'ico') => h('button', { class: cls, title, 'aria-label': title, onclick }, svg(name));
  const read = (k, d) => { try { return JSON.parse(store.get(k)) ?? d; } catch { return d; } };
  const pairs = new Map(Object.entries(read(KEY.pairs, {}))); // 메인 id → 짝 id (이 브라우저가 아는 짝)
  const shownFor = new Set(read(KEY.open, [])); // 짝 칸을 열어 둔 메인 id
  const save = () => { store.set(KEY.pairs, JSON.stringify(Object.fromEntries(pairs))); store.set(KEY.open, JSON.stringify([...shownFor])); };
  const open = { get: (mid) => (shownFor.has(mid) ? pairs.get(mid) : undefined) };
  const show = (mid, pid) => { pairs.set(mid, pid); shownFor.add(mid); save(); };
  const hide = (mid) => { shownFor.delete(mid); save(); };
  let layout = LAYOUTS.some(([v]) => v === store.get(KEY.layout)) ? store.get(KEY.layout) : 'side';
  // 나란히에서 끌어 바꾼 짝 칸 폭 — 전체 대비 비율로 기억해 사이드바를 켜는 등 폭이 바뀌어도 나눈 비율을 지킨다 (ticket dual-split-ratio-resize). 0 이면 반.
  // MIN_W·MAX_R 은 지금 폭에서 다시 잰다 — --dual-w 의 min·max 와 clampR 이 같은 식이다
  let ratio = Number(store.get(KEY.ratio)) || 0;
  const dualW = () => (ratio ? `min(${MAX_R * 100}%, max(${MIN_W}px, ${ratio * 100}%))` : '50%');
  const clampR = (w, r) => Math.min(MAX_R, Math.max(MIN_W / w, r)); // 폭 w 에서 비율 r 을 MIN_W·MAX_R 안으로
  const pairW = (w) => (ratio ? w * clampR(w, ratio) : w / 2); // 폭 w 에서 짝 칸의 px
  const checked = new Set(); // 이 화면에서 serve.pair 로 맞춘 메인 id (sync)
  let focus = null; // null | 'main' | 'pair'
  // 겹친 창을 숨겨 그 자리에 머리 줄만 남긴 메인 id (사용자 2026-12-06) — 껐다 켜도 숨긴 채로 (ticket side-mini-persist, 사용자 2026-12-16).
  // 숨긴 자리(fold 가 박아 둔 left·top)는 기억하지 않는다 — 펼친 창의 옮긴 자리도 기억하지 않아서, 다시 켜면 오른쪽 아래 처음 자리에 머리 줄만 남는다
  const minis = new Set(read(KEY.mini, []));
  const setMini = (mid, on) => { if (!mid || minis.has(mid) === on) return; if (on) minis.add(mid); else minis.delete(mid); store.set(KEY.mini, JSON.stringify([...minis])); };
  const mini = () => !!cur && minis.has(cur.main.front.sessionId);
  let cur = null; // 지금 함께 보이는 { main: slot, pair: slot }
  let keys = 'main'; // 문서 키를 받는 칸 — 마지막으로 누른 쪽

  // 배치 고르기 (사용자 2026-12-06) — 나란히는 가운데 경계선을 누르면(끌지 않고) 배치 창, 겹친 창은 머리 줄 아래 창 오른쪽 끝의 배치 단추
  // 왼쪽 클릭으로 배치 창 (사용자 2026-12-06) — click 에서 연다. pointerup 에서 열면 그 누름의 '바깥 누름' 처리로 곧바로 닫힐 수 있다(배치 단추와 같은 길)
  // 끌었거나 누를 때 이미 열려 있었으면(그 누름이 닫았다) 열지 않는다
  let dragged = false, barWasOpen = false;
  const split = h('div', { class: 'dual-bar', title: '누르면 배치, 끌면 폭', onpointerdown: dragSplit, onclick: (e) => { if (!dragged && !barWasOpen) openMenu(e.clientX + 8, e.clientY - 20, 'left'); } });
  root.append(split);
  const mainOf = (slot) => (slot?.info?.parent?.kind === 'pair' ? slot.info.parent.id : null); // 짝 쪽 화면이면 그 메인

  /** 보이는 화면에 맞춰 짝 칸을 붙이거나 뗀다 — 화면을 옮기거나(show) 붙거나(attach) 단추를 누른 뒤 */
  function sync() {
    const main = host.visible(), mid = main?.front.sessionId;
    // 기억한 짝은 이 화면에서 처음 붙일 때 serve.pair 로 한 번 맞춘다 (ticket dualchat-any-vendor, 사용자 2026-12-13) — serve 가 다시 떠 짝 core 가 꺼졌거나
    // 다른 창에서 /new 로 짝이 바뀌었으면 기억한 id 는 꺼진 세션이다. serve.pair 는 꺼진 짝을 다시 띄우고 지금 짝을 준다. 실패하면 기억한 것을 그대로 붙인다
    if (mid && open.get(mid) && !checked.has(mid)) {
      checked.add(mid);
      void main.front.pair().then((id) => { if (shownFor.has(mid)) show(mid, id); }, () => {}).finally(sync);
      return;
    }
    const pairId = mid && open.get(mid);
    const pair = pairId ? (host.slots.get(pairId) ?? host.mount(pairId)) : null;
    if (cur && (cur.main !== main || cur.pair !== pair)) { // 떼기
      cur.main.el.classList.remove('dual-main');
      if (cur.pair !== main) { cur.pair.el.classList.remove('dual-pair'); cur.pair.el.inert = true; cur.pair.el.style.cssText = ''; }
      if (cur.main !== main) cur.main.el.inert = true;
    }
    if (main) main.el.inert = false;
    cur = pair ? { main, pair } : null;
    if (!cur) { focus = null; keys = 'main'; }
    root.classList.toggle('dual', !!cur);
    root.classList.toggle('dual-split', !!cur && layout !== 'float');
    root.classList.toggle('dual-float', !!cur && layout === 'float');
    slim();
    root.classList.toggle('dual-focus-main', !!cur && focus === 'main');
    root.classList.toggle('dual-focus-pair', !!cur && focus === 'pair');
    const folded = !!cur && layout === 'float' && mini() && !focus;
    root.classList.toggle('dual-mini', folded);
    root.style.setProperty('--dual-w', dualW());
    if (cur) {
      main.el.classList.add('dual-main'); pair.el.classList.add('dual-pair');
      main.el.inert = focus === 'pair'; pair.el.inert = focus === 'main';
      if (folded) keys = 'main';
      if (layout !== 'float') pair.el.style.cssText = ''; // 끌어 옮긴 창 자리는 겹친 창에서만. 집중했다 돌아와도 그 자리 — 지우면 오른쪽 아래 처음 자리로 떨어졌다
      else if (!focus) keepIn();
    }
    for (const s of new Set([...host.slots.values(), main])) if (s) paint(s); // 주소 / 로 연 첫 화면은 붙기 전까지 목록에 없다
  }

  /** 머리 자리를 채운다. 왼쪽: 집중 중이면 하네스 아이콘 자리에 [메인 / 짝] 전환 단추(가려진 칸이 일하거나 응답을 기다리면 점), 아니면 비운다.
   *  오른쪽: 두 칸 모두 집중, 단 겹친 창이면 메인은 집중 대신 아무것도 없고 짝은 배치·숨기기를 더한다(사용자 2026-12-06). 닫기 단추는 없다 — 짝 칸에서 /exit.
   *  혼자 열린 짝은 '메인과 함께', 짝을 닫아 둔 메인은 '사이드챗 열기' */
  function paint(slot) {
    const slots = slot.front?.dualSlots;
    if (!slots) return;
    const left = [], right = [];
    const role = cur?.main === slot ? 'main' : cur?.pair === slot ? 'pair' : null;
    if (role && focus) left.push(h('span', { class: 'dual-sw' }, swBtn('main'), h('i', { class: 'sl' }), swBtn('pair')));
    if (role === 'pair') {
      if (layout === 'float' && !focus) right.push(layoutBtn(), mini() ? btn('restore', '펼치기', unfold) : btn('mini', '숨기기', fold));
      right.push(focusBtn('pair'));
    } else if (role === 'main') {
      if (layout !== 'float' || focus) right.push(focusBtn('main'));
    } else if (mainOf(slot)) {
      right.push(h('button', { class: 'dual-open', title: '메인 세션 옆에 함께 봅니다', onclick: () => withMain(slot) }, '메인과 함께'));
    } else if (pairs.has(slot.front.sessionId)) { // 짝을 만든 뒤 닫아 둔 메인 — 처음 만드는 길은 /side 하나
      right.push(h('button', { class: 'dual-open', title: '사이드챗을 엽니다', onclick: () => void openPair(slot) }, '사이드챗 열기'));
    }
    slots.left.replaceChildren(...left);
    slots.right.replaceChildren(...right);
  }
  /** 집중 전환 단추의 한쪽 — 그 칸의 하네스 아이콘. 보이는 칸은 원래 색, 가려진 칸은 흐리게 누르면 그 칸으로, 일하거나 응답을 기다리면 점 */
  function swBtn(r) {
    const s = cur[r], name = r === 'main' ? '메인' : '사이드챗', busy = focus !== r && (s.state === 'running' || s.state === 'requires_action');
    const label = busy ? `${name} · ${s.state === 'running' ? '실행 중' : '응답 필요'}` : name;
    return h('button', { class: focus === r ? 'cur' : '', title: label, 'aria-label': label, 'aria-pressed': String(focus === r), onclick: () => { if (focus === r) return; focus = r; keys = r; sync(); s.front.shown?.(); } },
      s.front.vendorMark?.() ?? h('i', { class: 'ph' }), busy ? h('i', { class: `dot ${s.state}` }) : null);
  }
  // 숨기기 — 창이 있던 자리에 머리 줄만 남긴다 (사용자 2026-12-06). 오른쪽 아래에 붙은 처음 자리면 머리 줄이 아래로 내려가지 않게 지금 위치를 왼쪽 위 기준으로 박아 둔다
  function fold() {
    const p = cur.pair.el, pr = p.getBoundingClientRect(), rr = root.getBoundingClientRect();
    Object.assign(p.style, { left: `${pr.left - rr.left}px`, top: `${pr.top - rr.top}px`, right: 'auto', bottom: 'auto' });
    setMini(cur.main.front.sessionId, true); keys = 'main'; sync();
  }
  function unfold() { setMini(cur?.main.front.sessionId, false); keys = 'pair'; sync(); cur?.pair.front.shown?.(); }
  const focusBtn = (role) => focus ? btn('unfocus', '나란히 보기', () => { focus = null; sync(); }) : btn('focus', '이 칸에 집중', () => { focus = role; keys = role; sync(); });
  // 배치 메뉴 (사용자 2026-12-06: 크롬 개발자 도구의 Dock side 처럼) — 아이콘 셋만 한 줄로(글자 없음), 지금 배치는 눌린 꼴. 이름은 아이콘의 title.
  // 머리의 단추 아이콘도 지금 배치를 그린다. popover 라 바깥을 누르거나 Esc 면 닫힌다
  const menu = h('div', { class: 'dual-menu', popover: 'auto' });
  document.body.append(menu);
  function layoutBtn() {
    // 열린 채 단추를 다시 누르면 닫기만 한다 — 팝오버는 누르는 순간 바깥 누름으로 닫히고, 그 뒤의 click 이 다시 열었다
    let wasOpen = false;
    const b = h('button', { class: 'ico dual-layout', title: '배치', 'aria-label': '배치', 'aria-haspopup': 'menu', onpointerdown: () => { wasOpen = menu.matches(':popover-open'); }, onclick: () => {
      if (wasOpen) { wasOpen = false; return; }
      const r = b.getBoundingClientRect();
      openMenu(r.right, r.bottom + 4, 'right');
    } }, svg(layout), h('small', {}, '▾'));
    return b;
  }
  /** 배치 창을 (x, y) 에 — align 이 right 면 x 가 창의 오른쪽 끝, left 면 왼쪽 끝 */
  function openMenu(x, y, align) {
    menu.replaceChildren(...LAYOUTS.map(([v, label]) => h('button', { class: v === layout ? 'cur' : '', title: label, 'aria-label': label, 'aria-pressed': String(v === layout), onclick: () => { menu.hidePopover(); setLayout(v); } }, svg(v))));
    menu.showPopover();
    const left = align === 'right' ? x - menu.offsetWidth : x;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, left))}px`; menu.style.top = `${Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, y))}px`;
  }
  const setLayout = (v) => { if (v === 'side') { ratio = 0; store.set(KEY.ratio, '0'); } layout = v; minis.clear(); store.set(KEY.mini, '[]'); store.set(KEY.layout, v); sync(); }; // 나란히를 고르면 끌어 바꾼 폭을 버리고 반으로

  let opening = false;
  async function openPair(slot) {
    if (opening) return null;
    opening = true;
    try {
      const id = await slot.front.pair();
      checked.add(slot.front.sessionId); // 방금 serve.pair 로 받았다 — sync 가 다시 묻지 않게
      show(slot.front.sessionId, id);
      sync();
      return host.slots.get(id);
    } catch (e) { alert(`사이드챗을 열지 못했습니다: ${e.message}`); return null; }
    finally { opening = false; }
  }
  /** /exit — 짝 칸을 닫는다(세션은 남는다). 짝을 혼자 보던 중이면 메인으로 */
  function exit(pairId) {
    const s = host.slots.get(pairId), mid = mainOf(s);
    if (!mid) return;
    hide(mid); setMini(mid, false); keys = 'main';
    if (host.visible() === s) host.navigate(mid); else { sync(); host.slots.get(mid)?.front.shown?.(); } // 닫은 뒤 입력은 메인으로
  }
  /** 짝 칸의 /new — 옛 짝 자리에 새 짝을 (옛 짝 세션은 남는다). 옛 짝을 혼자 보던 중이면 메인으로 옮겨 새 짝을 옆에 */
  function replace(oldId, newId) {
    const s = host.slots.get(oldId), mid = mainOf(s);
    if (!mid) return;
    show(mid, newId); setMini(mid, false);
    if (host.visible() === s) host.navigate(mid); else sync();
    host.slots.get(newId)?.front.shown?.();
  }
  /** 짝 칸의 /new — 메인의 빈 새 짝을 serve.pair fresh 로 만들어 이 칸을 갈아 끼운다. 옆에 함께 보이면 메인 칸의 연결로 묻는다 —
   *  카드는 칸마다 연결(serve)이 따로라 새 짝 core 를 메인 칸의 serve 가 소유해야 짝 칸을 바꿔 붙여도 꺼지지 않는다 (ticket card-side-pane) */
  async function renew(pairId) {
    const s = host.slots.get(pairId), mid = mainOf(s);
    if (!mid) return;
    replace(pairId, await (cur?.pair === s ? cur.main : s).front.pair(mid, true));
  }
  /** 혼자 열린 짝 화면 — 메인 화면으로 옮기고 이 짝을 옆에 */
  function withMain(slot) {
    const mid = mainOf(slot);
    show(mid, slot.front.sessionId);
    host.navigate(mid); // show → sync
  }

  /** 인용을 짝 칸 입력창에 (사이드챗에 인용·메인에 인용) — 메인에서 고르면 짝(없으면 만든다), 짝에서 고르면 메인. 집중 중이면 받는 칸으로 옮긴다 */
  async function quote(fromId, text) {
    const from = host.slots.get(fromId);
    if (!from) return;
    let to, label;
    if (mainOf(from)) {
      if (cur?.pair !== from) withMain(from);
      to = cur?.main ?? host.slots.get(mainOf(from)); label = '사이드챗에서';
    } else {
      to = cur?.main === from ? cur.pair : await openPair(from); label = '메인에서';
    }
    if (!to) return;
    if (focus && cur) { focus = to === cur.main ? 'main' : 'pair'; sync(); }
    if (mini() && to === cur?.pair) { setMini(cur.main.front.sessionId, false); sync(); } // 숨긴 짝 창에 인용하면 편다
    keys = to === cur?.main ? 'main' : 'pair';
    to.front.quote(text, label);
  }

  // 나란히의 경계선 — 누르면(4px 넘게 움직이지 않고 떼면) 배치 창(위 click), 끌면 짝 칸 폭(비율로 기억한다)
  function dragSplit(e) {
    if (!cur || e.button !== 0) return;
    e.preventDefault();
    dragged = false; barWasOpen = menu.matches(':popover-open');
    const r = root.getBoundingClientRect(), x0 = e.clientX;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      moved = true;
      dragged = true;
      ratio = clampR(r.width, (r.right - ev.clientX) / r.width); root.style.setProperty('--dual-w', dualW());
      slim();
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      if (moved) store.set(KEY.ratio, String(ratio));
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  // 나란히 짝 칸이 좁으면 업데이트·설정을 메인 칸 머리로 (style.css .dual-slim) — 폭을 끌거나 브라우저 창 크기가 바뀔 때마다
  function slim() {
    root.classList.toggle('dual-slim', !!cur && layout === 'side' && pairW(root.clientWidth) < SLIM_W);
  }
  // 겹친 창을 (x, y) 에 — 화면 밖으로 치워 둘 수 있다 (사용자 2026-12-06). 다시 잡아 오도록 좌우는 KEEP px, 위아래는 머리 줄이 화면에 남는다.
  // 넘친 부분은 #root 가 잘라 스크롤바가 생기지 않는다
  function place(p, x, y) {
    const rr = root.getBoundingClientRect(), hdrH = p.querySelector('.hdr').getBoundingClientRect().bottom - p.getBoundingClientRect().top; // 창 테두리까지
    x = Math.min(rr.width - KEEP, Math.max(KEEP - p.offsetWidth, x)); y = Math.min(rr.height - hdrH, Math.max(0, y));
    Object.assign(p.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' });
  }
  // 옮긴 창을 화면 안 규칙에 다시 맞춘다 — 브라우저 창이 줄면(전체 화면에서 돌아오면) 머리 줄이 화면 아래로 빠졌다
  function keepIn() {
    const p = cur?.pair.el;
    if (p?.style.left) place(p, parseFloat(p.style.left), parseFloat(p.style.top));
  }
  new ResizeObserver(() => { slim(); if (cur && layout === 'float' && !focus) keepIn(); }).observe(root);
  // 겹친 창 옮기기 — 짝 칸 머리를 끈다. 단추 위에서도 끌린다: 왼쪽 밖으로 치우면 화면에 남는 건 오른쪽 끝 단추들뿐이다.
  // 4px 넘게 움직여야 끌기이고, 끌었으면 뒤따르는 click 을 삼켜 단추가 눌리지 않는다. 덜 움직이고 떼면 단추는 그대로 눌린다
  root.addEventListener('pointerdown', (e) => {
    if (cur) keys = cur.pair.el.contains(e.target) ? 'pair' : cur.main.el.contains(e.target) ? 'main' : keys;
    if (!cur || e.button !== 0 || layout !== 'float' || focus || !e.target.closest('.dual-pair .hdr') || e.target.closest('input, textarea, a, [contenteditable]')) return;
    const p = cur.pair.el, pr = p.getBoundingClientRect(), rr = root.getBoundingClientRect(), dx = e.clientX - pr.left, dy = e.clientY - pr.top;
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      root.classList.add('dual-moving'); // 끄는 동안 커서가 지나가는 글·단추를 따라 바뀌지 않게
      place(p, ev.clientX - rr.left - dx, ev.clientY - rr.top - dy);
    };
    const up = () => {
      root.classList.remove('dual-moving'); removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      if (!moved) return;
      const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, { capture: true })); // click 이 오지 않는 경우(단추 밖에서 뗌)
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
    e.preventDefault();
  });
  // 겹친 창 머리의 빈 곳을 두 번 누르면 숨기기·펼치기 (사용자 2026-12-06)
  root.addEventListener('dblclick', (e) => {
    if (!cur || layout !== 'float' || focus || !e.target.closest('.dual-pair .hdr') || e.target.closest('button, input, textarea, a, [contenteditable]')) return;
    if (mini()) unfold(); else fold();
  });
  root.addEventListener('focusin', (e) => { if (cur) keys = cur.pair.el.contains(e.target) ? 'pair' : 'main'; });

  return {
    sync, quote,
    /** /side — 짝을 만들거나 다시 열어 옆 칸에. 짝 쪽 화면에서 치면 메인과 함께 본다 */
    exit, renew,
    // 연 사이드챗 칸에 입력 포커스를 준다 (사용자 2026-12-13 '/side 를 쳤으면 포커스가 side 로') — 집중 중이면 그 칸으로 옮긴다
    open: (id) => { const s = host.slots.get(id); if (!s) return; if (mainOf(s)) withMain(s); else void openPair(s).then((p) => { if (!p || cur?.pair !== p) return; if (focus || mini()) { focus = focus && 'pair'; setMini(cur.main.front.sessionId, false); sync(); } keys = 'pair'; p.front.shown?.(); }); },
    /** 이 화면이 문서 키를 받는가 (app.js opts.ownsKeys) — 함께 보일 때는 마지막으로 누른 칸만 */
    ownsKeys: (slot) => !cur || (keys === 'pair' ? cur.pair === slot : cur.main === slot),
  };
}
