// Lazy OpenCV loader for the Scanner. Browser only. OpenCV is reached only
// through the dynamic import below (-> ./opencvEntry), so the ~10 MB build
// never lands in a chunk outside the scanner page.

// OpenCV.js is untyped for our purposes (a huge Emscripten surface); every use
// is confined to lib/scanner/detect.ts and imaging.ts.
export type Cv = any;

const LOAD_TIMEOUT_MS = 45_000;

let cached: Promise<Cv | null> | null = null;

/**
 * The runtime object keeps a `then` method after it has loaded, so it is
 * "thenable": resolving ANY promise with it (an `await`, an async return, a
 * Promise resolve) calls that `then`, which resolves with the same object
 * again, forever, and freezes the page. Once it is ready we drop that method.
 */
function ready(cv: Cv): Cv {
  try {
    delete cv.then;
  } catch {
    cv.then = undefined;
  }
  return cv;
}

async function loadModule(): Promise<Cv> {
  // ./opencvEntry is the one place that names the package; see why there.
  const { getCvModule } = await import("./opencvEntry");
  const cv: Cv = getCvModule();
  if (cv && cv.Mat) return ready(cv);
  // This build exposes `cv` as a promise-like that resolves to the real
  // module. Use its callback form and hand the module on wrapped in an object.
  if (cv && typeof cv.then === "function") {
    const box = await new Promise<{ cv: Cv }>((resolve, reject) => {
      cv.then((m: Cv) => resolve({ cv: m }), reject);
    });
    if (box.cv && box.cv.Mat) return ready(box.cv);
  }
  throw new Error("OpenCV loaded without Mat");
}

/**
 * Load OpenCV once. Resolves to the module, or null ("basic mode": detection
 * returns null and warping falls back to the JS homography) when it fails or
 * takes longer than 45 s.
 */
export function loadOpenCv(): Promise<Cv | null> {
  if (cached) return cached;
  cached = new Promise<Cv | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS);
    loadModule().then(
      (cv) => {
        clearTimeout(timer);
        resolve(cv);
      },
      (err) => {
        clearTimeout(timer);
        console.warn("OpenCV failed to load", err);
        resolve(null);
      },
    );
  });
  return cached;
}
