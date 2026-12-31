import { createChessHandler, type ChessAdminClient } from './handler.ts';

function assertEq(actual: unknown, expected: unknown, label: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

Deno.test('Bug 1.4: chess-server detects threefold repetition across move requests', async () => {
  let activeUser = 'u-white';
  const room: Record<string, unknown> = {
    code: 'REP001',
    game_id: 'chess',
    status: 'playing',
    players: [
      { id: 'u-white', username: 'white', color: 'w' },
      { id: 'u-black', username: 'black', color: 'b' },
    ],
    state: {
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      turn: 'w',
      ply: 0,
      history: [],
      lastMove: null,
      result: null,
    },
  };

  const captured: { isDraw: boolean; result: Record<string, unknown> | null } = {
    isDraw: false,
    result: null,
  };

  const admin: ChessAdminClient = {
    rpc: async (fn, args) => {
      if (fn === 'online_record_chess_move') {
        room.state = args.p_next_state;
        captured.isDraw = Boolean(args.p_is_draw);
        captured.result = (args.p_result || null) as Record<string, unknown> | null;
        if (captured.result) room.status = 'finished';
        return { data: { ok: true, room: structuredClone(room) }, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${fn}` } };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: structuredClone(room), error: null }),
        }),
      }),
      upsert: () => Promise.resolve({ error: null }),
    }),
  };

  const handler = createChessHandler({
    getEnv: (k) => (k === 'SUPABASE_URL' ? 'https://example.supabase.co' : 'key'),
    createUserClient: () => ({
      auth: {
        getUser: async () => ({ data: { user: { id: activeUser } }, error: null }),
      },
    }),
    createAdminClient: () => admin,
  });

  const moves: Array<[string, string, string]> = [
    ['u-white', 'g1', 'f3'],
    ['u-black', 'g8', 'f6'],
    ['u-white', 'f3', 'g1'],
    ['u-black', 'f6', 'g8'], // 2nd occurrence of start position
    ['u-white', 'g1', 'f3'],
    ['u-black', 'g8', 'f6'],
    ['u-white', 'f3', 'g1'],
    ['u-black', 'f6', 'g8'], // 3rd occurrence of start position -> draw
  ];

  for (let i = 0; i < moves.length; i++) {
    const [uid, from, to] = moves[i];
    activeUser = uid;
    const res = await handler(
      new Request('https://example.supabase.co/functions/v1/chess-server', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'move', code: 'REP001', from, to }),
      })
    );
    const json = (await res.json()) as Record<string, unknown>;
    assertEq(res.status, 200, `move ${i + 1} status`);
    assertEq(json.ok, true, `move ${i + 1} ok`);
  }

  assertEq(captured.isDraw, true, '8th ply sets p_is_draw = true');
  assertEq(room.status, 'finished', 'room finishes on threefold repetition');
  assertEq(captured.result?.reason, 'THREEFOLD REPETITION \u2014 DRAW!', 'reason matches threefold draw');
});
