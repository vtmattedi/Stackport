import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useCloseWatcher } from "../../hooks/useCloseWatcher";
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
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content {...(description ? {} : { "aria-describedby": undefined })}
          // Not the close button, and not a field either: that would raise the keyboard on a phone.
          onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }} {...contentProps}
          style={{ "--keyboard": `${keyboard}px`, ...contentProps?.style } as React.CSSProperties}
          className={cn(styles.panel, size === "wide" && styles.wide, contentProps?.className)}>
          <span className={styles.grip} aria-hidden="true" />
          <header className={cn(styles.header, hideTitle && "sr-only")}>
            <div className="min-w-0">
              <Dialog.Title className={styles.title}>{title}</Dialog.Title>
              {description && <Dialog.Description className={styles.description}>{description}</Dialog.Description>}
            </div>
            <Dialog.Close asChild><Button type="button" variant="ghost" size="icon" aria-label="Close"><X size={18} /></Button></Dialog.Close>
          </header>
          <div className={styles.body}>{children}</div>
          {footer && <footer className={styles.footer}>{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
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
