import { useEffect, useRef, useState } from "react";
import { NavLink, Link, useNavigate, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queryKeys";
import { HoverCard } from "radix-ui";
import {
  LayoutDashboard, ScrollText, FolderDot, LogOut, Settings as SettingsIcon, Cpu, ChevronLeft, ChevronRight, Loader, BarChart2, Star, Menu, Search, Server,
} from "lucide-react";
import { api, markSignedOut } from "../api/client";
import { useSocket } from "../context/SocketContext";
import { useSystem } from "../context/SystemContext";
import { cn } from "../lib/utils";
import { HOST_SECTIONS } from "../lib/hostSections";
import { projectStatus, projectStatusLabel, type ProjectStatusKind } from "../lib/projectStatus";
import { useLocalTelemetry } from "../hooks/useLocalTelemetry";
import { StackPortBrand } from "../logo/StackPortBrand";
import styles from "./Nav.module.scss";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { ActionsPanel, useRunningActions } from "./RunningActions";
import { ConnectionRow, HostPanel, StatusStrip } from "./StatusStrip";
import { openCommandPalette, PALETTE_SHORTCUT } from "./CommandPalette";
import type { PeerState, PeerTarget, ProjectView, SystemData } from "../api/types";
import { usePeers } from "../lib/usePeers";
import { PEER_STATE } from "../lib/peerState";

// Keep in sync with $submenu-open-delay in Nav.module.scss: the trigger's
// hover sweep is timed to this, so the submenu wipe starts exactly when the
// sweep reaches the sidebar's edge.
const SUBMENU_OPEN_DELAY_MS = 500;

type TriState = boolean | null;


function dockerHasRunning(docker: SystemData["docker"]): boolean {
  const containers = [...docker.stacks.flatMap((stack) => stack.containers), ...docker.standalone];
  return containers.some((c) => c.state === "running");
}

function tabIconClass(state: TriState): string {
  return state === null ? styles.tabIconUnknown : state ? styles.tabIconOk : styles.tabIconFail;
}

function squircleClass(status: ProjectStatusKind): string {
  if (status === "ready") return styles.squircleReady;
  if (status === "down") return styles.squircleDown;
  if (status === "problem") return styles.squircleProblem;
  if (status === "paused") return styles.squirclePaused;
  return styles.squircleNotDeployed;
}

function SystemSubmenu({ system }: { system: SystemData | null }) {
  const states: Record<string, TriState> = {
    nginx: system ? !!system.nginx.available && !!system.nginx.active : null,
    docker: system ? !!system.docker.available && dockerHasRunning(system.docker) : null,
    certbot: system ? !!system.certbot.available : null,
  };

  return (
    <>
      <div className={styles.submenuHeader}>Host</div>
      <div className={styles.submenuList}>
        {HOST_SECTIONS.map(({ tab, label, icon: Icon }) => (
          <Link key={tab} to={`/host/${tab}`} className={styles.submenuItem}>
            <Icon size={14} className={tabIconClass(states[tab])} />
            <span className={styles.submenuItemLabel}>{label}</span>
          </Link>
        ))}
      </div>
    </>
  );
}

function peerSquircle(state: PeerState): string {
  if (state === "online") return styles.squircleReady;
  if (state === "offline") return styles.squircleDown;
  if (state === "unknown") return styles.squircleNotDeployed;
  return styles.squircleProblem;
}

function PeersSubmenu({ peers }: { peers: PeerTarget[] }) {
  return (
    <>
      <div className={styles.submenuHeader}>Instances</div>
      <div className={styles.submenuList}>
        {peers.map((peer) => (
          <Link key={peer.id} to={`/peers/${peer.id}`} className={styles.submenuItem}>
            <span className={cn(styles.squircle, peerSquircle(peer.status.state))} title={PEER_STATE[peer.status.state]?.label} />
            <span className={styles.submenuItemLabel}>{peer.name}</span>
            {peer.status.state !== "online" && <span className={styles.submenuBadge}>{PEER_STATE[peer.status.state]?.label}</span>}
            {peer.status.state === "online" && peer.summary && peer.summary.alerts.total > 0 && <span className={styles.submenuBadge} title="Alerts">{peer.summary.alerts.total}</span>}
          </Link>
        ))}
      </div>
      <div className={styles.submenuFooter}>
        <Link to="/fleet" className={styles.submenuFooterLink}>Instance overview</Link>
        <Link to="/settings/peers" className={styles.submenuFooterLink}>Manage peers</Link>
      </div>
    </>
  );
}

function ProjectsSubmenu({ projects }: { projects: ProjectView[] | null }) {
  const telemetry = useLocalTelemetry();
  const groups = [...new Set((projects ?? []).map(project => project.groupName).filter((name): name is string => !!name))].sort((a, b) => a.localeCompare(b));
  const renderProject = (project: ProjectView) => {
    const status = projectStatus(project.instances, (id) => telemetry.projects.get(id)?.displayState);
    return (
      <Link key={project.id} to={`/projects/${project.id}`} className={styles.submenuItem}>
        <span
          className={cn(styles.squircle, squircleClass(status))}
          title={projectStatusLabel(status)}
        />
        {project.favorite && (
          <Star size={11} fill="currentColor" style={{ color: "var(--brand)", flexShrink: 0 }} />
        )}
        <span className={styles.submenuItemLabel}>{project.name}</span>
        {project.instances.length > 1 && <span className={styles.submenuBadge}>{project.instances.length}</span>}
        {project.instances.length > 0 && project.instances.every((instance) => instance.paused) && <span className={styles.submenuBadge}>Paused</span>}
      </Link>
    );
  };

  return (
    <>
      <div className={styles.submenuHeader}>Projects</div>
      {projects === null ? (
        <div className={styles.submenuEmpty}>
          <Loader size={14} className="spin" />
        </div>
      ) : projects.length === 0 ? (
        <div className={styles.submenuEmpty}>No projects yet.</div>
      ) : (
        <div className={cn(styles.submenuList, styles.submenuScroll)}>
          {(projects.filter(project => !project.groupName)).map(renderProject)}
          {groups.map(group => {
            const members = projects.filter(project => project.groupName === group);
            return <details key={group} className={styles.projectGroup} open>
              <summary className={styles.submenuItem}>
                <ChevronRight size={12} /><span className={styles.submenuItemLabel}>{group}</span>
                <span className={styles.submenuBadge}>{members.length}</span>
              </summary>
              <div className={styles.projectGroupItems}>{members.map(renderProject)}</div>
            </details>;
          })}
        </div>
      )}
      <div className={styles.submenuFooter}>
        <Link to="/projects" className={styles.submenuFooterLink}>View all projects</Link>
      </div>
    </>
  );
}

export default function Nav() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const { disconnect } = useSocket();
  const { system, projects } = useSystem();
  const running = useRunningActions();
  const peers = usePeers().data?.controlling ?? [];
  const peersActive = location.pathname.startsWith("/peers") || location.pathname === "/fleet";
  const peerAlerts = peers.reduce((sum, peer) => sum + (peer.status.state === "online" ? peer.summary?.alerts.total ?? 0 : 0), 0);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const searchFromMore = useRef(false);
  const moreActive = peersActive || location.pathname === "/logs" || location.pathname.startsWith("/settings");
  const [expanded, setExpanded] = useState(() => {
    return localStorage.getItem("sidebar-expanded") === "true";
  });

  const projectsActive = /^\/(projects|instances)(\/|$)/.test(location.pathname);
  const systemActive = location.pathname.startsWith("/host");

  useEffect(() => {
    localStorage.setItem("sidebar-expanded", String(expanded));
  }, [expanded]);

  function logout() {
    void api.logout()
      .catch(() => {})
      .finally(() => {
        markSignedOut();
        queryClient.removeQueries({ queryKey: queryKeys.localStatus, exact: true });
        disconnect();
        navigate("/");
      });
  }

  const mobileLink = ({ isActive }: { isActive: boolean }) => cn(styles.mobileLink, isActive && styles.mobileLinkActive);

  return (
    <>
    <nav className={cn(styles.nav, expanded && styles.expanded)}>
      <button
        type="button"
        className={styles.edgeToggle}
        onClick={() => setExpanded((v) => !v)}
        aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
      >
        {expanded ? <ChevronLeft size={11} /> : <ChevronRight size={11} />}
      </button>

      <div className={styles.navHeader}>
        <StackPortBrand
          className={styles.navBrand}
          iconClassName={styles.brandLogo}
          wordmarkClassName={styles.brandText}
          iconSize={22}
          title="STACKPORT VPS Manager"
        />
      </div>

      <div className={styles.navLinks}>
        <button
          type="button"
          className={styles.navLink}
          title={`Search (${PALETTE_SHORTCUT})`}
          onClick={(event) => openCommandPalette(event.currentTarget)}
        >
          <Search size={16} />
          <span className={styles.linkText}>Search</span>
          <kbd className={styles.navKbd}>{PALETTE_SHORTCUT}</kbd>
        </button>
        <NavLink
          to="/home"
          title="Home"
          className={({ isActive }) => cn(styles.navLink, isActive && styles.active)}
        >
          <LayoutDashboard size={16} />
          <span className={styles.linkText}>Home</span>
        </NavLink>
        <HoverCard.Root openDelay={SUBMENU_OPEN_DELAY_MS} closeDelay={150}>
          <HoverCard.Trigger asChild>
            <NavLink
              to="/projects"
              title="Projects"
              className={cn(styles.navLink, styles.hasSubmenu, projectsActive && styles.active)}
            >
              <FolderDot size={16} />
              <span className={styles.linkText}>Projects</span>
            </NavLink>
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <HoverCard.Content
              side="right"
              align="start"
              sideOffset={0}
              collisionPadding={8}
              className={styles.submenu}
            >
              <ProjectsSubmenu projects={projects} />
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard.Root>

        <HoverCard.Root openDelay={SUBMENU_OPEN_DELAY_MS} closeDelay={150}>
          <HoverCard.Trigger asChild>
            <NavLink
              to="/host"
              title="Host"
              className={cn(styles.navLink, styles.hasSubmenu, systemActive && styles.active)}
            >
              <Cpu size={16} />
              <span className={styles.linkText}>Host</span>
            </NavLink>
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <HoverCard.Content
              side="right"
              align="start"
              sideOffset={0}
              collisionPadding={8}
              className={styles.submenu}
            >
              <SystemSubmenu system={system} />
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard.Root>

        <HoverCard.Root openDelay={SUBMENU_OPEN_DELAY_MS} closeDelay={150}>
          <HoverCard.Trigger asChild>
            <NavLink
              to="/fleet"
              title="Instances"
              className={cn(styles.navLink, styles.hasSubmenu, peersActive && styles.active)}
            >
              <Server size={16} />
              <span className={styles.linkText}>Instances</span>
              {peerAlerts > 0 && <span className={styles.submenuBadge} title="Alerts on peers">{peerAlerts}</span>}
            </NavLink>
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <HoverCard.Content side="right" align="start" sideOffset={0} collisionPadding={8} className={styles.submenu}>
              <PeersSubmenu peers={peers} />
            </HoverCard.Content>
          </HoverCard.Portal>
        </HoverCard.Root>

        <NavLink
          to="/logs"
          title="Audit log"
          className={({ isActive }) => cn(styles.navLink, isActive && styles.active)}
        >
          <ScrollText size={16} />
          <span className={styles.linkText}>Audit log</span>
        </NavLink>
        <NavLink
          to="/insights"
          title="Insights"
          className={({ isActive }) => cn(styles.navLink, isActive && styles.active)}
        >
          <BarChart2 size={16} />
          <span className={styles.linkText}>Insights</span>
        </NavLink>
        <NavLink
          to="/settings"
          title="Settings"
          className={({ isActive }) => cn(styles.navLink, isActive && styles.active)}
        >
          <SettingsIcon size={16} />
          <span className={styles.linkText}>Settings</span>
        </NavLink>
      </div>

      <div className={styles.navFooter}>
        <StatusStrip />
        <button
          className={cn(styles.navLink, styles.logoutBtn)}
          title="Logout"
          onClick={logout}
        >
          <LogOut size={16} />
          <span className={styles.linkText}>Logout</span>
        </button>
      </div>
    </nav>

    {/* Phones: the sidebar becomes a bottom bar with the busiest pages and a More menu. */}
    <nav className={styles.mobileBar} aria-label="Main">
      <NavLink to="/home" className={mobileLink}><LayoutDashboard size={18} /><span>Home</span></NavLink>
      <Link to="/projects" className={mobileLink({ isActive: projectsActive })} aria-current={projectsActive ? "page" : undefined}><FolderDot size={18} /><span>Projects</span></Link>
      <NavLink to="/host" className={mobileLink}><Cpu size={18} /><span>Host</span></NavLink>
      <NavLink to="/insights" className={mobileLink}><BarChart2 size={18} /><span>Insights</span></NavLink>
      <Popover open={moreOpen} onOpenChange={setMoreOpen}>
        <PopoverTrigger asChild>
          <button ref={moreTrigger} type="button" className={cn(styles.mobileLink, (moreOpen || moreActive) && styles.mobileLinkActive)} aria-label="More pages">
            <span className={styles.mobileIconWrap}>
              {running.length > 0 ? <Loader size={18} className="spin" /> : <Menu size={18} />}
              {running.length > 0 && <span className={styles.mobileBadge}>{running.length}</span>}
            </span>
            <span>More</span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className={styles.moreMenu} onCloseAutoFocus={(event) => {
          if (!searchFromMore.current) return;
          searchFromMore.current = false;
          event.preventDefault();
          if (moreTrigger.current) openCommandPalette(moreTrigger.current);
        }}>
          <button type="button" className={styles.submenuItem} onClick={() => { searchFromMore.current = true; setMoreOpen(false); }}>
            <Search size={15} />
            <span className={styles.submenuItemLabel}>Search</span>
          </button>
          <div className={styles.moreSeparator} />
          <ActionsPanel onNavigate={() => setMoreOpen(false)} />
          <div className={styles.moreSeparator} />
          <HostPanel onNavigate={() => setMoreOpen(false)} />
          <div className={styles.moreSeparator} />
          {peers.map((peer) => (
            <NavLink key={peer.id} to={`/peers/${peer.id}`} className={({ isActive }) => cn(styles.submenuItem, isActive && styles.moreItemActive)} onClick={() => setMoreOpen(false)}>
              <span className={cn(styles.squircle, peerSquircle(peer.status.state))} />
              <span className={styles.submenuItemLabel}>{peer.name}</span>
            </NavLink>
          ))}
          <NavLink to="/fleet" className={({ isActive }) => cn(styles.submenuItem, isActive && styles.moreItemActive)} onClick={() => setMoreOpen(false)}><Server size={15} /><span className={styles.submenuItemLabel}>Instances</span></NavLink>
          <div className={styles.moreSeparator} />
          {([
            ["/logs", "Audit log", ScrollText],
            ["/settings", "Settings", SettingsIcon],
          ] as const).map(([to, label, Icon]) => (
            <NavLink key={to} to={to} className={({ isActive }) => cn(styles.submenuItem, isActive && styles.moreItemActive)} onClick={() => setMoreOpen(false)}>
              <Icon size={15} />
              <span className={styles.submenuItemLabel}>{label}</span>
            </NavLink>
          ))}
          <div className={styles.moreSeparator} />
          <div className={styles.moreFooter}>
            <ConnectionRow inMenu />
            <button type="button" className={styles.submenuItem} onClick={logout}>
              <LogOut size={15} />
              <span className={styles.submenuItemLabel}>Logout</span>
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </nav>
    </>
  );
}
