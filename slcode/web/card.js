// 카드 화면 마운트 (ticket slcode-card-iframe-flatten). 플러그인 문서에 직접 그리는 1단 카드(views/session.js)와 옛 플러그인의 iframe 카드(card.html)가 같이 쓴다.
// port 는 serve 까지 이어진 MessagePort, ui 는 플러그인이 저장해 둔 화면 상태다. 바꾸면 포트로 {ui} 를 보내 플러그인이 저장한다 (sandbox 라 localStorage 가 없다).
// 사이드챗(dual.js)도 웹과 같은 틀로 이 카드 안 옆 칸에 연다 (ticket card-side-pane, 사용자 2026-12-14 — 전엔 옆 카드로 열었다). 보이는 화면은 늘 이 카드의 세션이고,
// 옆 칸은 opts.side(id) 가 주는 포트로 그 짝 세션에 따로 붙는다(플러그인이 짝 세션에 서비스를 하나 더 띄운다). 칸은 하나 — 다른 짝을 붙이면 옛 칸은 지운다.
// 짝 세션이 끝나면 칸을 닫는다 — 다시 여는 길은 /side·'사이드챗 열기'(serve.pair 가 짝을 다시 띄운다)
import { PortTransport } from './rpc.js';
import { setNoFileUrls } from './markdown.js';
import { setVisualNonce } from './visual.js';
import { mountAgentFront } from './app.js';
import { dualLayout } from './dual.js';

// 사이드챗 기억 중 짝·열림·숨김은 카드마다 (opts.card) — 저장소 'ui' 는 그 머신의 모든 카드가 함께 쓰는데 화면은 뜰 때 한 번 읽은 값을 통째로 써서, 다른 카드의 짝을 지웠다
const PER_CARD = new Set(['slcode.dual.pairs', 'slcode.dual.open', 'slcode.dual.mini']);

export function mountCard(root, port, ui, opts) {
  setNoFileUrls();
  setVisualNonce(opts.nonce); // 카드 문서의 CSP 가 html 그림 스크립트에 허락한 값 (views/session.js enterFlat)
  const { side, card, ...frontOpts } = opts;
  const store = { get: (k) => ui[k] ?? null, set: (k, v) => { ui[k] = v; port.postMessage({ ui: { key: k, value: v } }); } };
  const scoped = (k) => (PER_CARD.has(k) ? `${k}:${card}` : k);
  const slots = new Map(); // 세션 id → 칸 (index.html 과 같은 꼴)
  let main = null, sideSlot = null;
  const dual = dualLayout({
    root, slots, store: { get: (k) => store.get(scoped(k)), set: (k, v) => store.set(scoped(k), v) },
    visible: () => main,
    mount: (id) => { dropSide(); return (sideSlot = mount(new PortTransport(side(id)), id)); },
    navigate: (id) => frontOpts.host?.({ type: 'slcode.goto', target: id }), // 이 카드가 짝 세션이면 '메인과 함께' — 메인 카드로
  });
  function mount(transport, id) {
    const el = document.createElement('div');
    el.className = 'session-slot';
    root.append(el);
    const slot = { el, transport, front: null, info: null, state: null };
    if (id) { el.inert = true; slots.set(id, slot); }
    slot.front = mountAgentFront(el, transport, {
      store, ...frontOpts, sessionId: id ?? undefined,
      dual: { quote: (from, text) => void dual.quote(from, text), open: (x) => dual.open(x), exit: (x) => dual.exit(x), renew: (x) => dual.renew(x) }, ownsKeys: () => dual.ownsKeys(slot),
      onState: (state) => { slot.state = state; dual.sync(); }, onMark: () => dual.sync(),
      onAttach: (sid, info) => { slot.info = info; slots.set(sid, slot); dual.sync(); },
    });
    if (id) transport.onEvent((m) => { if (m.event === 'session.closed' && m.params.id === id && slot === sideSlot) { dual.exit(id); dropSide(); } });
    return slot;
  }
  function dropSide() {
    if (!sideSlot) return;
    for (const [k, s] of slots) if (s === sideSlot) slots.delete(k);
    sideSlot.el.remove(); sideSlot.transport.close(); sideSlot = null;
  }
  const transport = new PortTransport(port);
  main = mount(transport, null);
  dual.sync();
  // 답변 속 로컬 이미지 — 주소가 없으니 file.get 으로 받아 blob 주소로. 스트리밍 중 다시 그려도 같은 경로는 한 번만 받는다
  const blobs = new Map();
  const fill = (img) => {
    const p = img.parentElement?.dataset.open;
    if (!p) return;
    if (!blobs.has(p)) blobs.set(p, transport.request('file.get', { path: p }).then(async (r) => URL.createObjectURL(await (await fetch(`data:${r.mediaType};base64,${r.data}`)).blob()), () => { blobs.delete(p); return null; }));
    blobs.get(p).then((u) => { if (u && !img.src) img.src = u; });
  };
  const scan = () => { for (const img of root.querySelectorAll('a[data-open] > img:not([src])')) fill(img); };
  new MutationObserver(scan).observe(root, { childList: true, subtree: true });
  transport.onStatus((s) => { if (s.connected) scan(); }); // 끊긴 사이 못 받은 이미지
}
