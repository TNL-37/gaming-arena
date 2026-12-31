import { handleOptions, jsonResponse, logEvent, mapRpcError } from '../_shared/http.ts';
import { Chess } from 'npm:chess.js@1.4.0';

export interface ChessRpcError {
  code?: string;
  message?: string;
}

export interface ChessQueryResult<T = unknown> {
  data: T | null;
  error: ChessRpcError | null;
}

export interface ChessUserClient {
  auth: {
    getUser: () => Promise<{
      data: { user: { id: string } | null };
      error: ChessRpcError | null;
    }>;
  };
}

export interface ChessAdminClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<ChessQueryResult<Record<string, unknown>>>;
  from: (table: string) => {
    select: (cols: string) => {
      eq: (col: string, val: unknown) => {
        single: () => Promise<ChessQueryResult<Record<string, unknown>>>;
      };
    };
    upsert: (values: unknown) => PromiseLike<unknown>;
  };
}

export interface ChessHandlerDeps {
  getEnv: (key: string) => string | undefined;
  createUserClient: (url: string, anonKey: string, authHeader: string) => ChessUserClient;
  createAdminClient: (url: string, serviceKey: string) => ChessAdminClient;
}

export function rebuildChessFromHistory(history: unknown, fallbackFen?: unknown): Chess {
  const safeFen = typeof fallbackFen === 'string' ? fallbackFen.trim() : '';
  if (Array.isArray(history) && history.length > 0) {
    const replay = new Chess();
    let ok = true;
    for (const san of history) {
      if (typeof san !== 'string' || !san) {
        ok = false;
        break;
      }
      try {
        const m = replay.move(san);
        if (!m) {
          ok = false;
          break;
        }
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) {
      if (!safeFen) return replay;
      const rKey = replay.fen().split(' ').slice(0, 4).join(' ');
      const fKey = safeFen.split(' ').slice(0, 4).join(' ');
      if (rKey === fKey) return replay;
    }
  }
  return safeFen ? new Chess(safeFen) : new Chess();
}

export function getChessStatus(chess: Chess) {
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'b' : 'w';
    return {
      isOver: true,
      winner,
      reason: `CHECKMATE! ${winner === 'w' ? 'WHITE' : 'BLACK'} WINS!`,
    };
  }
  if (chess.isStalemate()) {
    return { isOver: true, winner: 'draw', reason: 'STALEMATE \u2014 DRAW!' };
  }
  if (chess.isThreefoldRepetition()) {
    return { isOver: true, winner: 'draw', reason: 'THREEFOLD REPETITION \u2014 DRAW!' };
  }
  if (chess.isInsufficientMaterial()) {
    return { isOver: true, winner: 'draw', reason: 'INSUFFICIENT MATERIAL \u2014 DRAW!' };
  }
  if (chess.isDraw()) {
    return { isOver: true, winner: 'draw', reason: '50-MOVE DRAW!' };
  }
  return { isOver: false, winner: null, reason: '' };
}

