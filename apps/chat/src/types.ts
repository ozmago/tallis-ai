import type { ChatEvent, ContactCard, EndReport, TableProposal, CustomerMailView, MailKind, MemoryItem, OnboardingView, OutwardKind, ProofView, Receipt, RuntimeTurnEnd, Suggestion, SuggestionKind } from "@tallis/contracts";

export type { ChatEvent, ContactCard, CustomerMailView, EndReport, MailKind, MemoryItem, OnboardingView, OutwardKind, ProofView, Receipt, RuntimeTurnEnd, Suggestion, SuggestionKind };
export type Destination = "chats" | "files" | "routines" | "connections" | "memory" | "activity" | "tables" | "people" | "settings" | "agents" | "tasks";   // settings: lane trust; agents: task-first (both from the account menu); people: people-entry
export type LoadState<T> = { phase: "idle" | "loading" | "ready" | "empty" | "unavailable" | "error"; data: T; message: string };
// Why a run that is not done ended and what the customer can do (run-end-reasons lane; additive on run_ended).
// site (small-ui-2, D19): the site whose stop ended the run, opened in the live screen in one tap.
export type RunEndView = { code: string; label: string; action: string; resetsAt: string | null; site?: string };

// The chat, built only from 7b events (and the customer's own unsent or unconfirmed words).
// sc3: the apps a message can be handed to (the customer sends it there), and one hand-off as a card row shows it.
export type HandToAppName = "whatsapp" | "mail";
export type HandOff = { cardId: string; app: HandToAppName; text: string; href: string; subject?: string; rank: number };
export type ChatRow =
  | { kind: "customer"; messageId: string | null; clientMessageId: string | null; text: string; at: string | null; pending: boolean; via: "chat" | "email"; files: FileRef[]; point?: string; note?: string; handBack?: boolean } // handBack: v1c Q3, the native hand-back shows one short line (display only), no Edit; point: point-at-page label (page text, shown as text); note: fair-usage, one line under the send (this page only)
  // A mail the agent's address received that is not an instruction (7c): its masked subject only; the
  // customer reads the mail itself through GET /mail/:mailId (Open).
  | { kind: "mail"; mailId: string; from: string; subject: string; mailKind: MailKind; at: string }
  | { kind: "agent"; text: string; at: string; runId?: string; runtimeTurn?: RuntimeTurnEnd }
  // The card is built from the action (lane approval-card): the person as their own page names them, the
  // exact text, and the hash the approval must carry back. `reasonSource` says whose words `reason` is.
  | { kind: "approval"; proposalId: string; action: OutwardKind; target: string; text: string | null; reason: string; expiresAt: string;
      targetName: string | null; targetHeadline: string | null; actionSha256: string | null; reasonSource: "policy" | "agent";
      // web.other on a site the customer pasted (any-site lane): the control's words, the fields, the warning line.
      control: string | null; fields: { label: string; value: string }[]; warning: string | null;
      // web.upload (files-2 slice 5): the file the card puts on the site (the store's cleaned name, size, hash).
      file: { name: string; bytes: number; sha256: string } | null;
      // shopping slice 2: orders the customer confirmed on the same site (page text, plain), newest first.
      recentOrders: { date: string; total: string | null; lines: string[] }[];
      answer: "approved" | "rejected" | "expired" | null; sending: "approved" | "rejected" | null; sent: boolean; error: string;
      // drawer-2 (DR1): which answer the person sent while the cell has not closed the card yet (sending is cleared after the call).
      sentAnswer?: "approved" | "rejected" | null;
      // reject-reason: Reject opens one optional line ("What should change?") before the no is sent.
      rejecting: boolean; reasonDraft: string;
      // stuck-jobs: the run that waits on this card (its quiet "Stop this job"), and whether that stop is being sent.
      runId: string | null; stopping: boolean;
      // send-once: the customer's Send on the contact card approved this one (the cell answered it for them).
      byContact: boolean;
      // people-track's ledger rule: the day of this person's last message that has no reply yet (YYYY-MM-DD), or null.
      waitingSince?: string | null }
  // people-track: "Keep track of people for you?" once, under the first job that touched a person; Yes / Not now.
  | { kind: "people_offer"; runId: string; state: "open" | "yes" | "not_now"; busy: boolean; error: string }
  // people-track: a follow-up with one person is due ("soon": tomorrow; "due": today or past). The row id only; Open
  // shows the person.
  | { kind: "people_nudge"; rowId: string; due: string; when: "soon" | "due" }
  // pane (chat-split): the live screen for this sign-in is open beside the chat, not in a tab.
  | { kind: "help"; helpId: string; reason: string; closed: string | null; liveUrl: string | null; pane: boolean; busy: boolean; handedBack: boolean; error: string; runId: string | null; stopping: boolean;
      // first-login (BUG MO2): signedIn, the cell's page check at the close (only true says "Signed in"); still, a Done the
      // cell refused because the page still shows a sign-in (the card says so and offers Carry on anyway).
      signedIn?: boolean; still?: boolean; handbackFailed?: boolean;
      // first-login (Jev 0.92): the cell's last look at the page still sees a sign-in (only then the strip hides Done, for a
      // minute at most: an older cell or an unread page keeps it); when the phone's strip first read it.
      pageSignIn?: boolean; shownAt?: number;
      // signin-flow: the host of the tab the card came with, for the live screen's one line ("Sign in to <site>.").
      site?: string }
  // send-once: `notSent`, the cell's plain line when our own safety check stopped it before it left; Try again's state.
  | { kind: "receipt"; runId?: string | null; receipt: Receipt; notSent: string | null; retry: "idle" | "busy" | "done"; retryError: string;
      // Lane recheck (decision 46): an unknown outcome pauses only that person. Tallis's look again (the cell's recheck
      // events: its line), then, when Tallis cannot tell, the customer's answer on this row (no red banner).
      recheck?: RecheckView | null; answer?: { busy: boolean; recorded: "done" | "not_done" | null; error: string }; settled?: boolean;
      // proof lane (7t): what the customer can open to see it was done (the page's address, a picture of what confirmed it).
      proof?: ProofView | null }
  // A stretch of a run's work with no card in it: its notes fold under "Worked for 42s". Open
  // (endedAt null) while the run works on; a card, a stop or the end closes it.
  | { kind: "work"; runId: string; steps: { text: string; at: string }[]; startedAt: string; endedAt: string | null; stopping?: boolean; stopError?: string }
  // end: null for older events; request: the words that started the run (Try again sends them again), when known.
  // usedPercent (no-surprise-bills): the share of the plan's week the run used, from its run_ended, as one line under the
  // answer. null: no plan, not counted, or an older cell.
  | { kind: "run_ended"; runId: string; state: string; summary: string; at: string; end: RunEndView | null; request: string | null; usedPercent: number | null;
      sourcesUnread?: boolean
      readResult?: boolean
      outward?: "none" | "done" | "unknown"   // desktop-workspace: what the run did outside (its receipts)
      siteStopped?: boolean     // desktop-workspace: a site stopped it for the day (site_stopped while it ran)
      continued?: true }        // bug-continuation-reads-as-failure: a later run of the same job continues it (a checkpoint)
  // one-tap-job (decision 46): one card for the whole job: every line (person, exact text), each with a tick the customer
  // may clear; one tap approves the ticked lines. Closes only on plan_closed from the stream.
  | { kind: "plan"; planId: string; planSha256: string; expiresAt: string; runId: string | null;
      lines: { lineId: string; kind: OutwardKind; target: string; name: string; headline: string | null; text: string | null; ticked: boolean }[];
      answer: "approved" | "rejected" | "expired" | null; kept: number | null; sending: "approved" | "rejected" | null; sent: boolean; error: string; stopping: boolean }
  // one-tap-job: the job's one end report, under its answer: done, skipped and why, still being checked, and questions
  // whose answers each start one follow-up job (the option's words shown before the tap).
  | { kind: "report"; report: EndReport; answered: Map<string, { optionId: string; jobId: string }>; busy: string | null; error: string;
      checkBacks?: Map<string, CheckBackView> }   // follow-ups: a question answered with Check back tomorrow, by questionId
  // follow-ups: a check back's own line when no answer of a run says it (the cell was asleep when it was due; it could
  // not run or finish).
  | { kind: "routine_line"; routineId: string; state: "late" | "not_run" | "paused"; line: string; at: string }   // routines: paused when it paused itself
  // QW9: a routine's run, started by the cell (customer_message with routine): the routine's times, never the customer's words.
  | { kind: "routine_run"; messageId: string; routineId: string; head: string; text: string; at: string }
  // A request waiting for its slot (parallel-jobs lane): its place, from agent_message.queue; Cancel until it
  // starts (run_started with its jobId removes the row) or is cancelled.
  // `site` (site-guard lane): the request waits because that site is stopped for the day; `text` then says why.
  // `holder` (named-agents lane): another agent's run holds the browser it waits for; the row names that agent.
  | { kind: "queued"; jobId: string; ahead: number; state: "queued" | "cancelled"; text: string; at: string; busy: boolean; error: string; site: string | null; holder: string | null; signIn?: string | null; heldChat?: HeldChat | null }
  // The agent's offer to connect a platform (connections lane): under its answer, with Connect and Not now. The
  // cell closes it (Not now, or the platform connected); nothing connects until the customer taps.
  // mcp-client: "app:<id>", an app on the cell's curated list; `name` is its name from the cell.
  | { kind: "offer"; service: OfferService; name?: string; runId: string | null; state: "open" | "not_now" | "connected"; busy: boolean; error: string }
  // A person a run found for the customer (drive-it slice 3): name and link read from their own profile page, the last
  // message and a draft the customer edits. Use sends it as the customer's own message to that one person (then the
  // usual approval card); Not this person closes it. Nothing is a target until the customer taps Use.
  // send-once: `how` a used card went: "send" (the customer's Send, the one approval), "auto" (their message gave the exact
  // text, so the normal card approves it), null (an older Use).
  | { kind: "contact"; contact: ContactCard; state: "open" | "used" | "dismissed"; draft: string; busy: boolean; error: string; jobId: string | null; how: "send" | "auto" | null }
  // privacy-guard (decision 76): "Use '<words>' in a web search? / on <site>?" Yes / Leave it out. The run goes on
  // meanwhile; `words` are shown as text only; site null is a web search.
  // sc3 slice 1: a message the customer sends from their own app (the card opens it; Tallis never sends it).
  // b31: a task's sign-in hold gave the browser to another task; the one line under its ask until it comes back or ends.
  | { kind: "hold_yielded"; runId: string; pauseId: string; ready?: boolean }
  | { kind: "hand_to_app"; cardId: string; runId: string; app: HandToAppName; text: string; href: string; subject?: string; rank: number; mailProposalId?: string; partner?: HandOff }
  // b29: invitations prepared for review only: the people of the chat's list; nothing on it answers anything.
  | { kind: "review_only"; cardId: string; runId: string; rows: { name: string; url: string }[] }
  | { kind: "private_ask"; authority?: boolean; askId: string; runId: string; words: string; site: string | null; answer: "yes" | "leave_out" | "expired" | null; busy: boolean; error: string }
  // A file Tallis made (files lane, file_made): a chip under the run's answer, from the cell's record of it.
  // A file Tallis kept from the web or from email (files-2: file_added): the same chip, saying where it came from.
  | { kind: "file"; runId: string | null; file: FileRef; source?: "made" | "downloaded" | "email"; origin?: string | null }
  // 7g: what a run saved in the customer's brain (brain_changed, counts only), under its answer, with a way to Memory.
  | { kind: "brain"; runId: string; added: number; updated: number }
  // lane memory-learns: what Tallis learned from the customer's job (memory_learned, ids only), one line each, once, with
  // Undo. `items` null until the chat read their text (GET /memory/learned); an item shown before is left out.
  | { kind: "learned"; runId: string; ids: string[]; items: { id: string; text: string; undone: boolean }[] | null; busy: string | null; error: string }
  // 7h: the agent's table card (nothing exists until Make table), and a run's changes to a table (counts only, Undo).
  | { kind: "account_change"; change: AccountChangeCard; state: AccountChangeState; proof: AccountChangeProof | null; why: string | null; busy: boolean; error: string; handOff?: HandOff; closedAt?: string | null }
  // mcp-client: a call to a connected app that is not a known read. Nothing happens until Approve; then the cell makes it
  // once and the card shows the app's answer, or why it was not done. An unknown asks the customer whether it happened.
  | { kind: "app_call"; call: AppCallCard; state: AppCallState; line: string | null; busy: boolean; error: string }
  | { kind: "table_card"; proposal: TableProposal; state: "open" | "approved" | "rejected"; name: string; busy: boolean; error: string; tableId: string | null }
  | { kind: "tables_changed"; runId: string; tableId: string; added: number; updated: number; undone: { removed: number; restored: number; kept: number } | null; busy: boolean; error: string };
