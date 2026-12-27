// Canvas imaging for the Scanner: warping, filters, brightness, rotation, the
// one compose function used for screen, thumbnails and export, and JPEG
// helpers. Browser only (DOM canvas).

import { homography, type Pt } from "./scannerGeometry";
import {
  gammaLut,
  levelsFromHistogram,
  marginBandPx,
  paperFromPixels,
  type Page,
  type Rotation,
  type ScanFilter,
} from "./scannerShared";
import type { Cv } from "./opencv";

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const x = c.getContext("2d", { willReadFrequently: true });
  if (!x) throw new Error("Canvas 2D is not available");
  return x;
}

export async function canvasFromBlob(b: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(b);
  try {
    const c = newCanvas(bmp.width, bmp.height);
    ctx2d(c).drawImage(bmp, 0, 0);
    return c;
  } finally {
    bmp.close();
  }
}

/** A copy of `src` scaled so its longest side is at most `long`; `k` is the scale used. */
export function smallCanvas(
  src: (CanvasImageSource & { width: number; height: number }) | HTMLVideoElement,
  long: number,
): { c: HTMLCanvasElement; k: number } {
  const v = src as HTMLVideoElement;
  const sw = v.videoWidth || src.width;
  const sh = v.videoHeight || src.height;
  const k = Math.min(1, long / Math.max(sw, sh));
  const c = newCanvas(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)));
  ctx2d(c).drawImage(src as CanvasImageSource, 0, 0, c.width, c.height);
  return { c, k };
}

// ---------------------------------------------------------------------- warp

function jsWarp(src: HTMLCanvasElement, quad: Pt[], W: number, H: number): HTMLCanvasElement {
  const M = homography(
    [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ],
    quad,
  );
  const sw = src.width;
  const sh = src.height;
  const sd = ctx2d(src).getImageData(0, 0, sw, sh).data;
  const out = newCanvas(W, H);
  const ctx = ctx2d(out);
  const od = ctx.createImageData(W, H);
  const o = od.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const den = M[6] * x + M[7] * y + 1;
      const sx = Math.min(sw - 1, Math.max(0, Math.floor((M[0] * x + M[1] * y + M[2]) / den)));
      const sy = Math.min(sh - 1, Math.max(0, Math.floor((M[3] * x + M[4] * y + M[5]) / den)));
      const si = (sy * sw + sx) * 4;
      const oi = (y * W + x) * 4;
      o[oi] = sd[si];
      o[oi + 1] = sd[si + 1];
      o[oi + 2] = sd[si + 2];
      o[oi + 3] = 255;
    }
  }
  ctx.putImageData(od, 0, 0);
  return out;
}

function cvWarp(cv: Cv, src: HTMLCanvasElement, quad: Pt[], W: number, H: number): HTMLCanvasElement {
  const mats: { delete(): void }[] = [];
  try {
    const m = cv.imread(src);
    mats.push(m);
    const a = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap((p) => [p.x, p.y]));
    mats.push(a);
    const b = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W, 0, W, H, 0, H]);
    mats.push(b);
    const M = cv.getPerspectiveTransform(a, b);
    mats.push(M);
    const d = new cv.Mat();
    mats.push(d);
    cv.warpPerspective(m, d, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
    const out = newCanvas(W, H);
    cv.imshow(out, d);
    return out;
  } finally {
    for (const x of mats) x.delete();
  }
}

/** Flatten the quad (TL, TR, BR, BL) of `src` into a W x H canvas. */
export function warpQuad(src: HTMLCanvasElement, q: Pt[], W: number, H: number, cv: Cv | null): HTMLCanvasElement {
  if (cv) {
    try {
      return cvWarp(cv, src, q, W, H);
    } catch (e) {
      console.warn("cv warp failed, using the JS warp", e);
    }
  }
  return jsWarp(src, q, W, H);
}

/** JS-only warp, exported for the fold finder (which wants a tiny preview and no OpenCV). */
export function warpQuadJs(src: HTMLCanvasElement, q: Pt[], W: number, H: number): HTMLCanvasElement {
  return jsWarp(src, q, W, H);
}

// ------------------------------------------------------------ tone and filter

/** Brightness as a gamma curve, in place. */
export function applyGamma(c: HTMLCanvasElement, b: number): HTMLCanvasElement {
  if (!b) return c;
  const lut = gammaLut(b);
  const ctx = ctx2d(c);
  const id = ctx.getImageData(0, 0, c.width, c.height);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]];
    d[i + 1] = lut[d[i + 1]];
    d[i + 2] = lut[d[i + 2]];
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

