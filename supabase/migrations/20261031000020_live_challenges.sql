-- Live games have their own scores and Elo ledger. Only the RPCs below can
-- see membership, password hashes, answers, or upcoming problems.
create table private.duel_ratings (
  player uuid primary key references public.profiles on delete cascade,
  elo integer not null default 1000,
  games integer not null default 0
);

create table private.duels (
  code text primary key default upper(encode(extensions.gen_random_bytes(5), 'hex')),
  host uuid not null references public.profiles on delete cascade,
  rules jsonb not null,
  password_hash text,
  created_at timestamptz not null default now(),
  phase text not null default 'waiting' check (phase in ('waiting','playing','finished','cancelled')),
  questions text[] not null default '{}',
  round_no integer not null default 0,
  starts_at timestamptz,
  deadline timestamptz,
  ended_at timestamptz,
  winner uuid,
  paired_into text references private.duels on delete set null,
  rated boolean not null default false
);
create index duels_waiting on private.duels (created_at) where phase = 'waiting';
create index duels_clock on private.duels (deadline) where phase = 'playing';

create table private.duel_players (
  code text references private.duels on delete cascade,
  player uuid references public.profiles on delete cascade,
  ready boolean not null default false,
  active boolean not null default true,
  seen_at timestamptz not null default now(),
  initial_elo integer not null,
  delta integer,
  correct integer not null default 0,
  points integer not null default 0,
  forfeited boolean not null default false,
  primary key (code, player)
);
create unique index duel_one_game on private.duel_players (player) where active;
create index duel_recent on private.duel_players (player, seen_at desc);

create table private.duel_answers (
  code text,
  player uuid,
  round_no integer,
  choice text not null check (choice in ('A','B','C','D','E')),
  correct boolean not null,
  points integer not null,
  primary key (code, player, round_no),
  foreign key (code, player) references private.duel_players on delete cascade
);

create table private.duel_viewers (
  code text references private.duels on delete cascade,
  viewer uuid references public.profiles on delete cascade,
  primary key (code, viewer)
);

alter table private.duel_ratings enable row level security;
alter table private.duels enable row level security;
alter table private.duel_players enable row level security;
alter table private.duel_answers enable row level security;
alter table private.duel_viewers enable row level security;
revoke all on private.duel_ratings, private.duels, private.duel_players, private.duel_answers,
  private.duel_viewers from public, anon, authenticated, service_role;

create function private.duel_elo_delta(a int, b int, score numeric, provisional boolean)
returns integer language sql immutable strict set search_path = '' as $$
  select round((case when provisional then 32 else 20 end) *
    (score - 1 / (1 + power(10::numeric, (b - a) / 400.0))))::int
$$;

-- Every transition locks the game. Repeated polls, concurrent last submissions
-- and scheduled deadline checks therefore settle the same result only once.
create function private.advance_duel(game_code text)
returns private.duels language plpgsql set search_path = '' as $$
declare
  game private.duels;
  first_player private.duel_players;
  runner_up private.duel_players;
  remaining int;
  finished_at timestamptz;
  adjustment int;
  provisional boolean;
