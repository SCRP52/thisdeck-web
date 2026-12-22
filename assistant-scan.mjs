import { aceFourShape, alignedCornerMotion, cardCornerPose, createCardCapture, createCardMemory, createIndexTracker, scanRecoveryState } from './assistant-scan-logic.mjs?v=68';
import { cardRotation, cardTopShear, findCardCorners, projectGlyph } from './assistant-corners.mjs?v=69';
import { cardIndexShapes } from './assistant-card-shapes.mjs?v=40';
import { choosePacketFace } from './assistant-packet.mjs?v=42';
import { createScanArchive, createScanLog } from './assistant-diagnostics.mjs?v=73';
import { cameraContentRegion, cameraDetailRegion, cameraScanSize, createCameraRegionTracker, enableContinuousFocus,
  isFullHd, previewFrameBounds, previewRegionBounds, requireFullHd, watchVideoFrames } from './assistant-camera.mjs?v=63';
import { brightenCardShadows, cardFrameLuminance, localCardBackground, sharpenCardFrame, sourceSuitContrast } from './assistant-detail.mjs?v=57';
import { createPerformanceView } from './assistant-perform.mjs?v=72';
import { library } from './stack-library.mjs';
import { stackModel } from './drills.mjs?v=33';

const $ = id => document.getElementById(id);
const capture = $('assistant-frame');
const preview = $('assistant-preview');
const guide = $('assistant-scan-guide');
const readGuide = $('assistant-read-guide');
const cardResult = $('assistant-card-result');
const lastRead = $('assistant-last-read');
const pendingRead = $('assistant-pending-read');
const rankResult = $('assistant-rank-result');
const suitResult = $('assistant-suit-result');
const performanceView = $('perform-live') && createPerformanceView($('perform-live'), $('perform-surface'),
  $('perform-output'), $('perform-indicator'), () => stopTracks('hold-exit'));
const scanArchive = createScanArchive();
const ocrCrop = document.createElement('canvas');
const cameraProbe = document.createElement('canvas');
const cameraDetail = document.createElement('canvas');
const motionFrame = document.createElement('canvas');
ocrCrop.width = 32;
ocrCrop.height = 40;

const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const suitSymbols = { S: '♠', H: '♥', D: '♦', C: '♣' };
const suits = Object.keys(suitSymbols);
const suitCanvases = makeSuitTemplates();
const rankCanvases = makeRankTemplates();
const stretchedRanks = Object.fromEntries(ranks.map(rank => [
  rank, rankCanvases[rank].map(({ mask }) => ({ mask: stretchRankWidth(mask) })),
]));
let stream;
let wakeLock;
let frameTimer;
let pendingPermissionTimer;
let runNumber = 0;
let scanLog;
let phaseKey;
let lastFrameAt;
let unreadableSince;
let firstFrameSeen;
let videoSize;
let nextContentCheck;
let cameraRegionTracker;
let previewBounds;
let readRegion;
let ownedFullscreen;
let originalThemeColor;
const cardCapture = createCardCapture();
const observedCornerKey = Symbol('observed corner');
const cardMemory = createCardMemory();
const scanIntervalMs = 55;
const recoveryPasses = ['lighting', 'sharpness', 'lighting+sharpness'];
const recoverVisibleCorner = ['lighting', 'lighting+sharpness', 'sharpness'];
let cameraFrames;
let scanning = false;
let scanRoute;
let performing = false;
let keepScreenAwake = true;
const previousScanPixels = new Map();

function isEnglish() { try { return localStorage.getItem('stack-converter-language') === 'en'; } catch { return false; } }
function text(vi, en) { return isEnglish() ? en : vi; }

function makeSuitTemplates() {
  const result = {};
  for (const suit of suits) {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.beginPath();
    if (suit === 'H') {
      ctx.moveTo(16, 37); ctx.bezierCurveTo(12, 32, 2, 24, 2, 14); ctx.bezierCurveTo(2, 5, 12, 2, 16, 12);
      ctx.bezierCurveTo(20, 2, 30, 5, 30, 14); ctx.bezierCurveTo(30, 24, 20, 32, 16, 37);
    } else if (suit === 'D') {
      ctx.moveTo(16, 2); ctx.lineTo(30, 20); ctx.lineTo(16, 38); ctx.lineTo(2, 20); ctx.closePath();
    } else if (suit === 'C') {
      ctx.arc(16, 10, 8, 0, Math.PI * 2); ctx.moveTo(17, 26); ctx.arc(9, 19, 8, 0, Math.PI * 2); ctx.moveTo(31, 19); ctx.arc(23, 19, 8, 0, Math.PI * 2);
      ctx.moveTo(18, 24); ctx.lineTo(21, 37); ctx.lineTo(11, 37); ctx.lineTo(14, 24); ctx.closePath();
    } else {
      ctx.moveTo(16, 2); ctx.bezierCurveTo(11, 10, 2, 16, 2, 24); ctx.bezierCurveTo(2, 32, 12, 32, 16, 24);
      ctx.bezierCurveTo(20, 32, 30, 32, 30, 24); ctx.bezierCurveTo(30, 16, 21, 10, 16, 2); ctx.closePath();
      ctx.moveTo(14, 25); ctx.lineTo(11, 39); ctx.lineTo(21, 39); ctx.lineTo(18, 25); ctx.closePath();
    }
    ctx.fill();
    const masks = [maskOf(canvas.getContext('2d').getImageData(0, 0, 32, 40)), decodeShape(suit)];
    for (const font of ['Georgia', 'Times New Roman', 'Arial', 'Verdana', 'Tahoma']) {
      const glyph = document.createElement('canvas');
      glyph.width = 32; glyph.height = 40;
      const glyphCtx = glyph.getContext('2d');
      glyphCtx.fillStyle = '#000';
      glyphCtx.font = `36px "${font}"`;
      glyphCtx.textAlign = 'center';
      glyphCtx.textBaseline = 'middle';
      glyphCtx.fillText(suitSymbols[suit], 16, 20);
      masks.push(maskOf(glyphCtx.getImageData(0, 0, 32, 40)));
    }
    result[suit] = masks;
  }
  return result;
}

function makeRankTemplates() {
  const result = {};
  for (const rank of ranks) {
    result[rank] = [decodeShape(rank)];
    for (const font of ['Georgia', 'Times New Roman', 'Arial', 'Tahoma']) {
      for (const weight of [400, 700]) {
        const canvas = document.createElement('canvas');
        canvas.width = 144; canvas.height = 112;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#000';
        ctx.font = `${weight} 80px "${font}"`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(rank, 72, 56);
        result[rank].push(maskOf(ctx.getImageData(0, 0, 144, 112)));
      }
    }
  }
  return result;
}

function decodeShape(label) {
  const bytes = atob(cardIndexShapes[label]);
  const mask = new Uint8Array(32 * 40);
  for (let i = 0; i < mask.length; i++) mask[i] = (bytes.charCodeAt(i >> 3) >> (i & 7)) & 1;
  return { mask };
}

function maskOf(imageData) {
  const { data, width, height } = imageData;
  const mask = new Uint8Array(width * height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    const hit = data[i + 3] > 20 && data[i] < 170;
    if (hit) { mask[y * width + x] = 1; left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y); }
  }
  if (right < left || bottom < top) return { mask: new Uint8Array(32 * 40) };
  const w = right - left + 1, h = bottom - top + 1;
  const scale = Math.min(26 / w, 34 / h);
  const outW = Math.max(1, Math.round(w * scale)), outH = Math.max(1, Math.round(h * scale));
  const normalized = new Uint8Array(32 * 40);
  const ox = Math.floor((32 - outW) / 2), oy = Math.floor((40 - outH) / 2);
  for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
    const sx = left + Math.min(w - 1, Math.floor(x / scale));
    const sy = top + Math.min(h - 1, Math.floor(y / scale));
    normalized[(oy + y) * 32 + ox + x] = mask[sy * width + sx];
  }
  return { mask: normalized };
}

