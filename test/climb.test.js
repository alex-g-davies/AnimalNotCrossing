import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOCKS, DEFAULT_OPTIONS, DOUBLE_DEFAULT_OPTIONS, DOUBLE_MAX_SIZES, DOUBLE_RAMPS, LADDER, MAX_SIZES, MIN_LIMIT_MS, RAMPS, SHRINK,
  buildLadder, clearStage, climbStatsFor, describeOptions, fitsStage, ladderLabel, newRun, normalizeOptions, optionsFromKey, optionsKey, recordClimb, recordRun, stageSpec,
} from '../src/core/climb.js';
import { DIFFICULTY_NAMES } from '../src/core/difficulty.js';
import { MAX_DOUBLE_SIZE, MAX_SIZE, MIN_DOUBLE_SIZE, MIN_SIZE } from '../src/core/generator.js';

test('the ladder never gets easier and stays within the supported sizes', () => {
  let last = { n: 0, difficulty: 'easy' };
  for (const step of LADDER) {
    assert.ok(step.n >= MIN_SIZE && step.n <= MAX_SIZE);
    assert.ok(step.n >= last.n);
    assert.ok(DIFFICULTY_NAMES.indexOf(step.difficulty) >= DIFFICULTY_NAMES.indexOf(last.difficulty) || step.n > last.n);
    last = step;
  }
  assert.deepEqual(stageSpec(1), { stage: 1, n: 6, difficulty: 'easy', k: 1, timeLimitMs: 180000 });
});

test('time limits grow with the board, then shrink past the ladder down to a floor', () => {
  for (let s = 2; s <= LADDER.length; s++) assert.ok(stageSpec(s).timeLimitMs >= stageSpec(s - 1).timeLimitMs, `stage ${s}`);
  const top = stageSpec(LADDER.length);
  const next = stageSpec(LADDER.length + 1);
  assert.equal(next.n, top.n);
  assert.equal(next.difficulty, top.difficulty);
  assert.equal(next.timeLimitMs, Math.round(top.timeLimitMs * SHRINK));
  assert.equal(stageSpec(100).timeLimitMs, MIN_LIMIT_MS);
});

test('every ramp never gets easier and stays within the supported sizes', () => {
  for (const ramp of Object.keys(RAMPS)) {
    let last = { n: 0, difficulty: 'easy' };
    for (const step of buildLadder({ ramp })) {
      assert.ok(step.n >= MIN_SIZE && step.n <= MAX_SIZE);
      assert.ok(step.n >= last.n, ramp);
      assert.ok(DIFFICULTY_NAMES.indexOf(step.difficulty) >= DIFFICULTY_NAMES.indexOf(last.difficulty) || step.n > last.n, ramp);
      last = step;
    }
  }
});

test('custom ladders cap the board, change the ramp and the clock, and keep their own key', () => {
  assert.deepEqual(buildLadder({ maxSize: 9, ramp: 'steep' }), [
    { n: 6, difficulty: 'medium' }, { n: 7, difficulty: 'medium' }, { n: 8, difficulty: 'hard' }, { n: 9, difficulty: 'hard' },
  ]);
  const options = { maxSize: 9, ramp: 'steep', clock: 'tight' };
  assert.deepEqual(stageSpec(4, options), { stage: 4, n: 9, difficulty: 'hard', k: 1, timeLimitMs: 81 * CLOCKS.tight.perCellMs });
  const past = stageSpec(5, options);
  assert.equal(past.n, 9);
  assert.equal(past.timeLimitMs, Math.round(81 * CLOCKS.tight.perCellMs * CLOCKS.tight.shrink));
  assert.ok(stageSpec(2, { clock: 'generous' }).timeLimitMs > stageSpec(2).timeLimitMs);
  assert.equal(optionsKey(DEFAULT_OPTIONS), 'default');
  assert.equal(optionsKey({ maxSize: '12', ramp: 'normal', clock: 'normal' }), 'default');
  assert.equal(optionsKey(options), '9-steep-tight');
  assert.deepEqual(normalizeOptions({ maxSize: 4, ramp: 'silly', clock: null }), DEFAULT_OPTIONS);
  assert.deepEqual(newRun(options).options, { mode: 'single', ...options });
});

