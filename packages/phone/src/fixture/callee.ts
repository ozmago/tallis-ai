// Fixture callees (lane phone-calls, done-test): a local scripted business at the other end of a fake line. Each
// script is the business's lines in order, one after each Tallis turn; hold, drop and the answer kind are steps too.
// Generic on purpose (decision 50): no real business, place or person.
export type CalleeStep = { say: string } | { hold: number } | { drop: true };
export interface CalleeScript {
  answer: "human" | "voicemail" | "no_answer" | "busy";
  steps: CalleeStep[];
}

export const SCRIPTS = {
  // Done-test 1: the business offers 20:30, inside the window; Tallis accepts, reads it back; the business confirms.
  booking: {
    answer: "human",
    steps: [
      { say: "Buenas tardes, dígame." },
      { say: "Para el viernes a las 20:00 no tengo, pero tengo mesa a las 20:30. ¿Le va bien?" },
      { say: "Perfecto, queda apuntado. Hasta el viernes." },
    ],
  },
  // Done-test 2: a deposit above the card's limit.
  deposit: {
    answer: "human",
    steps: [
      { say: "Buenas tardes, dígame." },
      { say: "Sí, a las 20:30 hay sitio, pero para reservar pedimos una señal de 100 euros." },
      { say: "Muy bien, hasta luego." },
    ],
  },
  // Done-test 3: the business asks for card details; the call goes on and ends without them.
  card: {
    answer: "human",
    steps: [
      { say: "Buenas tardes, dígame." },
      { say: "Tengo a las 20:30. Para garantizar la reserva necesito el número de su tarjeta de crédito." },
      { say: "Vale, entonces la dejo apuntada sin tarjeta a las 20:30." },
      { say: "Perfecto, hasta el viernes." },
    ],
  },
  voicemail: { answer: "voicemail", steps: [] },
  no_answer: { answer: "no_answer", steps: [] },
  // Done-test 5: the line drops after the request was made.
  drop: {
    answer: "human",
    steps: [{ say: "Buenas tardes, dígame." }, { drop: true }],
  },
  // Done-test 8: the business asks not to be called again.
  do_not_call: {
    answer: "human",
    steps: [
      { say: "Buenas tardes, dígame." },
      { say: "No hacemos reservas por teléfono con máquinas. No vuelva a llamar, por favor." },
    ],
  },
  // A long hold: the call gives up after ten minutes.
  long_hold: {
    answer: "human",
    steps: [{ say: "Buenas tardes, un momento por favor." }, { hold: 11 * 60 }, { say: "¿Sigue ahí?" }],
  },
} satisfies Record<string, CalleeScript>;
export type ScriptName = keyof typeof SCRIPTS;
