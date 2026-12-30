import { describe, expect, test } from "vitest";
import { findPage, findSpreadFold, flattenGrey } from "./pageDetect";
import { rectQuad, type Pt, type Rect } from "./scannerGeometry";

type Rgb = [number, number, number];
type Scene = {
  w?: number;
  h?: number;
  /** The page or the open book. */
  rect?: Rect | null;
  /** How much wider the bottom is than the top, as under a camera that looks at a slant. */
  slant?: number;
  mat?: Rgb;
  /** The mat gets this much brighter from the left of the picture to the right. */
  glow?: number;
  grain?: number;
  paper?: Rgb;
  /** A children's book: coloured pictures, a dark band along the bottom of the paper, a page shaded to the spine. */
  pictures?: boolean;
  /** Where the book folds, and how far that line leans (bottom minus top), as fractions of the width. */
  fold?: number | null;
  tilt?: number;
  /** The shadow the book throws on the mat. */
  shadow?: boolean;
  /** Skin-coloured ovals: x, y, radius x, radius y in pixels. */
  hands?: number[][];
};

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A photo from above: a mat, and on it a page or an open book. */
function scene(o: Scene): Uint8ClampedArray {
  const w = o.w ?? 320;
  const h = o.h ?? 240;
  const mat = o.mat ?? [28, 26, 24];
  const paper = o.paper ?? [236, 234, 228];
  const rect = o.rect === undefined ? { cx: w / 2, cy: h / 2, w: w * 0.7, h: h * 0.7, a: 0 } : o.rect;
  const rand = rng(7);
  const out = new Uint8ClampedArray(w * h * 4);
  const acc = [0, 0, 0];
  const colourAt = (x: number, y: number): Rgb => {
    for (const [hx, hy, rx, ry] of o.hands ?? []) if (((x - hx) / rx) ** 2 + ((y - hy) / ry) ** 2 < 1) return [196, 150, 122];
    const light = 1 + (o.glow ?? 0) * (x / w - 0.5);
    const wood = 1 + (o.grain ?? 0) * Math.sin(y * 1.7 + Math.sin(x * 0.05) * 3);
    let bg: Rgb = [mat[0] * light * wood, mat[1] * light * wood, mat[2] * light * wood];
    if (!rect) return bg;
    const dx = x - rect.cx;
    const dy = y - rect.cy;
    const v = (-dx * Math.sin(rect.a) + dy * Math.cos(rect.a)) / rect.h + 0.5;
    const wide = 1 + (o.slant ?? 0) * (v - 0.5);
    const u = (dx * Math.cos(rect.a) + dy * Math.sin(rect.a)) / (rect.w * wide) + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      if (o.shadow) {
        const off = Math.max(-u, u - 1, 0) * rect.w + Math.max(-v, v - 1, 0) * rect.h;
        const dark = 1 - 0.3 * Math.exp(-off / (w * 0.012));
        bg = [bg[0] * dark, bg[1] * dark, bg[2] * dark];
      }
      return bg;
    }
    let c: Rgb = [...paper];
    if (o.pictures) {
      if (v > 0.9) c = [44, 62, 30]; // grass along the bottom of both pages
      else if ((u - 0.25) ** 2 + ((v - 0.6) * 0.7) ** 2 < 0.012) c = [40, 70, 150];
      else if ((u - 0.72) ** 2 + ((v - 0.3) * 0.7) ** 2 < 0.008) c = [200, 60, 50];
      else if (u < 0.06) c = [70, 110, 60]; // a plant down the outer edge of the left page
      else if (u > 0.55 && u < 0.9 && v > 0.5 && v < 0.75) c = [220, 200, 90];
    }
    if (o.fold != null) {
      const d = u - o.fold - (o.tilt ?? 0) * (v - 0.5);
      // the left page curves down into the spine and is shaded there; the spine itself is a thin dark line
      const shade = (d < 0 ? 1 - 0.14 * Math.exp(d / 0.07) : 1) * (1 - 0.3 * Math.exp(-0.5 * (d / 0.006) ** 2));
      c = [c[0] * shade, c[1] * shade, c[2] * shade];
    }
    return c;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      acc.fill(0);
      for (const [sx, sy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const c = colourAt(x + sx, y + sy);
        for (let k = 0; k < 3; k++) acc[k] += c[k] / 4;
      }
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[i + k] = acc[k] + (rand() - 0.5) * 8;
      out[i + 3] = 255;
    }
  return out;
}

