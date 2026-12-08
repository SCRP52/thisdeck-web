const longEdge = 1920;
const shortEdge = 1080;

export function isFullHd(width, height) {
  return Math.max(width, height) >= longEdge && Math.min(width, height) >= shortEdge;
}

export async function requireFullHd(track, nativeResize) {
  for (const [width, height] of [[longEdge, shortEdge], [shortEdge, longEdge]]) {
    try {
      await track.applyConstraints({
        width: { min: width, ideal: width },
        height: { min: height, ideal: height },
        frameRate: { ideal: 24 },
        ...(nativeResize ? { resizeMode: { exact: 'none' } } : {}),
      });
      return;
    } catch (error) {
      // Some cameras report portrait as their primary orientation.
      if (width === shortEdge || error.name !== 'OverconstrainedError' ||
          (error.constraint && !['width', 'height'].includes(error.constraint))) throw error;
    }
  }
}

export async function enableContinuousFocus(track) {
  const previous = track.getSettings?.() ?? {};
  if (previous.focusMode === 'continuous') return { result: 'active', mode: previous.focusMode };
  if (!track.getCapabilities?.()?.focusMode?.includes('continuous')) {
    return { result: 'unavailable', mode: previous.focusMode };
  }
  const videoConstraints = track.getConstraints();
  const focusMode = { exact: 'continuous' };
  try {
    try {
      await track.applyConstraints({ ...videoConstraints, focusMode });
    } catch (error) {
      // Chromium can require camera controls and video dimensions in separate calls.
      if (error.name !== 'OverconstrainedError' || error.constraint) throw error;
      await track.applyConstraints({ focusMode });
    }
  } catch (error) {
    return { result: 'failed', mode: previous.focusMode, code: error.name };
  }
  const { width, height, focusMode: mode } = track.getSettings?.() ?? {};
  if (width && height && !isFullHd(width, height)) {
    await track.applyConstraints(videoConstraints);
    return { result: 'skipped-below-full-hd', mode: track.getSettings?.()?.focusMode };
  }
  return { result: mode === 'continuous' ? 'active' : 'unconfirmed', mode };
}

export function cameraScanSize(width, height) {
  const scale = Math.min(1, 1024 / Math.max(width, height), Math.sqrt(630000 / (width * height)));
  return {
    scanWidth: Math.round(width * scale),
    scanHeight: Math.round(height * scale),
  };
}

// Some virtual cameras send portrait video inside a landscape frame, or vice versa.
export function cameraContentRegion({ data, width, height }) {
  const columns = width >= height;
  const length = columns ? width : height;
  const cross = columns ? height : width;
  let start = 0, end = length - 1;
  const limit = Math.floor(length * .40);
  const dark = line => {
    let visible = 0;
    for (let cell = 0; cell < cross; cell++) {
      const pixel = (columns ? cell * width + line : line * width + cell) * 4;
      if (Math.max(data[pixel], data[pixel + 1], data[pixel + 2]) > 18 && ++visible > cross * .025) return false;
    }
    return true;
  };
  while (start < limit && dark(start)) start++;
  while (end >= length - limit && dark(end)) end--;
  const trailing = length - 1 - end;
  if (Math.min(start, trailing) < length * .10 || Math.max(start, trailing) >= limit ||
      Math.abs(start - trailing) > length * .08) return null;
  // Require a scene on both sides of the center before excluding the outer padding.
  const active = end - start + 1;
  if (dark(start + Math.floor(active * .2)) || dark(start + Math.floor(active * .8))) return null;
  return columns ? { x: start, y: 0, width: active, height } : { x: 0, y: start, width, height: active };
}

export function createCameraRegionTracker(width, height) {
  const tolerance = Math.ceil(Math.max(width, height) / 96);
  const close = (a, b) => Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.x + a.width - b.x - b.width) <= tolerance && Math.abs(a.y + a.height - b.y - b.height) <= tolerance;
  let accepted, pending;
  const full = region => region.width === width && region.height === height;
  return {
    update(next) {
      if (accepted && close(accepted, next)) {
        pending = null;
      } else if (!accepted || (full(accepted) && !full(next)) || (pending && close(pending, next))) {
        accepted = next;
        pending = null;
      } else {
        pending = next;
      }
      return accepted;
    },
  };
}

export function previewFrameBounds(width, height, viewWidth, viewHeight) {
  const scale = Math.min(viewWidth / width, viewHeight / height);
  return {
    left: (viewWidth - width * scale) / 2,
    top: (viewHeight - height * scale) / 2,
    width: width * scale,
    height: height * scale,
  };
}

export function cameraAimRegion(width, height) {
  const side = Math.round(Math.min(width, height) * .76);
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side };
}

export function cameraDetailRegion(active, scanWidth, scanHeight, pose) {
  const sx = active.width / scanWidth, sy = active.height / scanHeight;
  if (Math.min(sx, sy) < 1.12) return null;
  // Keep the original pixels around the index and its paper edges within a small crop.
  const cropSize = Math.min(320, Math.ceil(Math.max(68, pose.span * 4.5) * Math.max(sx, sy)));
  const cropWidth = Math.min(cropSize, active.width), cropHeight = Math.min(cropSize, active.height);
  const left = Math.round(active.x + pose.x * sx - cropWidth / 2);
  const top = Math.round(active.y + pose.y * sy - cropHeight / 2);
  return {
    x: Math.max(active.x, Math.min(active.x + active.width - cropWidth, left)),
    y: Math.max(active.y, Math.min(active.y + active.height - cropHeight, top)),
    width: cropWidth, height: cropHeight, sx, sy,
  };
}

export function previewRegionBounds(region, scanWidth, scanHeight, preview) {
  const scaleX = preview.width / scanWidth;
  const scaleY = preview.height / scanHeight;
  return { left: preview.left + region.x * scaleX, top: preview.top + region.y * scaleY,
    width: region.width * scaleX, height: region.height * scaleY };
}

export function createCameraSearch() {
  let aimMisses = 0;
  let fullChecks = 0;
  return {
    useFullFrame() { return aimMisses >= 2 || fullChecks > 0; },
    observe(full, found, ambiguous) {
      if (full) {
        aimMisses = 0;
        fullChecks = found || ambiguous ? 2 : Math.max(0, fullChecks - 1);
      } else {
        aimMisses = found || ambiguous ? 0 : aimMisses + 1;
      }
    },
  };
}

export function watchVideoFrames(video) {
  let active = true;
  if (typeof video.requestVideoFrameCallback !== 'function') {
    let lastTime = -1;
    return {
      consume() {
        if (!active || video.currentTime === lastTime) return false;
        lastTime = video.currentTime;
        return true;
      },
      stop() { active = false; },
    };
  }

  let available = false;
  let request;
  const onFrame = () => {
    if (!active) return;
    available = true;
    request = video.requestVideoFrameCallback(onFrame);
  };
  request = video.requestVideoFrameCallback(onFrame);
  return {
    consume() {
      const pending = active && available;
      available = false;
      return pending;
    },
    stop() {
      active = false;
      video.cancelVideoFrameCallback?.(request);
    },
  };
}
