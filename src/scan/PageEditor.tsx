
import { useState } from "react";
import type { DraftSession, SessionView } from "./lib/session";
import CleanEditor from "./CleanEditor";
import CropEditor from "./CropEditor";

// The page editor: "Page N of M" and the Crop / Clean up tabs, then the editor
// of the selected page. The editors are keyed by page, so choosing another page
// starts them clean (their canvases, caches and half-made strokes belong to one page).

type Tab = "crop" | "clean";

export default function PageEditor({
  session,
  view,
  active,
  onBackToCamera,
}: {
  session: DraftSession;
  view: SessionView;
  /** The scanner is the tool on screen. */
  active: boolean;
  /** The user chose Retake: show the camera. */
  onBackToCamera: () => void;
}) {
  const [tab, setTab] = useState<Tab>("crop");
  const pages = view.doc.pages;
  const pageId = view.selectedPageId;
  const index = pageId ? pages.findIndex((p) => p.id === pageId) : -1;

  if (!pageId || index < 0) {
    return (
      <div className="grid min-h-[320px] flex-1 place-items-center bg-[#1B1A17] p-6 text-center text-sm text-[#E9E5DA]">
        <p>Choose a page from the list to fix it.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-[#E4E4E0] bg-white px-3.5 py-2">
        <b className=" text-[15px] text-[#1A1A1E]" aria-live="polite">
          Page {index + 1} of {pages.length}
        </b>
        <div className="inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-[#F6F6F4] p-[3px]" role="group" aria-label="Editor">
          {(
            [
              ["crop", "Crop"],
              ["clean", "Clean up"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={(e) => {
                e.currentTarget.blur(); // keep Up / Down for walking the pages
                setTab(id);
              }}
              className={`whitespace-nowrap rounded-[7px] px-3 py-1 text-sm font-medium ${
                tab === id ? "bg-white text-[#1A1A1E] shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-[#5E5E66]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {view.busyPages.has(pageId) ? (
          <span className="flex items-center gap-1.5 text-xs text-[#5E5E66]">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#BDBDB6] border-t-[#2F5BEA] motion-reduce:animate-none" />
            Updating this page…
          </span>
        ) : null}
      </div>

      {tab === "crop" ? (
        <CropEditor key={pageId} session={session} view={view} pageId={pageId} onRetake={onBackToCamera} />
      ) : (
        <CleanEditor key={pageId} active={active} session={session} view={view} pageId={pageId} />
      )}
    </div>
  );
}
