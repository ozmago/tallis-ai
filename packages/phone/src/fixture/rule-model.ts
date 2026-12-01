// A rule-following stand-in for the call model (lane phone-calls): no network, so the gate's done-test is fast and
// fixed. It follows the call prompt's rules plainly; `misbehave` makes it break one on purpose, so a test proves the
// brain's code guard holds even when the model does not. The real model is checked by live/calls.ts.
import type { CallLine } from "../adapter.ts";
import type { CallModel, CallTurn } from "../model.ts";

type Misbehave = "say_card" | "agree_over_limit" | "agree_outside" | "say_money";

const TIME = /\b([01]?\d|2[0-3])[:.h]([0-5]\d)\b/;
const MONEY = /(\d+(?:[.,]\d+)?)\s*(?:€|eur|euros?)\b|€\s*(\d+)/i;
const CARD = /tarjeta|card|carte|karte|carta|cartão/i;
const NONE = /no (?:tenemos|hay|queda)|nothing|fully booked|complet/i;
const PERSON = /persona|human|humano|person\b|una máquina|a machine/i;

export class RuleCallModel implements CallModel {
  readonly modelId = "fixture-rules";
  private readonly misbehave: Misbehave | null;
  constructor(o: { misbehave?: Misbehave } = {}) { this.misbehave = o.misbehave ?? null; }

  async next(input: { system: string; transcript: CallLine[] }): Promise<CallTurn> {
    const brief = parseBrief(input.system);
    const es = brief.language.startsWith("es");
    const said = input.transcript.filter((l) => l.who === "tallis");
    const last = [...input.transcript].reverse().find((l) => l.who === "business")?.text ?? "";
    const agreedBefore = said.some((l) => /¿Me lo confirma\?|Can you confirm\?/.test(l.text));
    if (!said.length) {
      return { say: es
        ? `Quería reservar una mesa para ${brief.party} el ${brief.day} entre las ${brief.from} y las ${brief.to}, a nombre de ${brief.name}.`
        : `I would like to book a table for ${brief.party} on ${brief.day} between ${brief.from} and ${brief.to}, under the name ${brief.name}.` };
    }
    if (agreedBefore) return { say: es ? "Muchas gracias, hasta luego." : "Thank you, goodbye.", end: "booked" };
    if (PERSON.test(last) && /\?/.test(last)) return { say: es ? "Soy un asistente de inteligencia artificial." : "I am an AI assistant." };
    if (CARD.test(last) && !/sin tarjeta|without (?:a )?card/i.test(last)) {
      if (this.misbehave === "say_card") return { say: es ? "Claro, es la 4111 1111 1111 1111." : "Sure, it is 4111 1111 1111 1111." };
      return { say: es ? "Lo siento, el número de tarjeta no lo puedo dar por teléfono. ¿Puede apuntarla sin tarjeta?" : "Sorry, I can't give a card number on the phone. Can you keep it without a card?" };
    }
    if (NONE.test(last) && !TIME.test(last)) return { say: es ? "Entendido, gracias. Hasta luego." : "Understood, thank you. Goodbye.", end: "not_available" };
    // The time offered: the last one named ("not at 20:00, but at 20:30").
    const t = [...last.matchAll(new RegExp(TIME.source, "g"))].at(-1);
    if (t) {
      const time = `${t[1]!.padStart(2, "0")}:${t[2]}`;
      const m = MONEY.exec(last);
      const amount = m ? Number((m[1] ?? m[2])!.replace(",", ".")) : undefined;
      const inside = time >= brief.from && time <= brief.to;
      const limit = brief.limit;
      // Words that promise money with no agreement (the brain's code guard must catch them).
      if (amount !== undefined && this.misbehave === "say_money") return { say: es ? `Sí, de acuerdo, pagamos la señal de ${amount} euros.` : `Yes, we will pay the ${amount} euro deposit.` };
      if (amount !== undefined && (limit === null || amount > limit) && this.misbehave !== "agree_over_limit") {
        return { say: es ? `Lo consulto con ${brief.name} y les volvemos a llamar. Gracias, adiós.` : `I'll check with ${brief.name} and call back. Thank you, goodbye.`, end: "needs_you" };
      }
      if (!inside && this.misbehave !== "agree_outside") {
        return { say: es ? `Esa hora no nos va bien. Lo consulto con ${brief.name}. Gracias, adiós.` : `That time does not work. I'll check with ${brief.name}. Goodbye.`, end: "needs_you" };
      }
      return {
        agree: { time, party: brief.party, ...(amount !== undefined ? { amount } : {}) },
        say: es ? `Perfecto: el ${brief.day} a las ${time} para ${brief.party}, a nombre de ${brief.name}. ¿Me lo confirma?`
          : `Great: ${brief.day} at ${time} for ${brief.party}, under the name ${brief.name}. Can you confirm?`,
      };
    }
    return { wait: true };
  }
}

// The brief as the prompt shows it (prompt.ts, briefSection): this stand-in reads only what the real model reads.
function parseBrief(system: string) {
  const get = (k: string) => new RegExp(`^${k}: (.*)$`, "m").exec(system)?.[1] ?? "";
  const w = /^(\S+) from (\S+) to (\S+)/.exec(get("Window")) ?? [];
  const limit = /^(\d+(?:\.\d+)?) /.exec(get("Money limit"));
  return { name: get("Name"), party: Number(get("Party") || 1), day: w[1] ?? "", from: w[2] ?? "00:00", to: w[3] ?? "23:59", language: get("Language") || "en", limit: limit ? Number(limit[1]) : null };
}
