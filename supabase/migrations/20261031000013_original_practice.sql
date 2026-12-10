create table private.original_problem_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  problem_id text not null,
  version integer not null,
  request_id uuid not null,
  attempt_number integer not null check (attempt_number > 0),
  choice_id text not null,
  correct boolean not null,
  assisted boolean not null,
  submitted_at timestamptz not null default clock_timestamp(),
  primary key (user_id, request_id),
  unique (user_id, problem_id, version, attempt_number),
  foreign key (problem_id, version) references private.original_problem_reviews (problem_id, version)
);
create index original_attempts_user_time on private.original_problem_attempts (user_id, submitted_at desc);
alter table private.original_problem_attempts enable row level security;
revoke all on private.original_problem_attempts from public, anon, authenticated, service_role;

create table private.original_problem_reveals (
  user_id uuid not null references auth.users(id) on delete cascade,
  problem_id text not null,
  version integer not null,
  primary key (user_id, problem_id, version),
  foreign key (problem_id, version) references private.original_problem_reviews (problem_id, version)
);
alter table private.original_problem_reveals enable row level security;
revoke all on private.original_problem_reveals from public, anon, authenticated, service_role;

create function private.get_original_attempt(p_problem_id text, p_version integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'attempt_number', a.attempt_number,
    'choice_id', a.choice_id,
    'correct', a.correct,
    'assisted', a.assisted,
    'solution_revealed', exists (
      select 1 from private.original_problem_reveals r
      where r.user_id = a.user_id and r.problem_id = a.problem_id and r.version = a.version
    )
  )
  from private.original_problem_attempts a
  where a.user_id = (select auth.uid()) and a.problem_id = p_problem_id and a.version = p_version
  order by a.attempt_number desc limit 1
$$;

create function private.submit_original_answer(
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
  if (previous ->> 'correct')::boolean then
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
    p_choice_id = answer_id, coalesce((previous ->> 'solution_revealed')::boolean, false)
  );
  return private.get_original_attempt(p_problem_id, p_version);
end;
$$;

create function private.reveal_original_solution(p_problem_id text, p_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  result jsonb;
begin
  if learner is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  if private.get_original_attempt(p_problem_id, p_version) is null then
    raise exception 'Answer the problem first' using errcode = '42501';
  end if;
  select jsonb_build_object('statement', r.solution, 'correct_choice_id', r.correct_choice_id) into result
    from public.original_problem_versions v
    join private.original_problem_reviews r using (problem_id, version)
    where v.problem_id = p_problem_id and v.version = p_version and v.status = 'published'
    for share of v;
  if not found then
    raise exception 'This solution is no longer available' using errcode = 'P0002';
  end if;

  insert into private.original_problem_reveals (user_id, problem_id, version)
    values (learner, p_problem_id, p_version) on conflict do nothing;
  return result;
end;
$$;

create function public.get_original_attempt(p_problem_id text, p_version integer)
returns jsonb language sql stable set search_path = '' as $$
  select private.get_original_attempt(p_problem_id, p_version)
$$;

create function public.submit_original_answer(
  p_problem_id text, p_version integer, p_choice_id text, p_request_id uuid, p_previous_attempt integer
)
returns jsonb language sql set search_path = '' as $$
  select private.submit_original_answer(p_problem_id, p_version, p_choice_id, p_request_id, p_previous_attempt)
$$;

create function public.reveal_original_solution(p_problem_id text, p_version integer)
returns jsonb language sql set search_path = '' as $$
  select private.reveal_original_solution(p_problem_id, p_version)
$$;

revoke all on function
  private.get_original_attempt(text, integer), public.get_original_attempt(text, integer),
  private.submit_original_answer(text, integer, text, uuid, integer),
  public.submit_original_answer(text, integer, text, uuid, integer),
  private.reveal_original_solution(text, integer), public.reveal_original_solution(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  private.get_original_attempt(text, integer), public.get_original_attempt(text, integer),
  private.submit_original_answer(text, integer, text, uuid, integer),
  public.submit_original_answer(text, integer, text, uuid, integer),
  private.reveal_original_solution(text, integer), public.reveal_original_solution(text, integer)
  to authenticated;
