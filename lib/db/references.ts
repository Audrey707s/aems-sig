import { getAemsState } from "./store";
import type { Profile, ReferenceItem } from "@/lib/types/domain";
import { AemsError } from "@/lib/utils/errors";
import { normalizeKey } from "@/lib/utils/normalize";
export const referenceKinds = [
  "asset_categories",
  "equipment_categories",
  "locations",
] as const;
export type ReferenceKind = (typeof referenceKinds)[number];
export function saveReference(
  actor: Profile,
  kind: ReferenceKind,
  input: {
    id?: string;
    code: string;
    name: string;
    parent_id: string | null;
    is_active: boolean;
    expected?: ReferenceItem;
  },
) {
  if (actor.role !== "ADMIN" || !actor.is_active)
    throw new AemsError(
      "FORBIDDEN",
      "Hanya Admin dapat mengelola master data.",
      403,
    );
  const state = getAemsState(),
    rows = state[kind];
  const old = input.id ? rows.find((r) => r.id === input.id) : undefined;
  if (input.id && !old)
    throw new AemsError("NOT_FOUND", "Data referensi tidak ditemukan.", 404);
  if (
    old &&
    (!input.expected ||
      ["code", "name", "parent_id", "is_active"].some(
        (k) =>
          old[k as keyof ReferenceItem] !==
          input.expected![k as keyof ReferenceItem],
      ))
  )
    throw new AemsError(
      "VERSION_CONFLICT",
      "Data berubah. Muat ulang sebelum menyimpan.",
      409,
    );
  if (
    rows.some(
      (r) =>
        r.id !== input.id &&
        r.code.trim().toUpperCase() === input.code.toUpperCase(),
    )
  )
    throw new AemsError("DUPLICATE_KEY", "Kode sudah digunakan.", 409);
  if (input.parent_id) {
    let cursor: string | null = input.parent_id;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === input.id || seen.has(cursor))
        throw new AemsError(
          "VALIDATION",
          "Hierarki tidak boleh membentuk siklus.",
        );
      seen.add(cursor);
      const p = rows.find((r) => r.id === cursor);
      if (!p || !p.is_active)
        throw new AemsError(
          "VALIDATION",
          "Induk tidak tersedia atau tidak aktif.",
        );
      cursor = p.parent_id;
    }
  }
  if (!input.is_active) {
    const used =
      kind === "locations"
        ? state.assets.some(
            (a) => !a.deleted_at && a.location_id === input.id,
          ) ||
          state.equipment.some(
            (e) => !e.deleted_at && e.location_id === input.id,
          )
        : kind === "asset_categories"
          ? state.assets.some(
              (a) => !a.deleted_at && a.asset_category_id === input.id,
            )
          : state.equipment.some(
              (e) => !e.deleted_at && e.equipment_category_id === input.id,
            );
    if (used || rows.some((r) => r.is_active && r.parent_id === input.id))
      throw new AemsError(
        "VALIDATION",
        "Data masih digunakan atau memiliki anak aktif. Pindahkan pemakaian terlebih dahulu.",
      );
  }
  const before = old ? structuredClone(old) : null;
  const value: ReferenceItem = {
    id: old?.id || crypto.randomUUID(),
    code: input.code.trim(),
    name: input.name.trim(),
    parent_id: input.parent_id,
    is_active: input.is_active,
  };
  if (old) Object.assign(old, value);
  else rows.push(value);

  // When an asset category is created (or reactivated/renamed), automatically
  // attach previously imported assets whose preserved SAP category label
  // matches this category's name or code. Never overwrite an existing mapping.
  if (kind === "asset_categories" && value.is_active) {
    const categoryKeys = new Set([normalizeKey(value.name), normalizeKey(value.code)]);
    const now = new Date().toISOString();
    let nextAuditId = Math.max(0, ...state.audit_logs.map((entry) => entry.id)) + 1;
    const autoMapAuditLogs = [];
    for (const asset of state.assets) {
      const pendingLabel = asset.attributes?.sap_category_label;
      if (asset.deleted_at || asset.asset_category_id || pendingLabel === undefined || pendingLabel === null) continue;
      if (!categoryKeys.has(normalizeKey(String(pendingLabel)))) continue;
      const previousCategoryId = asset.asset_category_id;
      asset.asset_category_id = value.id;
      asset.row_version += 1;
      asset.updated_at = now;
      asset.updated_by = actor.id;
      autoMapAuditLogs.push({
        id: nextAuditId++,
        occurred_at: now,
        actor_id: actor.id,
        actor_name: actor.full_name,
        actor_role: actor.role,
        entity_type: "ASSET",
        entity_id: asset.id,
        entity_code: asset.sap_asset_no,
        action: "AUTO_MAP_IMPORTED_CATEGORY",
        old_values: { asset_category_id: previousCategoryId, sap_category_label: pendingLabel },
        new_values: { asset_category_id: value.id, category_name: value.name },
        changed_fields: ["asset_category_id"],
        request_id: crypto.randomUUID(),
        ip_address: "127.0.0.1",
        user_agent: "AEMS-Server",
        import_batch_id: asset.source_batch_id,
      });
    }
    if (autoMapAuditLogs.length > 0) {
      state.audit_logs = [...autoMapAuditLogs.reverse(), ...state.audit_logs];
    }
  }

  state.audit_logs.unshift({
    id: Math.max(0, ...state.audit_logs.map((a) => a.id)) + 1,
    occurred_at: new Date().toISOString(),
    actor_id: actor.id,
    actor_name: actor.full_name,
    actor_role: actor.role,
    entity_type: kind,
    entity_id: value.id,
    entity_code: value.code,
    action: old
      ? value.is_active
        ? "UPDATE_REFERENCE"
        : "DEACTIVATE_REFERENCE"
      : "CREATE_REFERENCE",
    old_values: before ? { ...before } : null,
    new_values: { ...value },
    changed_fields: ["code", "name", "parent_id", "is_active"],
    request_id: crypto.randomUUID(),
    ip_address: "127.0.0.1",
    user_agent: "AEMS-Server",
    import_batch_id: null,
  });
  return value;
}
