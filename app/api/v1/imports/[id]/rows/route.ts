import { withAemsPersistence } from "@/lib/db/persistence";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { getAemsState } from "@/lib/db/store";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { hasPermission } from "@/lib/permissions/rbac";

async function handleGET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const profile = await getCurrentProfile();
    const { id } = await context.params;
    const state = getAemsState();
    const batch = state.import_batches.find((b) => b.id === id);
    if (!batch) {
      throw new AemsError("NOT_FOUND", "Batch import tidak ditemukan.", 404);
    }
    if (
      batch.uploaded_by !== profile.id &&
      !hasPermission(profile, "import:view_all")
    ) {
      throw new AemsError("FORBIDDEN", "Akses ditolak ke batch import pengguna lain.", 403);
    }

    const rows = batch.rows || [];
    const url = new URL(_req.url);
    const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get("page_size") || "100", 10) || 100));
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const {rows: _batchRows, ...batchSummary} = batch;
    const pendingCategoryCount = rows.filter(row =>
      Boolean((row.mapped_data.attributes as Record<string, unknown> | undefined)?.sap_category_label) &&
      !row.mapped_data.asset_category_id
    ).length;

    return NextResponse.json({
      data: batchSummary,
      rows: rows.slice((safePage - 1) * pageSize, safePage * pageSize),
      pending_category_count: pendingCategoryCount,
      pagination: {page: safePage, page_size: pageSize, total, total_pages: totalPages},
    });
  } catch (err) {
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}

export const GET = withAemsPersistence(handleGET);
