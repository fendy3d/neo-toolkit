
import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftSession, SessionView } from "./lib/session";
import {
  angleLabel,
  cropHit,
  cursorFor,
  dragFor,
  fitView,
  knobOffsetPx,
  loupePlacement,
  loupeSource,
  LOUPE_SIZE,
  sameCrop,
  sizeLabel,
  toImagePoint,
  toScreenPoint,
  type CropHit,
  type FitView,
} from "./lib/editorShared";
import { applyCropDrag, cropHandles, rectQuad, foldPoints, type CropDrag, type Rect } from "./lib/scannerGeometry";
import type { ScanMode } from "./lib/scannerShared";

// The Crop tab: the original photo, dimmed outside the crop rectangle, with
// corner / edge / rotate / fold handles. The geometry lives in
// lib/scannerGeometry.ts (applyCropDrag, cropHandles) and the hit order in
// lib/scanner/editorShared.ts; this file is the canvas and the pointer wiring.
// A drag only changes local state; the crop is applied once, on release.

type Geo = { rect: Rect; fold: number | null };
type Drag = { drag: CropDrag; hit: CropHit; start: Geo; pointerId: number };

const BTN =
  "inline-flex items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4] disabled:opacity-50";
const SEG = "inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-[#F6F6F4] p-[3px]";
function segBtn(on: boolean): string {
  return `whitespace-nowrap rounded-[7px] px-3 py-1.5 text-sm font-medium ${
    on ? "bg-white text-[#1A1A1E] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#5E5E66]"
  }`;
}

