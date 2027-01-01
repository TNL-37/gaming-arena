import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import ResultModal from '../../components/ResultModal';
import { isGuestStorageMode } from '../../localMatchStorage';
import { getScopedStorageKey, loadWordStats, recordWordStats, saveWordStats } from '../wordStats';
import { getPrevIstDateKey, useIstDailyCountdown } from '../../dailyTime';
import {
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  normalizeWordleGuess,
  isValidWordleGuess,
  pickWordleTarget,
  evaluateWordleGuess,
  buildWordleKeyboardStates,
} from './wordleEngine';

const DAILY_STREAK_KEY = 'gaming_arena_daily_wordle_v1';
const WORDLE_STATS_KEY = 'gaming_arena_stats_wordle_v1';

const KB_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['ENTER', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'BACK'],
];

const STATE_STYLES = {
  correct: { background: '#16a34a', borderColor: '#22c55e', color: '#ffffff' },
  present: { background: '#ca8a04', borderColor: '#facc15', color: '#0b1021' },
  absent: { background: '#334155', borderColor: '#475569', color: '#cbd5e1' },
};

function loadDailyMeta(userId = null) {
  if (isGuestStorageMode()) return { streak: 0, lastCompleted: null };
  try {
    const raw = localStorage.getItem(getScopedStorageKey(DAILY_STREAK_KEY, userId));
    if (!raw) return { streak: 0, lastCompleted: null };
    const parsed = JSON.parse(raw);
    return {
      streak: Number(parsed?.streak) || 0,
      lastCompleted: typeof parsed?.lastCompleted === 'string' ? parsed.lastCompleted : null,
    };
  } catch {
    return { streak: 0, lastCompleted: null };
  }
}

function saveDailyMeta(userId, meta) {
  if (isGuestStorageMode() || !meta || typeof meta !== 'object') return;
  try {
    localStorage.setItem(
      getScopedStorageKey(DAILY_STREAK_KEY, userId),
      JSON.stringify({
        streak: Math.max(0, Number(meta.streak) || 0),
        lastCompleted: typeof meta.lastCompleted === 'string' ? meta.lastCompleted : null,
      })
    );
  } catch {
    // Ignore storage errors
  }
}

function recordDailyWin(todayKey, userId = null) {
  const meta = loadDailyMeta(userId);
  if (meta.lastCompleted === todayKey) return meta;
  const yesterdayKey = getPrevIstDateKey(todayKey);
  const nextStreak = meta.lastCompleted === yesterdayKey ? meta.streak + 1 : 1;
  const updated = { streak: nextStreak, lastCompleted: todayKey };
  saveDailyMeta(userId, updated);
  return updated;
}

function isTypingInExternalControl(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], .room-chat-anchor-panel')
  );
}

