const MUTE_STORAGE_KEY = 'gaming_arena_sound_muted';
const MUSIC_VOL_KEY = 'gaming_arena_music_volume';
const SFX_VOL_KEY = 'gaming_arena_sfx_volume';
const DEFAULT_MUSIC_VOL = 35;
const DEFAULT_SFX_VOL = 80;

const STEP_DUR = 0.125; // 120 BPM 16th note
const LOOKAHEAD_SEC = 0.14;
const SCHEDULER_MS = 40;
const TOTAL_STEPS = 128; // 8 bars x 16 steps (16s loop)

let audioCtx = null;
let musicMasterGain = null;
let musicBus = null;
let noiseBuffer = null;
let noiseBufferCtx = null;
let musicTimerId = null;
let musicStep = 0;
let musicNextTime = 0;
let musicRunning = false;

let cachedMuted = null;
let cachedMusicVol = null;
let cachedSfxVol = null;
let cachedSnapshot = null;
const listeners = new Set();
let storageBound = false;

function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

// 8-bar retro synthwave-arcade progression: Am9 -> Fmaj7 -> Cadd9 -> G6 -> Dm7 -> Fmaj7 -> Am7 -> G6
const BARS = [
  { bass: 45, pad: [57, 60, 64, 67], arp: [64, 67, 71, 72] },
  { bass: 41, pad: [53, 57, 60, 64], arp: [60, 64, 67, 69] },
  { bass: 48, pad: [55, 60, 64, 67], arp: [64, 67, 72, 74] },
  { bass: 43, pad: [55, 59, 62, 64], arp: [62, 64, 67, 71] },
  { bass: 50, pad: [57, 60, 62, 65], arp: [62, 65, 69, 72] },
  { bass: 41, pad: [53, 57, 60, 64], arp: [60, 64, 67, 69] },
  { bass: 45, pad: [55, 57, 60, 64], arp: [64, 67, 69, 72] },
  { bass: 43, pad: [55, 59, 62, 64], arp: [62, 64, 67, 71] },
];

// Each entry: [stepInBar, midiNote, lengthInSteps]
const MELODY_BARS = [
  [[0, 76, 3], [3, 74, 2], [6, 72, 2], [8, 76, 2], [10, 79, 4], [14, 76, 2]],
  [[0, 72, 3], [3, 69, 2], [6, 72, 2], [8, 76, 3], [12, 74, 2], [14, 72, 2]],
  [[0, 79, 3], [3, 76, 2], [6, 74, 2], [8, 72, 3], [12, 74, 2], [14, 76, 2]],
  [[0, 74, 4], [4, 71, 2], [6, 74, 2], [8, 76, 3], [12, 74, 3]],
  [[0, 77, 3], [3, 76, 2], [6, 74, 2], [8, 72, 2], [10, 74, 4], [14, 77, 2]],
  [[0, 81, 3], [3, 79, 2], [6, 76, 2], [8, 77, 3], [12, 76, 2], [14, 72, 2]],
  [[0, 76, 2], [2, 72, 2], [4, 76, 2], [6, 79, 2], [8, 81, 4], [12, 79, 2], [14, 76, 2]],
  [[0, 74, 3], [3, 76, 2], [6, 74, 2], [8, 71, 3], [12, 72, 2], [14, 74, 2]],
];

function clampPct(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
}

function readMuted() {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function readVol(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : clampPct(raw, fallback);
  } catch {
    return fallback;
  }
}

let ephemeralAudioMode = false;

export function setSoundEphemeral(enabled) {
  ephemeralAudioMode = Boolean(enabled);
}

function writeStorage(key, val) {
  if (ephemeralAudioMode) return;
  try {
    localStorage.setItem(key, String(val));
  } catch {
    // Ignore storage errors
  }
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

function emit() {
  const snap = getSoundSnapshot();
  listeners.forEach((fn) => {
    try {
      fn(snap);
    } catch {
      // Ignore subscriber errors
    }
  });
}

function syncMusicGain() {
  if (!audioCtx || !musicMasterGain) return;
  const target = isSoundMuted() || getMusicVolume() === 0 ? 0.0001 : (getMusicVolume() / 100) * 0.48;
  try {
    musicMasterGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.04);
  } catch {
    musicMasterGain.gain.value = target;
  }
}

