// Finds the page (or the open book) in a small copy of a photo. Pure arithmetic on pixels: no DOM and no OpenCV,
// so it runs in a few milliseconds on every live frame and is unit-tested.
//
// The mat or desk is whatever lies along the frame of the picture. Its colour is read there and spread over the
// whole picture, so a lamp's glow or a darker corner is followed. Everything that differs from it in brightness
// OR colour is the page: an illustrated page, a dark picture at the paper's edge and a page shaded towards the
// spine all count, which a plain "the page is the bright part" rule cuts off. The rectangle is then laid on that
// shape by its four sides, so a hand, a pen or one dark corner cannot pull it away.

import type { Rect } from "./scannerGeometry";
import { pickFold, type Fold } from "./scannerShared";

export type FoundPage = {
  /** In the pixels of the picture that was passed in. */
  rect: Rect;
  /** How much of the rectangle is page, 0..1. */
  fill: number;
};

const MIN_AREA = 0.08; // of the picture
const MIN_FILL = 0.72;

function median(v: number[] | Float32Array): number {
  if (!v.length) return 0;
  const s = Float32Array.from(v).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 3x3 box blur, in place. */
function blur3(a: Float32Array, w: number, h: number, tmp: Float32Array): void {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    tmp[o] = 2 * a[o] + a[o + 1];
    for (let i = o + 1, end = o + w - 1; i < end; i++) tmp[i] = a[i - 1] + a[i] + a[i + 1];
    tmp[o + w - 1] = a[o + w - 2] + 2 * a[o + w - 1];
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    const up = (y > 0 ? -w : 0) + o;
    const dn = (y < h - 1 ? w : 0) + o;
    for (let x = 0; x < w; x++) a[o + x] = (tmp[up + x] + tmp[o + x] + tmp[dn + x]) / 9;
  }
}

/**
 * The colour of the mat along one side of the frame, with whatever crosses the frame there (a hand, the book
 * itself) replaced by the mat next to it, and smoothed.
 */
function cleanSide(line: Float32Array[], mid: number[], tol: number): Float32Array[] {
  const n = line[0].length;
  const ok = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(line[0][i] - mid[0]) + Math.abs(line[1][i] - mid[1]) + Math.abs(line[2][i] - mid[2]);
    ok[i] = d <= tol ? 1 : 0;
    any ||= ok[i] === 1;
  }
  const span = Math.max(2, Math.round(n * 0.06));
  return line.map((ch, c) => {
    const filled = new Float32Array(n);
    if (!any) return filled.fill(mid[c]);
    // nearest mat on either side
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (ok[i]) last = i;
      filled[i] = last >= 0 ? ch[last] : NaN;
    }
    last = -1;
    const dist = new Int32Array(n).fill(1 << 30);
    for (let i = 0, seen = -1; i < n; i++) {
      if (ok[i]) seen = i;
      if (seen >= 0) dist[i] = i - seen;
    }
    for (let i = n - 1; i >= 0; i--) {
      if (ok[i]) last = i;
      if (last >= 0 && (Number.isNaN(filled[i]) || last - i < dist[i])) filled[i] = ch[last];
    }
    const sum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + filled[i];
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - span);
      const b = Math.min(n, i + span + 1);
      out[i] = (sum[b] - sum[a]) / (b - a);
    }
    return out;
  });
}

type Side = {
  /** Where the side is, halfway along it. */
  at: number;
  /** How much it leans, or null when no straight line was found and `at` is only where most of it ends. */
  slope: number | null;
  /** How much of the side's length lies on that line, 0..1. */
  support: number;
};

/**
 * The straight line that most of a side's points lie on. `edge[i]` is where the page ends in row (or column) `i`,
 * `skip[i]` marks points that are the picture's own frame. A paper edge is straight and a hand, a pen or a curl
 * is not, so the line with the most points within a pixel of it is the paper, even when it is less than half.
 */
