import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { submitMappingRequest } from "@/lib/db/store";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createMappingRequestSchema } from "@/lib/utils/schemas";
import { createClient } from "@supabase/supabase-js";

async function handleGET(req: NextRequest) {
  try {
    const profile = await getCurrentProfile();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const sp = req.nextUrl.searchParams;
    const scope = sp.get("scope") || "";
    const status = sp.get("status") || "";
    let query = db.from("mapping_change_requests").select("*").order("created_at", { ascending: false });
    if (scope === "mine") query = query.eq("requested_by", profile.id);
    else if (profile.role !== "ADMIN") {
      query = query.or(profile.account_level === "MANAGER"
        ? `requested_by.eq.${profile.id},approver_id.eq.${profile.id}`
        : `requested_by.eq.${profile.id}`);
    }
    if (status) query = query.eq("status", status);
    const { data: requests, error } = await query;
    if (error) throw new AemsError("INTERNAL_ERROR", "Pengajuan mapping gagal dimuat. Silakan coba kembali.", 503);
    const ids = (requests || []).map(r => r.id);
    let items: Record<string, unknown>[] = [];
    if (ids.length) {
      const result = await db.from("mapping_change_items").select("*").in("change_request_id", ids);
      if (result.error) throw new AemsError("INTERNAL_ERROR", "Detail pengajuan mapping gagal dimuat. Silakan coba kembali.", 503);
      items = (result.data || []) as Record<string, unknown>[];
    }
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const item of items) {
      const id = String(item.change_request_id);
      const list = grouped.get(id) || [];
      list.push(item);
      grouped.set(id, list);
    }
    return NextResponse.json({
      data: (requests || []).map(request => ({ ...request, items: grouped.get(request.id) || [] })),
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
    const parsed = createMappingRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AemsError("VALIDATION", parsed.error.issues.map((i) => i.message).join("; "), 400);
    }
    const created = submitMappingRequest(profile, parsed.data);
    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = handleGET;
export const POST = withAemsPersistence(handlePOST);
