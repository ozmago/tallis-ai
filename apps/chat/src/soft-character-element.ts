import { html, render, svg } from "lit";
import { IDENTITY_MARK } from "../../../cell/server/identity-mark.mjs";

// One optimized, content-addressed image, shared by all rendered task characters.
const BODY = new URL("./soft-body.png", import.meta.url).href;
// Only an observed live task can nod. DOM moves, repaint, task switches and history never replay it.
const live = new Set<string>();
const finished = new Set<string>();
function remember(set: Set<string>, key: string) {
  set.add(key);
  if (set.size > 256) set.delete(set.values().next().value!);
}

class SoftCharacter extends HTMLElement {
  static observedAttributes = ["state", "turn", "size", "terminal"];
  private previous = "";
  private finish: Animation | null = null;
  private preference = matchMedia("(prefers-reduced-motion: reduce)");
  private reduce = () => { if (this.preference.matches) { this.finish?.cancel(); this.finish = null; } };
  private queued = false;
  connectedCallback() { this.preference.addEventListener("change", this.reduce); this.schedule(); }
  disconnectedCallback() {
    this.preference.removeEventListener("change", this.reduce); this.finish?.cancel();
    this.leave(this.getAttribute("turn"));
  }
  attributeChangedCallback(name: string, before: string | null, after: string | null) {
    if (before === after) return;
    if (name === "turn") this.leave(before);
    this.schedule();
  }
  private leave(turn: string | null) {
    if (!turn) return;
    // A same-render work -> answer replacement keeps eligibility. Leaving this task view retires it.
    queueMicrotask(() => {
      if (![...document.querySelectorAll("tallis-character")].some(el => el.getAttribute("turn") === turn)) live.delete(turn);
    });
  }
  private schedule() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (this.isConnected) this.paint(); });
  }
  private paint() {
    const state = this.getAttribute("state") ?? "blocked";
    const turn = this.getAttribute("turn") ?? "";
    const flat = ["16", "24"].includes(this.getAttribute("size") ?? "32");
    const body = this.querySelector(".soft-character-body");
    const pose = body ? getComputedStyle(body).transform : "none";
    const changed = this.previous !== `${turn}:${state}`;
    this.finish?.cancel(); this.finish = null;
    // No formatting text nodes: this decoration contributes zero text to its status ancestor.
    const art = flat ? html`<svg viewBox="0 0 100 100" aria-hidden="true">${svg`<path class="soft-character-flat" d=${IDENTITY_MARK.body}/>`}</svg>`
      : html`<img src=${BODY} width="128" height="128" loading="lazy" decoding="async" alt="">`;
    const openEyes = IDENTITY_MARK.eyes.map(({ cx, cy, rx, ry }) => svg`<ellipse
      cx=${cx} cy=${cy} rx=${rx} ry=${ry} transform=${`rotate(${IDENTITY_MARK.eyeRotation} ${cx} ${cy})`}/>`);
    const closedEyes = IDENTITY_MARK.closedEyes.map(path => svg`<path d=${path}/>`);
    const face = svg`<g class="soft-character-gaze"><g class="soft-character-eyes"><g class="soft-character-open">${openEyes}</g><g class="soft-character-closed">${closedEyes}</g></g></g>`;
    render(html`<span class="soft-character-body">${art}<svg class="soft-character-face" viewBox="0 0 100 100" aria-hidden="true">${face}</svg></span>`, this);
    if (turn && state === "working") remember(live, turn);
    const nod = turn && state === "success" && live.has(turn) && !finished.has(turn);
    if (this.hasAttribute("terminal") && turn) { remember(finished, turn); live.delete(turn); }
    if (changed && state !== "working" && !this.preference.matches) {
      const target = this.querySelector(".soft-character-body")!;
      const start = pose === "none" ? "translateY(0) rotate(0deg)" : pose;
      const frames = nod ? [{ transform: start }, { transform: "translateY(2%) rotate(1.5deg)", offset: .4 },
        { transform: "translateY(-.4%) rotate(-.5deg)", offset: .7 }, { transform: "translateY(0) rotate(0deg)" }]
        : this.previous ? [{ transform: start }, { transform: "translateY(0) rotate(0deg)" }] : null;
      if (frames) {
        this.finish = target.animate(frames, { duration: nod ? 750 : 300, easing: "ease-in-out", iterations: 1 });
        this.finish.id = nod ? "character-finish" : "character-settle";
      }
    }
    this.previous = `${turn}:${state}`;
  }
}
customElements.define("tallis-character", SoftCharacter);