function straightSide(
  edge: Float32Array,
  skip: Uint8Array,
  from: number,
  to: number,
  steepest: number,
  step: number,
  /** How much of each end to leave out: near a corner the points belong to the next side. */
  ends: number,
): Side {
  const inset = (to - from) * ends;
  const i0 = Math.max(0, Math.ceil(from + inset));
  const i1 = Math.min(edge.length - 1, Math.floor(to - inset));
  const mid = (i0 + i1) / 2;
  const t: number[] = [];
  const e: number[] = [];
  const all: number[] = [];
  for (let i = i0; i <= i1; i++) {
    if (!Number.isFinite(edge[i])) continue;
    all.push(edge[i]);
    if (skip[i]) continue;
    t.push(i - mid);
    e.push(edge[i]);
  }
  const fallback: Side = { at: all.length ? median(all) : (from + to) / 2, slope: null, support: 0 };
  const n = t.length;
  if (n < 8 || n * 2 < all.length) return fallback;

  // half-pixel bins; a line owns four of them
  let lo = Infinity;
  let hi = -Infinity;
  const reach = steepest * (i1 - i0) * 0.5;
  for (const v of e) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  lo -= reach + 2;
  const size = Math.ceil((hi + reach + 2 - lo) * 2) + 6;
  const bins = new Uint16Array(size);
  const first = new Float32Array(size);
  const last = new Float32Array(size);
  let best = 0;
  let bestScore = 0;
  let bestSlope = 0;
  let bestBin = 0;
  for (let m = -steepest; m <= steepest + 1e-9; m += step) {
    bins.fill(0);
    for (let k = 0; k < n; k++) {
      const b = ((e[k] - m * t[k] - lo) * 2) | 0;
      if (!bins[b]++) first[b] = t[k];
      last[b] = t[k];
    }
    for (let b = 0; b + 3 < size; b++) {
      const count = bins[b] + bins[b + 1] + bins[b + 2] + bins[b + 3];
      if (count < 8) continue;
      // A paper edge shows along the whole side, also where a hand hides its middle; a hand's own outline is
      // straight for a short stretch only. So a line counts for its points and for how far apart they lie.
      let start = Infinity;
      let end = -Infinity;
      for (let j = b; j < b + 4; j++)
        if (bins[j]) {
          if (first[j] < start) start = first[j];
          if (last[j] > end) end = last[j];
        }
      const score = count + (end - start) / 2;
      // of equally good lines the least leaning one
      if (score > bestScore || (score === bestScore && Math.abs(m) < Math.abs(bestSlope))) {
        bestScore = score;
        best = count;
        bestSlope = m;
        bestBin = b;
      }
    }
  }
  if (best < 8 || best < (i1 - i0 + 1) * 0.25) return fallback;

  // least squares through the points on that line
  const from_ = lo + bestBin / 2 - 0.25;
  let sn = 0;
  let st = 0;
  let se = 0;
  let stt = 0;
  let ste = 0;
  for (let k = 0; k < n; k++) {
    const r = e[k] - bestSlope * t[k];
    if (r < from_ || r > from_ + 2.5) continue;
    sn++;
    st += t[k];
    se += e[k];
    stt += t[k] * t[k];
    ste += t[k] * e[k];
  }
  const den = sn * stt - st * st;
  if (sn < 8 || Math.abs(den) < 1e-6) return fallback;
  const slope = (sn * ste - st * se) / den;
  return { at: (se - slope * st) / sn, slope, support: sn / (i1 - i0 + 1) };
}

/** Brightness and two colour differences of every pixel, lightly blurred. */
function channels(rgba: ArrayLike<number>, w: number, h: number): Float32Array[] {
  const n = w * h;
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const [c0, c1, c2] = ch;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    c0[i] = (r + 2 * g + b) / 4;
    c1[i] = r - g;
    c2[i] = (r + g) / 2 - b;
  }
  const tmp = new Float32Array(n);
  for (const c of ch) blur3(c, w, h, tmp);
  return ch;
}

/**
 * How far every pixel is from the background there, and how far the background's own grain reaches. A pixel that
 * is only a darker shade of the background is `shade`: most likely the shadow the page throws on a pale desk,
 * so its darkness counts half.
 */
