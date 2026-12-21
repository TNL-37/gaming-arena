import { handleOptions, jsonResponse as makeJsonResponse, logEvent, mapRpcError } from '../_shared/http.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://gaming-arena-pro.vercel.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const PLAYER_SLOTS = [
  { id: 0, startIdx: 0 },
  { id: 1, startIdx: 13 },
  { id: 2, startIdx: 26 },
  { id: 3, startIdx: 39 },
];

const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function getMovableTokens(tokens: number[], dice: number): number[] {
  const movable: number[] = [];
  tokens.forEach((step, idx) => {
    if (step === -1 && dice === 6) movable.push(idx);
    else if (step >= 0 && step + dice <= 56) movable.push(idx);
  });
  return movable;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return handleOptions(req);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ ok: false, error: 'missing_auth' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();

    if (authErr || !user) {
      return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '');

    if (action === 'create') {
      const isPublic = body?.isPublic !== false;
      const maxPlayers = [2, 3, 4].includes(Number(body?.maxPlayers))
        ? Number(body.maxPlayers)
        : 2;
      const { data, error } = await admin.rpc('online_create_ludo_room', {
        p_user_id: user.id,
        p_is_public: isPublic,
        p_max_players: maxPlayers,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return jsonResponse(data);
    }

    if (action === 'cancel') {
      const { data, error } = await admin.rpc('online_cancel_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return jsonResponse(data);
    }

    if (action === 'join') {
      const { data, error } = await admin.rpc('online_join_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return jsonResponse(data);
    }

    if (action === 'roll') {
      const code = String(body?.code || '').trim().toUpperCase();
      const { data: room, error: roomErr } = await admin
        .from('game_rooms')
        .select('*')
        .eq('code', code)
        .single();

      if (roomErr || !room || room.game_id !== 'ludo') {
        return jsonResponse({ ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return jsonResponse({ ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const state = room.state || {};
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const current = players[turnIdx];

      if (!current || current.id !== user.id) {
        return jsonResponse({ ok: false, error: 'not_your_turn' }, 400);
      }
      if (state.dice !== null && state.dice !== undefined) {
        return jsonResponse({ ok: false, error: 'already_rolled' }, 400);
      }

      const dice = Math.floor(Math.random() * 6) + 1;
      const movable = getMovableTokens(current.tokens || [], dice);

      let nextTurnIdx = turnIdx;
      let nextDice: number | null = dice;
      let banner = `@${current.username} ROLLED ${dice}`;

      if (movable.length === 0) {
        nextTurnIdx = (turnIdx + 1) % players.length;
        nextDice = null;
        banner = `@${current.username} ROLLED ${dice} \u2014 NO MOVES`;
      }

      const nextState = {
        ...state,
        turnIdx: nextTurnIdx,
        dice: nextDice,
        moveCount: moveCount + 1,
        eventBanner: banner,
        result: null,
        settlement: null,
      };

      const { data, error } = await admin.rpc('online_commit_ludo_state', {
        p_code: code,
        p_expected_moves: moveCount,
        p_next_players: players,
        p_next_state: nextState,
        p_winner_id: null,
        p_is_tie: false,
        p_result: null,
      });

      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return jsonResponse(data);
    }

    if (action === 'move') {
      const code = String(body?.code || '').trim().toUpperCase();
      const tokenIdx = Number(body?.tokenIdx);

      const { data: room, error: roomErr } = await admin
        .from('game_rooms')
        .select('*')
        .eq('code', code)
        .single();

      if (roomErr || !room || room.game_id !== 'ludo') {
        return jsonResponse({ ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return jsonResponse({ ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const state = room.state || {};
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const dice = Number(state.dice);
      const current = players[turnIdx];

      if (!current || current.id !== user.id) {
        return jsonResponse({ ok: false, error: 'not_your_turn' }, 400);
      }
      if (!Number.isInteger(dice) || dice < 1 || dice > 6) {
        return jsonResponse({ ok: false, error: 'roll_first' }, 400);
      }

      const tokens: number[] = Array.isArray(current.tokens) ? [...current.tokens] : [-1, -1, -1, -1];
      const movable = getMovableTokens(tokens, dice);
      if (!Number.isInteger(tokenIdx) || !movable.includes(tokenIdx)) {
        return jsonResponse({ ok: false, error: 'illegal_move' }, 400);
      }

      const fromStep = tokens[tokenIdx];
      const newStep = fromStep === -1 ? 0 : fromStep + dice;
      const capturedNames: string[] = [];
      let captured = false;

      const nextPlayers = players.map((p: any, pIdx: number) => {
        if (pIdx === turnIdx) {
          const updatedTokens = [...p.tokens];
          updatedTokens[tokenIdx] = newStep;
          return { ...p, tokens: updatedTokens };
        }
        return { ...p, tokens: [...(p.tokens || [])] };
      });

      if (newStep >= 0 && newStep <= 50) {
        const curStart = PLAYER_SLOTS[Number(current.slotId) || 0].startIdx;
        const myGlobal = (curStart + newStep) % 52;
        if (!SAFE_GLOBAL_INDICES.has(myGlobal)) {
          nextPlayers.forEach((opp: any, oIdx: number) => {
            if (oIdx === turnIdx) return;
            const oppStart = PLAYER_SLOTS[Number(opp.slotId) || 0].startIdx;
            opp.tokens = (opp.tokens || []).map((oppStep: number) => {
              if (oppStep >= 0 && oppStep <= 50) {
                const oppGlobal = (oppStart + oppStep) % 52;
                if (oppGlobal === myGlobal) {
                  captured = true;
                  capturedNames.push(opp.username || 'player');
                  return -1;
                }
              }
              return oppStep;
            });
          });
        }
      }

      const reachedHome = newStep === 56;
      const won = nextPlayers[turnIdx].tokens.every((t: number) => t === 56);
      const extraTurn = dice === 6 || captured || reachedHome;
      const nextTurnIdx = won ? turnIdx : extraTurn ? turnIdx : (turnIdx + 1) % nextPlayers.length;

      let banner = '';
      if (reachedHome) banner = `HOME! @${current.username} SCORED A TOKEN`;
      else if (captured) banner = `CUT! @${current.username} CAPTURED @${capturedNames.join(', ')}`;
      else if (extraTurn) banner = `EXTRA TURN FOR @${current.username}`;

      const result = won
        ? {
            isOver: true,
            winnerId: current.id,
            reason: `@${current.username} TAKES 1ST PLACE!`,
          }
        : null;

      const nextState = {
        ...state,
        turnIdx: nextTurnIdx,
        dice: null,
        moveCount: moveCount + 1,
        eventBanner: banner,
        result,
        settlement: null,
      };

      const { data, error } = await admin.rpc('online_commit_ludo_state', {
        p_code: code,
        p_expected_moves: moveCount,
        p_next_players: nextPlayers,
        p_next_state: nextState,
        p_winner_id: won ? current.id : null,
        p_is_tie: false,
        p_result: result,
      });

      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return jsonResponse(data);
    }

    return jsonResponse({ ok: false, error: 'invalid_action' }, 400);
  } catch (err) {
    logEvent('error', 'ludo-server', 'unhandled_exception', { message: err instanceof Error ? err.message : String(err) });
    return jsonResponse(
      { ok: false, error: 'server_error' },
      500
    );
  }
});