function maskRows(mask) {
  const rows = new Uint32Array(40);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 32; x++) rows[y] |= mask[y * 32 + x] << x;
  return rows;
}

function countBits(value) {
  value -= (value >>> 1) & 0x55555555;
  value = (value & 0x33333333) + ((value >>> 2) & 0x33333333);
  return Math.imul((value + (value >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function compareMasks(a, b) {
  let best = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    let intersection = 0, union = 0;
    for (let y = 2; y < 38; y++) {
      const ai = a[y] & 0x3ffffffc;
      const shifted = dx < 0 ? b[y + dy] << -dx : b[y + dy] >>> dx;
      const bi = shifted & 0x3ffffffc;
      intersection += countBits(ai & bi);
      union += countBits(ai | bi);
    }
    if (union) best = Math.max(best, intersection / union);
  }
  return best;
}

function glyphMask(frameWidth, glyph, { cos, sin, shear = 0 }, mirrored, widthFactor = 1, sampleOffset = 0) {
  const pixels = new Set();
  for (const part of glyph.parts ?? [glyph]) for (const pixel of part.pixels) pixels.add(pixel);
  const mask = new Uint8Array(32 * 40);
  const scale = Math.min(26 / (glyph.w * widthFactor), 34 / glyph.h);
  const scaleX = scale * widthFactor;
  const width = Math.round(glyph.w * scaleX), height = Math.round(glyph.h * scale);
  const left = Math.floor((32 - width) / 2), top = Math.floor((40 - height) / 2);
  for (let y = 0; y < height; y++) {
    const viewY = glyph.y + Math.min(glyph.h - 1, Math.floor((y + sampleOffset) / scale));
    for (let x = 0; x < width; x++) {
      const offset = Math.min(glyph.w - 1, Math.floor((x + sampleOffset) / scaleX));
      const viewX = mirrored ? glyph.right - offset : glyph.x + offset;
      const alignedY = viewY + shear * viewX;
      const sourceX = Math.round(viewX * cos - alignedY * sin);
      const sourceY = Math.round(viewX * sin + alignedY * cos);
      if (sourceX >= 0 && sourceX < frameWidth && pixels.has(sourceY * frameWidth + sourceX)) {
        mask[(top + y) * 32 + left + x] = 1;
      }
    }
  }
  return mask;
}

function matchShapes(sample, templates, labels) {
  const rows = maskRows(sample);
  return labels.map(label => ({
    label,
    score: Math.max(...templates[label].map(template => compareMasks(rows, template.rows ??= maskRows(template.mask)))),
  })).sort((a, b) => b.score - a.score);
}

function stretchRankWidth(mask) {
  let left = 32, right = -1;
  for (let i = 0; i < mask.length; i++) if (mask[i]) {
    left = Math.min(left, i % 32);
    right = Math.max(right, i % 32);
  }
  if (right < left) return mask;
  const normalized = new Uint8Array(mask.length);
  const width = right - left + 1;
  for (let y = 0; y < 40; y++) for (let x = 0; x < 24; x++) {
    normalized[y * 32 + x + 4] = mask[y * 32 + left + Math.floor(x * width / 24)];
  }
  return normalized;
}

function readRankText(mask) {
  if (typeof window.OCRAD !== 'function') return null;
  const context = ocrCrop.getContext('2d');
  const image = context.createImageData(32, 40);
  for (let i = 0; i < mask.length; i++) {
    const value = mask[i] ? 0 : 255;
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = value;
    image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  try {
    return window.OCRAD(ocrCrop, { scale: 4, filters: ['upper_num_only'] }).trim().toUpperCase();
  } catch {
    return null;
  }
}

function readRank(mask, glyph, widthFactor = 1) {
  const narrow = glyph.w * widthFactor < glyph.h * .5;
  const matches = narrow
    ? matchShapes(stretchRankWidth(mask), stretchedRanks, ranks)
    : matchShapes(mask, rankCanvases, ranks);
  const [best, next] = matches;
  if (glyph.double && best.label !== '10') return null;
  if (best.label === 'A' || best.label === '4') {
    const shape = aceFourShape(mask);
    if (shape && shape !== best.label) return null;
  }
  const gap = best.score - next.score;
  const strongShape = glyph.double
    ? best.score >= .53 && gap >= .105
    : best.score >= .60 && gap >= .07;
  const matchesText = best.score >= .49 && gap >= .02 && !strongShape && readRankText(mask) === best.label;
  if (!strongShape && !matchesText) return null;
  // A pip from the main artwork can sit directly over another pip in the same suit.
  // Compare the first shape against both alphabets before treating it as a rank.
  const [pip] = matchShapes(mask, suitCanvases, suits);
  return pip.score > Math.max(.66, best.score + .055) ? null : { ...best, gap };
}

function readSuit(mask, rank, suit, supported, neutralInk = false) {
  // Rank and suit shapes can remain clear even when white balance changes the perceived ink color.
  const matches = matchShapes(mask, suitCanvases, suits);
  const redSuit = label => label === 'D' || label === 'H';
  const [best, next] = neutralInk ? matches.filter(match => !redSuit(match.label)) : matches;
  const sameInk = rank.red === suit.red;
  const gap = best.score - next.score;
  if (neutralInk && (best.score < .82 || gap < .027)) return null;
  const clubDiamond = (best.label === 'C' && next.label === 'D') || (best.label === 'D' && next.label === 'C');
  if (sameInk && redSuit(best.label) !== suit.red) return null;
  const minGap = clubDiamond ? .047 : sameInk && redSuit(next.label) !== suit.red ? .019 : .028;
  if (best.score >= .59 && gap >= minGap) return { ...best, gap };
  if (supported && sameInk && redSuit(next.label) === suit.red && best.score >= .80 && gap >= .020) {
    return { ...best, gap, needsRankEvidence: true };
  }
  return null;
}

function readSeparatedTen(width, rank, rotation, mirrored) {
  if (!rank.double) return null;
  const [one, zero] = rank.parts.map(part => projectGlyph(part, width, rotation));
  if (one.h < 12 || one.w > one.h * .28 || one.w > zero.w * .64 ||
      zero.w < zero.h * .30 || zero.w > zero.h * .77 || (one.x > zero.x) !== mirrored) return null;

  const mask = glyphMask(width, zero, rotation, mirrored);
  const center = 20 * 32 + 16;
  if (mask[center]) return null;
  // The zero has a closed counter in the middle, unlike a second stroke or pip.
  const queue = [center];
  mask[center] = 1;
  for (let head = 0; head < queue.length; head++) {
    const point = queue[head], x = point % 32, y = Math.floor(point / 32);
    if (x === 0 || x === 31 || y === 0 || y === 39) return null;
    for (const next of [point - 1, point + 1, point - 32, point + 32]) {
      if (mask[next]) continue;
      mask[next] = 1;
      queue.push(next);
    }
  }
  return queue.length >= 65 ? { label: '10', score: .70, gap: .13, separated: true } : null;
}

function readCornerView(width, { rank, suit, rotation, leftEdge, rightEdge, upperEdge, partial },
  supported, clearContrast, widthFactor = 1, allowMirrorRecovery = false, neutralInk = false, observed) {
  const sideEdge = Math.min(leftEdge, rightEdge);
  if (Math.min(sideEdge, upperEdge) > .5) return null;
  const bestSuit = readSuit(glyphMask(width, suit, rotation, false, widthFactor), rank, suit, supported, neutralInk);
  if (observed) observed.suit = bestSuit?.label ?? null;
  if (!bestSuit && !observed) return null;

  // Near a distinct left or right card edge, we know which way the index was printed.
  let bestRank, mirrored, recoveredMirror = false;
  const edgeDifference = leftEdge - rightEdge;
  const checkDigits = bestSuit && !partial && sideEdge <= .20 && upperEdge <= .55 && bestSuit.score >= .79 && bestSuit.gap >= .06;
  const rankAt = mirror => {
    const reading = readRank(glyphMask(width, rank, rotation, mirror, widthFactor), rank, widthFactor);
    if (!checkDigits || (reading && reading.score >= .70)) return reading;
    return readSeparatedTen(width, rank, rotation, mirror) ?? reading;
  };
  const transformed = widthFactor !== 1 || Boolean(rotation.shear);
  if (!transformed && !partial && Math.abs(edgeDifference) >= .28) {
    mirrored = edgeDifference > 0;
    bestRank = rankAt(mirrored);
    if (!bestRank && allowMirrorRecovery && bestSuit.score >= .81 && bestSuit.gap >= .05) {
      const opposite = rankAt(!mirrored);
      const corroborated = bestSuit.gap >= .06 || (opposite?.score >= .70 && opposite.gap >= .15);
      if (opposite?.score >= .64 && opposite.gap >= .105 && corroborated) {
        bestRank = opposite;
        mirrored = !mirrored;
        recoveredMirror = true;
      }
    }
  } else {
    const normal = rankAt(false);
    const flipped = rankAt(true);
    if (normal && flipped && normal.label !== flipped.label && Math.abs(normal.score - flipped.score) < .1) return null;
    bestRank = normal && (!flipped || normal.score >= flipped.score) ? normal : flipped;
    const even = normal && flipped && normal.label === flipped.label && Math.abs(normal.score - flipped.score) < .05;
    mirrored = even ? null : bestRank === flipped;
  }
  if (observed) observed.rank = bestRank?.label ?? null;
  if (!bestRank || !bestSuit) return null;
  if (neutralInk && (bestRank.score < .56 || bestRank.gap < .025)) return null;
  if (transformed && (bestRank.score < .70 || bestRank.gap < .11 || bestSuit.score < .76 || bestSuit.gap < .05)) return null;
  const rankEvidence = supported && bestRank.score >= .60 && bestRank.gap >= .12;
  if (bestSuit.needsRankEvidence && !rankEvidence) return null;
  if (partial && (bestRank.score < (clearContrast ? .67 : .74) || bestSuit.score < .74)) return null;
  if (!recoveredMirror && (sideEdge > .4 || (upperEdge > .6 && sideEdge > .15)) &&
    (bestRank.score < .78 || bestSuit.score < .78)) return null;
  return { rank: bestRank.label, suit: bestSuit.label, score: (bestRank.score + bestSuit.score) / 2,
    suitScore: bestSuit.score, mirrored, recoveredMirror, separatedDigits: bestRank.separated,
    supported: rankEvidence && bestSuit.score >= .80 };
}

function uprightCorner(width, corner, minCorrection = .12) {
  const { rank, suit, rotation } = corner;
  const dx = (rank.x + rank.right - suit.x - suit.right) / 2;
  const dy = (suit.y + suit.bottom - rank.y - rank.bottom) / 2;
  const correction = Math.atan2(dx, dy);
  if (Math.abs(correction) < minCorrection || Math.abs(correction) > .51) return corner;

  const straightened = cardRotation(rotation.angle + correction);
  return {
    ...corner, rotation: straightened,
    rank: projectGlyph(rank, width, straightened),
    suit: projectGlyph(suit, width, straightened),
  };
}

function inspectCornerSymbols(width, corner) {
  if (!corner) return null;
  const symbols = { rank: null, suit: null };
  // Inspect both marks in one plausible corner even when the full-card reader stopped at the suit.
  const upright = uprightCorner(width, corner, .05);
  readCornerView(width, upright, false, false, 1, false, false, symbols);
  return symbols;
}

function chooseCornerReading(primary, alternate) {
  if (!primary || !alternate) return primary ?? alternate;
  const same = primary.rank === alternate.rank && primary.suit === alternate.suit;
  if (!same && Math.abs(primary.score - alternate.score) < .075) return null;
  return primary.score >= alternate.score ? primary : alternate;
}

function readCorner(width, corner, supported, clearContrast, allowMirrorRecovery = false, neutralInk = false) {
  const primary = readCornerView(width, corner, supported, clearContrast, 1, allowMirrorRecovery, neutralInk);
  if (primary?.score > .85) return primary;
  const upright = uprightCorner(width, corner, allowMirrorRecovery || neutralInk ? .05 : .12);
  if (upright === corner) return primary;
  return chooseCornerReading(primary, readCornerView(width, upright, supported, clearContrast, 1, allowMirrorRecovery, neutralInk));
}

function readTiltedCorner(width, height, gray, corner) {
  const upright = uprightCorner(width, corner, .05);
  const shear = cardTopShear(gray, width, height, upright);
  const rotation = { ...upright.rotation, shear };
  const corrected = shear ? { ...upright, rotation, rank: projectGlyph(corner.rank, width, rotation),
    suit: projectGlyph(corner.suit, width, rotation) } : upright;
  const rawSuit = readSuit(glyphMask(width, upright.suit, upright.rotation, false), upright.rank, upright.suit, false);
  const readings = [];
  for (const factor of shear ? [1, 1.25, .8] : [1.25, .8]) {
    const card = readCornerView(width, corrected, false, true, factor);
    if (!card || (rawSuit && rawSuit.label !== card.suit && rawSuit.score >= .70 && rawSuit.gap >= .045)) continue;
    readings.push(card);
  }
  readings.sort((a, b) => b.score - a.score);
  const [best] = readings;
  if (best && readings.some(card => best.score - card.score < .075 &&
    (card.rank !== best.rank || card.suit !== best.suit))) return null;
  return best;
}

function hasNeutralInk(glyph, source, warm = false) {
  if (glyph.red || !source) return false;
  let samples = 0, neutral = 0;
  const greenTolerance = warm ? 11 : 9;
  const blueTolerance = warm ? 24 : 13;
  for (const part of glyph.parts ?? [glyph]) for (const pixel of part.pixels) {
    const i = pixel * 4;
    const r = source[i], g = source[i + 1], b = source[i + 2];
    samples++;
    if (Math.max(r, g, b) <= 142 && r <= g + greenTolerance && r <= b + blueTolerance && g <= b + 18) neutral++;
  }
  return samples >= 16 && neutral >= samples * .82;
}

function readShadowedBlackIndex(width, corner, verifyAceFour = false) {
  const upright = uprightCorner(width, corner, .05);
  const rotations = [0, -.075, .075].map(correction => cardRotation(upright.rotation.angle + correction));
  // Check the edge and center of each sample to keep fine ink strokes through resampling.
  const sampleOffsets = [0, .5];
  const suitReads = [];
  for (const rotation of rotations) {
    const suit = projectGlyph(corner.suit, width, rotation);
    for (const offset of sampleOffsets) {
      const [first, second] = matchShapes(glyphMask(width, suit, rotation, false, 1, offset), suitCanvases, ['S', 'C']);
      suitReads.push({ ...first, rotation, gap: first.score - second.score });
    }
  }
  const agreeingSuits = suitReads.filter(read => read.score >= .74 && read.gap >= .022);
  const [firstSuit] = agreeingSuits;
  if (new Set(agreeingSuits.map(read => read.rotation)).size < 2 ||
    suitReads.some(read => read.label !== firstSuit.label && read.gap >= .023)) return null;
  const strongSuit = agreeingSuits.some(read => read.score >= .75 && read.gap >= .04);
  const consistentSuit = suitReads.every(read => read.label === firstSuit.label && read.score >= .73) &&
    suitReads.reduce((sum, read) => sum + read.gap, 0) >= .14;
  if (!strongSuit && !consistentSuit) return null;
  const rankReads = [];
  for (const rotation of rotations) {
    const rank = projectGlyph(corner.rank, width, rotation);
    for (const mirrored of [false, true]) {
      for (const offset of sampleOffsets) {
        const mask = glyphMask(width, rank, rotation, mirrored, 1, offset);
        const reading = readRank(mask, rank);
        if (verifyAceFour && (!reading || !['A', '4'].includes(reading.label) ||
          aceFourShape(mask) !== reading.label || readRankText(mask) !== reading.label)) continue;
        if (reading && reading.score >= .50 && (reading.score >= .60 || reading.gap >= .085)) {
          rankReads.push({ ...reading, mirrored, rotation });
        }
      }
    }
  }
  rankReads.sort((a, b) => b.score - a.score);
  const [rank] = rankReads;
  if (!rank || rankReads.some(read => read.label !== rank.label && rank.score - read.score < .13)) return null;
  if (!strongSuit || verifyAceFour) {
    const matchingRanks = rankReads.filter(read => read.label === rank.label && read.mirrored === rank.mirrored);
    if (new Set(matchingRanks.map(read => read.rotation)).size < 2) return null;
  }
  const suit = Math.max(...agreeingSuits.map(read => read.score));
  return { rank: rank.label, suit: firstSuit.label, score: (rank.score + suit) / 2,
    suitScore: suit, mirrored: rank.mirrored, shadowRecovery: true, verifiedAceFour: verifyAceFour || undefined };
}

function readRedIndexWithWeakEdges(width, corner) {
  const upright = uprightCorner(width, corner, .05);
  const readings = [];
  for (const offset of [0, -.065, .065]) {
    const rotation = cardRotation(upright.rotation.angle + offset);
    const suitGlyph = projectGlyph(corner.suit, width, rotation);
    const rankGlyph = projectGlyph(corner.rank, width, rotation);
    const suit = readSuit(glyphMask(width, suitGlyph, rotation, false), rankGlyph, suitGlyph, false);
    if (!suit || suit.score < .83 || suit.gap < .10) continue;
    for (const mirrored of [false, true]) {
      const mask = glyphMask(width, rankGlyph, rotation, mirrored);
      const rank = readRank(mask, rankGlyph);
      if (rank && rank.score >= .56 && rank.gap >= .04 && readRankText(mask) === rank.label) {
        readings.push({ rank: rank.label, suit: suit.label, mirrored, score: (rank.score + suit.score) / 2,
          suitScore: suit.score, rotation });
      }
    }
  }
  const first = readings[0];
  if (new Set(readings.map(read => read.rotation)).size < 2 ||
    readings.some(read => read.rank !== first.rank || read.suit !== first.suit || read.mirrored !== first.mirrored)) return null;
  const { rank, suit, mirrored, score, suitScore } = readings.reduce((best, next) => next.score > best.score ? next : best);
  return { rank, suit, mirrored, score, suitScore, recoveredRedIndex: true };
}

function rankInkContrast(corner, { gray, width, height }) {
  return sourceSuitContrast(gray, width, height, { suit: corner.rank, rotation: corner.rotation });
}

function cornerReading(corner, card, contrast, recoveryPenalty = 0) {
  const reading = {
    card,
    corner: { ...corner, mirrored: card.mirrored },
    score: corner.quality + card.score * .45 - recoveryPenalty,
    contrast,
  };
  if (recoveryPenalty) reading.corrected = true;
  return reading;
}

function readPrimaryCorners(corners, frame, mode) {
  const { gray, width, height } = frame;
  const reads = [];
  for (const corner of corners) {
    const contrast = mode ? sourceSuitContrast(gray, width, height, corner) : null;
    if (contrast !== null && contrast < (mode === 'sharpness' ? .45 : .32)) continue;
    const rankContrast = mode === 'contrast' || contrast >= .65 ? rankInkContrast(corner, frame) : 0;
    if (mode === 'contrast' && rankContrast < .32) continue;
    // On a well-defined card corner, contrast and a clear rank can corroborate closely scored suits.
    const side = Math.min(corner.leftEdge, corner.rightEdge);
    const supported = contrast >= .65 && !corner.partial && side <= .12 &&
      corner.upperEdge <= .55 && rankContrast >= .60;
    const clearContrast = mode === 'contrast' && contrast >= .60 && rankContrast >= .60 &&
      side <= .20 && corner.upperEdge <= .55;
    const card = readCorner(width, corner, supported, clearContrast);
    if (!card || (mode && Math.min(card.score, card.suitScore) < (card.supported ? .70 : .72))) continue;
    reads.push(cornerReading(corner, card, contrast));
  }
  return reads;
}

function recoverCornerGeometry(corners, frame) {
  const { gray, width, height, source } = frame;
  const reads = [];
  for (const [index, corner] of corners.slice(0, 3).entries()) {
    const side = Math.min(corner.leftEdge, corner.rightEdge);
    if (Math.min(side, corner.upperEdge) > .4 ||
      corner.rank.h < 14 || corner.rank.red !== corner.suit.red) continue;
    const contrast = sourceSuitContrast(gray, width, height, corner);
    if (Math.min(contrast, rankInkContrast(corner, frame)) < .56) continue;
    // A finger or artwork can look like a side edge on a reflected camera feed.
    const mirror = side > .15 && side <= .4 && corner.upperEdge > .6
      ? readCorner(width, corner, false, false, true) : null;
    const neutral = !mirror && !corner.partial && side <= .20 &&
      hasNeutralInk(corner.rank, source) && hasNeutralInk(corner.suit, source)
      ? readCorner(width, corner, false, false, false, true) : null;
    // The card plane can compress one dimension even when its index is in focus.
    const card = mirror ?? neutral ?? (index < 2 && Math.min(side, corner.upperEdge) <= .28
      ? readTiltedCorner(width, height, gray, corner) : null);
    if (card) reads.push(cornerReading(corner, card, contrast, .04));
  }
  return reads;
}

function recoverBlackCorners(corners, frame) {
  const { gray, width, height, source } = frame;
  const reads = [], verifiedReads = [];
  for (const [index, corner] of corners.slice(0, 6).entries()) {
    const side = Math.min(corner.leftEdge, corner.rightEdge);
    if (corner.partial || corner.rank.double || corner.rank.h < 17 || side > .76 ||
      corner.rank.red || corner.suit.red) continue;
    const contrast = sourceSuitContrast(gray, width, height, corner);
    const rankContrast = rankInkContrast(corner, frame);
    const usual = index < 3 && side <= .51 && Math.min(contrast, rankContrast) >= .79 &&
      hasNeutralInk(corner.rank, source) && hasNeutralInk(corner.suit, source);
    if (!usual && (typeof window.OCRAD !== 'function' || contrast < .78 || rankContrast < .63 ||
      !hasNeutralInk(corner.rank, source, true) || !hasNeutralInk(corner.suit, source, true))) continue;
    const card = readShadowedBlackIndex(width, corner, !usual);
    if (card) (usual ? reads : verifiedReads).push(cornerReading(corner, card, contrast, .08));
  }
  return reads.length ? reads : verifiedReads;
}

function recoverRedCorners(corners, frame) {
  const { gray, width, height } = frame;
  const reads = [];
  // When the background erases the paper edge, require agreement across alignments and OCR.
  for (const corner of corners.slice(0, 6)) {
    if (corner.partial || corner.rank.double || corner.rank.h < 18 || !corner.rank.red || !corner.suit.red ||
      corner.upperEdge <= .6 || Math.min(corner.leftEdge, corner.rightEdge) <= .30) continue;
    const contrast = sourceSuitContrast(gray, width, height, corner);
    if (rankInkContrast(corner, frame) < .50 || contrast < .60) continue;
    const card = readRedIndexWithWeakEdges(width, corner);
    if (card) reads.push(cornerReading(corner, card, contrast, .08));
  }
  return reads;
}

function readPacketCorners(corners, gray, width, height, mode, source) {
  const frame = { gray, width, height, source };
  let reads = readPrimaryCorners(corners, frame, mode);
  if (!reads.length) reads = recoverCornerGeometry(corners, frame);
  if (!reads.length && mode && mode !== 'sharpness') reads = recoverBlackCorners(corners, frame);
  if (!reads.length && typeof window.OCRAD === 'function' &&
    (mode === 'contrast' || mode === 'lighting' || mode === 'lighting+sharpness')) {
    reads = recoverRedCorners(corners, frame);
  }
  return { ...choosePacketFace(reads, { gray, width, height }), candidates: reads.length, corners: corners.length,
    diagnosticCorner: corners[0] };
}

function readAdjustedCorners(pixels, gray, mode, filterCorners = corners => corners) {
  if (mode === 'contrast' || mode === 'contrast-strong') {
    const { width, height } = pixels;
    const localBackground = localCardBackground(gray, width, height);
    // Reject weaker pixels that can join the two printed symbols under shadow.
    const localInkRatio = mode === 'contrast-strong' ? .38 : undefined;
    const { corners, paper } = findCardCorners(pixels, { localBackground, sourceGray: gray, localInkRatio });
    return { ...readPacketCorners(filterCorners(corners), gray, width, height, 'contrast', pixels.data), paper, mode };
  }
  const shadow = mode !== 'sharpness';
  let adjusted = shadow ? brightenCardShadows(pixels, gray) : sharpenCardFrame(pixels, gray);
  if (!adjusted) return null;
  if (mode === 'lighting+sharpness') adjusted = sharpenCardFrame(adjusted, cardFrameLuminance(adjusted));
  const { corners, paper } = findCardCorners(adjusted, { shadow, sourceGray: gray });
  return { ...readPacketCorners(filterCorners(corners), gray, pixels.width, pixels.height, mode, pixels.data), paper, mode };
}

function cameraCornerDetail(video, active, frame, region, candidate, recovery) {
  const expected = candidate ? cardCornerPose(candidate) :
    { x: region.width / 2, y: region.height / 2, span: Math.min(region.width, region.height) * .11 };
  expected.x += region.x;
  expected.y += region.y;
  if (expected.span < 7) return null;
  const crop = cameraDetailRegion(active, frame.width, frame.height, expected);
  if (!crop) return null;
  const { x, y, width, height, sx, sy } = crop;
  const ctx = cameraDetail.getContext('2d', { willReadFrequently: true });
  if (cameraDetail.width !== width) cameraDetail.width = width;
  if (cameraDetail.height !== height) cameraDetail.height = height;
  ctx.drawImage(video, x, y, width, height, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  const normal = findCardCorners(pixels);
  const toScan = (u, v) => ({ x: (x + u - active.x) / sx, y: (y + v - active.y) / sy });
  const nearby = corners => candidate ? corners.filter(corner => {
    const pose = cardCornerPose(corner);
    const center = toScan(pose.x, pose.y);
    const ratio = pose.span / (expected.span * Math.sqrt(sx * sy));
    return Math.hypot(center.x - expected.x, center.y - expected.y) <= Math.max(6, expected.span * .52) &&
      ratio >= .65 && ratio <= 1.48 && pose.downX * expected.downX + pose.downY * expected.downY >= .83;
  }) : corners;
  let read = readPacketCorners(nearby(normal.corners), normal.gray, width, height, undefined, pixels.data);
  if (!read.best && !read.ambiguous) {
    read = readAdjustedCorners(pixels, normal.gray, recovery, nearby) ?? read;
  }
  return read.best || read.ambiguous ? { read, toScan, sx, sy } : null;
}

function detailCandidate(corners, width, height, gray) {
  return corners.find(corner => corner.rank.h <= 42 && corner.suit.h <= 28 &&
    Math.min(corner.leftEdge, corner.rightEdge, corner.upperEdge) <= .40 &&
    sourceSuitContrast(gray, width, height, corner) >= .43);
}

export function scanCardFrame(frame, history, region = { x: 0, y: 0, width: frame.width, height: frame.height }, native) {
  const { x, y, width, height } = region;
  const context = frame.getContext('2d', { willReadFrequently: true });
  const pixels = context.getImageData(x, y, width, height);
  const previous = history.get(width);
  let recoveryOrder = previous?.recoveryOrder ?? recoveryPasses;
  let gray, paper, read, detail, attempted, originalDetail;
  if (previous?.mode) {
    // Keep the last working adjustment through one dropped frame.
    gray = cardFrameLuminance(pixels);
    attempted = previous.mode;
    detail = readAdjustedCorners(pixels, gray, attempted);
    const card = detail?.best?.card;
    if (card && previous.card && card.rank === previous.card.rank && card.suit === previous.card.suit) {
      read = detail;
      paper = true;
    }
  }
  if (!read) {
    const normal = findCardCorners(pixels);
    ({ gray, paper } = normal);
    read = readPacketCorners(normal.corners, gray, width, height, undefined, pixels.data);
    if (!read.best && !read.ambiguous) {
      if (!attempted) {
        // Alternate the recovery passes so each frame gets at most one extra search.
        const passes = normal.dimPaper ? ['contrast', ...recoveryOrder, 'contrast-strong'] :
          [...recoveryOrder, 'contrast', 'contrast-strong'];
        const next = passes.indexOf(previous?.attempted) + 1;
        attempted = passes[next % passes.length];
        if (native) {
          const candidate = attempted === 'lighting+sharpness' ? null : detailCandidate(normal.corners, width, height, gray);
          originalDetail = cameraCornerDetail(native.video, native.region, frame, region, candidate, attempted);
        }
        if (!originalDetail) detail = readAdjustedCorners(pixels, gray, attempted);
      }
      paper ||= Boolean(detail?.paper);
      if (detail && (detail.best || detail.ambiguous || detail.corners > read.corners)) read = detail;
      if (originalDetail) read = originalDetail.read;
    }
  }
  const { best, ambiguous, candidates } = read;
  if (attempted === 'lighting') recoveryOrder = detail?.corners ? recoverVisibleCorner : recoveryPasses;
  const pose = best ? cardCornerPose(best.corner) : undefined;
  const project = originalDetail?.toScan ?? ((u, v) => ({ x: u + x, y: v + y }));
  if (pose) {
    Object.assign(pose, project(pose.x, pose.y));
    if (originalDetail) {
      const dx = pose.downX / originalDetail.sx, dy = pose.downY / originalDetail.sy;
      const delta = Math.hypot(dx, dy);
      pose.span *= delta;
      pose.downX = dx / delta;
      pose.downY = dy / delta;
    }
  }
  let bounds;
  if (best) {
    const { rank, suit, rotation: { cos, sin } } = best.corner;
    const left = Math.min(rank.x, suit.x) - 4, right = Math.max(rank.right, suit.right) + 5;
    const top = rank.y - 4, bottom = suit.bottom + 5;
    const points = [[left, top], [left, bottom], [right, top], [right, bottom]]
      .map(([u, v]) => project(u * cos - v * sin, u * sin + v * cos));
    const xs = points.map(point => point.x), ys = points.map(point => point.y);
    const xMin = Math.max(0, Math.min(...xs)), yMin = Math.max(0, Math.min(...ys));
    bounds = { x: xMin, y: yMin, width: Math.min(frame.width, Math.max(...xs)) - xMin,
      height: Math.min(frame.height, Math.max(...ys)) - yMin };
  }
  const observed = history.get(observedCornerKey);
  const motion = pose ? alignedCornerMotion(observed?.gray, gray, region, observed?.pose, pose, observed?.region) : 0;
  if (pose) history.set(observedCornerKey, { gray, pose, region });
  else if (ambiguous || !paper) history.delete(observedCornerKey);
  const inkContrast = best?.contrast ?? (best && !originalDetail
    ? sourceSuitContrast(gray, width, height, best.corner) : null);
  const recovered = best && !originalDetail && read.mode;
  const recoveryState = scanRecoveryState(previous, attempted, recovered, !best && paper && !ambiguous);
  history.set(width, { ...recoveryState, card: best?.card, recoveryOrder });
  return {
    card: best?.card ?? null,
    symbols: best ? { rank: best.card.rank, suit: best.card.suit }
      : ambiguous ? null : inspectCornerSymbols(width, read.diagnosticCorner),
    pose,
    motion,
    bounds,
    strong: Boolean(best && !originalDetail && !best.corrected && !read.mode && !best.corner.partial && candidates === 1 && best.card.score >= .85 &&
      best.card.suitScore >= .82 && best.card.score * 2 - best.card.suitScore >= .82 &&
      inkContrast >= .55),
    reliable: Boolean(best && candidates === 1 && !best.corner.partial && !best.card.shadowRecovery &&
      best.card.suitScore >= .78 && best.card.score * 2 - best.card.suitScore >= .66 &&
      inkContrast >= .60),
    paper,
    ambiguous,
    corners: read.corners,
    candidates,
    adjustment: read.mode,
    attemptedAdjustment: attempted,
    nativeDetail: Boolean(originalDetail) || undefined,
    corrected: best?.corrected,
    mirrorRecovery: best?.card.recoveredMirror || undefined,
    separatedDigits: best?.card.separatedDigits,
    shadowRecovery: best?.card.shadowRecovery,
    recoveredRedIndex: best?.card.recoveredRedIndex,
    verifiedAceFour: best?.card.verifiedAceFour,
    partial: best?.corner.partial,
    contrast: best?.contrast,
  };
}

function updateStatus(vi, en) {
  const status = $('assistant-scan-status');
  const message = text(vi, en);
  if (status.textContent !== message) status.textContent = message;
}

function renderSymbols(symbols) {
  const rank = symbols?.rank ?? '—';
  const suit = suitSymbols[symbols?.suit] ?? '—';
  if (rankResult.textContent !== rank) rankResult.textContent = rank;
  if (suitResult.textContent !== suit) suitResult.textContent = suit;
}

function renderCard(now, reading = null, tentative = false) {
  const last = cardMemory.read(now);
  const card = reading?.card ?? last;
  const sameCard = card && last?.rank === card.rank && last.suit === card.suit;
  const pending = tentative && !sameCard;
  performanceView?.status(pending ? 'tentative' : last ? 'confirmed' : 'scanning');
  const name = card ? card.rank + suitSymbols[card.suit] : '';
  if (cardResult.textContent !== name) cardResult.textContent = name;
  pendingRead.hidden = !pending;
  lastRead.hidden = Boolean(reading || !card);
  readRegion = reading?.bounds ?? null;
  readGuide.classList.toggle('assistant-read-guide-pending', pending);
  drawGuide(readGuide, readRegion);
  return pending;
}

function drawGuide(element, region) {
  element.hidden = !region || !previewBounds;
  if (element.hidden) return;
  const box = previewRegionBounds(region, capture.width, capture.height, previewBounds);
  for (const [name, value] of Object.entries(box)) element.style[name] = `${value}px`;
}

function updateGuide() {
  const { width, height } = preview.getBoundingClientRect();
  if (!videoSize || !width || !height) return;
  const video = previewFrameBounds(videoSize.width, videoSize.height, width, height);
  previewBounds = previewRegionBounds(videoSize.region, videoSize.width, videoSize.height, video);
  drawGuide(guide, { x: 0, y: 0, width: capture.width, height: capture.height });
  drawGuide(readGuide, readRegion);
}

function contentFromVideo(video, width, height) {
  let region;
  try {
    const scale = 96 / Math.max(width, height);
    cameraProbe.width = Math.round(width * scale);
    cameraProbe.height = Math.round(height * scale);
    const ctx = cameraProbe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, cameraProbe.width, cameraProbe.height);
    region = cameraContentRegion(ctx.getImageData(0, 0, cameraProbe.width, cameraProbe.height));
  } catch { /* Decode may be transitioning to the next camera format. */ }
  if (!region) return { x: 0, y: 0, width, height };
  return { x: Math.round(region.x * width / cameraProbe.width), y: Math.round(region.y * height / cameraProbe.height),
    width: Math.floor(region.width * width / cameraProbe.width), height: Math.floor(region.height * height / cameraProbe.height) };
}

async function requestWakeLock(session) {
  if (!keepScreenAwake) return;
  if (!navigator.wakeLock?.request) {
    scanLog?.event('screen.wake-lock', { result: 'unavailable' });
    return;
  }
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (session !== runNumber) {
      await lock.release();
      return;
    }
    if (wakeLock) await wakeLock.release().catch(() => {});
    wakeLock = lock;
    scanLog.event('screen.wake-lock', { result: 'active' });
  } catch (error) {
    if (session === runNumber) scanLog?.event('screen.wake-lock', { result: error.name });
  }
}

function stopTracks(reason) {
  if (!scanning) return;
  scanning = false;
  runNumber++;
  clearTimeout(frameTimer);
  clearTimeout(pendingPermissionTimer);
  cameraFrames?.stop();
  cameraFrames = undefined;
  scanLog?.flush();
  scanLog?.event('session.stop', { reason, receivedFrames: firstFrameSeen });
  scanLog?.checkpoint(true);
  if (stream) for (const track of stream.getTracks()) track.stop();
  stream = undefined;
  $('assistant-video').srcObject = null;
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = undefined;
  if (ownedFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  ownedFullscreen = false;
  try { screen.orientation?.unlock(); } catch {}
  cardCapture.reset();
  cardMemory.reset();
  performanceView?.stop();
  renderCard(performance.now());
  previousScanPixels.clear();
  videoSize = undefined;
  previewBounds = undefined;
  guide.hidden = true;
  document.body.classList.remove('assistant-scanning', 'assistant-performing');
  if (originalThemeColor !== undefined) document.querySelector('meta[name="theme-color"]').content = originalThemeColor;
  originalThemeColor = undefined;
  $('assistant-live').hidden = true;
  $('assistant-setup').hidden = false;
  $('assistant-start').disabled = false;
  if ($('perform-start')) $('perform-start').disabled = !selectedPerformanceFields().size;
  performing = false;
  refreshLogOptions(scanLog?.id);
}

function enterFullscreen(session, orientation) {
  if (!document.documentElement.requestFullscreen) {
    scanLog.event('screen.fullscreen', { result: 'unavailable' });
    return;
  }
  const log = scanLog;
  document.documentElement.requestFullscreen().then(async () => {
    if (session !== runNumber) {
      if (!scanning && document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    ownedFullscreen = Boolean(document.fullscreenElement);
    log.event('screen.fullscreen', { result: ownedFullscreen ? 'active' : 'inactive' });
    if (!screen.orientation?.lock || !ownedFullscreen) return;
    try {
      await screen.orientation.lock(orientation);
      if (session === runNumber) log.event('screen.orientation', { result: 'active', type: screen.orientation.type });
    } catch (error) {
      if (session === runNumber) log.event('screen.orientation', { result: error.name });
    }
  }).catch(error => {
    if (session === runNumber) log.event('screen.fullscreen', { result: error.name });
  });
}

function cameraError(session, stage, error) {
  if (session !== runNumber) return;
  const code = error.name ?? 'Error';
  scanLog.event('camera.error', { stage, code, constraint: error.constraint });
  const note = $(performing ? 'perform-camera-note' : 'assistant-camera-note');
  stopTracks(code);
  const messages = {
    CameraUnavailable: ['Trình duyệt này không mở được camera. Hãy mở trang trực tiếp trong trình duyệt.', 'Camera access is unavailable. Open this page in your browser.'],
    NotAllowedError: ['Ứng dụng chưa có quyền dùng camera. Kiểm tra quyền camera rồi thử lại.', 'Camera permission was not granted. Check the permission and try again.'],
    NotReadableError: ['Camera đang bận hoặc không đọc được hình. Thử thoát app đang dùng camera.', 'The camera is busy or unable to deliver video. Close other apps using it and try again.'],
    NotFoundError: ['Không tìm thấy camera.', 'No camera was found.'],
    OverconstrainedError: ['Trình duyệt không cấp được camera Full HD (1920 × 1080).',
      'The browser could not provide a Full HD (1920 × 1080) camera stream.'],
    CameraBelowFullHd: ['Hình từ camera thấp hơn Full HD (1920 × 1080). Xem nhật ký để biết độ phân giải thực tế.',
      'The camera returned video below Full HD (1920 × 1080). See the scan log for its actual resolution.'],
    TrackEnded: ['Camera đã ngắt. Bấm Bắt đầu quét để kết nối lại.', 'The camera disconnected. Start scanning to reconnect.'],
  };
  const message = messages[code] ?? ['Không mở được hình từ camera. Bạn có thể tải nhật ký để kiểm tra.', 'Could not start camera video. Download the scan log to diagnose it.'];
  note.textContent = text(...message);
}

function selectedPerformanceFields() {
  return new Set([...$('perform-fields').querySelectorAll('input:checked')].map(box => box.value));
}

async function start(event) {
  if (scanning) return;
  const perform = event.currentTarget.id === 'perform-start';
  const orientation = $(perform ? 'perform-orientation' : 'assistant-orientation').value;
  const note = $(perform ? 'perform-camera-note' : 'assistant-camera-note');
  let performanceSettings;
  if (perform) {
    const distance = $('perform-distance');
    const brightness = $('perform-brightness');
    if (!distance.reportValidity() || !brightness.reportValidity()) return;
    const stack = library().find(entry => entry.id === $('active-stack').value);
    if (!stack) {
      note.textContent = text('Chọn một stack trong thư viện để biểu diễn.', 'Choose a stack from the library.');
      return;
    }
    const fields = selectedPerformanceFields();
    if (!fields.size) return;
    const cutFields = new Set([...$('perform-fields').querySelectorAll('[data-perform-position]')]
      .filter(picker => picker.value === 'cut').map(picker => picker.dataset.performPosition));
    performanceSettings = {
      orientation, fields, cutFields, model: stackModel(stack.cards),
      corner: $('perform-corner').value,
      direction: $('perform-direction').value,
      distanceMm: distance.valueAsNumber,
      brightness: brightness.valueAsNumber / 100,
    };
  }
  keepScreenAwake = !perform || $('perform-keep-awake').checked;
  const session = ++runNumber;
  const video = $('assistant-video');
  scanLog = createScanLog({ archive: scanArchive });
  scanLog.event('session.start', {
    orientation,
    mode: perform ? 'perform' : 'test',
    keepScreenAwake,
    minimumResolution: '1920 × 1080',
    secureContext: window.isSecureContext,
    embedded: self !== top,
    viewport: [window.innerWidth, window.innerHeight],
    frameCallback: typeof video.requestVideoFrameCallback === 'function',
  });
  scanLog.checkpoint(true);
  scanning = true;
  performing = perform;
  scanRoute = location.hash;
  phaseKey = '';
  unreadableSince = undefined;
  firstFrameSeen = false;
  ownedFullscreen = false;
  event.currentTarget.disabled = true;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  originalThemeColor = themeColor.content;
  themeColor.content = '#000000';
  document.body.classList.add('assistant-scanning');
  document.body.classList.toggle('assistant-performing', performing);
  $('assistant-setup').hidden = true;
  renderSymbols(null);
  $('assistant-live').hidden = false;
  if (performing) performanceView.start(performanceSettings);
  renderCard(performance.now());
  note.textContent = '';
  updateStatus('Đang mở camera…', 'Opening camera…');
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraError(session, 'permission', { name: 'CameraUnavailable' });
    return;
  }

  let stage = 'permission';
  try {
    enterFullscreen(session, orientation);
    pendingPermissionTimer = setTimeout(() => {
      if (session !== runNumber || stream) return;
      scanLog.event('camera.waiting-permission');
      scanLog.checkpoint(true);
      updateStatus('Đang chờ quyền dùng camera', 'Waiting for camera permission');
    }, 6500);
    const input = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'user' } } });
    if (session !== runNumber) {
      for (const track of input.getTracks()) track.stop();
      return;
    }
    clearTimeout(pendingPermissionTimer);
    stream = input;
    const track = input.getVideoTracks()[0];
    if (!track) {
      cameraError(session, stage, { name: 'NotFoundError' });
      return;
    }
    stage = 'resolution';
    updateStatus('Đang đặt camera Full HD…', 'Setting the camera to Full HD…');
    const nativeResize = navigator.mediaDevices.getSupportedConstraints?.().resizeMode;
    await requireFullHd(track, nativeResize);
    if (session !== runNumber) return;
    const focus = await enableContinuousFocus(track);
    if (session !== runNumber) return;
    scanLog.event('camera.focus', focus);
    const { width, height, frameRate, facingMode, resizeMode } = track.getSettings?.() ?? {};
    scanLog.event('camera.opened', { width, height, frameRate, facingMode, resizeMode, muted: track.muted });
    stage = 'playback';
    track.addEventListener('ended', () => cameraError(session, 'stream', { name: 'TrackEnded' }), { once: true });
    video.muted = true;
    video.playsInline = true;
    video.srcObject = input;
    cameraFrames = watchVideoFrames(video);
    lastFrameAt = performance.now();
    scanLoop();
    void requestWakeLock(session);
    await video.play();
    if (session === runNumber) scanLog.event('video.playing', { readyState: video.readyState });
  } catch (error) {
    cameraError(session, stage, error);
  }
}

function scanPhase(phase, details = {}) {
  const group = phase === 'no-index' || phase === 'unreadable-index' ? 'unreadable' : phase;
  const key = group + (details.card ?? details.candidate ?? '');
  if (key === phaseKey) return;
  phaseKey = key;
  scanLog?.event('scan.phase', { phase, ...details });
}

function trackCardCorner(video, tracker) {
  if (!tracker) return null;
  const { x, y, width, height } = tracker.region;
  const frame = videoSize.region;
  const sx = frame.width / capture.width, sy = frame.height / capture.height;
  if (motionFrame.width !== width) motionFrame.width = width;
  if (motionFrame.height !== height) motionFrame.height = height;
  const context = motionFrame.getContext('2d', { willReadFrequently: true });
  context.drawImage(video, frame.x + x * sx, frame.y + y * sy, width * sx, height * sy, 0, 0, width, height);
  return tracker.match(cardFrameLuminance(context.getImageData(0, 0, width, height)));
}

function processTrackedCard(video, now) {
  const reading = cardCapture.pending;
  const offset = trackCardCorner(video, reading.tracker);
  const confirmed = cardCapture.observe(offset, now);
  if (confirmed) {
    cardMemory.remember(confirmed.card, now);
    performanceView?.remember(confirmed.card.rank + confirmed.card.suit);
    renderCard(now, confirmed);
    const { card, bounds } = confirmed;
    scanPhase('recognized', { scope: 'corner', card: card.rank + card.suit, rankRead: card.rank, suitRead: card.suit,
      confirmation: 'stationary-corner',
      indexRegion: bounds ? Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, Math.round(value)])) : undefined });
    updateStatus('Đã xác nhận lá bài', 'Card confirmed');
  }
  scanLog?.frame(confirmed ? 'recognized' : 'tracking', performance.now() - now);
}

