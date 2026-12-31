begin;
create extension if not exists pgtap with schema extensions;

select plan(9);

select ok(
  not has_function_privilege('anon', 'public.solo_chess_record_move(uuid, uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE'),
  'anon cannot execute solo_chess_record_move'
);
select ok(
  not has_function_privilege('authenticated', 'public.solo_chess_record_move(uuid, uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE'),
  'authenticated cannot execute solo_chess_record_move'
);
select ok(
  has_function_privilege('service_role', 'public.solo_chess_record_move(uuid, uuid, integer, text, jsonb, jsonb, jsonb)', 'EXECUTE'),
  'service_role can execute solo_chess_record_move'
);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000c101', 'pgtap_cbot_u1@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000c101', 'pgtap_cbot1', false, 1000, 0, 0, now())
on conflict (id) do nothing;

create temp table _cbot_res (k text primary key, v jsonb);

do $$
declare
  v_uid uuid := '00000000-0000-0000-0000-00000000c101';
  v_start jsonb;
  v_tid uuid;
  v_pvp jsonb;
  v_pvp_tid uuid;
begin
  v_start := public.solo_start_game_session(
    v_uid,
    'chess',
    'bot_medium',
    jsonb_build_object(
      'seed', 'seed-cb-1',
      'playerColor', 'w',
      'difficulty', 'medium',
      'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'history', '[]'::jsonb,
      'ply', 0,
      'lastMove', null,
      'result', null
    )
  );
  insert into _cbot_res values ('start', v_start);
  v_tid := (v_start->>'ticket_id')::uuid;

  insert into _cbot_res values (
    'move1',
    public.solo_chess_record_move(
      v_uid,
      v_tid,
      0,
      'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      '["e4","e5"]'::jsonb,
      '{"from":"e7","to":"e5"}'::jsonb,
      null
    )
  );

  insert into _cbot_res values (
    'stale',
    public.solo_chess_record_move(
      v_uid,
      v_tid,
      0,
      'rnbqkbnr/pppp1ppp/8/4p3/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2',
      '["d4","d5"]'::jsonb,
      '{"from":"d7","to":"d5"}'::jsonb,
      null
    )
  );

  insert into _cbot_res values (
    'jump',
    public.solo_chess_record_move(
      v_uid,
      v_tid,
      2,
      'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      '["e4","e5","d4","d5","Nc3"]'::jsonb,
      '{"from":"b1","to":"c3"}'::jsonb,
      null
    )
  );

  insert into _cbot_res values (
    'finish',
    public.solo_chess_record_move(
      v_uid,
      v_tid,
      2,
      'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
      '["e4","e5","Qh5","Qxf7#"]'::jsonb,
      '{"from":"h5","to":"f7"}'::jsonb,
      '{"isOver":true,"winner":"w","reason":"CHECKMATE! WHITE WINS!"}'::jsonb
    )
  );

  insert into _cbot_res values (
    'after_over',
    public.solo_chess_record_move(
      v_uid,
      v_tid,
      4,
      'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4',
      '["e4","e5","Qh5","Qxf7#","e5"]'::jsonb,
      '{"from":"e7","to":"e5"}'::jsonb,
      null
    )
  );

  v_pvp := public.solo_start_game_session(
    v_uid,
    'chess',
    'local_pvp',
    jsonb_build_object('seed', 'seed-cb-pvp', 'playerColor', 'w')
  );
  v_pvp_tid := (v_pvp->>'ticket_id')::uuid;
  insert into _cbot_res values (
    'pvp_reject',
    public.solo_chess_record_move(
      v_uid,
      v_pvp_tid,
      0,
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      '["e4"]'::jsonb,
      '{"from":"e2","to":"e4"}'::jsonb,
      null
    )
  );
end;
$$;

select is((select (v->>'ok')::boolean from _cbot_res where k = 'start'), true, 'bot_medium ticket starts ok');
select is((select (v->>'ply')::integer from _cbot_res where k = 'move1'), 2, 'valid move advances ply from 0 to 2');
select is((select v->>'error' from _cbot_res where k = 'stale'), 'stale_state', 'stale expected_ply rejected');
select is((select v->>'error' from _cbot_res where k = 'jump'), 'invalid_move', 'ply jump >2 rejected');
select is((select v->>'error' from _cbot_res where k = 'after_over'), 'game_already_over', 'moves after game over rejected');
select is((select v->>'error' from _cbot_res where k = 'pvp_reject'), 'invalid_mode', 'local_pvp rejected by solo_chess_record_move');

select * from finish();
rollback;
