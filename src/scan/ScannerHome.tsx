
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatBytes } from "./lib/exportShared";
import { timeAgo, type DraftMeta, type ScanMode } from "./lib/scannerShared";

// Home screen of the Scanner: start a new scan, pick up the last one, or open
// / delete an earlier draft. Presentational: ScanTool owns the data.

const ARM_MS = 3000;

function when(iso: string, now: number): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? timeAgo(t, now) : "a while ago";
}

function pagesText(n: number): string {
  return `${n} page${n === 1 ? "" : "s"}`;
}

export default function ScannerHome({
  drafts,
  bytes,
  damaged,
  lastId,
  onNew,
  onOpen,
  onDelete,
  onOpenFolder,
  busy = false,
  notice,
}: {
  drafts: DraftMeta[];
  /** Disk space the drafts take. */
  bytes: number;
  /** Drafts whose files could not be read. */
  damaged: string[];
  lastId: string | null;
  onNew: (mode: ScanMode) => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void | Promise<void>;
  onOpenFolder: (id: string) => void;
  /** True while a draft is being created or opened: the buttons wait. */
  busy?: boolean;
  /** What went wrong with the last action. */
  notice?: string | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [armedId, setArmedId] = useState<string | null>(null);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(t);
      if (armTimer.current) clearTimeout(armTimer.current);
    };
  }, []);

  function onDeleteClick(id: string) {
    if (armedId !== id) {
      if (armTimer.current) clearTimeout(armTimer.current);
      setArmedId(id);
      armTimer.current = setTimeout(() => setArmedId(null), ARM_MS);
      return;
    }
    if (armTimer.current) clearTimeout(armTimer.current);
    setArmedId(null);
    void onDelete(id);
  }

  const last = drafts.find((d) => d.id === lastId && d.pageCount > 0) ?? null;

  return (
    <div className="w-full max-w-[980px]">
      {notice && (
        <p role="status" className="mb-4 rounded-xl border border-[#E4E4E0] bg-[#F6F6F4] px-3.5 py-2.5 text-sm text-[#5E5E66]">
          {notice}
        </p>
      )}

      {damaged.map((id) => (
        <div key={id} role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-[14px] border border-[#E7D3A6] bg-[#F4E9D2] px-3.5 py-3 text-sm">
          <span className="min-w-0 flex-1 basis-48">A draft could not be read. Its photos are still on this computer.</span>
          <button
            type="button"
            onClick={() => onOpenFolder(id)}
            className="rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium hover:border-[#1A1A1E]"
          >
            Open folder
          </button>
        </div>
      ))}

      {last && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-[14px] border border-[#BFCDFA] bg-[#DFE7FD] px-3.5 py-3">
          {last.coverThumb && (
            <img src={last.coverThumb} alt="" className="h-11 rounded bg-white shadow-sm" />
          )}
          <div className="min-w-0 flex-1 basis-48">
            <b className="block text-sm text-[#1A1A1E]">Pick up where you left off</b>
            <span className="block truncate text-xs text-[#5E5E66]">
              {last.name} · {pagesText(last.pageCount)} · {when(last.updatedAt, now)}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpen(last.id)}
            className="rounded-[10px] border border-[#2F5BEA] bg-[#2F5BEA] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#2448BD] disabled:opacity-60"
          >
            Continue scanning
          </button>
        </div>
      )}

      <div className="grid gap-3.5 sm:grid-cols-2">
        <NewCard
          disabled={busy}
          onClick={() => onNew("sheet")}
          title="New worksheet scan"
          hint="One page per photo"
          icon={
            <>
              <path d="M7 3h7l4 4v14H7z" />
              <path d="M14 3v4h4M10 12h5M10 15h5M10 18h3" />
            </>
          }
        />
        <NewCard
          disabled={busy}
          onClick={() => onNew("book")}
          title="New book scan"
          hint="Front cover, back cover, then two pages per photo"
          icon={
            <>
              <path d="M12 6c-2-1.5-5-2-8-1.5V19c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V4.5c-3-.5-6 0-8 1.5z" />
              <path d="M12 6v14.5" />
            </>
          }
        />
      </div>

      <h2 className="mb-3 mt-9 text-[15px] font-semibold text-[#1A1A1E]">Drafts</h2>
      {drafts.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-[#BDBDB6] p-6 text-center text-sm text-[#5E5E66]">
          No drafts yet. Start a scan above.
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3.5">
          {drafts.map((d) => {
            const armed = armedId === d.id;
            return (
              <div key={d.id} className="flex flex-col overflow-hidden rounded-[14px] border border-[#E4E4E0] bg-white">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpen(d.id)}
                  aria-label={`Open ${d.name}`}
                  className="grid h-[150px] place-items-center border-b border-[#E4E4E0] bg-[#F6F6F4] disabled:cursor-wait"
                >
                  {d.coverThumb ? (
                    <img
                      src={d.coverThumb}
                      alt=""
                      className="max-h-[130px] max-w-[85%] bg-white shadow-[0_2px_8px_rgba(0,0,0,0.15)]"
                    />
                  ) : (
                    <span className="text-xs text-[#5E5E66]">Empty</span>
                  )}
                </button>
                <div className="flex flex-col gap-0.5 px-3 py-2.5">
                  <b className="truncate text-sm text-[#1A1A1E]" title={d.name}>
                    {d.name}
                  </b>
                  <span className="text-xs text-[#5E5E66]">
                    {d.mode === "book" ? "Book" : "Worksheet"} · {pagesText(d.pageCount)} · edited {when(d.updatedAt, now)}
                  </span>
                </div>
                <div className="flex gap-1.5 px-2.5 pb-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onOpen(d.id)}
                    className="rounded-[10px] border border-[#2F5BEA] bg-[#2F5BEA] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#2448BD] disabled:opacity-60"
                  >
                    Continue
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteClick(d.id)}
                    className={`rounded-[10px] px-3 py-1.5 text-sm font-medium ${
                      armed ? "bg-red-600 text-white hover:bg-red-700" : "text-red-700 hover:bg-red-50"
                    }`}
                  >
                    {armed ? "Click again to delete" : "Delete"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {drafts.length > 0 && (
        <p className="mt-8 text-xs text-[#5E5E66]">
          Drafts are kept on this computer until you delete them. They use {formatBytes(bytes)}.
        </p>
      )}
    </div>
  );
}

function NewCard({
  title,
  hint,
  icon,
  onClick,
  disabled,
}: {
  title: string;
  hint: string;
  icon: ReactNode;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex items-center gap-4 rounded-2xl border border-[#BDBDB6] bg-white p-5 text-left transition hover:border-[#2F5BEA] hover:shadow-[0_4px_14px_rgba(47,91,234,0.12)] disabled:opacity-60"
    >
      <span className="grid h-[54px] w-[54px] flex-none place-items-center rounded-xl bg-[#DFE7FD] text-[#2F5BEA]">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-[30px] w-[30px]">
          {icon}
        </svg>
      </span>
      <span>
        <b className="mb-0.5 block text-base text-[#1A1A1E]">{title}</b>
        <span className="text-[13px] text-[#5E5E66]">{hint}</span>
      </span>
    </button>
  );
}
