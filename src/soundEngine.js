const MUTE_STORAGE_KEY = 'gaming_arena_sound_muted';

let audioCtx = null;
let cachedMuted = null;
const listeners = new Set();
let storageBound = false;

function readStoredMuted() {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredMuted(muted) {
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function emitMuteChange() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function handleStorage(e) {
  if (e.key === MUTE_STORAGE_KEY) {
    cachedMuted = e.newValue === '1';
    emitMuteChange();
  }
}

export function isSoundMuted() {
  if (cachedMuted === null) {
    cachedMuted = readStoredMuted();
  }
  return cachedMuted;
}

export function setSoundMuted(muted) {
  const next = Boolean(muted);
  cachedMuted = next;
  writeStoredMuted(next);
  emitMuteChange();
  return next;
}

export function toggleSoundMute() {
  return setSoundMuted(!isSoundMuted());
}

export function subscribeSoundMute(listener) {
  listeners.add(listener);
  if (!storageBound && typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage);
    storageBound = true;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && storageBound && typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage);
      storageBound = false;
    }
  };
}

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export function unlockAudio() {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Autoplay policy may block until a gesture completes
      });
    }
  } catch {
    // Ignore audio initialization errors
  }
}

function playTone(
  ctx,
  { freq, endFreq, type = 'square', duration = 0.08, delay = 0, gain = 0.06, cutoff = null }
) {
  const start = ctx.currentTime + delay;
  const stop = start + duration;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), start);
  if (typeof endFreq === 'number' && endFreq > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), stop);
  }

  vol.gain.setValueAtTime(0.0001, start);
  vol.gain.linearRampToValueAtTime(gain, start + Math.min(0.012, duration * 0.25));
  vol.gain.exponentialRampToValueAtTime(0.0001, stop);

  if (typeof cutoff === 'number' && typeof ctx.createBiquadFilter === 'function') {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, start);
    osc.connect(filter);
    filter.connect(vol);
  } else {
    osc.connect(vol);
  }

  vol.connect(ctx.destination);
  osc.start(start);
  osc.stop(stop + 0.02);
}

function playBrassNote(ctx, { freq, delay, duration, gain = 0.075, slideTo = null, wobble = false }) {
  const start = ctx.currentTime + delay;
  const stop = start + duration;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const vol = ctx.createGain();

  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(freq, start);
  if (wobble) {
    osc.frequency.linearRampToValueAtTime(freq * 0.96, start + duration * 0.35);
    osc.frequency.linearRampToValueAtTime(freq * 0.975, start + duration * 0.52);
    osc.frequency.linearRampToValueAtTime(freq * 0.935, start + duration * 0.72);
    osc.frequency.linearRampToValueAtTime(freq * 0.905, stop);
  } else if (typeof slideTo === 'number' && slideTo > 0) {
    osc.frequency.exponentialRampToValueAtTime(slideTo, stop);
  }

  // Resonant "wah" filter envelope for brassy trombone tone
  filter.type = 'lowpass';
  filter.Q.setValueAtTime(2.6, start);
  filter.frequency.setValueAtTime(300, start);
  filter.frequency.exponentialRampToValueAtTime(1150, start + Math.min(0.09, duration * 0.28));
  filter.frequency.exponentialRampToValueAtTime(260, stop);

  vol.gain.setValueAtTime(0.0001, start);
  vol.gain.linearRampToValueAtTime(gain, start + Math.min(0.03, duration * 0.15));
  vol.gain.setValueAtTime(gain * 0.85, Math.max(start + 0.04, stop - duration * 0.22));
  vol.gain.exponentialRampToValueAtTime(0.0001, stop);

  osc.connect(filter);
  filter.connect(vol);
  vol.connect(ctx.destination);
  osc.start(start);
  osc.stop(stop + 0.03);
}

