// consent-gate lane (2026-10-16): the broker's own check of a web.other click that grants access. The browser reads the
// grant's envelope from the page (packages/browser/src/grant.ts) into the change's fields: who gets the access, the
// account, each permission; two hidden fields, "Grant: kind" and "Grant: who", carry the kind and who's words, as hashes
// only. The broker refuses a grant whose "who" the customer's own words never name (a page asked for it), a grant from a
// one-tap follow-up (its text is the agent's), and a control whose words grant access without an envelope (a browser that
// did not read it). The approval binds the envelope through formSha256 like every field; a changed scope is stale.
import { createHash } from "node:crypto";
import type { Job, WebChange } from "@tallis/contracts";

export const GRANT_REFUSED = "A page asked to give an app access. I did not.";
const KINDS = ["app", "webhook", "key", "member", "public"] as const;
type Kind = (typeof KINDS)[number];

// The words that grant access whatever the page shows: the browser's lists (a test keeps them equal).
export const GRANT_CONTROL_WORDS: Record<Kind, string[]> = {
  webhook: ["webhook", "webhooks", "web hook"],
  key: ["api key", "api keys", "access token", "personal access token", "api token", "clave api", "clave de api", "clau api", "cle api", "cle d'api",
    "api-schlussel", "api schlussel", "chiave api", "chave api", "chave de api", "api-sleutel", "api sleutel"],
  member: ["add member", "add members", "invite member", "invite members", "add user", "add admin", "make admin", "make owner", "add collaborator",
    "add people", "transfer ownership", "anadir miembro", "agregar miembro", "invitar miembro", "hacer administrador", "afegir membre", "fer administrador",
    "ajouter un membre", "ajouter des membres", "inviter un membre", "nommer administrateur", "mitglied hinzufugen", "mitglieder hinzufugen",
    "zum admin machen", "zum administrator machen", "aggiungi membro", "aggiungi membri", "rendi amministratore", "adicionar membro", "tornar administrador",
    "lid toevoegen", "leden toevoegen", "beheerder maken"],
  public: ["make public", "share publicly", "anyone with the link", "public link", "hacer publico", "cualquier persona con el enlace",
    "fer public", "qualsevol persona amb l'enllac", "rendre public", "tous les utilisateurs disposant du lien", "offentlich machen",
    "jeder mit dem link", "alle mit dem link", "rendi pubblico", "chiunque abbia il link", "tornar publico", "qualquer pessoa com o link",
    "openbaar maken", "iedereen met de link"],
  app: ["allow", "allow access", "authorize", "authorise", "authorize app", "grant", "grant access", "permit", "install", "install app",
    "connect app", "connect account", "permitir", "permitir acceso", "autorizar", "conceder", "conceder acceso", "instalar", "permetre", "autoritzar",
    "concedir", "instal·lar", "instal.lar", "autoriser", "autorisez", "accorder", "accorder l'acces", "installer", "erlauben", "zulassen", "autorisieren",
    "zugriff gewahren", "gewahren", "installieren", "consenti", "consentire", "autorizzare", "autorizza", "concedi", "concedere", "installa", "installare",
    "conceder acesso", "toestaan", "autoriseren", "machtigen", "toegang verlenen", "installeren"],
};
// A control whose words start by taking access away or refusing it never gives it: the browser's list (a test keeps it equal).
export const REVOKE_WORDS = ["revoke", "remove", "delete", "uninstall", "disconnect", "disable", "turn off", "make private", "stop sharing",
  "revocar", "quitar", "eliminar", "borrar", "desinstalar", "desconectar", "revocar acceso", "revocar", "treure", "esborrar", "desconnectar",
  "revoquer", "retirer", "supprimer", "desinstaller", "deconnecter", "widerrufen", "entfernen", "loschen", "deinstallieren", "trennen",
  "revoca", "rimuovi", "elimina", "disinstalla", "disconnetti", "revogar", "remover", "excluir", "desconectar", "intrekken", "verwijderen",
  "verwijder", "ontkoppelen", "de-installeren", "don't", "do not", "never", "no", "nunca", "ne pas", "ne jamais", "nicht", "niemals", "non",
  "mai", "nao", "niet", "nooit", "deny", "cancel", "decline", "reject", "not now", "no thanks", "don't allow", "do not allow",
  "denegar", "cancelar", "rechazar", "ahora no", "no permitir", "denegar", "cancel·lar", "rebutjar", "refuser", "annuler", "pas maintenant",
  "ne pas autoriser", "ablehnen", "abbrechen", "verweigern", "nicht jetzt", "nicht erlauben", "nega", "negare", "annulla", "rifiuta", "non ora",
  "non consentire", "negar", "recusar", "agora nao", "nao permitir", "weigeren", "annuleren", "niet nu", "afwijzen", "niet toestaan"];
