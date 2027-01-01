import { handleOptions, jsonResponse, mapRpcError } from '../_shared/http.ts';
import {
  MINE_DIFFS,
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  chessDifficultyFromMode,
  chooseBestChessMove,
  createNewChess,
  deriveDailySeed,
  getChessStatus,
  rebuildChessFromHistory,
  generateSudokuState,
  getIstDateKey,
  isValidSoloGameMode,
  isValidWordleGuess,
  normalizeWordleGuess,
  pickPathToDoomPuzzle,
  pickWordleTarget,
  validateBotMask,
  verifySoloGameReplay,
} from '../_shared/soloVerify.ts';

export interface SoloRpcError {
  code?: string;
  message?: string;
}

export interface SoloQueryResult<T = unknown> {
  data: T | null;
  error: SoloRpcError | null;
}

export interface SoloUserClient {
  auth: {
    getUser: () => Promise<{
      data: { user: { id: string } | null };
      error: SoloRpcError | null;
    }>;
  };
}

export interface SoloAdminClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<SoloQueryResult<Record<string, unknown>>>;
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        eq: (col2: string, val2: unknown) => {
          maybeSingle: () => Promise<SoloQueryResult<Record<string, unknown>>>;
        };
      };
    };
    update: (values: Record<string, unknown>) => {
      eq: (col: string, val: unknown) => {
        eq: (col2: string, val2: unknown) => {
          eq: (col3: string, val3: unknown) => Promise<{ error: SoloRpcError | null }>;
        };
      };
    };
  };
}

export interface SoloHandlerDeps {
  getEnv: (key: string) => string | undefined;
  createUserClient: (url: string, anonKey: string, authHeader: string) => SoloUserClient;
  createAdminClient: (url: string, serviceKey: string) => SoloAdminClient;
  randomSeed?: () => string;
  now?: () => Date;
}

function defaultSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function buildStartPayload(
  gameId: string,
  mode: string,
  meta: Record<string, unknown>,
  seed: string,
  istDateKey: string,
  dailySecret: string
): Promise<
  | { ok: true; verificationData: Record<string, unknown>; clientPayload: Record<string, unknown> }
  | { ok: false; error: string; status: number }
