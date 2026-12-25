import { glyph, h } from './settings.js';

export const windowLabel = (tokens) => tokens === 1_000_000 ? '1M' : Math.round(tokens / 100) / 10 + 'k';

// 기본 압축 정책으로 창 크기와 압축 시작 시점을 변환한다. 자동 압축을 끈 세션에서는 창 크기를 직접 고른다.
export function windowScale(info, vendor) {
  const { min, max, autoCompact } = info;
  const display = n => !autoCompact ? n : vendor === 'codex' ? Math.floor(n * 9 / 10) : n - 33_000;
  const windowFor = target => {
    if (target <= display(min)) return min;
    if (target >= display(max)) return max;
    if (!autoCompact) return target;
    // Codex는 90%에서 소수 토큰을 버리므로 역산할 때 올린다.
    return vendor === 'codex' ? Math.ceil(target * 10 / 9) : target + 33_000;
  };
  return {
    label: autoCompact ? '자동 압축 시점' : '컨텍스트 상한',
    min: display(min), max: display(max), current: display(info.tokens),
    defaultValue: display(info.defaultTokens), display, windowFor,
  };
}

// range의 step은 min부터 센다. 양 끝만 모델 한도에 맞춰 244.8k → 245k → 250k … 780k → 784.8k로 움직인다.
export function windowSteps(min, max) {
  const step = 5000;
  const low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step;
  return {
    min: low, max: high, step,
    position: n => n === min ? low : n === max ? high : n,
    tokens: n => Math.min(max, Math.max(min, n)),
  };
}

// 편집창의 크기와 슬라이더 위치를 유지한다. 양옆이 좁으면 화살표 왼쪽에 겹쳐 놓는다.
function scopeMenu(toggle, items) {
  const menu = h('div', { class: 'ctx-scopes', popover: 'auto', role: 'menu', 'aria-label': '저장 범위' }, items);
  toggle.popoverTargetElement = menu;
  toggle.onkeydown = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); menu.showPopover(); }
  };
  menu.onkeydown = e => {
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      menu.hidePopover();
      toggle.focus({ preventScroll: true });
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(items.indexOf(e.target) + step + items.length) % items.length].focus();
    }
  };
  const place = () => {
    if (!menu.matches(':popover-open')) return;
    const panel = toggle.closest('.acf-models').getBoundingClientRect(), arrow = toggle.getBoundingClientRect();
    const w = menu.offsetWidth, gap = 6;
    const right = panel.right + w + 2 * gap <= innerWidth, left = panel.left >= w + 2 * gap;
    const x = right ? panel.right + gap : (left ? panel.left : arrow.left) - w - gap;
    menu.style.left = Math.max(gap, x) + 'px';
    menu.style.top = Math.max(gap, Math.min(innerHeight - gap, right || left ? panel.bottom : arrow.bottom) - menu.offsetHeight) + 'px';
  };
  const observer = new ResizeObserver(place);
  menu.onbeforetoggle = e => {
    const opened = e.newState === 'open';
    toggle.setAttribute('aria-expanded', String(opened));
    if (!opened) {
      observer.disconnect();
      toggle.closest('.acf-models')?.removeEventListener('scroll', place);
      return;
    }
    requestAnimationFrame(() => {
      if (!menu.matches(':popover-open')) return;
      const panel = toggle.closest('.acf-models');
      observer.observe(panel);
      observer.observe(document.documentElement);
      panel.addEventListener('scroll', place);
      place();
      items[0].focus({ preventScroll: true });
    });
  };
  return menu;
}

