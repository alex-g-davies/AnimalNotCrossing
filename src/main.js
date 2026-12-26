// Wiring: owns the current game, settings, the worker and persistence.

import { MODES, RANDOM, resolveChoice, resolveSpec, sizesFor, specMatches } from './core/spec.js';
import { compareTime, recordAbandon, recordResult as recordStats, streaks } from './core/stats.js';
import {
  DEFAULT_OPTIONS as CLIMB_DEFAULTS, clearStage, climbStatsFor, describeOptions, fitsStage, isStandard, maxSizesFor, newRun, normalizeOptions, optionsKey, recordClimb, stageSpec,
} from './core/climb.js';
import { randomSeed } from './core/rng.js';
import * as game from './core/game.js';
import { hintFor } from './core/hints.js';
import { dailySpec, liveStreak, recordDailySolve } from './core/daily.js';
import { LOSS_MESSAGES, WIN_MESSAGES, fillAnimal, nextMessage } from './messages.js';
import { KEYS, dumpAll, load, remove, requestPersistence, restoreAll, save } from './store/storage.js';
import { ANIMALS, DEFAULT_ANIMAL, DEFAULT_FESTIVE_ANIMAL, PAW_SVG, animalFor, animalIds } from './ui/animals.js';
import { PIXEL_PAW } from './ui/animals-pixel.js';
import { backdropMarkup } from './ui/backdrop.js';
import { DEFAULT_PALETTE, FESTIVE_PALETTE, PALETTES, applyPalette } from './ui/palettes.js';
import { createBoard } from './ui/board.js';
import { confetti, formatTime, hideEnd, hideHint, showEnd, showHint, showLoading } from './ui/screens.js';
import {
  bindBar, bindMenu, bindStats, bindTrophies, closeMenu, openTrophies, createTimer, openMenu, openStats, renderMistakes, renderStats, setAnimalOptions, setClimbInfo, setClimbMaxOptions, setSizeOptions, setSubtitle, setUndoEnabled, syncMenu,
} from './ui/controls.js';
import { statsPageHtml } from './ui/statspage.js';
import { trophyLine, trophyPageHtml } from './ui/trophies.js';
import { awardClimb, awardMilestones, backfill } from './core/trophies.js';

const LINE_WEIGHTS = ['fine', 'normal', 'bold', 'heavy'];

const DEFAULT_SETTINGS = {
  n: 8,
  difficulty: 'medium',
  mode: 'single', // 'single' (one animal per line) or 'double' (Double Up: two)
  tapMode: 'hold',
  autoMark: false,
  relaxed: false,
  timer: false,
  animal: DEFAULT_ANIMAL,
  festiveAnimal: DEFAULT_FESTIVE_ANIMAL, // the pick while the Christmas colours are on
  theme: 'auto',
  style: 'normal', // 'normal' or 'valley' (the pixel look)
  palette: DEFAULT_PALETTE,
  randomPalettes: Object.keys(PALETTES), // the subset "random" picks from
  lines: 'normal',
  // Advanced: the climb ladder (see core/climb.js).
  climbMax: CLIMB_DEFAULTS.maxSize,
  climbMaxDouble: null, // the pick for Double Up climbs; until there is one, climbMax held to 9 to 11
  climbRamp: CLIMB_DEFAULTS.ramp,
  climbClock: CLIMB_DEFAULTS.clock,
};

const settings = { ...DEFAULT_SETTINGS, ...(load(KEYS.settings, {}) || {}) };
if (settings.tapMode === 'mark-first' || settings.tapMode === 'animal-first') settings.tapMode = 'hold';

