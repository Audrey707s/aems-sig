-- Set-based AEMS persistence writes. All changes remain inside one PostgreSQL transaction.
-- The public RPC signature and revision guard stay compatible with the existing app.
begin;

create or replace function public.aems_apply_changes(p_revision bigint, p_changes jsonb) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  v_table text;
  v_allowed text[] := ARRAY['profiles','asset_categories','equipment_categories','locations','assets','equipment','import_batches','mapping_change_requests','asset_equipment_mappings','equipment_relationships','equipment_active_parent','equipment_spec_items','mapping_change_items','import_rows','mapping_history','audit_logs','reconciliation_findings','app_settings'];
  v_key text;
  v_row jsonb;
  v_columns text;
  v_assignments text;
  v_exists boolean;
  v_current bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('aems.persist.v1', 0));
  select version into v_current from aems_internal.revision where id for update;
  if v_current is distinct from p_revision then
    raise exception 'AEMS_CONCURRENT_CHANGE' using errcode = '40001';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Invalid AEMS changes' using errcode = '22023';
  end if;
  if exists(select 1 from jsonb_object_keys(p_changes) k where not k = any(v_allowed)) then
    raise exception 'Unknown AEMS table' using errcode = '22023';
  end if;

  foreach v_table in array v_allowed loop
    if not p_changes ? v_table then continue; end if;
    if jsonb_typeof(coalesce(p_changes->v_table->'upsert','[]'::jsonb)) <> 'array'
       or jsonb_typeof(coalesce(p_changes->v_table->'remove','[]'::jsonb)) <> 'array' then
      raise exception 'Invalid AEMS change set for %', v_table using errcode = '22023';
    end if;
    v_key := case v_table when 'app_settings' then 'key' when 'equipment_active_parent' then 'equipment_id' else 'id' end;

    if jsonb_array_length(coalesce(p_changes->v_table->'remove','[]'::jsonb)) > 0 then
      if v_table <> 'equipment_active_parent' then raise exception 'Permanent delete forbidden'; end if;
      delete from public.equipment_active_parent
      where equipment_id in (select value::uuid from jsonb_array_elements_text(p_changes->v_table->'remove'));
    end if;

    if jsonb_array_length(coalesce(p_changes->v_table->'upsert','[]'::jsonb)) = 0 then
      continue;
    end if;

    if exists (
      select 1
      from jsonb_array_elements(coalesce(p_changes->v_table->'upsert','[]'::jsonb)) e(value)
      where e.value->>v_key is null
    ) then
      raise exception 'Missing row identity in %', v_table using errcode = '22023';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(coalesce(p_changes->v_table->'upsert','[]'::jsonb)) e(value)
      group by e.value->>v_key having count(*) > 1
    ) then
      raise exception 'Duplicate row identity in %', v_table using errcode = '22023';
    end if;

    -- Existing mutable rows are updated in one set-based statement per table.
    -- Ledger tables are append-only: an attempted update remains a hard error.
    if v_table in ('audit_logs','mapping_history') then
      execute format(
        'select exists(select 1 from public.%I target join jsonb_populate_recordset(null::public.%I, $1) incoming on target.%I = incoming.%I)',
        v_table, v_table, v_key, v_key
      ) into v_exists using p_changes->v_table->'upsert';
      if v_exists then raise exception 'Immutable ledger'; end if;
    else
      select string_agg(
        format('target.%I = case when source.value ? %L then incoming.%I else target.%I end', a.attname, a.attname, a.attname, a.attname),
        ', ' order by a.attnum
      )
        into v_assignments
      from pg_attribute a
      where a.attrelid = format('public.%I', v_table)::regclass
        and a.attnum > 0 and not a.attisdropped
        and a.attgenerated = '' and a.attidentity = ''
        and a.attname <> v_key;
      if v_assignments is not null then
        execute format(
          'update public.%I target set %s from jsonb_array_elements($1) source(value) cross join lateral jsonb_populate_record(null::public.%I, source.value) incoming where target.%I = incoming.%I',
          v_table, v_assignments, v_table, v_key, v_key
        ) using p_changes->v_table->'upsert';
      end if;
    end if;

    -- Inserts retain per-row column lists so PostgreSQL defaults still apply
    -- when a newly-created domain row intentionally omits optional fields.
    -- The existence predicate is folded into INSERT; there is no separate
    -- SELECT-EXISTS round trip for every row.
    for v_row in
      select value from jsonb_array_elements(coalesce(p_changes->v_table->'upsert','[]'::jsonb))
    loop
      select string_agg(format('%I', a.attname), ', ' order by a.attnum)
        into v_columns
      from pg_attribute a
      where a.attrelid = format('public.%I', v_table)::regclass
        and a.attnum > 0 and not a.attisdropped
        and a.attgenerated = '' and (v_row ? a.attname);
      if v_columns is null then raise exception 'No writable columns in %', v_table; end if;

      execute format(
        'insert into public.%I (%s) overriding system value select %s from jsonb_populate_record(null::public.%I, $1) incoming where not exists (select 1 from public.%I existing where existing.%I::text = incoming.%I::text)',
        v_table, v_columns, v_columns, v_table, v_table, v_key, v_key
      ) using v_row;
    end loop;
  end loop;

  -- Keep the single-active-parent invariant across both temporal relationship tables.
  if exists (
    with links as (
      select equipment_id, 'ASSET'::text parent_kind, asset_id parent_id, id link_id from public.asset_equipment_mappings where valid_to is null
      union all
      select child_equipment_id, 'EQUIPMENT', parent_equipment_id, id from public.equipment_relationships where valid_to is null
    ) select 1 from links group by equipment_id having count(*) > 1
  ) then raise exception 'Multiple active parents' using errcode = '23505'; end if;
  if exists (
    with links as (
      select equipment_id, 'ASSET'::text parent_kind, asset_id parent_id, id link_id from public.asset_equipment_mappings where valid_to is null
      union all
      select child_equipment_id, 'EQUIPMENT', parent_equipment_id, id from public.equipment_relationships where valid_to is null
    ) select 1 from links l full join public.equipment_active_parent p using(equipment_id)
      where l.parent_kind is distinct from p.parent_kind or l.parent_id is distinct from p.parent_id or l.link_id is distinct from p.link_id
  ) then raise exception 'Inconsistent active parent'; end if;

  if p_changes ? 'audit_logs' then
    perform setval(pg_get_serial_sequence('public.audit_logs','id'), greatest(coalesce((select max(id) from public.audit_logs),1),1), true);
  end if;
  return (select version from aems_internal.revision where id);
end;
$$;

revoke all on function public.aems_apply_changes(bigint,jsonb) from public, anon, authenticated;
grant execute on function public.aems_apply_changes(bigint,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
