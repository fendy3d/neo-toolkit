import { afterEach, describe, expect, test, vi } from "vitest";
import type { DraftDoc, Page, Shot } from "./scannerShared";
import {
  baseKey,
  boundedWait,
  captureToast,
  cleanDraftName,
  clampNumber,
  coverThumbOrNull,
  insertIndexFor,
  scanStep,
  importToastText,
  insertPagesAt,
  LruCache,
  marginTargets,
  movePageTo,
  newPagesFor,
  pageDims,
  removePage,
  repairDoc,
  replaceShotPages,
  restoreDecision,
  restorePage,
  roundPt,
  selectionAfterRemoval,
  setEdgeScopeDoc,
  setMarginDoc,
  shotInUse,
  warpKey,
  withPage,
} from "./sessionShared";

function pg(id: string, shotId = "s1", extra: Partial<Page> = {}): Page {
  return {
    id,
    shotId,
    side: "S",
    filter: "enhanced",
    bright: 0,
    rot: 0,
    strokes: [],
    margin: null,
    paper: null,
    w: 100,
    h: 140,
    ...extra,
  };
}

function shot(id: string, extra: Partial<Shot> = {}): Shot {
  const rect = { cx: 500, cy: 400, w: 600, h: 800, a: 0 };
  return { id, w: 1000, h: 800, mode: "sheet", rect, fold: null, detected: true, auto: { rect, fold: null }, ...extra };
}

function doc(pages: Page[], shots: Shot[], margin = 0): DraftDoc {
  return { v: 1, filter: "enhanced", camBright: 0, margin, shots: Object.fromEntries(shots.map((s) => [s.id, s])), pages };
}

const ids = (ps: Page[]) => ps.map((p) => p.id);

describe("LruCache", () => {
  test("keeps the most recently used entries and reports evictions", () => {
    const evicted: string[] = [];
    const c = new LruCache<number>(2, (k) => evicted.push(k));
    c.set("a", 1);
    c.set("b", 2);
    expect(c.get("a")).toBe(1); // a is now the most recent
    c.set("c", 3);
    expect(evicted).toEqual(["b"]);
    expect(c.has("b")).toBe(false);
    expect([...c.keys()]).toEqual(["a", "c"]);
  });

  test("replacing a key does not evict, delete and clear report evictions", () => {
    const evicted: string[] = [];
    const c = new LruCache<number>(2, (k) => evicted.push(k));
    c.set("a", 1);
    c.set("a", 2);
    expect(c.size).toBe(1);
    expect(evicted).toEqual([]);
    c.set("b", 1);
    c.delete("a");
    c.clear();
    expect(evicted).toEqual(["a", "b"]);
    expect(c.size).toBe(0);
  });
});

describe("page list operations", () => {
  const list = [pg("a"), pg("b"), pg("c")];

  test("insertPagesAt inserts, and appends for a missing or out-of-range index", () => {
    expect(ids(insertPagesAt(list, 1, [pg("x")]))).toEqual(["a", "x", "b", "c"]);
    expect(ids(insertPagesAt(list, -1, [pg("x")]))).toEqual(["a", "b", "c", "x"]);
    expect(ids(insertPagesAt(list, 9, [pg("x"), pg("y")]))).toEqual(["a", "b", "c", "x", "y"]);
    expect(ids(list)).toEqual(["a", "b", "c"]); // never mutated
  });

  test("replaceShotPages swaps a spread's pages in place", () => {
    const pages = [pg("a"), pg("l", "s2"), pg("r", "s2"), pg("c")];
    const r = replaceShotPages(pages, "s2", [pg("n", "s3")]);
    expect(ids(r.pages)).toEqual(["a", "n", "c"]);
    expect(r.at).toBe(1);
    expect(ids(r.removed)).toEqual(["l", "r"]);
  });

  test("replaceShotPages appends when the shot has no page left", () => {
    const r = replaceShotPages(list, "gone", [pg("n", "s3")]);
    expect(ids(r.pages)).toEqual(["a", "b", "c", "n"]);
    expect(r.at).toBe(3);
    expect(r.removed).toEqual([]);
  });

  test("movePageTo puts the page at the final index, clamped", () => {
    expect(ids(movePageTo(list, "a", 2))).toEqual(["b", "c", "a"]);
    expect(ids(movePageTo(list, "c", 0))).toEqual(["c", "a", "b"]);
    expect(ids(movePageTo(list, "b", 99))).toEqual(["a", "c", "b"]);
    expect(ids(movePageTo(list, "b", -3))).toEqual(["b", "a", "c"]);
    expect(movePageTo(list, "zz", 0)).toBe(list);
  });

  test("removePage and restorePage round-trip", () => {
    const r = removePage(list, "b");
    expect(r && ids(r.pages)).toEqual(["a", "c"]);
    expect(r?.index).toBe(1);
    expect(r && ids(restorePage(r.pages, r.page, r.index))).toEqual(["a", "b", "c"]);
    expect(ids(restorePage([pg("a")], pg("b"), 5))).toEqual(["a", "b"]);
    expect(removePage(list, "zz")).toBeNull();
  });

  test("selection after removal is the next page, else the previous, else none", () => {
    expect(selectionAfterRemoval([pg("a"), pg("c")], 1)).toBe("c");
    expect(selectionAfterRemoval([pg("a"), pg("b")], 2)).toBe("b");
    expect(selectionAfterRemoval([], 0)).toBeNull();
  });

  test("shotInUse looks through every list given", () => {
    expect(shotInUse("s2", [pg("a")], [pg("b", "s2")])).toBe(true);
    expect(shotInUse("s2", [pg("a")], [])).toBe(false);
  });
});

