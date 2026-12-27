import { describe, expect, it } from "vitest";
import {
  cleanFileBase,
  doneText,
  exportFileName,
  exportPageSize,
  formatBytes,
  pdfPageSpec,
  prepareText,
  qualityHelp,
  readExportPrefs,
} from "./exportShared";

describe("formatBytes", () => {
  it("uses one decimal in MB, KB for small files", () => {
    expect(formatBytes(3_565_158)).toBe("3.4 MB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(512 * 1024)).toBe("512 KB");
    expect(formatBytes(100)).toBe("1 KB");
    expect(formatBytes(0)).toBe("0 KB");
  });
});

describe("doneText / prepareText", () => {
  it("builds the progress lines", () => {
    expect(prepareText(3, 12)).toBe("Preparing page 3 of 12…");
    expect(doneText(3_565_158)).toBe("Done · about 3.4 MB");
  });
});

describe("cleanFileBase", () => {
  it("falls back to the draft name when empty", () => {
    expect(cleanFileBase("", "My scan")).toBe("My scan");
    expect(cleanFileBase("   ", "My scan")).toBe("My scan");
  });
  it("replaces characters a file name cannot hold and drops a typed extension", () => {
    expect(cleanFileBase("a/b:c", "x")).toBe("a-b-c");
    expect(cleanFileBase("Report.PDF", "x")).toBe("Report");
    expect(cleanFileBase("pics.zip", "x")).toBe("pics");
    expect(cleanFileBase("v1.2", "x")).toBe("v1.2");
    expect(cleanFileBase("Math 2.", "x")).toBe("Math 2"); // Windows refuses a trailing dot
  });
  it("never returns an empty name", () => {
    expect(cleanFileBase("", "")).toBe("scan");
    expect(cleanFileBase(".pdf", "")).toBe("scan");
  });
});

describe("exportFileName", () => {
  it("picks the extension from format and page count", () => {
    expect(exportFileName("pdf", "a", 5)).toBe("a.pdf");
    expect(exportFileName("jpeg", "a", 1)).toBe("a.jpg");
    expect(exportFileName("jpeg", "a", 2)).toBe("a"); // a folder
  });
});

describe("qualityHelp", () => {
  it("shows pixels and JPEG quality", () => {
    expect(qualityHelp("high")).toBe("Up to 3400 px · JPEG 90%");
    expect(qualityHelp("std")).toBe("Up to 2800 px · JPEG 80%");
    expect(qualityHelp("small")).toBe("Up to 1800 px · JPEG 62%");
  });
});

describe("pdfPageSpec", () => {
  const MM = 72 / 25.4;
  it("converts the mm placement to points", () => {
    const s = pdfPageSpec(2100, 2970, "a4");
    expect(s.widthPt).toBeCloseTo(210 * MM, 6);
    expect(s.heightPt).toBeCloseTo(297 * MM, 6);
    expect(s.x).toBeCloseTo(0, 6);
    expect(s.w).toBeCloseTo(210 * MM, 6);
  });
  it("landscape image gets a landscape letter page, fitted and centred", () => {
    const s = pdfPageSpec(3000, 1000, "letter");
    expect(s.widthPt).toBeCloseTo(279.4 * MM, 6);
    expect(s.heightPt).toBeCloseTo(215.9 * MM, 6);
    expect(s.w).toBeCloseTo(279.4 * MM, 6);
    expect(s.y).toBeCloseTo((s.heightPt - s.h) / 2, 6);
  });
  it("match: 300 DPI page the size of the image", () => {
    const s = pdfPageSpec(3000, 4000, "match");
    expect(s.widthPt).toBeCloseTo(720, 6);
    expect(s.heightPt).toBeCloseTo(960, 6);
    expect(s.x).toBe(0);
    expect(s.w).toBeCloseTo(720, 6);
  });
});

describe("exportPageSize", () => {
  it("scales the pixels with the quality but keeps the stored page's size for the PDF page", () => {
    // an A4 page scanned at 300 dpi
    const high = exportPageSize(2480, 3508, "high");
    const small = exportPageSize(2480, 3508, "small");
    expect(high).toEqual({ w: 2404, h: 3400, pageW: 2480, pageH: 3508 });
    expect(small.w).toBe(1273);
    expect(small.h).toBe(1800);
    expect({ pageW: small.pageW, pageH: small.pageH }).toEqual({ pageW: 2480, pageH: 3508 });
  });
  it("'Same as the scan' gives the same PDF page at every quality", () => {
    for (const q of ["high", "std", "small"] as const) {
      const { pageW, pageH } = exportPageSize(2480, 3508, q);
      const spec = pdfPageSpec(pageW, pageH, "match");
      expect(spec.widthPt).toBeCloseTo((2480 / 300) * 72, 6); // 210 mm
      expect(spec.heightPt).toBeCloseTo((3508 / 300) * 72, 6); // 297 mm
    }
  });
  it("never enlarges a small page", () => {
    expect(exportPageSize(800, 600, "high")).toEqual({ w: 800, h: 600, pageW: 800, pageH: 600 });
  });
});

describe("readExportPrefs", () => {
  const dflt = { format: "pdf", size: "a4", quality: "std" } as const;
  it("returns defaults for missing or bad data", () => {
    expect(readExportPrefs(null)).toEqual(dflt);
    expect(readExportPrefs("not json")).toEqual(dflt);
    expect(readExportPrefs('{"format":"gif","size":"x","quality":"y"}')).toEqual(dflt);
  });
  it("keeps valid values and fixes only the bad ones", () => {
    expect(readExportPrefs('{"format":"jpeg","size":"letter","quality":"high"}')).toEqual({
      format: "jpeg",
      size: "letter",
      quality: "high",
    });
    expect(readExportPrefs('{"format":"jpeg","quality":"bogus"}')).toEqual({ format: "jpeg", size: "a4", quality: "std" });
  });
});
