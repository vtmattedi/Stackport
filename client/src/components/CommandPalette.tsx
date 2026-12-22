import { useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Dialog } from "radix-ui";
import {
  LayoutDashboard, BarChart2, FolderDot, Globe, History, KeyRound, Network, Rocket, ScrollText, Search, Server, SlidersHorizontal, Upload, X,
} from "lucide-react";
import { useSystem } from "../context/SystemContext";
import { SETTINGS_SECTIONS } from "../lib/settingsSections";
import { HOST_SECTIONS } from "../lib/hostSections";
import { useDeployWithPreview } from "./RevisionPreview";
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

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

function score(command: Command, query: string): number | null {
  if (!query) return 0;
  const label = normalize(command.label);
  const names = [label, ...(command.aliases ?? []).map(normalize)];
  const haystack = normalize([label, command.hint, command.keywords, ...(command.aliases ?? [])].filter(Boolean).join(" "));
  if (names.includes(query)) return command.group === "Pages" ? 100 : 90;
  if (names.some((name) => name.startsWith(query))) return command.group === "Projects" ? 80 : 75;
  if (haystack.includes(` ${query}`) || haystack.includes(`/${query}`)) return 55;
  if (haystack.includes(query)) return 40;
  const terms = query.split(" ");
  if (terms.length > 1) return terms.every((term) => haystack.includes(term)) ? 35 : null;
  if (query.length < 3) return null;
  let at = 0;
  for (const ch of query) {
    at = haystack.indexOf(ch, at);
    if (at === -1) return null;
    at++;
  }
  return 1;
}

const GROUP_LIMIT: Record<Command["group"], number> = { Pages: 10, Projects: 24, "Project sections": 20, Actions: 8 };

const PROJECT_TABS = [
  { tab: "deploys", label: "deployments", icon: History },
  { tab: "environment", label: "environment", icon: KeyRound },
  { tab: "domains", label: "HTTP hostnames", icon: Globe },
  { tab: "tcp", label: "public TCP", icon: Network },
  { tab: "settings", label: "settings", icon: SlidersHorizontal },
] as const;

/** Cmd/Ctrl-K: jump to a page, project or project tab, or deploy a project. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { projects, instances } = useSystem();
  const deployWithPreview = useDeployWithPreview();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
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
        icon: FolderDot, keywords, aliases: project.githubRepo ? [project.githubRepo] : undefined, run: go(`/instances/${project.id}/overview`),
      });
      for (const { tab, label, icon } of PROJECT_TABS) {
        list.push({
          id: `project-${project.id}-${tab}`, group: "Project sections", label, hint: project.name,
          icon, aliases: [`${project.name} ${label}`, ...(tab === "domains" ? ["domains", `${project.name} domains`] : [])], keywords, run: go(`/instances/${project.id}/${tab}`),
        });
      }
      if (project.githubRepo && !project.paused && project.desiredBranch) {
        list.push({
          id: `deploy-${project.id}`, group: "Actions", label: `Deploy ${project.name}`, hint: project.desiredBranch,
          icon: Rocket, keywords, run: () => {
            navigate(`/instances/${project.id}/deploys`);
            void deployWithPreview(project);
          },
        });
      }
    }
    list.push(
      { id: "home", group: "Pages", label: "Home", icon: LayoutDashboard, keywords: "dashboard overview status problems groups", run: go("/home") },
      { id: "projects", group: "Pages", label: "Projects", icon: FolderDot, run: go("/projects") },
      { id: "instances", group: "Pages", label: "Instances", icon: Server, aliases: ["fleet", "all instances"], run: go("/fleet") },
      ...HOST_SECTIONS.map(({ tab, label, icon }): Command => ({
        id: `host-${tab}`, group: "Pages", label: `Host: ${label}`, aliases: [label], icon, keywords: "system", run: go(`/host/${tab}`),
      })),
      { id: "logs", group: "Pages", label: "Audit log", hint: "Configuration and workload changes", aliases: ["audit", "logs", "audit logs"], icon: ScrollText, run: go("/logs") },
      { id: "insights", group: "Pages", label: "Insights", icon: BarChart2, keywords: "metrics traffic", run: go("/insights") },
      { id: "dns-approvals", group: "Pages", label: "DNS approvals", hint: "Settings · Domains", aliases: ["dns", "approve dns", "dns changes"], icon: Globe, run: go("/settings/domains?domainTab=dns") },
      { id: "restore", group: "Pages", label: "Restore", hint: "Settings · Backup & recovery", aliases: ["restore backup", "restore instance"], icon: Upload, run: go("/settings/backup?backupTab=restore") },
      ...SETTINGS_SECTIONS.map(({ path, label, icon }): Command => ({
        id: `settings-${path}`, group: "Pages", label, aliases: [`settings ${label}`, `settings: ${label}`], hint: "Settings", icon, run: go(`/settings/${path}`),
      })),
    );
    return list;
  }, [projects, instances, navigate, deployWithPreview]);

  const q = normalize(query);
  const sections = useMemo(() => {
    const matched = commands
      .map((command, index) => ({ command, index, score: score(command, q) }))
      .filter((r): r is { command: Command; index: number; score: number } => r.score !== null);
    const shown = q ? matched : matched.filter(({ command }) => command.group === "Pages" || command.group === "Projects");
    const sorted = shown.sort((a, b) => b.score - a.score || a.index - b.index).map(({ command }) => command);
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
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className={styles.inputRow}>
            <Search size={15} />
            <input
              ref={inputRef}
              className={styles.input}
              placeholder="Jump to a page or project, or deploy…"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
              aria-label="Search commands"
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
            {results.length === 0 && <div className={styles.empty} role="status">No matches.</div>}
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
