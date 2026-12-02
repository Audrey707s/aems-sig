import {describe, expect, it} from "vitest";
import {createInitialSeedState} from "@/lib/db/seed-data";
import {
  databaseDiff,
  flattenDatabase,
  hydrateDatabase,
  type DatabaseRows,
} from "@/lib/db/persistence";

function databaseFixture(): DatabaseRows {
  const seed = createInitialSeedState();
  return flattenDatabase(seed) as DatabaseRows;
}

describe("AEMS persistence diff", () => {
  it("does not create writes from display-only hydration fallbacks", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const afterHydrate = hydrateDatabase(structuredClone(raw));
    const after = flattenDatabase(afterHydrate);

    expect(databaseDiff(before, after)).toEqual({});
  });

  it("emits only the row that was actually changed", () => {
    const raw = databaseFixture();
    const before = flattenDatabase(hydrateDatabase(structuredClone(raw)));
    const state = hydrateDatabase(structuredClone(raw));
    state.assets[0].name = "Nama aset yang diperbarui";
    const after = flattenDatabase(state);
    const changes = databaseDiff(before, after);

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