describe("new pages and repair", () => {
  test("a book shot gives a left and a right page, unrendered", () => {
    let n = 0;
    const ps = newPagesFor("s9", "book", { filter: "grey", bright: 20 }, () => `p${++n}`);
    expect(ps.map((p) => [p.id, p.side, p.filter, p.bright, p.w, p.h, p.paper])).toEqual([
      ["p1", "L", "grey", 20, null, null, null],
      ["p2", "R", "grey", 20, null, null, null],
    ]);
    expect(newPagesFor("s9", "sheet", { filter: "bw", bright: 0 }, () => "x").map((p) => p.side)).toEqual(["S"]);
  });

  test("repairDoc drops pages without a shot and shots without a page, and lists unrendered pages", () => {
    const d = doc([pg("a"), pg("b", "missing"), pg("c", "s1", { w: null, h: null })], [shot("s1"), shot("orphan")]);
    const r = repairDoc(d);
    expect(ids(r.doc.pages)).toEqual(["a", "c"]);
    expect(Object.keys(r.doc.shots)).toEqual(["s1"]);
    expect(r.droppedPages).toEqual(["b"]);
    expect(r.orphanShots).toEqual(["orphan"]);
    expect(r.needsRender).toEqual(["c"]);
    expect(r.changed).toBe(true);
  });

  test("repairDoc leaves a healthy doc alone", () => {
    const d = doc([pg("a")], [shot("s1")]);
    const r = repairDoc(d);
    expect(r.changed).toBe(false);
    expect(r.doc).toBe(d);
  });
});

describe("page geometry and cache keys", () => {
  test("pageDims follows the crop, the book side and the rotation", () => {
    const s = shot("s1");
    expect(pageDims(s, pg("a"))).toEqual({ w: 600, h: 800 });
    expect(pageDims(s, pg("a", "s1", { rot: 90 }))).toEqual({ w: 800, h: 600 });
    const book = shot("s2", { mode: "book", fold: 0.25 });
    expect(pageDims(book, pg("l", "s2", { side: "L" }))).toEqual({ w: 150, h: 800 });
    expect(pageDims(book, pg("r", "s2", { side: "R" }))).toEqual({ w: 450, h: 800 });
  });

  test("warp and base keys change exactly when the image they describe changes", () => {
    const s = shot("s1");
    const k = warpKey(s, "S");
    expect(warpKey({ ...s }, "S")).toBe(k);
    expect(warpKey({ ...s, rect: { ...s.rect, w: 601 } }, "S")).not.toBe(k);
    expect(warpKey(s, "L")).not.toBe(k);
    const b = baseKey(k, pg("a"), true);
    expect(baseKey(k, pg("a", "s1", { strokes: [{ pts: [[0, 0]], r: 0.1, color: "paper" }] }), true)).toBe(b);
    expect(baseKey(k, pg("a", "s1", { filter: "bw" }), true)).not.toBe(b);
    expect(baseKey(k, pg("a", "s1", { bright: 5 }), true)).not.toBe(b);
    expect(baseKey(k, pg("a", "s1", { rot: 180 }), true)).not.toBe(b);
    expect(baseKey(k, pg("a"), false)).not.toBe(b);
  });
});

