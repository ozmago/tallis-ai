import { SIGN_IN_REASON } from "./help-state.ts";
export { SIGN_IN_REASON } from "./help-state.ts";
import { actionResult, actionResultLine, actionItems, receiptIsDone, plainSaveFailure, type ActionResult } from "./action-result";
import { runApprovalState } from "./chat-list.ts";
import { html, nothing, render } from "lit";
import type { ChatRow, HandOff, OfferService, CheckBackView, OutwardKind, ProofView, Suggestion } from "./types";
import { formatBytes, icon } from "./view-common";
import { markdown, plainText, safeHref } from "./markdown";
import { mailRow } from "./mail";
import { SAVED_LINE, missionLine, nextStepChips, suggestionCards, welcomeCard, type MissionState, type WelcomeField, type WelcomeState } from "./onboarding";
import { attachmentChips, fileChip, fileLine, type Attachment } from "./files";
import type { FileRef } from "./types";
import { aheadLabel, cardDay, dayKey, dayLabel, expiresLine, fullDate, minutesLeft, shortTime } from "./dates";
import { agentNote, stepLine, workedFor } from "./card-text";
import { unsaid } from "./question";
import { ACCOUNT_LINE, ACCOUNT_NAME } from "./account-card";
import { speakButton, speakSwitch, voiceButton, voiceStrip, type VoiceActions, type VoiceView } from "./voice-ui";
import { learnedLine } from "./learned";
import { makeItYoursLine, type Look, type LookActions, type LookEdit } from "./look";
import { countsOfReceipt, shareButton, shareable, type ShareCounts } from "./share";
import { pushAskLine } from "./notifications";
import { ellisCard, type EllisActions, type EllisCard } from "./ellis.ts";
import { callCard, callReceipt, type CallActions } from "./phone-call";
import { locale, t } from "./i18n.ts";
import { weekCard, type WeekView } from "./week-card";
import type { PlanPrice } from "./tallis-bridge";

// Risk fallback details belong in broker records, not the customer's approval card.
// Keep substantive concerns (recipient, scope, tone, privacy) and action warnings verbatim.
const riskDiagnostic = /^(?:No risk check is set up, so the customer decides\.|No spending budget is left for the risk check\.|The risk check[^.]*\.)$/;
const linkedRiskReason = "This is the safety check your plan mentioned. Approve to continue.";
function customerPolicyText(text: string, warning = false): string {
  if (text === linkedRiskReason) return warning ? "" : t("chat.card.reviewAction");
  const sentences = text.split(/(?<=\.)\s+/);
  let diagnostic = false;
  const kept = sentences.filter((sentence) => {
    if (riskDiagnostic.test(sentence)) { diagnostic = true; return false; }
    return true;
  });
  if (diagnostic && !warning) kept.push(t("chat.card.reviewAction"));
  return kept.join(" ");
}

// prices-shown: the plan's price as the customer pays it, in the plan record's currency (never a fixed "$").
const moneyOf = (price: PlanPrice) => t("chat.money", price.amount, price.currency);

type ChatActions = {
  legacyCards?: boolean;
  relationshipReady?(runId:string):boolean;
  relationshipStatus?(runId:string,url:string):"pending"|"connected"|"invited-by-receipt"|"unknown"|undefined;
  draft: string; busy: boolean; blocked: boolean; mock: boolean;
  feedback?: unknown;
  waitingTaskName?: string | null; servedTask?: string | null; browserTeaching?: unknown;
  helpMail?: boolean; helpMailLink?: { open: boolean; busy: boolean; note: string };
  onHelpPasteLink?(): void; onHelpLink?(text: string): void;
  // named-agents lane: the selected agent's name over its conversation, and any agent's name by id (a queued row).
  title: string; agentName(agentId: string): string | null;
  // task-first: the agent the task uses (its id on the title; its name in small words only when it is not the default).
  agentId?: string; agentLine?: string | null;
  newChat?: unknown;   // lane chats: New chat at the top of the chat (absent on a cell from before chats)
  // first-run (2026-10-12: "the user won't be able to see that they can change the name"): a Rename button beside the
  // name, and the name box in its place while renaming. canRename: the cell's agent list is in.
  canRename: boolean; rename: { text: string; busy: boolean; error: string } | null;


  titleMenu?: boolean; onTitleMenu?(open: boolean): void; titleMenuView?: unknown;
  canResumeSaved?(runId: string): boolean;
  savedResumeBusy?(runId: string): boolean;
  savedContinued?(runId: string): boolean;
  savedResumeFailed?(runId: string): boolean;
  onResumeSaved?(runId: string): void;
  recoverRunId?: string | null;   // desktop-workspace: the one run end that may offer Continue or Start again
  // mobile-polish: on a phone the name, its menu and New chat live in the one top bar (the shell's), not here.
  phone: boolean;
  onStartRename(): void; onRenameText(text: string): void; onSaveRename(): void; onCancelRename(): void;
  status: { text: string; waiting: boolean; pending?: true; runId?: string }[];
  onQuick(text: string): void; onStartMessage(url: string): void;
  pausedRunId?: string; onContinue?(): void; onStopHold?(): void; browserDriving?: boolean; onTakeOver?(): void;
  onDraft(text: string): void; onSend(): void; onScroll(atBottom: boolean): void;
  // lane voice (7u): the microphone (null: this browser has none) and its handlers.
  voice?: VoiceView | null; voiceActions?: VoiceActions;
  // lane voice-mode: the composer's switch for spoken answers (null: no speech engine), and Undo on a request just
  // sent by voice (null: none).
  speakAnswers?: { on: boolean; active: boolean; onToggle(): void } | null;
  voiceUndo?: { messageId: string; busy: boolean; error: string } | null;
  onVoiceUndo?(): void;
  onAnswer(proposalId: string, answer: "approved" | "rejected"): void;
  // reject-reason: Reject opens one optional line; Send no answers with it, Cancel closes it.
  onRejectLine(proposalId: string, open: boolean): void; onRejectInput(proposalId: string, text: string): void;
  onSignIn(helpId: string): void; onHandback(helpId: string, anyway?: boolean): void;
  // pane-direct: the browser is inside the chat: beside it on a wide screen (one button shows or hides it), over it on
  // a narrow one (Open the browser).
  onOpenBrowser(): void;
  // live-tab-q: the task whose sign-in holds the browser while a request here waits: its title (null when not known),
  // or null when it is this very task; Go to it opens it.
  heldTask?(agentId: string, chatId: string): { title: string | null } | null;
  onGoToTask?(agentId: string, chatId: string): void;
  wide: boolean; browserUnavailable?: boolean; paneOpen: boolean; onTogglePane(): void;

  liveCode?: string;
  onOpenMail(mailId: string): void;
  onCancel(jobId: string): void;
  // Connections lane: the agent's offer card. Connect opens that card on the Connections tab; Not now is kept.
  onOfferConnect(service: OfferService): void; onOfferNotNow(service: OfferService): void;
  // drive-it slice 3: a contact card's draft as the customer edits it, Use and Not this person.
  // 7h: the table card (name editable before Make table) and a run's changes (open the table, Undo).
  onTableCardName(proposalId: string, name: string): void; onTableCardAnswer(proposalId: string, answer: "approved" | "rejected"): void;
  onAccountChangeAnswer(changeId: string, answer: "approved" | "rejected"): void;
  // mcp-client: an app call card's Approve or Not now, and an unknown call's "It happened" or "It did not".
  onAppCallAnswer(callId: string, answer: "approved" | "rejected"): void;
  onAppCallSettle(callId: string, happened: boolean): void;
  onOpenTable(tableId: string): void; onUndoTable(runId: string, tableId: string): void;
  // people-track: the offer's Yes / Not now, and a person's view (from a nudge).
  onPeopleOffer?(on: boolean): void; onOpenPerson?(rowId: string): void;
  onContactDraft(contactId: string, text: string): void; onContactUse(contactId: string): void; onContactDismiss(contactId: string): void;
  // privacy-guard: the one tap answer to "Use <words> ...?".
  onPrivateAsk(askId: string, answer: "yes" | "leave_out"): void;
  // send-once: Try again on a result our own safety check stopped before it left.
  onRetry(receiptId: string): void;
  // Lane recheck (decision 46): the customer's answer on an unknown outcome Tallis could not settle by looking again.
  onResolveAttempt(attemptId: string, state: "done" | "not_done"): void;
  // proof lane (7t): a receipt's proof (by receipt id), its picture's local address once fetched (null: loading), and
  // a tap that opens it full size.
  proofOf?(receiptId: string): ProofView | null; proofSrc?(proofId: string): string | null; onOpenProof?(proofId: string): void;
  // one-tap-job: the plan card's ticks and its one tap; an end report's answer (starts one follow-up job).
  onPlanTick(planId: string, lineId: string): void; onPlanAnswer(planId: string, answer: "approved" | "rejected"): void;
  // invite-rewards: one line under the day's first card the customer approved (that card's id); Not now hides it 14 days.
  inviteAsk: { cardId: string; url: string } | null; onInviteNotNow(): void;
  // review-ask: one line under the 3rd finished job's end (null: none, or a job is running); Review or Not now.
  reviewAsk?: { runId: string; url: string } | null; onReviewAnswer?(answer: "review" | "not_now"): void;
  // share-at-wow: "Share this?" under the end of a job whose first card was approved (the run; null: no line).
  shareAsk?: { runId: string } | null; onShareAsk?(runId: string): void;
  // weekly-summary: the "Your week" card at the end of the chat (null: none), and its Close.
  week?: WeekView | null; onWeekClose?(): void;
  onReportAnswer(reportId: string, questionId: string, optionId: string): void;
  onOpenSite?(site: string): void;   // polish-small item 5: a site a run could not read, opened in the live screen
  onCancelCheckBack(reportId: string, questionId: string): void;   // follow-ups: Cancel on a check back that waits
  onOpenRoutines(): void;                                           // routines (7w): the Routines tab, from a repeat's line
  // stuck-jobs: "Stop this job" on a card a run waits on (help, approval, Allow?). The run ends with nothing sent.
  onStopJob(runId: string): void;
  onReplaceSignIn?(jobId: string, runId: string): void;
  // round5-fixes item 7: Edit on the customer's last message while its job took no outward step (null: none).
  edit?: { messageId: string; busy: boolean; error: string } | null;
  onEdit?(): void;
  // 7r: "Keep as instruction" under the customer's latest message, like Edit (absent: not offered, e.g. a cell from
  // before agents).
  keep?: { messageId: string } | null;
  onKeepInstruction?(text: string): void;
  // 7r: the chat title's Instructions button (wide screens; the phone has it in the agent's menu).
  onInstructions?(): void;
  // 7e (onboarding-a): the welcome, the cards and the next-step chips. A tap only fills the box.
  welcome: WelcomeState | null; saved: boolean;
  aiLine: boolean;   // CX16: the AI line in the empty chat, until this device sent its first message
  // ND3b (native cells, phone layout; wider screens have the rail's Settings): a quiet Settings link under the AI line,
  // as long as the AI line shows (absent: none).
  onSettings?(): void;
  cards: readonly Suggestion[]; ideasOpen: boolean; ideas: boolean;
  chips: ReadonlyMap<string, readonly Suggestion[]>;
  onWelcomeInput(field: WelcomeField, text: string): void; onWelcomeNext(): void; onWelcomeSkip(): void; onWelcomeSkipAll(): void;
  // lane onboarding-mission: the task's agent's mission (its job), on the new-task screen; Edit makes it a field.
  mission?: MissionState | null;
  onMissionEdit?(): void; onMissionInput?(text: string): void; onMissionSave?(): void; onMissionCancel?(): void;
  onCard(card: Suggestion): void; onCardNotNow(card: Suggestion): void; onIdeas(): void;
  onChip(chip: Suggestion): void; onChipNotNow(chip: Suggestion): void;
  // files lane: the composer's attachments (paperclip, drop, paste) and the file chips in the chat.
  attachments: readonly Attachment[];
  textOnly?: boolean;
  // point-at-page: the part of the page the next message points at (its label), and the chip's x.
  point: { label: string } | null; onClearPoint(): void;
  onAttach(files: FileList | File[] | null): void; onRemoveAttachment(key: string): void; onOpenFile(file: FileRef): void; onPrepareShare(file: FileRef): void; onShareFile(file: FileRef): void;
  // 7g: the brain line's button opens the Memory tab.
  onOpenMemory(): void;
  // lane memory-learns: Undo on a "Tallis learned" line (absent: no line is drawn).
  onUndoLearned?(runId: string, id: string): void;
  // run-end-reasons and plans lanes: an end card's Message the founder (opens the same box as the menu), the clock a
  // wait is checked against, and the upgrade button's words (null: no plan to upgrade to, the button is not shown).
  onContactFounder(): void; now(): number; planBlocked: boolean;
  upgrade: { name: string; times: number; price: PlanPrice; asking: boolean; busy: boolean; baseName: string } | null;
  onUpgrade(): void; onUpgradeNotNow(): void;
  // upgrade-at-limit: a trial or Stripe plan pays on the sign-in site. Links there (null: nowhere to pay, no button):
  // the next plan, and for a trial its own plan started now. opened: a link was tapped, so the card says Upgrading.
  sitePlan: { paidBy: "trial" | "stripe"; upgrade: { name: string; times: number; price: PlanPrice; href: string } | null;
    start: { name: string; price: PlanPrice; href: string } | null; opened: boolean } | null;
  onSiteUpgradeOpened(): void;
  // QM1: the plan's name once it moved since this page opened (an upgrade here or on the sign-in site; null: it did not).
  planMoved?: string | null;
  // usage-clarity: the grey line above the box when few jobs are left (null: none).
  lowLine: string | null;
  // Other tasks are linked from the composer; the legacy stopAll state enables inline run stops.
  otherJobs?: number; onOtherJobs?: () => void;
  stopAll?: { count: number; busy: boolean; error: string } | null; onStopAll?: () => void;
  // browser-jobs: Stop on each job's live line while two or more jobs are going (the others go on).
  onStopRun?: (runId: string) => void;
  // make-it-yours: the cell's look (null: not in yet, or an older cell), the "Make it yours" line under the first
  // finished job, and Share on a finished action with proof (counts only).
  look?: Look | null; lookEdit?: LookEdit; lookActions?: LookActions; onShare?(counts: ShareCounts, jobId?: string): void;
  // Push notifications (7q): one line above the box after this device's first job (null: none).
  deliveryLine?(runId: string, at: string): string | null;
  pushAsk?: { busy: boolean } | null; onPushOn?(): void; onPushNotNow?(): void;
  // cohorts: the one disappointment question above the box (null: none, or a job is running).
  ellis?: EllisCard | null; ellisActions?: EllisActions;
  // outcome-signals: a finished answer was copied (a count for its run's job).
  onCopied?(runId: string): void;
  // ux-keep-result-hint: keep an answer in Files (its plain text as a .txt file); true when it was saved.
  saveAnswer?(text: string): Promise<boolean>;
} & CallActions;   // lane phone-calls: the live line, End call and a call's transcript

