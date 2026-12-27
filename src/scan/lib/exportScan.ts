// Exports a draft: one PDF, one JPEG, or a folder of JPEGs. The app's main process asks where to save and
// writes the result (core/scan-export.js); this side renders the pages.
//
// Every page goes through the same function the Clean tab shows
// (composePage on the stored page image), so the export cannot differ from the
// screen. Pages are done one at a time and each canvas is released before the
// next, because a 100-page draft would not fit in memory otherwise.

import type { ScanApi } from "../neo";
import { BUILDING_TEXT, exportPageSize, pdfPageSpec, prepareText, type ExportOptions, type PdfPageSpec } from "./exportShared";
import { canvasFromBlob, composePage, toJpeg } from "./imaging";
import { effectiveMargin, exportScale, QUALITY } from "./scannerShared";
import type { DraftSession } from "./session";
import { unwrap } from "./store";

export type ExportResult = { path: string; name: string; bytes: number };

/** What the export needs from the open draft (a DraftSession fits). */
export type ExportSource = Pick<DraftSession, "getView" | "getPageJpeg">;

function release(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

async function renderPage(session: ExportSource, pageId: string, opts: ExportOptions): Promise<{ bytes: Uint8Array; spec: PdfPageSpec }> {
  const stored = await session.getPageJpeg(pageId);
  // getPageJpeg may have waited for a render that wrote the page's paper colour and size: use the page as it is now.
  const live = session.getView();
  const page = live.doc.pages.find((p) => p.id === pageId);
  if (!page) throw new Error("A page was removed during the export. Try again.");
  const base = await canvasFromBlob(stored);
  let composed: HTMLCanvasElement | null = null;
  try {
    const k = exportScale(base.width, base.height, opts.quality);
    const { pageW, pageH } = exportPageSize(base.width, base.height, opts.quality);
    // The stored page image already has the eraser strokes in it (rendered with the page's paper colour), so the export
    // adds only the edge band; drawing the strokes again would harden their edges and could repaint "paper" strokes white.
    composed = composePage(base, { ...page, strokes: [] }, effectiveMargin(page, live.doc), k);
    release(base);
    const blob = await toJpeg(composed, QUALITY[opts.quality].q);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), spec: pdfPageSpec(pageW, pageH, opts.size) };
  } finally {
    release(base);
    if (composed) release(composed);
  }
}

/** Resolves to null when the user closes the Save window without choosing. */
export async function exportScan(
  session: ExportSource,
  opts: ExportOptions,
  onProgress: (text: string) => void,
  api: ScanApi = window.neo.scan,
): Promise<ExportResult | null> {
  // The pages and their order come from this snapshot; each page's own data is read again when its turn comes.
  const ids = session.getView().doc.pages.map((p) => p.id);
  if (ids.length === 0) throw new Error("There are no pages to export.");
  const job = unwrap(await api.exportBegin({ format: opts.format, base: opts.fileBase, pages: ids.length }));
  if (!job) return null;
  try {
    for (const [i, pageId] of ids.entries()) {
      onProgress(prepareText(i + 1, ids.length));
      const { bytes, spec } = await renderPage(session, pageId, opts);
      unwrap(await api.exportPage(job.id, bytes, spec));
    }
    onProgress(BUILDING_TEXT);
    return unwrap(await api.exportFinish(job.id));
  } catch (e) {
    await api.exportCancel(job.id);
    throw e;
  }
}