export function createChessHandler(deps: ChessHandlerDeps) {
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

      if (action === 'create') {
        const isPublic = body?.isPublic !== false;
        const timeControl =
          typeof body?.timeControl === 'string' && body.timeControl.trim()
            ? body.timeControl.trim()
            : '10|0';
        const { data, error } = await admin.rpc('online_create_chess_room', {
          p_user_id: user.id,
          p_is_public: isPublic,
          p_time_control: timeControl,
        });
        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        return jsonResponse(req, data);
      }

      if (action === 'cancel') {
        const { data, error } = await admin.rpc('online_cancel_chess_room', {
          p_code: String(body?.code || ''),
          p_user_id: user.id,
        });
        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        return jsonResponse(req, data);
      }

      if (action === 'join') {
        const { data, error } = await admin.rpc('online_join_chess_room', {
          p_code: String(body?.code || ''),
          p_user_id: user.id,
        });
        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        const room = data?.room as Record<string, unknown> | undefined;
        if (data?.ok && room?.status === 'playing') {
          await admin.from('room_presence').upsert({
            room_code: room.code,
            user_id: user.id,
            last_seen_at: new Date().toISOString(),
          }).then(() => null, () => null);
        }
        return jsonResponse(req, data);
      }

      if (action === 'queue_join' || action === 'queue_heartbeat' || action === 'queue_cancel') {
        let rpcName = 'online_chess_queue_heartbeat';
        let rpcArgs: Record<string, unknown> = { p_user_id: user.id };
        if (action === 'queue_join') {
          rpcName = 'online_enqueue_chess_match';
          rpcArgs = {
            p_user_id: user.id,
            p_time_control:
              typeof body?.timeControl === 'string' && body.timeControl.trim()
                ? body.timeControl.trim()
                : '10|0',
          };
        } else if (action === 'queue_cancel') {
          rpcName = 'online_cancel_chess_queue';
        }
        const { data, error } = await admin.rpc(rpcName, rpcArgs);
        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        const room = data?.room as Record<string, unknown> | undefined;
        if (data?.ok && data.matched && room?.status === 'playing' && Array.isArray(room.players)) {
          const nowIso = new Date().toISOString();
          const rows = (room.players as Array<Record<string, unknown>>)
            .filter((p) => p?.id)
            .map((p) => ({ room_code: room.code, user_id: p.id, last_seen_at: nowIso }));
          if (rows.length > 0) {
            await admin.from('room_presence').upsert(rows).then(() => null, () => null);
          }
        }
        return jsonResponse(req, data);
      }

      if (action === 'move') {
        const code = String(body?.code || '').trim().toUpperCase();
        const from = String(body?.from || '').trim().toLowerCase();
        const to = String(body?.to || '').trim().toLowerCase();
        const promotion = String(body?.promotion || 'q').toLowerCase();

        const { data: room, error: roomErr } = await admin
          .from('game_rooms')
          .select('*')
          .eq('code', code)
          .single();

        if (roomErr || !room || room.game_id !== 'chess') {
          return jsonResponse(req, { ok: false, error: 'room_not_found' }, 404);
        }
        if (room.status !== 'playing') {
          return jsonResponse(req, { ok: false, error: 'match_not_active' }, 400);
        }

        const players = Array.isArray(room.players) ? (room.players as Array<Record<string, unknown>>) : [];
        const caller = players.find((p) => p.id === user.id);
        if (!caller) {
          return jsonResponse(req, { ok: false, error: 'not_a_player' }, 403);
        }

        const state = (room.state || {}) as Record<string, unknown>;
        const chess = rebuildChessFromHistory(state.history, state.fen);
        if (chess.turn() !== caller.color) {
          return jsonResponse(req, { ok: false, error: 'not_your_turn' }, 400);
        }

        const move = chess.move({ from, to, promotion });
        if (!move) {
          return jsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
        }

        const expectedPly = Number(state.ply) || 0;
        const history = Array.isArray(state.history) ? state.history : [];
        const status = getChessStatus(chess);

        const nextState = {
          fen: chess.fen(),
          turn: chess.turn(),
          ply: expectedPly + 1,
          history: [...history, move.san],
          lastMove: { from: move.from, to: move.to },
          result: status.isOver ? status : null,
          settlement: null,
        };

        let winnerId: string | null = null;
        let isDraw = false;
        if (status.isOver) {
          if (status.winner === 'draw') {
            isDraw = true;
          } else {
            const winnerObj = players.find((p) => p.color === status.winner);
            winnerId = winnerObj?.id ? String(winnerObj.id) : null;
          }
        }

        const { data, error } = await admin.rpc('online_record_chess_move', {
          p_code: code,
          p_expected_ply: expectedPly,
          p_next_state: nextState,
          p_winner_id: winnerId,
          p_is_draw: isDraw,
          p_result: status.isOver ? status : null,
        });

        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        if (data?.ok) {
          await admin.from('room_presence').upsert({
            room_code: code,
            user_id: user.id,
            last_seen_at: new Date().toISOString(),
          }).then(() => null, () => null);
        }
        return jsonResponse(req, data);
      }

      if (action === 'resign' || action === 'claim_timeout' || action === 'claim_disconnect') {
        const { data, error } = await admin.rpc('online_finish_chess_room', {
          p_code: String(body?.code || ''),
          p_user_id: user.id,
          p_action: action,
        });
        if (error) return jsonResponse(req, { ok: false, error: mapRpcError('chess-server', action, error) }, 400);
        return jsonResponse(req, data);
      }

      return jsonResponse(req, { ok: false, error: 'invalid_action' }, 400);
    } catch (err) {
      logEvent('error', 'chess-server', 'unhandled_exception', { message: err instanceof Error ? err.message : String(err) });
      return jsonResponse(req, { ok: false, error: 'server_error' }, 500);
    }
  };
}
