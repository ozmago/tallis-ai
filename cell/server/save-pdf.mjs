// save-files F2: "Save as PDF" of the tab the live screen shows, into the person's Files. The document alone, the
// site's own PDF first (packages/browser save-pdf.ts printTab, on the tab's own CDP session through BrowserWindows).
// The file is the person's: source "downloaded" with the page's site, no run id, the usual size and room limits; the
// chat hears file_added like any kept download (its toast says "Saved to Files").
import { pdfName, printTab, savePagePdf, SavePdfError } from "../../packages/browser/src/save-pdf.ts";
import { siteOfUrl } from "./downloads.mjs";
import { paperFor } from "./print.mjs";
import { observedBrowserAccount, browserSessionHash, pageMatchesBinding } from '../../packages/browser/src/read-binding.ts';
import { readSelectedPageRead } from '../../packages/agent/src/selected-page-read.ts';

export { SavePdfError };

// The print queue can wait after the runner's read. Recheck after that wait and
// inside native capture; bytes from a changed page/account never enter Files.
export async function saveJobPagePdf({stateRoot, job, page, options = {}, print = savePagePdf}) {
  const selected = job && readSelectedPageRead(stateRoot,job);
  let navigated = false;
  const onFrame = frame => { if (frame === page.mainFrame()) navigated = true; };
  const check = async () => {
    if (selected && (navigated || !(await pageMatchesBinding(page,selected.page)))) throw new SavePdfError('print_failed',"The selected page changed. Open it again and ask me to save it as a PDF.");
  };
  if (selected) page.on('framenavigated',onFrame);
  try {
    await check();
    const saved = await print(page,selected ? {...options,beforeCapture:check,allowSitePdf:false} : options);
    await check();
    return saved;
  } finally { if (selected) page.off('framenavigated',onFrame); }
}

// windows: BrowserWindows; files: FileStore; append(event): the chat's event log. `may` is asked just before the print.
// Answers { file, how }; throws SavePdfError (one line), the store's 413, or the windows' refusals.
export async function savePdfToFiles({ windows, files, append, country = null, may = () => true, print = printTab }) {
  const saved = await windows.pdf((send) => print(send, { paper: paperFor(country) }), { may });
  const origin = siteOfUrl(saved.url);
  const file = await files.add({ source: "downloaded", name: pdfName(saved.title ?? "", saved.url), body: saved.pdf, ...(origin ? { origin } : {}) });
  append?.({ type: "file_added", file: { fileId: file.fileId, name: file.name, contentType: file.contentType, bytes: file.bytes }, source: "downloaded", ...(origin ? { origin } : {}) });
  return { file, how: saved.how };
}

// Read only the selected URL, before an own-session attach may bring its fresh tab forward.
// The customer's tab is never printed, navigated or passed to the job.
export async function selectedPageForPdf({ windows, ownSession, binding = false }) {
  let cdp;
  try {
    const shown = await windows.shown();
    const selected = shown.known && shown.tabs.find((tab) => tab.id === shown.front);
    if (!selected || !/^https?:\/\//.test(selected.url)) return null;
    const url = new URL(selected.url);
    if (url.username || url.password) return null;
    const own = await ownSession();
    await own.ensure();
    cdp = await own.page.context().newCDPSession(own.page);
    const current = (await cdp.send("Target.getTargetInfo", { targetId: selected.id })).targetInfo;
    const home = (await cdp.send("Target.getTargetInfo")).targetInfo;
    if (!current || !home || (current.browserContextId ?? null) !== (home.browserContextId ?? null) || current.url !== selected.url) return null;
    if (!binding) return selected.url;
    // Find the exact native target, never a different tab with the same address.
    for (const page of own.page.context().pages()) {
      const probe = await page.context().newCDPSession(page);
      try {
        const before = (await probe.send('Target.getTargetInfo')).targetInfo;
        if (before.targetId !== selected.id) continue;
        const account = await observedBrowserAccount(page) ?? null;
        const sessionHash = await browserSessionHash(page,selected.url);
        if (!sessionHash) return null;
        const after = (await probe.send('Target.getTargetInfo')).targetInfo;
        if (after.url !== selected.url || after.browserContextId !== before.browserContextId) return null;
        return {url: selected.url, contextId: after.browserContextId ?? '', sourceTargetId:selected.id, account, sessionHash};
      } finally { await probe.detach().catch(() => {}); }
    }
    return null;
  } catch { return null; }
  finally { await cdp?.detach().catch(() => {}); }
}

export { refersToPagePdf } from "../../packages/agent/src/files/tools.ts";

// This named URL is part of the server-resolved job context; normal read authority still checks every hop.
export function selectedPdfUrl(text) {
  const named = [...text.matchAll(/^Selected page URL \(from the customer's browser\): (https?:\/\/\S+)$/gm)].at(-1)?.[1];
  if (!named) return null;
  try { const url = new URL(named); return url.username || url.password ? null : url; } catch { return null; }
}
