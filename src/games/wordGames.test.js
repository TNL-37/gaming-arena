import { describe, it, expect } from 'vitest';
import {
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  getTodayDateKey as getWordleDateKey,
  normalizeWordleGuess,
  isValidWordleGuess,
  pickWordleTarget,
  evaluateWordleGuess,
  buildWordleKeyboardStates,
} from './wordle/wordleEngine';
import {
  PATH_DOOM_TARGET,
  PATH_DOOM_MIN_STEPS,
  PATH_DOOM_MAX_STEPS,
  PATH_DOOM_EXTRA_ATTEMPTS,
  getTodayDateKey as getDoomDateKey,
  normalizeLadderWord,
  isOneLetterApart,
  getChangedLetterIndex,
  getPathToDoomStarts,
  getShortestPathToDoom,
  getPathToDoomDistance,
  pickPathToDoomPuzzle,
  validateLadderStep,
  isValidWordInLadder,
} from './path-to-doom/pathToDoomEngine';

describe('wordleEngine', () => {
  it('normalizes and validates dictionary guesses', () => {
    expect(WORDLE_LENGTH).toBe(5);
    expect(WORDLE_MAX_ATTEMPTS).toBe(6);
    expect(normalizeWordleGuess('  CRANE ')).toBe('crane');
    expect(isValidWordleGuess('crane')).toBe(true);
    expect(isValidWordleGuess('adieu')).toBe(true);
    expect(isValidWordleGuess('zzzzz')).toBe(false);
    expect(isValidWordleGuess('four')).toBe(false);
    expect(getWordleDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('picks deterministic daily targets and valid simple targets', () => {
    const d1 = pickWordleTarget('daily', '', '2026-12-31');
    const d2 = pickWordleTarget('daily', '', '2026-12-31');
    expect(d1).toBe(d2);
    expect(isValidWordleGuess(d1)).toBe(true);

    const s1 = pickWordleTarget('simple', 'seed-alpha');
    expect(s1).toMatch(/^[a-z]{5}$/);
    expect(isValidWordleGuess(s1)).toBe(true);
  });

  it('evaluates exact, present, absent, and duplicate letters accurately', () => {
    expect(evaluateWordleGuess('papal', 'apple')).toEqual([
      'present',
      'present',
      'correct',
      'absent',
      'present',
    ]);
    expect(evaluateWordleGuess('crane', 'crane')).toEqual([
      'correct',
      'correct',
      'correct',
      'correct',
      'correct',
    ]);
    const kb = buildWordleKeyboardStates([
      { guess: 'papal', states: ['present', 'absent', 'correct', 'present', 'absent'] },
      { guess: 'pacer', states: ['correct', 'present', 'absent', 'absent', 'absent'] },
    ]);
    expect(kb.p).toBe('correct');
    expect(kb.a).toBe('present');
    expect(kb.c).toBe('absent');
  });
});

describe('pathToDoomEngine', () => {
  it('validates 1-letter steps, distances, and shortest paths', () => {
    expect(PATH_DOOM_TARGET).toBe('doom');
    expect(normalizeLadderWord('  ROOM ')).toBe('room');
    expect(isOneLetterApart('room', 'doom')).toBe(true);
    expect(isOneLetterApart('room', 'door')).toBe(false);
    expect(getChangedLetterIndex('room', 'doom')).toBe(0);
    expect(getChangedLetterIndex('doom', 'doom')).toBe(-1);
    expect(isValidWordInLadder('doom')).toBe(true);
    expect(isValidWordInLadder('zzzz')).toBe(false);
    expect(getDoomDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');

    const starts = getPathToDoomStarts();
    expect(starts.length).toBeGreaterThan(100);
    expect(getPathToDoomDistance('zzzz')).toBe(-1);
    expect(getShortestPathToDoom('zzzz')).toBeNull();
  });

  it('picks solvable daily and simple puzzles with fair max attempts', () => {
    const p1 = pickPathToDoomPuzzle('daily', '', '2026-12-31');
    const p2 = pickPathToDoomPuzzle('daily', '', '2026-12-31');
    expect(p1).toEqual(p2);
    expect(p1.goalWord).toBe('doom');
    expect(p1.minSteps).toBeGreaterThanOrEqual(PATH_DOOM_MIN_STEPS);
    expect(p1.minSteps).toBeLessThanOrEqual(PATH_DOOM_MAX_STEPS);
    expect(p1.maxAttempts).toBe(p1.minSteps + PATH_DOOM_EXTRA_ATTEMPTS);

    const path = getShortestPathToDoom(p1.startWord);
    expect(path[0]).toBe(p1.startWord);
    expect(path[path.length - 1]).toBe('doom');
    expect(path.length - 1).toBe(p1.minSteps);
    for (let i = 1; i < path.length; i++) {
      expect(validateLadderStep(path[i - 1], path[i], path.slice(0, i))).toEqual({
        ok: true,
        word: path[i],
      });
    }
  });

  it('rejects invalid ladder moves cleanly', () => {
    expect(validateLadderStep('room', 'doo', ['room']).error).toBe('must_be_4_letters');
    expect(validateLadderStep('room', 'zoox', ['room']).error).toBe('invalid_word');
    expect(validateLadderStep('room', 'door', ['room']).error).toBe('change_one_letter');
    expect(validateLadderStep('room', 'doom', ['room', 'doom']).error).toBe('already_used');
  });
});
