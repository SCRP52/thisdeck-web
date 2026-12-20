// Find rank and suit shapes by their spacing, without assuming a fixed card size.
export function findCardCorners({ data, width, height }, { shadow = false, sourceGray, localBackground, localInkRatio = .20 } = {}) {
  const strongLocalContrast = localInkRatio > .20;
  const gray = localBackground ? sourceGray : new Uint8Array(width * height);
  const red = new Uint8Array(gray.length);
  const paper = new Uint8Array(gray.length);
  const histogram = new Uint32Array(256);
  let neutralCount = 0, dimNeutral = 0;
  for (let index = 0; index < gray.length; index++) {
    const i = index * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const brightness = (r * 3 + g * 6 + b) / 10;
    if (!localBackground) gray[index] = brightness;
    const neutral = Math.max(r, g, b) - Math.min(r, g, b) <= 65;
    if (!localBackground && neutral && brightness >= 60 && brightness <= 150 &&
      (r - g <= 10 || g - b <= Math.max(8, (r - g) * .35))) dimNeutral++;
    if (neutral && brightness >= (localBackground ? 60 : 90)) {
      paper[index] = 1;
      if (!localBackground) histogram[gray[index]]++;
      neutralCount++;
    }
  }
  const dimPaper = dimNeutral >= Math.max(45, gray.length * .004);
  if (neutralCount < 45) return { corners: [], paper: false, gray, ink: null, dimPaper };

  let highlight = 255;
  let samples = 0;
  for (; !localBackground && highlight > 90; highlight--) {
    samples += histogram[highlight];
    if (samples >= neutralCount * .18) break;
  }
  const darkLimit = Math.round(highlight * (shadow ? .54 : .66));
  const lightLimit = Math.max(90, Math.round(highlight * (shadow ? .59 : .69)));
  let warmBias = 0, brightSamples = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!paper[i] || gray[i] < highlight * .88) continue;
    warmBias += data[i * 4] - data[i * 4 + 1];
    brightSamples++;
  }
  const redLimit = Math.max(18, warmBias / Math.max(1, brightSamples) + 23);
  const ink = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    const r = data[p], g = data[p + 1], b = data[p + 2];
    // An exposure boost also strengthens warm skin tones beside the printed index.
    const redGreenLimit = shadow ? Math.min(170, r * .60) : 170;
    if (localBackground) {
      const local = localBackground[i];
      const delta = local - gray[i];
      const warmSurface = r - g > 10 && g - b > Math.max(8, (r - g) * .35);
      const strokeContrast = Math.max(16, local * localInkRatio);
      red[i] = Number(!warmSurface && r - g > redLimit && g < r * .73 &&
        delta >= (strongLocalContrast ? strokeContrast : 13));
      ink[i] = Number(!warmSurface && local >= 60 && (delta >= strokeContrast || red[i]));
      if (ink[i] || warmSurface) paper[i] = 0;
    } else {
      red[i] = Number(r - g > redLimit && r > b * 1.13 && g < redGreenLimit);
      ink[i] = Number(gray[i] < darkLimit || red[i]);
      if (gray[i] < lightLimit || red[i]) paper[i] = 0;
    }
  }

  const glyphs = findGlyphs(ink.slice(), red, width, height);
  const corners = new Map();
  for (const rotation of searchRotations) {
    const viewGlyphs = glyphs.map(glyph => projectGlyph(glyph, width, rotation));
    for (const corner of findUprightCorners(viewGlyphs, paper, sourceGray ?? gray, width, height, rotation, Boolean(localBackground))) {
      const key = `${corner.rank.id}/${corner.suit.id}`;
      if (!corners.has(key) || corner.quality > corners.get(key).quality) corners.set(key, corner);
    }
  }
  const ordered = [...corners.values()].sort((a, b) => b.quality - a.quality);
  return { corners: ordered.slice(0, 12), paper: true, gray, ink, dimPaper };
}

export function cardRotation(angle) {
  return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
}

