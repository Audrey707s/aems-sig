import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAemsPersistence } from "@/lib/db/persistence";
import { getCurrentProfile } from "@/lib/auth/session";
import { referenceKinds, saveReference } from "@/lib/db/references";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createClient } from "@supabase/supabase-js";

async function handleGET() {
  try {
    await getCurrentProfile();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const [assets, equipment, locations] = await Promise.all([
      db.from("asset_categories").select("*").order("name"),
      db.from("equipment_categories").select("*").order("name"),
      db.from("locations").select("*").order("name"),
    ]);
    const failed = [assets,equipment,locations].find(result => result.error);
    if (failed?.error) throw new AemsError("INTERNAL_ERROR", "Data master gagal dimuat. Silakan coba kembali.", 503);
    return NextResponse.json({
      data: {
        asset_categories: assets.data || [],
        equipment_categories: equipment.data || [],
        locations: locations.data || [],
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
async function handlePOST(req: NextRequest) {
  try {
    const actor = await getCurrentProfile();
    const row = z.object({
      id: z.string().uuid().optional(),
      code: z.string().trim().min(1).max(60),
      name: z.string().trim().min(2).max(150),
      parent_id: z.string().uuid().nullable(),
      is_active: z.boolean(),
    });
    const parsed = row
      .extend({
        kind: z.enum(referenceKinds),
        expected: row.required({ id: true }).optional(),
      })
      .strict()
      .safeParse(await req.json());
    if (!parsed.success)
      throw new AemsError("VALIDATION", parsed.error.issues[0].message);
    return NextResponse.json({
      data: saveReference(actor, parsed.data.kind, parsed.data),
    });
  } catch (e) {
    const f = formatErrorResponse(e);
    return NextResponse.json(f.body, { status: f.status });
  }
}
export const GET = handleGET;
export const POST = withAemsPersistence(handlePOST);
