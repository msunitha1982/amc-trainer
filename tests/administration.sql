\set ON_ERROR_STOP on
-- Run against a disposable, migrated database with the operator role.
begin;
set local plpgsql.check_asserts = on;
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
  ('00000000-0000-4000-8000-000000000701','operator@example.test',now(),false),
  ('00000000-0000-4000-8000-000000000702','learner@example.test',now(),false),
  ('00000000-0000-4000-8000-000000000703','unconfirmed@example.test',null,false);
insert into private.app_admins(user_id) values
  ('00000000-0000-4000-8000-000000000701'), ('00000000-0000-4000-8000-000000000703');
update public.profiles set username = 'TestLearner' where id = '00000000-0000-4000-8000-000000000702';
insert into public.problems(id,year,contests,max_number,seed_rating,rating) values
  ('admin-test-one',2024,array['10'],2,1050,1050), ('admin-test-two',2024,array['12'],4,1100,1100),
  ('admin-test-no-key',2024,array['12'],4,1100,1100);
insert into private.answers values ('admin-test-one','A'), ('admin-test-two','C');
insert into public.daily_problems(day,problem_id) values(private.app_today(),'admin-test-one')
  on conflict (day) do update set problem_id = excluded.problem_id;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000702';
insert into public.bookmarks(user_id,problem_id) values(auth.uid(),'admin-test-one');

do $$
begin
  assert not has_table_privilege('authenticated','private.app_admins','insert');
  assert not has_table_privilege('authenticated','private.admin_events','select');
  assert not has_function_privilege('anon','public.admin_accounts(text)','execute');
  assert not has_function_privilege('anon','public.admin_change_daily(date,text,text)','execute');
  assert not has_function_privilege('anon','public.admin_remove_account(uuid,text,boolean)','execute');
end $$;

set local role authenticated;
do $$
declare
  owner_id constant uuid := '00000000-0000-4000-8000-000000000701';
  learner constant uuid := '00000000-0000-4000-8000-000000000702';
  pending constant uuid := '00000000-0000-4000-8000-000000000703';
  caller uuid;
  today date := (public.get_daily_problem()->>'day')::date;
  matches jsonb;
begin
  foreach caller in array array[learner,pending] loop
    perform set_config('request.jwt.claim.sub',caller::text,true);
    assert not public.is_admin(), 'Both a role and verified account are required';
    begin
      perform public.admin_accounts('');
      raise exception 'Unexpected access to accounts';
    exception when insufficient_privilege then null; end;
    begin
      perform public.admin_change_daily(today,'admin-test-one','admin-test-two');
      raise exception 'Unexpected change by non-admin';
    exception when insufficient_privilege then null; end;
    begin
      perform public.admin_remove_account(learner,'TestLearner',true);
      raise exception 'Unexpected removal by non-admin';
    exception when insufficient_privilege then null; end;
  end loop;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  assert public.is_admin();
  matches := public.admin_accounts('testlearn');
  assert matches = public.admin_accounts('LEARNER@example.test'), 'Exact email and username prefix search';
  assert jsonb_array_length(matches) = 1 and matches->0->>'username' = 'TestLearner';
  assert not (matches->0 ? 'email'), 'Account lists omit addresses';
  assert public.admin_accounts('operator@') = '[]'::jsonb;
  assert public.admin_accounts('operator@example.test')->0->>'protected' = 'true';
  begin
    perform public.admin_change_daily(today,'admin-test-one','admin-test-no-key');
    raise exception 'Problem without a key selected';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.admin_change_daily(today - 1,'admin-test-one','admin-test-two');
    raise exception 'Changed a past problem';
  exception when sqlstate 'PT409' then null; end;
  perform public.admin_change_daily(today,'admin-test-one','admin-test-two');
  perform public.admin_change_daily(today,'admin-test-one','admin-test-two');
  assert public.get_daily_problem()->>'problem_id' = 'admin-test-two';
  begin
    perform public.admin_change_daily(today,'admin-test-one','admin-test-one');
    raise exception 'Stale selection overwrote a newer change';
  exception when sqlstate 'PT409' then null; end;
  foreach caller in array array[owner_id,pending] loop
    begin
      perform public.admin_remove_account(caller,'ignored',true);
      raise exception 'Protected account selected';
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    perform public.admin_remove_account(learner,'TestLearner',false);
    raise exception 'Removed without confirmation';
  exception when insufficient_privilege then null; end;
  begin
    perform public.admin_remove_account(learner,'DifferentName',true);
    raise exception 'Mismatched username accepted';
  exception when invalid_parameter_value then null; end;
  assert not private.can_clean_avatar(learner::text || '/photo.webp');
  perform public.admin_remove_account(learner,'TestLearner',true);
  assert private.can_clean_avatar(learner::text || '/photo.webp');
  assert not private.can_clean_avatar(owner_id::text || '/photo.webp');
  perform public.admin_remove_account(learner,'TestLearner',false);
  perform public.admin_remove_account(learner,'TestLearner',false);
  assert not private.can_clean_avatar(learner::text || '/photo.webp');
  assert public.admin_accounts('TestLearner') = '[]'::jsonb;
end $$;

reset role;
do $$
begin
  assert not exists(select from auth.users where email = 'learner@example.test');
  assert not exists(select from public.bookmarks where user_id = '00000000-0000-4000-8000-000000000702');
  assert (select count(*) from private.admin_events where action = 'change_daily' and new_problem = 'admin-test-two') = 1;
  assert (select count(*) from private.admin_events where action = 'remove_account' and target = '00000000-0000-4000-8000-000000000702') = 1;
  delete from private.app_admins where user_id = (select auth.uid());
  assert not public.is_admin(), 'Revocation takes effect without issuing a fresh token';
end $$;
rollback;
