import { html } from "lit";
import type { CharacterState } from "./task-character.ts";

let loading: Promise<unknown> | null = null;
// Decoration never delays the chat's initial render or its readable task words.
export const softCharacter = (state: CharacterState, turn: string, size: 16 | 24 | 32 = 32, terminal = false) => {
  loading ??= import("./soft-character-element.ts").catch(() => { loading = null; });
  return html`<tallis-character state=${state} turn=${turn} size=${size} ?terminal=${terminal} aria-hidden="true"></tallis-character>`;
};