// Look settings can be previewed from the URL (?style=valley&animal=cow&theme=dark)
// without being saved; handy for sharing a look and for screenshots.
const params = new URLSearchParams(location.search);
for (const key of ['style', 'palette', 'animal', 'theme', 'lines', 'mode']) if (params.has(key)) settings[key] = params.get(key);
if (params.has('animal') && ANIMALS[params.get('animal')] && ANIMALS[params.get('animal')].festive) settings.festiveAnimal = params.get('animal');
// Until Nov 2026 "Valley" was a palette that also switched the whole look. It
// is now the Valley style plus the "Farm" colours; old saves are mapped.
if (settings.palette === 'valley') {
  settings.style = 'valley';
  settings.palette = 'farm';
}
if (Array.isArray(settings.randomPalettes)) settings.randomPalettes = settings.randomPalettes.map((id) => (id === 'valley' ? 'farm' : id));
let current = null; // game state
let hint = null; // { tier, data }
let nextPuzzle = null; // a pre-generated puzzle waiting for "New"
let pending = null; // { n, difficulty, promise } while one is being generated
let climb = load(KEYS.climb) || null; // active climb run { stage, totalMs, options }
if (climb) climb.options = normalizeOptions(climb.options); // older runs have no options, or none for the mode
// Both are tied to a ladder as well as a stage: see fitsStage in core/climb.js.
let climbNext = null; // { key, stage, puzzle } pre-generated for the next stage
let climbPending = null; // { key, stage } while one is being generated
let climbStarting = null; // the run whose current stage is being generated

const board = createBoard(document.getElementById('board'));
const timer = createTimer(document.getElementById('timer'), formatTime);

// --- Theme and palette -----------------------------------------------------

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function isDark() {
  return settings.theme === 'dark' || (settings.theme === 'auto' && darkQuery.matches);
}
// Animal and palette may be set to 'random': the concrete pick is made when a
// game starts and stored on it as `look`, so it stays put for that puzzle.
function pickLook() {
  const palette = resolveChoice(settings.palette, enabledPalettes());
  const fest = palette === FESTIVE_PALETTE;
  return { animal: resolveChoice(animalChoice(fest), animalIds(fest)), palette };
}
// The Christmas colours bring their own animal set, with its own pick.
function festive() {
  return activePalette() === FESTIVE_PALETTE;
}
function animalChoice(fest = festive()) {
  return fest ? settings.festiveAnimal : settings.animal;
}
function activeAnimal() {
  const fest = festive();
  const choice = animalChoice(fest);
  const id = choice === RANDOM ? current && current.look && current.look.animal : choice;
  return animalFor(id, fest);
}
// With colours on "random", only the ticked palettes are picked (all, if none are).
function enabledPalettes() {
  const ids = (Array.isArray(settings.randomPalettes) ? settings.randomPalettes : []).filter((id) => id in PALETTES);
  return ids.length ? ids : Object.keys(PALETTES);
}
function activePalette() {
  let id = settings.palette === RANDOM ? current && current.look && current.look.palette : settings.palette;
  if (id === 'valley') id = 'farm'; // games saved before the style toggle
  return id in PALETTES ? id : DEFAULT_PALETTE;
}
// The Valley style uses the pixel-style portraits, paw and backdrop.
function pixelLook() {
  return settings.style === 'valley';
}
function animalSvg(id = activeAnimal()) {
  const key = id in ANIMALS ? id : DEFAULT_ANIMAL;
  return pixelLook() ? ANIMALS[key].valleyMarkup : ANIMALS[key].markup;
}
function pawSvg() {
  return pixelLook() ? PIXEL_PAW : PAW_SVG;
}
function applyLook() {
  const palette = activePalette();
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.style = pixelLook() ? 'valley' : 'normal';
  document.documentElement.dataset.palette = palette;
  document.documentElement.dataset.lines = LINE_WEIGHTS.includes(settings.lines) ? settings.lines : 'normal';
  applyPalette(palette, isDark());
  applyBackdrop(palette, pixelLook() ? 'valley' : 'normal');
  setAnimalOptions(animalIds(festive()).map((id) => [id, ANIMALS[id]]), animalChoice());
  board.setAnimal(animalSvg());
  if (current) renderMistakes(game.mistakesLeft(current), current.mistakeLimit, pawSvg());
}
let backdropFor = null;
function applyBackdrop(palette, style) {
  const key = `${style}:${palette}`;
  if (backdropFor === key) return;
  backdropFor = key;
  document.getElementById('backdrop').innerHTML = backdropMarkup(palette, style);
}
darkQuery.addEventListener('change', applyLook);

