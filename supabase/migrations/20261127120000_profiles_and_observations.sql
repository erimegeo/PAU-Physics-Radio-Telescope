-- Team profiles and the shared observation table, with row-level security.
--
-- Access model. Signed-in members read every profile and observation; anonymous requests read
-- nothing. A member inserts observations only under their own id and only after the spectrum file
-- has been uploaded; the first member to upload a file for an observation id owns that id (storage
-- policies in 20261127120100_spectra_storage.sql). Updates and deletes are restricted to the owner
-- or an admin. Only target_name and notes are mutable; the measurement columns are fixed.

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

comment on table public.profiles is 'Team members. Accounts are created by supabase/scripts/create-accounts.mjs; role is writable only by service_role.';

alter table public.profiles enable row level security;

-- True if the caller has the admin role; used by the row-level policies. Reports on the caller only.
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

-- Inserts the profile row of a new auth user. The role starts as 'member' and is never taken from
-- raw_user_meta_data, which the user can modify.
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
  -- Generated on the recording device; a repeated upload of the same observation violates the
  -- primary key.
  id uuid primary key,
  created_by uuid not null default auth.uid() references public.profiles (id) on delete restrict,
  -- Upload time (server clock); not writable by clients.
  created_at timestamptz not null default now(),

  -- Bounded dates; 'infinity' would otherwise sort to the head of the list.
  started_at timestamptz not null check (started_at >= '2000-01-01' and started_at < '2200-01-01'),
  ended_at timestamptz not null check (ended_at < '2200-01-01'),
  target_name text not null default '' check (char_length(target_name) <= 120),
  notes text not null default '' check (char_length(notes) <= 4000),

  -- Observing site.
  site_latitude_deg double precision not null check (site_latitude_deg between -90 and 90),
  site_longitude_deg double precision not null check (site_longitude_deg between -180 and 180),
  site_height_m double precision not null check (site_height_m between -500 and 9000),

  -- Pointing. In fixed (drift-scan) mode target_* are null; the sky position follows from azimuth,
  -- elevation, site and time.
  mount_mode text not null check (mount_mode in ('fixed', 'tracking')),
  azimuth_deg double precision not null check (azimuth_deg >= 0 and azimuth_deg < 360),
  elevation_deg double precision not null check (elevation_deg between 0 and 90),
  target_frame text check (target_frame in ('equatorial', 'galactic')),
  target_lon_deg double precision check (target_lon_deg >= 0 and target_lon_deg < 360),
  target_lat_deg double precision check (target_lat_deg between -90 and 90),

  -- Spectrum format. The finite upper bounds also reject NaN and infinite values.
  center_frequency_hz double precision not null check (center_frequency_hz > 0 and center_frequency_hz < 1e12),
  sample_rate_hz double precision not null check (sample_rate_hz > 0 and sample_rate_hz <= 1e9),
  channel_count integer not null check (channel_count between 1 and 65536),
  spectrum_count integer not null check (spectrum_count >= 1),
  integration_s double precision not null check (integration_s > 0 and integration_s <= 86400),
  unit text not null check (unit in ('raw', 'kelvin')),

  source text not null check (source in ('synthetic', 'sdr', 'file')),
  -- Generator parameters of a synthetic source, sufficient to reproduce the data.
  source_params jsonb check (source_params is null or octet_length(source_params::text) <= 8000),
  hardware jsonb not null default '{}'::jsonb
    check (jsonb_typeof(hardware) = 'object' and octet_length(hardware::text) <= 8000),
  device_name text not null default '' check (char_length(device_name) <= 80),
  app_version text not null default '' check (char_length(app_version) <= 40),
  -- Set when the recording was not closed cleanly and was recovered afterwards.
  interrupted boolean not null default false,

  -- Spectrum file in the 'spectra' bucket: little-endian float32, spectrum_count × channel_count.
  spectra_path text not null,
  spectra_sha256 text not null check (spectra_sha256 ~ '^[0-9a-f]{64}$'),
  spectra_bytes bigint not null,
  -- Mean spectrum reduced to at most 256 points, drawn in the list without fetching the file.
  -- One-dimensional, with no null, NaN or infinite elements.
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
  -- 4 bytes per value; the upper bound is the 'spectra' bucket limit (50 MiB).
  constraint observations_spectra_bytes check (
    spectra_bytes = spectrum_count::bigint * channel_count * 4
    and spectra_bytes <= 52428800
  ),
  constraint observations_spectra_path check (
    spectra_path = created_by::text || '/' || id::text || '/spectra.f32le'
  )
);

comment on table public.observations is 'Observation metadata. The spectrum data are in the spectra storage bucket at spectra_path.';

-- Keyset pagination, newest first; id breaks ties between equal start times.
create index observations_started_at_idx on public.observations (started_at desc, id desc);
-- Supports the foreign key and the owner checks of the policies.
create index observations_created_by_idx on public.observations (created_by);

alter table public.observations enable row level security;

-- ---------------------------------------------------------------------------
-- Privileges. Minimal grants; anon has none.
-- ---------------------------------------------------------------------------

revoke all on table public.profiles from public, anon, authenticated;
revoke all on table public.observations from public, anon, authenticated;

grant select on table public.profiles to authenticated;

grant select, delete on table public.observations to authenticated;
-- All columns except created_at, which is set by the server.
grant insert (
  id, created_by, started_at, ended_at, target_name, notes,
  site_latitude_deg, site_longitude_deg, site_height_m,
  mount_mode, azimuth_deg, elevation_deg, target_frame, target_lon_deg, target_lat_deg,
  center_frequency_hz, sample_rate_hz, channel_count, spectrum_count, integration_s, unit,
  source, source_params, hardware, device_name, app_version, interrupted,
  spectra_path, spectra_sha256, spectra_bytes, preview
) on table public.observations to authenticated;
-- Only the descriptive text is mutable after upload.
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

-- Insert requires the row to be in the caller's name and its spectrum file to be uploaded already,
-- so every row has a file. The id is random but becomes visible in the file path on upload; the
-- last condition (no file with this id in another folder) prevents a member who has seen the path
-- from registering the id under their own name.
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
