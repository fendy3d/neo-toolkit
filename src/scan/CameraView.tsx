
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { detectLive } from "./lib/detect";
import { loadOpenCv } from "./lib/opencv";
import type { DraftSession, SessionView } from "./lib/session";
import type { ScanStep } from "./lib/sessionShared";
import type { Pt } from "./lib/scannerGeometry";
import { BRIGHT_MAX, BRIGHT_MIN, CAMERA_LABEL_RE, gammaFor, steadyFold, steadyRect, type ScanMode } from "./lib/scannerShared";

// The live camera: picks the camera (the CZUR when plugged in), shows a live
// outline of the page it sees, and takes the photo on Space or the shutter
// button. Photos go straight to the session without waiting for it, so the next
// press is never held up.

const CAM_KEY = "scanner.cam";
const LIVE_MS = 120; // finding the page takes a few milliseconds, so the outline can follow the hand
const FILTER_ID = "scanner-cam-gamma";
const LOW_RES_SIDE = 2500; // a camera picture smaller than this is too coarse for a good A4 scan
const CAPTURE_FAILED_TEXT = "That photo could not be captured. Try again.";

type Range = { min: number; max: number };
type Caps = { exposureCompensation?: Range; brightness?: Range };
type HwKey = "exposureCompensation" | "brightness";
type ErrorKind = "blocked" | "none" | "busy" | "other";
type Cam = { deviceId: string; label: string };
type Live = { quad: Pt[]; fold: [Pt, Pt] | null };

const STEPS: ScanStep[] = ["front", "back", "pages"];
const STEP_TITLE: Record<ScanStep, string> = { front: "Front cover", back: "Back cover", pages: "Inside pages" };

/** What the workspace needs from the camera: press the shutter, and know if there is a live picture. */
export type CameraControl = { capture: () => boolean; isLive: () => boolean };

const ERRORS: Record<ErrorKind, [string, string]> = {
  blocked: [
    "Camera access is blocked",
    window.neo.platform === "darwin"
      ? "Open camera settings, turn on Neo Toolkit, then quit and reopen the app."
      : 'Open camera settings, turn on "Camera access" and "Let desktop apps access your camera", then try again.',
  ],
  none: ["No camera connected", "Plug in the CZUR (or any webcam), or import photos instead."],
  busy: ["Couldn't start the camera", "Another program may be using it. Close that program, then try again."],
  other: ["The camera isn't available", "The camera could not be opened. Import photos instead."],
};

function errorKind(e: unknown): ErrorKind {
  const name = typeof e === "object" && e !== null ? String((e as { name?: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "none";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "busy";
  return "other";
}

function isOverconstrained(e: unknown): boolean {
  const name = typeof e === "object" && e !== null ? String((e as { name?: unknown }).name) : "";
  return name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError";
}

function cleanLabel(label: string): string {
  return (label || "Camera").replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/, "");
}

async function listCams(): Promise<Cam[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "videoinput").map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

function readSavedCam(): string | null {
  try {
    return localStorage.getItem(CAM_KEY);
  } catch {
    return null;
  }
}

/**
 * The picture on screen right now, at the camera's full size. Copied at once, so moving the page afterwards
 * does not matter. (ImageCapture.takePhoto() is no use here: the CZUR answers it seconds later, with what is
 * under the camera by then.)
 */
function grabFrame(video: HTMLVideoElement): HTMLCanvasElement | null {
  const c = document.createElement("canvas");
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  const x = c.getContext("2d");
  if (!x || !c.width) return null;
  x.drawImage(video, 0, 0);
  return c;
}

function jpegOf(c: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => c.toBlob(resolve, "image/jpeg", 0.95));
}

function drawOverlay(o: HTMLCanvasElement, v: HTMLVideoElement, live: Live | null) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(o.clientWidth * dpr);
  const h = Math.round(o.clientHeight * dpr);
  if (o.width !== w || o.height !== h) {
    o.width = w;
    o.height = h;
  }
  const x = o.getContext("2d");
  if (!x) return;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, o.clientWidth, o.clientHeight);
  if (!live || !v.videoWidth || !v.videoHeight) return;
  // the video is letterboxed (object-contain): map video pixels to the box
  const s = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
  const ox = (v.clientWidth - v.videoWidth * s) / 2;
  const oy = (v.clientHeight - v.videoHeight * s) / 2;
  const map = (p: Pt) => ({ x: ox + p.x * s, y: oy + p.y * s });
  const P = live.quad.map(map);
  x.fillStyle = "rgba(63,209,181,.14)";
  x.strokeStyle = "#3FD1B5";
  x.lineWidth = 3;
  x.beginPath();
  P.forEach((p, i) => (i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)));
  x.closePath();
  x.fill();
  x.stroke();
  if (live.fold) {
    const [a, b] = live.fold.map(map);
    x.setLineDash([8, 6]);
    x.strokeStyle = "#F4C56A";
    x.beginPath();
    x.moveTo(a.x, a.y);
    x.lineTo(b.x, b.y);
    x.stroke();
    x.setLineDash([]);
  }
}

