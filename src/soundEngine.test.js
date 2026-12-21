// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  isSoundMuted,
  setSoundMuted,
  toggleSoundMute,
  subscribeSoundMute,
  playSound,
  unlockAudio,
  resetSoundEngineForTests,
} from './soundEngine';

describe('soundEngine', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSoundEngineForTests();
  });

  it('defaults to unmuted and persists mute toggles in localStorage', () => {
    const listener = vi.fn();
    const unsub = subscribeSoundMute(listener);

    expect(isSoundMuted()).toBe(false);

    expect(toggleSoundMute()).toBe(true);
    expect(isSoundMuted()).toBe(true);
    expect(localStorage.getItem('gaming_arena_sound_muted')).toBe('1');
    expect(listener).toHaveBeenCalledTimes(1);

    expect(setSoundMuted(false)).toBe(false);
    expect(localStorage.getItem('gaming_arena_sound_muted')).toBe('0');
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });

  it('safely no-ops when AudioContext is unavailable or muted', () => {
    expect(() => unlockAudio()).not.toThrow();
    const cues = ['click', 'locked', 'move', 'capture', 'dice', 'check', 'coin', 'bonus', 'win', 'lose', 'draw'];
    cues.forEach((cue) => {
      expect(() => playSound(cue)).not.toThrow();
    });
    expect(() => playSound('unknown_cue')).not.toThrow();

    setSoundMuted(true);
    expect(() => playSound('win')).not.toThrow();
  });
});