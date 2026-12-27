// Pure helpers for the Scanner's export: text, file names, option memory and the
// PDF page maths in points. No DOM, no server imports.

import {
  exportFileBase,
  exportScale,
  pdfPagePlacement,
  QUALITY,
  type PdfSize,
  type Quality,
} from "./scannerShared";

export type ExportFormat = "pdf" | "jpeg";
export type ExportOptions = { format: ExportFormat; size: PdfSize; quality: Quality; fileBase: string };
export type ExportPrefs = { format: ExportFormat; size: PdfSize; quality: Quality };

export const EXPORT_PREFS_KEY = "scanner.export";
export const DEFAULT_EXPORT_PREFS: ExportPrefs = { format: "pdf", size: "a4", quality: "std" };

const MM_TO_PT = 72 / 25.4;

export function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : 0} KB`;
}

export function prepareText(n: number, total: number): string {
  return `Preparing page ${n} of ${total}…`;
}

export const BUILDING_TEXT = "Building file…";

export function doneText(bytes: number): string {
  return `Done · about ${formatBytes(bytes)}`;
}

/** The base name to export under: the typed name (cleaned, without a typed extension), else the draft's. */
export function cleanFileBase(typed: string, draftName: string): string {
  const stripped = typed.trim().replace(/\.(pdf|jpe?g|zip)$/i, "");
  return exportFileBase(stripped.trim() ? stripped : draftName);
}

export function exportFileName(format: ExportFormat, base: string, pageCount: number): string {
  if (format === "pdf") return `${base}.pdf`;
  return pageCount === 1 ? `${base}.jpg` : base; // several pictures go into a folder
}

export function qualityHelp(q: Quality): string {
  const { maxSide, q: jq } = QUALITY[q];
  return `Up to ${maxSide} px · JPEG ${Math.round(jq * 100)}%`;
}

export type PdfPageSpec = { widthPt: number; heightPt: number; x: number; y: number; w: number; h: number };

/** The PDF page and the image's place on it, in points. */
export function pdfPageSpec(imgW: number, imgH: number, size: PdfSize): PdfPageSpec {
  const p = pdfPagePlacement(imgW, imgH, size);
  return {
    widthPt: p.pw * MM_TO_PT,
    heightPt: p.ph * MM_TO_PT,
    x: p.x * MM_TO_PT,
    y: p.y * MM_TO_PT,
    w: p.w * MM_TO_PT,
    h: p.h * MM_TO_PT,
  };
}

/**
 * A page's export size: `w`/`h` = the pixels written at this quality (the same
 * rounding as composePage), `pageW`/`pageH` = the stored page's own pixels,
 * which place it on the PDF page. "Same as the scan" is the stored page at
 * 300 dpi, so it must not shrink when a smaller quality is picked.
 */
export function exportPageSize(
  storedW: number,
  storedH: number,
  quality: Quality,
): { w: number; h: number; pageW: number; pageH: number } {
  const k = exportScale(storedW, storedH, quality);
  return {
    w: Math.max(1, Math.round(storedW * k)),
    h: Math.max(1, Math.round(storedH * k)),
    pageW: storedW,
    pageH: storedH,
  };
}

/** Parse the remembered options; anything missing or unknown falls back to the default. */
export function readExportPrefs(raw: string | null): ExportPrefs {
  const out = { ...DEFAULT_EXPORT_PREFS };
  if (!raw) return out;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof o !== "object" || o === null) return out;
  const r = o as Record<string, unknown>;
  if (r.format === "pdf" || r.format === "jpeg") out.format = r.format;
  if (r.size === "a4" || r.size === "letter" || r.size === "match") out.size = r.size;
  if (r.quality === "high" || r.quality === "std" || r.quality === "small") out.quality = r.quality;
  return out;
}
