import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CircleHelp } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { keepOpenForToast } from "../lib/keepOpenForToast";
import { Button } from "./ui/button";

interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** For irreversible actions: the confirm button stays disabled until this exact text
   *  (usually the project or service name) is typed. */
  requireText?: string;
  /** Extra content under the description, such as a preview of what changes. The
   *  panel widens to fit it. */
  body?: ReactNode;
}

interface ConfirmState extends Required<Omit<ConfirmOptions, "requireText" | "body">> {
  requireText: string | null;
  body: ReactNode;
}

type Resolver = (value: boolean) => void;

const ConfirmContext = createContext<((options: ConfirmOptions) => Promise<boolean>) | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ConfirmState | null>(null);
  const [typed, setTyped] = useState("");
  const resolverRef = useRef<Resolver | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);

  const confirm = useCallback((options: ConfirmOptions) => {
    if (resolverRef.current) return Promise.resolve(false);
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setState({
      title: options.title,
      description: options.description ?? "",
      confirmLabel: options.confirmLabel ?? "Confirm",
      cancelLabel: options.cancelLabel ?? "Cancel",
      destructive: options.destructive ?? false,
      requireText: options.requireText ?? null,
      body: options.body ?? null,
    });
    setTyped("");
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  function close(value: boolean) {
    resolverRef.current?.(value);
    resolverRef.current = null;
    setState(null);
  }
  useCloseWatcher(state !== null, () => close(false));

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && <Dialog.Root open onOpenChange={(open) => { if (!open) close(false); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="confirm-backdrop">
            <Dialog.Content className={state.body ? "confirm-panel confirm-panel-wide" : "confirm-panel"}
              {...(!state.description && { "aria-describedby": undefined })}
              onInteractOutside={keepOpenForToast}
              onOpenAutoFocus={(event) => {
                if (!confirmationInput.current) return;
                event.preventDefault();
                confirmationInput.current.focus();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const trigger = returnFocus.current;
                if (trigger?.isConnected) trigger.focus({ preventScroll: true });
              }}>
              <div className={state.destructive ? "confirm-icon confirm-icon-danger" : "confirm-icon"} aria-hidden="true">
                {state.destructive ? <AlertTriangle size={18} /> : <CircleHelp size={18} />}
              </div>
              <div className="confirm-copy">
                <Dialog.Title>{state.title}</Dialog.Title>
                {state.description && <Dialog.Description>{state.description}</Dialog.Description>}
                {state.body}
                {state.requireText !== null && (
                  <label className="confirm-require">
                    <span>Type <strong className="mono">{state.requireText}</strong> to confirm</span>
                    <input
                      type="text"
                      ref={confirmationInput}
                      autoComplete="off"
                      spellCheck={false}
                      value={typed}
                      onChange={(event) => setTyped(event.target.value)}
                      onKeyDown={(event) => { if (event.key === "Enter" && typed === state.requireText) close(true); }}
                      aria-label={`Type ${state.requireText} to confirm`}
                    />
                  </label>
                )}
              </div>
              <div className="confirm-actions">
                <Button type="button" variant="outline" size="sm" onClick={() => close(false)}>
                  {state.cancelLabel}
                </Button>
                <Button
                  type="button"
                  variant={state.destructive ? "destructive" : "default"}
                  size="sm"
                  disabled={state.requireText !== null && typed !== state.requireText}
                  onClick={() => close(true)}
                >
                  {state.confirmLabel}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm must be used inside ConfirmProvider");
  return confirm;
}
