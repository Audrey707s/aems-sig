import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { buildDashboard, readDashboardFilters } from "@/lib/dashboard";
import { pageWindow } from "@/lib/pagination";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AemsDatabaseState } from "@/lib/db/seed-data";

export const maxDuration = 30;

const ASSET_READ_PAGE_SIZE = 1000;
const ASSET_SELECT =
  "id,sap_asset_no,name,serial_no,cost_center,asset_category_id,location_id,status,deleted_at,physical_condition:attributes->>physical_condition";

/**
 * PostgREST applies a default maximum response size (commonly 1,000 rows).
 * Read every deterministic page so dashboard KPIs and charts are calculated
 * from the complete asset master, not just the first response window.
 */
async function readAllAssets(db: SupabaseClient<any, "public", "public", any, any>) {
  const first = await db
    .from("assets")
    .select(ASSET_SELECT, { count: "exact" })
    .order("id", { ascending: true })
    .range(0, ASSET_READ_PAGE_SIZE - 1);

  if (first.error) throw first.error;

  const total = first.count ?? first.data?.length ?? 0;
  const pageCount = Math.ceil(total / ASSET_READ_PAGE_SIZE);
  const remainingPages = await Promise.all(
    Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => {
      const from = (index + 1) * ASSET_READ_PAGE_SIZE;
      return db
        .from("assets")
        .select(ASSET_SELECT)
        .order("id", { ascending: true })
        .range(from, from + ASSET_READ_PAGE_SIZE - 1);
    }),
  );

  const failedPage = remainingPages.find((page) => page.error);
  if (failedPage?.error) throw failedPage.error;

  const rows = [
    ...(first.data || []),
    ...remainingPages.flatMap((page) => page.data || []),
  ];
  if (rows.length !== total) {
    throw new Error(
      `Incomplete dashboard asset read: expected ${total}, received ${rows.length}`,
    );
  }
  return rows;
}

export async function GET(req: NextRequest) {
  try {
    const actor = await getCurrentProfile();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const filters = readDashboardFilters(req.nextUrl.searchParams);
    const activityOffset = (filters.activity_page - 1) * 5;
    const [assetRows, equipmentRes, categoriesRes, locationsRes, requestsRes, logsRes, findingsRes] = await Promise.all([
      readAllAssets(db),
      db.from("equipment").select("id,equipment_no,name,serial_no,specification,status,condition,location_id,root_asset_id,deleted_at").is("deleted_at", null),
      db.from("asset_categories").select("id,name,is_active").eq("is_active", true),
      db.from("locations").select("id,name,parent_id,is_active").eq("is_active", true),
      db.from("mapping_change_requests").select("id,request_code,status,requested_by,approver_id,reason,requester_name").eq("status", "SUBMITTED"),
      (() => {
        let query = db.from("audit_logs").select("id,actor_id,occurred_at,actor_name,action,entity_code", { count: "exact" }).order("occurred_at", { ascending: false }).order("id", { ascending: false });
        if (actor.role !== "ADMIN") query = query.eq("actor_id", actor.id);
        return query.range(activityOffset, activityOffset + 4);
      })(),
      db.from("reconciliation_findings").select("id", { count: "exact", head: true }).eq("status", "OPEN"),
    ]);
    const failed = [equipmentRes,categoriesRes,locationsRes,requestsRes,logsRes,findingsRes].find(x => x.error);
    if (failed?.error) throw new AemsError("INTERNAL_ERROR", "Ringkasan dashboard gagal dimuat. Silakan coba kembali.", 503);
    const requests = requestsRes.data || [];
    const requestIds = requests.map(r => r.id);
    const itemsRes = requestIds.length
      ? await db.from("mapping_change_items").select("change_request_id,equipment_id").in("change_request_id", requestIds)
      : { data: [], error: null };
    if (itemsRes.error) throw new AemsError("INTERNAL_ERROR", "Ringkasan pengajuan mapping gagal dimuat. Silakan coba kembali.", 503);
    const itemsByRequest = new Map<string, {equipment_id:string}[]>();
    for (const item of itemsRes.data || []) {
      const rows = itemsByRequest.get(item.change_request_id) || [];
      rows.push({ equipment_id: item.equipment_id });
      itemsByRequest.set(item.change_request_id, rows);
    }
    const assets = assetRows.map(row => ({
      ...row,
      attributes: { physical_condition: row.physical_condition },
    }));
    const mappingRequests = requests.map(row => ({ ...row, items: itemsByRequest.get(row.id) || [] }));
    const partialState = {
      assets,
      equipment: equipmentRes.data || [],
      asset_categories: categoriesRes.data || [],
      locations: locationsRes.data || [],
      mapping_change_requests: mappingRequests,
      audit_logs: [],
      reconciliation_findings: [],
    } as unknown as AemsDatabaseState;
    const dashboardFilters = { ...filters, activity_page: 1 };
    const data = buildDashboard(partialState, actor, dashboardFilters);
    const activityPagination = pageWindow(logsRes.count || 0, filters.activity_page, 5);
    data.activity_pagination = activityPagination;
    data.activities = (logsRes.data || []).map(log => ({
      id: log.id,
      name: log.actor_name || "Sistem",
      action: log.action,
      code: log.entity_code,
      occurred_at: log.occurred_at,
    }));
    data.open_findings = findingsRes.count || 0;
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[AEMS_DASHBOARD_SUMMARY_FAILURE]", err);
    const formatted = formatErrorResponse(err);
    return NextResponse.json(formatted.body, { status: formatted.status });
  }
}
