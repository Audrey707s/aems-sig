import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { softDeleteAsset, updateAsset } from "@/lib/db/store";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { softDeleteSchema, updateAssetSchema } from "@/lib/utils/schemas";
import { createClient } from "@supabase/supabase-js";
type AssetRow = { id: string; sap_asset_no: string; sap_sub_no: string; name: string; status: string; asset_category_id: string | null; location_id: string | null; attributes: Record<string, unknown>; [key: string]: unknown };
type EquipmentRow = { id: string; equipment_no: string; name: string; kind: "WHOLE_UNIT" | "COMPONENT" | "OTHER"; status: string; condition: string; serial_no: string | null };
type MappingRow = { equipment_id: string; valid_from: string; valid_to: string | null };
type RelationRow = { parent_equipment_id: string; child_equipment_id: string; valid_from: string; valid_to: string | null };
type SpecRow = Record<string, unknown> & { equipment_id: string };
type TreeNode = { id: string; equipment_no: string; name: string; kind: EquipmentRow["kind"]; status: string; condition: string; serial_no: string | null; depth: number; descendant_count: number; spec_items: Record<string, unknown>[]; children: TreeNode[] };
type HierarchyResponseNode = { id: string; type: "ASSET" | "EQUIPMENT"; code: string; name: string; kind?: EquipmentRow["kind"]; status: string; condition?: string; depth: number; specs: Record<string, unknown>[]; children: HierarchyResponseNode[] };

