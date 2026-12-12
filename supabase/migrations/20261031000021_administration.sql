-- Roles are assigned by the database operator. A profile or JWT metadata
-- edit cannot change membership. Deleting a user also removes their role.
create table private.app_admins (
  user_id uuid primary key references auth.users on delete cascade,
  granted_at timestamptz not null default now()
);
create table private.admin_events (
  id bigint generated always as identity primary key,
  actor uuid not null,
  action text not null check (action in ('grant_admin','change_daily','remove_account')),
  target uuid,
  day date,
  old_problem text,
  new_problem text,
  occurred_at timestamptz not null default now()
);
-- Supabase Storage requires file removal through its API before Auth deletion.
-- Only the confirming admin may clean up this particular avatar folder.
create table private.pending_removals (
  actor uuid references private.app_admins on delete cascade,
  target uuid references auth.users on delete cascade,
  username text not null,
  expires_at timestamptz not null,
  primary key (actor,target),
  check (actor <> target)
);
alter table private.app_admins enable row level security;
alter table private.admin_events enable row level security;
alter table private.pending_removals enable row level security;
revoke all on private.app_admins, private.admin_events, private.pending_removals
  from public, anon, authenticated, service_role;

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.app_admins a join auth.users u on u.id = a.user_id
    where a.user_id = (select auth.uid()) and u.email_confirmed_at is not null
      and nullif(btrim(u.email),'') is not null and u.is_anonymous is not true
  )
$$;

create function private.admin_accounts(p_search text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  query_text text := lower(btrim(coalesce(p_search,'')));
begin
  if not private.is_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(item order by joined desc, user_id) from (
      select p.created_at joined, p.id user_id, jsonb_build_object(
        'id', p.id, 'username', p.username, 'joined', p.created_at,
        'protected', exists (select from private.app_admins a where a.user_id = p.id)
      ) item
      from public.profiles p join auth.users u on p.id = u.id
      where starts_with(lower(p.username::text), query_text) or lower(u.email) = query_text
      order by p.created_at desc, p.id limit 25
    ) matches
  ),'[]'::jsonb);
end
$$;

create function private.admin_change_daily(p_day date, p_current text, p_problem text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous text;
begin
  if not private.is_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  if p_day is distinct from private.app_today() then
    raise exception 'The day has changed. Reload the daily problem.' using errcode = 'PT409';
  end if;
  if not exists (select from private.answers a where a.problem_id = p_problem) then
    raise exception 'Choose a problem with an answer key.' using errcode = '22023';
  end if;
  -- A concurrent automatic pick or admin change cannot silently overwrite
  -- another selection. An identical retry is safe.
  insert into public.daily_problems(day,problem_id) values(p_day,p_problem) on conflict do nothing;
  if not found then
    select problem_id into previous from public.daily_problems where day = p_day for update;
    if previous = p_problem then return private.get_daily_problem(); end if;
    if previous is distinct from p_current then
      raise exception 'The daily problem has changed. Reload before replacing it.' using errcode = 'PT409';
    end if;
    update public.daily_problems set problem_id = p_problem where day = p_day;
  end if;
  insert into private.admin_events(actor,action,day,old_problem,new_problem)
    values(auth.uid(),'change_daily',p_day,previous,p_problem);
  return private.get_daily_problem();
end
$$;

create function private.can_clean_avatar(object_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.is_admin() and exists (
    select from private.pending_removals r join public.profiles p on p.id = r.target
    where r.actor = (select auth.uid()) and r.expires_at > now()
      and r.target::text = split_part(object_name,'/',1) and p.username::text = r.username
      and not exists (select from private.app_admins a where a.user_id = r.target)
  )
$$;

do $$
begin
  if to_regclass('storage.objects') is not null then
    create policy "admin list confirmed removal avatars" on storage.objects for select to authenticated
      using (bucket_id = 'avatars' and private.can_clean_avatar(name));
    create policy "admin clean confirmed removal avatars" on storage.objects for delete to authenticated
      using (bucket_id = 'avatars' and private.can_clean_avatar(name));
  end if;
end
$$;

create function private.admin_remove_account(p_target uuid, p_username text, p_prepare boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  target_name text;
begin
  if not private.is_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  -- A concurrent role grant needs a foreign-key lock on this same row.
  perform 1 from auth.users where id = p_target for update;
  if me = p_target or exists (select from private.app_admins where user_id = p_target) then
    raise exception 'Administrator accounts are protected.' using errcode = '42501';
  end if;
  select username::text into target_name from public.profiles where id = p_target for update;
  if not found then
    if exists (select from private.admin_events where actor = me and target = p_target and action = 'remove_account') then
      return;
    end if;
    raise exception 'Account not found.' using errcode = 'P0002';
  end if;
  if target_name is distinct from p_username then
    raise exception 'The username does not match. Search again.' using errcode = '22023';
  end if;
  if p_prepare then
    delete from private.pending_removals where expires_at <= now();
    insert into private.pending_removals(actor,target,username,expires_at)
      values (me,p_target,p_username,now()+interval '5 minutes')
      on conflict (actor,target) do update set username = excluded.username, expires_at = excluded.expires_at;
    return;
  end if;
  if not exists (select from private.pending_removals
       where actor = me and target = p_target and username = p_username and expires_at > now()) then
    raise exception 'Confirm the account removal again.' using errcode = '42501';
  end if;
  -- Release other players from active games before cascading Auth deletion.
  with cancelled as (
    update private.duels d set phase = 'cancelled', ended_at = now()
      where d.phase in ('waiting','playing') and exists (
        select from private.duel_players p where p.code = d.code and p.player = p_target and p.active
      ) returning d.code
  )
  update private.duel_players p set active = false from cancelled c where c.code = p.code and p.active;
  delete from public.leaderboard_global where user_id = p_target;
  delete from public.leaderboard_weekly where user_id = p_target;
  delete from auth.users where id = p_target;
  insert into private.admin_events(actor,action,target) values (me,'remove_account',p_target);
end
$$;

create function public.is_admin() returns boolean
language sql stable set search_path = '' as $$ select private.is_admin() $$;
create function public.admin_accounts(p_search text) returns jsonb
language sql stable set search_path = '' as $$ select private.admin_accounts(p_search) $$;
create function public.admin_change_daily(p_day date, p_current text, p_problem text) returns jsonb
language sql set search_path = '' as $$ select private.admin_change_daily(p_day,p_current,p_problem) $$;
create function public.admin_remove_account(p_target uuid, p_username text, p_prepare boolean) returns void
language sql set search_path = '' as $$ select private.admin_remove_account(p_target,p_username,p_prepare) $$;

revoke all on function private.is_admin(), public.is_admin(), private.can_clean_avatar(text),
  private.admin_accounts(text), public.admin_accounts(text),
  private.admin_change_daily(date,text,text), public.admin_change_daily(date,text,text),
  private.admin_remove_account(uuid,text,boolean), public.admin_remove_account(uuid,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function private.is_admin(), public.is_admin(), private.can_clean_avatar(text),
  private.admin_accounts(text), public.admin_accounts(text),
  private.admin_change_daily(date,text,text), public.admin_change_daily(date,text,text),
  private.admin_remove_account(uuid,text,boolean), public.admin_remove_account(uuid,text,boolean)
  to authenticated;
