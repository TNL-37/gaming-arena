const MUTE_STORAGE_KEY = 'gaming_arena_sound_muted';
const MUSIC_VOL_KEY = 'gaming_arena_music_volume';
const SFX_VOL_KEY = 'gaming_arena_sfx_volume';
const DEFAULT_MUSIC_VOL = 35;
const DEFAULT_SFX_VOL = 80;

let audioCtx = null;
let musicMasterGain = null;
let musicTimerId = null;
let musicStep = 0;
let musicRunning = false;
let cachedMuted = null;
let cachedMusicVol = null;
let cachedSfxVol = null;
const listeners = new Set();
let storageBound = false;

const MELODY_NOTES = [
  523.25, 0, 659.25, 783.99, 659.25, 523.25, 587.33, 0,
  440.0, 0, 523.25, 659.25, 523.25, 440.0, 392.0, 0,
  349.23, 0, 440.0, 523.25, 440.0, 349.23, 392.0, 493.88,
  523.25, 0, 392.0, 0, 523.25, 0, 0, 0,
];

const BASS_NOTES = [
  130.81, 0, 130.81, 0, 130.81, 0, 146.83, 0,
  110.0, 0, 110.0, 0, 110.0, 0, 98.0, 0,
  87.31, 0, 87.31, 0, 87.31, 0, 98.0, 0,
  130.81, 0, 98.0, 0, 130.81, 0, 0, 0,
];

function clampPct(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
}
function readMuted() {
  try { return localStorage.getItem(MUTE_STORAGE_KEY) === '1'; } catch { return false; }
}
function readVol(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : clampPct(raw, fallback);
  } catch { return fallback; }
}
function writeStorage(key, val) {
  try { localStorage.setItem(key, String(val)); } catch {}
}

export function isSoundMuted() {
  if (cachedMuted === null) cachedMuted = readMuted();
  return cachedMuted;
}
export function getMusicVolume() {
  if (cachedMusicVol === null) cachedMusicVol = readVol(MUSIC_VOL_KEY, DEFAULT_MUSIC_VOL);
  return cachedMusicVol;
}
export function getSfxVolume() {
  if (cachedSfxVol === null) cachedSfxVol = readVol(SFX_VOL_KEY, DEFAULT_SFX_VOL);
  return cachedSfxVol;
}

function emit() {
  const snap = { muted: isSoundMuted(), musicVolume: getMusicVolume(), sfxVolume: getSfxVolume() };
  listeners.forEach((fn) => { try { fn(snap); } catch {} });
}

function syncMusicGain() {
  if (!audioCtx || !musicMasterGain) return;
  const target = isSoundMuted() || getMusicVolume() === 0 ? 0.0001 : (getMusicVolume() / 100) * 0.14;
  try { musicMasterGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.04); }
  catch { musicMasterGain.gain.value = target; }
}

export function setSoundMuted(muted) {
  cachedMuted = Boolean(muted);
  writeStorage(MUTE_STORAGE_KEY, cachedMuted ? '1' : '0');
  syncMusicGain();
  emit();
  return cachedMuted;
}
export function toggleSoundMute() { return setSoundMuted(!isSoundMuted()); }

export function setMusicVolume(vol) {
  cachedMusicVol = clampPct(vol, DEFAULT_MUSIC_VOL);
  writeStorage(MUSIC_VOL_KEY, cachedMusicVol);
  if (cachedMusicVol > 0 && isSoundMuted()) { cachedMuted = false; writeStorage(MUTE_STORAGE_KEY, '0'); }
  startMusic();
  syncMusicGain();
  emit();
  return cachedMusicVol;
}

export function setSfxVolume(vol) {
  cachedSfxVol = clampPct(vol, DEFAULT_SFX_VOL);
  writeStorage(SFX_VOL_KEY, cachedSfxVol);
  if (cachedSfxVol > 0 && isSoundMuted()) { cachedMuted = false; writeStorage(MUTE_STORAGE_KEY, '0'); }
  syncMusicGain();
  emit();
  return cachedSfxVol;
}

function onStorage(e) {
  if (e.key === MUTE_STORAGE_KEY) { cachedMuted = e.newValue === '1'; syncMusicGain(); emit(); }
  if (e.key === MUSIC_VOL_KEY) { cachedMusicVol = readVol(MUSIC_VOL_KEY, DEFAULT_MUSIC_VOL); syncMusicGain(); emit(); }
  if (e.key === SFX_VOL_KEY) { cachedSfxVol = readVol(SFX_VOL_KEY, DEFAULT_SFX_VOL); emit(); }
}

export function subscribeSoundState(listener) {
  listeners.add(listener);
  if (!storageBound && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    storageBound = true;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && storageBound && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
      storageBound = false;
    }
  };
}
export const subscribeSoundMute = subscribeSoundState;

function getCtx() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
    if (typeof audioCtx.createGain === 'function') {
      musicMasterGain = audioCtx.createGain();
      musicMasterGain.gain.value = 0.0001;
      musicMasterGain.connect(audioCtx.destination);
    }
  }
  return audioCtx;
}

