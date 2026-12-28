import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./opencv", () => ({ loadOpenCv: async () => null }));

import type { DraftDoc } from "./scannerShared";
import { DraftSession } from "./session";
import type { LocalDraft, ScannerStore } from "./store";

const DOC = {
  v: 1,
  filter: "enhanced",
  camBright: 0,
  margin: 0,
  shots: { s1: { w: 100, h: 100, mode: "single", rect: { cx: 50, cy: 50, w: 80, h: 80, a: 0 }, fold: 0.5, detected: true } },
  pages: [{ id: "p1", shotId: "s1", side: "S", filter: "enhanced", bright: 0, rot: 0, strokes: [], w: 80, h: 80 }],
} as unknown as DraftDoc;

/** A store in memory whose draft writes fail while `failing` is set. */
function setup(failing: Error | null) {
  const state = { failing, saved: [] as LocalDraft[], deleted: [] as string[] };
  const store: ScannerStore = {
    list: async () => ({ drafts: [], damaged: [], bytes: 0 }),
    getDraft: async () => null,
    putDraft: async (d) => {
      if (state.failing) throw state.failing;
      state.saved.push(d);
    },
    deleteDraft: async () => {},
    getBlob: async () => null,
    putBlob: async () => {},
    deleteBlob: async (_d, kind, id) => void state.deleted.push(`${kind}:${id}`),
  };
  const now = new Date().toISOString();
  const session = DraftSession.open(store, {
    id: "d1",
    meta: { id: "d1", name: "Old", mode: "single", pageCount: 1, coverThumb: null, createdAt: now, updatedAt: now },
    doc: structuredClone(DOC),
  } as unknown as LocalDraft);
  return { state, session };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a draft that could not be saved", () => {
  it("says so once, in plain words, and is saved again without another edit", async () => {
    const { state, session } = setup(new Error("EPERM: operation not permitted, rename 'C:\\x'"));
    session.rename("New");
    await vi.advanceTimersByTimeAsync(500);
    expect(session.getView().saveFailed).toBe(true);
    const toast = session.getView().lastToast;
    expect(toast?.text).toBe("This scan could not be saved on this computer yet. Trying again.");

    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.getView().lastToast?.id).toBe(toast?.id);

    state.failing = null;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.saved.at(-1)?.meta.name).toBe("New");
    expect(session.getView().saveFailed).toBe(false);
  });

  it("keeps a deleted page's photo while the saved draft still lists it", async () => {
    const { state, session } = setup(new Error("EBUSY"));
    session.deletePage("p1");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(state.deleted).not.toContain("shot:s1");
  });

  it("deletes that photo after all once saving works again", async () => {
    const { state, session } = setup(new Error("EBUSY"));
    session.deletePage("p1");
    await vi.advanceTimersByTimeAsync(8_000);
    state.failing = null;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.saved.at(-1)?.doc.shots).toEqual({});
    expect(state.deleted.filter((d) => d === "shot:s1")).toHaveLength(1);
  });

  it("deletes the photo once the draft without it is saved", async () => {
    const { state, session } = setup(null);
    session.deletePage("p1");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(state.deleted).toContain("shot:s1");
  });
});
