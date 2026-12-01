




type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let kept: InstallEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) { try { listener(); } catch { /* a view's own problem */ } } };

export function watchInstall(win: Window = window): void {
  // An offer that came before this script ran (install-early.js kept it).
  const early = (win as Window & { __tallisInstallOffer?: InstallEvent | null }).__tallisInstallOffer;
  if (early) { kept = early; changed(); }
  win.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); kept = event as InstallEvent; changed(); });
  win.addEventListener("appinstalled", () => { kept = null; changed(); });
}
export const canInstall = (): boolean => kept !== null;
export function onInstallChange(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
// From a tap only: Chrome shows its own question. One event is good for one question, whatever the answer.
export async function install(): Promise<void> {
  const event = kept; if (!event) return;
  kept = null; changed();
  try { await event.prompt(); await event.userChoice; } catch { /* Chrome said no; nothing else to do */ }
}