export default function CropEditor({
  session,
  view,
  pageId,
  onRetake,
}: {
  session: DraftSession;
  view: SessionView;
  pageId: string;
  /** The photo is being retaken: go to the camera. */
  onRetake: () => void;
}) {
  const page = view.doc.pages.find((p) => p.id === pageId) ?? null;
  const shot = page ? (view.doc.shots[page.shotId] ?? null) : null;
  const shotId = shot?.id ?? null;
  const shotMode = shot?.mode ?? "sheet";

  const stageRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);

  const imgRef = useRef<HTMLCanvasElement | null>(null);
  const geoRef = useRef<Geo | null>(null);
  const tiltRef = useRef(0); // how far the fold leans; dragging its dot moves the line as it is
  const dragRef = useRef<Drag | null>(null);
  const hoverRef = useRef<string | null>(null);
  const sizeRef = useRef({ cw: 0, ch: 0, dpr: 1 });
  const fitRef = useRef<FitView | null>(null);
  const knobRef = useRef(40);
  const bgKeyRef = useRef("");
  const rafRef = useRef(0);
  const drawRef = useRef<() => void>(() => undefined);

  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawRef.current();
    });
  }, []);

  // ------------------------------------------------------------ photo and crop

  useEffect(() => {
    if (!shotId) return;
    let alive = true;
    session
      .getShotCanvas(shotId)
      .then((c) => {
        if (!alive) return;
        imgRef.current = c;
        bgKeyRef.current = "";
        setLoaded(true);
        setLoadError(null);
        scheduleDraw();
      })
      .catch((e: unknown) => {
        if (alive) setLoadError(e instanceof Error ? e.message : "The photo could not be opened.");
      });
    return () => {
      alive = false;
      imgRef.current = null;
    };
  }, [session, shotId, scheduleDraw]);

  // Follow the session's crop whenever it changes and the user is not dragging.
  const sRect = shot?.rect;
  const sFold = shot?.fold ?? null;
  const sTilt = shot?.tilt ?? 0;
  useEffect(() => {
    if (!sRect || dragRef.current) return;
    geoRef.current = { rect: sRect, fold: shotMode === "book" ? (sFold ?? 0.5) : null };
    tiltRef.current = sTilt;
    scheduleDraw();
  }, [sRect, sFold, sTilt, shotMode, scheduleDraw]);

  // ------------------------------------------------------------------ sizing

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const apply = () => {
      const dpr = window.devicePixelRatio || 1;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      sizeRef.current = { cw, ch, dpr };
      for (const c of [baseRef.current, overlayRef.current]) {
        if (!c) continue;
        c.width = Math.max(1, Math.round(cw * dpr));
        c.height = Math.max(1, Math.round(ch * dpr));
      }
      bgKeyRef.current = "";
      scheduleDraw();
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [scheduleDraw]);

  // ----------------------------------------------------------------- drawing

  function drawBackdrop(ctx: CanvasRenderingContext2D, img: HTMLCanvasElement, v: FitView, cw: number, ch: number, dpr: number) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, v.ox, v.oy, img.width * v.s, img.height * v.s);
  }

  function draw() {
    const { cw, ch, dpr } = sizeRef.current;
    const img = imgRef.current;
    const geo = geoRef.current;
    const bg = baseRef.current;
    const ov = overlayRef.current;
    if (!cw || !ch || !bg || !ov) return;
    const octx = ov.getContext("2d");
    if (!octx) return;
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, cw, ch);
    if (!img || !geo) return;

    const v = fitView(img.width, img.height, cw, ch);
    fitRef.current = v;
    const bgKey = `${cw}x${ch}x${dpr}`;
    if (bgKeyRef.current !== bgKey) {
      const bctx = bg.getContext("2d");
      if (bctx) drawBackdrop(bctx, img, v, cw, ch, dpr);
      bgKeyRef.current = bgKey;
    }

    const { rect, fold } = geo;
    const S = (p: { x: number; y: number }) => toScreenPoint(v, p);
    const P = rectQuad(rect).map(S);

    // dim everything outside the crop
    octx.fillStyle = "rgba(18,17,14,.6)";
    octx.beginPath();
    octx.rect(0, 0, cw, ch);
    octx.moveTo(P[0].x, P[0].y);
    octx.lineTo(P[3].x, P[3].y);
    octx.lineTo(P[2].x, P[2].y);
    octx.lineTo(P[1].x, P[1].y);
    octx.closePath();
    octx.fill("evenodd");
    octx.strokeStyle = "#3FD1B5";
    octx.lineWidth = 2;
    octx.beginPath();
    octx.moveTo(P[0].x, P[0].y);
    for (const i of [1, 2, 3]) octx.lineTo(P[i].x, P[i].y);
    octx.closePath();
    octx.stroke();

    const knobPx = knobOffsetPx(rect, v, cw, ch);
    knobRef.current = knobPx;
    const handles = cropHandles(rect, fold, knobPx / v.s);
    const d = dragRef.current;
    const hot = (key: string) => (d ? d.hit.key === key : hoverRef.current === key);

    // stem from the top edge to the rotate knob
    const top = S(handles.find((h) => h.key === "e0")!.p);
    const kn = S(handles.find((h) => h.kind === "rot")!.p);
    octx.strokeStyle = "#3FD1B5";
    octx.lineWidth = 2;
    octx.beginPath();
    octx.moveTo(top.x, top.y);
    octx.lineTo(kn.x, kn.y);
    octx.stroke();

    if (fold !== null) {
      const [g0, g1] = foldPoints(rect, fold, tiltRef.current).map(S);
      octx.setLineDash([7, 5]);
      octx.strokeStyle = "#F4C56A";
      octx.beginPath();
      octx.moveTo(g0.x, g0.y);
      octx.lineTo(g1.x, g1.y);
      octx.stroke();
      octx.setLineDash([]);
    }

    for (const h of handles) {
      const p = S(h.p);
      const on = hot(h.key);
      octx.save();
      octx.translate(p.x, p.y);
      octx.rotate(rect.a);
      octx.lineWidth = 2.5;
      if (h.kind === "corner") {
        octx.beginPath();
        octx.arc(0, 0, on ? 11 : 8.5, 0, 7);
        octx.fillStyle = "#fff";
        octx.fill();
        octx.strokeStyle = "#2F5BEA";
        octx.stroke();
      } else if (h.kind === "edge") {
        const horiz = h.sy !== 0;
        const L = on ? 30 : 24;
        const T = 8;
        octx.beginPath();
        octx.roundRect(horiz ? -L / 2 : -T / 2, horiz ? -T / 2 : -L / 2, horiz ? L : T, horiz ? T : L, 4);
        octx.fillStyle = "#fff";
        octx.fill();
        octx.strokeStyle = "#2F5BEA";
        octx.stroke();
      } else if (h.kind === "rot") {
        octx.beginPath();
        octx.arc(0, 0, on ? 14 : 12, 0, 7);
        octx.fillStyle = "#2F5BEA";
        octx.fill();
        octx.strokeStyle = "#fff";
        octx.lineWidth = 2;
        octx.beginPath();
        octx.arc(0, 0, 6, -2.4, 1.6);
        octx.stroke();
        octx.beginPath();
        octx.moveTo(6 * Math.cos(1.6) + 3, 6 * Math.sin(1.6) - 1);
        octx.lineTo(6 * Math.cos(1.6), 6 * Math.sin(1.6));
        octx.lineTo(6 * Math.cos(1.6) - 1, 6 * Math.sin(1.6) - 4);
        octx.stroke();
      } else if (h.kind === "fold") {
        octx.beginPath();
        octx.arc(0, 0, on ? 11 : 9, 0, 7);
        octx.fillStyle = "#F4C56A";
        octx.fill();
        octx.strokeStyle = "#8A5A0E";
        octx.stroke();
      }
      octx.restore();
    }

    // live readout while rotating or resizing
    const dk = d?.drag.kind;
    if (dk === "rot" || dk === "corner" || dk === "edge") {
      const t = dk === "rot" ? angleLabel(rect.a) : sizeLabel(rect);
      octx.font = '600 13px "Spline Sans", sans-serif';
      const tw = octx.measureText(t).width + 18;
      const bx = Math.min(cw - tw - 4, Math.max(4, kn.x - tw / 2));
      const by = Math.max(4, kn.y - 44);
      octx.fillStyle = "rgba(27,26,23,.85)";
      octx.beginPath();
      octx.roundRect(bx, by, tw, 26, 8);
      octx.fill();
      octx.fillStyle = "#fff";
      octx.textAlign = "center";
      octx.fillText(t, bx + tw / 2, by + 18);
      octx.textAlign = "start";
    }

    drawLoupe(img, v, handles, d);
  }

  function drawLoupe(img: HTMLCanvasElement, v: FitView, handles: ReturnType<typeof cropHandles>, d: Drag | null) {
    const L = loupeRef.current;
    if (!L) return;
    const h = d && d.drag.kind !== "rot" && d.drag.kind !== "move" ? handles.find((x) => x.key === d.hit.key) : undefined;
    if (!h) {
      L.style.display = "none";
      return;
    }
    const dpr = sizeRef.current.dpr;
    if (L.width !== Math.round(LOUPE_SIZE * dpr)) {
      L.width = Math.round(LOUPE_SIZE * dpr);
      L.height = Math.round(LOUPE_SIZE * dpr);
    }
    const x = L.getContext("2d");
    if (!x) return;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const src = loupeSource(h.p, v.s);
    x.fillStyle = "#111";
    x.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    x.imageSmoothingQuality = "high";
    x.drawImage(img, src.sx, src.sy, src.span, src.span, 0, 0, LOUPE_SIZE, LOUPE_SIZE);
    x.strokeStyle = "#3FD1B5";
    x.lineWidth = 1.5;
    x.beginPath();
    x.moveTo(LOUPE_SIZE / 2, LOUPE_SIZE / 2 - 14);
    x.lineTo(LOUPE_SIZE / 2, LOUPE_SIZE / 2 + 14);
    x.moveTo(LOUPE_SIZE / 2 - 14, LOUPE_SIZE / 2);
    x.lineTo(LOUPE_SIZE / 2 + 14, LOUPE_SIZE / 2);
    x.stroke();
    const sp = toScreenPoint(v, h.p);
    const pos = loupePlacement(sp.x, sp.y, sizeRef.current.cw, sizeRef.current.ch);
    L.style.left = `${pos.left}px`;
    L.style.top = `${pos.top}px`;
    L.style.display = "block";
  }

  useEffect(() => {
    drawRef.current = draw;
  });

  // --------------------------------------------------------------- pointers

  function localPoint(e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const geo = geoRef.current;
    const v = fitRef.current;
    if (!geo || !v || dragRef.current) return;
    const l = localPoint(e);
    const hit = cropHit(geo.rect, geo.fold, v, knobRef.current, l);
    if (!hit) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    dragRef.current = { drag: dragFor(hit, toImagePoint(v, l.x, l.y)), hit, start: geo, pointerId: e.pointerId };
    e.currentTarget.style.cursor = cursorFor(hit, true);
    scheduleDraw();
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const geo = geoRef.current;
    const v = fitRef.current;
    if (!geo || !v) return;
    const l = localPoint(e);
    const d = dragRef.current;
    if (d) {
      if (e.pointerId !== d.pointerId) return; // a second finger or another device
      const next = applyCropDrag(geo.rect, geo.fold, d.drag, toImagePoint(v, l.x, l.y), e.shiftKey);
      geoRef.current = { rect: next.rect, fold: next.fold };
      d.drag = next.drag;
      scheduleDraw();
      return;
    }
    if (e.pointerType === "touch") return;
    const hit = cropHit(geo.rect, geo.fold, v, knobRef.current, l);
    e.currentTarget.style.cursor = cursorFor(hit, false);
    const key = hit ? hit.key : null;
    if (key !== hoverRef.current) {
      hoverRef.current = key;
      scheduleDraw();
    }
  }

  function finishDrag(target: HTMLCanvasElement | null, pointerId: number) {
    const d = dragRef.current;
    if (!d || d.pointerId !== pointerId) return;
    dragRef.current = null;
    if (target) target.style.cursor = "default";
    const geo = geoRef.current;
    if (geo && shotId && !sameCrop(geo, d.start)) session.setCrop(shotId, geo.rect, geo.fold); // applied on release only
    hoverRef.current = null;
    scheduleDraw();
  }

  // ----------------------------------------------------------------- actions

  async function autoDetect() {
    if (!shotId || working) return;
    setWorking(true);
    try {
      await session.redetect(shotId); // says "Edges found" or "No edges found…" itself
    } catch (e) {
      session.notify(`Could not look for the page edges: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      setWorking(false);
    }
  }

  function setMode(m: ScanMode) {
    if (!shotId || m === shotMode) return;
    session.setShotMode(shotId, m).catch((e: unknown) => {
      session.notify(`Could not switch: ${e instanceof Error ? e.message : "unknown error"}`);
    });
  }

  if (!page || !shot) {
    return (
      <div className="grid min-h-[240px] flex-1 place-items-center bg-[#1B1A17] p-6 text-center text-sm text-[#E9E5DA]">
        This page no longer exists.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={stageRef}
        className="relative min-h-[300px] flex-1 select-none overflow-hidden bg-[#1B1A17] max-lg:h-[min(68vh,560px)] max-lg:flex-none"
      >
        <canvas ref={baseRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
        <canvas
          ref={overlayRef}
          role="img"
          aria-label="Crop handles on the original photo"
          className="absolute inset-0 h-full w-full touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => finishDrag(e.currentTarget, e.pointerId)}
          onPointerCancel={(e) => finishDrag(e.currentTarget, e.pointerId)}
          onLostPointerCapture={(e) => finishDrag(e.currentTarget, e.pointerId)}
          onPointerLeave={(e) => {
            if (dragRef.current || hoverRef.current === null) return;
            hoverRef.current = null;
            e.currentTarget.style.cursor = "default";
            scheduleDraw();
          }}
        />
        <canvas
          ref={loupeRef}
          aria-hidden="true"
          style={{ display: "none", width: LOUPE_SIZE, height: LOUPE_SIZE }}
          className="pointer-events-none absolute rounded-full border-[3px] border-white shadow-[0_6px_22px_rgba(0,0,0,.45)]"
        />
        {!loaded && !loadError ? (
          <div className="absolute inset-0 grid place-items-center text-sm text-[#E9E5DA]">
            <span className="h-[26px] w-[26px] animate-spin rounded-full border-[3px] border-white/25 border-t-white motion-reduce:animate-none" />
          </div>
        ) : null}
        {loadError ? (
          <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[#E9E5DA]">
            {loadError}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-[#E4E4E0] bg-white px-3.5 py-2.5">
        <div className={SEG} role="group" aria-label="What this photo shows">
          <button type="button" aria-pressed={shotMode === "sheet"} onClick={() => setMode("sheet")} className={segBtn(shotMode === "sheet")}>
            Single page
          </button>
          <button type="button" aria-pressed={shotMode === "book"} onClick={() => setMode("book")} className={segBtn(shotMode === "book")}>
            Book spread
          </button>
        </div>
        <button type="button" className={BTN} disabled={working} onClick={() => void autoDetect()}>
          Auto-detect again
        </button>
        <button type="button" className={BTN} onClick={() => shotId && session.useWholePhoto(shotId)}>
          Use whole photo
        </button>
        <span className="flex-1" />
        <button
          type="button"
          className={BTN}
          onClick={() => {
            session.startRetake(pageId);
            onRetake();
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          Retake
        </button>
        <p className="basis-full text-xs leading-relaxed text-[#5E5E66]">
          Corners resize · edges push one side · the round knob rotates · drag inside to move · hold Shift for a square. In a book
          spread, the gold dot moves the fold.
        </p>
      </div>
    </div>
  );
}