// --- Worker ----------------------------------------------------------------

const worker = new Worker(new URL('./worker/generate.worker.js', import.meta.url), { type: 'module' });
const waiting = new Map();
let nextId = 1;
worker.onmessage = (event) => {
  const { id, puzzle, error } = event.data;
  const entry = waiting.get(id);
  if (!entry) return;
  waiting.delete(id);
  if (error) entry.reject(new Error(error));
  else entry.resolve(puzzle);
};

function freshSeed() {
  const played = new Set(load(KEYS.seeds, []) || []);
  let seed = randomSeed();
  while (played.has(seed)) seed = randomSeed();
  return seed;
}

function generate(n, difficulty, seed = freshSeed(), k = 1) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, n, seed, difficulty, k });
  });
}

// Keeps one puzzle ready that satisfies the current size and difficulty
// settings. With a setting on "random" the pick is made here, once per puzzle.
async function prepareNext() {
  if (nextPuzzle && specMatches(settings, nextPuzzle)) return;
  if (pending && specMatches(settings, pending)) return;
  const spec = resolveSpec(settings);
  const promise = generate(spec.n, spec.difficulty, freshSeed(), spec.k);
  pending = { ...spec, promise };
  try {
    const puzzle = await promise;
    if (pending && pending.promise === promise) nextPuzzle = puzzle;
  } catch (error) {
    console.error('generation failed', error);
  } finally {
    if (pending && pending.promise === promise) pending = null;
  }
}

async function takePuzzle() {
  if (nextPuzzle && specMatches(settings, nextPuzzle)) {
    const puzzle = nextPuzzle;
    nextPuzzle = null;
    return puzzle;
  }
  nextPuzzle = null;
  showLoading(true);
  try {
    let puzzle;
    if (pending && specMatches(settings, pending)) puzzle = await pending.promise;
    else {
      const spec = resolveSpec(settings);
      puzzle = await generate(spec.n, spec.difficulty, freshSeed(), spec.k);
    }
    if (nextPuzzle === puzzle) nextPuzzle = null;
    return puzzle;
  } finally {
    showLoading(false);
  }
}

// --- Game lifecycle --------------------------------------------------------

function gameSettings() {
  return { tapMode: settings.tapMode, autoMark: settings.autoMark, relaxed: settings.relaxed };
}

function startGame(puzzle, saved = null) {
  if (saved) current = saved;
  else {
    // Climb stages ignore the relaxed setting and run against the clock.
    const forGame = puzzle.climb ? { ...gameSettings(), relaxed: false } : gameSettings();
    current = { ...game.newGame(puzzle, forGame), look: pickLook() };
    if (puzzle.climb) current.timeLimitMs = stageSpec(puzzle.climb, climb && climb.options).timeLimitMs;
  }
  hint = null;
  hideHint();
  hideEnd();
  board.setPuzzle(puzzle, { onTap, onHold, onDragStart, onDragEnter, onDragEnd });
  showTip();
  applyLook();
  setSubtitle(subtitleFor(puzzle));
  timer.show(settings.timer || Boolean(puzzle.climb));
  timer.start(current.elapsedMs, puzzle.climb ? { limitMs: current.timeLimitMs, onExpire } : {});
  render();
  rememberSeed(puzzle.seed);
  persist();
  if (puzzle.climb) prepareClimbNext(puzzle.climb + 1);
  else prepareNext();
}

function subtitleFor(puzzle) {
  if (puzzle.daily) return `Daily · ${puzzle.daily}`;
  const base = `${puzzle.n} × ${puzzle.n} · ${capital(puzzle.difficulty)}${puzzle.k === 2 ? ' · Double Up' : ''}`;
  return puzzle.climb ? `Stage ${puzzle.climb} · ${base}` : base;
}