function adaptiveBw(cv: Cv, c: HTMLCanvasElement, id: ImageData): boolean {
  const mats: { delete(): void }[] = [];
  try {
    const m = cv.matFromImageData(id);
    mats.push(m);
    const g = new cv.Mat();
    mats.push(g);
    cv.cvtColor(m, g, cv.COLOR_RGBA2GRAY);
    let bs = Math.round(Math.max(c.width, c.height) / 45);
    bs = Math.max(3, bs | 1);
    cv.adaptiveThreshold(g, g, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, bs, 14);
    cv.cvtColor(g, m, cv.COLOR_GRAY2RGBA);
    cv.imshow(c, m);
    return true;
  } catch (e) {
    console.warn("cv black-and-white failed, using a plain threshold", e);
    return false;
  } finally {
    for (const x of mats) x.delete();
  }
}

/** Filter a canvas in place (original = untouched). */
export function applyFilter(c: HTMLCanvasElement, f: ScanFilter, cv: Cv | null): HTMLCanvasElement {
  if (f === "original") return c;
  const ctx = ctx2d(c);
  const id = ctx.getImageData(0, 0, c.width, c.height);
  if (f === "bw" && cv && adaptiveBw(cv, c, id)) return c;
  const d = id.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 16) hist[(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0]++;
  const { lo, hi } = levelsFromHistogram(hist);
  const sc = 255 / (hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let r = (d[i] - lo) * sc;
    let g = (d[i + 1] - lo) * sc;
    let b = (d[i + 2] - lo) * sc;
    if (f !== "enhanced") {
      let y = r * 0.299 + g * 0.587 + b * 0.114;
      if (f === "bw") y = y > 150 ? 255 : 0;
      r = g = b = y;
    }
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

export function rotateCanvas(c: HTMLCanvasElement, rot: Rotation | number): HTMLCanvasElement {
  if (!rot) return c;
  const swap = rot % 180 !== 0;
  const o = newCanvas(swap ? c.height : c.width, swap ? c.width : c.height);
  const x = ctx2d(o);
  x.translate(o.width / 2, o.height / 2);
  x.rotate((rot * Math.PI) / 180);
  x.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}

// ------------------------------------------------------- strokes, edge, compose

/** Eraser strokes. Points and radius are relative to the page width/height. */
export function drawStrokes(ctx: CanvasRenderingContext2D, W: number, H: number, page: Pick<Page, "strokes" | "paper">): void {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of page.strokes) {
    if (s.pts.length === 0) continue;
    const col = s.color === "paper" ? page.paper || "#ffffff" : s.color;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = s.r * 2 * W;
    if (s.pts.length === 1) {
      ctx.beginPath();
      ctx.arc(s.pts[0][0] * W, s.pts[0][1] * H, s.r * W, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(s.pts[0][0] * W, s.pts[0][1] * H);
      for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0] * W, s.pts[i][1] * H);
      ctx.stroke();
    }
  }
}

/** The white clean-edge band, `m` being a fraction of the page's short side. */
export function paintEdgeBand(ctx: CanvasRenderingContext2D, W: number, H: number, m: number): void {
  if (!(m > 0)) return;
  const b = marginBandPx(W, H, m);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, b);
  ctx.fillRect(0, H - b, W, b);
  ctx.fillRect(0, 0, b, H);
  ctx.fillRect(W - b, 0, b, H);
}

/**
 * Base image + eraser strokes + edge band, on a new canvas. The one function
 * for screen, thumbnails and export. `base` is the stored page image (no edge
 * band baked in); `scale` resizes the result, strokes and band scale with it.
 */
export function composePage(base: HTMLCanvasElement, page: Page, margin: number, scale = 1): HTMLCanvasElement {
  const W = Math.max(1, Math.round(base.width * scale));
  const H = Math.max(1, Math.round(base.height * scale));
  const out = newCanvas(W, H);
  const ctx = ctx2d(out);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(base, 0, 0, W, H);
  drawStrokes(ctx, W, H, page);
  paintEdgeBand(ctx, W, H, margin);
  return out;
}

// ----------------------------------------------------------------- jpeg, thumb

export function toJpeg(c: HTMLCanvasElement, q: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))), "image/jpeg", q);
  });
}

/** 240 px long side (never enlarged), quality 0.72. */
export function thumbBlob(c: HTMLCanvasElement): Promise<Blob> {
  const k = Math.min(1, 240 / Math.max(c.width, c.height));
  const t = newCanvas(Math.max(1, Math.round(c.width * k)), Math.max(1, Math.round(c.height * k)));
  const x = ctx2d(t);
  x.imageSmoothingQuality = "high";
  x.drawImage(c, 0, 0, t.width, t.height);
  return toJpeg(t, 0.72);
}

/** Paper colour from a 120 px copy. */
export function samplePaper(c: HTMLCanvasElement): string {
  const { c: s } = smallCanvas(c, 120);
  return paperFromPixels(ctx2d(s).getImageData(0, 0, s.width, s.height).data);
}
