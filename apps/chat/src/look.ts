import { IDENTITY_MARK } from "../../../cell/server/identity-mark.mjs";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
// make-it-yours (decision 57): the cell's own look, its name, color and mark, as GET /chat/look gives it. Every Tallis
// looks like its owner's from the first minute with no question; "Make it yours" comes once, after the first finished
// job, and stays in Settings. The cell keeps the lists of colors and marks; the chat keeps no copy.
import { html, nothing, svg } from "lit";
import { directive, Directive, type PartInfo, PartType, type ElementPart } from "lit/directive.js";
import { icon } from "./view-common";
import type { Look, LookMark } from "./types";
import { t } from "./i18n.ts";

export type { Look, LookColor, LookMark } from "./types";

// The editor's state in the shell: the name being typed, a change on its way, the cell's last error.
export type LookEdit = { open: boolean; name: string; busy: boolean; error: string };
export const closedEdit = (): LookEdit => ({ open: false, name: "", busy: false, error: "" });

export const NAME_MAX = 24;

// The look on the page: the accent (marks, the send button, the live screen's frame) and the browser bar. Set as style
// properties: the page's CSP refuses a style attribute.
export function applyLook(look: Look, doc: Document = document) {
  const root = doc.documentElement.style;
  root.setProperty("--accent", look.color.hex);
  root.setProperty("--accent-soft", look.color.soft);
  root.setProperty("--accent-on-dark", look.color.onDark);
  doc.querySelector('meta[name="theme-color"]')?.setAttribute("content", look.color.hex);
}

// Saved looks keep their existing mark; the approved identity fills an uncustomized or loading slot.
export function markIcon(look: (Pick<Look, "mark"> & Partial<Pick<Look, "custom">>) | null, size: "" | "small" | "tiny" = "small") {
  if (!look || look.custom === false) return html`<span class="tallis-mark ${size} default-mark" data-look-mark=${look?.mark.id ?? nothing}><svg viewBox="0 0 100 100" data-default-mark aria-hidden="true">${unsafeSVG(IDENTITY_MARK.svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<title[^>]*>[^<]*<\/title>/, ""))}</svg></span>`;
  return html`<span class="tallis-mark ${size} with-look" data-look-mark=${look.mark.id}>${markSvg(look.mark)}</span>`;
}
export const markSvg = (mark: LookMark) => html`<svg viewBox="0 0 24 24" aria-hidden="true">${svg`<path d=${mark.path} fill="currentColor" fill-rule="evenodd"></path>`}</svg>`;

export type LookActions = {
  onOpen(): void; onClose(): void; onName(text: string): void; onSaveName(): void;
  onColor(id: string): void; onMark(id: string): void; onShuffle(): void; onOpenMemory(): void;
};

// The editor: the name, the colors, the marks, Shuffle, and a way to Memory. Every tap saves at once (no Save but the
// name's). Phone first: two rows of six 44 px swatches fit 358 px.
export function lookEditor(look: Look, edit: LookEdit, a: LookActions) {
  const name = edit.name;
  return html`<div class="look-editor" data-look-editor>
    <form class="look-name" @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSaveName(); }}>
      <label for="look-name">${t("look.name")}</label>
      <input id="look-name" type="text" maxlength=${NAME_MAX} autocomplete="off" placeholder="Tallis" .value=${name} ?disabled=${edit.busy}
        @input=${(event: Event) => a.onName((event.currentTarget as HTMLInputElement).value)}>
      <button type="submit" class="button secondary small" data-look-save ?disabled=${edit.busy || name.trim() === look.name}>${t("common.save")}</button>
    </form>
    <div class="look-swatches" role="radiogroup" aria-label=${t("look.color")}>${look.choices.colors.map((c) => html`<button type="button" role="radio"
      class="look-swatch color-${c.id}" data-look-color=${c.id} aria-label=${t("look.choiceName", c.id)} aria-checked=${c.id === look.color.id ? "true" : "false"} ?disabled=${edit.busy}
      @click=${() => a.onColor(c.id)}><span class="swatch-fill" ${paint(c.hex)}></span></button>`)}</div>
    <div class="look-swatches" role="radiogroup" aria-label=${t("look.mark")}>${look.choices.marks.map((m) => html`<button type="button" role="radio"
      class="look-swatch look-mark-choice" data-look-mark-choice=${m.id} aria-label=${t("look.choiceName", m.id)} aria-checked=${m.id === look.mark.id ? "true" : "false"} ?disabled=${edit.busy}
      @click=${() => a.onMark(m.id)}>${markSvg(m)}</button>`)}</div>
    <div class="inline-actions look-actions">
      <button type="button" class="button secondary" data-look-shuffle ?disabled=${edit.busy} @click=${() => a.onShuffle()}>${icon("shuffle", 16)}<span>${t("look.shuffle")}</span></button>
      <button type="button" class="link-inline" data-look-memory @click=${() => a.onOpenMemory()}>${t("look.memory")}</button>
    </div>
    ${edit.error ? html`<p class="decision warn" role="alert">${edit.error}</p>` : nothing}
  </div>`;
}

// One short line under the first finished job: the mark and "Make it yours"; a tap opens the editor in place.
export function makeItYoursLine(look: Look, edit: LookEdit, a: LookActions) {
  return html`<div class="make-it-yours" data-make-it-yours=${look.firstDoneRunId ?? ""}>
    <div class="miy-row">${markIcon(look, "tiny")}
      <button type="button" class="link-inline miy-open" data-miy-open aria-expanded=${edit.open ? "true" : "false"} @click=${() => (edit.open ? a.onClose() : a.onOpen())}>${t("look.makeItYours")}</button>
      <button type="button" class="icon-button miy-close" data-miy-close aria-label=${t("common.close")} @click=${() => a.onClose()}>${icon("x", 16)}</button></div>
    ${edit.open ? lookEditor(look, edit, a) : nothing}</div>`;
}

// A swatch's color, set as a style property (CSP refuses a style attribute).
class PaintDirective extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error("paint() goes on an element");
  }
  update(part: ElementPart, [hex]: [string]) {
    (part.element as HTMLElement).style.background = hex;
    return this.render(hex);
  }
  render(_hex: string) { return nothing; }
}
const paint = directive(PaintDirective);
