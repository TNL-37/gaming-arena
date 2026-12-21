begin;
create extension if not exists pgtap with schema extensions;

select plan(36);

-- 1..4: New functions and check constraint exist
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_game_trophy_penalty'), 'get_game_trophy_penalty exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_apply_game_trophy_change'), '_apply_game_trophy_change exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_leaderboard'), 'get_leaderboard exists');
select ok(exists (select 1 from pg_constraint where conname = 'leaderboard_scores_trophies_non_negative' and conrelid = 'public.leaderboard_scores'::regclass), 'non-negative trophy check constraint exists');

-- 5..22: Rebalanced win trophies
select is(public.get_game_trophies('snake', 'default', 50), 0, 'snake <100 awards 0');
select is(public.get_game_trophies('snake', 'default', 100), 2, 'snake 100 awards 2');
select is(public.get_game_trophies('snake', 'default', 250), 5, 'snake 250 awards 5');
select is(public.get_game_trophies('snake', 'default', 500), 10, 'snake 500 awards 10');
select is(public.get_game_trophies('2048', 'default', 10000), 8, '2048 standard awards 8');
select is(public.get_game_trophies('2048', 'default', 35000), 12, '2048 35k+ awards 12');
select is(public.get_game_trophies('minesweeper', 'easy', null), 6, 'minesweeper easy awards 6');
select is(public.get_game_trophies('minesweeper', 'medium', null), 12, 'minesweeper medium awards 12');
select is(public.get_game_trophies('minesweeper', 'hard', null), 20, 'minesweeper hard awards 20');
select is(public.get_game_trophies('sudoku', 'daily', null), 18, 'sudoku daily awards 18');
select is(public.get_game_trophies('sudoku', 'hard', null), 22, 'sudoku hard awards 22');
select is(public.get_game_trophies('solitaire', 'default', null), 10, 'solitaire awards 10');
select is(public.get_game_trophies('dots-and-boxes', 'local_pvp', null), 0, 'dots local_pvp awards 0');
select is(public.get_game_trophies('dots-and-boxes', 'online_pvp', null), 28, 'dots online awards 28');
select is(public.get_game_trophies('chess', 'bot_hard', null), 25, 'chess bot_hard awards 25');
select is(public.get_game_trophies('chess', 'online_pvp', null), 45, 'chess online awards 45');
select is(public.get_game_trophies('ludo', 'online_2p', null), 35, 'ludo online 2p awards 35');
select is(public.get_game_trophies('ludo', 'online_4p', null), 45, 'ludo online 4p awards 45');

-- 23..32: Loss penalty magnitudes
select is(public.get_game_trophy_penalty('snake', 'default'), 2, 'snake penalty is 2');
select is(public.get_game_trophy_penalty('2048', 'default'), 3, '2048 penalty is 3');
select is(public.get_game_trophy_penalty('minesweeper', 'hard'), 5, 'minesweeper hard penalty is 5');
select is(public.get_game_trophy_penalty('sudoku', 'daily'), 4, 'sudoku daily penalty is 4');
select is(public.get_game_trophy_penalty('solitaire', 'default'), 3, 'solitaire penalty is 3');
select is(public.get_game_trophy_penalty('dots-and-boxes', 'local_pvp'), 0, 'dots local_pvp penalty is 0');
select is(public.get_game_trophy_penalty('dots-and-boxes', 'online_pvp'), 10, 'dots online penalty is 10');
select is(public.get_game_trophy_penalty('chess', 'bot_hard'), 5, 'chess bot_hard penalty is 5');
select is(public.get_game_trophy_penalty('chess', 'online_pvp'), 15, 'chess online penalty is 15');
select is(public.get_game_trophy_penalty('ludo', 'online_4p'), 10, 'ludo online 4p penalty is 10');

-- 33..36: get_leaderboard basic contract
select is((public.get_leaderboard('overall')->>'ok')::boolean, true, 'overall leaderboard returns ok');
select is((public.get_leaderboard('snake')->>'game_id'), 'snake', 'snake leaderboard echoes game_id');
select is((public.get_leaderboard('bad_game')->>'ok')::boolean, false, 'invalid game returns ok=false');
select is((public.get_leaderboard('bad_game')->>'error'), 'invalid_game', 'invalid game returns invalid_game error');

select * from finish();
rollback;