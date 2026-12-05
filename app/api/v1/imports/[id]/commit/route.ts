import { withAemsImportBatchPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { commitImportBatch, getAemsState, updateImportBatchDecisions } from "@/lib/db/store";
import { formatErrorResponse } from "@/lib/utils/errors";

async function handlePOST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const idempotencyKey =
      req.headers.get("Idempotency-Key") || undefined;
    const body = await req.json().catch(() => ({}));
    const batch = getAemsState().import_batches.find(item => item.id === id);
    if (batch && (body.decisions?.length || body.commit_mode || body.default_duplicate_action)) {
      const rowDecisions: Record<string, "SKIP" | "REPLACE"> = {};
      for (const decision of (Array.isArray(body.decisions) ? body.decisions : []) as Array<{row_number?: number; action?: "SKIP" | "REPLACE"}>) {
        const row = batch.rows?.find(item => item.row_number === decision.row_number);
        if (row && (decision.action === "SKIP" || decision.action === "REPLACE")) {
          rowDecisions[row.id] = decision.action;
        }
      }
      updateImportBatchDecisions(profile, id, {
        global_duplicate_action: body.default_duplicate_action,
        row_decisions: rowDecisions,
        commit_mode: body.commit_mode,
      });
    }
    const committed = commitImportBatch(profile, id, idempotencyKey);
    const batchSummary = {...committed};
    delete batchSummary.rows;
    return NextResponse.json({ data: batchSummary });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

// Large imports run in one database transaction; keep the route alive long enough
// for the bounded 50s PostgreSQL commit timeout to complete.
export const maxDuration = 60;

export const POST = withAemsImportBatchPersistence(handlePOST);