// Retain 22.5° samples while adding 15° samples between the main orientations.
const searchRotations = Array.from({ length: 48 }, (_, step) => step)
  .filter(step => step % 2 === 0 || step % 3 === 0)
  .map(step => cardRotation(step * Math.PI / 24));

export function projectGlyph(glyph, frameWidth, { cos, sin, shear = 0 }) {
  if (sin === 0 && cos === 1 && !shear && !glyph.parts) return glyph;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const part of glyph.parts ?? [glyph]) {
    for (const i of part.outline ?? part.pixels) {
      const sourceX = i % frameWidth, sourceY = (i / frameWidth) | 0;
      const alignedX = sourceX * cos + sourceY * sin;
      const viewX = Math.round(alignedX);
      const viewY = Math.round(-sourceX * sin + sourceY * cos - shear * alignedX);
      x = Math.min(x, viewX);
      y = Math.min(y, viewY);
      right = Math.max(right, viewX);
      bottom = Math.max(bottom, viewY);
    }
  }
  return { ...glyph, x, y, right, bottom, w: right - x + 1, h: bottom - y + 1 };
}

// Estimate the slope of the paper edge above the index in candidate coordinates.
export function cardTopShear(gray, width, height, { rank, rotation: { cos, sin } }) {
  const center = (rank.x + rank.right) / 2;
  const step = Math.max(2, Math.round(rank.h * .07));
  const left = rank.x - step, right = rank.right + step;
  const pixel = (x, y) => {
    const px = Math.round(x * cos - y * sin), py = Math.round(x * sin + y * cos);
    return px >= 0 && px < width && py >= 0 && py < height ? gray[py * width + px] : NaN;
  };
  let slope = 0, best = 0;
  for (const candidate of [0, -.12, .12, -.24, .24, -.36, .36]) {
    for (let y = rank.y - step * 2; y > rank.y - rank.h; y -= step) {
      let positive = 0, negative = 0, total = 0;
      for (let n = 0; n < 9; n++) {
        const x = left + (right - left) * n / 8;
        const line = y + (x - center) * candidate;
        const delta = pixel(x, line + step) - pixel(x, line - step);
        if (delta >= 15) positive++;
        if (delta <= -15) negative++;
        if (Number.isFinite(delta)) total += delta;
      }
      if (Math.max(positive, negative) < 8) continue;
      const score = Math.abs(total) * (1 - Math.abs(candidate) * .18);
      if (score > best) { best = score; slope = candidate; }
    }
  }
  return slope;
}

// A rotation's extremes on each source row can only be at either end of the ink.
function projectionOutline(pixels, width, top, height) {
  const first = new Int32Array(height).fill(-1);
  const last = first.slice();
  for (const pixel of pixels) {
    const row = Math.floor(pixel / width) - top;
    if (first[row] < 0 || pixel < first[row]) first[row] = pixel;
    if (pixel > last[row]) last[row] = pixel;
  }
  const outline = [];
  for (let row = 0; row < height; row++) {
    if (first[row] < 0) continue;
    outline.push(first[row]);
    if (last[row] !== first[row]) outline.push(last[row]);
  }
  return outline;
}

