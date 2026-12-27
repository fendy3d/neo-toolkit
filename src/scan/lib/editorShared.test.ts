import { describe, expect, it } from "vitest";
import { cropHandles, type Rect } from "./scannerGeometry";
import { MARGIN_MAX } from "./scannerShared";
import {
  angleLabel,
  brushKeyDir,
  brushRadiusRel,
  BRUSH_MAX,
  BRUSH_MIN,
  centerPlace,
  clampBrush,
  clampRel,
  cleanScale,
  cropHit,
  cursorFor,
  dragFor,
  fitView,
  isTypingTarget,
  isBaseStale,
  isUndoKey,
  knobOffsetPx,
  loupePlacement,
  loupeSource,
  marginFromSlider,
  nearPage,
  ownsArrowKeys,
  pageRelPoint,
  sameCrop,
  sizeLabel,
  sliderFromMargin,
  stepBrush,
  toImagePoint,
  toScreenPoint,
} from "./editorShared";

const rect: Rect = { cx: 500, cy: 400, w: 600, h: 400, a: 0 };

describe("fitView / coordinate mapping", () => {
  it("fits with padding and centres", () => {
    const v = fitView(1000, 500, 600, 400, 28);
    expect(v.s).toBeCloseTo(0.544, 3); // width limited: 544 / 1000
    expect(v.ox).toBeCloseTo(28, 5);
    expect(v.oy).toBeCloseTo((400 - 500 * v.s) / 2, 5);
  });

  it("round-trips a point between screen and picture", () => {
    const v = fitView(4000, 3000, 900, 700);
    const p = { x: 1234, y: 2345 };
    const s = toScreenPoint(v, p);
    const back = toImagePoint(v, s.x, s.y);
    expect(back.x).toBeCloseTo(p.x, 6);
    expect(back.y).toBeCloseTo(p.y, 6);
  });

  it("never returns a zero or negative scale for a tiny canvas", () => {
    expect(fitView(1000, 1000, 40, 40).s).toBeGreaterThan(0);
    expect(fitView(0, 0, 400, 400).s).toBe(1);
  });
});

describe("cropHit order", () => {
  const v = fitView(1000, 800, 1000, 800, 0); // scale 1, no offset: screen = picture
  const knob = 40;

  it("rotate knob wins over everything", () => {
    const rot = cropHandles(rect, null, knob / v.s).find((h) => h.kind === "rot")!;
    const hit = cropHit(rect, 0.5, v, knob, { x: rot.p.x, y: rot.p.y });
    expect(hit?.kind).toBe("rot");
  });

  it("fold dot wins over the inside of the rectangle", () => {
    const hit = cropHit(rect, 0.5, v, knob, { x: 500, y: 400 });
    expect(hit?.kind).toBe("fold");
  });

  it("a corner (20 px) wins over an edge and over inside; an edge hits within 16 px", () => {
    const c0 = { x: 200, y: 200 }; // top-left corner
    expect(cropHit(rect, null, v, knob, { x: c0.x + 5, y: c0.y + 5 })?.kind).toBe("corner");
    expect(cropHit(rect, null, v, knob, { x: 500, y: 200 + 10 })?.kind).toBe("edge");
    // 19 px from the corner along the edge is still the corner; beyond 20 px it is the edge bar or inside
    expect(cropHit(rect, null, v, knob, { x: c0.x + 19, y: c0.y })?.kind).toBe("corner");
    expect(cropHit(rect, null, v, knob, { x: c0.x + 60, y: c0.y + 30 })?.kind).toBe("move");
  });

  it("picks the nearest corner and reports its direction", () => {
    const hit = cropHit(rect, null, v, knob, { x: 795, y: 595 }); // bottom-right corner is (800,600)
    expect(hit).toMatchObject({ kind: "corner", key: "c2", sx: 1, sy: 1 });
  });

  it("inside is move, outside is nothing", () => {
    expect(cropHit(rect, null, v, knob, { x: 450, y: 350 })?.kind).toBe("move");
    expect(cropHit(rect, null, v, knob, { x: 50, y: 50 })).toBeNull();
  });

  it("a rotated rectangle is hit where its corners really are", () => {
    const r: Rect = { ...rect, a: Math.PI / 6 };
    const c0 = cropHandles(r, null, 1).find((h) => h.key === "c0")!;
    expect(cropHit(r, null, v, knob, { x: c0.p.x + 3, y: c0.p.y - 2 })?.key).toBe("c0");
  });

  it("builds the geometry drag from a hit", () => {
    expect(dragFor({ kind: "move", key: "move", sx: 0, sy: 0, p: null }, { x: 3, y: 4 })).toEqual({ kind: "move", last: { x: 3, y: 4 } });
    expect(dragFor({ kind: "corner", key: "c3", sx: -1, sy: 1, p: null }, { x: 0, y: 0 })).toEqual({ kind: "corner", sx: -1, sy: 1 });
    expect(dragFor({ kind: "edge", key: "e1", sx: 1, sy: 0, p: null }, { x: 0, y: 0 })).toEqual({ kind: "edge", sx: 1, sy: 0 });
    expect(dragFor({ kind: "rot", key: "rot", sx: 0, sy: 0, p: null }, { x: 0, y: 0 })).toEqual({ kind: "rot" });
    expect(dragFor({ kind: "fold", key: "fold", sx: 0, sy: 0, p: null }, { x: 0, y: 0 })).toEqual({ kind: "fold" });
  });

  it("gives cursor feedback", () => {
    expect(cursorFor(null, false)).toBe("default");
    expect(cursorFor({ kind: "move", key: "move", sx: 0, sy: 0, p: null }, false)).toBe("move");
    expect(cursorFor({ kind: "move", key: "move", sx: 0, sy: 0, p: null }, true)).toBe("grabbing");
    expect(cursorFor({ kind: "rot", key: "rot", sx: 0, sy: 0, p: null }, false)).toBe("alias");
    expect(cursorFor({ kind: "corner", key: "c0", sx: -1, sy: -1, p: null }, false)).toBe("grab");
  });
});

