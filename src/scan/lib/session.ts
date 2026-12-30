// The scanner's draft session: the state and operations of one open draft.
// React components subscribe to it (getView is a useSyncExternalStore
// snapshot) and call its methods; they hold no draft state of their own.
// The pure parts live in ./sessionShared.ts.
//
// Saving (everything is a file on this computer, see core/scans.js):
// - Every document change updates the in-memory doc (always replaced, never
//   mutated, so React sees new objects), notifies subscribers, and writes the
//   draft 350 ms later. meta.pageCount and meta.coverThumb are refreshed on
//   each write.
// - Images are stored before the document mentions them, and deleted only
//   AFTER the document that stops referencing them has been written.
// - `page.w === null` means "the stored page image does not match the page's
//   settings": the page is new (just captured) or an edit is waiting to be
//   rendered. It is set to null by every edit that changes the image and set to
//   the real size only after the new image has been stored. So a page that was
//   still processing when the app closed is saved with w === null, and on
//   reopening it is simply rendered again from its photo (its photo is
//   always stored before the shot enters the document). A page whose shot is
//   missing is a broken entry and is dropped on open (repairDoc).

import { FOLD_MAX, FOLD_MIN, fullRect, normRect, outSize, pageQuad, type Rect } from "./scannerGeometry";
import {
  addStrokePoint,
  BRIGHT_MAX,
  BRIGHT_MIN,
  effectiveMargin,
  MAX_NAME_CHARS,
  nextRotation,
  rotateStrokes,
  type Cover,
  type DraftDoc,
  type DraftMeta,
  type Page,
  type ScanFilter,
  type ScanMode,
  type ScanObjectKind,
  type Shot,
  type Stroke,
} from "./scannerShared";
import { detectShot, findFold } from "./detect";
import {
  applyFilter,
  applyGamma,
  canvasFromBlob,
  composePage,
  rotateCanvas,
  samplePaper,
  thumbBlob,
  toJpeg,
  warpQuad,
} from "./imaging";
import { ScannerQuotaError, type LocalDraft, type ScannerStore } from "./store";
import { loadOpenCv, type Cv } from "./opencv";
import {
  baseKey,
  boundedWait,
  captureToast,
  clampNumber,
  cleanDraftName,
  coverThumbOrNull,
  importToastText,
  insertIndexFor,
  insertPagesAt,
  LruCache,
  marginTargets,
  movePageTo,
  newPagesFor,
  pageDims,
  removePage,
  repairDoc,
  restoreDecision,
  replaceShotPages,
  restorePage,
  roundPt,
  scanStep,
  selectionAfterRemoval,
  setEdgeScopeDoc,
  setMarginDoc,
  shotInUse,
  warpKey,
  withPage,
  type ScanStep,
} from "./sessionShared";

export const SCANNER_QUOTA_TEXT = "Your computer is out of space for scans. Free some space, then try again.";

const SAVE_FAILED_TEXT = "This scan could not be saved on this computer yet. Trying again.";

const SAVE_DEBOUNCE_MS = 350;
const SAVE_RETRY_MS = 3000;
/** Re-render delays after an edit. */
const RENDER_EDIT_MS = 500;
const RENDER_CROP_MS = 250;
const RENDER_QUICK_MS = 50; // filter, rotation
const RENDER_BRIGHT_MS = 400;
const MARGIN_THUMBS_MS = 200;
const UNDO_DELETE_MS = 6500;
/** How long a capture waits for OpenCV before detecting without it. */
const CV_WAIT_MS = 10_000;
const PAGE_JPEG_QUALITY = 0.92;
const BANDED_THUMB_QUALITY = 0.8;

export type SessionToast = { id: number; text: string; action?: "fix-crop" | "undo-delete"; pageId?: string };

export type SessionView = {
  meta: DraftMeta;
  doc: DraftDoc;
  /** Pages waiting for (or in) a render: show a spinner. */
  busyPages: Set<string>;
  /** Object URL of each page's thumbnail with its edge band. */
  thumbs: Record<string, string>;
  retakeShotId: string | null;
  /** What a new book scan asks for next; null once it is under way. */
  step: ScanStep | null;
  selectedPageId: string | null;
  /** null while OpenCV is loading, false in basic mode. */
  cvReady: boolean | null;
  lastToast: SessionToast | null;
  /** The last write of the draft failed; it is tried again until it works. */
  saveFailed: boolean;
};

/** `key` = the photo's warpKey for this page at delete time, to tell on undo whether its stored image is still right. */
type PendingDelete = { page: Page; index: number; key: string; timer: ReturnType<typeof setTimeout> };

function newId(): string {
  return crypto.randomUUID();
}

function cloneCanvas(c: HTMLCanvasElement): HTMLCanvasElement {
  const o = document.createElement("canvas");
  o.width = c.width;
  o.height = c.height;
  const x = o.getContext("2d", { willReadFrequently: true });
  if (!x) throw new Error("Canvas 2D is not available");
  x.drawImage(c, 0, 0);
  return o;
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("Could not read the image"));
    r.readAsDataURL(b);
  });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isQuota(e: unknown): boolean {
  return e instanceof ScannerQuotaError;
}

export class DraftSession {
  readonly draftId: string;
  private readonly store: ScannerStore;

  private meta: DraftMeta;
  private doc: DraftDoc;

  private readonly listeners = new Set<() => void>();
  private view!: SessionView;
  private selectedPageId: string | null = null;
  private retakeShotId: string | null = null;
  private cv: Cv | null = null;
  private cvReady: boolean | null = null;
  /** OpenCV for work: the first caller waits up to CV_WAIT_MS; after that, basic mode at once until it has loaded. */
  private readonly cvWait = boundedWait(loadOpenCv(), CV_WAIT_MS, null);
  private lastToast: SessionToast | null = null;
  private toastSeq = 0;
  private busyCache = new Set<string>();
  private busyDirty = true;
  private thumbCache: Record<string, string> = {};
  private thumbsDirty = true;

