import { describe, expect, test } from "vitest";
import {
  applyCropDrag,
  applyHomography,
  cropHandles,
  defaultRect,
  foldPoints,
  fullRect,
  homography,
  insideRect,
  normRect,
  orderQuad,
  outSize,
  pageQuad,
  rectFromQuad,
  rectQuad,
  type Pt,
  type Rect,
} from "./scannerGeometry";

const sq: Rect = { cx: 100, cy: 100, w: 100, h: 100, a: 0 };

function expectRect(actual: Rect, expected: Rect) {
  expect(actual.cx).toBeCloseTo(expected.cx, 6);
  expect(actual.cy).toBeCloseTo(expected.cy, 6);
  expect(actual.w).toBeCloseTo(expected.w, 6);
  expect(actual.h).toBeCloseTo(expected.h, 6);
  expect(actual.a).toBeCloseTo(expected.a, 6);
}

function expectPts(actual: Pt[], expected: Pt[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((p, i) => {
    expect(actual[i].x).toBeCloseTo(p.x, 6);
    expect(actual[i].y).toBeCloseTo(p.y, 6);
  });
}

describe("scannerGeometry", () => {
  test("rectQuad gives TL, TR, BR, BL", () => {
    expect(rectQuad({ cx: 100, cy: 50, w: 100, h: 40, a: 0 })).toEqual([
      { x: 50, y: 30 },
      { x: 150, y: 30 },
      { x: 150, y: 70 },
      { x: 50, y: 70 },
    ]);
  });

  test("orderQuad returns TL, TR, BR, BL whatever the input order", () => {
    const shuffled = [
      { x: 150, y: 70 },
      { x: 50, y: 30 },
      { x: 50, y: 70 },
      { x: 150, y: 30 },
    ];
    expect(orderQuad(shuffled)).toEqual([
      { x: 50, y: 30 },
      { x: 150, y: 30 },
      { x: 150, y: 70 },
      { x: 50, y: 70 },
    ]);
  });

  test("normRect folds the angle into (-45°, 45°] by swapping sides", () => {
    const r = normRect({ cx: 0, cy: 0, w: 100, h: 40, a: Math.PI / 2 });
    expect(r.a).toBeCloseTo(0, 6);
    expect(r.w).toBe(40);
    expect(r.h).toBe(100);
    const e = normRect({ cx: 0, cy: 0, w: 100, h: 40, a: -Math.PI / 4 });
    expect(e.a).toBeCloseTo(Math.PI / 4, 6);
    expect(e.w).toBe(40);
    expect(e.h).toBe(100);
  });

  test("rectFromQuad inverts rectQuad, whatever the corner order", () => {
    const r = { cx: 500, cy: 400, w: 300, h: 200, a: 0.1 };
    const q = rectQuad(r);
    expectRect(rectFromQuad(q), r);
    expectRect(rectFromQuad([q[2], q[0], q[3], q[1]]), r);
  });

  test("one bad corner barely tilts the rectangle", () => {
    const q = rectQuad({ cx: 500, cy: 400, w: 300, h: 200, a: 0.1 });
    q[2] = { x: q[2].x + 10, y: q[2].y + 10 };
    expect(Math.abs(rectFromQuad(q).a - 0.1)).toBeLessThan(0.025);
  });

  test("a leaning fold: both pages share it, its middle stays put", () => {
    const [top, bottom] = foldPoints(sq, 0.5, 0.02);
    const [mid0, mid1] = foldPoints(sq, 0.5);
    expect(top.x - mid0.x).toBeCloseTo(-0.01 * sq.w, 6);
    expect(bottom.x - mid1.x).toBeCloseTo(0.01 * sq.w, 6);
    expect(pageQuad(sq, "book", 0.5, "L", 0.02).slice(1, 3)).toEqual([top, bottom]);
    const right = pageQuad(sq, "book", 0.5, "R", 0.02);
    expect([right[0], right[3]]).toEqual([top, bottom]);
  });

  test("foldPoints and book pageQuad", () => {
    expectPts([...foldPoints(sq, 0.5)], [
      { x: 100, y: 50 },
      { x: 100, y: 150 },
    ]);
    expectPts(pageQuad(sq, "book", 0.5, "L"), [
      { x: 50, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 150 },
      { x: 50, y: 150 },
    ]);
    expectPts(pageQuad(sq, "book", 0.5, "R"), [
      { x: 100, y: 50 },
      { x: 150, y: 50 },
      { x: 150, y: 150 },
      { x: 100, y: 150 },
    ]);
    expect(pageQuad(sq, "sheet", null, "S")).toEqual(rectQuad(sq));
  });

  test("outSize has no upper cap and a 40 px floor", () => {
    expect(outSize(rectQuad({ cx: 0, cy: 0, w: 2000, h: 2800, a: 0.2 }))).toEqual({ W: 2000, H: 2800 });
    expect(outSize(rectQuad({ cx: 0, cy: 0, w: 5000, h: 3000, a: 0 }))).toEqual({ W: 5000, H: 3000 });
    expect(outSize(rectQuad({ cx: 0, cy: 0, w: 10, h: 10, a: 0 }))).toEqual({ W: 40, H: 40 });
  });

  test("defaultRect and fullRect", () => {
    expectRect(defaultRect(1000, 500), { cx: 500, cy: 250, w: 940, h: 470, a: 0 });
    expectRect(defaultRect(1000, 500, 0.1), { cx: 500, cy: 250, w: 800, h: 400, a: 0 });
    expectRect(fullRect(1000, 500), { cx: 500, cy: 250, w: 1000, h: 500, a: 0 });
  });

  test("corner drag keeps the opposite corner fixed; shift makes a square", () => {
    const d = { kind: "corner", sx: 1, sy: 1 } as const;
    expectRect(applyCropDrag(sq, null, d, { x: 200, y: 180 }, false).rect, {
      cx: 125, cy: 115, w: 150, h: 130, a: 0,
    });
    expectRect(applyCropDrag(sq, null, d, { x: 200, y: 180 }, true).rect, {
      cx: 125, cy: 125, w: 150, h: 150, a: 0,
    });
    expectRect(applyCropDrag(sq, null, d, { x: 40, y: 40 }, false).rect, {
      cx: 80, cy: 80, w: 60, h: 60, a: 0,
    });
  });

  test("edge drag moves one side only", () => {
    expectRect(
      applyCropDrag(sq, null, { kind: "edge", sx: 1, sy: 0 }, { x: 230, y: 999 }, false).rect,
      { cx: 140, cy: 100, w: 180, h: 100, a: 0 },
    );
  });

  test("rotation knob: angle, snap and limit", () => {
    const d = { kind: "rot" } as const;
    expect(applyCropDrag(sq, null, d, { x: 110, y: 0 }, false).rect.a).toBeCloseTo(Math.atan2(10, 100), 6);
    expect(applyCropDrag(sq, null, d, { x: 101, y: 0 }, false).rect.a).toBe(0);
    expect(applyCropDrag(sq, null, d, { x: 300, y: 100 }, false).rect.a).toBeCloseTo(Math.PI / 4, 6);
  });

  test("fold dot stays between 15% and 85%", () => {
    const d = { kind: "fold" } as const;
    expect(applyCropDrag(sq, 0.5, d, { x: 130, y: 100 }, false).fold).toBeCloseTo(0.8, 6);
    expect(applyCropDrag(sq, 0.5, d, { x: 190, y: 100 }, false).fold).toBeCloseTo(0.85, 6);
    expect(applyCropDrag(sq, 0.5, d, { x: 0, y: 100 }, false).fold).toBeCloseTo(0.15, 6);
  });

  test("move drag shifts the centre and updates last", () => {
    const out = applyCropDrag(sq, null, { kind: "move", last: { x: 0, y: 0 } }, { x: 5, y: -3 }, false);
    expectRect(out.rect, { cx: 105, cy: 97, w: 100, h: 100, a: 0 });
    expect(out.drag).toEqual({ kind: "move", last: { x: 5, y: -3 } });
  });

  test("applyCropDrag does not mutate its inputs", () => {
    const r = { ...sq };
    applyCropDrag(r, null, { kind: "corner", sx: 1, sy: 1 }, { x: 200, y: 180 }, false);
    expect(r).toEqual(sq);
  });

  test("cropHandles: 10 handles with a fold, 9 without; rot above the top edge", () => {
    expect(cropHandles(sq, 0.5, 40)).toHaveLength(10);
    const hs = cropHandles(sq, null, 40);
    expect(hs).toHaveLength(9);
    const rot = hs.find((h) => h.key === "rot")!;
    expect(rot.kind).toBe("rot");
    expect(rot.p.x).toBeCloseTo(100, 6);
    expect(rot.p.y).toBeCloseTo(10, 6);
    const e1 = hs.find((h) => h.key === "e1")!;
    expect(e1.kind).toBe("edge");
    expect(e1.p.x).toBeCloseTo(150, 6);
    expect(e1.p.y).toBeCloseTo(100, 6);
    expect(hs.map((h) => h.key).slice(0, 8)).toEqual(["c0", "c1", "c2", "c3", "e0", "e1", "e2", "e3"]);
  });

  test("homography maps the four corners", () => {
    const from = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 0, y: 100 },
    ];
    const to = rectQuad({ cx: 500, cy: 400, w: 200, h: 100, a: 0.3 });
    const m = homography(from, to);
    expect(m).toHaveLength(9);
    expect(m[8]).toBe(1);
    from.forEach((p, i) => {
      const o = applyHomography(m, p);
      expect(o.x).toBeCloseTo(to[i].x, 4);
      expect(o.y).toBeCloseTo(to[i].y, 4);
    });
  });

  test("insideRect respects rotation", () => {
    const r = { cx: 0, cy: 0, w: 100, h: 10, a: Math.PI / 4 };
    expect(insideRect(r, { x: 30, y: 30 })).toBe(true);
    expect(insideRect(r, { x: 30, y: -30 })).toBe(false);
  });
});
