import { useEffect, useRef, useState, type ComponentProps, type PointerEvent, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useCloseWatcher } from "../../hooks/useCloseWatcher";
import { keepOpenForToast } from "../../lib/keepOpenForToast";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import styles from "./panel.module.scss";

interface PanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Buttons that stay in view while the body scrolls. */
  footer?: ReactNode;
  size?: "default" | "wide";
  /** Hides the heading visually when the content already says what this is. */
  hideTitle?: boolean;
  contentProps?: ComponentProps<typeof Dialog.Content>;
}

/**
 * Where work that leaves the page in place happens: deploys, a new project, a new
 * hostname. Opens from the right on a desktop and from the bottom on a phone. Centre
 * dialogs are only for confirming something destructive.
 */
export function Panel({ open, onOpenChange, title, description, children, footer, size = "default", hideTitle, contentProps }: PanelProps) {
  useCloseWatcher(open, () => onOpenChange(false));
  const keyboard = useKeyboardInset(open);
  const drag = useSheetDrag(() => onOpenChange(false));
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content {...(description ? {} : { "aria-describedby": undefined })}
          // Not the close button, and not a field either: that would raise the keyboard on a phone.
          onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }} onInteractOutside={keepOpenForToast} {...contentProps}
          style={{ "--keyboard": `${keyboard}px`, ...contentProps?.style } as React.CSSProperties}
          className={cn(styles.panel, size === "wide" && styles.wide, contentProps?.className)}>
          <div className={styles.handle} {...drag}>
            <span className={styles.grip} aria-hidden="true" />
            <header className={cn(styles.header, hideTitle && "sr-only")}>
              <div className="min-w-0">
                <Dialog.Title className={styles.title}>{title}</Dialog.Title>
                {description && <Dialog.Description className={styles.description}>{description}</Dialog.Description>}
              </div>
              <Dialog.Close asChild><Button type="button" variant="ghost" size="icon" aria-label="Close"><X size={18} /></Button></Dialog.Close>
            </header>
          </div>
          <div className={styles.body}>{children}</div>
          {footer && <footer className={styles.footer}>{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Lets a phone's sheet be pulled down by its top. It comes back when the pull is short, or when closing is refused. */
function useSheetDrag(close: () => void) {
  const pull = useRef<{ from: number; at: number; sheet: HTMLElement } | null>(null);
  const end = (event: PointerEvent<HTMLElement>, cancelled: boolean) => {
    if (!pull.current) return;
    const { from, at, sheet } = pull.current;
    pull.current = null;
    const distance = event.clientY - from;
    const speed = distance / Math.max(1, event.timeStamp - at);
    const settle = () => { sheet.style.transform = ""; };
    sheet.style.transition = "transform 0.18s ease-out";
    if (cancelled || !(distance > 120 || (distance > 30 && speed > 0.6))) { settle(); return; }
    sheet.style.transform = "translateY(100%)";
    window.setTimeout(() => { close(); window.requestAnimationFrame(settle); }, 160);
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const sheet = event.currentTarget.closest<HTMLElement>("[role=dialog]");
      if (!sheet || !event.isPrimary || !window.matchMedia("(max-width: 760px)").matches || (event.target as Element).closest("button, a, input")) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pull.current = { from: event.clientY, at: event.timeStamp, sheet };
      sheet.style.animation = sheet.style.transition = "none";
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (pull.current) pull.current.sheet.style.transform = `translateY(${Math.max(0, event.clientY - pull.current.from)}px)`;
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, false),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => end(event, true),
  };
}

/** How much of the window the on-screen keyboard covers, so the footer stays above it. */
function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return inset;
}
