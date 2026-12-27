import { describe, expect, test, vi } from "vitest";
import type { ScanApi } from "../neo";
import { createStore, ScannerQuotaError } from "./store";

const api = (over: Partial<ScanApi>) => over as ScanApi;

describe("store", () => {
  test("getBlob returns a JPEG blob, or null when missing", async () => {
    const getImage = vi.fn(async (_d: string, _k: string, id: string) => ({ ok: true as const, value: id === "a" ? new Uint8Array([1, 2, 3]) : null }));
    const s = createStore(api({ getImage }));
    const blob = await s.getBlob("d", "shot", "a");
    expect(blob?.type).toBe("image/jpeg");
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(await s.getBlob("d", "shot", "b")).toBeNull();
  });

  test("putBlob sends the blob's bytes", async () => {
    const putImage = vi.fn(async () => ({ ok: true as const, value: undefined }));
    await createStore(api({ putImage })).putBlob("d", "page", "a", new Blob([new Uint8Array([9, 8])]));
    expect(putImage).toHaveBeenCalledWith("d", "page", "a", new Uint8Array([9, 8]));
  });

  test("a full disk becomes ScannerQuotaError", async () => {
    const full = async () => ({ ok: false as const, error: "ENOSPC: no space", code: "ENOSPC" });
    const s = createStore(api({ putImage: full, put: full }));
    await expect(s.putBlob("d", "page", "a", new Blob([]))).rejects.toBeInstanceOf(ScannerQuotaError);
    await expect(s.putDraft({ id: "d" } as never)).rejects.toBeInstanceOf(ScannerQuotaError);
  });

  test("other failures keep their message", async () => {
    const s = createStore(api({ get: async () => ({ ok: false, error: "This draft could not be read." }) }));
    await expect(s.getDraft("d")).rejects.toThrow("This draft could not be read.");
  });
});