// Always there, not only when the agent asks: the customer may sign in to a site first.
// V7: the message box grows with its text up to its CSS max-height, then scrolls (CSSOM: the CSP allows no style attribute).
// The text last fitted: a render with the same text measures nothing (no layout per frame while a swipe renders); a
// resize fits again (force).
const fitted = new WeakMap<HTMLTextAreaElement, string>();
export function fitBox(box: HTMLTextAreaElement | null, force = false) {
  if (!box) return;
  if (!force && fitted.get(box) === box.value) return;
  fitted.set(box, box.value);
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight}px`;
}
// ui-simplify U7: while the browser is open its own head hides it (one control, where the browser is); the chat's header
// offers it only while it is hidden.
function browserBar(actions: ChatActions) {
  if (actions.browserUnavailable) return nothing;
  if (actions.wide && !actions.paneOpen) return html`<div class="browser-bar" data-browser-bar>
    <button class="button secondary" data-toggle-pane aria-pressed="false" @click=${() => actions.onTogglePane()}>${t("browser.taskAction", t("chat.showBrowser"), actions.waitingTaskName)}</button>
  </div>`;
  // phone-swipe: on a phone the bottom switch (and a swipe) shows the browser; the header needs no button.
  return nothing;
}

const ACTION_KEY = {
  "linkedin.connect": "chat.action.connect", "linkedin.connect_note": "chat.action.connectNote",
  "linkedin.message": "chat.action.message", "web.other": "chat.action.webOther", "web.upload": "chat.action.webUpload", "mcp.tool": "chat.action.connectedApp",
  "phone.call": "chat.action.phoneCall",
} as const satisfies Record<OutwardKind, Parameters<typeof t>[0]>;
// The action's words, or null for a kind this page does not know (a newer cell).
const actionLabel = (kind: string): string | null => (Object.hasOwn(ACTION_KEY, kind) ? t(ACTION_KEY[kind as OutwardKind]) : null);
// Characters that do not show, or that turn the text around, are shown by their code instead, so the card
// shows every character that will be sent (the note and the name come already cleaned by the cell).
// Every default-ignorable, format, control (but a line break or a tab), bidi-control and private-use character, by
// Unicode property, never by a hand-kept list (review f9): U+034F and the variation selectors U+E0100-U+E01EF too.
const HIDDEN = /(?![\n\t])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Bidi_Control}\p{Co}\p{Cs}\u2028\u2029\u115f\u1160\u3164\uffa0]/gu;
export const visibleText = (text: string) => text.replace(HIDDEN, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
// Only a web link is a link; anything else shows as text.
const webLink = (url: string) => /^https?:\/\//i.test(url) ? html`<a href=${url} target="_blank" rel="noopener noreferrer">${url}</a>` : html`<span>${url}</span>`;

// What Approve covers, on every open card (user-voice change list, line 13). True in every policy: the broker binds
// the approval to this action's hash and claims it at most once. It never says the next action asks: with Preview off
// a risk check may let it run.
const ANSWER_KEY = { approved: "chat.answer.approved", rejected: "chat.answer.rejected", expired: "chat.answer.expired" } as const;
const HELP_CLOSED_KEY = {
  handed_back: "chat.help.handedBack", expired: "chat.help.expired", revoked: "chat.help.revoked", disconnected: "chat.help.disconnected",
} as const;
// SF3: only the page can make Done available. A slow or unread sign-in gets a quiet escape,
// never a time-based claim that sign-in finished.
type HelpPageState = { handbackFailed?: boolean; reason?: string; still?: boolean; pageSignIn?: boolean; shownAt?: number };
const ordinaryHelp = (item: HelpPageState) => item.reason !== undefined && !SIGN_IN_REASON.test(item.reason);
export const helpDoneShown = (item: HelpPageState) => !item.handbackFailed && (ordinaryHelp(item) || (item.pageSignIn === false && item.still !== true));
export const helpAnywayShown = (item: HelpPageState) => item.handbackFailed ? false : ordinaryHelp(item) ? item.still === true
  : !helpDoneShown(item) && item.shownAt !== undefined && Date.now() - item.shownAt >= 180_000;
const helpClosedText = (closed: string) => (Object.hasOwn(HELP_CLOSED_KEY, closed) ? t(HELP_CLOSED_KEY[closed as keyof typeof HELP_CLOSED_KEY]) : t("chat.help.closed"));
// stuck-jobs (2026-10-10, "My job is stuck and I cannot stop it"): the quiet way out of a card a run waits on. Shown
// only when the card names its run (an older cell's card has no run id, so no button).
// Lane recheck (decision 46): an unknown outcome pauses only that person, on its own row (no red banner). While Tallis
// will look again: its line. When it cannot tell (or never looks: a change on a site): the customer's two answers.
function unknownLine(item: Extract<ChatRow, { kind: "receipt" }>, actions: ChatActions) {
  const receipt = item.receipt;
  if (receipt.state !== "unknown") return nothing;
  if (item.settled) return html`<p class="outcome-why" data-recheck-settled>${t("chat.recheck.settled")}</p>`;
  const look = item.recheck ?? null;
  const answer = item.answer ?? { busy: false, recorded: null, error: "" };
  const change = receipt.kind === "web.other" || receipt.kind === "web.upload";
  const [yes, no] = change ? [t("chat.recheck.happened"), t("chat.recheck.notHappened")] : [t("chat.recheck.sent"), t("chat.recheck.notSent")];
  const line = look ? html`<p class="outcome-why" data-recheck=${look.state}>${look.line}${look.state === "waiting" && look.dueAt ? html` <span class="recheck-due">${t("chat.recheck.about", new Date(look.dueAt).toLocaleTimeString(locale() ?? [], { hour: "2-digit", minute: "2-digit" }))}</span>` : nothing}</p>` : nothing;
  // Tallis looks again first; the answers show once it cannot tell, or when no look is planned at all.
  if (look && look.state !== "customer") return line;
  if (answer.recorded) return html`${line}<p class="decision" role="status" data-answer-recorded>${t("chat.recheck.recorded", answer.recorded === "done" ? yes.toLowerCase() : no.toLowerCase())}</p>`;
  return html`${line}<p class="outcome-why">${look ? "" : t("chat.recheck.couldNotTell", change)}</p>
    <div class="approval-actions" data-resolve-row><button class="button secondary small" data-resolve="done" ?disabled=${answer.busy} @click=${() => actions.onResolveAttempt(receipt.attemptId, "done")}>${yes}</button><button class="button secondary small" data-resolve="not_done" ?disabled=${answer.busy} @click=${() => actions.onResolveAttempt(receipt.attemptId, "not_done")}>${no}</button></div>
    ${answer.error ? html`<span class="queued-error" role="alert">${answer.error}</span>` : nothing}`;
}

// proof lane (7t): what the page showed, full size (a tap on the small picture). Tap outside or Close to go back.
export function proofDialog(src: string | null, close: () => void) {
  return html`<div class="file-preview-scrim proof-scrim" role="dialog" aria-modal="true" aria-label=${t("chat.proof.title")} data-proof-dialog @click=${(event: Event) => { if (event.target === event.currentTarget) close(); }}>
    <section class="pane file-pane"><header class="pane-header"><div><h1>${t("chat.proof.title")}</h1></div><div class="pane-actions">
      <button type="button" class="icon-button" aria-label=${t("chat.close")} title=${t("chat.close")} data-proof-close @click=${() => close()}>${icon("x")}</button></div></header>
      <div class="file-preview">${src ? html`<img src=${src} alt=${t("chat.proof.title")} data-proof-full>` : html`<div class="view-state"><span class="spinner" aria-hidden="true"></span></div>`}</div></section></div>`;
}
// proof lane (7t): the one line after "Done: ".
function doneLine(receipt: { kind: string; target: string }): string {
  let site = receipt.target;
  try { site = new URL(receipt.target).host; } catch { /* the target as it is */ }
  if (receipt.kind === "web.other") return t("chat.done.change", site);
  if (receipt.kind === "web.upload") return t("chat.done.file", site);
  if (receipt.kind === "linkedin.message") return t("chat.done.message", receipt.target);
  return t("chat.done.invite", receipt.target);
}
// What the page showed: a small picture (tap: full size) and the page's link. The picture is fetched through the session.
function proofBlock(proof: ProofView, actions: ChatActions) {
  const src = proof.image ? actions.proofSrc?.(proof.proofId) ?? null : null;
  const w = proof.image?.width ?? 0;
  const h = proof.image?.height ?? 0;
  return html`<div class="proof" data-proof=${proof.proofId}>
    ${proof.image ? html`<button type="button" class="proof-thumb" aria-label=${t("chat.proof.open")} data-proof-open @click=${() => actions.onOpenProof?.(proof.proofId)}>${src
      ? html`<img src=${src} alt=${t("chat.proof.title")} width=${w} height=${h} data-proof-img>`
      : html`<span class="proof-wait"></span>`}</button>` : nothing}
    ${proof.url ? html`<a class="proof-link" href=${proof.url} target="_blank" rel="noopener noreferrer" data-proof-link>${t("chat.proof.link")}</a>` : nothing}
  </div>`;
}

function stopJob(item: { runId: string | null; stopping: boolean }, actions: ChatActions) {
  if (!item.runId) return nothing;
  const runId = item.runId;
  return html`<button type="button" class="button quiet small stop-job" data-stop-job data-testid="card-stop" ?disabled=${item.stopping} @click=${() => actions.onStopJob(runId)}>${item.stopping ? t("chat.stopping") : t("chat.stopJob")}</button>`;
}
const RUN_KEY = { done: "chat.run.done", not_done: "chat.run.notDone", stopped: "chat.run.stopped", failed: "chat.run.failed" } as const;
const runLabel = (state: string) => (Object.hasOwn(RUN_KEY, state) ? t(RUN_KEY[state as keyof typeof RUN_KEY]) : null);
const time = (at: string | null) => at ? new Date(at).toLocaleTimeString(locale() ?? [], { hour: "2-digit", minute: "2-digit" }) : "";
// chat-dates: the short time under a message. Hover shows its full date (title); a tap or a click focuses the time and
// swaps it for the full date in place (styles.css .time-full; tabindex -1 adds no Tab stop). Screen readers read the
// full date. `before` goes first inside the time (the "by email" tag); `pending` shows instead of a time.
// round5-fixes item 7: the quiet Edit under the customer's last message; the job stops and the words go back in the box.
// 7r: and Keep as instruction (a pin) on the same row, under the customer's latest message only.
function editButton(messageId: string | null, text: string, actions: ChatActions) {
  const undo = actions.voiceUndo && messageId && actions.voiceUndo.messageId === messageId ? actions.voiceUndo : null;
  // lane voice-mode: a request sent by voice offers Undo for a few seconds, in Edit's place (the same stop, words back).
  if (undo) return html`<div class="message-edit"><button type="button" class="button quiet small" data-voice-undo ?disabled=${undo.busy} @click=${() => actions.onVoiceUndo?.()}>${undo.busy ? t("chat.stopping") : t("voiceMode.undo")}</button>${undo.error ? html`<span class="form-error" role="alert">${undo.error}</span>` : nothing}</div>`;
  const edit = actions.edit && messageId && actions.edit.messageId === messageId ? actions.edit : null;
  const keep = keepButton(messageId, text, actions);
  if (!edit && keep === nothing) return nothing;
  return html`<div class="message-edit">${keep}${edit ? html`<button type="button" class="button quiet small" data-edit-message ?disabled=${edit.busy} @click=${() => actions.onEdit?.()}>${edit.busy ? t("chat.stopping") : t("chat.edit")}</button>${edit.error ? html`<span class="form-error" role="alert">${edit.error}</span>` : nothing}` : nothing}</div>`;
}
// 7r: keep the customer's own words as an instruction of this agent (one line of at most 300 characters).
function keepButton(messageId: string | null, text: string, actions: ChatActions) {
  const line = text.replace(/\s+/g, " ").trim();
  if (!messageId || actions.keep?.messageId !== messageId || !actions.onKeepInstruction || !line || Array.from(line).length > 300) return nothing;
  return html`<button type="button" class="icon-button keep-instruction" data-keep-instruction aria-label=${t("chat.keepInstruction")} title=${t("chat.keepInstruction")}
    @click=${() => actions.onKeepInstruction?.(line)}>${icon("pin", 14)}</button>`;
}
function stamp(at: string | null, { before = nothing as unknown, pending = "" } = {}) {
  if (pending || !at || !Number.isFinite(Date.parse(at))) return html`<time>${before}${pending}</time>`;
  const full = fullDate(at);
  return html`<time datetime=${at} title=${full} tabindex="-1">${before}<span class="time-short" aria-hidden="true">${shortTime(at)}</span><span class="time-full">${full}</span></time>`;
}
// F7d (2026-11-05): the answer as the screen shows it, as HTML for a rich paste: the same template, rendered off the page,
// with only the tags, links and list numbers kept (no classes, data or labels). The template binds every text, so no
// page text becomes markup.
function answerHtml(text: string): string {
  const box = document.createElement("div");
  render(markdown(text).view, box);
  // A bare URL shows on screen as its site's name; a paste elsewhere gets the whole address, as the plain text does.
  for (const chip of box.querySelectorAll<HTMLAnchorElement>("a[data-source-chip]")) chip.textContent = chip.getAttribute("href");
  for (const element of box.querySelectorAll("*")) {
    for (const name of element.getAttributeNames()) if (!(name === "href" || (name === "start" && element.tagName === "OL"))) element.removeAttribute(name);
  }
  return box.innerHTML.replace(/<!--[^]*?-->/g, "");
}
// Plain text without Markdown's marks (what a message box or a note pastes), with the rich answer beside it where the
// browser takes both; plain text alone where it does not.
async function copyAnswer(text: string) {
  const plain = plainText(text);
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem === "function" && typeof clipboard.write === "function") {
    try {
      await clipboard.write([new ClipboardItem({ "text/plain": new Blob([plain], { type: "text/plain" }), "text/html": new Blob([answerHtml(text)], { type: "text/html" }) })]);
      return;
    } catch { /* plain text below */ }
  }
  await clipboard.writeText(plain);
}
// drive-it-polish backlog 7 (from ChatGPT's small actions under each answer): copy the answer's text as Tallis wrote it;
// F7d: as plain text, with the rich answer beside it.
// F7c (2026-11-05): the word ("Copied", "Could not copy") floats above the row for a moment and fades; the button keeps
// a check (or its red failure colour). The status holds no width, so nothing beside the button ever moves.
function copyButton(text: string, onCopied?: () => void, showWord = false) {
  return html`<button type="button" class="icon-button copy-answer ${showWord ? "with-word" : ""}" data-copy-answer aria-label=${t("chat.copyAnswer")} title=${t("chat.copy")}
    @click=${async (event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      let ok = false;
      try { await copyAnswer(text); ok = true; } catch { /* no clipboard here: say so */ }
      if (ok) onCopied?.();
      delete button.dataset.copied;
      void button.offsetWidth;   // a second tap plays the word again
      button.dataset.copied = ok ? "yes" : "no";
      button.title = ok ? t("chat.copied") : t("chat.copyFailed");
      const word = button.nextElementSibling?.firstElementChild;
      if (word) word.textContent = button.title;
    }}>${icon("copy", 14)}${icon("check", 14)}${showWord ? html`<span class="copy-label">${t("chat.copy")}</span>` : nothing}</button><span role="status" aria-live="polite" class="copy-status" data-copy-status><span class="copy-word"></span></span>`;
}
// ux-keep-result-hint (2026-11-06, Jev 0.6, my call): a newcomer could not tell how to keep a useful answer (only Copy and
// Read aloud under it). Save puts it in Files in one tap and says so the way Copy does ("Saved to Files" floats and fades).
// Its word shows (fresh verifier: an icon alone read as "a document" on a phone, where no tooltip shows).
function saveButton(text: string, save: ((text: string) => Promise<boolean>) | undefined) {
  if (!save) return nothing;
  return html`<button type="button" class="icon-button copy-answer save-answer" data-save-answer aria-label=${t("chat.saveAnswer")} title=${t("chat.saveAnswer")}
    @click=${async (event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      if (button.dataset.saving === "yes") return;
      button.dataset.saving = "yes";
      const ok = await save(text).catch(() => false);
      delete button.dataset.saving;
      delete button.dataset.copied;
      void button.offsetWidth;   // a second tap plays the word again
      button.dataset.copied = ok ? "yes" : "no";
      button.title = ok ? t("chat.savedAnswer") : t("chat.saveFailed");
      const word = button.nextElementSibling?.firstElementChild;
      if (word) word.textContent = button.title;
    }}>${icon("file-text", 14)}${icon("check", 14)}<span class="save-word">${t("chat.save")}</span></button><span role="status" aria-live="polite" class="copy-status" data-save-status><span class="copy-word"></span></span>`;
}
// The time a row counts in for its day; null: the row takes the day of the row before (cards, notes).
function rowAt(item: ChatRow, now: number): string | null {
  switch (item.kind) {
    case "customer": return item.pending ? new Date(now).toISOString() : item.at;
    case "mail": case "agent": case "run_ended": case "queued": case "routine_line": case "routine_run": return item.at;
    case "work": return item.startedAt;
    case "receipt": return item.receipt.at ?? null;
    default: return null;
  }
}
// One quiet line where the day changes: Today, Yesterday, the weekday within a week, else the date.
function withDays(rows: readonly ChatRow[], actions: ChatActions) {
  const now = actions.now();
  let last: string | null = null;
  return rows.map((item, index) => {
    const at = rowAt(item, now), key = at ? dayKey(at) : null;
    const line = key && key !== last ? html`<p class="day-line" data-day=${key}>${dayLabel(at!, { now })}</p>` : nothing;
    if (key) last = key;
    return html`${line}${item.kind === "report" ? reportCard(item, actions, seenOf(rows, index, item.report.runId), rows) : item.kind === "work" ? work(item, actions, rows) : item.kind === "run_ended" ? runEnded(item, actions, actionResult(rows, item)) : row(item, actions)}`;
  });
}

// A report question's place in the chat: whether the customer wrote after it, and the answer of its run (said above it).
function seenOf(rows: readonly ChatRow[], index: number, runId: string): Seen {
  const end = rows.find((r): r is Extract<ChatRow, { kind: "run_ended" }> => r.kind === "run_ended" && r.runId === runId);
  return { replied: rows.slice(index + 1).some((r) => r.kind === "customer"), above: end?.summary ?? "" };
}

// A work note, as a short plain line (card-text.ts).
export { stepLine };
// mobile-polish: a step that repeats the one before it (the same words) is one step.
export function mergedSteps<T extends { text: string }>(list: readonly T[]): T[] {
  return list.filter((step, i) => i === 0 || stepLine(step.text, 240) !== stepLine(list[i - 1]!.text, 240));
}
const steps =(list: { text: string }[]) => list.length ? html`<ol class="work-steps">${list.map((step) => html`<li>${stepLine(step.text, 240)}</li>`)}</ol>` : nothing;
const liveStatus = (text: string, waiting: boolean) => html`<span class="status-line ${waiting ? "waiting" : ""}" data-status role="status"><span class="status-spinner" aria-hidden="true"></span><span class="status-text">${stepLine(text)}</span></span>`;

// A stretch of work: live while open (what the agent does now), then folded as "Worked for 42s".
// Each run's open row shows its own latest note, so two runs at once each have their own line.
function work(item: Extract<ChatRow, { kind: "work" }>, actions: ChatActions, rows: readonly ChatRow[] = []) {
  if (item.endedAt === null && actions.pausedRunId === item.runId) return nothing;
  if (item.endedAt === null) {



    const merged = mergedSteps(item.steps);
    const approval = runApprovalState(rows, item.runId, actions.now());
    const text = approval === "waiting" ? t("state.waitApproval") : approval === "expired" ? t("state.ranOut") : merged[merged.length - 1]?.text ?? t("chat.working");
    const status = liveStatus(text, approval === "waiting");
    // browser-jobs: each job going has its own Stop on its own line while another goes too (Stop all is above the box).
    const runId = item.runId;
    // Scheduled native work is observable, but the SDK cancel ACK does not prove its work has settled.
    const scheduled = actions.legacyCards === false && runId.startsWith("oc_cron_");
    const stop = !scheduled && actions.stopAll && actions.onStopRun
      ? html`<button type="button" class="button quiet small stop-run" data-stop-run=${runId} data-testid="run-stop" ?disabled=${item.stopping === true} @click=${() => actions.onStopRun?.(runId)}>${item.stopping ? t("chat.stopping") : t("chat.stopRun")}</button>`
      : nothing;
    const now = stop === nothing ? status : html`<div class="live-head">${status}${stop}</div>`;
    return html`<div class="work live" data-work data-work-run=${runId}>${now}${item.stopError ? html`<p class="stop-run-error" role="alert">${item.stopError}</p>` : nothing}</div>`;
  }
  const duration = workedFor(item.startedAt, item.endedAt);
  // A fold with nothing in it shows nothing (the run's share of the week is on its end, no-surprise-bills).
  if (!item.steps.length && duration === null) return nothing;
  const list = mergedSteps(item.steps);
  // QW12: under a second it says no "0s".
  const label = html`<span class="work-label">${duration === null ? t("chat.worked") : t("chat.workedFor", duration)}</span>${list.length ? html`<span class="work-count">${t("chat.steps", list.length)}</span>` : nothing}`;
  return list.length
    ? html`<details class="work" data-work><summary>${label}<span class="work-chevron" aria-hidden="true"></span></summary>${steps(list)}</details>`
    : html`<div class="work" data-work>${label}</div>`;
}

// An agent answer as Markdown. Each canonical profile link gets Connect (sends "Connect with <link>"
// as the customer's own message, so the cell makes it a target and Preview still asks) and Message
// (puts "Message <link>: " in the box for the customer to finish); two or more get "Connect with all".
// Targets so come only from the customer's own message, never from the agent.
function answer(text: string, actions: ChatActions, runId?:string) {
  const state=(url:string)=>runId ? actions.relationshipStatus?.(runId,url) : undefined;
  const eligible=(url:string)=>(!runId || !actions.relationshipReady || actions.relationshipReady(runId)) && !state(url);
  const { view, profiles } = markdown(text, {
    profile: (url) => html`<span class="profile-actions">${state(url) ? html`<span class="form-help" data-relationship=${state(url)}>${t(state(url)==='pending'?"chat.relationship.pending":state(url)==='connected'?"chat.relationship.connected":state(url)==='unknown'?"chat.relationship.unknown":"chat.relationship.invited")}</span>` : nothing}${eligible(url) ? html`<button type="button" class="chip" data-connect=${url} ?disabled=${actions.busy} @click=${() => actions.onQuick(t("chat.connectWith", url))}>${t("chat.connect")}</button>` : nothing}<button type="button" class="chip" data-message-to=${url} @click=${() => actions.onStartMessage(url)}>${t("chat.message")}</button></span>`,
  });
  const fresh=profiles.filter(eligible);
  return html`${view}${fresh.length >= 2 ? html`<div class="answer-actions"><button type="button" class="chip" data-connect-all ?disabled=${actions.busy} @click=${() => actions.onQuick(t("chat.connectWith", fresh.join(" ")))}>${t("chat.connectAll", fresh.length)}</button></div>` : nothing}`;
}

// make-it-yours: one short line under the first finished job, until the customer closes it (then Settings has it).
function makeItYours(runId: string, actions: ChatActions) {
  const look = actions.look;
  if (!look || look.introClosed || look.firstDoneRunId !== runId || !actions.lookEdit || !actions.lookActions) return nothing;
  return makeItYoursLine(look, actions.lookEdit, actions.lookActions);
}
// share-result: the job goes with the counts, so Share can offer the result with its steps.
const share = (counts: ShareCounts, actions: ChatActions, jobId?: string) => actions.onShare && actions.look ? shareButton(() => actions.onShare!(counts, jobId)) : nothing;

// All completed answers keep the same optional next steps, including compact action outcomes.
function doneFollowups(runId: string, actions: ChatActions) {
  return html`${shareAskLine(runId, actions)}${nextStepChips(runId, actions.chips.get(runId) ?? [], { onTap: actions.onChip, onNotNow: actions.onChipNotNow })}${makeItYours(runId, actions)}${reviewAskLine(runId, actions)}`;
}

// The end of a run that is not done (run-end-reasons lane): its label instead of "Failed", the plain line, and one
// way forward. Red only for our own failure; a wait or a limit is amber. A wait turns its button on at resetsAt.
// no-surprise-bills: every job's end says what it used of the week, in one grey line under the answer.
function runEnded(item: Extract<ChatRow, { kind: "run_ended" }>, actions: ChatActions, result: ActionResult | null = null) {
  const used = item.usedPercent === null ? nothing : html`<p class="run-used" data-run-used>${usedLine(item.usedPercent)}</p>`;
  const delivery = item.state === "done" ? actions.deliveryLine?.(item.runId, item.at) : null;
  // An explicit site-access refusal is a material task fact (SD1), not optional finish detail.
  if (item.end?.code === "site_stopped") return html`<article class="message agent answer" data-run-end=${item.state} data-run-id=${item.runId} data-end-code="site_stopped"><h3 class="card-title">${t("chat.run.finishOnSite")}</h3>${answer(item.summary, actions,item.runId)}${used}${stamp(item.at)}</article>`;
  if (plainSaveFailure(item, result)) return html`<article class="message agent answer" aria-label=${t("chat.a11y.answerState", runLabel("not_done")!)} data-run-end=${item.state} data-run-id=${item.runId}>${answer(item.summary, actions,item.runId)}${used}${recovery(item, actions)}${stamp(item.at)}</article>`;
  if (result) {
    // Record-derived outcome stays visible; model prose is preserved in full, never treated as evidence.
    const unknown = result.unknown > 0 || result.unconfirmed;
    // A checkpoint that a later run of its job continues (bug-continuation-reads-as-failure) is neutral, with Details.
    const continued = item.continued === true && result.notDone > 0;
    const line = actionResultLine(result, { continued });
    const tone = continued ? "neutral" : item.end?.code === "our_side" || (!item.end && item.state === "failed") ? "failed" : item.end || item.siteStopped ? "paused" : "neutral";
    const buttons = item.state === "done" || unknown || actions.blocked ? nothing : item.end ? endActions(item, item.end, actions) : recovery(item, actions);
    return html`<article class="message agent answer" aria-label=${t("chat.a11y.answerState", line)} data-run-end=${item.state} data-run-id=${item.runId} data-end-code=${item.end?.code ?? nothing}>
      <p class="report-head run-state ${tone}" data-action-result data-run-tone=${tone}>${line}</p>
      ${item.end ? html`<p class="form-help" data-finish-reason>${item.end.label}</p>` : nothing}${buttons}
      <details class="work" data-finish-details><summary>${t(result.unfinished && !continued ? "chat.finish.why" : "chat.finish.details")}<span class="work-chevron" aria-hidden="true"></span></summary>
        <div data-finish-prose>${answer(item.summary, actions,item.runId)}</div><div class="message-foot">${copyButton(item.summary, () => actions.onCopied?.(item.runId))}${saveButton(item.summary, actions.saveAnswer)}${speakButton(item.summary)}</div>
      </details>${used}${delivery ? html`<p class="form-help" data-delivery-line>${delivery}</p>` : nothing}${stamp(item.at)}</article>${item.state === "done" ? doneFollowups(item.runId, actions) : nothing}`;
  }
  if (item.state === "done") return html`<article class="message agent answer" aria-label=${t("chat.a11y.answerState", runLabel("done")!)} data-run-end=${item.state} data-run-id=${item.runId}>${answer(item.summary, actions,item.runId)}${used}${delivery ? html`<p class="form-help" data-delivery-line>${delivery}</p>` : nothing}<div class="message-foot">${copyButton(item.summary, () => actions.onCopied?.(item.runId))}${saveButton(item.summary, actions.saveAnswer)}${speakButton(item.summary)}${stamp(item.at)}</div></article>${doneFollowups(item.runId, actions)}`;
  const end = item.end;
  const red = end ? end.code === "our_side" : item.state === "failed";
  // desktop-workspace: a plain interruption (a stop, an end without success and no reason) is neutral; a reason (a wait, a limit) amber.
  const tone = red ? "failed" : end || item.siteStopped ? "paused" : "neutral";
  const label = end?.label ?? runLabel(item.state) ?? item.state;
  return html`<article class="message agent answer" aria-label=${t("chat.a11y.answerState", label)} data-run-end=${item.state} data-run-id=${item.runId} data-end-code=${end?.code ?? nothing}><span class="run-state ${tone}" data-run-tone=${tone}><span class="status-dot ${red ? "offline" : tone}"></span>${label}</span>${answer(item.summary, actions,item.runId)}${used}${end ? endActions(item, end, actions) : recovery(item, actions)}${stamp(item.at)}</article>`;
}
// Only an eligible saved checkpoint may offer Continue, bound to its exact run.
// An ineligible read-only task keeps Start again. Unknown outcomes never offer a retry.
// Controls belong to the latest end, and disappear after the next customer message.
function lastEnd(rows: readonly ChatRow[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.kind === "customer") return null;
    // bug-automatic-child-restart-affordance: a run that started after this end and is still working (an automatic
    // continuation of the same job) is the next step; no end above it offers Start again or Continue.
    if (row.kind === "work" && row.endedAt === null) return null;
    if (row.kind === "run_ended") return row.runId;
  }
  return null;
}
function savedContinue(item: Extract<ChatRow, {kind:"run_ended"}>, actions: ChatActions) {
  if (actions.recoverRunId !== item.runId || actions.blocked || item.outward === "unknown") return null;
  if (actions.savedContinued?.(item.runId) || actions.savedResumeFailed?.(item.runId)) return nothing;
  if (!actions.canResumeSaved?.(item.runId) && !actions.savedResumeBusy?.(item.runId)) return null;
  return html`<div class="answer-actions end-actions"><button type="button" class="button secondary" data-end-action="continue_saved" ?disabled=${actions.busy || actions.savedResumeBusy?.(item.runId)} @click=${() => actions.onResumeSaved?.(item.runId)}>${t("chat.goOn")}</button></div>`;
}
function recovery(item: Extract<ChatRow, { kind: "run_ended" }>, actions: ChatActions) {
  const saved = savedContinue(item, actions); if (saved !== null) return saved;
  if (actions.recoverRunId !== item.runId) return nothing;
  if ((item.state !== "stopped" && item.state !== "not_done") || item.outward === "unknown" || item.outward === undefined || item.siteStopped || actions.blocked) return nothing;
  const again = item.outward === "none" && item.request;
  if (!again) return nothing;
  const button = html`<button type="button" class="button secondary" data-end-action="start_again" ?disabled=${actions.busy} @click=${() => actions.onQuick(item.request!)}>${t("chat.startAgain")}</button>`;
  return html`<div class="answer-actions end-actions">${button}</div>`;
}
function endActions(item: Extract<ChatRow, { kind: "run_ended" }>, end: NonNullable<Extract<ChatRow, { kind: "run_ended" }>["end"]>, actions: ChatActions) {
  const saved = savedContinue(item, actions); if (saved !== null) return saved;
  if (saved === null && !end.site && ["stopped", "interrupted"].includes(end.code)) return recovery(item, actions);
  const founder = end.action === "contact_founder" || end.code === "out_of_credit" || end.code === "limit_reached";
  // A plan limit is over once the plan says so (an upgrade, or the reset), not only at the card's time.
  const waiting = end.code === "limit_reached" ? actions.planBlocked && end.resetsAt !== null && Date.parse(end.resetsAt) > actions.now()
    : end.resetsAt !== null && Date.parse(end.resetsAt) > actions.now();
  const up = actions.upgrade;
  let main: unknown = nothing;
  if (end.code === "limit_reached") {
    const retry = item.request ? html`<button type="button" class="button secondary" data-end-action="try_again" ?disabled=${actions.busy || waiting} @click=${() => actions.onQuick(item.request!)}>${waiting ? t("chat.tryAgainAt", time(end.resetsAt)) : t("chat.tryAgain")}</button>` : nothing;
    // QM1: the limit is over. After a move to another plan the card says so in one line, with Try again only; the founder
    // is for a limit with no plan to move to.
    if (!waiting) {
      const moved = actions.planMoved ? html`<p class="card-note" data-plan-moved>${t("chat.planMoved", actions.planMoved)}</p>` : nothing;
      return html`${moved}<div class="answer-actions end-actions">${retry}</div>`;
    }
    const site = actions.sitePlan;
    if (site) {
      // upgrade-at-limit: links to the sign-in site, which shows the price and asks once (decision 48). Never a money
      // call from here; the plan changes in the cell once the payment is in.
      const busyWord = (text: string) => (site.opened ? t("chat.upgrading") : text);
      const link = (action: string, href: string, text: string) => html`<a class="button primary" data-end-action=${action} href=${href} target="_blank" rel="noopener" @click=${() => actions.onSiteUpgradeOpened()}>${busyWord(text)}</a>`;
      const start = waiting && site.start ? link("start_now", site.start.href, t("chat.startNow", site.start.name)) : nothing;
      const move = waiting && site.upgrade ? link("upgrade", site.upgrade.href, t("chat.upgradeTo", site.upgrade.name, site.upgrade.times, moneyOf(site.upgrade.price))) : nothing;
      const note = waiting && site.start ? html`<p class="card-note" data-upgrade-note>${t("chat.trialNote", moneyOf(site.start.price), site.start.price.taxOnTop)}</p>` : nothing;
      const back = waiting && !item.request ? html`<p class="card-note" data-reset-note>${t("chat.resetNote", time(end.resetsAt))}</p>` : nothing;
      return html`<div class="answer-actions end-actions">${start}${move}${retry}<button type="button" class="button quiet" data-end-action="contact_founder" @click=${() => actions.onContactFounder()}>${t("chat.messageFounder")}</button></div>${note}${back}`;
    }
    if (up && waiting && up.asking) {
      return html`<div class="end-confirm" data-upgrade-confirm><p>${t("chat.upgradeConfirm", up.name, up.times, up.baseName, moneyOf(up.price))}</p><div class="answer-actions end-actions"><button type="button" class="button primary" data-upgrade-yes ?disabled=${up.busy} @click=${() => actions.onUpgrade()}>${t("chat.yesUpgrade")}</button><button type="button" class="button quiet" data-upgrade-no @click=${() => actions.onUpgradeNotNow()}>${t("chat.notNow")}</button></div></div>`;
    }
    main = html`${up && waiting ? html`<button type="button" class="button primary" data-end-action="upgrade" @click=${() => actions.onUpgrade()}>${t("chat.upgradeShort", up.name, up.times)}</button>` : nothing}${retry}`;
  } else if ((end.action === "try_again" || end.action === "wait_until") && item.request) {
    main = html`<button type="button" class="button secondary" data-end-action="try_again" ?disabled=${actions.busy || waiting} @click=${() => actions.onQuick(item.request!)}>${waiting ? t("chat.tryAgainAt", time(end.resetsAt)) : t("chat.tryAgain")}</button>`;
  } else if (end.action === "go_on" && item.request) {
    main = html`<button type="button" class="button secondary" data-end-action="start_again" ?disabled=${actions.busy} @click=${() => actions.onQuick(item.request!)}>${t("chat.startAgain")}</button>`;
  } else if (end.site && actions.onOpenSite) {
    // small-ui-2 (D19): a run a site's stop ended opens that site in the person's own live screen; the agent's stop stays.
    const site = end.site;
    main = html`<button type="button" class="button secondary" data-end-action="open_site" data-open-site=${site} @click=${() => actions.onOpenSite!(site)}>${t("chat.report.openSite", site)}</button>`;
  } else if (end.action === "sign_in") {
    main = html`<button type="button" class="button secondary" data-end-action="sign_in" @click=${() => actions.onOpenBrowser()}>${t("browser.taskAction", t("chat.openBrowser"), actions.waitingTaskName)}</button>`;
  }
  return html`<div class="answer-actions end-actions">${main}${founder ? html`<button type="button" class="button quiet" data-end-action="contact_founder" @click=${() => actions.onContactFounder()}>${t("chat.messageFounder")}</button>` : nothing}</div>`;
}

// A request waiting for its slot (parallel-jobs lane): where it stands, and Cancel until it starts. named-agents lane:
// waiting for another agent's run in the browser, it names that agent ("Waiting: Agent 1 is using the browser").
export function queuedLine(ahead: number, stopped: boolean, holder: string | null = null) {
  const tail = stopped ? t("chat.queue.stoppedTail") : "";
  if (holder) return `${t("chat.queue.holder", holder)}${ahead > 1 ? t("chat.queue.before", ahead) : ""}${tail}`;
  if (stopped) return `${t("chat.queue.queued")}${ahead > 0 ? t("chat.queue.before", ahead) : ""}${tail}`;
  return ahead > 0 ? `${t("chat.queue.queued")}${t("chat.queue.before", ahead)}` : t("chat.queue.soon");
}
// input-bridge (BUGS NB5): an earlier sign-in waits on the live screen and holds the browser (one from before a restart):
// one tap goes on with it (the live screen) or replaces it (that one stops; this request starts by itself).
function signInChoice(item: Extract<ChatRow, { kind: "queued" }>, runId: string, actions: ChatActions) {
  if (!actions.onReplaceSignIn) return nothing;
  const replace = actions.onReplaceSignIn;
  return html`<button type="button" class="chip" data-queue-continue ?disabled=${item.busy} @click=${() => actions.onOpenBrowser()}>${t("chat.queue.continue")}</button>
    <button type="button" class="chip" data-queue-replace ?disabled=${item.busy} @click=${() => replace(item.jobId, runId)}>${t("chat.queue.replace")}</button>`;
}
function queued(item: Extract<ChatRow, { kind: "queued" }>, actions: ChatActions) {
  if (item.state === "cancelled") return html`<div class="queued cancelled" data-queued=${item.jobId} data-queue-state="cancelled"><span>${stepLine(item.text, 160)}</span></div>`;
  // Waiting on a site stopped for the day (site-guard lane): the cell's own words, with the stop's reason.
  const holder = item.holder ? t("chat.anotherAgent") : null;
  // run-queue lane: otherwise the cell's own words (what it waits for; it starts by itself), plus the stop when there is
  // one; a line naming another agent stays the chat's own (it shows that agent's current name).
  const own = !holder && item.text.trim() ? `${stepLine(item.text, 240)}${actions.blocked ? t("chat.queue.stoppedSentence") : ""}` : null;
  // live-tab-q: another task holds the browser for its sign-in: the line names it, and Go to it opens it.
  const held = !item.site && item.heldChat ? actions.heldTask?.(item.heldChat.agentId, item.heldChat.chatId) ?? null : null;
  const heldLine = held ? (held.title ? t("chat.queue.signingIn", stepLine(held.title, 80)) : t("chat.queue.signingInOther")) : null;
  const line = item.site ? stepLine(item.text, 240) : heldLine ?? own ?? queuedLine(item.ahead, actions.blocked, holder);
  return html`<div class="queued" data-queued=${item.jobId} data-queue-state="queued" data-queue-site=${item.site ?? nothing} data-queue-holder=${item.holder ?? nothing} data-queue-held=${held ? "" : nothing} role="status"><span class="queued-dot" aria-hidden="true"></span><span class="queued-text">${line}</span>
    ${item.signIn ? signInChoice(item, item.signIn, actions) : nothing}
    ${held && item.heldChat && actions.onGoToTask ? html`<button type="button" class="chip" data-queue-go-to @click=${() => actions.onGoToTask?.(item.heldChat!.agentId, item.heldChat!.chatId)}>${t("chat.queue.goTo")}</button>` : nothing}
    <button type="button" class="chip" data-cancel-queued ?disabled=${item.busy} @click=${() => actions.onCancel(item.jobId)}>${item.busy ? t("chat.cancelling") : t("chat.cancel")}</button>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}

