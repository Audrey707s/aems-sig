import { getImportBatchRowsPage } from "@/lib/db/persistence";
import { getAemsState } from "@/lib/db/store";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { hasPermission } from "@/lib/permissions/rbac";

async function handleGET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const url = new URL(_req.url);
    const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("page_size") || "100", 10) || 100));
    let result: {batch: Record<string, unknown> | null; rows: Record<string, unknown>[]; total: number};
    if (process.env.AEMS_STORAGE_MODE === "supabase") {
      result = await getImportBatchRowsPage(id, (page - 1) * pageSize, pageSize);
    } else {
      const localBatch = getAemsState().import_batches.find(item => item.id === id);
      if (!localBatch) result = {batch: null, rows: [], total: 0};
      else {
        const {rows: localRows = [], ...batchSummary} = localBatch;
        result = {
          batch: batchSummary as unknown as Record<string, unknown>,
          rows: localRows.slice((page - 1) * pageSize, page * pageSize) as unknown as Record<string, unknown>[],
          total: localRows.length,
        };
      }
    }
    const batch = result.batch;
    if (!batch) {
      throw new AemsError("NOT_FOUND", "Batch import tidak ditemukan.", 404);
    }
    if (
      batch.uploaded_by !== profile.id &&
      !hasPermission(profile, "import:view_all")
    ) {
      throw new AemsError("FORBIDDEN", "Akses ditolak ke batch import pengguna lain.", 403);
    }
    const totalPages = Math.max(1, Math.ceil(result.total / pageSize));
    const safePage = Math.min(page, totalPages);
    const pageResult = safePage === page
      ? result
      : await getImportBatchRowsPage(id, (safePage - 1) * pageSize, pageSize);

    return NextResponse.json({
      data: batch,
      rows: pageResult.rows,
      pagination: {page: safePage, page_size: pageSize, total: result.total, total_pages: totalPages},
    }, {headers: {"Cache-Control": "private, no-store"}});
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = handleGET;
