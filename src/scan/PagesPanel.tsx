
import { useState } from "react";
import type { SessionView } from "./lib/session";

// The always-visible list of pages: numbered thumbnails, a spinner while a page
// renders, hover delete, click to fix the page, and drag to reorder.

type Drop = { id: string; after: boolean };

/** True when the panel is laid out as a column (wide screens); otherwise it is a row under the main area. */
function isColumn(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches;
}

export default function PagesPanel({
  view,
  showSelected,
  onSelect,
  onDelete,
  onMove,
}: {
  view: SessionView;
  /** Highlight the selected page (only while the page editor is showing). */
  showSelected: boolean;
  onSelect: (pageId: string) => void;
  onDelete: (pageId: string) => void;
  /** `toIndex` is the page's final index in the resulting list. */
  onMove: (pageId: string, toIndex: number) => void;
}) {
  const pages = view.doc.pages;
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  function endDrag() {
    setDragId(null);
    setDrop(null);
  }

  function isAfter(e: React.DragEvent<HTMLElement>): boolean {
    const r = e.currentTarget.getBoundingClientRect();
    return isColumn() ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
  }

  function onDropOn(e: React.DragEvent<HTMLElement>, targetId: string) {
    e.preventDefault();
    const moving = dragId;
    const after = isAfter(e);
    endDrag();
    if (!moving || moving === targetId) return;
    const rest = pages.filter((p) => p.id !== moving);
    const at = rest.findIndex((p) => p.id === targetId);
    if (at < 0) return;
    const toIndex = at + (after ? 1 : 0);
    const from = pages.findIndex((p) => p.id === moving);
    if (toIndex !== from) onMove(moving, toIndex);
  }

  return (
    <aside className="flex min-h-0 min-w-0 flex-col rounded-2xl border border-[#E4E4E0] bg-[#F6F6F4] max-lg:min-h-[190px]">
      <div className="flex items-center gap-2 px-3.5 pb-2.5 pt-3.5">
        <b className="text-sm text-[#1A1A1E]">Pages</b>
        <span className="rounded-full border border-[#E4E4E0] bg-white px-2 py-px text-xs text-[#5E5E66]">{pages.length}</span>
      </div>

      {pages.length === 0 ? (
        <p className="px-4 pb-4 pt-1 text-[13px] leading-relaxed text-[#5E5E66]">
          No pages yet.
          <br />
          Put {view.step === "front" || view.step === "back" ? `the ${view.step} cover` : "a page"} under the camera and press <Kbd>Space</Kbd>.
        </p>
      ) : (
        <ol className="m-0 flex min-h-0 flex-1 list-none gap-2.5 p-0 px-3 pb-3 pt-1 max-lg:flex-row max-lg:overflow-x-auto lg:flex-col lg:overflow-y-auto">
          {pages.map((p, i) => {
            const shot = view.doc.shots[p.shotId];
            const busy = view.busyPages.has(p.id);
            const thumb = view.thumbs[p.id];
            const selected = showSelected && view.selectedPageId === p.id;
            const marker =
              drop?.id === p.id
                ? drop.after
                  ? "lg:shadow-[0_3px_0_#2F5BEA] max-lg:shadow-[3px_0_0_#2F5BEA]"
                  : "lg:shadow-[0_-3px_0_#2F5BEA] max-lg:shadow-[-3px_0_0_#2F5BEA]"
                : "";
            return (
              <li
                key={p.id}
                draggable
                aria-label={`Page ${i + 1}`}
                onDragStart={(e) => {
                  setDragId(p.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", p.id);
                }}
                onDragEnd={endDrag}
                onDragOver={(e) => {
                  if (!dragId || dragId === p.id) return;
                  e.preventDefault();
                  const after = isAfter(e);
                  setDrop((d) => (d && d.id === p.id && d.after === after ? d : { id: p.id, after }));
                }}
                onDragLeave={() => setDrop((d) => (d?.id === p.id ? null : d))}
                onDrop={(e) => onDropOn(e, p.id)}
                className={`group/page relative shrink-0 rounded-[12px] border-2 p-1.5 max-lg:w-[132px] ${
                  selected ? "border-[#2F5BEA] bg-white" : "border-transparent hover:bg-white"
                } ${dragId === p.id ? "opacity-40" : ""} ${marker}`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(p.id)}
                  className="block w-full cursor-pointer rounded-[8px] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2F5BEA]"
                  aria-label={`Open page ${i + 1} to fix it`}
                >
                  <span className="grid h-[150px] place-items-center max-lg:h-[100px]">
                    {busy ? (
                      <span className="h-[26px] w-[26px] animate-spin rounded-full border-[3px] border-[#BDBDB6] border-t-[#2F5BEA] motion-reduce:animate-none" />
                    ) : thumb ? (
                      <img
                        src={thumb}
                        alt=""
                        draggable={false}
                        className="max-h-[150px] max-w-full bg-white shadow-[0_1px_5px_rgba(0,0,0,.18)] max-lg:max-h-[100px]"
                      />
                    ) : (
                      <span className="px-2 text-center text-[11px] leading-snug text-[#5E5E66]">No picture</span>
                    )}
                  </span>
                </button>
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-[#5E5E66] [&>*]:whitespace-nowrap">
                  <span className="font-semibold text-[#1A1A1E]">{i + 1}</span>
                  {shot?.cover ? <Tag>{shot.cover === "front" ? "Front cover" : "Back cover"}</Tag> : null}
                  {p.side !== "S" ? <Tag>{p.side === "L" ? "Left" : "Right"}</Tag> : null}
                  {shot && !shot.detected ? <Tag title="Edges were not found automatically">Check crop</Tag> : null}
                  <button
                    type="button"
                    onClick={() => onDelete(p.id)}
                    title="Delete page"
                    aria-label={`Delete page ${i + 1}`}
                    className="ml-auto rounded-[6px] px-1.5 py-0.5 text-[#5E5E66] opacity-0 hover:bg-[#F3E3DF] hover:text-[#A8402C] focus-visible:opacity-100 group-hover/page:opacity-100 max-lg:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {pages.length > 0 ? (
        <p className="border-t border-[#E4E4E0] px-3.5 py-2.5 text-xs text-[#5E5E66] max-lg:hidden">
          Click a page to fix it. Drag to reorder.
        </p>
      ) : null}
    </aside>
  );
}

function Tag({ children, title }: { children: string; title?: string }) {
  return (
    <span title={title} className="rounded-full bg-[#F4E9D2] px-[7px] py-px text-[11px] text-[#8A5A0E]">
      {children}
    </span>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded-[5px] border border-b-2 border-[#BDBDB6] bg-[#F6F6F4] px-1.5 py-px font-mono text-[11px] text-[#5E5E66]">
      {children}
    </kbd>
  );
}
