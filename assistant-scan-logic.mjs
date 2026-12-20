export function meanPixelDifference(previous, current) {
  if (!previous || !current || previous.length !== current.length || !current.length) return Infinity;
  let difference = 0;
  for (let i = 0; i < current.length; i++) difference += Math.abs(current[i] - previous[i]);
  return difference / current.length;
}

export function agreeOnCard(normal, mirrored) {
  if (normal && mirrored && (normal.rank !== mirrored.rank || normal.suit !== mirrored.suit)) return null;
  return normal ?? mirrored;
}

export function scanRecoveryState(previous, attempted, successful, canRetry) {
  if (successful) return { mode: successful, attempted, retry: true };
  if (canRetry && attempted && attempted === previous?.mode && previous.retry) {
    return { mode: attempted, attempted, retry: false };
  }
  return { attempted };
}

// A has two legs below the crossbar. A closed 4 can look like an A above that bar,
// but ends in a single stem. Use only clear evidence from several lower rows.
export function aceFourShape(mask) {
  const width = 32, height = 40;
  let left = width, right = -1, top = height, bottom = -1;
  const rows = [];
  for (let y = 0; y < height; y++) {
    let start = width, end = -1, longest = 0, run = 0, count = 0;
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x]) {
        start = Math.min(start, x);
        end = x;
        longest = Math.max(longest, ++run);
        count++;
      } else run = 0;
    }
    rows.push({ start, end, longest, count });
    if (!count) continue;
    left = Math.min(left, start); right = Math.max(right, end);
    top = Math.min(top, y); bottom = y;
  }
  const inkWidth = right - left + 1, inkHeight = bottom - top + 1;
  if (inkWidth < 12 || inkHeight < 20) return null;
  const center = (left + right) / 2;
  const between = (a, b) => rows.slice(top + Math.ceil(inkHeight * a), top + Math.floor(inkHeight * b));
  const feet = between(.80, .95);
  const twoLegs = row => row.start <= left + inkWidth * .36 && row.end >= right - inkWidth * .36 &&
    row.end - row.start + 1 - row.count >= inkWidth * .20;
  if (feet.filter(twoLegs).length >= Math.ceil(feet.length * .75)) return 'A';
  const stem = row => row.count >= 2 && row.end - row.start + 1 <= inkWidth * .52;
  const singleSide = feet.every(row => stem(row) && (row.start + row.end) / 2 > center + inkWidth * .08) ||
    feet.every(row => stem(row) && (row.start + row.end) / 2 < center - inkWidth * .08);
  const crossbar = between(.54, .81).filter(row => row.longest >= inkWidth * .72).length >= 2;
  return singleSide && crossbar ? '4' : null;
}

export function cardCornerPose({ rank, suit, rotation: { cos, sin } }) {
  const x = (rank.x + rank.right + suit.x + suit.right) / 4;
  const y = (rank.y + rank.bottom + suit.y + suit.bottom) / 4;
  const dx = (suit.x + suit.right - rank.x - rank.right) / 2;
  const dy = (suit.y + suit.bottom - rank.y - rank.bottom) / 2;
  const span = Math.hypot(dx, dy);
  return {
    x: x * cos - y * sin, y: x * sin + y * cos,
    downX: (dx * cos - dy * sin) / span, downY: (dx * sin + dy * cos) / span, span,
  };
}

