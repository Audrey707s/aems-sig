import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { revalidateImportBatch } from "@/lib/db/store";
import { formatErrorResponse } from "@/lib/utils/errors";

async function handlePOST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const batch = revalidateImportBatch(profile, id);
    const {rows: _rows, ...batchSummary} = batch;
    return NextResponse.json({ data: batchSummary });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const POST = withAemsPersistence(handlePOST);
