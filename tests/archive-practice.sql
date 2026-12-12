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
