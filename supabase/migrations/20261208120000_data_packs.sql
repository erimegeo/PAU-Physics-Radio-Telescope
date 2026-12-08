-- Data packs: large read-only reference data (such as the HI4PI sky survey) that every app
-- downloads once and uses offline. The pack file is in the private 'data-packs' bucket at
-- <name>/v<version>-<first 8 hex of sha256>.rtpack; public.data_packs describes it. Signed-in
-- members read both; only admins (or the service role, via the upload script) write.
-- Per name, at most one version is active; the app offers that one.
-- Bucket limit: 250 MiB. The Supabase storage service also has a global limit
-- (config.toml [storage] file_size_limit, 50 MiB locally); on the self-hosted server it must be at
-- least as large as the biggest pack.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('data-packs', 'data-packs', false, 262144000, array['application/octet-stream'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy data_packs_objects_select_team on storage.objects
  for select to authenticated
  using (bucket_id = 'data-packs');

create policy data_packs_objects_insert_admin on storage.objects
  for insert to authenticated
  with check (bucket_id = 'data-packs' and (select private.is_admin()));

create policy data_packs_objects_update_admin on storage.objects
  for update to authenticated
  using (bucket_id = 'data-packs' and (select private.is_admin()))
  with check (bucket_id = 'data-packs' and (select private.is_admin()));

create policy data_packs_objects_delete_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'data-packs' and (select private.is_admin()));

-- ---------------------------------------------------------------------------

create table public.data_packs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  version integer not null check (version > 0),
  kind text not null,
  header jsonb not null,
  license text not null,
  attribution text not null,
  size_bytes bigint not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null unique,
  uploaded_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  active boolean not null default false,
  unique (name, version)
);

comment on table public.data_packs is 'Data packs offered to the app. The file is in the data-packs storage bucket at storage_path.';

create unique index data_packs_one_active on public.data_packs (name) where active;

alter table public.data_packs enable row level security;

revoke all on table public.data_packs from public, anon, authenticated;
grant select, insert, update, delete on table public.data_packs to authenticated;
grant all on table public.data_packs to service_role;

create policy data_packs_select_team on public.data_packs
  for select to authenticated
  using (true);

create policy data_packs_insert_admin on public.data_packs
  for insert to authenticated
  with check ((select private.is_admin()));

create policy data_packs_update_admin on public.data_packs
  for update to authenticated
  using ((select private.is_admin()))
  with check ((select private.is_admin()));

create policy data_packs_delete_admin on public.data_packs
  for delete to authenticated
  using ((select private.is_admin()));

-- Makes one pack the active version of its name and deactivates the previously active one, in a
-- single transaction. Allowed for admins and for the service role (the upload script uses the
-- service_role key); the function runs as its owner, so the check is the only gate.
create function public.activate_data_pack(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  pack_name text;
begin
  if not ((select auth.role()) = 'service_role' or (select private.is_admin())) then
    raise exception 'Only an admin can activate a data pack.' using errcode = '42501';
  end if;

  select name into pack_name from public.data_packs where id = p_id;
  if not found then
    raise exception 'Data pack not found.' using errcode = 'P0002';
  end if;

  -- One activation per name at a time, so concurrent calls cannot violate the one-active index.
  perform pg_advisory_xact_lock(hashtext('data_packs:' || pack_name));

  update public.data_packs set active = false where name = pack_name and active and id <> p_id;
  update public.data_packs set active = true where id = p_id;
end;
$$;

revoke all on function public.activate_data_pack(uuid) from public, anon;
grant execute on function public.activate_data_pack(uuid) to authenticated, service_role;
