import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  isGuestStorageMode,
  saveLocalMatch,
  loadLocalMatch,
  clearLocalMatch,
} from '../../localMatchStorage';
import { getPrevIstDateKey, useIstDailyCountdown } from '../../dailyTime';
import { getScopedStorageKey, loadWordStats, recordWordStats, saveWordStats } from '../wordStats';
import {
  PATH_DOOM_LENGTH,
  PATH_DOOM_TARGET,
  normalizeLadderWord,
  getChangedLetterIndex,
  getShortestPathToDoom,
  pickPathToDoomPuzzle,
  validateLadderStep,
} from './pathToDoomEngine';

const DAILY_STREAK_KEY = 'gaming_arena_daily_path_to_doom_v1';
const PATH_DOOM_STATS_KEY = 'gaming_arena_stats_path_to_doom_v1';

const KB_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['ENTER', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'BACK'],
];

const ERR_LABELS = {
  must_be_4_letters: 'NEED 4 LETTERS',
  invalid_word: 'NOT IN DICTIONARY',
  change_one_letter: 'CHANGE EXACTLY 1 LETTER',
  already_used: 'WORD ALREADY USED',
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

export default function PathToDoomGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction = null,
  clockOffsetMs = 0,
  currentUserId = null,
  entryCost = 100,
  isGuest = false,
  resumeData = null,
  completedDailyDate = null,
  resumeHandled = false,
}) {
  const { istDateKey, countdown } = useIstDailyCountdown(clockOffsetMs);
  const initRs = resumeData?.resumeState || null;
  const initStart = initRs?.startWord ? normalizeLadderWord(initRs.startWord) : '';
  const initHasTicket = Boolean(resumeData?.ticketId && initStart);
  const initIsDaily = initHasTicket && resumeData.kind === 'daily';
  const initLadder =
    initHasTicket && Array.isArray(initRs.ladder) && initRs.ladder.length > 0 && normalizeLadderWord(initRs.ladder[0]) === initStart
      ? initRs.ladder.map((w) => normalizeLadderWord(w))
      : initHasTicket
        ? [initStart]
        : [];

  const [mode, setMode] = useState(() => (initIsDaily ? 'DAILY' : 'SIMPLE')); // SIMPLE | DAILY
  const [phase, setPhase] = useState(() => (initHasTicket ? 'PLAYING' : 'READY')); // READY | PLAYING | WON | LOST
  const [startWord, setStartWord] = useState(() => initStart);
  const [goalWord, setGoalWord] = useState(() =>
    initHasTicket ? normalizeLadderWord(initRs.goalWord || PATH_DOOM_TARGET) : PATH_DOOM_TARGET
  );
  const [minSteps, setMinSteps] = useState(() => (initHasTicket ? Number(initRs.minSteps) || 3 : 0));
  const [maxAttempts, setMaxAttempts] = useState(() => (initHasTicket ? Number(initRs.maxAttempts) || 8 : 0));
  const [ladder, setLadder] = useState(() => initLadder);
  const [current, setCurrent] = useState('');
  const [activeIdx, setActiveIdx] = useState(null);
  const [message, setMessage] = useState(() =>
    initHasTicket
      ? initIsDaily
        ? 'RESUMED TODAY\u2019S DAILY RUN'
        : 'RESUMED PREVIOUS RUN'
      : ''
  );
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const [solutionPath, setSolutionPath] = useState(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(null);
  const statsKey = getScopedStorageKey(PATH_DOOM_STATS_KEY, currentUserId);
  const [dailyMeta, setDailyMeta] = useState(() => loadDailyMeta(currentUserId));
  const [dailyDoneDate, setDailyDoneDate] = useState(() => completedDailyDate);
  const [stats, setStats] = useState(() => loadWordStats(statsKey));
  const [statsSyncError, setStatsSyncError] = useState(false);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const dateKeyRef = useRef(resumeData?.dateKey || istDateKey);
  const ticketIdRef = useRef(initHasTicket ? resumeData.ticketId : null);
  const autoResumedRef = useRef(Boolean(resumeHandled || initHasTicket));

  const refreshAccountStats = useCallback(() => {
    if (!onSoloServerAction || isGuest) return;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      let res = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          res = await onSoloServerAction({ action: 'get_word_stats', gameId: 'path-to-doom' });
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
  const shakeTimerRef = useRef(null);
  const ladderEndRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (ladder.length > 1) {
      ladderEndRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [ladder.length]);

  const triggerShake = useCallback((msg) => {
    setMessage(msg);
    setShake(true);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setShake(false);
    }, 360);
  }, []);

  useEffect(() => {
    if (autoResumedRef.current || !onSoloServerAction || !onStartSession) return;
    autoResumedRef.current = true;
    let cancelled = false;
    onSoloServerAction({ action: 'get_active', gameId: 'path-to-doom' }).then((res) => {
      if (cancelled || !mountedRef.current || !res?.ok || !res.found) return;
      const dk = res.dateKey || istDateKey;
      if (res.completed) {
        setDailyDoneDate(dk);
        setMode('DAILY');
        setPhase('READY');
        setMessage(`DAILY ${dk} DONE \u2022 RESETS IN ${countdown} IST`);
        return;
      }
      if (res.ticket_id && res.startWord) {
        const startW = normalizeLadderWord(res.startWord);
        const goalW = normalizeLadderWord(res.goalWord || PATH_DOOM_TARGET);
        const srvLadder = Array.isArray(res.ladder) && res.ladder.length > 0 && res.ladder[0] === startW
          ? res.ladder.map((w) => normalizeLadderWord(w))
          : null;
        const saved = loadLocalMatch('path-to-doom-daily', currentUserId);
        const localLadder =
          saved && saved.dateKey === dk && saved.startWord === startW && Array.isArray(saved.ladder) && saved.ladder[0] === startW
            ? saved.ladder
            : [startW];
        const restored = srvLadder && srvLadder.length >= localLadder.length ? srvLadder : localLadder;
        ticketIdRef.current = res.ticket_id;
        dateKeyRef.current = dk;
        setMode('DAILY');
        setStartWord(startW);
        setGoalWord(goalW);
        setMinSteps(Number(res.minSteps) || 3);
        setMaxAttempts(Number(res.maxAttempts) || 8);
        setLadder(restored);
        setCurrent('');
        setPhase('PLAYING');
        setMessage('RESUMED TODAY\u2019S DAILY RUN');
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onSoloServerAction, onStartSession, istDateKey, countdown, currentUserId]);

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
      setSolutionPath(null);
      setActiveIdx(null);
      dateKeyRef.current = todayKey;

      try {
        let puzzle = null;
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
            if (!res.startWord) {
              setMessage('SERVER UPDATE REQUIRED FOR PATH TO DOOM');
              return;
            }
            puzzle = {
              startWord: normalizeLadderWord(res.startWord),
              goalWord: normalizeLadderWord(res.goalWord || PATH_DOOM_TARGET),
              minSteps: Number(res.minSteps) || 3,
              maxAttempts: Number(res.maxAttempts) || 8,
            };
            dateKeyRef.current = res.dateKey || todayKey;
            if (res.resumed && normalizedMode === 'DAILY') {
              const srvLadder =
                Array.isArray(res.ladder) && res.ladder.length > 0 && res.ladder[0] === puzzle.startWord
                  ? res.ladder.map((w) => normalizeLadderWord(w))
                  : null;
              const saved = loadLocalMatch('path-to-doom-daily', currentUserId);
              const localLadder =
                saved &&
                saved.dateKey === dateKeyRef.current &&
                saved.startWord === puzzle.startWord &&
                Array.isArray(saved.ladder) &&
                saved.ladder[0] === puzzle.startWord
                  ? saved.ladder
                  : [puzzle.startWord];
              const restoredLadder = srvLadder && srvLadder.length >= localLadder.length ? srvLadder : localLadder;
              setMode('DAILY');
              setStartWord(puzzle.startWord);
              setGoalWord(puzzle.goalWord);
              setMinSteps(puzzle.minSteps);
              setMaxAttempts(puzzle.maxAttempts);
              setLadder(restoredLadder);
              setCurrent('');
              setPhase('PLAYING');
              setMessage('RESUMED TODAY\u2019S DAILY RUN');
              return;
            }
          } else {
            const seed = `${Date.now()}-${Math.random()}`;
            puzzle = pickPathToDoomPuzzle(modeKey, seed, todayKey);
          }
        } else {
          const seed = `${Date.now()}-${Math.random()}`;
          puzzle = pickPathToDoomPuzzle(modeKey, seed, todayKey);
        }

        setMode(normalizedMode);
        setStartWord(puzzle.startWord);
        setGoalWord(puzzle.goalWord);
        setMinSteps(puzzle.minSteps);
        setMaxAttempts(puzzle.maxAttempts);
        setLadder([puzzle.startWord]);
        if (normalizedMode === 'DAILY') {
          saveLocalMatch('path-to-doom-daily', currentUserId, {
            dateKey: dateKeyRef.current,
            startWord: puzzle.startWord,
            ladder: [puzzle.startWord],
          });
        }
        setCurrent('');
        setPhase('PLAYING');
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [mode, onStartSession, istDateKey, countdown, currentUserId]
  );

  const handleSelectModeTab = useCallback(
    (nextMode) => {
      if (busyRef.current) return;
      if (nextMode === mode) {
        setConfirmSwitch(null);
        return;
      }
      if (phase === 'PLAYING' && ladder.length > 1) {
        setConfirmSwitch(nextMode);
        return;
      }
      setConfirmSwitch(null);
      setMode(nextMode);
      setPhase('READY');
      setStartWord('');
      setLadder([]);
      setCurrent('');
      setActiveIdx(null);
      setSolutionPath(null);
      setMessage('');
      setResultOpen(false);
    },
    [mode, phase, ladder.length]
  );

  const prevWord = ladder.length > 0 ? ladder[ladder.length - 1] : '';
  const stepsUsed = Math.max(0, ladder.length - 1);

  const submitStep = useCallback(() => {
    if (phase !== 'PLAYING' || busyRef.current || !prevWord) return;
    const candidate = normalizeLadderWord(current);
    const check = validateLadderStep(prevWord, candidate, ladder);
    if (!check.ok) {
      triggerShake(ERR_LABELS[check.error] || 'INVALID WORD');
      return;
    }

    const nextWord = check.word;
    const nextLadder = [...ladder, nextWord];
    const nextSteps = nextLadder.length - 1;
    setLadder(nextLadder);
    setCurrent('');
    setActiveIdx(null);
    setMessage('');

    if (nextWord === goalWord) {
      setPhase('WON');
      setResultOpen(true);
      if (mode === 'DAILY') {
        const dk = dateKeyRef.current || istDateKey;
        setDailyMeta(recordDailyWin(dk, currentUserId));
        setDailyDoneDate(dk);
        clearLocalMatch('path-to-doom-daily', currentUserId);
      }
      setStats(recordWordStats(statsKey, { won: true, attempts: nextSteps }));
      Promise.resolve(onMatchEnd?.(true, nextSteps, { steps: nextLadder }))
        .then(() => refreshAccountStats());
      return;
    }

    if (nextSteps >= maxAttempts) {
      const shortest = getShortestPathToDoom(startWord);
      setSolutionPath(shortest);
      setPhase('LOST');
      setResultOpen(true);
      if (mode === 'DAILY') {
        setDailyDoneDate(dateKeyRef.current || istDateKey);
        clearLocalMatch('path-to-doom-daily', currentUserId);
      }
      setStats(recordWordStats(statsKey, { won: false, attempts: nextSteps }));
      Promise.resolve(onMatchEnd?.(false, nextSteps, { steps: nextLadder }))
        .then(() => refreshAccountStats());
      return;
    }

    if (mode === 'DAILY') {
      saveLocalMatch('path-to-doom-daily', currentUserId, {
        dateKey: dateKeyRef.current || istDateKey,
        startWord,
        ladder: nextLadder,
      });
    }
    if (ticketIdRef.current && onSoloServerAction) {
      onSoloServerAction({
        action: 'path_to_doom_step',
        ticketId: ticketIdRef.current,
        ladder: nextLadder,
      }).catch(() => {});
    }
  }, [phase, prevWord, current, ladder, triggerShake, goalWord, mode, onMatchEnd, onSoloServerAction, maxAttempts, startWord, istDateKey, currentUserId, refreshAccountStats, statsKey]);

  const handleKey = useCallback(
    (key) => {
      if (phase !== 'PLAYING' || busyRef.current) return;
      if (key === 'ENTER') {
        submitStep();
        return;
      }
      if (key === 'BACK') {
        setMessage('');
        setActiveIdx(null);
        setCurrent((prev) => prev.slice(0, -1));
        return;
      }
      if (/^[a-z]$/.test(key)) {
        setMessage('');
        if (activeIdx !== null) {
          setCurrent((prev) => {
            if (activeIdx >= prev.length) return prev;
            const chars = prev.split('');
            chars[activeIdx] = key;
            return chars.join('');
          });
          setActiveIdx(null);
          return;
        }
        setCurrent((prev) => (prev.length < PATH_DOOM_LENGTH ? prev + key : prev));
      }
    },
    [phase, submitStep, activeIdx]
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

  const diffIndices = [];
  if (prevWord && current.length === PATH_DOOM_LENGTH) {
    for (let i = 0; i < PATH_DOOM_LENGTH; i++) {
      if (current[i] !== prevWord[i]) diffIndices.push(i);
    }
  }

  return (
    <>
      <div className="word-game-layout">
        <div className="word-game-board-col">
          <div className="doom-board-card game-board-frame">
            <div className="doom-banner-row">
              <div className="doom-word-badge" style={{ borderColor: '#22d3ee', color: '#22d3ee' }}>
                {startWord ? startWord.toUpperCase() : '????'}
              </div>
              <span className="doom-arrow">{'\u2192'}</span>
              <div className="doom-word-badge" style={{ borderColor: '#f43f5e', color: '#fb7185' }}>
                {goalWord.toUpperCase()}
              </div>
            </div>

            <div className="doom-ladder-list" aria-label="Word ladder steps">
              {ladder.length === 0 ? (
                <div className="doom-empty-hint">
                  CHANGE 1 LETTER PER STEP TO REACH{' '}
                  <strong style={{ color: '#fb7185' }}>DOOM</strong>.
                  <br />
                  EVERY START WORD HAS A GUARANTEED PATH.
                </div>
              ) : (
                ladder.map((word, idx) => {
                  const changedIdx = idx > 0 ? getChangedLetterIndex(ladder[idx - 1], word) : -1;
                  const isGoal = word === goalWord && idx > 0;
                  const isStart = idx === 0;
                  return (
                    <div key={`${idx}-${word}`} className="doom-rung-row">
                      <span className="doom-rung-num">{isStart ? 'S' : idx}</span>
                      <div className="doom-rung-tiles">
                        {word.split('').map((ch, cIdx) => {
                          const isChanged = cIdx === changedIdx;
                          return (
                            <span
                              key={cIdx}
                              className="doom-tile"
                              style={{
                                background: isGoal
                                  ? '#16a34a'
                                  : isChanged
                                    ? '#ca8a04'
                                    : isStart
                                      ? '#0e3a52'
                                      : '#131b36',
                                borderColor: isGoal
                                  ? '#22c55e'
                                  : isChanged
                                    ? '#facc15'
                                    : isStart
                                      ? '#22d3ee'
                                      : '#334a8a',
                                color: isChanged ? '#0b1021' : '#f8fafc',
                              }}
                            >
                              {ch.toUpperCase()}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={ladderEndRef} />
            </div>

            {phase === 'PLAYING' && (
              <div className={`doom-draft-wrap${shake ? ' word-shake' : ''}`}>
                <div className="doom-draft-row">
                  <span className="doom-rung-num" style={{ color: '#22d3ee' }}>
                    {stepsUsed + 1}
                  </span>
                  <div className="doom-rung-tiles">
                    {Array.from({ length: PATH_DOOM_LENGTH }).map((_, idx) => {
                      const ch = current[idx] || '';
                      const isDiff = diffIndices.includes(idx);
                      const isSelected = activeIdx === idx;
                      const tooManyDiffs = diffIndices.length > 1 && isDiff;
                      return (
                        <button
                          key={idx}
                          type="button"
                          className="doom-tile doom-draft-tile"
                          disabled={idx >= current.length}
                          aria-label={`Letter slot ${idx + 1}`}
                          style={{
                            background: isSelected ? '#1e3a5f' : '#0b1021',
                            borderColor: isSelected
                              ? '#22d3ee'
                              : tooManyDiffs
                                ? '#f43f5e'
                                : isDiff
                                  ? '#facc15'
                                  : ch
                                    ? '#60a5fa'
                                    : '#475569',
                            color: tooManyDiffs ? '#fda4af' : isDiff ? '#fde047' : '#f8fafc',
                            cursor: idx < current.length ? 'pointer' : 'default',
                          }}
                          onClick={() => {
                            if (idx < current.length) {
                              setActiveIdx((prev) => (prev === idx ? null : idx));
                            }
                          }}
                        >
                          {ch.toUpperCase()}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  style={{ borderColor: '#38bdf8', color: '#7dd3fc', padding: '5px 8px', fontSize: '7px' }}
                  onClick={() => {
                    if (prevWord) {
                      setCurrent(prevWord);
                      setActiveIdx(null);
                      setMessage('TAP A LETTER TO SWAP IT');
                    }
                  }}
                >
                  COPY PREV
                </button>
              </div>
            )}

            {solutionPath && (
              <div className="doom-solution-box">
                <div style={{ color: '#facc15', marginBottom: '4px' }}>SHORTEST PATH:</div>
                <div style={{ color: '#e2e8f0', overflowWrap: 'anywhere' }}>
                  {solutionPath.map((w) => w.toUpperCase()).join(' \u2192 ')}
                </div>
              </div>
            )}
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
              {mode === 'DAILY' ? `DAILY ${istDateKey} IST` : 'RANDOM START'}
            </span>
            {mode === 'DAILY' && (
              <span style={{ color: '#94a3b8', fontSize: '7.5px' }}>
                RESETS IN {countdown} IST
              </span>
            )}
            <span style={{ color: '#facc15' }}>
              {maxAttempts > 0 ? `STEPS: ${stepsUsed}/${maxAttempts} \u2022 PAR ${minSteps}` : 'GOAL: DOOM'}
            </span>
            <span className="word-best-pill">
              BEST: {stats.bestAttempt ? `${stats.bestAttempt} STEPS` : '--'}
            </span>
          </div>
          <div className="word-stats-mini">
            <span>WIN STREAK: <strong>{stats.streak}</strong></span>
            <span>BEST STREAK: <strong>{stats.bestStreak}</strong></span>
            <span>WINS: <strong>{stats.won}/{stats.played}</strong></span>
          </div>

          {confirmSwitch && (
            <div className="word-confirm-strip">
              <span>{mode === 'DAILY' ? 'Pause daily & switch to SIMPLE? (Resume anytime today free)' : `End current run & switch to ${confirmSwitch}?`}</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  style={{ borderColor: '#facc15', color: '#facc15' }}
                  onClick={() => {
                    const target = confirmSwitch;
                    setConfirmSwitch(null);
                    setMode(target);
                    setPhase('READY');
                    setStartWord('');
                    setLadder([]);
                    setCurrent('');
                    setActiveIdx(null);
                    setSolutionPath(null);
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
              ? 'LOADING...'
              : message
                ? message
                : phase === 'READY'
                  ? 'MORPH THE START WORD TO DOOM'
                  : phase === 'WON'
                    ? `REACHED DOOM IN ${stepsUsed} STEP${stepsUsed === 1 ? '' : 'S'}!`
                    : phase === 'LOST'
                      ? `OUT OF STEPS (${maxAttempts} MAX)`
                      : 'ONE LETTER DIFF \u2022 NO REPEATS'}
          </div>

          {phase === 'READY' ? (
            <button
              type="button"
              className="pixel-btn"
              disabled={busy || (mode === 'DAILY' && dailyDoneDate === istDateKey)}
              style={{ '--card-color': mode === 'DAILY' ? '#c084fc' : '#f97316', maxWidth: '320px' }}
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
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`word-kb-key${isSpecial ? ' wide' : ''}`}
                      disabled={phase !== 'PLAYING' || busy}
                      aria-label={k === 'BACK' ? 'Backspace' : k === 'ENTER' ? 'Enter' : k.toUpperCase()}
                      onClick={() => handleKey(k)}
                    >
                      {k === 'BACK' ? '\u232B' : k === 'ENTER' ? 'ENT' : k.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="word-dist-card" aria-label="Path to Doom steps distribution">
            <div className="word-dist-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span>STEPS VS GAMES WON</span>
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
            {[3, 4, 5, 6, 7, 8, 9, 10].map((stepNum) => {
              const count = Number(stats.distribution?.[String(stepNum)]) || 0;
              const maxCount = Math.max(
                1,
                ...[3, 4, 5, 6, 7, 8, 9, 10].map(
                  (n) => Number(stats.distribution?.[String(n)]) || 0
                )
              );
              const pct = count > 0 ? Math.max(8, Math.round((count / maxCount) * 100)) : 0;
              return (
                <div key={stepNum} className="word-dist-row">
                  <span className="word-dist-label">{stepNum}</span>
                  <div className="word-dist-track">
                    <div
                      className="word-dist-fill"
                      style={{
                        width: `${pct}%`,
                        background:
                          phase === 'WON' && stepsUsed === stepNum ? '#22c55e' : '#f97316',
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
          title={stepsUsed === minSteps ? 'OPTIMAL PATH TO DOOM!' : 'REACHED DOOM!'}
          subtitle={
            mode === 'DAILY'
              ? `${stepsUsed}/${maxAttempts} STEPS (PAR ${minSteps}) \u2022 STREAK: ${dailyMeta.streak} DAY${dailyMeta.streak === 1 ? '' : 'S'}`
              : `${stepsUsed}/${maxAttempts} STEPS (PAR ${minSteps})`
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
          title="DOOM ESCAPED"
          subtitle={
            solutionPath
              ? `SHORTEST: ${solutionPath.map((w) => w.toUpperCase()).join(' \u2192 ')}`
              : `OUT OF STEPS (${maxAttempts} MAX)`
          }
          accentColor="#f43f5e"
          onPlayAgain={mode === 'DAILY' ? undefined : () => startRound(mode)}
          secondaryLabel={mode === 'SIMPLE' ? 'TRY DAILY' : 'SIMPLE PLAY'}
          onSecondary={() => startRound(mode === 'SIMPLE' ? 'DAILY' : 'SIMPLE')}
        />
      )}
    </>
  );
}