export function setSoundMuted(muted) {
  cachedMuted = Boolean(muted);
  writeStorage(MUTE_STORAGE_KEY, cachedMuted ? '1' : '0');
  syncMusicGain();
  emit();
  return cachedMuted;
}

export function toggleSoundMute() {
  return setSoundMuted(!isSoundMuted());
}

export function setMusicVolume(vol) {
  cachedMusicVol = clampPct(vol, DEFAULT_MUSIC_VOL);
  writeStorage(MUSIC_VOL_KEY, cachedMusicVol);
  if (cachedMusicVol > 0 && isSoundMuted()) {
    cachedMuted = false;
    writeStorage(MUTE_STORAGE_KEY, '0');
  }
  startMusic();
  syncMusicGain();
  emit();
  return cachedMusicVol;
}

export function setSfxVolume(vol) {
  cachedSfxVol = clampPct(vol, DEFAULT_SFX_VOL);
  writeStorage(SFX_VOL_KEY, cachedSfxVol);
  if (cachedSfxVol > 0 && isSoundMuted()) {
    cachedMuted = false;
    writeStorage(MUTE_STORAGE_KEY, '0');
  }
  syncMusicGain();
  emit();
  return cachedSfxVol;
}

function onStorage(e) {
  if (e.key === MUTE_STORAGE_KEY) {
    cachedMuted = e.newValue === '1';
    syncMusicGain();
    emit();
  }
  if (e.key === MUSIC_VOL_KEY) {
    cachedMusicVol = readVol(MUSIC_VOL_KEY, DEFAULT_MUSIC_VOL);
    syncMusicGain();
    emit();
  }
  if (e.key === SFX_VOL_KEY) {
    cachedSfxVol = readVol(SFX_VOL_KEY, DEFAULT_SFX_VOL);
    emit();
  }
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
      if (typeof audioCtx.createDynamicsCompressor === 'function') {
        const comp = audioCtx.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.008;
        comp.release.value = 0.14;
        comp.connect(musicMasterGain);
        musicBus = comp;
      } else {
        musicBus = musicMasterGain;
      }
    }
  }
  return audioCtx;
}

function getNoiseBuffer(ctx) {
  if (!ctx || typeof ctx.createBuffer !== 'function') return null;
  if (noiseBufferCtx !== ctx || !noiseBuffer) {
    const rate = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(rate * 0.8));
    const buf = ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuffer = buf;
    noiseBufferCtx = ctx;
  }
  return noiseBuffer;
}

function playNoise(ctx, dest, { time, duration = 0.04, filterType = 'bandpass', freq = 1400, endFreq = null, q = 1.2, gain = 0.08 }) {
  const buf = getNoiseBuffer(ctx);
  if (!buf || typeof ctx.createBufferSource !== 'function' || typeof ctx.createBiquadFilter !== 'function') return;
  const src = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();
  src.buffer = buf;
  filter.type = filterType;
  filter.Q.setValueAtTime(q, time);
  filter.frequency.setValueAtTime(Math.max(40, freq), time);
  if (endFreq) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), time + duration);
  }
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, gain), time + Math.min(0.004, duration * 0.25));
  env.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  src.connect(filter);
  filter.connect(env);
  env.connect(dest);
  const offset = Math.random() * 0.35;
  src.start(time, offset, duration + 0.02);
  src.stop(time + duration + 0.03);
}

function triggerKick(ctx, dest, time) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(148, time);
  osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(0.42, time + 0.005);
  env.gain.exponentialRampToValueAtTime(0.0001, time + 0.17);
  osc.connect(env);
  env.connect(dest);
  osc.start(time);
  osc.stop(time + 0.19);
}