export default function CameraView({
  session,
  view,
  controlRef,
  pedal,
  chainRef,
  onRetaken,
}: {
  session: DraftSession;
  view: SessionView;
  controlRef: RefObject<CameraControl | null>;
  /** The scanner's foot pedal can be used. */
  pedal: boolean;
  /**
   * The photos still being taken, one after another. Owned by the workspace so it outlives this
   * view: the camera is only released, and the draft only closed, once it has finished.
   */
  chainRef: RefObject<Promise<void>>;
  /** A retake finished: the workspace opens the replaced page. */
  onRetaken: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const liveRef = useRef(false);
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const brightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Hardware or software brightness is decided once per stream from what the camera offers, never from
  // whether an apply has finished yet; a failed hardware apply switches later photos to software.
  const hwCapRef = useRef<{ key: HwKey; range: Range } | null>(null);
  const hwFailedRef = useRef(false);
  const retakeClaim = useRef<string | null>(null); // the retake photo already pressed but not yet handed over
  const brightRef = useRef(view.doc.camBright);
  // A cover is one page, whatever the pages inside are set to.
  const retakeShot = view.retakeShotId ? view.doc.shots[view.retakeShotId] : undefined;
  const coverStep = !retakeShot && view.step !== "pages" ? view.step : null;
  const shotMode: ScanMode = retakeShot?.cover ? retakeShot.mode : coverStep ? "sheet" : view.meta.mode;
  const modeRef = useRef<ScanMode>(shotMode); // for the outline
  const busyRef = useRef(view.busyPages.size > 0);
  const onRetakenRef = useRef(onRetaken);

  const [status, setStatus] = useState<"starting" | "live" | "error">("starting");
  const [kind, setKind] = useState<ErrorKind>("none");
  const [cams, setCams] = useState<Cam[]>([]);
  const [camId, setCamId] = useState("");
  const [liveText, setLiveText] = useState("Starting camera…");
  const [bright, setBright] = useState(view.doc.camBright);
  const [hwKey, setHwKey] = useState<HwKey | null>(null);
  const [lowRes, setLowRes] = useState(false);

  // Latest values for the timers and key handler, which outlive a render.
  useEffect(() => {
    modeRef.current = shotMode;
    busyRef.current = view.busyPages.size > 0;
    onRetakenRef.current = onRetaken;
  });

  // The outline needs no OpenCV; loading it here has it ready for the first photo's pages.
  useEffect(() => {
    void loadOpenCv();
  }, []);

  // ------------------------------------------------------------- live overlay

  const stopLive = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    const o = overlayRef.current;
    const x = o?.getContext("2d");
    if (o && x) {
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.clearRect(0, 0, o.width, o.height);
    }
  }, []);

  const startLive = useCallback(() => {
    stopLive();
    const steady = { rect: steadyRect(), fold: steadyFold() };
    timerRef.current = setInterval(() => {
      const v = videoRef.current;
      const o = overlayRef.current;
      if (!v || !o || !trackRef.current || document.hidden || !v.videoWidth) return;
      // A page rendering is heavy work on the same thread: keep the picture smooth and skip outlining meanwhile.
      if (busyRef.current) {
        drawOverlay(o, v, null);
        return;
      }
      let live: Live | null = null;
      try {
        live = detectLive(v, modeRef.current, steady);
      } catch {
        live = null;
      }
      drawOverlay(o, v, live);
    }, LIVE_MS);
  }, [stopLive]);

  // The camera is released only after every photo already pressed has been handed over.
  const stopCamera = useCallback(() => {
    stopLive();
    liveRef.current = false;
    const stream = streamRef.current;
    const video = videoRef.current;
    streamRef.current = null;
    trackRef.current = null;
    hwCapRef.current = null;
    hwFailedRef.current = false;
    if (!stream) return;
    void chainRef.current.then(() => {
      stream.getTracks().forEach((t) => t.stop());
      if (video && video.srcObject === stream) video.srcObject = null;
    });
  }, [stopLive, chainRef]);

  // --------------------------------------------------------------- brightness

  // The camera's own exposure control when it offers one (some
  // Windows/Linux webcams); otherwise (the CZUR on macOS) the preview uses an
  // SVG gamma filter and the same curve is applied to each captured page.
  const applyBright = useCallback(async (b: number) => {
    const track = trackRef.current;
    const hw = hwCapRef.current;
    if (!track || !hw || hwFailedRef.current) return;
    const mid = hw.key === "brightness" ? (hw.range.min + hw.range.max) / 2 : 0;
    const span = b >= 0 ? hw.range.max - mid : mid - hw.range.min;
    try {
      await track.applyConstraints({ advanced: [{ [hw.key]: mid + (span * b) / 100 } as MediaTrackConstraintSet] });
    } catch (e) {
      console.warn("hardware brightness failed, using the software curve", e);
      if (trackRef.current === track) {
        hwFailedRef.current = true; // later photos carry the curve themselves
        setHwKey(null);
      }
    }
  }, []);

  function onBright(v: number) {
    brightRef.current = v;
    setBright(v);
    if (brightTimer.current) clearTimeout(brightTimer.current);
    brightTimer.current = setTimeout(() => {
      brightTimer.current = null;
      void applyBright(v);
      session.setCamBright(v);
    }, 60);
  }

  // ------------------------------------------------------------------- camera

  const startCamera = useCallback(
    async (wantedId?: string) => {
      const seq = ++seqRef.current;
      stopLive();
      liveRef.current = false;
      setStatus("starting");
      setLiveText("Starting camera…");
      // Photos pressed on the current camera finish first.
      await chainRef.current;
      if (seq !== seqRef.current) return;
      stopCamera();
      try {
        const md = navigator.mediaDevices;
        if (!md?.getUserMedia) throw Object.assign(new Error("Camera not available"), { name: "NotSupportedError" });
        const access = await window.neo.scan.camera(); // macOS asks the user the first time
        if (seq !== seqRef.current) return;
        if (access.ok && access.value === "denied") throw Object.assign(new Error("Camera access is off"), { name: "NotAllowedError" });
        let found = await listCams();
        if (!found.some((c) => c.label)) {
          // names are only filled in after the camera permission is granted
          const t = await md.getUserMedia({ video: true });
          t.getTracks().forEach((x) => x.stop());
          found = await listCams();
        }
        if (seq !== seqRef.current) return;
        setCams(found);
        if (!found.length) throw Object.assign(new Error("No camera found"), { name: "NotFoundError" });
        let id = wantedId;
        if (!id) {
          const saved = readSavedCam();
          id = (found.find((c) => c.deviceId === saved) ?? found.find((c) => CAMERA_LABEL_RE.test(c.label)) ?? found[0]).deviceId;
        }
        let stream: MediaStream;
        try {
          stream = await md.getUserMedia({
            video: { deviceId: { exact: id }, width: { ideal: 4160 }, height: { ideal: 3120 } },
          });
        } catch (e) {
          if (!isOverconstrained(e)) throw e;
          stream = await md.getUserMedia({ video: { deviceId: { exact: id } } });
        }
        if (seq !== seqRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        streamRef.current = stream;
        trackRef.current = track;
        const caps = (typeof track.getCapabilities === "function" ? track.getCapabilities() : {}) as Caps;
        hwCapRef.current = caps.exposureCompensation
          ? { key: "exposureCompensation", range: caps.exposureCompensation }
          : caps.brightness
            ? { key: "brightness", range: caps.brightness }
            : null;
        hwFailedRef.current = false;
        setHwKey(hwCapRef.current?.key ?? null);
        try {
          localStorage.setItem(CAM_KEY, id);
        } catch {
          // storage unavailable: the camera just isn't remembered
        }
        track.addEventListener("ended", () => {
          if (seq !== seqRef.current) return;
          stopCamera();
          setKind("none");
          setStatus("error");
          setLiveText("No camera");
        });
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          await v.play().catch(() => undefined);
        }
        if (seq !== seqRef.current) return;
        const st = track.getSettings();
        setLowRes(Math.max(st.width ?? 0, st.height ?? 0) < LOW_RES_SIDE);
        const cam = found.find((c) => c.deviceId === id);
        setCamId(id);
        setLiveText(`${cleanLabel(cam?.label ?? "")} · ${st.width ?? "?"}×${st.height ?? "?"}`);
        liveRef.current = true;
        setStatus("live");
        await applyBright(brightRef.current);
        if (seq !== seqRef.current) return;
        startLive();
      } catch (e) {
        if (seq !== seqRef.current) return;
        console.warn(e);
        stopCamera();
        setKind(errorKind(e));
        setStatus("error");
        setLiveText("No camera");
      }
    },
    [applyBright, startLive, stopLive, stopCamera, chainRef],
  );

  const cancelStart = useCallback(() => {
    seqRef.current++; // a start still in flight notices and gives up
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void startCamera(), 0);
    return () => {
      clearTimeout(t);
      cancelStart();
      stopCamera();
      if (brightTimer.current) {
        clearTimeout(brightTimer.current);
        brightTimer.current = null;
        session.setCamBright(brightRef.current); // the slider was moved just before leaving
      }
    };
  }, [session, startCamera, stopCamera, cancelStart]);

  // ------------------------------------------------------------------ capture

  const capture = useCallback((): boolean => {
    const video = videoRef.current;
    if (!video || !trackRef.current || !liveRef.current) return false;
    const frame = grabFrame(video); // first of all: the photo is of this moment
    const active = document.activeElement as HTMLElement | null;
    active?.blur?.();
    const f = flashRef.current;
    if (f) {
      f.style.transition = "none";
      f.style.opacity = "0.85";
      void f.offsetWidth; // apply the white now, then fade it (no timer or frame callback that a hidden tab would hold back)
      f.style.transition = "opacity .35s";
      f.style.opacity = "0";
    }
    // Decided now: what this press means, whatever happens to the controls afterwards.
    const bright = hwCapRef.current && !hwFailedRef.current ? 0 : brightRef.current;
    const armed = session.getView().retakeShotId;
    const retakeTarget = armed !== null && retakeClaim.current === null ? armed : null;
    if (retakeTarget) retakeClaim.current = retakeTarget;
    const cover = retakeTarget ? null : session.claimCover();
    const mode: ScanMode = cover ? "sheet" : session.getView().meta.mode;
    // Photos are packed one after another, in the order they were pressed, and handed to the
    // session without waiting for it: the shutter never waits for processing.
    chainRef.current = chainRef.current
      .then(async () => {
        let handedOver = false;
        try {
          const blob = frame && (await jpegOf(frame));
          if (!blob) {
            session.notify(CAPTURE_FAILED_TEXT);
            return;
          }
          // Pressed as a retake: still a retake if the banner was cancelled in the meantime.
          if (retakeTarget && session.getView().retakeShotId !== retakeTarget) {
            const page = session.getView().doc.pages.find((p) => p.shotId === retakeTarget);
            if (page) session.startRetake(page.id);
          }
          const retaking = !cover && session.getView().retakeShotId !== null; // the session takes the target in addPhoto
          handedOver = true; // from here the session asks for the cover again if the photo fails
          session.addPhoto(blob, { mode, bright, cover }).then(
            () => {
              if (retaking) onRetakenRef.current();
            },
            () => undefined, // the session already told the user (storage full, closed...)
          );
        } finally {
          if (cover && !handedOver) session.releaseCover(cover);
          if (retakeTarget && retakeClaim.current === retakeTarget) retakeClaim.current = null;
        }
      })
      .catch((e) => {
        console.warn("capture failed", e);
        session.notify(CAPTURE_FAILED_TEXT);
      });
    return true;
  }, [session, chainRef]);

  useImperativeHandle(controlRef, () => ({ capture, isLive: () => liveRef.current }), [capture]);

  function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    session.importFiles(files, { mode: view.meta.mode }).catch(() => undefined);
  }

  // ------------------------------------------------------------------- render

  const pages = view.doc.pages;
  const retakeIndex = view.retakeShotId ? pages.findIndex((p) => p.shotId === view.retakeShotId) : -1;
  const softwareBright = bright !== 0 && hwKey === null;
  const live = status === "live";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {retakeIndex < 0 && view.step ? (
        <div
          role="status"
          className="flex items-center gap-3 border-b border-[#E4E4E0] bg-[#EAF0FF] px-3.5 py-2.5 text-[#1A1A1E]"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-xs text-[#5E5E66]">Step {STEPS.indexOf(view.step) + 1} of {STEPS.length}</span>
            <b className="block text-[17px]">{STEP_TITLE[view.step]}</b>
            <span className="block text-[13px] text-[#5E5E66]">
              {coverStep
                ? `Put the ${coverStep} cover under the camera`
                : view.meta.mode === "book"
                  ? "Open the book at the first pages"
                  : "Put the first page under the camera"}{" "}
              and press Space.
            </span>
          </span>
          {coverStep ? (
            <button
              type="button"
              onClick={() => session.skipCover()}
              aria-label={`Skip the ${coverStep} cover`}
              className="rounded-[10px] border border-[#BDBDB6] bg-white px-2.5 py-1 text-[13px] font-medium text-[#1A1A1E] hover:bg-[#F6F6F4]"
            >
              Skip
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="relative min-h-[260px] flex-1 overflow-hidden bg-[#1B1A17] max-lg:aspect-[4/3] max-lg:flex-none">
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="block h-full w-full object-contain"
          style={softwareBright ? { filter: `url(#${FILTER_ID})` } : undefined}
        />
        <canvas ref={overlayRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />

        <div className="absolute left-3 top-3 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2">
          <span className="flex items-center gap-[7px] rounded-full bg-black/55 px-[11px] py-[5px] text-xs text-white">
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${live ? "bg-[#3FD1B5] shadow-[0_0_0_3px_rgba(63,209,181,.25)]" : "bg-[#888]"}`}
            />
            <span className="truncate">{liveText}</span>
          </span>
          {live && view.cvReady === null ? (
            <span className="rounded-full bg-black/55 px-[11px] py-[5px] text-xs text-white/80">Edge detector loading…</span>
          ) : null}
          {live && view.cvReady === false ? (
            <span className="rounded-full bg-black/55 px-[11px] py-[5px] text-xs text-white/80">
              Basic mode: pages are not outlined
            </span>
          ) : null}
        </div>

        {retakeIndex >= 0 ? (
          <div className="absolute left-1/2 top-12 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2.5 rounded-full bg-[#F4E9D2] py-[7px] pl-3.5 pr-2 text-sm font-medium text-[#8A5A0E] shadow-[0_4px_14px_rgba(0,0,0,.25)]">
            <span>
              Retaking page {retakeIndex + 1}. Press <b>Space</b> when ready.
            </span>
            <button
              type="button"
              onClick={() => session.cancelRetake()}
              className="rounded-[10px] border border-[#BDBDB6] bg-white px-2.5 py-1 text-[13px] font-medium text-[#1A1A1E] hover:bg-[#F6F6F4]"
            >
              Cancel
            </button>
          </div>
        ) : null}

        {status === "error" ? (
          <div className="absolute inset-0 grid place-items-center p-5 text-center text-[#E9E5DA]">
            <div className="max-w-[380px]" role="alert">
              <b className="mb-1.5 block text-[17px]">{ERRORS[kind][0]}</b>
              <span className="text-sm">{ERRORS[kind][1]}</span>
              <br />
              <button
                type="button"
                onClick={() => void startCamera()}
                className="mt-3.5 rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4]"
              >
                Try again
              </button>
              {kind === "blocked" ? (
                <button
                  type="button"
                  onClick={() => void window.neo.scan.cameraSettings()}
                  className="ml-2 mt-3.5 rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4]"
                >
                  Open camera settings
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div ref={flashRef} aria-hidden="true" className="pointer-events-none absolute inset-0 bg-white opacity-0" />

        <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
          <filter id={FILTER_ID}>
            <feComponentTransfer>
              <feFuncR type="gamma" amplitude="1" exponent={gammaFor(bright)} offset="0" />
              <feFuncG type="gamma" amplitude="1" exponent={gammaFor(bright)} offset="0" />
              <feFuncB type="gamma" amplitude="1" exponent={gammaFor(bright)} offset="0" />
            </feComponentTransfer>
          </filter>
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-t border-[#E4E4E0] bg-white px-3.5 py-2.5">
        <select
          aria-label="Camera"
          title="Camera"
          value={camId}
          disabled={cams.length === 0}
          onChange={(e) => {
            e.currentTarget.blur(); // a focused select would take Space for itself
            void startCamera(e.target.value);
          }}
          className="max-w-[220px] rounded-[9px] border border-[#BDBDB6] bg-white px-2 py-1.5 text-sm"
        >
          {cams.length === 0 ? <option value="">No camera</option> : null}
          {cams.map((c) => (
            <option key={c.deviceId} value={c.deviceId}>
              {cleanLabel(c.label)}
            </option>
          ))}
        </select>

        <div className="inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-[#F6F6F4] p-[3px]" role="group" aria-label="What is under the camera">
          {(["sheet", "book"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={shotMode === m}
              disabled={coverStep !== null || !!retakeShot?.cover}
              onClick={() => session.setDraftMode(m)}
              className={`whitespace-nowrap rounded-[7px] px-3 py-1.5 text-sm font-medium ${
                shotMode === m ? "bg-white text-[#1A1A1E] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#5E5E66]"
              }`}
            >
              {m === "sheet" ? "Single page" : "Book spread"}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-[#5E5E66]" title="For glossy pages shot with the CZUR lamp off">
          Brightness
          <input
            type="range"
            min={BRIGHT_MIN}
            max={BRIGHT_MAX}
            value={bright}
            onChange={(e) => onBright(Number(e.target.value))}
            onPointerUp={(e) => e.currentTarget.blur()} // a slider keeps focus after a drag; Space must still take the photo
            className="w-[110px] accent-[#2F5BEA]"
          />
          <span className="w-[34px] text-xs">{bright > 0 ? "+" : ""}{bright}</span>
        </label>

        <span className="flex-1" />

        <button
          type="button"
          onClick={() => capture()}
          disabled={!live}
          title="Capture (Space)"
          aria-label="Take photo (Space)"
          className="grid h-[58px] w-[58px] flex-none place-items-center rounded-full border-4 border-[#2F5BEA] bg-white p-0 disabled:opacity-45"
        >
          <span className="block h-[42px] w-[42px] rounded-full bg-[#2F5BEA] transition active:scale-90" />
        </button>
        <span className="text-xs text-[#5E5E66]">
          Press{" "}
          <kbd className="rounded-[5px] border border-b-2 border-[#BDBDB6] bg-[#F6F6F4] px-1.5 py-px font-mono text-[11px]">Space</kbd>
          {pedal ? " or the pedal" : null}
          {lowRes && live ? <span className="ml-2 text-[#8A5A0E]">Lower resolution with this camera</span> : null}
        </span>

        <span className="flex-1" />

        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="inline-flex items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4]"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 21V9m0 0l-4 4m4-4l4 4M5 3h14" />
          </svg>
          Import photos
        </button>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onImport} />
      </div>
    </div>
  );
}