export function alignedCornerMotion(previous, current, currentRegion, from, to, previousRegion = currentRegion) {
  if (!from?.span || !to?.span || previous?.length !== previousRegion.width * previousRegion.height ||
      current.length !== currentRegion.width * currentRegion.height) return Infinity;
  const shiftLimit = Math.max(9, Math.min(32, from.span * .7));
  const scale = to.span / from.span;
  if (Math.hypot(to.x - from.x, to.y - from.y) > shiftLimit ||
      scale < .77 || scale > 1.30 ||
      from.downX * to.downX + from.downY * to.downY < .95) return Infinity;

  function sample(pixels, { x: left = 0, y: top = 0, width, height }, pose, across, down) {
    const x = Math.round(pose.x + pose.span * (across * pose.downY + down * pose.downX)) - left;
    const y = Math.round(pose.y + pose.span * (down * pose.downY - across * pose.downX)) - top;
    return x >= 0 && x < width && y >= 0 && y < height ? pixels[y * width + x] : -1;
  }

  let difference = 0, signed = 0, squared = 0, samples = 0;
  let before = 0, beforeSquared = 0, after = 0, afterSquared = 0;
  for (let row = -12; row <= 12; row++) {
    for (let col = -7; col <= 7; col++) {
      const first = sample(previous, previousRegion, from, col / 12, row / 12);
      const second = sample(current, currentRegion, to, col / 12, row / 12);
      if (first < 0 || second < 0) continue;
      const change = second - first;
      difference += Math.abs(change);
      signed += change;
      squared += change * change;
      before += first;
      beforeSquared += first * first;
      after += second;
      afterSquared += second * second;
      samples++;
    }
  }
  if (samples < 200) return Infinity;
  const raw = difference / samples;
  const brightness = signed / samples;
  // Camera exposure can change the entire corner without moving or replacing its ink.
  // Retain the original comparison for flat images and large changes.
  const textured = (sum, squares) => squares / samples - (sum / samples) ** 2 >= 144;
  if (Math.abs(brightness) < 12 || Math.abs(brightness) > 55 ||
      !textured(before, beforeSquared) || !textured(after, afterSquared)) return raw;
  const residual = Math.sqrt(Math.max(0, squared / samples - brightness ** 2));
  return Math.min(raw, residual + Math.abs(brightness) * .12);
}

function isStationaryCorner(from, to) {
  if (!from?.span || !to?.span) return false;
  const scale = to.span / from.span;
  return Math.hypot(to.x - from.x, to.y - from.y) <= Math.max(6, Math.min(16, from.span * .35)) &&
    scale >= .88 && scale <= 1.14 && from.downX * to.downX + from.downY * to.downY >= .985;
}

export function createStableCardGate({ maxMotion = 7, minFrames = 3, minDuration = 200, maxGap = 320, voteWindow = 650, maxMisses = 1 } = {}) {
  const votes = [];
  let origin;
  let lastSeen;
  let misses;
  let settled;
  let confirmation;

  function reset() {
    votes.length = 0;
    origin = undefined;
    lastSeen = undefined;
    misses = 0;
    settled = false;
    confirmation = undefined;
  }

  return {
    get confirmation() { return confirmation; },
    update(card, motion, now, { pose, allowMiss = false, strong = false, reliable = false } = {}) {
      confirmation = undefined;
      if (!card) {
        if (allowMiss && votes.length && misses < maxMisses && now - lastSeen <= maxGap) {
          misses++;
          return null;
        }
        reset();
        return null;
      }
      const key = `${card.rank}${card.suit}`;
      const movedDuringCapture = !settled && origin && pose &&
        Math.hypot(origin.x - pose.x, origin.y - pose.y) > Math.max(18, Math.min(44, origin.span));
      if (now - lastSeen > maxGap || !Number.isFinite(motion) || motion > maxMotion || movedDuringCapture) reset();
      while (votes.length && now - votes[0].at > voteWindow) votes.shift();
      if (!votes.length) origin = pose;
      lastSeen = now;
      const previous = votes.at(-1);
      const matchesTrack = previous?.key === key && votes.every(vote => vote.key === key);
      const quick = matchesTrack && !misses && strong && previous.strong && motion <= 8 && now - previous.at >= 35 &&
        (!pose || isStationaryCorner(previous.pose, pose));
      // A brief unreadable frame is common at lower scan rates. Require two complete readings
      // on the same stationary corner and the full hold time before accepting this pair.
      const held = matchesTrack && misses <= 1 && reliable && previous.reliable && motion <= 8 &&
        now - previous.at >= minDuration && isStationaryCorner(previous.pose, pose);
      misses = 0;
      votes.push({ key, at: now, strong, reliable, pose });
      const matching = votes.filter(vote => vote.key === key);
      if (!quick && !held && (matching.length < minFrames || matching.length * 2 <= votes.length ||
          now - matching[0].at < minDuration)) return null;
      settled = true;
      confirmation = quick ? 'strong-pair' : held ? 'stationary-pair' : 'multi-frame';
      return card;
    },
    reset,
  };
}

