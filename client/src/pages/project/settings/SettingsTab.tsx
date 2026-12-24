import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { SaveBar } from "../../../components/SaveBar";
import { useUnsavedChanges } from "../../../components/UnsavedChanges";
import { useSystemActions } from "../../../context/SystemContext";
import { notify } from "../../../lib/notify";
import { useProjectPage } from "../ProjectContext";
import { BackupsSection } from "./BackupsSection";
import { SettingsDraftsContext, type DraftRef } from "./drafts";
import { GeneralSection } from "./GeneralSection";
import { HealthSection } from "./HealthSection";
import { NetworkingSection } from "./NetworkingSection";
import { ProtectionsSection } from "./ProtectionsSection";
import { RemovalSection } from "./RemovalSection";
import { SourceSection } from "./SourceSection";
import styles from "./Settings.module.scss";

const SECTIONS = [
  { id: "general", label: "General", Content: GeneralSection },
  { id: "source", label: "Source and trigger", Content: SourceSection },
  { id: "health", label: "Health checks", Content: HealthSection },
  { id: "networking", label: "Networking", Content: NetworkingSection },
  { id: "protections", label: "Protections", Content: ProtectionsSection },
  { id: "backups", label: "Backups", Content: BackupsSection },
  { id: "move", label: "Move or delete", Content: RemovalSection },
];

const MOVES = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** Every setting of the project and of this instance on one page, saved together. */
export default function SettingsTab() {
  const { path } = useProjectPage();
  const { refreshProjects } = useSystemActions();
  const { hash } = useLocation();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, DraftRef>>(new Map());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nav = useRef<HTMLElement>(null);
  const current = useVisibleSection(hash.slice(1));
  useUnsavedChanges(drafts.size > 0);

  const register = useCallback((id: string, draft: DraftRef | null) => setDrafts((before) => {
    const next = new Map(before);
    if (draft) next.set(id, draft); else next.delete(id);
    return next;
  }), []);

  useEffect(() => {
    const section = hash && document.getElementById(hash.slice(1));
    if (!section) return;
    section.scrollIntoView();
    // Sections above it fill in as their data arrives; hold the place until then, or until the reader moves.
    const hold = new ResizeObserver(() => section.scrollIntoView());
    if (section.parentElement) hold.observe(section.parentElement);
    const stop = () => { hold.disconnect(); clearTimeout(timer); for (const event of MOVES) window.removeEventListener(event, stop); };
    const timer = setTimeout(stop, 2000);
    for (const event of MOVES) window.addEventListener(event, stop, { passive: true });
    return stop;
  }, [hash]);

  // On a phone the section links are a row that scrolls sideways.
  useEffect(() => {
    const row = nav.current;
    const link = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && link) row.scrollTo({ left: link.offsetLeft - (row.clientWidth - link.clientWidth) / 2 });
  }, [current]);

  async function save() {
    const forms = [...drafts.values()].map((draft) => draft.current);
    const problem = forms.find((form) => form.problem)?.problem;
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError("");
    try {
      for (const form of forms) await form.save();
      notify.success("Saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The settings could not be saved.");
    } finally {
      refreshProjects();
      setSaving(false);
    }
  }

  function discard() {
    setError("");
    for (const draft of drafts.values()) draft.current.discard();
  }

  const sections = useMemo(() => SECTIONS.map(({ id, Content }) => <Content key={id} />), []);
  return (
    <SettingsDraftsContext.Provider value={register}>
      <div className={styles.layout}>
        <nav ref={nav} className={styles.nav} aria-label="Settings sections">
          {SECTIONS.map(({ id, label }) => <Link key={id} to={path("settings", id)} replace aria-current={id === current ? "true" : undefined}>{label}</Link>)}
        </nav>
        <div className="min-w-0">
          <fieldset disabled={saving} className={styles.sections}>{sections}</fieldset>
          <SaveBar shown={drafts.size > 0} saving={saving} error={error} onSave={() => void save()} onDiscard={discard} />
        </div>
      </div>
    </SettingsDraftsContext.Provider>
  );
}

/** The section being read: the last one whose top has passed the upper part of the window. The page may end before the
 *  last ones get that far, so at the end it is the one asked for, or the last. */
function useVisibleSection(asked: string): string {
  const [current, setCurrent] = useState(SECTIONS[0].id);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const tops = SECTIONS.map(({ id }) => ({ id, top: document.getElementById(id)?.getBoundingClientRect().top ?? Infinity }));
      const root = document.scrollingElement;
      const atEnd = !!root && root.scrollHeight > root.clientHeight && root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
      const passed = tops.filter(({ top }) => top < window.innerHeight * 0.3);
      const askedInView = tops.some(({ id, top }) => id === asked && top >= 0 && top < window.innerHeight);
      setCurrent(atEnd ? (askedInView ? asked : SECTIONS[SECTIONS.length - 1].id) : passed[passed.length - 1]?.id ?? SECTIONS[0].id);
    };
    const schedule = () => { frame ||= requestAnimationFrame(update); };
    update();
    // Captured, so it works whichever element the page scrolls in.
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    return () => { window.removeEventListener("scroll", schedule, { capture: true }); cancelAnimationFrame(frame); };
  }, [asked]);
  return current;
}
