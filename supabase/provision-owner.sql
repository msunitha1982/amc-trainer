-- Resolve the initial owner once, then authorize solely by verified Auth ID.
with matches as (
  select u.id, u.email_confirmed_at
  from auth.users u join public.profiles p on p.id = u.id
  where u.is_anonymous is not true
    and sha256(convert_to('b15ceecdda9193807c0887f580396b35' || lower(btrim(u.email)), 'UTF8'))
        = decode('5d65bf28614455cfe9471271533f89ca4f086e7a936f9b3a8c5a4a9e361ba045','hex')
  for update of u
), granted as (
  insert into private.app_admins (user_id)
    select id from matches where email_confirmed_at is not null and (select count(*) from matches) = 1
    returning user_id
), logged as (
  insert into private.admin_events(actor,action,target)
    select user_id, 'grant_admin', user_id from granted returning target
)
select exists (select from logged) as owner_granted,
       (select count(*) = 1 and count(email_confirmed_at) = 0 from matches) as needs_confirmation \gset
\if :owner_granted
\echo '::notice title=Administrator setup::Verified administrator assigned.'
\elif :needs_confirmation
\echo '::warning title=Administrator setup::The account requires email confirmation before assignment.'
\else
\echo '::warning title=Administrator setup::The owner lookup did not match exactly one verified account. No role was granted.'
\endif
