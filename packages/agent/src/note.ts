// The model's reason for an outward action becomes the agent's note (lane approval-card): the approval card
// shows it set apart as the agent's words, never as the action's description. It is untrusted model text,
// so it stays one short plain line: no control or direction-changing characters (which could make it
// look like another part of the card), no zero-width characters, whitespace collapsed, at most 280 characters.
export const AGENT_NOTE_MAX = 280;

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]/g;

export function agentNote(text: unknown): string {
  const plain = String(text ?? "").normalize("NFC").replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(plain);                     // by code point: never half a surrogate pair
  return chars.length > AGENT_NOTE_MAX ? `${chars.slice(0, AGENT_NOTE_MAX - 1).join("").trimEnd()}…` : plain;
}
