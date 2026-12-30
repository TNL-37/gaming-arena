begin;
select plan(14);

select is(public.get_game_entry_cost('wordle')::integer, 100, 'wordle costs 100');
select is(public.get_game_entry_cost('path-to-doom')::integer, 100, 'path-to-doom costs 100');

select is(public.get_game_trophies('wordle', 'simple', null)::integer, 10, 'wordle simple awards 10');
select is(public.get_game_trophies('wordle', 'daily', null)::integer, 16, 'wordle daily awards 16');
select is(public.get_game_trophies('path-to-doom', 'simple', null)::integer, 10, 'path-to-doom simple awards 10');
select is(public.get_game_trophies('path-to-doom', 'daily', null)::integer, 16, 'path-to-doom daily awards 16');

select is(public.get_game_trophy_penalty('wordle', 'simple')::integer, 3, 'wordle simple penalty is 3');
select is(public.get_game_trophy_penalty('wordle', 'daily')::integer, 4, 'wordle daily penalty is 4');
select is(public.get_game_trophy_penalty('path-to-doom', 'simple')::integer, 3, 'path-to-doom simple penalty is 3');
select is(public.get_game_trophy_penalty('path-to-doom', 'daily')::integer, 4, 'path-to-doom daily penalty is 4');

select is((public.get_leaderboard('wordle')->>'ok')::boolean, true, 'wordle leaderboard returns ok');
select is(public.get_leaderboard('wordle')->>'game_id', 'wordle', 'wordle leaderboard echoes game_id');
select is((public.get_leaderboard('path-to-doom')->>'ok')::boolean, true, 'path-to-doom leaderboard returns ok');
select is(public.get_leaderboard('path-to-doom')->>'game_id', 'path-to-doom', 'path-to-doom leaderboard echoes game_id');

select * from finish();
rollback;