// Track the two ink patches from the first read. Matching luminance patterns can verify that
// the same corner stayed put while tolerating a small shift or a change in exposure.
export function createIndexTracker(gray, { x: left = 0, y: top = 0, width, height }, pose) {
  if (!pose?.span || gray.length !== width * height) return null;
  const radius = Math.max(4, Math.min(10, Math.round(pose.span * .18)));
  const patches = [];
  let minX = left + width, maxX = left, minY = top + height, maxY = top;
  for (const center of [-.5, .5]) {
    const points = new Map();
    for (let row = -5; row <= 5; row++) for (let column = -5; column <= 5; column++) {
      const across = column * .10, down = center + row * .08;
      const x = Math.round(pose.x + pose.span * (across * pose.downY + down * pose.downX));
      const y = Math.round(pose.y + pose.span * (down * pose.downY - across * pose.downX));
      if (x < left || y < top || x >= left + width || y >= top + height) continue;
      const key = (y - top) * width + x - left;
      points.set(key, { x, y, value: gray[key] });
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const samples = [...points.values()];
    if (samples.length < 18) return null;
    const average = samples.reduce((sum, point) => sum + point.value, 0) / samples.length;
    let variance = 0;
    for (const point of samples) {
      point.value -= average;
      variance += point.value ** 2;
    }
    if (variance / samples.length < 100) return null;
    patches.push({ samples, variance });
  }

  const x = Math.max(left, minX - radius), y = Math.max(top, minY - radius);
  const right = Math.min(left + width - 1, maxX + radius), bottom = Math.min(top + height - 1, maxY + radius);
  const region = { x, y, width: right - x + 1, height: bottom - y + 1 };
  for (const { samples } of patches) {
    for (const point of samples) point.index = (point.y - y) * region.width + point.x - x;
  }

  return {
    region,
    match(current) {
      if (current.length !== region.width * region.height) return null;
      let best = null;
      let bestScore = .85;
      function compare(dx, dy) {
        if (minX + dx < x || maxX + dx > right || minY + dy < y || maxY + dy > bottom) return;
        const shift = dx + dy * region.width;
        let score = 1;
        for (const { samples, variance } of patches) {
          let sum = 0, squares = 0, product = 0;
          for (const point of samples) {
            const value = current[point.index + shift];
            sum += value;
            squares += value ** 2;
            product += value * point.value;
          }
          const detail = squares - sum ** 2 / samples.length;
          if (detail < variance * .22) return;
          score = Math.min(score, product / Math.sqrt(variance * detail));
          if (score <= bestScore) return;
        }
        bestScore = score;
        best = { x: dx, y: dy };
      }
      // Compare the origin and nearby translations without following a corner out of the region.
      compare(0, 0);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) compare(dx, dy);
      }
      return best;
    },
  };
}

export function createCardCapture({ holdMs = 200, retryMs = 750, pauseMs = 300 } = {}) {
  let pending = null;
  let confirmed = null;
  let anchor = null;
  let stableSince = 0;
  let matchedFrames = 0;

  function mode(now) {
    if (pending && now - pending.at >= retryMs) pending = null;
    if (confirmed && now - confirmed.at >= pauseMs) confirmed = null;
    return pending ? 'track' : confirmed ? 'pause' : 'scan';
  }

  return {
    get pending() { return pending; },
    mode,
    begin(reading, now) {
      pending = { ...reading, at: now };
      anchor = { x: 0, y: 0 };
      stableSince = now;
      matchedFrames = 0;
    },
    observe(offset, now) {
      if (mode(now) !== 'track') return null;
      if (!offset) {
        anchor = null;
        matchedFrames = 0;
        return null;
      }
      if (!anchor || Math.hypot(offset.x - anchor.x, offset.y - anchor.y) > 3) {
        anchor = offset;
        stableSince = now;
        matchedFrames = 0;
      }
      matchedFrames++;
      if (matchedFrames < 2 || now - stableSince < holdMs) return null;
      confirmed = { ...pending, at: now };
      pending = null;
      return confirmed;
    },
    reset() {
      pending = null;
      confirmed = null;
    },
  };
}

export function createCardMemory({ holdMs = 4000 } = {}) {
  let card;
  let expiresAt;
  return {
    remember(confirmed, now) {
      card = confirmed;
      expiresAt = now + holdMs;
    },
    read(now) { return card && now < expiresAt ? card : null; },
    reset() { card = undefined; },
  };
}
