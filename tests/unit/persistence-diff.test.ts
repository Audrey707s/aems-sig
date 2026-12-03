import {describe, expect, it} from "vitest";
import {createInitialSeedState} from "@/lib/db/seed-data";
import {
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
});
