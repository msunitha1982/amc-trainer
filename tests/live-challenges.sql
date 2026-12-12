\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;

insert into auth.users(id,email,email_confirmed_at,is_anonymous)
select ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'live-' || n || '@example.test',
  case when n <> 605 then now() end, false from generate_series(601,608) n;
update public.profiles set solved_count = 10 where id::text like '00000000-0000-4000-8000-00000000060%';
update public.profiles set solved_count = 9 where id = '00000000-0000-4000-8000-000000000608';
insert into public.problems (id,year,contests,max_number,seed_rating,rating)
select 'live-test-'||n,2024,array['12'],5,2000,2000 from generate_series(1,6) n;
insert into private.answers select 'live-test-'||n,'B' from generate_series(1,6) n;

do $$
begin
  assert private.duel_elo_delta(1000,1000,1,true) = 16;
  assert private.duel_elo_delta(1000,1000,0.5,false) = 0;
  assert private.duel_elo_delta(1000,1200,1,false) = 15;
  assert private.duel_elo_delta(1200,1000,0,false) = -15;
  assert not has_function_privilege('anon','public.live_challenge(text,text,jsonb)','execute');
  assert not has_table_privilege('authenticated','private.duels','select');
  assert not has_function_privilege('authenticated','private.advance_duel(text)','execute');
end
$$;

-- Test time travel is available only to the disposable operator.
create function pg_temp.open_round(room text) returns void language sql security definer as $$
  update private.duels set starts_at = clock_timestamp() - interval '1 second',
    deadline = clock_timestamp() + interval '29 seconds' where code = room
$$;
create function pg_temp.expire_game(room text) returns void language sql security definer as $$
  update private.duels set starts_at = clock_timestamp() - interval '5 minutes',
    deadline = clock_timestamp() - interval '4 minutes' where code = room
$$;

set local role authenticated;
do $$
declare
  a constant text := '00000000-0000-4000-8000-000000000601';
  b constant text := '00000000-0000-4000-8000-000000000602';
  c constant text := '00000000-0000-4000-8000-000000000603';
  opts jsonb := '{"rules":{"players":2,"rounds":3,"seconds":30,"contest":"12","difficulty":"boss","scoring":"speed","ranked":true,"spectators":true}}';
  room text;
  state jsonb;
  round_num int;
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000605',true);
  begin
    perform public.live_challenge('create',null,opts);
    raise exception 'Unverified player entered a game';
  exception when sqlstate 'PT403' then null; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000608',true);
  begin
    perform public.live_challenge('create',null,opts);
    raise exception 'Ranked eligibility requirement bypassed';
  exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claim.sub',a,true);
  begin
    perform public.live_challenge('create',null,opts || '{"password":"private"}'::jsonb);
    raise exception 'Password-protected games cannot be rated';
  exception when invalid_parameter_value then null; end;
  state := public.live_challenge('create',null,opts);
  room := state->>'code';
  assert state->>'phase' = 'waiting' and state->>'question' is null;
  assert public.live_challenge('create',null,opts)->>'code' = room, 'One active seat per player';
  perform public.live_challenge('ready',room);
  perform set_config('request.jwt.claim.sub',b,true);
  state := public.live_challenge('create',null,opts);
  assert state->>'code' = room, 'Compatible open games pair automatically';
  state := public.live_challenge('ready',room);
  assert state->>'phase' = 'playing' and state->>'question' is null, 'No future question during countdown';
  assert public.live_challenge('answer',room,'{"round":1,"choice":"B"}')->>'choice' is null, 'Too early';
  perform set_config('request.jwt.claim.sub',c,true);
  begin
    perform public.live_challenge('state',room);
    raise exception 'Unauthorized game access';
  exception when insufficient_privilege then null; end;
  perform public.live_challenge('watch',room);
  begin
    perform public.live_challenge('answer',room,'{"round":1,"choice":"B"}');
    raise exception 'Spectator answered';
  exception when insufficient_privilege then null; end;
  for round_num in 1..3 loop
    perform pg_temp.open_round(room);
    perform set_config('request.jwt.claim.sub',a,true);
    state := public.live_challenge('answer',room,jsonb_build_object('round',round_num,'choice','B'));
    assert state->>'choice' = 'B' and state->>'question' like 'live-test-%';
    assert public.live_challenge('answer',room,jsonb_build_object('round',round_num,'choice','C'))->>'choice' = 'B',
      'The first answer is final';
    perform set_config('request.jwt.claim.sub',b,true);
    state := public.live_challenge('state',room);
    assert state->>'choice' is null and state->>'review' is null, 'Opponent choice is private';
    state := public.live_challenge('answer',room,jsonb_build_object('round',round_num,'choice','A'));
    if round_num < 3 then
      assert state->'previous' = '{"correct":false,"points":0}'::jsonb, 'Intermission shows your own outcome';
      assert state->>'question' is null, 'Upcoming problem stays hidden until its start';
    end if;
  end loop;
  assert state->>'phase' = 'finished' and (state->>'rated')::boolean;
  assert state->'players'->0 @> '{"correct":3,"delta":16}'::jsonb;
  assert (state->'players'->0->>'points')::int > 300;
  assert state->'players'->1 @> '{"correct":0,"delta":-16}'::jsonb;
  assert jsonb_array_length(state->'review') = 3;
  perform public.live_challenge('state',room);
  assert public.live_challenge('lobby') @> '{"games":1,"elo":984}'::jsonb, 'Settlement is idempotent';
  opts := jsonb_set(opts,'{rules,ranked}','false') || '{"password":"local-fixture"}'::jsonb;
  state := public.live_challenge('create',null,opts);
  room := state->>'code';
  assert state->>'locked' = 'true' and position('local-fixture' in state::text) = 0;
  perform public.live_challenge('ready',room);
  perform set_config('request.jwt.claim.sub',a,true);
  begin
    perform public.live_challenge('join',room,'{"password":"wrong"}');
    raise exception 'Bad password accepted';
  exception when insufficient_privilege then null; end;
  perform public.live_challenge('join',lower(room),opts);
  perform public.live_challenge('ready',room);
  perform pg_temp.expire_game(room);
  state := public.live_challenge('answer',room,'{"round":1,"choice":"B"}');
  assert state->>'phase' = 'finished' and state->>'winner' is null and state->>'choice' is null;
  assert public.live_challenge('lobby') @> '{"games":1,"elo":1016}'::jsonb, 'Private games leave Elo alone';

  opts := jsonb_set(opts,'{rules,players}','3');
  opts := jsonb_set(opts,'{rules,scoring}','"accuracy"');
  room := public.live_challenge('create',null,opts)->>'code';
  perform public.live_challenge('ready',room);
  perform set_config('request.jwt.claim.sub',b,true);
  perform public.live_challenge('join',room,opts);
  assert public.live_challenge('ready',room)->>'phase' = 'waiting', 'Group waits for all players';
  perform set_config('request.jwt.claim.sub',c,true);
  perform public.live_challenge('join',room,opts);
  assert public.live_challenge('ready',room)->>'phase' = 'playing';
  perform pg_temp.open_round(room);
  perform public.live_challenge('leave',room);
  assert public.live_challenge('lobby')->>'current' is null, 'A player who forfeits can leave the group';
  perform set_config('request.jwt.claim.sub',b,true);
  perform public.live_challenge('answer',room,'{"round":1,"choice":"A"}');
  perform set_config('request.jwt.claim.sub',a,true);
  state := public.live_challenge('answer',room,'{"round":1,"choice":"B"}');
  assert state->>'round' = '2' and state->'previous'->>'points' = '100', 'Accuracy-only scoring has no time bonus';
  perform set_config('request.jwt.claim.sub',b,true);
  perform public.live_challenge('leave',room);
  assert public.live_challenge('state',room)->>'phase' = 'finished';
  assert public.live_challenge('lobby')->>'games' = '1', 'Group play leaves ranked results alone';