describe("knobOffsetPx", () => {
  it("is 40 px when there is room above the crop", () => {
    const v = fitView(1000, 800, 1000, 800, 28);
    expect(knobOffsetPx({ cx: 500, cy: 400, w: 800, h: 500, a: 0 }, v, 1000, 800)).toBe(40);
  });

  it("shrinks when the crop fills the photo and the knob would leave the canvas", () => {
    const v = fitView(1000, 800, 1000, 800, 28);
    const k = knobOffsetPx({ cx: 500, cy: 400, w: 1000, h: 800, a: 0 }, v, 1000, 800);
    expect(k).toBeLessThan(40);
    expect(k).toBeGreaterThanOrEqual(14);
    const rot = cropHandles({ cx: 500, cy: 400, w: 1000, h: 800, a: 0 }, null, k / v.s).find((h) => h.kind === "rot")!;
    expect(toScreenPoint(v, rot.p).y).toBeGreaterThanOrEqual(13);
  });
});

describe("labels and equality", () => {
  it("formats the angle with a real minus sign", () => {
    expect(angleLabel((3.44 * Math.PI) / 180)).toBe("3.4°");
    expect(angleLabel((-3.44 * Math.PI) / 180)).toBe("−3.4°");
    expect(angleLabel(0)).toBe("0.0°");
    expect(angleLabel(-0.00001)).toBe("0.0°");
  });

  it("formats the size", () => {
    expect(sizeLabel({ w: 1234.4, h: 987.6 })).toBe("1234 × 988 px");
  });

  it("sameCrop ignores float noise and spots a real change", () => {
    const a = { rect, fold: 0.5 };
    expect(sameCrop(a, { rect: { ...rect, cx: rect.cx + 1e-9 }, fold: 0.5 })).toBe(true);
    expect(sameCrop(a, { rect: { ...rect, cx: rect.cx + 1 }, fold: 0.5 })).toBe(false);
    expect(sameCrop(a, { rect, fold: 0.6 })).toBe(false);
    expect(sameCrop({ rect, fold: null }, { rect, fold: null })).toBe(true);
    expect(sameCrop({ rect, fold: null }, { rect, fold: 0.5 })).toBe(false);
  });
});

describe("magnifier", () => {
  it("shows a 150 px window at 4x: the span is 37.5 screen px of picture", () => {
    const src = loupeSource({ x: 100, y: 200 }, 1);
    expect(src.span).toBeCloseTo(37.5, 6);
    expect(src.sx).toBeCloseTo(100 - 18.75, 6);
    expect(src.sy).toBeCloseTo(200 - 18.75, 6);
    expect(loupeSource({ x: 0, y: 0 }, 0.25).span).toBeCloseTo(150, 6);
  });

  it("sits up and left of the handle by default", () => {
    expect(loupePlacement(500, 400, 900, 700)).toEqual({ left: 320, top: 220 });
  });

  it("flips to the other side near the top or left edge", () => {
    expect(loupePlacement(60, 60, 900, 700)).toEqual({ left: 90, top: 90 });
  });

  it("stays inside the stage near the bottom or right edge", () => {
    const p = loupePlacement(20, 690, 300, 300); // forced flip then clamp
    expect(p.left + 150).toBeLessThanOrEqual(300 - 8);
    expect(p.top + 150).toBeLessThanOrEqual(300 - 8);
    expect(p.left).toBeGreaterThanOrEqual(0);
  });
});