const SOUND_EFFECTS = {
  click: (ctx) => {
    playTone(ctx, { freq: 560, endFreq: 720, type: 'square', duration: 0.035, gain: 0.03 });
  },
  locked: (ctx) => {
    playTone(ctx, { freq: 240, endFreq: 200, type: 'square', duration: 0.07, gain: 0.048, cutoff: 1000 });
    playTone(ctx, {
      freq: 180,
      endFreq: 130,
      type: 'sawtooth',
      duration: 0.12,
      delay: 0.08,
      gain: 0.055,
      cutoff: 850,
    });
  },
  move: (ctx) => {
    playTone(ctx, { freq: 320, endFreq: 180, type: 'triangle', duration: 0.05, gain: 0.065 });
  },
  capture: (ctx) => {
    playTone(ctx, { freq: 480, endFreq: 820, type: 'square', duration: 0.055, gain: 0.042 });
    playTone(ctx, {
      freq: 720,
      endFreq: 1080,
      type: 'square',
      duration: 0.065,
      delay: 0.045,
      gain: 0.04,
    });
  },
  dice: (ctx) => {
    [320, 460, 390, 560, 480].forEach((freq, idx) => {
      playTone(ctx, { freq, type: 'square', duration: 0.03, delay: idx * 0.035, gain: 0.028 });
    });
  },
  check: (ctx) => {
    playTone(ctx, { freq: 698, type: 'sawtooth', duration: 0.08, gain: 0.042, cutoff: 1800 });
    playTone(ctx, {
      freq: 932,
      type: 'sawtooth',
      duration: 0.13,
      delay: 0.09,
      gain: 0.045,
      cutoff: 1900,
    });
  },
  coin: (ctx) => {
    playTone(ctx, { freq: 988, type: 'square', duration: 0.065, gain: 0.038 });
    playTone(ctx, {
      freq: 1319,
      type: 'square',
      duration: 0.15,
      delay: 0.065,
      gain: 0.038,
    });
  },
  bonus: (ctx) => {
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
      playTone(ctx, { freq, type: 'triangle', duration: 0.11, delay: idx * 0.065, gain: 0.06 });
    });
  },
  // Heroic Level Clear — triumphant ascending arcade brass fanfare
  win: (ctx) => {
    const lead = [
      { freq: 392.0, delay: 0.0, duration: 0.09 },
      { freq: 523.25, delay: 0.095, duration: 0.09 },
      { freq: 659.25, delay: 0.19, duration: 0.09 },
      { freq: 783.99, delay: 0.285, duration: 0.17 },
      { freq: 659.25, delay: 0.47, duration: 0.09 },
    ];
    lead.forEach((n) => {
      playTone(ctx, { ...n, type: 'sawtooth', gain: 0.045, cutoff: 2600 });
      playTone(ctx, { ...n, type: 'square', gain: 0.025, cutoff: 2200 });
    });
    // Subtle bass pulse under peak
    playTone(ctx, { freq: 196.0, delay: 0.285, duration: 0.17, type: 'triangle', gain: 0.06 });
    // Grand final resolved C-major chord
    [
      { freq: 261.63, type: 'triangle', gain: 0.065 },
      { freq: 523.25, type: 'sawtooth', gain: 0.036, cutoff: 2400 },
      { freq: 659.25, type: 'sawtooth', gain: 0.032, cutoff: 2400 },
      { freq: 783.99, type: 'sawtooth', gain: 0.03, cutoff: 2600 },
      { freq: 1046.5, type: 'square', gain: 0.032, cutoff: 2800 },
    ].forEach((voice) => {
      playTone(ctx, { ...voice, delay: 0.57, duration: 0.56 });
    });
  },
  // Womp Womp Brass — classic descending chromatic wah-wah trombone
  lose: (ctx) => {
    playBrassNote(ctx, { freq: 293.66, slideTo: 286, delay: 0.0, duration: 0.29, gain: 0.078 });
    playBrassNote(ctx, { freq: 277.18, slideTo: 270, delay: 0.32, duration: 0.29, gain: 0.078 });
    playBrassNote(ctx, { freq: 261.63, slideTo: 254, delay: 0.64, duration: 0.29, gain: 0.08 });
    playBrassNote(ctx, { freq: 246.94, delay: 0.96, duration: 0.78, gain: 0.085, wobble: true });
  },
  draw: (ctx) => {
    playTone(ctx, { freq: 392.0, type: 'triangle', duration: 0.13, gain: 0.055 });
    playTone(ctx, { freq: 392.0, type: 'triangle', duration: 0.18, delay: 0.15, gain: 0.05 });
    playTone(ctx, { freq: 293.66, type: 'triangle', duration: 0.18, delay: 0.15, gain: 0.04 });
  },
};

export function playSound(name) {
  if (isSoundMuted()) return;
  const effect = SOUND_EFFECTS[name];
  if (!effect) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Ignore resume rejection
      });
    }
    effect(ctx);
  } catch {
    // Ignore playback errors in restricted/headless environments
  }
}

export function resetSoundEngineForTests() {
  cachedMuted = null;
  audioCtx = null;
}