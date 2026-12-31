import { useEffect, useState } from 'react';

export function getUtcDateKey(input = Date.now()) {
  const ms = input instanceof Date ? input.getTime() : Number(input);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString().slice(0, 10);
}

export function getPrevUtcDateKey(dateKey) {
  const parsed = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return getUtcDateKey(Date.now() - 86400000);
  return new Date(parsed - 86400000).toISOString().slice(0, 10);
}

export function getMsUntilNextUtcMidnight(nowMs = Date.now()) {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const d = new Date(safeMs);
  const nextMidnight = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return Math.max(0, nextMidnight - safeMs);
}

export function formatUtcCountdown(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function useUtcDailyCountdown(clockOffsetMs = 0) {
  const offset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  const [serverNowMs, setServerNowMs] = useState(() => Date.now() + offset);

  useEffect(() => {
    const id = setInterval(() => {
      setServerNowMs(Date.now() + offset);
    }, 1000);
    return () => clearInterval(id);
  }, [offset]);

  const utcDateKey = getUtcDateKey(serverNowMs);
  const msLeft = getMsUntilNextUtcMidnight(serverNowMs);
  const countdown = formatUtcCountdown(msLeft);

  return { utcDateKey, msLeft, countdown };
}
