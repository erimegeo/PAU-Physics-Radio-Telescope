-- Shared team files (paurt.com): any file a member uploads, including the 3D models (.glb/.gltf)
-- that the site shows in its viewer.
--
-- Object path <user id>/<upload id>/<file name>, in the private 'team-files' bucket. The file name in
-- the path is an ASCII form of the original (the storage API accepts a restricted character set);
-- the original name is kept in public.team_files. Signed-in members read every file and row. A
-- member uploads only into their own folder; a row may be registered only for a file that is
-- already uploaded there. Files and rows are deleted by the uploader or an admin. Each member's
-- files are limited to 20 GiB in total, to protect the disk of the shared server; a single file is
-- limited to 500 MiB (bucket limit, equal to the server's upload limit).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('team-files', 'team-files', false, 524288000, null)
on conflict (id) do nothing;

-- Total size of the caller's files in the 'team-files' bucket [bytes]. A file whose metadata size
-- is not yet set (upload in progress) counts as zero.
create function private.team_files_usage_bytes()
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
  where stored.bucket_id = 'team-files'
    and (storage.foldername(stored.name))[1] = (select auth.uid())::text;
$$;

revoke all on function private.team_files_usage_bytes() from public, anon;
grant execute on function private.team_files_usage_bytes() to authenticated;

create policy team_files_objects_select_team on storage.objects
  for select to authenticated
  using (bucket_id = 'team-files');

create policy team_files_objects_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'team-files'
    and name ~ (
      '^' || (select auth.uid())::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]{1,200}$'
    )
    and (select private.team_files_usage_bytes()) < 21474836480
  );

create policy team_files_objects_delete_owner_or_admin on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'team-files'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (select private.is_admin())
    )
  );

-- ---------------------------------------------------------------------------

create table public.team_files (
  id uuid primary key default gen_random_uuid(),
  object_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 255),
  size_bytes bigint not null check (size_bytes >= 0),
  content_type text check (content_type is null or char_length(content_type) <= 255),
  description text check (description is null or char_length(description) <= 500),
  uploaded_by uuid not null default auth.uid() references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now()
);

comment on table public.team_files is 'Files shared on paurt.com. The file itself is in the team-files storage bucket at object_path.';

create index team_files_uploaded_by_idx on public.team_files (uploaded_by);
create index team_files_created_at_idx on public.team_files (created_at desc);

alter table public.team_files enable row level security;

revoke all on table public.team_files from public, anon, authenticated;
grant select, delete on table public.team_files to authenticated;
grant insert (object_path, file_name, size_bytes, content_type, description, uploaded_by)
  on table public.team_files to authenticated;
grant update (description) on table public.team_files to authenticated;
grant all on table public.team_files to service_role;

create policy team_files_select_team on public.team_files
  for select to authenticated
  using (true);

create policy team_files_insert_own on public.team_files
  for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and (storage.foldername(object_path))[1] = (select auth.uid())::text
    and exists (
      select 1
      from storage.objects as own_file
      where own_file.bucket_id = 'team-files'
        and own_file.name = team_files.object_path
    )
  );

create policy team_files_update_owner_or_admin on public.team_files
  for update to authenticated
  using (uploaded_by = (select auth.uid()) or (select private.is_admin()))
  with check (uploaded_by = (select auth.uid()) or (select private.is_admin()));

create policy team_files_delete_owner_or_admin on public.team_files
  for delete to authenticated
  using (uploaded_by = (select auth.uid()) or (select private.is_admin()));
