-- New accounts must have an email address. Existing guest accounts can attach and verify
-- an email through Supabase Auth without losing their history.
create function private.require_account_email()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.is_anonymous is true or nullif(btrim(new.email), '') is null then
    raise exception 'An email address is required to create an account' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.require_account_email() from public, anon, authenticated, service_role;

create trigger require_account_email
  before insert on auth.users
  for each row execute function private.require_account_email();

-- Read Auth's persisted email and confirmation status. JWT email claims alone do not
-- reflect a conversion or email change that has not finished.
create function private.require_verified_email_for_progress()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1
    from auth.users u
    where u.id = (select auth.uid())
      and u.is_anonymous is not true
      and nullif(btrim(u.email), '') is not null
      and u.email_confirmed_at is not null
  ) then
    raise exception 'Verify your email to save progress.' using errcode = 'PT403';
  end if;
  return new;
end;
$$;
revoke all on function private.require_verified_email_for_progress() from public, anon, authenticated, service_role;

-- Shared guards also cover existing clients and direct RPC calls. Archive rating and
-- activity writes roll back with the attempt if the guard rejects a submission.
do $$
declare
  progress_table regclass;
begin
  foreach progress_table in array array[
    'public.attempts'::regclass,
    'public.bookmarks'::regclass,
    'public.challenges'::regclass,
    'public.challenge_entries'::regclass,
    'public.follows'::regclass,
    'private.archive_solution_reveals'::regclass,
    'private.original_problem_attempts'::regclass,
    'private.original_problem_hint_progress'::regclass,
    'private.original_problem_reveals'::regclass,
    'private.original_practice_sessions'::regclass
  ]
  loop
    execute format(
      'create trigger email_required_for_progress before insert or update on %s
       for each row execute function private.require_verified_email_for_progress()',
      progress_table
    );
  end loop;
end;
$$;
