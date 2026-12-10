-- Original practice content has its own version history. Archive problem IDs and grading
-- stay in their existing tables.
create table public.original_problem_versions (
  problem_id text not null check (problem_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  version integer not null check (version > 0),
  family_id text not null check (family_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (length(btrim(title)) between 1 and 100),
  primary_topic text not null check (primary_topic ~ '^[a-z_]+\.[a-z_]+$'),
  contests text[] not null check (contests in (array['10'], array['12'], array['10', '12'])),
  difficulty integer not null check (difficulty between 1 and 5),
  statement jsonb not null check (jsonb_typeof(statement) = 'array' and jsonb_array_length(statement) > 0),
  choices jsonb not null check (jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) = 5),
  status text not null default 'draft',
  reviewed_by text,
  published_at timestamptz,
  primary key (problem_id, version),
  check (
    (status = 'draft' and reviewed_by is null and published_at is null)
    or (status in ('published', 'retired') and coalesce(length(btrim(reviewed_by)), 0) > 0 and published_at is not null)
  )
);

create unique index original_problems_current_version
  on public.original_problem_versions (problem_id) where status = 'published';
create index original_problems_bank_order
  on public.original_problem_versions (title, problem_id) where status = 'published';

alter table public.original_problem_versions enable row level security;
revoke all on public.original_problem_versions from public, anon, authenticated, service_role;
grant select (problem_id, version, title, primary_topic, contests, difficulty, statement, choices)
  on public.original_problem_versions to anon, authenticated;
create policy "published original problems are public" on public.original_problem_versions
  for select to anon, authenticated using (status = 'published');

-- The draft holds editorial provenance here alongside the answer and worked solution.
create table private.original_problem_reviews (
  problem_id text not null,
  version integer not null,
  origin text not null default 'original' check (origin = 'original'),
  authorship text not null check (length(btrim(authorship)) > 0),
  ai_assisted boolean not null,
  development_only boolean not null default false,
  rights_evidence text check (length(btrim(rights_evidence)) > 0),
  correct_choice_id text not null,
  solution jsonb not null check (jsonb_typeof(solution) = 'array' and jsonb_array_length(solution) > 0),
  primary key (problem_id, version),
  foreign key (problem_id, version) references public.original_problem_versions (problem_id, version)
);
alter table private.original_problem_reviews enable row level security;
revoke all on private.original_problem_reviews from public, anon, authenticated, service_role;

-- Called by the database operator after editorial review. Publish and retire in one transaction.
create function private.publish_original_problem(
  p_problem_id text, p_version integer, p_reviewed_by text, p_rights_evidence text,
  p_allow_development_fixture boolean default false
)
returns void language plpgsql set search_path = '' as $$
begin
  if coalesce(length(btrim(p_reviewed_by)), 0) = 0 then
    raise exception 'A reviewer is required';
  end if;
  if coalesce(length(btrim(p_rights_evidence)), 0) = 0 then
    raise exception 'Record the authorization for publishing this original problem';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_problem_id, 0));
  if not exists (
    select 1
    from public.original_problem_versions v
    join private.original_problem_reviews r using (problem_id, version)
    where v.problem_id = p_problem_id and v.version = p_version and v.status = 'draft'
      and v.choices @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', r.correct_choice_id))
  ) then
    raise exception 'No answer-backed draft for this version';
  end if;
  if p_allow_development_fixture is distinct from true and exists (
    select 1 from private.original_problem_reviews
    where problem_id = p_problem_id and version = p_version and development_only
  ) then
    raise exception 'This draft is reserved for development fixtures';
  end if;
  if exists (
    select 1 from public.original_problem_versions
    where problem_id = p_problem_id and version >= p_version and status in ('published', 'retired')
  ) then
    raise exception 'A newer version has already been published';
  end if;
  if exists (
    select 1 from public.original_problem_versions earlier
    join public.original_problem_versions draft using (problem_id)
    where draft.problem_id = p_problem_id and draft.version = p_version
      and earlier.status in ('published', 'retired') and earlier.family_id <> draft.family_id
  ) then
    raise exception 'A new version must keep the published problem family';
  end if;

  update private.original_problem_reviews set rights_evidence = btrim(p_rights_evidence)
    where problem_id = p_problem_id and version = p_version;
  update public.original_problem_versions set status = 'retired'
    where problem_id = p_problem_id and status = 'published';
  update public.original_problem_versions
    set status = 'published', reviewed_by = btrim(p_reviewed_by), published_at = now()
    where problem_id = p_problem_id and version = p_version;
end;
$$;
revoke all on function private.publish_original_problem(text, integer, text, text, boolean)
  from public, anon, authenticated, service_role;
