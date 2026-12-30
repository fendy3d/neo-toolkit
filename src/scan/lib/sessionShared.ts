// Pure helpers for the Scanner's draft session (lib/scanner/session.ts): page
// list operations, document repair, cache keys, margins and toast wording. No
// DOM and no server imports, so they are unit-tested and safe in any bundle.

import { outSize, pageQuad } from "./scannerGeometry";
import {
  effectiveMargin,
  MARGIN_MAX,
  MAX_COVER_CHARS,
  MAX_NAME_CHARS,
  type Cover,
  type DraftDoc,
  type Page,
  type PageSide,
  type ScanFilter,
  type ScanMode,
  type Shot,
} from "./scannerShared";

// ------------------------------------------------------------------ LRU cache

/** A tiny least-recently-used map. `onEvict` runs for every entry that leaves (eviction, delete, clear). */
export class LruCache<V> {
  private readonly map = new Map<string, V>();
  constructor(
    private readonly capacity: number,
    private readonly onEvict?: (key: string, value: V) => void,
  ) {}

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as string;
      const old = this.map.get(oldest) as V;
      this.map.delete(oldest);
      this.onEvict?.(oldest, old);
    }
  }

  delete(key: string): void {
    if (!this.map.has(key)) return;
    const v = this.map.get(key) as V;
    this.map.delete(key);
    this.onEvict?.(key, v);
  }

  clear(): void {
    for (const k of [...this.map.keys()]) this.delete(k);
  }

  keys(): IterableIterator<string> {
    return this.map.keys();
  }
}

// --------------------------------------------------------- page list (pure)

/** Insert `add` at index `at`; a negative or out-of-range index appends. Never mutates. */
export function insertPagesAt(pages: Page[], at: number, add: Page[]): Page[] {
  const i = at < 0 || at > pages.length ? pages.length : at;
  return [...pages.slice(0, i), ...add, ...pages.slice(i)];
}

/**
 * Where the page(s) of a new photo go: the front cover first, the back cover last, and every other page at
 * the end but before the back cover (which is photographed second). A back cover that was dragged away from
 * the end is an ordinary page.
 */
export function insertIndexFor(doc: DraftDoc, cover: Cover | null): number {
  if (cover === "front") return 0;
  let at = doc.pages.length;
  if (cover === null) while (at > 0 && doc.shots[doc.pages[at - 1].shotId]?.cover === "back") at--;
  return at;
}

/** What a book scan asks for next. "pages": the covers are done and nothing else was photographed yet. */
export type ScanStep = Cover | "pages";

/** The step to show; `claimed` = covers already photographed whose photo is still being stored. */
export function scanStep(doc: DraftDoc, claimed: ReadonlySet<Cover>): ScanStep | null {
  if (!doc.askCovers) return null;
  const cover = doc.askCovers.find((c) => !claimed.has(c));
  if (cover) return cover;
  return doc.pages.some((p) => !doc.shots[p.shotId]?.cover) ? null : "pages";
}

/**
 * Replace every page of `shotId` with `add`, at the position of its first page
 * (a retake or a single/book switch keeps the page where it was). If the shot
 * has no page in the list, `add` is appended.
 */
export function replaceShotPages(
  pages: Page[],
  shotId: string,
  add: Page[],
): { pages: Page[]; at: number; removed: Page[] } {
  const first = pages.findIndex((p) => p.shotId === shotId);
  const removed = pages.filter((p) => p.shotId === shotId);
  const rest = pages.filter((p) => p.shotId !== shotId);
  const at = first < 0 ? rest.length : first;
  return { pages: insertPagesAt(rest, at, add), at, removed };
}

/** Move a page so it ends up at `toIndex` (clamped). Returns the same array if the page is missing. */
export function movePageTo(pages: Page[], id: string, toIndex: number): Page[] {
  const from = pages.findIndex((p) => p.id === id);
  if (from < 0) return pages;
  const rest = pages.filter((p) => p.id !== id);
  const to = Math.min(rest.length, Math.max(0, Math.round(toIndex)));
  return [...rest.slice(0, to), pages[from], ...rest.slice(to)];
}

export function removePage(pages: Page[], id: string): { pages: Page[]; page: Page; index: number } | null {
  const index = pages.findIndex((p) => p.id === id);
  if (index < 0) return null;
  return { pages: pages.filter((p) => p.id !== id), page: pages[index], index };
}