const PLATFORM = { wordpress: "WordPress", woocommerce: "WooCommerce" } as const;
const PLATFORM_READS = { wordpress: "chat.offer.reads.wordpress", woocommerce: "chat.offer.reads.woocommerce" } as const;
// google-connect lane: the calendar and files, one tap from the card itself (decision 49): Connect goes straight to the
// consent page. One short line says what it means at the moment it matters (decision 52).
function accountOffer(item: Extract<ChatRow, { kind: "offer" }>, actions: ChatActions) {
  if (item.state !== "open") {
    return html`<div class="offer-card closed" data-offer="account" data-offer-state=${item.state}><span>${item.state === "connected" ? t("chat.offer.connected", ACCOUNT_NAME()) : t("chat.offer.accountNotNow")}</span></div>`;
  }
  return html`<div class="offer-card" data-offer="account" data-offer-state="open" role="group" aria-label=${t("chat.offer.connect", ACCOUNT_NAME())}>
    <div class="offer-copy"><strong>${t("chat.offer.connect", ACCOUNT_NAME())}</strong><span>${ACCOUNT_LINE()}</span></div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-offer-not-now ?disabled=${item.busy} @click=${() => actions.onOfferNotNow("account")}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-offer-connect ?disabled=${item.busy} @click=${() => actions.onOfferConnect("account")}>${item.busy ? t("account.opening") : t("account.connect")}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}
// mcp-client: an app on the cell's list. One tap goes to the app's own consent page (decision 49); one short line.
export const APP_OFFER_LINE = () => t("apps.offerLine");
function appOffer(item: Extract<ChatRow, { kind: "offer" }>, actions: ChatActions) {
  const name = item.name ?? t("apps.theApp");
  if (item.state !== "open") {
    return html`<div class="offer-card closed" data-offer=${item.service} data-offer-state=${item.state}><span>${item.state === "connected" ? t("apps.connectedName", name) : t("chat.offer.accountNotNow")}</span></div>`;
  }
  return html`<div class="offer-card" data-offer=${item.service} data-offer-state="open" role="group" aria-label=${t("chat.offer.connect", name)}>
    <div class="offer-copy"><strong>${t("chat.offer.connect", name)}</strong><span>${APP_OFFER_LINE()}</span></div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-offer-not-now ?disabled=${item.busy} @click=${() => actions.onOfferNotNow(item.service)}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-offer-connect ?disabled=${item.busy} @click=${() => actions.onOfferConnect(item.service)}>${item.busy ? t("account.opening") : t("chat.offer.connect", name)}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}