function scanForCard(video, now) {
  const ctx = capture.getContext('2d', { willReadFrequently: true });
  const frame = videoSize.region;
  ctx.drawImage(video, frame.x, frame.y, frame.width, frame.height, 0, 0, capture.width, capture.height);
  const { card, symbols, pose, paper, ambiguous, corners, candidates, adjustment, attemptedAdjustment, corrected, nativeDetail,
    mirrorRecovery, separatedDigits, shadowRecovery, recoveredRedIndex, verifiedAceFour, partial, contrast, bounds } =
    scanCardFrame(capture, previousScanPixels, undefined, { video, region: frame });
  if (card) {
    const source = previousScanPixels.get(observedCornerKey);
    const tracker = createIndexTracker(source.gray, source.region, pose);
    cardCapture.begin({ card, bounds, tracker }, now);
  }
  const tentative = renderCard(now, cardCapture.pending, Boolean(card));
  renderSymbols(symbols);
  if (card || ambiguous || !paper) unreadableSince = undefined;
  else unreadableSince ??= now;
  const phase = ambiguous ? 'overlap' : !paper && !card ? 'no-paper' :
    card ? 'provisional' : !corners ? 'no-index' : 'unreadable-index';
  scanPhase(phase, { scope: 'full', corners, candidates, candidate: card ? card.rank + card.suit : undefined,
    rankRead: symbols?.rank ?? null, suitRead: symbols?.suit ?? null,
    adjustment, attemptedAdjustment, corrected, nativeDetail, mirrorRecovery, separatedDigits, shadowRecovery, recoveredRedIndex, verifiedAceFour, partial: partial || undefined,
    contrast: contrast == null ? undefined : Math.round(contrast * 100) });
  scanLog?.frame(phase, performance.now() - now, symbols, attemptedAdjustment);
  if (ambiguous) updateStatus('Ép vuông bộ bài để lộ một góc', 'Square the deck so only one corner is visible');
  else if (card) {
    if (tentative) updateStatus('Đang theo dõi góc bài', 'Tracking the card corner');
    else updateStatus('Đã xác nhận lá bài', 'Card confirmed');
  } else if (now - unreadableSince >= 650) {
    if (!corners) updateStatus('Chưa dò được góc bài', 'Card corner not detected yet');
    else if (symbols?.rank && !symbols.suit) updateStatus('Chưa đọc rõ chất', 'Suit not clear yet');
    else if (symbols?.suit && !symbols.rank) updateStatus('Chưa đọc rõ hạng', 'Rank not clear yet');
    else if (symbols?.rank && symbols.suit) updateStatus('Chưa xác nhận được cả lá', 'Card not confirmed yet');
    else updateStatus('Chưa đọc rõ hạng và chất', 'Rank and suit not clear yet');
  } else updateStatus('Đưa góc có số và chất vào hình camera', 'Show the rank and suit in the camera view');
}

