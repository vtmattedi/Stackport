import {
  Activity, Archive, BarChart2, Bell, Box, FolderDot, Gauge, GitBranch, Globe, HardDrive, KeyRound, LayoutDashboard, Link2, Network,
  Plug, RefreshCw, ScrollText, Server, Settings, Shield, ShieldAlert, ShieldCheck, SlidersHorizontal, Waypoints, type LucideIcon,
} from "lucide-react";

export interface Section {
  path: string;
  label: string;
  icon: LucideIcon;
  description?: string;
  /** Other words people search for. */
  keywords?: string;
}

export interface Destination {
  path: string;
  label: string;
  icon: LucideIcon;
  keywords?: string;
  sections?: readonly Section[];
}

export const DOMAIN_SECTIONS: readonly Section[] = [
  { path: "hostnames", label: "Hostnames", icon: Globe, keywords: "certificates certbot ssl https nginx routes" },
  { path: "base", label: "Domains and DNS", icon: Waypoints, keywords: "base managed domains default availability approvals zones records hostinger" },
  { path: "console", label: "This console", icon: LayoutDashboard, keywords: "instance access address stackport hostname" },
  { path: "proxy", label: "Proxy", icon: SlidersHorizontal, keywords: "nginx config reload" },
];

export const TRAFFIC_SECTIONS: readonly Section[] = [
  { path: "overview", label: "Overview", icon: BarChart2, keywords: "insights metrics hostnames bandwidth visitors latency" },
  { path: "requests", label: "Requests", icon: ScrollText, keywords: "access log nginx" },
  { path: "anomalies", label: "Anomalies", icon: ShieldAlert, keywords: "attacks scanners suspicious" },
];

export const ACTIVITY_SECTIONS: readonly Section[] = [
  { path: "timeline", label: "Everything", icon: Activity, keywords: "audit log history deploys sign-ins changes" },
  { path: "github", label: "From GitHub", icon: GitBranch, keywords: "webhook deliveries replay pushes" },
  { path: "notifications", label: "Sent notifications", icon: Bell, keywords: "email push delivery history" },
];

export const SERVER_SECTIONS: readonly Section[] = [
  { path: "health", label: "Health", icon: Gauge, keywords: "hardware cpu memory disk load resources usage" },
  { path: "containers", label: "Containers", icon: Box, keywords: "docker stacks compose" },
  { path: "network", label: "Network", icon: Network, keywords: "docker networks map subnets" },
  { path: "storage", label: "Storage", icon: HardDrive, keywords: "docker disk images prune cleanup" },
  { path: "backups", label: "Backups", icon: Archive, keywords: "restore recovery schedules destinations archives" },
  { path: "updates", label: "Updates and power", icon: RefreshCw, keywords: "maintenance version release reboot restart" },
];

export const SETTINGS_SECTIONS: readonly Section[] = [
  { path: "notifications", label: "Notifications", icon: Bell, description: "How Stackport reaches you, and about what.", keywords: "email push alerts" },
  { path: "account", label: "Account and security", icon: KeyRound, description: "Your password, passkeys and the key that encrypts stored secrets.", keywords: "passkeys encryption rotation" },
  { path: "git", label: "Git", icon: GitBranch, description: "The GitHub connection, and how pushes start deploys.", keywords: "github source control deploy triggers webhooks poller" },
  { path: "defaults", label: "Project defaults", icon: Shield, description: "The limits protected projects give their containers, and which projects still lack a protection.", keywords: "protections hardening enforcement" },
  { path: "credentials", label: "Credentials and providers", icon: ShieldCheck, description: "Tokens and keys, stored encrypted, and the services that use them.", keywords: "tokens api keys secrets hostinger" },
  { path: "api", label: "API, MCP and live status", icon: Plug, description: "What Claude and other clients can do here, and the live status stream.", keywords: "mcp websocket tokens claude codex" },
  { path: "servers", label: "Paired servers", icon: Link2, description: "Other Stackport servers: what they report, and which server may control which. Pairing is one-way and can be revoked.", keywords: "peers fleet instances" },
];

/** The seven places in Stackport, in the order the sidebar lists them. */
export const DESTINATIONS: readonly Destination[] = [
  { path: "/overview", label: "Overview", icon: LayoutDashboard, keywords: "home dashboard status problems" },
  { path: "/projects", label: "Projects", icon: FolderDot },
  { path: "/domains", label: "Domains", icon: Globe, sections: DOMAIN_SECTIONS },
  { path: "/traffic", label: "Traffic", icon: BarChart2, keywords: "insights", sections: TRAFFIC_SECTIONS },
  { path: "/activity", label: "Activity", icon: Activity, keywords: "audit log history", sections: ACTIVITY_SECTIONS },
  { path: "/server", label: "Server", icon: Server, keywords: "host", sections: SERVER_SECTIONS },
  { path: "/settings", label: "Settings", icon: Settings, sections: SETTINGS_SECTIONS },
];

/** Which sidebar item a page belongs to. Instance and paired-server project pages are Projects. */
export function destinationFor(pathname: string): Destination | undefined {
  if (/^\/(instances|peers)(\/|$)/.test(pathname)) return DESTINATIONS[1];
  return DESTINATIONS.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`));
}
