
import { useCallback, useEffect, useRef, useState } from "react";
import {
  brushKeyDir,
  brushRadiusRel,
  BRUSH_DEFAULT,
  BRUSH_MAX,
  BRUSH_MIN,
  centerPlace,
  clampBrush,
  clampRel,
  cleanScale,
  isTypingTarget,
  isBaseStale,
  isUndoKey,
  marginFromSlider,
  nearPage,
  pageRelPoint,
  sliderFromMargin,
  stepBrush,
  EDGE_SLIDER_MAX,
  type Place,
} from "./lib/editorShared";
import { composePage, drawStrokes, paintEdgeBand, samplePaper } from "./lib/imaging";
import type { DraftSession, SessionView } from "./lib/session";
import { baseKey, warpKey } from "./lib/sessionShared";
import {
  addStrokePoint,
  BRIGHT_MAX,
  BRIGHT_MIN,
  effectiveMargin,
  marginBandPx,
  type Page,
  type ScanFilter,
  type Stroke,
} from "./lib/scannerShared";

// The Clean up tab: the page as it will be exported, with a round eraser, the
// clean-edges band, brightness, filters and rotation.
//
// SCREEN == EXPORT. The picture comes from composePage() (imaging.ts), the one
// function that also builds thumbnails and exported pages: base image, then
// strokes, then the edge band. For speed the strokes are composed once into a
// screen-size cache (composePage at margin 0), and the band is then painted on
// top with the same paintEdgeBand() that composePage ends with, so the pixels
// are those of composePage(base, page, margin, scale). The edge slider therefore
// only repaints two white rectangles, never the page. The stroke being drawn is
// painted live with drawStrokes(), also from imaging.ts.

const BTN =
  "inline-flex items-center gap-[7px] whitespace-nowrap rounded-[10px] border border-[#BDBDB6] bg-white px-3 py-1.5 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4] disabled:opacity-45";
const SEG = "inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-[#F6F6F4] p-[3px]";
function segBtn(on: boolean): string {
  return `inline-flex items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 py-1 text-sm font-medium ${
    on ? "bg-white text-[#1A1A1E] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#5E5E66]"
  }`;
}
const LABEL = "flex items-center gap-2 text-xs text-[#5E5E66]";
const RANGE = "w-[110px] accent-[#2F5BEA]";
const FILTERS: { id: ScanFilter; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "enhanced", label: "Enhanced" },
  { id: "grey", label: "Grey" },
  { id: "bw", label: "B&W" },
];
const BRIGHT_DEBOUNCE_MS = 90;

type Loaded = { key: string; base: HTMLCanvasElement; paper: string };
type Cache = { canvas: HTMLCanvasElement; base: HTMLCanvasElement; W: number; H: number; paper: string; n: number; last: Stroke | undefined };
type Drawing = { pageId: string; stroke: Stroke; committedCount: number; pointerId: number };

function pageKey(view: SessionView, page: Page): string | null {
  const shot = view.doc.shots[page.shotId];
  return shot ? baseKey(warpKey(shot, page.side), page, view.cvReady === true) : null;
}

