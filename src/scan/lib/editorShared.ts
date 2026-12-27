// Pure helpers for the Scanner's page editor (components/scanner/PageEditor,
// CropEditor, CleanEditor): fitting a picture into a canvas, mapping between
// screen and picture coordinates, crop-handle hit order, the magnifier, brush
// and edge-slider mappings, and keyboard rules. No DOM calls, so everything here
// is unit-tested. Geometry itself (handles, drags) stays in lib/scannerGeometry.ts.

import { cropHandles, insideRect, type CropDrag, type Pt, type Rect } from "./scannerGeometry";
import { MARGIN_MAX } from "./scannerShared";

// ------------------------------------------------------------------ fitting

export const EDITOR_PAD = 28;

/** Scale `s` and offset (ox, oy) that fit a w x h picture into a cw x ch box with `pad` on every side. */
export type FitView = { s: number; ox: number; oy: number };

export function fitView(w: number, h: number, cw: number, ch: number, pad = EDITOR_PAD): FitView {
  if (!(w > 0) || !(h > 0)) return { s: 1, ox: 0, oy: 0 };
  const s = Math.max(0.0001, Math.min((cw - pad * 2) / w, (ch - pad * 2) / h));
  return { s, ox: (cw - w * s) / 2, oy: (ch - h * s) / 2 };
}

export function toImagePoint(v: FitView, lx: number, ly: number): Pt {
  return { x: (lx - v.ox) / v.s, y: (ly - v.oy) / v.s };
}

export function toScreenPoint(v: FitView, p: Pt): Pt {
  return { x: v.ox + p.x * v.s, y: v.oy + p.y * v.s };
}

// -------------------------------------------------------------- crop handles

export const CORNER_HIT_PX = 20;
export const EDGE_HIT_PX = 16;
/** Preferred distance of the rotate knob above the top edge, then smaller ones when the room runs out. */
export const KNOB_STEPS_PX = [40, 32, 26, 20, 14];
const KNOB_ROOM_PX = 13;

/**
 * Screen distance of the rotate knob above the top edge: 40 px, or a smaller
 * step when the knob would fall off the canvas (a crop that fills the photo).
 */
export function knobOffsetPx(rect: Rect, v: FitView, cw: number, ch: number): number {
  for (const k of KNOB_STEPS_PX) {
    const rot = cropHandles(rect, null, k / v.s).find((h) => h.kind === "rot");
    if (!rot) break;
    const p = toScreenPoint(v, rot.p);
    if (p.x >= KNOB_ROOM_PX && p.x <= cw - KNOB_ROOM_PX && p.y >= KNOB_ROOM_PX && p.y <= ch - KNOB_ROOM_PX) return k;
  }
  return KNOB_STEPS_PX[KNOB_STEPS_PX.length - 1];
}

export type HitKind = "rot" | "fold" | "corner" | "edge" | "move";
export type CropHit = { kind: HitKind; key: string; sx: number; sy: number; p: Pt | null };

const HIT_ORDER: Exclude<HitKind, "move">[] = ["rot", "fold", "corner", "edge"];

/**
 * What is under a screen point `l`: rotate knob, then fold dot, then a corner
 * (20 px), then an edge bar (16 px) - the nearest of the first kind that hits -
 * then the inside of the rectangle (move), else nothing.
 */
export function cropHit(rect: Rect, fold: number | null, v: FitView, knobPx: number, l: Pt): CropHit | null {
  const handles = cropHandles(rect, fold, knobPx / v.s);
  for (const kind of HIT_ORDER) {
    const limit = kind === "edge" ? EDGE_HIT_PX : CORNER_HIT_PX;
    let best: { h: (typeof handles)[number]; d: number } | null = null;
    for (const h of handles) {
      if (h.kind !== kind) continue;
      const s = toScreenPoint(v, h.p);
      const d = Math.hypot(s.x - l.x, s.y - l.y);
      if (d < limit && (!best || d < best.d)) best = { h, d };
    }
    if (best) return { kind, key: best.h.key, sx: best.h.sx, sy: best.h.sy, p: best.h.p };
  }
  return insideRect(rect, toImagePoint(v, l.x, l.y)) ? { kind: "move", key: "move", sx: 0, sy: 0, p: null } : null;
}