function offer(item: Extract<ChatRow, { kind: "offer" }>, actions: ChatActions) {
  if (item.service === "account") return accountOffer(item, actions);
  if (item.service.startsWith("app:")) return appOffer(item, actions);
  const service = item.service as keyof typeof PLATFORM;
  const name = PLATFORM[service];
  if (item.state !== "open") {
    return html`<div class="offer-card closed" data-offer=${item.service} data-offer-state=${item.state}><span>${item.state === "connected" ? t("chat.offer.connected", name) : t("chat.offer.notNow", name)}</span></div>`;
  }
  return html`<div class="offer-card" data-offer=${item.service} data-offer-state="open" role="group" aria-label=${t("chat.offer.connect", name)}>
    <div class="offer-copy"><strong>${t("chat.offer.connect", name)}</strong><span>${t("chat.offer.readOnly", t(PLATFORM_READS[service]))}</span></div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-offer-not-now ?disabled=${item.busy} @click=${() => actions.onOfferNotNow(item.service)}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-offer-connect ?disabled=${item.busy} @click=${() => actions.onOfferConnect(item.service)}>${t("chat.offer.connect", name)}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}

// drive-it slice 3: every field is page or model text, so it is shown as text only (no markdown, no link but the card's
// own profile link, which opens the page in a new tab).
function contactCard(item: Extract<ChatRow, { kind: "contact" }>, actions: ChatActions) {
  const c = item.contact;
  if (item.state !== "open") {
    const used = item.how === "send" ? t("chat.contact.sending", c.name)
      : item.how === "auto" ? t("chat.contact.ready", c.name)
        : t("chat.contact.asRequest", c.name);
    return html`<div class="offer-card closed" data-contact=${c.contactId} data-contact-state=${item.state} data-contact-how=${item.how ?? nothing}><span>${item.state === "used" ? used : t("chat.contact.dismissed", c.name)}</span></div>`;
  }
  // drive-it-polish item 7: one style on every card ("today", "yesterday", else "Fri 2 Oct"), counted from now; the
  // page's words on hover. No day known: the page's words, as before.
  const when = c.lastMessage?.at ? cardDay(c.lastMessage.at, actions.now()) : "";
  const last = c.lastMessage ? t("chat.contact.last", when || c.lastMessage.date, c.lastMessage.from === "customer" ? t("chat.contact.you") : c.name) : t("chat.contact.noEarlier");
  return html`<div class="offer-card contact-card" data-contact=${c.contactId} data-contact-state="open" role="group" aria-label=${t("chat.contact.aria", c.name)}>
    <div class="offer-copy"><strong data-contact-name>${c.name}</strong><a data-contact-link href=${c.profileUrl} target="_blank" rel="noopener noreferrer">${c.profileUrl}</a><span data-contact-last title=${c.lastMessage && when ? c.lastMessage.date : nothing}>${last}</span></div>
    ${aiMark()}<textarea class="contact-draft" data-contact-draft data-ai-generated="true" rows="5" maxlength="1000" aria-label=${t("chat.contact.draftAria", c.name)} .value=${item.draft} ?disabled=${item.busy}
      @input=${(event: Event) => actions.onContactDraft(c.contactId, (event.currentTarget as HTMLTextAreaElement).value)}></textarea>
    <div class="inline-actions"><button type="button" class="button quiet small" data-contact-dismiss ?disabled=${item.busy} @click=${() => actions.onContactDismiss(c.contactId)}>${t("chat.contact.notThis")}</button>
      <button type="button" class="button primary small" data-contact-use ?disabled=${item.busy || !item.draft.trim()} @click=${() => actions.onContactUse(c.contactId)}>${t("chat.send")}</button></div>
    <p class="card-note" data-contact-scope>${t("chat.contact.scope", c.name)}</p>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}

// privacy-guard (decision 76): one tap before a protected value leaves. The words are the customer's own data, shown as
// text only; the run goes on beside the card either way (flows/card.md: one primary, No left, Yes right).
function privateAskCard(item: Extract<ChatRow, { kind: "private_ask" }>, actions: ChatActions) {
  const question = item.authority ? t("chat.authorityAsk.title") : item.site === null ? t("chat.privateAsk.search", item.words) : t("chat.privateAsk.site", item.words, item.site);
  const done = item.answer === "yes" ? (item.authority ? t("chat.authorityAsk.used") : t("chat.privateAsk.used")) : item.answer === "leave_out" ? t("chat.privateAsk.leftOut") : (item.authority ? t("chat.authorityAsk.expired") : t("chat.privateAsk.expired"));
  return html`<article class="approval-card private-ask-card ${item.answer ? "closed" : ""}" data-private-ask=${item.askId} data-private-ask-state=${item.answer ?? "open"}>
    <h3 class="card-title" data-private-ask-question>${question}</h3>
    ${item.authority ? html`<p class="card-reason">${item.words}</p>` : nothing}
    ${item.answer ? html`<p class="decision ${item.answer === "yes" ? "ok" : "neutral"}">${done}</p>` : html`
      <p class="card-note">${item.authority ? t("chat.authorityAsk.note") : t("chat.privateAsk.note")}</p>
      <div class="approval-actions">
        <button class="button secondary" data-private-ask-no ?disabled=${item.busy} @click=${() => actions.onPrivateAsk(item.askId, "leave_out")}>${t("chat.privateAsk.no")}</button>
        <button class="button primary" data-private-ask-yes ?disabled=${item.busy} @click=${() => actions.onPrivateAsk(item.askId, "yes")}>${t("chat.privateAsk.yes")}</button>
      </div>
      ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}`}
  </article>`;
}