function onExpire() {
  if (!current || current.status !== 'playing') return;
  current = game.timeOut(current);
  render();
  persist();
  finish();
}

// Walking away from a puzzle after making a move ends the win streak, and
// walking away from a climb ends the run.
function leaveCurrent() {
  if (current && current.puzzle.climb) endClimbRun();
  if (!current || current.status !== 'playing' || current.history.length === 0) return;
  save(KEYS.stats, recordAbandon(load(KEYS.stats, {}) || {}, current.puzzle));
}

async function startNew() {
  timer.pause();
  leaveCurrent();
  const puzzle = await takePuzzle();
  startGame(puzzle);
}

// --- Climb mode ------------------------------------------------------------

async function startClimb() {
  closeMenu();
  if (climb && current && current.puzzle.climb) {
    // The run goes on with its own ladder, whatever the settings say now.
    const inPlay = current.puzzle.climb === climb.stage && current.status === 'playing';
    if (!inPlay) await startClimbStage(); // between stages
    return;
  }
  timer.pause();
  leaveCurrent();
  climb = newRun(climbOptions());
  save(KEYS.climb, climb);
  await startClimbStage();
}

// The ladder the settings ask for, in the chosen mode unless told otherwise.
function climbOptions(mode = settings.mode) {
  const maxSize = (mode === 'double' && settings.climbMaxDouble) || settings.climbMax;
  return normalizeOptions({ mode, maxSize, ramp: settings.climbRamp, clock: settings.climbClock });
}

function startClimbLabel() {
  return climbOptions().mode === 'double' ? 'Start a Double Up climb' : 'Start a climb';
}

// The parts of the menu that depend on the mode, the ladder and the run.
function syncClimbMenu() {
  const { mode, maxSize } = climbOptions();
  setClimbMaxOptions(maxSizesFor(mode), maxSize);
  setClimbInfo(climb ? 'Continue the climb' : startClimbLabel(), climbText());
}

async function startClimbStage() {
  if (!climb || climbStarting === climb) return;
  const run = climb;
  const spec = stageSpec(run.stage, run.options);
  let puzzle;
  if (fitsStage(climbNext, run.options, run.stage)) puzzle = climbNext.puzzle;
  else {
    showLoading(true);
    climbStarting = run;
    try {
      puzzle = await generate(spec.n, spec.difficulty, freshSeed(), spec.k);
    } catch (error) {
      console.error('climb generation failed', error);
      return;
    } finally {
      showLoading(false);
      if (climbStarting === run) climbStarting = null;
    }
    if (climb !== run) return; // that run ended, or moved on, while this was generating
  }
  climbNext = null;
  puzzle.climb = run.stage;
  startGame(puzzle);
}

async function prepareClimbNext(stage) {
  if (!climb) return;
  const { options } = climb;
  if (fitsStage(climbNext, options, stage) || fitsStage(climbPending, options, stage)) return;
  const slot = { key: optionsKey(options), stage };
  climbPending = slot;
  const spec = stageSpec(stage, options);
  try {
    const puzzle = await generate(spec.n, spec.difficulty, freshSeed(), spec.k);
    if (climbPending === slot) climbNext = { ...slot, puzzle };
  } catch (error) {
    console.error('climb generation failed', error);
  } finally {
    if (climbPending === slot) climbPending = null;
  }
}

// The run is over: failed, timed out, or walked away from.
function endClimbRun() {
  if (!climb) return;
  save(KEYS.stats, recordClimb(load(KEYS.stats, {}) || {}, climb));
  climb = null;
  climbNext = null;
  remove(KEYS.climb);
}

