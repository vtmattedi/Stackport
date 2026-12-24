import { useEffect, useRef, useState } from "react";

interface CloseWatcherLike { onclose: (() => void) | null; destroy: () => void }

/**
 * Closes what is open on Android's back gesture instead of leaving the page. Browsers
 * without CloseWatcher keep Escape, the close button and a tap outside.
 */
export function useCloseWatcher(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  const [round, setRound] = useState(0);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const Watcher = (window as unknown as { CloseWatcher?: new () => CloseWatcherLike }).CloseWatcher;
    if (!open || !Watcher) return;
    let watcher: CloseWatcherLike | null = null;
    try { watcher = new Watcher(); } catch { return; }
    // A watcher works once. When what is open stays, because it asks first, the next gesture needs a new one.
    watcher.onclose = () => { close.current(); setRound((n) => n + 1); };
    return () => watcher?.destroy();
  }, [open, round]);
}