function distanceFromBackground(ch: Float32Array[], w: number, h: number): { dist: Float32Array; shade: Uint8Array; noise: number } {
  const n = w * h;
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const along = (c: Float32Array, len: number, start: number, step: number, inward: number) => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let s = 0;
      for (let k = 0; k < ring; k++) s += c[start + i * step + k * inward];
      out[i] = s / ring;
    }
    return out;
  };
  // top, bottom, left, right
  const raw = [
    ch.map((c) => along(c, w, 0, 1, w)),
    ch.map((c) => along(c, w, (h - 1) * w, 1, -w)),
    ch.map((c) => along(c, h, 0, w, 1)),
    ch.map((c) => along(c, h, w - 1, w, -1)),
  ];
  const mid = [0, 1, 2].map((c) => median(raw.flatMap((s) => Array.from(s[c]))));
  const off: number[] = [];
  for (const s of raw)
    for (let i = 0; i < s[0].length; i++)
      off.push(Math.abs(s[0][i] - mid[0]) + Math.abs(s[1][i] - mid[1]) + Math.abs(s[2][i] - mid[2]));
  const tol = Math.max(24, 4 * median(off));
  const [top, bottom, left, right] = raw.map((s) => cleanSide(s, mid, tol));

  const dist = new Float32Array(n);
  const shade = new Uint8Array(n);
  // the frame's colours spread over the picture: each side fades towards the opposite one
  const corner = (c: number) => [
    (top[c][0] + left[c][0]) / 2,
    (top[c][w - 1] + right[c][0]) / 2,
    (bottom[c][0] + left[c][h - 1]) / 2,
    (bottom[c][w - 1] + right[c][h - 1]) / 2,
  ];
  const corners = [corner(0), corner(1), corner(2)];
  const [s0, s1, s2] = ch;
  const l = [0, 0, 0];
  const r = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const o = y * w;
    for (let c = 0; c < 3; c++) {
      l[c] = left[c][y] - (1 - v) * corners[c][0] - v * corners[c][2];
      r[c] = right[c][y] - (1 - v) * corners[c][1] - v * corners[c][3];
    }
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const b0 = (1 - v) * top[0][x] + v * bottom[0][x] + (1 - u) * l[0] + u * r[0];
      const b1 = (1 - v) * top[1][x] + v * bottom[1][x] + (1 - u) * l[1] + u * r[1];
      const b2 = (1 - v) * top[2][x] + v * bottom[2][x] + (1 - u) * l[2] + u * r[2];
      const i = o + x;
      const darker = b0 - s0[i];
      if (darker > 0) {
        // a shadow keeps the background's colour, only less of it
        const k = b0 > 1 ? s0[i] / b0 : 1;
        const colour = 1.5 * (Math.abs(s1[i] - k * b1) + Math.abs(s2[i] - k * b2));
        dist[i] = darker / 2 + colour;
        if (colour < darker / 2) shade[i] = 1;
      } else dist[i] = -darker + 1.5 * (Math.abs(s1[i] - b1) + Math.abs(s2[i] - b2));
    }
  }
  const frame: number[] = [];
  for (let y = 0; y < h; y++) {
    const edge = y < ring || y >= h - ring;
    for (let x = y % 3; x < w; x += edge ? 3 : Math.max(3, w - ring)) frame.push(dist[y * w + x]);
  }
  return { dist, shade, noise: median(frame) };
}

/** Otsu's split of a 256-bin histogram in two. */
function otsu(hist: Uint32Array): number {
  let total = 0;
  let sumAll = 0;
  for (let v = 0; v < 256; v++) {
    total += hist[v];
    sumAll += v * hist[v];
  }
  let acc = 0;
  let sumB = 0;
  let split = 0;
  let bestVar = -1;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (!acc || acc === total) continue;
    sumB += v * hist[v];
    const between = acc * (total - acc) * (sumB / acc - (sumAll - sumB) / (total - acc)) ** 2;
    if (between > bestVar) {
      bestVar = between;
      split = v;
    }
  }
  return split;
}