function climbText() {
  const options = climb ? climb.options : climbOptions();
  const c = climbStatsFor(load(KEYS.stats, {}) || {}, optionsKey(options));
  const live = climb ? `On stage ${climb.stage} now. ` : '';
  const standard = options.mode === 'double' ? ' Double Up standard ladder.' : '';
  const ladder = isStandard(options) ? standard : ` Custom ladder: ${describeOptions(options)}.`;
  if (!c) return `${live}Puzzles get bigger and harder, each against the clock. How far can you get?${ladder}`;
  return `${live}Best: stage ${c.bestStage} · ${c.runs} run${c.runs === 1 ? '' : 's'}.${ladder}`;
}

// Today's puzzle: same board for everyone that day, tracked as a streak.
async function startDaily() {
  const spec = dailySpec();
  closeMenu();
  if (current && current.puzzle.daily === spec.key) return;
  timer.pause();
  leaveCurrent();
  showLoading(true);
  try {
    const puzzle = await generate(spec.n, spec.difficulty, spec.seed);
    puzzle.daily = spec.key;
    startGame(puzzle);
  } catch (error) {
    console.error('daily generation failed', error);
  } finally {
    showLoading(false);
  }
}

function dailyStreakText() {
  const stats = load(KEYS.stats, {}) || {};
  const today = dailySpec().key;
  const live = liveStreak(stats.daily, today);
  const best = stats.daily ? stats.daily.best : 0;
  const done = stats.daily && stats.daily.last === today;
  return `${done ? 'Solved today. ' : ''}Daily streak: ${live} day${live === 1 ? '' : 's'} · Best: ${best}`;
}

function render() {
  let hintView = null;
  if (hint && hint.data.kind === 'deduction') hintView = { area: hint.data.area, move: hint.tier >= 3 ? hint.data.move : null };
  else if (hint && hint.data.kind === 'mistake') hintView = { area: hint.data.cells, move: null };
  board.render({
    board: current.board,
    conflicts: game.conflicts(current),
    wrong: game.wrongAnimals(current),
    hint: hintView,
  });
  renderMistakes(game.mistakesLeft(current), current.mistakeLimit, pawSvg());
  setUndoEnabled(current.status === 'playing' && current.history.length > 0);
}

function onTap(r, c) {
  applyMove(game.tap, r, c);
}

function onHold(r, c) {
  applyMove(game.hold, r, c);
}

// Drag-painting: the stroke paints X marks if it starts on an empty cell and
// erases them if it starts on an X. Rebuilt from the pre-drag state on every
// new cell so the whole stroke is one undo step.
let drag = null; // { base, cells, value }

function onDragStart(r, c) {
  if (!current || current.status !== 'playing') return false;
  const start = current.board[r][c];
  if (start === 2) return false; // never drag from an animal
  drag = { base: current, cells: [[r, c]], value: start === 1 ? 0 : 1 };
  clearHint();
  hideTip();
  paintDrag();
  return true;
}

function onDragEnter(r, c) {
  if (!drag) return;
  drag.cells.push([r, c]);
  paintDrag();
}

function paintDrag() {
  current = game.setCells(drag.base, drag.cells, drag.value);
  render();
}

function onDragEnd() {
  if (!drag) return;
  drag = null;
  persist();
}

function applyMove(move, r, c) {
  if (!current || current.status !== 'playing') return;
  const before = current;
  current = move(current, r, c);
  if (current === before) return;
  hideTip();
  const last = current.history[current.history.length - 1];
  if (last && last.mistake) board.shake(r, c);
  clearHint();
  render();
  persist();
  if (current.status !== 'playing') finish();
}

function onUndo() {
  if (!current) return;
  current = game.undo(current);
  clearHint();
  render();
  persist();
}

// Shown on the first few puzzles until the player has placed an animal by holding.
function showTip() {
  if (settings.tapMode !== 'hold' || (load(KEYS.settings, {}) || {}).tipDone) return;
  const animal = ANIMALS[activeAnimal()];
  const tip = document.getElementById('tip');
  tip.textContent = `Tap for an X, drag to X a whole run. Press and hold to place a ${animal.name}.`;
  tip.hidden = false;
}

