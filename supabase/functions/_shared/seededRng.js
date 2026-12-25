// Deterministic Mulberry32 PRNG shared between frontend engines and solo-server
export function createSeededRng(seedStr) {
  const s = String(seedStr ?? '');
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function encodeDirectionRle(dirs) {
  if (!Array.isArray(dirs) || dirs.length === 0) return '';
  let out = '';
  let cur = dirs[0];
  let count = 1;
  for (let i = 1; i < dirs.length; i++) {
    if (dirs[i] === cur) {
      count++;
    } else {
      out += count > 1 ? `${cur}${count}` : cur;
      cur = dirs[i];
      count = 1;
    }
  }
  out += count > 1 ? `${cur}${count}` : cur;
  return out;
}

export function decodeDirectionRle(rle, maxSteps = 15000) {
  if (typeof rle !== 'string' || rle.length === 0 || rle.length > 32000) return null;
  const out = [];
  let i = 0;
  while (i < rle.length) {
    const ch = rle[i++];
    if (ch !== 'U' && ch !== 'D' && ch !== 'L' && ch !== 'R') return null;
    let numStr = '';
    while (i < rle.length && rle[i] >= '0' && rle[i] <= '9') {
      numStr += rle[i++];
      if (numStr.length > 5) return null;
    }
    const count = numStr ? Number(numStr) : 1;
    if (!Number.isInteger(count) || count < 1 || out.length + count > maxSteps) return null;
    for (let k = 0; k < count; k++) out.push(ch);
  }
  return out;
}
