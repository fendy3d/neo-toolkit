import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftList } from "./neo";
import { loadOpenCv } from "./lib/opencv";
import { defaultDraftName, type DraftDoc, type DraftMeta, type ScanMode } from "./lib/scannerShared";
import { DraftSession } from "./lib/session";
import { createStore, unwrap, type ScannerStore } from "./lib/store";
import ScannerHome from "./ScannerHome";
import ScannerWorkspace from "./ScannerWorkspace";

// The scanner: its home screen (the drafts on this computer) and the workspace of the open draft.

const LAST_KEY = "scanner.last";
const EMPTY: DraftList = { drafts: [], damaged: [], bytes: 0 };

function newestFirst(list: DraftList): DraftList {
  const time = (m: DraftMeta) => Date.parse(m.updatedAt) || 0;
  return { ...list, drafts: [...list.drafts].sort((a, b) => time(b.meta) - time(a.meta)) };
}

function message(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Something went wrong. Try again.";
}

export default function ScanTool({ active, onOpenChange }: { active: boolean; onOpenChange: (open: boolean) => void }) {
  const [store] = useState<ScannerStore>(() => createStore());
  const [list, setList] = useState<DraftList | null>(null);
  const [lastId, setLastId] = useState<string | null>(() => localStorage.getItem(LAST_KEY));
  const [session, setSession] = useState<DraftSession | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  /** Set by the workspace: finish the open draft and leave it. */
  const leaveRef = useRef<(() => Promise<void>) | null>(null);

  const refresh = useCallback(async () => {
    try {
      setList(newestFirst(await store.list()));
    } catch (e) {
      setList((prev) => prev ?? EMPTY);
      setNotice(`The drafts could not be read: ${message(e)}`);
    }
  }, [store]);

  // On start and whenever we return to the home screen.
  const open = session !== null;
  useEffect(() => {
    if (!open) void refresh();
  }, [open, refresh]);

  // The app waits for an open draft before it closes; the page title makes room for it.
  useEffect(() => {
    window.neo.scan.setOpen(open);
    onOpenChange(open);
  }, [open, onOpenChange]);
  useEffect(() => window.neo.scan.onClosing(async () => leaveRef.current?.()), []);

  // Have the page finder ready by the time the camera is.
  useEffect(() => {
    if (active) void loadOpenCv();
  }, [active]);

  function remember(id: string | null) {
    if (id) localStorage.setItem(LAST_KEY, id);
    else localStorage.removeItem(LAST_KEY);
    setLastId(id);
  }

  /** Runs one action at a time and shows what went wrong. */
  async function guarded(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(message(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function openDraft(id: string) {
    const draft = await store.getDraft(id);
    if (!draft) {
      await refresh();
      throw new Error("That draft is no longer on this computer.");
    }
    remember(id);
    setSession(DraftSession.open(store, draft));
  }

  const onNew = (mode: ScanMode) =>
    guarded(async () => {
      const id = crypto.randomUUID();
      const now = new Date();
      const iso = now.toISOString();
      const meta: DraftMeta = { id, name: defaultDraftName(mode, now), mode, pageCount: 0, coverThumb: null, createdAt: iso, updatedAt: iso };
      const doc: DraftDoc = { v: 1, filter: "enhanced", camBright: 0, margin: 0, shots: {}, pages: [] };
      if (mode === "book") doc.askCovers = ["front", "back"];
      await store.putDraft({ id, meta, doc });
      await openDraft(id);
    });

  const onDelete = (id: string) =>
    guarded(async () => {
      await store.deleteDraft(id);
      if (lastId === id) remember(null);
      await refresh();
    });

  return (
    <div className="scan-root">
      {session ? (
        <ScannerWorkspace key={session.draftId} session={session} active={active} leaveRef={leaveRef} onBack={() => setSession(null)} />
      ) : list === null ? (
        <p className="py-16 text-center text-sm text-[#5E5E66]" role="status">
          Opening your scans…
        </p>
      ) : (
        <ScannerHome
          drafts={list.drafts.map((d) => d.meta)}
          bytes={list.bytes}
          damaged={list.damaged}
          lastId={lastId}
          busy={busy}
          notice={notice}
          onNew={(mode) => void onNew(mode)}
          onOpen={(id) => void guarded(() => openDraft(id))}
          onDelete={(id) => void onDelete(id)}
          onOpenFolder={(id) => void guarded(async () => unwrap(await window.neo.scan.openFolder(id)))}
        />
      )}
    </div>
  );
}
