import { cardLabel, redCard } from './stack-library.mjs';
import { positionAfterCut } from './drills.mjs?v=33';

export function performanceReadout(model, card, fields, language = 'vi') {
  const index = model.slot(card);
  if (index === undefined) return '';
  const { at, cards, quartet, slot } = model;
  const rank = card.slice(0, -1);
  const en = language === 'en';
  const counts = (side, segment) => {
    const red = segment.filter(redCard).length;
    return en ? `${side} ${red} red · ${segment.length - red} black` :
      `${side} ${red} đỏ · ${segment.length - red} đen`;
  };
  const lines = [];
  const summary = [
    fields.has('card') ? cardLabel(card) : '',
    fields.has('position') ? `#${index + 1}` : '',
    fields.has('previous') ? `← ${cardLabel(at(index - 1))}` : '',
    fields.has('next') ? `→ ${cardLabel(at(index + 1))}` : '',
  ].filter(Boolean);
  if (summary.length) lines.push(summary.join('  ·  '));
  if (fields.has('sameRank')) {
    lines.push(quartet.get(rank).filter(other => other !== card)
      .map(other => `${cardLabel(other)} #${slot(other) + 1}`).join('  ·  '));
  }
  if (fields.has('quartets')) {
    const positions = quartet.get(rank).map(other => positionAfterCut(slot(other), index)).sort((a, b) => a - b);
    lines.push(`${en ? 'Quartet' : 'Tứ quý'} ${rank} · ${positions.map(position => `#${position}`).join(' · ')}`);
  }
  if (fields.has('colorsAbove')) lines.push(counts('↑', cards.slice(0, index + 1)));
  if (fields.has('colorsBelow')) lines.push(counts('↓', cards.slice(index)));
  return lines.join('\n');
}

export function performancePoint(clientX, clientY, bounds, rotated) {
  return rotated ? { x: clientY - bounds.top, y: bounds.right - clientX } :
    { x: clientX - bounds.left, y: clientY - bounds.top };
}

export function performanceHintPosition(point, screen, hint) {
  // CSS uses 96 pixels per inch. The physical distance varies by display and browser zoom.
  const gap = 3.5 * 96 / 25.4;
  const margin = 6;
  const above = point.y - gap - hint.height;
  const below = point.y + gap;
  const fitsAbove = above >= margin;
  const fitsBelow = below + hint.height <= screen.height - margin;
  const top = fitsAbove || (!fitsBelow && point.y >= screen.height / 2) ? above : below;
  return {
    left: Math.max(margin, Math.min(point.x - hint.width / 2, screen.width - hint.width - margin)),
    top: Math.max(margin, Math.min(top, screen.height - hint.height - margin)),
  };
}

export function createPerformanceView(root, surface, output, indicator, stop) {
  let orientation, model, fields, confirmed, pointer, origin, exitTimer, hideTimer;
  const clearPress = () => {
    clearTimeout(exitTimer);
    pointer = undefined;
  };
  function hide() {
    clearTimeout(hideTimer);
    output.hidden = true;
    output.textContent = '';
  }
  function layout() {
    if (root.hidden) return;
    const { clientWidth: width, clientHeight: height } = root;
    const rotated = orientation === 'landscape' ? height > width : width > height;
    surface.classList.toggle('perform-rotated', rotated);
    surface.style.width = `${rotated ? height : width}px`;
    surface.style.height = `${rotated ? width : height}px`;
    hide();
    clearPress();
  }
  function reveal(clientX, clientY) {
    if (!confirmed) return;
    output.textContent = performanceReadout(model, confirmed, fields, document.documentElement.lang);
    if (!output.textContent) return;
    const bounds = surface.getBoundingClientRect();
    const point = performancePoint(clientX, clientY, bounds, surface.classList.contains('perform-rotated'));
    const screen = { width: surface.clientWidth, height: surface.clientHeight };
    output.style.maxWidth = `${Math.min(300, screen.width - 12)}px`;
    output.hidden = false;
    const hint = { width: output.offsetWidth, height: output.offsetHeight };
    const { left, top } = performanceHintPosition(point, screen, hint);
    output.style.left = `${left}px`;
    output.style.top = `${top}px`;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 3000);
  }
  new ResizeObserver(layout).observe(root);
  root.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || pointer !== undefined) return;
    pointer = event.pointerId;
    origin = [event.clientX, event.clientY];
    reveal(...origin);
    exitTimer = setTimeout(stop, 900);
  });
  root.addEventListener('pointermove', event => {
    if (event.pointerId === pointer && Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) > 12) clearPress();
  });
  for (const event of ['pointerup', 'pointercancel', 'pointerleave']) {
    root.addEventListener(event, entry => { if (entry.pointerId === pointer) clearPress(); });
  }
  root.addEventListener('contextmenu', event => event.preventDefault());
  return {
    start(settings) {
      ({ orientation, model, fields } = settings);
      indicator.dataset.state = 'scanning';
      root.hidden = false;
      layout();
    },
    remember(card) { if (!root.hidden) confirmed = card; },
    status(state) {
      if (!root.hidden && indicator.dataset.state !== state) indicator.dataset.state = state;
    },
    suspend() { hide(); clearPress(); },
    stop() {
      this.suspend();
      root.hidden = true;
      confirmed = model = fields = undefined;
    },
  };
}
