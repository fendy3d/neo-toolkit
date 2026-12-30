// Shared scanner types and pure page maths: no DOM, so everything here is unit-tested.

import type { Rect } from "./scannerGeometry";

export type ScanMode = "sheet" | "book";
export type PageSide = "S" | "L" | "R";
/** Which cover of a book a photo shows. */
export type Cover = "front" | "back";
export type ScanFilter = "original" | "enhanced" | "grey" | "bw";
export type Rotation = 0 | 90 | 180 | 270;

/** Points are relative to the page width/height; `r` is relative to the width. */
export type Stroke = { pts: [number, number][]; r: number; color: "paper" | "#ffffff" };

export type Shot = {
  id: string;
  w: number;
  h: number;
  mode: ScanMode;
  rect: Rect;
  fold: number | null;
  /** How far the fold leans: bottom minus top, as a fraction of the width. Missing in older drafts: upright. */
  tilt?: number;
  detected: boolean;
  auto: { rect: Rect; fold: number | null };
  /** Set on the photo of a book's cover. */
  cover?: Cover;
};

export type Page = {
  id: string;
  shotId: string;
  side: PageSide;
  filter: ScanFilter;
  bright: number;
  rot: Rotation;
  strokes: Stroke[];
  margin: number | null;
  paper: string | null;
  w: number | null;
  h: number | null;
};

export type DraftDoc = {
  v: 1;
  filter: ScanFilter;
  camBright: number;
  margin: number;
  shots: Record<string, Shot>;
  pages: Page[];
  /** A new book scan: the covers still to be asked for, in order. Missing: covers are never asked for. */
  askCovers?: Cover[];
};

export type DraftMeta = {
  id: string;
  name: string;
  mode: ScanMode;
  pageCount: number;
  coverThumb: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ScanObjectKind = "shot" | "page" | "thumb";

const SCAN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isScanId(s: unknown): s is string {
  return typeof s === "string" && SCAN_ID_RE.test(s);
}

export const MAX_NAME_CHARS = 120;
export const MAX_COVER_CHARS = 60_000;

// ---------------------------------------------------------------- brightness

export const BRIGHT_MIN = -60;
export const BRIGHT_MAX = 100;

/** Brightness as a gamma curve: lifts mid/dark tones while white and black stay put. */
export function gammaFor(b: number): number {
  return Math.pow(2, -(b || 0) / 70);
}

export function gammaLut(b: number): Uint8ClampedArray {
  const g = gammaFor(b);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(v / 255, g);
  return lut;
}

/** Black and white points of a 256-bin luma histogram (1.5% and 88% points). */
export function levelsFromHistogram(hist: ArrayLike<number>): { lo: number; hi: number } {
  let tot = 0;
  for (let v = 0; v < 256; v++) tot += hist[v] ?? 0;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc < tot * 0.015) lo = v;
    if (acc < tot * 0.88) hi = v;
  }
  hi = Math.max(hi, lo + 40);
  return { lo, hi };
}

// ------------------------------------------------------------ fold and paper

/** Where a book folds: `fold` across the rectangle at half height, and how far it leans (bottom minus top). Fractions of the width. */
export type Fold = { fold: number; tilt: number };

/**
 * Finds the book's fold in a flattened grey picture of the spread.
 *
 * The fold is a line down the whole spread: a step from the shaded page that curves into it to the bright one, or
 * a dip where both pages go down. Pictures, text and table lines take up only part of the height, so a line counts
 * for what at least 80% of its rows agree on. It may lean, because a book is rarely square to the camera.
 * The middle is preferred when little is visible.
 */