export function windowEditor(info, vendor, used, back, save) {
  const { model, autoCompact } = info;
  const { label, min, max, current, defaultValue, display, windowFor } = windowScale(info, vendor);
  const close = h('button', { class: 'ctx-back', onclick: back, 'aria-label': '모델 선택기로 돌아가기' }, glyph('back'), label);
  const value = h('strong'), remaining = h('span');
  const family = vendor === 'codex' ? 'GPT' : 'Claude';
  const scope = '저장은 이 모델에만 적용됩니다. 화살표로 범위를 고를 수 있습니다. 다음 요청부터 모델, 계열, 전역 순으로 적용됩니다.';
  const hint = h('div', { class: 'ctx-tip', role: 'tooltip' });
  const help = h('button', { class: 'ctx-help', 'aria-label': label + ' 도움말', 'aria-expanded': 'false' }, glyph('info'));
  help.onclick = () => {
    help.focus();
    help.setAttribute('aria-expanded', String(help.getAttribute('aria-expanded') !== 'true'));
  };
  help.onblur = () => help.setAttribute('aria-expanded', 'false');
  const warning = h('span', { class: 'ctx-alert', role: 'img', 'aria-label': '자동 압축 예정' }, glyph('warning'));
  const estimate = h('span', { class: 'ctx-estimate' }, warning, remaining);
  const steps = windowSteps(min, max);
  const slider = h('input', { type: 'range', min: steps.min, max: steps.max, step: steps.step, value: steps.position(current), 'aria-label': label });
  const selected = () => steps.tokens(slider.valueAsNumber);
  let applied = current, shown = current;
  const preset = (name, target) => h('button', { onclick: () => paint(target) }, name);
  const reset = preset('기본 ' + windowLabel(defaultValue), defaultValue);
  const maximum = max === defaultValue ? null : preset('최대', max);
  const status = h('div', { class: 'ctx-info', role: 'status' });
  const revert = h('button', { class: 'ctx-revert', onclick: () => paint(applied) }, '되돌리기');
  const quick = h('button', { title: '이 모델에만 저장', 'aria-description': '이 모델에만 저장', onclick: () => commit('model') }, '저장');
  const toggle = h('button', { class: 'ctx-scope-toggle', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': '저장 범위 선택' }, glyph('next'));
  const names = { model: '이 모델만', family: family + ' 계열만', global: '전역 기본값' };
  const keys = Object.keys(names);
  const items = keys.map(key => h('button', { role: 'menuitem', tabIndex: -1, onclick: () => commit(key) }, names[key], h('span')));
  const menu = scopeMenu(toggle, items);
  function updateStatus(saved) {
    const source = keys.find(key => info.scopes[key] != null);
    const note = saved === 'family' ? family + '에 저장' : saved === 'global' ? '전역에 저장' : saved ? '저장됨' : '적용 중';
    status.replaceChildren(note, h('span', {}, (source ? names[source] : '기본값') + ' ' + windowLabel(applied)));
  }
  function updateScopes() {
    for (const [idx, key] of keys.entries()) {
      const n = info.scopes[key];
      items[idx].lastElementChild.textContent = n == null ? '미설정' : windowLabel(display(n));
    }
  }
  async function commit(key) {
    if (quick.disabled) return;
    if (menu.matches(':popover-open')) menu.hidePopover();
    quick.disabled = toggle.disabled = true;
    const draft = shown;
    try {
      const updated = await save(key, windowFor(draft));
      if (!updated || !quick.isConnected) return;
      info = updated;
      applied = display(info.tokens);
      if (shown === draft) paint(applied);
      else revert.disabled = shown === applied;
      updateScopes();
      updateStatus(key);
    } finally {
      quick.disabled = toggle.disabled = false;
    }
  }
  function paint(n) {
    if (shown !== n) updateStatus();
    shown = n;
    slider.value = steps.position(n);
    revert.disabled = n === applied;
    const progress = (slider.valueAsNumber - steps.min) / (steps.max - steps.min);
    slider.style.setProperty('--p', `calc(16px + ${progress} * (100% - 32px))`);
    value.textContent = windowLabel(n);
    slider.setAttribute('aria-valuetext', value.textContent);
    const limit = Math.floor(windowFor(n) * info.percent / 100);
    hint.textContent = scope + (autoCompact ? ` 적용 후 채팅창의 ctx 100%는 ${windowLabel(limit)}입니다.` : '');
    help.setAttribute('aria-description', hint.textContent);
    if (autoCompact && used != null) remaining.textContent = windowLabel(Math.max(0, n - used));
    const warn = autoCompact && used != null && used >= n;
    estimate.classList.toggle('ctx-warn', warn);
    estimate.title = warn ? '다음 요청 전에 대화가 자동 압축됩니다.' : '';
    slider.setAttribute('aria-description', warn ? estimate.title : scope);
    reset.setAttribute('aria-pressed', String(n === defaultValue));
    maximum?.setAttribute('aria-pressed', String(n === max));
  }
  // 저장값이 눈금 사이면 브라우저가 반올림한 쪽을 건너뛰지 않게 한다.
  slider.onkeydown = (e) => {
    if (selected() === shown) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') slider.value = Math.floor(shown / steps.step) * steps.step;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') slider.value = Math.ceil(shown / steps.step) * steps.step;
  };
  slider.oninput = () => paint(selected());
  paint(current);
  updateStatus();
  updateScopes();
  return h('div', { class: 'ctx-edit' },
    h('div', { class: 'ctx-head' }, close, help, hint),
    h('div', { class: 'ctx-value' }, h('span', { title: model }, model), value),
    h('div', { class: 'ctx-modes' }, reset, maximum),
    h('div', { class: 'track' }, slider),
    h('div', { class: 'ctx-ends' }, windowLabel(min), h('span', {}, windowLabel(max))),
    used == null ? null : h('div', { class: 'ctx-info' }, '현재 사용량', h('span', {}, windowLabel(used))),
    !autoCompact ? h('div', { class: 'ctx-info' }, '자동 압축', h('span', {}, '꺼짐'))
      : used == null ? null : h('div', { class: 'ctx-info' }, '압축까지 남음', estimate),
    status,
    h('div', { class: 'ctx-actions' }, revert, h('div', { class: 'ctx-save' }, quick, toggle), menu));
}