> {
  let verificationData: Record<string, unknown> = { seed };
  const clientPayload: Record<string, unknown> = {};

  if (gameId === 'snake' || gameId === '2048' || gameId === 'solitaire') {
    clientPayload.seed = seed;
  } else if (gameId === 'minesweeper') {
    const difficulty = mode === 'default' ? 'easy' : mode;
    const cfg = MINE_DIFFS[difficulty] || MINE_DIFFS.easy;
    const safeR = Number(meta.safeR);
    const safeC = Number(meta.safeC);
    if (
      !Number.isInteger(safeR) || !Number.isInteger(safeC) ||
      safeR < 0 || safeR >= cfg.rows || safeC < 0 || safeC >= cfg.cols
    ) {
      return { ok: false, error: 'invalid_cell', status: 400 };
    }
    verificationData = { seed, difficulty, safeR, safeC };
    clientPayload.seed = seed;
    clientPayload.safeR = safeR;
    clientPayload.safeC = safeC;
  } else if (gameId === 'sudoku') {
    let dateKey: string | undefined;
    let effectiveSeed = seed;
    if (mode === 'daily') {
      if (!dailySecret) {
        return { ok: false, error: 'daily_secret_missing', status: 500 };
      }
      dateKey = istDateKey;
      effectiveSeed = await deriveDailySeed(dailySecret, gameId, dateKey);
    }
    const sud = generateSudokuState(mode, effectiveSeed, dateKey, {
      useProvidedSeed: mode === 'daily',
    });
    verificationData = { ...sud, filled: {} };
    // NEVER return solution to the client
    clientPayload.puzzle = sud.puzzle;
    clientPayload.dateKey = sud.dateKey;
    clientPayload.maxHints = sud.maxHints;
    clientPayload.maxMistakes = sud.maxMistakes;
  } else if (gameId === 'dots-and-boxes') {
    const gridSize = Number(meta.gridSize);
    const playerCount = Number(meta.playerCount);
    const mask = validateBotMask('dots-and-boxes', mode, playerCount, meta.botMask);
    if (![5, 7, 9].includes(gridSize) || !mask) {
      return { ok: false, error: 'invalid_mode', status: 400 };
    }
    verificationData = { seed, gridSize, playerCount, botMask: mask };
    clientPayload.seed = seed;
  } else if (gameId === 'ludo') {
    const playerCount = Number(meta.playerCount);
    const mask = validateBotMask('ludo', mode, playerCount, meta.botMask);
    if (!mask) {
      return { ok: false, error: 'invalid_mode', status: 400 };
    }
    verificationData = { seed, playerCount, botMask: mask };
    clientPayload.seed = seed;
  } else if (gameId === 'wordle') {
    let dateKey: string | undefined;
    let effectiveSeed = seed;
    if (mode === 'daily') {
      if (!dailySecret) {
        return { ok: false, error: 'daily_secret_missing', status: 500 };
      }
      dateKey = istDateKey;
      effectiveSeed = await deriveDailySeed(dailySecret, gameId, dateKey);
    }
    const target = pickWordleTarget('simple', effectiveSeed);
    verificationData = {
      seed: effectiveSeed,
      mode,
      dateKey: dateKey || null,
      target,
      guesses: [],
      maxAttempts: WORDLE_MAX_ATTEMPTS,
      won: false,
      finished: false,
    };
    // NEVER return target to the client
    clientPayload.wordLength = WORDLE_LENGTH;
    clientPayload.maxAttempts = WORDLE_MAX_ATTEMPTS;
    clientPayload.dateKey = dateKey || null;
  } else if (gameId === 'path-to-doom') {
    let dateKey: string | undefined;
    let effectiveSeed = seed;
    if (mode === 'daily') {
      if (!dailySecret) {
        return { ok: false, error: 'daily_secret_missing', status: 500 };
      }
      dateKey = istDateKey;
      effectiveSeed = await deriveDailySeed(dailySecret, gameId, dateKey);
    }
    const puzzle = pickPathToDoomPuzzle('simple', effectiveSeed);
    verificationData = {
      seed: effectiveSeed,
      mode,
      dateKey: dateKey || null,
      startWord: puzzle.startWord,
      goalWord: puzzle.goalWord,
      minSteps: puzzle.minSteps,
      maxAttempts: puzzle.maxAttempts,
    };
    clientPayload.startWord = puzzle.startWord;
    clientPayload.goalWord = puzzle.goalWord;
    clientPayload.minSteps = puzzle.minSteps;
    clientPayload.maxAttempts = puzzle.maxAttempts;
    clientPayload.dateKey = dateKey || null;
  } else if (gameId === 'chess') {
    const rawColor = String(meta.colorChoice || 'w').toLowerCase();
    const playerColor = rawColor === 'b'
      ? 'b'
      : rawColor === 'random'
        ? (parseInt(seed.slice(0, 2), 16) % 2 === 0 ? 'w' : 'b')
        : 'w';
    const difficulty = chessDifficultyFromMode(mode);
    const fresh = createNewChess();
    const history: string[] = [];
    let lastMove: { from: string; to: string } | null = null;
    let botMove: Record<string, unknown> | null = null;
    if (mode !== 'local_pvp' && playerColor === 'b') {
      const best = chooseBestChessMove(fresh.fen(), difficulty, history);
      if (best) {
        const applied = fresh.move({
          from: best.from,
          to: best.to,
          ...(best.promotion ? { promotion: best.promotion } : {}),
        });
        history.push(applied.san);
        lastMove = { from: applied.from, to: applied.to };
        botMove = {
          from: applied.from,
          to: applied.to,
          san: applied.san,
          ...(applied.promotion ? { promotion: applied.promotion } : {}),
        };
      }
    }
    verificationData = {
      seed,
      playerColor,
      difficulty,
      fen: fresh.fen(),
      history,
      ply: history.length,
      lastMove,
      result: null,
    };
    clientPayload.playerColor = playerColor;
    clientPayload.difficulty = difficulty;
    clientPayload.fen = fresh.fen();
    clientPayload.history = history;
    clientPayload.ply = history.length;
    clientPayload.lastMove = lastMove;
    clientPayload.botMove = botMove;
  }

  return { ok: true, verificationData, clientPayload };
}

