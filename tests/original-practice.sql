\set ON_ERROR_STOP on
-- Run as the database operator against a disposable, migrated development database.
begin;
set local plpgsql.check_asserts = on;

insert into auth.users (id, email, email_confirmed_at, is_anonymous) values
  ('00000000-0000-4000-8000-000000000101', 'learner-101@example.test', now(), false),
  ('00000000-0000-4000-8000-000000000102', 'learner-102@example.test', now(), false),
  ('00000000-0000-4000-8000-000000000103', 'learner-103@example.test', now(), false),
  ('00000000-0000-4000-8000-000000000104', 'learner-104@example.test', now(), false);

insert into public.original_problem_versions
  (problem_id, version, family_id, title, primary_topic, contests, difficulty, statement, choices)
select 'original-practice-test', n, 'original-practice-test', 'Test question', 'algebra.systems',
  array['10'], 1, '[{"t":"text","v":"Solve this test question."}]',
  '[{"id":"first","latex":"1"},{"id":"second","latex":"2"},{"id":"third","latex":"3"},{"id":"fourth","latex":"4"},{"id":"fifth","latex":"5"}]'
from generate_series(1, 2) as n;
insert into private.original_problem_reviews
  (problem_id, version, authorship, ai_assisted, correct_choice_id, solution, hints)
select 'original-practice-test', n, 'Test fixture', false, 'second', '[{"t":"text","v":"The worked solution."}]',
  '[[{"t":"text","v":"First hint."}],[{"t":"text","v":"Second hint."}]]'
from generate_series(1, 2) as n;
select private.publish_original_problem('original-practice-test', 1, 'Fixture reviewer', 'Test fixture');

set local role anon;
do $$
begin
  perform public.get_original_attempt('original-practice-test', 1);
  raise exception 'Unexpected anonymous access';
exception when insufficient_privilege then
  null;
end
$$;
reset role;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000101';
do $$
declare
  actual jsonb;
  choice_request constant uuid := '00000000-0000-4000-8000-000000000201';
  retry_request constant uuid := '00000000-0000-4000-8000-000000000202';
begin
  assert public.get_original_attempt('original-practice-test', 1) is null, 'A fresh practice page has no attempt';
  begin
    perform public.get_original_hints('original-practice-test', 1, 1);
    raise exception 'Unexpected hint before an answer';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.reveal_original_solution('original-practice-test', 1);
    raise exception 'Unexpected solution before an answer';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.submit_original_answer('original-practice-test', 2, 'first', choice_request, 0);
    raise exception 'Unexpected grading of a draft version';
  exception when no_data_found then
    null;
  end;
  begin
    perform public.submit_original_answer('original-practice-test', 1, 'made-up-choice', choice_request, 0);
    raise exception 'Unexpected grading of an unknown choice';
  exception when invalid_parameter_value then
    null;
  end;

  actual := public.submit_original_answer('original-practice-test', 1, 'first', choice_request, 0);
  assert actual = '{"attempt_number":1,"choice_id":"first","correct":false,"assisted":false,"solution_revealed":false,"hint_count":2,"hints_revealed":0}'::jsonb,
    'The server grades and saves the first choice without returning the key';
  assert actual = public.get_original_attempt('original-practice-test', 1), 'A fresh request restores the saved answer';
  assert actual = public.submit_original_answer('original-practice-test', 1, 'first', choice_request, 0),
    'A repeated request has the same saved result';
  assert actual = public.submit_original_answer('original-practice-test', 1, 'second', retry_request, 0),
    'A stale tab cannot turn its first answer into a retry';
  begin
    perform public.submit_original_answer('original-practice-test', 1, 'second', choice_request, 0);
    raise exception 'Unexpected reuse of a submission ID';
  exception when invalid_parameter_value then
    null;
  end;

  actual := public.reveal_original_solution('original-practice-test', 1);
  assert actual = '{"correct_choice_id":"second","statement":[{"t":"text","v":"The worked solution."}]}'::jsonb,
    'Explicit reveal returns the solution after a miss';
  assert (public.get_original_attempt('original-practice-test', 1) ->> 'solution_revealed')::boolean,
    'A fresh request remembers that the solution was revealed';
  actual := public.submit_original_answer('original-practice-test', 1, 'second', retry_request, 1);
  assert actual @> '{"attempt_number":1,"correct":false,"solution_revealed":true}'::jsonb,
    'Even a correct submission after reveal cannot add an attempt';
  assert actual = public.get_original_attempt('original-practice-test', 1), 'The first answer remains final';

  begin
    perform choice_id from private.original_problem_attempts;
    raise exception 'Unexpected access to the private attempt table';
  exception when insufficient_privilege then
    null;
  end;
