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
    expect(parsed.rows[0]["Katogori__2"]).toBe("");
  });

  it("prefers the SAP category field that matches the AEMS category master", () => {
    const map = detectAssetSapColumnMap(["Katogori", "Kategori"]);
    expect(map.category_label).toBe("Katogori");
  });
  it("keeps a populated second duplicate header in a separate source field", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Data");
    sheet.addRow(["Asset", "Katogori", "Katogori"]);
    sheet.addRow(["190000000001", "Mesin", "443PH1 - STAGE 4"]);

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const parsed = await parseExcelBuffer(buffer, "duplicate-header.xlsx");

    expect(parsed.rows[0]["Katogori"]).toBe("Mesin");
    expect(parsed.rows[0]["Katogori__2"]).toBe("443PH1 - STAGE 4");
  });

});
