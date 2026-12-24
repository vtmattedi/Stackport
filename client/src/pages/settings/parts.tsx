import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import styles from "./parts.module.scss";

/**
 * A titled part of a settings page. An address with its id, or with a `view` the page
 * used to be split into, opens the page there.
 */
export function Group({ id, title, description, actions, views = [], children }: {
  id: string; title: string; description?: ReactNode; actions?: ReactNode; views?: readonly string[]; children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const { hash, search } = useLocation();
  const view = new URLSearchParams(search).get("view");
  const asked = hash === `#${id}` || (view !== null && views.includes(view));
  useEffect(() => {
    const target = section.current;
    if (!asked || !target?.parentElement) return;
    // The parts above it still grow while they load, so hold the place until the reader takes over.
    const grown = new ResizeObserver(() => target.scrollIntoView());
    grown.observe(target.parentElement);
    const stop = () => grown.disconnect();
    const timer = window.setTimeout(stop, 3000);
    const taken = ["wheel", "touchstart", "keydown", "pointerdown"];
    for (const event of taken) window.addEventListener(event, stop, { once: true, passive: true });
    return () => {
      stop();
      window.clearTimeout(timer);
      for (const event of taken) window.removeEventListener(event, stop);
    };
  }, [asked]);
  return (
    <section ref={section} id={id} className={styles.group} aria-labelledby={`${id}-heading`}>
      <header><div><h3 id={`${id}-heading`}>{title}</h3>{description && <p>{description}</p>}</div>{actions && <div className={styles.actions}>{actions}</div>}</header>
      {children}
    </section>
  );
}
