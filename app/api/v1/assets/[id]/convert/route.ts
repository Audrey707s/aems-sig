import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getCurrentProfile } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/rbac";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { z } from "zod";

const convertSchema = z.object({
  equipment_no: z.string().trim().min(1, "Nomor equipment wajib diisi."),
  kind: z.enum(["WHOLE_UNIT", "COMPONENT", "OTHER"]).default("OTHER"),
  parent_asset_no: z.string().trim().optional().default(""),
  parent_sub_no: z.string().trim().optional().default("0000"),
  reason: z.string().trim().min(3, "Alasan konversi minimal 3 karakter."),
});

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const profile = await getCurrentProfile();
    if (!hasPermission(profile, "asset:write") || !hasPermission(profile, "equipment:write")) {
      throw new AemsError("FORBIDDEN", "Role Anda tidak memiliki wewenang mengonversi aset menjadi equipment.", 403);
    }
    const { id } = await context.params;
    const parsed = convertSchema.safeParse(await req.json());
    if (!parsed.success) throw new AemsError("VALIDATION", parsed.error.issues.map(issue => issue.message).join("; "), 400);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    let parentAssetId: string | null = null;
    if (parsed.data.parent_asset_no) {
      const { data, error } = await db.from("assets").select("id").eq("sap_asset_no", parsed.data.parent_asset_no)
        .eq("sap_sub_no", parsed.data.parent_sub_no || "0000").is("deleted_at", null).maybeSingle();
      if (error) throw new AemsError("INTERNAL_ERROR", "Pencarian aset induk gagal. Periksa nomor SAP dan coba kembali.", 503);
      if (!data) throw new AemsError("NOT_FOUND", "Aset induk SAP tidak ditemukan. Periksa nomor aset dan sub-aset.", 404);
      parentAssetId = data.id;
    }
    const { data, error } = await db.rpc("aems_convert_asset_to_equipment", {
      p_asset_id: id,
      p_actor_id: profile.id,
      p_equipment_no: parsed.data.equipment_no,
      p_kind: parsed.data.kind,
      p_parent_asset_id: parentAssetId,
      p_reason: parsed.data.reason,
    });
    if (error) {
      console.error("[AEMS_ASSET_CONVERSION]", { code: error.code, message: error.message });
      if (error.code === "23505") throw new AemsError("DUPLICATE_KEY", "Nomor equipment sudah terdaftar. Gunakan nomor yang berbeda.", 409);
      if (error.code === "P0002") throw new AemsError("NOT_FOUND", "Aset sumber tidak ditemukan atau sudah dikonversi.", 404);
      if (error.code === "23514") throw new AemsError("HAS_ACTIVE_CHILDREN", error.message, 409);
      if (error.code === "22023") throw new AemsError("VALIDATION", error.message, 400);
      if (error.code === "23503") throw new AemsError("VALIDATION", error.message, 400);
      throw new AemsError("INTERNAL_ERROR", "Konversi gagal disimpan. Tidak ada data yang diubah.", 503);
    }
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
