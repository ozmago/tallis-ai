import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const MIMES = Object.freeze({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" });
// phone-swipe: the "Add to Home screen" files (public/), the same for every cell. Listed by name: nothing else is copied.
const INSTALL_FILES = Object.freeze({
  "manifest.webmanifest": "application/manifest+json",
  "assets/icon-192.png": "image/png",
  "assets/badge-192.png": "image/png",
  "assets/icon-512.png": "image/png",
  "assets/apple-touch-icon.png": "image/png",
  // push notifications (7q): the service worker that shows pings; served with Service-Worker-Allowed: / by the cell.
  "assets/sw.js": "text/javascript; charset=utf-8",
  // bug-install-banner-covers-chat: the classic <head> script that keeps Chrome's install banner off the chat.
  "assets/install-early.js": "text/javascript; charset=utf-8",
});

function closedAssetManifest() {
  return {
    name: "tallis-closed-asset-manifest",
    async writeBundle(options, bundle) {
      const root = path.resolve(options.dir ?? "dist");
      const assets = {};
      for (const item of Object.values(bundle)) {
        const filename = item.fileName;
        const ext = path.extname(filename);
        if (!MIMES[ext] || filename.includes("..") || filename.startsWith("/")) throw new Error(`refusing emitted asset ${filename}`);
        const bytes = await readFile(path.join(root, filename));
        assets[`/${filename}`] = { file: filename, mime: MIMES[ext], sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
      }
      for (const [filename, mime] of Object.entries(INSTALL_FILES)) {
        const bytes = await readFile(path.join(root, filename));
        assets[`/${filename}`] = { file: filename, mime, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
      }
      const html = await readFile(path.join(root, "index.html"));
      assets["/"] = { file: "index.html", mime: MIMES[".html"], sha256: createHash("sha256").update(html).digest("hex"), bytes: html.length };
      await writeFile(path.join(root, "manifest.json"), `${JSON.stringify({ version: 1, assets }, null, 2)}\n`);
    },
  };
}

// product-analytics: the app version on each event (the commit, or TALLIS_VERSION), and our own Umami (TALLIS_STATS_URL,
// TALLIS_STATS_WEBSITE: the app's own website id). No website id: the page sends nothing.
const gitVersion = () => { try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(); } catch { return "dev"; } };
const STATS_DEFINES = {
  __TALLIS_VERSION__: JSON.stringify(process.env.TALLIS_VERSION || gitVersion()),
  __TALLIS_STATS_URL__: JSON.stringify(process.env.TALLIS_STATS_URL || "https://stats.tallis.works"),
  __TALLIS_STATS_WEBSITE__: JSON.stringify(process.env.TALLIS_STATS_WEBSITE || ""),
};

export default defineConfig({
  base: "/",
  define: STATS_DEFINES,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    rollupOptions: { output: { entryFileNames: "assets/workspace-[hash].js", chunkFileNames: "assets/chunk-[hash].js", assetFileNames: "assets/workspace-[hash][extname]" } },
  },
  plugins: [closedAssetManifest()],
});