// sc3 slice 1 (flows/card.md): a message the customer sends from their own app. The message is Tallis's draft (the AI
// mark, data-ai-generated, as on the plan card), shown as text only, with Copy; the one primary button opens the app
// with it (a link, a new tab). Nothing here sends or says sent: the customer presses Send in the app.
function handToAppCard(item: Extract<ChatRow, { kind: "hand_to_app" }>) {
  // sc3 slice 2: the same message also handed to another app (no connected mail account): one card, a row per app, the
  // app the customer named first is the primary.
  if (item.partner) {
    const offs = [item as HandOff, item.partner].sort((x, y) => x.rank - y.rank);
    return html`<article class="approval-card hand-to-app-card" data-hand-to-app=${item.cardId} data-hand-to-app-app="both">
      <h3 class="card-title">${t("chat.handToApp.both.title")}</h3>
      ${draftOnce(item.text)}
      <p class="card-note">${t("chat.handToApp.both.note")}</p>
      ${offs.map((off, i) => handOffRow(off, i === 0))}
    </article>`;
  }
  return html`<article class="approval-card hand-to-app-card" data-hand-to-app=${item.cardId} data-hand-to-app-app=${item.app}>
    <h3 class="card-title">${t(`chat.handToApp.${item.app}.title`)}</h3>
    ${item.subject ? html`<p class="card-reason" data-hand-to-app-subject>${t("chat.handToApp.subject", item.subject)}</p>` : nothing}
    ${aiMark()}<blockquote class="plan-text" data-hand-to-app-text data-ai-generated="true">${item.text}</blockquote>
    <p class="card-note">${t(`chat.handToApp.${item.app}.note`)}</p>
    <div class="approval-actions">${copyButton(item.text)}
      <a class="button primary" data-hand-to-app-open href=${item.href} target="_blank" rel="noopener noreferrer">${t(`chat.handToApp.${item.app}.open`)}</a></div>
  </article>`;
}
// Tallis's draft once on a joined card (the AI mark, as on the plan card's lines), with Copy.
function draftOnce(text: string) {
  return html`${aiMark()}<blockquote class="plan-text" data-hand-to-app-text data-ai-generated="true">${text}</blockquote>`;
}
// One app's row on a joined card: its name (and an email's subject), then its link: the primary only when asked.
function handOffRow(off: HandOff, primary: boolean) {
  return html`<div class="approval-actions" data-hand-off-row=${off.app}>
    <p class="card-reason">${t(`chat.handToApp.${off.app}.row`)}${off.subject ? html` · ${t("chat.handToApp.subject", off.subject)}` : nothing}</p>
    ${primary ? copyButton(off.text) : nothing}
    <a class="button ${primary ? "primary" : "secondary"}" data-hand-to-app-open=${off.app} href=${off.href} target="_blank" rel="noopener noreferrer">${t(`chat.handToApp.${off.app}.open`)}</a></div>`;
}

// b29 (flows/card.md): invitations prepared for review only. The people of the chat's list, what each invitation would be, and
// nothing more: the run's own answer below it is the one line pointing to the existing reply (decision 52: said once). No button,
// no handler: nothing here answers anything or sends.
function reviewOnlyCard(item: Extract<ChatRow, { kind: "review_only" }>) {
  return html`<article class="approval-card review-only-card" data-review-only=${item.cardId}>
    <h3 class="card-title">${t("chat.reviewOnly.title")}</h3>
    <ul class="plan-lines">${item.rows.map((row) => { const href = safeHref(row.url); return html`<li data-review-row>
      <span><strong>${row.name}</strong> <span class="plan-headline">${t("chat.reviewOnly.kind")}</span>
        ${href ? html`<a class="plan-link" href=${href} target="_blank" rel="noopener noreferrer">${href}</a>` : nothing}</span></li>`; })}</ul>
  </article>`;
}

// usage-clarity: percents of the week only, never money (decision 26).
export const usedLine = (percent: number) => (percent < 1 ? t("chat.used.less") : t("chat.used.about", percent));
export const resetTime = (at: string) => new Date(at).toLocaleString(locale() ?? [], { weekday: "short", hour: "2-digit", minute: "2-digit" });

// legal-fixes (AI Act art. 50; docs/research/2026-10-13-legal-tax.md, T9): a text the agent wrote for the customer to
// send carries a short visible mark and a machine-readable one (data-ai-generated) where it is shown. The sent text
// itself stays exactly as approved: plain text on another site cannot carry a mark (the lawyer question in that note).
export const AI_MARK = () => t("chat.aiDraft");
const aiMark = () => html`<span class="ai-mark" data-ai-mark>${AI_MARK()}</span>`;

// one-tap-job (decision 46): one card for the whole job. Every line shows the person (their own page's name) and the exact
// text; the customer may untick lines; one tap sends the ticked ones, each once. Names and texts are shown as text only.
const KIND_KEY = { "linkedin.message": "chat.kind.message", "linkedin.connect": "chat.kind.invite", "linkedin.connect_note": "chat.kind.inviteNote" } as const;
// A line's kind in words, or the fallback word for a kind this page does not know.
const kindWord = (kind: string, fallback: "chat.kind.send" | "chat.kind.sent") => t(Object.hasOwn(KIND_KEY, kind) ? KIND_KEY[kind as keyof typeof KIND_KEY] : fallback);
function planCard(item: Extract<ChatRow, { kind: "plan" }>, actions: ChatActions) {
  const ticked = item.lines.filter((l) => l.ticked).length;
  const disabled = item.sent || Boolean(item.sending) || actions.blocked;
  const said = item.answer === "approved" ? t("chat.plan.approved", item.kept ?? ticked, item.lines.length)
    : item.answer === "rejected" ? t("chat.plan.notNow") : t("chat.plan.expired");
  return html`<article class="approval-card plan-card ${item.answer ? "closed" : ""}" data-plan=${item.planId} data-plan-state=${item.answer ?? "open"} role="group" aria-label=${t("chat.plan.aria")}>
    ${item.answer ? html`<p class="decision ${item.answer === "approved" ? "ok" : "warn"}">${said}</p>` : html`<h3 class="card-title">${t("chat.plan.title")}</h3>
    <p class="card-reason">${t("chat.plan.reason")}</p>`}
    <ul class="plan-lines">${item.lines.map((l) => html`<li data-plan-line=${l.lineId}>
      <label>${item.answer ? nothing : html`<input type="checkbox" data-plan-tick=${l.lineId} .checked=${l.ticked} ?disabled=${disabled} @change=${() => actions.onPlanTick(item.planId, l.lineId)}>`}
        <span><strong>${t("chat.plan.line", kindWord(l.kind, "chat.kind.send"), l.name)}</strong>${l.headline ? html` <span class="plan-headline">${l.headline}</span>` : nothing}
          <a class="plan-link" href=${l.target} target="_blank" rel="noopener noreferrer">${l.target}</a></span></label>
      ${l.text !== null ? html`${aiMark()}<blockquote class="plan-text" data-plan-text data-ai-generated="true">${l.text}</blockquote>${copyButton(l.text)}` : nothing}
      ${item.answer === "approved" && !l.ticked ? html`<p class="decision">${t("chat.skip.unticked")}</p>` : nothing}</li>`)}</ul>
    ${item.answer ? nothing : html`<div class="approval-actions"><button class="button secondary" data-plan-answer="rejected" ?disabled=${disabled} @click=${() => actions.onPlanAnswer(item.planId, "rejected")}>${t("chat.notNow")}</button>
      <button class="button primary" data-plan-answer="approved" ?disabled=${disabled || ticked === 0} @click=${() => actions.onPlanAnswer(item.planId, "approved")}>${t("chat.plan.send", ticked)}</button></div>
    <div class="inline-actions stop-line">${stopJob(item, actions)}</div>`}
    ${actions.blocked ? html`<p class="decision warn">${t("chat.blocked")}</p>` : nothing}
    ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}</article>`;
}

// one-tap-job: the job's one end report. Every answer starts one new job for that item only; its words show before the tap.
const SKIP_KEY = { not_in_plan: "chat.skip.not_in_plan", unticked: "chat.skip.unticked", not_found: "chat.skip.not_found", ambiguous: "chat.skip.ambiguous", refused: "chat.skip.not_sent", not_done: "chat.skip.not_sent", other: "chat.skip.other" } as const;
const skipWord = (why: string) => t(Object.hasOwn(SKIP_KEY, why) ? SKIP_KEY[why as keyof typeof SKIP_KEY] : "chat.skip.other");
// polish-small item 5 (left by page-walls): the runner's line for a site it could not read ("shop.example showed a bot
// check; ask me to check another source", in the cell's language) becomes the reason and one tap, "Open
// shop.example", which opens the customer's own live screen on it. The site's stop for the agent stays as it is.
// Codex review: a name only, ending in letters (a site key), so no number like 127.1 opens another host than it names.
const SITE_LINE = /^((?:[a-z0-9-]+\.)+[a-z]{2,63}) (.{1,120}?); (?:ask me to check another source|pídeme que consulte otra fuente|sign in so I can carry on|inicia sesión para que pueda continuar|open it yourself in the live screen|ábrelo tú en la pantalla en directo)$/i;
export function siteSkip(note: string): { site: string; what: string } | null {
  const match = SITE_LINE.exec(note);
  return match ? { site: match[1]!.toLowerCase(), what: match[2]! } : null;
}
type Seen = { replied: boolean; above: string };
function reportCard(item: Extract<ChatRow, { kind: "report" }>, actions: ChatActions, seen: Seen, rows: readonly ChatRow[] = []) {
  const outcomes=actionItems(rows.length ? rows : [item],item.report.runId);
  const r={...item.report,done:outcomes.filter(x=>x.state==='done'),unknown:outcomes.filter(x=>x.state==='unknown')};
  const notDone=outcomes.filter(x=>x.state==='not_done'),skipped=outcomes.filter(x=>x.state==='skipped');
  const totals={done:r.done.length,notDone:notDone.length,unknown:r.unknown.length,skipped:skipped.length,unfinished:false,unconfirmed:false};
  // bug-continuation-reads-as-failure: the report of a run its job's later run continues says so, not "Not done".
  const continued=notDone.length>0&&rows.some(row=>row.kind==="run_ended"&&row.runId===item.report.runId&&row.continued===true);
  const skipRows=(items:typeof outcomes)=>items.map(s=>{
    const wall=s.name||s.target?null:siteSkip(s.note ?? '');
    if(wall&&actions.onOpenSite)return html`<li data-skip-why=${s.why} data-skip-site=${wall.site}>${wall.site} ${wall.what}.
      <button type="button" class="chip reply-chip" data-open-site=${wall.site} @click=${()=>actions.onOpenSite!(wall.site)}>${t("chat.report.openSite",wall.site)}</button></li>`;
    return html`<li data-skip-why=${s.why}>${s.name ?? s.target ?? t("chat.someone")}: ${skipWord(s.why ?? 'not_done')}. ${s.note ?? ''}</li>`;
  });
  const who = (x: { name?: string; target?: string }) => x.name ?? x.target ?? t("chat.someone");
  return html`<article class="report-card plain" data-report=${r.reportId} aria-label=${t("chat.report.aria")}>
    ${outcomes.length ? html`<details class="work" data-report-details><summary>${actionResultLine(totals,{continued})}<span class="work-chevron" aria-hidden="true"></span></summary>
    ${r.done.length ? html`<p class="report-head">${t("chat.report.done", r.done.length)}</p><ul data-report-done>${r.done.map((d) => {
      const proof = d.proofId && d.receiptId ? actions.proofOf?.(d.receiptId) ?? null : null;
      return html`<li>${t("chat.report.doneLine", kindWord(d.kind ?? "web.other", "chat.kind.sent"), who(d))}${proof && proof.proofId === d.proofId ? proofBlock(proof, actions) : nothing}</li>`;
    })}</ul>` : nothing}
    ${notDone.length ? html`<p class="report-head">${t(continued?"chat.finish.continued":"chat.finish.notDone",notDone.length)}</p><ul data-report-not-done>${skipRows(notDone)}</ul>` : nothing}
    ${skipped.length ? html`<p class="report-head">${t("chat.report.skipped",skipped.length)}</p><ul data-report-skipped>${skipRows(skipped)}</ul>` : nothing}
    </details>` : nothing}
    ${r.unknown.length ? html`<p class="report-head">${t("chat.report.checking", r.unknown.length)}</p><ul data-report-unknown>${r.unknown.map((u) => html`<li>${t("chat.report.unknownLine", kindWord(u.kind ?? "web.other", "chat.kind.send"), who(u))}</li>`)}</ul>` : nothing}
    ${r.questions.map((q) => {
      const done = item.answered.get(q.questionId);
      const check = item.checkBacks?.get(q.questionId) ?? null;
      const open = !done && !check && !seen.replied;
      // come-back (blank-slate R3): a question with no words is the row of next steps the model wrote from this result,
      // the action first (its stronger border); a tap starts that job, or keeps the repeat as a routine.
      if (!q.text.trim()) return html`<div class="report-question next-steps" data-next-steps=${q.questionId}>
        ${done ? html`<p class="decision" data-report-started>${t("chat.report.started")}</p>` : nothing}
        ${check ? checkBackLine(r.reportId, q.questionId, check, actions) : nothing}
        ${open ? html`<div class="reply-chips">${q.options.map((o) => html`<button type="button" class="chip reply-chip" data-report-chip data-report-option=${o.optionId} ?disabled=${Boolean(item.busy)} @click=${() => actions.onReportAnswer(r.reportId, q.questionId, o.optionId)}>${o.label}</button>`)}</div>` : nothing}</div>`;
      // mobile-polish: the question reads as a chat message, with its options as short chips and "Something else"
      // (the cursor in the box: a typed reply answers it). A reply typed after it closes the chips.
      return html`<div class="report-question" data-report-question=${q.questionId} ?data-report-replied=${!done && seen.replied}><p>${unsaid(q.text, seen.above)}</p>
        ${done ? html`<p class="decision" data-report-started>${t("chat.report.started")}</p>` : nothing}
        ${check ? checkBackLine(r.reportId, q.questionId, check, actions) : nothing}
        ${open ? html`<div class="reply-chips">${q.options.map((o) => html`<button type="button" class="chip reply-chip" data-report-chip data-report-option=${o.optionId} ?disabled=${Boolean(item.busy)} @click=${() => actions.onReportAnswer(r.reportId, q.questionId, o.optionId)}>${o.label}</button>`)}<button type="button" class="chip reply-chip" data-report-chip data-report-else
          @click=${(event: Event) => (event.currentTarget as HTMLElement).closest(".chat-pane")?.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus()}>${t("chat.report.else")}</button></div>` : nothing}</div>`;
    })}
    ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}</article>`;
}

// follow-ups: a check back under its question, one short line: when it is due (with Cancel while it waits), or what
// became of it. Its own result is the run's answer further down; a line that did not run says why there.
const CHECK_BACK_KEY = { cancelled: "chat.checkBack.cancelled", late: "chat.checkBack.late", ran: "chat.checkBack.ran", not_run: "chat.checkBack.not_run", paused: "chat.checkBack.paused" } as const satisfies Record<Exclude<CheckBackView["state"], "scheduled">, Parameters<typeof t>[0]>;
function checkBackLine(reportId: string, questionId: string, check: CheckBackView, actions: ChatActions) {
  // routines (7w): a repeat says its times while it lasts (with Cancel, which deletes it), then "Routine deleted.".
  if (check.every) {
    if (check.state === "cancelled") return html`<p class="decision" data-check-back="cancelled" data-repeat>${t("chat.repeat.deleted")}</p>`;
    const paused = check.state === "paused";
    return html`<div class="check-back" data-check-back=${paused ? "paused" : "scheduled"} data-repeat><p class="decision ${paused ? "" : "ok"}">${t("chat.repeat.line", check.every, paused)}</p>
      <button type="button" class="chip reply-chip" data-routines-open @click=${() => actions.onOpenRoutines()}>${t("shell.nav.routines")}</button>
      <button type="button" class="chip reply-chip" data-check-back-cancel ?disabled=${check.busy} @click=${() => actions.onCancelCheckBack(reportId, questionId)}>${t("chat.cancel")}</button>
      ${check.error ? html`<span class="queued-error" role="alert">${check.error}</span>` : nothing}</div>`;
  }
  if (check.state !== "scheduled") return html`<p class="decision" data-check-back=${check.state}>${t(CHECK_BACK_KEY[check.state])}</p>`;
  const when = check.dueAt ? t("chat.checkBack.when", aheadLabel(check.dueAt, { now: actions.now() }), shortTime(check.dueAt)) : "";
  return html`<div class="check-back" data-check-back="scheduled"><p class="decision ok">${t("chat.checkBack.scheduled", when)}</p>
    <button type="button" class="chip reply-chip" data-check-back-cancel ?disabled=${check.busy} @click=${() => actions.onCancelCheckBack(reportId, questionId)}>${t("chat.cancel")}</button>
    ${check.error ? html`<span class="queued-error" role="alert">${check.error}</span>` : nothing}</div>`;
}

