// What an ordinary click on an element could do, from its DOM semantics. One input to the verdict;
// the network gate is the boundary. [F05]
import { OUTWARD_GUARD, type InteractionClassification, type PageElement } from "@tallis/contracts";
import type { ElementMeta } from "./facts.ts";

export function elementEffect(meta: ElementMeta): InteractionClassification["element"] {
  const dom = meta.dom;
  if (!dom) return "unknown";                            // the page's facts were not read
  // A submit control of a form that does not declare method="get" can post a change.
  if (dom.isSubmit) {
    return dom.formMethod === "get" ? "read_only" : "mutation_capable";
  }
  if (dom.tag === "a" && meta.href) {
    if (dom.download) return "unknown";
    if (/^javascript:/i.test(meta.href)) return "unknown";
    return meta.role === "link" ? "read_only" : "unknown";
  }
  if (meta.textbox) return "unknown";                    // typing can autosave; the gate decides
  return "unknown";                                      // script handlers: the gate decides
}

export function classifyClick(el: PageElement, meta: ElementMeta): Omit<InteractionClassification, "blockedRequests"> {
  const element = elementEffect(meta);
  const labelMatchesGuard = OUTWARD_GUARD.test(el.name);
  // Jev (network_gate_decides, 0.95): the label regex never refuses on its own; a mutation-capable
  // element is refused before the click; the network gate decides the rest.
  const verdict = element === "mutation_capable" ? "refuse" : "allow";
  return { element, labelMatchesGuard, verdict };
}
