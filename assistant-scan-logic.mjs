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
