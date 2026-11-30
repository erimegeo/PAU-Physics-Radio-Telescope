-- Storage bucket for spectrum files and its access policies.
--
-- Object path <user id>/<observation id>/spectra.f32le. Signed-in members read every file. A member
-- writes only into their own folder and only under this name. The first member to upload a file for
-- an observation id owns that id; no file with the same id is accepted in another folder. A file may
-- be uploaded again until its observation row exists (retry of an interrupted upload); from then on
-- it is immutable, like the measurement columns of the row. Each member's files are limited to
-- 10 GiB in total, to protect the disk of the shared server. Files are deleted by the owner or an
-- admin.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('spectra', 'spectra', false, 52428800, array['application/octet-stream'])
on conflict (id) do nothing;

-- Total size of the caller's files in the 'spectra' bucket [bytes]. A file whose metadata size is
-- not yet set (upload in progress) counts as zero.
create function private.spectra_usage_bytes()
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(
    sum(
      case
        when stored.metadata ->> 'size' ~ '^[0-9]+$' then (stored.metadata ->> 'size')::bigint
        else 0
      end
    ),
    0
  )::bigint
  from storage.objects as stored
  where stored.bucket_id = 'spectra'
    and (storage.foldername(stored.name))[1] = (select auth.uid())::text;
$$;

revoke all on function private.spectra_usage_bytes() from public, anon;
grant execute on function private.spectra_usage_bytes() to authenticated;

-- Storage quota per member [bytes] (10 GiB). Changed only by a later migration that redefines the
-- function.
create function private.spectra_quota_bytes()
returns bigint
language sql
immutable
set search_path = ''
as $$
  select 10737418240::bigint;
$$;

revoke all on function private.spectra_quota_bytes() from public, anon;
grant execute on function private.spectra_quota_bytes() to authenticated;

create policy spectra_select_team on storage.objects
  for select to authenticated
  using (bucket_id = 'spectra');

create policy spectra_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'spectra'
    -- Own folder, canonical object name.
    and name ~ (
      '^' || (select auth.uid())::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/spectra\.f32le$'
    )
    -- Observation id not already taken by a file in another folder.
    and not exists (
      select 1
      from storage.objects as other_file
      where other_file.bucket_id = 'spectra'
        and other_file.name like '%/' || (storage.foldername(objects.name))[2] || '/spectra.f32le'
        and other_file.name <> objects.name
    )
    -- No replacement of a file that already has an observation row.
    and not exists (
      select 1
      from public.observations as registered
      where registered.spectra_path = objects.name
    )
    and (select private.spectra_usage_bytes()) < (select private.spectra_quota_bytes())
  );

-- Overwrite of an interrupted upload; no longer permitted once the observation row exists.
create policy spectra_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'spectra'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (
      select 1
      from public.observations as registered
      where registered.spectra_path = objects.name
    )
  )
  with check (
    bucket_id = 'spectra'
    and name ~ (
      '^' || (select auth.uid())::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/spectra\.f32le$'
    )
  );

create policy spectra_delete_owner_or_admin on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'spectra'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (select private.is_admin())
    )
  );