const COOKIE_CHOICE = new Set(["allow", "accept", "agree", "all", "the", "cookie", "cookies", "only", "necessary", "essential", "and", "continue",
  "use", "of", "selected", "selection", "aceptar", "todas", "todo", "las", "galletas", "permitir", "accepter", "tous", "tout", "les", "autoriser",
  "akzeptieren", "alle", "erlauben", "zulassen", "accetta", "tutti", "i", "aceitar", "todos", "os", "toestaan", "accepteren", "alles", "galetes",
  "acceptar", "totes", "permetre"]);
const PUBLIC_WORDS = ["public", "publicly", "publico", "publica", "publique", "offentlich", "pubblico", "pubblica", "openbaar", "anyone with the link"];
const FIELDS = new Set(["checkbox", "switch", "radio", "textbox", "searchbox", "combobox", "spinbutton", "slider", "option", "menuitemradio", "menuitemcheckbox"]);

const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2019`]/g, "'").toLowerCase();
const escape = (w: string) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
const wordsRe = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
const CONTROL_RE = wordsRe(Object.values(GRANT_CONTROL_WORDS).flat());
const FIELD_RE = wordsRe([...GRANT_CONTROL_WORDS.webhook, ...GRANT_CONTROL_WORDS.key, ...GRANT_CONTROL_WORDS.member, ...GRANT_CONTROL_WORDS.public]);
const REVOKE_START = new RegExp(`^[^\\p{L}\\p{N}]*(?:${REVOKE_WORDS.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
const PUBLIC_RE = wordsRe(PUBLIC_WORDS);
const KEY_RE = wordsRe(GRANT_CONTROL_WORDS.key);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const whoWords = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Does the control's own words grant access (a cookie control never does)?
export function grantControl(control: WebChange["control"] | undefined): boolean {
  if (!control) return false;
  const f = fold(control.name ?? "").replace(/\s+/g, " ").trim();
  if (!f || f.length > 120 || REVOKE_START.test(f) || REVOKE_START.test(f.replace(/[-']/g, ""))) return false;
  if (/cookie|galleta|galeta/.test(f) && f.split(/[^a-z]+/).filter(Boolean).every((w) => COOKIE_CHOICE.has(w))) return false;
  return (FIELDS.has(control.role) ? FIELD_RE : CONTROL_RE).test(f);
}

// The hashes of every run of up to 12 words in the job's own text (and of "api key" or "public" when its words name them).
function namedHashes(text: string): Set<string> {
  const words = whoWords(text).split(" ").filter(Boolean).slice(0, 2000);
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++) for (let n = 1; n <= 12 && i + n <= words.length; n++) out.add(sha256(words.slice(i, i + n).join(" ")));
  if (KEY_RE.test(fold(text))) out.add(sha256("api key"));
  if (PUBLIC_RE.test(fold(text))) out.add(sha256("public"));
  return out;
}

// Why this change may not be proposed, or null. Only for web.other with a change.
export function grantRefusal(job: Job, web: WebChange | undefined): string | null {
  if (!web) return null;
  const field = (label: string) => web.fields.find((f) => f.label === label)?.valueSha256;
  const kind = field("Grant: kind");
  const who = field("Grant: who");
  if (kind === undefined && who === undefined) return grantControl(web.control) ? "A change that gives access must show who gets it, the account and the access." : null;
  if (!kind || !who || !KINDS.some((k) => sha256(k) === kind)) return "A change that gives access must show who gets it, the account and the access.";
  if (job.followUpOf) return GRANT_REFUSED;
  return namedHashes(job.text).has(who) ? null : GRANT_REFUSED;
}
