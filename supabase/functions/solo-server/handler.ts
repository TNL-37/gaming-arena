import { handleOptions, jsonResponse, mapRpcError } from '../_shared/http.ts';
import {
  MINE_DIFFS,
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  evaluateWordleGuess,
  generateSudokuState,
  isValidDailyDateKey,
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

export function createSoloHandler(deps: SoloHandlerDeps) {
  const makeSeed = deps.randomSeed ?? defaultSeed;
  const getNow = deps.now ?? (() => new Date());

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return handleOptions(req);

    try {
      const supabaseUrl = deps.getEnv('SUPABASE_URL')!;
      const anonKey = deps.getEnv('SUPABASE_ANON_KEY')!;
      const serviceKey = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY')!;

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
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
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

        const seed = makeSeed();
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
            return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
          }
          verificationData = { seed, difficulty, safeR, safeC };
          clientPayload.seed = seed;
          clientPayload.safeR = safeR;
          clientPayload.safeC = safeC;
        } else if (gameId === 'sudoku') {
          let dateKey: string | undefined;
          if (mode === 'daily') {
            const rawDate = typeof meta.dateKey === 'string' ? meta.dateKey.trim() : '';
            const utcToday = getNow().toISOString().slice(0, 10);
            dateKey = rawDate && isValidDailyDateKey(rawDate, getNow()) ? rawDate : utcToday;
          }
          const sud = generateSudokuState(mode, seed, dateKey);
          verificationData = sud;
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
            return jsonResponse(req, { ok: false, error: 'invalid_mode' }, 400);
          }
          verificationData = { seed, gridSize, playerCount, botMask: mask };
          clientPayload.seed = seed;
        } else if (gameId === 'ludo') {
          const playerCount = Number(meta.playerCount);
          const mask = validateBotMask('ludo', mode, playerCount, meta.botMask);
          if (!mask) {
            return jsonResponse(req, { ok: false, error: 'invalid_mode' }, 400);
          }
          verificationData = { seed, playerCount, botMask: mask };
          clientPayload.seed = seed;
        } else if (gameId === 'wordle') {
          let dateKey: string | undefined;
          if (mode === 'daily') {
            const rawDate = typeof meta.dateKey === 'string' ? meta.dateKey.trim() : '';
            const utcToday = getNow().toISOString().slice(0, 10);
            dateKey = rawDate && isValidDailyDateKey(rawDate, getNow()) ? rawDate : utcToday;
          }
          const target = pickWordleTarget(mode, seed, dateKey);
          verificationData = {
            seed,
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
          if (mode === 'daily') {
            const rawDate = typeof meta.dateKey === 'string' ? meta.dateKey.trim() : '';
            const utcToday = getNow().toISOString().slice(0, 10);
            dateKey = rawDate && isValidDailyDateKey(rawDate, getNow()) ? rawDate : utcToday;
          }
          const puzzle = pickPathToDoomPuzzle(mode, seed, dateKey);
          verificationData = {
            seed,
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
          verificationData = { seed, playerColor };
          clientPayload.playerColor = playerColor;
        }

        const { data, error } = await admin.rpc('solo_start_game_session', {
          p_user_id: user.id,
          p_game_id: gameId,
          p_mode: mode,
          p_verification_data: verificationData,
        });
        if (error || !data) {
          return jsonResponse(
            req,
            { ok: false, error: mapRpcError('solo-server', action, error) },
            400
          );
        }
        if (!data.ok) return jsonResponse(req, data);
        return jsonResponse(req, { ...data, ...clientPayload });
      }

      if (action === 'sudoku_check' || action === 'sudoku_hint') {
        const ticketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : '';
        const r = Number(body?.r);
        const c = Number(body?.c);
        if (!ticketId || !Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 8 || c < 0 || c > 8) {
          return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
        }

        const { data: ticket, error: tErr } = await admin
          .from('game_tickets')
          .select('id, game_id, status, verification_data')
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .maybeSingle();

        if (tErr || !ticket || ticket.status !== 'active' || ticket.game_id !== 'sudoku') {
          return jsonResponse(req, { ok: false, error: 'invalid_or_used_ticket' }, 400);
        }

        const vData = (ticket.verification_data || {}) as Record<string, unknown>;
        const puzzle = vData.puzzle as number[][];
        const solution = vData.solution as number[][];
        const mistakes = Number(vData.mistakes) || 0;
        const maxMistakes = Number(vData.maxMistakes) || 3;
        const hintsUsed = Number(vData.hintsUsed) || 0;
        const maxHints = Number(vData.maxHints) || 3;

        if (!Array.isArray(puzzle) || !Array.isArray(solution) || puzzle[r]?.[c] !== 0) {
          return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
        }
        if (mistakes >= maxMistakes) {
          return jsonResponse(req, { ok: false, error: 'game_over', mistakes, lost: true }, 400);
        }

        if (action === 'sudoku_hint') {
          if (hintsUsed >= maxHints) {
            return jsonResponse(req, { ok: false, error: 'no_hints_left', hintsLeft: 0 }, 400);
          }
          const nextHints = hintsUsed + 1;
          const { error: uErr } = await admin
            .from('game_tickets')
            .update({ verification_data: { ...vData, hintsUsed: nextHints } })
            .eq('id', ticketId)
            .eq('user_id', user.id)
            .eq('status', 'active');
          if (uErr) return jsonResponse(req, { ok: false, error: 'request_failed' }, 500);
          return jsonResponse(req, {
            ok: true,
            value: solution[r][c],
            hintsLeft: Math.max(0, maxHints - nextHints),
          });
        }

        const num = Number(body?.num);
        if (!Number.isInteger(num) || num < 1 || num > 9) {
          return jsonResponse(req, { ok: false, error: 'invalid_cell' }, 400);
        }
        const correct = num === solution[r][c];
        if (correct) {
          return jsonResponse(req, { ok: true, correct: true, mistakes, lost: false });
        }
        const nextMistakes = mistakes + 1;
        const { error: uErr } = await admin
          .from('game_tickets')
          .update({ verification_data: { ...vData, mistakes: nextMistakes } })
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .eq('status', 'active');
        if (uErr) return jsonResponse(req, { ok: false, error: 'request_failed' }, 500);
        return jsonResponse(req, {
          ok: true,
          correct: false,
          mistakes: nextMistakes,
          lost: nextMistakes >= maxMistakes,
        });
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

        const { data: ticket, error: tErr } = await admin
          .from('game_tickets')
          .select('id, game_id, status, verification_data')
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .maybeSingle();

        if (tErr || !ticket || ticket.status !== 'active' || ticket.game_id !== 'wordle') {
          return jsonResponse(req, { ok: false, error: 'invalid_or_used_ticket' }, 400);
        }

        const vData = (ticket.verification_data || {}) as Record<string, unknown>;
        const target = normalizeWordleGuess(vData.target);
        const maxAttempts = Number(vData.maxAttempts) || WORDLE_MAX_ATTEMPTS;
        const guesses = Array.isArray(vData.guesses) ? [...vData.guesses] : [];

        if (target.length !== WORDLE_LENGTH) {
          return jsonResponse(req, { ok: false, error: 'invalid_or_used_ticket' }, 400);
        }
        if (Boolean(vData.finished) || guesses.length >= maxAttempts) {
          return jsonResponse(req, { ok: false, error: 'game_over', lost: !vData.won }, 400);
        }

        const states = evaluateWordleGuess(guess, target);
        const nextGuesses = [...guesses, { guess, states }];
        const won = states.every((st) => st === 'correct');
        const lost = !won && nextGuesses.length >= maxAttempts;
        const finished = won || lost;

        const { error: uErr } = await admin
          .from('game_tickets')
          .update({
            verification_data: {
              ...vData,
              guesses: nextGuesses,
              won,
              finished,
            },
          })
          .eq('id', ticketId)
          .eq('user_id', user.id)
          .eq('status', 'active');

        if (uErr) return jsonResponse(req, { ok: false, error: 'request_failed' }, 500);

        return jsonResponse(req, {
          ok: true,
          guess,
          states,
          guessesCount: nextGuesses.length,
          won,
          lost,
          ...(lost ? { answer: target } : {}),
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

        if (body?.replay && typeof body.replay === 'object') {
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
