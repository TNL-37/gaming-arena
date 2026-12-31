import { handleOptions, jsonResponse, logEvent, mapRpcError, readJsonWithLimit } from '../_shared/http.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

function countBoxSides(
  hLines: (number | null)[][],
  vLines: (number | null)[][],
  r: number,
  c: number
) {
  let count = 0;
  if (hLines[r][c] !== null) count++;
  if (hLines[r + 1][c] !== null) count++;
  if (vLines[r][c] !== null) count++;
  if (vLines[r][c + 1] !== null) count++;
  return count;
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
    const parsedBody = await readJsonWithLimit(req, 16384);
    if (!parsedBody.ok) {
      return jsonResponse(req, { ok: false, error: 'payload_too_large' }, 413);
    }
    const body = parsedBody.body;
    const action = String(body?.action || '');

    if (action === 'create') {
      const isPublic = body?.isPublic !== false;
      const gridSize = [5, 7, 9].includes(Number(body?.gridSize)) ? Number(body.gridSize) : 5;
      const { data, error } = await admin.rpc('online_create_dots_room', {
        p_user_id: user.id,
        p_is_public: isPublic,
        p_grid_size: gridSize,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      return jsonResponse(req, data);
    }

    if (action === 'cancel') {
      const { data, error } = await admin.rpc('online_cancel_dots_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      return jsonResponse(req, data);
    }

    if (action === 'join') {
      const { data, error } = await admin.rpc('online_join_dots_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      if (data?.ok && data.room?.status === 'playing') {
        await admin.from('room_presence').upsert({
          room_code: data.room.code,
          user_id: user.id,
          last_seen_at: new Date().toISOString(),
        }).then(() => null, () => null);
      }
      return jsonResponse(req, data);
    }

    if (action === 'start') {
      const { data, error } = await admin.rpc('online_start_dots_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      if (data?.ok && data.room?.status === 'playing' && Array.isArray(data.room.players)) {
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

    if (action === 'leave') {
      const { data, error } = await admin.rpc('online_leave_dots_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      return jsonResponse(req, data);
    }

    if (action === 'check_expiry') {
      const { data, error } = await admin.rpc('online_check_waiting_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      return jsonResponse(req, data);
    }

    if (action === 'move') {
      const code = String(body?.code || '').trim().toUpperCase();
      const type = String(body?.type || '');
      const r = Number(body?.r);
      const c = Number(body?.c);

      if (type !== 'h' && type !== 'v') {
        return jsonResponse(req, { ok: false, error: 'invalid_move' }, 400);
      }

      const { data: room, error: roomErr } = await admin
        .from('game_rooms')
        .select('*')
        .eq('code', code)
        .single();

      if (roomErr || !room || room.game_id !== 'dots-and-boxes') {
        return jsonResponse(req, { ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return jsonResponse(req, { ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const state = room.state || {};
      const gridSize = Number(state.gridSize) || 5;
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const board = state.board;

      const currentPlayer = players[turnIdx];
      if (!currentPlayer || currentPlayer.id !== user.id) {
        return jsonResponse(req, { ok: false, error: 'not_your_turn' }, 400);
      }

      if (!Number.isInteger(r) || !Number.isInteger(c)) {
        return jsonResponse(req, { ok: false, error: 'invalid_coords' }, 400);
      }

      if (type === 'h') {
        if (r < 0 || r > gridSize || c < 0 || c >= gridSize || board.hLines[r][c] !== null) {
          return jsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
        }
      } else {
        if (r < 0 || r >= gridSize || c < 0 || c > gridSize || board.vLines[r][c] !== null) {
          return jsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
        }
      }

      const hLines = board.hLines.map((row: (number | null)[]) => [...row]);
      const vLines = board.vLines.map((row: (number | null)[]) => [...row]);
      const boxes = board.boxes.map((row: (number | null)[]) => [...row]);

      if (type === 'h') hLines[r][c] = turnIdx;
      else vLines[r][c] = turnIdx;

      let completed = 0;
      for (let br = 0; br < gridSize; br++) {
        for (let bc = 0; bc < gridSize; bc++) {
          if (boxes[br][bc] === null && countBoxSides(hLines, vLines, br, bc) === 4) {
            boxes[br][bc] = turnIdx;
            completed++;
          }
        }
      }

      const nextPlayers = players.map((p: any, i: number) =>
        i === turnIdx ? { ...p, score: (Number(p.score) || 0) + completed } : p
      );

      const totalBoxes = gridSize * gridSize;
      const claimed = nextPlayers.reduce((sum: number, p: any) => sum + (Number(p.score) || 0), 0);
      const isOver = claimed === totalBoxes;
      const nextTurnIdx = completed > 0 ? turnIdx : (turnIdx + 1) % nextPlayers.length;

      const nextState = {
        gridSize,
        board: { hLines, vLines, boxes },
        turnIdx: nextTurnIdx,
        moveCount: moveCount + 1,
        result: null,
        settlement: null,
      };

      let winnerId: string | null = null;
      let isTie = false;
      let result: any = null;

      if (isOver) {
        const maxScore = Math.max(...nextPlayers.map((p: any) => Number(p.score) || 0));
        const winners = nextPlayers.filter((p: any) => (Number(p.score) || 0) === maxScore);
        if (winners.length > 1) {
          isTie = true;
          result = { isOver: true, isTie: true, reason: 'IT IS A TIE!' };
        } else {
          winnerId = winners[0].id;
          result = {
            isOver: true,
            isTie: false,
            winnerId,
            reason: `@${winners[0].username} CLAIMS THE BOARD!`,
          };
        }
      }

      const { data, error } = await admin.rpc('online_record_dots_move', {
        p_code: code,
        p_expected_moves: moveCount,
        p_next_players: nextPlayers,
        p_next_state: nextState,
        p_winner_id: winnerId,
        p_is_tie: isTie,
        p_result: result,
      });

      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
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
      const { data, error } = await admin.rpc('online_finish_dots_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
        p_action: action,
      });
      if (error) return jsonResponse(req, { ok: false, error: mapRpcError('dots-server', action, error) }, 400);
      return jsonResponse(req, data);
    }

    return jsonResponse(req, { ok: false, error: 'invalid_action' }, 400);
  } catch (err) {
    logEvent('error', 'dots-server', 'unhandled_exception', { message: err instanceof Error ? err.message : String(err) });
    return jsonResponse(req, { ok: false, error: 'server_error' }, 500);
  }
});