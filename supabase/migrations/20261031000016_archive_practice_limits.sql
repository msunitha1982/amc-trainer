-- Archive questions use the same two-try limit and solution lock as original questions.
create index attempts_user_problem on public.attempts (user_id, problem_id, id);

create table private.archive_solution_reveals (
  user_id uuid not null references public.profiles (id) on delete cascade,
  problem_id text not null references public.problems (id) on delete cascade,
  confirmed boolean not null default true,
  primary key (user_id, problem_id)
);
alter table private.archive_solution_reveals enable row level security;
revoke all on private.archive_solution_reveals from public, anon, authenticated, service_role;

-- The old interface automatically opened available solutions after a miss. Preserve the lock
-- for those questions without claiming that an individual reveal was recorded.
insert into private.archive_solution_reveals (user_id, problem_id, confirmed)
select distinct a.user_id, a.problem_id, false
from public.attempts a join private.solutions s using (problem_id)
where not a.correct and jsonb_typeof(s.solutions) = 'array' and s.solutions <> '[]'::jsonb;

create function private.get_archive_practice(p_problem_id text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'choice', a.choice, 'correct', a.correct, 'attempt_number', a.attempt_number, 'total', a.total,
    'solution_revealed', exists (
      select 1 from private.archive_solution_reveals r
      where r.user_id = (select auth.uid()) and r.problem_id = p_problem_id and r.confirmed
    ),
    'solution_locked', exists (
      select 1 from private.archive_solution_reveals r
      where r.user_id = (select auth.uid()) and r.problem_id = p_problem_id
    )
  )
  from (
    select a.choice, a.correct, a.id, row_number() over (order by a.id) as attempt_number, count(*) over () as total
    from public.attempts a where a.user_id = (select auth.uid()) and a.problem_id = p_problem_id
  ) a
  order by a.correct desc, case when a.correct then a.id end, a.id desc
  limit 1
$$;

create function public.get_archive_practice(p_problem_id text)
returns jsonb language sql stable set search_path = '' as $$ select private.get_archive_practice(p_problem_id) $$;
revoke all on function private.get_archive_practice(text), public.get_archive_practice(text)
  from public, anon, authenticated, service_role;
grant execute on function private.get_archive_practice(text), public.get_archive_practice(text) to authenticated;

create function private.enforce_archive_attempt_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  previous_count bigint;
  solved boolean;
  last_choice text;
begin
  -- The existing grading RPC takes this same lock before it writes attempts and ratings.
  perform 1 from public.profiles where id = new.user_id for update;
  if exists (
    select 1 from private.archive_solution_reveals r where r.user_id = new.user_id and r.problem_id = new.problem_id
  ) then
    raise exception 'Solution revealed. This question is closed.' using errcode = 'PT409';
  end if;

  select count(*), bool_or(a.correct) into previous_count, solved
    from public.attempts a where a.user_id = new.user_id and a.problem_id = new.problem_id;
  if solved or previous_count >= 2 then
    raise exception 'This question is closed.' using errcode = 'PT409';
  end if;
  if previous_count > 0 then
    select choice into last_choice from public.attempts
      where user_id = new.user_id and problem_id = new.problem_id order by id desc limit 1;
    if last_choice = new.choice then
      raise exception 'You already submitted that choice.' using errcode = 'PT409';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_archive_attempt_limit() from public, anon, authenticated, service_role;
create trigger archive_attempt_limit
  before insert on public.attempts for each row execute function private.enforce_archive_attempt_limit();

-- A solution is revealed through the existing RPC. Record access before returning its contents.
create or replace function private.get_solutions(p_problem_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  learner uuid := auth.uid();
begin
  if learner is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  perform 1 from public.profiles where id = learner for update;
  if not exists (select 1 from public.attempts a where a.user_id = learner and a.problem_id = p_problem_id) then
    raise exception 'Answer the problem first' using errcode = '42501';
  end if;
  insert into private.archive_solution_reveals (user_id, problem_id)
    values (learner, p_problem_id)
    on conflict (user_id, problem_id) do update set confirmed = true where not archive_solution_reveals.confirmed;
  return coalesce((select s.solutions from private.solutions s where s.problem_id = p_problem_id), '[]'::jsonb);
end;
$$;
create or replace function public.get_solutions(p_problem_id text)
returns jsonb language sql set search_path = '' as $$ select private.get_solutions(p_problem_id) $$;

-- A second-try solve counts as solved in the learner's problem filters. Glicko still uses
-- the first answer, and the bookmarks contract stays the same.
create or replace function public.get_my_progress() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'status', coalesce((
      select jsonb_object_agg(results.problem_id, case when results.solved then 'solved' else 'missed' end)
      from (
        select a.problem_id, bool_or(a.correct) as solved
        from public.attempts a where a.user_id = (select auth.uid()) group by a.problem_id
      ) results
    ), '{}'::jsonb),
    'bookmarks', coalesce((
      select jsonb_agg(b.problem_id) from public.bookmarks b where b.user_id = (select auth.uid())
    ), '[]'::jsonb)
  )
$$;