test('runs advance and are recorded by best stage, then by time', () => {
  let run = newRun();
  run = clearStage(run, 30000);
  run = clearStage(run, 45000);
  assert.deepEqual(run, { stage: 3, totalMs: 75000, options: DEFAULT_OPTIONS });
  let stats = recordRun(null, run);
  assert.deepEqual(stats, { runs: 1, bestStage: 3, bestStageMs: 75000 });
  stats = recordRun(stats, { stage: 2, totalMs: 10000 });
  assert.equal(stats.bestStage, 3);
  assert.equal(stats.runs, 2);
  stats = recordRun(stats, { stage: 3, totalMs: 60000 });
  assert.equal(stats.bestStageMs, 60000);
  stats = recordRun(stats, { stage: 4, totalMs: 200000 });
  assert.deepEqual(stats, { runs: 4, bestStage: 4, bestStageMs: 200000 });
});

// Every Double Up ladder: each ramp, cap and clock.
const doubles = Object.keys(DOUBLE_RAMPS).flatMap((ramp) => DOUBLE_MAX_SIZES.flatMap((maxSize) => Object.keys(CLOCKS).map((clock) => ({ mode: 'double', maxSize, ramp, clock }))));

test('Double Up ladders never get easier, stay within the Double Up sizes and end on their largest board', () => {
  assert.equal(doubles.length, 27);
  for (const options of doubles) {
    const ladder = buildLadder(options);
    const id = optionsKey(options);
    let last = { n: 0, difficulty: 'easy' };
    for (const step of ladder) {
      assert.ok(step.n >= MIN_DOUBLE_SIZE && step.n <= MAX_DOUBLE_SIZE, id);
      assert.ok(step.n >= last.n, id);
      assert.ok(DIFFICULTY_NAMES.indexOf(step.difficulty) >= DIFFICULTY_NAMES.indexOf(last.difficulty) || step.n > last.n, id);
      last = step;
    }
    assert.ok(ladder.length >= 3, id);
    assert.equal(last.n, options.maxSize, id);
    for (let s = 1; s <= ladder.length + 3; s++) assert.equal(stageSpec(s, options).k, 2, id);
  }
  assert.deepEqual(buildLadder({ mode: 'double' }).map((s) => `${s.n} ${s.difficulty}`), ['8 easy', '8 medium', '9 medium', '9 hard', '10 hard', '11 hard']);
});

test('a cap the mode does not offer moves to the nearest one', () => {
  const cap = (maxSize) => normalizeOptions({ mode: 'double', maxSize }).maxSize;
  assert.deepEqual([8, 9, 10, 11, 12, undefined, 'silly'].map(cap), [9, 9, 10, 11, 11, 11, 11]);
  assert.deepEqual(MAX_SIZES.map((maxSize) => normalizeOptions({ maxSize }).maxSize), MAX_SIZES);
  assert.deepEqual(normalizeOptions({ mode: 'double' }), DOUBLE_DEFAULT_OPTIONS);
  assert.equal(normalizeOptions({ mode: 'silly' }).mode, 'single');
});

test('the Double Up clock allows 1.5 times as long per cell and shrinks the same way', () => {
  assert.equal(stageSpec(1, { mode: 'double' }).timeLimitMs, 8 * 60000);
  for (const options of doubles) {
    const { perCellMs, shrink } = CLOCKS[options.clock];
    const top = buildLadder(options).length;
    for (let s = 1; s <= top; s++) {
      const { n, timeLimitMs } = stageSpec(s, options);
      assert.equal(timeLimitMs, n * n * perCellMs * 1.5);
    }
    assert.equal(stageSpec(top + 1, options).timeLimitMs, Math.max(MIN_LIMIT_MS, Math.round(options.maxSize ** 2 * perCellMs * 1.5 * shrink)));
    assert.equal(stageSpec(100, options).timeLimitMs, MIN_LIMIT_MS);
  }
});

