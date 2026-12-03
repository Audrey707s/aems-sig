import {describe, expect, it} from "vitest";
import {createInitialSeedState} from "@/lib/db/seed-data";
import {
  changesMatchPersistedState,
  databaseDiff,
  flattenDatabase,
  hydrateDatabase,
  type DatabaseRows,
} from "@/lib/db/persistence";

function databaseFixture(): DatabaseRows {
  const raw = flattenDatabase(createInitialSeedState()) as DatabaseRows;
  raw.mapping_history[0].actor_name = null;
  raw.audit_logs[0].actor_name = null;
  raw.mapping_change_requests[0].requester_name = null;
  raw.mapping_change_items[0].equipment_no = null;
  raw.reconciliation_findings[0].entity_name = null;
  return raw;
}

describe("AEMS persistence diff", () => {
  it("does not create writes from display-only hydration fallbacks", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const after = flattenDatabase(hydrateDatabase(structuredClone(raw)));

    expect(databaseDiff(before, after)).toEqual({});
  });

  it("persists an explicit edit to a field that was initially a display fallback", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const state = hydrateDatabase(structuredClone(raw));
    state.mapping_history[0].actor_name = "Nama aktor diperbarui";
    const changes = databaseDiff(before, flattenDatabase(state));

    expect(Object.keys(changes)).toEqual(["mapping_history"]);
    expect(changes.mapping_history?.upsert).toHaveLength(1);
    expect(changes.mapping_history?.upsert[0].actor_name).toBe("Nama aktor diperbarui");
  });

  it("emits only the row that was actually changed", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const state = hydrateDatabase(structuredClone(raw));
    state.assets[0].name = "Nama aset yang diperbarui";
    const changes = databaseDiff(before, flattenDatabase(state));

    expect(Object.keys(changes)).toEqual(["assets"]);
    expect(changes.assets?.upsert).toHaveLength(1);
    expect(changes.assets?.upsert[0].id).toBe(state.assets[0].id);
    expect(changes.assets?.remove).toEqual([]);
  });

  it("compares nested JSON objects independently of property insertion order", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const after = structuredClone(before);
    const asset = after.assets[0];
    asset.attributes = {second: 2, first: 1};
    const original = before.assets.find(row => row.id === asset.id)!;
    original.attributes = {first: 1, second: 2};

    expect(databaseDiff(before, after)).toEqual({});
  });
  it("uses sparse patches for import result updates without resending workbook payloads", () => {
    const before = databaseFixture();
    before.import_rows.push({
      id: "60000000-0000-4000-8000-000000000001",
      batch_id: "60000000-0000-4000-8000-000000000002",
      row_number: 2,
      raw_data: {SAP: "123", description: "large source payload"},
      mapped_data: {sap_asset_no: "123", name: "Asset"},
      key_norm: "MAIN::123::0000",
      validation_status: "VALID",
      errors: [],
      match_status: "NEW",
      action: "INSERT",
      diff: null,
      base_row_version: null,
      result_status: null,
      result_message: null,
    });
    const after = structuredClone(before);
    after.import_rows[0].result_status = "INSERTED";
    after.import_rows[0].result_message = "Berhasil ditambahkan";

    const changes = databaseDiff(before, after);
    const patch = changes.import_rows?.upsert[0];

    expect(patch).toEqual({
      id: "60000000-0000-4000-8000-000000000001",
      batch_id: "60000000-0000-4000-8000-000000000002",
      result_status: "INSERTED",
      result_message: "Berhasil ditambahkan",
    });
    expect(changesMatchPersistedState(changes, after)).toBe(true);
    const stale = structuredClone(after);
    stale.import_rows[0].result_status = null;
    expect(changesMatchPersistedState(changes, stale)).toBe(false);
  });

  it("recognizes a commit after an ambiguous network response only when every row matches", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const state = hydrateDatabase(structuredClone(raw));
    state.assets[0].name = "Nama aset yang diperbarui";
    const changes = databaseDiff(before, flattenDatabase(state));
    const persisted = flattenDatabase(state);

    expect(changesMatchPersistedState(changes, persisted)).toBe(true);

    const staleState = structuredClone(persisted);
    staleState.assets[0].name = "Nama lama";
    expect(changesMatchPersistedState(changes, staleState)).toBe(false);
  });

  it("does not treat a partially applied change set as a successful commit", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const state = hydrateDatabase(structuredClone(raw));
    state.assets[0].name = "Nama aset baru";
    state.locations[0].name = "Lokasi baru";
    const changes = databaseDiff(before, flattenDatabase(state));
    const partiallyPersisted = flattenDatabase(structuredClone(hydrateDatabase(structuredClone(raw))));
    partiallyPersisted.assets[0].name = "Nama aset baru";

    expect(changesMatchPersistedState(changes, partiallyPersisted)).toBe(false);
  });

});
