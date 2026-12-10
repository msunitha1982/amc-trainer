create table private.original_practice_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 5),
  outcomes text[] not null default '{}',
  finished boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_id, id),
  check (cardinality(outcomes) <= jsonb_array_length(items))
);
create unique index original_practice_one_active_session on private.original_practice_sessions (user_id)
  where not finished;
create index original_practice_latest_session on private.original_practice_sessions (user_id, created_at desc);
alter table private.original_practice_sessions enable row level security;
revoke all on private.original_practice_sessions from public, anon, authenticated, service_role;

create function private.original_session_payload(run private.original_practice_sessions)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', run.id, 'items', run.items, 'outcomes', run.outcomes, 'finished', run.finished)
$$;
revoke all on function private.original_session_payload(private.original_practice_sessions)
  from public, anon, authenticated, service_role;

create function private.get_original_session()
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.original_session_payload(run)
    from private.original_practice_sessions run
    where run.user_id = (select auth.uid())
    order by run.created_at desc, run.id desc limit 1
$$;

create function private.start_original_session(p_id uuid, p_contest text, p_topic text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  run private.original_practice_sessions%rowtype;
  candidates jsonb;
begin
  if learner is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_id is null or (p_contest is not null and p_contest not in ('10', '12'))
    or (p_topic is not null and p_topic !~ '^[a-z_]{1,30}\.[a-z_]{1,30}$') then
    raise exception 'Invalid practice filters' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  select * into run from private.original_practice_sessions
    where user_id = learner and (id = p_id or not finished)
    order by (id = p_id) desc limit 1;
  if found then return private.original_session_payload(run); end if;

  select jsonb_agg(jsonb_build_object('problem_id', v.problem_id, 'version', v.version)
    order by v.difficulty, v.title, v.problem_id) into candidates
  from (
    select v.problem_id, v.version, v.difficulty, v.title
    from public.original_problem_versions v
    where v.status = 'published'
      and (p_contest is null or v.contests @> array[p_contest])
      and (p_topic is null or v.primary_topic = p_topic)
      and not exists (
        select 1 from private.original_problem_attempts a
        where a.user_id = learner and a.problem_id = v.problem_id and a.version = v.version
      )
    order by v.difficulty, v.title, v.problem_id limit 5
  ) v;
  if candidates is null then return null; end if;

  insert into private.original_practice_sessions (user_id, id, items)
    values (learner, p_id, candidates) returning * into run;
  return private.original_session_payload(run);
end;
$$;

create function private.advance_original_session(p_id uuid, p_position integer, p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  run private.original_practice_sessions%rowtype;
  item jsonb;
  progress jsonb;
  outcome text;
begin
  if learner is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_position is null or p_action is null or p_action not in ('next', 'skip', 'finish') then
    raise exception 'Invalid session action' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  select * into run from private.original_practice_sessions where id = p_id and user_id = learner;
  if not found then raise exception 'Practice session not found' using errcode = 'P0002'; end if;
  if run.finished or cardinality(run.outcomes) <> p_position then
    return private.original_session_payload(run);
  end if;

  item := run.items -> p_position;
  progress := private.get_original_attempt(item ->> 'problem_id', (item ->> 'version')::integer);
  if (progress ->> 'correct')::boolean then
    outcome := case
      when (progress ->> 'attempt_number')::integer = 1 then 'first'
      when (progress ->> 'assisted')::boolean then 'second_with_hint'
      else 'second'
    end;
  elsif (progress ->> 'solution_revealed')::boolean or (progress ->> 'attempt_number')::integer >= 2
    or (p_action = 'finish' and progress is not null) then
    outcome := 'missed';
  elsif p_action = 'skip' then
    outcome := 'skipped';
  elsif p_action = 'next' then
    raise exception 'Finish this question or skip it' using errcode = '22023';
  end if;

  if outcome is not null then run.outcomes := array_append(run.outcomes, outcome); end if;
  update private.original_practice_sessions set
    outcomes = run.outcomes,
    finished = p_action = 'finish' or cardinality(run.outcomes) = jsonb_array_length(run.items)
    where id = p_id and user_id = learner returning * into run;
  return private.original_session_payload(run);
end;
$$;

create function public.get_original_session()
returns jsonb language sql stable set search_path = '' as $$
  select private.get_original_session()
$$;
create function public.start_original_session(p_id uuid, p_contest text, p_topic text)
returns jsonb language sql set search_path = '' as $$
  select private.start_original_session(p_id, p_contest, p_topic)
$$;
create function public.advance_original_session(p_id uuid, p_position integer, p_action text)
returns jsonb language sql set search_path = '' as $$
  select private.advance_original_session(p_id, p_position, p_action)
$$;

revoke all on function
  private.get_original_session(), public.get_original_session(),
  private.start_original_session(uuid, text, text), public.start_original_session(uuid, text, text),
  private.advance_original_session(uuid, integer, text), public.advance_original_session(uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.get_original_session(), public.get_original_session(),
  private.start_original_session(uuid, text, text), public.start_original_session(uuid, text, text),
  private.advance_original_session(uuid, integer, text), public.advance_original_session(uuid, integer, text)
  to authenticated;
