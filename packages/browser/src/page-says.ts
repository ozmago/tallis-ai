// What the page itself said about a click (verifier-status lane, 2026-10-14; "The site said Settings saved. Why does
// Tallis still ask me if it happened?"). The page's live regions (role status or alert, aria-live, output: facts.ts)
// before and after the click: a line that appeared with the click and reads as success is the page's confirmation; any
// new line with a failure or negation word, a failure. Generic only (decision 50): no site names, and the words are a
// small multilingual set kept as data here. When unsure, it says nothing: the verifier then stays unknown (trust rule).

// Success words, folded (no accents, lower case), whole words. English, Spanish, Catalan, French, German, Italian,
// Dutch, Portuguese: the languages of the warning words.
export const SUCCESS_WORDS = [
  "saved", "sent", "added", "updated", "deleted", "removed", "submitted", "received", "changed", "published", "posted",
  "confirmed", "created", "completed", "done", "success", "successfully", "thanks", "thank you",
  "guardado", "guardada", "guardados", "guardadas", "enviado", "enviada", "anadido", "anadida", "agregado", "agregada",
  "actualizado", "actualizada", "eliminado", "eliminada", "borrado", "borrada", "recibido", "recibida", "publicado", "publicada", "gracias",
  "desat", "desada", "enviat", "enviada", "afegit", "afegida", "actualitzat", "eliminat", "gracies",
  "enregistre", "enregistree", "enregistres", "enregistrees", "envoye", "envoyee", "ajoute", "ajoutee", "mis a jour", "mise a jour",
  "supprime", "supprimee", "publie", "publiee", "merci", "succes",
  "gespeichert", "gesendet", "versendet", "verschickt", "hinzugefugt", "aktualisiert", "geloscht", "entfernt", "erfolgreich", "danke",
  "salvato", "salvata", "salvati", "inviato", "inviata", "aggiunto", "aggiunta", "aggiornato", "aggiornata", "eliminata", "grazie",
  "opgeslagen", "verzonden", "verstuurd", "toegevoegd", "bijgewerkt", "verwijderd", "bedankt",
  "salvo", "salva", "enviado", "adicionado", "adicionada", "atualizado", "atualizada", "excluido", "excluida", "removido", "removida", "obrigado", "obrigada",
];

// Failure, warning and negation words, folded, whole words. A negation counts as a failure ("Settings not saved"):
// when in doubt the line is not a confirmation.
export const FAILURE_WORDS = [
  "error", "errors", "failed", "fail", "failure", "wrong", "invalid", "required", "unable", "cannot", "can not", "could not",
  "try again", "denied", "rejected", "refused", "expired", "problem", "warning", "not", "unsuccessful", "missing", "too many",
  "no se pudo", "no se ha podido", "no", "fallo", "fallido", "invalido", "invalida", "obligatorio", "obligatoria", "intentalo de nuevo", "vuelve a intentarlo", "denegado",
  "no s'ha pogut", "erroni",
  "erreur", "echec", "echoue", "impossible", "invalide", "obligatoire", "reessayer", "reessayez", "refuse", "pas",
  "fehler", "fehlgeschlagen", "ungultig", "erforderlich", "nicht", "konnte nicht", "erneut", "abgelehnt",
  "errore", "fallito", "fallita", "non", "obbligatorio", "riprova", "negato",
  "fout", "mislukt", "ongeldig", "verplicht", "niet", "opnieuw", "geweigerd",
  "erro", "falhou", "falha", "nao", "tente novamente", "negado",
  // Codex review: a line that says nothing or never happened ("Nothing saved", "Keine Änderungen gespeichert").
  "nothing", "never", "unsuccessfully", "nada", "ningun", "ninguna", "nunca", "res", "rien", "aucun", "aucune", "jamais",
  "kein", "keine", "keinen", "niemals", "nessun", "nessuna", "nessuno", "mai", "geen", "niets", "nooit", "nenhum", "nenhuma",
];

// Codex review: a line that says the change is still on its way, a draft, or asks for something more ("Saving…",
// "Draft saved", "Listo para enviar", "Merci de confirmer") is no confirmation either.
export const PENDING_WORDS = [
  "draft", "pending", "processing", "in progress", "queued", "saving", "sending", "please", "ready to", "confirm", "verify",
  "borrador", "pendiente", "procesando", "guardando", "enviando", "por favor", "listo para", "confirma", "confirmar",
  "esborrany", "pendent",
  "brouillon", "en attente", "en cours", "merci de", "veuillez", "confirmer", "confirmez",
  "entwurf", "ausstehend", "wird", "werden", "bitte", "bestatigen", "bestatigen sie",
  "bozza", "in attesa", "in corso", "per favore", "conferma", "confermare",
  "concept", "in behandeling", "bezig", "wordt", "alstublieft", "bevestig", "bevestigen",
  "rascunho", "pendente", "processando", "salvando", "por favor", "confirme",
];

export const STATUS_LINE_MAX = 300;       // a longer text in a live region (a whole list or thread) is not a status line

const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2019`]/g, "'").toLowerCase();
const wordsRe = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}'])(?:${words.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|")})(?=$|[^\\p{L}\\p{N}'])`, "u");
const SUCCESS = wordsRe(SUCCESS_WORDS);
// "couldn't", "wasn't", "n'a pas": a contracted negation is a failure too.
const FAILURE = new RegExp(`${wordsRe(FAILURE_WORDS).source}|n't(?=$|[^\\p{L}])`, "u");

const PENDING = wordsRe(PENDING_WORDS);

export const readsAsSuccess = (line: string) => SUCCESS.test(fold(line)) && !FAILURE.test(fold(line)) && !PENDING.test(fold(line));
export const readsAsFailure = (line: string) => FAILURE.test(fold(line));
export const readsAsPending = (line: string) => PENDING.test(fold(line));

export type PageSays = { says: "done"; line: string } | { says: "failed"; line: string } | { says: "nothing" };

// The lines that appeared with the click (in `after`, not in `before`). Any of them a failure: failed. Else any of them
// still pending, or longer than a status line (a list, or a text cut by the read): nothing. Else one that reads as
// success: done. Else nothing (no new line, or words that say neither).
export function pageSays(before: string[], after: string[]): PageSays {
  const had = new Set(before);
  const fresh = after.filter((l) => l && !had.has(l));
  const failed = fresh.find(readsAsFailure);
  if (failed) return { says: "failed", line: failed };
  if (fresh.some((l) => l.length > STATUS_LINE_MAX || readsAsPending(l))) return { says: "nothing" };
  const ok = fresh.find(readsAsSuccess);
  return ok ? { says: "done", line: ok } : { says: "nothing" };
}