// files lane: a file as a chat event names it (never its text), and as the Files tab lists it.
export type FileRef = { fileId: string; name: string; contentType: string; bytes: number };
export type FileSource = "uploaded" | "made" | "downloaded" | "email";
export type FileView = FileRef & { kind: "image" | "document" | "other"; sha256: string; source: FileSource; origin?: string; runId: string | null; createdAt: string; updatedAt: string };
export type FilesUsage = { files: number; bytes: number; maxFiles: number; maxBytes: number; maxFileBytes: number };
export type FilesList = { files: FileView[]; usage: FilesUsage };
// The optional field an agent_message carries about a waiting request (parallel-jobs lane; proposed for 7b).
export type QueueNote = { jobId: string; state: "queued" | "cancelled"; ahead?: number; site?: string; holder?: string; signIn?: string; heldChat?: HeldChat };
// live-tab-q: the task whose sign-in holds the browser while this request waits (a native cell's queue note).
export type HeldChat = { agentId: string; chatId: string };
// A site stopped for the day (site-guard lane, proposed for 7b): from site_stopped until site_stop_cleared, or until
// its end passes. The customer reads the reason and may tap Try again now (POST /broker/clear-site-stop).
export type SiteStopState = { site: string; reason: string; until: string; busy: boolean; clearing: boolean; error: string };
// Lane recheck: the cell's look again at one unknown outcome. waiting: a look is due at dueAt; settled: Tallis's look
// settled it (the receipt follows); customer: Tallis cannot tell, the customer answers. line: the cell's plain line.
// follow-ups: a check back the customer tapped, from the cell's routine events (contract 7s).
// routines (7w): a repeat the customer tapped ("Do this every week") shows the same way; `every` is its times in words.
export type CheckBackView = { routineId: string; state: "scheduled" | "cancelled" | "late" | "ran" | "not_run" | "paused"; dueAt: string | null; busy: boolean; error: string; every?: string | null };
export type RecheckView ={ state: "waiting" | "settled" | "customer"; line: string; dueAt: string | null; why: string | null };
export type StopState = { reason: string; unresolvedAttempts: string[]; resolved: Map<string, "done" | "not_done">; busy: boolean; clearing: boolean; error: string };

