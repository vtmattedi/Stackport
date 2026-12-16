import { SlidersHorizontal, GitBranch, Bell, KeyRound, ShieldCheck, Shield, Plug, Globe, Radio, Link2, Archive } from "lucide-react";

export const SETTINGS_SECTIONS = [
  { path: "general", label: "Updates", icon: SlidersHorizontal, group: "Instance", description: "Installed version, release channel and update activity." },
  { path: "account", label: "Account", icon: KeyRound, group: "Instance", description: "Administrator password, passkeys and encryption key rotation." },
  { path: "access", label: "Instance access", icon: Globe, group: "Instance", description: "Manage the address and HTTPS certificate used to open the Stackport console." },
  { path: "notifications", label: "Notifications", icon: Bell, group: "Instance", description: "Email and browser push alerts, event preferences, registered browsers and delivery history." },
  { path: "github", label: "Source control", icon: GitBranch, group: "Deploy", description: "GitHub connection, deploy triggers, and delivery history." },
  { path: "domains", label: "Domains", icon: Globe, group: "Deploy", description: "Manage base domains, project hostnames, DNS zones, and approvals." },
  { path: "protections", label: "Protections", icon: Shield, group: "Deploy", description: "The limits protected projects give their containers, and which projects still lack the Compose policy, managed volumes or hardened defaults." },
  { path: "hostinger", label: "Hostinger", icon: Plug, group: "Integrations", description: "Connect a vault credential for domain tools and choose a VPS to monitor." },
  { path: "credentials", label: "Credentials", icon: ShieldCheck, group: "Integrations", description: "GitHub tokens, API keys and webhook secrets, stored encrypted." },
  { path: "mcp", label: "MCP", icon: KeyRound, group: "Integrations", description: "The tools Claude and other clients get, and the tokens that unlock them." },
  { path: "peers", label: "Peers", icon: Link2, group: "Integrations", description: "Other Stackport installations: let one control this instance, or control another from here. Pairing is explicit, one-way and revocable." },
  { path: "live-status", label: "Live status", icon: Radio, group: "Integrations", description: "A secured WebSocket that streams host metrics, project status, running actions and alerts to an adapter you run." },
  { path: "backup", label: "Backup & recovery", icon: Archive, group: "Recovery", description: "Check backup status, set up schedules and offsite copies, and restore from an encrypted archive." },
] as const;