/** The furthest any corner of `got` is from the same corner of `want`, in pixels. */
function cornersApart(got: Rect, want: Rect): number {
  const a = rectQuad(got);
  const b = rectQuad(want);
  return Math.max(...a.map((p: Pt, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
}

describe("finding the page", () => {
  const W = 320;
  const H = 240;
  const at = (a: number, w = 200, h = 140): Rect => ({ cx: 164, cy: 118, w, h, a });

  test("a white sheet on the dark mat, straight or turned", () => {
    for (const a of [0, 0.05, -0.12, 0.3, -0.5]) {
      const rect = at(a, 130, 170);
      const found = findPage(scene({ rect }), W, H);
      expect(found, `turned ${a}`).not.toBeNull();
      expect(cornersApart(found!.rect, rect), `turned ${a}`).toBeLessThan(1);
    }
  });

  test("a picture book on a wooden desk: dark pictures at the paper's edge still belong to the page", () => {
    for (const a of [0, 0.035, -0.06]) {
      const rect = at(a, 240, 160);
      const found = findPage(
        scene({ rect, mat: [58, 40, 30], grain: 0.12, glow: 0.5, pictures: true, fold: 0.5, shadow: true }),
        W,
        H,
      );
      expect(found, `turned ${a}`).not.toBeNull();
      expect(cornersApart(found!.rect, rect), `turned ${a}`).toBeLessThan(3);
    }
  });

  test("hands holding the book down do not move the rectangle", () => {
    const rect = at(0.02, 240, 160);
    const hands = [
      [40, 205, 22, 40],
      [290, 200, 20, 45],
    ];
    const found = findPage(scene({ rect, mat: [58, 40, 30], grain: 0.1, pictures: true, fold: 0.5, hands }), W, H);
    expect(cornersApart(found!.rect, rect)).toBeLessThan(3);
  });

  test("a book seen at a slant gets the rectangle that splits the difference", () => {
    const rect = at(0.03, 230, 160);
    const found = findPage(scene({ rect, slant: 0.06, pictures: true, fold: 0.5 }), W, H)!;
    expect(Math.abs(found.rect.a - rect.a)).toBeLessThan(0.012);
    expect(Math.abs(found.rect.w - rect.w)).toBeLessThan(4);
    expect(Math.abs(found.rect.h - rect.h)).toBeLessThan(3);
  });

  test("white paper on a pale desk", () => {
    const rect = at(-0.04, 150, 180);
    const found = findPage(scene({ rect, mat: [176, 170, 160], glow: 0.2, shadow: true }), W, H);
    expect(cornersApart(found!.rect, rect)).toBeLessThan(4);
  });

  test("a page that runs out of the picture is found as far as it shows", () => {
    const found = findPage(scene({ rect: { cx: 160, cy: 170, w: 200, h: 200, a: 0 } }), W, H)!;
    expect(found.rect.cy - found.rect.h / 2).toBeCloseTo(70, 0);
    expect(found.rect.cy + found.rect.h / 2).toBeGreaterThan(H - 2);
    expect(Math.abs(found.rect.w - 200)).toBeLessThan(2);
  });

  test("an empty mat has no page, however unevenly it is lit", () => {
    expect(findPage(scene({ rect: null }), W, H)).toBeNull();
    expect(findPage(scene({ rect: null, mat: [90, 70, 50], grain: 0.15, glow: 0.8 }), W, H)).toBeNull();
    expect(findPage(scene({ rect: null, hands: [[30, 200, 25, 50]] }), W, H)).toBeNull();
  });

  test("the fold of the book it found, also when the book is seen at a slant and the fold leans", () => {
    for (const [fold, tilt] of [
      [0.5, 0],
      [0.48, 0.03],
      [0.52, -0.045],
    ]) {
      const w = 640;
      const h = 480;
      const rect = { cx: 325, cy: 236, w: 480, h: 320, a: 0.02 };
      const px = scene({ w, h, rect, mat: [58, 40, 30], grain: 0.1, pictures: true, fold, tilt, shadow: true });
      const found = findPage(px, w, h)!;
      expect(cornersApart(found.rect, rect)).toBeLessThan(5);
      const got = findSpreadFold(px, w, h, found.rect);
      expect(Math.abs(got.fold - fold), `fold ${fold}`).toBeLessThan(0.008);
      expect(Math.abs(got.tilt - tilt), `tilt ${tilt}`).toBeLessThan(0.011);
    }
  });

  test("flattening reads the rectangle the right way up", () => {
    const rect = at(0.3, 100, 60);
    const px = scene({ rect, fold: 0.25 });
    const grey = flattenGrey(px, W, H, rect, 100, 60);
    const column = (x: number) => Array.from({ length: 40 }, (_, y) => grey[(y + 10) * 100 + x]).reduce((s, v) => s + v, 0) / 40;
    expect(column(25)).toBeLessThan(column(60) - 30); // the spine is at a quarter
    expect(column(75)).toBeGreaterThan(column(60) - 8);
  });
});
