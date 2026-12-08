import { matchesSelected, sortTableRows, equipmentSortKeys } from "@/lib/table-query";
import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { createEquipment, getAemsState, getEnrichedEquipment } from "@/lib/db/store";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createEquipmentSchema } from "@/lib/utils/schemas";
import { createClient } from "@supabase/supabase-js";

async function handleGET(req: NextRequest) {
  try {
    await getCurrentProfile();
    if (process.env.NODE_ENV === "test") {
      const state = getAemsState();
      const sp = req.nextUrl.searchParams;
      const assets = state.assets.filter(asset => asset.deleted_at === null).map(asset => ({ id: asset.id, sap_asset_no: asset.sap_asset_no, name: asset.name }));
      const depths = [...new Set(state.equipment.filter(eq => eq.deleted_at === null).map(eq => eq.depth))].sort((a,b) => a-b);
      let items = getEnrichedEquipment(false).map(eq => {
        const parent = state.equipment_active_parent.find(row => row.equipment_id === eq.id);
        const parentNo = eq.active_parent_no || null;
        const childCount = state.equipment_relationships.filter(row => row.parent_equipment_id === eq.id && row.valid_to === null).length;
        return { ...eq, is_unmapped: !eq.root_asset_id, parent_kind: parent?.parent_kind || null,
          parent_label: parentNo ? `${parent?.parent_kind}: ${parentNo}` : "Belum Termapping", child_count: childCount };
      });
      const q = (sp.get("q") || "").trim().toLowerCase();
      if (q) items = items.filter(eq => [eq.equipment_no,eq.name,eq.specification,eq.serial_no,eq.root_asset_no].some(value => String(value || "").toLowerCase().includes(q)));
      const mapping = sp.get("mapping") || (sp.get("unmapped_only") === "true" ? "UNMAPPED" : "");
      items = items.filter(item =>
        matchesSelected(item.kind, sp.get("kind")) &&
        matchesSelected(item.status, sp.get("status")) &&
        matchesSelected(item.condition, sp.get("condition")) &&
        matchesSelected(item.location_id, sp.get("location_id")) &&
        matchesSelected(item.equipment_category_id, sp.get("category_id")) &&
        matchesSelected(item.root_asset_id, sp.get("root_asset_id")) &&
        matchesSelected(item.is_unmapped ? "UNMAPPED" : "MAPPED", mapping) &&
        matchesSelected(item.parent_kind, sp.get("parent_kind")) &&
        matchesSelected(item.depth, sp.get("depth"))
      );
      items = sortTableRows(items, sp.get("sort_by") || "equipment_no", sp.get("sort_dir") === "desc" ? "desc" : "asc", equipmentSortKeys, "equipment_no");
      const page = Math.max(Number(sp.get("page") || 1), 1);
      const pageSize = Math.min(Math.max(Number(sp.get("page_size") || 25), 1), 100);
      return NextResponse.json({
        data: items.slice((page - 1) * pageSize, page * pageSize),
        meta: { total: items.length, page, page_size: pageSize, total_pages: Math.max(Math.ceil(items.length / pageSize), 1) },
        references: { assets: assets.map(asset => ({id:asset.id,name:`${asset.sap_asset_no} · ${asset.name}`})), depths,
          equipment_categories: state.equipment_categories.filter(category => category.is_active),
          locations: state.locations.filter(location => location.is_active) },
      });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sp = req.nextUrl.searchParams;
    const [eqRes, parentRes, relationRes, categoryRes, locationRes, assetRes] = await Promise.all([
      db.from("equipment").select("*").is("deleted_at", null),
      db.from("equipment_active_parent").select("equipment_id,parent_kind,parent_id"),
      db.from("equipment_relationships").select("parent_equipment_id").is("valid_to", null),
      db.from("equipment_categories").select("id,name,is_active").eq("is_active", true),
      db.from("locations").select("id,name,is_active").eq("is_active", true),
      db.from("assets").select("id,sap_asset_no,name").is("deleted_at", null).order("sap_asset_no"),
    ]);
    const failure = [eqRes,parentRes,relationRes,categoryRes,locationRes,assetRes].find(x => x.error);
    if (failure?.error) throw new AemsError("INTERNAL_ERROR", "Data equipment gagal dimuat. Silakan coba kembali.", 503);
    const equipment = eqRes.data || [];
    const assets = assetRes.data || [];
    const assetById = new Map(assets.map(a => [a.id, a]));
    const equipmentById = new Map(equipment.map(e => [e.id, e]));
    const parentById = new Map((parentRes.data || []).map(p => [p.equipment_id, p]));
    const categoryById = new Map((categoryRes.data || []).map(c => [c.id, c.name]));
    const locationById = new Map((locationRes.data || []).map(l => [l.id, l.name]));
    const childCounts = new Map<string, number>();
    for (const row of relationRes.data || []) childCounts.set(row.parent_equipment_id, (childCounts.get(row.parent_equipment_id) || 0) + 1);

    let items = equipment.map(e => {
      const parent = parentById.get(e.id);
      const parentAsset = parent?.parent_kind === "ASSET" ? assetById.get(parent.parent_id) : null;
      const parentEquipment = parent?.parent_kind === "EQUIPMENT" ? equipmentById.get(parent.parent_id) : null;
      const rootAsset = e.root_asset_id ? assetById.get(e.root_asset_id) : null;
      const parentNo = parentAsset?.sap_asset_no || parentEquipment?.equipment_no || null;
      return {
        ...e,
        category_name: categoryById.get(e.equipment_category_id) || "-",
        location_name: locationById.get(e.location_id) || "-",
        root_asset_no: rootAsset?.sap_asset_no || null,
        root_asset_name: rootAsset?.name || null,
        active_parent_kind: parent?.parent_kind || null,
        active_parent_id: parent?.parent_id || null,
        active_parent_no: parentNo,
        active_parent_name: parentAsset?.name || parentEquipment?.name || null,
        is_unmapped: !e.root_asset_id,
        parent_kind: parent?.parent_kind || null,
        parent_label: parentNo ? `${parent?.parent_kind}: ${parentNo}` : "Belum Termapping",
        child_count: childCounts.get(e.id) || 0,
      };
    });
    const q = (sp.get("q") || "").trim().toLowerCase();
    if (q) items = items.filter(e =>
      e.equipment_no.toLowerCase().includes(q) ||
      e.name.toLowerCase().includes(q) ||
      (e.specification || "").toLowerCase().includes(q) ||
      (e.serial_no && e.serial_no.toLowerCase().includes(q)) ||
      (e.root_asset_no && e.root_asset_no.toLowerCase().includes(q))
    );
    const kind = sp.get("kind") || "";
    const status = sp.get("status") || "";
    const condition = sp.get("condition") || "";
    const locationId = sp.get("location_id") || "";
    const mapping = sp.get("mapping") || (sp.get("unmapped_only") === "true" ? "UNMAPPED" : "");
    items = items.filter(item =>
      matchesSelected(item.kind, kind) &&
      matchesSelected(item.status, status) &&
      matchesSelected(item.condition, condition) &&
      matchesSelected(item.location_id, locationId) &&
      matchesSelected(item.equipment_category_id, sp.get("category_id")) &&
      matchesSelected(item.root_asset_id, sp.get("root_asset_id")) &&
      matchesSelected(item.is_unmapped ? "UNMAPPED" : "MAPPED", mapping) &&
      matchesSelected(item.parent_kind, sp.get("parent_kind")) &&
      matchesSelected(item.depth, sp.get("depth"))
    );
    const sortBy = sp.get("sort_by") || "equipment_no";
    const sortDir = sp.get("sort_dir") === "desc" ? "desc" : "asc";
    items = sortTableRows(items, sortBy, sortDir, equipmentSortKeys, "equipment_no");
    const page = Math.max(Number(sp.get("page") || 1), 1);
    const pageSize = Math.min(Math.max(Number(sp.get("page_size") || 25), 1), 100);
    const total = items.length;
    const paged = items.slice((page - 1) * pageSize, page * pageSize);
    return NextResponse.json({
      data: paged,
      meta: { total, page, page_size: pageSize, total_pages: Math.max(Math.ceil(total / pageSize), 1) },
      references: {
        assets: assets.map(a => ({ id: a.id, name: `${a.sap_asset_no} · ${a.name}` })),
        depths: [...new Set(equipment.map(e => e.depth))].sort((a,b) => a-b),
        equipment_categories: categoryRes.data || [],
        locations: locationRes.data || [],
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

async function handlePOST(req: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    const body = await req.json();
    const parsed = createEquipmentSchema.safeParse(body);
    if (!parsed.success) {
      throw new AemsError("VALIDATION", parsed.error.issues.map((i) => i.message).join("; "), 400, { issues: parsed.error.issues });
    }
    const created = createEquipment(profile, parsed.data);
    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = handleGET;
export const POST = withAemsPersistence(handlePOST);
