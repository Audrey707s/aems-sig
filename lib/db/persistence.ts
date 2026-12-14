import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Profile } from "@/lib/types/domain";
import type { AemsDatabaseState } from "./seed-data";
import { aemsRequestState } from "./context";
import { AemsError, formatErrorResponse } from "@/lib/utils/errors";
import { getCurrentProfile } from "@/lib/auth/session";

export const PERSISTED_TABLES = [
  "profiles", "asset_categories", "equipment_categories", "locations", "assets", "equipment",
  "import_batches", "mapping_change_requests", "asset_equipment_mappings", "equipment_relationships",
  "equipment_active_parent", "equipment_spec_items", "mapping_change_items", "import_rows",
  "mapping_history", "audit_logs", "reconciliation_findings", "app_settings",
] as const;
type TableName = typeof PERSISTED_TABLES[number];
type Row = Record<string, unknown>;
export type DatabaseRows = Record<TableName, Row[]>;
export type DatabaseChanges = Partial<Record<TableName, { upsert: Row[]; remove: string[] }>>;
export interface DatabaseSnapshot { revision: number; tables: DatabaseRows }
export interface PersistenceDriver {
  read(): Promise<DatabaseSnapshot>;
  readImport?(): Promise<DatabaseSnapshot>;
  commit(revision: number, changes: DatabaseChanges, context?: {importBatchId?: string; actorId?: string}): Promise<void>;
}
const keyFor = (table: TableName) => table === "app_settings" ? "key" : table === "equipment_active_parent" ? "equipment_id" : "id";

export function changesMatchPersistedState(changes: DatabaseChanges, persisted: DatabaseRows): boolean {
  return Object.entries(changes).every(([tableName, change]) => {
    const table = tableName as TableName;
    const key = keyFor(table);
    const rows = persisted[table];
    const byId = new Map(rows.map(row => [String(row[key]), row]));
    return (change?.upsert ?? []).every(patch => {
      const actual = byId.get(String(patch[key]));
      return !!actual && Object.entries(patch).every(([field, value]) =>
        stableSerialize(actual[field]) === stableSerialize(value)
      );
    }) && (change?.remove ?? []).every(id => !byId.has(String(id)));
  });
}