describe("margins", () => {
  const d = doc([pg("a"), pg("b", "s1", { margin: 0.02 }), pg("c")], [shot("s1")], 0.01);

  test("the all-pages value changes the draft and only pages without their own value", () => {
    const n = setMarginDoc(d, "a", 0.05, "all");
    expect(n.margin).toBe(0.05);
    expect(n.pages[1].margin).toBe(0.02);
    expect(marginTargets(n, "a", "all")).toEqual(["a", "c"]);
  });

  test("this-page sets the page's own value, clamped", () => {
    const n = setMarginDoc(d, "c", 0.5, "page");
    expect(n.pages[2].margin).toBe(0.1);
    expect(n.margin).toBe(0.01);
    expect(marginTargets(n, "c", "page")).toEqual(["c"]);
    expect(setMarginDoc(d, "c", -1, "page").pages[2].margin).toBe(0);
  });

  test("edge scope: all drops the override, page copies the effective value", () => {
    expect(setEdgeScopeDoc(d, "b", "all").pages[1].margin).toBeNull();
    expect(setEdgeScopeDoc(d, "a", "page").pages[0].margin).toBe(0.01);
  });
});

describe("withPage", () => {
  test("replaces one page immutably and returns the same doc for a missing page", () => {
    const d = doc([pg("a"), pg("b")], [shot("s1")]);
    const n = withPage(d, "b", (p) => ({ ...p, bright: 9 }));
    expect(n).not.toBe(d);
    expect(n.pages[0]).toBe(d.pages[0]);
    expect(n.pages[1].bright).toBe(9);
    expect(d.pages[1].bright).toBe(0);
    expect(withPage(d, "zz", (p) => p)).toBe(d);
  });
});

describe("texts", () => {
  test("capture toasts", () => {
    expect(captureToast({ mode: "sheet", detected: true, firstIndex: 11 })).toEqual({ text: "Page 12 added" });
    expect(captureToast({ mode: "book", detected: true, firstIndex: 4 })).toEqual({ text: "Pages 5–6 added" });
    expect(captureToast({ mode: "book", detected: false, firstIndex: 0 })).toEqual({
      text: "Added, but no page edges were found. Fix the crop by hand.",
      action: "fix-crop",
    });
  });

  test("import toasts", () => {
    expect(importToastText(1, false)).toBe("Importing 1 photo…");
    expect(importToastText(3, false)).toBe("Importing 3 photos…");
    expect(importToastText(1, true)).toBe("Imported 1 photo");
    expect(importToastText(3, true)).toBe("Imported 3 photos");
  });

  test("draft names are trimmed, capped and never empty", () => {
    expect(cleanDraftName("  Book  ")).toBe("Book");
    expect(cleanDraftName("   ")).toBe("Untitled scan");
    expect(cleanDraftName("x".repeat(200))).toHaveLength(120);
  });

  test("cover thumbnail must be a small JPEG data URL", () => {
    expect(coverThumbOrNull("data:image/jpeg;base64,AAAA")).toBe("data:image/jpeg;base64,AAAA");
    expect(coverThumbOrNull("data:image/png;base64,AAAA")).toBeNull();
    expect(coverThumbOrNull(`data:image/jpeg;base64,${"A".repeat(60_000)}`)).toBeNull();
    expect(coverThumbOrNull(null)).toBeNull();
  });
});

describe("numbers", () => {
  test("roundPt keeps 4 decimals (a brush may reach past the edge)", () => {
    expect(roundPt([0.123456, 0.987654])).toEqual([0.1235, 0.9877]);
    expect(roundPt([-0.02, 1.01])).toEqual([-0.02, 1.01]);
  });

  test("clampNumber", () => {
    expect(clampNumber(5, 0, 3)).toBe(3);
    expect(clampNumber(-1, 0, 3)).toBe(0);
    expect(clampNumber(Number.NaN, 0, 3)).toBe(0);
  });
});

