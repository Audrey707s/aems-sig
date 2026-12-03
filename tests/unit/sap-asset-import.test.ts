import { beforeEach, describe, expect, it } from "vitest";
import { detectAssetSapColumnMap } from "@/lib/imports/excel";
import { commitImportBatch, createAndValidateImportBatch, createAsset, getAemsState, revalidateImportBatch, resetAemsState } from "@/lib/db/store";
import { saveReference } from "@/lib/db/references";

beforeEach(() => resetAemsState());

describe("SAP FI-AA asset import header detection", () => {
  it("maps the supplied FA export headers without importing worksheet records", () => {
    const headers = [
      "Conca",
      "Asset",
      "Subnumber",
      "Depreciation key",
      "Capitalized on",
      "Ord.dep.start date",
      "Asset description",
      "Life",
      "Company Code",
      "Cost Center",
      "Location",
      "Harga Perolehan",
      "Cost Center Desc",
      "Location Description",
      "Katogori",
      "TechIdn",
    ];

    expect(detectAssetSapColumnMap(headers)).toEqual({
      company_code: "Company Code",
      sap_asset_no: "Asset",
      sap_sub_no: "Subnumber",
      capitalized_on: "Capitalized on",
      useful_life: "Life",
      name: "Asset description",
      cost_center: "Cost Center",
      acquisition_value: "Harga Perolehan",
      location_code: "Location",
      location_label: "Location Description",
      category_label: "Katogori",
      cost_center_description: "Cost Center Desc",
      description: "Cost Center Desc",
    });
  });

  it("keeps unresolved category and description columns as source candidates", () => {
    const map = detectAssetSapColumnMap([
      "Asset",
      "Asset description",
      "Katogori",
      "Cost Center Desc",
    ]);

    expect(map.category_label).toBe("Katogori");
    expect(map.cost_center_description).toBe("Cost Center Desc");
    expect(map.description).toBe("Cost Center Desc");
    expect(map.category_code).toBeUndefined();
  });

  it("continues to recognize the canonical AEMS asset template headers", () => {
    const map = detectAssetSapColumnMap([
      "company_code",
      "sap_asset_no",
      "sap_sub_no",
      "name",
      "category_code",
      "location_code",
      "cost_center",
      "acquisition_date",
      "acquisition_value",
      "description",
      "status",
    ]);

    expect(map.company_code).toBe("company_code");
    expect(map.sap_asset_no).toBe("sap_asset_no");
    expect(map.name).toBe("name");
    expect(map.category_code).toBe("category_code");
    expect(map.description).toBe("description");
  });

  it("stages capitalization, Life, cost-center, and hierarchical location values without committing assets", () => {
    const state = getAemsState();
    const actor = state.profiles.find((profile) => profile.role === "ACCOUNTING" && profile.is_active)!;
    const parentId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    state.locations.push(
      { id: parentId, code: "LOC-TUBAN", name: "Pabrik", parent_id: null, is_active: true },
      { id: childId, code: "LOC-TUBAN-2", name: "Kiln 2", parent_id: parentId, is_active: true },
    );

    const headers = [
      "Company Code",
      "Asset",
      "Subnumber",
      "Capitalized on",
      "Asset description",
      "Life",
      "Cost Center",
      "Harga Perolehan",
      "Location",
      "Location Description",
      "Katogori",
      "Cost Center Desc",
    ];
    const rawRow = {
      "Company Code": 2000,
      Asset: "TEST-ASSET-0001",
      Subnumber: "0000",
      "Capitalized on": "2026-01-31",
      "Asset description": "Test Blower Unit",
      Life: "007/000",
      "Cost Center": "CC-TEST-001",
      "Harga Perolehan": 1000000,
      Location: "",
      "Location Description": "Pabrik - Kiln 2",
      Katogori: "Test Category",
      "Cost Center Desc": "Test Cost Center Description",
    };
    const originalAssetCount = state.assets.length;
    const batch = createAndValidateImportBatch(actor, {
      import_type: "ASSET_MASTER",
      file_name: "sap-fa-sample.xlsx",
      file_sha256: crypto.randomUUID(),
      raw_rows: [rawRow],
      column_map: detectAssetSapColumnMap(headers),
      commit_mode: "PARTIAL",
      default_action: "SKIP",
    });

    const staged = batch.rows![0];
    expect(staged.validation_status).toBe("VALID");
    expect(staged.mapped_data).toMatchObject({
      company_code: 2000,
      sap_asset_no: "TEST-ASSET-0001",
      sap_sub_no: "0000",
      name: "Test Blower Unit",
      cost_center: "CC-TEST-001",
      description: "Test Cost Center Description",
      acquisition_value: 1000000,
      location_id: childId,
      attributes: {
        capitalized_on: "2026-01-31",
        useful_life: "007/000",
        sap_category_label: "Test Category",
        sap_cost_center_description: "Test Cost Center Description",
      },
    });
    expect(state.assets).toHaveLength(originalAssetCount);
  });
  it("recognizes SAP export labels and aliases for all visible AEMS asset fields", () => {
    const map = detectAssetSapColumnMap([
      "Company Code", "Asset", "Subnumber", "Capitalized on", "Life",
      "Asset Description", "Cost Center", "Harga Perolehan", "Currency",
      "Location Description", "Katogori", "Cost Center Desc", "TechIdn",
    ]);
    expect(map).toMatchObject({
      company_code: "Company Code",
      sap_asset_no: "Asset",
      sap_sub_no: "Subnumber",
      capitalized_on: "Capitalized on",
      useful_life: "Life",
      name: "Asset Description",
      cost_center: "Cost Center",
      acquisition_value: "Harga Perolehan",
      currency: "Currency",
      location_label: "Location Description",
      category_label: "Katogori",
      description: "Cost Center Desc",
     });
  });

  it("validates and commits a 16,158-row SAP asset batch without quadratic lookups", () => {
    const state = getAemsState();
    const accounting = state.profiles.find((profile) => profile.role === "ACCOUNTING" && profile.is_active)!;
    const rowCount = 16158;
    const rawRows = Array.from({length: rowCount}, (_, index) => ({
      company_code: "2000",
      sap_asset_no: `STRESS-${String(index + 1).padStart(6, "0")}`,
      sap_sub_no: "0",
      name: `Stress asset ${index + 1}`,
    }));

    const batch = createAndValidateImportBatch(accounting, {
      import_type: "ASSET_MASTER",
      file_name: "sap-16158-row-stress.xlsx",
      file_sha256: crypto.randomUUID(),
      raw_rows: rawRows,
      commit_mode: "ATOMIC",
      default_action: "SKIP",
    });

    expect(batch.total_count).toBe(rowCount);
    expect(batch.invalid_count).toBe(0);
    expect(batch.rows).toHaveLength(rowCount);

    const committed = commitImportBatch(accounting, batch.id);
    expect(committed.status).toBe("COMPLETED");
    expect(committed.inserted_count).toBe(rowCount);
    expect(state.assets.filter((asset) => asset.source_batch_id === batch.id)).toHaveLength(rowCount);
    expect(state.audit_logs.filter((entry) => entry.import_batch_id === batch.id)).toHaveLength(rowCount + 1);
  }, 30000);;

  it("automatically maps previously imported category labels when the matching master category is created", () => {
    const state = getAemsState();
    const accounting = state.profiles.find((profile) => profile.role === "ACCOUNTING" && profile.is_active)!;
    const admin = state.profiles.find((profile) => profile.role === "ADMIN" && profile.is_active)!;
    const asset = createAsset(accounting, {
      company_code: "2000",
      sap_asset_no: "TEST-PENDING-CATEGORY",
      sap_sub_no: "0000",
      name: "Test Asset Pending Category",
      attributes: { sap_category_label: "Coal Mill" },
      source_type: "EXCEL",
    });
    expect(asset.asset_category_id).toBeNull();

    const category = saveReference(admin, "asset_categories", {
      code: "CAT-COAL-MILL",
      name: "Coal Mill",
      parent_id: null,
      is_active: true,
    });

    expect(state.assets.find((item) => item.id === asset.id)?.asset_category_id).toBe(category.id);
    expect(state.audit_logs.some((entry) =>
      entry.entity_id === asset.id && entry.action === "AUTO_MAP_IMPORTED_CATEGORY"
    )).toBe(true);
  });

});


