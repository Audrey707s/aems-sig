import { beforeEach, describe, expect, it } from "vitest";
import { detectAssetSapColumnMap } from "@/lib/imports/excel";
import { createAndValidateImportBatch, getAemsState, resetAemsState } from "@/lib/db/store";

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
    expect(map.category_code).toBeUndefined();
    expect(map.description).toBeUndefined();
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