export function pickFold(gray: ArrayLike<number>, w: number, h: number): Fold {
  const MAX_TILT = 0.06; // a spread seen at a slant: the rectangle follows its outside, the fold leans inside it
  const TILT_STEP = 0.005;
  const FAR = [5, 10, 18].map((d) => Math.round((d / 360) * w)); // a dip is compared with the paper this far away
  const lo = Math.round(w * 0.32);
  const hi = Math.round(w * 0.68);
  const from = lo - Math.ceil((MAX_TILT * w) / 2) - 1;
  const cols = hi - lo + 2 * (lo - from);

  // What every strip of rows says about every column: how much brighter it gets there, and how much darker it is
  // than both sides (at three distances). Some 64 strips: enough to tell a line down the page from a picture.
  const y0 = Math.round(h * 0.04);
  const strip = Math.max(1, Math.floor((h * 0.92) / 64));
  const rows = Math.max(0, Math.floor((h * 0.96 - y0) / strip));
  let best: Fold = { fold: 0.5, tilt: 0 };
  if (rows < 4 || cols < 4) return best;
  const heights = new Float32Array(rows);
  const steps = new Float32Array(rows * cols);
  const dips = FAR.map(() => new Float32Array(rows * cols));
  const sum = new Float64Array(w + 1);
  const mean = (a: number, b: number) => {
    const x0 = Math.max(0, a);
    const x1 = Math.min(w, b + 1);
    return (sum[x1] - sum[x0]) / (x1 - x0);
  };
  for (let r = 0; r < rows; r++) {
    const y = y0 + r * strip;
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = 0; k < strip; k++) v += gray[(y + k) * w + x];
      sum[x + 1] = sum[x] + v / strip;
    }
    heights[r] = (y + strip / 2) / h - 0.5;
    for (let i = 0; i < cols; i++) {
      const x = from + i;
      const left = mean(x - 2, x - 1);
      const right = mean(x + 1, x + 2);
      steps[r * cols + i] = (right - left) / Math.max(60, left, right);
      const here = mean(x - 1, x + 1);
      for (let n = 0; n < FAR.length; n++) {
        const d = FAR[n];
        const side = Math.min(mean(x - d - 2, x - d + 2), mean(x + d - 2, x + d + 2));
        dips[n][r * cols + i] = (side - here) / Math.max(60, side);
      }
    }
  }

  const low = Math.floor(rows * 0.2);
  const keep = new Float32Array(low + 1);
  const lean = new Int32Array(rows);
  /**
   * What at least 80% of the rows reach along the line through column `i` (the (low + 1)-th smallest value, times
   * `sign`), or `floor` when that is no more than `floor`: most lines are given up after a few rows.
   */
  const agreed = (strips: Float32Array, i: number, sign: number, floor: number) => {
    let below = 0;
    for (let r = 0; r < rows; r++)
      if (sign * strips[r * cols + i + lean[r]] <= floor && ++below > low) return floor;
    let n = 0;
    for (let r = 0; r < rows; r++) {
      const v = sign * strips[r * cols + i + lean[r]];
      if (n > low && v >= keep[low]) continue;
      let k = n > low ? low : n++;
      for (; k > 0 && keep[k - 1] > v; k--) keep[k] = keep[k - 1];
      keep[k] = v;
    }
    return keep[low];
  };
  let bestScore = 0;
  const steepest = Math.round(MAX_TILT / TILT_STEP);
  // upright first: it is the likeliest, and a good line found early lets the others be given up sooner
  for (let n = 0; n <= 2 * steepest; n++) {
    const tilt = (n % 2 ? (n + 1) / 2 : -(n / 2) || 0) * TILT_STEP;
    for (let r = 0; r < rows; r++) lean[r] = Math.round(tilt * w * heights[r]);
    for (let x = lo; x < hi; x++) {
      const i = x - from;
      const weight = Math.exp(-0.5 * ((x / w - 0.5) / 0.08) ** 2) * (1 - 2 * Math.abs(tilt));
      const beat = bestScore / weight - 0.003; // what this line has to beat
      let seen = agreed(steps, i, 1, beat);
      seen = agreed(steps, i, -1, seen);
      for (const d of dips) seen = agreed(d, i, 1, seen);
      const score = (seen + 0.003) * weight;
      if (seen > beat && score > bestScore) {
        bestScore = score;
        best = { fold: x / w, tilt };
      }
    }
  }
  return best;
}

/** Steadies the fold line over the live picture: the middle one of the last five readings. */
export function steadyFold(): (f: Fold) => Fold {
  const last: Fold[] = [];
  const middle = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)];
  return (f) => {
    last.push(f);
    if (last.length > 5) last.shift();
    return { fold: middle(last.map((l) => l.fold)), tilt: middle(last.map((l) => l.tilt)) };
  };
}

/**
 * Steadies the page outline over the live picture. While the page lies still, the readings are averaged so the
 * outline does not tremble; as soon as the page moves (a corner by more than 1.5% of the page), the outline
 * jumps to it without lagging behind.
 */
export function steadyRect(): (r: Rect | null) => Rect | null {
  let at: Rect | null = null;
  return (r) => {
    if (!r || !at) return (at = r);
    const size = Math.max(r.w, r.h);
    const turned = Math.abs(r.a - at.a) * size * 0.5; // how far a corner moves when the page turns
    const moved =
      Math.max(Math.abs(r.cx - at.cx), Math.abs(r.cy - at.cy)) + Math.max(Math.abs(r.w - at.w), Math.abs(r.h - at.h)) / 2 + turned;
    if (moved > size * 0.015) return (at = r);
    const mix = (a: number, b: number) => a + (b - a) * 0.35;
    return (at = { cx: mix(at.cx, r.cx), cy: mix(at.cy, r.cy), w: mix(at.w, r.w), h: mix(at.h, r.h), a: mix(at.a, r.a) });
  };
}

