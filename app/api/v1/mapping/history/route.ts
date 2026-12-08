import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createClient } from "@supabase/supabase-js";

async function handleGET(req: NextRequest) {
  try {
    await getCurrentProfile();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sp = req.nextUrl.searchParams;
    const equipmentId = sp.get("equipment_id") || "";
    const assetId = sp.get("asset_id") || "";
    const q = (sp.get("q") || "").trim().toLowerCase();
    let query = db.from("mapping_history").select("*").order("occurred_at", { ascending: false }).order("id", { ascending: false });
    if (equipmentId) query = query.eq("equipment_id", equipmentId);
    if (assetId) query = query.or(`from_asset_id.eq.${assetId},to_asset_id.eq.${assetId}`);
    const { data, error } = await query;
    if (error) throw new AemsError("INTERNAL_ERROR", "Riwayat mapping gagal dimuat. Silakan coba kembali.", 503);
    let history = data || [];
    if (q) history = history.filter(h =>
      (h.equipment_no || "").toLowerCase().includes(q) ||
      (h.equipment_name || "").toLowerCase().includes(q) ||
      (h.from_parent_no || "").toLowerCase().includes(q) ||
      (h.to_parent_no || "").toLowerCase().includes(q) ||
      (h.reason || "").toLowerCase().includes(q)
    );
    return NextResponse.json({ data: history }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = handleGET;
