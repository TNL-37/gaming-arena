import { handleOptions, jsonResponse as makeJsonResponse, logEvent, mapRpcError, readJsonWithLimit } from '../_shared/http.ts';
import { getMovableTokens, applyTokenMove, chooseBestBotToken } from '../_shared/ludoRules.js';
import { createClient } from 'npm:@supabase/supabase-js@2';

function rollSecureDie(): number {
  const buf = new Uint32Array(1);
  // Rejection sampling avoids modulo bias across 1..6
  const limit = Math.floor(0x100000000 / 6) * 6;
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return (buf[0] % 6) + 1;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return handleOptions(req);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return makeJsonResponse(req, { ok: false, error: 'missing_auth' }, 401);
    }

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await userClient.auth.getUser();

    if (authErr || !user) {
      return makeJsonResponse(req, { ok: false, error: 'unauthorized' }, 401);
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const parsedBody = await readJsonWithLimit(req, 16384);
    if (!parsedBody.ok) {
      return makeJsonResponse(req, { ok: false, error: 'payload_too_large' }, 413);
    }
    const body = parsedBody.body;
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
      return makeJsonResponse(req, data);
    }

    if (action === 'cancel') {
      const { data, error } = await admin.rpc('online_cancel_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return makeJsonResponse(req, data);
    }

    if (action === 'join') {
      const { data, error } = await admin.rpc('online_join_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      if (data?.ok && data.room?.status === 'playing') {
        await admin.from('room_presence').upsert({
          room_code: data.room.code,
          user_id: user.id,
          last_seen_at: new Date().toISOString(),
        }).then(() => null, () => null);
      }
      return makeJsonResponse(req, data);
    }

    if (action === 'start') {
      const { data, error } = await admin.rpc('online_start_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      if (data?.ok && data.room?.status === 'playing' && Array.isArray(data.room.players)) {
        const nowIso = new Date().toISOString();
        const rows = data.room.players
          .filter((p: any) => p?.id)
          .map((p: any) => ({ room_code: data.room.code, user_id: p.id, last_seen_at: nowIso }));
        if (rows.length > 0) {
          await admin.from('room_presence').upsert(rows).then(() => null, () => null);
        }
      }
      return makeJsonResponse(req, data);
    }

    if (action === 'leave') {
      const { data, error } = await admin.rpc('online_leave_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return makeJsonResponse(req, data);
    }

    if (action === 'check_expiry') {
      const { data, error } = await admin.rpc('online_check_waiting_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return makeJsonResponse(req, data);
    }

    if (action === 'roll') {
      const code = String(body?.code || '').trim().toUpperCase();
      const { data: room, error: roomErr } = await admin
        .from('game_rooms')
        .select('*')
        .eq('code', code)
        .single();

      if (roomErr || !room || room.game_id !== 'ludo') {
        return makeJsonResponse(req, { ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return makeJsonResponse(req, { ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const state = room.state || {};
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const current = players[turnIdx];

      if (!current || current.id !== user.id) {
        return makeJsonResponse(req, { ok: false, error: 'not_your_turn' }, 400);
      }
      if (current.isBot) {
        return makeJsonResponse(req, { ok: false, error: 'already_left' }, 400);
      }
      if (state.dice !== null && state.dice !== undefined) {
        return makeJsonResponse(req, { ok: false, error: 'already_rolled' }, 400);
      }

      const dice = rollSecureDie();
      const prevSixes = Number(state.consecutiveSixes) || 0;
      const nextRollSeq = (Number(state.lastRollSeq) || 0) + 1;
      const movable = getMovableTokens(current.tokens || [], dice);

      let nextTurnIdx = turnIdx;
      let nextDice: number | null = dice;
      let nextSixes = dice === 6 ? prevSixes + 1 : 0;
      let banner = `@${current.username} ROLLED ${dice}`;

      if (dice === 6 && prevSixes >= 2) {
        nextTurnIdx = (turnIdx + 1) % players.length;
        nextDice = null;
        nextSixes = 0;
        banner = `@${current.username} ROLLED 6 (3RD IN A ROW) \u2014 TURN FORFEITED`;
      } else if (movable.length === 0) {
        nextTurnIdx = (turnIdx + 1) % players.length;
        nextDice = null;
        nextSixes = 0;
        banner = `@${current.username} ROLLED ${dice} \u2014 NO MOVES`;
      }

      const nextState = {
        ...state,
        turnIdx: nextTurnIdx,
        dice: nextDice,
        lastRoll: dice,
        lastRollBy: current.username,
        lastRollSeq: nextRollSeq,
        consecutiveSixes: nextSixes,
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
      if (data?.ok) {
        await admin.from('room_presence').upsert({
          room_code: code,
          user_id: user.id,
          last_seen_at: new Date().toISOString(),
        }).then(() => null, () => null);
      }
      return makeJsonResponse(req, data);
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
        return makeJsonResponse(req, { ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return makeJsonResponse(req, { ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const state = room.state || {};
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const dice = Number(state.dice);
      const current = players[turnIdx];

      if (!current || current.id !== user.id) {
        return makeJsonResponse(req, { ok: false, error: 'not_your_turn' }, 400);
      }
      if (current.isBot) {
        return makeJsonResponse(req, { ok: false, error: 'already_left' }, 400);
      }
      if (!Number.isInteger(dice) || dice < 1 || dice > 6) {
        return makeJsonResponse(req, { ok: false, error: 'roll_first' }, 400);
      }

      const tokens: number[] = Array.isArray(current.tokens) ? [...current.tokens] : [-1, -1, -1, -1];
      const movable = getMovableTokens(tokens, dice);
      if (!Number.isInteger(tokenIdx) || !movable.includes(tokenIdx)) {
        return makeJsonResponse(req, { ok: false, error: 'illegal_move' }, 400);
      }

      const { nextPlayers, captured, capturedNames, capturedCount, reachedHome, won, extraTurn } =
        applyTokenMove(players, turnIdx, tokenIdx, dice);
      const nextTurnIdx = won ? turnIdx : extraTurn ? turnIdx : (turnIdx + 1) % nextPlayers.length;
      const nextSixes = won ? 0 : extraTurn ? (Number(state.consecutiveSixes) || 0) : 0;

      let banner = '';
      if (reachedHome) banner = `HOME! @${current.username} SCORED A TOKEN`;
      else if (captured) {
        banner =
          capturedCount > 1
            ? `CUT! @${current.username} CAPTURED ${capturedCount} TOKENS (@${capturedNames.join(', @')})`
            : `CUT! @${current.username} CAPTURED @${capturedNames.join(', @')}`;
      } else if (extraTurn) banner = `EXTRA TURN FOR @${current.username}`;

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
        consecutiveSixes: nextSixes,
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
      if (data?.ok) {
        await admin.from('room_presence').upsert({
          room_code: code,
          user_id: user.id,
          last_seen_at: new Date().toISOString(),
        }).then(() => null, () => null);
      }
      return makeJsonResponse(req, data);
    }

    if (action === 'bot_step') {
      const code = String(body?.code || '').trim().toUpperCase();
      const { data: room, error: roomErr } = await admin
        .from('game_rooms')
        .select('*')
        .eq('code', code)
        .single();

      if (roomErr || !room || room.game_id !== 'ludo') {
        return makeJsonResponse(req, { ok: false, error: 'room_not_found' }, 404);
      }
      if (room.status !== 'playing') {
        return makeJsonResponse(req, { ok: false, error: 'match_not_active' }, 400);
      }

      const players = Array.isArray(room.players) ? room.players : [];
      const caller = players.find((p: any) => p.id === user.id && !p.isBot);
      if (!caller) {
        return makeJsonResponse(req, { ok: false, error: 'not_a_player' }, 403);
      }

      const { data: banRow, error: banErr } = await admin
        .from('banned_users')
        .select('user_id')
        .eq('user_id', user.id)
        .maybeSingle();
      if (banErr) {
        logEvent('error', 'ludo-server', 'ban_check_failed', { message: banErr.message });
        return makeJsonResponse(req, { ok: false, error: 'server_error' }, 500);
      }
      if (banRow) {
        return makeJsonResponse(req, { ok: false, error: 'account_banned' }, 403);
      }

      const state = room.state || {};
      const turnIdx = Number(state.turnIdx) || 0;
      const moveCount = Number(state.moveCount) || 0;
      const current = players[turnIdx];
      if (!current || !current.isBot) {
        return makeJsonResponse(req, { ok: false, error: 'not_bot_turn' }, 400);
      }

      let nextPlayers = players;
      let nextTurnIdx = turnIdx;
      let nextDice: number | null = null;
      let nextLastRoll = state.lastRoll ?? null;
      let nextLastRollBy = state.lastRollBy ?? null;
      let nextLastRollSeq = Number(state.lastRollSeq) || 0;
      let nextSixes = Number(state.consecutiveSixes) || 0;
      let banner = '';
      let winnerId: string | null = null;
      let result: any = null;

      if (state.dice === null || state.dice === undefined) {
        const dice = rollSecureDie();
        const movable = getMovableTokens(current.tokens || [], dice);
        nextLastRoll = dice;
        nextLastRollBy = current.username;
        nextLastRollSeq += 1;
        if (dice === 6 && nextSixes >= 2) {
          nextTurnIdx = (turnIdx + 1) % players.length;
          nextDice = null;
          nextSixes = 0;
          banner = `@${current.username} (BOT) ROLLED 6 (3RD IN A ROW) \u2014 TURN FORFEITED`;
        } else if (movable.length === 0) {
          nextTurnIdx = (turnIdx + 1) % players.length;
          nextDice = null;
          nextSixes = 0;
          banner = `@${current.username} (BOT) ROLLED ${dice} \u2014 NO MOVES`;
        } else {
          nextDice = dice;
          nextSixes = dice === 6 ? nextSixes + 1 : 0;
          banner = `@${current.username} (BOT) ROLLED ${dice}`;
        }
      } else {
        const dice = Number(state.dice);
        const tokens: number[] = Array.isArray(current.tokens) ? [...current.tokens] : [-1, -1, -1, -1];
        const movable = getMovableTokens(tokens, dice);
        if (!Number.isInteger(dice) || dice < 1 || dice > 6 || movable.length === 0) {
          nextTurnIdx = (turnIdx + 1) % players.length;
          nextDice = null;
          nextSixes = 0;
          banner = `@${current.username} (BOT) PASSED`;
        } else {
          const tokenIdx = chooseBestBotToken(players, turnIdx, movable, dice);
          const outcome = applyTokenMove(players, turnIdx, tokenIdx, dice);
          nextPlayers = outcome.nextPlayers;
          nextTurnIdx = outcome.won
            ? turnIdx
            : outcome.extraTurn
              ? turnIdx
              : (turnIdx + 1) % nextPlayers.length;
          nextSixes = outcome.won ? 0 : outcome.extraTurn ? nextSixes : 0;

          if (outcome.reachedHome) {
            banner = `HOME! @${current.username} (BOT) SCORED A TOKEN`;
          } else if (outcome.captured) {
            banner =
              outcome.capturedCount > 1
                ? `CUT! @${current.username} (BOT) CAPTURED ${outcome.capturedCount} TOKENS (@${outcome.capturedNames.join(', @')})`
                : `CUT! @${current.username} (BOT) CAPTURED @${outcome.capturedNames.join(', @')}`;
          } else if (outcome.extraTurn) {
            banner = `EXTRA TURN FOR @${current.username} (BOT)`;
          } else {
            banner = `@${current.username} (BOT) MOVED`;
          }

          if (outcome.won) {
            winnerId = null;
            result = {
              isOver: true,
              winnerId: null,
              isBotWin: true,
              reason: `BOT (@${current.username}) TAKES 1ST PLACE!`,
            };
          }
        }
      }

      const nextState = {
        ...state,
        turnIdx: nextTurnIdx,
        dice: nextDice,
        lastRoll: nextLastRoll,
        lastRollBy: nextLastRollBy,
        lastRollSeq: nextLastRollSeq,
        consecutiveSixes: nextSixes,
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
        p_winner_id: winnerId,
        p_is_tie: false,
        p_result: result,
      });

      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return makeJsonResponse(req, data);
    }

    if (action === 'resign' || action === 'claim_timeout' || action === 'claim_disconnect') {
      const { data, error } = await admin.rpc('online_finish_ludo_room', {
        p_code: String(body?.code || ''),
        p_user_id: user.id,
        p_action: action,
      });
      if (error) return makeJsonResponse(req, { ok: false, error: mapRpcError('ludo-server', action, error) }, 400);
      return makeJsonResponse(req, data);
    }

    return makeJsonResponse(req, { ok: false, error: 'invalid_action' }, 400);
  } catch (err) {
    logEvent('error', 'ludo-server', 'unhandled_exception', { message: err instanceof Error ? err.message : String(err) });
    return makeJsonResponse(req, { ok: false, error: 'server_error' }, 500);
  }
});