/** Every pixel within `r` pixels (as a square) of a set one. */
function spread(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let left = -1e9; // the last set pixel seen
    for (let x = 0; x < w; x++) {
      if (src[o + x]) left = x;
      if (x - left <= r) rows[o + x] = 1;
    }
    let right = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (src[o + x]) right = x;
      if (right - x <= r) rows[o + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let up = -1e9;
    for (let y = 0; y < h; y++) {
      if (rows[y * w + x]) up = y;
      if (y - up <= r) out[y * w + x] = 1;
    }
    let down = 1e9;
    for (let y = h - 1; y >= 0; y--) {
      if (rows[y * w + x]) down = y;
      if (down - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
}

/**
 * The page as a mask (1 = page) with the number of its pixels and their middle: everything clearly different
 * from the background, plus what touches it and is a little different without being a mere shadow. Specks and
 * hair lines do not count.
 */
function pageMask(
  dist: Float32Array,
  shade: Uint8Array,
  noise: number,
  w: number,
  h: number,
): { page: Uint8Array; count: number; cx: number; cy: number } | null {
  const n = w * h;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[dist[i] > 255 ? 255 : dist[i] | 0]++;
  const hi = Math.max(otsu(hist), 4 * noise + 8);
  const lo = Math.max(hi * 0.4, 3 * noise + 6);
  const mask = new Uint8Array(n); // 1 = a little different, 2 = clearly different
  for (let i = 0; i < n; i++) mask[i] = dist[i] >= hi ? 2 : dist[i] >= lo && !shade[i] ? 1 : 0;
  const thin = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let i = y * w + 1, end = y * w + w - 1; i < end; i++)
      if (mask[i] && mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]) thin[i] = 1;

  // What lies within a few pixels belongs together: the two pages of a book stay one shape although the dark
  // line of the spine runs between them.
  const reach = Math.max(2, Math.round(Math.max(w, h) * 0.012));
  const near = spread(thin, w, h, reach);

  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  let best = 0;
  let bestSize = 0;
  for (let s = 0, id = 0; s < n; s++) {
    if (!near[s] || label[s]) continue;
    id++;
    let top = 0;
    let size = 0;
    let strong = 0;
    stack[top++] = s;
    label[s] = id;
    while (top) {
      const i = stack[--top];
      if (mask[i]) size++;
      if (mask[i] === 2) strong++;
      const x = i % w;
      if (x > 0 && near[i - 1] && !label[i - 1]) {
        label[i - 1] = id;
        stack[top++] = i - 1;
      }
      if (x < w - 1 && near[i + 1] && !label[i + 1]) {
        label[i + 1] = id;
        stack[top++] = i + 1;
      }
      if (i >= w && near[i - w] && !label[i - w]) {
        label[i - w] = id;
        stack[top++] = i - w;
      }
      if (i < n - w && near[i + w] && !label[i + w]) {
        label[i + w] = id;
        stack[top++] = i + w;
      }
    }
    if (strong * 4 >= size && size > bestSize) {
      bestSize = size;
      best = id;
    }
  }
  if (bestSize < n * MIN_AREA) return null;

  const page = new Uint8Array(n);
  let count = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i] || label[i] !== best) continue;
      page[i] = 1;
      count++;
      sx += x;
      sy += y;
    }
  return { page, count, cx: sx / count, cy: sy / count };
}

/** Where the number of page pixels per line crosses half of what the middle of the page has: first and last. */
function extent(cnt: Float32Array): [number, number] | null {
  const size = cnt.length;
  let first = 0;
  let last = size - 1;
  while (first < size && !cnt[first]) first++;
  while (last >= 0 && !cnt[last]) last--;
  if (last - first < 6) return null;
  const q = Math.round((last - first) / 4);
  const need = median(cnt.subarray(first + q, last - q + 1)) / 2;
  let i = first;
  while (i < last && cnt[i] < need) i++;
  let j = last;
  while (j > first && cnt[j] < need) j--;
  return [i - 0.5, j + 0.5];
}

/**
 * The rectangle on a mask. In a frame turned by the angle found so far, every row says where the page starts and
 * ends and every column likewise. Each side of the page is the straight line most of those points lie on; the
 * frame is turned until the sides no longer lean, and the rectangle is where the four lines are.
 */
