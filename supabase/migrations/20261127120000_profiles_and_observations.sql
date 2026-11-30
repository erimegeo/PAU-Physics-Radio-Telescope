-- Team profiles and shared observation records.
--
-- Access rules:
--   * Every signed-in team member reads all profiles and observations.
--   * Everyone adds observations only in their own name.
--   * Only the owner or an admin changes or deletes an observation; the editable fields are the
--     target name and the notes, the measurement fields never change.
--   * A request that is not signed in sees nothing.
--   * Only the member who uploaded an observation's file adds its row; whoever first uploads the
--     file for an id owns that id (file rules are in the next migration).

create schema if not exists private;
comment on schema private is 'Helper functions that are not exposed through the API.';

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 120),
  role text not null default 'member' check (role in ('member', 'admin')),
  created_at timestamptz not null default now()
);

comment on table public.profiles is 'Team members. Accounts are created by a script; the role changes only through service_role.';

alter table public.profiles enable row level security;

-- Is the calling user an admin? Used in policies. Only reports the caller's own role.
create function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

revoke all on function private.is_admin() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_admin() to authenticated;

-- A profile row for every new account. The role always starts as 'member'; the role is never read
-- from metadata that users can change themselves.
create function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    coalesce(
      nullif(btrim(left(new.raw_user_meta_data ->> 'full_name', 120)), ''),
      nullif(left(split_part(coalesce(new.email, ''), '@', 1), 120), ''),
      'Unnamed'
    )
  );
  return new;
end;
$$;

revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Observations
-- ---------------------------------------------------------------------------

create table public.observations (
  -- The id is generated on the device that recorded the observation; if the same observation is
  -- sent twice, the second insert conflicts.
  id uuid primary key,
  created_by uuid not null default auth.uid() references public.profiles (id) on delete restrict,
  -- When it was uploaded to the server. The client cannot write this column.
  created_at timestamptz not null default now(),

  -- Values such as 'infinity' would stick to the top of the list; the date range keeps them out.
  started_at timestamptz not null check (started_at >= '2000-01-01' and started_at < '2200-01-01'),
  ended_at timestamptz not null check (ended_at < '2200-01-01'),
  target_name text not null default '' check (char_length(target_name) <= 120),
  notes text not null default '' check (char_length(notes) <= 4000),

  -- Observing site.
  site_latitude_deg double precision not null check (site_latitude_deg between -90 and 90),
  site_longitude_deg double precision not null check (site_longitude_deg between -180 and 180),
  site_height_m double precision not null check (site_height_m between -500 and 9000),

  -- Pointing. In fixed mode the sky coordinate is computed from azimuth, elevation, site and time.
  mount_mode text not null check (mount_mode in ('fixed', 'tracking')),
  azimuth_deg double precision not null check (azimuth_deg >= 0 and azimuth_deg < 360),
  elevation_deg double precision not null check (elevation_deg between 0 and 90),
  target_frame text check (target_frame in ('equatorial', 'galactic')),
  target_lon_deg double precision check (target_lon_deg >= 0 and target_lon_deg < 360),
  target_lat_deg double precision check (target_lat_deg between -90 and 90),

  -- Spectrum format. The upper bounds also exclude NaN and infinite values.
  center_frequency_hz double precision not null check (center_frequency_hz > 0 and center_frequency_hz < 1e12),
  sample_rate_hz double precision not null check (sample_rate_hz > 0 and sample_rate_hz <= 1e9),
  channel_count integer not null check (channel_count between 1 and 65536),
  spectrum_count integer not null check (spectrum_count >= 1),
  integration_s double precision not null check (integration_s > 0 and integration_s <= 86400),
  unit text not null check (unit in ('raw', 'kelvin')),

  source text not null check (source in ('synthetic', 'sdr', 'file')),
  -- For a synthetic source, the parameters needed to reproduce it.
  source_params jsonb check (source_params is null or octet_length(source_params::text) <= 8000),
  hardware jsonb not null default '{}'::jsonb
    check (jsonb_typeof(hardware) = 'object' and octet_length(hardware::text) <= 8000),
  device_name text not null default '' check (char_length(device_name) <= 80),
  app_version text not null default '' check (char_length(app_version) <= 40),
  -- True if the recording was not closed cleanly and was recovered later.
  interrupted boolean not null default false,

  -- Spectrum file: in the 'spectra' bucket, little-endian 32-bit float, spectra × channels.
  spectra_path text not null,
  spectra_sha256 text not null check (spectra_sha256 ~ '^[0-9a-f]{64}$'),
  spectra_bytes bigint not null,
  -- The mean spectrum reduced to at most 256 points, so the list can be drawn without downloading files.
  -- Must be one-dimensional; must not contain null, NaN or infinite values.
  preview real[] not null check (
    array_ndims(preview) = 1
    and cardinality(preview) between 1 and 256
    and array_position(preview, null) is null
    and 'NaN'::real <> all (preview)
    and 'Infinity'::real <> all (preview)
    and '-Infinity'::real <> all (preview)
  ),

  constraint observations_time_order check (ended_at >= started_at),
  constraint observations_target_matches_mode check (
    (mount_mode = 'fixed' and target_frame is null and target_lon_deg is null and target_lat_deg is null)
    or (mount_mode = 'tracking' and target_frame is not null and target_lon_deg is not null and target_lat_deg is not null)
  ),
  -- The upper bound is the file size limit of the 'spectra' bucket (50 MiB).
  constraint observations_spectra_bytes check (
    spectra_bytes = spectrum_count::bigint * channel_count * 4
    and spectra_bytes <= 52428800
  ),
  constraint observations_spectra_path check (
    spectra_path = created_by::text || '/' || id::text || '/spectra.f32le'
  )
);