function triggerSnare(ctx, dest, time, gain = 0.17) {
  playNoise(ctx, dest, { time, duration: 0.13, filterType: 'bandpass', freq: 1550, endFreq: 950, q: 0.9, gain });
  const body = ctx.createOscillator();
  const env = ctx.createGain();
  body.type = 'triangle';
  body.frequency.setValueAtTime(210, time);
  body.frequency.exponentialRampToValueAtTime(105, time + 0.06);
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(gain * 0.72, time + 0.003);
  env.gain.exponentialRampToValueAtTime(0.0001, time + 0.08);
  body.connect(env);
  env.connect(dest);
  body.start(time);
  body.stop(time + 0.09);
}

function triggerHat(ctx, dest, time, open = false, gain = 0.065) {
  playNoise(ctx, dest, {
    time,
    duration: open ? 0.16 : 0.038,
    filterType: 'highpass',
    freq: open ? 6800 : 7800,
    q: 0.8,
    gain,
  });
}

function triggerBass(ctx, dest, time, midi, dur) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(midiToFreq(midi), time);
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(0.24, time + 0.008);
  env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
  if (typeof ctx.createBiquadFilter === 'function') {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.setValueAtTime(2.4, time);
    f.frequency.setValueAtTime(980, time);
    f.frequency.exponentialRampToValueAtTime(210, time + dur);
    osc.connect(f);
    f.connect(env);
  } else {
    osc.connect(env);
  }
  env.connect(dest);
  osc.start(time);
  osc.stop(time + dur + 0.02);
}

function triggerPad(ctx, dest, time, notes, dur) {
  notes.forEach((midi, idx) => {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(midiToFreq(midi) * (idx % 2 === 0 ? 0.9985 : 1.0015), time);
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.05, time + 0.09);
    env.gain.setValueAtTime(0.044, time + Math.max(0.11, dur - 0.16));
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    if (typeof ctx.createBiquadFilter === 'function') {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(920, time);
      osc.connect(f);
      f.connect(env);
    } else {
      osc.connect(env);
    }
    env.connect(dest);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  });
}

function triggerArp(ctx, dest, time, midi) {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(midiToFreq(midi), time);
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(0.085, time + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, time + 0.12);
  if (typeof ctx.createBiquadFilter === 'function') {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2200, time);
    f.frequency.exponentialRampToValueAtTime(800, time + 0.11);
    osc.connect(f);
    f.connect(env);
  } else {
    osc.connect(env);
  }
  env.connect(dest);
  osc.start(time);
  osc.stop(time + 0.14);
}

function triggerLead(ctx, dest, time, midi, durSteps) {
  const dur = Math.max(0.12, durSteps * STEP_DUR * 0.94);
  const freq = midiToFreq(midi);
  [
    { type: 'triangle', detune: 0, gain: 0.15, cutoff: 2600 },
    { type: 'square', detune: 1.003, gain: 0.048, cutoff: 1750 },
  ].forEach((voice) => {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = voice.type;
    osc.frequency.setValueAtTime(voice.detune ? freq * voice.detune : freq, time);
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(voice.gain, time + 0.012);
    env.gain.setValueAtTime(voice.gain * 0.72, time + Math.min(0.06, dur * 0.35));
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    if (typeof ctx.createBiquadFilter === 'function') {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(voice.cutoff, time);
      f.frequency.exponentialRampToValueAtTime(voice.cutoff * 0.52, time + dur);
      osc.connect(f);
      f.connect(env);
    } else {
      osc.connect(env);
    }
    env.connect(dest);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  });
}