/** The geometry drag that starts from a hit (`startImg` = the pointer in picture coordinates). */
export function dragFor(hit: CropHit, startImg: Pt): CropDrag {
  switch (hit.kind) {
    case "move":
      return { kind: "move", last: startImg };
    case "corner":
      return { kind: "corner", sx: hit.sx, sy: hit.sy };
    case "edge":
      return { kind: "edge", sx: hit.sx, sy: hit.sy };
    case "rot":
      return { kind: "rot" };
    default:
      return { kind: "fold" };
  }
}

export function cursorFor(hit: CropHit | null, dragging: boolean): string {
  if (!hit) return "default";
  if (dragging) return "grabbing";
  if (hit.kind === "move") return "move";
  if (hit.kind === "rot") return "alias";
  return "grab";
}

/** "3.4°" / "−3.4°" with a real minus sign. */
export function angleLabel(a: number): string {
  const deg = (a * 180) / Math.PI;
  const t = Math.abs(deg).toFixed(1);
  return `${deg < 0 && t !== "0.0" ? "−" : ""}${t}°`;
}

export function sizeLabel(r: Pick<Rect, "w" | "h">): string {
  return `${Math.round(r.w)} × ${Math.round(r.h)} px`;
}

/** Whether the crop changed enough to be worth applying (a click on a handle with no movement is not). */
export function sameCrop(a: { rect: Rect; fold: number | null }, b: { rect: Rect; fold: number | null }): boolean {
  const e = 1e-6;
  return (
    Math.abs(a.rect.cx - b.rect.cx) < e &&
    Math.abs(a.rect.cy - b.rect.cy) < e &&
    Math.abs(a.rect.w - b.rect.w) < e &&
    Math.abs(a.rect.h - b.rect.h) < e &&
    Math.abs(a.rect.a - b.rect.a) < e &&
    (a.fold === b.fold || (a.fold !== null && b.fold !== null && Math.abs(a.fold - b.fold) < e))
  );
}

// ------------------------------------------------------------------- magnifier

export const LOUPE_SIZE = 150;
export const LOUPE_ZOOM = 4;

/** The square of the picture (top-left and side, picture pixels) the magnifier shows around `p`. */
export function loupeSource(p: Pt, s: number, size = LOUPE_SIZE, zoom = LOUPE_ZOOM): { sx: number; sy: number; span: number } {
  const span = size / (s * zoom);
  return { sx: p.x - span / 2, sy: p.y - span / 2, span };
}

/**
 * Where the magnifier sits: up and left of the handle, flipped to the other
 * side when it would leave the stage, and always kept inside it.
 */
export function loupePlacement(
  lx: number,
  ly: number,
  stageW: number,
  stageH: number,
  size = LOUPE_SIZE,
  gap = 30,
  edge = 8,
): { left: number; top: number } {
  let left = lx - size - gap;
  let top = ly - size - gap;
  if (left < edge) left = lx + gap;
  if (top < edge) top = ly + gap;
  if (left + size > stageW - edge) left = stageW - size - edge;
  if (top + size > stageH - edge) top = stageH - size - edge;
  return { left: Math.max(0, left), top: Math.max(0, top) };
}

// --------------------------------------------------------------------- brush

export const BRUSH_MIN = 6;
export const BRUSH_MAX = 90;
export const BRUSH_DEFAULT = 28;
export const BRUSH_STEP = 4;

export function clampBrush(d: number): number {
  if (!Number.isFinite(d)) return BRUSH_DEFAULT;
  return Math.min(BRUSH_MAX, Math.max(BRUSH_MIN, Math.round(d)));
}

export function stepBrush(d: number, dir: 1 | -1): number {
  return clampBrush(d + dir * BRUSH_STEP);
}

/** Stroke radius relative to the page width, from the brush diameter and the page's width on screen (same unit). */
export function brushRadiusRel(diameter: number, displayWidth: number): number {
  return diameter / 2 / Math.max(1, displayWidth);
}

/** Keep stray points near the page; a point a little outside still erases the edge. */
export function clampRel(pt: [number, number]): [number, number] {
  const c = (v: number) => Math.min(1.5, Math.max(-0.5, v));
  return [c(pt[0]), c(pt[1])];
}