describe("brush", () => {
  it("clamps and steps within 6..90", () => {
    expect(clampBrush(2)).toBe(BRUSH_MIN);
    expect(clampBrush(500)).toBe(BRUSH_MAX);
    expect(clampBrush(NaN)).toBe(28);
    expect(stepBrush(28, 1)).toBe(32);
    expect(stepBrush(28, -1)).toBe(24);
    expect(stepBrush(BRUSH_MIN, -1)).toBe(BRUSH_MIN);
    expect(stepBrush(BRUSH_MAX, 1)).toBe(BRUSH_MAX);
  });

  it("derives a page-relative radius from screen pixels", () => {
    expect(brushRadiusRel(28, 560)).toBeCloseTo(0.025, 6);
    expect(brushRadiusRel(28, 0)).toBeGreaterThan(0);
  });

  it("clamps stray points", () => {
    expect(clampRel([0.3, 0.7])).toEqual([0.3, 0.7]);
    expect(clampRel([-3, 9])).toEqual([-0.5, 1.5]);
  });

  it("maps modifier-free bracket keys", () => {
    const k = (key: string, over: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      ...over,
    });
    expect(brushKeyDir(k("["))).toBe(-1);
    expect(brushKeyDir(k("]"))).toBe(1);
    expect(brushKeyDir(k("]", { metaKey: true }))).toBe(0);
    expect(brushKeyDir(k("a"))).toBe(0);
    expect(isUndoKey(k("z", { metaKey: true }))).toBe(true);
    expect(isUndoKey(k("Z", { ctrlKey: true }))).toBe(true);
    expect(isUndoKey(k("z", { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isUndoKey(k("z"))).toBe(false);
  });
});

describe("edge slider mapping", () => {
  it("maps 0..100 to 0..MARGIN_MAX and back", () => {
    expect(marginFromSlider(0)).toBe(0);
    expect(marginFromSlider(100)).toBeCloseTo(MARGIN_MAX, 10);
    expect(marginFromSlider(50)).toBeCloseTo(MARGIN_MAX / 2, 10);
    expect(marginFromSlider(500)).toBeCloseTo(MARGIN_MAX, 10);
    expect(marginFromSlider(-4)).toBe(0);
    expect(marginFromSlider(NaN)).toBe(0);
    for (const v of [0, 1, 17, 50, 99, 100]) expect(sliderFromMargin(marginFromSlider(v))).toBe(v);
    expect(sliderFromMargin(0.5)).toBe(100);
    expect(sliderFromMargin(-1)).toBe(0);
  });
});

describe("clean-up placement", () => {
  it("scales by device pixel ratio and centres in device pixels", () => {
    expect(cleanScale(1000, 1000, 600, 600, 2)).toBeCloseTo(((600 - 56) / 1000) * 2, 8);
    expect(centerPlace(400, 300, 1000, 800)).toEqual({ x: 300, y: 250, w: 400, h: 300 });
  });

  it("maps a device point to the page and back to the middle", () => {
    const place = centerPlace(400, 300, 1000, 800);
    expect(pageRelPoint(place, 500, 400)).toEqual([0.5, 0.5]);
    expect(pageRelPoint(place, 300, 250)).toEqual([0, 0]);
    expect(pageRelPoint(place, 700, 550)).toEqual([1, 1]);
  });
});

describe("key targets", () => {
  it("text fields type; sliders and buttons do not", () => {
    expect(isTypingTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: "INPUT", type: "range" })).toBe(false);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({})).toBe(false); // window / document
  });

  it("arrow keys belong to sliders and selects as well as text", () => {
    expect(ownsArrowKeys({ tagName: "INPUT", type: "range" })).toBe(true);
    expect(ownsArrowKeys({ tagName: "SELECT" })).toBe(true);
    expect(ownsArrowKeys({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(ownsArrowKeys({ tagName: "BUTTON" })).toBe(false);
    expect(ownsArrowKeys({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(ownsArrowKeys(null)).toBe(false);
  });
});

describe("nearPage", () => {
  const place = { x: 100, y: 50, w: 400, h: 600 };
  it("accepts the page and a margin around it, rejects the letterbox", () => {
    expect(nearPage(place, 300, 300, 14)).toBe(true);
    expect(nearPage(place, 90, 300, 14)).toBe(true); // within the brush radius of the left edge
    expect(nearPage(place, 85, 300, 14)).toBe(false);
    expect(nearPage(place, 300, 40, 14)).toBe(true);
    expect(nearPage(place, 300, 30, 14)).toBe(false);
    expect(nearPage(place, 510, 660, 14)).toBe(true);
    expect(nearPage(place, 520, 300, 14)).toBe(false);
    expect(nearPage(place, 5, 5, 14)).toBe(false);
  });
});

describe("isBaseStale", () => {
  it("is stale unless the loaded base is for the page's current key", () => {
    expect(isBaseStale("a|0", "a|0")).toBe(false);
    expect(isBaseStale("a|0", "a|90")).toBe(true); // rotated, new base still loading
    expect(isBaseStale(null, "a|0")).toBe(true);
    expect(isBaseStale("a|0", null)).toBe(true);
  });
});
