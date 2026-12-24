import { useState, type ReactNode } from "react";
import { DropdownMenu } from "radix-ui";
import { useCloseWatcher } from "../../hooks/useCloseWatcher";
import { cn } from "../../lib/utils";
import styles from "./menu.module.scss";

/** A short list of actions behind one button. `trigger` is the button itself. */
export function Menu({ trigger, label, align = "end", children }: { trigger: ReactNode; label: string; align?: "start" | "end"; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useCloseWatcher(open, () => setOpen(false));
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={align} sideOffset={6} collisionPadding={12} aria-label={label} className={styles.menu}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MenuItem({ children, onSelect, disabled, danger }: { children: ReactNode; onSelect: () => void; disabled?: boolean; danger?: boolean }) {
  return <DropdownMenu.Item onSelect={onSelect} disabled={disabled} className={cn(styles.item, danger && styles.danger)}>{children}</DropdownMenu.Item>;
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className={styles.separator} />;
}
