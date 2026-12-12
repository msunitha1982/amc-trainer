-- Keep old session summaries readable while requiring anyone advancing a
-- current session to finish the question first.
create or replace function private.advance_original_session(p_id uuid, p_position integer, p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
  run private.original_practice_sessions%rowtype;
  question_id text;
  problem_version integer;
  progress jsonb;
  outcome text;
begin
  if learner is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if p_position is null or p_action is null or p_action not in ('next', 'finish') then
    raise exception 'Invalid session action' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(learner::text, 1));
  select * into run from private.original_practice_sessions where id = p_id and user_id = learner;
  if not found then raise exception 'Practice session not found' using errcode = 'P0002'; end if;
  if run.finished or cardinality(run.outcomes) <> p_position then
    return private.original_session_payload(run);
  end if;

  question_id := run.items -> p_position ->> 'problem_id';
  problem_version := (run.items -> p_position ->> 'version')::integer;
  progress := private.get_original_attempt(question_id, problem_version);
  if (progress ->> 'correct')::boolean then
    outcome := case
      when (progress ->> 'attempt_number')::integer = 1 then 'first'
      when (progress ->> 'assisted')::boolean then 'second_with_hint'
      else 'second'
    end;
  elsif (progress ->> 'solution_revealed')::boolean or (progress ->> 'attempt_number')::integer >= 2 then
    outcome := 'missed';
  elsif p_action = 'next' or exists (
    select 1 from public.original_problem_versions v
    where v.problem_id = question_id and v.version = problem_version and v.status = 'published'
  ) then
    raise exception 'Finish this question first' using errcode = '22023';
  end if;

  if outcome is not null then run.outcomes := array_append(run.outcomes, outcome); end if;
  update private.original_practice_sessions set
    outcomes = run.outcomes,
    finished = p_action = 'finish' or cardinality(run.outcomes) = jsonb_array_length(run.items)
    where id = p_id and user_id = learner returning * into run;
  return private.original_session_payload(run);
end;
$$;
