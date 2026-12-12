-- Run only when installing administration on the hosted database. Resolve
-- the supplied contact once, then authorize solely by the verified Auth ID.
with matches as (
  select u.id, u.email_confirmed_at
  from auth.users u join public.profiles p on p.id = u.id
  where u.is_anonymous is not true
    and sha256(convert_to('643b9cd3e99a95c680115f68b3b16df7' || lower(btrim(u.email)), 'UTF8'))
        = decode('1da7f8d2f58af5070eef6c57c1d8bd8fc85423079b0ad2fe4312fd4985d38a83','hex')
), granted as (
  insert into private.app_admins (user_id)
    select id from matches where email_confirmed_at is not null and (select count(*) from matches) = 1
    returning user_id
)
insert into private.admin_events(actor,action,target)
  select user_id, 'grant_admin', user_id from granted;

select exists (select from private.app_admins) as owner_granted \gset
\if :owner_granted
\echo '::notice title=Administrator setup::Verified administrator assigned.'
\else
\echo '::warning title=Administrator setup::The owner lookup did not match exactly one verified account. No role was granted.'
\endif
