import { withAemsImportBatchPersistence } from "@/lib/db/persistence";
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
    const batchSummary = {...batch};
    delete batchSummary.rows;
    const pendingCategoryCount = (batch.rows || []).filter(row =>
      Boolean((row.mapped_data.attributes as Record<string, unknown> | undefined)?.sap_category_label) &&
      !row.mapped_data.asset_category_id
    ).length;
    return NextResponse.json({ data: batchSummary, pending_category_count: pendingCategoryCount });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const POST = withAemsImportBatchPersistence(handlePOST);