function hideTip() {
  const tip = document.getElementById('tip');
  if (tip.hidden) return;
  if (current && current.history.some((h) => h.after === 2)) {
    tip.hidden = true;
    settings.tipDone = true;
    save(KEYS.settings, settings);
  }
}

function clearHint() {
  if (!hint) return;
  hint = null;
  hideHint();
}

function onHint() {
  if (!current || current.status !== 'playing') return;
  const animal = ANIMALS[activeAnimal()];
  if (!hint) {
    const data = hintFor(current.puzzle, current.board, { animal: animal.name });
    hint = { tier: 1, data };
    current = game.countHint(current);
  } else if (hint.tier < 3) {
    hint = { ...hint, tier: hint.tier + 1 };
  }
  const { data, tier } = hint;
  if (data.kind === 'mistake' || data.kind === 'stuck') showHint(data.text);
  else if (tier === 1) showHint('Look at the highlighted cells. Tap hint again for the idea, and once more for the move.');
  else showHint(data.text);
  render();
  persist();
}

function finish() {
  timer.pause();
  current = game.setElapsed(current, timer.elapsed());
  const won = current.status === 'won';
  const comparison = compareTime(load(KEYS.stats, {}) || {}, current.puzzle, current.elapsedMs);
  const { streak } = streaks(recordResult(won));
  const statText = statTextFor(won, comparison, current.puzzle);
  const animal = ANIMALS[activeAnimal()];
  const cycles = load(KEYS.cycles, {}) || {};
  const list = won ? WIN_MESSAGES : LOSS_MESSAGES;
  const picked = nextMessage(list, cycles[won ? 'win' : 'loss'], Math.random);
  cycles[won ? 'win' : 'loss'] = picked.cycle;
  save(KEYS.cycles, cycles);
  if (!won) current = game.reveal(current);
  else confetti();
  render();
  persist();
  const message = fillAnimal(picked.message, animal.name, animal.plural);
  if (current.puzzle.climb && climb) return finishClimb(won, message, statText);
  showEnd({
    status: current.status,
    title: won ? 'Solved!' : 'Out of paws',
    message,
    timeText: won ? `Time: ${formatTime(current.elapsedMs)} · Streak: ${streak}` : 'Here is how it fits together.',
    statText: withTrophies(statText, earnedNow),
    artSvg: animalSvg(),
    onNext: startNew,
    onLook: () => hideEnd(),
  });
}

// One line under the time: how this game compares with earlier ones at the
// same size and difficulty.
function statTextFor(won, c, puzzle) {
  const combo = `${puzzle.n} × ${puzzle.n} ${capital(puzzle.difficulty)}${puzzle.k === 2 ? ' Double Up' : ''}`;
  if (!won) return c.solved ? `Won ${c.solved} of ${c.solved + c.lost + 1} at ${combo}.` : '';
  if (c.count === 0) return `Your first ${combo} win.`;
  const avg = c.pct > 0 ? `${c.pct}% faster than your average` : c.pct < 0 ? `${-c.pct}% slower than your average` : 'right on your average';
  return c.newBest ? `New best for ${combo}, ${avg}.` : `${capital(avg)} for ${combo}.`;
}