/** Put a deleted page back where it was (or at the end if the list got shorter). */
export function restorePage(pages: Page[], page: Page, index: number): Page[] {
  return insertPagesAt(pages, Math.min(index, pages.length), [page]);
}

/** Which page to select after the one at `index` was removed: the next one, else the previous, else none. */
export function selectionAfterRemoval(pagesAfter: Page[], index: number): string | null {
  return (pagesAfter[index] ?? pagesAfter[index - 1])?.id ?? null;
}

export function shotInUse(shotId: string, ...lists: Page[][]): boolean {
  return lists.some((l) => l.some((p) => p.shotId === shotId));
}

/** The page(s) a new photo gives: one for a sheet, left + right for a book spread. Not rendered yet (w/h null). */
export function newPagesFor(
  shotId: string,
  mode: ScanMode,
  init: { filter: ScanFilter; bright: number },
  makeId: () => string,
): Page[] {
  const sides: PageSide[] = mode === "book" ? ["L", "R"] : ["S"];
  return sides.map((side) => ({
    id: makeId(),
    shotId,
    side,
    filter: init.filter,
    bright: init.bright,
    rot: 0,
    strokes: [],
    margin: null,
    paper: null,
    w: null,
    h: null,
  }));
}

/**
 * Make a stored document safe to work on: pages whose shot is missing are
 * dropped (a broken entry), shots no page uses are dropped (their objects
 * should be deleted), and pages that were never rendered, or whose render was
 * interrupted (`w === null`), are listed to be rendered again from their shot.
 */
export function repairDoc(doc: DraftDoc): {
  doc: DraftDoc;
  changed: boolean;
  droppedPages: string[];
  orphanShots: string[];
  needsRender: string[];
} {
  const pages = doc.pages.filter((p) => doc.shots[p.shotId]);
  const droppedPages = doc.pages.filter((p) => !doc.shots[p.shotId]).map((p) => p.id);
  const used = new Set(pages.map((p) => p.shotId));
  const orphanShots = Object.keys(doc.shots).filter((id) => !used.has(id));
  const needsRender = pages.filter((p) => p.w == null || p.h == null).map((p) => p.id);
  const changed = droppedPages.length > 0 || orphanShots.length > 0;
  if (!changed) return { doc, changed, droppedPages, orphanShots, needsRender };
  const shots: Record<string, Shot> = {};
  for (const id of Object.keys(doc.shots)) if (used.has(id)) shots[id] = doc.shots[id];
  return { doc: { ...doc, shots, pages }, changed, droppedPages, orphanShots, needsRender };
}

/** Replace one page through `fn`, immutably. The same doc comes back if the page is missing. */
export function withPage(doc: DraftDoc, id: string, fn: (p: Page) => Page): DraftDoc {
  const i = doc.pages.findIndex((p) => p.id === id);
  if (i < 0) return doc;
  const pages = doc.pages.slice();
  pages[i] = fn(pages[i]);
  return { ...doc, pages };
}

// ------------------------------------------------------- geometry and caches

/** Pixel size of the page's base image (warp output, then rotated): known before rendering. */
export function pageDims(shot: Shot, page: Pick<Page, "side" | "rot">): { w: number; h: number } {
  const { W, H } = outSize(pageQuad(shot.rect, shot.mode, shot.fold, page.side, shot.tilt));
  return page.rot % 180 === 0 ? { w: W, h: H } : { w: H, h: W };
}

/** Cache key of a flattened (warped) page: changes whenever the crop that produces it changes. */
export function warpKey(shot: Shot, side: PageSide): string {
  const r = shot.rect;
  return `${shot.id}|${side}|${shot.mode}|${r.cx},${r.cy},${r.w},${r.h},${r.a}|${shot.fold ?? ""}|${shot.tilt ?? 0}`;
}

/** Cache key of a page's base image (warp + brightness + filter + rotation; strokes are drawn on top). */
export function baseKey(warp: string, page: Pick<Page, "bright" | "filter" | "rot">, cvReady: boolean): string {
  return `${warp}|${page.bright}|${page.filter}|${page.rot}|${cvReady ? 1 : 0}`;
}

// -------------------------------------------------------------------- margins

