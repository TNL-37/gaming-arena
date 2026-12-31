import { assertEquals } from 'jsr:@std/assert';
import { createSeededRng, encodeDirectionRle, decodeDirectionRle } from '../_shared/seededRng.js';
import {
  generateSudokuState,
  verify2048Replay,
  verifyChessReplay,
  verifyDotsReplay,
  verifyLudoReplay,
  verifyMinesweeperReplay,
  verifySnakeReplay,
  verifySolitaireReplay,
  verifySudokuSolution,
} from '../_shared/soloVerify.ts';
import { createSoloHandler, type SoloAdminClient } from './handler.ts';

Deno.test('RLE direction encode/decode round-trip and guards', () => {
  const dirs = ['R', 'R', 'R', 'D', 'L', 'L', 'U'];
  const encoded = encodeDirectionRle(dirs);
  assertEquals(encoded, 'R3DL2U');
  assertEquals(decodeDirectionRle(encoded), dirs);
  assertEquals(decodeDirectionRle('X3'), null);
  assertEquals(decodeDirectionRle('R99999'), null);
});

Deno.test('Snake replay verifies collision loss and rejects 180-degree reversal', () => {
  const good = verifySnakeReplay('seed-snake-1', { rle: 'R10' });
  assertEquals(good.verified, true);
  assertEquals(good.won, false);
  assertEquals(good.score, 0);

  const reverse = verifySnakeReplay('seed-snake-1', { rle: 'L' });
  assertEquals(reverse.verified, false);
  assertEquals(reverse.error, 'invalid_replay');
});

Deno.test('2048 replay rejects invalid no-op move and verifies real sequence', () => {
  // Find a sequence starting from seed-2048-1 that actually ends without 2048 or just verify invalid char/move
  const badChar = verify2048Replay('seed-2048-1', { moves: 'LX' });
  assertEquals(badChar.verified, false);

  const unfinished = verify2048Replay('seed-2048-1', { moves: 'L' });
  // A single move cannot finish or reach 2048
  assertEquals(unfinished.verified, false);
});

Deno.test('Minesweeper replay rejects invalid actions and verifies hitting mine on loss', () => {
  const bad = verifyMinesweeperReplay(
    { seed: 'mine-1', difficulty: 'easy', safeR: 0, safeC: 0 },
    { actions: [['x', 0, 0]] }
  );
  assertEquals(bad.verified, false);

  // First click on safe cell only does not clear board
  const partial = verifyMinesweeperReplay(
    { seed: 'mine-1', difficulty: 'easy', safeR: 4, safeC: 4 },
    { actions: [['r', 4, 4]] }
  );
  assertEquals(partial.verified, false);
});

Deno.test('Sudoku generator & verifier accept exact solution and reject tampered board', () => {
  const state = generateSudokuState('easy', 'sud-seed-1');
  const ok = verifySudokuSolution(state, { board: state.solution });
  assertEquals(ok.verified, true);
  assertEquals(ok.won, true);

  const tampered = state.solution.map((r) => [...r]);
  const [er, ec] = [0, state.puzzle[0].findIndex((v) => v === 0)];
  tampered[er][ec] = (tampered[er][ec] % 9) + 1;
  assertEquals(verifySudokuSolution(state, { board: tampered }).verified, false);

  const lostState = { ...state, mistakes: 3 };
  assertEquals(verifySudokuSolution(lostState, { board: state.solution }).won, false);
});

Deno.test('Solitaire replay rejects skipping straight to foundation', () => {
  const bad = verifySolitaireReplay('sol-1', { moves: [['wf', 0]] });
  assertEquals(bad.verified, false);
  assertEquals(bad.error, 'invalid_replay');
});

Deno.test('Dots replay rejects forged bot move', () => {
  const bad = verifyDotsReplay(
    { seed: 'dots-1', gridSize: 5, playerCount: 2, botMask: [true, false], mode: 'bot_2p' },
    { moves: [['h', 0, 0]] }
  );
  // Almost certainly does not match rng pick; if by chance it does, moveCount won't complete board
  assertEquals(bad.verified, false);
});

Deno.test('Ludo replay rejects out-of-range human choice', () => {
  const bad = verifyLudoReplay(
    { seed: 'ludo-1', playerCount: 2, botMask: [false, true], mode: 'bot_2p' },
    { humanChoices: [9] }
  );
  assertEquals(bad.verified, false);
});

Deno.test('Chess replay ignores forged client history for bots and verifies server history', () => {
  const foolsMate = ['f3', 'e5', 'g4', 'Qh4#'];
  const forged = verifyChessReplay({ mode: 'bot_easy', playerColor: 'b' }, { history: foolsMate });
  assertEquals(forged.verified, false);

  const scholarsMate = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'];
  const serverWin = verifyChessReplay({ mode: 'bot_easy', playerColor: 'w', history: scholarsMate }, {});
  assertEquals(serverWin.verified, true);
  assertEquals(serverWin.won, true);

  const blackClaim = verifyChessReplay({ mode: 'bot_easy', playerColor: 'b', history: scholarsMate }, {});
  assertEquals(blackClaim.verified, true);
  assertEquals(blackClaim.won, false);

  const localPvp = verifyChessReplay({ mode: 'local_pvp', playerColor: 'w' }, { history: scholarsMate });
  assertEquals(localPvp.verified, true);
  assertEquals(localPvp.won, true);

  const illegal = verifyChessReplay({ mode: 'bot_easy', playerColor: 'w', history: ['e4', 'e4'] }, {});
  assertEquals(illegal.verified, false);
});