// 7h: every field is model text (name, columns) or the customer's own words (ask): shown as text only.
// google-connect: a change on the connected calendar or files. Nothing changes until Approve; then the card shows the
// item as Tallis read it back (the proof), or why it was not done. Every word is text from the cell.
const CHANGE_KEY = { create_event: "createEvent", move_event: "moveEvent", delete_event: "deleteEvent", create_doc: "createDoc", trash_file: "trashFile", send_mail: "sendMail" } as const;
// gmail-send: a mail is "sent", not "done"; its text is the thing to check, so it shows in full at once.
const changeKey = (action: string) => (Object.hasOwn(CHANGE_KEY, action) ? CHANGE_KEY[action as keyof typeof CHANGE_KEY] : "other");
const CHANGE_HEAD = (action: string) => t(`change.head.${changeKey(action)}`);
const CHANGE_GO = (action: string) => t(`change.go.${changeKey(action)}`);
// bug-mail-answer-after-send (B): a mail that went (closed done WITH the provider's proof; the caller checks it) names the
// person's own act and its time, in their own zone and the chat's short time; the answer above stays as Tallis wrote it.
// No close time (an old event): the plain "Sent: <subject>".
function sentWords(item: Extract<ChatRow, { kind: "account_change" }>) {
  return item.closedAt ? t("change.tappedSent", shortTime(item.closedAt), item.proof!.title) : t("change.sent", item.proof!.title);
}
function accountChangeCard(item: Extract<ChatRow, { kind: "account_change" }>, actions: ChatActions) {
  const c = item.change;
  if (item.handOff && c.action === "send_mail") return followUpCard(item, item.handOff, actions);
  if (item.state !== "open") {
    const done = item.state === "done" && item.proof;
    const mail = c.action === "send_mail";
    return html`<div class="offer-card closed change-card" data-change=${c.changeId} data-change-state=${item.state} role="status">
      ${done ? html`<div class="offer-copy"><strong data-change-proof-line>${mail ? sentWords(item) : t("change.done", item.proof!.title)}</strong>${item.proof!.lines.map((line) => html`<span>${line}</span>`)}
        ${item.proof!.link ? html`<a data-change-proof href=${item.proof!.link} target="_blank" rel="noopener noreferrer">${t("change.open")}</a>` : nothing}</div>`
        : html`<span data-change-why>${item.why ?? (item.state === "rejected" ? t(mail ? "change.rejectedMail" : "change.rejected") : t(mail ? "change.nothingMail" : "change.nothing"))}</span>`}</div>`;
  }
  return html`<div class="offer-card change-card" data-change=${c.changeId} data-change-state="open" role="group" aria-label=${CHANGE_HEAD(c.action)}>
    <div class="offer-copy"><span class="change-head">${CHANGE_HEAD(c.action)}</span><strong data-change-title>${visibleText(c.title)}</strong>${c.lines.map((line) => html`<span>${visibleText(line)}</span>`)}
      ${c.body && c.action === "send_mail" ? html`<p class="change-body mail-body" data-change-body>${visibleText(c.body)}</p>`
        : c.body ? html`<details class="change-body" data-change-body><summary>${t("change.showText")}</summary><p>${visibleText(c.body)}</p></details>` : nothing}</div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-change-reject ?disabled=${item.busy} @click=${() => actions.onAccountChangeAnswer(c.changeId, "rejected")}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-change-approve ?disabled=${item.busy} @click=${() => actions.onAccountChangeAnswer(c.changeId, "approved")}>${item.busy ? t("change.working") : CHANGE_GO(c.action)}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}
// sc3 slice 2: one card per person when the same message goes by email (the mail card: sent only by its Send, once, with
// the provider's proof) and by WhatsApp (a hand-off: the customer sends it there). Tallis's draft once; the email row keeps
// the mail card's own states and buttons (Send is the one primary); the WhatsApp row is a secondary link, before and after.
function followUpCard(item: Extract<ChatRow, { kind: "account_change" }>, off: HandOff, actions: ChatActions) {
  const c = item.change;
  const open = item.state === "open";
  const done = item.state === "done" && item.proof;
  return html`<article class="approval-card follow-up-card" data-follow-up=${c.changeId} data-change=${c.changeId} data-change-state=${item.state} data-hand-to-app=${off.cardId}>
    <h3 class="card-title">${t("chat.handToApp.both.title")}</h3>
    ${draftOnce(off.text)}
    <div class="inline-actions">${copyButton(off.text)}</div>
    <p class="card-note">${open ? t("chat.handToApp.joined.note") : t("chat.handToApp.joined.after")}</p>
    <div class="approval-actions" data-hand-off-row="mail">
      <p class="card-reason">${open ? CHANGE_HEAD(c.action) : t("chat.handToApp.mail.row")}${c.lines.map((line) => html` · ${visibleText(line)}`)}</p>
      ${open ? html`<button type="button" class="button secondary" data-change-reject ?disabled=${item.busy} @click=${() => actions.onAccountChangeAnswer(c.changeId, "rejected")}>${t("chat.notNow")}</button>
        <button type="button" class="button primary" data-change-approve ?disabled=${item.busy} @click=${() => actions.onAccountChangeAnswer(c.changeId, "approved")}>${item.busy ? t("change.working") : CHANGE_GO(c.action)}</button>`
        : done ? html`<p class="decision ok" data-change-proof-line>${sentWords(item)}</p>`
        : html`<p class="decision" data-change-why>${item.why ?? (item.state === "rejected" ? t("change.rejectedMail") : t("change.nothingMail"))}</p>`}
    </div>
    ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}
    ${handOffRow(off, false)}
  </article>`;
}
// mcp-client: a call to a connected app. The card shows the exact call (the app, the tool and every detail as the cell
// sent them, as text only); nothing happens until Approve. After: the app's answer or why nothing was done. An unknown
// asks whether it happened (Tallis never makes the call again).
function appCallCard(item: Extract<ChatRow, { kind: "app_call" }>, actions: ChatActions) {
  const c = item.call;
  if (item.state === "unknown") {
    return html`<div class="offer-card change-card" data-app-call=${c.callId} data-app-call-state="unknown" role="group" aria-label=${t("apps.call.didItHappenLabel")}>
      <div class="offer-copy"><span data-app-call-line>${item.line ?? t("apps.call.cannotTell")}</span><strong>${t("apps.call.didItHappen", c.appName)}</strong></div>
      <div class="inline-actions"><button type="button" class="button quiet small" data-app-call-not-happened ?disabled=${item.busy} @click=${() => actions.onAppCallSettle(c.callId, false)}>${t("apps.call.no")}</button>
        <button type="button" class="button primary small" data-app-call-happened ?disabled=${item.busy} @click=${() => actions.onAppCallSettle(c.callId, true)}>${t("apps.call.yes")}</button></div>
      ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
  }
  if (item.state !== "open") {
    return html`<div class="offer-card closed change-card" data-app-call=${c.callId} data-app-call-state=${item.state} role="status">
      <span data-app-call-line>${item.line ?? (item.state === "rejected" ? t("apps.call.notApproved") : t("change.nothing"))}</span></div>`;
  }
  return html`<div class="offer-card change-card" data-app-call=${c.callId} data-app-call-state="open" role="group" aria-label=${t("apps.call.head", c.appName)}>
    <div class="offer-copy"><span class="change-head">${t("apps.call.head", c.appName)}</span><strong data-app-call-tool>${visibleText(c.tool)}</strong>${c.what ? html`<span data-app-call-what>${t("apps.call.says", c.appName, visibleText(c.what))}</span>` : nothing}
      ${c.lines.map((line) => html`<span data-app-call-detail>${visibleText(line)}</span>`)}${c.reason ? html`<span class="explanation" data-app-call-reason>${visibleText(c.reason)}</span>` : nothing}</div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-app-call-reject ?disabled=${item.busy} @click=${() => actions.onAppCallAnswer(c.callId, "rejected")}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-app-call-approve ?disabled=${item.busy} @click=${() => actions.onAppCallAnswer(c.callId, "approved")}>${item.busy ? t("apps.call.working") : t("apps.call.approve")}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}
function tableCard(item: Extract<ChatRow, { kind: "table_card" }>, actions: ChatActions) {
  const p = item.proposal;
  if (item.state !== "open") {
    return html`<div class="offer-card closed" data-table-card=${p.proposalId} data-table-card-state=${item.state}><span>${item.state === "approved" ? t("chat.table.made", item.name) : t("chat.table.notMade")}</span>${item.state === "approved" && item.tableId ? html` <button type="button" class="link-inline" data-open-table @click=${() => actions.onOpenTable(item.tableId!)}>${t("chat.table.openIt")}</button>` : nothing}</div>`;
  }
  return html`<div class="offer-card table-card" data-table-card=${p.proposalId} data-table-card-state="open" role="group" aria-label=${t("chat.table.aria")}>
    <div class="offer-copy"><strong>${t("chat.table.ask")}</strong>
      <label class="table-card-name">${t("chat.table.name")}<input type="text" maxlength="80" data-table-card-name .value=${item.name} ?disabled=${item.busy} @input=${(event: Event) => actions.onTableCardName(p.proposalId, (event.currentTarget as HTMLInputElement).value)}></label>
      <span data-table-card-columns>${t("chat.table.columns", p.columns.map((c) => `${c.name} (${t("chat.table.type", c.type)})`).join(", "))}</span>
      ${p.ask ? html`<span data-table-card-ask>${t("chat.table.fills", p.ask)}</span>` : nothing}</div>
    <div class="inline-actions"><button type="button" class="button quiet small" data-table-card-reject ?disabled=${item.busy} @click=${() => actions.onTableCardAnswer(p.proposalId, "rejected")}>${t("chat.notNow")}</button>
      <button type="button" class="button primary small" data-table-card-approve ?disabled=${item.busy || !item.name.trim()} @click=${() => actions.onTableCardAnswer(p.proposalId, "approved")}>${t("chat.table.make")}</button></div>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</div>`;
}

export function tablesChangedLine(added: number, updated: number): string {
  const rows = (n: number) => t("chat.rows", n);
  if (added && updated) return t("chat.tables.both", rows(added), rows(updated));
  return added ? t("chat.tables.added", rows(added)) : t("chat.tables.changed", rows(updated));
}
function tablesChanged(item: Extract<ChatRow, { kind: "tables_changed" }>, actions: ChatActions) {
  const undone = item.undone ? t("chat.tables.undone", item.undone.removed, item.undone.restored, item.undone.kept) : null;
  return html`<p class="brain-line" data-tables-changed=${item.runId} data-table=${item.tableId}>${undone ?? tablesChangedLine(item.added, item.updated)}
    <button type="button" class="link-inline" data-open-table @click=${() => actions.onOpenTable(item.tableId)}>${t("chat.table.open")}</button>${undone ? nothing : html` · <button type="button" class="link-inline" data-undo-table ?disabled=${item.busy} @click=${() => actions.onUndoTable(item.runId, item.tableId)}>${t("chat.undo")}</button>`}
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</p>`;
}

// people-track: one line under the first job that touched a person; no card (nothing irreversible, decision 48).
function peopleOffer(item: Extract<ChatRow, { kind: "people_offer" }>, actions: ChatActions) {
  if (item.state === "not_now") return nothing;
  if (item.state === "yes") return html`<p class="brain-line" data-people-offer="yes">${t("chat.people.on")}</p>`;
  return html`<p class="review-ask" data-people-offer="open">${t("chat.people.ask")} <button type="button" class="link-inline" data-people-yes ?disabled=${item.busy} @click=${() => actions.onPeopleOffer?.(true)}>${t("chat.people.yes")}</button> <button type="button" class="link-inline" data-people-not-now ?disabled=${item.busy} @click=${() => actions.onPeopleOffer?.(false)}>${t("chat.notNow")}</button>
    ${item.error ? html`<span class="queued-error" role="alert">${item.error}</span>` : nothing}</p>`;
}

// share-at-wow: one line under the job's end; the tap opens the same choice as Share. One ask per answer: none under the
// review line.
function shareAskLine(runId: string, actions: ChatActions) {
  const ask = actions.shareAsk;
  if (!ask || ask.runId !== runId || actions.reviewAsk?.runId === runId || !actions.onShareAsk) return nothing;
  return html`<p class="review-ask" data-share-ask=${runId}><button type="button" class="link-inline" data-share-ask-open @click=${() => actions.onShareAsk?.(runId)}>${t("share.ask")}</button></p>`;
}

// review-ask: one line under the 3rd finished job's end (the cell says which run). Nowhere else; not while a job runs.
function reviewAskLine(runId: string, actions: ChatActions) {
  const ask = actions.reviewAsk;
  if (!ask || ask.runId !== runId) return nothing;
  return html`<p class="review-ask" data-review-ask=${runId}>${t("review.ask")} <a href=${ask.url} target="_blank" rel="noopener noreferrer" data-review-open @click=${() => actions.onReviewAnswer?.("review")}>${t("review.open")}</a> <button type="button" class="link-inline" data-review-not-now @click=${() => actions.onReviewAnswer?.("not_now")}>${t("chat.notNow")}</button></p>`;
}

// invite-rewards: the ask, under the card it belongs to. Nowhere else.
function inviteAskLine(ask: { cardId: string; url: string }, actions: ChatActions) {
  return html`<p class="invite-ask" data-invite-ask=${ask.cardId}>${t("chat.invite.line")} <a href=${ask.url} target="_blank" rel="noopener">${t("chat.invite.link")}</a> <button type="button" class="link-inline" @click=${() => actions.onInviteNotNow()}>${t("chat.notNow")}</button></p>`;
}

function row(item: ChatRow, actions: ChatActions) {
  const card = rowCard(item, actions);
  const id = item.kind === "approval" ? item.proposalId : item.kind === "plan" ? item.planId : null;
  return id !== null && actions.inviteAsk?.cardId === id ? html`${card}${inviteAskLine(actions.inviteAsk, actions)}` : card;
}

function rowCard(item: ChatRow, actions: ChatActions) {
  if (item.kind === "plan") return planCard(item, actions);
  if (item.kind === "report") return reportCard(item, actions, { replied: false, above: "" });
  if (item.kind === "offer") return offer(item, actions);
  if (item.kind === "contact") return contactCard(item, actions);
  if (item.kind === "private_ask") return privateAskCard(item, actions);
  if (item.kind === "hand_to_app") return handToAppCard(item);
  if (item.kind === "hold_yielded") return html`<p class="queued" role="status" data-hold-yielded=${item.ready ? "ready" : "waiting"}>${t(item.ready ? "chat.holdYieldedReady" : "chat.holdYielded")}</p>`;
  if (item.kind === "review_only") return reviewOnlyCard(item);
  if (item.kind === "table_card") return tableCard(item, actions);
  if (item.kind === "account_change") return accountChangeCard(item, actions);
  if (item.kind === "app_call") return appCallCard(item, actions);
  if (item.kind === "tables_changed") return tablesChanged(item, actions);
  if (item.kind === "people_offer") return peopleOffer(item, actions);
  if (item.kind === "people_nudge") return html`<p class="brain-line" data-people-nudge=${item.rowId}>${item.when === "soon" ? t("chat.people.nudgeSoon") : t("chat.people.nudgeDue")}
    <button type="button" class="link-inline" data-open-person @click=${() => actions.onOpenPerson?.(item.rowId)}>${t("chat.people.open")}</button></p>`;
  if (item.kind === "routine_line") return html`<p class="routine-line" data-routine-line=${item.state}>${item.line}</p>`;
  if (item.kind === "routine_run") return html`<article class="message routine-run" data-routine-run=${item.routineId} data-message=${item.messageId}><p class="routine-run-head">${item.head}</p><div class="message-copy routine-run-text">${item.text}</div>${stamp(item.at)}</article>`;
  if (item.kind === "learned") return actions.onUndoLearned ? learnedLine(item, actions.onUndoLearned) : nothing;
  if (item.kind === "brain") return html`<p class="brain-line" data-brain-line-run=${item.runId}>${brainLine(item.added, item.updated)} <button type="button" class="link-inline" data-open-memory @click=${() => actions.onOpenMemory()}>${t("chat.seeMemory")}</button></p>`;
  if (item.kind === "file") return html`<div class="file-made" data-file-made=${item.file.fileId} data-file-source=${item.source ?? "made"}>${fileLine(item.file, { open: actions.onOpenFile, prepare: actions.onPrepareShare, share: actions.onShareFile }, { source: item.source ?? "made", origin: item.origin ?? null })}</div>`;
  if (item.kind === "customer") return html`<article class="message customer ${item.pending ? "pending" : ""}" aria-label=${item.pending ? t("chat.a11y.youSending") : t("chat.a11y.you")} data-message=${item.messageId ?? item.clientMessageId ?? ""}><div class="message-copy">${item.text}</div>${item.point ? html`<span class="message-point" data-message-point>${t("chat.pointing", item.point)}</span>` : nothing}${item.files.length ? html`<div class="message-files">${item.files.map((file) => fileChip(file, actions.onOpenFile))}</div>` : nothing}${stamp(item.at, { before: item.via === "email" ? html`<span class="via-tag" data-via-email>${t("chat.byEmail")}</span>` : nothing, pending: item.pending ? t("chat.sending") : "" })}${item.handBack ? nothing : editButton(item.messageId, item.text, actions)}</article>${item.note ? html`<p class="message-note" data-message-note>${item.note}</p>` : nothing}`;
  if (item.kind === "mail") return mailRow(item, actions.onOpenMail);
  if (item.kind === "agent") return html`<article class="message agent" aria-label=${t("chat.a11y.answer")} data-agent-at=${item.at} data-runtime=${item.runtimeTurn?.runtime ?? nothing} data-run-id=${item.runId ?? nothing}>${item.runtimeTurn || actions.legacyCards === false ? markdown(item.text).view : answer(item.text, actions)}<div class="message-foot">${copyButton(item.text, item.runtimeTurn && item.runId ? () => actions.onCopied?.(item.runId!) : undefined, actions.legacyCards === false || (item.runtimeTurn?.runtime === "openclaw" && !actions.saveAnswer))}${item.runtimeTurn ? saveButton(item.text, actions.saveAnswer) : nothing}${speakButton(item.text)}${stamp(item.at)}</div></article>`;
  if (item.kind === "work") return work(item, actions);
  if (item.kind === "queued") return queued(item, actions);
  // lane phone-calls: a call's result in one line, with what they said folded.
  if (item.kind === "receipt" && item.receipt.kind === "phone.call") return callReceipt(item, actions, unknownLine(item, actions));
  if (item.kind === "receipt") {
    const receipt = item.receipt;
    // The mock's receipts prove nothing was sent, so they never read as a real "Sent".
    const unproved = receipt.state === "done" && !receiptIsDone(receipt, item.proof);
    const word = unproved && !actions.mock ? t("chat.receipt.checkSite") : actions.mock ? (receipt.state === "done" ? "MOCK: would have been sent. Nothing was sent." : receipt.state === "not_done" ? "MOCK: not sent" : "MOCK: outcome unknown. Nothing was sent.")
      : receipt.kind === "web.other" || receipt.kind === "web.upload"
        // A change on a site has no check of its own: done only when the customer confirmed it. [any-site lane]
        // A file put in a box (files-2 slice 5) is done when the box held it, or when the customer confirmed it.
        ? receipt.state === "done" ? (receipt.settledBy === "customer" ? t("chat.receipt.doneByYou") : t("chat.run.done")) : receipt.state === "not_done" ? t("chat.run.notDone") : t("chat.receipt.checkSite")
        : receipt.state === "done" ? t("chat.receipt.sent") : receipt.state === "not_done" ? t("chat.receipt.notSent") : t("chat.receipt.unknown");
    // send-once: our own safety check stopped it before it left: the cell's plain line, and Try again (a new job).
    const notSent = item.notSent ? html`<p class="outcome-why" data-not-sent>${item.notSent}</p>
      ${item.retry === "done" ? html`<p class="decision" role="status" data-retried>${t("chat.receipt.retried")}</p>`
        : html`<button type="button" class="button secondary small" data-retry ?disabled=${item.retry === "busy"} @click=${() => actions.onRetry(receipt.id)}>${item.retry === "busy" ? t("chat.starting") : t("chat.tryAgain")}</button>`}
      ${item.retryError ? html`<span class="queued-error" role="alert">${item.retryError}</span>` : nothing}` : nothing;
    // proof lane: a real "done" reads "Done: <one line>", with what the page showed under it.
    const done = !actions.mock && receiptIsDone(receipt, item.proof);
    const head = done ? t("chat.receipt.done", doneLine(receipt), receipt.settledBy === "customer")
      : unproved && /^https?:\/\//i.test(receipt.target) ? html`<a class="button secondary" data-check-outcome href=${receipt.target} target="_blank" rel="noopener noreferrer">${word}</a>` : word;
    return html`<article class="outcome ${unproved || receipt.state === "unknown" ? "unknown" : receipt.state === "done" ? "succeeded" : "failed"}" aria-label=${t("chat.a11y.result", done ? t("chat.run.done") : word)} data-receipt=${receipt.id}><strong>${head}</strong>${done ? nothing : html`<p>${t("chat.receipt.to", actionLabel(receipt.kind) ?? receipt.kind, receipt.target)}</p>`}${item.proof ? proofBlock(item.proof, actions) : nothing}${notSent}${unknownLine(item, actions)}${shareable(receipt, item.proof ?? null) ? share(countsOfReceipt(receipt), actions, receipt.jobId) : nothing}</article>`;
  }
  // The run's final answer reads as an agent answer; only an end that is not "done" says so on top.
  // A run that ended "done" may get up to two next-step chips (7e), tied to its own run id.
  if (item.kind === "run_ended") return runEnded(item, actions);
  if (item.kind === "help") {
    // Only a reason about signing in (or a check the site shows) gets the sign-in words; any other stuck page asks the
    // customer to look and hand back. [live 2026-10-09: a cancelled page load showed "Sign in" while signed in]
    const signIn = SIGN_IN_REASON.test(item.reason);
    if (item.handbackFailed && !item.closed) return html`<article class="approval-card help-card" data-help=${item.helpId}>
      <h3 class="card-title">${t("chat.help.title")}</h3>
      <p class="decision warn" role="alert">${item.error}</p>
      <div class="stop-line">${stopJob(item, actions)}</div>
    </article>`;
    return html`<article class="approval-card help-card ${item.closed ? "closed" : ""}" data-help=${item.helpId}><h3 class="card-title">${t("chat.help.title")}</h3>${!item.closed && actions.liveCode ? html`<p class="card-reason" data-help-code>${actions.liveCode}</p>` : html`<p class="card-reason">${item.reason}</p>`}
      ${item.closed ? html`<p class="decision ${item.closed === "handed_back" ? "ok" : "neutral"}" data-help-closed=${item.closed}>${item.closed === "handed_back" && !(signIn && item.signedIn) ? t("chat.help.handedBackPlain") : helpClosedText(item.closed)}</p>` : html`
      <p class="card-note">${actions.wide && actions.paneOpen ? nothing : signIn ? actions.wide ? t("chat.help.signInLive") : t("chat.help.signInPhone") : t("chat.help.lookLive")} ${t("chat.help.neverSees")}</p>
      ${item.still ? html`<p class="decision warn" role="status" data-help-still>${t(signIn ? "chat.help.stillSignIn" : "chat.help.stillPage")}</p>` : nothing}
      <div class="approval-actions">${item.pane || (actions.wide && actions.paneOpen)
        // QW1: "beside the chat" only while the browser is shown there; a hidden pane gets its button, a phone its own.
        ? html`${actions.wide && actions.paneOpen ? html`<span class="card-note" data-help-pane>${signIn ? t("chat.help.signInBeside") : t("chat.help.useBeside")}</span>`
          : actions.wide ? html`<button class="button secondary" data-help-show-pane @click=${() => actions.onTogglePane()}>${t("browser.taskAction", t("chat.showBrowser"), actions.waitingTaskName)}</button>`
          // The verifier: a phone's card follows the same Done rule; meanwhile Open the browser is its one primary.
          : html`<button class="button ${helpDoneShown(item) ? "secondary" : "primary"}" data-sign-in @click=${() => actions.onSignIn(item.helpId)}>${t("browser.taskAction", t("chat.openBrowser"), actions.waitingTaskName)}</button>`}${!helpDoneShown(item) ? nothing : html`<button class="button primary" data-handback ?disabled=${item.busy || item.handedBack} @click=${() => actions.onHandback(item.helpId)}>${item.handedBack ? t("chat.help.handingBack") : t("browser.taskAction", signIn ? t("chat.help.doneSignIn") : t("chat.help.doneHandBack"), actions.waitingTaskName)}</button>`}${helpAnywayShown(item) ? html`<button class="button quiet" data-handback-anyway ?disabled=${item.busy} @click=${() => actions.onHandback(item.helpId, true)}>${t("browser.taskAction", t("chat.help.anyway"), actions.waitingTaskName)}</button>` : nothing}`
        : html`<button class="button primary" data-sign-in ?disabled=${item.busy} @click=${() => actions.onSignIn(item.helpId)}>${t("browser.taskAction", signIn ? t("chat.signIn") : t("chat.openBrowser"), actions.waitingTaskName)}</button>`}</div>
      ${signIn && actions.helpMail ? html`<p class="card-note" data-help-mail>${t("browser.help.mailLink")}</p>
        ${actions.helpMailLink?.open ? html`<form class="browser-link" data-link-form @submit=${(event: SubmitEvent) => { event.preventDefault(); const input = (event.currentTarget as HTMLFormElement).querySelector("input"); actions.onHelpLink?.(input?.value ?? ""); }}>
          <input aria-label=${t("browser.link.label")} placeholder=${t("browser.link.label")} autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url" enterkeyhint="go">
          <button class="button secondary" ?disabled=${actions.helpMailLink.busy}>${t("browser.link.open")}</button></form>`
        : html`<button class="button secondary" data-paste-link ?disabled=${actions.helpMailLink?.busy} @click=${() => actions.onHelpPasteLink?.()}>${t("browser.taskAction", t("browser.link.paste"), actions.waitingTaskName)}</button>`}
        ${actions.helpMailLink?.note ? html`<p class="decision warn" role="alert" data-link-note>${actions.helpMailLink.note}</p>` : nothing}` : nothing}
      <div class="stop-line">${stopJob(item, actions)}</div>
      ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}`}
    </article>`;
  }
  // lane phone-calls: a call card (who, the number, the brief) with one Call button, then its live line.
  if (item.action === "phone.call") return callCard(item, actions);
  const expired = Date.now() >= Date.parse(item.expiresAt);   // ui-small-3: a closed or run-out card has no "Expires at" line
  const disabled = actions.blocked || item.sending !== null || item.sent || expired;
  // ui-small-4 (US5): a card that ran out on the screen, before the cell closes it, reads as ended: drawn closed, no
  // buttons and no Stop this job (an answer already on its way keeps its own lines).
  const ranOut = !item.answer && expired && item.sending === null && !item.sent;
  // In this order (lane approval-card): the action, the person as read on their own page and the link, the
  // exact text in full, then the reason: the broker's as plain text, or the agent's words set apart as its note.
  return html`<article class="approval-card ${item.answer || ranOut ? "closed" : ""}" aria-label=${t("chat.a11y.card", actionTitle(item), t(item.answer ? `chat.a11y.card.${item.answer}` as const : ranOut ? "chat.a11y.card.expired" : item.sending ? "chat.a11y.card.sending" : "chat.a11y.card.waiting"))} data-proposal=${item.proposalId}><h3 class="card-title">${t("chat.card.title")}</h3>
    <h3 class="card-action" data-card-action>${actionTitle(item)}</h3>
    <div class="card-person" data-card-person>${item.targetName ? html`<strong data-card-name>${item.targetName}</strong>` : nothing}${item.targetHeadline ? html`<span class="card-headline" data-card-headline>${item.targetHeadline}</span>` : nothing}<span class="card-link" data-card-link>${webLink(item.target)}</span></div>
    ${item.waitingSince ? html`<p class="card-warning" role="note" data-card-waiting>${t("chat.card.waiting", cardDay(item.waitingSince, actions.now()))}</p>` : nothing}
    ${item.text ? html`${aiMark()}<pre data-card-text data-ai-generated="true">${visibleText(item.text)}</pre>` : nothing}
    ${item.control ? html`<p class="card-control" data-card-control>${item.action === "web.upload" ? t("chat.card.fileBox") : t("chat.card.clicks")} <strong>${visibleText(item.control)}</strong></p>` : nothing}
    ${item.file ? html`<p class="card-file" data-card-file>${t("chat.card.file")} <strong>${visibleText(item.file.name)}</strong> · ${formatBytes(item.file.bytes)} </p><p class="card-hash" data-card-hash>${t("chat.card.hash")} <code>${item.file.sha256}</code></p>` : nothing}
    ${grantWho(item.fields) ? html`<p class="card-warning" role="note" data-card-grant>${t("chat.card.grant", visibleText(grantWho(item.fields)!))}</p>` : nothing}
    ${item.fields.length ? html`<dl class="card-fields" data-card-fields>${item.fields.map((f) => { const grant = grantLabel(item.fields, f.label); const mark = f.label.startsWith("Total: ") || (grant && WHO_LABELS.includes(f.label)) ? "card-total" : /^Deliver to(?::|$)/.test(f.label) ? "card-address" : ""; return longField(f.value) ? longFieldView(f) : html`<dt class=${mark}>${grant ?? visibleText(f.label)}</dt><dd class=${mark}>${visibleText(f.value)}</dd>`; })}</dl>` : nothing}
    ${item.warning && customerPolicyText(item.warning, true) ? html`<p class="card-warning" role="note" data-card-warning>${customerPolicyText(item.warning, true)}</p>` : nothing}
    ${item.recentOrders.length ? html`<section class="card-orders" data-card-orders aria-label=${t("chat.card.orders")}><p class="card-orders-title">${t("chat.card.ordered")}</p><ul>${item.recentOrders.map((o) => html`<li data-card-order><span class="card-order-date">${new Date(o.date).toLocaleDateString(locale())}</span>${o.total ? html` · <strong>${visibleText(o.total)}</strong>` : nothing}${o.lines.length ? html`<br><span class="card-order-lines">${o.lines.map((l) => visibleText(l)).join(" · ")}</span>` : nothing}</li>`)}</ul></section>` : nothing}
    ${item.action === "web.upload" ? html`<p class="card-note" data-card-upload-note>${t("chat.card.uploadNote")}</p>` : nothing}
    ${item.action === "web.other" ? html`<p class="card-note" data-card-site-note>${t("chat.card.siteNote")}</p>` : nothing}
    ${item.reasonSource === "agent" ? noteOf(item.reason) : html`<p class="card-reason" data-policy-reason>${customerPolicyText(item.reason)}</p>`}
    ${item.answer || expired ? nothing : html`<p class="card-expires ${minutesLeft(item.expiresAt, actions.now()) !== null ? "soon" : ""}" data-card-expires>${expiresLine(item.expiresAt, { now: actions.now() })}</p>`}
    ${item.byContact && item.answer !== "rejected" && item.answer !== "expired" ? html`<p class="decision ok" data-by-contact>${t("chat.card.byContact")}</p>`
      : item.answer ? html`<p class="decision ${item.answer === "approved" ? "ok" : "warn"}">${t(ANSWER_KEY[item.answer])}</p>` : html`
      ${ranOut ? nothing : item.rejecting ? rejectLine(item, disabled, actions) : html`<p class="card-note" data-card-scope>${t("chat.approveScope")}</p><div class="approval-actions"><button class="button secondary" data-answer="rejected" data-testid="card-reject" ?disabled=${disabled} @click=${() => actions.onRejectLine(item.proposalId, true)}>${t("chat.reject")}</button><button class="button primary" data-answer="approved" data-testid="card-approve" ?disabled=${disabled} @click=${() => actions.onAnswer(item.proposalId, "approved")}>${t("chat.approve")}</button></div>`}
      ${item.sending || item.sent || ranOut ? nothing : html`<div class="stop-line">${stopJob(item, actions)}</div>`}
      ${item.sending ? html`<p class="decision" role="status">${t("chat.card.sending")}</p>` : item.sent && !item.error ? html`<p class="decision" role="status">${t("chat.card.sent")}</p>` : nothing}
      ${item.error ? html`<p class="decision warn" role="alert">${item.error}</p>` : nothing}
      ${expired ? html`<p class="decision warn">${t("chat.card.expiredNow")}</p>` : actions.blocked && !item.sent ? html`<p class="decision warn">${t("chat.blocked")}</p>` : nothing}`}
  </article>`;
}

// consent-gate lane: a card that gives access. Only the browser writes these labels (a page field with one is renamed
// "Field: ..."); the first field names who gets the access and an Account field follows it.
const WHO_LABELS: readonly string[] = ["App", "Address", "Person", "API key", "Sharing"];
const GRANT_FIELD_LABELS = ["App", "Address", "Person", "API key", "Sharing", "Account", "Access", "Sends to"] as const;
type GrantFieldLabel = (typeof GRANT_FIELD_LABELS)[number];
const isGrant = (fields: { label: string }[]) => WHO_LABELS.includes(fields[0]?.label ?? "") && fields.some((f) => f.label === "Account");
function grantWho(fields: { label: string; value: string }[]): string | null {
  return isGrant(fields) ? fields[0]!.value : null;
}
function grantLabel(fields: { label: string }[], label: string): string | null {
  if (!isGrant(fields) || !(GRANT_FIELD_LABELS as readonly string[]).includes(label)) return null;
  const key: `chat.card.grant.${GrantFieldLabel}` = `chat.card.grant.${label as GrantFieldLabel}`;
  return t(key);
}

// F2: a long text the customer approves (a post's body) is read whole: full width under its label, its start shown and
// the rest folded behind "Show all" (every character is in the card; nothing is cut).
const LONG_CHARS = 200, PREVIEW_CHARS = 280;
const longField = (value: string) => Array.from(value).length > LONG_CHARS || value.includes("\n");
function longFieldView(f: { label: string; value: string }) {
  const text = visibleText(f.value);
  const lines = text.split("\n");
  const fold = Array.from(text).length > PREVIEW_CHARS || lines.length > 4;
  // The first 4 lines, at most PREVIEW_CHARS characters of them.
  const preview = `${Array.from(lines.slice(0, 4).join("\n")).slice(0, PREVIEW_CHARS).join("").trimEnd()}…`;
  return html`<dt class="card-long" data-card-long-label>${visibleText(f.label)}</dt><dd class="card-long" data-card-long>${fold
    ? html`<details class="card-long-fold"><summary><span class="card-long-preview">${preview}</span><span class="card-long-more" data-card-show-all>${t("chat.card.showAll")}</span></summary><div class="card-long-all" data-card-long-all>${text}</div></details>`
    : text}</dd>`;
}
// F2: a web change whose control publishes reads as a post.
const actionTitle = (item: Extract<ChatRow, { kind: "approval" }>) => item.action === "web.other" && item.control && /\b(post|publish)\b/i.test(item.control)
  ? t("chat.action.post") : actionLabel(item.action) ?? t("chat.action.other");

// QW13: the agent's words set apart, one short line that speaks to the reader, or nothing.
function noteOf(reason: string) {
  const line = agentNote(reason);
  return line ? html`<aside class="agent-note" data-agent-note aria-label=${t("chat.card.noteAria")}><span class="agent-note-label">${t("chat.card.noteLabel")}</span><q>${line}</q></aside>` : nothing;
}

// reject-reason: what should change, in the customer's words (optional, 300 characters). Enter or Send no answers no;
// an empty line is a plain no. The words go to the agent for its next draft and into Memory, where they can be forgotten.
export const REASON_MAX = 300;
function rejectLine(item: Extract<ChatRow, { kind: "approval" }>, disabled: boolean, actions: ChatActions) {
  const send = (event: Event) => { event.preventDefault(); if (!disabled) actions.onAnswer(item.proposalId, "rejected"); };
  return html`<form class="reject-line" data-reject-line @submit=${send}>
    <label class="reject-label">${t("chat.reject.label")}
      <input type="text" data-reject-reason maxlength=${REASON_MAX} autocomplete="off" .value=${item.reasonDraft} ?disabled=${disabled}
        @input=${(event: Event) => actions.onRejectInput(item.proposalId, (event.target as HTMLInputElement).value)}></label>
    <p class="card-note">${t("chat.reject.note")}</p>
    <div class="approval-actions"><button type="button" class="button secondary" data-reject-cancel ?disabled=${disabled} @click=${() => actions.onRejectLine(item.proposalId, false)}>${t("chat.cancel")}</button><button type="submit" class="button primary" data-answer="rejected" data-testid="card-reject-send" ?disabled=${disabled}>${t("chat.reject.send")}</button></div>
  </form>`;
}

function welcome(actions: ChatActions) {
  return actions.welcome ? welcomeCard(actions.welcome, { onInput: actions.onWelcomeInput, onNext: actions.onWelcomeNext, onSkip: actions.onWelcomeSkip, onSkipAll: actions.onWelcomeSkipAll }) : nothing;
}
const mission = (actions: ChatActions) => missionLine(actions.mission ?? null, {
  onEdit: () => actions.onMissionEdit?.(), onInput: (text) => actions.onMissionInput?.(text), onSave: () => actions.onMissionSave?.(), onCancel: () => actions.onMissionCancel?.(),
});
const cardActions = (actions: ChatActions) => ({ onTap: actions.onCard, onNotNow: actions.onCardNotNow });
// Decision 89: the empty task has its disclosure and mission, then the composer. Stored starters stay in the cell.
function empty(actions: ChatActions) {
  if (actions.welcome) return html`<div class="chat-empty with-welcome">${welcome(actions)}</div>`;
  return html`<div class="chat-empty ${actions.saved ? "after-welcome" : ""}" ?data-saved=${actions.saved}>
    ${actions.aiLine ? html`<p class="ai-line" data-ai-line>${t("chat.aiLine")}</p>` : nothing}
    ${actions.aiLine && actions.onSettings ? html`<button type="button" class="link-inline ai-settings" data-ai-settings @click=${() => actions.onSettings?.()}>${t("settings.title")}</button>` : nothing}
    ${mission(actions)}</div>`;
}

// Enter saves, Escape cancels; leaving the box cancels too (as in the rail), unless a save is under way.
export type RenameField = { text: string; busy: boolean; error: string };
export function renameField(rename: RenameField, title: string, on: { onRenameText(text: string): void; onSaveRename(): void; onCancelRename(): void }) {
  return html`<div class="chat-rename"><input class="chat-rename-input" data-chat-rename-input aria-label=${t("chat.rename.aria", title)} maxlength="60" spellcheck="false" autocomplete="off"
      .value=${rename.text} ?disabled=${rename.busy}
      @input=${(event: Event) => on.onRenameText((event.currentTarget as HTMLInputElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter") { event.preventDefault(); on.onSaveRename(); }
        if (event.key === "Escape") { event.preventDefault(); on.onCancelRename(); }
      }}
      @blur=${() => { if (!rename.busy) on.onCancelRename(); }}>
    ${rename.error ? html`<span class="chat-rename-error" role="alert">${rename.error}</span>` : nothing}</div>`;
}
function chatTitle(actions: ChatActions) {
  if (actions.rename) return renameField(actions.rename, actions.title, actions);
  const open = actions.canRename && actions.titleMenu === true;
  return html`<div class="chat-title-row"><h1 data-chat-title data-chat-agent-id=${actions.agentId ?? nothing}>${actions.title}</h1>${actions.canRename
    ? html`<button type="button" class="icon-button chat-rename-button" data-title-menu aria-haspopup="menu" aria-expanded=${open ? "true" : "false"} aria-label=${t("shell.bar.options", actions.title)} title=${t("shell.bar.options", actions.title)} @click=${() => actions.onTitleMenu?.(!open)}>${icon("ellipsis", 16)}</button>`
    : nothing}${open ? actions.titleMenuView : nothing}</div>`;
}

export function chatPane(rows: readonly ChatRow[], actions: ChatActions) {
  // A terminal denial replaces its earlier sign-in wait; its closed card must not still say "carries on".
  const deniedRuns = new Set(rows.flatMap(row => row.kind === "run_ended" && row.end?.code === "site_stopped" ? [row.runId] : []));
  rows = rows.filter(row => row.kind !== "help" || row.runId === null || !deniedRuns.has(row.runId));
  // mobile-polish: Ideas is a button in the composer row (it floated over the conversation); its cards open above the box.
  // blank-slate UI5: at 390 px the Ideas button left the box about 160 px between five controls: it stays on wide screens only.
  const ideas = rows.length > 0 && actions.ideas && !actions.welcome && !actions.phone;
  const voice = actions.voiceActions ? actions.voice ?? null : null;
  const voiceActions = actions.voiceActions;
  // lane voice-mode: the spoken-answers switch shows with the microphone (an empty box, no note being made), and while
  // an answer is spoken or due, so it can be turned off with words in the box too (Codex review F3).
  const speak = voice && voice.phase === "idle" && ((!actions.draft.trim() && !actions.attachments.length) || actions.speakAnswers?.active) ? actions.speakAnswers ?? null : null;
  return html`<section class="pane chat-pane">
    ${actions.phone ? nothing : html`<header class="pane-header"><div class="chat-head">${chatTitle(actions)}</div>${actions.newChat ?? nothing}${browserBar(actions)}</header>`}
    <div class="transcript" role="log" aria-live="polite" aria-label=${t("chat.conversation")} data-testid="chat-log" @scroll=${(event: Event) => { const node = event.currentTarget as HTMLElement; actions.onScroll(node.scrollHeight - node.scrollTop - node.clientHeight < 48); }}>
      ${rows.length ? withDays(rows, { ...actions, recoverRunId: lastEnd(rows) }) : empty(actions)}
      ${actions.feedback ?? nothing}
      ${actions.week ? weekCard(actions.week, () => actions.onWeekClose?.()) : nothing}
      ${actions.status.filter((line) => line.runId !== actions.pausedRunId && !rows.some((row) => row.kind === "help" && !row.closed && !row.handedBack && row.runId === line.runId)).map((line) => html`<div class="work live" data-work ?data-pending-status=${line.pending === true}>${liveStatus(line.text, line.waiting)}</div>`)}
      ${rows.length && actions.welcome ? html`<div class="welcome-inline">${welcome(actions)}</div>` : nothing}
      ${rows.length && actions.saved ? html`<p class="saved-line" role="status" data-saved>${SAVED_LINE()}</p>${mission(actions)}` : nothing}
    </div>
    ${actions.servedTask ? html`<p class="usage-low" data-served-task>${t("browser.served", actions.servedTask)}</p>` : nothing}
    ${actions.browserTeaching ?? nothing}
    ${actions.browserDriving && !actions.pausedRunId ? html`<button class="button secondary" data-chat-take-over @click=${() => actions.onTakeOver?.()}>${t("browser.taskAction", t("browser.takeOver"), actions.waitingTaskName)}</button>` : nothing}
    ${actions.pausedRunId ? html`<article class="approval-card" role="status" data-chat-pause><h3 class="card-title">${t("browser.status.paused")}</h3>
      <div class="inline-actions"><button class="button quiet" type="button" data-chat-pause-stop @click=${() => actions.onStopHold?.()}>${t("chat.stopRun")}</button>
      <button class="button primary" type="button" @click=${() => actions.onContinue?.()}>${t("browser.taskAction", t("browser.continue"), actions.waitingTaskName)}</button></div></article>` : nothing}
    ${ideas && actions.ideasOpen ? html`<div class="ideas" data-ideas-panel>${suggestionCards(actions.cards, cardActions(actions))}</div>` : nothing}
    ${actions.lowLine ? html`<p class="usage-low" role="status" data-usage-low>${actions.lowLine}</p>` : nothing}
    ${actions.otherJobs ? html`<p class="usage-low"><button type="button" class="link-inline" data-other-jobs @click=${() => actions.onOtherJobs?.()}>${t("chat.otherJobs", actions.otherJobs)}</button></p>` : nothing}
    ${actions.pushAsk ? pushAskLine({ onPushOn: () => actions.onPushOn?.(), onPushNotNow: () => actions.onPushNotNow?.() }, actions.pushAsk.busy) : nothing}
    ${actions.ellis && actions.ellisActions ? ellisCard(actions.ellis, actions.ellisActions) : nothing}
    <form class="composer ${actions.textOnly ? "text-only" : ""} ${actions.attachments.length ? "with-attachments" : ""} ${ideas ? "with-ideas" : ""} ${speak ? "with-speak" : ""}" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.onSend(); }}
      @dragover=${(event: DragEvent) => { if (!actions.textOnly && Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault(); }}
      @drop=${(event: DragEvent) => { const files = event.dataTransfer?.files; if (!actions.textOnly && files && files.length) { event.preventDefault(); actions.onAttach(files); } }}>
      ${attachmentChips(actions.attachments, actions.onRemoveAttachment)}
      ${actions.point ? html`<div class="point-chip" data-point-chip>${icon("mouse-pointer-click", 14)}<span class="point-chip-label" title=${actions.point.label}>${t("chat.pointing", actions.point.label)}</span><button type="button" class="chip-close" aria-label=${t("chat.stopPointing")} @click=${() => actions.onClearPoint()}>×</button></div>` : nothing}
      ${actions.textOnly ? nothing : html`<label class="attach-button" title=${t("chat.attach")}>${icon("paperclip", 18)}<span class="sr-only">${t("chat.attach")}</span><input type="file" multiple data-attach @change=${(event: Event) => { const input = event.currentTarget as HTMLInputElement; actions.onAttach(input.files); input.value = ""; }}></label>`}
      ${ideas ? html`<button type="button" class="attach-button ideas-button" data-ideas aria-label=${actions.ideasOpen ? t("chat.ideas.hide") : t("chat.ideas")} title=${actions.ideasOpen ? t("chat.ideas.hide") : t("chat.ideas")} aria-expanded=${actions.ideasOpen ? "true" : "false"} @click=${() => actions.onIdeas()}>${icon("lightbulb", 18)}</button>` : nothing}
      ${(voice && voiceStrip(voice, voiceActions!)) ?? html`<textarea data-composer data-testid="chat-input" rows="1" maxlength="4000" enterkeyhint="send" placeholder=${t("chat.placeholder")} aria-label=${t("chat.messageAria")} .value=${actions.draft} @input=${(event: Event) => { fitBox(event.currentTarget as HTMLTextAreaElement); actions.onDraft((event.currentTarget as HTMLTextAreaElement).value); }} @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); actions.onSend(); } }}
        @paste=${(event: ClipboardEvent) => { const files = event.clipboardData?.files; if (!actions.textOnly && files && files.length) { event.preventDefault(); actions.onAttach(files); } }}></textarea>`}
      ${speak ? speakSwitch(speak.on, speak.onToggle) : nothing}
      ${voice && (voice.phase !== "idle" || (!actions.draft.trim() && !actions.attachments.length))
        ? voiceButton(voice, voiceActions!, actions.blocked)
        : html`<button class="send-button" type="submit" data-testid="chat-send" ?disabled=${actions.busy || !actions.draft.trim() || actions.attachments.some((a) => a.state === "uploading")} title=${t("chat.composerSend")}>${icon("arrow-up", 19)}<span class="sr-only">${t("chat.composerSend")}</span></button>`}
    ${voice?.error ? html`<p class="voice-error" role="alert" data-voice-error>${voice.error}</p>` : nothing}
    </form>
  </section>`;
}

// 7g: "Saved 2 things it learned" / "Updated 1 thing it knew" / both, in plain words.
export function brainLine(added: number, updated: number): string {
  const things = (n: number) => t("chat.things", n);
  if (added && updated) return t("chat.brain.both", things(added), things(updated));
  return added ? t("chat.brain.added", things(added)) : t("chat.brain.updated", things(updated));
}
