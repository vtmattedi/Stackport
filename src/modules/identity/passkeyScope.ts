import { getDomain } from "tldts";
import { config } from "../../config/env";
import { DOMAIN_RE } from "../ingress/domainName";
import { getNginxAppConfig } from "../ingress/nginx/appConfig";

export interface PasskeyScope {
  origin: string;
  rpId: string;
}

export function parsePasskeyScope(origin: string, configuredRpId: string): PasskeyScope | null {
  if (!URL.canParse(origin)) return null;
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    return null;
  }

  const rpId = configuredRpId || url.hostname;
  if (url.hostname === "localhost") return rpId === "localhost" ? { origin, rpId } : null;
  if (!DOMAIN_RE.test(rpId) || !getDomain(rpId, { allowPrivateDomains: true })) return null;
  if (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`)) return null;
  return { origin, rpId };
}

export function getPasskeyScope(): PasskeyScope | null {
  if (config.passkeyOrigin) return parsePasskeyScope(config.passkeyOrigin, config.passkeyRpId);
  const app = getNginxAppConfig();
  return app.enabled && app.useSsl ? parsePasskeyScope(`https://${app.domain}`, config.passkeyRpId) : null;
}
