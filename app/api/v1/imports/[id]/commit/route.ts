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
      const rowDecisions = Object.fromEntries(
        (Array.isArray(body.decisions) ? body.decisions : [])
          .map((decision: {row_number?: number; action?: "SKIP" | "REPLACE"}) => {
            const row = batch.rows?.find(item => item.row_number === decision.row_number);
            return row && decision.action ? [row.id, decision.action] : null;
          })
          .filter((entry): entry is [string, "SKIP" | "REPLACE"] => entry !== null),
      );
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

export const POST = withAemsImportBatchPersistence(handlePOST);