function findUprightCorners(glyphs, paper, gray, width, height, rotation, localContrast) {
  const doubleRanks = [];
  const digitParts = new Set();
  // A printed 10 often consists of two disconnected glyphs.
  for (const one of glyphs) {
    if (one.w > one.h * .66) continue;
    for (const zero of glyphs) {
      if (one.w >= zero.w || one.red !== zero.red) continue;
      const gap = Math.max(one.x, zero.x) - Math.min(one.right, zero.right) - 1;
      if (gap < 0 || gap > one.h * .42 || zero.h < one.h * .78 || zero.h > one.h * 1.23) continue;
      if (Math.abs(one.y - zero.y) > one.h * .19 || Math.abs(one.bottom - zero.bottom) > one.h * .19) continue;
      const x = Math.min(one.x, zero.x), y = Math.min(one.y, zero.y);
      const right = Math.max(one.right, zero.right), bottom = Math.max(one.bottom, zero.bottom);
      const w = right - x + 1, h = bottom - y + 1;
      if (w < h * .48 || w > h * 1.6) continue;
      doubleRanks.push({
        id: `${one.id}+${zero.id}`, parts: [one, zero],
        x, y, right, bottom, w, h, red: one.red, double: true,
      });
      if (one.w < one.h * .29) {
        digitParts.add(one);
        digitParts.add(zero);
      }
    }
  }

  const ranks = [...doubleRanks, ...glyphs.filter(glyph => !digitParts.has(glyph) && glyph.w >= glyph.h * .25)];
  const corners = [];
  const frameX = (width - 1) / 2, frameY = (height - 1) / 2;
  const { cos, sin } = rotation;
  const lightAt = (x0, y0, x1, y1) => lightFraction(paper, width, height, rotation, x0, y0, x1, y1);
  const pixelAt = (x, y) => {
    const px = Math.round(x * cos - y * sin), py = Math.round(x * sin + y * cos);
    return px >= 0 && px < width && py >= 0 && py < height ? py * width + px : -1;
  };
  for (const rank of ranks) for (const suit of glyphs) {
    if (rank.id === suit.id || suit.w < suit.h * .43 || suit.w > suit.h * 1.5) continue;
    const gap = suit.y - rank.bottom - 1;
    if (gap < -rank.h * .1 || gap > rank.h * .83 || suit.h < rank.h * .39 || suit.h > rank.h * 1.13) continue;
    const dx = Math.abs((rank.x + rank.right - suit.x - suit.right) / 2);
    if (dx > rank.h * (rank.double ? .54 : .43)) continue;

    const left = Math.min(rank.x, suit.x), right = Math.max(rank.right, suit.right);
    const x = (left + right) / 2, y = (rank.y + suit.bottom) / 2;
    const centerDistance = Math.hypot((x * cos - y * sin - frameX) / width, (x * sin + y * cos - frameY) / height);
    const margin = Math.max(2, Math.round(rank.h * .21));
    const sides = [
      lightAt(left - margin, rank.y, left, suit.bottom + 1),
      lightAt(right + 1, rank.y, right + margin + 1, suit.bottom + 1),
      lightAt(left, rank.y - margin, right + 1, rank.y),
      lightAt(left, suit.bottom + 1, right + 1, suit.bottom + margin + 1),
    ];
    const light = sides.reduce((sum, fraction) => sum + fraction, 0) / sides.length;
    const partial = light < .68 || Math.min(sides[0], sides[1]) < .38;
    if (partial) {
      // The index can be intact while a finger covers one side or the paper below it.
      if (light < .44 || Math.max(sides[0], sides[1]) < .68) continue;
      if (Math.max(sides[2], sides[3]) < (localContrast ? .45 : .67)) continue;
      if (gap >= 2 && lightAt(left, rank.bottom + 1, right + 1, suit.y) < (localContrast ? .43 : .52)) continue;
    }

    const edgeOffset = Math.max(4, Math.round(rank.h * .85));
    const edgeWidths = Math.max(2, Math.round(rank.h * .3));
    let leftEdge = lightAt(left - edgeOffset - edgeWidths, rank.y, left - edgeOffset, suit.bottom + 1);
    let rightEdge = lightAt(right + edgeOffset + 1, rank.y, right + edgeOffset + edgeWidths + 1, suit.bottom + 1);
    let upperEdge = lightAt(left, rank.y - edgeOffset - edgeWidths, right + 1, rank.y - edgeOffset);
    // Use matching brightness steps to separate the card from a pale background
    // and distinguish a nearby finger from the actual side of the card.
    if (upperEdge > .5) {
      const topStep = paperStep(pixelAt, gray, paper, false, rank.y, -1, left, right, rank.h);
      if (topStep) {
        const leftStep = paperStep(pixelAt, gray, paper, true, left, -1, rank.y, suit.bottom, rank.h);
        const rightStep = paperStep(pixelAt, gray, paper, true, right, 1, rank.y, suit.bottom, rank.h);
        const supportsSide = step => step / topStep >= .55;
        if (supportsSide(leftStep) || supportsSide(rightStep)) {
          upperEdge = .12;
          leftEdge = supportsSide(leftStep) ? .12 : 1;
          rightEdge = supportsSide(rightStep) ? .12 : 1;
        }
      }
    }
    // Prefer the printed index near an outer edge, ahead of a similar shape in face artwork.
    const quality = light * .36 - centerDistance * .4 - dx / rank.h * .44 +
      (1 - Math.min(leftEdge, rightEdge)) * .19 + (1 - upperEdge) * .07 +
      (rank.double ? .04 : 0) - (rank.red !== suit.red ? .085 : 0);
    corners.push({ rank, suit, rotation, quality: quality - (partial ? .08 : 0), leftEdge, rightEdge, upperEdge, partial });
  }
  return corners;
}

