
import { useEffect, useState } from "react";
import type { SessionToast } from "./lib/session";

// The scanner's one-line message at the bottom of the screen. The session
// publishes the latest toast; this shows it for a few seconds (longer when it
// carries an Undo) and offers its action. Announced politely to screen readers.

const SHOW_MS = 3200;
const SHOW_UNDO_MS = 6000;

export default function ScannerToast({
  toast,
  onFixCrop,
  onUndo,
}: {
  toast: SessionToast | null;
  onFixCrop: (pageId: string) => void;
  onUndo: () => void;
}) {
  // The id of the toast the user (or the clock) has already put away.
  const [hiddenId, setHiddenId] = useState<number | null>(null);
  const id = toast?.id ?? null;
  const ms = toast?.action === "undo-delete" ? SHOW_UNDO_MS : SHOW_MS;

  useEffect(() => {
    if (id === null) return;
    const t = setTimeout(() => setHiddenId(id), ms);
    return () => clearTimeout(t);
  }, [id, ms]);

  const visible = toast !== null && toast.id !== hiddenId;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-[22px] z-40 flex justify-center"
    >
      {visible && toast ? (
        <div className="pointer-events-auto flex max-w-full items-center gap-3 rounded-[12px] bg-[#1A1A1E] py-2.5 pl-4 pr-3 text-sm text-white shadow-lg animate-pop-in">
          <span className="min-w-0 [overflow-wrap:anywhere]">{toast.text}</span>
          {toast.action === "fix-crop" && toast.pageId ? (
            <ToastButton
              onClick={() => {
                setHiddenId(toast.id);
                onFixCrop(toast.pageId as string);
              }}
            >
              Fix crop
            </ToastButton>
          ) : null}
          {toast.action === "undo-delete" ? (
            <ToastButton
              onClick={() => {
                setHiddenId(toast.id);
                onUndo();
              }}
            >
              Undo
            </ToastButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ToastButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 rounded-[8px] border border-white/30 bg-transparent px-2.5 py-1 text-[13px] font-medium text-white hover:bg-white/10"
    >
      {children}
    </button>
  );
}
