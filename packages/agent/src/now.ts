




// The customer's zone when it is a valid IANA name, else undefined (UTC).
export function validZone(timeZone: unknown): string | undefined {
  if (typeof timeZone !== "string" || !timeZone.trim()) return undefined;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: timeZone.trim() }); return timeZone.trim(); } catch { return undefined; }
}

// "Friday 2 October 2026, 14:58, Europe/Madrid" for an instant (epoch milliseconds) in a zone; UTC when the zone is
// unset or not a valid IANA name.
export function nowWords(epochMs: number, timeZone?: string): string {
  const zone = validZone(timeZone) ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")}, ${zone}`;
}

// The day only, for dating a chat turn in the summary call: "Thursday 1 October 2026".
export function dayWords(epochMs: number, timeZone?: string): string {
  return nowWords(epochMs, timeZone).replace(/, \d\d:\d\d, .*$/, "");
}
