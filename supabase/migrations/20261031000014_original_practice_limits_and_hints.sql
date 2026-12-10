-- Preserve historical attempts while limiting all new answers to two tries.
alter table private.original_problem_reviews
  add column hints jsonb not null default '[]'
  check (jsonb_typeof(hints) = 'array' and jsonb_array_length(hints) <= 3);

create table private.original_problem_hint_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  problem_id text not null,
  version integer not null,
  opened integer not null check (opened between 1 and 3),
  primary key (user_id, problem_id, version),
  foreign key (problem_id, version) references private.original_problem_reviews (problem_id, version)
);
alter table private.original_problem_hint_progress enable row level security;
revoke all on private.original_problem_hint_progress from public, anon, authenticated, service_role;

create or replace function private.get_original_attempt(p_problem_id text, p_version integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'attempt_number', a.attempt_number,
    'choice_id', a.choice_id,
    'correct', a.correct,
    'assisted', a.assisted,
    'hint_count', jsonb_array_length(review.hints),
    'hints_revealed', coalesce(h.opened, 0),
    'solution_revealed', exists (
      select 1 from private.original_problem_reveals r
      where r.user_id = a.user_id and r.problem_id = a.problem_id and r.version = a.version
    )
  )
  from private.original_problem_attempts a
  join private.original_problem_reviews review using (problem_id, version)
  left join private.original_problem_hint_progress h using (user_id, problem_id, version)
  where a.user_id = (select auth.uid()) and a.problem_id = p_problem_id and a.version = p_version
  order by a.attempt_number desc limit 1
$$;

create or replace function private.submit_original_answer(
  p_problem_id text, p_version integer, p_choice_id text, p_request_id uuid, p_previous_attempt integer
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  replay private.original_problem_attempts%rowtype;
  previous jsonb;
  last_number integer;
  answer_id text;
  available_choices jsonb;
begin
  if learner is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;
  if p_request_id is null or p_previous_attempt is null or p_previous_attempt < 0
    or p_problem_id is null or length(p_problem_id) not between 1 and 80
    or p_version is null or p_version < 1
    or p_choice_id is null or length(p_choice_id) not between 1 and 80 then
    raise exception 'Invalid answer submission' using errcode = '22023';
  end if;

  -- Serialize this learner's writes, including reveals, across tabs and devices.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  select * into replay from private.original_problem_attempts
    where user_id = learner and request_id = p_request_id;
  if found then
    if (replay.problem_id, replay.version, replay.choice_id, replay.attempt_number - 1)
      is distinct from (p_problem_id, p_version, p_choice_id, p_previous_attempt) then
      raise exception 'This submission ID was already used' using errcode = '22023';
    end if;
    return private.get_original_attempt(p_problem_id, p_version);
  end if;

  select r.correct_choice_id, v.choices into answer_id, available_choices
    from public.original_problem_versions v
    join private.original_problem_reviews r using (problem_id, version)
    where v.problem_id = p_problem_id and v.version = p_version and v.status = 'published'
    for share of v;
  if not found then
    raise exception 'This problem version is no longer available. Reload to check for a current version.' using errcode = 'P0002';
  end if;
  if not available_choices @> jsonb_build_array(jsonb_build_object('id', p_choice_id)) then
    raise exception 'Choose an answer from this problem' using errcode = '22023';
  end if;

  previous := private.get_original_attempt(p_problem_id, p_version);
  last_number := coalesce((previous ->> 'attempt_number')::integer, 0);
  -- A stale request cannot add an unintended retry on top of another tab's answer.
  if last_number <> p_previous_attempt then
    if previous is null then
      raise exception 'Reload this problem before submitting' using errcode = '22023';
    end if;
    return previous;
  end if;
  if last_number >= 2 or (previous ->> 'correct')::boolean
    or (previous ->> 'solution_revealed')::boolean then
    return previous;
  end if;

  if (
    select count(*) from private.original_problem_attempts
    where user_id = learner and submitted_at >= clock_timestamp() - interval '1 minute'
  ) >= 20 then
    raise exception 'Too many answers submitted. Wait a minute and try again.' using errcode = 'PT429';
  end if;

  insert into private.original_problem_attempts
    (user_id, problem_id, version, request_id, attempt_number, choice_id, correct, assisted)
  values (
    learner, p_problem_id, p_version, p_request_id, last_number + 1, p_choice_id,
    p_choice_id = answer_id, coalesce((previous ->> 'hints_revealed')::integer, 0) > 0
  );
  return private.get_original_attempt(p_problem_id, p_version);
end;
$$;

create function private.get_original_hints(p_problem_id text, p_version integer, p_through integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  progress jsonb;
  all_hints jsonb;
  opened integer;
  to_show integer;
begin
  if learner is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  progress := private.get_original_attempt(p_problem_id, p_version);
  if progress is null or (progress ->> 'correct')::boolean
    or (progress ->> 'attempt_number')::integer <> 1 or (progress ->> 'solution_revealed')::boolean then
    raise exception 'Hints are available between your first and second tries' using errcode = '42501';
  end if;

  select r.hints into all_hints
    from private.original_problem_reviews r
    join public.original_problem_versions v using (problem_id, version)
    where r.problem_id = p_problem_id and r.version = p_version and v.status = 'published'
    for share of v;
  if not found then
    raise exception 'This problem version is no longer available' using errcode = 'P0002';
  end if;

  opened := (progress ->> 'hints_revealed')::integer;
  if p_through is null or p_through < 1 or p_through > least(opened + 1, jsonb_array_length(all_hints)) then
    raise exception 'That hint is unavailable' using errcode = '22023';
  end if;
  to_show := greatest(opened, p_through);
  insert into private.original_problem_hint_progress (user_id, problem_id, version, opened)
    values (learner, p_problem_id, p_version, to_show)
    on conflict (user_id, problem_id, version) do update set opened = excluded.opened;

  return (
    select jsonb_agg(hint order by ord)
    from jsonb_array_elements(all_hints) with ordinality as h(hint, ord)
    where ord <= to_show
  );
end;
$$;

create function public.get_original_hints(p_problem_id text, p_version integer, p_through integer)
returns jsonb language sql set search_path = '' as $$
  select private.get_original_hints(p_problem_id, p_version, p_through)
$$;

revoke all on function private.get_original_hints(text, integer, integer),
  public.get_original_hints(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function private.get_original_hints(text, integer, integer),
  public.get_original_hints(text, integer, integer) to authenticated;