function scanLoop() {
  if (!scanning) return;
  const now = performance.now();
  const video = $('assistant-video');
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0 && cameraFrames?.consume()) {
    lastFrameAt = now;
    const { videoWidth: width, videoHeight: height } = video;
    const resized = videoSize?.width !== width || videoSize?.height !== height;
    if (resized || now >= nextContentCheck) {
      if (resized && !isFullHd(width, height)) {
        scanLog?.event(firstFrameSeen ? 'video.resized' : 'video.first-frame', { width, height });
        firstFrameSeen = true;
        cameraError(runNumber, 'video-frame', { name: 'CameraBelowFullHd' });
        return;
      }
      nextContentCheck = now + (resized ? 160 : 700);
      if (resized) cameraRegionTracker = createCameraRegionTracker(width, height);
      const region = cameraRegionTracker.update(contentFromVideo(video, width, height));
      const changed = resized || region !== videoSize.region;
      if (changed) {
        const { scanWidth, scanHeight } = cameraScanSize(region.width, region.height);
        scanLog?.event(!firstFrameSeen ? 'video.first-frame' : resized ? 'video.resized' : 'video.content-region', {
          width, height, scanWidth, scanHeight, region, scope: 'full',
        });
        firstFrameSeen = true;
        videoSize = { width, height, region };
        capture.width = scanWidth;
        capture.height = scanHeight;
        readRegion = null;
        updateGuide();
        previousScanPixels.clear();
        cardCapture.reset();
        unreadableSince = undefined;
      }
    }
    try {
      const expired = cardCapture.pending;
      const mode = cardCapture.mode(now);
      if (mode === 'track') processTrackedCard(video, now);
      else if (mode === 'scan') {
        if (expired) scanLog?.event('scan.retry', { reason: 'tracking-timeout' });
        scanForCard(video, now);
      }
    } catch (error) {
      renderCard(now);
      renderSymbols(null);
      unreadableSince = undefined;
      cardCapture.reset();
      scanPhase('processing-error', { code: error.name });
      updateStatus('Không xử lý được khung hình', 'Could not process the camera frame');
    }
  } else if (now - lastFrameAt >= 1600) {
    renderCard(now);
    renderSymbols(null);
    unreadableSince = undefined;
    cardCapture.reset();
    scanPhase('no-frames', { readyState: video.readyState, paused: video.paused, trackMuted: stream?.getVideoTracks()[0]?.muted });
    updateStatus('Camera chưa gửi khung hình', 'Waiting for video frames from the camera');
  } else if (cardCapture.mode(now) === 'scan' && cardResult.textContent) {
    renderCard(now);
  }
  scanLog?.checkpoint();
  frameTimer = setTimeout(scanLoop, Math.max(0, scanIntervalMs - (performance.now() - now)));
}

