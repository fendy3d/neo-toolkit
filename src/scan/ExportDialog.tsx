
import { useEffect, useId, useRef, useState } from "react";
import { exportScan, type ExportResult, type ExportSource } from "./lib/exportScan";
import {
  cleanFileBase,
  formatBytes,
  EXPORT_PREFS_KEY,
  exportFileName,
  qualityHelp,
  readExportPrefs,
  type ExportFormat,
} from "./lib/exportShared";
import { exportFileBase, type PdfSize, type Quality } from "./lib/scannerShared";

// The export dialog: PDF or JPEG images, page size (PDF only), quality, file
// name. Asks where to save, exports one page at a time, shows the progress and
// then where the file is. While it is open the workspace's keys are switched off, and
// the dialog keeps every key press to itself.

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: "pdf", label: "PDF" },
  { id: "jpeg", label: "JPEG images" },
];
const SIZES: { id: PdfSize; label: string }[] = [
  { id: "a4", label: "A4" },
  { id: "letter", label: "Letter" },
  { id: "match", label: "Same as the scan (300 DPI)" },
];
const QUALITIES: { id: Quality; label: string }[] = [
  { id: "high", label: "High" },
  { id: "std", label: "Standard" },
  { id: "small", label: "Small" },
];
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

type Phase = "idle" | "working" | "done";

function loadPrefs() {
  try {
    return readExportPrefs(localStorage.getItem(EXPORT_PREFS_KEY));
  } catch {
    return readExportPrefs(null);
  }
}

function savePrefs(p: { format: ExportFormat; size: PdfSize; quality: Quality }) {
  try {
    localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify(p));
  } catch {
    // private window or blocked storage: nothing to remember
  }
}

