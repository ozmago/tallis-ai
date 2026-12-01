// offerConnection (connections lane, decision 21): when a job needs the customer's own site and the platform that
// holds that data is not connected, the agent asks the cell to show a "Connect WordPress" or "Connect WooCommerce"
// card under its answer, with "Not now". The card is the customer's choice: nothing connects, opens or waits until
// they tap it. The model names the platform from the tool's enum; nothing matches words in the request. Offered
// only for jobs with no targets (like siteRead), and only while the cell has a platform it can offer (it can
// connect it, it is not connected, and the customer did not say "Not now" to it). browser-default lane (BUG OZ1): any
// other platform is the browser's, never "Tallis cannot connect it".
import type { ToolDef } from "../model.ts";

// google-connect lane: "account", the customer's calendar and the files they pick for Tallis (one connection).
// mcp-client lane: "app:<id>", an app on the curated list (packages/agent/src/connectors/apps.json); the cell names it.
export type ConnectionService = "wordpress" | "woocommerce" | "account" | `app:${string}`;
export const CONNECTION_SERVICES: readonly ConnectionService[] = ["wordpress", "woocommerce", "account"];
const APP_SERVICE = /^app:[a-z0-9][a-z0-9-]{0,47}$/;
export const isConnectionService = (s: unknown): s is ConnectionService =>
  typeof s === "string" && ((CONNECTION_SERVICES as readonly string[]).includes(s) || APP_SERVICE.test(s));

export interface SiteOffer {
  services(): ConnectionService[];                // the platforms offerable now
  offer(o: { service: ConnectionService; runId: string; jobId: string }): boolean; // false: not offerable now
  // mcp-client lane: an app's name and what it holds, from the curated list (data), for the tool's description.
  describe?(service: ConnectionService): { name: string; about: string } | null;
}

const WHAT: Record<"wordpress" | "woocommerce" | "account", string> = {
  wordpress: "wordpress = the customer's WordPress site: its posts and pages, drafts, scheduled posts and comments waiting for approval",
  woocommerce: "woocommerce = the customer's WooCommerce shop (on WordPress): orders, products and stock, reviews, coupons and sales",
  account: "account = the customer's own calendar and the files they pick for Tallis (one connection)",
};

export function offerToolDef(services: readonly ConnectionService[], describe: SiteOffer["describe"] = undefined): ToolDef {
  const what = (s: ConnectionService) => {
    if (!s.startsWith("app:")) return WHAT[s as keyof typeof WHAT];
    const d = describe?.(s);
    return `${s} = the customer's ${d?.name ?? s.slice(4)} app${d?.about ? `: ${d.about}` : ""}`;
  };
  return {
    name: "offerConnection",
    replay: "safe",                // the cell shows one card per job and platform, so a replay adds nothing
    description:
      "Ask the customer to connect their own website, shop, calendar or app when the job needs data only it holds and it is not connected. " +
      `Platforms: ${services.map(what).join("; ")}. ` +
      "Use it at most once per platform in a job, and only when the customer's request is about their own site, shop, calendar, files or app. Do not use it for other websites or when the customer did not ask about their own site. For a site, shop or app on no platform here, do not use it and never say Tallis cannot connect it: open its web version in your browser (needBrowser with its address as site, when you have it), else read its public pages with webFetch. " +
      "It shows a Connect card with a Not now button under your answer; it does not wait. Answer now with what you have, and say in one sentence what connecting it would let you read. Returns whether the card was shown.",
    parameters: {
      type: "object",
      properties: { service: { type: "string", enum: [...services], description: "The platform that holds the data the job needs." } },
      required: ["service"],
      additionalProperties: false,
    },
  };
}
