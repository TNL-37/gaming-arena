// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  isSoundMuted,
  toggleSoundMute,
  setSoundMuted,
  subscribeSoundState,
  subscribeSoundMute,
  getSoundSnapshot,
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

function createFakeAudioContext({
  state = 'running',
  minimal = false,
  throwOnSetTarget = false,
  rejectResume = false,
} = {}) {
  const created = {
    oscillators: 0,
    noiseSources: 0,
    filters: 0,
  };

  class FakeAudioContext {
    constructor() {
      this.state = state;
      this.currentTime = 0;
      this.sampleRate = 44100;
      this.destination = { kind: 'destination' };
      this.resume = vi.fn(() => {
        if (rejectResume) return Promise.reject(new Error('blocked'));
        this.state = 'running';
        return Promise.resolve();
      });
      FakeAudioContext.lastInstance = this;
    }

    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
          setTargetAtTime: throwOnSetTarget
            ? vi.fn(() => {
                throw new Error('unsupported');
              })
            : vi.fn(),
        },
        connect: vi.fn(),
      };
    }

    createOscillator() {
      created.oscillators += 1;
      return {
        type: 'sine',
        frequency: {
          value: 0,
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }
  }

  if (!minimal) {
    FakeAudioContext.prototype.createDynamicsCompressor = function () {
      return {
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
      };
    };
    FakeAudioContext.prototype.createBiquadFilter = function () {
      created.filters += 1;
      return {
        type: 'lowpass',
        Q: { setValueAtTime: vi.fn() },
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      };
    };
    FakeAudioContext.prototype.createBuffer = function (_ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    };
    FakeAudioContext.prototype.createBufferSource = function () {
      created.noiseSources += 1;
      return {
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    };
  }

  return { FakeAudioContext, created };
}

describe('soundEngine', () => {
  const origAudioContext = window.AudioContext;
  const origWebkitAudioContext = window.webkitAudioContext;
  const origHidden = Object.getOwnPropertyDescriptor(document, 'hidden');

  beforeEach(() => {
    localStorage.clear();
    resetSoundEngineForTests();
    delete window.AudioContext;
    delete window.webkitAudioContext;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    });
  });

  afterEach(() => {
    stopMusic();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (origAudioContext) window.AudioContext = origAudioContext;
    else delete window.AudioContext;
    if (origWebkitAudioContext) window.webkitAudioContext = origWebkitAudioContext;
    else delete window.webkitAudioContext;
    if (origHidden) Object.defineProperty(document, 'hidden', origHidden);
    else delete document.hidden;
  });

  it('defaults to unmuted with 35% music and 80% SFX, memoizes snapshot, and persists changes', () => {
    const listener = vi.fn();
    const badListener = vi.fn(() => {
      throw new Error('listener_error');
    });
    const unsub1 = subscribeSoundState(listener);
    const unsub2 = subscribeSoundMute(badListener);

    expect(isSoundMuted()).toBe(false);
    expect(getMusicVolume()).toBe(35);
    expect(getSfxVolume()).toBe(80);
    expect(getSoundSnapshot()).toBe(getSoundSnapshot());

    expect(setMusicVolume(60)).toBe(60);
    expect(localStorage.getItem('gaming_arena_music_volume')).toBe('60');

    expect(setSfxVolume(25)).toBe(25);
    expect(localStorage.getItem('gaming_arena_sfx_volume')).toBe('25');

    expect(toggleSoundMute()).toBe(true);
    expect(isSoundMuted()).toBe(true);
    expect(localStorage.getItem('gaming_arena_sound_muted')).toBe('1');
    expect(listener).toHaveBeenCalledTimes(3);

    // Raising either volume while muted automatically unmutes
    setMusicVolume(40);
    expect(isSoundMuted()).toBe(false);
    setSoundMuted(true);
    setSfxVolume(50);
    expect(isSoundMuted()).toBe(false);

    // Cross-tab storage events update cached state (localStorage updates before event fires)
    localStorage.setItem('gaming_arena_sound_muted', '1');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'gaming_arena_sound_muted', newValue: '1' })
    );
    expect(isSoundMuted()).toBe(true);
    localStorage.setItem('gaming_arena_music_volume', '20');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'gaming_arena_music_volume', newValue: '20' })
    );
    expect(getMusicVolume()).toBe(20);
    localStorage.setItem('gaming_arena_sfx_volume', '90');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'gaming_arena_sfx_volume', newValue: '90' })
    );
    expect(getSfxVolume()).toBe(90);

    unsub1();
    unsub2();
  });

  it('clamps out-of-range volumes and safely handles missing AudioContext and blocked storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });

    expect(isSoundMuted()).toBe(false);
    expect(getMusicVolume()).toBe(35);
    expect(getSfxVolume()).toBe(80);
    expect(setMusicVolume(150)).toBe(100);
    expect(setSfxVolume(-10)).toBe(0);
    expect(setMusicVolume('invalid')).toBe(35);

    expect(() => unlockAudio()).not.toThrow();
    expect(() => startMusic()).not.toThrow();
    expect(() => stopMusic()).not.toThrow();
    expect(() => playSound('win')).not.toThrow();
  });

  it('plays all SFX cues (including invite), respects mute/zero volume, and handles rejected resume', async () => {
    const { FakeAudioContext, created } = createFakeAudioContext({
      state: 'suspended',
      rejectResume: true,
    });
    window.AudioContext = FakeAudioContext;

    unlockAudio();
    await Promise.resolve();
    expect(FakeAudioContext.lastInstance.resume).toHaveBeenCalled();

    const cues = [
      'click',
      'locked',
      'move',
      'capture',
      'dice',
      'check',
      'coin',
      'bonus',
      'win',
      'lose',
      'draw',
      'invite',
    ];
    cues.forEach((cue) => playSound(cue));
    expect(created.oscillators).toBeGreaterThan(20);
    expect(created.noiseSources).toBeGreaterThan(5);
    expect(created.filters).toBeGreaterThan(5);

    const oscAfterAll = created.oscillators;
    playSound('does_not_exist');
    setSoundMuted(true);
    playSound('click');
    setSoundMuted(false);
    setSfxVolume(0);
    playSound('coin');
    expect(created.oscillators).toBe(oscAfterAll);
  });

  it('schedules the full 8-bar (128-step) music loop, pauses when hidden/muted, and catches up', () => {
    vi.useFakeTimers();
    const { FakeAudioContext, created } = createFakeAudioContext({ state: 'running' });
    window.webkitAudioContext = FakeAudioContext;

    startMusic();
    const ctx = FakeAudioContext.lastInstance;

    // Run past 16s to exercise all 8 bars, open hats, snare fill, and bass turnaround
    for (let i = 0; i < 135; i += 1) {
      ctx.currentTime += 0.125;
      vi.advanceTimersByTime(40);
    }
    expect(created.oscillators).toBeGreaterThan(300);
    expect(created.noiseSources).toBeGreaterThan(100);

    // Jump clock forward to cover catch-up branch
    ctx.currentTime += 5;
    vi.advanceTimersByTime(40);

    // Skip scheduling while document is hidden or music volume is 0
    const oscBeforePause = created.oscillators;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => true,
    });
    vi.advanceTimersByTime(120);
    expect(created.oscillators).toBe(oscBeforePause);

    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    });
    setMusicVolume(0);
    ctx.currentTime += 0.25;
    vi.advanceTimersByTime(80);
    expect(created.oscillators).toBe(oscBeforePause);

    stopMusic();
  });

  it('falls back cleanly when Web Audio optional APIs are unavailable or setTargetAtTime throws', () => {
    vi.useFakeTimers();
    const { FakeAudioContext, created } = createFakeAudioContext({
      state: 'running',
      minimal: true,
      throwOnSetTarget: true,
    });
    window.AudioContext = FakeAudioContext;

    startMusic();
    const ctx = FakeAudioContext.lastInstance;
    ctx.currentTime += 0.25;
    vi.advanceTimersByTime(80);
    playSound('click');
    playSound('move');
    playSound('coin');
    setSoundMuted(true);
    expect(created.oscillators).toBeGreaterThan(3);
    expect(created.noiseSources).toBe(0);
    stopMusic();
  });
});