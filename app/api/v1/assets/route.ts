import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { createAsset, getAemsState, getAssetEquipmentTree, getEnrichedAssets } from "@/lib/db/store";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { assetSortKeys, matchesSelected, sortTableRows } from "@/lib/table-query";
import { createAssetSchema } from "@/lib/utils/schemas";
import { createClient } from "@supabase/supabase-js";

export const maxDuration = 30;

async function handleGET(req: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    if (process.env.NODE_ENV === "test") {
      const state = getAemsState();
      const sp = req.nextUrl.searchParams;
      let items = getEnrichedAssets(false, profile.role).map(asset => {
        const direct = state.equipment_active_parent.filter(parent =>
          parent.parent_kind === "ASSET" && parent.parent_id === asset.id &&
          state.equipment.some(eq => eq.id === parent.equipment_id && eq.deleted_at === null)
        );
        const tree = getAssetEquipmentTree(asset.id, null, state);
        const total = tree.reduce((count, node) => count + 1 + node.descendant_count, 0);
        return { ...asset, direct_equipment_count: direct.length, total_equipment_count: total };
      });
      const q = (sp.get("q") || "").trim().toLowerCase();
      if (q) items = items.filter(asset => [asset.sap_asset_no, asset.sap_sub_no, asset.name, asset.description, asset.serial_no, asset.category_name, asset.location_name].some(value => String(value || "").toLowerCase().includes(q)));
      items = items.filter(asset =>
        matchesSelected(asset.status, sp.get("status")) &&
        matchesSelected(asset.asset_category_id, sp.get("category_id")) &&
        matchesSelected(asset.location_id, sp.get("location_id")) &&
        matchesSelected(asset.total_equipment_count > 0 ? "MAPPED" : "UNMAPPED", sp.get("mapping"))
      );
      items = sortTableRows(items, sp.get("sort_by") || "sap_asset_no", sp.get("sort_dir") === "desc" ? "desc" : "asc", assetSortKeys, "sap_asset_no");
      const page = Math.max(Number(sp.get("page") || 1), 1);
      const pageSize = Math.min(Math.max(Number(sp.get("page_size") || 25), 1), 100);
      return NextResponse.json({
        data: items.slice((page - 1) * pageSize, page * pageSize),
        meta: { total: items.length, page, page_size: pageSize, total_pages: Math.max(Math.ceil(items.length / pageSize), 1) },
        references: { asset_categories: state.asset_categories, locations: state.locations },
      });
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sp = req.nextUrl.searchParams;
    const page = Math.max(Number(sp.get("page") || 1), 1);
    const pageSize = Math.min(Math.max(Number(sp.get("page_size") || 25), 1), 100);
    const { data, error } = await client.rpc("aems_list_assets_page", {
      p_q: (sp.get("q") || "").trim(),
      p_status: sp.get("status") || "",
      p_category_id: sp.get("category_id") || "",
      p_location_id: sp.get("location_id") || "",
      p_mapping: sp.get("mapping") || "",
      p_page: page,
      p_page_size: pageSize,
      p_sort_by: sp.get("sort_by") || "sap_asset_no",
      p_sort_dir: sp.get("sort_dir") === "desc" ? "desc" : "asc",
    });
    if (error) {
      console.error("[AEMS_ASSET_LIST_FAILURE]", { code: error.code, message: error.message });
      throw new AemsError(error.code === "57014" ? "DATABASE_TIMEOUT" : "INTERNAL_ERROR",
        error.code === "57014" ? "Waktu tunggu database terlampaui. Silakan coba kembali." : "Daftar aset gagal dimuat. Silakan coba kembali.",
        error.code === "57014" ? 504 : 503);
    }
    if (!data || !Array.isArray(data.data)) throw new AemsError("INTERNAL_ERROR", "Respons daftar aset tidak valid.", 503);
    const { data: securityRow } = await client.from("app_settings").select("value").eq("key", "security").maybeSingle();
    const hideFinancials = profile.role === "MAINTENANCE" && !securityRow?.value?.maintenance_can_view_financial_values;
    if (hideFinancials) data.data = data.data.map((asset: Record<string, unknown>) => ({ ...asset, acquisition_value: null }));
    return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

async function handlePOST(req: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    const body = await req.json();
    const parsed = createAssetSchema.safeParse(body);
    if (!parsed.success) {
      throw new AemsError("VALIDATION", parsed.error.issues.map((i) => i.message).join("; "), 400, { issues: parsed.error.issues });
    }
    const created = createAsset(profile, parsed.data);
    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = handleGET;
export const POST = withAemsPersistence(handlePOST);
