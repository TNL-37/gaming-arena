import { handleOptions, jsonResponse, logEvent, mapRpcError } from '../_shared/http.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Chess } from 'npm:chess.js@1.4.0';

function getChessStatus(chess: Chess) {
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return handleOptions(req);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse(req, { ok: false, error: 'missing_auth' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();

    if (authErr || !user) {
      return jsonResponse(req, { ok: false, error: 'unauthorized' }, 401);
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const body = await req.json().catch(() => ({}));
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
      if (data?.ok && data.room?.status === 'playing') {
        await admin.from('room_presence').upsert({
          room_code: data.room.code,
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
      if (data?.ok && data.matched && data.room?.status === 'playing' && Array.isArray(data.room.players)) {
        const nowIso = new Date().toISOString();
        const rows = data.room.players
          .filter((p: any) => p?.id)
          .map((p: any) => ({ room_code: data.room.code, user_id: p.id, last_seen_at: nowIso }));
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

      const players = Array.isArray(room.players) ? room.players : [];
      const caller = players.find((p: any) => p.id === user.id);
      if (!caller) {
        return jsonResponse(req, { ok: false, error: 'not_a_player' }, 403);
      }

      const state = room.state || {};
      const chess = new Chess(state.fen);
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
          const winnerObj = players.find((p: any) => p.color === status.winner);
          winnerId = winnerObj?.id ?? null;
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
});