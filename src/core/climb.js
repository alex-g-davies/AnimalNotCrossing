// Climb mode: a run of puzzles that get bigger and harder until the player
// fails. Each stage has a countdown. After the ladder ends the top stage
// repeats with the time limit shrinking, so a run always ends.
//
// The ladder is tunable (menu, "Advanced"): the largest board, how fast the
// difficulty ramps up, and how tight the clock is. The defaults reproduce the
// original ladder, so old bests still mean the same thing; any other setting
// is a "custom" ladder with its own best (see optionsKey).
//
// A run is in one mode: 'single' (classic) or 'double' (Double Up, two animals
// per line). Double Up has its own ladders on 8x8 to 11x11, a slower clock and
// its own keys, so its results never mix with the classic ones.

import { kFor } from './spec.js';

export const RAMPS = {
  gentle: [[6, 'easy'], [7, 'easy'], [8, 'easy'], [8, 'medium'], [9, 'medium'], [10, 'medium'], [10, 'hard'], [11, 'hard'], [12, 'hard']],
  normal: [[6, 'easy'], [7, 'easy'], [7, 'medium'], [8, 'medium'], [9, 'medium'], [9, 'hard'], [10, 'hard'], [11, 'hard'], [12, 'hard']],
  steep: [[6, 'medium'], [7, 'medium'], [8, 'hard'], [9, 'hard'], [10, 'hard'], [11, 'hard'], [12, 'hard']],
};

// Double Up boards start at 8x8 (see MIN_DOUBLE_SIZE in generator.js).
export const DOUBLE_RAMPS = {
  gentle: [[8, 'easy'], [9, 'easy'], [9, 'medium'], [10, 'medium'], [10, 'hard'], [11, 'hard']],
  normal: [[8, 'easy'], [8, 'medium'], [9, 'medium'], [9, 'hard'], [10, 'hard'], [11, 'hard']],
  steep: [[8, 'medium'], [8, 'hard'], [9, 'hard'], [10, 'hard'], [11, 'hard']],
};

export const CLOCKS = {
  generous: { perCellMs: 7000, shrink: 0.9 },
  normal: { perCellMs: 5000, shrink: 0.85 }, // 6x6 = 3 min, 8x8 = 5:20, 12x12 = 12 min
  tight: { perCellMs: 3500, shrink: 0.8 },
};

// Double Up takes about 1.4 times the deduction steps of a classic board of the
// same size (median, measured Dec 2026), so its clocks allow more per cell.
export const DOUBLE_CLOCK_FACTOR = 1.5; // normal: 8x8 = 8 min, 11x11 = 15:07

export const MAX_SIZES = [8, 9, 10, 11, 12];
// No cap of 8 for Double Up: ladders under three stages would make cup tiers collide.
export const DOUBLE_MAX_SIZES = [9, 10, 11];
export const DEFAULT_OPTIONS = { mode: 'single', maxSize: 12, ramp: 'normal', clock: 'normal' };
export const DOUBLE_DEFAULT_OPTIONS = { ...DEFAULT_OPTIONS, mode: 'double', maxSize: 11 };
export const MIN_LIMIT_MS = 60000;

// The largest-board choices for a mode.
export function maxSizesFor(mode) {
  return kFor(mode) === 2 ? DOUBLE_MAX_SIZES : MAX_SIZES;
}

// Anything unknown falls back to the default, so stored settings can never
// break a run. Options without a mode (runs saved before Double Up climbs) are
// classic. A cap the mode does not offer moves to the nearest one it does.
export function normalizeOptions(options) {
  const o = options || {};
  const mode = o.mode === 'double' ? 'double' : 'single';
  const caps = maxSizesFor(mode);
  const cap = MAX_SIZES.includes(Number(o.maxSize)) ? Number(o.maxSize) : DEFAULT_OPTIONS.maxSize;
  return {
    mode,
    maxSize: Math.min(caps[caps.length - 1], Math.max(caps[0], cap)),
    ramp: o.ramp in RAMPS ? o.ramp : DEFAULT_OPTIONS.ramp,
    clock: o.clock in CLOCKS ? o.clock : DEFAULT_OPTIONS.clock,
  };
}

export function buildLadder(options) {
  const { mode, maxSize, ramp } = normalizeOptions(options);
  return (mode === 'double' ? DOUBLE_RAMPS : RAMPS)[ramp].filter(([n]) => n <= maxSize).map(([n, difficulty]) => ({ n, difficulty }));
}

export const LADDER = buildLadder(DEFAULT_OPTIONS);
export const TIME_PER_CELL_MS = CLOCKS.normal.perCellMs;
export const SHRINK = CLOCKS.normal.shrink;

