-- Bucket for spectrum files and its access rules.
--
-- File path: <user id>/<observation id>/spectra.f32le
--   * Every signed-in team member reads all files.
--   * Everyone puts files only in their own folder, and only under this name.
--   * The member who first uploads the file for an observation id owns that id: no file with the
--     same id can be put in another folder.
--   * The file can be uploaded again until the observation row is inserted (an interrupted upload
--     is retried). Once the row exists the file cannot be changed; the measurement is fixed in the record.
--   * A member's files cannot exceed 10 GiB in total (to protect the disk of a shared server).
--   * The owner or an admin deletes the file.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('spectra', 'spectra', false, 52428800, array['application/octet-stream'])
on conflict (id) do nothing;

-- Space used by the calling member in the 'spectra' bucket, in bytes. A file still uploading is not counted.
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

-- Storage quota per member, in bytes (10 GiB). To change it, add a new migration that redefines
-- this function.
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
    -- Only in the member's own folder and only under the expected name.
    and name ~ (
      '^' || (select auth.uid())::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/spectra\.f32le$'
    )
    -- Not allowed if a file for the same observation id exists in another folder.
    and not exists (
      select 1
      from storage.objects as other_file
      where other_file.bucket_id = 'spectra'
        and other_file.name like '%/' || (storage.foldername(objects.name))[2] || '/spectra.f32le'
        and other_file.name <> objects.name
    )
    -- A file linked to a record cannot be replaced by a new one.
    and not exists (
      select 1
      from public.observations as registered
      where registered.spectra_path = objects.name
    )
    and (select private.spectra_usage_bytes()) < (select private.spectra_quota_bytes())
  );

-- Allows an interrupted upload to be written again. Closes once the row is inserted.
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
