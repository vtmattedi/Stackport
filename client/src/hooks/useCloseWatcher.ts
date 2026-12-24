import { useEffect, useRef } from "react";

interface CloseWatcherLike { onclose: (() => void) | null; destroy: () => void }

/**
 * Closes what is open on Android's back gesture instead of leaving the page. Browsers
 * without CloseWatcher keep Escape, the close button and a tap outside.
 */
export function useCloseWatcher(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const Watcher = (window as unknown as { CloseWatcher?: new () => CloseWatcherLike }).CloseWatcher;
    if (!open || !Watcher) return;
    let watcher: CloseWatcherLike | null = null;
    try { watcher = new Watcher(); } catch { return; }
    watcher.onclose = () => close.current();
    return () => watcher?.destroy();
  }, [open]);
}
