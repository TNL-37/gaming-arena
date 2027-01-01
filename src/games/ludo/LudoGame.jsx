import { makeTrackedRng, createCloudStateSaver } from '../../cloudSave';
import { useState, useEffect, useCallback, useRef } from 'react';
import { saveLocalMatch, loadLocalMatch, clearLocalMatch } from '../../localMatchStorage';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import OnlineLobby from '../../components/OnlineLobby';
import RoomChat from '../../components/RoomChat';
import { playSound } from '../../soundEngine';
import ResultModal from '../../components/ResultModal';
import { useRoomPresence } from '../../useRoomPresence';
import {
  PLAYER_SLOTS,
  SAFE_COORD_KEYS,
  START_COORD_COLORS,
  getTokenCoord,
  getStepSequence,
  getMovableTokens,
  shouldAutoSelectToken,
  applyTokenMove,
  chooseBestBotToken,
  getLudoRankings,
} from './ludoEngine';

const DICE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function getCellPawnSlot(count, idx) {
  if (count <= 1) return { left: 50, top: 47, w: 80, h: 92 };
  if (count === 2) {
    return idx === 0
      ? { left: 29, top: 50, w: 56, h: 66 }
      : { left: 71, top: 50, w: 56, h: 66 };
  }
  if (count === 3) {
    const pts = [
      [50, 29],
      [28, 69],
      [72, 69],
    ];
    const [left, top] = pts[idx] || [50, 50];
    return { left, top, w: 50, h: 58 };
  }
  if (count === 4) {
    const pts = [
      [29, 30],
      [71, 30],
      [29, 69],
      [71, 69],
    ];
    const [left, top] = pts[idx] || [50, 50];
    return { left, top, w: 46, h: 54 };
  }
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  return {
    left: ((col + 0.5) / cols) * 96 + 2,
    top: ((row + 0.5) / rows) * 96 + 2,
    w: Math.max(24, Math.floor(92 / cols)),
    h: Math.max(28, Math.floor(104 / rows)),
  };
}

const HOME_SPARK_OFFSETS = [
  [0, -56],
  [40, -40],
  [56, 0],
  [40, 40],
  [0, 56],
  [-40, 40],
  [-56, 0],
  [-40, -40],
];

function getHomePawnSlot(slotId, count, idx) {
  let basePts;
  let w = 20;
  let h = 24;
  if (count <= 1) {
    basePts = [[15, 50]];
    w = 20;
    h = 24;
  } else if (count === 2) {
    basePts = [[15, 34], [15, 66]];
    w = 18;
    h = 22;
  } else if (count === 3) {
    basePts = [[13, 24], [17, 50], [13, 76]];
    w = 16;
    h = 20;
  } else {
    basePts = [[11, 21], [18, 39], [18, 61], [11, 79]];
    w = 15;
    h = 19;
  }
  const [bx, by] = basePts[Math.min(idx, basePts.length - 1)];
  if (slotId === 0) return { left: bx, top: by, w, h };
  if (slotId === 1) return { left: by, top: bx, w, h };
  if (slotId === 2) return { left: 100 - bx, top: by, w, h };
  return { left: by, top: 100 - bx, w, h };
}

function LudoHomeCenter({ homeTokensBySlot, homeBurst }) {
  const burstColor = homeBurst?.color || '#facc15';
  return (
    <div
      style={{
        position: 'absolute',
        left: '40%',
        top: '40%',
        width: '20%',
        height: '20%',
        zIndex: homeBurst ? 25 : 8,
        pointerEvents: 'none',
        boxSizing: 'border-box',
        border: '2px solid #0b1021',
      }}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
        }}
      >
        <polygon points="0,0 50,50 0,100" fill="#f43f5e" stroke="#0b1021" strokeWidth="1.5" />
        <polygon points="0,0 100,0 50,50" fill="#22c55e" stroke="#0b1021" strokeWidth="1.5" />
        <polygon points="100,0 100,100 50,50" fill="#facc15" stroke="#0b1021" strokeWidth="1.5" />
        <polygon points="0,100 100,100 50,50" fill="#3b82f6" stroke="#0b1021" strokeWidth="1.5" />
      </svg>

      {[0, 1, 2, 3].map((slotId) => {
        const list = homeTokensBySlot.get(slotId) || [];
        return list.map((tok, idx) => {
          const pos = getHomePawnSlot(slotId, list.length, idx);
          const isNewHome =
            Boolean(homeBurst) &&
            homeBurst.slotId === slotId &&
            homeBurst.tIdx === tok.tIdx;
          return (
            <div
              key={`home-${tok.pIdx}-${tok.tIdx}`}
              className={isNewHome ? 'ludo-pawn-home-pop' : undefined}
              title={`${tok.name} pawn ${tok.tIdx + 1} (HOME)`}
              aria-label={`${tok.name} token ${tok.tIdx + 1} home`}
              style={{
                position: 'absolute',
                left: `${pos.left}%`,
                top: `${pos.top}%`,
                width: `${pos.w}%`,
                height: `${pos.h}%`,
                transform: 'translate(-50%, -50%)',
                zIndex: isNewHome ? 5 : 2 + idx,
              }}
            >
              <LudoPawnIcon color={tok.color} canMove={false} />
            </div>
          );
        });
      })}

      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 4,
          background: '#0b1021',
          border: '1.5px solid #f8fafc',
          borderRadius: '4px',
          padding: '2px 4px',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(5px, 1.5vw, 8px)',
          lineHeight: 1,
          color: '#f8fafc',
          letterSpacing: '0.4px',
          boxShadow: '0 2px 4px rgba(0,0,0,0.6)',
        }}
      >
        HOME
      </div>

      {homeBurst && (
        <div key={homeBurst.key} style={{ position: 'absolute', inset: 0, zIndex: 6 }}>
          <div
            className="ludo-home-ring"
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: '100%',
              height: '100%',
              borderRadius: '50%',
              border: `4px solid ${burstColor}`,
              boxShadow: `0 0 18px ${burstColor}`,
            }}
          />
          {HOME_SPARK_OFFSETS.map(([dx, dy], idx) => (
            <span
              key={idx}
              className="ludo-home-spark"
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                width: '9px',
                height: '9px',
                borderRadius: idx % 2 === 0 ? '50%' : '2px',
                background: idx % 3 === 0 ? '#ffffff' : idx % 3 === 1 ? '#facc15' : burstColor,
                boxShadow: `0 0 6px ${burstColor}`,
                '--dx': `${dx}px`,
                '--dy': `${dy}px`,
              }}
            />
          ))}
          <div
            className="ludo-home-callout"
            style={{
              position: 'absolute',
              left: '50%',
              top: '28%',
              whiteSpace: 'nowrap',
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(10px, 2.8vw, 13px)',
              color: burstColor,
              textShadow: '0 2px 0 #0b1021, 0 0 12px rgba(0,0,0,0.9)',
              background: 'rgba(11, 16, 33, 0.88)',
              border: `2px solid ${burstColor}`,
              borderRadius: '4px',
              padding: '4px 8px',
            }}
          >
            {'\u2B50'} {homeBurst.label}
          </div>
        </div>
      )}
    </div>
  );
}