export default function WordleGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction,
  clockOffsetMs = 0,
  entryCost = 100,
  isGuest = false,
  currentUserId = null,
  resumeData = null,
  completedDailyDate = null,
  resumeHandled = false,
}) {
  const { istDateKey, countdown } = useIstDailyCountdown(clockOffsetMs);
  const initState = resumeData?.resumeState || null;
  const initHasTicket = Boolean(resumeData?.ticketId && initState);
  const initIsDaily = initHasTicket && resumeData.kind === 'daily';
  const initRows = initHasTicket && Array.isArray(initState.guesses) ? initState.guesses : [];
  const initFinished = initHasTicket && Boolean(initState.finished);
  const initWon = initHasTicket && Boolean(initState.won);

  const [mode, setMode] = useState(() => (initIsDaily ? 'DAILY' : 'SIMPLE')); // SIMPLE | DAILY
  const [phase, setPhase] = useState(() =>
    !initHasTicket ? 'READY' : initFinished ? (initWon ? 'WON' : 'LOST') : 'PLAYING'
  ); // READY | PLAYING | WON | LOST
  const [rows, setRows] = useState(() => initRows); // [{ guess, states }]
  const [current, setCurrent] = useState('');
  const [message, setMessage] = useState(() =>
    initHasTicket && !initFinished
      ? initIsDaily
        ? 'RESUMED TODAY\u2019S DAILY ROUND'
        : 'RESUMED PREVIOUS ROUND'
      : ''
  );
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revealedAnswer, setRevealedAnswer] = useState(() =>
    initFinished && !initWon && typeof initState.answer === 'string'
      ? initState.answer.toUpperCase()
      : ''
  );
  const [resultOpen, setResultOpen] = useState(() => initFinished);
  const [confirmSwitch, setConfirmSwitch] = useState(null); // 'SIMPLE' | 'DAILY' | null
  const statsKey = getScopedStorageKey(WORDLE_STATS_KEY, currentUserId);
  const [dailyMeta, setDailyMeta] = useState(() => loadDailyMeta(currentUserId));
  const [dailyDoneDate, setDailyDoneDate] = useState(() =>
    initIsDaily && initFinished ? (resumeData.dateKey || istDateKey) : completedDailyDate
  );
  const [stats, setStats] = useState(() => loadWordStats(statsKey));
  const [statsSyncError, setStatsSyncError] = useState(false);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const ticketIdRef = useRef(initHasTicket && !initFinished ? resumeData.ticketId : null);
  const localTargetRef = useRef(null);
  const dateKeyRef = useRef(resumeData?.dateKey || istDateKey);
  const autoResumedRef = useRef(Boolean(resumeHandled || initHasTicket));
  const shakeTimerRef = useRef(null);

  const refreshAccountStats = useCallback(() => {
    if (!onSoloServerAction || isGuest) return;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      let res = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          res = await onSoloServerAction({ action: 'get_word_stats', gameId: 'wordle' });
        } catch {
          res = { ok: false };
        }
        if (!mountedRef.current) return;
        if (res?.ok) break;
        if (attempt === 0) {
          await wait(600);
          if (!mountedRef.current) return;
        }
      }
      if (!res?.ok) {
        setStatsSyncError(true);
        return;
      }
      setStatsSyncError(false);
      if (res.stats && typeof res.stats === 'object') {
        setStats(saveWordStats(statsKey, res.stats));
      }
      if (res.dailyMeta && typeof res.dailyMeta === 'object') {
        saveDailyMeta(currentUserId, res.dailyMeta);
        setDailyMeta(res.dailyMeta);
      }
    })();
  }, [onSoloServerAction, isGuest, statsKey, currentUserId]);

  useEffect(() => {
    refreshAccountStats();
  }, [refreshAccountStats]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    };
  }, []);

  const triggerShake = useCallback((msg) => {
    setMessage(msg);
    setShake(true);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setShake(false);
    }, 360);
  }, []);

  const keyStates = useMemo(() => buildWordleKeyboardStates(rows), [rows]);

  useEffect(() => {
    if (autoResumedRef.current || !onSoloServerAction || !onStartSession) return;
    autoResumedRef.current = true;
    let cancelled = false;
    onSoloServerAction({ action: 'get_active', gameId: 'wordle' }).then((res) => {
      if (cancelled || !mountedRef.current || !res?.ok || !res.found) return;
      const dk = res.dateKey || istDateKey;
      if (res.completed) {
        setDailyDoneDate(dk);
        setMode('DAILY');
        setPhase('READY');
        setMessage(`DAILY ${dk} DONE \u2022 RESETS IN ${countdown} IST`);
        return;
      }
      if (res.ticket_id) {
        ticketIdRef.current = res.ticket_id;
        dateKeyRef.current = dk;
        const resumedRows = Array.isArray(res.guesses) ? res.guesses : [];
        setMode('DAILY');
        setRows(resumedRows);
        setCurrent('');
        setRevealedAnswer('');
        if (res.finished) {
          setDailyDoneDate(dk);
          if (res.won) {
            ticketIdRef.current = null;
            setPhase('WON');
            setResultOpen(true);
            setDailyMeta(recordDailyWin(dk, currentUserId));
            refreshAccountStats();
          } else {
            ticketIdRef.current = null;
            setRevealedAnswer(typeof res.answer === 'string' ? res.answer.toUpperCase() : '');
            setPhase('LOST');
            setResultOpen(true);
          }
        } else {
          setPhase('PLAYING');
          setMessage('RESUMED TODAY\u2019S DAILY ROUND');
        }
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onSoloServerAction, onStartSession, istDateKey, countdown, currentUserId, refreshAccountStats]);

  const startRound = useCallback(
    async (targetMode = mode) => {
      if (busyRef.current) return;
      const normalizedMode = targetMode === 'DAILY' ? 'DAILY' : 'SIMPLE';
      const modeKey = normalizedMode.toLowerCase();
      const todayKey = istDateKey;

      busyRef.current = true;
      setBusy(true);
      setMessage('');
      setConfirmSwitch(null);
      setResultOpen(false);
      ticketIdRef.current = null;
      localTargetRef.current = null;
      dateKeyRef.current = todayKey;

      try {
        if (onStartSession) {
          const res = await onStartSession(
            modeKey,
            modeKey === 'daily' ? { dateKey: todayKey } : null
          );
          if (!mountedRef.current) return;
          if (!res?.ok) {
            if (res?.error === 'daily_already_completed') {
              const dk = res.dateKey || todayKey;
              setDailyDoneDate(dk);
              setMode('DAILY');
              setPhase('READY');
              setMessage(`DAILY ${dk} DONE \u2022 RESETS IN ${countdown} IST`);
            } else {
              setMessage(res?.message || 'COULD NOT START ROUND');
            }
            return;
          }
          if (res.ticketId) {
            ticketIdRef.current = res.ticketId;
            const resolvedDate = res.dateKey || todayKey;
            dateKeyRef.current = resolvedDate;
            if (res.resumed && normalizedMode === 'DAILY') {
              const resumedRows = Array.isArray(res.guesses) ? res.guesses : [];
              setMode('DAILY');
              setRows(resumedRows);
              setCurrent('');
              if (res.finished) {
                setDailyDoneDate(resolvedDate);
                if (res.won) {
                  ticketIdRef.current = null;
                  setRevealedAnswer('');
                  setPhase('WON');
                  setResultOpen(true);
                  setDailyMeta(recordDailyWin(resolvedDate, currentUserId));
                  refreshAccountStats();
                  onMatchEnd?.(true, resumedRows.length, { guesses: resumedRows.map((r) => r.guess) });
                } else {
                  ticketIdRef.current = null;
                  setRevealedAnswer(typeof res.answer === 'string' ? res.answer.toUpperCase() : '');
                  setPhase('LOST');
                  setResultOpen(true);
                  onMatchEnd?.(false, resumedRows.length, { guesses: resumedRows.map((r) => r.guess) });
                }
              } else {
                setRevealedAnswer('');
                setPhase('PLAYING');
                setMessage('RESUMED TODAY\u2019S DAILY ROUND');
              }
              return;
            }
          } else {
            const seed = `${Date.now()}-${Math.random()}`;
            localTargetRef.current = pickWordleTarget(modeKey, seed, todayKey);
          }
        } else {
          const seed = `${Date.now()}-${Math.random()}`;
          localTargetRef.current = pickWordleTarget(modeKey, seed, todayKey);
        }

        setMode(normalizedMode);
        setRows([]);
        setCurrent('');
        setRevealedAnswer('');
        setPhase('PLAYING');
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [mode, onStartSession, onMatchEnd, istDateKey, countdown, currentUserId, refreshAccountStats]
  );

  const handleSelectModeTab = useCallback(
    (nextMode) => {
      if (busyRef.current) return;
      if (nextMode === mode) {
        setConfirmSwitch(null);
        return;
      }
      if (phase === 'PLAYING' && rows.length > 0) {
        setConfirmSwitch(nextMode);
        return;
      }
      setConfirmSwitch(null);
      setMode(nextMode);
      setPhase('READY');
      setRows([]);
      setCurrent('');
      setRevealedAnswer('');
      setMessage('');
      setResultOpen(false);
    },
    [mode, phase, rows.length]
  );

  const submitGuess = useCallback(async () => {
    if (phase !== 'PLAYING' || busyRef.current) return;
    const guess = normalizeWordleGuess(current);
    if (guess.length !== WORDLE_LENGTH) {
      triggerShake(`NEED ${WORDLE_LENGTH} LETTERS`);
      return;
    }
    if (!isValidWordleGuess(guess)) {
      triggerShake('NOT IN DICTIONARY');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setMessage('');

    try {
      let states = null;
      let won = false;
      let lost = false;
      let answer = '';

      if (ticketIdRef.current && onSoloServerAction) {
        const res = await onSoloServerAction({
          action: 'wordle_guess',
          ticketId: ticketIdRef.current,
          guess,
        });
        if (!mountedRef.current) return;
        if (!res?.ok) {
          if (res?.error === 'invalid_word') {
            triggerShake('NOT IN DICTIONARY');
          } else {
            setMessage(String(res?.error || 'REQUEST FAILED').replace(/_/g, ' ').toUpperCase());
          }
          return;
        }
        states = res.states;
        won = Boolean(res.won);
        lost = Boolean(res.lost);
        answer = typeof res.answer === 'string' ? res.answer.toUpperCase() : '';
      } else {
        const target = localTargetRef.current;
        if (!target) {
          setMessage('START A ROUND TO PLAY');
          return;
        }
        states = evaluateWordleGuess(guess, target);
        won = states.every((st) => st === 'correct');
        lost = !won && rows.length + 1 >= WORDLE_MAX_ATTEMPTS;
        answer = lost ? target.toUpperCase() : '';
      }

      const nextRows = [...rows, { guess, states }];
      setRows(nextRows);
      setCurrent('');

      if (won) {
        ticketIdRef.current = null;
        setPhase('WON');
        setResultOpen(true);
        if (mode === 'DAILY') {
          const dk = dateKeyRef.current || istDateKey;
          setDailyMeta(recordDailyWin(dk, currentUserId));
          setDailyDoneDate(dk);
        }
        setStats(recordWordStats(statsKey, { won: true, attempts: nextRows.length }));
        Promise.resolve(onMatchEnd?.(true, nextRows.length, { guesses: nextRows.map((r) => r.guess) }))
          .then(() => refreshAccountStats());
      } else if (lost) {
        ticketIdRef.current = null;
        if (mode === 'DAILY') {
          setDailyDoneDate(dateKeyRef.current || istDateKey);
        }
        setRevealedAnswer(answer);
        setPhase('LOST');
        setResultOpen(true);
        setStats(recordWordStats(statsKey, { won: false, attempts: nextRows.length }));
        Promise.resolve(onMatchEnd?.(false, nextRows.length, { guesses: nextRows.map((r) => r.guess) }))
          .then(() => refreshAccountStats());
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [phase, current, triggerShake, onSoloServerAction, rows, mode, onMatchEnd, istDateKey, refreshAccountStats, currentUserId, statsKey]);

  const handleKey = useCallback(
    (key) => {
      if (phase !== 'PLAYING' || busyRef.current) return;
      if (key === 'ENTER') {
        submitGuess();
        return;
      }
      if (key === 'BACK') {
        setMessage('');
        setCurrent((prev) => prev.slice(0, -1));
        return;
      }
      if (/^[a-z]$/.test(key)) {
        setMessage('');
        setCurrent((prev) => (prev.length < WORDLE_LENGTH ? prev + key : prev));
      }
    },
    [phase, submitGuess]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || resultOpen) return;
    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingInExternalControl(e.target)) return;
      if (document.querySelector('.modal-backdrop')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        handleKey('ENTER');
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleKey('BACK');
      } else if (/^[a-zA-Z]$/.test(e.key)) {
        handleKey(e.key.toLowerCase());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, resultOpen, handleKey]);

  const activeRowIndex = phase === 'PLAYING' ? rows.length : -1;

  return (
    <>
      <div className="word-game-layout">
        <div className="word-game-board-col">
          <div
            className={`wordle-grid game-board-frame${shake ? ' word-shake' : ''}`}
            aria-label="Wordle board"
          >
            {Array.from({ length: WORDLE_MAX_ATTEMPTS }).map((_, rIdx) => {
              const submitted = rows[rIdx];
              const isCurrent = rIdx === activeRowIndex;
              return Array.from({ length: WORDLE_LENGTH }).map((__, cIdx) => {
                const letter = submitted
                  ? submitted.guess[cIdx]
                  : isCurrent
                    ? current[cIdx] || ''
                    : '';
                const tileState = submitted ? submitted.states[cIdx] : null;
                const stateStyle = tileState ? STATE_STYLES[tileState] : null;
                const isFilled = Boolean(letter) && !tileState;
                return (
                  <div
                    key={`${rIdx}-${cIdx}`}
                    className="wordle-tile"
                    style={{
                      background: stateStyle ? stateStyle.background : '#0b1021',
                      borderColor: stateStyle
                        ? stateStyle.borderColor
                        : isFilled
                          ? '#22d3ee'
                          : isCurrent
                            ? '#475569'
                            : '#263566',
                      color: stateStyle ? stateStyle.color : '#f8fafc',
                    }}
                  >
                    {letter.toUpperCase()}
                  </div>
                );
              });
            })}
          </div>
        </div>

        <div className="word-game-controls-col">
          <div className="word-mode-bar">
            <button
              type="button"
              className={`pixel-tab pixel-tab-sm ${mode === 'SIMPLE' ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
              disabled={busy}
              onClick={() => handleSelectModeTab('SIMPLE')}
            >
              SIMPLE PLAY
            </button>
            <button
              type="button"
              className={`pixel-tab pixel-tab-sm ${mode === 'DAILY' ? 'active' : ''}`}
              style={{
                touchAction: 'manipulation',
                borderColor: mode === 'DAILY' ? '#facc15' : '#a855f7',
                color: mode === 'DAILY' ? '#facc15' : '#d8b4fe',
              }}
              disabled={busy}
              onClick={() => handleSelectModeTab('DAILY')}
            >
              DAILY {dailyMeta.streak > 0 ? `\u{1F525}${dailyMeta.streak}` : ''}
            </button>
          </div>

          <div className="word-meta-row">
            <span style={{ color: mode === 'DAILY' ? '#c084fc' : '#22d3ee' }}>
              {mode === 'DAILY' ? `DAILY ${istDateKey} IST` : 'RANDOM WORD'}
            </span>
            {mode === 'DAILY' && (
              <span style={{ color: '#94a3b8', fontSize: '7.5px' }}>
                RESETS IN {countdown} IST
              </span>
            )}
            <span style={{ color: '#facc15' }}>
              TRIES: {rows.length}/{WORDLE_MAX_ATTEMPTS}
            </span>
            <span className="word-best-pill">
              BEST: {stats.bestAttempt ? `${stats.bestAttempt}/6` : '--'}
            </span>
          </div>
          <div className="word-stats-mini">
            <span>WIN STREAK: <strong>{stats.streak}</strong></span>
            <span>BEST STREAK: <strong>{stats.bestStreak}</strong></span>
            <span>WINS: <strong>{stats.won}/{stats.played}</strong></span>
          </div>

          {confirmSwitch && (
            <div className="word-confirm-strip">
              <span>{mode === 'DAILY' ? 'Pause daily & switch to SIMPLE? (Resume anytime today free)' : `End current round & switch to ${confirmSwitch}?`}</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  style={{ borderColor: '#facc15', color: '#facc15' }}
                  onClick={() => {
                    const target = confirmSwitch;
                    ticketIdRef.current = null;
                    setConfirmSwitch(null);
                    setMode(target);
                    setPhase('READY');
                    setRows([]);
                    setCurrent('');
                    setRevealedAnswer('');
                    setMessage('');
                    setResultOpen(false);
                  }}
                >
                  SWITCH
                </button>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  onClick={() => setConfirmSwitch(null)}
                >
                  CANCEL
                </button>
              </div>
            </div>
          )}

          <div
            className="word-status-line"
            role="status"
            style={{
              color:
                phase === 'WON'
                  ? '#4ade80'
                  : phase === 'LOST'
                    ? '#fb7185'
                    : message
                      ? '#facc15'
                      : '#94a3b8',
            }}
          >
            {busy
              ? 'CHECKING...'
              : message
                ? message
                : phase === 'READY'
                  ? mode === 'DAILY'
                    ? 'GUESS TODAY\u2019S 5-LETTER WORD IN 6 TRIES'
                    : 'GUESS A 5-LETTER WORD IN 6 TRIES'
                  : phase === 'WON'
                    ? `SOLVED IN ${rows.length}/${WORDLE_MAX_ATTEMPTS}!`
                    : phase === 'LOST'
                      ? `ANSWER: ${revealedAnswer || '-----'}`
                      : 'GREEN = SPOT \u2022 YELLOW = IN WORD'}
          </div>

          {phase === 'READY' ? (
            <button
              type="button"
              className="pixel-btn"
              disabled={busy || (mode === 'DAILY' && dailyDoneDate === istDateKey)}
              style={{ '--card-color': mode === 'DAILY' ? '#c084fc' : '#22c55e', maxWidth: '320px' }}
              onClick={() => startRound(mode)}
            >
              {busy
                ? 'STARTING...'
                : mode === 'DAILY'
                  ? dailyDoneDate === istDateKey
                    ? `DAILY DONE \u2022 ${countdown}`
                    : `PLAY DAILY (\u{1FA99} ${entryCost})`
                  : `START SIMPLE (\u{1FA99} ${entryCost})`}
            </button>
          ) : mode === 'DAILY' ? (
            (phase === 'WON' || phase === 'LOST') && (
              <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#c084fc', textAlign: 'center' }}>
                DAILY COMPLETE \u2022 NEXT IN {countdown} IST
              </div>
            )
          ) : (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="pixel-tab pixel-tab-sm"
                disabled={busy}
                style={{ borderColor: '#22c55e', color: '#4ade80', touchAction: 'manipulation' }}
                onClick={() => startRound(mode)}
              >
                FRESH WORD
              </button>
            </div>
          )}

          <div className="word-keyboard" aria-label="On-screen keyboard">
            {KB_ROWS.map((rowKeys, rIdx) => (
              <div key={rIdx} className="word-kb-row">
                {rowKeys.map((k) => {
                  const isSpecial = k === 'ENTER' || k === 'BACK';
                  const st = !isSpecial ? keyStates[k] : null;
                  const styleObj = st ? STATE_STYLES[st] : null;
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`word-kb-key${isSpecial ? ' wide' : ''}`}
                      disabled={phase !== 'PLAYING' || busy}
                      aria-label={k === 'BACK' ? 'Backspace' : k === 'ENTER' ? 'Enter' : k.toUpperCase()}
                      style={
                        styleObj
                          ? {
                              background: styleObj.background,
                              borderColor: styleObj.borderColor,
                              color: styleObj.color,
                            }
                          : undefined
                      }
                      onClick={() => handleKey(k)}
                    >
                      {k === 'BACK' ? '\u232B' : k === 'ENTER' ? 'ENT' : k.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="word-dist-card" aria-label="Wordle attempts distribution">
            <div className="word-dist-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span>ATTEMPTS VS GAMES WON</span>
              {statsSyncError && (
                <button
                  type="button"
                  onClick={refreshAccountStats}
                  style={{ background: 'none', border: 'none', color: '#f59e0b', fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                >
                  RETRY SYNC
                </button>
              )}
            </div>
            {Array.from({ length: WORDLE_MAX_ATTEMPTS }).map((_, i) => {
              const attemptNum = i + 1;
              const count = Number(stats.distribution?.[String(attemptNum)]) || 0;
              const maxCount = Math.max(
                1,
                ...Array.from({ length: WORDLE_MAX_ATTEMPTS }).map(
                  (__, j) => Number(stats.distribution?.[String(j + 1)]) || 0
                )
              );
              const pct = count > 0 ? Math.max(8, Math.round((count / maxCount) * 100)) : 0;
              return (
                <div key={attemptNum} className="word-dist-row">
                  <span className="word-dist-label">{attemptNum}</span>
                  <div className="word-dist-track">
                    <div
                      className="word-dist-fill"
                      style={{
                        width: `${pct}%`,
                        background:
                          phase === 'WON' && rows.length === attemptNum ? '#22c55e' : '#3b82f6',
                      }}
                    >
                      {count > 0 ? count : ''}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {resultOpen && phase === 'WON' && (
        <ResultModal
          type="win"
          title={mode === 'DAILY' ? 'DAILY WORDLE SOLVED!' : 'WORDLE SOLVED!'}
          subtitle={
            mode === 'DAILY'
              ? `SOLVED IN ${rows.length}/${WORDLE_MAX_ATTEMPTS} \u2022 STREAK: ${dailyMeta.streak} DAY${dailyMeta.streak === 1 ? '' : 'S'}`
              : `SOLVED IN ${rows.length}/${WORDLE_MAX_ATTEMPTS}`
          }
          accentColor="#22c55e"
          onPlayAgain={mode === 'DAILY' ? undefined : () => startRound(mode)}
          secondaryLabel={mode === 'SIMPLE' ? 'TRY DAILY' : 'SIMPLE PLAY'}
          onSecondary={() => startRound(mode === 'SIMPLE' ? 'DAILY' : 'SIMPLE')}
        />
      )}

      {resultOpen && phase === 'LOST' && (
        <ResultModal
          type="lose"
          title="OUT OF TRIES"
          subtitle={`WORD WAS: ${revealedAnswer || 'UNKNOWN'} \u2022 MODE: ${mode}`}
          accentColor="#f43f5e"
          onPlayAgain={mode === 'DAILY' ? undefined : () => startRound(mode)}
          secondaryLabel={mode === 'SIMPLE' ? 'TRY DAILY' : 'SIMPLE PLAY'}
          onSecondary={() => startRound(mode === 'SIMPLE' ? 'DAILY' : 'SIMPLE')}
        />
      )}
    </>
  );
}
