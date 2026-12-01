// A handoff is only a link, never a request to the store. Accept token-free canonical destinations;
// opaque checkout sessions, query strings and fragments are deliberately not shared.
import { siteKeyOf } from "@tallis/browser";
import { checkConnectorUrl } from "../connectors/fetch.ts";
import { isBlockedHostnameOrIp } from "../web/openclaw/ssrf.ts";
export function checkoutLink(raw: unknown, endpoint: string, fixture = false): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const url = checkConnectorUrl(raw, fixture);
    const base = checkConnectorUrl(endpoint, fixture);
    const local = fixture && url.protocol === "http:" && url.origin === base.origin;
    if (!local && (url.protocol !== "https:" || isBlockedHostnameOrIp(url.hostname))) return null;
    if (siteKeyOf(url.href) !== siteKeyOf(base.href)) return null;
    if (url.search || url.hash || /[?#]/.test(raw)) return null;
    if (!/^\/(?:checkout|cart)\/?$/.test(url.pathname) && !/^\/cart\/[0-9]+:[1-9][0-9]*(?:,[0-9]+:[1-9][0-9]*)*\/?$/.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}
export const checkoutAnswer = (url: string) => `Checkout: ${url}\n\nYou pay on the store's page.`;