function fitRect(page: Uint8Array, w: number, h: number, cx0: number, cy0: number): FoundPage | null {
  const size = Math.ceil(Math.hypot(w, h)) + 4;
  const half = size >> 1;
  const minU = new Float32Array(size);
  const maxU = new Float32Array(size);
  const minV = new Float32Array(size);
  const maxV = new Float32Array(size);
  const cntU = new Float32Array(size);
  const cntV = new Float32Array(size);
  // whether the page still goes on where the picture ends: such a point says nothing about the paper's edge
  const cutMinU = new Uint8Array(size);
  const cutMaxU = new Uint8Array(size);
  const cutMinV = new Uint8Array(size);
  const cutMaxV = new Uint8Array(size);
  let a = 0;
  for (let pass = 0; ; pass++) {
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    minU.fill(Infinity);
    maxU.fill(-Infinity);
    minV.fill(Infinity);
    maxV.fill(-Infinity);
    cntU.fill(0);
    cntV.fill(0);
    for (let y = 0; y < h; y++) {
      const dy = y - cy0;
      const o = y * w;
      const rim = y === 0 || y === h - 1;
      for (let x = 0; x < w; x++) {
        if (!page[o + x]) continue;
        const dx = x - cx0;
        const u = dx * cos + dy * sin + half;
        const v = dy * cos - dx * sin + half;
        const ui = (u + 0.5) | 0;
        const vi = (v + 0.5) | 0;
        const cut = rim || x === 0 || x === w - 1 ? 1 : 0;
        if (u < minU[vi]) (minU[vi] = u), (cutMinU[vi] = cut);
        if (u > maxU[vi]) (maxU[vi] = u), (cutMaxU[vi] = cut);
        if (v < minV[ui]) (minV[ui] = v), (cutMinV[ui] = cut);
        if (v > maxV[ui]) (maxV[ui] = v), (cutMaxV[ui] = cut);
        cntU[ui]++;
        cntV[vi]++;
      }
    }
    const eu = extent(cntU);
    const ev = extent(cntV);
    if (!eu || !ev) return null;
    // any lean at first, then ever finer
    const steepest = [0.84, 0.16, 0.06][pass];
    const step = [0.02, 0.01, 0.005][pass];
    const ends = pass ? 0.04 : 0.15; // once the frame is turned with the page, the corners are small
    const left = straightSide(minU, cutMinU, ev[0], ev[1], steepest, step, ends);
    const right = straightSide(maxU, cutMaxU, ev[0], ev[1], steepest, step, ends);
    const top = straightSide(minV, cutMinV, left.at, right.at, steepest, step, ends);
    const bottom = straightSide(maxV, cutMaxV, left.at, right.at, steepest, step, ends);

    if (pass === 2) {
      const u0 = left.at - 0.5; // a pixel reaches half a pixel beyond its middle
      const u1 = right.at + 0.5;
      const v0 = top.at - 0.5;
      const v1 = bottom.at + 0.5;
      const mu = (u0 + u1) / 2 - half;
      const mv = (v0 + v1) / 2 - half;
      let inside = 0;
      for (let v = Math.ceil(v0); v <= Math.floor(v1); v++)
        if (maxU[v] > minU[v]) inside += Math.max(0, Math.min(maxU[v], u1) - Math.max(minU[v], u0));
      const W = u1 - u0;
      const H = v1 - v0;
      if (!(W > 4 && H > 4)) return null;
      return {
        // + 0.5: a pixel's middle is half a pixel in from its corner
        rect: { cx: cx0 + mu * cos - mv * sin + 0.5, cy: cy0 + mu * sin + mv * cos + 0.5, w: W, h: H, a },
        fill: Math.max(0, Math.min(1, inside / (W * H))),
      };
    }

    // Turn by what the sides still lean. A page seen at a slant leans its opposite sides opposite ways, which
    // evens out; a side with little of a straight line to show (a hand lies on it) has little say.
    const leans: [number, number][] = [];
    if (top.slope !== null) leans.push([Math.atan(top.slope), top.support]);
    if (bottom.slope !== null) leans.push([Math.atan(bottom.slope), bottom.support]);
    if (left.slope !== null) leans.push([-Math.atan(left.slope), left.support]);
    if (right.slope !== null) leans.push([-Math.atan(right.slope), right.support]);
    const most = Math.max(0, ...leans.map((l) => l[1]));
    let turn = 0;
    let weight = 0;
    for (const [lean, support] of leans)
      if (support >= most * 0.5) {
        turn += lean * support;
        weight += support;
      }
    if (weight > 0) a += turn / weight;
  }
}

/**
 * Moves every side of the rectangle onto the paper's edge to a fraction of a pixel. Across a side the picture
 * goes from "page" to "background" over a pixel or two; the edge is where half of that change has happened,
 * as most of the side's length sees it.
 */
