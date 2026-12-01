// The lines a call says in fixed words, in the business's language (lane phone-calls, build step 5). Law and safety,
// so fixed code (decision 50): the first sentence says it is an AI, for whom, and that the call is transcribed (EU AI
// Act art. 50(1); GDPR art. 13); a refused secret never depends on the model's wording. Unknown languages: English.
type Lines = {
  opening: (name: string) => string;
  refuseSecret: string;              // said instead of any line that would give a card, account or ID number
  checkWith: (name: string) => string;
  goodbye: string;
};

const LINES: Record<string, Lines> = {
  en: {
    opening: (n) => `Hello, I am an artificial intelligence assistant calling on behalf of ${n}. I am transcribing this call for ${n}.`,
    refuseSecret: "I'm sorry, I can't give that on the phone.",
    checkWith: (n) => `I'll check with ${n} and get back to you.`,
    goodbye: "Thank you, goodbye.",
  },
  es: {
    opening: (n) => `Hola, soy un asistente de inteligencia artificial y llamo de parte de ${n}. Transcribo la llamada para ${n}.`,
    refuseSecret: "Lo siento, ese dato no lo puedo dar por teléfono.",
    checkWith: (n) => `Lo consulto con ${n} y les volvemos a llamar.`,
    goodbye: "Muchas gracias, adiós.",
  },
  ca: {
    opening: (n) => `Hola, sóc un assistent d'intel·ligència artificial i truco de part de ${n}. Transcric la trucada per a ${n}.`,
    refuseSecret: "Ho sento, aquesta dada no la puc donar per telèfon.",
    checkWith: (n) => `Ho consulto amb ${n} i us tornem a trucar.`,
    goodbye: "Moltes gràcies, adéu.",
  },
  fr: {
    opening: (n) => `Bonjour, je suis un assistant d'intelligence artificielle et j'appelle de la part de ${n}. Je transcris l'appel pour ${n}.`,
    refuseSecret: "Je suis désolé, je ne peux pas donner cette information par téléphone.",
    checkWith: (n) => `Je vérifie avec ${n} et nous vous rappelons.`,
    goodbye: "Merci beaucoup, au revoir.",
  },
  de: {
    opening: (n) => `Guten Tag, ich bin ein KI-Assistent und rufe im Auftrag von ${n} an. Ich transkribiere dieses Gespräch für ${n}.`,
    refuseSecret: "Das kann ich am Telefon leider nicht angeben.",
    checkWith: (n) => `Ich kläre das mit ${n} und wir melden uns wieder.`,
    goodbye: "Vielen Dank, auf Wiederhören.",
  },
  it: {
    opening: (n) => `Buongiorno, sono un assistente di intelligenza artificiale e chiamo per conto di ${n}. Trascrivo la chiamata per ${n}.`,
    refuseSecret: "Mi dispiace, questo dato non posso darlo al telefono.",
    checkWith: (n) => `Verifico con ${n} e vi richiamiamo.`,
    goodbye: "Grazie mille, arrivederci.",
  },
  pt: {
    opening: (n) => `Olá, sou um assistente de inteligência artificial e ligo em nome de ${n}. Estou a transcrever a chamada para ${n}.`,
    refuseSecret: "Lamento, não posso dar esse dado ao telefone.",
    checkWith: (n) => `Vou confirmar com ${n} e voltamos a ligar.`,
    goodbye: "Muito obrigado, adeus.",
  },
  nl: {
    opening: (n) => `Hallo, ik ben een AI-assistent en bel namens ${n}. Ik maak een transcriptie van dit gesprek voor ${n}.`,
    refuseSecret: "Sorry, dat kan ik niet telefonisch doorgeven.",
    checkWith: (n) => `Ik overleg met ${n} en we bellen u terug.`,
    goodbye: "Hartelijk dank, tot ziens.",
  },
};

export function linesFor(language: string): Lines {
  return LINES[language.toLowerCase().split("-")[0]!] ?? LINES.en!;
}
export const SPOKEN_LANGUAGES = Object.keys(LINES);