export function clampNumber(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

/** "all" sets the draft-wide value; "page" sets this page's own value. Clamped to [0, MARGIN_MAX]. */
export function setMarginDoc(doc: DraftDoc, pageId: string | null, value: number, scope: "all" | "page"): DraftDoc {
  const m = clampNumber(value, 0, MARGIN_MAX);
  if (scope === "all" || pageId == null) return { ...doc, margin: m };
  return withPage(doc, pageId, (p) => ({ ...p, margin: m }));
}

/** "all" drops the page's own value; "page" gives it its own copy of what it shows now. */
export function setEdgeScopeDoc(doc: DraftDoc, pageId: string, scope: "all" | "page"): DraftDoc {
  return withPage(doc, pageId, (p) => ({ ...p, margin: scope === "all" ? null : effectiveMargin(p, doc) }));
}

/** Pages whose banded thumbnail changes after a margin change. */
export function marginTargets(doc: DraftDoc, pageId: string | null, scope: "all" | "page"): string[] {
  if (scope === "page" && pageId != null) return [pageId];
  return doc.pages.filter((p) => p.margin == null).map((p) => p.id);
}

// ----------------------------------------------------------------- small bits

/** Stroke points are stored to 4 decimals (0.01% of the page), which keeps the saved document small. */
export function roundPt(pt: [number, number]): [number, number] {
  return [Math.round(pt[0] * 10000) / 10000, Math.round(pt[1] * 10000) / 10000];
}

export function cleanDraftName(name: string): string {
  return name.trim().slice(0, MAX_NAME_CHARS).trim() || "Untitled scan";
}

/** The draft card's cover: only a JPEG data URL small enough for the server to accept. */
export function coverThumbOrNull(dataUrl: string | null): string | null {
  if (!dataUrl || !dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.length > MAX_COVER_CHARS) return null;
  return dataUrl;
}

export function captureToast(o: {
  mode: ScanMode;
  detected: boolean;
  firstIndex: number;
  cover?: Cover | null;
}): { text: string; action?: "fix-crop" } {
  if (!o.detected) return { text: "Added, but no page edges were found. Fix the crop by hand.", action: "fix-crop" };
  if (o.cover) return { text: o.cover === "front" ? "Front cover added" : "Back cover added" };
  const n = o.firstIndex + 1;
  return { text: o.mode === "book" ? `Pages ${n}–${n + 1} added` : `Page ${n} added` };
}

export function importToastText(n: number, finished: boolean): string {
  const photos = `${n} photo${n === 1 ? "" : "s"}`;
  return finished ? `Imported ${photos}` : `Importing ${photos}…`;
}

// ------------------------------------------------------------------ waiting

/**
 * A wait on `p` that is capped at `ms` only once: callers before the cap share
 * one wait; once the cap has passed they get `fallback` at once (no new wait)
 * until `p` settles, and its value after that. A rejection counts as the
 * fallback. Used so a slow OpenCV load delays only the first capture.
 */
export function boundedWait<T, F>(p: Promise<T>, ms: number, fallback: F): () => Promise<T | F> {
  let settled = false;
  let value: T | F = fallback;
  let gaveUp = false;
  let first: Promise<T | F> | null = null;
  p.then(
    (v) => {
      settled = true;
      value = v;
    },
    () => {
      settled = true;
      value = fallback;
    },
  );
  return () => {
    if (settled) return Promise.resolve(value);
    if (gaveUp) return Promise.resolve(fallback);
    if (!first) {
      first = new Promise<T | F>((resolve) => {
        const t = setTimeout(() => {
          gaveUp = true;
          resolve(fallback);
        }, ms);
        p.then(
          (v) => {
            clearTimeout(t);
            resolve(v);
          },
          () => {
            clearTimeout(t);
            resolve(fallback);
          },
        );
      });
    }
    return first;
  };
}

// ------------------------------------------------------------- undo delete

/**
 * What undoing a page delete may do, given the page as it was deleted, its
 * photo now and the current page list: "restore" (nothing changed), "rerender"
 * (the crop changed: restore, but its stored image is stale) or "drop" (the
 * photo is gone, was re-split so the page's side no longer fits, or that side
 * exists again: the delete is carried out instead).
 */
export function restoreDecision(
  page: Page,
  shot: Shot | undefined,
  pages: Page[],
  warpKeyAtDelete: string,
): "restore" | "rerender" | "drop" {
  if (!shot) return "drop";
  const sideFits = shot.mode === "book" ? page.side !== "S" : page.side === "S";
  if (!sideFits) return "drop";
  if (pages.some((p) => p.shotId === page.shotId && p.side === page.side && p.id !== page.id)) return "drop";
  return warpKey(shot, page.side) === warpKeyAtDelete ? "restore" : "rerender";
}
