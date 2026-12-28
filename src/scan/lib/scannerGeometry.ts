// Pure rectangle geometry and crop-handle maths for the Scanner. No DOM, no
// imports. The crop is always a rectangle (a square is one too) that may be
// rotated so it can follow a page lying slightly crooked on the mat:
// {cx, cy} centre, {w, h} size, a = angle in radians, kept within (-45°, 45°].

export type Pt = { x: number; y: number };
export type Rect = { cx: number; cy: number; w: number; h: number; a: number };
export type HandleKind = "corner" | "edge" | "rot" | "fold";
export type Handle = { key: string; kind: HandleKind; sx: number; sy: number; p: Pt };
export type CropDrag =
  | { kind: "move"; last: Pt }
  | { kind: "corner" | "edge"; sx: number; sy: number }
  | { kind: "rot" }
  | { kind: "fold" };

export const MIN_SIDE = 60;
export const ROT_LIMIT = Math.PI / 4;
export const ROT_SNAP = (0.8 * Math.PI) / 180;
export const FOLD_MIN = 0.15;
export const FOLD_MAX = 0.85;

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;

/** Order four points as TL, TR, BR, BL. */
export function orderQuad(p: Pt[]): Pt[] {
  const c = { x: p.reduce((s, q) => s + q.x, 0) / 4, y: p.reduce((s, q) => s + q.y, 0) / 4 };
  const a = p
    .map((q) => ({ x: q.x, y: q.y, t: Math.atan2(q.y - c.y, q.x - c.x) }))
    .sort((m, n) => m.t - n.t);
  let k = 0;
  let best = Infinity;
  a.forEach((q, i) => {
    if (q.x + q.y < best) {
      best = q.x + q.y;
      k = i;
    }
  });
  return [0, 1, 2, 3].map((i) => {
    const q = a[(k + i) % 4];
    return { x: q.x, y: q.y };
  });
}

/** The four corners of a rectangle: TL, TR, BR, BL. */
export function rectQuad(r: Rect): Pt[] {
  const c = Math.cos(r.a);
  const s = Math.sin(r.a);
  const hw = r.w / 2;
  const hh = r.h / 2;
  const P = (dx: number, dy: number): Pt => ({ x: r.cx + dx * c - dy * s, y: r.cy + dx * s + dy * c });
  return [P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)];
}

/** Fold the angle into (-45°, 45°] by swapping the sides. */
export function normRect(r: Rect): Rect {
  let { a, w, h } = r;
  while (a > Math.PI / 4) {
    a -= Math.PI / 2;
    [w, h] = [h, w];
  }
  while (a <= -Math.PI / 4) {
    a += Math.PI / 2;
    [w, h] = [h, w];
  }
  return { cx: r.cx, cy: r.cy, w, h, a };
}

/** Best rectangle for a quad; the angle is a circular mean of all four sides so one bad corner can't tilt it. */
export function rectFromQuad(q: Pt[]): Rect {
  const [tl, tr, br, bl] = orderQuad(q);
  const cx = (tl.x + tr.x + br.x + bl.x) / 4;
  const cy = (tl.y + tr.y + br.y + bl.y) / 4;
  const dir = (p: Pt, o: Pt) => Math.atan2(o.y - p.y, o.x - p.x);
  const dirs = [dir(tl, tr), dir(bl, br), dir(tl, bl) - Math.PI / 2, dir(tr, br) - Math.PI / 2];
  const a = Math.atan2(
    dirs.reduce((s, t) => s + Math.sin(t), 0),
    dirs.reduce((s, t) => s + Math.cos(t), 0),
  );
  return normRect({
    cx,
    cy,
    a,
    w: (dist(tl, tr) + dist(bl, br)) / 2,
    h: (dist(tl, bl) + dist(tr, br)) / 2,
  });
}

/** The two ends of the fold line (top, bottom): at fraction `fold` across the rectangle at half height, leaning by `tilt`. */
export function foldPoints(r: Rect, fold: number, tilt = 0): [Pt, Pt] {
  const q = rectQuad(r);
  return [lerp(q[0], q[1], fold - tilt / 2), lerp(q[3], q[2], fold + tilt / 2)];
}

/** Corner quad of one page: the whole rectangle for a sheet, or the left/right half of a book spread. */
export function pageQuad(rect: Rect, mode: "sheet" | "book", fold: number | null, side: "S" | "L" | "R", tilt = 0): Pt[] {
  const quad = rectQuad(rect);
  if (mode === "sheet" || side === "S") return quad;
  const [tl, tr, br, bl] = quad;
  const [g0, g1] = foldPoints(rect, fold ?? 0.5, tilt);
  return side === "L" ? [tl, g0, g1, bl] : [g0, tr, br, g1];
}

/** Output pixel size of a quad: average of opposite sides, rounded, at least 40. No upper cap. */
export function outSize(q: Pt[]): { W: number; H: number } {
  const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2;
  const h = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
  return { W: Math.max(40, Math.round(w)), H: Math.max(40, Math.round(h)) };
}

/** The whole photo minus a margin `m` (a fraction of each side) on every edge. */
export function defaultRect(W: number, H: number, m = 0.03): Rect {
  return { cx: W / 2, cy: H / 2, w: W * (1 - 2 * m), h: H * (1 - 2 * m), a: 0 };
}

export function fullRect(W: number, H: number): Rect {
  return { cx: W / 2, cy: H / 2, w: W, h: H, a: 0 };
}

export function insideRect(r: Rect, p: Pt): boolean {
  const dx = p.x - r.cx;
  const dy = p.y - r.cy;
  const u = dx * Math.cos(r.a) + dy * Math.sin(r.a);
  const v = -dx * Math.sin(r.a) + dy * Math.cos(r.a);
  return Math.abs(u) < r.w / 2 && Math.abs(v) < r.h / 2;
}

