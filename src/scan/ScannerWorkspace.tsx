
import { useEffect, useRef, useState, type RefObject } from "react";
import { isTypingTarget, ownsArrowKeys } from "./lib/editorShared";
import type { DraftSession } from "./lib/session";
import { useSession } from "./lib/useSession";
import { insertIndexFor } from "./lib/sessionShared";
import { isShutterKey } from "./lib/scannerShared";
import CameraView, { type CameraControl } from "./CameraView";
import ExportDialog from "./ExportDialog";
import PageEditor from "./PageEditor";
import PagesPanel from "./PagesPanel";
import ScannerToast from "./ScannerToast";

// The workspace of one open draft: header (back, name, save status, export), a
// Camera / Edit page switch, the main area and the always-visible pages list.
// Keys live here, in one window handler: Space (or the scanner's foot pedal) takes the photo, Esc goes back to
// the camera, Up / Down walk the pages while editing.

type ViewMode = "camera" | "edit";

export default function ScannerWorkspace({
  session,
  active,
  leaveRef,
  onBack,
}: {
  session: DraftSession;
  /** The scanner is the tool on screen. When it is not, the camera is off and no key is taken. */
  active: boolean;
  /** Filled in here: finish the draft and leave it. The app calls it before it closes. */
  leaveRef: RefObject<(() => Promise<void>) | null>;
  onBack: () => void;
}) {
  const view = useSession(session);

  const [mode, setMode] = useState<ViewMode>("camera");
  const [leaving, setLeaving] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [pedal, setPedal] = useState(false); // the scanner's foot pedal can be used
  const cameraRef = useRef<CameraControl | null>(null);
  // Photos still being taken (also after the camera view was left): the draft closes only once they are handed over.
  const shotChainRef = useRef<Promise<void>>(Promise.resolve());

  const pages = view.doc.pages;
  // With no pages there is nothing to edit.
  const shown: ViewMode = pages.length === 0 ? "camera" : mode;

  // Latest values for the window key handler.
  const live = useRef({ active, shown, view, session, leaving, exportOpen });
  useEffect(() => {
    live.current = { active, shown, view, session, leaving, exportOpen };
  });

  // ---------------------------------------------------------------------- keys

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const { shown: where, view: v, session: s, leaving: gone, exportOpen: dialogOpen } = live.current;
      if (gone || !live.current.active) return;
      const t = e.target as HTMLElement | null;
      if (dialogOpen) {
        // The export dialog owns the keyboard (Space, Esc, arrows, undo). A key aimed anywhere else (the focus
        // slipped to the page) is swallowed so the editors behind the dialog cannot act on it.
        if (!t?.closest?.("[data-scanner-export-dialog]")) e.stopPropagation();
        return;
      }
      const typing = isTypingTarget(t);
      // what isShutterKey is told: only a field the user types into counts as typing
      const targetTag = typing ? (t?.tagName ?? null) : null;
      const targetEditable = typing && (t?.isContentEditable ?? false);
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (where === "camera" && e.code === "Space" && !typing) {
        if (!cameraRef.current?.isLive()) return; // no picture: leave Space alone
        e.preventDefault(); // never scroll the page or press a focused button
        if (isShutterKey({ code: e.code, repeat: e.repeat, targetTag, targetEditable })) cameraRef.current.capture();
        return; // a held key (repeat) is swallowed: one press, one photo
      }
      if (e.key === "Escape") {
        if (typing) {
          t?.blur();
          return;
        }
        if (where === "edit") {
          e.preventDefault();
          setMode("camera");
        }
        return;
      }
      // a slider or a select uses the arrows itself: they must not also walk the pages
      if (where === "edit" && !ownsArrowKeys(t) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const list = v.doc.pages;
        const i = list.findIndex((p) => p.id === v.selectedPageId);
        const next = list[Math.min(list.length - 1, Math.max(0, (i < 0 ? 0 : i) + (e.key === "ArrowDown" ? 1 : -1)))];
        e.preventDefault();
        if (next && next.id !== v.selectedPageId) s.selectPage(next.id);
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      // Space on a focused button would otherwise click it when released.
      const { shown: where, exportOpen: dialogOpen } = live.current;
      if (dialogOpen || !live.current.active) return;
      if (where === "camera" && e.code === "Space" && !isTypingTarget(e.target as HTMLElement | null) && cameraRef.current?.isLive()) {
        e.preventDefault();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  // The foot pedal takes a photo wherever the cursor is, but only while the camera is what the user sees.
  useEffect(
    () =>
      window.neo.scan.onPedal((what) => {
        if (what !== "press") return setPedal(what === "ready");
        const { active: on, shown: where, leaving: gone, exportOpen: dialogOpen } = live.current;
        if (on && where === "camera" && !gone && !dialogOpen && cameraRef.current?.isLive()) cameraRef.current.capture();
      }),
    [],
  );

  // ------------------------------------------------------------------ actions

  // One promise however often it is asked for: a second call must wait for the same photos to be saved,
  // or the app could close while the first call is still saving them.
  const leavingRef = useRef<Promise<void> | null>(null);
  function leave(): Promise<void> {
    leavingRef.current ??= (async () => {
      setLeaving(true);
      try {
        await shotChainRef.current;
        await session.close();
      } finally {
        onBack();
      }
    })();
    return leavingRef.current;
  }
  useEffect(() => {
    leaveRef.current = leave;
    return () => {
      leaveRef.current = null;
    };
  });

  function openPage(id: string) {
    session.selectPage(id);
    setMode("edit");
  }

  function showEdit() {
    if (pages.length === 0) return;
    if (!pages.some((p) => p.id === view.selectedPageId)) session.selectPage(pages[0].id);
    setMode("edit");
  }

  const pageInfo =
    shown === "edit"
      ? "" // the page editor says "Page N of M" itself
      : view.step === "front" || view.step === "back"
        ? `Next photo becomes the ${view.step} cover`
        : pages.length
          ? `Next photo becomes page ${insertIndexFor(view.doc, null) + 1}`
          : "";

  return (
    <div className="flex flex-col gap-3">
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <button
          type="button"
          onClick={() => void leave()}
          disabled={leaving}
          className="inline-flex items-center gap-1.5 rounded-[10px] border border-transparent px-2.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-black/5 disabled:opacity-60"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {leaving ? "Saving…" : "Drafts"}
        </button>
        <input
          value={view.meta.name}
          onChange={(e) => session.rename(e.target.value)}
          onBlur={(e) => {
            if (!e.target.value.trim()) session.rename("Untitled scan");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          maxLength={120}
          spellCheck={false}
          aria-label="Draft name"
          title="Rename this scan"
          className="min-w-[140px] flex-1 rounded-[8px] border border-transparent bg-transparent px-2 py-1.5 text-[17px] font-semibold text-[#1A1A1E] hover:border-[#BDBDB6] focus:border-[#2F5BEA] focus:bg-white focus:outline-none sm:max-w-[420px]"
        />
        <span role="status" aria-live="polite" className={`min-w-0 text-xs ${view.saveFailed ? "font-medium text-[#A8402C]" : "text-[#5E5E66]"}`}>
          {view.saveFailed ? "Not saved yet, trying again" : "Saved on this computer"}
        </span>
        <button
          type="button"
          disabled={pages.length === 0}
          onClick={() => setExportOpen(true)}
          className="ml-auto inline-flex items-center gap-[7px] rounded-[10px] border border-[#2F5BEA] bg-[#2F5BEA] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#2448BD] disabled:opacity-45"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" />
          </svg>
          Export
        </button>
      </header>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:h-[calc(100dvh-122px)] lg:min-h-[440px] lg:grid-cols-[minmax(0,1fr)_250px]">
        <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[#E4E4E0] bg-white">
          <div className="flex flex-wrap items-center gap-2.5 border-b border-[#E4E4E0] bg-[#F6F6F4] px-3.5 py-2.5">
            <div className="inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-[#F6F6F4] p-[3px]" role="group" aria-label="View">
              <button
                type="button"
                aria-pressed={shown === "camera"}
                onClick={() => setMode("camera")}
                className={segClass(shown === "camera")}
              >
                Camera
              </button>
              <button
                type="button"
                aria-pressed={shown === "edit"}
                disabled={pages.length === 0}
                onClick={showEdit}
                className={`${segClass(shown === "edit")} disabled:opacity-40`}
              >
                Edit page
              </button>
            </div>
            <span className="flex-1" />
            <span className="text-xs text-[#5E5E66]">{pageInfo}</span>
          </div>

          {shown === "camera" ? (
            active && <CameraView
              session={session}
              view={view}
              controlRef={cameraRef}
              pedal={pedal}
              chainRef={shotChainRef}
              onRetaken={() => {
                if (live.current.shown === "camera") setMode("edit");
              }}
            />
          ) : (
            <PageEditor session={session} view={view} active={active} onBackToCamera={() => setMode("camera")} />
          )}
        </section>

        <PagesPanel
          view={view}
          showSelected={shown === "edit"}
          onSelect={openPage}
          onDelete={(id) => session.deletePage(id)}
          onMove={(id, to) => session.movePage(id, to)}
        />
      </div>

      {exportOpen ? <ExportDialog session={session} onClose={() => setExportOpen(false)} /> : null}

      <ScannerToast toast={view.lastToast} onFixCrop={openPage} onUndo={() => session.undoDelete()} />
    </div>
  );
}

function segClass(on: boolean): string {
  return `inline-flex items-center gap-1.5 whitespace-nowrap rounded-[7px] px-3 py-1.5 text-sm font-medium ${
    on ? "bg-white text-[#1A1A1E] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#5E5E66]"
  }`;
}
