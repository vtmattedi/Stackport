import { useEffect } from "react";

/**
 * Marks the document with `data-keyboard` while the on-screen keyboard is up. The
 * viewport shrinks for it, so a field with focus in a window that lost much of its
 * height means the keyboard. Focus alone does not: Android keeps it when the keyboard is put away.
 */
export function useKeyboardOpen(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let width = window.innerWidth;
    let full = window.innerHeight;
    const update = () => {
      if (window.innerWidth !== width) { width = window.innerWidth; full = window.innerHeight; }
      full = Math.max(full, window.innerHeight);
      const root = document.documentElement;
      const field = document.activeElement?.matches("input, textarea, [contenteditable]") ? document.activeElement : null;
      const wasOpen = root.hasAttribute("data-keyboard");
      const isOpen = root.toggleAttribute("data-keyboard", field !== null && full - window.innerHeight > 150);
      // The browser scrolls a field just into view, which is where the save bar is.
      if (isOpen && !wasOpen) field?.scrollIntoView({ block: "center" });
    };
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      document.documentElement.removeAttribute("data-keyboard");
    };
  }, [active]);
}
