import { createSeededRng } from './seededRng.js';
import { WORDLE_ANSWERS, WORDLE_VALID_SET } from './wordLists.js';

export const WORDLE_LENGTH = 5;
export const WORDLE_MAX_ATTEMPTS = 6;

const IST_OFFSET_MS = 330 * 60 * 1000;

export function getTodayDateKey(date = new Date()) {
  const ms = date instanceof Date ? date.getTime() : Number(date);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function normalizeWordleGuess(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidWordleGuess(raw) {
  const word = normalizeWordleGuess(raw);
  return word.length === WORDLE_LENGTH && /^[a-z]{5}$/.test(word) && WORDLE_VALID_SET.has(word);
}

export function pickWordleTarget(mode = 'simple', seed = '', dateKey = '') {
  const rng =
    String(mode).toLowerCase() === 'daily' && dateKey
      ? createSeededRng(`gaming-arena-wordle-daily-${dateKey}`)
      : createSeededRng(String(seed || 'wordle-default'));
  const idx = Math.floor(rng() * WORDLE_ANSWERS.length);
  return WORDLE_ANSWERS[idx];
}

export function evaluateWordleGuess(guessRaw, targetRaw) {
  const guess = normalizeWordleGuess(guessRaw);
  const target = normalizeWordleGuess(targetRaw);
  const result = Array(WORDLE_LENGTH).fill('absent');
  const counts = {};

  for (let i = 0; i < WORDLE_LENGTH; i++) {
    if (guess[i] === target[i]) {
      result[i] = 'correct';
    } else {
      const ch = target[i];
      counts[ch] = (counts[ch] || 0) + 1;
    }
  }

  for (let i = 0; i < WORDLE_LENGTH; i++) {
    if (result[i] === 'correct') continue;
    const ch = guess[i];
    if (counts[ch] > 0) {
      result[i] = 'present';
      counts[ch] -= 1;
    }
  }

  return result;
}

export function buildWordleKeyboardStates(rows) {
  const rank = { absent: 1, present: 2, correct: 3 };
  const map = {};
  for (const row of rows || []) {
    const letters = String(row?.guess || '').toLowerCase();
    const states = row?.states || [];
    for (let i = 0; i < letters.length; i++) {
      const ch = letters[i];
      const st = states[i];
      if (!st) continue;
      if (!map[ch] || rank[st] > rank[map[ch]]) {
        map[ch] = st;
      }
    }
  }
  return map;
}
