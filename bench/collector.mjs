// Install before app code; unavailable metrics stay null across browser versions.
export const COLLECTOR = `
// Bound buffers even on slow, long runs; dropped counters expose truncation.
const CAP = 20000;

window.__bench = {
  longTasks: [],     // { start, dur }        Long Tasks API, Chrome 58+
  loafs: [],         // { start, dur, blocking } Long Animation Frames, Chrome 123+
  events: [],        // { name, dur }         Event Timing, the lab stand-in for INP
  longTasksDropped: 0,
  loafsDropped: 0,
  eventsDropped: 0,
  lcp: 0,
  fcp: null,
  cls: 0,
  shifts: 0,
  frames: null,      // set while a scenario is running
};

function push(arr, item, counter) {
  if (arr.length >= CAP) { window.__bench[counter]++; return; }
  arr.push(item);
}

function obs(type, fn, extra) {
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) fn(e); })
      .observe(Object.assign({ type, buffered: true }, extra || {}));
    return true;
  } catch { return false; }
}

obs("longtask", (e) => push(window.__bench.longTasks,
    { start: e.startTime, dur: e.duration }, "longTasksDropped"));

// LoAF includes layout and paint; keep long tasks for pre-Chrome-123 baselines.
window.__bench.loafSupported = obs("long-animation-frame", (e) => {
  push(window.__bench.loafs, {
    start: e.startTime,
    dur: e.duration,
    blocking: e.blockingDuration || 0,
  }, "loafsDropped");
});

// Report worst observed lab interaction (field INP is a percentile).
window.__bench.eventTimingSupported =
  obs("event", (e) => push(window.__bench.events,
        { name: e.name, dur: e.duration }, "eventsDropped"),
      { durationThreshold: 16 });

obs("largest-contentful-paint", (e) => { window.__bench.lcp = e.startTime; });
obs("paint", (e) => { if (e.name === "first-contentful-paint") window.__bench.fcp = e.startTime; });
obs("layout-shift", (e) => {
  if (!e.hadRecentInput) { window.__bench.cls += e.value; window.__bench.shifts++; }
});

// rAF deltas work even on older browsers without LoAF.
window.__benchFrames = {
  start() {
    // A failed scenario may have left its frame loop running.
    const prev = window.__bench.frames;
    if (prev) { prev.stopped = true; cancelAnimationFrame(prev.raf); }

    const rec = { t: [], raf: 0, stopped: false };
    window.__bench.frames = rec;
    const tick = (now) => {
      if (rec.stopped) return;
      if (rec.t.length < CAP) rec.t.push(now);
      rec.raf = requestAnimationFrame(tick);
    };
    rec.raf = requestAnimationFrame(tick);
  },
  stop() {
    const rec = window.__bench.frames;
    if (!rec) return null;
    rec.stopped = true;
    cancelAnimationFrame(rec.raf);
    window.__bench.frames = null;
    const d = rec.t.slice(1).map((time, i) => time - rec.t[i]);
    if (d.length === 0) return { frames: 0, dropped: null, longestFrameMs: null, p95FrameMs: null };
    const sorted = d.slice().sort((a, b) => a - b);
    // A 25 ms frame is already visible jank at 60 Hz.
    return {
      frames: d.length,
      dropped: d.filter((x) => x > 25).length,
      longestFrameMs: sorted[sorted.length - 1],
      p95FrameMs: sorted[Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)))],
    };
  },
};
`;