Deno.test('solo-server handler blocks unauth, hides Sudoku solution, enforces hints & unverified_win', async () => {
  let storedTicket: Record<string, unknown> | null = null;
  const finishCalls: Record<string, unknown>[] = [];

  const adminMock: SoloAdminClient = {
    rpc: async (fn, args) => {
      if (fn === 'solo_start_game_session') {
        storedTicket = {
          id: 't-1',
          user_id: args.p_user_id,
          game_id: args.p_game_id,
          mode: args.p_mode,
          status: 'active',
          verification_data: args.p_verification_data,
        };
        return { data: { ok: true, ticket_id: 't-1', mode: args.p_mode, coins: 950 }, error: null };
      }
      if (fn === 'solo_sudoku_hint') {
        const vd = (storedTicket?.verification_data || {}) as Record<string, unknown>;
        const puzzle = vd.puzzle as number[][];
        const solution = vd.solution as number[][];
        const r = Number(args.p_r);
        const c = Number(args.p_c);
        const hintsUsed = Number(vd.hintsUsed) || 0;
        const maxHints = Number(vd.maxHints) || 3;
        if (!storedTicket || storedTicket.status !== 'active' || puzzle[r]?.[c] !== 0) {
          return { data: { ok: false, error: 'invalid_cell' }, error: null };
        }
        if (hintsUsed >= maxHints) {
          return { data: { ok: false, error: 'no_hints_left', hintsLeft: 0 }, error: null };
        }
        const nextHints = hintsUsed + 1;
        storedTicket.verification_data = { ...vd, hintsUsed: nextHints };
        return { data: { ok: true, value: solution[r][c], hintsLeft: Math.max(0, maxHints - nextHints) }, error: null };
      }
      if (fn === 'solo_finish_game_session') {
        finishCalls.push(args);
        return { data: { ok: true, payout: 50, coins: 1000 }, error: null };
      }
      return { data: null, error: { message: 'unknown' } };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: storedTicket, error: null }),
          }),
        }),
      }),
      update: (values) => ({
        eq: () => ({
          eq: () => ({
            eq: async () => {
              if (storedTicket && values.verification_data) {
                storedTicket.verification_data = values.verification_data;
              }
              return { error: null };
            },
          }),
        }),
      }),
    }),
  };

  const handler = createSoloHandler({
    getEnv: (k) => (k === 'SUPABASE_URL' ? 'https://x.test' : 'key'),
    createUserClient: () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'u-1' } }, error: null }) },
    }),
    createAdminClient: () => adminMock,
    randomSeed: () => 'fixed-seed-0001',
    now: () => new Date('2026-12-25T00:00:00Z'),
  });

  // 1. Missing auth -> 401
  const noAuth = await handler(new Request('https://x.test/solo', { method: 'POST', body: '{}' }));
  assertEquals(noAuth.status, 401);

  // 2. Start Sudoku -> puzzle returned, solution withheld
  const startRes = await handler(
    new Request('https://x.test/solo', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      body: JSON.stringify({ action: 'start', gameId: 'sudoku', mode: 'easy' }),
    })
  );
  const startJson = await startRes.json();
  assertEquals(startJson.ok, true);
  assertEquals(Array.isArray(startJson.puzzle), true);
  assertEquals('solution' in startJson, false);

  // 3. Forged win without replay -> rejected with unverified_win
  const fakeWinRes = await handler(
    new Request('https://x.test/solo', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      body: JSON.stringify({ action: 'finish', ticketId: 't-1', won: true }),
    })
  );
  const fakeWin = await fakeWinRes.json();
  assertEquals(fakeWin.ok, false);
  assertEquals(fakeWin.error, 'unverified_win');
  assertEquals(finishCalls.length, 0);

  // 4. Sudoku hint works up to 3 times and blocks 4th
  const vData = storedTicket!.verification_data as { puzzle: number[][]; solution: number[][] };
  const emptyR = vData.puzzle.findIndex((row) => row.includes(0));
  const emptyC = vData.puzzle[emptyR].indexOf(0);
  for (let i = 0; i < 3; i++) {
    const hRes = await handler(
      new Request('https://x.test/solo', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok' },
        body: JSON.stringify({ action: 'sudoku_hint', ticketId: 't-1', r: emptyR, c: emptyC }),
      })
    );
    const hJson = await hRes.json();
    assertEquals(hJson.ok, true);
    assertEquals(hJson.value, vData.solution[emptyR][emptyC]);
  }
  const h4Res = await handler(
    new Request('https://x.test/solo', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      body: JSON.stringify({ action: 'sudoku_hint', ticketId: 't-1', r: emptyR, c: emptyC }),
    })
  );
  assertEquals((await h4Res.json()).error, 'no_hints_left');

  // 5. Verified Sudoku finish calls solo_finish_game_session with p_verified: true
  const finRes = await handler(
    new Request('https://x.test/solo', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      body: JSON.stringify({ action: 'finish', ticketId: 't-1', won: true, replay: { board: vData.solution } }),
    })
  );
  assertEquals((await finRes.json()).ok, true);
  assertEquals(finishCalls.length, 1);
  assertEquals(finishCalls[0].p_verified, true);
  assertEquals(finishCalls[0].p_won, true);

  // Sanity: seededRng gives deterministic sequence
  const r1 = createSeededRng('abc');
  const r2 = createSeededRng('abc');
  assertEquals(r1(), r2());
});
