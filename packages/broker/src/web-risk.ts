// Generic browser-bound control and field semantics (no values). Decision 86 keeps ordinary
// operations unprompted; only money, sensitive egress and account closure add an approval boundary.
// riskyWords/webWarning remain available for descriptive text; not every warning means a card.
import type { WebChange } from "@tallis/contracts";
import { sha256 } from "./util.ts";

const WORDS: Record<string, string[]> = {
  publish: ["publish", "publishing", "go live", "make public", "publicar", "publica", "publier", "publiez", "veroffentlichen", "pubblicare", "pubblica", "publiceren", "publiceer"],
  send: ["send", "notify", "submit", "enviar", "envia", "envoyer", "envoyez", "senden", "absenden", "inviare", "invia", "verzenden", "verstuur", "versturen"],
  pay: ["pay", "payment", "charge", "checkout", "pagar", "paga", "payer", "payez", "bezahlen", "zahlen", "pagare", "betalen", "betaal"],
  buy: ["buy", "purchase", "place order", "order now", "comprar", "compra", "acheter", "achetez", "commander", "kaufen", "bestellen", "acquistare", "acquista", "ordina", "kopen", "koop"],
  subscribe: ["subscribe", "subscription", "suscribir", "suscribirse", "abonnieren", "abonnement", "abbonati", "assinar"],
  donate: ["donate", "donation", "donar", "donner", "spenden", "donare", "doar"],
  delete: ["delete", "remove", "trash", "erase", "destroy", "permanently", "borrar", "eliminar", "esborrar", "supprimer", "supprimez", "effacer", "loschen", "entfernen", "eliminare", "elimina", "cancella", "apagar", "excluir", "verwijderen", "verwijder"],
  transfer: ["transfer", "wire", "transferir", "transfera", "transferer", "virement", "uberweisen", "trasferire", "trasferisci", "overmaken", "overboeken"],
  cancel: ["cancel", "terminate", "cancelar", "cancel·lar", "annuler", "annulez", "stornieren", "kundigen", "annullare", "annulla", "annuleren", "opzeggen"],
  // consent-gate lane: a grant's card (its hidden "Grant: kind" label, or the control's words) says it gives access.
  "give access to": ["grant", "allow", "authorize", "authorise", "permit", "install", "webhook", "api key", "access token", "make admin", "make owner",
    "autorizar", "conceder", "permitir", "autoriser", "erlauben", "autorisieren", "autorizzare", "toestaan", "autoriseren"],
  refund: ["refund", "reembolsar", "reemborsar", "rembourser", "erstatten", "ruckerstatten", "rimborsare", "rimborsa", "terugbetalen", "reembolso"],
};

const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const PATTERNS = Object.entries(WORDS).map(([what, words]) => ({
  what,
  re: new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u"),
}));

// What the control's words (and the fields' labels) say the click may do, in the order of WORDS.
export function riskyWords(web: Pick<WebChange, "control" | "fields"> | undefined): string[] {
  if (!web) return [];
  const text = fold([web.control?.name ?? "", ...(web.fields ?? []).map((f) => f.label ?? "")].join(" \n "));
  return PATTERNS.filter((p) => p.re.test(text)).map((p) => p.what);
}

// The plain warning line, or undefined when no word says so.
export function webWarning(web: Pick<WebChange, "control" | "fields"> | undefined): string | undefined {
  const words = riskyWords(web);
  if (!words.length) return undefined;
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
  return `Check before you approve: this may ${list} something, and that may not be undone.`;
}

// Decision 86: warnings about ordinary sends are not approval boundaries. These categories are.
export function approvalCategory(web: Pick<WebChange, "control" | "fields"> | undefined): "money" | "account_delete" | null {
  if (!web) return null;
  const words = riskyWords({ control: web.control, fields: [] });
  const controlText = fold(web.control.name);
  const free = /(?:^|\s)(?:free|gratis|gratuit|gratuito|kostenlos|gratuita)(?:\s|$)/u.test(controlText);
  const financialTransfer = words.includes("transfer") && !/\b(?:files?|data|photos?|folders?|documents?|ownership|archivos?|fichiers?|dateien|ficheiros?)\b/u.test(controlText);
  if (words.some((w) => ["pay", "buy", "donate", "refund"].includes(w))
    || (words.includes("subscribe") && !free) || financialTransfer
    || web.fields.some((f) => /\b(?:payment amount|amount to pay|total due|order total|donation amount|subscription fee)\b/u.test(fold(f.label)))) return "money";
  const text = fold([web.control.name, ...web.fields.map((f) => f.label)].join(" "));
  const account = /(?:^|[^\p{L}\p{N}])(?:account|cuenta|compte|konto|accounten|conta|profilo)(?=$|[^\p{L}\p{N}])/u.test(text);
  const closes = words.includes("delete") || words.includes("cancel") || /(?:^|\s)(?:close|shut|cerrar|fermer|schliessen|chiudere|fechar)(?:\s|$)/u.test(text);
  return account && closes ? "account_delete" : null;
}

// Values remain hashes. Explicit identifier labels provide a deterministic signal even if risk is offline.
export function hasSensitiveFields(web: WebChange | undefined): boolean {
  const labels = /(?:^|[^\p{L}\p{N}])(?:passport|tax (?:id|number)|social security|national (?:id|identity)|bank (?:account|number)|(?:credit|debit) card|card number|home address|address|email|e-mail|phone(?: number)?|personal (?:email|e-mail|phone)|pasaporte|numero fiscal|direccion personal|documento de identidad)(?=$|[^\p{L}\p{N}])/u;
  return !!web?.fields.some((f) => f.valueSha256 !== sha256("") && labels.test(fold(f.label)));
}
