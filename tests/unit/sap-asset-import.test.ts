import { describe, expect, it } from "vitest";
import { detectAssetSapColumnMap } from "@/lib/imports/excel";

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