test('classic keys are unchanged, Double Up keys are distinct, and all of them round-trip', () => {
  const classic = Object.keys(RAMPS).flatMap((ramp) => MAX_SIZES.flatMap((maxSize) => Object.keys(CLOCKS).map((clock) => ({ maxSize, ramp, clock }))));
  for (const o of classic) {
    const expected = o.maxSize === 12 && o.ramp === 'normal' && o.clock === 'normal' ? 'default' : `${o.maxSize}-${o.ramp}-${o.clock}`;
    assert.equal(optionsKey(o), expected, 'options saved without a mode are classic');
    assert.equal(optionsKey({ ...o, mode: 'single' }), expected);
    assert.deepEqual(optionsFromKey(expected), { mode: 'single', ...o });
  }
  assert.equal(optionsKey({ mode: 'double' }), 'double');
  assert.equal(optionsKey({ mode: 'double', maxSize: 9, ramp: 'steep', clock: 'tight' }), 'double-9-steep-tight');
  for (const o of doubles) assert.deepEqual(optionsFromKey(optionsKey(o)), o);
  assert.equal(new Set([...classic, ...doubles].map(optionsKey)).size, classic.length + doubles.length);
});

test('each ladder records its own runs, and Double Up never touches the original best', () => {
  const run = (options, stage) => ({ ...newRun(options), stage, totalMs: stage * 1000 });
  let stats = recordClimb({}, run(undefined, 4));
  const { climb } = stats;
  assert.deepEqual(climb, { runs: 1, bestStage: 4, bestStageMs: 4000 });
  for (const o of doubles) stats = recordClimb(stats, run(o, 7));
  stats = recordClimb(stats, run({ maxSize: 9 }, 2));
  assert.equal(stats.climb, climb);
  assert.equal(Object.keys(stats.climbs).length, doubles.length + 1);
  assert.equal(climbStatsFor(stats, 'double').bestStage, 7);
  assert.equal(climbStatsFor(stats, '9-normal-normal').bestStage, 2);
  assert.equal(climbStatsFor(stats, 'default'), climb);
  stats = recordClimb(stats, { stage: 5, totalMs: 1, options: { maxSize: 12, ramp: 'normal', clock: 'normal' } });
  assert.equal(stats.climb.bestStage, 5, 'a run saved without a mode is classic');
});

test('a puzzle made ahead only fits the ladder and stage it was made for', () => {
  const slot = { key: optionsKey(DEFAULT_OPTIONS), stage: 2 };
  assert.ok(fitsStage(slot, DEFAULT_OPTIONS, 2));
  assert.ok(fitsStage(slot, { maxSize: 12, ramp: 'normal', clock: 'normal' }, 2));
  assert.ok(!fitsStage(slot, DEFAULT_OPTIONS, 3));
  assert.ok(!fitsStage(slot, { mode: 'double' }, 2), 'a classic board in a Double Up climb');
  assert.ok(!fitsStage(slot, { ramp: 'steep' }, 2), 'a board from another custom ladder');
  assert.ok(!fitsStage(null, DEFAULT_OPTIONS, 2));
});

test('ladder names tell the modes apart', () => {
  assert.equal(ladderLabel('default'), 'Standard ladder');
  assert.equal(ladderLabel('double'), 'Double Up standard ladder');
  assert.equal(ladderLabel('9-steep-tight'), 'Up to 9 × 9, steep ramp, tight clock');
  assert.equal(ladderLabel('double-9-steep-tight'), 'Double Up, up to 9 × 9, steep ramp, tight clock');
  assert.equal(describeOptions({ maxSize: 9 }), 'up to 9 × 9, normal ramp, normal clock');
});
