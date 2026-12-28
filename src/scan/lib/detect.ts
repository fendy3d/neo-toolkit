// Page finding for the Scanner. Browser only. Behaviour ported from the
// prototype's detectQuadSmall / findGutter / detectShot: OpenCV looks for the
// page as a bright shape on the mat (Otsu), then falls back to edges. Without
// OpenCV (basic mode) nothing is detected and the caller uses the default rect.

import {
  defaultRect,
  orderQuad,
  outSize,
  foldPoints,
  rectFromQuad,
  rectQuad,
  type Pt,
  type Rect,
} from "./scannerGeometry";
import { pickFold, type Fold, type ScanMode } from "./scannerShared";
import type { Cv } from "./opencv";
import { smallCanvas, warpQuadJs } from "./imaging";

type Deletable = { delete(): void };

type Best = { pts: Pt[]; score: number };

function findBest(cv: Cv, mask: Deletable, minA: number, maxA: number): Best | null {
  const cs = new cv.MatVector();
  const h = new cv.Mat();
  let best: Best | null = null;
  try {
    cv.findContours(mask, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < cs.size(); i++) {
      const ct = cs.get(i);
      const hull = new cv.Mat();
      const ap = new cv.Mat();
      try {
        const A = cv.contourArea(ct);
        if (A < minA || A > maxA) continue;
        cv.convexHull(ct, hull, false, true);
        const per = cv.arcLength(hull, true);
        for (const eps of [0.015, 0.025, 0.04, 0.06]) {
          cv.approxPolyDP(hull, ap, eps * per, true);
          if (ap.rows <= 4) break;
        }
        let pts: Pt[] | null = null;
        let score = 0;
        if (ap.rows === 4) {
          pts = [];
          for (let j = 0; j < 4; j++) pts.push({ x: ap.data32S[j * 2], y: ap.data32S[j * 2 + 1] });
          score = A;
        } else {
          try {
            const r = cv.minAreaRect(hull);
            pts = (cv.RotatedRect.points(r) as Pt[]).map((p) => ({ x: p.x, y: p.y }));
            score = A * 0.8;
          } catch {
            pts = null;
          }
        }
        if (pts && score > (best ? best.score : 0)) best = { pts, score };
      } finally {
        ap.delete();
        hull.delete();
        ct.delete();
      }
    }
  } finally {
    cs.delete();
    h.delete();
  }
  return best;
}

/** Corner quad (TL, TR, BR, BL, in `small` pixels) of the page in a small copy of the photo, or null. */
export function detectQuad(small: HTMLCanvasElement, cv: Cv | null): Pt[] | null {
  if (!cv) return null;
  const mats: Deletable[] = [];
  const own = <T extends Deletable>(m: T): T => {
    mats.push(m);
    return m;
  };
  try {
    const src = own(cv.imread(small));
    const gray = own(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const area = small.width * small.height;
    const minA = area * 0.1;
    const maxA = area * 0.97;
    const k = own(cv.Mat.ones(5, 5, cv.CV_8U));
    // 1) bright page on a darker background (the CZUR mat)
    const t = own(new cv.Mat());
    cv.threshold(gray, t, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.morphologyEx(t, t, cv.MORPH_OPEN, k);
    cv.morphologyEx(t, t, cv.MORPH_CLOSE, k);
    let best = findBest(cv, t, minA, maxA);
    // 2) fall back to edges (page on a light or busy desk)
    if (!best) {
      const e = own(new cv.Mat());
      cv.Canny(gray, e, 40, 120);
      cv.dilate(e, e, k);
      best = findBest(cv, e, minA, maxA);
    }
    return best ? orderQuad(best.pts) : null;
  } finally {
    for (const m of mats) m.delete();
  }
}

/** Where an open book folds, from the line that runs down the flattened spread. */
export function findFold(src: HTMLCanvasElement, rect: Rect): Fold {
  const { c, k } = smallCanvas(src, 900);
  const q = rectQuad(rect).map((p) => ({ x: p.x * k, y: p.y * k }));
  const os = outSize(q);
  const w = 360;
  const h = Math.min(800, Math.max(60, Math.round((w * os.H) / os.W)));
  const flat = warpQuadJs(c, q, w, h);
  const d = flat.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return pickFold(gray, w, h);
}

/** Detect the page in a full-size photo. Falls back to the default rectangle when nothing is found. */
export function detectShot(
  src: HTMLCanvasElement,
  mode: ScanMode,
  cv: Cv | null,
): { rect: Rect; detected: boolean; fold: number | null; tilt: number } {
  const { c, k } = smallCanvas(src, 900);
  let q: Pt[] | null = null;
  try {
    q = detectQuad(c, cv);
  } catch (e) {
    console.warn("page detection failed", e);
  }
  const rect = q ? rectFromQuad(q.map((p) => ({ x: p.x / k, y: p.y / k }))) : defaultRect(src.width, src.height);
  return { rect, detected: !!q, ...(mode === "book" ? findFold(src, rect) : { fold: null, tilt: 0 }) };
}

/**
 * Detect the page in a live video frame (640 px copy). Quad in video pixels, plus the fold line for books,
 * steadied by `steady` over the last few frames.
 */
export function detectLive(
  video: HTMLVideoElement,
  mode: ScanMode,
  cv: Cv | null,
  steady: (f: Fold) => Fold,
): { quad: Pt[]; fold: [Pt, Pt] | null } | null {
  if (!cv || !video.videoWidth) return null;
  const { c, k } = smallCanvas(video, 640);
  let q: Pt[] | null = null;
  try {
    q = detectQuad(c, cv);
  } catch {
    return null;
  }
  if (!q) return null;
  const smallRect = rectFromQuad(q);
  const rect = rectFromQuad(q.map((p) => ({ x: p.x / k, y: p.y / k })));
  const f = mode === "book" ? steady(findFold(c, smallRect)) : null;
  return {
    quad: rectQuad(rect),
    // the fold is found on the small copy: it only needs a coarse brightness profile
    fold: f && foldPoints(rect, f.fold, f.tilt),
  };
}
