import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createClient } from "@supabase/supabase-js";

export async function GET() {
  try {
    await getCurrentProfile();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.from("profiles")
      .select("id,full_name,role,account_level,manager_id,is_active")
      .not("role", "is", null).eq("is_active", true).order("full_name");
    if (error) throw new AemsError("INTERNAL_ERROR", "Data organisasi gagal dimuat. Silakan coba kembali.", 503);
    return NextResponse.json({ data: (data || []).map(p => ({ ...p, account_level: p.account_level || "STAFF", manager_id: p.manager_id || null })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
