import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { useBlocker, type Location } from "react-router-dom";
import { isAuthenticated } from "../api/client";
import { useConfirm } from "./ConfirmDialog";

/** True when the form stays mounted at this location, so going there loses nothing. */
type Keeps = (next: Location) => boolean;

interface Registry {
  set: (id: string, keeps: Keeps | null) => void;
  discard: () => void;
}

const UnsavedChangesContext = createContext<Registry | null>(null);

/** Asks before an edited form is left. The router supports one blocker at a time, so every form registers here. */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const confirm = useConfirm();
  const forms = useRef(new Map<string, Keeps>());

  const warnOnUnload = useCallback((event: BeforeUnloadEvent) => event.preventDefault(), []);
  const registry = useMemo<Registry>(() => {
    // The listener is only present while something is unsaved: browsers skip the page cache for pages that keep one.
    const sync = () => {
      if (forms.current.size > 0) window.addEventListener("beforeunload", warnOnUnload);
      else window.removeEventListener("beforeunload", warnOnUnload);
    };
    return {
      set: (id, keeps) => {
        if (keeps) forms.current.set(id, keeps); else forms.current.delete(id);
        sync();
      },
      discard: () => { forms.current.clear(); sync(); },
    };
  }, [warnOnUnload]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    // After signing out the forms cannot be saved any more.
    if (!isAuthenticated()) return false;
    if (currentLocation.pathname === nextLocation.pathname && currentLocation.search === nextLocation.search) return false;
    return [...forms.current.values()].some((keeps) => !keeps(nextLocation));
  });

  // Pressing back again while the question is open makes a new blocker; the answer goes to the latest one.
  const latest = useRef(blocker);
  const asking = useRef(false);
  useEffect(() => {
    latest.current = blocker;
    if (blocker.state !== "blocked" || asking.current) return;
    asking.current = true;
    void confirm({
      title: "Leave without saving?",
      description: "Your changes on this page have not been saved.",
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    }).then((leave) => {
      asking.current = false;
      const current = latest.current;
      if (current.state !== "blocked") return;
      if (leave) current.proceed(); else current.reset();
    });
  }, [blocker, confirm]);

  return <UnsavedChangesContext.Provider value={registry}>{children}</UnsavedChangesContext.Provider>;
}

function useRegistry(): Registry {
  const registry = useContext(UnsavedChangesContext);
  if (!registry) throw new Error("Unsaved changes must be used inside UnsavedChangesProvider");
  return registry;
}

/** Registers a form as edited while `changed` is true. Pass `keeps` when the form survives some navigation, such as a tab switch. */
export function useUnsavedChanges(changed: boolean, keeps?: Keeps) {
  const registry = useRegistry();
  const id = useId();
  const latest = useRef(keeps);
  useEffect(() => { latest.current = keeps; });
  useEffect(() => {
    if (!changed) return;
    registry.set(id, (next) => latest.current?.(next) ?? false);
    return () => registry.set(id, null);
  }, [changed, id, registry]);
}

/** For leaving after the edited thing itself was deleted. */
export function useDiscardUnsavedChanges() {
  return useRegistry().discard;
}
