import { describe, expect, test } from "vitest";
import {
  addStrokePoint,
  defaultDraftName,
  effectiveMargin,
  exportFileBase,
  exportScale,
  gammaFor,
  gammaLut,
  isShutterKey,
  levelsFromHistogram,
  marginBandPx,
  nextRotation,
  paperFromPixels,
  pdfPagePlacement,
  pickFold,
  steadyFold,
  steadyRect,
  rotateStrokes,
  timeAgo,
  zipEntryName,
} from "./scannerShared";

const ID = "0b9c6a4e-3f1d-4c2a-9e8b-1a2b3c4d5e6f";

describe("scannerShared", () => {
  test("gamma curve", () => {
    expect(gammaFor(0)).toBe(1);
    expect(gammaFor(70)).toBeCloseTo(0.5, 9);
    const lut = gammaLut(70);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(255);
    expect(lut[64]).toBeGreaterThan(64);
    expect(Array.from(gammaLut(0))).toEqual(Array.from({ length: 256 }, (_, i) => i));
  });

  test("levels from a flat histogram", () => {
    expect(levelsFromHistogram(new Array(256).fill(1))).toEqual({ lo: 2, hi: 224 });
  });

  test("levels keep at least 40 apart", () => {
    const h = new Array(256).fill(0);
    h[200] = 100;
    const { lo, hi } = levelsFromHistogram(h);
    expect(hi - lo).toBeGreaterThanOrEqual(40);
  });

  describe("the fold of a book", () => {
    const W = 360;
    const H = 260;
    /**
     * A flattened spread: paper, a soft fold shadow at `fold`, dark boxes (x, y, w, h as fractions), and optionally
     * a fold that leans (`tilt`: bottom minus top) with the left page shaded towards it, as under a real scanner.
     */
    function spread(fold: number, depth: number, boxes: number[][] = [], tilt = 0, step = 0): Uint8Array {
      const g = new Uint8Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const v = y / H;
          const ink = boxes.some(([bx, by, bw, bh]) => u >= bx && u < bx + bw && v >= by && v < by + bh);
          const d = u - fold - tilt * (v - 0.5);
          const shade = d < 0 ? 1 - step * (d < -0.03 ? Math.exp((d + 0.03) / 0.08) : 1 - 0.35 * (1 + d / 0.03)) : 1;
          g[y * W + x] = (ink ? 60 : 235) * (1 - depth * Math.exp(-0.5 * (d / 0.012) ** 2)) * shade;
        }
      return g;
    }

    test("is where the shadow is", () => {
      for (const f of [0.44, 0.5, 0.55]) expect(Math.abs(pickFold(spread(f, 0.2), W, H).fold - f)).toBeLessThan(0.015);
    });

    test("is the step from the shaded page to the bright one, not the darkest part before it", () => {
      for (const [f, tilt] of [
        [0.49, 0],
        [0.5, 0.015],
        [0.51, -0.01],
      ]) {
        const r = pickFold(spread(f, 0, [[0.36, 0.2, 0.11, 0.3]], tilt, 0.12), W, H);
        expect(Math.abs(r.fold - f)).toBeLessThan(0.006);
        expect(Math.abs(r.tilt - tilt)).toBeLessThan(0.006);
      }
    });

    test("is not a picture, a strip of text or a table line near the middle", () => {
      const f = 0.48;
      for (const box of [
        [0.52, 0.2, 0.12, 0.5], // picture
        [0.36, 0.1, 0.03, 0.55], // narrow strip
        [0.54, 0.15, 0.008, 0.5], // line of a table
      ])
        expect(Math.abs(pickFold(spread(f, 0.08, [box]), W, H).fold - f)).toBeLessThan(0.015);
    });

    test("is the middle when there is no shadow", () => {
      const r = pickFold(spread(0.5, 0), W, H);
      expect(r.fold).toBeCloseTo(0.5, 2);
      expect(r.tilt).toBeCloseTo(0, 6);
    });

    test("one odd reading does not move the live line, a lasting change does", () => {
      const steady = steadyFold();
      const at = (fold: number) => steady({ fold, tilt: fold / 100 }).fold;
      expect([0.5, 0.501, 0.4, 0.499, 0.5].map(at).every((v) => Math.abs(v - 0.5) < 0.002)).toBe(true);
      [0.45, 0.45].map(at);
      expect(steady({ fold: 0.45, tilt: 0.45 / 100 })).toEqual({ fold: 0.45, tilt: 0.45 / 100 });
    });
  });

  test("the live outline stays put while the page lies still and jumps when it moves", () => {
    const steady = steadyRect();
    const page = { cx: 400, cy: 300, w: 500, h: 350, a: 0.02 };
    expect(steady(page)).toEqual(page);
    // readings a pixel or two apart: the outline moves by less than they do
    const nudged = steady({ ...page, cx: 402, w: 498 })!;
    expect(nudged.cx).toBeGreaterThan(400);
    expect(nudged.cx).toBeLessThan(401);
    // the book is pushed aside: no lag
    const moved = { ...page, cx: 460 };
    expect(steady(moved)).toEqual(moved);
    const turned = { ...page, cx: 460, a: 0.1 };
    expect(steady(turned)).toEqual(turned);
    // nothing on the mat, then a page again
    expect(steady(null)).toBeNull();
    expect(steady(page)).toEqual(page);
  });

  test("paper colour from bright pixels", () => {
    const px = new Array(100).fill([250, 248, 240, 255]).flat();
    expect(paperFromPixels(px)).toBe("#faf8f0");
  });

  test("edge margin", () => {
    expect(effectiveMargin({ margin: null }, { margin: 0.04 })).toBe(0.04);
    expect(effectiveMargin({ margin: 0 }, { margin: 0.04 })).toBe(0);
    expect(marginBandPx(2000, 3000, 0.05)).toBe(100);
  });

  test("rotating strokes keeps them on the same paper spot", () => {
    const s = [{ pts: [[0.1, 0.2]] as [number, number][], r: 0.01, color: "#ffffff" as const }];
    expect(rotateStrokes(s, 1, 2000, 1000)[0]).toEqual({ pts: [[0.8, 0.1]], r: 0.02, color: "#ffffff" });
    expect(rotateStrokes(s, -1, 2000, 1000)[0].pts).toEqual([[0.2, 0.9]]);
    expect(nextRotation(270, 1)).toBe(0);
    expect(nextRotation(0, -1)).toBe(270);
  });

  test("stroke points closer than minStep are dropped", () => {
    const s = { pts: [[0.5, 0.5]] as [number, number][], r: 0.01, color: "paper" as const };
    expect(addStrokePoint(s, [0.5005, 0.5])).toBe(false);
    expect(addStrokePoint(s, [0.51, 0.5])).toBe(true);
    expect(s.pts.length).toBe(2);
  });

  test("export scale and PDF placement", () => {
    expect(exportScale(4000, 3000, "std")).toBeCloseTo(0.7, 9);
    expect(exportScale(1000, 800, "high")).toBe(1);
    const p = pdfPagePlacement(3000, 2000, "a4");
    expect([p.pw, p.ph]).toEqual([297, 210]);
    expect(p.w).toBeCloseTo(297, 6);
    expect(p.y).toBeCloseTo(6, 6);
    const m = pdfPagePlacement(3000, 2000, "match");
    expect(m.pw).toBeCloseTo(254, 6);
    expect(m.ph).toBeCloseTo(169.3333, 3);
    expect(m.x).toBe(0);
    expect(pdfPagePlacement(2000, 3000, "letter").pw).toBe(215.9);
  });

  test("names", () => {
    expect(defaultDraftName("book", new Date("2026-11-01T15:23:00Z"))).toBe("Book scan 1 Nov 22:23");
    expect(defaultDraftName("sheet", new Date("2026-11-01T15:23:00Z"))).toBe("Worksheet scan 1 Nov 22:23");
    expect(exportFileBase(" a/b:c ")).toBe("a-b-c");
    expect(exportFileBase("  ")).toBe("scan");
    expect(zipEntryName("Maths", 11)).toBe("Maths-012.jpg");
  });

  test("shutter key", () => {
    const k = (o = {}) =>
      isShutterKey({ code: "Space", repeat: false, targetTag: "BODY", targetEditable: false, ...o });
    expect(k()).toBe(true);
    expect(k({ targetTag: "BUTTON" })).toBe(true);
    expect(k({ repeat: true })).toBe(false);
    expect(k({ code: "KeyU" })).toBe(false);
    for (const t of ["INPUT", "TEXTAREA", "SELECT"]) expect(k({ targetTag: t })).toBe(false);
    expect(k({ targetEditable: true })).toBe(false);
  });

  test("timeAgo", () => {
    expect(timeAgo(0, 30_000)).toBe("just now");
    expect(timeAgo(0, 300_000)).toBe("5 min ago");
    expect(timeAgo(0, 7_200_000)).toBe("2 h ago");
  });
});
