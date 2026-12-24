import { useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Dialog } from "radix-ui";
import { ExternalLink, FolderDot, Globe, KeyRound, Rocket, RotateCw, History, ScrollText, Search, SlidersHorizontal, Upload, X } from "lucide-react";
import { useSystem } from "../context/SystemContext";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { searchScore } from "../lib/commandSearch";
import { DESTINATIONS } from "../lib/navigation";
import { projectPath, type ProjectTab } from "../lib/projectRoutes";
import { useDeployPanel } from "./deploy/DeployPanel";
import styles from "./CommandPalette.module.scss";

const OPEN_EVENT = "stackport:command-palette";

/** Opens the palette from anywhere (the nav's Search buttons). */
export function openCommandPalette(opener: HTMLElement): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: opener }));
}

interface Command {
  id: string;
  group: "Pages" | "Projects" | "Project sections" | "Actions";
  label: string;
  hint?: string;
  icon: ComponentType<{ size?: number }>;
  /** Extra words that should match, e.g. the project's repo. */
  keywords?: string;
  aliases?: string[];
  run: () => void;
}

const GROUP_BOOST: Record<Command["group"], number> = { Projects: 6, Pages: 4, Actions: 2, "Project sections": 0 };

const GROUP_LIMIT: Record<Command["group"], number> = { Pages: 10, Projects: 24, "Project sections": 20, Actions: 8 };

const PROJECT_TABS: { tab: ProjectTab; label: string; icon: Command["icon"]; keywords?: string }[] = [
  { tab: "logs", label: "logs", icon: ScrollText, keywords: "output errors container" },
  { tab: "deployments", label: "deployments", icon: History, keywords: "deploys versions rollback" },
  { tab: "variables", label: "variables", icon: KeyRound, keywords: "env environment secrets" },
  { tab: "domains", label: "domains and ports", icon: Globe, keywords: "hostnames http tcp certificates" },
  { tab: "settings", label: "settings", icon: SlidersHorizontal, keywords: "branch trigger health backups network delete" },
];

