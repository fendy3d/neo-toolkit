// The window's side of the scanner's drafts: files on this computer, written by the app's main process
// (core/scans.js). Images travel as bytes and are handed to the scanner as JPEG blobs.

import type { DraftList, Reply, ScanApi } from "../neo";
import type { DraftDoc, DraftMeta, ScanObjectKind } from "./scannerShared";

export type LocalDraft = { id: string; meta: DraftMeta; doc: DraftDoc };

export class ScannerQuotaError extends Error {
  constructor() {
    super("This computer is out of space for scans.");
    this.name = "ScannerQuotaError";
  }
}

/** The value of a reply, or its error thrown. */
export function unwrap<T>(r: Reply<T>): T {
  if (r.ok) return r.value;
  if (r.code === "ENOSPC" || r.code === "EDQUOT") throw new ScannerQuotaError();
  throw new Error(r.error);
}

export interface ScannerStore {
  list(): Promise<DraftList>;
  getDraft(id: string): Promise<LocalDraft | null>;
  putDraft(d: LocalDraft): Promise<void>;
  deleteDraft(id: string): Promise<void>;
  getBlob(draftId: string, kind: ScanObjectKind, id: string): Promise<Blob | null>;
  putBlob(draftId: string, kind: ScanObjectKind, id: string, blob: Blob): Promise<void>;
  deleteBlob(draftId: string, kind: ScanObjectKind, id: string): Promise<void>;
}

export function createStore(api: ScanApi = window.neo.scan): ScannerStore {
  return {
    list: async () => unwrap(await api.list()),
    getDraft: async (id) => unwrap(await api.get(id)),
    putDraft: async (d) => unwrap(await api.put(d)),
    deleteDraft: async (id) => unwrap(await api.remove(id)),
    async getBlob(draftId, kind, id) {
      const bytes = unwrap(await api.getImage(draftId, kind, id));
      return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }) : null;
    },
    async putBlob(draftId, kind, id, blob) {
      unwrap(await api.putImage(draftId, kind, id, new Uint8Array(await blob.arrayBuffer())));
    },
    deleteBlob: async (draftId, kind, id) => unwrap(await api.removeImage(draftId, kind, id)),
  };
}
