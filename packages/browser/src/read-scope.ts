// Anonymous research reads do not acquire identities or grant app access. Categories, never site names.
const ACCESS_ACTION = /^(?:authorize|approve|connect|login|signin|sign-in)$/;
function identityRoute(raw: string, profiles: boolean, access = true): boolean {
  let path = raw.split("?")[0]!;
  try { for (let i = 0; i < 2; i++) path = decodeURIComponent(path); } catch { return true; }
  const parts = path.toLowerCase().split("/").filter(Boolean).map((p) => p.split(/[;?]/)[0]!);
  // Documentation about accounts is ordinary evidence; concrete access actions still refuse.
  if (/^(?:docs|documentation|guides|reference)$/.test(parts[0] ?? "") && !parts.some((p) => ACCESS_ACTION.test(p))) return false;
  // Small numeric /u slots (0–99) select an app account, not a person. Other identity/access segments still apply.
  if (parts.some((p, i) => access && /^(?:settings|accounts?|login|log-in|signin|sign-in|signup|sign-up|auth|oauth2?|sso|authorize|connect|approve)$/.test(p) || (profiles && ((/^(?:in|users?|members?|profiles?|contributors?|authors?)$/.test(p) || p === "u" && !/^\d{1,2}$/.test(parts[i + 1] ?? "")) || p.startsWith("@"))))) return true;
  return access && parts.some((p, i) => p === "apps" && /^(?:verify|approve|connect|authorize|install)$/.test(parts[i + 1] ?? ""));
}
export function accountPageUrl(raw: string, profiles = true): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; } // normal URL validation handles malformed input
  if (!/^https?:$/.test(u.protocol)) return false;
  if (/^(?:auth|login|signin|sign-in|sso|accounts?)$/.test(u.hostname.split(".")[0]!)) return true;
  if ([...u.searchParams].some(([k, v]) => /^(?:action|intent|operation)$/.test(k.toLowerCase()) && ACCESS_ACTION.test(v.toLowerCase()))) return true;
  return accountAreaUrl(raw) || identityRoute(u.pathname, profiles) || (/^#!?\//.test(u.hash) && identityRoute(u.hash.replace(/^#!?/, ""), profiles));
}

// Self-account data is distinct from another person's profile and from sign-in/app grants.
export function accountAreaUrl(raw: string): boolean {
  try {
    const u = new URL(raw); if (!/^https?:$/.test(u.protocol)) return false;
    const routes = [u.pathname, ...(/^#!?\//.test(u.hash) ? [u.hash.replace(/^#!?/, "")] : [])];
    const parsed = routes.map(route => { route = route.split("?")[0]!; for (let i=0;i<2;i++) route=decodeURIComponent(route); return route.toLowerCase().split("/").filter(Boolean).map(part => part.split(/[;?]/)[0]!); });
    return parsed.some(parts => !/^(?:docs|documentation|guides|reference)$/.test(parts[0] ?? "") && parts.some((part,i) => /^(?:accounts?|settings|me)$/.test(part)
      || part === "profile" && (!parts[i+1] || /^(?:edit|details|preferences|privacy|security)$/.test(parts[i+1]!))))
      || /^(?:accounts?)$/.test(u.hostname.split(".")[0]!) && !authenticationPageUrl(raw)
        && !parsed.some(parts => /^(?:docs|documentation|guides|reference)$/.test(parts[0] ?? ""));
  } catch { return true; }
}

// Personal routes remain personal even when a trailing segment also names account access.
export function profilePageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && (identityRoute(u.pathname, true, false)
      || (/^#!?\//.test(u.hash) && identityRoute(u.hash.replace(/^#!?/, ""), true, false)));
  } catch { return false; }
}

// Reading an original site's sign-in/verification flow is ordinary; this never grants app access.
export function authenticationPageUrl(raw: string): boolean {
  try {
    const u = new URL(raw); let path = u.pathname, hash = u.hash.replace(/^#!?/, '');
    for (let i = 0; i < 2; i++) { path = decodeURIComponent(path); hash = decodeURIComponent(hash); }
    if ([path, hash].some(p => /(?:^|\/)(?:oauth2?|authorize|approve|apps|connect|install|in|u|users?|members?|profiles?|contributors?|authors?)(?:[;/?]|$)|(?:^|\/)@/i.test(p))) return false;
    if ([...u.searchParams].some(([k, v]) => /^(?:action|intent|operation)$/i.test(k) && /^(?:authorize|approve|connect|install)$/i.test(v))) return false;
    return /(?:^|\/)(?:signin|sign-in|login|log-in|auth|sso|verify|verification|checkpoint|challenge)(?:\/|$)/i.test(path);
  } catch { return false; }
}