begin
  select * into strict game from private.duels where code = game_code for update;
  if game.phase = 'waiting' and (
    game.created_at <= now() - interval '20 minutes' or not exists (
      select from private.duel_players where code = game_code and player = game.host and seen_at > now() - interval '90 seconds'
    )
  ) then
    update private.duels set phase = 'cancelled', ended_at = now() where code = game_code returning * into game;
    update private.duel_players set active = false where code = game_code;
  end if;
  if game.phase = 'waiting' then
    delete from private.duel_players where code = game_code and seen_at <= now() - interval '90 seconds';
  end if;
  while game.phase = 'playing' loop
    select count(*) into remaining from private.duel_players where code = game_code and not forfeited;
    if remaining > 1 and game.deadline > clock_timestamp() and exists (
      select from private.duel_players p where p.code = game_code and not p.forfeited
      and not exists (select from private.duel_answers a where a.code = p.code and a.player = p.player and a.round_no = game.round_no)
    ) then exit; end if;

    finished_at := least(game.deadline, clock_timestamp());
    update private.duel_players p set correct = p.correct + a.correct::int, points = p.points + a.points
      from private.duel_answers a where p.code = game_code and a.code = p.code
        and a.player = p.player and a.round_no = game.round_no;

    if remaining > 1 and game.round_no < cardinality(game.questions) then
      update private.duels set round_no = round_no + 1, starts_at = finished_at + interval '3 seconds',
        deadline = finished_at + interval '3 seconds' + make_interval(secs => (rules->>'seconds')::int)
        where code = game_code returning * into game;
      continue;
    end if;

    select * into first_player from private.duel_players where code = game_code
      order by forfeited, correct desc, points desc, player limit 1;
    select * into runner_up from private.duel_players where code = game_code and player <> first_player.player
      order by forfeited, correct desc, points desc, player limit 1;
    if runner_up.forfeited or (first_player.correct, first_player.points) > (runner_up.correct, runner_up.points) then
      game.winner := first_player.player;
    end if;
    -- Exclude abandoned games with no activity, and incomplete rosters.
    if (game.rules->>'ranked')::boolean and runner_up.player is not null and
       (runner_up.forfeited or exists (select from private.duel_answers where code = game_code)) then
      select bool_or(games < 10) into provisional from private.duel_ratings
        where player in (first_player.player, runner_up.player);
      adjustment := private.duel_elo_delta(first_player.initial_elo, runner_up.initial_elo,
        case when game.winner is null then 0.5 else 1 end, provisional);
      update private.duel_players set delta = case when player = first_player.player then adjustment else -adjustment end
        where code = game_code;
      update private.duel_ratings r set elo = r.elo + p.delta, games = r.games + 1
        from private.duel_players p where p.code = game_code and p.player = r.player;
      game.rated := true;
    end if;
    update private.duel_players set active = false where code = game_code;
    update private.duels set phase = 'finished', ended_at = finished_at, winner = game.winner, rated = game.rated
      where code = game_code returning * into game;
  end loop;
  return game;
end;
$$;

create function private.duel_summary(game private.duels)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'code', game.code, 'host', p.username, 'elo', m.initial_elo, 'rules', game.rules,
    'locked', game.password_hash is not null, 'phase', game.phase,
    'count', (select count(*) from private.duel_players where code = game.code)
  ) from public.profiles p join private.duel_players m on m.player = p.id
    where p.id = game.host and m.code = game.code
$$;

create function private.duel_state(game private.duels, me uuid)
returns jsonb language sql stable set search_path = '' as $$
  select private.duel_summary(game) || jsonb_build_object(
    'now', clock_timestamp(), 'starts', game.starts_at, 'deadline', game.deadline, 'round', game.round_no,
    'question', case when game.phase = 'playing' and game.starts_at <= clock_timestamp()
      then game.questions[game.round_no] end,
    'winner', (select username from public.profiles where id = game.winner), 'rated', game.rated,
    'choice', (select choice from private.duel_answers where player = me and code = game.code and round_no = game.round_no),
    'previous', (select jsonb_build_object('correct',correct,'points',points) from private.duel_answers
      where player = me and code = game.code and round_no = game.round_no - 1),
    'players', (select jsonb_agg(jsonb_build_object(
      'name', u.username, 'me', p.player = me, 'ready', p.ready, 'elo', p.initial_elo, 'delta', p.delta,
      'points', p.points, 'correct', p.correct, 'forfeited', p.forfeited,
      'submitted', exists (select from private.duel_answers where code = p.code and player = p.player and round_no = game.round_no)
    ) order by p.forfeited, p.correct desc, p.points desc, u.username)
      from private.duel_players p join public.profiles u on u.id = p.player where p.code = game.code),
    'review', case when game.phase = 'finished' then (
      select jsonb_agg(jsonb_build_object('id', q.id, 'choice', a.choice, 'correct', a.correct, 'points', a.points)
        order by q.n)
      from unnest(game.questions) with ordinality q(id,n)
      left join private.duel_answers a on a.code = game.code and a.player = me and a.round_no = q.n
      where q.n <= game.round_no
    ) end
  )
$$;