function LudoPawnIcon({ color, canMove }) {
  return (
    <svg
      viewBox="0 0 32 40"
      aria-hidden="true"
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        overflow: 'visible',
        filter: canMove
          ? 'drop-shadow(0 0 4px #ffffff) drop-shadow(0 2px 2px rgba(0,0,0,0.65))'
          : 'drop-shadow(0 1px 1.5px rgba(0,0,0,0.75))',
      }}
    >
      <ellipse cx="16" cy="36.5" rx="10.5" ry="2.6" fill="rgba(0,0,0,0.38)" />
      <path
        d="M16 4C10.9 4 6.8 8.1 6.8 13.2c0 3 1.4 5.6 3.7 7.3L5.6 32.8c-.4 1 .3 2.2 1.4 2.2h18c1.1 0 1.8-1.2 1.4-2.2l-4.9-12.3c2.3-1.7 3.7-4.3 3.7-7.3C25.2 8.1 21.1 4 16 4Z"
        fill={color}
        stroke={canMove ? '#ffffff' : '#f8fafc'}
        strokeWidth={canMove ? '3.4' : '2.4'}
        strokeLinejoin="round"
      />
      <path
        d="M16 5.2C11.6 5.2 8 8.8 8 13.2c0 2.8 1.4 5.3 3.6 6.8L6.7 32.4c-.3.8.2 1.6 1 1.6h16.6c.8 0 1.3-.8 1-1.6l-4.9-12.4c2.2-1.5 3.6-4 3.6-6.8 0-4.4-3.6-8-8-8Z"
        fill={color}
        stroke="#0b1021"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M7.6 30.8h16.8l.9 2c.2.6-.2 1.2-.8 1.2H7.5c-.6 0-1-.6-.8-1.2l.9-2Z"
        fill="rgba(0,0,0,0.22)"
      />
      <ellipse cx="16" cy="20.4" rx="5.1" ry="1.8" fill="rgba(255,255,255,0.65)" />
      <ellipse cx="13.2" cy="10.4" rx="2.7" ry="3.6" transform="rotate(-24 13.2 10.4)" fill="rgba(255,255,255,0.58)" />
      <circle cx="16" cy="13.2" r="2.2" fill="rgba(255,255,255,0.28)" />
    </svg>
  );
}

function DiceFace({ value, rolling, color, onClick, disabled, animKey }) {
  const validValue =
    Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 6
      ? Number(value)
      : null;
  const pips = validValue ? DICE_PIPS[validValue] : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
      <button
        key={animKey}
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={rolling ? 'ludo-dice-rolling' : undefined}
        aria-label={validValue ? `Roll dice (last roll ${validValue})` : 'Roll dice'}
        style={{
          width: '68px',
          height: '68px',
          background: 'linear-gradient(145deg, #ffffff 0%, #e2e8f0 100%)',
          border: `4px solid ${color}`,
          borderRadius: '12px',
          display: validValue ? 'grid' : 'flex',
          gridTemplateColumns: validValue ? 'repeat(3, 1fr)' : undefined,
          gridTemplateRows: validValue ? 'repeat(3, 1fr)' : undefined,
          alignItems: 'center',
          justifyContent: 'center',
          padding: '8px',
          gap: '4px',
          cursor: disabled ? 'default' : 'pointer',
          boxShadow: rolling ? `0 0 20px ${color}, 0 6px 0 rgba(0,0,0,0.4)` : '0 5px 0 rgba(0,0,0,0.45)',
          touchAction: 'manipulation',
          position: 'relative',
        }}
      >
        {validValue ? (
          Array.from({ length: 9 }).map((_, idx) => (
            <span
              key={idx}
              style={{
                width: '100%',
                height: '100%',
                borderRadius: '50%',
                background: pips.includes(idx) ? '#0f172a' : 'transparent',
              }}
            />
          ))
        ) : (
          <span
            style={{
              fontFamily: 'var(--font-pixel)',
              fontSize: '20px',
              color: '#475569',
              lineHeight: 1,
            }}
          >
            ?
          </span>
        )}
      </button>
      <span
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: '7px',
          color: rolling ? color : validValue ? '#f8fafc' : '#94a3b8',
          letterSpacing: '0.5px',
          minHeight: '10px',
        }}
      >
        {rolling ? 'ROLLING...' : validValue ? `ROLLED: ${validValue}` : 'READY'}
      </span>
    </div>
  );
}

