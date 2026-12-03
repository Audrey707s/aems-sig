import {describe, expect, it} from "vitest";
import {
  isEmptyLocationPlaceholder,
  normalizeCategoryLabel,
  normalizeLocationPath,
} from "@/lib/utils/normalize";

describe("SAP location normalization", () => {
  it("strips a trailing bracketed source annotation", () => {
    expect(
      normalizeLocationPath("Surabaya - Rumah pompa & dinas [Sesuai Data Data Eq]"),
    ).toBe(normalizeLocationPath("Surabaya - Rumah pompa & dinas"));
  });

  it("normalizes hierarchical separators and whitespace", () => {
    expect(normalizeLocationPath("Tuban – Tuban 3")).toBe("TUBAN-TUBAN3");
  });

  it("treats the SAP zero placeholder as an empty location", () => {
    expect(isEmptyLocationPlaceholder(0)).toBe(true);
    expect(isEmptyLocationPlaceholder("0")).toBe(true);
    expect(isEmptyLocationPlaceholder("")).toBe(true);
    expect(isEmptyLocationPlaceholder("Tuban - Tuban 3")).toBe(false);
  });
  it("matches category names across ampersand, punctuation, and 'dan' variants", () => {
    expect(normalizeCategoryLabel("Mesin&Peralatan&Perlengkapan")).toBe(
      normalizeCategoryLabel("Mesin, Peralatan, dan Perlengkapan"),
    );
    expect(normalizeCategoryLabel("Bangunan&Prasarana")).toBe(
      normalizeCategoryLabel("Bangunan & Prasarana"),
    );
  });

});