end
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000102';
do $$
begin
  assert public.get_original_attempt('original-practice-test', 1) is null, 'Another learner cannot restore this attempt';
  begin
    perform public.reveal_original_solution('original-practice-test', 1);
    raise exception 'Unexpected use of another learner''s reveal';
  exception when insufficient_privilege then
    null;
  end;
  perform public.submit_original_answer(
    'original-practice-test', 1, 'first', '00000000-0000-4000-8000-000000000201', 0
  );
  begin
    perform public.get_original_hints('original-practice-test', 1, 2);
    raise exception 'Unexpected access to a later hint';
  exception when invalid_parameter_value then
    null;
  end;
  assert public.get_original_hints('original-practice-test', 1, 1) =
    '[[{"t":"text","v":"First hint."}]]'::jsonb, 'Hints are disclosed one at a time';
  assert jsonb_array_length(public.get_original_hints('original-practice-test', 1, 1)) = 1,
    'Repeating the request cannot disclose another hint';
  assert jsonb_array_length(public.get_original_hints('original-practice-test', 1, 2)) = 2,
    'The second hint can be requested explicitly';
  assert public.submit_original_answer(
    'original-practice-test', 1, 'second', '00000000-0000-4000-8000-000000000202', 1
  ) @> '{"attempt_number":2,"correct":true,"assisted":true}'::jsonb,
    'Correct on the second try stays distinguishable when a hint was used';
  assert (public.get_original_attempt('original-practice-test', 1) ->> 'hints_revealed')::int = 2,
    'Hint usage persists';
end
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000103';
do $$
declare
  start_id constant uuid := '00000000-0000-4000-8000-000000000301';
  first_id constant uuid := '00000000-0000-4000-8000-000000000201';
  second_id constant uuid := '00000000-0000-4000-8000-000000000202';
  third_id constant uuid := '00000000-0000-4000-8000-000000000203';
  saved jsonb;
begin
  assert public.start_original_session(start_id, '12', null) is null, 'Contest scope is enforced';
  assert public.start_original_session(start_id, '10', 'geometry.triangles') is null, 'Topic scope is enforced';
  saved := public.start_original_session(start_id, '10', 'algebra.systems');
  assert saved -> 'items' = '[{"problem_id":"original-practice-test","version":1}]'::jsonb,
    'A session serves only published questions in the requested topic and contest';
  assert saved = public.get_original_session(), 'A fresh request resumes this session';
  assert saved = public.start_original_session(start_id, '10', 'algebra.systems'), 'Starting is idempotent';
  begin
    perform public.advance_original_session(start_id, 0, 'next');
    raise exception 'Unexpected advancement of an unfinished question';
  exception when invalid_parameter_value then
    null;
  end;
  perform public.submit_original_answer('original-practice-test', 1, 'first', first_id, 0);
  saved := public.submit_original_answer('original-practice-test', 1, 'third', second_id, 1);
  assert saved @> '{"attempt_number":2,"correct":false}'::jsonb, 'The second incorrect choice is recorded';
  assert saved = public.submit_original_answer('original-practice-test', 1, 'second', third_id, 2),
    'A third try cannot change the result before reveal';
  saved := public.advance_original_session(start_id, 0, 'next');
  assert saved @> '{"finished":true,"outcomes":["missed"]}'::jsonb, 'The completed session records the miss';
  assert saved = public.advance_original_session(start_id, 0, 'next'), 'Moving twice preserves the summary';
  assert saved = public.get_original_session(), 'The completed summary can be restored';
end
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000104';
do $$
declare
  other_session constant uuid := '00000000-0000-4000-8000-000000000301';
  skip_session constant uuid := '00000000-0000-4000-8000-000000000302';
  solve_session constant uuid := '00000000-0000-4000-8000-000000000303';
  answer_request constant uuid := '00000000-0000-4000-8000-000000000201';
begin
  assert public.get_original_session() is null, 'Sessions are private to their owner';
  begin
    perform public.advance_original_session(other_session, 0, 'skip');
    raise exception 'Unexpected advance of another learner''s session';
  exception when no_data_found then
    null;
  end;
  perform public.start_original_session(skip_session, null, null);
  assert public.advance_original_session(skip_session, 0, 'skip') @> '{"finished":true,"outcomes":["skipped"]}'::jsonb,
    'Skipping records a distinct outcome';
  assert public.get_original_attempt('original-practice-test', 1) is null, 'Skipping consumes no tries';
  perform public.start_original_session(solve_session, null, null);
  assert public.submit_original_answer('original-practice-test', 1, 'second', answer_request, 0)
    @> '{"attempt_number":1,"correct":true}'::jsonb, 'Correctness on the first try is recorded';
  assert public.advance_original_session(solve_session, 0, 'finish') @> '{"finished":true,"outcomes":["first"]}'::jsonb,
    'Ending a session records a solved current question';
end
$$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000102';

reset role;
select private.publish_original_problem('original-practice-test', 2, 'Fixture reviewer', 'Test fixture');

set local role authenticated;
do $$
begin
  assert public.get_original_attempt('original-practice-test', 1) is not null, 'Historical results keep their version';
  assert public.get_original_attempt('original-practice-test', 2) is null, 'A new version starts fresh';
  begin
    perform public.reveal_original_solution('original-practice-test', 1);
    raise exception 'Unexpected solution to retired content';
  exception when no_data_found then
    null;
  end;
end
$$;

reset role;
delete from auth.users where id = '00000000-0000-4000-8000-000000000101';
do $$
begin
  assert not exists (
    select 1 from private.original_problem_attempts where user_id = '00000000-0000-4000-8000-000000000101'
  ), 'Account deletion removes original attempts';
  assert not exists (
    select 1 from private.original_problem_reveals where user_id = '00000000-0000-4000-8000-000000000101'
  ), 'Account deletion removes original reveals';
end
$$;
rollback;
