// Page finding for the Scanner. Browser only: this file gets the pixels, ./pageDetect does the looking (plain
// arithmetic, no OpenCV, a few milliseconds a picture). OpenCV is only asked when that finds nothing: its edge
// finder can still make out a white sheet on a white desk.

import { defaultRect, orderQuad, foldPoints, normRect, rectFromQuad, rectQuad, type Pt, type Rect } from "./scannerGeometry";
import { type Fold, type ScanMode } from "./scannerShared";
import type { Cv } from "./opencv";
import { smallCanvas } from "./imaging";
import { findPage, findSpreadFold } from "./pageDetect";

/** The picture is looked at this many pixels across: for a photo, and for every live frame. */
const SHOT_LOOK = 480;
const LIVE_LOOK = 256;
/** The fold is looked for in a copy this many pixels across. */
const SHOT_FOLD = 900;
const LIVE_FOLD = 512;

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

/** Corner quad (TL, TR, BR, BL, in `small` pixels) of the page in a small copy of the photo, by its edges, or null. */
function edgeQuad(small: HTMLCanvasElement, cv: Cv): Pt[] | null {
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
    const k = own(cv.Mat.ones(5, 5, cv.CV_8U));
    const e = own(new cv.Mat());
    cv.Canny(gray, e, 40, 120);
    cv.dilate(e, e, k);
    const best = findBest(cv, e, area * 0.1, area * 0.97);
    return best ? orderQuad(best.pts) : null;
  } finally {
    for (const m of mats) m.delete();
  }
}

function pixels(c: HTMLCanvasElement): Uint8ClampedArray {
  return c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
}

const scaled = (r: Rect, k: number): Rect => ({ cx: r.cx * k, cy: r.cy * k, w: r.w * k, h: r.h * k, a: r.a });

/** The page in a picture, in that picture's own pixels, or null. */
function pageRect(src: HTMLCanvasElement | HTMLVideoElement, look: number, cv: Cv | null): Rect | null {
  const { c, k } = smallCanvas(src, look);
  const found = findPage(pixels(c), c.width, c.height);
  if (found) return normRect(scaled(found.rect, 1 / k));
  if (!cv) return null;
  try {
    const big = smallCanvas(src, 900);
    const q = edgeQuad(big.c, cv);
    return q && rectFromQuad(q.map((p) => ({ x: p.x / big.k, y: p.y / big.k })));
  } catch (e) {
    console.warn("page detection by edges failed", e);
    return null;
  }
}

function foldIn(src: HTMLCanvasElement | HTMLVideoElement, rect: Rect, look: number): Fold {
  const { c, k } = smallCanvas(src, look);
  return findSpreadFold(pixels(c), c.width, c.height, scaled(rect, k));
}

/** Where an open book folds, from the line that runs down the flattened spread. */
export function findFold(src: HTMLCanvasElement, rect: Rect): Fold {
  return foldIn(src, rect, SHOT_FOLD);
}

/** Detect the page in a full-size photo. Falls back to the default rectangle when nothing is found. */
export function detectShot(
  src: HTMLCanvasElement,
  mode: ScanMode,
  cv: Cv | null,
): { rect: Rect; detected: boolean; fold: number | null; tilt: number } {
  const found = pageRect(src, SHOT_LOOK, cv);
  const rect = found ?? defaultRect(src.width, src.height);
  return { rect, detected: !!found, ...(mode === "book" ? findFold(src, rect) : { fold: null, tilt: 0 }) };
}

/**
 * Detect the page in a live video frame. Rectangle in video pixels, plus the fold line for books; `steady` keeps
 * both from trembling between frames. Needs no OpenCV, so the outline is there from the first frame.
 */
export function detectLive(
  video: HTMLVideoElement,
  mode: ScanMode,
  steady: { rect: (r: Rect | null) => Rect | null; fold: (f: Fold) => Fold },
): { quad: Pt[]; fold: [Pt, Pt] | null } | null {
  if (!video.videoWidth) return null;
  const seen = pageRect(video, LIVE_LOOK, null);
  const rect = steady.rect(seen);
  if (!seen || !rect) return null;
  // the fold is read where the page is in this very frame, and drawn on the steadied rectangle
  const f = mode === "book" ? steady.fold(foldIn(video, seen, LIVE_FOLD)) : null;
  return { quad: rectQuad(rect), fold: f && foldPoints(rect, f.fold, f.tilt) };
}
