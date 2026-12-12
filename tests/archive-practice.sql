\set ON_ERROR_STOP on
-- Run as the database operator against a disposable database after the migrations.
begin;
set local plpgsql.check_asserts = on;
insert into auth.users (id, email, email_confirmed_at, is_anonymous) values
  ('00000000-0000-4000-8000-000000000401', 'learner-401@example.test', now(), false),
  ('00000000-0000-4000-8000-000000000402', 'learner-402@example.test', now(), false);
insert into public.problems (id, year, contests, max_number, seed_rating, rating) values
  ('archive-practice-reveal-test', 2000, array['10'], 4, 950, 950),
  ('archive-practice-limit-test', 2000, array['10'], 4, 950, 950),
  ('archive-practice-solve-test', 2000, array['10'], 4, 950, 950);
insert into private.answers (problem_id, answer) values
  ('archive-practice-reveal-test', 'B'), ('archive-practice-limit-test', 'B'), ('archive-practice-solve-test', 'B');
insert into private.solutions (problem_id, solutions) values
  ('archive-practice-reveal-test', '[{"h":"Solution","s":[{"t":"text","v":"Test solution."}]}]');
insert into private.unsaved_practice_tickets (id, problem_id, attempts, expires_at)
  values ('00000000-0000-4000-8000-000000000412', 'archive-practice-reveal-test', 1, now() - interval '1 second');

set local role anon;
do $$
declare
  reveal_ticket constant uuid := '00000000-0000-4000-8000-000000000410';
  two_try_ticket constant uuid := '00000000-0000-4000-8000-000000000411';
  expired_ticket constant uuid := '00000000-0000-4000-8000-000000000412';
begin
  begin
    perform public.reveal_unsaved_solution(reveal_ticket, 'archive-practice-reveal-test', null);
    raise exception 'Unexpected solution without an attempt';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.reveal_unsaved_solution(expired_ticket, 'archive-practice-reveal-test', null);
    raise exception 'Unexpected solution from an expired ticket';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform 1 from private.unsaved_practice_tickets;
    raise exception 'Unexpected direct access to practice tickets';
  exception when insufficient_privilege then
    null;
  end;
  assert public.check_unsaved_answer(reveal_ticket, 'archive-practice-reveal-test', null, 'A', 0)
    = '{"attempt_number":1,"correct":false}'::jsonb, 'First guest answer returns limited feedback';
  begin
    perform public.check_unsaved_answer(reveal_ticket, 'archive-practice-reveal-test', null, 'B', 0);
    raise exception 'Unexpected additional attempt from a stale first check';
  exception when sqlstate 'PT409' then
    null;
  end;
  begin
    perform public.check_unsaved_answer(reveal_ticket, 'archive-practice-solve-test', null, 'B', 1);
    raise exception 'Unexpected attempt on a question with a different ticket';
  exception when sqlstate 'PT409' then
    null;
  end;
  assert jsonb_array_length(public.reveal_unsaved_solution(reveal_ticket, 'archive-practice-reveal-test', null)) = 1,
    'A guest can read the solution after one attempt';
  begin
    perform public.check_unsaved_answer(reveal_ticket, 'archive-practice-reveal-test', null, 'B', 1);
    raise exception 'Unexpected second attempt after a reveal';
  exception when sqlstate 'PT409' then
    null;
  end;
  perform public.check_unsaved_answer(two_try_ticket, 'archive-practice-solve-test', null, 'A', 0);
  assert public.check_unsaved_answer(two_try_ticket, 'archive-practice-solve-test', null, 'B', 1)
    = '{"attempt_number":2,"correct":true}'::jsonb, 'A guest can get a correct answer on the second try';
  begin
    perform public.check_unsaved_answer(two_try_ticket, 'archive-practice-solve-test', null, 'C', 1);
    raise exception 'Unexpected third guest submission';
  exception when sqlstate 'PT409' then
    null;
  end;
end
$$;
reset role;

do $$
begin
  assert not exists (select 1 from public.attempts where problem_id like 'archive-practice-%-test'),
    'Guest activity leaves no attempt history';
  assert not exists (
    select 1 from public.problems where id like 'archive-practice-%-test' and (attempts > 0 or solves > 0)
  ), 'Guest activity leaves ratings and statistics alone';
end
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000401';
do $$
declare
  saved jsonb;
  initial jsonb;
begin
  assert public.get_archive_practice('archive-practice-reveal-test') is null, 'No saved attempt initially';
  begin
    perform public.get_solutions('archive-practice-reveal-test');
    raise exception 'Unexpected access before an answer';
  exception when insufficient_privilege then
    null;
  end;

  initial := public.submit_answer('archive-practice-reveal-test', 'A');
  assert initial @> '{"correct":false,"rated":true}'::jsonb, 'First answer uses the existing rating path';
  begin
    perform public.submit_answer('archive-practice-reveal-test', 'A');
    raise exception 'Unexpected second identical choice';
  exception when sqlstate 'PT409' then
    null;
  end;
  assert public.get_archive_practice('archive-practice-reveal-test')
    @> '{"attempt_number":1,"total":1,"correct":false,"solution_revealed":false}'::jsonb,
    'A duplicate response cannot consume a try';
  assert jsonb_array_length(public.get_solutions('archive-practice-reveal-test')) = 1,
    'The worked solution is available after the first choice';
  begin
    perform public.submit_answer('archive-practice-reveal-test', 'B');
    raise exception 'Unexpected correct answer after revealing the solution';
  exception when sqlstate 'PT409' then
    null;
  end;
  assert public.get_archive_practice('archive-practice-reveal-test')
    @> '{"attempt_number":1,"total":1,"correct":false,"solution_revealed":true}'::jsonb,
    'Reveal survives reload with only one answer recorded';

  perform public.submit_answer('archive-practice-limit-test', 'A');
  perform public.submit_answer('archive-practice-limit-test', 'C');
  begin
    perform public.submit_answer('archive-practice-limit-test', 'B');
    raise exception 'Unexpected third attempt';
  exception when sqlstate 'PT409' then
    null;
  end;
  assert public.get_archive_practice('archive-practice-limit-test')
    @> '{"attempt_number":2,"total":2,"correct":false}'::jsonb, 'Two misses close an archive question';

  perform public.submit_answer('archive-practice-solve-test', 'A');
  assert public.submit_answer('archive-practice-solve-test', 'B')
    @> '{"correct":true,"rated":false}'::jsonb, 'Only the first answer alters the legacy rating';
  saved := public.get_archive_practice('archive-practice-solve-test');
  assert saved @> '{"attempt_number":2,"total":2,"correct":true,"choice":"B"}'::jsonb,
    'Second-try success is distinguishable after reload';
  assert public.get_my_progress() -> 'status' ->> 'archive-practice-solve-test' = 'solved',
    'The learner''s problem filters recognize a second-try solve';
end
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000402';
do $$
begin
  assert public.get_archive_practice('archive-practice-reveal-test') is null,
    'A different learner cannot read saved archive results';
  assert public.submit_answer('archive-practice-reveal-test', 'B') @> '{"correct":true}'::jsonb,
    'The reveal applies only to the learner who requested it';
  assert public.get_archive_practice('archive-practice-reveal-test')
    @> '{"attempt_number":1,"total":1,"correct":true}'::jsonb, 'First-try success is recorded';
end
$$;

rollback;