/** Ctrl K: go to a project or page, or run an action. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { projects, instances } = useSystem();
  const openPanel = useDeployPanel();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        // It would open behind a question that waits for an answer.
        if (document.querySelector(".confirm-backdrop")) return;
        if (open) setOpen(false);
        else show(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
    };
    function show(opener: HTMLElement | null) {
      returnFocus.current = opener;
      setQuery("");
      setActive(0);
      setOpen(true);
    }
    const onOpen = (event: Event) => show((event as CustomEvent<HTMLElement>).detail);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, [open]);

  useCloseWatcher(open, () => setOpen(false));

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => navigate(to);
    const list: Command[] = [];
    for (const owner of projects ?? []) {
      list.push({
        id: `project-${owner.id}`, group: "Projects", label: owner.name,
        hint: `${owner.instanceCount} ${owner.instanceCount === 1 ? "instance" : "instances"}${owner.githubRepo ? ` · ${owner.githubRepo}` : ""}`,
        icon: FolderDot, keywords: [owner.githubRepo, owner.groupName].filter(Boolean).join(" "), aliases: owner.githubRepo ? [owner.githubRepo] : undefined, run: go(`/projects/${owner.id}`),
      });
    }
    for (const project of instances ?? []) {
      const keywords = [project.githubRepo, project.groupName, project.desiredBranch].filter(Boolean).join(" ");
      if (!project.isPrimary) list.push({
        id: `instance-${project.id}`, group: "Projects", label: project.name, hint: project.desiredBranch ?? "upload",
        icon: FolderDot, keywords, aliases: project.githubRepo ? [project.githubRepo] : undefined, run: go(projectPath(project)),
      });
      for (const { tab, label, icon, keywords: words } of PROJECT_TABS) {
        list.push({
          id: `project-${project.id}-${tab}`, group: "Project sections", label, hint: project.name,
          icon, aliases: [`${project.name} ${label}`], keywords: `${keywords} ${words ?? ""}`, run: go(projectPath(project, tab)),
        });
      }
      const site = project.domains?.[0];
      if (site) list.push({
        id: `open-${project.id}`, group: "Actions", label: `Open ${site.domain}`, hint: project.name, icon: ExternalLink, keywords: `${project.name} site visit`,
        run: () => window.open(`${site.useSsl ? "https" : "http"}://${site.domain}`, "_blank", "noopener"),
      });
      if (!project.paused) list.push(
        { id: `deploy-${project.id}`, group: "Actions", label: `Deploy ${project.name}`, hint: project.desiredBranch ?? undefined, icon: Rocket, keywords, run: () => openPanel({ mode: "deploy", instance: project }) },
        { id: `restart-${project.id}`, group: "Actions", label: `Restart ${project.name}`, icon: RotateCw, keywords, run: () => openPanel({ mode: "restart", instance: project }) },
      );
    }
    for (const { path, label, icon, keywords, sections } of DESTINATIONS) {
      list.push({ id: `page-${path}`, group: "Pages", label, icon, keywords, run: go(path) });
      for (const section of sections ?? []) {
        list.push({
          id: `page-${path}-${section.path}`, group: "Pages", label: section.label, hint: label, icon: section.icon,
          aliases: [`${label} ${section.label}`], keywords: `${section.keywords ?? ""} ${label}`, run: go(`${path}/${section.path}`),
        });
      }
    }
    list.push(
      { id: "restore", group: "Pages", label: "Restore a backup", hint: "Server, Backups", icon: Upload, run: go("/server/backups?backupTab=restore") },
    );
    return list;
  }, [projects, instances, navigate, openPanel]);

  const q = query.trim();
  const sections = useMemo(() => {
    const matched = commands
      .map((command, index) => ({ command, index, score: searchScore({ ...command, boost: GROUP_BOOST[command.group] }, q) }))
      .filter((r): r is { command: Command; index: number; score: number } => r.score !== null);
    const shown = q ? matched : matched.filter(({ command }) => command.group === "Projects" || DESTINATIONS.some(({ path }) => command.id === `page-${path}`));
    const sorted = shown.sort((a, b) => b.score - a.score || a.index - b.index).map(({ command }) => command);
    // The group holding the best match comes first.
    const groups = [...new Set(sorted.map((command) => command.group))];
    return groups.map((group) => ({
      group,
      commands: sorted.filter((command) => command.group === group).slice(0, GROUP_LIMIT[group]),
    }));
  }, [commands, q]);
  const results = sections.flatMap((section) => section.commands);
  const index = Math.min(active, Math.max(0, results.length - 1));
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index, q]);

  function runCommand(command: Command | undefined) {
    if (!command) return;
    setOpen(false);
    command.run();
  }

  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(Math.min(index + 1, Math.max(0, results.length - 1))); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(index - 1, 0)); }
    else if (event.key === "Enter") { event.preventDefault(); runCommand(results[index]); }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.panel} aria-describedby={undefined}
          onOpenAutoFocus={(event) => { event.preventDefault(); inputRef.current?.focus(); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); if (returnFocus.current?.isConnected) returnFocus.current.focus(); }}>
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <div className={styles.inputRow}>
            <Search size={15} />
            <input
              ref={inputRef}
              className={styles.input}
              placeholder="Go to a project or page, or run an action"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
              aria-label="Search"
              aria-controls="command-palette-list"
              aria-activedescendant={results[index] ? `cmd-${results[index].id}` : undefined}
              role="combobox"
              aria-expanded
              spellCheck={false}
              autoComplete="off"
            />
            <Dialog.Close className={styles.close} aria-label="Close search"><X size={16} /></Dialog.Close>
          </div>
          <div className={styles.list} id="command-palette-list" role="listbox" ref={listRef}>
            {results.length === 0 && <div className={styles.empty} role="status">Nothing matches. Try a project, a hostname or a page.</div>}
            {sections.map(({ group, commands: items }) => (
              <div key={group} role="group" aria-label={group}>
                <div className={styles.group} aria-hidden="true">{group}</div>
                {items.map((command) => {
                  const itemIndex = results.indexOf(command);
                  const Icon = command.icon;
                  return (
                    <div
                      key={command.id}
                      id={`cmd-${command.id}`}
                      role="option"
                      aria-selected={itemIndex === index}
                      data-index={itemIndex}
                      className={itemIndex === index ? `${styles.item} ${styles.itemActive}` : styles.item}
                      onMouseMove={() => setActive(itemIndex)}
                      onClick={() => runCommand(command)}
                    >
                      <Icon size={14} />
                      <span className={styles.label}>{command.label}</span>
                      {command.hint && <span className={styles.hint}>{command.hint}</span>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div className={styles.footer}>
            <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
            <span><kbd>Enter</kbd> open</span>
            <span><kbd>Esc</kbd> close</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** For the nav: the shortcut label for this platform. */
export const PALETTE_SHORTCUT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
