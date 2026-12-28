import type { ExportFormat, PdfPageSpec } from "./lib/exportShared";
import type { DraftMeta, ScanObjectKind } from "./lib/scannerShared";
import type { LocalDraft } from "./lib/store";

/** What every scanner call to the app's main process answers (electron/scan.js). */
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };

export type DraftList = {
  drafts: { id: string; meta: DraftMeta; bytes: number }[];
  /** Drafts whose files could not be read. */
  damaged: string[];
  bytes: number;
};

export interface ScanApi {
  list(): Promise<Reply<DraftList>>;
  get(id: string): Promise<Reply<LocalDraft | null>>;
  put(d: LocalDraft): Promise<Reply<void>>;
  remove(id: string): Promise<Reply<void>>;
  getImage(draftId: string, kind: ScanObjectKind, id: string): Promise<Reply<Uint8Array | null>>;
  putImage(draftId: string, kind: ScanObjectKind, id: string, bytes: Uint8Array): Promise<Reply<void>>;
  removeImage(draftId: string, kind: ScanObjectKind, id: string): Promise<Reply<void>>;
  openFolder(id: string): Promise<Reply<void>>;
  /** Asks where to save. null = the user cancelled. */
  exportBegin(o: { format: ExportFormat; base: string; pages: number }): Promise<Reply<{ id: string } | null>>;
  exportPage(id: string, bytes: Uint8Array, spec: PdfPageSpec): Promise<Reply<void>>;
  exportFinish(id: string): Promise<Reply<{ path: string; name: string; bytes: number }>>;
  exportCancel(id: string): Promise<Reply<void>>;
  /** Asks macOS for the camera the first time. */
  camera(): Promise<Reply<"granted" | "denied">>;
  cameraSettings(): Promise<Reply<void>>;
  /** Tells the app a draft is open, so it waits for it before closing. */
  setOpen(open: boolean): void;
  /** The scanner's foot pedal: "ready" and "lost" as the scanner comes and goes, "press" once per step. Returns an unsubscribe function. */
  onPedal(fn: (what: "ready" | "press" | "lost") => void): () => void;
  /** The app is about to close: finish what is running. Returns an unsubscribe function. */
  onClosing(fn: () => Promise<void>): () => void;
}

declare global {
  interface Window {
    neo: { scan: ScanApi; reveal(path: string): Promise<void>; platform: string };
  }
}