-- A verified player can have one live seat. Passwords are hashed and never
-- returned, and a password-protected room is always casual.
create function private.live_challenge(p_action text, p_code text, p_options jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  game private.duels;
  current_game text;
  game_code text := upper(btrim(p_code));
  settings jsonb := p_options->'rules';
  secret text := coalesce(p_options->>'password', '');
  my_elo int;
  my_games int;
  solved int;
  seat private.duel_players;
  problem_ids text[];
  submitted_choice text;
  correct_answer boolean;
  seconds_left numeric;
  bonus int := 0;
  capacity int;
  next_room text;
begin
  select p.solved_count into solved from public.profiles p join auth.users u on p.id = u.id
    where u.id = me and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
      and u.is_anonymous is not true;
  if not found then raise exception 'Verify your email to play live games.' using errcode = 'PT403'; end if;
  if p_action is null or p_action not in ('lobby','create','join','watch','state','ready','answer','leave') then
    raise exception 'Unknown game action' using errcode = '22023';
  end if;
  if octet_length(secret) > 72 then raise exception 'Password is too long.' using errcode = '22023'; end if;

  select elo, games into my_elo, my_games from private.duel_ratings where player = me;
  my_elo := coalesce(my_elo, 1000);
  if p_action in ('lobby','create','join') then
    if p_action <> 'lobby' then
      -- Entering the queue is serialized so two simultaneous creators can pair.
      perform pg_advisory_xact_lock(hashtextextended('amc-duel-queue',0));
    end if;
    select code into current_game from private.duel_players where player = me and active;
    if current_game is not null then
      game := private.advance_duel(current_game);
      if game.phase in ('finished','cancelled') then
        current_game := null;
        select elo, games into my_elo, my_games from private.duel_ratings where player = me;
      end if;
    end if;
    if p_action = 'lobby' then
      return jsonb_build_object(
        'elo', my_elo, 'games', coalesce(my_games,0), 'solved', solved, 'current', current_game,
        'rooms', coalesce((
          select jsonb_agg(private.duel_summary(d) order by d.phase desc,
            abs(h.initial_elo - my_elo - 75), d.created_at)
          from private.duels d join private.duel_players h on h.code = d.code and h.player = d.host
          where (d.phase = 'waiting' and h.seen_at > now() - interval '90 seconds'
            and d.created_at > now() - interval '20 minutes')
            or (d.phase = 'playing' and (d.rules->>'spectators')::boolean)
        ),'[]'::jsonb),
        'recent', coalesce((
          select jsonb_agg(item order by ended_at desc) from (
            select d.ended_at, private.duel_summary(d) || jsonb_build_object('delta', p.delta, 'correct', p.correct) as item
            from private.duels d join private.duel_players p on p.code = d.code
            where p.player = me and d.phase = 'finished' order by d.ended_at desc limit 8
          ) history
        ),'[]'::jsonb)
      );
    end if;
    if current_game is not null then
      if p_action = 'create' or current_game = game_code then return private.duel_state(game,me); end if;
      raise exception 'Leave your current game first.' using errcode = 'PT409';
    end if;
    insert into private.duel_ratings (player) values (me) on conflict do nothing;
    select elo into my_elo from private.duel_ratings where player = me;
  end if;

  if p_action = 'create' then
    if jsonb_typeof(settings) is distinct from 'object' or not (settings ?& array[
      'players','rounds','seconds','contest','difficulty','scoring','ranked','spectators'])
      or (settings - array['players','rounds','seconds','contest','difficulty','scoring','ranked','spectators']) <> '{}'::jsonb
      or not coalesce(
        settings->'players' in ('2','3','4','5','6') and settings->'rounds' in ('3','5','7','10','15','25')
        and settings->'seconds' in ('30','60','90','120','180','300','480')
        and settings->>'contest' in ('both','10','12')
        and settings->>'difficulty' in ('all','warmup','medium','hard','boss')
        and settings->>'scoring' in ('accuracy','speed')
        and jsonb_typeof(settings->'ranked') = 'boolean' and jsonb_typeof(settings->'spectators') = 'boolean', false)
      then raise exception 'Choose valid game settings.' using errcode = '22023'; end if;
    if (settings->>'ranked')::boolean and (secret <> '' or settings->>'players' <> '2' or solved < 10) then
      raise exception 'Rated games require two players, no password and 10 practice solves.' using errcode = '22023';
    end if;
    if (select count(*) from private.duels where host = me and created_at > now() - interval '1 minute') >= 8 then
      raise exception 'Please wait a minute before creating another game.' using errcode = 'PT429';
    end if;
    -- Match compatible rules only. Prefer a modest stretch, then nearby peers.
    if secret = '' then
      select d.code into next_room from private.duels d
        join private.duel_players h on h.code = d.code and h.player = d.host
        where d.phase = 'waiting' and d.password_hash is null and d.host <> me and d.rules = settings
          and h.seen_at > now() - interval '90 seconds' and d.created_at > now() - interval '20 minutes'
          and abs(h.initial_elo - my_elo) <= case when d.created_at < now() - interval '30 seconds' then 300 else 150 end
          and (select count(*) from private.duel_players where code = d.code) < (settings->>'players')::int
        order by abs(h.initial_elo - my_elo - 75), d.created_at limit 1 for update of d;
    end if;
    if next_room is null then
      insert into private.duels (host, rules, password_hash)
        values (me, settings, case when secret <> '' then extensions.crypt(secret, extensions.gen_salt('bf', 8)) end)
        returning * into game;
      insert into private.duel_players(code, player, initial_elo) values (game.code, me, my_elo);
      return private.duel_state(game,me);
    end if;
    game_code := next_room;
  end if;

  if not exists (select from private.duels where code = game_code) then
    raise exception 'Game not found. Check the code.' using errcode = 'P0002';
  end if;
  game := private.advance_duel(game_code);
  select * into seat from private.duel_players where code = game_code and player = me;
  capacity := (game.rules->>'players')::int;

  if p_action in ('create','join','watch') and seat.player is null then
    if game.phase in ('finished','cancelled') then raise exception 'This game is over.' using errcode = 'PT409'; end if;
    if game.password_hash is not null and extensions.crypt(secret, game.password_hash) <> game.password_hash then
      raise exception 'Enter the correct game password.' using errcode = '42501';
    end if;
    if p_action = 'watch' then
      if not (game.rules->>'spectators')::boolean then raise exception 'Spectators are off.' using errcode = '42501'; end if;
      insert into private.duel_viewers values (game_code, me) on conflict do nothing;
    else
      if game.phase <> 'waiting' or (select count(*) from private.duel_players where code = game_code) >= capacity then
        raise exception 'This game has already started or is full.' using errcode = 'PT409';
      end if;
      if (game.rules->>'ranked')::boolean and solved < 10 then
        raise exception 'Solve 10 practice problems to play rated games.' using errcode = '42501';
      end if;
      delete from private.duel_viewers where code = game_code and viewer = me;
      insert into private.duel_players(code, player, initial_elo) values (game_code, me, my_elo);
    end if;
    return private.duel_state(game,me);
  end if;
  if seat.player is null then
    if p_action = 'state' and exists (select from private.duel_viewers where code = game_code and viewer = me) then
      return private.duel_state(game,me);
    end if;
    raise exception 'Join the game first.' using errcode = '42501';
  end if;
  if game.paired_into is not null and p_action = 'state' and exists (
    select from private.duel_players where code = game.paired_into and player = me and active
  ) then
    return private.duel_state(private.advance_duel(game.paired_into),me);
  end if;
  if game.phase in ('finished','cancelled') then return private.duel_state(game,me); end if;
  if game.phase = 'waiting' and seat.seen_at < now() - interval '10 seconds' then
    update private.duel_players set seen_at = now() where code = game_code and player = me;
    -- Widen an existing search too. Two hosts up to 300 points apart may
    -- already be waiting when the older room reaches the 30-second mark.
    if game.host = me and game.password_hash is null and game.created_at <= now() - interval '30 seconds'
        and p_action = 'state' and (select count(*) from private.duel_players where code = game_code) < capacity then
      select d.code into next_room from private.duels d
        join private.duel_players h on h.code = d.code and h.player = d.host
        where d.phase = 'waiting' and d.password_hash is null and d.host <> me and d.rules = game.rules
          and d.created_at > game.created_at and h.seen_at > now() - interval '90 seconds'
          and abs(h.initial_elo - my_elo) <= 300
          and (select count(*) from private.duel_players where code = d.code) = 1
        order by abs(h.initial_elo - my_elo - 75), d.created_at limit 1 for update of d skip locked;
      if next_room is not null then
        update private.duels set paired_into = game_code, phase = 'cancelled', ended_at = now() where code = next_room;
        update private.duel_players set active = false where code = next_room;
        insert into private.duel_players (code,player,initial_elo)
          select game_code, player, initial_elo from private.duel_players where code = next_room;
      end if;
    end if;
  end if;

  if p_action = 'leave' then
    if game.phase = 'waiting' or game.starts_at > clock_timestamp() and game.round_no = 1 then
      if me = game.host or game.phase = 'playing' then
        update private.duels set phase = 'cancelled', ended_at = now() where code = game_code;
        update private.duel_players set active = false where code = game_code;
      else
        delete from private.duel_players where code = game_code and player = me;
      end if;
    else
      update private.duel_players set forfeited = true, active = false where code = game_code and player = me;
      perform private.advance_duel(game_code);
    end if;
    return null;
  elsif p_action = 'ready' and game.phase = 'waiting' then
    update private.duel_players set ready = true where code = game_code and player = me;
    if (select count(*) from private.duel_players where code = game_code and ready) = capacity then
      settings := game.rules;
      select array_agg(id order by shuffle) into problem_ids from (
        select p.id, random() shuffle from public.problems p join private.answers a on p.id = a.problem_id
        where p.contests && array['10','12'] and (settings->>'contest' = 'both' or settings->>'contest' = any(p.contests))
          and (settings->>'difficulty' = 'all' or private.band(p.rating) = settings->>'difficulty')
          and (not (settings->>'ranked')::boolean or not exists (
            select from public.attempts t join private.duel_players m on t.user_id = m.player
              where m.code = game_code and t.problem_id = p.id
          ))
        order by shuffle limit (settings->>'rounds')::int
      ) pool;
      if coalesce(cardinality(problem_ids),0) < (settings->>'rounds')::int then
        raise exception 'Too few eligible problems. Try a shorter game or a wider difficulty range.' using errcode = '22023';
      end if;
      update private.duels set questions = problem_ids, phase = 'playing', round_no = 1,
        starts_at = now() + interval '3 seconds',
        deadline = now() + interval '3 seconds' + make_interval(secs => (settings->>'seconds')::int)
        where code = game_code returning * into game;
    end if;
  elsif p_action = 'answer' and game.phase = 'playing' then
    if seat.forfeited then raise exception 'You left this game.' using errcode = '42501'; end if;
    if (p_options->>'round')::int is distinct from game.round_no or clock_timestamp() < game.starts_at
       or clock_timestamp() >= game.deadline then return private.duel_state(game,me); end if;
    submitted_choice := p_options->>'choice';
    if submitted_choice is null or submitted_choice not in ('A','B','C','D','E') then
      raise exception 'Select a choice.' using errcode = '22023';
    end if;
    select a.answer::text = submitted_choice into strict correct_answer from private.answers a
      where a.problem_id = game.questions[game.round_no];
    seconds_left := extract(epoch from game.deadline - clock_timestamp());
    if game.rules->>'scoring' = 'speed' then
      bonus := floor(20 * greatest(0, seconds_left) / (game.rules->>'seconds')::int);
    end if;
    insert into private.duel_answers values (game_code, me, game.round_no, submitted_choice, correct_answer,
      case when correct_answer then 100 + bonus else 0 end) on conflict do nothing;
    game := private.advance_duel(game_code);
  end if;
  return private.duel_state(game,me);
end;
$$;

create function public.live_challenge(p_action text, p_code text default null, p_options jsonb default '{}')
returns jsonb language sql set search_path = '' as $$
  select private.live_challenge(p_action,p_code,p_options)
$$;
revoke all on function private.advance_duel(text), private.duel_state(private.duels, uuid),
  private.duel_summary(private.duels), private.duel_elo_delta(int,int,numeric,boolean),
  private.live_challenge(text,text,jsonb), public.live_challenge(text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.live_challenge(text,text,jsonb), public.live_challenge(text,text,jsonb) to authenticated;

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('amc-live-deadlines','* * * * *',
      'select private.advance_duel(code) from private.duels where phase = ''waiting'' or (phase = ''playing'' and deadline <= now())');
  end if;
end
$$;