end
$$;
reset role;

-- Three matching rooms exist at once. Prefer the stronger host over a
-- lower-rated host, even if a locked room would be an even closer fit.
insert into private.duel_ratings(player,elo)
  select id, case right(id::text,1) when '3' then 900 when '4' then 1110 when '7' then 1075 else 1000 end
  from public.profiles where right(id::text,3) in ('603','604','606','607','608')
    and id::text like '00000000-0000-4000-8000-00000000060%'
  on conflict (player) do update set elo = excluded.elo;
set local role authenticated;
do $$
declare
  opts jsonb := '{"rules":{"players":2,"rounds":3,"seconds":90,"contest":"12","difficulty":"boss","scoring":"accuracy","ranked":false,"spectators":false}}';
  expected text;
  other text;
  state jsonb;
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000603',true);
  other := public.live_challenge('create',null,opts)->>'code';
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000604',true);
  expected := public.live_challenge('create',null,opts)->>'code';
  assert expected <> other, 'The initial search is limited to 150 points';
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000607',true);
  perform public.live_challenge('create',null,opts || '{"password":"local-fixture"}'::jsonb);
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000606',true);
  state := public.live_challenge('create',null,opts);
  assert state->>'code' = expected and state->>'elo' = '1110', 'Prefer a slightly stronger open opponent';
  perform public.live_challenge('leave',expected);
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000608',true);
  begin
    perform public.live_challenge('watch',expected);
    raise exception 'Spectators disabled';
  exception when insufficient_privilege then null; end;
end
$$;
reset role;
update private.duels set created_at = now() - interval '40 seconds'
  where host = '00000000-0000-4000-8000-000000000603';
update private.duel_players set seen_at = now() - interval '12 seconds'
  where player = '00000000-0000-4000-8000-000000000603';
set local role authenticated;
do $$
declare
  older text;
  newer text;
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000604',true);
  newer := public.live_challenge('lobby')->>'current';
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000603',true);
  older := public.live_challenge('lobby')->>'current';
  assert public.live_challenge('state',older)->>'count' = '2', 'Waiting hosts widen search without a new arrival';
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000604',true);
  assert public.live_challenge('state',newer)->>'code' = older, 'The paired host can reconnect to the correct game';
end
$$;
reset role;

do $$
begin
  assert not exists(select from public.attempts where problem_id like 'live-test-%');
  assert not exists(select from public.profiles where id::text like '00000000-0000-4000-8000-00000000060%' and rating <> 1200);
end
$$;
rollback;
