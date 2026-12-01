#!/usr/bin/env node
// Run the site check by hand (the integrator, on a site the owner asked about; never in a test):
//
//   node packages/shop-check/src/cli.ts <address> --invite <url> [--html out.html] [--lang es] [--max-pages 25]
//
// Prints the plain-text report; --html also writes the page. --json prints the raw report instead.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { checkSite } from "./check.ts";
import { renderHtml, renderText, type Lang } from "./report.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    invite: { type: "string" },
    html: { type: "string" },
    lang: { type: "string", default: "en" },
    "max-pages": { type: "string", default: "25" },
    json: { type: "boolean", default: false },
  },
});
const address = positionals[0];
if (!address || !values.invite) {
  console.error("usage: cli.ts <address> --invite <url> [--html out.html] [--lang en|es] [--max-pages N] [--json]");
  process.exit(2);
}
const lang: Lang = values.lang === "es" ? "es" : "en";
const report = await checkSite(address, { maxPages: Number(values["max-pages"]) || 25 });
const opts = { inviteUrl: values.invite, lang };
if (values.html) writeFileSync(values.html, renderHtml(report, opts));
console.log(values.json ? JSON.stringify(report, null, 2) : renderText(report, opts));
