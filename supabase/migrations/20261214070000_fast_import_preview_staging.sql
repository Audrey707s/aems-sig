-- Fast, resumable staging for large SAP asset import previews.
-- Keep this migration in source control; the same DDL has been applied to Production.

CREATE OR REPLACE FUNCTION public.aems_read_import_state()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
SET work_mem = '64MB'
AS $function$
  SELECT jsonb_build_object(
    'revision', (SELECT version FROM aems_internal.revision WHERE id),
    'tables', jsonb_build_object(
      'profiles', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.profiles r),
      'asset_categories', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.asset_categories r),
      'equipment_categories', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.equipment_categories r),
      'locations', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.locations r),
      'assets', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.assets r),
      'equipment', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.equipment r),
      'import_batches', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.import_batches r),
      'mapping_change_requests', '[]'::jsonb,
      'asset_equipment_mappings', '[]'::jsonb,
      'equipment_relationships', '[]'::jsonb,
      'equipment_active_parent', '[]'::jsonb,
      'equipment_spec_items', '[]'::jsonb,
      'mapping_change_items', '[]'::jsonb,
      'import_rows', '[]'::jsonb,
      'mapping_history', '[]'::jsonb,
      'audit_logs', '[]'::jsonb,
      'reconciliation_findings', '[]'::jsonb,
      'app_settings', (SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM public.app_settings r)
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.aems_stage_import_rows(
  p_revision bigint,
  p_batch_id uuid,
  p_rows jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
SET work_mem = '64MB'
AS $function$
DECLARE
  v_current bigint;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Import staging rows must be a non-empty JSON array' USING errcode = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS item(value)
    WHERE item.value->>'batch_id' IS DISTINCT FROM p_batch_id::text
  ) THEN
    RAISE EXCEPTION 'Import staging batch identity mismatch' USING errcode = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS item(value)
    GROUP BY item.value->>'id' HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate import row identity in chunk' USING errcode = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('aems.persist.v1', 0));
  SELECT version INTO v_current FROM aems_internal.revision WHERE id FOR UPDATE;
  IF v_current IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'AEMS_CONCURRENT_CHANGE' USING errcode = '40001';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.import_batches WHERE id = p_batch_id AND status = 'PARSING') THEN
    RAISE EXCEPTION 'Import batch is not in PARSING state' USING errcode = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS item(value)
    JOIN public.import_rows existing ON existing.id = (item.value->>'id')::uuid
    WHERE existing.batch_id <> p_batch_id
  ) THEN
    RAISE EXCEPTION 'Import row identity belongs to another batch' USING errcode = '23505';
  END IF;

  INSERT INTO public.import_rows
  SELECT * FROM jsonb_populate_recordset(NULL::public.import_rows, p_rows)
  ON CONFLICT (id) DO UPDATE SET
    batch_id = EXCLUDED.batch_id,
    row_number = EXCLUDED.row_number,
    raw_data = EXCLUDED.raw_data,
    mapped_data = EXCLUDED.mapped_data,
    key_norm = EXCLUDED.key_norm,
    validation_status = EXCLUDED.validation_status,
    errors = EXCLUDED.errors,
    match_status = EXCLUDED.match_status,
    action = EXCLUDED.action,
    diff = EXCLUDED.diff,
    base_row_version = EXCLUDED.base_row_version,
    result_status = EXCLUDED.result_status,
    result_message = EXCLUDED.result_message,
    display_key = EXCLUDED.display_key
  WHERE public.import_rows.batch_id = p_batch_id;

  SELECT version INTO v_current FROM aems_internal.revision WHERE id;
  RETURN v_current;
END;
$function$;

REVOKE ALL ON FUNCTION public.aems_read_import_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aems_read_import_state() TO service_role;
REVOKE ALL ON FUNCTION public.aems_stage_import_rows(bigint, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aems_stage_import_rows(bigint, uuid, jsonb) TO service_role;