/**
 * Every handle of the crop rectangle, in photo coordinates: corners c0..c3
 * (TL, TR, BR, BL), edges e0..e3 (top, right, bottom, left), the rotation knob
 * `knobOffset` photo pixels above the top edge, and the fold dot for books.
 */
export function cropHandles(r: Rect, fold: number | null, knobOffset: number): Handle[] {
  const c = Math.cos(r.a);
  const s = Math.sin(r.a);
  const hw = r.w / 2;
  const hh = r.h / 2;
  const P = (dx: number, dy: number): Pt => ({ x: r.cx + dx * c - dy * s, y: r.cy + dx * s + dy * c });
  const hs: Handle[] = [];
  ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).forEach(([sx, sy], i) =>
    hs.push({ key: "c" + i, kind: "corner", sx, sy, p: P(sx * hw, sy * hh) }),
  );
  ([[0, -1], [1, 0], [0, 1], [-1, 0]] as const).forEach(([sx, sy], i) =>
    hs.push({ key: "e" + i, kind: "edge", sx, sy, p: P(sx * hw, sy * hh) }),
  );
  hs.push({ key: "rot", kind: "rot", sx: 0, sy: 0, p: P(0, -hh - knobOffset) });
  if (fold !== null) hs.push({ key: "fold", kind: "fold", sx: 0, sy: 0, p: P((fold - 0.5) * r.w, 0) });
  return hs;
}

/**
 * Apply one pointer position to a crop drag. Pure: returns the new rect, fold
 * and drag state (the move drag remembers the last pointer position).
 */
export function applyCropDrag(
  rect: Rect,
  fold: number | null,
  drag: CropDrag,
  p: Pt,
  shift: boolean,
): { rect: Rect; fold: number | null; drag: CropDrag } {
  const u = { x: Math.cos(rect.a), y: Math.sin(rect.a) };
  const v = { x: -Math.sin(rect.a), y: Math.cos(rect.a) };

  if (drag.kind === "move") {
    return {
      rect: normRect({ ...rect, cx: rect.cx + p.x - drag.last.x, cy: rect.cy + p.y - drag.last.y }),
      fold,
      drag: { kind: "move", last: p },
    };
  }

  if (drag.kind === "corner") {
    const { sx, sy } = drag;
    // the opposite corner stays where it is
    const O = {
      x: rect.cx - ((sx * rect.w) / 2) * u.x - ((sy * rect.h) / 2) * v.x,
      y: rect.cy - ((sx * rect.w) / 2) * u.y - ((sy * rect.h) / 2) * v.y,
    };
    const q = { x: p.x - O.x, y: p.y - O.y };
    let w = Math.max(MIN_SIDE, sx * dot(q, u));
    let h = Math.max(MIN_SIDE, sy * dot(q, v));
    if (shift) w = h = Math.max(w, h);
    return {
      rect: normRect({
        cx: O.x + ((sx * w) / 2) * u.x + ((sy * h) / 2) * v.x,
        cy: O.y + ((sx * w) / 2) * u.y + ((sy * h) / 2) * v.y,
        w,
        h,
        a: rect.a,
      }),
      fold,
      drag,
    };
  }

  if (drag.kind === "edge") {
    const horizontal = drag.sx !== 0; // dragging the left/right edge changes the width
    const n = horizontal ? u : v;
    const sg = horizontal ? drag.sx : drag.sy;
    const size = horizontal ? rect.w : rect.h;
    const F = { x: rect.cx - ((sg * size) / 2) * n.x, y: rect.cy - ((sg * size) / 2) * n.y };
    const len = Math.max(MIN_SIDE, sg * dot({ x: p.x - F.x, y: p.y - F.y }, n));
    const cx = F.x + ((sg * len) / 2) * n.x;
    const cy = F.y + ((sg * len) / 2) * n.y;
    return {
      rect: normRect(horizontal ? { ...rect, cx, cy, w: len } : { ...rect, cx, cy, h: len }),
      fold,
      drag,
    };
  }

  if (drag.kind === "rot") {
    let a = Math.atan2(p.x - rect.cx, -(p.y - rect.cy));
    a = clamp(a, -ROT_LIMIT, ROT_LIMIT);
    if (Math.abs(a) < ROT_SNAP) a = 0;
    // already within the limit, so no normRect (it would swap sides at exactly 45°)
    return { rect: { ...rect, a }, fold, drag };
  }

  // fold
  const f = clamp(dot({ x: p.x - rect.cx, y: p.y - rect.cy }, u) / rect.w + 0.5, FOLD_MIN, FOLD_MAX);
  return { rect, fold: f, drag };
}

/** Homography (9 numbers, last = 1) mapping the four `from` points onto the four `to` points. */
export function homography(from: Pt[], to: Pt[]): number[] {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const u = to[i].x;
    const v = to[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  for (let i = 0; i < 8; i++) {
    let m = i;
    for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]];
    [b[i], b[m]] = [b[m], b[i]];
    for (let r = i + 1; r < 8; r++) {
      const f = A[r][i] / A[i][i];
      for (let c = i; c < 8; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const h = new Array<number>(8);
  for (let i = 7; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < 8; c++) s -= A[i][c] * h[c];
    h[i] = s / A[i][i];
  }
  return [...h, 1];
}

export function applyHomography(m: number[], p: Pt): Pt {
  const w = m[6] * p.x + m[7] * p.y + m[8];
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / w, y: (m[3] * p.x + m[4] * p.y + m[5]) / w };
}
