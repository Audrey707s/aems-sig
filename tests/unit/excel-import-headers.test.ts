import {describe, expect, it} from "vitest";
import ExcelJS from "exceljs";
import {detectAssetSapColumnMap, parseExcelBuffer} from "@/lib/imports/excel";

describe("Excel import header handling", () => {
  it("preserves a populated value when a duplicate trailing header is blank", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Data");
    sheet.addRow(["Asset", "Katogori", "Katogori"]);
    sheet.addRow(["190000000001", "Mesin", ""]);

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const parsed = await parseExcelBuffer(buffer, "duplicate-header.xlsx");

    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]["Katogori"]).toBe("Mesin");
  });

  it("prefers the correctly spelled Kategori column when both variants exist", () => {
    const map = detectAssetSapColumnMap(["Katogori", "Kategori"]);
    expect(map.category_label).toBe("Kategori");
  });
});
