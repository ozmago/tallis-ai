// Use the same named IANA zone for OpenClaw's temporal context and its process-local cron clock.
// Fixed offsets are not process TZ names and cannot follow daylight-saving changes.
export function nativeTimeZone(value) {
  if (typeof value !== 'string' || !value.trim()) return 'UTC';
  try {
    const zone = new Intl.DateTimeFormat('en-US', { timeZone: value.trim() }).resolvedOptions().timeZone;
    return zone && !/^[+-]/.test(zone) ? zone : 'UTC';
  } catch { return 'UTC'; }
}
