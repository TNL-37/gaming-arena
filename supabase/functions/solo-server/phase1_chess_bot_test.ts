import { assertEquals } from 'jsr:@std/assert';
import { createSoloHandler, type SoloAdminClient } from './handler.ts';
import { chooseBestChessMove, verifyChessReplay } from '../_shared/soloVerify.ts';

function makeHarness() {
  let ticket: Record<string, unknown> | null = null;
  let finishArgs: Record<string, unknown> | null = null;
  let lockBusy = false;
  const admin: SoloAdminClient = {
    rpc: async (fn, args) => {
      if (fn === 'solo_start_game_session') {
        ticket = {
          id: 't-chess-1',
          user_id: args.p_user_id,
          game_id: args.p_game_id,
          mode: args.p_mode,
          status: 'active',
          verification_data: args.p_verification_data,
        };
        return { data: { ok: true, ticket_id: 't-chess-1', mode: args.p_mode, coins: 800 }, error: null };
      }
      if (fn === 'solo_chess_record_move') {
        if (lockBusy) return { data: { ok: false, error: 'stale_state' }, error: null };
        lockBusy = true;
        try {
          const vd = (ticket?.verification_data || {}) as Record<string, unknown>;
          const curHist = Array.isArray(vd.history) ? vd.history : [];
          const curPly = typeof vd.ply === 'number' ? vd.ply : curHist.length;
          if (curPly !== Number(args.p_expected_ply)) {
            return {
              data: {
                ok: false,
                error: 'stale_state',
                fen: vd.fen,
                history: curHist,
                ply: curPly,
                lastMove: vd.lastMove ?? null,
                result: vd.result ?? null,
                playerColor: vd.playerColor ?? 'w',
              },
              error: null,
            };
          }
          const nextHist = args.p_next_history as string[];
          ticket!.verification_data = {
            ...vd,
            fen: args.p_next_fen,
            history: nextHist,
            ply: nextHist.length,
            lastMove: args.p_next_last_move,
            result: args.p_next_result,
          };
          return {
            data: {
              ok: true,
              fen: args.p_next_fen,
              history: nextHist,
              ply: nextHist.length,
              lastMove: args.p_next_last_move,
              result: args.p_next_result,
              playerColor: vd.playerColor ?? 'w',
            },
            error: null,
          };
        } finally {
          lockBusy = false;
        }
      }
      if (fn === 'solo_finish_game_session') {
        finishArgs = args;
        return { data: { ok: true, mode: ticket?.mode, payout: args.p_won ? 200 : 0, coins: args.p_won ? 1000 : 800 }, error: null };
      }
      return { data: null, error: { message: 'unknown_rpc' } };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: ticket ? { ...ticket } : null, error: null }),
          }),
        }),
      }),
      update: () => ({
        eq: () => ({
          eq: () => ({
            eq: async () => ({ error: null }),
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
    createAdminClient: () => admin,
    randomSeed: () => 'aa01bb02cc03dd04',
  });

  const post = async (body: Record<string, unknown>) => {
    const res = await handler(
      new Request('https://x.test/solo', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    );
    return { status: res.status, json: await res.json() };
  };

  return { post, getTicket: () => ticket, getFinishArgs: () => finishArgs };
}

Deno.test('Phase 1.1: forged 4-move fools mate replay is rejected for bot chess', async () => {
  const foolsMate = ['f3', 'e5', 'g4', 'Qh4#'];
  for (const mode of ['bot_easy', 'bot_medium', 'bot_hard']) {
    const direct = verifyChessReplay({ mode, playerColor: 'b', history: [] }, { history: foolsMate });
    assertEquals(direct.verified, false, `${mode} direct reject`);
  }

  const h = makeHarness();
  const started = await h.post({ action: 'start', gameId: 'chess', mode: 'bot_hard', meta: { colorChoice: 'b' } });
  assertEquals(started.json.ok, true);
  assertEquals(started.json.playerColor, 'b');
  assertEquals(started.json.ply, 1); // Bot played White's first move on server

  const forged = await h.post({
    action: 'finish',
    ticketId: started.json.ticket_id,
    won: true,
    replay: { history: foolsMate },
  });
  assertEquals(forged.status, 400);
  assertEquals(forged.json.error, 'invalid_replay');
  assertEquals(h.getFinishArgs(), null);
});

Deno.test('Phase 1.1: chess_move validates legality, plays bot reply, and rejects stale/concurrent ply', async () => {
  const h = makeHarness();
  const started = await h.post({ action: 'start', gameId: 'chess', mode: 'bot_easy', meta: { colorChoice: 'w' } });
  assertEquals(started.json.ok, true);
  assertEquals(started.json.ply, 0);

  // Illegal move -> 400 illegal_move (does not throw 500 in chess.js 1.x)
  const illegal = await h.post({
    action: 'chess_move',
    ticketId: started.json.ticket_id,
    expectedPly: 0,
    from: 'e2',
    to: 'e5',
  });
  assertEquals(illegal.status, 400);
  assertEquals(illegal.json.error, 'illegal_move');

  // Valid player move -> server appends bot reply (ply jumps 0 -> 2)
  const moved = await h.post({
    action: 'chess_move',
    ticketId: started.json.ticket_id,
    expectedPly: 0,
    from: 'e2',
    to: 'e4',
  });
  assertEquals(moved.status, 200);
  assertEquals(moved.json.ok, true);
  assertEquals(moved.json.ply, 2);
  assertEquals(moved.json.playerMove.san, 'e4');
  assertEquals(typeof moved.json.botMove?.san, 'string');

  // Replayed / stale request with expectedPly: 0 -> 409 stale_state
  const stale = await h.post({
    action: 'chess_move',
    ticketId: started.json.ticket_id,
    expectedPly: 0,
    from: 'd2',
    to: 'd4',
  });
  assertEquals(stale.status, 409);
  assertEquals(stale.json.error, 'stale_state');
  assertEquals(stale.json.ply, 2);
});

Deno.test('Phase 1.1: finish accepts verified server-stored checkmate without client replay and rejects flipped claim', async () => {
  const h = makeHarness();
  await h.post({ action: 'start', gameId: 'chess', mode: 'bot_medium', meta: { colorChoice: 'w' } });
  const t = h.getTicket()!;
  t.verification_data = {
    ...(t.verification_data as Record<string, unknown>),
    history: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'],
    ply: 7,
    playerColor: 'w',
  };

  // Client passes NO replay at all; server verifies its stored history
  const win = await h.post({ action: 'finish', ticketId: 't-chess-1', won: true });
  assertEquals(win.status, 200);
  assertEquals(win.json.ok, true);
  assertEquals(h.getFinishArgs()?.p_verified, true);
  assertEquals(h.getFinishArgs()?.p_won, true);

  // If server stored Black mating White while player is White, claiming won=true fails
  t.verification_data = {
    ...(t.verification_data as Record<string, unknown>),
    history: ['f3', 'e5', 'g4', 'Qh4#'],
    ply: 4,
    playerColor: 'w',
  };
  const fakeFlip = await h.post({ action: 'finish', ticketId: 't-chess-1', won: true });
  assertEquals(fakeFlip.status, 400);
  assertEquals(fakeFlip.json.error, 'unverified_win');
});

Deno.test('Phase 1.1: fast chess engine finds mate-in-1 and promotes on hard', () => {
  const mate = chooseBestChessMove('6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1', 'hard', null, () => 0.99);
  assertEquals(mate?.san, 'Re8#');
  const promo = chooseBestChessMove('7k/4P3/8/8/8/8/8/4K3 w - - 0 1', 'medium', null, () => 0.99);
  assertEquals(promo?.promotion, 'q');
});