// ---------------------------------------------------------------- edge band

export const EDGE_SLIDER_MAX = 100;

/** Slider 0..100 to the stored fraction 0..MARGIN_MAX. */
export function marginFromSlider(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return (Math.min(EDGE_SLIDER_MAX, Math.max(0, v)) / EDGE_SLIDER_MAX) * MARGIN_MAX;
}

export function sliderFromMargin(m: number): number {
  if (!Number.isFinite(m) || m <= 0) return 0;
  return Math.min(EDGE_SLIDER_MAX, Math.round((m / MARGIN_MAX) * EDGE_SLIDER_MAX));
}

// ---------------------------------------------------- clean-up page placement

/** A picture placed on a canvas, in device pixels. */
export type Place = { x: number; y: number; w: number; h: number };

/** Device pixels per base-image pixel that make the page fit the canvas (cw/ch in CSS pixels). */
export function cleanScale(bw: number, bh: number, cw: number, ch: number, dpr: number, pad = EDITOR_PAD): number {
  return fitView(bw, bh, cw, ch, pad).s * dpr;
}

/** Centre a w x h picture (device pixels) on a canvas of cwDev x chDev device pixels. */
export function centerPlace(w: number, h: number, cwDev: number, chDev: number): Place {
  return { x: Math.floor((cwDev - w) / 2), y: Math.floor((chDev - h) / 2), w, h };
}

/** A device-pixel position on the canvas as a point relative to the page (0..1 across the page). */
export function pageRelPoint(place: Place, devX: number, devY: number): [number, number] {
  return [(devX - place.x) / Math.max(1, place.w), (devY - place.y) / Math.max(1, place.h)];
}

/**
 * Whether a press at a device-pixel point may start an eraser stroke: on the page
 * or within `marginDev` (about the brush radius) of it, so the edge can still be
 * erased, but a click in the dark letterbox does nothing.
 */
export function nearPage(place: Place, devX: number, devY: number, marginDev: number): boolean {
  return (
    devX >= place.x - marginDev &&
    devX <= place.x + place.w + marginDev &&
    devY >= place.y - marginDev &&
    devY <= place.y + place.h + marginDev
  );
}

/**
 * The picture on screen is stale when it was built for another base key than the
 * page has now (rotation, filter, brightness, crop changed and the new base is
 * still loading). Strokes are stored relative to the page's current orientation, so
 * none may be drawn on a stale picture.
 */
export function isBaseStale(loadedKey: string | null, currentKey: string | null): boolean {
  return loadedKey === null || currentKey === null || loadedKey !== currentKey;
}

// ------------------------------------------------------------------- keyboard

const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
// Inputs that take no typed text: Space does not belong to them (a slider keeps focus after a drag).
const NON_TEXT_INPUTS = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "file", "image", "color"]);

type KeyTarget = { tagName?: string; type?: string; isContentEditable?: boolean } | null;

/** Whether Space/Esc/shortcuts belong to the focused element: text fields, text areas, selects, editable content. */
export function isTypingTarget(t: KeyTarget): boolean {
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = (t.tagName ?? "").toUpperCase(); // a key event aimed at window/document has no tag
  if (!TYPING_TAGS.has(tag)) return false;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has(t.type ?? "");
  return true;
}

/** Elements that use the arrow keys themselves: anything typed into, a slider, a select. */
export function ownsArrowKeys(t: KeyTarget): boolean {
  if (isTypingTarget(t)) return true;
  return !!t && (t.tagName ?? "").toUpperCase() === "INPUT" && t.type === "range";
}

type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };

/** Cmd+Z on a Mac, Ctrl+Z elsewhere (not with Shift or Alt). */
export function isUndoKey(e: KeyLike): boolean {
  return e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
}

/** "[" makes the brush smaller (-1), "]" larger (1); 0 for any other key or with a modifier held. */
export function brushKeyDir(e: KeyLike): 1 | -1 | 0 {
  if (e.metaKey || e.ctrlKey || e.altKey) return 0;
  if (e.key === "[") return -1;
  if (e.key === "]") return 1;
  return 0;
}
