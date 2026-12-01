// Scripted model for the isolated fixture cell; never used by a real cell.
function refFor(page, label) {
  for (const line of page.split("\n")) {
    const match = line.match(/^\[(e\d+)\]\s+\S+\s+"(.*?)"/);
    if (match && label.test(match[2])) return match[1];
  }
  throw new Error(`fixture model could not find ${label}`);
}

export function nextTool(prompt) {
  const page = prompt.slice(prompt.lastIndexOf("CURRENT PAGE:"));
  const target = prompt.match(/TARGETS:\n\s*0:\s*(https?:\/\/\S+)/)?.[1];
  const job = prompt.match(/JOB \([^\n]*\):\n([\s\S]*?)\nTARGETS:/)?.[1] ?? "";
  if (!target && /\bpdf\b/i.test(job)) {
    const history = prompt.match(/STEPS SO FAR:\n([\s\S]*?)(?:\n[A-Z][A-Z ]+:|$)/)?.[1] ?? "";
    const lastSave = history.split("\n").filter((line) => /saveFile/.test(line)).at(-1) ?? "";
    if (/saveFile.*→ saved file_/.test(lastSave)) return { name: "finish", arguments: { summary: "Saved Page.pdf in Files." } };
    if (/saveFile.*→ refused/.test(lastSave)) return { name: "finish", arguments: { summary: "Not saved: the page could not be saved. Open the browser and try again." } };
    const selected = job.match(/Selected page URL \(from the customer's browser\): (https?:\/\/[^\s]+)/)?.[1];
    if (selected && !page.includes(`# profile page ${selected}`) && !history.includes(`navigate url=${selected} → ok`)) return { name: "navigate", arguments: { url: selected } };
    return { name: "saveFile", arguments: { name: "Page", kind: "page" } };
  }
  if (!target) return { name: "finish", arguments: { summary: "No profile target was supplied." } };
  if (/RECEIPTS:\n(?!\s*none yet)/.test(prompt)) {
    return { name: "finish", arguments: { summary: "Invitation sent." } };
  }
  if (/WARNING: this is a sign_in page/.test(page)) {
    return { name: "requestHelp", arguments: { reason: "Please sign in, then hand the browser back." } };
  }
  if (page.includes("no page yet") || !page.includes(`# profile page ${target}`)) {
    return { name: "navigate", arguments: { url: target } };
  }
  if (/"Send without a note"/.test(page)) {
    return {
      name: "outwardAction",
      arguments: {
        kind: "linkedin.connect",
        ref: refFor(page, /^Send without a note$/),
        targetIndex: 0,
        reason: "The customer asked to connect.",
      },
    };
  }
  return { name: "click", arguments: { ref: refFor(page, /^(Invite .* to connect|Connect)$/) } };
}

