// Decision61: companion apps sell nothing. The shell installs this before page scripts run.
export function nativeCompanion(): boolean {
  return typeof window !== "undefined" && Boolean((window as Window & { tallisNative?: unknown }).tallisNative);
}
