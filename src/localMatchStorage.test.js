// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  setGuestStorageMode,
  isGuestStorageMode,
  saveLocalMatch,
  loadLocalMatch,
  clearLocalMatch,
} from './localMatchStorage';

describe('localMatchStorage', () => {
  beforeEach(() => {
    localStorage.clear();
    setGuestStorageMode(false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
  });

  afterEach(() => {
    setGuestStorageMode(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('saves, loads, expires, and clears match state', () => {
    saveLocalMatch('ludo', 'u1', { phase: 'PLAYING', turnIdx: 1 });
    expect(loadLocalMatch('ludo', 'u1')).toMatchObject({ phase: 'PLAYING', turnIdx: 1 });

    // Ignore null payloads and malformed JSON
    saveLocalMatch('ludo', 'u1', null);
    expect(loadLocalMatch('ludo', 'u1')).toMatchObject({ phase: 'PLAYING' });
    localStorage.setItem('gaming_arena_local_match_v1:u2:chess', '{bad-json');
    expect(loadLocalMatch('chess', 'u2')).toBeNull();
    localStorage.setItem('gaming_arena_local_match_v1:u3:chess', JSON.stringify(null));
    expect(loadLocalMatch('chess', 'u3')).toBeNull();

    // Expire after > 24 hours
    vi.advanceTimersByTime(25 * 60 * 60 * 1000);
    expect(loadLocalMatch('ludo', 'u1')).toBeNull();

    saveLocalMatch('dots-and-boxes', 'u1', { phase: 'PLAYING' });
    clearLocalMatch('dots-and-boxes', 'u1');
    expect(loadLocalMatch('dots-and-boxes', 'u1')).toBeNull();
  });

  it('disables all localStorage reads/writes/clears in guest mode', () => {
    saveLocalMatch('ludo', 'real-user', { phase: 'PLAYING' });
    setGuestStorageMode(true);
    expect(isGuestStorageMode()).toBe(true);

    const setSpy = vi.spyOn(Storage.prototype, 'setItem');
    const getSpy = vi.spyOn(Storage.prototype, 'getItem');
    const remSpy = vi.spyOn(Storage.prototype, 'removeItem');

    saveLocalMatch('ludo', 'guest', { phase: 'PLAYING' });
    expect(loadLocalMatch('ludo', 'real-user')).toBeNull();
    clearLocalMatch('ludo', 'real-user');

    expect(setSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
    expect(remSpy).not.toHaveBeenCalled();

    setGuestStorageMode(false);
    expect(loadLocalMatch('ludo', 'real-user')).toMatchObject({ phase: 'PLAYING' });
  });
});
