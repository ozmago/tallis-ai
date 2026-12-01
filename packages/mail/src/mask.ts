// Codes and sign-in links never reach the agent or a chat event (rule 4). The fixed rules below run on
// every text the agent or an event gets; the customer sees the unmasked text only through GET /mail.
// When in doubt, mask: a masked date costs nothing, a leaked code is an account.
import { URL_PATTERN, trimUrl } from "./text.ts";

export const CODE_MASK = "[code hidden: open the mail in the chat]";
export const SIGNIN_LINK_MASK = "[sign-in link hidden: open the mail in the chat]";

// Words that mark sign-in, verification and reset mail, in the languages our testers write.
const SIGNIN_WORDS = [
  "code", "codes", "verification", "verify", "verified", "sign in", "sign-in", "signin", "log in", "login",
  "log-in", "password", "passcode", "reset", "one-time", "one time", "otp", "2fa", "two-factor",
  "two factor", "security", "confirm", "confirmation", "magic link", "authenticate", "authentication",
  "pin", "token", "access",
  "código", "codigo", "verificación", "verificacion", "contraseña", "iniciar sesión", "acceso",
  "bestätigung", "bestätigen", "passwort", "kennwort", "anmelden", "anmeldung", "sicherheitscode",
  "vérification", "mot de passe", "connexion", "confirmer",
  "codice", "verifica", "accedi", "accesso",
  "senha", "verificação", "entrar",
  "wachtwoord", "inloggen", "verificatie", "bevestig",
];
const WORD_RE = new RegExp(`(?:^|[^\\p{L}])(${SIGNIN_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=$|[^\\p{L}])`, "iu");
const STRONG_RE = /(verif|sign[- ]?in|log[- ]?in|password|passcode|one[- ]time|otp|2fa|two[- ]factor|magic link|reset|security code|confirm|código|codigo|contraseña|passwort|kennwort|mot de passe|codice|senha|wachtwoord|bestätig|anmeld|inloggen)/iu;
const SENDER_RE = /^(no[-_.]?reply|noreply|do[-_.]?not[-_.]?reply|security|account|accounts|verify|verification|auth|login|signin|password|alerts?|notifications?)[^@]*@/i;

// Sign-in, verification or reset mail, by subject, sender or body (the lane's MailKind "signin").
export function looksLikeSignIn(subject: string, fromAddress: string, text: string): boolean {
  if (STRONG_RE.test(subject)) return true;
  if (/\bcode\b/i.test(subject) && /\d/.test(subject)) return true;
  if (SENDER_RE.test(fromAddress) && (WORD_RE.test(subject) || STRONG_RE.test(text))) return true;
  return STRONG_RE.test(text) && /\b(code|link|button)\b/i.test(text) && CODE_TOKEN_RE().test(text);
}

// A run of 4 to 10 letters and digits with at least one digit, or split like 123 456 / 123-456.
const CODE_TOKEN_RE = () => /(?<![\p{L}\p{N}])(?:\d{3,4}[ -]\d{3,4}|(?=[\p{L}\p{N}-]*\p{N})[\p{L}\p{N}](?:[\p{L}\p{N}-]{2,8})[\p{L}\p{N}])(?![\p{L}\p{N}])/gu;
const NEAR_CODE_WORD = /(code|codes|código|codigo|codice|passcode|pin|otp|token|password|passwort|contraseña|senha|wachtwoord|mot de passe|kennwort|verification|verificación|vérification|verifica|bestätigung|sicherheitscode)\b[^\n]{0,60}$/iu;

// Masks codes. In a sign-in mail every code-like run is masked; in any other mail only runs within
// 60 characters after a code word on the same line.
export function maskCodes(text: string, signIn: boolean): string {
  return text.replace(CODE_TOKEN_RE(), (token, offset: number, whole: string) => {
    if (signIn) return CODE_MASK;
    const before = whole.slice(Math.max(0, offset - 80), offset);
    const line = before.slice(before.lastIndexOf("\n") + 1);
    return NEAR_CODE_WORD.test(line) || /(code|pin|otp)\s*[:=#]?\s*$/i.test(line) ? CODE_MASK : token;
  });
}

const TOKEN_KEYS = /^(token|code|otp|key|auth|authtoken|signature|sig|magic|reset|login|verify|verification|confirm|confirmation|ticket|session|sessionid|nonce|t|k|h|hash|oobcode|actioncode|access_token|id_token|state|login_hint)$/i;

// Runs `fn` on the text between URLs only, so a code rule never cuts a link apart.
function outsideUrls(text: string, fn: (part: string) => string): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(URL_PATTERN)) {
    const url = trimUrl(m[0]);
    out += fn(text.slice(at, m.index)) + url;
    at = m.index! + url.length;
  }
  return out + fn(text.slice(at));
}

// The customer's own words (review f2): the job and the chat event get them with codes after a code
// word masked and sign-in links hidden; every other link stays as they wrote it (a profile link is
// the job's target).
export function maskOwnWords(text: string): string {
  const links = text.replace(URL_PATTERN, (raw) => {
    const url = trimUrl(raw);
    return isSignInLink(url) ? SIGNIN_LINK_MASK + raw.slice(url.length) : raw;
  });
  return outsideUrls(links, (part) => maskCodes(part, false));
}

// A link that carries a long random token in its path or query, or a token-named query key.
export function isSignInLink(url: string): boolean {
  let parsed: URL;
  const absolute = url.startsWith("//") ? `https:${url}` : /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`;
  try { parsed = new URL(absolute); } catch { return true; }
  for (const [key, value] of parsed.searchParams) {
    if (TOKEN_KEYS.test(key) && value.length >= 4) return true;
    if (randomLooking(value)) return true;
  }
  if (parsed.hash.length > 1 && randomLooking(parsed.hash.slice(1))) return true;
  return parsed.pathname.split("/").some(randomLooking)
    || /(reset|verify|verification|confirm|magic|signin|sign-in|login|auth|activate|unsubscribe)/i.test(parsed.pathname);
}

function randomLooking(segment: string): boolean {
  const s = decodeURIComponent(segment.replace(/%(?![0-9a-f]{2})/gi, "%25"));
  if (s.length < 16) return false;
  const words = s.split(/[-_.]/);
  // A slug of words (a-profile-name-4b288414) is not a token; one long run of mixed characters is.
  if (words.length > 1 && words.every((w) => w.length <= 12)) return false;
  return /\d/.test(s) && /[a-z]/i.test(s);
}

export interface AgentText { text: string; links: string[] }

// The text the agent may read: codes masked, sign-in links hidden, every other URL an opaque id
// ([link 1], [link 2]) that only the broker could open later. `links` keeps the id order.
export function maskForAgent(text: string, signIn: boolean, links: string[] = []): AgentText {
  const withLinks = text.replace(URL_PATTERN, (raw) => {
    const url = trimUrl(raw);
    const rest = raw.slice(url.length);
    if (signIn || isSignInLink(url)) return SIGNIN_LINK_MASK + rest;
    let index = links.indexOf(url);
    if (index === -1) { links.push(url); index = links.length - 1; }
    return `[link ${index + 1}]${rest}`;
  }).replace(/<(\[(?:link \d+|sign-in link hidden[^\]]*)\])>/g, "$1");
  return { text: maskCodes(withLinks, signIn), links };
}

// One line for a chat event (subject, note): codes masked, no URL at all.
export function maskForEvent(text: string, signIn: boolean): string {
  const oneLine = text.replace(/[\r\n\t]+/g, " ").replace(URL_PATTERN, "[link]").slice(0, 400);
  return maskCodes(oneLine, signIn);
}
