import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { hasPermission } from "@/lib/permissions/rbac";
import { createClient } from "@supabase/supabase-js";

export async function GET(req: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    if (!hasPermission(profile, "audit:view_full")) {
      throw new AemsError("FORBIDDEN", "Audit trail lengkap (termasuk alamat IP dan User Agent) hanya dapat diakses oleh Administrator (Table 68 & FR-RPT-06).", 403);
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sp = req.nextUrl.searchParams;
    const entityType = sp.get("entity_type") || "";
    const action = sp.get("action") || "";
    const q = (sp.get("q") || "").trim().slice(0, 80).replace(/[(),]/g, " ");
    const page = Math.max(1, Number.parseInt(sp.get("page") || "1", 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(sp.get("page_size") || "50", 10) || 50));
    let query = db.from("audit_logs").select("*", { count: "exact" })
      .order("occurred_at", { ascending: false }).order("id", { ascending: false });
    if (entityType) query = query.eq("entity_type", entityType);
    if (action) query = query.eq("action", action);
    if (q) query = query.or(`entity_code.ilike.%${q}%,actor_name.ilike.%${q}%,action.ilike.%${q}%`);
    const { data, count, error } = await query.range((page - 1) * pageSize, page * pageSize - 1);
    if (error) throw new AemsError(error.code === "57014" ? "DATABASE_TIMEOUT" : "INTERNAL_ERROR", "Audit trail gagal dimuat. Silakan coba kembali.", error.code === "57014" ? 504 : 503);
    const total = count || 0;
    return NextResponse.json({
      data: data || [],
      meta: { page, page_size: pageSize, total, total_pages: Math.max(1, Math.ceil(total / pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
