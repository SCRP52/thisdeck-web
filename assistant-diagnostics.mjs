export const assistantBuild = '70';
const archivePrefix = 'thisdeck-assistant-scan-v1:';
export const savedScanLimit = 5;
const startupEvents = new Set(['session.start', 'camera.opened', 'camera.focus', 'video.first-frame']);

export function createScanArchive(storage = () => localStorage) {
  function keys(store) {
    return Array.from({ length: store.length }, (_, index) => store.key(index))
      .filter(key => key?.startsWith(archivePrefix)).sort().reverse();
  }

  return {
    save(id, contents) {
      try {
        const store = storage();
        store.setItem(archivePrefix + id, contents);
        for (const stale of keys(store).slice(savedScanLimit)) store.removeItem(stale);
        return true;
      } catch { return false; }
    },
    list() {
      try {
        return keys(storage()).slice(0, savedScanLimit).map(key => key.slice(archivePrefix.length));
      } catch { return []; }
    },
    read(id) {
      try { return storage().getItem(archivePrefix + id); } catch { return null; }
    },
  };
}

export function createScanLog({ now = () => Date.now(), maxEntries = 220, archive } = {}) {
  const started = now();
  const startedAt = new Date(started).toISOString();
  const token = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const id = `${startedAt}/${token}`;
  const entries = [];
  let discardedEntries = 0;
  let frames = 0;
  let processingTotal = 0;
  let processingMax = 0;
  let phases = {};
  let symbolOutcomes = {};
  let adjustments = {};
  let previousFlush = started;
  let nextCheckpoint = started;

  function event(name, details = {}) {
    if (entries.length >= maxEntries) {
      // Retain the source resolution and scan region after long sessions.
      const oldest = entries.findIndex(entry => !startupEvents.has(entry.event));
      entries.splice(oldest < 0 ? 1 : oldest, 1);
      discardedEntries++;
    }
    entries.push({ elapsedMs: now() - started, event: name, ...details });
  }

  function flush() {
    if (!frames) return;
    event('scan.summary', {
      intervalMs: now() - previousFlush,
      frames,
      averageProcessingMs: Math.round(processingTotal / frames),
      slowestProcessingMs: Math.round(processingMax),
      outcomes: phases,
      symbolOutcomes,
      adjustments,
    });
    frames = 0;
    processingTotal = 0;
    processingMax = 0;
    phases = {};
    symbolOutcomes = {};
    adjustments = {};
    previousFlush = now();
  }

  function serialize(indent = 2) {
    flush();
    return JSON.stringify({
      format: 'thisdeck-assistant-diagnostics',
      build: assistantBuild,
      startedAt,
      discardedEntries,
      entries,
    }, null, indent);
  }

  return {
    id,
    event,
    frame(phase, processingMs, symbols, adjustment) {
      frames++;
      phases[phase] = (phases[phase] ?? 0) + 1;
      const parts = !symbols ? 'noReadout' : symbols.rank && symbols.suit ? 'both'
        : symbols.rank ? 'rankOnly' : symbols.suit ? 'suitOnly' : 'neither';
      symbolOutcomes[parts] = (symbolOutcomes[parts] ?? 0) + 1;
      if (adjustment) adjustments[adjustment] = (adjustments[adjustment] ?? 0) + 1;
      processingTotal += processingMs;
      processingMax = Math.max(processingMax, processingMs);
      if (now() - previousFlush >= 1000) flush();
    },
    flush,
    serialize,
    checkpoint(force = false) {
      const at = now();
      if (!archive || (!force && at < nextCheckpoint)) return;
      nextCheckpoint = at + 2000;
      return archive.save(id, serialize(0));
    },
  };
}
