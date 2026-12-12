\set ON_ERROR_STOP on
-- Run from the repository root in one transaction, against the existing AMC Trainer database.
select pg_advisory_xact_lock(hashtextextended('amc-trainer-learning-release', 0));

do $$
begin
  if to_regprocedure('public.get_solutions(text)') is null
      or to_regclass('private.solutions') is null
      or to_regprocedure('public.submit_answer(text,text,text)') is null then
    raise exception 'The hosted database is missing the existing AMC Trainer schema';
  end if;
end
$$;

select to_regclass('public.original_problem_versions') is null as apply_original_problems \gset
\if :apply_original_problems
\ir migrations/20261031000012_original_problems.sql
\endif

select to_regclass('private.original_problem_attempts') is null as apply_original_practice \gset
\if :apply_original_practice
\ir migrations/20261031000013_original_practice.sql
\endif

select to_regclass('private.original_problem_hint_progress') is null as apply_hints \gset
\if :apply_hints
\ir migrations/20261031000014_original_practice_limits_and_hints.sql
\endif

select to_regclass('private.original_practice_sessions') is null as apply_sessions \gset
\if :apply_sessions
\ir migrations/20261031000015_original_practice_sessions.sql
\endif

select to_regclass('private.archive_solution_reveals') is null as apply_archive_limits \gset
\if :apply_archive_limits
\ir migrations/20261031000016_archive_practice_limits.sql
\endif

select to_regprocedure('private.require_verified_email_for_progress()') is null as apply_email_requirement \gset
\if :apply_email_requirement
\ir migrations/20261031000017_email_required_for_progress.sql
\endif

select to_regclass('private.unsaved_practice_tickets') is null as apply_unsaved_practice \gset
\if :apply_unsaved_practice
\ir migrations/20261031000018_unsaved_practice.sql
\endif

\ir migrations/20261031000019_require_practice_completion.sql

select to_regclass('private.duels') is null as apply_live_challenges \gset
\if :apply_live_challenges
\ir migrations/20261031000020_live_challenges.sql
\endif

select to_regclass('private.app_admins') is null as apply_administration \gset
\if :apply_administration
\ir migrations/20261031000021_administration.sql
\endif

-- The original installation may have completed without a verified owner.
-- A prior grant permanently closes bootstrap, even after role revocation.
select not exists (select from private.app_admins) and not exists (select from private.admin_events where action = 'grant_admin') as provision_owner \gset
\if :provision_owner
\ir provision-owner.sql
\endif

do $$
begin
  if to_regprocedure('public.get_original_hints(text,integer,integer)') is null
      or to_regprocedure('public.submit_original_answer(text,integer,text,uuid,integer)') is null
      or to_regprocedure('public.start_original_session(uuid,text,text)') is null
      or to_regprocedure('public.advance_original_session(uuid,integer,text)') is null
      or to_regprocedure('public.get_archive_practice(text)') is null
      or to_regprocedure('public.check_unsaved_answer(uuid,text,integer,text,integer)') is null
      or to_regprocedure('public.reveal_unsaved_solution(uuid,text,integer)') is null
      or to_regprocedure('public.live_challenge(text,text,jsonb)') is null
      or to_regprocedure('public.is_admin()') is null
      or to_regprocedure('public.admin_accounts(text)') is null
      or to_regprocedure('public.admin_change_daily(date,text,text)') is null
      or to_regprocedure('public.admin_remove_account(uuid,text,boolean)') is null
      or (
        select count(*) from pg_trigger
        where tgfoid = to_regprocedure('private.require_verified_email_for_progress()')
          and tgname = 'email_required_for_progress' and tgenabled = 'O'
      ) <> 10
      or not exists (
        select 1 from pg_trigger
        where tgrelid = 'auth.users'::regclass and tgname = 'require_account_email' and tgenabled = 'O'
      )
      or not exists (
        select 1 from pg_trigger
        where tgrelid = 'public.attempts'::regclass and tgname = 'archive_attempt_limit' and tgenabled = 'O'
      ) then
    raise exception 'The learning release schema is incomplete';
  end if;
end
$$;
notify pgrst, 'reload schema';