async function handleGET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const asOf = req.nextUrl.searchParams.get("as_of");
    const at = asOf ? new Date(asOf).getTime() : Date.now();
    if (!Number.isFinite(at)) throw new AemsError("VALIDATION", "Tanggal histori tidak valid.", 400);
    const activeAt = (row: { valid_from: string; valid_to: string | null }) => {
      const from = new Date(row.valid_from).getTime();
      const to = row.valid_to ? new Date(row.valid_to).getTime() : Infinity;
      return from <= at && at < to;
    };
    const [assetRes, categoryRes, locationRes, mappingRes, historyRes, auditRes] = await Promise.all([
      db.from("assets").select("*").eq("id", id).is("deleted_at", null).maybeSingle(),
      db.from("asset_categories").select("id,name"),
      db.from("locations").select("id,name"),
      db.from("asset_equipment_mappings").select("*").eq("asset_id", id),
      db.from("mapping_history").select("*").or(`from_asset_id.eq.${id},to_asset_id.eq.${id}`).order("occurred_at", { ascending: false }).limit(100),
      db.from("audit_logs").select("*").eq("entity_type", "ASSET").eq("entity_id", id).order("occurred_at", { ascending: false }).limit(100),
    ]);
    const failure = [assetRes, categoryRes, locationRes, mappingRes, historyRes, auditRes].find(x => x.error);
    if (failure?.error) throw new AemsError("INTERNAL_ERROR", "Detail aset gagal dimuat. Silakan coba kembali.", 503);
    const asset = assetRes.data as AssetRow | null;
    if (!asset) throw new AemsError("NOT_FOUND", "Data aset tidak ditemukan.", 404);
    const directLinks = ((mappingRes.data || []) as MappingRow[]).filter(activeAt);
    const equipmentById = new Map<string, EquipmentRow>();
    const linksByParent = new Map<string, RelationRow[]>();
    let frontier = [...new Set(directLinks.map(x => x.equipment_id))];
    const visitedParents = new Set<string>();
    for (let depth = 1; frontier.length && depth <= 32; depth++) {
      const ids = frontier.filter(x => !visitedParents.has(x));
      if (!ids.length) break;
      ids.forEach(x => visitedParents.add(x));
      const [eqRes, relRes] = await Promise.all([
        db.from("equipment").select("*").in("id", ids).is("deleted_at", null),
        db.from("equipment_relationships").select("*").in("parent_equipment_id", ids),
      ]);
      if (eqRes.error || relRes.error) throw new AemsError("INTERNAL_ERROR", "Struktur equipment gagal dimuat.", 503);
      for (const eq of (eqRes.data || []) as EquipmentRow[]) equipmentById.set(eq.id, eq);
      const validRels = ((relRes.data || []) as RelationRow[]).filter(activeAt);
      for (const rel of validRels) {
        const rows = linksByParent.get(rel.parent_equipment_id) || [];
        rows.push(rel);
        linksByParent.set(rel.parent_equipment_id, rows);
      }
      frontier = [...new Set(validRels.map(x => x.child_equipment_id))].filter(x => !visitedParents.has(x));
    }
    const equipmentIds = [...equipmentById.keys()];
    const [specRes, eqSpecRes] = await Promise.all([
      db.from("equipment_spec_items").select("*").eq("asset_id", id),
      equipmentIds.length ? db.from("equipment_spec_items").select("*").in("equipment_id", equipmentIds) : Promise.resolve({data: [], error: null}),
    ]);
    if (specRes.error || eqSpecRes.error) throw new AemsError("INTERNAL_ERROR", "Spesifikasi aset gagal dimuat.", 503);
    const specsByEquipment = new Map<string, Record<string, unknown>[]>();
    for (const item of (eqSpecRes.data || []) as SpecRow[]) {
      const rows = specsByEquipment.get(item.equipment_id) || [];
      rows.push(item);
      specsByEquipment.set(item.equipment_id, rows);
    }
    const buildNode = (eqId: string, depth: number, visited = new Set<string>()): TreeNode | null => {
      if (visited.has(eqId)) return null;
      visited.add(eqId);
      const eq = equipmentById.get(eqId);
      if (!eq) return null;
      const children = (linksByParent.get(eqId) || []).map(rel => buildNode(rel.child_equipment_id, depth + 1, new Set(visited))).filter((node): node is TreeNode => node !== null);
      return { id: eq.id, equipment_no: eq.equipment_no, name: eq.name, kind: eq.kind, status: eq.status,
        condition: eq.condition, serial_no: eq.serial_no, depth,
        descendant_count: children.reduce((n: number, child: TreeNode) => n + 1 + child.descendant_count, 0),
        spec_items: specsByEquipment.get(eq.id) || [], children };
    };
    const tree = directLinks.map(link => buildNode(link.equipment_id, 1)).filter((node): node is TreeNode => node !== null);
    const mapHierarchy = (node: TreeNode): HierarchyResponseNode => ({
      id: node.id, type: "EQUIPMENT", code: node.equipment_no, name: node.name,
      kind: node.kind, status: node.status, condition: node.condition, depth: node.depth,
      specs: node.spec_items, children: node.children.map(mapHierarchy),
    });
    const root = { id: asset.id, type: "ASSET", code: asset.sap_asset_no, name: asset.name,
      status: asset.status, depth: 0, specs: assetSpecs, children: tree.map(mapHierarchy) };
    const categories = (categoryRes.data || []) as Array<{ id: string; name: string }>;
    const locations = (locationRes.data || []) as Array<{ id: string; name: string }>;
    const enrichedAsset = { ...asset,
      acquisition_value: profile.role === "MAINTENANCE" ? null : asset.acquisition_value,
      category_name: categories.find(x => x.id === asset.asset_category_id)?.name || "-",
      location_name: locations.find(x => x.id === asset.location_id)?.name || "-" };
    const history = historyRes.data || [], auditLogs = auditRes.data || [];
    const assetSpecs = (specRes.data || []) as Record<string, unknown>[];
    return NextResponse.json({ data: { ...enrichedAsset, asset: enrichedAsset,
      references: { categories, locations }, category_name: enrichedAsset.category_name,
      location_name: enrichedAsset.location_name, direct_equipment: tree,
      history, audit_logs: auditLogs }, tree: root, spec_items: assetSpecs,
      mapping_history: history, audit_logs: auditLogs },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

async function handlePATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const body = await req.json();
    const ifMatchHeader = req.headers.get("If-Match");
    if (ifMatchHeader && body.row_version === undefined) body.row_version = Number(ifMatchHeader);
    const parsed = updateAssetSchema.safeParse(body);
    if (!parsed.success) throw new AemsError("VALIDATION", parsed.error.issues.map(i => i.message).join("; "), 400);
    return NextResponse.json({ data: updateAsset(profile, id, parsed.data) });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
async function handleDELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const parsed = softDeleteSchema.safeParse(body);
    if (!parsed.success) throw new AemsError("VALIDATION", parsed.error.issues.map(i => i.message).join("; "), 400);
    return NextResponse.json({ data: softDeleteAsset(profile, id, parsed.data.reason) });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
export const GET = handleGET;
export const PATCH = withAemsPersistence(handlePATCH);
export const DELETE = withAemsPersistence(handleDELETE);