  /** closing: no new work starts; closed: nothing is written any more. */
  private closing = false;
  private closed = false;

  // persistence
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private writePending = false;
  private saveFailed = false;
  private writeChain: Promise<void> = Promise.resolve();
  private lastCover: { pageId: string | null; dataUrl: string | null };
  private coverFor: { blob: Blob; dataUrl: string } | null = null;

  // captures run one at a time
  private captureChain: Promise<void> = Promise.resolve();
  /** Captures enqueued and not yet registered (or failed): close() waits until this is 0. */
  private capturesInFlight = 0;
  /** Covers already photographed whose photo is not in the document yet: the next press is for the next step. */
  private readonly claimedCovers = new Set<Cover>();

  // rendering runs one page at a time
  private readonly renderTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly renderQueued = new Set<string>();
  private renderRunning: string | null = null;
  private renderChain: Promise<void> = Promise.resolve();
  /** Bumped by every render request; a render whose page was edited meanwhile does not store its (stale) result. */
  private readonly gens = new Map<string, number>();
  private readonly idleWaiters = new Map<string, (() => void)[]>();

  // image caches (full size photos and pages are big: keep only a few)
  private readonly shotCache = new LruCache<HTMLCanvasElement>(3);
  private readonly shotLoads = new Map<string, Promise<HTMLCanvasElement>>();
  private readonly warpCache = new LruCache<HTMLCanvasElement>(3);
  private readonly baseCache = new LruCache<HTMLCanvasElement>(4);

  // thumbnails: the stored one (no edge band) and the shown one (with band)
  private readonly rawThumbs = new Map<string, Blob>();
  private readonly thumbUrls = new Map<string, { url: string; blob: Blob }>();
  private readonly thumbTokens = new Map<string, number>();
  private marginTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly marginPending = new Set<string>();

  private pendingDeletes: PendingDelete[] = [];
  /** Photos no page uses any more, still on disk because the draft without them could not be saved yet. */
  private readonly leftShots = new Set<string>();

  private constructor(store: ScannerStore, local: LocalDraft) {
    this.store = store;
    this.draftId = local.id;
    this.meta = local.meta;
    const repaired = repairDoc(local.doc);
    this.doc = repaired.doc;
    this.lastCover = { pageId: this.doc.pages[0]?.id ?? null, dataUrl: local.meta.coverThumb };
    // Pages left unrendered (tab closed mid-processing, or an edit not rendered yet) render again from their photo.
    for (const id of repaired.needsRender) this.scheduleRender(id, 0);
    this.emit();
    void this.init(repaired.changed, repaired.orphanShots);
  }

  /** Open a draft read from the local store. Thumbnails load and unfinished pages render in the background. */
  static open(store: ScannerStore, local: LocalDraft): DraftSession {
    return new DraftSession(store, local);
  }

  // ---------------------------------------------------------- subscription

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Immutable snapshot; a new object after every visible change. */
  getView(): SessionView {
    return this.view;
  }

