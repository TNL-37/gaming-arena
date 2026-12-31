import { useEffect, useState } from 'react';

export const IST_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30 (no DST)

export function getIstDateKey(input = Date.now()) {
  const ms = input instanceof Date ? input.getTime() : Number(input);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function getPrevIstDateKey(dateKey) {
  const parsed = Date.parse(`${dateKey}T00:00:00+05:30`);
  if (!Number.isFinite(parsed)) return getIstDateKey(Date.now() - 86400000);
  return getIstDateKey(parsed - 86400000);
}

export function getMsUntilNextIstMidnight(nowMs = Date.now()) {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const shifted = new Date(safeMs + IST_OFFSET_MS);
  const nextShiftedMidnight = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return Math.max(0, nextShiftedMidnight - (safeMs + IST_OFFSET_MS));
}

export function formatIstCountdown(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function useIstDailyCountdown(clockOffsetMs = 0) {
  const offset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const [serverNowMs, setServerNowMs] = useState(() => Date.now() + offset);

  useEffect(() => {
    const id = setInterval(() => {
      setServerNowMs(Date.now() + offset);
    }, 1000);
    return () => clearInterval(id);
  }, [offset]);

  const istDateKey = getIstDateKey(serverNowMs);
  const msLeft = getMsUntilNextIstMidnight(serverNowMs);
  const countdown = formatIstCountdown(msLeft);

  return { istDateKey, msLeft, countdown };
}