function stepMusic() {
  if (!musicRunning) return;
  const ctx = getCtx();
  if (!ctx || !musicMasterGain || isSoundMuted() || getMusicVolume() === 0 || ctx.state !== 'running') return;
  const i = musicStep % MELODY_NOTES.length;
  const now = ctx.currentTime;
  const playPart = (freq, type, peak, dur) => {
    if (!freq) return;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(env);
    env.connect(musicMasterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  };
  playPart(MELODY_NOTES[i], 'triangle', 0.45, 0.22);
  playPart(BASS_NOTES[i], 'sine', 0.55, 0.25);
  musicStep += 1;
}

export function startMusic() {
  if (!getCtx() || musicTimerId !== null) return;
  syncMusicGain();
  musicRunning = true;
  musicTimerId = setInterval(stepMusic, 240);
}
export function stopMusic() {
  musicRunning = false;
  if (musicTimerId !== null) { clearInterval(musicTimerId); musicTimerId = null; }
}
export function unlockAudio() {
  try {
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    startMusic();
    syncMusicGain();
  } catch {}
}

function playTone(ctx, { freq, endFreq, type = 'square', duration = 0.08, delay = 0, gain = 0.06, cutoff = null }) {
  const scale = isSoundMuted() ? 0 : getSfxVolume() / 100;
  if (scale <= 0) return;
  const start = ctx.currentTime + delay;
  const stop = start + duration;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), start);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), stop);
  vol.gain.setValueAtTime(0.0001, start);
  vol.gain.linearRampToValueAtTime(Math.max(0.0002, gain * scale), start + Math.min(0.012, duration * 0.25));
  vol.gain.exponentialRampToValueAtTime(0.0001, stop);
  if (cutoff && typeof ctx.createBiquadFilter === 'function') {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(cutoff, start);
    osc.connect(f); f.connect(vol);
  } else { osc.connect(vol); }
  vol.connect(ctx.destination);
  osc.start(start); osc.stop(stop + 0.02);
}

const SFX = {
  click: (c) => playTone(c, { freq: 560, endFreq: 720, duration: 0.035, gain: 0.03 }),
  locked: (c) => {
    playTone(c, { freq: 240, endFreq: 200, duration: 0.07, gain: 0.048, cutoff: 1000 });
    playTone(c, { freq: 180, endFreq: 130, type: 'sawtooth', duration: 0.12, delay: 0.08, gain: 0.055, cutoff: 850 });
  },
  move: (c) => playTone(c, { freq: 320, endFreq: 180, type: 'triangle', duration: 0.05, gain: 0.065 }),
  capture: (c) => {
    playTone(c, { freq: 480, endFreq: 820, duration: 0.055, gain: 0.042 });
    playTone(c, { freq: 720, endFreq: 1080, duration: 0.065, delay: 0.045, gain: 0.04 });
  },
  dice: (c) => [320, 460, 390, 560, 480].forEach((f, i) => playTone(c, { freq: f, duration: 0.03, delay: i * 0.035, gain: 0.028 })),
  check: (c) => {
    playTone(c, { freq: 698, type: 'sawtooth', duration: 0.08, gain: 0.042, cutoff: 1800 });
    playTone(c, { freq: 932, type: 'sawtooth', duration: 0.13, delay: 0.09, gain: 0.045, cutoff: 1900 });
  },
  coin: (c) => {
    playTone(c, { freq: 988, duration: 0.065, gain: 0.038 });
    playTone(c, { freq: 1319, duration: 0.15, delay: 0.065, gain: 0.038 });
  },
  bonus: (c) => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(c, { freq: f, type: 'triangle', duration: 0.11, delay: i * 0.065, gain: 0.06 })),
  win: (c) => {
    [392, 523.25, 659.25, 783.99, 659.25].forEach((f, i) => playTone(c, { freq: f, type: 'sawtooth', duration: i === 3 ? 0.17 : 0.09, delay: i * 0.095, gain: 0.045, cutoff: 2600 }));
    [261.63, 523.25, 659.25, 783.99, 1046.5].forEach((f) => playTone(c, { freq: f, type: 'triangle', duration: 0.56, delay: 0.57, gain: 0.05 }));
  },
  lose: (c) => [293.66, 277.18, 261.63, 246.94].forEach((f, i) => playTone(c, { freq: f, endFreq: f * 0.92, type: 'sawtooth', duration: i === 3 ? 0.7 : 0.28, delay: i * 0.31, gain: 0.07, cutoff: 950 })),
  draw: (c) => {
    playTone(c, { freq: 392, type: 'triangle', duration: 0.13, gain: 0.055 });
    playTone(c, { freq: 293.66, type: 'triangle', duration: 0.18, delay: 0.15, gain: 0.045 });
  },
};

export function playSound(name) {
  if (isSoundMuted() || getSfxVolume() === 0 || !SFX[name]) return;
  try {
    const ctx = getCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    SFX[name](ctx);
  } catch {}
}

let cachedSnapshot = null;
export function getSoundSnapshot() {
  const muted = isSoundMuted();
  const musicVolume = getMusicVolume();
  const sfxVolume = getSfxVolume();
  if (
    !cachedSnapshot ||
    cachedSnapshot.muted !== muted ||
    cachedSnapshot.musicVolume !== musicVolume ||
    cachedSnapshot.sfxVolume !== sfxVolume
  ) {
    cachedSnapshot = { muted, musicVolume, sfxVolume };
  }
  return cachedSnapshot;
}

export function resetSoundEngineForTests() {
  stopMusic();
  cachedMuted = null; cachedMusicVol = null; cachedSfxVol = null;
  musicStep = 0; audioCtx = null; musicMasterGain = null;
}