function playMusicStep(ctx, stepIdx, time) {
  const dest = musicBus || musicMasterGain;
  if (!dest) return;
  const barIdx = Math.floor(stepIdx / 16);
  const s = stepIdx % 16;
  const bar = BARS[barIdx];

  // Drums
  if (s === 0 || s === 4 || s === 8 || s === 12 || (barIdx % 2 === 1 && s === 14)) {
    triggerKick(ctx, dest, time);
  }
  if (s === 4 || s === 12) {
    triggerSnare(ctx, dest, time, 0.17);
  } else if (barIdx === 7 && s === 14) {
    triggerSnare(ctx, dest, time, 0.11);
  }
  if ((barIdx === 3 || barIdx === 7) && s === 14) {
    triggerHat(ctx, dest, time, true, 0.075);
  } else if (s === 2 || s === 6 || s === 10 || s === 14) {
    triggerHat(ctx, dest, time, false, 0.065);
  } else if (s % 2 === 1) {
    triggerHat(ctx, dest, time, false, 0.028);
  }

  // Synth bass (8th-note octave bounce + turnaround walk into Am)
  if (s % 2 === 0) {
    let bassNote = s % 4 === 0 ? bar.bass : bar.bass + 12;
    if (barIdx === 7 && s === 12) bassNote = 45;
    if (barIdx === 7 && s === 14) bassNote = 47;
    triggerBass(ctx, dest, time, bassNote, STEP_DUR * 1.65);
  }

  // Warm chord pad (two soft swells per bar)
  if (s === 0 || s === 8) {
    triggerPad(ctx, dest, time, bar.pad, STEP_DUR * 7.8);
  }

  // Shimmer arpeggio in the 16th-note pockets
  if (s % 2 === 1) {
    const arpIdx = ((s - 1) / 2) % bar.arp.length;
    triggerArp(ctx, dest, time, bar.arp[arpIdx]);
  }

  // Hero melody phrase
  const melodyEvents = MELODY_BARS[barIdx];
  for (let i = 0; i < melodyEvents.length; i += 1) {
    if (melodyEvents[i][0] === s) {
      triggerLead(ctx, dest, time, melodyEvents[i][1], melodyEvents[i][2]);
      break;
    }
  }
}

function scheduleMusic() {
  if (!musicRunning) return;
  const ctx = getCtx();
  if (!ctx || !musicMasterGain) return;
  const hidden = typeof document !== 'undefined' && document.hidden;
  if (ctx.state !== 'running' || hidden || isSoundMuted() || getMusicVolume() === 0) {
    musicNextTime = ctx.currentTime + 0.06;
    return;
  }
  if (musicNextTime < ctx.currentTime - 0.1) {
    musicNextTime = ctx.currentTime + 0.05;
  }
  while (musicNextTime < ctx.currentTime + LOOKAHEAD_SEC) {
    playMusicStep(ctx, musicStep, musicNextTime);
    musicNextTime += STEP_DUR;
    musicStep = (musicStep + 1) % TOTAL_STEPS;
  }
}

export function startMusic() {
  const ctx = getCtx();
  if (!ctx || musicTimerId !== null) return;
  syncMusicGain();
  musicNextTime = ctx.currentTime + 0.05;
  musicRunning = true;
  musicTimerId = setInterval(scheduleMusic, SCHEDULER_MS);
}

export function stopMusic() {
  musicRunning = false;
  musicNextTime = 0;
  if (musicTimerId !== null) {
    clearInterval(musicTimerId);
    musicTimerId = null;
  }
}

export function unlockAudio() {
  try {
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {
        // Autoplay policy may block until a gesture completes
      });
    }
    startMusic();
    syncMusicGain();
  } catch {
    // Ignore audio initialization errors
  }
}

function getSfxScale() {
  return isSoundMuted() ? 0 : getSfxVolume() / 100;
}

function playTone(ctx, { freq, endFreq, type = 'square', duration = 0.08, delay = 0, gain = 0.06, cutoff = null }) {
  const scale = getSfxScale();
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
    osc.connect(f);
    f.connect(vol);
  } else {
    osc.connect(vol);
  }
  vol.connect(ctx.destination);
  osc.start(start);
  osc.stop(stop + 0.02);
}

function playSfxNoise(ctx, { delay = 0, duration = 0.03, filterType = 'bandpass', freq = 1600, endFreq = null, q = 1.6, gain = 0.08 }) {
  const scale = getSfxScale();
  if (scale <= 0) return;
  playNoise(ctx, ctx.destination, {
    time: ctx.currentTime + delay,
    duration,
    filterType,
    freq,
    endFreq,
    q,
    gain: gain * scale,
  });
}

