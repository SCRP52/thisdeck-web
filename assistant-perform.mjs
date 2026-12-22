import { cardLabel, redCard } from './stack-library.mjs';
import { positionAfterCut } from './drills.mjs?v=33';

const defaultCutFields = new Set(['quartets']);

export function performanceReadout(model, card, fields, language = 'vi', cutFields = defaultCutFields) {
  const index = model.slot(card);
  if (index === undefined) return '';
  const { at, cards, quartet, slot } = model;
  const rank = card.slice(0, -1);
  const group = quartet.get(rank);
  const positionOf = (other, field) => cutFields.has(field) ? positionAfterCut(slot(other), index) : slot(other) + 1;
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
    const others = group.filter(other => other !== card).map(other => [other, positionOf(other, 'sameRank')]);
    others.sort((a, b) => a[1] - b[1]);
    lines.push(others.map(([other, position]) => `${cardLabel(other)} #${position}`).join('  ·  '));
  }
  if (fields.has('quartets')) {
    const positions = group.map(other => positionOf(other, 'quartets')).sort((a, b) => a - b);
    lines.push(`${en ? 'Quartet' : 'Tứ quý'} ${rank} · ${positions.map(position => `#${position}`).join(' · ')}`);
  }
  if (fields.has('mate')) {
    const mate = group.find(other => other !== card && redCard(other) === redCard(card));
    lines.push(`Mate ${cardLabel(mate)} #${positionOf(mate, 'mate')}`);
  }
  if (fields.has('colorsAbove')) lines.push(counts('↑', cards.slice(0, index + 1)));
  if (fields.has('colorsBelow')) lines.push(counts('↓', cards.slice(index)));
  return lines.join('\n');
}

export function performancePoint(clientX, clientY, bounds, rotated) {
  return rotated ? { x: clientY - bounds.top, y: bounds.right - clientX } :
    { x: clientX - bounds.left, y: clientY - bounds.top };
}

const hintMargin = 6;
const oppositeDirection = { above: 'below', below: 'above', left: 'right', right: 'left' };

export function performanceHintPosition(point, screen, hint, direction, gap) {
  let left = Math.max(hintMargin, Math.min(point.x - hint.width / 2, screen.width - hint.width - hintMargin));
  let top = Math.max(hintMargin, Math.min(point.y - hint.height / 2, screen.height - hint.height - hintMargin));
  if (direction === 'above') top = point.y - gap - hint.height;
  if (direction === 'below') top = point.y + gap;
  if (direction === 'left') left = point.x - gap - hint.width;
  if (direction === 'right') left = point.x + gap;
  if (left < hintMargin || left + hint.width > screen.width - hintMargin ||
      top < hintMargin || top + hint.height > screen.height - hintMargin) return null;
  return { left, top };
}

export function createPerformanceView(root, surface, output, indicator, stop) {
  let orientation, model, fields, cutFields, direction, distanceMm, confirmed, pointer, exitOrigin, exitTimer;
  function endPress() {
    clearTimeout(exitTimer);
    pointer = undefined;
    exitOrigin = undefined;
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
    endPress();
  }
  function reveal(clientX, clientY) {
    if (!confirmed) return;
    output.textContent = performanceReadout(model, confirmed, fields, document.documentElement.lang, cutFields);
    if (!output.textContent) return;
    const bounds = surface.getBoundingClientRect();
    const point = performancePoint(clientX, clientY, bounds, surface.classList.contains('perform-rotated'));
    const screen = { width: surface.clientWidth, height: surface.clientHeight };
    // CSS uses 96 pixels per inch. The physical distance varies by display and browser zoom.
    const gap = distanceMm * 96 / 25.4;
    const directions = [...new Set([direction, oppositeDirection[direction], 'above', 'below', 'left', 'right'])];
    output.hidden = false;
    for (const side of directions) {
      const availableWidth = side === 'left' ? point.x - gap - hintMargin :
        side === 'right' ? screen.width - point.x - gap - hintMargin : screen.width - 2 * hintMargin;
      if (availableWidth < 60) continue;
      output.style.maxWidth = `${Math.floor(Math.min(300, availableWidth))}px`;
      const hint = { width: output.offsetWidth, height: output.offsetHeight };
      const position = performanceHintPosition(point, screen, hint, side, gap);
      if (!position) continue;
      output.style.left = `${position.left}px`;
      output.style.top = `${position.top}px`;
      return;
    }
    endPress();
  }
  new ResizeObserver(layout).observe(root);
  root.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || pointer !== undefined) return;
    pointer = event.pointerId;
    if (event.target === indicator) {
      exitOrigin = [event.clientX, event.clientY];
      exitTimer = setTimeout(stop, 900);
    } else reveal(event.clientX, event.clientY);
  });
  root.addEventListener('pointermove', event => {
    if (event.pointerId === pointer && exitOrigin &&
        Math.hypot(event.clientX - exitOrigin[0], event.clientY - exitOrigin[1]) > 12) endPress();
  });
  const release = event => { if (event.pointerId === pointer) endPress(); };
  for (const event of ['pointerup', 'pointercancel']) window.addEventListener(event, release);
  root.addEventListener('pointerleave', release);
  window.addEventListener('blur', endPress);
  indicator.addEventListener('click', event => { if (event.detail === 0) stop(); });
  root.addEventListener('contextmenu', event => event.preventDefault());
  return {
    start(settings) {
      ({ orientation, model, fields, cutFields, direction, distanceMm } = settings);
      indicator.dataset.state = 'scanning';
      indicator.dataset.corner = settings.corner;
      output.style.opacity = settings.brightness;
      root.hidden = false;
      layout();
    },
    remember(card) { if (!root.hidden) confirmed = card; },
    status(state) {
      if (!root.hidden && indicator.dataset.state !== state) indicator.dataset.state = state;
    },
    suspend: endPress,
    stop() {
      endPress();
      root.hidden = true;
      confirmed = model = fields = cutFields = undefined;
    },
  };
}
