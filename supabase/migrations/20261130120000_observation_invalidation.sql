-- Invalidation instead of deletion.
--
-- Members and admins can no longer delete observation rows or spectrum files; a faulty observation
-- is marked invalid with a reason, which keeps the record and its file for reference. The owner or
-- an admin invalidates through invalidate_observation; only an admin restores through
-- restore_observation. The three invalidation columns are not in the column grants of
-- authenticated, so they change only through these functions. Rows and files are removed only with
-- the service_role key.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.observations
  add column invalidated_at timestamptz,
  add column invalidated_by uuid references public.profiles (id) on delete restrict,
  add column invalid_reason text,
  -- All three are set together or not at all.
  add constraint observations_invalidation check (
    (invalidated_at is null and invalidated_by is null and invalid_reason is null)
    or (
      invalidated_at is not null
      and invalidated_by is not null
      and invalid_reason is not null
      and char_length(invalid_reason) between 1 and 500
    )
  );

-- Supports the foreign key.
create index observations_invalidated_by_idx on public.observations (invalidated_by)
  where invalidated_by is not null;

-- ---------------------------------------------------------------------------
-- Removal of the delete paths
-- ---------------------------------------------------------------------------

revoke delete on table public.observations from authenticated;
drop policy observations_delete_owner_or_admin on public.observations;
drop policy spectra_delete_owner_or_admin on storage.objects;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Marks an observation invalid. Allowed for its owner or an admin; the reason, trimmed of spaces,
-- tabs, line breaks, form feeds and vertical tabs, has 1 to 500 characters. The row is locked so that two concurrent calls cannot both succeed.
create function public.invalidate_observation(observation_id uuid, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  owner uuid;
  already timestamptz;
  trimmed text := btrim(coalesce(reason, ''), E' \t\r\n\f\x0B');
begin
  if caller is null then
    raise exception 'Sign-in required' using errcode = '42501';
  end if;

  select o.created_by, o.invalidated_at
  into owner, already
  from public.observations as o
  where o.id = observation_id
  for update;

  if not found then
    raise exception 'Observation not found' using errcode = 'P0002';
  end if;
  if owner <> caller and not (select private.is_admin()) then
    raise exception 'Only the owner or an admin may invalidate an observation' using errcode = '42501';
  end if;
  if char_length(trimmed) not between 1 and 500 then
    raise exception 'The reason must have 1 to 500 characters' using errcode = '22023';
  end if;
  if already is not null then
    raise exception 'Observation is already invalid' using errcode = '55000';
  end if;

  update public.observations as o
  set invalidated_at = now(), invalidated_by = caller, invalid_reason = trimmed
  where o.id = observation_id;
end;
$$;

-- Clears the invalidation of an observation. Admin only.
create function public.restore_observation(observation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception 'Only an admin may restore an observation' using errcode = '42501';
  end if;

  update public.observations as o
  set invalidated_at = null, invalidated_by = null, invalid_reason = null
  where o.id = observation_id;

  if not found then
    raise exception 'Observation not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.invalidate_observation(uuid, text) from public, anon;
revoke all on function public.restore_observation(uuid) from public, anon;
grant execute on function public.invalidate_observation(uuid, text) to authenticated;
grant execute on function public.restore_observation(uuid) to authenticated;