function finishClimb(won, message, statText) {
  const stage = current.puzzle.climb;
  if (won) {
    climb = clearStage(climb, current.elapsedMs);
    save(KEYS.climb, climb);
    const awarded = awardClimb(load(KEYS.stats, {}) || {}, optionsKey(climb.options), climb, trophyLook(), dailySpec().key);
    if (awarded.earned.length) save(KEYS.stats, awarded.stats);
    statText = withTrophies(statText, [...earnedNow, ...awarded.earned]);
    earnedNow = [];
    const next = stageSpec(climb.stage, climb.options);
    showEnd({
      status: 'won',
      title: `Stage ${stage} cleared!`,
      message,
      timeText: `Time: ${formatTime(current.elapsedMs)} · Next: ${next.n} × ${next.n} ${capital(next.difficulty)}${next.k === 2 ? ' Double Up' : ''} in ${formatTime(next.timeLimitMs)}`,
      statText,
      artSvg: animalSvg(),
      nextLabel: 'Next stage',
      onNext: startClimbStage,
      onLook: () => hideEnd(),
    });
    return;
  }
  const reached = climb.stage;
  const { options } = climb;
  const key = optionsKey(options);
  endClimbRun();
  const best = (climbStatsFor(load(KEYS.stats, {}) || {}, key) || {}).bestStage || reached;
  showEnd({
    status: 'lost',
    title: current.lostBy === 'time' ? 'Time is up' : 'Out of paws',
    message,
    timeText: `${options.mode === 'double' ? 'Double Up climb: you' : 'You'} reached stage ${reached} · Best: stage ${best}`,
    statText: trophyLine(earnedNow, formatTime),
    artSvg: animalSvg(),
    // The next run follows the settings, so say so if that is now another mode.
    nextLabel: climbOptions().mode === options.mode ? 'Climb again' : startClimbLabel(),
    onNext: startClimb,
    onLook: () => hideEnd(),
  });
}

// --- Persistence -----------------------------------------------------------

function persist() {
  if (!current) return;
  save(KEYS.game, { ...current, elapsedMs: timer.elapsed() });
}

function rememberSeed(seed) {
  const seeds = load(KEYS.seeds, []) || [];
  if (seeds.includes(seed)) return;
  seeds.push(seed);
  save(KEYS.seeds, seeds.slice(-3000));
}

function recordResult(won) {
  let stats = recordStats(load(KEYS.stats, {}) || {}, current.puzzle, won, current.elapsedMs);
  if (won && current.puzzle.daily) stats = { ...stats, daily: recordDailySolve(stats.daily, current.puzzle.daily) };
  const awarded = awardMilestones(stats, trophyLook(), dailySpec().key);
  stats = awarded.stats;
  earnedNow = awarded.earned;
  save(KEYS.stats, stats);
  return stats;
}

// Trophies earned by the game that just ended, for the end card.
let earnedNow = [];

// What a trophy remembers about the game that earned it.
function trophyLook() {
  return { animal: activeAnimal(), style: pixelLook() ? 'valley' : 'normal', palette: activePalette() };
}

function withTrophies(statText, earned) {
  return [statText, trophyLine(earned, formatTime)].filter(Boolean).join(' ');
}

