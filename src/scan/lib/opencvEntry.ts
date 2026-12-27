// The only file that names the OpenCV package, reached only through the
// dynamic import in ./opencv.ts. It is a separate module as a precaution: the
// package's CommonJS export is itself a thenable (its Emscripten `Module` has
// a `then`), and a bundler namespace object that exposed it would make the
// import() promise resolve forever. Re-exporting it through a function keeps
// this module's own namespace free of `then`.
import cv from "@techstark/opencv-js";

export function getCvModule(): any {
  return cv;
}