/** Paper colour: average of the 5%-40% brightest pixels of an RGBA buffer, as #rrggbb. */
export function paperFromPixels(rgba: ArrayLike<number>): string {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return "#ffffff";
  const px: number[][] = [];
  for (let i = 0; i < n * 4; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    px.push([r, g, b, r * 0.299 + g * 0.587 + b * 0.114]);
  }
  px.sort((a, b) => b[3] - a[3]);
  const top = px.slice(Math.floor(px.length * 0.05), Math.max(2, Math.floor(px.length * 0.4)));
  if (top.length === 0) return "#ffffff";
  const avg = [0, 1, 2].map((j) => Math.round(top.reduce((a, p) => a + p[j], 0) / top.length));
  return "#" + avg.map((v) => v.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------- margins

export const MARGIN_MAX = 0.1;

/** One draft-wide value, unless the page has its own (margin set, even to 0). */
export function effectiveMargin(page: Pick<Page, "margin">, doc: Pick<DraftDoc, "margin">): number {
  return page.margin != null ? page.margin : doc.margin || 0;
}

/** Width in pixels of the white edge band: a fraction of the page's short side. */
export function marginBandPx(W: number, H: number, m: number): number {
  return Math.min(W, H) * m;
}

// ------------------------------------------------------- rotation and strokes

/** Rotate strokes with their page so they stay on the same spot of the paper. */
export function rotateStrokes(strokes: Stroke[], dir: 1 | -1, oldW: number, oldH: number): Stroke[] {
  return strokes.map((s) => ({
    ...s,
    pts: s.pts.map(([x, y]): [number, number] => (dir > 0 ? [1 - y, x] : [y, 1 - x])),
    r: (s.r * oldW) / oldH,
  }));
}

export function nextRotation(rot: Rotation, dir: 1 | -1): Rotation {
  return ((rot + (dir > 0 ? 90 : 270)) % 360) as Rotation;
}

/** Append a point unless it is within `minStep` of the last one. Returns whether it appended. */
export function addStrokePoint(stroke: Stroke, pt: [number, number], minStep = 0.002): boolean {
  const last = stroke.pts[stroke.pts.length - 1];
  if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < minStep) return false;
  stroke.pts.push(pt);
  return true;
}

// -------------------------------------------------------------------- export

export type Quality = "high" | "std" | "small";
export const QUALITY: Record<Quality, { maxSide: number; q: number }> = {
  high: { maxSide: 3400, q: 0.9 },
  std: { maxSide: 2800, q: 0.8 },
  small: { maxSide: 1800, q: 0.62 },
};

/** Scale factor (never above 1) that brings the longest side within the quality's cap. */
export function exportScale(w: number, h: number, quality: Quality): number {
  return Math.min(1, QUALITY[quality].maxSide / Math.max(w, h));
}

export type PdfSize = "a4" | "letter" | "match";

/** Page and image placement in millimetres: a landscape image gets a landscape page, fitted and centred. */
export function pdfPagePlacement(
  imgW: number,
  imgH: number,
  size: PdfSize,
): { pw: number; ph: number; x: number; y: number; w: number; h: number } {
  if (size === "match") {
    const pw = (imgW / 300) * 25.4;
    const ph = (imgH / 300) * 25.4;
    return { pw, ph, x: 0, y: 0, w: pw, h: ph };
  }
  let [pw, ph] = size === "a4" ? [210, 297] : [215.9, 279.4];
  if (imgW > imgH) [pw, ph] = [ph, pw];
  const k = Math.min(pw / imgW, ph / imgH);
  const w = imgW * k;
  const h = imgH * k;
  return { pw, ph, x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

// --------------------------------------------------------------------- names

export function defaultDraftName(mode: ScanMode, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${mode === "book" ? "Book" : "Worksheet"} scan ${get("day")} ${get("month")} ${get("hour")}:${get("minute")}`;
}

export function exportFileBase(name: string): string {
  // Windows refuses a name that ends in a dot
  return name.replace(/[\\/:*?"<>|]+/g, "-").trim().replace(/[. ]+$/, "") || "scan";
}

export function zipEntryName(base: string, index: number): string {
  return `${base}-${String(index + 1).padStart(3, "0")}.jpg`;
}

// ------------------------------------------------------------ input and misc

/** Space takes the photo, unless the user is typing or the key is just held down. */
export function isShutterKey(e: {
  code: string;
  repeat: boolean;
  targetTag: string | null;
  targetEditable: boolean;
}): boolean {
  if (e.code !== "Space" || e.repeat || e.targetEditable) return false;
  const tag = (e.targetTag ?? "").toUpperCase();
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
}

export function timeAgo(thenMs: number, nowMs: number): string {
  const s = (nowMs - thenMs) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(thenMs).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export const CAMERA_LABEL_RE = /czur|et13r|shine/i;
