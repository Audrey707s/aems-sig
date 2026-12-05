-- Return the common AEMS snapshot without bulky import-row payloads.
-- Import rows are loaded on demand for the selected batch only.
create or replace function public.aems_read_state_light() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('revision', (select version from aems_internal.revision where id),
    'tables', jsonb_build_object(
      'profiles', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.profiles r),
      'asset_categories', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.asset_categories r),
      'equipment_categories', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.equipment_categories r),
      'locations', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.locations r),
      'assets', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.assets r),
      'equipment', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.equipment r),
      'import_batches', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.import_batches r),
      'mapping_change_requests', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.mapping_change_requests r),
      'asset_equipment_mappings', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.asset_equipment_mappings r),
      'equipment_relationships', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.equipment_relationships r),
      'equipment_active_parent', (select coalesce(jsonb_agg(to_jsonb(r) order by equipment_id), '[]'::jsonb) from public.equipment_active_parent r),
      'equipment_spec_items', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.equipment_spec_items r),
      'mapping_change_items', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.mapping_change_items r),
      'import_rows', '[]'::jsonb,
      'mapping_history', (select coalesce(jsonb_agg(to_jsonb(r) order by occurred_at desc, id desc), '[]'::jsonb) from public.mapping_history r),
      'audit_logs', (select coalesce(jsonb_agg(to_jsonb(r) order by occurred_at desc, id desc), '[]'::jsonb) from public.audit_logs r),
      'reconciliation_findings', (select coalesce(jsonb_agg(to_jsonb(r) order by id), '[]'::jsonb) from public.reconciliation_findings r),
      'app_settings', (select coalesce(jsonb_agg(to_jsonb(r) order by key), '[]'::jsonb) from public.app_settings r)
    ));
$$;

revoke all on function public.aems_read_state_light() from public, anon, authenticated;
grant execute on function public.aems_read_state_light() to service_role;
notify pgrst, 'reload schema';