// Display fallbacks must not become persisted changes when their database snapshot was null.
function withDisplayFallback<T extends Row>(row: T, key: string, value: unknown): T {
  if (row[key] == null && value != null) {
    const fallback = value;
    Object.defineProperty(row, key, {
      configurable: true,
      enumerable: false,
      get() { return fallback; },
      set(next: unknown) {
        Object.defineProperty(this, key, {
          value: next,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      },
    });
  }
  return row;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${stableSerialize(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** Reconstruct domain relationships from normalized tables, without any seed fallback. */
export function hydrateDatabase(tables: DatabaseRows): AemsDatabaseState {
  for (const table of PERSISTED_TABLES) {
    if (!Array.isArray(tables[table])) throw new AemsError("INTERNAL_ERROR", "Struktur database belum lengkap.", 503);
  }
  const profiles = tables.profiles;
  const person = (id: unknown) => profiles.find(p => p.id === id);
  const assets = tables.assets;
  const equipment: Row[] = tables.equipment.map(e => {
    const parent = tables.equipment_active_parent.find(p => p.equipment_id === e.id);
    return {...e, active_parent_kind: parent?.parent_kind ?? null, active_parent_id: parent?.parent_id ?? null};
  });
  const parentNo = (kind: unknown, id: unknown) => kind === "ASSET" ? assets.find(a => a.id === id)?.sap_asset_no ?? null : equipment.find(e => e.id === id)?.equipment_no ?? null;
  const assetNo = (id: unknown) => assets.find(a => a.id === id)?.sap_asset_no ?? null;
  const settings = Object.fromEntries(tables.app_settings.map(r => [r.key, r.value]));
  if (!settings.hierarchy || !settings.normalization || !settings.imports || !settings.security) {
    throw new AemsError("INTERNAL_ERROR", "Pengaturan database belum lengkap.", 503);
  }
  const requests: Row[] = tables.mapping_change_requests.map(r => {
    const request = {...r};
    withDisplayFallback(request, "requester_name", person(r.requested_by)?.full_name ?? "Pengguna");
    withDisplayFallback(request, "requester_role", person(r.requested_by)?.role);
    withDisplayFallback(request, "reviewer_name", person(r.reviewed_by)?.full_name ?? null);
    request.items = tables.mapping_change_items.filter(i => i.change_request_id === r.id).map(i => {
      const item = {...i};
      withDisplayFallback(item, "equipment_no", equipment.find(e => e.id === i.equipment_id)?.equipment_no);
      withDisplayFallback(item, "equipment_name", equipment.find(e => e.id === i.equipment_id)?.name);
      withDisplayFallback(item, "from_parent_no", parentNo(i.from_parent_kind, i.from_parent_id));
      withDisplayFallback(item, "to_parent_no", parentNo(i.to_parent_kind, i.to_parent_id));
      withDisplayFallback(item, "from_root_asset_no", assetNo(i.from_root_asset_id));
      withDisplayFallback(item, "to_root_asset_no", assetNo(i.to_root_asset_id));
      return item;
    });
    return request;
  });
  return {
    profiles: profiles as unknown as AemsDatabaseState["profiles"],
    asset_categories: tables.asset_categories,
    equipment_categories: tables.equipment_categories,
    locations: tables.locations,
    assets, equipment,
    asset_equipment_mappings: tables.asset_equipment_mappings,
    equipment_relationships: tables.equipment_relationships,
    equipment_active_parent: tables.equipment_active_parent,
    equipment_spec_items: tables.equipment_spec_items,
    mapping_change_requests: requests,
    mapping_history: tables.mapping_history.map(h => {
      const row = {...h};
      withDisplayFallback(row, "equipment_no", equipment.find(e => e.id === h.equipment_id)?.equipment_no);
      withDisplayFallback(row, "equipment_name", equipment.find(e => e.id === h.equipment_id)?.name);
      withDisplayFallback(row, "request_code", requests.find(r => r.id === h.change_request_id)?.request_code ?? null);
      withDisplayFallback(row, "from_parent_no", parentNo(h.from_parent_kind, h.from_parent_id));
      withDisplayFallback(row, "to_parent_no", parentNo(h.to_parent_kind, h.to_parent_id));
      withDisplayFallback(row, "from_asset_no", assetNo(h.from_asset_id));
      withDisplayFallback(row, "to_asset_no", assetNo(h.to_asset_id));
      withDisplayFallback(row, "actor_name", person(h.actor_id)?.full_name ?? "Pengguna");
      withDisplayFallback(row, "approver_name", person(h.approved_by)?.full_name ?? null);
      return row;
    }),
    import_batches: tables.import_batches.map(b => {
      const row = {...b};
      withDisplayFallback(row, "uploader_name", person(b.uploaded_by)?.full_name ?? "Pengguna");
      withDisplayFallback(row, "uploader_role", person(b.uploaded_by)?.role);
      row.rows = tables.import_rows.filter(r => r.batch_id === b.id).map(r => {
        const importRow = {...r};
        withDisplayFallback(importRow, "display_key", r.key_norm ?? "");
        return importRow;
      });
      return row;
    }),
    audit_logs: tables.audit_logs.map(a => {
      const row = {...a};
      withDisplayFallback(row, "actor_name", person(a.actor_id)?.full_name ?? "Sistem");
      withDisplayFallback(row, "entity_code", (a.entity_type === "ASSET" ? assetNo(a.entity_id) : equipment.find(e => e.id === a.entity_id)?.equipment_no) ?? null);
      return row;
    }),
    reconciliation_findings: tables.reconciliation_findings.map(f => {
      const row = {...f};
      withDisplayFallback(row, "entity_name", (f.entity_type === "ASSET" ? assets.find(a => a.id === f.entity_id)?.name : equipment.find(e => e.id === f.entity_id)?.name) ?? f.entity_code);
      withDisplayFallback(row, "resolver_name", person(f.resolved_by)?.full_name ?? null);
      return row;
    }),
    app_settings: settings,
  } as unknown as AemsDatabaseState;
}

/** Flatten only the domain fields; database-generated identities/keys stay in PostgreSQL. */
export function flattenDatabase(state: AemsDatabaseState): DatabaseRows {
  const rows: Record<string, unknown> = { ...state };
  rows.app_settings = Object.entries(state.app_settings).map(([key, value]) => ({key, value}));
  rows.mapping_change_items = state.mapping_change_requests.flatMap(r => r.items);
  rows.mapping_change_requests = state.mapping_change_requests.map(({items: _items, ...r}) => { void _items; return r; });
  rows.import_rows = state.import_batches.flatMap(b => b.rows || []);
  rows.import_batches = state.import_batches.map(({rows: _rows, ...b}) => { void _rows; return b; });
  rows.assets = state.assets.map(({asset_key_norm: _norm, ...a}) => { void _norm; return a; });
  rows.equipment = state.equipment.map(({equipment_key_norm: _norm, active_parent_kind: _kind, active_parent_id: _parent, ...e}) => { void _norm; void _kind; void _parent; return e; });
  return rows as DatabaseRows;
}

export function databaseDiff(before: DatabaseRows, after: DatabaseRows): DatabaseChanges {
  const changes: DatabaseChanges = {};
  for (const table of PERSISTED_TABLES) {
    const key = keyFor(table);
    const old = new Map(before[table].map(row => [String(row[key]), row]));
    const current = new Set(after[table].map(row => String(row[key])));
    const upsert: Row[] = [];
    for (const row of after[table]) {
      const previous = old.get(String(row[key]));
      if (!previous) {
        upsert.push(row);
        continue;
      }
      // Import row payloads contain raw_data + mapped_data JSON and dominate
      // commit size. Their status/result changes use sparse patches; keep the
      // established full-row semantics for every other domain table.
      if (table !== "import_rows") {
        if (stableSerialize(previous) !== stableSerialize(row)) upsert.push(row);
        continue;
      }
      const patch: Row = {[key]: row[key], batch_id: row.batch_id};
      let changed = false;
      for (const field of new Set([...Object.keys(previous), ...Object.keys(row)])) {
        if (field === key) continue;
        const hasNext = Object.prototype.hasOwnProperty.call(row, field);
        const nextValue = hasNext ? row[field] : null;
        if (stableSerialize(previous[field]) !== stableSerialize(nextValue)) {
          patch[field] = nextValue === undefined ? null : nextValue;
          changed = true;
        }
      }
      if (changed) upsert.push(patch);
    }
    const remove = before[table].filter(row => !current.has(String(row[key]))).map(row => String(row[key]));
    if (remove.length && table !== "equipment_active_parent") throw new AemsError("FORBIDDEN", "Data dan riwayat tidak boleh dihapus permanen.", 403);
    if (upsert.length || remove.length) changes[table] = {upsert, remove};
  }
  return changes;
}

export function supabasePersistenceDriver(): PersistenceDriver {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
  // The server-only credential is never sent to a browser or returned by an API.
  // Bound each PostgREST request so a stalled RPC cannot hold a Vercel function open.
  const requestTimeoutMs = 120_000;
  const client: SupabaseClient = createClient(url, key, {
    auth: {persistSession: false, autoRefreshToken: false},
    global: {
      fetch: (input, init) => {
        const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
        return fetch(input, {...init, signal});
      },
    },
  });

  const describeDatabaseError = (error: unknown) => {
    if (error && typeof error === "object") {
      const value = error as Record<string, unknown>;
      return {
        name: typeof value.name === "string" ? value.name : (value.cause && typeof value.cause === "object" && "name" in value.cause && typeof value.cause.name === "string" ? value.cause.name : undefined),
        code: typeof value.code === "string" ? value.code : undefined,
        message: typeof value.message === "string" ? value.message : (value.cause && typeof value.cause === "object" && "message" in value.cause && typeof value.cause.message === "string" ? value.cause.message : String(error)),
        details: typeof value.details === "string" ? value.details : undefined,
        hint: typeof value.hint === "string" ? value.hint : undefined,
        status: typeof value.status === "number" ? value.status : undefined,
      };
    }
    return {message: String(error)};
  };

  const reportDatabaseFailure = (operation: "read" | "commit", error: unknown, context?: Record<string, unknown>) => {
    const diagnostic = describeDatabaseError(error);
    // Keep the original Supabase/PostgREST message in server logs, never expose
    // service credentials, request payloads, or raw database details to clients.
    console.error("[AEMS_DATABASE_FAILURE]", {
      operation,
      ...diagnostic,
      ...context,
      occurredAt: new Date().toISOString(),
    });
    const timedOut = diagnostic.code === "57014" || diagnostic.name === "AbortError" || diagnostic.name === "TimeoutError" ||
      /timed? ?out|aborted/i.test(diagnostic.message);
    return new AemsError(
      timedOut ? "DATABASE_TIMEOUT" : "INTERNAL_ERROR",
      timedOut
        ? "Waktu tunggu database terlampaui. Silakan coba kembali."
        : operation === "read"
          ? "Database tidak dapat dibaca. Silakan coba kembali."
          : "Perubahan tidak tersimpan. Silakan coba kembali.",
      timedOut ? 504 : 503,
    );
  };

  const readSnapshot = async () => {
    const light = await client.rpc("aems_read_state_light");
    // Backward-compatible until the additive lightweight snapshot migration
    // has been applied to the database.
    if (light.error?.code === "PGRST202") return client.rpc("aems_read_state");
    return light;
  };

  const readImportSnapshot = async () => client.rpc("aems_read_import_state");

  const readTablesForChanges = async (latest: {tables: DatabaseRows}, changeSet: DatabaseChanges) => {
    const batchIds = [...new Set((changeSet.import_rows?.upsert ?? [])
      .map(row => String(row.batch_id || ""))
      .filter(Boolean))];
    if (batchIds.length) {
      const loadedRows: Row[] = [];
      for (const batchId of batchIds) {
        loadedRows.push(...await getImportBatchRowsForMutation(batchId));
      }
      latest.tables.import_rows = [
        ...latest.tables.import_rows.filter(row => !batchIds.includes(String(row.batch_id))),
        ...loadedRows,
      ];
    }
    return flattenDatabase(hydrateDatabase(latest.tables));
  };

  return {
    async readImport() {
      try {
        const {data, error} = await readImportSnapshot();
        if (error) throw reportDatabaseFailure("read", error, {strategy: "import_snapshot"});
        if (!data || !Number.isSafeInteger(data.revision)) throw reportDatabaseFailure("read", new Error("aems_read_import_state returned an invalid snapshot"));
        return data as DatabaseSnapshot;
      } catch (error) {
        if (error instanceof AemsError) throw error;
        throw reportDatabaseFailure("read", error, {strategy: "import_snapshot"});
      }
    },
    async read() {
      try {
        const {data, error} = await readSnapshot();
        if (error) throw reportDatabaseFailure("read", error);
        if (!data || !Number.isSafeInteger(data.revision)) {
          throw reportDatabaseFailure("read", new Error("aems_read_state returned an invalid snapshot"));
        }
        return data as DatabaseSnapshot;
      } catch (error) {
        if (error instanceof AemsError) throw error;
        throw reportDatabaseFailure("read", error);
      }
    },
    async commit(revision, changes, context) {
      const batchUpserts = changes.import_batches?.upsert ?? [];
      const batchRow = context?.importBatchId
        ? batchUpserts.find(row => String(row.id) === context.importBatchId)
        : undefined;
      const hasAssetImportCommit =
        !!context?.importBatchId &&
        !!context.actorId &&
        batchRow?.import_type === "ASSET_MASTER" &&
        batchRow?.commit_mode === "PARTIAL" &&
        (changes.assets?.upsert.length ?? 0) > 0 &&
        (changes.equipment?.upsert.length ?? 0) === 0;
      if (hasAssetImportCommit) {
        const {data, error} = await client.rpc("aems_commit_asset_master_batch", {
          p_batch_id: context!.importBatchId,
          p_actor_id: context!.actorId,
          p_idempotency_key: null,
        });
        if (error) throw reportDatabaseFailure("commit", error, {
          batchId: context!.importBatchId,
          strategy: "server_side_asset_master_batch",
          assetCount: changes.assets?.upsert.length ?? 0,
        });
        if (!data || typeof data !== "object") {
          throw new AemsError("INTERNAL_ERROR", "Hasil commit batch tidak valid.", 503);
        }
        return;
      }

      const applyChangeSet = async (expectedRevision: number, changeSet: DatabaseChanges) => {
        let commitError: unknown;
        try {
          const {data, error} = await client.rpc("aems_apply_changes", {p_revision: expectedRevision, p_changes: changeSet});
          if (!error) {
            const returnedRevision = Number(data);
            return Number.isSafeInteger(returnedRevision) ? returnedRevision : expectedRevision;
          }
          if (error.code === "40001") {
            throw new AemsError("VERSION_CONFLICT", "Data telah berubah oleh pengguna lain. Muat ulang sebelum menyimpan kembali.", 409);
          }
          commitError = error;
        } catch (error) {
          if (error instanceof AemsError) throw error;
          commitError = error;
        }

        const payloadBytes = new TextEncoder().encode(JSON.stringify(changeSet)).byteLength;
        const failure = reportDatabaseFailure("commit", commitError, {
          revision: expectedRevision,
          payloadBytes,
          changedTables: Object.keys(changeSet),
          changedRowCounts: Object.fromEntries(Object.entries(changeSet).map(([table, value]) => [table, (value?.upsert.length ?? 0) + (value?.remove.length ?? 0)])),
        });
        try {
          const {data: latest, error: readError} = await readSnapshot();
          if (!readError && latest?.tables && Number.isSafeInteger(latest.revision)) {
            const persisted = await readTablesForChanges(latest as {tables: DatabaseRows}, changeSet);
            if (changesMatchPersistedState(changeSet, persisted)) return Number(latest.revision);
          }
        } catch {
          // Preserve the original commit failure when verification is unavailable.
        }
        throw failure;
      };

      const stagedRows = changes.import_rows?.upsert ?? [];
      const nonRowTables = Object.keys(changes).filter(table => table !== "import_rows");
      const isStagingOnly =
        stagedRows.length > 500 &&
        (changes.import_rows?.remove.length ?? 0) === 0 &&
        nonRowTables.every(table => ["import_batches", "audit_logs"].includes(table)) &&
        (changes.assets?.upsert.length ?? 0) === 0 &&
        (changes.equipment?.upsert.length ?? 0) === 0;
      if (!isStagingOnly) {
        await applyChangeSet(revision, changes);
        return;
      }

      const batchIds = new Set(stagedRows.map(row => String(row.batch_id)));
      if (batchIds.size !== 1 || batchIds.has("undefined")) {
        throw new AemsError("INTERNAL_ERROR", "Batch staging tidak konsisten; data tidak disimpan.", 500);
      }
      const batchId = [...batchIds][0];
      let nextRevision = revision;
      const originalBatchChanges = changes.import_batches;
      const stagedBatchChanges = originalBatchChanges && {
        ...originalBatchChanges,
        upsert: originalBatchChanges.upsert.map(row =>
          String(row.id) === batchId ? {...row, status: "PARSING"} : row
        ),
      };
      const initialChanges: DatabaseChanges = {...changes};
      delete initialChanges.import_rows;
      if (stagedBatchChanges) initialChanges.import_batches = stagedBatchChanges;
      try {
        if (Object.keys(initialChanges).some(key => key !== "import_rows" && !!initialChanges[key as TableName])) {
          nextRevision = await applyChangeSet(nextRevision, initialChanges);
        }
        const chunkSize = 800;
        for (let offset = 0; offset < stagedRows.length; offset += chunkSize) {
          const rowsChunk = stagedRows.slice(offset, offset + chunkSize);
          const chunk: DatabaseChanges = {
            import_rows: {upsert: rowsChunk, remove: []},
          };
          // Unrelated user writes may advance the global revision between
          // staging chunks. Rebase this idempotent row chunk on the latest
          // revision instead of failing a valid import for an unrelated edit.
          let staged = false;
          for (let attempt = 0; attempt < 3 && !staged; attempt++) {
            try {
              const {data, error} = await client.rpc("aems_stage_import_rows", {
                p_revision: nextRevision,
                p_batch_id: batchId,
                p_rows: rowsChunk,
              });
              if (!error) {
                const returnedRevision = Number(data);
                nextRevision = Number.isSafeInteger(returnedRevision) ? returnedRevision : nextRevision;
                staged = true;
              } else if (error.code === "40001") {
                throw new AemsError("VERSION_CONFLICT", "Data telah berubah oleh pengguna lain. Muat ulang sebelum menyimpan kembali.", 409);
              } else {
                throw reportDatabaseFailure("commit", error, {batchId, strategy: "bulk_import_row_staging", offset, rowCount: rowsChunk.length});
              }
            } catch (error) {
              if (!(error instanceof AemsError) || error.code !== "VERSION_CONFLICT" || attempt === 2) throw error;
              const {data: latest, error: readError} = await readImportSnapshot();
              if (readError || !latest?.tables || !Number.isSafeInteger(latest.revision)) throw error;
              const persisted = await readTablesForChanges(latest as {tables: DatabaseRows}, chunk);
              if (changesMatchPersistedState(chunk, persisted)) {
                nextRevision = Number(latest.revision);
                staged = true;
              } else {
                nextRevision = Number(latest.revision);
              }
            }
          }
        }
        if (originalBatchChanges) {
          const finalBatch = originalBatchChanges.upsert.find(row => String(row.id) === batchId);
          if (finalBatch) {
            nextRevision = await applyChangeSet(nextRevision, {
              import_batches: {upsert: [{id: batchId, status: finalBatch.status}], remove: []},
            });
          }
        }
      } catch (error) {
        // Staging is intentionally resumable only by a fresh upload; never expose
        // a partially persisted batch as READY. Best-effort mark it FAILED.
        try {
          const {data: latest} = await readImportSnapshot();
          if (Number.isSafeInteger(latest?.revision)) {
            await client.rpc("aems_apply_changes", {
              p_revision: Number(latest.revision),
              p_changes: {import_batches: {upsert: [{id: batchId, status: "FAILED", finished_at: new Date().toISOString()}], remove: []}},
            });
          }
        } catch {
          // Keep the original failure; a batch left PARSING remains non-committable.
        }
        throw error;
      }
    },
  };
}

/** Small, direct read paths for import lists and paginated row previews.
 * They intentionally avoid hydrating the entire AEMS snapshot (which includes
 * every raw Excel row) for each page navigation.
 */
function createImportReadClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new AemsError("INTERNAL_ERROR", "Koneksi database belum dikonfigurasi.", 503);
  return createClient(url, key, {
    auth: {persistSession: false, autoRefreshToken: false},
    global: {
      fetch: (input, init) => {
        const timeoutSignal = AbortSignal.timeout(30_000);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
        return fetch(input, {...init, signal});
      },
    },
  });
}

export async function listImportBatchSummaries(userId: string, canViewAll: boolean): Promise<Row[]> {
  const client = createImportReadClient();
  let query = client.from("import_batches").select("*").order("started_at", {ascending: false});
  if (!canViewAll) query = query.eq("uploaded_by", userId);
  const {data, error} = await query;
  if (error) {
    console.error("[AEMS_IMPORT_READ_FAILURE]", {operation: "list_batches", code: error.code, message: error.message});
    throw new AemsError("INTERNAL_ERROR", "Riwayat import gagal dimuat. Silakan coba kembali.", 503);
  }
  return (data || []).map(batch => {
    const summary = {...batch};
    delete summary.rows;
    return summary as Row;
  });
}

export async function getImportBatchRowsForMutation(batchId: string): Promise<Row[]> {
  const client = createImportReadClient();
  const pageSize = 1000; // Supabase/PostgREST projects commonly cap responses at 1,000 rows.
  const first = await client
    .from("import_rows")
    .select("*", {count: "exact"})
    .eq("batch_id", batchId)
    .order("row_number", {ascending: true})
    .range(0, pageSize - 1);
  if (first.error) {
    console.error("[AEMS_IMPORT_READ_FAILURE]", {operation: "load_batch_for_mutation", code: first.error.code, message: first.error.message, batchId});
    throw new AemsError("INTERNAL_ERROR", "Data baris batch gagal dimuat. Silakan coba kembali.", 503);
  }
  const total = first.count ?? (first.data || []).length;
  const pages = Math.ceil(total / pageSize);
  const remaining = await Promise.all(Array.from({length: Math.max(0, pages - 1)}, async (_, index) => {
    const offset = (index + 1) * pageSize;
    const {data, error} = await client
      .from("import_rows")
      .select("*")
      .eq("batch_id", batchId)
      .order("row_number", {ascending: true})
      .range(offset, offset + pageSize - 1);
    if (error) {
      console.error("[AEMS_IMPORT_READ_FAILURE]", {operation: "load_batch_for_mutation_page", code: error.code, message: error.message, batchId, offset});
      throw new AemsError("INTERNAL_ERROR", "Data baris batch gagal dimuat. Silakan coba kembali.", 503);
    }
    return data || [];
  }));
  return [...(first.data || []), ...remaining.flat()] as Row[];
}

export async function getImportBatchRowsPage(
  batchId: string,
  offset: number,
  limit: number,
): Promise<{batch: Row | null; rows: Row[]; total: number}> {
  const client = createImportReadClient();
  const {data: batch, error: batchError} = await client
    .from("import_batches")
    .select("*")
    .eq("id", batchId)
    .maybeSingle();
  if (batchError) {
    console.error("[AEMS_IMPORT_READ_FAILURE]", {operation: "get_batch", code: batchError.code, message: batchError.message});
    throw new AemsError("INTERNAL_ERROR", "Detail batch import gagal dimuat. Silakan coba kembali.", 503);
  }
  if (!batch) return {batch: null, rows: [], total: 0};

  const {data: rows, count, error} = await client
    .from("import_rows")
    .select("id,batch_id,row_number,raw_data,mapped_data,display_key,key_norm,validation_status,errors,match_status,action,diff,base_row_version,result_status,result_message", {count: "exact"})
    .eq("batch_id", batchId)
    .order("row_number", {ascending: true})
    .range(offset, offset + limit - 1);
  if (error) {
    console.error("[AEMS_IMPORT_READ_FAILURE]", {operation: "get_rows_page", code: error.code, message: error.message, batchId});
    throw new AemsError("INTERNAL_ERROR", "Baris batch import gagal dimuat. Silakan coba kembali.", 503);
  }
  const batchSummary = {...batch} as Record<string, unknown>;
  delete batchSummary.rows;
  return {batch: batchSummary, rows: (rows || []) as Row[], total: count || 0};
}

/** A response is successful only after its complete database transaction commits. */
export async function runPersistedOperation<T extends Response>(
  driver: PersistenceDriver,
  operation: () => Promise<T>,
  verifiedProfile?: Profile,
  options?: {importBatchId?: string; importUpload?: boolean},
): Promise<T> {
  const snapshot = options?.importUpload && driver.readImport
    ? await driver.readImport()
    : await driver.read();
  if (options?.importBatchId) {
    const batchRows = await getImportBatchRowsForMutation(options.importBatchId);
    snapshot.tables.import_rows = [
      ...snapshot.tables.import_rows.filter(row => String(row.batch_id) !== options.importBatchId),
      ...batchRows,
    ];
  }
  const state = hydrateDatabase(snapshot.tables);
  const before = structuredClone(flattenDatabase(state));
  const profile = verifiedProfile ? state.profiles.find(p => p.id === verifiedProfile.id) : undefined;
  if (verifiedProfile && (!profile?.is_active || !profile.role)) throw new AemsError("FORBIDDEN", "Akses akun tidak tersedia.", 403);
  return aemsRequestState.run({state, profile}, async () => {
    const response = await operation();
    if (response.ok) {
      const changes = databaseDiff(before, flattenDatabase(state));
      if (Object.keys(changes).length) await driver.commit(snapshot.revision, changes, {importBatchId: options?.importBatchId, actorId: profile?.id});
    }
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  });
}

export function withAemsImportBatchPersistence<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    if (process.env.AEMS_STORAGE_MODE !== "supabase") {
      if (process.env.VERCEL_ENV === "production") return Response.json({error: {code: "INTERNAL_ERROR", message: "Penyimpanan database belum dikonfigurasi."}}, {status: 503});
      return handler(...args);
    }
    try {
      const profile = await getCurrentProfile();
      const context = args[1] as {params?: Promise<{id?: string}>} | undefined;
      const params = await context?.params;
      const importBatchId = params?.id;
      if (!importBatchId) throw new AemsError("VALIDATION", "ID batch import tidak valid.", 400);
      return await runPersistedOperation(
        supabasePersistenceDriver(),
        () => handler(...args),
        profile,
        {importBatchId},
      );
    } catch (error) {
      const formatted = formatErrorResponse(error);
      return Response.json(formatted.body, {status: formatted.status, headers: {"Cache-Control": "private, no-store"}});
    }
  };
}

export function withAemsImportUploadPersistence<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    if (process.env.AEMS_STORAGE_MODE !== "supabase") {
      if (process.env.VERCEL_ENV === "production") return Response.json({error: {code: "INTERNAL_ERROR", message: "Penyimpanan database belum dikonfigurasi."}}, {status: 503});
      return handler(...args);
    }
    try {
      const profile = await getCurrentProfile();
      return await runPersistedOperation(supabasePersistenceDriver(), () => handler(...args), profile, {importUpload: true});
    } catch (error) {
      const formatted = formatErrorResponse(error);
      return Response.json(formatted.body, {status: formatted.status, headers: {"Cache-Control": "private, no-store"}});
    }
  };
}

export function withAemsPersistence<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    if (process.env.AEMS_STORAGE_MODE !== "supabase") {
      if (process.env.VERCEL_ENV === "production") return Response.json({error: {code: "INTERNAL_ERROR", message: "Penyimpanan database belum dikonfigurasi."}}, {status: 503});
      return handler(...args);
    }
    try {
      const profile = await getCurrentProfile();
      return await runPersistedOperation(supabasePersistenceDriver(), () => handler(...args), profile);
    } catch (error) {
      const formatted = formatErrorResponse(error);
      return Response.json(formatted.body, {status: formatted.status, headers: {"Cache-Control": "private, no-store"}});
    }
  };
}
