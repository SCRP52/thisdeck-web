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
