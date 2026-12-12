\set ON_ERROR_STOP on
-- Run as the database owner against a disposable, migrated development database.
begin;
set local plpgsql.check_asserts = on;

do $$
begin
  begin
    insert into auth.users (id, is_anonymous)
    values ('00000000-0000-4000-8000-000000000510', true);
    raise exception 'A new anonymous account was accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into auth.users (id, is_anonymous)
    values ('00000000-0000-4000-8000-000000000511', false);
    raise exception 'A new account without an email was accepted';
  exception when insufficient_privilege then null;
  end;
end
$$;

insert into auth.users (id, email, email_confirmed_at, is_anonymous) values
  ('00000000-0000-4000-8000-000000000501', 'previous-guest@example.test', now(), false),
  ('00000000-0000-4000-8000-000000000502', 'pending@example.test', null, false);
-- Reconstruct a legacy account that was created before the email requirement.
update auth.users set email = null, email_confirmed_at = null, is_anonymous = true
where id = '00000000-0000-4000-8000-000000000501';

insert into public.problems (id, year, contests, max_number, seed_rating, rating)
values ('email-required-archive-test', 2000, array['10'], 4, 950, 950);
insert into private.answers (problem_id, answer)
values ('email-required-archive-test', 'B');

insert into public.original_problem_versions
  (problem_id, version, family_id, title, primary_topic, contests, difficulty, statement, choices)
values ('email-required-original-test', 1, 'email-required-original-test', 'Test question',
  'algebra.systems', array['10'], 1, '[{"t":"text","v":"Test question."}]',
  '[{"id":"first","latex":"1"},{"id":"second","latex":"2"},{"id":"third","latex":"3"},{"id":"fourth","latex":"4"},{"id":"fifth","latex":"5"}]');
insert into private.original_problem_reviews
  (problem_id, version, authorship, ai_assisted, correct_choice_id, solution)
values ('email-required-original-test', 1, 'Test fixture', false, 'second', '[{"t":"text","v":"Test solution."}]');
select private.publish_original_problem('email-required-original-test', 1, 'Fixture reviewer', 'Test fixture');

set local role authenticated;
do $$
declare
  learner text;
begin
  foreach learner in array array[
    '00000000-0000-4000-8000-000000000501',
    '00000000-0000-4000-8000-000000000502'
  ]
  loop
    perform set_config('request.jwt.claim.sub', learner, true);
    begin
      perform public.submit_answer('email-required-archive-test', 'B');
      raise exception 'An unverified account saved an archive attempt';
    exception when sqlstate 'PT403' then null;
    end;
    begin
      perform public.submit_original_answer('email-required-original-test', 1, 'second',
        '00000000-0000-4000-8000-000000000601', 0);
      raise exception 'An unverified account saved an original attempt';
    exception when sqlstate 'PT403' then null;
    end;
    begin
      perform public.start_original_session('00000000-0000-4000-8000-000000000602', '10', 'algebra.systems');
      raise exception 'An unverified account saved a session';
    exception when sqlstate 'PT403' then null;
    end;
    begin
      perform public.toggle_bookmark('email-required-archive-test');
      raise exception 'An unverified account saved a bookmark';
    exception when sqlstate 'PT403' then null;
    end;
  end loop;
end
$$;

reset role;
do $$
begin
  assert (select attempts = 0 and rating = 950 from public.problems where id = 'email-required-archive-test'),
    'The blocked attempt did not update ratings';
  assert not exists (select 1 from public.attempts where problem_id = 'email-required-archive-test');
end
$$;

update auth.users set email = 'converted@example.test', email_confirmed_at = now(), is_anonymous = false
where id = '00000000-0000-4000-8000-000000000501';

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000501';
do $$
begin
  assert (public.submit_answer('email-required-archive-test', 'B') ->> 'correct')::boolean;
  assert public.toggle_bookmark('email-required-archive-test');
  assert public.start_original_session('00000000-0000-4000-8000-000000000602', '10', 'algebra.systems') is not null;
  assert (public.submit_original_answer('email-required-original-test', 1, 'second',
    '00000000-0000-4000-8000-000000000601', 0) ->> 'correct')::boolean;
end
$$;

reset role;
update auth.users set email_confirmed_at = null
where id = '00000000-0000-4000-8000-000000000501';
set local role authenticated;
do $$
begin
  begin
    perform public.reveal_original_solution('email-required-original-test', 1);
    raise exception 'An unverified account saved a solution reveal';
  exception when sqlstate 'PT403' then null;
  end;
  begin
    perform public.advance_original_session('00000000-0000-4000-8000-000000000602', 0, 'finish');
    raise exception 'An unverified account updated a saved session';
  exception when sqlstate 'PT403' then null;
  end;
  assert (public.get_original_session() ->> 'finished')::boolean is false;
end
$$;

rollback;