describe("SAP asset import revalidation", () => {
  it("revalidates newly-created hierarchical locations without duplicating already inserted assets", () => {
    const state = getAemsState();
    const accounting = state.profiles.find((profile) => profile.role === "ACCOUNTING" && profile.is_active)!;
    const admin = state.profiles.find((profile) => profile.role === "ADMIN" && profile.is_active)!;
    const validLocation = saveReference(admin, "locations", {
      code: "LOC-REVALIDATE-VALID", name: "Lokasi Valid Test", parent_id: null, is_active: true,
    });
    const batch = createAndValidateImportBatch(accounting, {
      import_type: "ASSET_MASTER",
      file_name: "sap-location-revalidate.xlsx",
      file_sha256: crypto.randomUUID(),
      commit_mode: "PARTIAL",
      raw_rows: [
        { company_code: "2000", sap_asset_no: "TEST-REVALIDATE-VALID", sap_sub_no: "0000", name: "Asset Valid First", location_code: validLocation.code },
        { company_code: "2000", sap_asset_no: "TEST-REVALIDATE-CHILD", sap_sub_no: "0000", name: "Asset Valid After Revalidation", location_code: "", location_label: "Tuban - Tuban 3" },
      ],
    });
    expect(batch.invalid_count).toBe(1);
    commitImportBatch(accounting, batch.id);
    expect(batch.inserted_count).toBe(1);
    expect(batch.rows?.[0].result_status).toBe("INSERTED");

    const parent = saveReference(admin, "locations", {
      code: "LOC-REVALIDATE-TUBAN", name: "Tuban", parent_id: null, is_active: true,
    });
    const child = saveReference(admin, "locations", {
      code: "LOC-REVALIDATE-TUBAN-3", name: "Tuban 3", parent_id: parent.id, is_active: true,
    });

    const refreshed = revalidateImportBatch(accounting, batch.id);
    expect(refreshed.invalid_count).toBe(0);
    expect(refreshed.rows?.[0].result_status).toBe("INSERTED");
    expect(refreshed.rows?.[1].mapped_data.location_id).toBe(child.id);
    expect(refreshed.inserted_count).toBe(1);

    commitImportBatch(accounting, batch.id);
    expect(state.assets.filter((asset) => asset.sap_asset_no === "TEST-REVALIDATE-VALID")).toHaveLength(1);
    expect(state.assets.filter((asset) => asset.sap_asset_no === "TEST-REVALIDATE-CHILD")).toHaveLength(1);
    expect(batch.inserted_count).toBe(2);
  });
});