// The hidden tabs (TAB_FLAGS in flags.ts, off). Their views and shapes are kept from the old app.
export type ConnectionRevocation = "pending" | "unconfirmed" | "confirmed" | "not-required";
export type ConnectionAsset = { id: string; label: string; type: "facebook-page" | "instagram-business" | "instagram-creator" | "unsupported"; permissions: readonly string[]; supported: boolean; selected: boolean };
export type Connection = { id: string; service: string; status: string; account: null | { id: string; label: string; assets: readonly ConnectionAsset[] }; permissions: readonly string[]; missingPermissions: readonly string[]; checkedAt: number | null; lastKnownStatus: string | null; revision: number; actions: readonly string[]; explanation: string | null; revocation: ConnectionRevocation | null; observed: null | { accountId: string; label: string; at: number | null }; confirmUntil: number | null; browser: null | { preview: boolean; handoff: boolean } };
// named-agents lane: an agent is a named conversation in the cell (GET /chat/agents). Agent 1 (a1) always exists.
// 7r: job and instructions are absent when not set (and from a cell from before them).
export type AgentInstruction = { text: string; followed: boolean; why?: string };
// agent-browsers part 2: ownProfile: the agent has its own sign-ins (its own browser profile; a paid upgrade).
export type AgentView = { id: string; name: string; createdAt: string; job?: string; instructions?: AgentInstruction[]; modelId?: string; ownProfile?: true };
// agentId (named-agents, proposed additive): the agent that ran the job; "Open chat" opens that agent's chat.
export type ActivityItem = { id: string; conversationId: string | null; agentId?: string; title: string; state: string; latestUpdate: string | null; nextStep: string | null; updatedAt: number; resultFileIds: readonly string[]; receiptId: string | null; connectionId: string | null };
// routines (7w): GET /chat/routines, checked by the bridge.
export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
// routine-triggers (proposed additive): a routine that starts on a mail or a page change, and the last time it started.
export type RoutineTrigger = { on: "mail"; from?: string; words?: string } | { on: "page"; url: string };
export type RoutineView = { routineId: string; kind: "repeat" | "check_back" | "trigger"; text: string; state: "waiting" | "running" | "paused"; nextAt: string | null;
  every: { days: Weekday[]; time: string; timeZone: string } | null; lastLine: string | null; lastAt: string | null; agentId: string | null;
  trigger?: RoutineTrigger | null; firedAt?: string | null };