function exportData() {
  const payload = { app: 'animal-not-crossing', version: 1, exportedAt: new Date().toISOString(), data: dumpAll() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const name = `animal-not-crossing-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Animal Not Crossing backup' }).catch(() => downloadBlob(blob, name));
  } else {
    downloadBlob(blob, name);
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importData(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || parsed.app !== 'animal-not-crossing' || typeof parsed.data !== 'object') throw new Error('not a backup file');
    restoreAll(parsed.data);
    location.reload();
  } catch (error) {
    alert(`Could not import that file: ${error.message}`);
  }
}

// --- Menu ------------------------------------------------------------------

function onSettingChange(key, value) {
  if (key === 'animal' && festive()) key = 'festiveAnimal'; // the select shows the festive set
  // A Double Up pick is kept apart, so the classic cap (up to 12) survives it.
  if (key === 'climbMax' && climbOptions().mode === 'double') key = 'climbMaxDouble';
  settings[key] = value;
  save(KEYS.settings, settings);
  if (key === 'palette' || key === 'animal' || key === 'festiveAnimal') {
    if (current) current = { ...current, look: pickLook() };
    persist();
  }
  if (key === 'randomPalettes' && current && settings.palette === RANDOM && !enabledPalettes().includes(activePalette())) {
    current = { ...current, look: pickLook() };
    persist();
    applyLook();
  }
  if (['theme', 'style', 'palette', 'animal', 'festiveAnimal', 'lines'].includes(key)) applyLook();
  if (key === 'timer') timer.show(value || Boolean(current && current.puzzle.climb));
  if ((key === 'tapMode' || key === 'autoMark' || key === 'relaxed') && current) {
    current = { ...current, settings: { ...current.settings, ...gameSettings() } };
    if (key === 'relaxed') {
      const limit = value && !current.puzzle.climb ? Infinity : game.MISTAKE_LIMITS[current.puzzle.difficulty];
      current = { ...current, mistakeLimit: limit };
      if (current.status === 'playing' && current.mistakes >= limit) current = { ...current, status: 'lost' };
    }
    render();
    persist();
    if (current.status !== 'playing') finish();
  }
  if (key === 'n' || key === 'difficulty' || key === 'mode') {
    if (key === 'mode') setSizeOptions(sizesFor(settings.mode), settings.n);
    if (nextPuzzle && !specMatches(settings, nextPuzzle)) nextPuzzle = null;
    prepareNext();
  }
  if (['mode', 'climbMax', 'climbMaxDouble', 'climbRamp', 'climbClock'].includes(key)) syncClimbMenu();
}

// --- Boot ------------------------------------------------------------------

function capital(text) {
  return text[0].toUpperCase() + text.slice(1);
}

bindBar({
  onUndo,
  onHint,
  onNew: startNew,
  onMenu: () => {
    document.getElementById('daily-streak').textContent = dailyStreakText();
    syncClimbMenu();
    syncMenu(settings);
    openMenu();
  },
});

bindMenu({
  settings,
  sizes: sizesFor(settings.mode),
  modes: Object.entries(MODES),
  animals: animalIds(false).map((id) => [id, ANIMALS[id]]),
  palettes: Object.entries(PALETTES),
  onChange: onSettingChange,
  onClose: closeMenu,
  onExport: exportData,
  onImport: importData,
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    timer.pause();
    persist();
  } else if (current && current.status === 'playing') {
    timer.resume();
  }
});

bindTrophies({
  onOpen: () => {
    closeMenu();
    openTrophies(trophyPageHtml(load(KEYS.stats, {}) || {}, { formatTime, style: pixelLook() ? 'valley' : 'normal' }));
  },
});

bindStats({
  onOpen: () => {
    renderStats(statsPageHtml(load(KEYS.stats, {}) || {}, { today: dailySpec().key, formatTime }));
    closeMenu();
    openStats();
  },
});

document.getElementById('btn-daily').addEventListener('click', startDaily);
document.getElementById('btn-climb').addEventListener('click', startClimb);

applyLook();
requestPersistence();
{
  // Award trophies for anything reached before the trophy case existed.
  const stats = load(KEYS.stats, null);
  const filled = backfill(stats);
  if (stats && filled !== stats) save(KEYS.stats, filled);
}

const saved = load(KEYS.game);
if (saved && saved.status === 'playing' && saved.puzzle && saved.board) {
  // JSON turns Infinity into null; restore it for relaxed games.
  if (saved.puzzle.climb && !climb) climb = { stage: saved.puzzle.climb, totalMs: 0, options: climbOptions(saved.puzzle.k === 2 ? 'double' : 'single') };
  startGame(saved.puzzle, { ...saved, mistakeLimit: saved.mistakeLimit === null ? Infinity : saved.mistakeLimit });
} else if (climb) {
  startClimbStage(); // closed between stages
} else {
  startNew();
}

// Offline: the service worker precaches every file. Registered last so it
// never delays the first puzzle.
//
// Updates: a new worker installs in the background and takes control
// (skipWaiting + clients.claim in sw.js). The page that is already open would
// keep running the old modules, and a home-screen app on iOS resumes rather
// than reloads, so we reload once ourselves when control changes. The game
// is saved after every move, so nothing is lost. We also check for updates
// whenever the app returns to the foreground.
if ('serviceWorker' in navigator) {
  // On the very first visit the worker claims the page too; that is not an update.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return;
    reloading = true;
    persist();
    location.reload();
  });
  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register(new URL('./sw.js', document.baseURI));
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) registration.update().catch(() => {});
      });
    } catch (error) {
      console.warn('service worker failed', error);
    }
  });
}