// Stage numbers start at 1. `k` is the animals per line to generate with.
export function stageSpec(stage, options = DEFAULT_OPTIONS) {
  const o = normalizeOptions(options);
  const ladder = buildLadder(o);
  const index = Math.min(stage, ladder.length) - 1;
  const { n, difficulty } = ladder[index];
  const extra = Math.max(0, stage - ladder.length);
  const { perCellMs, shrink } = CLOCKS[o.clock];
  const timeLimitMs = Math.max(MIN_LIMIT_MS, Math.round(n * n * perCellMs * (o.mode === 'double' ? DOUBLE_CLOCK_FACTOR : 1) * shrink ** extra));
  return { stage, n, difficulty, k: kFor(o.mode), timeLimitMs };
}

// Is this the untuned ladder of its mode?
export function isStandard(options) {
  const o = normalizeOptions(options);
  const standard = o.mode === 'double' ? DOUBLE_DEFAULT_OPTIONS : DEFAULT_OPTIONS;
  return o.maxSize === standard.maxSize && o.ramp === standard.ramp && o.clock === standard.clock;
}

// The key a ladder's stats and cups are stored under: 'default' for the
// original ladder, "9-steep-tight" for a custom one, and 'double' or
// "double-9-steep-tight" for Double Up. Classic keys must never change.
export function optionsKey(options) {
  const o = normalizeOptions(options);
  const custom = `${o.maxSize}-${o.ramp}-${o.clock}`;
  if (o.mode === 'double') return isStandard(o) ? 'double' : `double-${custom}`;
  return isStandard(o) ? 'default' : custom;
}

// The options a key from optionsKey stands for.
export function optionsFromKey(key) {
  if (key === 'default') return { ...DEFAULT_OPTIONS };
  if (key === 'double') return { ...DOUBLE_DEFAULT_OPTIONS };
  const parts = String(key).split('-');
  const mode = parts[0] === 'double' ? parts.shift() : 'single';
  const [maxSize, ramp, clock] = parts;
  return normalizeOptions({ mode, maxSize, ramp, clock });
}

export function describeOptions(options) {
  const o = normalizeOptions(options);
  return `${o.mode === 'double' ? 'Double Up, ' : ''}up to ${o.maxSize} × ${o.maxSize}, ${o.ramp} ramp, ${o.clock} clock`;
}

// The name of a ladder in a list: "Standard ladder", "Double Up standard
// ladder", or a description of a custom one.
export function ladderLabel(key) {
  const o = optionsFromKey(key);
  if (isStandard(o)) return o.mode === 'double' ? 'Double Up standard ladder' : 'Standard ladder';
  const text = describeOptions(o);
  return text[0].toUpperCase() + text.slice(1);
}

// A puzzle generated ahead (or still generating) as { key, stage, ... }: is it
// the board this stage of this ladder needs? A stage number alone is not
// enough, because the run it was made for may have ended since.
export function fitsStage(slot, options, stage) {
  return Boolean(slot) && slot.stage === stage && slot.key === optionsKey(options);
}

export function newRun(options = DEFAULT_OPTIONS) {
  return { stage: 1, totalMs: 0, options: normalizeOptions(options) };
}

// The current stage was solved in `elapsedMs`: move on.
export function clearStage(run, elapsedMs) {
  return { ...run, stage: run.stage + 1, totalMs: run.totalMs + elapsedMs };
}

// The run ended on `run.stage`. Records it in the climb stats: best stage
// reached, and the quickest total time among runs that reached it.
export function recordRun(climbStats, run) {
  const s = { runs: 0, bestStage: 0, bestStageMs: null, ...(climbStats || {}) };
  s.runs += 1;
  if (run.stage > s.bestStage) {
    s.bestStage = run.stage;
    s.bestStageMs = run.totalMs;
  } else if (run.stage === s.bestStage && (s.bestStageMs === null || run.totalMs < s.bestStageMs)) {
    s.bestStageMs = run.totalMs;
  }
  return s;
}

// Climb stats live under stats.climb for the original ladder and
// stats.climbs[key] for every other one, so a short or Double Up ladder cannot
// set the original's best.
export function climbStatsFor(stats, key) {
  return key === 'default' ? stats.climb : (stats.climbs || {})[key];
}

// The stats with a finished run recorded under its own ladder.
export function recordClimb(stats, run) {
  const key = optionsKey(run.options);
  const entry = recordRun(climbStatsFor(stats, key), run);
  return key === 'default' ? { ...stats, climb: entry } : { ...stats, climbs: { ...(stats.climbs || {}), [key]: entry } };
}