// shopping slice 2: an order the customer confirmed, as GET /orders gives it (page text, plain).
export interface OrderRecord { id: string; site: string; at: string; total: string | null; lines: string[] }

// make-it-yours (decision 57): the cell's look as GET /chat/look gives it (checked in tallis-bridge.ts lookShown).
export type LookColor = { id: string; hex: string };
export type LookMark = { id: string; path: string };
export type Look = {
  name: string;
  color: LookColor & { onDark: string; soft: string };
  mark: LookMark;
  custom: boolean;
  introClosed: boolean;
  firstDoneRunId: string | null;
  choices: { colors: LookColor[]; marks: LookMark[] };
};

// google-connect lane: a change on the connected calendar or files, card first (decision 48). The words come from the
// cell, which built them from the exact request; the proof is the item as the cell read it back.
export type AccountChangeAction = "create_event" | "move_event" | "delete_event" | "create_doc" | "trash_file" | "send_mail";
// body: the full text it writes (an event's description, a document's text), shown in full behind "Show the text";
// a mail's text (send_mail) shows at once.
export type OfferService = "wordpress" | "woocommerce" | "account" | `app:${string}`;
export type AppCallState = "open" | "done" | "not_done" | "unknown" | "rejected" | "expired";
export type AppCallCard = { callId: string; runId: string; appName: string; tool: string; what: string | null; reason: string; lines: string[]; cardSha256: string };
export type AppStatus = "connected" | "disconnected" | "reconnect-needed" | "connecting";
export type AppConnection = { serverId: string; name: string; about: string; custom: boolean; status: AppStatus; address: string | null; checkedAt: string | null; message: string | null };
export type AppsView = { canConnect: boolean; apps: AppConnection[] };
export type AccountChangeCard = { changeId: string; runId: string; action: AccountChangeAction; title: string; lines: string[]; body: string | null; cardSha256: string };
export type AccountChangeState = "open" | "done" | "not_done" | "unknown" | "rejected" | "expired";
export type AccountChangeProof = { title: string; lines: string[]; link: string | null };

// people-track: one person's timeline as GET /tables/contacts/people/:rowId gives it (checked in tallis-bridge.ts). A send
// carries the exact text the customer approved, only when its receipt says done; nothing else is ever shown as sent.
export type PersonEntry = { day: string; kind: "drafted" | "waiting" | "declined" | "sent" | "invited" | "unsure" | "reply"; text?: string; receiptId?: string };
export type PersonView = { rowId: string; revision: number; person: string; profileUrl: string | null; stage: string | null; waiting: boolean; waitingSince: string | null;
  invitedOnly?: boolean; // bug-people-invitation-subtitle: the only ask since their last reply is an invitation
  yourTurn: boolean; lastReply: string | null; followUp: string | null; entries: PersonEntry[]; notes?: string | null };
// people-entry: one line of the People list (dates and direction only), and a page of it.
export type PersonListItem = { rowId: string; person: string; stage: string | null; lastDate: string | null; waiting: boolean; waitingSince: string | null; invitedOnly?: boolean;
  yourTurn: boolean; lastReply: string | null; followUp: string | null; due: boolean };
export type PeoplePage = { people: PersonListItem[]; total: number; next: string | null };