export default function LudoGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction = null,
  entryCost = 200,
  currentUserId: propUserId = null,
  isGuest = false,
  initialRoom = null,
  onActiveRoomChange,
  onSyncWallet,
  resumeData = null,
}) {
  const hasInitialOnline =
    initialRoom &&
    (initialRoom.status === 'waiting' || initialRoom.status === 'playing') &&
    !(
      propUserId &&
      Array.isArray(initialRoom.players) &&
      initialRoom.players.some((p) => p?.id === propUserId && p?.isBot)
    );
  const initCloud =
    !hasInitialOnline &&
    resumeData?.ticketId &&
    resumeData?.clientState?.phase === 'PLAYING' &&
    Array.isArray(resumeData.clientState.players) &&
    resumeData.clientState.players.length >= 2
      ? resumeData.clientState
      : null;
  const initSeed = !hasInitialOnline && resumeData?.resumeState?.seed ? resumeData.resumeState.seed : null;
  const initRngCalls = initCloud ? Math.max(0, Math.floor(Number(initCloud.rngCalls) || 0)) : 0;
  const [initialLocal] = useState(() => {
    if (hasInitialOnline) return null;
    if (initCloud) return initCloud;
    const saved = loadLocalMatch('ludo', propUserId);
    return saved?.phase === 'PLAYING' && Array.isArray(saved?.players) && saved.players.length >= 2
      ? saved
      : null;
  });

  const [phase, setPhase] = useState(() =>
    hasInitialOnline
      ? initialRoom.status === 'playing'
        ? 'PLAYING'
        : 'ONLINE_LOBBY'
      : initialLocal
        ? 'PLAYING'
        : 'SETUP'
  ); // SETUP | ONLINE_LOBBY | PLAYING | OVER
  const [mode, setMode] = useState(() => (hasInitialOnline ? 'online' : 'local')); // 'local' | 'online'
  const [playerCount, setPlayerCount] = useState(() => initialLocal?.playerCount || 2);
  const [configs, setConfigs] = useState(() =>
    initialLocal && Array.isArray(initialLocal.configs)
      ? initialLocal.configs
      : PLAYER_SLOTS.map((slot) => ({
          slotId: slot.id,
          name: slot.defaultName,
          color: slot.color,
          isBot: slot.id !== 0,
        }))
  );

  // Local state
  const [players, setPlayers] = useState(() => (initialLocal ? initialLocal.players : []));
  const [turnIdx, setTurnIdx] = useState(() =>
    initialLocal && Number.isInteger(initialLocal.turnIdx) ? initialLocal.turnIdx : 0
  );
  const [dice, setDice] = useState(() => (initialLocal ? (initialLocal.dice ?? null) : null));
  const [localLastRoll, setLocalLastRoll] = useState(() => (initialLocal ? (initialLocal.dice ?? null) : null));
  const [rolling, setRolling] = useState(false);
  const [animating, setAnimating] = useState(false);
  const [diceAnimating, setDiceAnimating] = useState(false);
  const [diceAnimValue, setDiceAnimValue] = useState(null);
  const [diceAnimKey, setDiceAnimKey] = useState(0);
  const [movableTokens, setMovableTokens] = useState(() =>
    initialLocal && Array.isArray(initialLocal.movableTokens) ? initialLocal.movableTokens : []
  );
  const [eventBanner, setEventBanner] = useState(() => initialLocal?.eventBanner || '');

  // Online multiplayer state
  const [fetchedUserId, setFetchedUserId] = useState(null);
  const currentUserId = propUserId ?? fetchedUserId;
  const [onlineRoom, setOnlineRoom] = useState(() => (hasInitialOnline ? initialRoom : null));
  const [seenInitialCode, setSeenInitialCode] = useState(() =>
    hasInitialOnline ? initialRoom.code : null
  );
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineError, setOnlineError] = useState('');
  const [clockTick, setClockTick] = useState(() => Date.now());

  if (
    !seenInitialCode &&
    phase === 'SETUP' &&
    initialRoom &&
    (initialRoom.status === 'waiting' || initialRoom.status === 'playing') &&
    !(
      currentUserId &&
      Array.isArray(initialRoom.players) &&
      initialRoom.players.some((p) => p?.id === currentUserId && p?.isBot)
    )
  ) {
    setSeenInitialCode(initialRoom.code);
    setOnlineRoom(initialRoom);
    setMode('online');
    setPhase(initialRoom.status === 'playing' ? 'PLAYING' : 'ONLINE_LOBBY');
  }

  const timersRef = useRef([]);
  const diceCycleTimerRef = useRef(null);
  const diceDoneTimerRef = useRef(null);
  const localConsecutiveSixesRef = useRef(initCloud ? Math.max(0, Number(initCloud.consecutiveSixes) || 0) : 0);
  const diceRngRef = useRef(Math.random);
  const diceRngCallsRef = useRef(initRngCalls);
  const ticketIdRef = useRef(initCloud ? resumeData.ticketId : null);
  const saverRef = useRef(null);
  const humanChoicesRef = useRef(initCloud && Array.isArray(initCloud.humanChoices) ? initCloud.humanChoices : []);
  const hydratedRngRef = useRef(false);

  useEffect(() => {
    if (hydratedRngRef.current) return;
    hydratedRngRef.current = true;
    if (initCloud && initSeed) {
      diceRngRef.current = makeTrackedRng(initSeed, initRngCalls, diceRngCallsRef);
    }
  }, [initCloud, initSeed, initRngCalls]);

  useEffect(() => {
    const saver = createCloudStateSaver(
      isGuest ? null : onSoloServerAction,
      () => ticketIdRef.current,
      { debounceMs: 250 }
    );
    saverRef.current = saver;
    const onVis = () => {
      if (document.visibilityState === 'hidden') saver.flush();
    };
    const onHide = () => saver.flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      saver.flush();
      saverRef.current = null;
    };
  }, [onSoloServerAction, isGuest]);
  const autoMoveFiredKeyRef = useRef(null);
  const [homeBurst, setHomeBurst] = useState(null);
  const homeBurstTimerRef = useRef(null);
  const prevRollRoomCodeRef = useRef(hasInitialOnline ? initialRoom.code : null);
  const prevRollSeqRef = useRef(hasInitialOnline ? Number(initialRoom?.state?.lastRollSeq) || 0 : 0);
  const prevHomeCountsRef = useRef(
    hasInitialOnline && Array.isArray(initialRoom?.players)
      ? Object.fromEntries(
          initialRoom.players.map((p) => [
            Number(p?.slotId) || 0,
            (Array.isArray(p?.tokens) ? p.tokens : []).filter((t) => t === 56).length,
          ])
        )
      : {}
  );
  const prevTokensBySlotRef = useRef(
    hasInitialOnline && Array.isArray(initialRoom?.players)
      ? Object.fromEntries(
          initialRoom.players.map((p) => [
            Number(p?.slotId) || 0,
            Array.isArray(p?.tokens) ? [...p.tokens] : [],
          ])
        )
      : {}
  );

  const triggerHomeBurst = useCallback((color, label = 'HOME!', slotId = null, tIdx = null) => {
    if (homeBurstTimerRef.current) clearTimeout(homeBurstTimerRef.current);
    setHomeBurst({
      key: `${Date.now()}-${Math.random()}`,
      color: color || '#facc15',
      label,
      slotId,
      tIdx,
    });
    homeBurstTimerRef.current = setTimeout(() => {
      homeBurstTimerRef.current = null;
      setHomeBurst(null);
    }, 1500);
  }, []);

  useEffect(() => () => {
    if (homeBurstTimerRef.current) clearTimeout(homeBurstTimerRef.current);
  }, []);
  const prevStatusRef = useRef(hasInitialOnline ? initialRoom.status : null);
  const prevMoveCountRef = useRef(hasInitialOnline ? Number(initialRoom?.state?.moveCount) || 0 : 0);
  const onActiveRoomChangeRef = useRef(onActiveRoomChange);
  const onSyncWalletRef = useRef(onSyncWallet);

  const stopDiceAnim = useCallback(() => {
    if (diceCycleTimerRef.current) {
      clearInterval(diceCycleTimerRef.current);
      diceCycleTimerRef.current = null;
    }
    if (diceDoneTimerRef.current) {
      clearTimeout(diceDoneTimerRef.current);
      diceDoneTimerRef.current = null;
    }
    setDiceAnimating(false);
    setDiceAnimValue(null);
  }, []);

  const startDiceAnimation = useCallback(
    (finalValue, onComplete) => {
      if (diceCycleTimerRef.current) clearInterval(diceCycleTimerRef.current);
      if (diceDoneTimerRef.current) clearTimeout(diceDoneTimerRef.current);

      let last = Math.floor(Math.random() * 6) + 1;
      setDiceAnimating(true);
      setDiceAnimValue(last);
      setDiceAnimKey((k) => k + 1);
      playSound('dice');

      diceCycleTimerRef.current = setInterval(() => {
        let next = Math.floor(Math.random() * 6) + 1;
        if (next === last) next = (next % 6) + 1;
        last = next;
        setDiceAnimValue(next);
      }, 75);

      diceDoneTimerRef.current = setTimeout(() => {
        if (diceCycleTimerRef.current) {
          clearInterval(diceCycleTimerRef.current);
          diceCycleTimerRef.current = null;
        }
        diceDoneTimerRef.current = null;
        setDiceAnimating(false);
        setDiceAnimValue(null);
        if (Number.isInteger(finalValue) && finalValue >= 1 && finalValue <= 6) {
          setLocalLastRoll((prev) => (prev === finalValue ? prev : finalValue));
        }
        onComplete?.();
      }, 620);
    },
    []
  );

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
    stopDiceAnim();
  }, [stopDiceAnim]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    prevStatusRef.current = onlineRoom?.status ?? null;
  }, [onlineRoom?.status]);

  useEffect(() => {
    if (mode === 'online') return;
    if (phase === 'PLAYING' && players.length >= 2) {
      const snap = {
        phase,
        playerCount,
        configs,
        players,
        turnIdx,
        dice,
        movableTokens,
        eventBanner,
        consecutiveSixes: localConsecutiveSixesRef.current,
        humanChoices: humanChoicesRef.current,
        rngCalls: diceRngCallsRef.current,
      };
      saveLocalMatch('ludo', currentUserId, snap);
      if (ticketIdRef.current) {
        saverRef.current?.schedule(snap);
      }
    } else if (phase === 'OVER' || phase === 'SETUP') {
      clearLocalMatch('ludo', currentUserId);
    }
  }, [mode, phase, playerCount, configs, players, turnIdx, dice, movableTokens, eventBanner, currentUserId]);

  useEffect(() => {
    onActiveRoomChangeRef.current = onActiveRoomChange;
  }, [onActiveRoomChange]);

  useEffect(() => {
    onSyncWalletRef.current = onSyncWallet;
  }, [onSyncWallet]);

  useEffect(() => {
    if (propUserId || !isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setFetchedUserId(data?.user?.id ?? null);
    });
  }, [propUserId]);

  const currentUserIdRef = useRef(null);
  const botSteppingRef = useRef(false);

  const applyOnlineRoom = useCallback((updated) => {
    if (!updated) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      return;
    }

    const uid = currentUserIdRef.current;
    if (
      uid &&
      updated.status === 'waiting' &&
      Array.isArray(updated.players) &&
      !updated.players.some((p) => p?.id === uid)
    ) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
      onSyncWalletRef.current?.();
      return;
    }

    if (
      uid &&
      updated.status === 'playing' &&
      Array.isArray(updated.players) &&
      updated.players.some((p) => p?.id === uid && p?.isBot)
    ) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
      onSyncWalletRef.current?.();
      return;
    }

    const prev = prevStatusRef.current;
    const prevMoves = prevMoveCountRef.current;
    const nextMoves = Number(updated?.state?.moveCount) || 0;
    const prevHomeCounts = prevHomeCountsRef.current;
    const prevTokensBySlot = prevTokensBySlotRef.current;
    const nextHomeCounts = {};
    const nextTokensBySlot = {};
    let enteredHomeToken = null;

    if (Array.isArray(updated?.players)) {
      updated.players.forEach((p) => {
        const sId = Number(p?.slotId) || 0;
        const toks = Array.isArray(p?.tokens) ? p.tokens : [];
        const hCount = toks.filter((t) => t === 56).length;
        nextHomeCounts[sId] = hCount;
        nextTokensBySlot[sId] = [...toks];
        const prevCount = prevHomeCounts[sId];
        if (prev === 'playing' && typeof prevCount === 'number' && hCount > prevCount) {
          const prevToks = prevTokensBySlot[sId] || [];
          const tIdx = toks.findIndex((t, i) => t === 56 && prevToks[i] !== 56);
          enteredHomeToken = {
            slotId: sId,
            tIdx: tIdx >= 0 ? tIdx : -1,
            color: p?.color || PLAYER_SLOTS[sId]?.color || '#facc15',
          };
        }
      });
    }

    prevHomeCountsRef.current = nextHomeCounts;
    prevTokensBySlotRef.current = nextTokensBySlot;
    prevStatusRef.current = updated.status;
    prevMoveCountRef.current = nextMoves;

    setOnlineRoom(updated);
    onActiveRoomChangeRef.current?.(updated);

    if (updated.status === 'playing') {
      setMode('online');
      setPhase('PLAYING');
      if (prev !== 'playing') {
        onSyncWalletRef.current?.();
      } else if (nextMoves > prevMoves) {
        const banner = String(updated?.state?.eventBanner || '');
        if (banner.startsWith('HOME!') || enteredHomeToken) {
          playSound('capture');
          triggerHomeBurst(
            enteredHomeToken?.color || '#facc15',
            'HOME!',
            enteredHomeToken?.slotId ?? null,
            enteredHomeToken?.tIdx ?? null
          );
        } else if (banner.startsWith('CUT!')) {
          playSound('capture');
        } else if (
          (updated?.state?.dice !== null && updated?.state?.dice !== undefined) ||
          banner.includes('ROLLED')
        ) {
          // Dice SFX is played by startDiceAnimation when lastRollSeq advances.
        } else {
          playSound('move');
        }
      }
    } else if (updated.status === 'finished') {
      setMode('online');
      setPhase('OVER');
      if (
        prev === 'playing' &&
        (enteredHomeToken || String(updated?.state?.eventBanner || '').startsWith('HOME!'))
      ) {
        playSound('capture');
        triggerHomeBurst(
          enteredHomeToken?.color || '#facc15',
          'WINNER!',
          enteredHomeToken?.slotId ?? null,
          enteredHomeToken?.tIdx ?? null
        );
      }
      if (prev !== 'finished') onSyncWalletRef.current?.();
    } else if (updated.status === 'cancelled') {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      prevHomeCountsRef.current = {};
      prevTokensBySlotRef.current = {};
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
    }
  }, [triggerHomeBurst]);

  const callLudoServer = useCallback(
    async (payload) => {
      if (!supabase) return { ok: false, error: 'offline' };
      const body =
        payload.action === 'create'
          ? { ...payload, maxPlayers: payload.maxPlayers ?? playerCount }
          : payload;
      const { data, error } = await supabase.functions.invoke('ludo-server', {
        body,
      });
      if (error) return { ok: false, error: error.message || 'server_error' };
      return data || { ok: false, error: 'empty_response' };
    },
    [playerCount]
  );

  const onlineRoomCode = onlineRoom?.code ?? null;

  // Subscribe to active online room updates (and sync once on connect)
  useEffect(() => {
    if (!supabase || !onlineRoomCode) return undefined;

    let cancelled = false;
    const syncLatestRoom = async () => {
      const { data } = await supabase
        .from('game_rooms')
        .select('*')
        .eq('code', onlineRoomCode)
        .maybeSingle();
      if (!cancelled && data) {
        applyOnlineRoom(data);
      }
    };

    const channel = supabase
      .channel(`ludo-room-${onlineRoomCode}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'game_rooms',
          filter: `code=eq.${onlineRoomCode}`,
        },
        (payload) => {
          if (payload.new) applyOnlineRoom(payload.new);
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          syncLatestRoom();
        }
      });

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [onlineRoomCode, applyOnlineRoom]);

  const activeSlots =
    playerCount === 2 ? [0, 2] : playerCount === 3 ? [0, 1, 2] : [0, 1, 2, 3];

  const isOnline = mode === 'online';
  const onlineState = onlineRoom?.state || {};

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  const activePlayers = isOnline
    ? (Array.isArray(onlineRoom?.players) ? onlineRoom.players : []).map((p) => ({
        ...p,
        slotId: Number(p.slotId) || 0,
        name: p.username || 'player',
        isBot: Boolean(p.isBot),
        tokens: Array.isArray(p.tokens) ? p.tokens : [-1, -1, -1, -1],
      }))
    : players;

  const activeTurnIdx = isOnline ? (Number(onlineState.turnIdx) || 0) : turnIdx;
  const activeDice = isOnline ? onlineState.dice : dice;
  const activeBanner = isOnline ? (onlineState.eventBanner || '') : eventBanner;
  const currentPlayer = activePlayers[activeTurnIdx];
  const myOnlineSeat = isOnline ? activePlayers.find((p) => p.id === currentUserId) : null;
  const myOnlineSeatId = myOnlineSeat?.id ?? null;
  const myOnlineSeatIsBot = Boolean(myOnlineSeat?.isBot);
  const currentPlayerIsBot = Boolean(currentPlayer?.isBot);
  const firstHumanOnlineId = isOnline
    ? (activePlayers.find((p) => !p.isBot)?.id ?? null)
    : null;
  const onlineMoveCount = Number(onlineState.moveCount) || 0;
  const onlineRoomStatus = onlineRoom?.status ?? null;
  const isMyOnlineTurn = isOnline && currentPlayer?.id === currentUserId && !currentPlayer?.isBot;
  const turnElapsedSec = isOnline && onlineState.turnStartedAt ? Math.max(0, Math.floor((clockTick - Date.parse(onlineState.turnStartedAt)) / 1000)) : 0;
  const secondsUntilTimeout = Math.max(0, 180 - turnElapsedSec);
  const presence = useRoomPresence({
    roomCode: onlineRoomCode,
    players: activePlayers,
    currentUserId,
    enabled:
      isOnline &&
      phase === 'PLAYING' &&
      onlineRoomStatus === 'playing' &&
      Boolean(myOnlineSeatId) &&
      !myOnlineSeatIsBot,
  });

  const onlineMovable =
    isOnline && isMyOnlineTurn && activeDice !== null && !onlineBusy
      ? getMovableTokens(currentPlayer.tokens, activeDice)
      : [];

  useEffect(() => {
    if (!isOnline || phase !== 'PLAYING') return undefined;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOnline, phase]);

  const handleOnlineResign = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    const msg =
      activePlayers.length > 2
        ? 'Are you sure you want to leave this match? A bot will take your seat in the last available place with no coin refund or trophies, and you will not be able to rejoin.'
        : 'Are you sure you want to resign? Your opponent wins immediately and you will not be able to rejoin this match.';
    if (!window.confirm(msg)) return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'resign', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) {
      if (res.room?.status === 'finished') {
        applyOnlineRoom(res.room);
      } else {
        prevStatusRef.current = null;
        prevMoveCountRef.current = 0;
        setOnlineRoom(null);
        onActiveRoomChangeRef.current?.(null);
        setPhase('ONLINE_LOBBY');
        onSyncWalletRef.current?.();
      }
    } else {
      setOnlineError(
        res?.error === 'account_banned'
          ? 'Your account has been suspended.'
          : 'Could not leave match.'
      );
    }
  };

  const handleClaimTimeout = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'claim_timeout', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else setOnlineError(res?.error === 'account_banned' ? 'Your account has been suspended.' : 'Opponent still has time left.');
  };

  const handleClaimDisconnect = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'claim_disconnect', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else if (res?.error === 'account_banned') setOnlineError('Your account has been suspended.');
    else if (res?.error === 'disconnect_grace_active' && Number.isFinite(res?.remaining_ms)) {
      setOnlineError(`Disconnect grace active (${Math.ceil(res.remaining_ms / 1000)}s left).`);
    } else setOnlineError('An opponent is still connected.');
  };

  useEffect(() => {
    if (
      !isOnline ||
      phase !== 'PLAYING' ||
      onlineRoomStatus !== 'playing' ||
      !onlineRoomCode ||
      !myOnlineSeatId ||
      myOnlineSeatIsBot ||
      !currentPlayerIsBot
    ) {
      return undefined;
    }

    if (diceAnimating) {
      return undefined;
    }

    let cancelled = false;
    const delayMs = currentUserId === firstHumanOnlineId ? 680 : 1800;
    const timerId = setTimeout(async () => {
      if (cancelled || botSteppingRef.current) return;
      botSteppingRef.current = true;
      try {
        const res = await callLudoServer({ action: 'bot_step', code: onlineRoomCode });
        if (cancelled) return;
        if (res?.ok && res.room) {
          applyOnlineRoom(res.room);
        } else if (res?.error === 'account_banned') {
          setOnlineError('Your account has been suspended.');
          onSyncWalletRef.current?.();
        }
      } finally {
        botSteppingRef.current = false;
      }
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [
    isOnline,
    phase,
    onlineRoomStatus,
    onlineRoomCode,
    myOnlineSeatId,
    myOnlineSeatIsBot,
    currentPlayerIsBot,
    currentUserId,
    firstHumanOnlineId,
    onlineMoveCount,
    diceAnimating,
    callLudoServer,
    applyOnlineRoom,
  ]);

  const startGame = async () => {
    if (mode === 'online') {
      setOnlineError('');
      setPhase('ONLINE_LOBBY');
      return;
    }
    const initialized = activeSlots.map((slotId) => {
      const cfg = configs[slotId];
      return {
        ...cfg,
        name: cfg.name.trim() || PLAYER_SLOTS[slotId].defaultName,
        tokens: [-1, -1, -1, -1],
      };
    });
    const humanCount = initialized.filter((p) => !p.isBot).length;
    const botCount = initialized.filter((p) => p.isBot).length;
    const matchMode =
      humanCount === 1 && botCount >= 1 ? `bot_${playerCount}p` : 'local_pvp';
    let rng = Math.random;
    saverRef.current?.reset();
    ticketIdRef.current = null;
    diceRngCallsRef.current = 0;
    if (onStartSession) {
      const res = await onStartSession(matchMode, {
        playerCount,
        botMask: initialized.map((p) => Boolean(p.isBot)),
      });
      if (!res?.ok) return;
      ticketIdRef.current = res.ticketId || null;
      if (res.seed) rng = makeTrackedRng(res.seed, 0, diceRngCallsRef);
    }
    diceRngRef.current = rng;
    humanChoicesRef.current = [];
    clearTimers();
    localConsecutiveSixesRef.current = 0;
    autoMoveFiredKeyRef.current = null;
    setPlayers(initialized);
    setTurnIdx(0);
    setDice(null);
    setLocalLastRoll(null);
    setMovableTokens([]);
    setEventBanner('');
    setRolling(false);
    setAnimating(false);
    setPhase('PLAYING');
  };

  const onlineLastRollSeq = Number(onlineState.lastRollSeq) || 0;
  const onlineLastRollRaw = Number(onlineState.lastRoll);
  const onlineLastRoll =
    Number.isInteger(onlineLastRollRaw) && onlineLastRollRaw >= 1 && onlineLastRollRaw <= 6
      ? onlineLastRollRaw
      : null;

  useEffect(() => {
    if (!isOnline || phase !== 'PLAYING' || !onlineRoomCode) return;
    if (prevRollRoomCodeRef.current !== onlineRoomCode) {
      prevRollRoomCodeRef.current = onlineRoomCode;
      prevRollSeqRef.current = onlineLastRollSeq;
      return;
    }
    if (onlineLastRollSeq > prevRollSeqRef.current && onlineLastRoll !== null) {
      prevRollSeqRef.current = onlineLastRollSeq;
      startDiceAnimation(onlineLastRoll);
    }
  }, [isOnline, phase, onlineRoomCode, onlineLastRollSeq, onlineLastRoll, startDiceAnimation]);

  const commitTokenMove = useCallback(
    (currentPlayers, curTurnIdx, tokenIdx, rolledValue) => {
      const actor = currentPlayers[curTurnIdx];
      const fromStep = actor.tokens[tokenIdx];
      const seq = getStepSequence(fromStep, rolledValue);
      const { nextPlayers, captured, capturedNames, capturedCount, reachedHome, won, extraTurn } =
        applyTokenMove(currentPlayers, curTurnIdx, tokenIdx, rolledValue);

      setAnimating(true);
      setMovableTokens([]);

      seq.forEach((stepVal, i) => {
        const id = setTimeout(() => {
          setPlayers((prev) =>
            prev.map((p, pIdx) => {
              if (pIdx !== curTurnIdx) return p;
              const updated = [...p.tokens];
              updated[tokenIdx] = stepVal;
              return { ...p, tokens: updated };
            })
          );
        }, i * 110);
        timersRef.current.push(id);
      });

      const doneId = setTimeout(() => {
        setPlayers(nextPlayers);
        setAnimating(false);
        setDice(null);

        if (reachedHome) {
          setEventBanner(`HOME! ${actor.name} SCORED A TOKEN`);
          triggerHomeBurst(actor.color, won ? 'WINNER!' : 'HOME!', actor.slotId, tokenIdx);
        } else if (captured) {
          setEventBanner(
            capturedCount > 1
              ? `CUT! ${actor.name} CAPTURED ${capturedCount} TOKENS (${capturedNames.join(', ')})`
              : `CUT! ${actor.name} CAPTURED ${capturedNames.join(', ')}`
          );
        } else if (extraTurn) setEventBanner(`EXTRA TURN FOR ${actor.name}`);
        else setEventBanner('');

        if (won) {
          saverRef.current?.reset();
          ticketIdRef.current = null;
          if (reachedHome) playSound('capture');
          localConsecutiveSixesRef.current = 0;
          setPhase('OVER');
          onMatchEnd?.(!actor.isBot, null, { humanChoices: humanChoicesRef.current });
        } else {
          playSound(captured || reachedHome ? 'capture' : 'move');
          if (!extraTurn) {
            localConsecutiveSixesRef.current = 0;
            setTurnIdx((curTurnIdx + 1) % nextPlayers.length);
          }
        }
      }, seq.length * 110 + 90);
      timersRef.current.push(doneId);
    },
    [onMatchEnd, triggerHomeBurst]
  );

  const handleRollDice = useCallback(async () => {
    if (phase !== 'PLAYING') return;

    if (isOnline) {
      if (!onlineRoomCode || !isMyOnlineTurn || activeDice !== null || onlineBusy || diceAnimating) return;
      setOnlineBusy(true);
      setOnlineError('');
      setRolling(true);
      const res = await callLudoServer({ action: 'roll', code: onlineRoomCode });
      setRolling(false);
      setOnlineBusy(false);
      if (!res?.ok) {
        if (res?.error === 'account_banned') {
          setOnlineError('Your account has been suspended.');
          onSyncWalletRef.current?.();
          return;
        }
        setOnlineError('Could not roll dice. Please retry.');
        return;
      }
      applyOnlineRoom(res.room);
      return;
    }

    const localCurrent = players[turnIdx];
    if (!localCurrent || rolling || animating || diceAnimating || dice !== null) return;
    setRolling(true);
    const rolled = Math.floor(diceRngRef.current() * 6) + 1;

    startDiceAnimation(rolled, () => {
      setRolling(false);
      setLocalLastRoll(rolled);
      setDice(rolled);

      if (rolled === 6 && localConsecutiveSixesRef.current >= 2) {
        localConsecutiveSixesRef.current = 0;
        setEventBanner(`${localCurrent.name} ROLLED 6 (3RD IN A ROW) \u2014 TURN FORFEITED`);
        const nextId = setTimeout(() => {
          setDice(null);
          setTurnIdx((prev) => (prev + 1) % players.length);
        }, 850);
        timersRef.current.push(nextId);
        return;
      }

      const movable = getMovableTokens(localCurrent.tokens, rolled);

      if (movable.length === 0) {
        localConsecutiveSixesRef.current = 0;
        setEventBanner(`${localCurrent.name} ROLLED ${rolled} \u2014 NO MOVES`);
        const nextId = setTimeout(() => {
          setDice(null);
          setTurnIdx((prev) => (prev + 1) % players.length);
        }, 800);
        timersRef.current.push(nextId);
      } else {
        localConsecutiveSixesRef.current =
          rolled === 6 ? localConsecutiveSixesRef.current + 1 : 0;

        if (localCurrent.isBot) {
          const pick = chooseBestBotToken(players, turnIdx, movable, rolled);
          const botId = setTimeout(() => {
            commitTokenMove(players, turnIdx, pick, rolled);
          }, 480);
          timersRef.current.push(botId);
        } else if (shouldAutoSelectToken(localCurrent.tokens, movable)) {
          setEventBanner(`${localCurrent.name} ROLLED ${rolled} \u2014 AUTO-MOVING`);
          const autoId = setTimeout(() => {
            commitTokenMove(players, turnIdx, movable[0], rolled);
          }, 480);
          timersRef.current.push(autoId);
        } else {
          setMovableTokens(movable);
        }
      }
    });
  }, [
    phase,
    isOnline,
    onlineRoomCode,
    isMyOnlineTurn,
    activeDice,
    onlineBusy,
    diceAnimating,
    callLudoServer,
    applyOnlineRoom,
    rolling,
    animating,
    dice,
    players,
    turnIdx,
    startDiceAnimation,
    commitTokenMove,
  ]);

  const submitOnlineMove = useCallback(
    async (tokenIdx) => {
      if (!isOnline || !onlineRoomCode || !isMyOnlineTurn || onlineBusy) return;
      setOnlineBusy(true);
      setOnlineError('');
      const res = await callLudoServer({
        action: 'move',
        code: onlineRoomCode,
        tokenIdx,
      });
      setOnlineBusy(false);
      if (!res?.ok) {
        if (res?.error === 'account_banned') {
          setOnlineError('Your account has been suspended.');
          onSyncWalletRef.current?.();
          return;
        }
        setOnlineError('Move rejected by server.');
        return;
      }
      applyOnlineRoom(res.room);
    },
    [isOnline, onlineRoomCode, isMyOnlineTurn, onlineBusy, callLudoServer, applyOnlineRoom]
  );

  const handleOnlineTokenClick = (tokenIdx) => {
    if (!onlineMovable.includes(tokenIdx) || diceAnimating) return;
    submitOnlineMove(tokenIdx);
  };

  const onlineAutoTokenIdx =
    isOnline &&
    phase === 'PLAYING' &&
    onlineRoomStatus === 'playing' &&
    isMyOnlineTurn &&
    activeDice !== null &&
    !diceAnimating &&
    !onlineBusy &&
    shouldAutoSelectToken(currentPlayer?.tokens, onlineMovable)
      ? onlineMovable[0]
      : null;

  useEffect(() => {
    if (onlineAutoTokenIdx === null || !onlineRoomCode) return undefined;
    const key = `${onlineRoomCode}:${onlineMoveCount}`;
    if (autoMoveFiredKeyRef.current === key) return undefined;

    const timerId = setTimeout(() => {
      autoMoveFiredKeyRef.current = key;
      submitOnlineMove(onlineAutoTokenIdx);
    }, 480);

    return () => clearTimeout(timerId);
  }, [onlineAutoTokenIdx, onlineRoomCode, onlineMoveCount, submitOnlineMove]);

  useEffect(() => {
    if (isOnline || phase !== 'PLAYING' || players.length === 0) return;
    const cur = players[turnIdx];
    if (!cur.isBot || rolling || animating || diceAnimating || dice !== null) return;

    const id = setTimeout(() => {
      handleRollDice();
    }, 550);
    timersRef.current.push(id);
  }, [isOnline, phase, players, turnIdx, rolling, animating, diceAnimating, dice, handleRollDice]);

  if (phase === 'ONLINE_LOBBY') {
    return (
      <OnlineLobby
        gameId="ludo"
        gameTitle="LUDO"
        entryCost={entryCost}
        accentColor="#3b82f6"
        currentUserId={currentUserId}
        activeRoom={onlineRoom}
        onRoomChange={(room) => applyOnlineRoom(room)}
        onCallServer={callLudoServer}
        onSyncWallet={onSyncWallet}
        privateOnly={isGuest}
        isGuest={isGuest}
        onBack={() => {
          prevStatusRef.current = null;
          setOnlineRoom(null);
          setPhase('SETUP');
        }}
      />
    );
  }

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '500px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#3b82f6', textAlign: 'center' }}>
          LUDO MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className={`pixel-tab ${mode === 'local' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('local')}
          >
            {'\u{1F465}'} LOCAL / BOTS
          </button>
          {isSupabaseConfigured && (
            <button
              type="button"
              className={`pixel-tab ${mode === 'online' ? 'active' : ''}`}
              style={{
                touchAction: 'manipulation',
                borderColor: '#22d3ee',
                color: mode === 'online' ? '#facc15' : '#22d3ee',
              }}
              onClick={() => setMode('online')}
            >
              {'\u{1F310}'} ONLINE PVP
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {[2, 3, 4].map((cnt) => (
            <button
              key={cnt}
              type="button"
              className={`pixel-tab ${playerCount === cnt ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
              onClick={() => setPlayerCount(cnt)}
            >
              {cnt} PLAYERS
            </button>
          ))}
        </div>

        {mode === 'local' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
            {activeSlots.map((slotId) => {
              const cfg = configs[slotId];
              return (
                <div
                  key={slotId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    background: '#0b1021',
                    border: `3px solid ${cfg.color}`,
                    padding: '10px',
                  }}
                >
                  <span style={{ width: '14px', height: '14px', background: cfg.color, flexShrink: 0 }} />
                  <input
                    value={cfg.name}
                    maxLength={12}
                    onChange={(e) =>
                      setConfigs((prev) =>
                        prev.map((c, i) => (i === slotId ? { ...c, name: e.target.value } : c))
                      )
                    }
                    style={{
                      flex: 1,
                      minWidth: '100px',
                      background: '#131b36',
                      color: '#fff',
                      border: '2px solid #334a8a',
                      padding: '6px 10px',
                      fontFamily: 'var(--font-body)',
                      fontSize: '20px',
                    }}
                  />
                  <button
                    type="button"
                    className={`pixel-tab ${cfg.isBot ? 'active' : ''}`}
                    style={{ padding: '8px 10px', touchAction: 'manipulation' }}
                    onClick={() =>
                      setConfigs((prev) =>
                        prev.map((c, i) => (i === slotId ? { ...c, isBot: !c.isBot } : c))
                      )
                    }
                  >
                    {cfg.isBot ? '\u{1F916} BOT' : '\u{1F464} HUMAN'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="pixel-btn"
          style={{
            '--card-color': mode === 'online' ? '#22d3ee' : '#3b82f6',
            touchAction: 'manipulation',
          }}
          onClick={startGame}
        >
          {mode === 'online' ? 'OPEN ONLINE LOBBY' : 'START LUDO MATCH'}
        </button>
      </div>
    );
  }

  const tokensByCoord = new Map();
  const homeTokensBySlot = new Map();
  activePlayers.forEach((p, pIdx) => {
    p.tokens.forEach((step, tIdx) => {
      if (step === 56) {
        const slotId = Number(p.slotId) || 0;
        const hList = homeTokensBySlot.get(slotId) || [];
        hList.push({ pIdx, slotId, tIdx, color: p.color, name: p.name });
        homeTokensBySlot.set(slotId, hList);
        return;
      }
      const [r, c] = getTokenCoord(p.slotId, step, tIdx);
      const key = `${r}-${c}`;
      const list = tokensByCoord.get(key) || [];
      list.push({ pIdx, tIdx, color: p.color, name: p.name });
      tokensByCoord.set(key, list);
    });
  });

  const rankings = getLudoRankings(activePlayers);
  const settlement = onlineState.settlement;
  const onlineWon =
    isOnline && onlineRoom?.winner_id && onlineRoom.winner_id === currentUserId;
  const myTrophyChange = settlement?.trophy_changes?.[currentUserId];
  const formatOnlineTrophy = (change, fallback = 0) => {
    const delta =
      typeof change?.delta === 'number' && Number.isFinite(change.delta)
        ? change.delta
        : fallback;
    const unit = Math.abs(delta) === 1 ? 'TROPHY' : 'TROPHIES';
    if (delta > 0) return `\u{1F3C6} +${delta} ${unit}`;
    if (delta < 0) return `\u{1F3C6} ${delta} ${unit}`;
    return change?.total === 0 ? '\u{1F3C6} 0 TROPHIES (FLOOR)' : '\u{1F3C6} 0 TROPHIES';
  };
  const unrankedTag =
    settlement?.ranked === false
      ? settlement.unranked_reason === 'early_resign'
        ? 'UNRANKED (EARLY RESIGN)'
        : 'UNRANKED (PRIVATE ROOM)'
      : '';
  const resultSubtitle = isOnline
    ? onlineWon
      ? [
          onlineState.result?.reason || '',
          unrankedTag,
          settlement?.ranked === false
            ? `REFUNDED ${settlement?.payout || 0} COINS`
            : `+${settlement?.payout || 0} COINS`,
          settlement?.ranked === false
            ? '\u{1F3C6} 0 TROPHIES'
            : formatOnlineTrophy(myTrophyChange, settlement?.trophies || 0),
        ]
          .filter(Boolean)
          .join(' \u2022 ')
      : [
          onlineState.result?.reason || 'DEFEAT',
          unrankedTag,
          settlement?.ranked === false
            ? '\u{1F3C6} 0 TROPHIES'
            : myTrophyChange
              ? formatOnlineTrophy(myTrophyChange, 0)
              : '',
        ]
          .filter(Boolean)
          .join(' \u2022 ')
    : `${rankings[0]?.name} TAKES 1ST PLACE!`;

  return (
    <div className="game-stacked-flow">
      {isOnline && onlineRoom && (
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
            color: '#22d3ee',
            background: '#0b1021',
            border: '2px solid #22d3ee',
            padding: '6px 12px',
          }}
        >
          ROOM {onlineRoom.code} {'\u2022'} {activePlayers.length} PLAYERS
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <DiceFace
          value={
            diceAnimating
              ? diceAnimValue
              : isOnline
                ? activeDice !== null && activeDice !== undefined
                  ? activeDice
                  : onlineLastRoll
                : dice !== null && dice !== undefined
                  ? dice
                  : localLastRoll
          }
          rolling={diceAnimating}
          animKey={diceAnimKey}
          color={currentPlayer?.color || '#3b82f6'}
          disabled={
            phase !== 'PLAYING' ||
            rolling ||
            animating ||
            diceAnimating ||
            onlineBusy ||
            activeDice !== null ||
            (isOnline ? !isMyOnlineTurn : currentPlayer?.isBot)
          }
          onClick={handleRollDice}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: currentPlayer?.color }}>
            {onlineBusy
              ? 'SYNCING...'
              : currentPlayer?.isBot
                ? `\u{1F916} ${currentPlayer.name}'S TURN`
                : isOnline
                  ? isMyOnlineTurn
                    ? activeDice === null
                      ? 'YOUR TURN \u2014 ROLL DICE'
                      : `ROLLED ${activeDice} \u2014 TAP A GLOWING TOKEN`
                    : `WAITING FOR @${currentPlayer?.name}...`
                  : `${currentPlayer?.name}'S TURN`}
          </div>
          <div style={{ color: '#cbd5e1', fontSize: 'clamp(16px, 3.6vw, 20px)', minHeight: '24px' }}>
            {activeBanner || (activeDice ? `Rolled ${activeDice} \u2014 pick a glowing token` : 'Tap the dice to roll')}
          </div>
        </div>
      </div>

      {isOnline && phase === 'PLAYING' && presence.disconnectedOpponents.length > 0 && (
        <div
          style={{
            width: '100%',
            maxWidth: 'var(--game-board-size-stacked)',
            background: '#451a03',
            border: '2px solid #facc15',
            color: '#fef08a',
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
            lineHeight: 1.5,
            padding: '8px 10px',
            textAlign: 'center',
          }}
        >
          {'\u26A0\uFE0F'} {presence.disconnectedOpponents.map((d) => `@${d.username}`).join(', ')} DISCONNECTED {'\u2022'}{' '}
          {presence.canClaimDisconnect
            ? 'WIN READY TO CLAIM'
            : activePlayers.length === 2
              ? `CLAIM WIN IN ${presence.claimRemainingSec}s`
              : 'WAITING FOR ALL OPPONENTS'}
        </div>
      )}

      {onlineError && (
        <div style={{ color: '#fecdd3', fontFamily: 'var(--font-pixel)', fontSize: '9px' }}>
          {onlineError}
        </div>
      )}

      <div
        className="game-board-frame"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(15, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(15, minmax(0, 1fr))',
          width: '100%',
          maxWidth: 'var(--game-board-size-stacked)',
          aspectRatio: '1 / 1',
          position: 'relative',
          background: '#0b1021',
          border: `4px solid ${isOnline ? '#22d3ee' : '#3b82f6'}`,
          boxShadow: '0 8px 0 rgba(0,0,0,0.55)',
          touchAction: 'manipulation',
        }}
      >
        {Array.from({ length: 15 }).map((_, r) =>
          Array.from({ length: 15 }).map((__, c) => {
            const key = `${r}-${c}`;
            const inYard =
              (r < 6 && c < 6) ||
              (r < 6 && c > 8) ||
              (r > 8 && c > 8) ||
              (r > 8 && c < 6);
            const inCenter = r >= 6 && r <= 8 && c >= 6 && c <= 8;

            let bg = '#131b36';
            if (r < 6 && c < 6) bg = '#f43f5e33';
            else if (r < 6 && c > 8) bg = '#22c55e33';
            else if (r > 8 && c > 8) bg = '#facc1533';
            else if (r > 8 && c < 6) bg = '#3b82f633';
            else if (inCenter) bg = 'transparent';
            else if (r === 7 && c >= 1 && c <= 5) bg = '#f43f5eb3';
            else if (c === 7 && r >= 1 && r <= 5) bg = '#22c55eb3';
            else if (r === 7 && c >= 9 && c <= 13) bg = '#facc15b3';
            else if (c === 7 && r >= 9 && r <= 13) bg = '#3b82f6b3';
            else if (START_COORD_COLORS[key]) bg = `${START_COORD_COLORS[key]}66`;

            const cellTokens = tokensByCoord.get(key) || [];

            return (
              <div
                key={key}
                style={{
                  border: inYard || inCenter ? 'none' : '1px solid rgba(148,163,184,0.2)',
                  background: bg,
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: 0,
                  minHeight: 0,
                  overflow: cellTokens.length === 1 ? 'visible' : 'hidden',
                }}
              >
                {SAFE_COORD_KEYS.has(key) && cellTokens.length === 0 && (
                  <span style={{ fontSize: 'clamp(7px, 2vw, 11px)', color: '#f8fafc', opacity: 0.78, pointerEvents: 'none' }}>
                    {'\u2605'}
                  </span>
                )}
                {cellTokens.map((tok, slotIdx) => {
                  const isLocalMovable =
                    !isOnline && tok.pIdx === turnIdx && movableTokens.includes(tok.tIdx);
                  const isRemoteMovable =
                    isOnline && tok.pIdx === activeTurnIdx && !diceAnimating && onlineMovable.includes(tok.tIdx);
                  const canMove = isLocalMovable || isRemoteMovable;
                  const slot = getCellPawnSlot(cellTokens.length, slotIdx);
                  return (
                    <button
                      key={`${tok.pIdx}-${tok.tIdx}`}
                      type="button"
                      disabled={!canMove}
                      className={canMove ? 'ludo-pawn-movable' : undefined}
                      onClick={() => {
                        if (isOnline) {
                          handleOnlineTokenClick(tok.tIdx);
                        } else {
                          humanChoicesRef.current.push(tok.tIdx); commitTokenMove(players, turnIdx, tok.tIdx, dice);
                        }
                      }}
                      title={`${tok.name} pawn ${tok.tIdx + 1}`}
                      aria-label={`${tok.name} token ${tok.tIdx + 1}`}
                      style={{
                        position: 'absolute',
                        left: `${slot.left}%`,
                        top: `${slot.top}%`,
                        width: `${slot.w}%`,
                        height: `${slot.h}%`,
                        transform: 'translate(-50%, -50%)',
                        zIndex: canMove ? 20 + slotIdx : 2 + slotIdx,
                        background: 'transparent',
                        border: 'none',
                        cursor: canMove ? 'pointer' : 'default',
                        padding: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        touchAction: 'manipulation',
                      }}
                    >
                      <LudoPawnIcon color={tok.color} canMove={canMove} />
                    </button>
                  );
                })}
              </div>
            );
          })
        )}
        <LudoHomeCenter homeTokensBySlot={homeTokensBySlot} homeBurst={homeBurst} />
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {activePlayers.map((p, idx) => (
          <div
            key={idx}
            style={{
              padding: '6px 10px',
              background: '#0b1021',
              border: `2px solid ${p.color}`,
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(7px, 2vw, 9px)',
              color: p.color,
            }}
          >
            {isOnline ? `${p.isBot ? '\u{1F916} ' : ''}@${p.name}` : p.name}: {p.tokens.filter((t) => t === 56).length}/4
            {isOnline && p.leftReason === 'suspended' ? ' (BANNED)' : isOnline && p.leftReason === 'left' ? ' (BOT)' : ''}
          </div>
        ))}
      </div>

      {isOnline && phase === 'PLAYING' && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {!isMyOnlineTurn && !currentPlayerIsBot && secondsUntilTimeout === 0 && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#facc15', color: '#facc15' }}
              onClick={handleClaimTimeout}
              disabled={onlineBusy}
            >
              CLAIM WIN (TIMEOUT)
            </button>
          )}
          {presence.canClaimDisconnect && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#facc15', color: '#facc15' }}
              onClick={handleClaimDisconnect}
              disabled={onlineBusy}
            >
              CLAIM WIN (DISCONNECTED)
            </button>
          )}
          {myOnlineSeat && !myOnlineSeat.isBot && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
              onClick={handleOnlineResign}
              disabled={onlineBusy}
            >
              {activePlayers.length === 2 ? '\u{1F3F3}\uFE0F RESIGN' : '\u{1F6AA} LEAVE'}
            </button>
          )}
        </div>
      )}

      {phase === 'OVER' && (
        <ResultModal
          type="multi"
          title="LUDO COMPLETE!"
          subtitle={resultSubtitle}
          rankings={rankings}
          accentColor="#3b82f6"
          onPlayAgain={
            isOnline
              ? () => {
                  prevStatusRef.current = null;
                  setOnlineRoom(null);
                  setPhase('ONLINE_LOBBY');
                }
              : startGame
          }
          secondaryLabel="CHANGE SETUP"
          onSecondary={() => {
            prevStatusRef.current = null;
            setOnlineRoom(null);
            setPhase('SETUP');
          }}
        />
      )}
      {isOnline && onlineRoomCode && !isGuest && (
        <RoomChat
          key={onlineRoomCode}
          roomCode={onlineRoomCode}
          currentUserId={currentUserId}
          accentColor="#3b82f6"
          onSyncWallet={onSyncWallet}
        />
      )}
    </div>
  );
}