function buildSafeResumePayload(
  gameId: string,
  data: Record<string, unknown>,
  fallbackDateKey: string,
  nowIso: string
): Record<string, unknown> {
  const rs =
    data.resume_state && typeof data.resume_state === 'object' && !Array.isArray(data.resume_state)
      ? (data.resume_state as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {
    resumed: true,
    dateKey: (typeof data.date_key === 'string' ? data.date_key : typeof rs.dateKey === 'string' ? rs.dateKey : fallbackDateKey),
    serverNow: typeof data.server_now === 'string' ? data.server_now : nowIso,
  };

  if (gameId === 'wordle') {
    out.wordLength = Number(rs.wordLength) || WORDLE_LENGTH;
    out.maxAttempts = Number(rs.maxAttempts) || WORDLE_MAX_ATTEMPTS;
    out.guesses = Array.isArray(rs.guesses) ? rs.guesses : [];
    out.won = Boolean(rs.won);
    out.finished = Boolean(rs.finished);
    if (out.finished && !out.won && typeof rs.answer === 'string') {
      out.answer = rs.answer;
    }
  } else if (gameId === 'sudoku') {
    if (Array.isArray(rs.puzzle)) out.puzzle = rs.puzzle;
    out.mistakes = Number(rs.mistakes) || 0;
    out.hintsUsed = Number(rs.hintsUsed) || 0;
    out.maxHints = Number(rs.maxHints) || 3;
    out.maxMistakes = Number(rs.maxMistakes) || 3;
    out.filled =
      rs.filled && typeof rs.filled === 'object' && !Array.isArray(rs.filled)
        ? rs.filled
        : {};
  } else if (gameId === 'path-to-doom') {
    out.startWord = rs.startWord;
    out.goalWord = rs.goalWord || 'doom';
    out.minSteps = Number(rs.minSteps) || 3;
    out.maxAttempts = Number(rs.maxAttempts) || 7;
    if (Array.isArray(rs.ladder) && rs.ladder.length > 0) {
      out.ladder = rs.ladder;
    } else if (typeof rs.startWord === 'string' && rs.startWord) {
      out.ladder = [rs.startWord];
    }
  }

  return out;
}

export function createSoloHandler(deps: SoloHandlerDeps) {
  const makeSeed = deps.randomSeed ?? defaultSeed;
  const getNow = deps.now ?? (() => new Date());

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return handleOptions(req);

    try {
      const supabaseUrl = deps.getEnv('SUPABASE_URL')!;
      const anonKey = deps.getEnv('SUPABASE_ANON_KEY')!;
      const serviceKey = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')!;
      const dailySecret = (deps.getEnv('DAILY_SEED_SECRET') || '').trim();

      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return jsonResponse(req, { ok: false, error: 'missing_auth' }, 401);
      }

      const userClient = deps.createUserClient(supabaseUrl, anonKey, authHeader);
      const {
        data: { user },
        error: authErr,
      } = await userClient.auth.getUser();
      if (authErr || !user) {
        return jsonResponse(req, { ok: false, error: 'unauthorized' }, 401);
      }

      const admin = deps.createAdminClient(supabaseUrl, serviceKey);
      const rawBody = await req.text().catch(() => '');
      if (rawBody.length > 131072) {
        return jsonResponse(req, { ok: false, error: 'payload_too_large' }, 413);
      }
      const body = (rawBody ? (() => { try { return JSON.parse(rawBody); } catch { return {}; } })() : {}) as Record<string, unknown>;
      const action = String(body?.action || '');

      if (action === 'start') {
        const gameId = String(body?.gameId || '').trim().toLowerCase();
        const mode = (String(body?.mode || 'default').trim().toLowerCase()) || 'default';
        const meta = (body?.meta && typeof body.meta === 'object' && !Array.isArray(body.meta))
          ? body.meta as Record<string, unknown>
          : {};

        if (!isValidSoloGameMode(gameId, mode)) {
          return jsonResponse(req, { ok: false, error: 'invalid_mode' }, 400);
        }

        const nowDate = getNow();
        const seed = makeSeed();
        let istDateKey = getIstDateKey(nowDate);
        let built = await buildStartPayload(gameId, mode, meta, seed, istDateKey, dailySecret);
        if (!built.ok) {
          return jsonResponse(req, { ok: false, error: built.error }, built.status);
        }

        let { data, error } = await admin.rpc('solo_start_game_session', {
          p_user_id: user.id,
          p_game_id: gameId,
          p_mode: mode,
          p_verification_data: built.verificationData,
        });

        // Handle IST midnight rollover between Edge clock and Postgres clock once
        if (
          !error &&
          data &&
          !data.ok &&
          data.error === 'daily_date_mismatch' &&
          mode === 'daily' &&
          typeof data.server_date_key === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(data.server_date_key)
        ) {
          istDateKey = data.server_date_key;
          built = await buildStartPayload(gameId, mode, meta, seed, istDateKey, dailySecret);
          if (!built.ok) {
            return jsonResponse(req, { ok: false, error: built.error }, built.status);
          }
          ({ data, error } = await admin.rpc('solo_start_game_session', {
            p_user_id: user.id,
            p_game_id: gameId,
            p_mode: mode,
            p_verification_data: built.verificationData,
          }));
        }

        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok) {
          return jsonResponse(req, {
            ...data,
            ...(mode === 'daily' ? { dateKey: data.date_key ?? istDateKey, serverNow: data.server_now ?? nowDate.toISOString() } : {}),
          });
        }
        if (data.resumed) {
          return jsonResponse(req, {
            ...data,
            ...buildSafeResumePayload(gameId, data, istDateKey, nowDate.toISOString()),
          });
        }
        return jsonResponse(req, {
          ...data,
          ...built.clientPayload,
          serverNow: data.server_now ?? nowDate.toISOString(),
        });
      }

      if (action === 'get_active_sessions') {
        const gameId = String(body?.gameId || '').trim().toLowerCase();
        const ALL_GAMES = new Set([
          'snake', '2048', 'minesweeper', 'sudoku', 'solitaire',
          'wordle', 'path-to-doom', 'dots-and-boxes', 'chess', 'ludo',
        ]);
        if (!ALL_GAMES.has(gameId)) {
          return jsonResponse(req, { ok: false, error: 'invalid_game' }, 400);
        }
        const nowDate = getNow();
        const istDateKey = getIstDateKey(nowDate);
        const { data, error } = await admin.rpc('solo_get_active_sessions', {
          p_user_id: user.id,
          p_game_id: gameId,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok) {
          return jsonResponse(req, data, 400);
        }
        const rawDaily = data.daily && typeof data.daily === 'object' ? (data.daily as Record<string, unknown>) : null;
        const rawNonDaily = data.non_daily && typeof data.non_daily === 'object' ? (data.non_daily as Record<string, unknown>) : null;
        const safeDaily = rawDaily
          ? rawDaily.completed
            ? {
                found: true,
                completed: true,
                status: rawDaily.status,
                dateKey: rawDaily.date_key ?? istDateKey,
              }
            : {
                found: true,
                completed: false,
                ticketId: rawDaily.ticket_id,
                mode: 'daily',
                updatedAt: rawDaily.updated_at ?? null,
                ...buildSafeResumePayload(
                  gameId,
                  {
                    date_key: rawDaily.date_key ?? istDateKey,
                    server_now: data.server_now ?? nowDate.toISOString(),
                    resume_state: rawDaily.resume_state,
                  },
                  istDateKey,
                  nowDate.toISOString()
                ),
                clientState:
                  rawDaily.client_state && typeof rawDaily.client_state === 'object' && !Array.isArray(rawDaily.client_state)
                    ? rawDaily.client_state
                    : null,
              }
          : null;
        const safeNonDaily = rawNonDaily
          ? {
              found: true,
              ticketId: rawNonDaily.ticket_id,
              mode: rawNonDaily.mode || 'default',
              createdAt: rawNonDaily.created_at ?? null,
              updatedAt: rawNonDaily.updated_at ?? null,
              resumeState:
                rawNonDaily.resume_state && typeof rawNonDaily.resume_state === 'object' && !Array.isArray(rawNonDaily.resume_state)
                  ? rawNonDaily.resume_state
                  : {},
              clientState:
                rawNonDaily.client_state && typeof rawNonDaily.client_state === 'object' && !Array.isArray(rawNonDaily.client_state)
                  ? rawNonDaily.client_state
                  : null,
            }
          : null;
        return jsonResponse(req, {
          ok: true,
          dateKey: data.date_key ?? istDateKey,
          serverNow: data.server_now ?? nowDate.toISOString(),
          daily: safeDaily,
          nonDaily: safeNonDaily,
        });
      }

      if (action === 'save_client_state') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const state = body?.state;
        if (!ticketId || !state || typeof state !== 'object' || Array.isArray(state)) {
          return jsonResponse(req, { ok: false, error: 'invalid_input' }, 400);
        }
        const { data, error } = await admin.rpc('solo_save_client_state', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_client_state: state,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'abandon_ticket') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        if (!ticketId) {
          return jsonResponse(req, { ok: false, error: 'invalid_ticket' }, 400);
        }
        const { data, error } = await admin.rpc('solo_abandon_ticket', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'get_word_stats') {
        const gameId = String(body?.gameId || '').trim().toLowerCase();
        if (gameId !== 'wordle' && gameId !== 'path-to-doom') {
          return jsonResponse(req, { ok: false, error: 'invalid_game' }, 400);
        }
        const { data, error } = await admin.rpc('solo_get_word_stats', {
          p_user_id: user.id,
          p_game_id: gameId,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok) {
          return jsonResponse(req, data, 400);
        }
        return jsonResponse(req, {
          ok: true,
          gameId: data.game_id ?? gameId,
          stats: data.stats,
          dailyMeta: data.daily_meta,
          serverNow: data.server_now,
        });
      }

      if (action === 'get_active') {
        const gameId = String(body?.gameId || '').trim().toLowerCase();
        if (!['wordle', 'sudoku', 'path-to-doom'].includes(gameId)) {
          return jsonResponse(req, { ok: false, error: 'invalid_game' }, 400);
        }
        const nowDate = getNow();
        const istDateKey = getIstDateKey(nowDate);
        const { data, error } = await admin.rpc('solo_get_active_daily', {
          p_user_id: user.id,
          p_game_id: gameId,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok || !data.found) {
          return jsonResponse(req, data);
        }
        if (data.completed) {
          return jsonResponse(req, {
            ok: true,
            found: true,
            completed: true,
            status: data.status,
            dateKey: data.date_key ?? istDateKey,
            serverNow: data.server_now ?? nowDate.toISOString(),
          });
        }
        return jsonResponse(req, {
          ok: true,
          found: true,
          completed: false,
          ticket_id: data.ticket_id,
          mode: data.mode || 'daily',
          ...buildSafeResumePayload(gameId, data, istDateKey, nowDate.toISOString()),
        });
      }

      if (action === 'path_to_doom_step') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const rawLadder = Array.isArray(body?.ladder) ? body.ladder : null;
        if (!ticketId || !rawLadder || rawLadder.length < 1 || rawLadder.length > 20) {
          return jsonResponse(req, { ok: false, error: 'invalid_move' }, 400);
        }
        const ladder = rawLadder
          .map((w) => String(w || '').trim().toLowerCase())
          .filter((w) => /^[a-z]{4}$/.test(w));
        if (ladder.length !== rawLadder.length) {
          return jsonResponse(req, { ok: false, error: 'invalid_move' }, 400);
        }
        const { data, error } = await admin.rpc('solo_path_to_doom_step', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_ladder: ladder,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'sudoku_hint') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const r = Number(body?.r);
        const c = Number(body?.c);
        if (!ticketId || !Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 8 || c < 0 || c > 8) {
          return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
        }

        const { data, error } = await admin.rpc('solo_sudoku_hint', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_r: r,
          p_c: c,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'sudoku_check') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const r = Number(body?.r);
        const c = Number(body?.c);
        const num = Number(body?.num);
        if (
          !ticketId ||
          !Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 8 || c < 0 || c > 8 ||
          !Number.isInteger(num) || num < 1 || num > 9
        ) {
          return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
        }

        const { data, error } = await admin.rpc('solo_sudoku_check', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_r: r,
          p_c: c,
          p_num: num,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'wordle_guess') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const guess = normalizeWordleGuess(body?.guess);
        if (!ticketId) {
          return jsonResponse(req, { ok: false, error: 'invalid_ticket' }, 400);
        }
        if (!isValidWordleGuess(guess)) {
          return jsonResponse(req, { ok: false, error: 'invalid_word' }, 400);
        }

        const { data, error } = await admin.rpc('solo_wordle_guess', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_guess: guess,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        return jsonResponse(req, data, data.ok ? 200 : 400);
      }

      if (action === 'chess_move') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const from = String(body?.from || '').trim().toLowerCase();
        const to = String(body?.to || '').trim().toLowerCase();
        const promotion = String(body?.promotion || 'q').trim().toLowerCase();
        const expectedPly = Number(body?.expectedPly);

        if (
          !ticketId ||
          !/^[a-h][1-8]$/.test(from) ||
          !/^[a-h][1-8]$/.test(to) ||
          !['q', 'r', 'b', 'n'].includes(promotion) ||
          !Number.isInteger(expectedPly) ||
          expectedPly < 0
        ) {
          return jsonResponse(req, { ok: false, error: 'invalid_move' }, 400);
        }

        const { data: ticket, error: tErr } = await admin
          .from('game_tickets')
          .select('id, game_id, mode, status, verification_data')
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .maybeSingle();

        if (tErr || !ticket || ticket.status !== 'active') {
          return jsonResponse(req, { ok: false, error: 'invalid_or_used_ticket' }, 400);
        }
        if (String(ticket.game_id) !== 'chess' || String(ticket.mode || '') === 'local_pvp') {
          return jsonResponse(req, { ok: false, error: 'invalid_mode' }, 400);
        }

        const vData = (ticket.verification_data || {}) as Record<string, unknown>;
        const playerColor = vData.playerColor === 'b' ? 'b' : 'w';
        const difficulty = typeof vData.difficulty === 'string'
          ? vData.difficulty
          : chessDifficultyFromMode(String(ticket.mode || 'default'));
        const serverHistory = Array.isArray(vData.history) ? (vData.history as string[]) : [];
        const serverPly = typeof vData.ply === 'number' && Number.isInteger(vData.ply)
          ? vData.ply
          : serverHistory.length;
        const serverFen = typeof vData.fen === 'string' ? vData.fen : '';

        if (expectedPly !== serverPly) {
          return jsonResponse(req, {
            ok: false,
            error: 'stale_state',
            fen: serverFen || rebuildChessFromHistory(serverHistory, '').fen(),
            history: serverHistory,
            ply: serverPly,
            lastMove: vData.lastMove ?? null,
            result: vData.result ?? null,
            playerColor,
          }, 409);
        }

        const chess = rebuildChessFromHistory(serverHistory, serverFen);
        const curStatus = getChessStatus(chess);
        if (curStatus.isOver) {
          return jsonResponse(req, {
            ok: false,
            error: 'game_already_over',
            fen: chess.fen(),
            history: serverHistory,
            ply: serverPly,
            lastMove: vData.lastMove ?? null,
            result: curStatus,
            playerColor,
          }, 409);
        }
        if (chess.turn() !== playerColor) {
          return jsonResponse(req, { ok: false, error: 'not_your_turn' }, 400);
        }

        let playerMove;
        try {
          playerMove = chess.move({ from, to, promotion });
        } catch {
          return jsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
        }
        if (!playerMove) {
          return jsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
        }

        const nextHistory = [...serverHistory, playerMove.san];
        let nextLastMove = { from: playerMove.from, to: playerMove.to };
        let status = getChessStatus(chess);
        let botMove: Record<string, unknown> | null = null;

        if (!status.isOver) {
          const best = chooseBestChessMove(chess.fen(), difficulty, nextHistory);
          if (best) {
            const applied = chess.move({
              from: best.from,
              to: best.to,
              ...(best.promotion ? { promotion: best.promotion } : {}),
            });
            nextHistory.push(applied.san);
            nextLastMove = { from: applied.from, to: applied.to };
            botMove = {
              from: applied.from,
              to: applied.to,
              san: applied.san,
              ...(applied.promotion ? { promotion: applied.promotion } : {}),
            };
            status = getChessStatus(chess);
          }
        }

        const { data, error } = await admin.rpc('solo_chess_record_move', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_expected_ply: serverPly,
          p_next_fen: chess.fen(),
          p_next_history: nextHistory,
          p_next_last_move: nextLastMove,
          p_next_result: status.isOver ? status : null,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok) {
          return jsonResponse(req, data, data.error === 'stale_state' || data.error === 'game_already_over' ? 409 : 400);
        }
        return jsonResponse(req, {
          ...data,
          playerMove: {
            from: playerMove.from,
            to: playerMove.to,
            san: playerMove.san,
            ...(playerMove.promotion ? { promotion: playerMove.promotion } : {}),
          },
          botMove,
        });
      }

      if (action === 'finish') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const claimedWon = Boolean(body?.won);
        if (!ticketId) {
          return jsonResponse(req, { ok: false, error: 'invalid_ticket' }, 400);
        }

        const { data: ticket, error: tErr } = await admin
          .from('game_tickets')
          .select('id, game_id, mode, status, verification_data')
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .maybeSingle();

        if (tErr || !ticket || ticket.status !== 'active') {
          return jsonResponse(req, { ok: false, error: 'invalid_or_used_ticket' }, 400);
        }

        const gameId = String(ticket.game_id);
        const mode = String(ticket.mode || 'default');
        const vData = (ticket.verification_data || null) as Record<string, unknown> | null;

        let verified = false;
        let finalWon = false;
        let finalScore: number | null = null;

        if (gameId === 'chess' && mode !== 'local_pvp') {
          // Bot chess wins settle strictly from server-persisted ticket history
          const check = verifySoloGameReplay(gameId, mode, vData, {});
          if (check.verified) {
            verified = true;
            finalWon = check.won;
            finalScore = check.score;
          } else if (claimedWon) {
            return jsonResponse(req, { ok: false, error: check.error || 'unverified_win' }, 400);
          }
        } else if (body?.replay && typeof body.replay === 'object') {
          const check = verifySoloGameReplay(gameId, mode, vData, body.replay);
          if (check.verified) {
            verified = true;
            finalWon = check.won;
            finalScore = check.score;
          } else if (claimedWon) {
            return jsonResponse(req, { ok: false, error: check.error || 'unverified_win' }, 400);
          }
        } else if (claimedWon) {
          return jsonResponse(req, { ok: false, error: 'unverified_win' }, 400);
        }

        if (claimedWon && !finalWon) {
          return jsonResponse(req, { ok: false, error: 'unverified_win' }, 400);
        }

        const { data, error } = await admin.rpc('solo_finish_game_session', {
          p_user_id: user.id,
          p_ticket_id: ticketId,
          p_won: finalWon,
          p_score: verified ? finalScore : null,
          p_verified: verified,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (data.ok && gameId === 'wordle' && !finalWon && typeof vData?.target === 'string') {
          return jsonResponse(req, { ...data, answer: vData.target });
        }
        return jsonResponse(req, data);
      }

      return jsonResponse(req, { ok: false, error: 'invalid_action' }, 400);
    } catch {
      return jsonResponse(req, { ok: false, error: 'request_failed' }, 500);
    }
  };
}