function paperStep(pixelAt, gray, paper, vertical, origin, direction, start, end, size) {
  const width = Math.max(2, Math.round(size * .12));
  const reach = Math.max(width + 2, Math.round(size * 1.18));
  const sample = vertical ? pixelAt : (along, cross) => pixelAt(cross, along);
  let strongest = 0;
  for (let offset = width; offset <= reach; offset += Math.max(1, Math.round(width / 2))) {
    const edge = origin + direction * offset;
    let available = 0, lighter = 0, darker = 0, strength = 0;
    for (let cross = start; cross <= end; cross += 2) {
      const inside = sample(edge - direction * width, cross);
      const outside = sample(edge + direction * width, cross);
      if (inside < 0 || outside < 0) continue;
      available++;
      if (!paper[inside]) continue;
      const contrast = gray[inside] - gray[outside];
      if (Math.abs(contrast) < 15) continue;
      if (contrast > 0) lighter++;
      else darker++;
      strength += contrast;
    }
    if (available >= (vertical ? 6 : 4) && Math.max(lighter, darker) >= available * .78 && Math.abs(strength / available) > Math.abs(strongest)) {
      strongest = strength / available;
    }
  }
  return strongest;
}

function lightFraction(paper, width, height, { cos, sin }, x0, y0, x1, y1) {
  let light = 0, total = 0;
  const stride = (x1 - x0) * (y1 - y0) > 120 ? 2 : 1;
  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      const sourceX = Math.round(x * cos - y * sin);
      const sourceY = Math.round(x * sin + y * cos);
      if (sourceX < 0 || sourceX >= width || sourceY < 0 || sourceY >= height) continue;
      light += paper[sourceY * width + sourceX];
      total++;
    }
  }
  return total ? light / total : 0;
}

function findGlyphs(ink, red, width, height) {
  const queue = new Int32Array(ink.length);
  const maxSide = Math.min(width, height) * .33;
  const result = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start]) continue;
    let left = width, top = height, right = -1, bottom = -1, redCount = 0;
    let tail = 1;
    queue[0] = start;
    ink[start] = 0;
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      const x = i % width, y = (i / width) | 0;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      redCount += red[i];
      for (let dy = -1; dy <= 1; dy++) {
        if (y + dy < 0 || y + dy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width) continue;
          const next = i + dy * width + dx;
          if (!ink[next]) continue;
          ink[next] = 0;
          queue[tail++] = next;
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    const long = Math.max(w, h), short = Math.min(w, h);
    if (long < 6 || long > maxSide || (short === 1 && long < 9) || tail < h * w * .12) continue;
    if (left === 0 || right === width - 1 || top === 0 || bottom === height - 1) continue;
    result.push({ id: start, x: left, y: top, right, bottom, w, h, red: redCount > tail * .35, pixels: queue.slice(0, tail) });
  }
  // Busy backgrounds can contain hundreds of small components. Keep the clearest sizes first.
  const selected = result.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h)).slice(0, 80);
  for (const glyph of selected) glyph.outline = projectionOutline(glyph.pixels, width, glyph.y, glyph.h);
  return selected;
}
