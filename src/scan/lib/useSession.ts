import { useCallback, useSyncExternalStore } from "react";
import type { DraftSession, SessionView } from "./session";

/** The open draft's current view (pages, thumbnails, toast, ...). The snapshot is stable between changes. */
export function useSession(session: DraftSession): SessionView {
  const subscribe = useCallback((fn: () => void) => session.subscribe(fn), [session]);
  const get = useCallback(() => session.getView(), [session]);
  return useSyncExternalStore(subscribe, get, get);
}
