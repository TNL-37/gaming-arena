import { createSeededRng } from './seededRng.js';
import { PATH_DOOM_GOAL, PATH_DOOM_START_WORDS, PATH_DOOM_WORD_SET } from './wordLists.js';

export const PATH_DOOM_LENGTH = 4;
export const PATH_DOOM_TARGET = PATH_DOOM_GOAL;
export const PATH_DOOM_MIN_STEPS = 3;
export const PATH_DOOM_MAX_STEPS = 6;
export const PATH_DOOM_EXTRA_ATTEMPTS = 4;

const IST_OFFSET_MS = 330 * 60 * 1000;

export function getTodayDateKey(date = new Date()) {
  const ms = date instanceof Date ? date.getTime() : Number(date);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function normalizeLadderWord(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isOneLetterApart(aRaw, bRaw) {
  const a = normalizeLadderWord(aRaw);
  const b = normalizeLadderWord(bRaw);
  if (a.length !== PATH_DOOM_LENGTH || b.length !== PATH_DOOM_LENGTH) return false;
  let diffs = 0;
  for (let i = 0; i < PATH_DOOM_LENGTH; i++) {
    if (a[i] !== b[i]) diffs++;
    if (diffs > 1) return false;
  }
  return diffs === 1;
}

export function getChangedLetterIndex(prevRaw, nextRaw) {
  const a = normalizeLadderWord(prevRaw);
  const b = normalizeLadderWord(nextRaw);
  for (let i = 0; i < PATH_DOOM_LENGTH; i++) {
    if (a[i] !== b[i]) return i;
  }
  return -1;
}

let cachedGraph = null;

function buildDoomGraph() {
  if (cachedGraph) return cachedGraph;
  const dist = new Map();
  const nextTowardGoal = new Map();
  const queue = [PATH_DOOM_GOAL];
  dist.set(PATH_DOOM_GOAL, 0);
  nextTowardGoal.set(PATH_DOOM_GOAL, null);

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    const currDist = dist.get(curr);
    for (let i = 0; i < PATH_DOOM_LENGTH; i++) {
      for (let code = 97; code <= 122; code++) {
        const ch = String.fromCharCode(code);
        if (curr[i] === ch) continue;
        const cand = curr.slice(0, i) + ch + curr.slice(i + 1);
        if (!PATH_DOOM_WORD_SET.has(cand) || dist.has(cand)) continue;
        dist.set(cand, currDist + 1);
        nextTowardGoal.set(cand, curr);
        queue.push(cand);
      }
    }
  }

  const startWords = PATH_DOOM_START_WORDS.filter((w) => {
    const d = dist.get(w);
    return typeof d === 'number' && d >= PATH_DOOM_MIN_STEPS && d <= PATH_DOOM_MAX_STEPS;
  }).sort();

  cachedGraph = { dist, nextTowardGoal, startWords };
  return cachedGraph;
}

export function getPathToDoomStarts() {
  return [...buildDoomGraph().startWords];
}

export function getShortestPathToDoom(startRaw) {
  const start = normalizeLadderWord(startRaw);
  const { dist, nextTowardGoal } = buildDoomGraph();
  if (!dist.has(start)) return null;
  const path = [];
  let curr = start;
  while (curr) {
    path.push(curr);
    curr = nextTowardGoal.get(curr);
  }
  return path;
}

export function getPathToDoomDistance(wordRaw) {
  const w = normalizeLadderWord(wordRaw);
  const d = buildDoomGraph().dist.get(w);
  return typeof d === 'number' ? d : -1;
}

export function pickPathToDoomPuzzle(mode = 'simple', seed = '', dateKey = '') {
  const { startWords, dist } = buildDoomGraph();
  const rng =
    String(mode).toLowerCase() === 'daily' && dateKey
      ? createSeededRng(`gaming-arena-path-doom-daily-${dateKey}`)
      : createSeededRng(String(seed || 'path-doom-default'));
  const startWord = startWords[Math.floor(rng() * startWords.length)];
  const minSteps = dist.get(startWord);
  const maxAttempts = minSteps + PATH_DOOM_EXTRA_ATTEMPTS;
  return {
    startWord,
    goalWord: PATH_DOOM_GOAL,
    minSteps,
    maxAttempts,
  };
}

export function validateLadderStep(prevWordRaw, nextWordRaw, history = []) {
  const prevWord = normalizeLadderWord(prevWordRaw);
  const nextWord = normalizeLadderWord(nextWordRaw);
  if (nextWord.length !== PATH_DOOM_LENGTH || !/^[a-z]{4}$/.test(nextWord)) {
    return { ok: false, error: 'must_be_4_letters' };
  }
  if (!PATH_DOOM_WORD_SET.has(nextWord)) {
    return { ok: false, error: 'invalid_word' };
  }
  if (!isOneLetterApart(prevWord, nextWord)) {
    return { ok: false, error: 'change_one_letter' };
  }
  const used = new Set((history || []).map((w) => normalizeLadderWord(w)));
  if (used.has(nextWord)) {
    return { ok: false, error: 'already_used' };
  }
  return { ok: true, word: nextWord };
}

export function isValidWordInLadder(wordRaw) {
  return PATH_DOOM_WORD_SET.has(normalizeLadderWord(wordRaw));
}