describe("boundedWait (OpenCV)", () => {
  afterEach(() => vi.useRealTimers());

  test("the first wait is capped; after that callers get the fallback at once until the value arrives", async () => {
    vi.useFakeTimers();
    let resolve!: (v: string) => void;
    const wait = boundedWait(new Promise<string>((r) => (resolve = r)), 10_000, null);
    const a = wait();
    const b = wait(); // shares the same capped wait
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    let late: string | null | undefined;
    void wait().then((v) => (late = v));
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toBeNull(); // no second 10 s wait
    resolve("cv");
    await vi.advanceTimersByTimeAsync(0);
    expect(await wait()).toBe("cv");
  });

  test("a value that arrives within the cap is used, and a rejection counts as the fallback", async () => {
    vi.useFakeTimers();
    const ok = boundedWait(Promise.resolve("cv"), 10_000, null);
    expect(await ok()).toBe("cv");
    const bad = boundedWait(Promise.reject(new Error("x")), 10_000, null);
    expect(await bad()).toBeNull();
  });
});

describe("restoreDecision (undo delete)", () => {
  const sheet = shot("s1");
  const book = shot("s2", { mode: "book", fold: 0.5 });

  test("unchanged photo: restore as is; changed crop: restore and render again", () => {
    expect(restoreDecision(pg("a"), sheet, [], warpKey(sheet, "S"))).toBe("restore");
    const recropped = { ...sheet, rect: { ...sheet.rect, w: 500 } };
    expect(restoreDecision(pg("a"), recropped, [], warpKey(sheet, "S"))).toBe("rerender");
  });

  test("drop when the photo is gone, was re-split, or its side is taken again", () => {
    expect(restoreDecision(pg("a"), undefined, [], "k")).toBe("drop");
    const asSheet = { ...book, mode: "sheet" as const, fold: null };
    expect(restoreDecision(pg("l", "s2", { side: "L" }), asSheet, [], warpKey(book, "L"))).toBe("drop");
    expect(restoreDecision(pg("a"), { ...sheet, mode: "book", fold: 0.5 }, [], warpKey(sheet, "S"))).toBe("drop");
    const again = [pg("l2", "s2", { side: "L" }), pg("r2", "s2", { side: "R" })];
    expect(restoreDecision(pg("l", "s2", { side: "L" }), book, again, warpKey(book, "L"))).toBe("drop");
    expect(restoreDecision(pg("l", "s2", { side: "L" }), book, [again[1]], warpKey(book, "L"))).toBe("restore");
  });
});

describe("the covers of a book scan", () => {
  const doc = (covers: (("front" | "back") | null)[], askCovers?: ("front" | "back")[]): DraftDoc => ({
    v: 1,
    filter: "enhanced",
    camBright: 0,
    margin: 0,
    shots: Object.fromEntries(covers.map((c, i) => [`s${i}`, shot(`s${i}`, c ? { cover: c } : {})])),
    pages: covers.map((_, i) => pg(`p${i}`, `s${i}`)),
    ...(askCovers ? { askCovers } : {}),
  });

  test("front goes first, back goes last, other pages go before the back cover", () => {
    expect(insertIndexFor(doc([null, null]), "front")).toBe(0);
    expect(insertIndexFor(doc(["front", null]), "back")).toBe(2);
    expect(insertIndexFor(doc(["front", "back"]), null)).toBe(1);
    expect(insertIndexFor(doc(["front", null, "back"]), null)).toBe(2);
    expect(insertIndexFor(doc(["back", null]), null)).toBe(2); // dragged away from the end
    expect(insertIndexFor(doc([]), null)).toBe(0);
  });

  test("asks for front, back, then pages; a photo still being stored counts as taken", () => {
    const none = new Set<"front" | "back">();
    expect(scanStep(doc([]), none)).toBeNull(); // worksheets and older drafts
    expect(scanStep(doc([], ["front", "back"]), none)).toBe("front");
    expect(scanStep(doc([], ["front", "back"]), new Set(["front"] as const))).toBe("back");
    expect(scanStep(doc(["front", "back"], []), none)).toBe("pages");
    expect(scanStep(doc(["front", null, "back"], []), none)).toBeNull();
  });
});