comment on table public.observations is 'Observations sent by the team. The spectrum file is in Storage, the metadata is here.';

-- The list is paged from newest to oldest; the id sets the order of observations that start at the same time.
create index observations_started_at_idx on public.observations (started_at desc, id desc);
-- For the foreign key and the ownership policies.
create index observations_created_by_idx on public.observations (created_by);

alter table public.observations enable row level security;

-- ---------------------------------------------------------------------------
-- Privileges: only what is needed. The signed-out role (anon) has no privileges.
-- ---------------------------------------------------------------------------

revoke all on table public.profiles from public, anon, authenticated;
revoke all on table public.observations from public, anon, authenticated;

grant select on table public.profiles to authenticated;

grant select, delete on table public.observations to authenticated;
-- Every column except created_at can be inserted.
grant insert (
  id, created_by, started_at, ended_at, target_name, notes,
  site_latitude_deg, site_longitude_deg, site_height_m,
  mount_mode, azimuth_deg, elevation_deg, target_frame, target_lon_deg, target_lat_deg,
  center_frequency_hz, sample_rate_hz, channel_count, spectrum_count, integration_s, unit,
  source, source_params, hardware, device_name, app_version, interrupted,
  spectra_path, spectra_sha256, spectra_bytes, preview
) on table public.observations to authenticated;
-- In a sent observation only the target name and the notes can be edited.
grant update (target_name, notes) on table public.observations to authenticated;

grant all on table public.profiles to service_role;
grant all on table public.observations to service_role;

-- ---------------------------------------------------------------------------
-- Row level policies
-- ---------------------------------------------------------------------------

create policy profiles_select_team on public.profiles
  for select to authenticated
  using (true);

create policy observations_select_team on public.observations
  for select to authenticated
  using (true);

-- A row can be inserted only if:
--   1. the member is inserting it in their own name;
--   2. its file has already been uploaded (if a record exists, its file exists too);
--   3. no file with the same observation id exists in another folder. The id is generated at
--      random on the device and first appears in the file path; this rule stops another member
--      who has seen the path from registering that id in their own name.
create policy observations_insert_own on public.observations
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (
      select 1
      from storage.objects as own_file
      where own_file.bucket_id = 'spectra'
        and own_file.name = observations.spectra_path
    )
    and not exists (
      select 1
      from storage.objects as other_file
      where other_file.bucket_id = 'spectra'
        and other_file.name like '%/' || observations.id::text || '/spectra.f32le'
        and other_file.name <> observations.spectra_path
    )
  );

create policy observations_update_owner_or_admin on public.observations
  for update to authenticated
  using (created_by = (select auth.uid()) or (select private.is_admin()))
  with check (created_by = (select auth.uid()) or (select private.is_admin()));

create policy observations_delete_owner_or_admin on public.observations
  for delete to authenticated
  using (created_by = (select auth.uid()) or (select private.is_admin()));