  private emit(): void {
    if (this.closed) return;
    if (this.busyDirty) {
      const s = new Set<string>([...this.renderTimers.keys(), ...this.renderQueued]);
      if (this.renderRunning) s.add(this.renderRunning);
      this.busyCache = s;
      this.busyDirty = false;
    }
    if (this.thumbsDirty) {
      const t: Record<string, string> = {};
      for (const [id, v] of this.thumbUrls) t[id] = v.url;
      this.thumbCache = t;
      this.thumbsDirty = false;
    }
    this.view = {
      meta: this.meta,
      doc: this.doc,
      busyPages: this.busyCache,
      thumbs: this.thumbCache,
      retakeShotId: this.retakeShotId,
      step: scanStep(this.doc, this.claimedCovers),
      selectedPageId: this.selectedPageId,
      cvReady: this.cvReady,
      lastToast: this.lastToast,
      saveFailed: this.saveFailed,
    };
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    }
  }

  /** Show a one-line message from the UI (for example "That photo could not be captured"). */
  notify(text: string): void {
    this.toast(text);
  }

  private toast(text: string, action?: SessionToast["action"], pageId?: string): void {
    this.lastToast = { id: ++this.toastSeq, text, ...(action ? { action } : {}), ...(pageId ? { pageId } : {}) };
    this.emit();
  }

  private reportError(e: unknown, what: string): void {
    if (isQuota(e)) this.toast(SCANNER_QUOTA_TEXT);
    else this.toast(`${what}: ${errorText(e)}`);
  }

  // --------------------------------------------------------------- opening

  private async init(repairedChanged: boolean, orphanShots: string[]): Promise<void> {
    void loadOpenCv().then((cv) => {
      this.cv = cv;
      this.cvReady = !!cv;
      this.emit();
    });

    if (repairedChanged) {
      this.persistSoon();
      if (orphanShots.length) {
        if (await this.flush()) for (const id of orphanShots) await this.safeDelete("shot", id);
      }
    }

    // Thumbnails of rendered pages: read from disk; one that is missing is rendered again.
    const rendered = this.doc.pages.filter((p) => p.w != null);
    const missing: string[] = [];
    const found = await Promise.all(
      rendered.map(async (p) => [p.id, await this.store.getBlob(this.draftId, "thumb", p.id).catch(() => null)] as const),
    );
    for (const [id, b] of found) {
      if (b) this.rawThumbs.set(id, b);
      else missing.push(id);
    }
    for (const [id, b] of found) if (b) await this.rebuildThumb(id);
    if (missing.length) await this.renderIfPhotoHere(missing);
  }

  // ----------------------------------------------------------- persistence

  /** A document/meta change: tell subscribers and save locally soon. */
  private touch(): void {
    this.emit();
    this.persistSoon();
  }

  private persistSoon(delay = SAVE_DEBOUNCE_MS): void {
    if (this.closed) return;
    this.writePending = true;
    // Throttle, not debounce: a burst of changes (Space held, a stream of
    // renders) must not postpone the write indefinitely; doWrite reads the
    // latest doc when it runs.
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.writeNow();
    }, delay);
  }

  private writeNow(): Promise<void> {
    this.writeChain = this.writeChain.then(() => this.doWrite()).catch(() => undefined);
    return this.writeChain;
  }

  private async doWrite(): Promise<void> {
    if (!this.writePending || this.closed) return;
    this.writePending = false;
    const doc = this.doc;
    try {
      const coverThumb = await this.coverThumb(doc);
      const meta: DraftMeta = {
        ...this.meta,
        name: cleanDraftName(this.meta.name),
        pageCount: doc.pages.length,
        coverThumb,
        updatedAt: new Date().toISOString(),
      };
      if (this.closed) return;
      await this.store.putDraft({ id: this.draftId, meta, doc });
    } catch (e) {
      const first = !this.saveFailed;
      this.saveFailed = true;
      if (first) this.toast(isQuota(e) ? SCANNER_QUOTA_TEXT : SAVE_FAILED_TEXT); // once, not at every try
      this.persistSoon(SAVE_RETRY_MS);
      return;
    }
    if (this.saveFailed) {
      this.saveFailed = false;
      this.emit();
    }
    for (const id of [...this.leftShots]) {
      if (doc.shots[id]) continue;
      this.leftShots.delete(id);
      await this.safeDelete("shot", id);
    }
  }

  /** Write any pending local change now and wait for it. False: the draft on disk is still the older one. */
  async flush(): Promise<boolean> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.writePending) await this.writeNow();
    else await this.writeChain;
    return !this.saveFailed;
  }

  private async coverThumb(doc: DraftDoc): Promise<string | null> {
    const first = doc.pages[0];
    if (!first) {
      this.lastCover = { pageId: null, dataUrl: null };
      return null;
    }
    const blob = this.thumbUrls.get(first.id)?.blob ?? this.rawThumbs.get(first.id);
    if (!blob) return this.lastCover.pageId === first.id ? this.lastCover.dataUrl : null;
    if (this.coverFor?.blob !== blob) this.coverFor = { blob, dataUrl: await blobToDataUrl(blob) };
    const dataUrl = coverThumbOrNull(this.coverFor.dataUrl);
    this.lastCover = { pageId: first.id, dataUrl };
    return dataUrl;
  }

  // ---------------------------------------------------------------- helpers

  private pageById(id: string): Page | undefined {
    return this.doc.pages.find((p) => p.id === id);
  }

  private pageNumber(id: string): number {
    return this.doc.pages.findIndex((p) => p.id === id) + 1;
  }

  private pagesOfShot(shotId: string): string[] {
    return this.doc.pages.filter((p) => p.shotId === shotId).map((p) => p.id);
  }

  private async cvForWork(): Promise<Cv | null> {
    if (this.cvReady !== null) return this.cv;
    return this.cvWait();
  }

  /**
   * Pages marked as rendered whose image is missing, but whose photo is here:
   * render them again. Returns the ids it scheduled.
   */
  private async renderIfPhotoHere(pageIds: string[]): Promise<string[]> {
    const heal: string[] = [];
    for (const id of pageIds) {
      const p = this.pageById(id);
      if (!p || p.w == null || this.closing) continue;
      const photo = await this.store.getBlob(this.draftId, "shot", p.shotId).catch(() => null);
      if (photo) heal.push(id);
    }
    if (heal.length > 0 && !this.closing) {
      this.markForRender(heal, 0);
      this.touch();
    }
    return heal;
  }

  private async safeDelete(kind: ScanObjectKind, id: string): Promise<void> {
    if (this.closed) return;
    try {
      await this.store.deleteBlob(this.draftId, kind, id);
    } catch (e) {
      console.warn("Could not delete an image", kind, id, e);
    }
  }

  /** Forget everything held in memory for pages that left the document for good. */
  private forgetPages(ids: string[]): void {
    for (const id of ids) {
      this.cancelRender(id);
      this.gens.delete(id);
      this.rawThumbs.delete(id);
      this.thumbTokens.delete(id);
      const t = this.thumbUrls.get(id);
      if (t) {
        URL.revokeObjectURL(t.url);
        this.thumbUrls.delete(id);
        this.thumbsDirty = true;
      }
    }
  }

  private forgetShot(shotId: string): void {
    this.shotCache.delete(shotId);
    for (const k of [...this.warpCache.keys()]) if (k.startsWith(`${shotId}|`)) this.warpCache.delete(k);
    for (const k of [...this.baseCache.keys()]) if (k.startsWith(`${shotId}|`)) this.baseCache.delete(k);
  }

  // -------------------------------------------------------------- capture

  /** The photo being taken now is the cover the scan asks for: returns which one, and asks for the next step at once. */
  claimCover(): Cover | null {
    const step = scanStep(this.doc, this.claimedCovers);
    if (step === null || step === "pages" || this.closing) return null;
    this.claimedCovers.add(step);
    this.emit();
    return step;
  }

  /** That cover's photo failed: ask for it again. */
  releaseCover(cover: Cover): void {
    if (this.claimedCovers.delete(cover)) this.emit();
  }

  /** The book is scanned without the cover that is asked for now. */
  skipCover(): void {
    const step = scanStep(this.doc, this.claimedCovers);
    if (step === null || step === "pages" || this.closing) return;
    this.doc = { ...this.doc, askCovers: this.doc.askCovers?.filter((c) => c !== step) };
    this.touch();
  }

  /**
   * Add a photo (camera or import). Runs through a serial queue, so pressing
   * Space repeatedly never interleaves two captures; the caller should not
   * wait for it before taking the next photo. The photo's page(s) appear at
   * once with spinners and render afterwards; the promise resolves when they
   * are rendered. A pending retake replaces that photo's pages in place.
   * Rejects (after showing the toast) with ScannerQuotaError when the disk
   * is full, so the caller can stop.
   */
  async addPhoto(blob: Blob, opts: { mode: ScanMode; bright: number; cover?: Cover | null }): Promise<void> {
    const cover = opts.cover ?? null; // from claimCover(): never a retake
    if (this.closing) throw new Error("This scan is closed.");
    const retake = cover ? null : this.retakeShotId;
    if (retake) {
      this.retakeShotId = null; // the next photo after this one is a normal capture
      this.emit();
    }
    try {
      const pages = await this.enqueueCapture(blob, opts.mode, opts.bright, retake, true, cover);
      await this.whenRendered(pages.map((p) => p.id));
    } catch (e) {
      if (retake && this.retakeShotId === null && this.doc.shots[retake] && !this.closing) {
        this.retakeShotId = retake;
        this.emit();
      }
      throw e;
    }
  }

  /** Import several files (non-images are skipped), with "Importing N photos…" / "Imported N photos" toasts. Stops at a full disk. */
  async importFiles(files: FileList | File[], opts: { mode: ScanMode; bright?: number }): Promise<void> {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length || this.closing) return;
    // One photo while a cover is asked for is that cover; several at once are the pages inside.
    const cover = list.length === 1 ? this.claimCover() : null;
    this.toast(importToastText(list.length, false));
    const ids: string[] = [];
    let ok = 0;
    for (const f of list) {
      // Leaving the draft: files not yet queued are not imported (close() waits only for queued ones).
      if (this.closing) break;
      try {
        const pages = await this.enqueueCapture(f, cover ? "sheet" : opts.mode, opts.bright ?? 0, null, false, cover);
        ids.push(...pages.map((p) => p.id));
        ok++;
      } catch (e) {
        if (isQuota(e)) throw e; // stop: the toast already says why
        // another file may still work; the toast already says what went wrong
      }
    }
    await this.whenRendered(ids);
    if (ok) this.toast(importToastText(ok, true));
  }

  private enqueueCapture(
    blob: Blob,
    mode: ScanMode,
    bright: number,
    retakeShotId: string | null,
    withToast: boolean,
    cover: Cover | null,
  ): Promise<Page[]> {
    // The set of captures close() waits for is fixed when closing starts.
    if (this.closing) return Promise.reject(new Error("This scan is closed."));
    this.capturesInFlight++;
    const registered = this.captureChain.then(() => this.registerShot(blob, mode, bright, retakeShotId, withToast, cover));
    this.captureChain = registered.then(
      () => {
        this.capturesInFlight--;
      },
      () => {
        this.capturesInFlight--;
        if (cover) this.releaseCover(cover);
      },
    );
    return registered;
  }

  private async registerShot(
    blob: Blob,
    mode: ScanMode,
    bright: number,
    retakeShotId: string | null,
    withToast: boolean,
    cover: Cover | null,
  ): Promise<Page[]> {
    // Only a disposed session refuses: close() waits for queued photos, which
    // register while closing (their pages stay unrendered, w = null, and
    // render on the next open).
    if (this.closed) throw new Error("This scan is closed.");
    const id = newId();
    const replaced = retakeShotId ? this.doc.shots[retakeShotId] : undefined;
    if (replaced?.cover) {
      // a cover stays a cover, whatever the camera is set to for the pages inside
      cover = replaced.cover;
      mode = replaced.mode;
    }
    let canvas: HTMLCanvasElement;
    let det: ReturnType<typeof detectShot>;
    try {
      const cv = await this.cvForWork();
      canvas = await canvasFromBlob(blob);
      det = detectShot(canvas, mode, cv);
      const jpeg = blob.type === "image/jpeg" ? blob : await toJpeg(canvas, 0.95);
      if (this.closed) return []; // disposed while decoding: store nothing
      // The photo is stored BEFORE the document mentions it, so a
      // stored document never points at a photo this computer doesn't have.
      await this.store.putBlob(this.draftId, "shot", id, jpeg);
    } catch (e) {
      if (isQuota(e)) {
        this.toast(SCANNER_QUOTA_TEXT);
        throw e instanceof ScannerQuotaError ? e : new ScannerQuotaError();
      }
      this.toast(`Something went wrong: ${errorText(e)}`);
      throw e;
    }
    if (this.closed) return [];

    const rect = normRect(det.rect);
    const fold = mode === "book" ? clampNumber(det.fold ?? 0.5, FOLD_MIN, FOLD_MAX) : null;
    const shot: Shot = { id, w: canvas.width, h: canvas.height, mode, rect, fold, tilt: det.tilt, detected: det.detected, auto: { rect, fold }, ...(cover ? { cover } : {}) };
    this.shotCache.set(id, canvas);

    const target =
      retakeShotId && this.doc.shots[retakeShotId] && shotInUse(retakeShotId, this.doc.pages) ? retakeShotId : null;
    const prev = target ? this.doc.pages.find((p) => p.shotId === target) : undefined;
    const filter: ScanFilter = prev?.filter ?? this.doc.filter ?? "enhanced";
    const pages = newPagesFor(id, mode, { filter, bright: clampNumber(bright, BRIGHT_MIN, BRIGHT_MAX) }, newId);

    let removed: Page[] = [];
    let dropOldShot = false;
    if (target) {
      const r = replaceShotPages(this.doc.pages, target, pages);
      removed = r.removed;
      // A deleted page still in its undo window may need the old photo: then the delete keeps it.
      dropOldShot = !shotInUse(target, this.pendingDeletes.map((d) => d.page));
      const shots = { ...this.doc.shots, [id]: shot };
      if (dropOldShot) delete shots[target];
      this.doc = { ...this.doc, shots, pages: r.pages };
      this.forgetPages(removed.map((p) => p.id));
      if (dropOldShot) this.forgetShot(target);
      this.selectedPageId = pages[0].id;
    } else {
      this.doc = {
        ...this.doc,
        shots: { ...this.doc.shots, [id]: shot },
        pages: insertPagesAt(this.doc.pages, insertIndexFor(this.doc, cover), pages),
        ...(cover ? { askCovers: this.doc.askCovers?.filter((c) => c !== cover) } : {}),
      };
      if (cover) this.claimedCovers.delete(cover);
    }
    for (const p of pages) this.scheduleRender(p.id, 0);
    this.touch();
    if (!target && withToast) {
      const t = captureToast({ mode, detected: det.detected, firstIndex: this.doc.pages.indexOf(pages[0]), cover });
      this.toast(t.text, t.action, t.action ? pages[0].id : undefined);
    }

    if (target) {
      // The document that no longer mentions the old photo is stored first.
      if (!(await this.flush())) {
        if (dropOldShot) this.leftShots.add(target);
        return pages;
      }
      for (const p of removed) {
        await this.safeDelete("page", p.id);
        await this.safeDelete("thumb", p.id);
      }
      if (dropOldShot) await this.safeDelete("shot", target);
    }
    return pages;
  }

  startRetake(pageId: string): void {
    const p = this.pageById(pageId);
    if (!p || this.closing) return;
    this.retakeShotId = p.shotId;
    this.emit();
  }

  cancelRetake(): void {
    if (this.retakeShotId === null) return;
    this.retakeShotId = null;
    this.emit();
  }

  // ----------------------------------------------------------------- crop

  /** The full-size photo (read from disk). Keeps the last 3 in memory. */
  getShotCanvas(shotId: string): Promise<HTMLCanvasElement> {
    const hit = this.shotCache.get(shotId);
    if (hit) return Promise.resolve(hit);
    let p = this.shotLoads.get(shotId);
    if (!p) {
      p = this.loadShot(shotId).finally(() => this.shotLoads.delete(shotId));
      this.shotLoads.set(shotId, p);
    }
    return p;
  }

  private async loadShot(shotId: string): Promise<HTMLCanvasElement> {
    const blob = await this.store.getBlob(this.draftId, "shot", shotId);
    if (!blob) throw new Error("This photo is missing from the draft. Retake the page.");
    const c = await canvasFromBlob(blob);
    this.shotCache.set(shotId, c);
    return c;
  }

  /** Apply a crop (on release). The photo's pages re-render 250 ms later. */
  setCrop(shotId: string, rect: Rect, fold: number | null): void {
    const shot = this.doc.shots[shotId];
    if (!shot || this.closing) return;
    const f = shot.mode === "book" ? clampNumber(fold ?? shot.fold ?? 0.5, FOLD_MIN, FOLD_MAX) : null;
    // Cropped by hand: the "Check crop" flag has done its job.
    this.updateShot({ ...shot, rect: normRect(rect), fold: f, detected: true });
  }

  /** Detect the page again. Returns whether edges were found (and says so in a toast). */
  async redetect(shotId: string): Promise<boolean> {
    if (!this.doc.shots[shotId] || this.closing) return false;
    const canvas = await this.getShotCanvas(shotId);
    const cv = await this.cvForWork();
    const shot = this.doc.shots[shotId];
    if (!shot || this.closing) return false;
    const det = detectShot(canvas, shot.mode, cv);
    const fold = shot.mode === "book" ? clampNumber(det.fold ?? shot.fold ?? 0.5, FOLD_MIN, FOLD_MAX) : null;
    this.updateShot({ ...shot, rect: normRect(det.rect), fold, tilt: det.tilt, detected: det.detected });
    this.toast(det.detected ? "Edges found" : "No edges found. Drag the corners by hand.");
    return det.detected;
  }

  useWholePhoto(shotId: string): void {
    const shot = this.doc.shots[shotId];
    if (!shot || this.closing) return;
    this.updateShot({ ...shot, rect: fullRect(shot.w, shot.h), fold: shot.mode === "book" ? 0.5 : null, tilt: 0, detected: true });
  }

  private updateShot(shot: Shot): void {
    this.doc = { ...this.doc, shots: { ...this.doc.shots, [shot.id]: shot } };
    this.markForRender(this.pagesOfShot(shot.id), RENDER_CROP_MS);
    this.touch();
  }

  /** Switch one photo between a single page and a book spread: its pages are replaced in place. */
  async setShotMode(shotId: string, mode: ScanMode): Promise<void> {
    const before = this.doc.shots[shotId];
    if (!before || before.mode === mode || this.closing) return;
    const found = mode === "book" ? findFold(await this.getShotCanvas(shotId), before.rect) : null;
    const fold = found && clampNumber(found.fold, FOLD_MIN, FOLD_MAX);
    const shot = this.doc.shots[shotId];
    if (!shot || shot.mode === mode || this.closing) return;
    const old = this.doc.pages.filter((p) => p.shotId === shotId);
    const updated: Shot = { ...shot, mode, fold, tilt: found?.tilt ?? 0 };
    if (!old.length) {
      this.doc = { ...this.doc, shots: { ...this.doc.shots, [shotId]: updated } };
      this.touch();
      return;
    }
    const pages = newPagesFor(shotId, mode, { filter: old[0].filter, bright: old[0].bright }, newId);
    const r = replaceShotPages(this.doc.pages, shotId, pages);
    this.doc = { ...this.doc, shots: { ...this.doc.shots, [shotId]: updated }, pages: r.pages };
    this.forgetPages(r.removed.map((p) => p.id));
    this.selectedPageId = pages[0].id;
    for (const p of pages) this.scheduleRender(p.id, 0);
    this.touch();
    if (!(await this.flush())) return;
    for (const p of r.removed) {
      await this.safeDelete("page", p.id);
      await this.safeDelete("thumb", p.id);
    }
  }

  // ---------------------------------------------------------------- pages

  selectPage(id: string | null): void {
    if (id !== null && !this.pageById(id)) return;
    if (this.selectedPageId === id) return;
    this.selectedPageId = id;
    this.emit();
  }

  /** Delete at once with a 6 s undo; the stored images go 6.5 s later. */
  deletePage(id: string): void {
    if (this.closing) return;
    const r = removePage(this.doc.pages, id);
    if (!r) return;
    this.cancelRender(id);
    this.doc = { ...this.doc, pages: r.pages };
    if (this.selectedPageId === id) this.selectedPageId = selectionAfterRemoval(r.pages, r.index);
    const shot = this.doc.shots[r.page.shotId];
    const entry: PendingDelete = {
      page: r.page,
      // a back cover comes back at the end, also when pages were added meanwhile
      index: shot?.cover === "back" && r.index === r.pages.length ? Infinity : r.index,
      key: shot ? warpKey(shot, r.page.side) : "",
      timer: setTimeout(() => this.expireDelete(entry), UNDO_DELETE_MS),
    };
    this.pendingDeletes.push(entry);
    this.touch();
    this.toast("Page deleted", "undo-delete", id);
  }

  /** Bring back the most recently deleted page (within its undo window). */
  undoDelete(): void {
    if (this.closing) return;
    const entry = this.pendingDeletes.pop();
    if (!entry) return;
    clearTimeout(entry.timer);
    const decision = restoreDecision(entry.page, this.doc.shots[entry.page.shotId], this.doc.pages, entry.key);
    if (decision === "drop") {
      // Its photo was removed or re-split since: carry out the delete instead.
      this.renderChain = this.renderChain.then(() => this.completeDelete(entry.page)).catch(() => undefined);
      this.toast("This page can't be brought back: its photo was changed since.");
      return;
    }
    this.doc = { ...this.doc, pages: restorePage(this.doc.pages, entry.page, entry.index) };
    // The crop changed while it was deleted, or it was never rendered: its stored image is stale.
    if (decision === "rerender" || entry.page.w == null) this.markForRender([entry.page.id], 0);
    this.lastToast = null;
    this.touch();
  }

  private expireDelete(entry: PendingDelete): void {
    const i = this.pendingDeletes.indexOf(entry);
    if (i < 0) return;
    this.pendingDeletes.splice(i, 1);
    // Through the render queue: a render of this page already running finishes first.
    this.renderChain = this.renderChain.then(() => this.completeDelete(entry.page)).catch(() => undefined);
  }

  private async completeDelete(page: Page): Promise<void> {
    if (this.closed || this.pageById(page.id)) return;
    this.forgetPages([page.id]);
    this.emit();
    await this.safeDelete("page", page.id);
    await this.safeDelete("thumb", page.id);
    const shotId = page.shotId;
    if (this.doc.shots[shotId] && !shotInUse(shotId, this.doc.pages, this.pendingDeletes.map((d) => d.page))) {
      const shots = { ...this.doc.shots };
      delete shots[shotId];
      this.doc = { ...this.doc, shots };
      this.forgetShot(shotId);
      this.touch();
      if (await this.flush()) await this.safeDelete("shot", shotId);
      else this.leftShots.add(shotId);
    }
  }

  /** Move a page so it ends up at `toIndex` in the list. */
  movePage(id: string, toIndex: number): void {
    if (this.closing) return;
    const pages = movePageTo(this.doc.pages, id, toIndex);
    if (pages === this.doc.pages || pages.every((p, i) => p === this.doc.pages[i])) return;
    this.doc = { ...this.doc, pages };
    this.touch();
  }

  // ------------------------------------------------------------- clean up

  /**
   * The page's base image: warp -> brightness -> filter -> rotation, without
   * strokes or the edge band. Cached (last 3 warps, last 4 bases); the canvas is
   * shared, so callers must not draw on it (compose onto a new canvas).
   */
  async getPageBase(pageId: string): Promise<HTMLCanvasElement> {
    const page = this.pageById(pageId);
    const shot = page && this.doc.shots[page.shotId];
    if (!page || !shot) throw new Error("This page no longer exists.");
    return this.baseFor(page, shot);
  }

  private async baseFor(page: Page, shot: Shot): Promise<HTMLCanvasElement> {
    const cv = await this.cvForWork();
    const wk = warpKey(shot, page.side);
    const bk = baseKey(wk, page, !!cv);
    const hit = this.baseCache.get(bk);
    if (hit) return hit;
    let warp = this.warpCache.get(`${wk}|${cv ? 1 : 0}`);
    if (!warp) {
      const src = await this.getShotCanvas(shot.id);
      const q = pageQuad(shot.rect, shot.mode, shot.fold, page.side, shot.tilt);
      const { W, H } = outSize(q);
      warp = warpQuad(src, q, W, H, cv);
      this.warpCache.set(`${wk}|${cv ? 1 : 0}`, warp);
    }
    let c = applyGamma(cloneCanvas(warp), page.bright);
    c = applyFilter(c, page.filter, cv);
    c = rotateCanvas(c, page.rot);
    this.baseCache.set(bk, c);
    return c;
  }

  /** Start an eraser stroke (points relative to the page). */
  addStroke(pageId: string, s: Stroke): void {
    if (!this.pageById(pageId) || this.closing) return;
    const stroke: Stroke = { pts: s.pts.map(roundPt), r: s.r, color: s.color };
    this.doc = withPage(this.doc, pageId, (p) => ({ ...p, strokes: [...p.strokes, stroke], w: null, h: null }));
    // A render already queued or running (e.g. from the previous stroke) would
    // miss part of this stroke: it must not store its result. endStroke
    // schedules the next render.
    this.gens.set(pageId, (this.gens.get(pageId) ?? 0) + 1);
    this.cancelRender(pageId);
    this.touch();
  }

  /** Extend the stroke being drawn; points closer than 0.2% of the page to the last one are skipped. */
  extendStroke(pageId: string, pt: [number, number]): void {
    const page = this.pageById(pageId);
    const last = page?.strokes[page.strokes.length - 1];
    if (!page || !last || this.closing) return;
    const copy: Stroke = { ...last, pts: last.pts.slice() };
    if (!addStrokePoint(copy, roundPt(pt))) return;
    this.doc = withPage(this.doc, pageId, (p) => ({ ...p, strokes: [...p.strokes.slice(0, -1), copy] }));
    this.emit(); // saved when the stroke ends
  }

  endStroke(pageId: string): void {
    if (!this.pageById(pageId) || this.closing) return;
    this.markForRender([pageId], RENDER_EDIT_MS);
    this.touch();
  }

  undoStroke(pageId: string): void {
    const page = this.pageById(pageId);
    if (!page || !page.strokes.length || this.closing) return;
    this.doc = withPage(this.doc, pageId, (p) => ({ ...p, strokes: p.strokes.slice(0, -1) }));
    this.markForRender([pageId], RENDER_EDIT_MS);
    this.touch();
  }

  clearStrokes(pageId: string): void {
    const page = this.pageById(pageId);
    if (!page || !page.strokes.length || this.closing) return;
    this.doc = withPage(this.doc, pageId, (p) => ({ ...p, strokes: [] }));
    this.markForRender([pageId], RENDER_EDIT_MS);
    this.touch();
  }

  /** Set the page's filter; it also becomes the draft's default for new photos. */
  setFilter(pageId: string, f: ScanFilter): void {
    const page = this.pageById(pageId);
    if (!page || this.closing) return;
    if (page.filter === f && this.doc.filter === f) return;
    this.doc = { ...withPage(this.doc, pageId, (p) => ({ ...p, filter: f })), filter: f };
    if (page.filter !== f) this.markForRender([pageId], RENDER_QUICK_MS);
    this.touch();
  }

  setPageBright(pageId: string, b: number): void {
    const page = this.pageById(pageId);
    const v = clampNumber(b, BRIGHT_MIN, BRIGHT_MAX);
    if (!page || page.bright === v || this.closing) return;
    this.doc = withPage(this.doc, pageId, (p) => ({ ...p, bright: v }));
    this.markForRender([pageId], RENDER_BRIGHT_MS);
    this.touch();
  }

  /** Rotate 90° left (-1) or right (1); the strokes turn with the page. */
  rotatePage(pageId: string, dir: 1 | -1): void {
    const page = this.pageById(pageId);
    const shot = page && this.doc.shots[page.shotId];
    if (!page || !shot || this.closing) return;
    const { w, h } = pageDims(shot, page);
    this.doc = withPage(this.doc, pageId, (p) => ({
      ...p,
      rot: nextRotation(p.rot, dir),
      strokes: rotateStrokes(p.strokes, dir, w, h).map((s) => ({ ...s, pts: s.pts.map(roundPt) })),
    }));
    this.markForRender([pageId], RENDER_QUICK_MS);
    this.touch();
  }

  /**
   * Clean-edges value (0..MARGIN_MAX) for all pages or this page. Only the
   * thumbnails are rebuilt (the band is never baked into stored pages): no
   * re-render.
   */
  setMargin(pageId: string | null, value: number, scope: "all" | "page"): void {
    if (this.closing) return;
    const doc = setMarginDoc(this.doc, pageId, value, scope);
    const changed =
      scope === "all" || pageId == null
        ? doc.margin !== this.doc.margin
        : doc.pages.find((p) => p.id === pageId)?.margin !== this.pageById(pageId)?.margin;
    if (!changed) return;
    this.doc = doc;
    this.touch();
    this.rebuildThumbsSoon(marginTargets(doc, pageId, scope));
  }

  /** "all": the page follows the draft's value again; "page": it keeps its own. */
  setEdgeScope(pageId: string, scope: "all" | "page"): void {
    const page = this.pageById(pageId);
    if (!page || this.closing) return;
    if ((scope === "all") === (page.margin == null)) return;
    this.doc = setEdgeScopeDoc(this.doc, pageId, scope);
    this.touch();
    this.rebuildThumbsSoon([pageId]);
  }

  // ---------------------------------------------------------------- draft

  rename(name: string): void {
    if (this.closing) return;
    const v = name.slice(0, MAX_NAME_CHARS);
    if (v === this.meta.name) return;
    this.meta = { ...this.meta, name: v }; // stored trimmed, "Untitled scan" if empty
    this.touch();
  }

  setCamBright(b: number): void {
    const v = clampNumber(b, BRIGHT_MIN, BRIGHT_MAX);
    if (v === this.doc.camBright || this.closing) return;
    this.doc = { ...this.doc, camBright: v };
    this.touch();
  }

  setDraftMode(mode: ScanMode): void {
    if (mode === this.meta.mode || this.closing) return;
    this.meta = { ...this.meta, mode };
    this.touch();
  }

  // --------------------------------------------------------------- export

  /** The stored page image (no edge band). Waits for a pending render; a missing image is rendered again from its photo. */
  async getPageJpeg(pageId: string): Promise<Blob> {
    if (!this.pageById(pageId)) throw new Error("This page no longer exists.");
    const stored = async () => {
      await this.whenIdle(pageId);
      return this.pageById(pageId)?.w != null ? this.store.getBlob(this.draftId, "page", pageId) : null;
    };
    let blob = await stored();
    if (!blob && this.pageById(pageId)) {
      this.markForRender([pageId], 0);
      this.touch();
      blob = await stored();
    }
    if (blob) return blob;
    if (!this.pageById(pageId)) throw new Error("This page no longer exists.");
    throw new Error(`Page ${this.pageNumber(pageId)} could not be prepared. Retake it or delete it, then export again.`);
  }

  // ---------------------------------------------------------------- close

  /**
   * Leave the draft: finish queued captures, carry out pending page deletes,
   * write the document and release memory (object URLs, canvases). Pages still
   * waiting to render are stored as unrendered and render on the next open.
   */
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    // Drain: no new capture can be enqueued now; wait until every queued one
    // has registered (and touched the doc) before the final flush and dispose.
    while (this.capturesInFlight > 0) await this.captureChain;
    for (const id of [...this.renderTimers.keys()]) this.cancelRender(id);
    if (this.marginTimer) clearTimeout(this.marginTimer);
    await this.renderChain;
    const pending = this.pendingDeletes.splice(0);
    for (const e of pending) clearTimeout(e.timer);
    for (const e of pending) await this.completeDelete(e.page);
    await this.flush();
    this.dispose();
  }

  private dispose(): void {
    this.closing = true;
    this.closed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.marginTimer) clearTimeout(this.marginTimer);
    for (const t of this.renderTimers.values()) clearTimeout(t);
    this.renderTimers.clear();
    for (const e of this.pendingDeletes) clearTimeout(e.timer);
    this.pendingDeletes = [];
    for (const { url } of this.thumbUrls.values()) URL.revokeObjectURL(url);
    this.thumbUrls.clear();
    this.rawThumbs.clear();
    this.shotCache.clear();
    this.warpCache.clear();
    this.baseCache.clear();
    for (const ws of this.idleWaiters.values()) for (const w of ws) w();
    this.idleWaiters.clear();
  }

  // ------------------------------------------------------------- rendering

  /** Mark pages as needing a render (w/h null, persisted that way) and schedule it. */
  private markForRender(ids: string[], delayMs: number): void {
    let doc = this.doc;
    for (const id of ids) doc = withPage(doc, id, (p) => (p.w == null && p.h == null ? p : { ...p, w: null, h: null }));
    this.doc = doc;
    for (const id of ids) this.scheduleRender(id, delayMs);
  }

  private scheduleRender(id: string, delayMs: number): void {
    if (this.closing) return;
    this.gens.set(id, (this.gens.get(id) ?? 0) + 1);
    const t = this.renderTimers.get(id);
    if (t) clearTimeout(t);
    this.renderTimers.set(
      id,
      setTimeout(() => {
        this.renderTimers.delete(id);
        this.queueRender(id);
      }, delayMs),
    );
    this.busyChanged();
  }

  private cancelRender(id: string): void {
    const t = this.renderTimers.get(id);
    if (!t) return;
    clearTimeout(t);
    this.renderTimers.delete(id);
    this.busyChanged();
  }

  private queueRender(id: string): void {
    if (this.renderQueued.has(id)) return;
    this.renderQueued.add(id);
    this.renderChain = this.renderChain.then(() => this.renderJob(id)).catch(() => undefined);
    this.busyChanged();
  }

  private isBusy(id: string): boolean {
    return this.renderTimers.has(id) || this.renderQueued.has(id) || this.renderRunning === id;
  }

  private busyChanged(): void {
    this.busyDirty = true;
    for (const [id, ws] of [...this.idleWaiters]) {
      if (this.isBusy(id)) continue;
      this.idleWaiters.delete(id);
      for (const w of ws) w();
    }
    this.emit();
  }

  private whenIdle(id: string): Promise<void> {
    if (!this.isBusy(id) || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const ws = this.idleWaiters.get(id) ?? [];
      ws.push(resolve);
      this.idleWaiters.set(id, ws);
    });
  }

  private async whenRendered(ids: string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.whenIdle(id)));
  }

  /**
   * Render one page: base + strokes, no edge band ->
   * JPEG 0.92 = the stored page; a 240 px thumbnail of the same; both stored;
   * then the banded thumbnail is rebuilt. The paper
   * colour is sampled once per page.
   */
  private async renderJob(id: string): Promise<void> {
    this.renderQueued.delete(id);
    this.renderRunning = id;
    try {
      const page = this.pageById(id);
      const shot = page && this.doc.shots[page.shotId];
      if (!page || !shot || this.closing || this.renderTimers.has(id)) return;
      const gen = this.gens.get(id);
      const base = await this.baseFor(page, shot);
      const paper = page.paper ?? samplePaper(base);
      const out = composePage(base, { ...page, paper }, 0);
      const [jpeg, thumb] = await Promise.all([toJpeg(out, PAGE_JPEG_QUALITY), thumbBlob(out)]);
      const stale = () => this.closing || this.gens.get(id) !== gen || !this.pageById(id);
      if (stale()) return; // edited or deleted meanwhile: a newer render (or the delete) follows
      await this.store.putBlob(this.draftId, "page", id, jpeg);
      if (stale()) return;
      await this.store.putBlob(this.draftId, "thumb", id, thumb);
      this.rawThumbs.set(id, thumb);
      if (stale()) return;
      this.doc = withPage(this.doc, id, (p) => ({ ...p, paper: p.paper ?? paper, w: out.width, h: out.height }));
      this.touch();
      void this.rebuildThumb(id);
    } catch (e) {
      const n = this.pageNumber(id);
      if (!this.closed) this.reportError(e, n > 0 ? `Page ${n} couldn't be prepared` : "A page couldn't be prepared");
    } finally {
      this.renderRunning = null;
      this.busyChanged();
    }
  }

  // ------------------------------------------------------------ thumbnails

  private rebuildThumbsSoon(ids: string[]): void {
    for (const id of ids) this.marginPending.add(id);
    if (this.marginTimer) clearTimeout(this.marginTimer);
    this.marginTimer = setTimeout(() => {
      this.marginTimer = null;
      const list = [...this.marginPending];
      this.marginPending.clear();
      void (async () => {
        for (const id of list) await this.rebuildThumb(id);
      })();
    }, MARGIN_THUMBS_MS);
  }

  /** The shown thumbnail = the stored one (no band) with the page's current edge band painted on. */
  private async rebuildThumb(id: string): Promise<void> {
    const token = (this.thumbTokens.get(id) ?? 0) + 1;
    this.thumbTokens.set(id, token);
    const raw = this.rawThumbs.get(id);
    const page = this.pageById(id);
    if (!raw || !page || this.closed) return;
    const m = effectiveMargin(page, this.doc);
    let blob = raw;
    try {
      if (m > 0) {
        const c = await canvasFromBlob(raw);
        blob = await toJpeg(composePage(c, { ...page, strokes: [] }, m), BANDED_THUMB_QUALITY);
      }
    } catch (e) {
      console.warn("Could not build a thumbnail", e);
      return;
    }
    if (this.closed || this.thumbTokens.get(id) !== token) return;
    const old = this.thumbUrls.get(id);
    if (old?.blob === blob) return;
    if (old) URL.revokeObjectURL(old.url);
    this.thumbUrls.set(id, { url: URL.createObjectURL(blob), blob });
    this.thumbsDirty = true;
    this.emit();
    if (this.doc.pages[0]?.id === id) this.persistSoon(); // the draft card's cover changed
  }
}
