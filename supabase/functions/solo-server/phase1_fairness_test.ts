import {
  isValidDailyDateKey,
  generateSudokuState,
  pickPathToDoomPuzzle,
  pickWordleTarget,
} from '../_shared/soloVerify.ts';
import { createSoloHandler, type SoloAdminClient, type SoloUserClient } from './handler.ts';

function assertEq(actual: unknown, expected: unknown, label: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

function assertOk(cond: unknown, label: string) {
  if (!cond) throw new Error(`Assertion failed: ${label}`);
}

function makeInterleavedMock(initialSecret?: string) {
  const tickets = new Map<
    string,
    {
      id: string;
      user_id: string;
      game_id: string;
      mode: string;
      status: string;
      verification_data: Record<string, unknown>;
    }
  >();
  let nextId = 1;
  const rpcCalls: string[] = [];

  const userClient: SoloUserClient = {
    auth: {
      getUser: () => Promise.resolve({ data: { user: { id: 'u-phase1' } }, error: null }),
    },
  };

  const adminClient: SoloAdminClient = {
    rpc: async (fn, args) => {
      rpcCalls.push(fn);
      if (fn === 'solo_start_game_session') {
        const id = `t-${nextId++}`;
        tickets.set(id, {
          id,
          user_id: String(args.p_user_id),
          game_id: String(args.p_game_id),
          mode: String(args.p_mode),
          status: 'active',
          verification_data: structuredClone((args.p_verification_data || {}) as Record<string, unknown>),
        });
        return {
          data: { ok: true, ticket_id: id, mode: args.p_mode, entry_cost: 100, coins: 900 },
          error: null,
        };
      }
      if (fn === 'solo_wordle_guess') {
        const t = tickets.get(String(args.p_ticket_id));
        if (!t || t.user_id !== String(args.p_user_id) || t.status !== 'active') {
          return { data: { ok: false, error: 'invalid_or_used_ticket' }, error: null };
        }
        const vd = t.verification_data;
        const guesses = Array.isArray(vd.guesses) ? [...vd.guesses] : [];
        const maxAttempts = Number(vd.maxAttempts) || 6;
        if (Boolean(vd.finished) || guesses.length >= maxAttempts) {
          return { data: { ok: false, error: 'game_over', lost: !vd.won }, error: null };
        }
        const g = String(args.p_guess || '').toLowerCase();
        const target = String(vd.target || '').toLowerCase();
        const states = Array(5).fill('absent');
        const counts: Record<string, number> = {};
        for (let i = 0; i < 5; i++) {
          if (g[i] === target[i]) states[i] = 'correct';
          else counts[target[i]] = (counts[target[i]] || 0) + 1;
        }
        for (let i = 0; i < 5; i++) {
          if (states[i] !== 'correct' && counts[g[i]] > 0) {
            states[i] = 'present';
            counts[g[i]] -= 1;
          }
        }
        guesses.push({ guess: g, states });
        const won = states.every((st) => st === 'correct');
        const lost = !won && guesses.length >= maxAttempts;
        t.verification_data = { ...vd, guesses, won, finished: won || lost };
        return {
          data: { ok: true, guess: g, states, guessesCount: guesses.length, won, lost, ...(lost ? { answer: target } : {}) },
          error: null,
        };
      }
      if (fn === 'solo_sudoku_hint') {
        const t = tickets.get(String(args.p_ticket_id));
        if (!t || t.user_id !== String(args.p_user_id) || t.status !== 'active') {
          return { data: { ok: false, error: 'invalid_or_used_ticket' }, error: null };
        }
        const vd = t.verification_data;
        const r = Number(args.p_r);
        const c = Number(args.p_c);
        const solution = vd.solution as number[][];
        const hintsUsed = Number(vd.hintsUsed) || 0;
        const maxHints = Number(vd.maxHints) || 3;
        if (hintsUsed >= maxHints) {
          return { data: { ok: false, error: 'no_hints_left', hintsLeft: 0 }, error: null };
        }
        t.verification_data = { ...vd, hintsUsed: hintsUsed + 1 };
        return { data: { ok: true, value: solution[r][c], hintsLeft: Math.max(0, maxHints - (hintsUsed + 1)) }, error: null };
      }
      if (fn === 'solo_sudoku_check') {
        const t = tickets.get(String(args.p_ticket_id));
        if (!t || t.user_id !== String(args.p_user_id) || t.status !== 'active') {
          return { data: { ok: false, error: 'invalid_or_used_ticket' }, error: null };
        }
        const vd = t.verification_data;
        const r = Number(args.p_r);
        const c = Number(args.p_c);
        const num = Number(args.p_num);
        const solution = vd.solution as number[][];
        const mistakes = Number(vd.mistakes) || 0;
        const maxMistakes = Number(vd.maxMistakes) || 3;
        if (mistakes >= maxMistakes) {
          return { data: { ok: false, error: 'game_over', mistakes, lost: true }, error: null };
        }
        if (num === solution[r][c]) {
          return { data: { ok: true, correct: true, mistakes, lost: false }, error: null };
        }
        const nextMistakes = mistakes + 1;
        t.verification_data = { ...vd, mistakes: nextMistakes };
        return { data: { ok: true, correct: false, mistakes: nextMistakes, lost: nextMistakes >= maxMistakes }, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
    from: () => ({
      select: () => ({
        eq: (_c1, idVal) => ({
          eq: (_c2, uidVal) => ({
            maybeSingle: async () => {
              // Yield so concurrent requests observe the same pre-update row (exposes missing row lock)
              await new Promise((r) => setTimeout(r, 5));
              const t = tickets.get(String(idVal));
              if (!t || t.user_id !== String(uidVal)) return { data: null, error: null };
              return { data: structuredClone(t), error: null };
            },
          }),
        }),
      }),
      update: (values) => ({
        eq: (_c1, idVal) => ({
          eq: (_c2, uidVal) => ({
            eq: async (_c3, statusVal) => {
              await new Promise((r) => setTimeout(r, 5));
              const t = tickets.get(String(idVal));
              if (t && t.user_id === String(uidVal) && t.status === String(statusVal)) {
                if (values.verification_data && typeof values.verification_data === 'object') {
                  t.verification_data = structuredClone(values.verification_data as Record<string, unknown>);
                }
              }
              return { error: null };
            },
          }),
        }),
      }),
    }),
  };

  const handler = createSoloHandler({
    getEnv: (k) => {
      if (k === 'SUPABASE_URL') return 'https://example.supabase.co';
      if (k === 'SUPABASE_ANON_KEY') return 'anon-key';
      if (k === 'SUPABASE_SERVICE_ROLE_KEY') return 'service-key';
      if (k === 'DAILY_SEED_SECRET') return initialSecret;
      return undefined;
    },
    createUserClient: () => userClient,
    createAdminClient: () => adminClient,
    randomSeed: () => 'fixed-seed-phase1',
    now: () => new Date('2026-12-31T12:00:00Z'),
  });

  const post = async (payload: Record<string, unknown>) => {
    const req = new Request('https://example.supabase.co/functions/v1/solo-server', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
        Origin: 'https://gaming-arena-pro.vercel.app',
      },
      body: JSON.stringify(payload),
    });
    const res = await handler(req);
    const json = (await res.json()) as Record<string, unknown>;
    return { status: res.status, json };
  };

  return { tickets, rpcCalls, post };
}

Deno.test('Bug 1.2: isValidDailyDateKey only accepts exact server IST date', () => {
  const now = new Date('2026-12-31T12:00:00Z'); // 17:30 IST
  assertEq(isValidDailyDateKey('2026-12-31', now), true, 'exact IST today');
  assertEq(isValidDailyDateKey('2026-12-30', now), false, 'yesterday rejected');
  assertEq(isValidDailyDateKey('2027-01-01', now), false, 'tomorrow rejected');

  const justBeforeIstMidnight = new Date('2026-12-31T18:29:59Z'); // 23:59:59 IST
  const atIstMidnight = new Date('2026-12-31T18:30:00Z'); // 00:00:00 IST next day
  assertEq(isValidDailyDateKey('2026-12-31', justBeforeIstMidnight), true, '23:59:59 IST stays Dec 31');
  assertEq(isValidDailyDateKey('2027-01-01', justBeforeIstMidnight), false, '23:59:59 IST not Jan 1');
  assertEq(isValidDailyDateKey('2027-01-01', atIstMidnight), true, '00:00:00 IST rolls to Jan 1');
  assertEq(isValidDailyDateKey('2026-12-31', atIstMidnight), false, '00:00:00 IST no longer Dec 31');
});

Deno.test('Bug 1.2: daily start ignores client dateKey and fails closed without DAILY_SEED_SECRET', async () => {
  const noSecret = makeInterleavedMock(undefined);
  for (const gameId of ['wordle', 'path-to-doom', 'sudoku']) {
    const r = await noSecret.post({
      action: 'start',
      gameId,
      mode: 'daily',
      meta: { dateKey: '2026-12-30' },
    });
    assertEq(r.status, 500, `${gameId} missing secret status`);
    assertEq(r.json.error, 'daily_secret_missing', `${gameId} missing secret error`);
  }

  const withSecret = makeInterleavedMock('phase1-test-secret-0123456789abcdef');
  for (const gameId of ['wordle', 'path-to-doom', 'sudoku']) {
    const r = await withSecret.post({
      action: 'start',
      gameId,
      mode: 'daily',
      meta: { dateKey: '2026-12-30' },
    });
    assertEq(r.status, 200, `${gameId} start status`);
    assertEq(r.json.dateKey, '2026-12-31', `${gameId} ignores spoofed dateKey`);
  }
});

Deno.test('Bug 1.2: distinct DAILY_SEED_SECRET values produce different daily puzzles', async () => {
  const secrets = [
    'secret-alpha-0000000000000001',
    'secret-beta-0000000000000002',
    'secret-gamma-0000000000000003',
  ];
  const wordleTargets = new Set<string>();
  const doomStarts = new Set<string>();
  const sudokuPuzzles = new Set<string>();

  for (const s of secrets) {
    const ctx = makeInterleavedMock(s);
    const w = await ctx.post({ action: 'start', gameId: 'wordle', mode: 'daily' });
    const wt = String(ctx.tickets.get(String(w.json.ticket_id))?.verification_data.target || '');
    wordleTargets.add(wt);

    const d = await ctx.post({ action: 'start', gameId: 'path-to-doom', mode: 'daily' });
    doomStarts.add(String(d.json.startWord || ''));

    const su = await ctx.post({ action: 'start', gameId: 'sudoku', mode: 'daily' });
    sudokuPuzzles.add(JSON.stringify(su.json.puzzle));
  }

  assertOk(wordleTargets.size > 1, 'wordle daily target varies by secret');
  assertOk(doomStarts.size > 1, 'path-to-doom daily start varies by secret');
  assertOk(sudokuPuzzles.size > 1, 'sudoku daily puzzle varies by secret');

  // Keep local helper imports referenced cleanly
  assertOk(typeof pickWordleTarget === 'function', 'pickWordleTarget exported');
  assertOk(typeof pickPathToDoomPuzzle === 'function', 'pickPathToDoomPuzzle exported');
  assertOk(typeof generateSudokuState === 'function', 'generateSudokuState exported');
});

Deno.test('Bug 1.3: parallel Wordle guesses cannot exceed 6 attempts', async () => {
  const ctx = makeInterleavedMock('phase1-test-secret-0123456789abcdef');
  const start = await ctx.post({ action: 'start', gameId: 'wordle', mode: 'simple' });
  const ticketId = String(start.json.ticket_id);
  const target = String(ctx.tickets.get(ticketId)?.verification_data.target || '');
  const words = [
    'crane', 'slate', 'adieu', 'audio', 'house',
    'mouse', 'world', 'stone', 'plant', 'chair',
  ].filter((w) => w !== target).slice(0, 10);

  const results = await Promise.all(
    words.map((guess) => ctx.post({ action: 'wordle_guess', ticketId, guess }))
  );
  const okCount = results.filter((r) => r.status === 200 && r.json.ok === true).length;
  assertEq(okCount, 6, 'exactly 6 parallel Wordle guesses succeed');
  assertOk(ctx.rpcCalls.includes('solo_wordle_guess'), 'uses atomic solo_wordle_guess RPC');
});

Deno.test('Bug 1.3: parallel Sudoku hints cannot exceed 3 hints', async () => {
  const ctx = makeInterleavedMock('phase1-test-secret-0123456789abcdef');
  const start = await ctx.post({ action: 'start', gameId: 'sudoku', mode: 'easy' });
  const ticketId = String(start.json.ticket_id);
  const puzzle = ctx.tickets.get(ticketId)?.verification_data.puzzle as number[][];
  const r = puzzle.findIndex((row) => row.includes(0));
  const c = puzzle[r].indexOf(0);

  const results = await Promise.all(
    Array.from({ length: 6 }, () => ctx.post({ action: 'sudoku_hint', ticketId, r, c }))
  );
  const okCount = results.filter((x) => x.status === 200 && x.json.ok === true).length;
  assertEq(okCount, 3, 'exactly 3 parallel Sudoku hints succeed');
  assertOk(ctx.rpcCalls.includes('solo_sudoku_hint'), 'uses atomic solo_sudoku_hint RPC');
});

Deno.test('Bug 1.3: parallel wrong Sudoku checks cannot exceed 3 mistakes', async () => {
  const ctx = makeInterleavedMock('phase1-test-secret-0123456789abcdef');
  const start = await ctx.post({ action: 'start', gameId: 'sudoku', mode: 'easy' });
  const ticketId = String(start.json.ticket_id);
  const vData = ctx.tickets.get(ticketId)?.verification_data as { puzzle: number[][]; solution: number[][] };
  const r = vData.puzzle.findIndex((row) => row.includes(0));
  const c = vData.puzzle[r].indexOf(0);
  const wrong = (vData.solution[r][c] % 9) + 1;

  const results = await Promise.all(
    Array.from({ length: 6 }, () => ctx.post({ action: 'sudoku_check', ticketId, r, c, num: wrong }))
  );
  const okCount = results.filter((x) => x.status === 200 && x.json.ok === true).length;
  assertEq(okCount, 3, 'exactly 3 parallel wrong Sudoku checks succeed');
  assertOk(ctx.rpcCalls.includes('solo_sudoku_check'), 'uses atomic solo_sudoku_check RPC');
});

Deno.test('Bug 1.1/1.2: daily_date_mismatch retries once and resume payload strips secrets', async () => {
  const seenDateKeys: string[] = [];
  let startCall = 0;

  const handler = createSoloHandler({
    getEnv: (k) => {
      if (k === 'SUPABASE_URL') return 'https://example.supabase.co';
      if (k === 'SUPABASE_ANON_KEY') return 'anon-key';
      if (k === 'SUPABASE_SERVICE_ROLE_KEY') return 'service-key';
      if (k === 'DAILY_SEED_SECRET') return 'rollover-test-secret-0123456789';
      return undefined;
    },
    createUserClient: () => ({
      auth: { getUser: () => Promise.resolve({ data: { user: { id: 'u-roll' } }, error: null }) },
    }),
    createAdminClient: () => ({
      rpc: async (fn, args) => {
        if (fn !== 'solo_start_game_session') {
          return { data: null, error: { message: `unexpected ${fn}` } };
        }
        startCall++;
        const vd = (args.p_verification_data || {}) as Record<string, unknown>;
        seenDateKeys.push(String(vd.dateKey || ''));
        if (startCall === 1) {
          return {
            data: {
              ok: false,
              error: 'daily_date_mismatch',
              server_date_key: '2027-01-01',
              server_now: '2027-01-01T00:00:01Z',
            },
            error: null,
          };
        }
        if (startCall === 2) {
          return {
            data: {
              ok: true,
              resumed: false,
              ticket_id: 't-roll',
              mode: 'daily',
              date_key: '2027-01-01',
              server_now: '2027-01-01T00:00:01Z',
              coins: 900,
            },
            error: null,
          };
        }
        return {
          data: {
            ok: true,
            resumed: true,
            ticket_id: 't-roll',
            mode: 'daily',
            date_key: '2027-01-01',
            server_now: '2026-12-31T18:35:00Z',
            coins: 900,
            resume_state: {
              wordLength: 5,
              maxAttempts: 6,
              guesses: [{ guess: 'crane', states: ['absent', 'absent', 'absent', 'absent', 'absent'] }],
              won: false,
              finished: false,
              dateKey: '2027-01-01',
              target: 'apple',
              seed: 'must-never-leak',
              solution: [[1]],
            },
          },
          error: null,
        };
      },
      from: () => ({
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
        update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }),
      }),
    }),
    now: () => new Date('2026-12-31T18:29:59Z'),
  });

  const post = async (body: Record<string, unknown>) => {
    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/solo-server', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    );
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  const r1 = await post({ action: 'start', gameId: 'wordle', mode: 'daily' });
  assertEq(r1.status, 200, 'rollover retry succeeds');
  assertEq(r1.json.dateKey, '2027-01-01', 'rollover returns Postgres dateKey');
  assertEq(seenDateKeys, ['2026-12-31', '2027-01-01'], 'regenerated seed for Postgres IST date');

  const r2 = await post({ action: 'start', gameId: 'wordle', mode: 'daily' });
  assertEq(r2.status, 200, 'resume status');
  assertEq(r2.json.resumed, true, 'resume flag');
  assertEq('target' in r2.json, false, 'target stripped on resume');
  assertEq('seed' in r2.json, false, 'seed stripped on resume');
  assertEq('solution' in r2.json, false, 'solution stripped on resume');
  assertEq((r2.json.guesses as unknown[]).length, 1, 'guesses preserved on resume');
});