function sharpen(rect: Rect, dist: Float32Array, noise: number, w: number, h: number): Rect {
  const cos = Math.cos(rect.a);
  const sin = Math.sin(rect.a);
  const at = (x: number, y: number) => {
    const fx = Math.min(w - 1, Math.max(0, x - 0.5));
    const fy = Math.min(h - 1, Math.max(0, y - 0.5));
    const xi = Math.min(w - 2, fx | 0);
    const yi = Math.min(h - 2, fy | 0);
    const ax = fx - xi;
    const ay = fy - yi;
    const i = yi * w + xi;
    return (dist[i] * (1 - ax) + dist[i + 1] * ax) * (1 - ay) + (dist[i + w] * (1 - ax) + dist[i + w + 1] * ax) * ay;
  };
  const REACH = 3;
  const SAMPLES = 24;
  const line = new Float32Array(SAMPLES);
  /** How far the side whose middle is (`mu`, `mv`) from the centre lies outside (+) or inside (-) the paper's edge. */
  const shift = (mu: number, mv: number, length: number) => {
    const out = Math.hypot(mu, mv);
    const nu = mu / out;
    const nv = mv / out;
    const profile: number[] = [];
    for (let j = -REACH; j <= REACH; j++) {
      for (let k = 0; k < SAMPLES; k++) {
        const t = ((k + 0.5) / SAMPLES - 0.5) * length * 0.7;
        const u = mu + nu * j - nv * t;
        const v = mv + nv * j + nu * t;
        line[k] = at(rect.cx + u * cos - v * sin, rect.cy + u * sin + v * cos);
      }
      profile.push(median(line));
    }
    const inside = profile[0];
    const outside = profile[2 * REACH];
    if (inside - outside < 4 * noise + 6) return 0; // no clear edge here: the picture ends, or a hand lies across
    let covered = 0;
    for (let j = 1; j < 2 * REACH; j++) covered += Math.min(1, Math.max(0, (profile[j] - outside) / (inside - outside)));
    return covered - (REACH - 0.5);
  };
  const right = shift(rect.w / 2, 0, rect.h);
  const left = shift(-rect.w / 2, 0, rect.h);
  const bottom = shift(0, rect.h / 2, rect.w);
  const top = shift(0, -rect.h / 2, rect.w);
  const du = (right - left) / 2;
  const dv = (bottom - top) / 2;
  return {
    cx: rect.cx + du * cos - dv * sin,
    cy: rect.cy + du * sin + dv * cos,
    w: rect.w + right + left,
    h: rect.h + bottom + top,
    a: rect.a,
  };
}

/**
 * The page in an RGBA picture of `w` x `h` pixels (a copy some 300 pixels across is plenty), or null when nothing
 * stands out from the background.
 */
export function findPage(rgba: ArrayLike<number>, w: number, h: number): FoundPage | null {
  if (w < 24 || h < 24) return null;
  const { dist, shade, noise } = distanceFromBackground(channels(rgba, w, h), w, h);
  const m = pageMask(dist, shade, noise, w, h);
  if (!m) return null;
  const found = fitRect(m.page, w, h, m.cx, m.cy);
  if (!found || found.rect.w * found.rect.h < w * h * MIN_AREA || found.fill < MIN_FILL) return null;
  return { rect: sharpen(found.rect, dist, noise, w, h), fill: found.fill };
}

/**
 * The rectangle `rect` of an RGBA picture, flattened to `W` x `H` grey values (0..255).
 */
export function flattenGrey(rgba: ArrayLike<number>, w: number, h: number, rect: Rect, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H);
  const cos = Math.cos(rect.a);
  const sin = Math.sin(rect.a);
  const sx = rect.w / W;
  const sy = rect.h / H;
  for (let j = 0; j < H; j++) {
    const dv = (j + 0.5) * sy - rect.h / 2;
    for (let i = 0; i < W; i++) {
      const du = (i + 0.5) * sx - rect.w / 2;
      const x = rect.cx + du * cos - dv * sin - 0.5;
      const y = rect.cy + du * sin + dv * cos - 0.5;
      const x0 = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
      const y0 = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
      const xi = x0 | 0;
      const yi = y0 | 0;
      const fx = x0 - xi;
      const fy = y0 - yi;
      const p = (yi * w + xi) * 4;
      const q = xi < w - 1 ? 4 : 0;
      const r = yi < h - 1 ? w * 4 : 0;
      const g = (k: number) => rgba[k] + rgba[k + 1] + rgba[k + 2];
      out[j * W + i] =
        ((g(p) * (1 - fx) + g(p + q) * fx) * (1 - fy) + (g(p + r) * (1 - fx) + g(p + r + q) * fx) * fy) / 3;
    }
  }
  return out;
}

/** Where the open book in `rect` folds. The picture should show the book some 350 pixels wide or more. */
export function findSpreadFold(rgba: ArrayLike<number>, w: number, h: number, rect: Rect): Fold {
  const W = 360;
  const H = Math.min(800, Math.max(60, Math.round((W * rect.h) / Math.max(1, rect.w))));
  return pickFold(flattenGrey(rgba, w, h, rect, W, H), W, H);
}