export default function CleanEditor({ session, view, pageId, active }: { session: DraftSession; view: SessionView; pageId: string; active: boolean }) {
  const page = view.doc.pages.find((p) => p.id === pageId) ?? null;
  const key = page ? pageKey(view, page) : null;

  const stageRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);

  const loadedRef = useRef<Loaded | null>(null);
  const cacheRef = useRef<Cache | null>(null);
  const placeRef = useRef<Place | null>(null);
  const sizeRef = useRef({ cw: 0, ch: 0, dpr: 1, CW: 0, CH: 0 });
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  const drawingRef = useRef<Drawing | null>(null);
  const rafRef = useRef(0);
  const dirtyMainRef = useRef(true);
  const drawRef = useRef<() => void>(() => undefined);

  const [brush, setBrush] = useState(BRUSH_DEFAULT);
  const [eraser, setEraser] = useState<"white" | "paper">("white");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [brightDraft, setBrightDraft] = useState<number | null>(null);
  // the sampled paper colour until the session has stored one for this page
  const [paperFallback, setPaperFallback] = useState<string | null>(null);

  const brushRef = useRef(brush);
  const eraserRef = useRef(eraser);
  const brightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingBright = useRef<number | null>(null);
  useEffect(() => {
    brushRef.current = brush;
    eraserRef.current = eraser;
  });

  const scheduleDraw = useCallback((main = true) => {
    if (main) dirtyMainRef.current = true;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      drawRef.current();
    });
  }, []);

  // ------------------------------------------------------------ the page image

  // (Re)load the base image whenever the page's picture changes: crop, filter, brightness, rotation.
  useEffect(() => {
    if (!key) return;
    let alive = true;
    session
      .getPageBase(pageId)
      .then((base) => {
        if (!alive) return;
        const fresh = session.getView().doc.pages.find((p) => p.id === pageId);
        const paper = fresh?.paper ?? samplePaper(base);
        loadedRef.current = { key, base, paper };
        setPaperFallback(paper);
        setStatus("ready");
        setError(null);
        scheduleDraw();
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setStatus("error");
        setError(e instanceof Error ? e.message : "This page could not be opened.");
      });
    return () => {
      alive = false;
    };
  }, [session, pageId, key, scheduleDraw]);

  // Redraw after every render: the margin, strokes or paper colour may have changed (coalesced into one frame).
  useEffect(() => {
    scheduleDraw();
  });

  // ------------------------------------------------------------------ sizing

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const apply = () => {
      const dpr = window.devicePixelRatio || 1;
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      const CW = Math.max(1, Math.round(cw * dpr));
      const CH = Math.max(1, Math.round(ch * dpr));
      sizeRef.current = { cw, ch, dpr, CW, CH };
      for (const c of [mainRef.current, overlayRef.current]) {
        if (!c) continue;
        c.width = CW;
        c.height = CH;
      }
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

  function draw() {
    const { cw, ch, dpr, CW, CH } = sizeRef.current;
    const main = mainRef.current;
    const ov = overlayRef.current;
    if (!cw || !ch || !main || !ov) return;
    const loaded = loadedRef.current;
    const fresh = session.getView();
    const pg = fresh.doc.pages.find((p) => p.id === pageId);
    const margin = pg ? effectiveMargin(pg, fresh.doc) : 0;

    if (loaded && pg) {
      const scale = cleanScale(loaded.base.width, loaded.base.height, cw, ch, dpr);
      const W = Math.max(1, Math.round(loaded.base.width * scale));
      const H = Math.max(1, Math.round(loaded.base.height * scale));
      const place = centerPlace(W, H, CW, CH);
      placeRef.current = place;
      const paper = pg.paper ?? loaded.paper;
      const drawing = drawingRef.current;
      const n = drawing ? drawing.committedCount : pg.strokes.length;
      const last = pg.strokes[n - 1];

      if (dirtyMainRef.current) {
        dirtyMainRef.current = false;
        const c = cacheRef.current;
        const stale = loaded.key !== pageKey(fresh, pg); // the new base is still on its way: keep what is shown
        const valid = c && c.base === loaded.base && c.W === W && c.H === H && c.paper === paper && c.n === n && c.last === last;
        if (!valid && !(stale && c)) {
          cacheRef.current = {
            canvas: composePage(loaded.base, { ...pg, paper, strokes: pg.strokes.slice(0, n) }, 0, scale),
            base: loaded.base,
            W,
            H,
            paper,
            n,
            last,
          };
        }
        const cache = cacheRef.current;
        const ctx = main.getContext("2d");
        if (ctx && cache) {
          const pl = centerPlace(cache.canvas.width, cache.canvas.height, CW, CH);
          placeRef.current = pl;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, CW, CH);
          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,.5)";
          ctx.shadowBlur = 24 * dpr;
          ctx.fillStyle = "#fff";
          ctx.fillRect(pl.x, pl.y, pl.w, pl.h);
          ctx.restore();
          ctx.drawImage(cache.canvas, pl.x, pl.y);
          ctx.save();
          ctx.translate(pl.x, pl.y);
          ctx.beginPath();
          ctx.rect(0, 0, pl.w, pl.h);
          ctx.clip();
          if (drawing) drawStrokes(ctx, pl.w, pl.h, { strokes: [drawing.stroke], paper });
          paintEdgeBand(ctx, pl.w, pl.h, margin); // the same last step as composePage
          ctx.restore();
        }
      }
    }

    // screen-only layer: where the band ends, and the brush
    const octx = ov.getContext("2d");
    if (!octx) return;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, CW, CH);
    const place = placeRef.current;
    // a picture that is not the page's current one (just rotated, base loading) cannot be drawn on
    const waiting = !!(loaded && pg && isBaseStale(loaded.key, pageKey(fresh, pg)));
    ov.style.cursor = waiting ? "wait" : "none";
    if (place && margin > 0) {
      const bd = marginBandPx(place.w, place.h, margin);
      octx.setLineDash([8 * dpr, 6 * dpr]);
      octx.lineWidth = 1.5 * dpr;
      octx.strokeStyle = "#2F5BEA";
      octx.strokeRect(place.x + bd, place.y + bd, place.w - 2 * bd, place.h - 2 * bd);
      octx.setLineDash([]);
    }
    const cur = cursorRef.current;
    if (cur && place && !waiting) {
      const r = (brushRef.current / 2) * dpr;
      octx.lineWidth = 1.5 * dpr;
      octx.beginPath();
      octx.arc(cur.x * dpr, cur.y * dpr, r, 0, Math.PI * 2);
      octx.strokeStyle = "#2F5BEA";
      octx.stroke();
      octx.beginPath();
      octx.arc(cur.x * dpr, cur.y * dpr, r + 1.5 * dpr, 0, Math.PI * 2);
      octx.strokeStyle = "rgba(255,255,255,.8)";
      octx.stroke();
    }
  }

  useEffect(() => {
    drawRef.current = draw;
  });

  // --------------------------------------------------------------- pointers

  function pagePoint(canvas: HTMLCanvasElement, clientX: number, clientY: number): [number, number] | null {
    const place = placeRef.current;
    if (!place) return null;
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, r.width);
    const sy = canvas.height / Math.max(1, r.height);
    return clampRel(pageRelPoint(place, (clientX - r.left) * sx, (clientY - r.top) * sy));
  }

  /** Whether a press here may start a stroke: on (or a brush radius from) the page, and the picture is current. */
  function mayStartStroke(canvas: HTMLCanvasElement, clientX: number, clientY: number, pg: Page): boolean {
    const place = placeRef.current;
    const loaded = loadedRef.current;
    if (!place || !loaded) return false;
    if (isBaseStale(loaded.key, pageKey(session.getView(), pg))) return false; // e.g. just rotated: the new base is loading
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, r.width);
    const sy = canvas.height / Math.max(1, r.height);
    const radiusDev = (brushRef.current / 2) * sizeRef.current.dpr;
    return nearPage(place, (clientX - r.left) * sx, (clientY - r.top) * sy, radiusDev);
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const place = placeRef.current;
    if (!place || !loadedRef.current || drawingRef.current) return;
    const pg = session.getView().doc.pages.find((p) => p.id === pageId);
    if (!pg || !mayStartStroke(e.currentTarget, e.clientX, e.clientY, pg)) return;
    const pt = pagePoint(e.currentTarget, e.clientX, e.clientY);
    if (!pt) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    const displayW = place.w / sizeRef.current.dpr; // the page's width on screen, in CSS pixels
    const stroke: Stroke = {
      pts: [pt],
      r: brushRadiusRel(brushRef.current, displayW),
      color: eraserRef.current === "paper" ? "paper" : "#ffffff",
    };
    drawingRef.current = { pageId, stroke: { ...stroke, pts: [pt] }, committedCount: pg.strokes.length, pointerId: e.pointerId };
    session.addStroke(pageId, stroke);
    setCursorFrom(e);
    scheduleDraw();
  }

  function setCursorFrom(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    cursorRef.current = { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drawing = drawingRef.current;
    if (drawing) {
      if (e.pointerId !== drawing.pointerId) return; // a second finger or another device
      const evs = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of evs.length ? evs : [e.nativeEvent]) {
        const pt = pagePoint(e.currentTarget, ev.clientX, ev.clientY);
        if (pt && addStrokePoint(drawing.stroke, pt)) session.extendStroke(drawing.pageId, pt);
      }
      setCursorFrom(e);
      scheduleDraw();
      return;
    }
    if (e.pointerType === "touch") return;
    setCursorFrom(e);
    scheduleDraw(false);
  }

  function finishStroke(pointerId: number) {
    const drawing = drawingRef.current;
    if (!drawing || drawing.pointerId !== pointerId) return;
    endActiveStroke();
  }

  /** End the stroke in progress, whichever pointer made it. */
  function endActiveStroke() {
    const drawing = drawingRef.current;
    if (!drawing) return;
    drawingRef.current = null;
    session.endStroke(drawing.pageId);
    scheduleDraw();
  }

  /** The one rule for every control that changes the page: finish the stroke first, then act. */
  function act(fn: () => void) {
    endActiveStroke();
    fn();
  }

  // ----------------------------------------------------------------- keys

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isTypingTarget(e.target as HTMLElement | null)) return;
      const dir = brushKeyDir(e);
      if (dir) {
        e.preventDefault();
        setBrush((b) => stepBrush(b, dir));
        return;
      }
      if (isUndoKey(e)) {
        e.preventDefault();
        const drawing = drawingRef.current; // finish a stroke in progress first, then undo
        drawingRef.current = null;
        if (drawing) session.endStroke(drawing.pageId);
        session.undoStroke(pageId);
      }
    }
    if (!active) return; // another tool is on screen
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [session, pageId, active]);

  // Leaving the page (or the tab) mid-edit: end the stroke and hand over a brightness not yet applied.
  useEffect(() => {
    return () => {
      const drawing = drawingRef.current;
      drawingRef.current = null;
      if (drawing) session.endStroke(drawing.pageId);
      if (brightTimer.current) clearTimeout(brightTimer.current);
      if (pendingBright.current !== null) session.setPageBright(pageId, pendingBright.current);
      pendingBright.current = null;
      loadedRef.current = null;
      cacheRef.current = null;
    };
  }, [session, pageId]);

  // --------------------------------------------------------------- controls

  function commitBright() {
    if (brightTimer.current) clearTimeout(brightTimer.current);
    brightTimer.current = null;
    const v = pendingBright.current;
    if (v === null) return;
    pendingBright.current = null;
    session.setPageBright(pageId, v);
    setBrightDraft(null);
  }

  function onBright(v: number) {
    setBrightDraft(v);
    pendingBright.current = v;
    if (brightTimer.current) clearTimeout(brightTimer.current);
    brightTimer.current = setTimeout(commitBright, BRIGHT_DEBOUNCE_MS);
  }

  if (!page) {
    return (
      <div className="grid min-h-[240px] flex-1 place-items-center bg-[#1B1A17] p-6 text-center text-sm text-[#E9E5DA]">
        This page no longer exists.
      </div>
    );
  }

  const margin = effectiveMargin(page, view.doc);
  const edgeScope: "all" | "page" = page.margin != null ? "page" : "all";
  const bright = brightDraft ?? page.bright;
  const blurOnRelease = (e: React.PointerEvent<HTMLInputElement>) => e.currentTarget.blur(); // a slider keeps focus after a drag; Space and arrows go back to the app

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={stageRef}
        className="relative min-h-[300px] flex-1 select-none overflow-hidden bg-[#1B1A17] max-lg:h-[min(68vh,560px)] max-lg:flex-none"
      >
        <canvas ref={mainRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
        <canvas
          ref={overlayRef}
          role="img"
          aria-label="The page. Drag to erase."
          className="absolute inset-0 h-full w-full cursor-none touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => finishStroke(e.pointerId)}
          onPointerCancel={(e) => finishStroke(e.pointerId)}
          onLostPointerCapture={(e) => finishStroke(e.pointerId)}
          onPointerLeave={() => {
            if (drawingRef.current) return;
            cursorRef.current = null;
            scheduleDraw(false);
          }}
        />
        
        {status === "loading" ? (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="h-[26px] w-[26px] animate-spin rounded-full border-[3px] border-white/25 border-t-white motion-reduce:animate-none" />
          </div>
        ) : null}
        {status === "error" ? (
          <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[#E9E5DA]">
            {error}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-y-2.5 border-t border-[#E4E4E0] bg-white px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className={LABEL} title="Make the brush bigger or smaller with ] and [">
            Eraser
            <input
              type="range"
              min={BRUSH_MIN}
              max={BRUSH_MAX}
              value={brush}
              onChange={(e) => setBrush(clampBrush(Number(e.target.value)))}
              onPointerUp={blurOnRelease}
              className={RANGE}
              aria-label="Eraser size"
            />
            <span className="w-[26px] tabular-nums">{brush}</span>
          </label>
          <div className={SEG} role="group" aria-label="Eraser colour">
            <button type="button" aria-pressed={eraser === "white"} onClick={() => setEraser("white")} className={segBtn(eraser === "white")}>
              <span className="inline-block h-[18px] w-[18px] rounded-[5px] border border-[#BDBDB6] bg-white" />
              White
            </button>
            <button type="button" aria-pressed={eraser === "paper"} onClick={() => setEraser("paper")} className={segBtn(eraser === "paper")}>
              <span
                data-testid="paper-swatch"
                className="inline-block h-[18px] w-[18px] rounded-[5px] border border-[#BDBDB6]"
                style={{ background: page.paper ?? paperFallback ?? "#ffffff" }}
              />
              Paper
            </button>
          </div>
          <span className="flex-1" />
          <button type="button" className={BTN} disabled={page.strokes.length === 0} onClick={() => act(() => session.undoStroke(pageId))} title="Undo (⌘Z)">
            Undo
          </button>
          <button
            type="button"
            className={`${BTN} border-transparent bg-transparent`}
            disabled={page.strokes.length === 0}
            onClick={() => act(() => session.clearStrokes(pageId))}
          >
            Clear erasing
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className={LABEL} title="Paints a white band in from every edge, wiping crop leftovers">
            Clean edges
            <input
              type="range"
              min={0}
              max={EDGE_SLIDER_MAX}
              value={sliderFromMargin(margin)}
              onChange={(e) => session.setMargin(edgeScope === "page" ? pageId : null, marginFromSlider(Number(e.target.value)), edgeScope)}
              onPointerUp={blurOnRelease}
              className={RANGE}
              aria-label="Clean edges"
            />
            <span className="w-[34px] tabular-nums">{(margin * 100).toFixed(1)}%</span>
          </label>
          <div className={SEG} role="group" aria-label="Clean edges apply to">
            <button type="button" aria-pressed={edgeScope === "all"} onClick={() => act(() => session.setEdgeScope(pageId, "all"))} className={segBtn(edgeScope === "all")}>
              All pages
            </button>
            <button type="button" aria-pressed={edgeScope === "page"} onClick={() => act(() => session.setEdgeScope(pageId, "page"))} className={segBtn(edgeScope === "page")}>
              This page
            </button>
          </div>
          <span className="hidden h-[26px] w-px bg-[#E4E4E0] sm:block" />
          <label className={LABEL}>
            Brightness
            <input
              type="range"
              min={BRIGHT_MIN}
              max={BRIGHT_MAX}
              value={bright}
              onChange={(e) => onBright(Number(e.target.value))}
              onPointerUp={(e) => {
                commitBright();
                e.currentTarget.blur();
              }}
              className={RANGE}
              aria-label="Page brightness"
            />
            <span className="w-[34px] tabular-nums">
              {bright > 0 ? "+" : ""}
              {bright}
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className={SEG} role="group" aria-label="Filter">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={page.filter === f.id} onClick={() => act(() => session.setFilter(pageId, f.id))} className={segBtn(page.filter === f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <button type="button" className={BTN} title="Rotate left" aria-label="Rotate left" onClick={() => act(() => session.rotatePage(pageId, -1))}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 4v6h6" />
              <path d="M4.5 15a8 8 0 1 0 2-8.5L4 10" />
            </svg>
          </button>
          <button type="button" className={BTN} title="Rotate right" aria-label="Rotate right" onClick={() => act(() => session.rotatePage(pageId, 1))}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M20 4v6h-6" />
              <path d="M19.5 15a8 8 0 1 1-2-8.5L20 10" />
            </svg>
          </button>
          <span className="text-xs text-[#5E5E66]">
            <kbd className="rounded-[5px] border border-b-2 border-[#BDBDB6] bg-[#F6F6F4] px-1.5 py-px font-mono text-[11px]">[</kbd>{" "}
            <kbd className="rounded-[5px] border border-b-2 border-[#BDBDB6] bg-[#F6F6F4] px-1.5 py-px font-mono text-[11px]">]</kbd> brush size
          </span>
        </div>
      </div>
    </div>
  );
}