const SFX = {
  // Crisp tactile mechanical tap
  click: (c) => {
    playTone(c, { freq: 920, endFreq: 380, type: 'triangle', duration: 0.028, gain: 0.07 });
    playSfxNoise(c, { duration: 0.012, filterType: 'bandpass', freq: 2600, q: 1.8, gain: 0.035 });
  },
  // Smooth muted double wood-knock rejection
  locked: (c) => {
    playTone(c, { freq: 185, endFreq: 118, type: 'triangle', duration: 0.075, gain: 0.11, cutoff: 620 });
    playTone(c, { freq: 145, endFreq: 90, type: 'triangle', duration: 0.095, delay: 0.085, gain: 0.12, cutoff: 520 });
    playSfxNoise(c, { duration: 0.018, filterType: 'lowpass', freq: 700, q: 1.0, gain: 0.04 });
    playSfxNoise(c, { delay: 0.085, duration: 0.02, filterType: 'lowpass', freq: 580, q: 1.0, gain: 0.045 });
  },
  // Crisp wooden board piece placement thock
  move: (c) => {
    playTone(c, { freq: 240, endFreq: 92, type: 'triangle', duration: 0.055, gain: 0.14, cutoff: 750 });
    playSfxNoise(c, { duration: 0.024, filterType: 'bandpass', freq: 1750, endFreq: 950, q: 2.2, gain: 0.095 });
    playSfxNoise(c, { duration: 0.008, filterType: 'highpass', freq: 3000, q: 1.0, gain: 0.04 });
  },
  // Punchy board impact + rising fifth chime
  capture: (c) => {
    playTone(c, { freq: 175, endFreq: 58, type: 'triangle', duration: 0.09, gain: 0.17, cutoff: 650 });
    playSfxNoise(c, { duration: 0.045, filterType: 'bandpass', freq: 1450, endFreq: 520, q: 1.5, gain: 0.12 });
    playTone(c, { freq: 523.25, type: 'triangle', duration: 0.075, delay: 0.035, gain: 0.06 });
    playTone(c, { freq: 783.99, type: 'sine', duration: 0.14, delay: 0.07, gain: 0.065 });
  },
  // Cascading wooden dice rattle slowing into a settle clack
  dice: (c) => {
    const bounces = [
      { delay: 0.0, f: 540, n: 2200, g: 0.07 },
      { delay: 0.032, f: 680, n: 1850, g: 0.06 },
      { delay: 0.06, f: 470, n: 2450, g: 0.065 },
      { delay: 0.095, f: 610, n: 1650, g: 0.055 },
      { delay: 0.135, f: 420, n: 2050, g: 0.05 },
      { delay: 0.185, f: 500, n: 1500, g: 0.045 },
      { delay: 0.25, f: 310, n: 1250, g: 0.085 },
    ];
    bounces.forEach((b) => {
      playTone(c, { freq: b.f, endFreq: b.f * 0.58, type: 'triangle', duration: 0.025, delay: b.delay, gain: b.g * 0.85, cutoff: 1400 });
      playSfxNoise(c, { delay: b.delay, duration: 0.018, filterType: 'bandpass', freq: b.n, q: 2.6, gain: b.g });
    });
  },
  // Dramatic bell-brass tritone alert sting
  check: (c) => {
    playTone(c, { freq: 293.66, type: 'triangle', duration: 0.24, gain: 0.075, cutoff: 900 });
    playTone(c, { freq: 587.33, type: 'sawtooth', duration: 0.22, gain: 0.052, cutoff: 1950 });
    playTone(c, { freq: 830.61, type: 'triangle', duration: 0.26, delay: 0.015, gain: 0.065 });
    playTone(c, { freq: 1174.66, type: 'sine', duration: 0.34, delay: 0.07, gain: 0.045 });
  },
  // Sparkling harmonic arcade coin pickup
  coin: (c) => {
    playTone(c, { freq: 987.77, type: 'sine', duration: 0.07, gain: 0.095 });
    playTone(c, { freq: 1975.53, type: 'triangle', duration: 0.055, gain: 0.025 });
    playTone(c, { freq: 1318.51, type: 'sine', duration: 0.28, delay: 0.06, gain: 0.1 });
    playTone(c, { freq: 1323, type: 'sine', duration: 0.26, delay: 0.062, gain: 0.04 });
    playTone(c, { freq: 2637.02, type: 'triangle', duration: 0.22, delay: 0.065, gain: 0.028 });
  },
  // Lush ascending sparkle fanfare with warm root swell
  bonus: (c) => {
    playTone(c, { freq: 261.63, type: 'triangle', duration: 0.52, gain: 0.075, cutoff: 850 });
    [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98].forEach((f, i) => {
      const d = i * 0.055;
      const isLast = i === 5;
      playTone(c, { freq: f, type: 'triangle', duration: isLast ? 0.36 : 0.12, delay: d, gain: isLast ? 0.09 : 0.065 });
      if (isLast) {
        playTone(c, { freq: f * 2, type: 'sine', duration: 0.26, delay: d + 0.01, gain: 0.025 });
      }
    });
  },
  // Kept unchanged per request
  win: (c) => {
    [392, 523.25, 659.25, 783.99, 659.25].forEach((f, i) => playTone(c, { freq: f, type: 'sawtooth', duration: i === 3 ? 0.17 : 0.09, delay: i * 0.095, gain: 0.045, cutoff: 2600 }));
    [261.63, 523.25, 659.25, 783.99, 1046.5].forEach((f) => playTone(c, { freq: f, type: 'triangle', duration: 0.56, delay: 0.57, gain: 0.05 }));
  },
  // Kept unchanged per request
  lose: (c) => [293.66, 277.18, 261.63, 246.94].forEach((f, i) => playTone(c, { freq: f, endFreq: f * 0.92, type: 'sawtooth', duration: i === 3 ? 0.7 : 0.28, delay: i * 0.31, gain: 0.07, cutoff: 950 })),
  // Warm resolving electric-piano cadence
  draw: (c) => {
    [349.23, 440.0].forEach((f) => playTone(c, { freq: f, type: 'triangle', duration: 0.2, gain: 0.055, cutoff: 1100 }));
    [329.63, 392.0].forEach((f) => playTone(c, { freq: f, type: 'triangle', duration: 0.2, delay: 0.2, gain: 0.055, cutoff: 1100 }));
    [261.63, 392.0, 523.25].forEach((f) => playTone(c, { freq: f, type: 'triangle', duration: 0.48, delay: 0.42, gain: 0.05, cutoff: 1050 }));
  },
  // Warm two-note arcade notification chime for room invites
  invite: (c) => {
    playTone(c, { freq: 659.25, type: 'triangle', duration: 0.11, gain: 0.075, cutoff: 1800 });
    playTone(c, { freq: 987.77, type: 'triangle', duration: 0.24, delay: 0.09, gain: 0.08, cutoff: 2200 });
    playTone(c, { freq: 1318.51, type: 'sine', duration: 0.22, delay: 0.11, gain: 0.03 });
  },
  // Soft pop notification for incoming room chat messages
  chat: (c) => {
    playTone(c, { freq: 783.99, type: 'sine', duration: 0.06, gain: 0.045 });
    playTone(c, { freq: 1046.5, type: 'triangle', duration: 0.09, delay: 0.045, gain: 0.035, cutoff: 2400 });
  },
};

export function playSound(name) {
  if (isSoundMuted() || getSfxVolume() === 0 || !SFX[name]) return;
  try {
    const ctx = getCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    SFX[name](ctx);
  } catch {
    // Ignore playback errors in restricted/headless environments
  }
}

export function resetSoundEngineForTests() {
  stopMusic();
  cachedMuted = null;
  cachedMusicVol = null;
  cachedSfxVol = null;
  cachedSnapshot = null;
  musicStep = 0;
  musicNextTime = 0;
  audioCtx = null;
  musicMasterGain = null;
  musicBus = null;
  noiseBuffer = null;
  noiseBufferCtx = null;
}