function refreshLogOptions(preferred = $('assistant-log-session').value) {
  const select = $('assistant-log-session');
  const saved = scanArchive.list();
  const current = scanLog?.id;
  const sessions = current && !saved.includes(current) ? [current, ...saved] : saved;
  $('assistant-log-storage-error').hidden = !current || saved.includes(current);
  $('assistant-log-session-field').hidden = sessions.length < 2;
  select.replaceChildren(...sessions.map(id => {
    const date = new Date(id.slice(0, 24));
    return new Option(date.toLocaleString(document.documentElement.lang), id);
  }));
  if (sessions.includes(preferred)) select.value = preferred;
  $('assistant-log-download').disabled = !sessions.length;
}

function downloadLog() {
  const id = $('assistant-log-session').value;
  const contents = scanLog && scanLog.id === id ? scanLog.serialize() : scanArchive.read(id);
  if (!contents) { refreshLogOptions(); return; }
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'thisdeck-assistant-log-' + id.slice(0, 24).replace(/[:.]/g, '-') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

$('assistant-start').addEventListener('click', start);
$('perform-start')?.addEventListener('click', start);
$('perform-fields')?.addEventListener('change', () => { $('perform-start').disabled = !selectedPerformanceFields().size; });
$('assistant-stop').addEventListener('click', () => stopTracks('user'));
$('assistant-log-download')?.addEventListener('click', downloadLog);
$('assistant-log-panel')?.addEventListener('toggle', () => refreshLogOptions());
if ($('assistant-log-session')) refreshLogOptions();
new ResizeObserver(updateGuide).observe(preview);
document.addEventListener('fullscreenchange', () => {
  if (!scanning || document.fullscreenElement || !ownedFullscreen) return;
  ownedFullscreen = false;
  scanLog?.event('screen.fullscreen-exit');
  if (firstFrameSeen) stopTracks('fullscreen-exit');
});
document.addEventListener('visibilitychange', () => {
  if (!scanning) return;
  scanLog?.event('screen.visibility', { state: document.visibilityState });
  if (document.visibilityState === 'hidden') {
    performanceView?.suspend();
    scanLog?.checkpoint(true);
  }
  if (document.visibilityState === 'visible' && stream) void requestWakeLock(runNumber);
});
document.addEventListener('keydown', event => {
  if (performing && event.key === 'Escape') stopTracks('escape');
});
window.addEventListener('hashchange', () => { if (location.hash !== scanRoute) stopTracks('navigation'); });
window.addEventListener('pagehide', () => stopTracks('pagehide'));

