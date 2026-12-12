-- A short-lived ticket serializes anonymous checks and reveals. It holds no
-- account, selected answer, or history and is discarded after expiration.
create unlogged table private.unsaved_practice_tickets (
  id uuid primary key,
  problem_id text not null,
  version integer,
  expires_at timestamptz not null default (now() + interval '2 hours'),
  attempts integer not null default 0 check (attempts between 0 and 2),
  closed boolean not null default false
);
create index unsaved_practice_ticket_expiration on private.unsaved_practice_tickets (expires_at);
alter table private.unsaved_practice_tickets enable row level security;
revoke all on private.unsaved_practice_tickets from public, anon, authenticated, service_role;

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('clear-unsaved-practice-tickets', '*/15 * * * *',
      'delete from private.unsaved_practice_tickets where expires_at <= now()');
  end if;
end
$$;

create function private.check_unsaved_answer(
  p_ticket uuid, p_problem_id text, p_version integer, p_choice text, p_previous_attempt integer
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ticket private.unsaved_practice_tickets%rowtype;
  answer text;
  choices jsonb;
  correct boolean;
begin
  if p_ticket is null or p_problem_id is null or length(p_problem_id) not between 1 and 80
    or p_version < 1 or p_choice is null or length(p_choice) not between 1 and 80
    or p_previous_attempt is null or p_previous_attempt not between 0 and 1 then
    raise exception 'Invalid answer submission' using errcode = '22023';
  end if;

  if p_previous_attempt = 0 then
    insert into private.unsaved_practice_tickets (id, problem_id, version)
      values (p_ticket, p_problem_id, p_version) on conflict (id) do nothing;
  end if;
  select * into ticket from private.unsaved_practice_tickets
    where id = p_ticket and problem_id = p_problem_id and version is not distinct from p_version
      and expires_at > now() for update;
  if not found or ticket.closed or ticket.attempts <> p_previous_attempt then
    raise exception 'This practice question is closed or expired. Reload to start a new one.' using errcode = 'PT409';
  end if;

  if p_version is null then
    if p_choice not in ('A', 'B', 'C', 'D', 'E') then
      raise exception 'Choose an answer from this problem' using errcode = '22023';
    end if;
    select a.answer::text into answer from private.answers a where a.problem_id = p_problem_id;
  else
    select r.correct_choice_id, v.choices into answer, choices
      from public.original_problem_versions v join private.original_problem_reviews r using (problem_id, version)
      where v.problem_id = p_problem_id and v.version = p_version and v.status = 'published'
      for share of v;
    if found and not choices @> jsonb_build_array(jsonb_build_object('id', p_choice)) then
      raise exception 'Choose an answer from this problem' using errcode = '22023';
    end if;
  end if;
  if answer is null then
    raise exception 'This problem is no longer available' using errcode = 'P0002';
  end if;

  correct := p_choice = answer;
  update private.unsaved_practice_tickets set attempts = ticket.attempts + 1, closed = correct or ticket.attempts = 1
    where id = p_ticket;
  return jsonb_build_object('correct', correct, 'attempt_number', ticket.attempts + 1);
end;
$$;

create function private.reveal_unsaved_solution(p_ticket uuid, p_problem_id text, p_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  perform 1 from private.unsaved_practice_tickets
    where id = p_ticket and problem_id = p_problem_id and version is not distinct from p_version
      and attempts > 0 and expires_at > now() for update;
  if not found then
    raise exception 'Answer this question first or reload if practice expired' using errcode = '42501';
  end if;

  if p_version is null then
    select s.solutions into result from private.solutions s where s.problem_id = p_problem_id;
    result := coalesce(result, '[]'::jsonb);
  else
    select jsonb_build_object('statement', r.solution, 'correct_choice_id', r.correct_choice_id) into result
      from public.original_problem_versions v join private.original_problem_reviews r using (problem_id, version)
      where v.problem_id = p_problem_id and v.version = p_version and v.status = 'published'
      for share of v;
    if not found then
      raise exception 'This solution is no longer available' using errcode = 'P0002';
    end if;
  end if;

  update private.unsaved_practice_tickets set closed = true where id = p_ticket and not closed;
  return result;
end;
$$;

create function public.check_unsaved_answer(
  p_ticket uuid, p_problem_id text, p_version integer, p_choice text, p_previous_attempt integer
)
returns jsonb language sql set search_path = '' as $$
  select private.check_unsaved_answer(p_ticket, p_problem_id, p_version, p_choice, p_previous_attempt)
$$;

create function public.reveal_unsaved_solution(p_ticket uuid, p_problem_id text, p_version integer)
returns jsonb language sql set search_path = '' as $$
  select private.reveal_unsaved_solution(p_ticket, p_problem_id, p_version)
$$;

revoke all on function
  private.check_unsaved_answer(uuid, text, integer, text, integer),
  public.check_unsaved_answer(uuid, text, integer, text, integer),
  private.reveal_unsaved_solution(uuid, text, integer),
  public.reveal_unsaved_solution(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  private.check_unsaved_answer(uuid, text, integer, text, integer),
  public.check_unsaved_answer(uuid, text, integer, text, integer),
  private.reveal_unsaved_solution(uuid, text, integer),
  public.reveal_unsaved_solution(uuid, text, integer)
  to anon, authenticated;
