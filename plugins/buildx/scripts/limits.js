'use strict';
// Plan limits. Transcripts record every refused request with the limit it hit and the reset time.
// They do not record how full a window was, so that part is an estimate:
// - Known points give the API value of 100 %: windows that hit the limit, and readings of /usage.
// - The use of every other window is its API value divided by the value of nearby known points.
const fs = require('fs');
const os = require('os');
const path = require('path');

const WINDOW = 5 * 3600e3;
const GRID = 600e3; // windows start on full 10 minutes
const NEAR = 3 * 86400e3;
const MIN_READING = 5; // lower percentages are too coarse to calculate with

// 5-hour limit relative to Pro, https://claude.com/pricing, checked 2026-12-12.
const PLANS = [
  { name: 'pro', title: 'Pro', factor: 1 },
  { name: 'max', title: 'Max', factor: 5 },
  { name: 'ultra', title: 'Ultra', noLimit: true },
];

function hitFromReply(o, time) {
  const q = o.quotaLimits;
  if (o.error !== 'rate_limit' || !q || q.status !== 'rejected' || !q.resetsAt) return null;
  return { time, type: q.rateLimitType, reset: q.resetsAt * 1000 };
}

function readingFromUsage(o, time) {
  const m = JSON.stringify(o).match(/"kind":"session"[^}]*?"percent":([\d.]+),"resets_at":"([^"]+)"/);
  return m ? { time, percent: Number(m[1]), reset: Date.parse(m[2]) } : null;
}

// Claude Code keeps the last reading it fetched.
function cachedReading(home) {
  try {
    const file = path.join(process.env.CLAUDE_CONFIG_DIR ? home : os.homedir(), '.claude.json');
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')).cachedUsageUtilization;
    const w = cached.utilization.five_hour;
    return [{ time: cached.fetchedAtMs, percent: w.utilization_precise || w.utilization, reset: Date.parse(w.resets_at) }];
  } catch { return []; }
}

const onGrid = (time) => Math.round(time / GRID) * GRID;

function median(list) {
  const s = [...list].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}

// Splits the calls (sorted by time) into 5-hour windows. A window starts with the first call after
// the previous one ended; where a reset time is known, the window follows from it.
function splitWindows(calls, resets) {
  const known = [...new Set(resets.map(onGrid))].sort((a, b) => a - b);
  const windows = [];
  let w = null;
  for (const c of calls) {
    if (!w || c.time >= w.end) {
      const reset = known.find((r) => c.time < r && c.time >= r - WINDOW);
      const start = reset ? reset - WINDOW : Math.floor(c.time / GRID) * GRID;
      const next = known.find((r) => r - WINDOW > start);
      w = { start, end: reset || Math.min(start + WINDOW, next ? next - WINDOW : Infinity), cost: 0, percent: 0, hit: false };
      windows.push(w);
    }
    w.cost += c.cost;
  }
  return windows;
}

// `inside` selects the windows and hits of a period; the estimate always uses all data.
function analyze({ calls, hits, readings }, inside) {
  const unique = new Map(); // one hit per window, the first refused request
  for (const h of hits) {
    const key = `${h.type} ${onGrid(h.reset)}`;
    if (!unique.has(key) || h.time < unique.get(key).time) unique.set(key, h);
  }
  const all = [...unique.values()];
  const fiveHour = all.filter((h) => h.type === 'five_hour');
  const usable = new Map();
  for (const r of readings) {
    if (r.reset && r.percent >= MIN_READING) usable.set(`${onGrid(r.reset)} ${Math.round(r.percent)}`, r);
  }
  const windows = splitWindows(calls, [...fiveHour, ...usable.values()].map((x) => x.reset));

  const valueUntil = (reset, time) => calls
    .reduce((sum, c) => (c.time >= onGrid(reset) - WINDOW && c.time <= time ? sum + c.cost : sum), 0);
  const points = [
    ...fiveHour.map((h) => ({ time: h.time, full: valueUntil(h.reset, h.time) })),
    ...[...usable.values()].map((r) => ({ time: r.time, full: valueUntil(r.reset, r.time) / (r.percent / 100) })),
  ].filter((p) => p.full > 0);
  for (const h of fiveHour) {
    const w = windows.find((x) => x.end === onGrid(h.reset));
    if (w) w.hit = true;
  }

  let full = 0; // API value of a full window at the latest point in time
  for (const w of windows) {
    if (w.hit) { w.percent = 100; continue; }
    if (!points.length) continue;
    const nearest = [...points].sort((a, b) => Math.abs(a.time - w.start) - Math.abs(b.time - w.start)).slice(0, 3);
    // A window without a hit proves that the limit was at least as high as its value.
    const proven = windows.filter((x) => !x.hit && Math.abs(x.start - w.start) <= NEAR).map((x) => x.cost);
    full = Math.max(median(nearest.map((p) => p.full)), ...proven);
    w.percent = Math.min(99, (100 * w.cost) / full);
  }
  const chosen = windows.filter((w) => inside(w.start));
  return {
    hits5h: fiveHour.filter((h) => inside(h.time)).length,
    hitsWeek: all.filter((h) => /^seven_day/.test(h.type) && inside(h.time)).length,
    windows: chosen,
    percent: chosen.reduce((sum, w) => sum + w.percent, 0),
    points: points.length,
    full,
  };
}

// How many of the same windows would have reached the 5-hour limit of the other plans.
function otherPlans(usage, own) {
  const mine = PLANS.find((p) => p.name === own);
  if (!mine || !mine.factor) return [];
  return PLANS.filter((p) => p !== mine).map((p) => ({
    title: p.title,
    noLimit: Boolean(p.noLimit),
    hits: p.noLimit ? 0 : usage.windows.filter((w) => w.percent >= (100 * p.factor) / mine.factor).length,
  }));
}

module.exports = { hitFromReply, readingFromUsage, cachedReading, analyze, otherPlans };
