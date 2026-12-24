/**
 * Where every page that moved lives now. Old addresses stay in bookmarks, installed
 * phones, browser notifications already delivered and GitHub App registrations, so they
 * keep working. Kept free of React so the API test job can check it.
 */

/** A rule gives the new path; its own query is merged over the one in the old address. */
type Rule = string | ((params: URLSearchParams) => string);

const RULES: Record<string, Rule> = {
  "/home": "/overview",
  "/logs": (params) => {
    // Its separate fields became one search.
    const words = [params.get("q"), params.get("target"), params.get("actor"), params.get("action")].find(Boolean);
    for (const name of ["target", "actor", "action", "range", "page", "pageSize"]) params.delete(name);
    if (words) params.set("q", words);
    return "/activity";
  },
  "/fleet": "/settings/servers",
  "/credentials": "/settings/credentials",
  "/integrations": "/settings/credentials",
  "/vps": "/server/health",
  "/hardware": "/server/health",
  "/infrastructure": "/server/health",
  "/metrics": "/traffic/overview",

  "/insights": "/traffic/overview",
  "/insights/overview": "/traffic/overview",
  "/insights/traffic": "/traffic/overview",
  "/insights/requests": "/traffic/requests",
  "/insights/anomalies": "/traffic/anomalies",
  "/insights/resources": "/server/health#usage",

  "/host": (params) => {
    const tab = params.get("tab");
    params.delete("tab");
    if (tab === "github") return "/settings/git?view=triggers";
    const rule = tab ? RULES[`/host/${tab}`] : undefined;
    return typeof rule === "function" ? rule(params) : rule ?? "/server/health";
  },
  "/host/hardware": "/server/health",
  "/host/docker": (params) => {
    const storage = params.get("view") === "storage";
    params.delete("view");
    return storage ? "/server/storage" : "/server/containers";
  },
  "/host/networks": "/server/network",
  "/host/nginx": (params) => {
    const config = params.get("view") === "config";
    params.delete("view");
    return config ? "/domains/proxy" : "/domains/hostnames";
  },
  "/host/certbot": "/domains/hostnames",
  "/host/maintenance": "/server/updates",
  "/host/power": "/server/updates#power",

  "/settings/general": "/server/updates",
  "/settings/infrastructure": "/server/updates",
  "/settings/access": "/domains/console",
  "/settings/github": "/settings/git",
  "/settings/deploy-triggers": "/settings/git?view=triggers",
  "/settings/domains": (params) => {
    const tab = params.get("domainTab");
    params.delete("domainTab");
    return tab === "dns" ? "/domains/base" : tab === "hostinger" ? "/settings/credentials#hostinger" : "/domains/hostnames";
  },
  "/settings/protections": "/settings/defaults",
  "/settings/hardening": "/settings/defaults",
  "/settings/enforcement": "/settings/defaults?view=projects",
  "/settings/hostinger": "/settings/credentials#hostinger",
  "/settings/mcp": "/settings/api",
  "/settings/live-status": "/settings/api?view=live",
  "/settings/peers": "/settings/servers",
  "/settings/backup": "/server/backups",
  "/settings/storage": "/server/storage",
  "/settings/maintenance": "/server/storage",
  "/settings/encryption": "/settings/account?view=encryption",
};

/** The current address of a page that moved, or null when the path was never one of ours. */
export function legacyTarget(pathname: string, search = "", hash = ""): string | null {
  // /system was renamed Host before Host was split up.
  const path = pathname.replace(/\/+$/, "").replace(/^\/system(?=\/|$)/, "/host");
  const params = new URLSearchParams(search);
  const rule = RULES[path] ?? (path.startsWith("/infrastructure/") ? RULES["/infrastructure"]
    : /^\/(host|insights)\//.test(path) ? RULES[path.slice(0, path.indexOf("/", 1))] : undefined);
  if (rule === undefined) return null;

  const target = new URL(typeof rule === "function" ? rule(params) : rule, "https://stackport.invalid");
  // What the new address needs wins over a leftover of the same name.
  target.searchParams.forEach((value, key) => params.set(key, value));
  const query = params.toString();
  return `${target.pathname}${query ? `?${query}` : ""}${hash || target.hash}`;
}
