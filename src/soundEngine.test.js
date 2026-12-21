// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  isSoundMuted,
  setSoundMuted,
  toggleSoundMute,
  subscribeSoundState,
  getMusicVolume,
  setMusicVolume,
  getSfxVolume,
  setSfxVolume,
  playSound,
  unlockAudio,
  startMusic,
  stopMusic,
  resetSoundEngineForTests,
} from './soundEngine';

describe('soundEngine', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSoundEngineForTests();
  });

  it('defaults to unmuted with 35% music and 80% SFX and persists changes', () => {
    const listener = vi.fn();
    const unsub = subscribeSoundState(listener);

    expect(isSoundMuted()).toBe(false);
    expect(getMusicVolume()).toBe(35);
    expect(getSfxVolume()).toBe(80);

    expect(setMusicVolume(60)).toBe(60);
    expect(localStorage.getItem('gaming_arena_music_volume')).toBe('60');

    expect(setSfxVolume(25)).toBe(25);
    expect(localStorage.getItem('gaming_arena_sfx_volume')).toBe('25');

    expect(toggleSoundMute()).toBe(true);
    expect(isSoundMuted()).toBe(true);
    expect(localStorage.getItem('gaming_arena_sound_muted')).toBe('1');
    expect(listener).toHaveBeenCalledTimes(3);

    unsub();
  });

  it('clamps out-of-range volumes and safely no-ops when AudioContext is absent', () => {
    expect(setMusicVolume(150)).toBe(100);
    expect(setSfxVolume(-10)).toBe(0);

    expect(() => unlockAudio()).not.toThrow();
    expect(() => startMusic()).not.toThrow();
    expect(() => stopMusic()).not.toThrow();
    expect(() => playSound('win')).not.toThrow();
  });
});