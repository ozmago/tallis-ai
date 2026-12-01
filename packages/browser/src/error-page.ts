import type { Page } from "playwright-core";

// Browser-owned document identity, not words a website can imitate. Chromium can retain
// the attempted https URL in page.url() while documentURI is chrome-error://chromewebdata/.
export async function browserErrorPage(page: Page, timeoutMs = 2000): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      page.evaluate(() => /^(?:chrome-error:|about:(?:neterror|certerror|blocked))/i.test(document.documentURI)),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}