export default function ExportDialog({ session, onClose }: { session: ExportSource; onClose: () => void }) {
  const draftName = session.getView().meta.name;
  const pageCount = session.getView().doc.pages.length;
  const [initial] = useState(loadPrefs);
  const [format, setFormat] = useState<ExportFormat>(initial.format);
  const [size, setSize] = useState<PdfSize>(initial.size);
  const [quality, setQuality] = useState<Quality>(initial.quality);
  const [name, setName] = useState(() => exportFileBase(draftName));
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState("");
  const [saved, setSaved] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false); // one export at a time, whatever the clicks do
  const mounted = useRef(true);
  const titleId = useId();
  const working = phase === "working";
  const locked = working || phase === "done";

  useEffect(() => {
    mounted.current = true;
    const before = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      mounted.current = false;
      before?.focus?.();
    };
  }, []);

  function requestClose() {
    if (busyRef.current) return;
    onClose();
  }

  async function start() {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setPhase("working");
    setProgress("");
    savePrefs({ format, size, quality });
    const fileBase = cleanFileBase(name, draftName);
    try {
      const r = await exportScan(session, { format, size, quality, fileBase }, (t) => {
        if (mounted.current) setProgress(t);
      });
      busyRef.current = false;
      if (!mounted.current) return;
      setProgress("");
      setSaved(r);
      setPhase(r ? "done" : "idle"); // null: the Save window was closed, back to the options
    } catch (e) {
      busyRef.current = false;
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setProgress("");
      setPhase("idle");
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    // Nothing typed here may reach the editors behind the dialog.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
      return;
    }
    if (e.key === "Tab") {
      const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  const finalName = exportFileName(format, cleanFileBase(name, draftName), pageCount);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1A1A1E]/45 p-3"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault(); // keep the focus inside the dialog
        requestClose();
      }}
    >
      <div
        ref={dialogRef}
        data-scanner-export-dialog=""
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => e.stopPropagation()}
        className="max-h-[calc(100dvh-24px)] w-full max-w-[460px] overflow-y-auto rounded-2xl border border-[#BDBDB6] bg-[#F6F6F4] p-4 shadow-xl outline-none sm:p-5"
      >
        <h2 id={titleId} className=" text-lg font-semibold text-[#1A1A1E]">
          Export {pageCount} {pageCount === 1 ? "page" : "pages"}
        </h2>

        <Field label="Format">
          <div className="inline-flex gap-0.5 rounded-[10px] border border-[#BDBDB6] bg-white p-[3px]" role="group" aria-label="Format">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={format === f.id}
                disabled={locked}
                onClick={() => setFormat(f.id)}
                className={`whitespace-nowrap rounded-[7px] px-3 py-1.5 text-sm font-medium disabled:opacity-60 ${
                  format === f.id ? "bg-[#2F5BEA] text-white" : "text-[#5E5E66] hover:bg-black/5"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </Field>

        {format === "pdf" ? (
          <Field label="Page size" htmlFor={`${titleId}-size`}>
            <select
              id={`${titleId}-size`}
              value={size}
              disabled={locked}
              onChange={(e) => setSize(e.target.value as PdfSize)}
              className="w-full rounded-[10px] border border-[#BDBDB6] bg-white px-3 py-2 text-sm text-[#1A1A1E] disabled:opacity-60"
            >
              {SIZES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}

        <Field label="Quality">
          <div className="grid gap-1.5" role="radiogroup" aria-label="Quality">
            {QUALITIES.map((q) => (
              <label
                key={q.id}
                className={`flex cursor-pointer items-center gap-2.5 rounded-[10px] border px-3 py-2 text-sm ${
                  quality === q.id ? "border-[#2F5BEA] bg-[#DFE7FD]" : "border-[#BDBDB6] bg-white"
                } ${locked ? "opacity-60" : ""}`}
              >
                <input
                  type="radio"
                  name={`${titleId}-quality`}
                  checked={quality === q.id}
                  disabled={locked}
                  onChange={() => setQuality(q.id)}
                  className="accent-[#2F5BEA]"
                />
                <span className="font-medium text-[#1A1A1E]">{q.label}</span>
                {q.id === "std" ? <span className="text-xs text-[#5E5E66]">(default)</span> : null}
                <span className="ml-auto text-xs text-[#5E5E66]">{qualityHelp(q.id)}</span>
              </label>
            ))}
          </div>
        </Field>

        <Field label="File name" htmlFor={`${titleId}-name`}>
          <input
            id={`${titleId}-name`}
            value={name}
            disabled={locked}
            maxLength={120}
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (!locked && pageCount > 0) void start();
              }
            }}
            className="w-full rounded-[10px] border border-[#BDBDB6] bg-white px-3 py-2 text-sm text-[#1A1A1E] focus:border-[#2F5BEA] focus:outline-none disabled:opacity-60"
          />
          <p className="mt-1 text-xs text-[#5E5E66] [overflow-wrap:anywhere]">
            {format === "jpeg" && pageCount > 1 ? `Saves a folder named ${finalName} with one picture per page` : `Saves as ${finalName}`}
          </p>
        </Field>

        <div className="mt-3 min-h-[20px] text-sm" aria-live="polite">
          {error ? (
            <p role="alert" className="rounded-[10px] border border-red-200 bg-red-50 px-3 py-2 text-red-700">
              {error}
            </p>
          ) : saved ? (
            <p className="rounded-[10px] bg-[#E7F4EC] px-3 py-2 font-medium [overflow-wrap:anywhere]">
              Saved {saved.name} · {formatBytes(saved.bytes)}
            </p>
          ) : progress ? (
            <p className="text-[#5E5E66]">{progress}</p>
          ) : null}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            disabled={working}
            onClick={requestClose}
            className="rounded-[10px] border border-[#BDBDB6] bg-white px-3.5 py-2 text-sm font-medium text-[#1A1A1E] hover:bg-[#F6F6F4] disabled:opacity-45"
          >
            {phase === "done" ? "Close" : "Cancel"}
          </button>
          {saved ? (
            <button
              type="button"
              onClick={() => void window.neo.reveal(saved.path)}
              className="rounded-[10px] border border-[#2F5BEA] bg-[#2F5BEA] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#2448BD]"
            >
              Show in folder
            </button>
          ) : (
            <button
              type="button"
              disabled={locked || pageCount === 0}
              onClick={() => void start()}
              className="rounded-[10px] border border-[#2F5BEA] bg-[#2F5BEA] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#2448BD] disabled:opacity-45"
            >
              {working ? "Saving…" : "Choose where to save…"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="mt-3">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5E5E66]">
          {label}
        </label>
      ) : (
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-[#5E5E66]">{label}</div>
      )}
      {children}
    </div>
  );
}
