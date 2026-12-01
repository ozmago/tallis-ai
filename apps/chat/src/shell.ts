import { nativeCompanion } from "./native-companion.ts";
import { runtimeCapabilities, runtimeRows } from "./runtime-capabilities.ts";
import { LitElement, html, nothing } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { ArrowLeft, ArrowRight, ArrowUp, Bot, Brain, Calendar, Check, Mic, Square, Volume2, VolumeX, ChevronDown, ChevronLeft, Ellipsis, ChevronUp, CircleDot, Clock3, Copy, createIcons, Download, ExternalLink, File, FileCheck, Files, FileText, Image as ImageIcon, Lightbulb, Link, ListChecks, LogOut, Mail, Menu, MessageCircle, MessageSquareText, MousePointerClick, PanelLeftClose, PanelLeftOpen, Paperclip, Pause, Pencil, Pin, Play, Plug, Plus, RefreshCw, RotateCw, Globe, Settings, Share2, Shuffle, SlidersHorizontal, Store, Table, Trash2, Upload, User, UserPlus, Users, X, ChevronRight, CreditCard, Maximize2, Minimize2, PanelRightClose, Search, Shield } from "lucide";
import type { ActivityItem, ChatEvent, ChatRow, OfferService, Destination, FileRef, FileView, FilesList, LoadState, MemoryItem, OrderRecord, RoutineView, Suggestion } from "./types";
import { runtimeTurnOf, WorkspaceState, emptyLoad, failedLoad, loadingLoad, settledLoad, type ChatState } from "./workspace-state";
import { AgentChats, FIRST_AGENT, agentList, shownName, agentOfEvent, convKey, nameProblem, newAgentPanel, readSelectedAgent, saveSelectedAgent, type AgentPanel } from "./agents";
import { plainText } from "./markdown";
import { ChatsUi } from "./chats-ui";
import { withTaskRoute } from "./all-tasks.ts";
import { accountMenu } from "./account-menu";
import { canInstall, install, onInstallChange } from "./install-prompt";
import { ApiError, errorWords, SESSION_KEY, TallisBridge, emailSignInUrl, forgetSession, loginWithCode, takeAsk, takenAsk, takeLinkCode, takePeopleRoute, takeSession, type ConnectionsView, type PlanView, type EllisAnswer, type ReviewAsk, type SiteService } from "./tallis-bridge";
import { softCharacter } from "./soft-character.ts";
import { cellCharacterWorking, taskCharacterState } from "./task-character.ts";
import { SavedRunRecovery } from "./saved-run-recovery.ts";
import { deliveryLine } from "./delivery-line.ts";
import { chatPane, fitBox, helpAnywayShown, helpDoneShown, proofDialog, renameField, SIGN_IN_REASON } from "./chat-pane";
import type { EllisActions, EllisCard } from "./ellis.ts";
import { CallDesk } from "./phone-call";
import { mailPanel, type MailPanel } from "./mail";
import { closedEmailSettings, emailSettingsPanel, handleProblem, type EmailSettingsPanel } from "./email-settings";
import { instructionsPanelFor, instructionsProblem, instructionsView, linesOf, type InstructionsPanel } from "./instructions";
import { connectionsTab, newAccessPanel, newConnectionsPanel, type AccessPanel, type ConnectionsPanel } from "./site-connections";
import { accountBackValue, accountCardView, newAccountPanel, type AccountPanel } from "./account-card";
import { appsAddSection, appsBackValue, appsCardsView, newAppsPanel, type AppsPanel } from "./apps-card";
import type { MailSettingsView } from "@tallis/contracts";
import { canShareFiles, filePreviewDialog, filesQuery, filesView, newFilesPanel, previewOf, PREVIEW_IMAGE_TYPES, THUMB_MAX_BYTES, type Attachment, type FilesFilter, type FilesPanel } from "./files";
import { activityView } from "./activity";
import { newTablesPanel, tablesView, type TablesPanel } from "./tables-view";
import { newPeopleState, peopleSection, peopleView, personView, type PeopleState } from "./people";
import type { TableView } from "@tallis/contracts";
import { brainView, importView, memoryView, newBrainPanel, newImportPanel, newMemoryPanel, newOldChatsPanel, oldChatsView, type BrainPanel, type ImportPanel, type MemoryPanel, type OldChatsPanel } from "./memory";
import type { BrainPageSummary } from "@tallis/contracts";
import { WelcomeDraft } from "./welcome-draft";
import { WELCOME_QUESTIONS, firstPlaceholder, newWelcome, type MissionState, type WelcomeField, type WelcomeState } from "./onboarding";
import { newRoutineForm, routinesView, type RoutineForm } from "./routines.ts";
import { icon, pageTitle } from "./view-common";
import { SOON_MS } from "./dates";
import { tabOn } from "./flags";
import { CONSENT_LINE, startRecording, type RecordFn } from "./recorder";
import { draftView, idleShow, showBar, skillsView, type DraftPanel, type SavedSkill, type ShowState, type SkillsPanel } from "./show-me";
import { WIDE_QUERY, agentTabs, browserPane, tabAgents, clampShare, PANE_SHARE, readPaneFull, readPaneShare, savePaneFull, savePaneShare, closedPane, tabError, readPaneChoice, readSiteSeen, saveSiteSeen, savePaneChoice, showsSite, shownMode, wantedMode, type BrowserPane, type PaneFrame } from "./browser-pane";
import { TOUCH_QUERY, liveViewUrl } from "./live-view";
import type { BrowserNavRequest, DeletedKind, DeletedView } from "@tallis/contracts";
import { newRecentlyDeleted, recentlyDeletedView, TOAST_MS, undoToastView, type RecentlyDeleted, type UndoToast } from "./undo";
import { dataControls, dataSettings, languageSection, newYourDataPanel, planSettings, type PlanLinks, type SettingsUsage, type YourDataPanel } from "./your-data";
import { settingsView, type SettingsTab } from "./settings";
import { known, lang, locale, onLangChange, setLang, t, type Lang } from "./i18n.ts";
import { freeUntilLine, mayUseRestLine, usageWords } from "./usage-line";
import { claimInviteAsk, hideInviteAsk, INVITE_ASK_KEY, inviteAskCard } from "./invite-ask";
import { claimShareAsk, SHARE_ASK_KEY, shareAskFor, shareAskRun, tapShareAsk } from "./share-ask";
import { VoiceComposer } from "./voice-ui";
import { deviceSpeaker, VoiceAnswers } from "./voice-answers";
import { readAloudHooks } from "./voice";
import { applyLook, closedEdit, lookEditor, markIcon, type Look, type LookActions, type LookEdit } from "./look";
import { drawShareCard, shareCard, shareSheet, shareText, type CardInvite, type ShareCounts, type ShareSheet } from "./share";
import { inviteOn, sharedLinksView, stepsSheet, type SharedLinksPanel, type StepsActions, type StepsSheet } from "./share-steps";
import { currentSubscription, deviceIdOf, endPushAsk, nativeDeviceId, nativePushState, newNotificationsPanel, notificationsSection, pushAskDue, pushSupport, subscribeHere, type NativePushState, type NotificationsPanel, type PushSupport } from "./notifications";
import { codeFresh, newTelegramPanel, telegramSection, type TelegramPanel } from "./telegram";
import { modelKeySection, newModelKeyPanel, type ModelKeyPanel } from "./model-key";
import type { PushToggle } from "@tallis/contracts";
import { BackStack, type Layer } from "./back-stack";
import { Learned, learnedSection } from "./learned";
import type { WeekView } from "./week-card";
import { Stats, tapName } from "./stats";

// phone-swipe: the swipe's rules (Jev: switch at the bottom 0.83; the 2-minute keep is our own call, Jev unsure 0.09).
const KEEP_MS = 2 * 60_000;
// chat-small: a run's view (view only, always moving) streams a lot, so a hidden one is kept 15 s only (Jev short keep
// 0.51, unsure: our call), then goes as on a hidden tab; the customer's own frame keeps its 2 minutes (it holds a sign-in).
const WATCH_KEEP_MS = 15_000;
// signin-flow (the integrator, 2026-10-18): the cell gives the live screen to the newest tab of the same customer, so a
// second tab could take it mid-sign-in. The tab that holds an open sign-in says so here; another tab of this browser waits
// with "Signing in on another tab" and Use it here. A claim no tab refreshed for 10 minutes (a tab killed) counts for nothing.
const SIGNING_KEY = "tallis.signingIn";
const SIGNING_STALE_MS = 10 * 60_000;
const SIGNING_REFRESH_MS = 30_000;
const TAB_ID = Math.random().toString(36).slice(2);   // not crypto.randomUUID: a phone on plain http has none
function readSigning(): { tab: string; at: number } | null {
  try { const claim = JSON.parse(globalThis.localStorage?.getItem(SIGNING_KEY) ?? "null"); return claim && typeof claim.tab === "string" && typeof claim.at === "number" ? claim : null; } catch { return null; }
}
const EDGE_PX = 24;
const SWIPE_SHARE = 0.3;
const FLICK_PX_PER_MS = 0.5;
const HINT_KEY = "tallis.swipeHint";
// CX16: the AI line shows in the empty chat until this device sent its first message (storage that throws: this page).
const AI_LINE_KEY = "tallis.aiLine";
const aiLineDue = () => { try { return globalThis.localStorage?.getItem(AI_LINE_KEY) !== "seen"; } catch { return true; } };
const PHONE_QUERY = "(max-width: 899px)";
// keyboard-gap: a phone keyboard takes well over this; a browser's address bar folding away takes less.
const KEYBOARD_MIN = 150;
const SHORT_VIEW = 320;
// keyboard-cover: how long the screen's row that has just come back after the live screen's fold takes no tap.
const UNFOLD_GUARD_MS = 600;
// A field that opens the phone's keyboard (the live screen is an iframe that takes typing too).
function typingIn(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLIFrameElement || (el instanceof HTMLElement && el.isContentEditable)) return true;
  return el instanceof HTMLInputElement && !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(el.type);
}
const RECORD_NOTICE_KEY = "tallis.recordNotice";
// lane voice-mode: the spoken-answers switch, per device (on unless turned off).
const SPEAK_KEY = "tallis.speakAnswers";
const speakAnswersOn = () => { try { return globalThis.localStorage?.getItem(SPEAK_KEY) !== "off"; } catch { return true; } };
const saveSpeakAnswers = (on: boolean) => { try { globalThis.localStorage?.setItem(SPEAK_KEY, on ? "on" : "off"); } catch { /* this page only */ } };
// lane voice-mode: how long a request sent by voice offers Undo.
export const VOICE_UNDO_MS = 5_000;
// rail-expand (BUGS DT6): the rail's open or narrow choice, per device (no choice yet: by width, narrow at 900-1179 px).
const RAIL_KEY = "tallis.railCollapsed";
const NARROW_QUERY = "(max-width: 1179px) and (min-width: 900px)";
const readRailCollapsed = (): boolean | null => { try { const v = globalThis.localStorage?.getItem(RAIL_KEY); return v === "1" ? true : v === "0" ? false : null; } catch { return null; } };
const saveRailCollapsed = (collapsed: boolean) => { try { globalThis.localStorage?.setItem(RAIL_KEY, collapsed ? "1" : "0"); } catch { /* this page only */ } };
function recordNoticeSeen() { try { return localStorage.getItem(RECORD_NOTICE_KEY) === "seen"; } catch { return false; } }
function markRecordNoticeSeen() { try { localStorage.setItem(RECORD_NOTICE_KEY, "seen"); } catch { /* shown again next time */ } }
// The page is on screen and has painted (two frames; frames do not run in a hidden tab).
function shown(): Promise<void> {
  return new Promise((resolve) => {
    const painted = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    if (document.visibilityState === "visible") { painted(); return; }
    const on = () => { if (document.visibilityState !== "visible") return; document.removeEventListener("visibilitychange", on); painted(); };
    document.addEventListener("visibilitychange", on);
  });
}
const HINT_MS = 2600;
// all-tasks: the history entry's own state, and whether its address is one the screen already read or wrote.
const historyState = (): Record<string, unknown> => { const state = window.history.state as unknown; return state && typeof state === "object" ? state as Record<string, unknown> : {}; };
const ownAddress = () => historyState().tallisTask === window.location.hash;
function markAddress() { try { window.history.replaceState({ ...historyState(), tallisTask: window.location.hash }, ""); } catch { /* not kept */ } }
// native-browse (BUGS A4): on a phone, how long the signed-in page stays in view before the chat comes back; signin-flow:
// the live screen says "Signed in" for that moment, on every screen.
const SIGNED_IN_STAY_MS = 2500;

// i18n-es: each label is a catalog key, looked up at render time (a language switch shows the new words).
type MessageKey = Parameters<typeof t>[0];
const NAV: ReadonlyArray<{ id: Destination; label: MessageKey; icon: string }> = [

  { id: "files", label: "shell.nav.files", icon: "files" },
  { id: "routines", label: "shell.nav.routines", icon: "clock-3" }, { id: "connections", label: "shell.nav.connections", icon: "plug" },
  { id: "memory", label: "shell.nav.memory", icon: "brain" }, { id: "tables", label: "shell.nav.tables", icon: "table" }, { id: "activity", label: "shell.nav.activity", icon: "list-checks" },
];
export const VISIBLE_NAV = NAV.filter((item) => tabOn(item.id));




type Place = { id: "people" | Destination; label: MessageKey; icon: string };
export const RAIL_PLACES: ReadonlyArray<Place> = ([
  { id: "routines", label: "shell.nav.routines", icon: "clock-3" }, { id: "people", label: "shell.nav.people", icon: "users" },
  { id: "files", label: "shell.nav.files", icon: "files" }, { id: "memory", label: "shell.nav.memory", icon: "brain" },
] as const).filter((place) => (place.id === "people" ? tabOn("people") || tabOn("tables") : tabOn(place.id)));
export const CLEAR_STOP_LABEL = () => t("shell.clearStop");
export const TRY_AGAIN_LABEL = () => t("shell.tryAgainNow");
// i18n-es: a link to the sign-in site opens in the chat's language; in English it stays exactly as it was.
function withLang(href: string) {
  if (lang() === "en") return href;
  const url = new URL(href);
  url.searchParams.set("lang", lang());
  return url.href;
}
// The site-stop banners hidden on this device (first-run): "site|until", kept while their stop lasts. A convenience
// only, so storage that throws (a private window, blocked site data) just keeps them in memory.
const HIDDEN_STOPS_KEY = "tallis.hiddenSiteStops";
const siteStopKey = (stop: { site: string; until: string }) => `${stop.site}|${stop.until}`;
function readHiddenSiteStops() {
  try {
    const list = JSON.parse(window.localStorage.getItem(HIDDEN_STOPS_KEY) ?? "[]");
    return new Set<string>(Array.isArray(list) ? list.filter((key): key is string => typeof key === "string") : []);
  } catch { return new Set<string>(); }
}
function saveHiddenSiteStops(keys: Set<string>) {
  const now = Date.now();
  const live = [...keys].filter((key) => !(Date.parse(key.slice(key.lastIndexOf("|") + 1)) <= now)).slice(-50);
  try { window.localStorage.setItem(HIDDEN_STOPS_KEY, JSON.stringify(live)); } catch { /* kept for this page only */ }
}

const TALLIS_ICONS = { ArrowLeft, ArrowRight, ArrowUp, Bot, Brain, Calendar, Check, Mic, Square, Volume2, VolumeX, ChevronDown, ChevronLeft, Ellipsis, ChevronUp, CircleDot, Clock3, Copy, Download, ExternalLink, File, FileCheck, Files, FileText, Image: ImageIcon, Lightbulb, Link, ListChecks, LogOut, Mail, Menu, MessageCircle, MessageSquareText, MousePointerClick, PanelLeftClose, PanelLeftOpen, Paperclip, Pause, Pencil, Pin, Play, Plug, Plus, RefreshCw, RotateCw, Globe, Settings, Share2, Shuffle, SlidersHorizontal, Store, Table, Trash2, Upload, User, UserPlus, Users, X, ChevronRight, CreditCard, Maximize2, Minimize2, PanelRightClose, Search, Shield };
// R2-3: only the icons a render just put in (<i>) are drawn. The <svg> lucide makes keeps data-lucide, so createIcons over
// the page drew every icon anew on each render, and a tap whose press and release straddled one clicked nothing
// (Firefox: the pressed node was gone). Each <i> goes through createIcons alone, in a fragment, and back to its place.
function drawIcons(root: ParentNode) {
  for (const element of root.querySelectorAll("i[data-lucide]")) {
    const parent = element.parentNode, next = element.nextSibling;
    if (!parent) continue;
    const alone = document.createDocumentFragment();
    alone.append(element);
    createIcons({ icons: TALLIS_ICONS, attrs: { "stroke-width": 1.8 }, root: alone as unknown as Element });
    parent.insertBefore(alone, next);
  }
}
// The hidden tabs have no routes behind them in the cell yet; with the flag on they say so.
// files lane: at most this many files on one message (the cell refuses more).
const MAX_ATTACHMENTS = 10;
const NOT_IN_CELL = <T,>(data: T): LoadState<T> => ({ phase: "unavailable", data, message: t("shell.notInCell") });

// blank-slate OM5: chat_opened counts a first view, or a view after more than 30 minutes away (this device).
const OPENED_AWAY_MS = 30 * 60_000;
// magic-link: how long the mail line rests after Paste link opened a link (the page's next looks say where it went).
const MAIL_REST_MS = 3000;
const SHOWN_KEY = "tallis.chatShownAt";
function lastShownAt() { try { return Number(window.localStorage.getItem(SHOWN_KEY)) || 0; } catch { return 0; } }
function noteShown() { try { window.localStorage.setItem(SHOWN_KEY, String(Date.now())); } catch { /* not kept */ } }

export class TallisWorkspaceElement extends LitElement {
  bridge: TallisBridge | null = null;
  private savedRecovery = new SavedRunRecovery(() => this.bridge, () => this.requestUpdate());
  ui = new WorkspaceState();
  // named-agents lane: each agent's conversation (the selected one is `chat`), and the list in the rail.
  chats = new AgentChats();
  private menuSuccessRunId: string | null = null;
  private menuObservedAt = Date.now();
  private menuWasVisible = false;
  get chat() { return this.chats.current; }
  agents: AgentPanel = newAgentPanel();
  // lane chats (7m): each agent's chats, New chat, and the list under the agents (chats-ui.ts).
  chatsUi = new ChatsUi(this);
  // Bumped by every list read and every reset: an answer that was overtaken is dropped (the stale-load rule).
  private agentsGen = 0;
  // Agents the stream named that the list did not know yet (started in another tab): the list is read once for each.
  private agentsAsked = new Set<string>();
  session: string | null = null;
  sessionEnded = false;
  login = { code: "", busy: false, error: "" };
  // login-redirect lane: a cell with email sign-in (GET /login/options) sends a logged-out browser to that page at once;
  // `/?code` keeps the code form. Asked once per page load; until the answer, the logged-out screen shows nothing.
  loginOptions: { phase: "unknown" | "checking" | "known" | "failed"; email: string | null } = { phase: "unknown", email: null };
  codeAsked = false;
  private leaving = false;
  // pane-direct (decision 24): the cell's browser inside the chat on every screen: beside it when wide (`wanted`, the
  // device's choice), over it when narrow (`sheet`). `paneGen` drops the answer of an open that is no longer wanted.
  pane: BrowserPane = closedPane(readPaneChoice() === "open");
  // desktop-workspace: why a wide pane the person did not keep is open now: a sign-in asked ("help": it folds away when
  // the work ends) or a site the person tapped ("use": it stays until they hide it or the page reloads). null: kept or shut.
  private paneFor: "help" | "use" | null = null;
  // ui-simplify U1: the browser's share of the width beside the chat (the divider) and a phone's full screen; this device's.
  paneShare = readPaneShare();
  paneFull = readPaneFull();
  private resizing: { left: number; width: number; pointer: number } | null = null;
  // first-minute (R-SC3): no browser until a site shows in it or a sign-in is asked; then a phone offers its Browser
  // screen. desktop-workspace: a wide screen keeps the conversation and offers Show browser; only a sign-in opens it.
  siteSeen = readSiteSeen();
  private siteTimer: ReturnType<typeof setTimeout> | null = null;
  wide = false;
  private wideQuery: MediaQueryList | null = null;
  // mobile-polish: the phone layout (the one top bar). Same width as the CSS's phone rules.
  phone = false;
  private phoneQuery: MediaQueryList | null = null;
  private narrowQuery: MediaQueryList | null = null;
  headerMenu = false;
  // task-first: the account menu at the bottom of the rail; People opens the Contacts table.
  accountOpen = false;
  private wantPeople = false;
  private paneGen = 0;
  private lastRelay = 0;
  // The cell said a run drives the browser (POST /live/open answered agent_working, or the view ended while a run
  // went): the pane shows the view-only screen until a run ends or the agent asks for the customer.
  private driven = false;
  private runSequence = 0;
  private tabsTimer: ReturnType<typeof setTimeout> | null = null;
  private tabsGen = 0;
  // agent-browsers: the agent this device last told the cell it looks at (null: not told since the pane opened).
  private toldView: string | null = null;
  private pausingTimer: ReturnType<typeof setTimeout> | null = null;
  // point-at-page: the part of the page the next typed message points at (the cell keeps the element; this is its label).
  private point: { pointId: string; label: string; url: string } | null = null;
  private pointBusy = false;
  private pointAsk = 0;   // each Point on, pick or cancel; an answer for an older one is dropped
  // show-me-once: the recording of the customer's steps (polled while it goes), the draft editor, and Your skills.
  private relationshipStatus=new Map<string,Map<string,'pending'|'connected'|'invited-by-receipt'|'unknown'>>();
  private async loadRelationships(runId:string) {
    if (!this.bridge || this.mock) return;
    try {const view=await this.bridge.relationshipStatus(runId);this.relationshipStatus.set(runId,new Map(view.relationships.map(r=>[r.target,r.status])));this.requestUpdate();}catch{this.relationshipStatus.set(runId,new Map());this.requestUpdate();/* older cells keep the existing offer */}
  }
  private show: ShowState = idleShow();
  private showTimer: ReturnType<typeof setInterval> | null = null;
  private draftPanel: DraftPanel | null = null;
  private skillsPanel: SkillsPanel | null = null;
  private skillCount = 0;
  // Esc cancels Point, a point being read, and a point already picked (review f9).
  private onPointKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || (!this.pane.pointing && !this.pointBusy && !this.point)) return;
    this.pointMode(false); this.clearPoint();
  };
  // phone-swipe: on a phone the chat and the browser are two screens. After a swipe to the chat the browser's view is
  // kept 2 minutes (a swipe back is instant), then its frames go. `drag` is the finger's place while a swipe is going
  // (0 = chat, 1 = browser), null when no finger is down.
  private keeping = false;
  private keepTimer: ReturnType<typeof setTimeout> | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private drag: number | null = null;
  private dragged = 0;
  // Page load time: a sign-in request replayed from history (older than the page) never opens the browser by itself.
  private loadedAt = Date.now();
  // product-analytics: cookieless product events (stats.ts allow-list); the screen and session last counted.
  private stats: Stats | null = null;
  private statsScreen = "";
  private statsSession: string | null | undefined = undefined;
  private onStatsTap = (event: Event) => { const name = tapName(event.target as Element | null); if (name && name !== "stats-switch") this.stats?.track("button_tapped", { button: name }); };
  private touch: { x: number; y: number; t: number; from: number; lock: "x" | "y" | null; area: "chat" | "browser" | "switch" } | null = null;
  hint = false;
  // F7d/F7f (2026-11-05): after its moment the hint goes at once when the chat still sits at its bottom (F7f: it only
  // comes there); read higher up, its words fade and its row stays until the person sends or scrolls to the bottom (where
  // the scroller keeps the last message still), so the chat never jumps on a timer. Opening or swiping to the browser
  // still takes the hint away at once.
  private hintFaded = false;
  private hintChecked = false;
  private helpsShown = new Set<string>();
  // The "Message the founder" box (beta-kit): a note for the founder, kept in the customer's own cell.
  feedback = { open: false, text: "", busy: false, error: "" };
  // One mail open at a time (7c). Held only while its dialog is open: closing it drops the text.
  mailPanel: MailPanel | null = null;
  // The email settings (7d). Held only while the dialog is open: closing it drops the phrases.
  emailSettings: EmailSettingsPanel | null = null;
  // 7r: the open Instructions screen of one agent.
  instructions: InstructionsPanel | null = null;
  // Connections lane: the customer's site, one card per platform (the Connections tab).
  connectionsLoad: LoadState<ConnectionsView | null> = emptyLoad<ConnectionsView | null>(null);
  connectionsPanel: ConnectionsPanel = newConnectionsPanel();
  accountPanel: AccountPanel = newAccountPanel();   // google-connect: the calendar and files card
  appsPanel: AppsPanel = newAppsPanel();            // mcp-client: the connected apps, and Add by address
  // access lane: the tab's browser-site and email rows, and Remove on a browser site.
  accessPanel: AccessPanel = newAccessPanel();
  // Bumped by every read and every action: an answer that was overtaken (a slow read that lands after Disconnect,
  // or after a logout) is dropped, never shown (the 2026-09-09 stale-load rule).
  private connectionsGen = 0;
  // Set only by the mock server (data-mock on the element); the real cell serves the page unmarked.
  mock = false;
  // debug-replay: on only when the cell records this page (its config); the chat then says so.
  recording = false;
  recordNotice = false;   // mobile-polish: the consent line, on this device's first visit only
  private stopRecording: (() => void) | null = null;
  // Feedback belongs to the task or screen that caused it, never the workspace.
  private notices = new Map<string, string>();
  private siteStopTasks = new Map<string, Set<ChatState>>();
  private noticeScope() { return this.ui.destination === "chats" ? this.chats.currentKey : `screen:${this.ui.destination}:${this.settingsTab ?? ""}`; }
  get notice() { return this.notices.get(this.noticeScope()) ?? ""; }
  set notice(text: string) { this.setNotice(text); }
  private setNotice(text: string, scope = this.noticeScope()) {
    if (text) this.notices.set(scope, text); else this.notices.delete(scope);
  }
  private noticeWriter() {
    const scope = this.noticeScope(); const bridge = this.bridge;
    return (text: string) => { if (this.bridge === bridge) this.setNotice(text, scope); };
  }
  private renderNotice() {
    return this.notice ? html`<p class="task-notice" role="status" data-chat-notice>${this.notice}<button class="icon-button" aria-label=${t("shell.dismiss")} @click=${() => { this.notice = ""; this.requestUpdate(); }}>${icon("x", 14)}</button></p>` : nothing;
  }
  // lane undo (7l): the toast after a delete (30 s), and the Recently deleted line the cell keeps for 24 h.
  undoToast: UndoToast | null = null;
  private undoTimer: ReturnType<typeof setTimeout> | null = null;
  // R2-1: the toast's 10 s count only while it is on screen (shown, the tab visible): what is left, and since when it runs.
  private undoLeft = TOAST_MS;
  private undoSince = 0;
  recentlyDeleted: RecentlyDeleted = newRecentlyDeleted();
  // Download everything: the zip is being made (the button waits).
  exporting = false;
  exportHanded = false;   // ND5: the last Download everything reached the browser
  // lane trust (7o): Settings, Your data and the access log.
  yourData: YourDataPanel = newYourDataPanel();
  // Push notifications (7q): the Settings row, and the ask under the composer after this device's first job.
  notifications: NotificationsPanel = newNotificationsPanel();
  private deliveryMail: MailSettingsView | null = null;
  private deliveryGeneration = 0;
  // lane telegram: the Settings row (link with one tap, unlink).
  telegram: TelegramPanel = newTelegramPanel();
  // model-choice lane: the Model key row, and the models an agent may pick (the Instructions screen's Model field).
  modelKey: ModelKeyPanel = newModelKeyPanel();
  // ui-simplify U5: the Settings section picked (null: a phone shows the list of sections, wider shows General).
  settingsTab: SettingsTab | null = null;
  pushAsk = false;
  private deletePoll: ReturnType<typeof setTimeout> | null = null;
  offline = false;
  sending = false;
  // A typed send (Enter) while another is still on its way: it goes once that one is confirmed, not lost.
  private sendAfter = false;
  private sendingId: string | null = null;
  private quickIds = new Map<string, string>();
  // named-agents lane (review NA-02): each agent's own box: the draft, its attachments and the id of a send to retry.
  private compose = new Map<string, { draft: string; attachments: Attachment[]; sendingId: string | null }>();
  private unsubscribe: (() => void) | null = null;
  // lane voice (7u): hold to talk. The words land in the box of the chat the note was made in (Codex review F1: another
  // chat picked meanwhile keeps its own box), after what is there; a wide screen puts the cursor at the end.
  private voice = new VoiceComposer({
    update: () => this.requestUpdate(),
    transcribe: (wav) => this.bridge ? this.bridge.transcribe(wav) : Promise.reject(new Error("no cell")),
    box: () => this.chats.currentKey,
    draft: (key) => key === this.chats.currentKey ? this.ui.draft : this.compose.get(key)?.draft ?? "",
    setDraft: (key, text) => {
      if (key !== this.chats.currentKey) {
        const kept = this.compose.get(key);
        this.compose.set(key, { draft: text, attachments: kept?.attachments ?? [], sendingId: kept?.sendingId ?? null });
        return;
      }
      this.ui.draft = text;
      this.requestUpdate();
      if (!this.phone) void this.updateComplete.then(() => { const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]"); box?.focus(); box?.setSelectionRange(text.length, text.length); });
    },
    sendSpoken: (text) => { void this.send(text, true); },
    quiet: () => this.voiceAnswers.stop(),
  });
  // lane voice-mode: answers to a spoken request are spoken back (the composer's switch, on unless turned off here);
  // Undo for a few seconds on the request a voice note sent.
  private voiceAnswers = new VoiceAnswers(deviceSpeaker(), { on: speakAnswersOn(), save: saveSpeakAnswers, changed: () => this.requestUpdate() });
  private voiceUndo: { messageId: string; jobId: string; text: string; key: string; busy: boolean; error: string } | null = null;
  private voiceUndoTimer: ReturnType<typeof setTimeout> | null = null;
  private speakShown = false;
  // 7e (onboarding-a): the welcome (while new), the "Saved to Memory" line, the cards, the next-step
  // chips by run id, and the Memory tab. None of these ever calls POST /chat: a tap only fills the box.
  welcome: WelcomeState | null = null;
  private welcomeDraft: WelcomeDraft | null = null;
  // QA12: the chat the "Saved to Memory" line belongs to; it shows there once and goes when another chat shows.
  saved: string | null = null;
  // lane onboarding-mission: the mission the welcome wrote (Agent 1's job), shown with the "Saved to Memory" line.
  mission: MissionState | null = null;
  private missionGen = 0;
  aiLine = aiLineDue();
  cards: Suggestion[] = [];
  ideasOpen = false;
  suggestionsOn = false;
  chips = new Map<string, Suggestion[]>();
  private chipsAsked = new Set<string>();
  private chipsTimer: ReturnType<typeof setTimeout> | null = null;
  // Changes whenever the Suggestions setting does: an answer asked for before is dropped (review f5).
  private suggestionsGen = 0;
  memoryLoad: LoadState<readonly MemoryItem[]> = emptyLoad<readonly MemoryItem[]>([]);
  memoryPanel: MemoryPanel = newMemoryPanel();
  // 7g: what Tallis learned (the brain), in the Memory tab.
  brainLoad: LoadState<readonly BrainPageSummary[]> = emptyLoad<readonly BrainPageSummary[]>([]);
  brainPanel: BrainPanel = newBrainPanel();
  // 7i: bring what another AI knows about you, in the Memory tab.
  importPanel: ImportPanel = newImportPanel();
  // 7k: chats from other assistants, in the Memory tab; polled while one is being read.
  oldChatsPanel: OldChatsPanel = newOldChatsPanel();
  private oldChatsTimer: ReturnType<typeof setTimeout> | null = null;
  private oldChatsSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private oldChatsSearchGen = 0;   // bumped by each search and each delete: an older answer is dropped (review f8)
  // 7h: the Tables tab.
  tablesLoad: LoadState<readonly TableView[]> = emptyLoad<readonly TableView[]>([]);
  tablesPanel: TablesPanel = newTablesPanel();
  // people-track: the Keep track setting and the person open. people-entry: the People list on the rail.
  people: PeopleState = newPeopleState();
  private peopleLoads = 0;
  private peopleSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private tableSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private brainSearchTimer: ReturnType<typeof setTimeout> | null = null;
  // Only the newest list load is shown: an older answer that comes late never brings back a page just forgotten.
  private brainLoads = 0;
  private tableLoads = 0;
  // routines (7w): the Routines tab.
  routinesLoad: LoadState<readonly RoutineView[]> = emptyLoad<readonly RoutineView[]>([]);
  routinesPending: string | null = null;
  routinesError = "";
  // routine-triggers: the New routine form, and its one id (a second Save gives the same routine).
  routineForm: RoutineForm = newRoutineForm();
  routineRequestId = "";
  private routineLoads = 0;
  // files lane: the Files tab, the open file (over any view), and the composer's attachments.
  filesLoad: LoadState<FilesList | null> = emptyLoad<FilesList | null>(null);
  filesPanel: FilesPanel = newFilesPanel();
  attachments: Attachment[] = [];
  // Bumped by every list read and every reset: an answer that was overtaken is dropped (the stale-load rule).
  private filesGen = 0;
  private previewGen = 0;
  // proof lane (7t): each proof picture, fetched once through the session (an object URL; null while it loads or when
  // it failed), and the one open full size.
  private proofPics = new Map<string, string | null>();
  private proofOpen: string | null = null;
  private proofGen = 0;
  private attachSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  createRenderRoot() { return this; }
  connectedCallback() {
    super.connectedCallback();
    // first-login (Jev 0.92): while the browser shows a sign-in (the phone's Browser screen, or beside the chat), what the cell's last look at the page saw (the
    // strip's and the card's Done wait until the page shows no sign-in, or a minute). A read every 3 s, only then.
    this.helpPageTimer = setInterval(() => { void this.readHelpPage(); }, 3000);
    readAloudHooks.before = () => this.voiceAnswers.stop();   // lane voice-mode: a tapped Read aloud quiets the spoken answers
    window.addEventListener("keydown", this.onPointKey);
    // i18n-es: a language switch draws every screen again in the new words.
    this.offLang = onLangChange(() => this.requestUpdate());
    this.mock = this.hasAttribute("data-mock");
    this.stats = new Stats({ mock: this.mock, storage: (() => { try { return globalThis.localStorage ?? null; } catch { return null; } })(), fetchImpl: globalThis.fetch?.bind(globalThis),
      width: () => window.innerWidth, coarse: () => window.matchMedia?.("(pointer: coarse)").matches ?? true, language: lang() });
    if (this.mock) (window as unknown as { __tallisStats: unknown }).__tallisStats = this.stats.seen;
    this.addEventListener("click", this.onStatsTap, { capture: true });
    this.codeAsked = new URLSearchParams(window.location.search).has("code");
    takeAsk();   // retention-mails: a nudge mail's job waits for the box (fillAsk)
    this.peopleRoute = takePeopleRoute();   // people-entry: #people opens People once the chat is signed in
    this.chatsUi.takeRoute(window.location.hash);   // all-tasks: #task=<agent>/<chat> opens that task once the cell lists it
    // agent-drivable: a sign-in link's code logs a fresh browser in at once. trust-small (login CSRF, Codex): it never
    // replaces a session this browser holds: the code is dropped unused and one line says how to use the link.
    const linkCode = takeLinkCode();
    this.session = takeSession();
    markAddress();   // all-tasks: the opening address is read (its routes taken above)
    if (this.session) {
      if (linkCode) this.notice = t("shell.linkKept");
      this.startBridge(this.session);
    } else if (linkCode) { this.codeAsked = true; this.login = { ...this.login, code: linkCode }; void this.submitLogin(); }
    this.shopReturn();
    this.accountReturn();
    this.appsReturn();
    window.addEventListener("storage", this.onStorage);
    window.addEventListener("pagehide", this.dropSigning);   // signin-flow: a tab that goes lets its sign-in claim go
    this.wideQuery = window.matchMedia(WIDE_QUERY);
    this.wide = this.wideQuery.matches;
    this.wideQuery.addEventListener("change", this.onWide);
    this.phoneQuery = window.matchMedia(PHONE_QUERY);
    this.phone = this.phoneQuery.matches;
    this.phoneQuery.addEventListener("change", this.onPhone);
    this.ui.railCollapsed = readRailCollapsed();
    this.narrowQuery = window.matchMedia(NARROW_QUERY);
    this.narrowQuery.addEventListener("change", this.onNarrow);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("message", this.onFrame);
    window.addEventListener("popstate", this.onPopState);
    this.stopInstallWatch = onInstallChange(() => this.requestUpdate());
    window.addEventListener("keydown", this.onDrawerKey);   // drawer-tasks: Escape wherever focus is (after a rename it is on the page)
    window.addEventListener("hashchange", this.onHashAsk);
    this.addEventListener("touchstart", this.onTouchStart, { passive: true });
    this.addEventListener("touchmove", this.onTouchMove, { passive: false });
    this.addEventListener("touchend", this.onTouchEnd, { passive: true });
    this.addEventListener("touchcancel", this.onTouchCancel, { passive: true });
    for (const type of ["pointerdown", "pointermove", "keydown", "wheel"]) window.addEventListener(type, this.onActivity, { capture: true, passive: true });
    for (const type of ["resize", "scroll"]) window.visualViewport?.addEventListener(type, this.onViewportEvent);
    window.addEventListener("focus", this.onViewportEvent);
    // input-bridge (NB3): a phone keyboard that closes with no viewport event (Brave after a password pick): the visible
    // height is read again every so often on a phone, when it differs from the one the shell holds.
    this.viewportPoll = setInterval(() => {
      const view = window.visualViewport;
      if (this.phone && view && document.documentElement.style.getPropertyValue("--app-height") !== `${Math.round(view.height)}px`) this.onViewport();
    }, 700);
    for (const type of ["focusin", "focusout"]) document.addEventListener(type, this.onFocusMoved);
    this.onViewport();
    this.syncPane();
  }







  private fullHeight = { width: 0, height: 0 };
  private onViewport = () => {
    const view = window.visualViewport, root = document.documentElement.style;
    if (!view || Math.abs(view.scale - 1) > 0.01) { root.removeProperty("--app-height"); root.removeProperty("--app-top"); this.keyboardUp(false); return; }
    root.setProperty("--app-height", `${Math.round(view.height)}px`);
    root.setProperty("--app-top", `${Math.round(view.offsetTop)}px`);
    // The tallest is kept only while typing (review: a split screen made with nothing focused is the new full height).
    const typing = typingIn(document.activeElement);
    if (this.fullHeight.width !== window.innerWidth || !typing) this.fullHeight = { width: window.innerWidth, height: 0 };
    this.fullHeight.height = Math.max(this.fullHeight.height, view.height, window.innerHeight);
    const up = this.phone && typing && this.fullHeight.height - view.height > KEYBOARD_MIN;
    this.keyboardUp(up, up && view.height < SHORT_VIEW);
  };
  // QA7: a phone on its side with the keyboard open shows about 120 px: the header and the bands give way too ("short").
  // keyboard-cover (BUGS SH6, Brave): the keyboard is up for the live screen (its frame has the focus): the site gets the
  // most room, so the screen's own row gives way and the sign-in line keeps one line (data-keyboard-pane); the chat header
  // stays put (folded away, the strip's Done sat where New task came back: the novice's tap started a new task).
  // The fold stays while the live screen keeps the focus, keyboard or not (the fresh verifier: a site's next step closed the
  // keyboard, the header came back and the code box moved 160 px under the person's tap; the page never moves under the
  // finger, A2): only the Chat/Browser bar at the bottom comes back. Leaving the live screen unfolds it.
  private keyboardPane = false;
  private keyboardUp(up: boolean, short = false) {
    const root = document.documentElement;
    if (up) root.setAttribute("data-keyboard", short ? "short" : ""); else root.removeAttribute("data-keyboard");
    const inPane = this.phone && Boolean(document.activeElement?.closest("[data-browser-pane]"));
    // Signed in (the green line, then the chat): the fold ends at once, while the person still looks at the live screen.
    const pane = inPane && (up || this.keyboardPane) && this.signedInTimer === null;
    if (pane) root.setAttribute("data-keyboard-pane", ""); else root.removeAttribute("data-keyboard-pane");
    if (pane !== this.keyboardPane) { this.keyboardPane = pane; this.requestUpdate(); if (!pane) this.unfolding(); }
  }
  // The screen's row that has just come back takes no tap for a moment (data-unfolding): a tap meant for the strip's Done.
  private unfoldTimer: ReturnType<typeof setTimeout> | null = null;
  private unfolding() {
    const root = document.documentElement;
    root.setAttribute("data-unfolding", "");
    if (this.unfoldTimer) clearTimeout(this.unfoldTimer);
    this.unfoldTimer = setTimeout(() => { root.removeAttribute("data-unfolding"); this.unfoldTimer = null; }, UNFOLD_GUARD_MS);
  }
  // During focusout the focus has not landed yet: look once it has.
  private onFocusMoved = () => { setTimeout(this.onViewport, 0); };
  // input-bridge (BUGS NB1, NB3: Brave's password sheet on the founder's phone and on the emulator): a sheet of the phone's own
  // closing gave no last viewport event, so the shell kept the sheet's short height and the live screen was drawn as a
  // thumbnail in it. The height is read again once the screen has settled, and when the window gets the focus back.
  private viewportSettle: ReturnType<typeof setTimeout>[] = [];
  private viewportPoll: ReturnType<typeof setInterval> | null = null;
  private onViewportEvent = () => {
    this.onViewport();
    for (const timer of this.viewportSettle) clearTimeout(timer);
    if (this.viewportPoll) clearInterval(this.viewportPoll);
    this.viewportSettle = [setTimeout(this.onViewport, 600), setTimeout(this.onViewport, 1200)];
  };
  // Before the authenticated bootstrap arrives, offer only the common customer surfaces.
  // ND4: Delete everything restarts the cell on purpose; while it deletes (and once it says Deleted) a dropped connection
  // is that restart, not a fault, so no "Connection lost" line or red dot beside "Deleted.".
  private shownOffline() { return this.offline && this.yourData.step !== "deleting" && this.yourData.step !== "done"; }
  private capabilities() { return runtimeCapabilities(this.bridge ? this.bridge.runtime : "tallis", this.bridge?.uiCapabilities); }
  private tallisTools() { return this.capabilities().legacyTools; }
  // item 4b: only a known native runtime reads native state and rows alone; before the bootstrap (or on a cell whose
  // /chat/agents does not answer) state and history read as before.
  private syncRuntimeView() { this.chats.nativeOnly = this.bridge?.runtime === "openclaw" && !this.capabilities().legacyCards; }
  private runtimeRetry: ReturnType<typeof setTimeout> | null = null;
  private featuresStarted: { bridge: TallisBridge; runtime: "tallis" | "openclaw" } | null = null;
  private startRuntimeFeatures(bridge: TallisBridge) {
    if (bridge !== this.bridge || bridge.runtime === null || (this.featuresStarted?.bridge === bridge && this.featuresStarted.runtime === bridge.runtime)) return;
    this.featuresStarted = { bridge, runtime: bridge.runtime };
    if (this.tallisTools()) {
      void this.loadWeek(); void this.loadEllis(); void this.startOnboarding(bridge); void this.loadSkillCount();
    } else {
      this.welcome = null; this.cards = []; this.chips.clear(); this.suggestionsOn = false;
      for (const saved of this.compose.values()) saved.attachments = [];
      this.attachments = []; this.point = null; this.pane.pointing = false;
      void this.fillAsk(); this.openPeopleRoute();
    }
  }
  private startBridge(session: string) {
    this.menuSuccessRunId = null; this.menuWasVisible = false; this.menuObservedAt = Date.now();
    this.bridge = new TallisBridge({ session });
    this.customerSession = session;
    // lane undo: a delete's answer brings the Undo toast; everything else is the chat's.
    this.unsubscribe = this.bridge.on((event) => { if (event.type === "deleted") this.deletedNow(event.detail); else this.onBridge(event.type, event.detail); });
    this.chats.selected = readSelectedAgent();
    void this.loadAgents();
    void this.loadLook();
    void this.syncLanguage(this.bridge);
    void this.loadReviewAsk();
    this.bridge.connectEvents();
    this.watchSite();
    void this.beginRecording(this.bridge);
    this.chatOpened(true);
    void this.loadPlan();
    void this.loadSignInLinks();
    this.syncPane();
  }




  signInBase: string | null | undefined = undefined;
  customerSession: string | null = null;
  private async loadSignInLinks() {
    const signIn = await emailSignInUrl();
    if (signIn === undefined) return;
    this.signInBase = signIn;
    this.requestUpdate();
    if (!signIn) return;
    // invites lane: "Invite a friend", a plain link to the same site's invite page (no cell contract).
    this.inviteUrl = new URL("/invites", signIn).href;
    // upgrade-at-limit: a trial or Stripe plan is upgraded on the same site (its price, one confirm, the payment).
    this.upgradeUrl = new URL("/upgrade", signIn).href;
    this.requestUpdate();
  }
  // i18n-es: the language the customer picked (kept by the cell for the account) wins on every device; until a pick, this
  // device's language is told to the cell, so the cell's own words and Tallis's answers follow it. An older cell (404)
  // keeps this device's language only.
  private offLang: (() => void) | null = null;
  languageError = "";
  private async syncLanguage(bridge: TallisBridge) {
    try {
      const saved = await bridge.language();
      if (bridge !== this.bridge) return;
      if (saved.chosen && known(saved.lang)) { setLang(saved.lang); return; }
      if (saved.lang !== lang()) await bridge.setLanguage(lang(), false);
    } catch { /* this device's language only */ }
  }
  chooseLanguage(code: Lang) {
    const bridge = this.bridge;
    this.languageError = "";
    setLang(code);
    this.requestUpdate();
    if (!bridge) return;
    bridge.setLanguage(code, true).catch(() => { if (bridge === this.bridge) { this.languageError = t("lang.notSaved"); this.requestUpdate(); } });
  }

  // legal-fixes: Cancel plan in Settings opens the sign-in site's own confirm.
  // profiles-addon: the add-on's button opens the same site's add-on confirm (with this chat's session only: it has no
  // email-code page of its own).
  openPlanLink(kind: "cancel" | "addon") {
    if (nativeCompanion() || !this.signInBase || (kind === "addon" && !this.customerSession)) return;
    const url = withLang(this.customerSession
      ? new URL(`/manage#s=${encodeURIComponent(this.customerSession)}&do=${kind}`, this.signInBase).href
      : new URL("/cancel", this.signInBase).href);
    window.open(url, "_blank", "noopener");
  }
  planLinks(): PlanLinks | null {
    if (nativeCompanion() || !this.signInBase) return null;
    return { cancelHref: withLang(new URL("/cancel", this.signInBase).href), open: (kind) => this.openPlanLink(kind), addon: this.addonLine() };
  }
  // profiles-addon: included, on (Remove), on until a day (Add again) or off with its price (Add); a button only where
  // the sign-in site can take this chat's session, and only for Plan 20 paid there (the view carries the price then).
  private addonLine(): { line: string; button: string | null } | null {
    if (!this.capabilities().separateProfiles) return null;
    const profiles = this.plan?.profiles;
    if (!profiles) return null;
    if (profiles.state === "included") return { line: t("plan.addonIncluded"), button: null };
    if (!profiles.price) return null;
    const button = (key: "plan.addonAdd" | "plan.addonRemove" | "plan.addonAgain") => (this.customerSession ? t(key) : null);
    if (profiles.state === "on" && profiles.until) {
      return { line: t("plan.addonUntil", new Date(profiles.until).toLocaleDateString(locale() ?? [], { day: "numeric", month: "short" })), button: button("plan.addonAgain") };
    }
    if (profiles.state === "on") return { line: t("plan.addonOn"), button: button("plan.addonRemove") };
    return { line: t("plan.addonOff", t("chat.money", profiles.price.amount, profiles.price.currency)), button: button("plan.addonAdd") };
  }
  inviteUrl: string | null = null;
  // make-it-yours (decision 57): the cell's look, painted on the page as soon as it is in; the editor; the share sheet.
  look: Look | null = null;
  lookEdit: LookEdit = closedEdit();
  shareOpen: ShareSheet | null = null;
  private shareJobId: string | null = null;   // outcome-signals: the job whose result card is open (a count when shared)
  // share-result: Share's choice (the card, or the result with its steps as a link), and Settings' list of links.
  stepsOpen: StepsSheet | null = null;
  // share-invite: the card's invite link (asked when its sheet opens) and whether it goes with the picture.
  cardInvite: CardInvite | null = null;
  private shareCounts: ShareCounts | null = null;
  sharedLinks: SharedLinksPanel = { links: null, busy: null, error: "" };
  private async loadLook() {
    if (!this.bridge) return;
    try { this.setLook(await this.bridge.look()); } catch { /* an older cell: the plain T */ }
  }
  private setLook(next: Look) {
    // A change or a shuffle answers the same look; the line's place and the choices stay what the first read said.
    const before = this.look;
    // Review: an answer to a change sent before Close must not bring the line back; and a Close that did not reach the
    // cell is sent again.
    const closed = Boolean(before?.introClosed);
    if (closed && !next.introClosed) void this.bridge?.setLook({ introClosed: true }).catch(() => {});
    this.look = { ...next, introClosed: next.introClosed || closed, firstDoneRunId: next.firstDoneRunId ?? before?.firstDoneRunId ?? null,
      choices: next.choices.colors.length ? next.choices : before?.choices ?? next.choices };
    if (!this.lookEdit.busy && (!before || this.lookEdit.name === before.name || !this.lookEdit.open)) this.lookEdit = { ...this.lookEdit, name: next.name };
    applyLook(this.look);
    this.requestUpdate();
  }
  private async changeLook(run: () => Promise<Look>) {
    if (this.lookEdit.busy) return;
    this.lookEdit = { ...this.lookEdit, busy: true, error: "" };
    this.requestUpdate();
    try {
      const next = await run();
      this.lookEdit = { ...this.lookEdit, busy: false, name: next.name };
      this.setLook(next);
    } catch (error) {
      this.lookEdit = { ...this.lookEdit, busy: false, error: this.failure(error, t("shell.look.notSaved")) };
      this.requestUpdate();
    }
  }
  lookActions(): LookActions {
    return {
      onOpen: () => { this.lookEdit = { ...this.lookEdit, open: true, name: this.look?.name ?? "" }; this.requestUpdate(); },
      // Closing the line closes it for good (Settings keeps the editor).
      onClose: () => {
        this.lookEdit = { ...this.lookEdit, open: false };
        if (this.look && !this.look.introClosed) { this.look = { ...this.look, introClosed: true }; void this.bridge?.setLook({ introClosed: true }).catch(() => {}); }
        this.requestUpdate();
      },
      onName: (text) => { this.lookEdit = { ...this.lookEdit, name: text }; this.requestUpdate(); },
      onSaveName: () => { const name = this.lookEdit.name; void this.changeLook(() => this.bridge!.setLook({ name })); },
      onColor: (id) => { void this.changeLook(() => this.bridge!.setLook({ color: id })); },
      onMark: (id) => { void this.changeLook(() => this.bridge!.setLook({ mark: id })); },
      onShuffle: () => { void this.changeLook(() => this.bridge!.shuffleLook()); },
      onOpenMemory: () => this.selectDestination("memory"),
    };
  }
  // Share: the card from the counts and the look alone, drawn once, then the phone's own share sheet or Save image.
  private openShare(counts: ShareCounts, jobId?: string) {
    if (!this.look) return;
    const card = shareCard(this.look, counts);
    if (!card) return;
    this.closeShare();
    this.shareJobId = jobId ?? null;
    const sheet: ShareSheet = { card, url: null, file: null, error: "", shared: false };
    this.shareOpen = sheet;
    this.requestUpdate();
    const bridge = this.bridge;
    if (bridge) {
      void bridge.shareInvites().then(({ url }) => { if (this.shareOpen?.card === card && url) { this.cardInvite = { url, on: true }; this.requestUpdate(); } }, () => {});
    }
    try {
      const canvas = document.createElement("canvas");
      drawShareCard(card, canvas);
      canvas.toBlob((blob) => {
        if (this.shareOpen !== sheet) return;
        if (!blob) { this.shareOpen = { ...sheet, error: t("shell.share.noPicture") }; this.requestUpdate(); return; }
        this.shareOpen = { ...sheet, url: URL.createObjectURL(blob), file: new globalThis.File([blob], "done-by-my-tallis.png", { type: "image/png" }) };
        this.requestUpdate();
      }, "image/png");
    } catch { this.shareOpen = { ...sheet, error: t("shell.share.noPicture") }; this.requestUpdate(); }
  }
  // share-result: a job's Share asks first: the result only, or the result with its steps (a link the customer can stop).
  private openShareChoice(counts: ShareCounts, jobId?: string) {
    if (!jobId || !this.bridge) { this.openShare(counts); return; }
    this.shareCounts = counts;
    const linkOf = () => this.sharedLinks.links?.find((l) => l.jobId === jobId) ?? null;
    this.stepsOpen = { step: "choose", jobId, link: linkOf(), busy: false, error: "" };
    this.requestUpdate();
    void this.loadShares().then(() => {
      const s = this.stepsOpen;
      if (s?.step === "choose" && s.jobId === jobId) { this.stepsOpen = { ...s, link: linkOf() }; this.requestUpdate(); }
    });
  }
  async loadShares() {
    const bridge = this.bridge;
    if (!bridge) return;
    try { const links = await bridge.shares(); this.sharedLinks = { ...this.sharedLinks, links, error: "" }; }   // T5: spread after the await
    catch (error) { this.sharedLinks = { ...this.sharedLinks, error: this.failure(error, t("share.linksNotLoaded")) || t("share.linksNotLoaded") }; }
    this.requestUpdate();
  }
  private async previewShare() {
    const s = this.stepsOpen;
    if (!s || !this.bridge) return;
    const jobId = s.jobId;
    this.stepsOpen = { step: "preview", jobId, preview: null, proof: false, proofUrl: null, request: true, invite: true, invitesLeft: null, busy: false, error: "" };
    this.requestUpdate();
    // share-invite: "Your invite is on this page" shows only while the customer has one left.
    void this.bridge.shareInvites().then(({ left }) => left, () => 0).then((left) => {
      if (this.stepsOpen?.step === "preview" && this.stepsOpen.jobId === jobId) { this.stepsOpen = { ...this.stepsOpen, invitesLeft: left }; this.requestUpdate(); }
    });
    try {
      const preview = await this.bridge.sharePreview(jobId);
      if (this.stepsOpen?.step === "preview" && this.stepsOpen.jobId === jobId) this.stepsOpen = { ...this.stepsOpen, preview };
    } catch (error) {
      if (this.stepsOpen?.step === "preview" && this.stepsOpen.jobId === jobId) this.stepsOpen = { ...this.stepsOpen, error: this.failure(error, t("share.pageNotMade")) || t("share.pageNotMade") };
    }
    this.requestUpdate();
  }
  private async createShare() {
    const s = this.stepsOpen;
    if (s?.step !== "preview" || !s.preview || s.busy || !this.bridge) return;
    this.stepsOpen = { ...s, busy: true, error: "" };
    this.requestUpdate();
    try {
      const link = await this.bridge.createShare(s.jobId, s.preview.previewSha, s.proof && s.preview.proofId !== null, s.request, inviteOn(s));
      this.sharedLinks = { ...this.sharedLinks, links: [link, ...(this.sharedLinks.links ?? []).filter((l) => l.shareId !== link.shareId)] };
      if (this.stepsOpen?.jobId === s.jobId) this.stepsOpen = { step: "link", jobId: s.jobId, link, copied: false, busy: false, error: "" };
    } catch (error) {
      // 409: the page changed since the customer looked: show the new one.
      if (error instanceof ApiError && error.status === 409) { void this.previewShare(); return; }
      if (this.stepsOpen?.step === "preview") this.stepsOpen = { ...this.stepsOpen, busy: false, error: this.failure(error, t("share.linkNotMade")) || t("share.linkNotMade") };
    }
    this.requestUpdate();
  }
  private async revokeShare(shareId: string) {
    const bridge = this.bridge;
    if (!bridge) return;
    const s = this.stepsOpen;
    if (s && s.step !== "preview") this.stepsOpen = { ...s, busy: true, error: "" };
    this.sharedLinks = { ...this.sharedLinks, busy: shareId, error: "" };
    this.requestUpdate();
    try {
      await bridge.revokeShare(shareId);
      this.sharedLinks = { links: (this.sharedLinks.links ?? []).filter((l) => l.shareId !== shareId), busy: null, error: "" };
      const now = this.stepsOpen;
      if (now && now.step !== "preview") this.stepsOpen = { step: "choose", jobId: now.jobId, link: this.sharedLinks.links?.find((l) => l.jobId === now.jobId) ?? null, busy: false, error: "" };
    } catch (error) {
      const text = this.failure(error, t("share.notStopped")) || t("share.notStopped");
      this.sharedLinks = { ...this.sharedLinks, busy: null, error: this.stepsOpen ? "" : text };
      const now = this.stepsOpen;
      if (now && now.step !== "preview") this.stepsOpen = { ...now, busy: false, error: text };
    }
    this.requestUpdate();
  }
  private async copyShareLink() {
    const s = this.stepsOpen;
    if (s?.step !== "link") return;
    try { await navigator.clipboard.writeText(s.link.url); this.stepsOpen = { ...s, copied: true }; }
    catch { this.stepsOpen = { ...s, error: t("share.copyFailed") }; }
    this.requestUpdate();
  }
  private canShareLink() { try { return typeof navigator.share === "function"; } catch { return false; } }
  stepsActions(): StepsActions {
    return {
      resultOnly: () => { const counts = this.shareCounts; const jobId = this.stepsOpen?.jobId; this.stepsOpen = null; if (counts) this.openShare(counts, jobId); else this.requestUpdate(); },
      withSteps: () => { void this.previewShare(); },
      toggleRequest: (on) => { const s = this.stepsOpen; if (s?.step === "preview") { this.stepsOpen = { ...s, request: on }; this.requestUpdate(); } },
      toggleInvite: (on) => { const s = this.stepsOpen; if (s?.step === "preview") { this.stepsOpen = { ...s, invite: on }; this.requestUpdate(); } },
      toggleProof: (on) => { const s = this.stepsOpen; if (s?.step === "preview") { this.stepsOpen = { ...s, proof: on }; this.requestUpdate(); } },
      create: () => { void this.createShare(); },
      copy: () => { void this.copyShareLink(); },
      shareLink: () => {
        const s = this.stepsOpen;
        if (s?.step === "link") void navigator.share({ url: s.link.url }).catch(() => {});
      },
      revoke: (shareId) => { void this.revokeShare(shareId); },
      back: () => { const s = this.stepsOpen; if (s) { this.stepsOpen = { step: "choose", jobId: s.jobId, link: this.sharedLinks.links?.find((l) => l.jobId === s.jobId) ?? null, busy: false, error: "" }; this.requestUpdate(); } },
      close: () => { this.stepsOpen = null; this.requestUpdate(); },
    };
  }
  private renderSteps() {
    const s = this.stepsOpen;
    if (!s) return nothing;
    const shown = s.step === "preview" && s.proof && s.preview?.proofId ? { ...s, proofUrl: this.proofSrc(s.preview.proofId) } : s;
    return stepsSheet(shown, this.stepsActions(), this.canShareLink());
  }
  private canShareFile() {
    const file = this.shareOpen?.file;
    try { return Boolean(file && typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })); } catch { return false; }
  }
  private async shareNow() {
    const sheet = this.shareOpen;
    if (!sheet?.file) return;
    const jobId = this.shareJobId;   // outcome-signals: the job of this sheet, before another can open (Codex review 6)
    try {
      const invite = this.cardInvite?.on ? this.cardInvite.url : null;
      await navigator.share({ files: [sheet.file], text: shareText(sheet.card, invite) });
      if (invite) this.bridge?.noteCardInvite(invite);
      if (jobId) this.noteKept("shared", { jobId });
      if (this.shareOpen === sheet) this.closeShare();
    } catch (error) {
      // The customer closed the phone's sheet: nothing to say.
      if ((error as { name?: string })?.name !== "AbortError" && this.shareOpen === sheet) { this.shareOpen = { ...sheet, error: t("shell.share.failed") }; this.requestUpdate(); }
    }
  }
  private closeShare() {
    if (this.shareOpen?.url) URL.revokeObjectURL(this.shareOpen.url);
    this.shareOpen = null;
    this.cardInvite = null;
    this.requestUpdate();
  }
  // invite-rewards: the card the day's invite line sits under (this device; Not now hides it 14 days).
  inviteAsk: string | null = inviteAskCard(Date.now());
  private askInvite(cardId: string) {
    if (this.inviteUrl && claimInviteAsk(cardId, Date.now())) { this.inviteAsk = cardId; this.requestUpdate(); }
  }
  // share-at-wow: "Share this?" under a job that just ended done after its first card was approved (this device: once a
  // day, never after 3 untapped). The tap opens the same choice as Share, from the run's rows in whichever chat holds it.
  shareAsk: string | null = shareAskRun(Date.now());
  private shareAskOf(runId: string) {
    for (const state of this.chats.all()) { const found = shareAskFor(state.rows, runId); if (found) return found; }
    return null;
  }
  private askShare(runId: string) {
    if (!this.look || !this.shareAskOf(runId)) return;
    if (claimShareAsk(runId, Date.now())) { this.shareAsk = runId; this.requestUpdate(); }
  }
  private openShareAsk(runId: string) {
    const found = this.shareAskOf(runId);
    tapShareAsk(runId);
    this.shareAsk = null;
    if (found) this.openShareChoice(found.counts, found.jobId); else this.requestUpdate();
  }
  // review-ask: the one review line (the cell decides the run: the 3rd finished job, once, not in the first session).
  reviewAsk: ReviewAsk | null = null;
  private async loadReviewAsk() {
    try { this.reviewAsk = await this.bridge?.reviewAsk() ?? null; this.requestUpdate(); } catch { /* an older cell: no line */ }
  }
  private async claimReviewAsk(runId: string) {
    if (this.reviewAsk) return;
    try { const ask = await this.bridge?.claimReviewAsk(runId) ?? null; if (ask) { this.reviewAsk = ask; this.requestUpdate(); } } catch { /* no line */ }
  }
  private answerReviewAsk(answer: "review" | "not_now") {
    const ask = this.reviewAsk;
    if (!ask) return;
    this.reviewAsk = null;
    this.requestUpdate();
    // Not saved (offline, the cell restarting): the line comes back, so a later tap can save it. A 404 means the cell has
    // no line there any more: nothing to put back.
    void this.bridge?.answerReviewAsk(ask.runId, answer).catch((error) => {
      if (!(error instanceof ApiError && error.status === 404) && !this.reviewAsk) { this.reviewAsk = ask; this.requestUpdate(); }
    });
  }
  // weekly-summary: the "Your week" card (the cell decides: once, the first open after a week with a job done). Seen only
  // once the card itself is on screen in a visible tab (not behind another panel or in a background tab); Close hides it.
  week: WeekView | null = null;
  private weekWatch: IntersectionObserver | null = null;
  private async loadWeek() {
    let week: WeekView | null = null;
    try { week = await this.bridge?.week() ?? null; } catch { return; /* an older cell: no card */ }
    if (!week) return;
    this.week = week;
    this.requestUpdate();
    this.watchWeek();
  }
  private watchWeek() {
    if (this.weekWatch || !this.week || typeof IntersectionObserver === "undefined") return;
    const id = this.week.id;
    let marked = false;
    const mark = () => {
      if (marked) return;
      if (document.visibilityState !== "visible") { void shown().then(mark); return; }
      marked = true;
      this.weekWatch?.disconnect(); this.weekWatch = null;
      void this.bridge?.weekSeen(id).catch(() => { /* counted next time */ });
    };
    this.weekWatch = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) mark(); });
    // The card may come with a later render (another panel open now, or the chat drawn again): watch whichever card node
    // is on the page, until it is seen or closed.
    let watched: Element | null = null;
    const look = () => {
      if (!this.weekWatch) return;
      if (this.week?.id !== id) { this.weekWatch.disconnect(); this.weekWatch = null; return; }
      const node = this.querySelector(`[data-week-card="${id}"]`);
      if (node && node !== watched) { if (watched) this.weekWatch.unobserve(watched); this.weekWatch.observe(node); watched = node; }
      setTimeout(look, 500);
    };
    void this.updateComplete.then(look);
  }
  // cohorts: the one disappointment question (the cell decides when: two active weeks, never while a job runs).
  ellis: EllisCard | null = null;


  private ellisHeld = false;

  liveCode = "";
  // input-bridge (decision 71): a user name or password box is in use on the phone's live screen (its keyboard's key
  // has the phone's saved passwords): the strip says so in one line.
  liveKey = false;
  // magic-link (SH5): the live screen's page waits for a sign-in mail, and Paste link's box, open on the way, one line.
  liveMail = false;
  // magic-link round 2: the page waits for a device or sign-in to be approved elsewhere (SH8), or asks where to email a
  // sign-in link (SH7): its own one line, no Paste link.
  liveStep: "approve" | "mail_ask" | null = null;
  mailLink = { open: false, busy: false, note: "" };
  // Until when the mail line rests after a link opened (ms since the epoch; 0: not resting).
  mailRest = 0;
  private async loadEllis() {
    if (this.ellis) return;
    try { if (await this.bridge?.ellisAsk()) { this.ellis = { phase: "ask", picked: null, why: "", busy: false }; this.requestUpdate(); } } catch { /* an older cell: none */ }
  }
  private ellisActions(): EllisActions {
    const set = (change: Partial<EllisCard>) => { if (this.ellis) { this.ellis = { ...this.ellis, ...change }; this.requestUpdate(); } };
    return {
      onPick: (answer: EllisAnswer) => set({ picked: answer }),
      onWhy: (text) => { if (this.ellis) this.ellis.why = text; },
      onSend: () => {
        const card = this.ellis;
        if (!card?.picked || card.busy) return;
        set({ busy: true });
        // Saved, or already answered on another device (409): thanks, then gone. Not saved: the card stays for a retry.
        void this.bridge?.answerEllis(card.picked, card.why).then(() => true, (error) => error instanceof ApiError && error.status === 409).then((done) => {
          if (!done) { set({ busy: false }); return; }
          set({ phase: "thanks", busy: false });
          setTimeout(() => { if (this.ellis?.phase === "thanks") { this.ellis = null; this.requestUpdate(); } }, 2500);
        });
      },
      onClose: () => { this.ellis = null; this.requestUpdate(); void this.bridge?.dismissEllis().catch(() => undefined); },
    };
  }
  upgradeUrl: string | null = null;
  // upgrade-at-limit: after a tap on the sign-in site's link, the plan is read every few seconds (5 minutes at most) so
  // the card clears as soon as the worker sets the new plan, without a reload.
  siteUpgradeOpened = false;
  private siteUpgradeTimer: ReturnType<typeof setInterval> | null = null;
  private sitePlan() {
    const p = this.plan;
    if (nativeCompanion() || !p || (p.plan.paidBy !== "trial" && p.plan.paidBy !== "stripe")) return null;
    const href = (id: string) => {
      if (!this.upgradeUrl) return null;
      const url = new URL(this.upgradeUrl);
      url.searchParams.set("plan", id);
      url.searchParams.set("from", "chat");
      return withLang(url.href);
    };
    const up = p.upgrade && href(p.upgrade.id);
    const start = p.plan.paidBy === "trial" ? href(p.plan.id) : null;
    return { paidBy: p.plan.paidBy as "trial" | "stripe", opened: this.siteUpgradeOpened,
      upgrade: up && p.upgrade ? { name: p.upgrade.name, times: p.upgrade.times, price: p.upgrade.price, href: up } : null,
      start: start ? { name: p.plan.name, price: p.plan.price, href: start } : null };
  }
  private siteUpgradeOpen() {
    this.siteUpgradeOpened = true; this.requestUpdate();
    if (this.siteUpgradeTimer) clearInterval(this.siteUpgradeTimer);
    const from = this.plan?.plan.id;
    const until = Date.now() + 5 * 60_000;
    this.siteUpgradeTimer = setInterval(() => {
      if (Date.now() > until || !this.bridge || this.plan?.plan.id !== from || !this.plan?.blocked) {
        if (this.siteUpgradeTimer) clearInterval(this.siteUpgradeTimer);
        this.siteUpgradeTimer = null; this.siteUpgradeOpened = false; this.requestUpdate();
        return;
      }
      void this.loadPlan();
    }, 4000);
  }
  // plans-and-upgrade (decision 26): the plan's meter, read at the start and after each run; a cell with no plan (or
  // an older one) shows none. A wait on a card turns its button on at its time (one timer, the soonest).
  plan: PlanView | null = null;
  upgradeAsk = false;
  upgradeBusy = false;
  private planTimer: ReturnType<typeof setTimeout> | null = null;
  private async loadPlan() {
    const bridge = this.bridge;
    if (!bridge) return;
    const view = await bridge.plan().catch(() => null);
    if (bridge !== this.bridge) return;
    if (view && this.firstPlanId === null) this.firstPlanId = view.plan.id;
    this.plan = view; this.requestUpdate(); this.wakeAtReset();
  }
  // QM1: the plan this page first saw, so a limit card can say "Now on Plan 200." once it moved.
  private firstPlanId: string | null = null;
  private wakeAtReset() {
    if (this.planTimer) clearTimeout(this.planTimer);
    if (this.plan?.usageStatus) {
      this.planTimer = setTimeout(() => { void this.loadPlan(); }, 60_000);
      return;
    }
    // The meter's own resets too, so an idle chat never shows a used-up window after it reset (review F7).
    const times = [this.plan?.blocked?.resetsAt, this.plan?.window.resetsAt, this.plan?.week.resetsAt, ...this.chat.rows.map((row) => (row.kind === "run_ended" ? row.end?.resetsAt : null))]
      .map((at) => (at ? Date.parse(at) - Date.now() : NaN)).filter((ms) => ms > 0);
    if (!times.length) return;
    this.planTimer = setTimeout(() => { void this.loadPlan(); }, Math.min(Math.min(...times) + 500, 2 ** 31 - 1));
  }
  private async upgrade() {
    if (nativeCompanion()) return;
    const notify = this.noticeWriter();
    const bridge = this.bridge; const offer = this.plan?.upgrade;
    if (!bridge || !offer || this.plan?.plan.paidBy !== "beta_credit") return;   // a paid plan pays on the sign-in site
    if (!this.upgradeAsk) { this.upgradeAsk = true; this.requestUpdate(); return; }
    this.upgradeBusy = true; this.requestUpdate();
    try {
      const view = await bridge.upgradePlan(offer.id);
      if (bridge === this.bridge && view) this.plan = view;
    } catch {
      notify(t("shell.upgrade.failed"));
    } finally {
      this.upgradeAsk = false; this.upgradeBusy = false; this.requestUpdate();
    }
  }
  private planLine() {
    if (nativeCompanion()) return nothing;
    const p = this.plan;
    if (!p) return nothing;
    const when = (at: string | null) => (at ? new Date(at).toLocaleString(locale() ?? [], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "");
    if (p.usageStatus === "reported" && p.month)
      return html`<div class="plan-line" data-plan=${p.plan.id}><strong>${p.plan.name} (${p.plan.times}x)</strong><span data-plan-words>${usageWords(p)?.words}</span></div>`;
    if (p.usageStatus === "unavailable" || p.week.percent === null || p.window.percent === null || p.typicalJobsLeft === null)
      return html`<div class="plan-line" data-plan=${p.plan.id}><strong>${p.plan.name} (${p.plan.times}x)</strong><span data-plan-words>${t("usage.unavailable")}</span></div>`;
    const windowLine = t("shell.plan.window", p.window.percent, p.window.resetsAt ? when(p.window.resetsAt) : "");
    const weekLine = t("shell.plan.week", p.week.percent, when(p.week.resetsAt));
    const percents = `${windowLine}. ${weekLine}.`;
    // fair-usage: one line of words, the share left, and when it resets.
    const usage = usageWords(p);
    if (usage) return html`<div class="plan-line" data-plan=${p.plan.id} title=${percents}><strong>${p.plan.name} (${p.plan.times}x)</strong><span data-plan-words>${usage.words}</span>${usage.reset ? html`<span data-plan-reset>${usage.reset}</span>` : nothing}</div>`;
    // usage-clarity (version 1, Quiet): words first, the percents in the tooltip. An older cell keeps the percents.
    if (p.jobsLeft !== null && p.bindingResetsAt !== null && !p.blocked) {   // a partial view keeps the percents (A12)
      const words = p.plenty ? t("shell.plan.plenty") : t("shell.plan.jobsLeft", p.jobsLeft);
      const reset = p.plenty ? t("shell.plan.weekResets", when(p.week.resetsAt)) : t("shell.plan.until", when(p.bindingResetsAt));
      return html`<div class="plan-line" data-plan=${p.plan.id} title=${percents}><strong>${p.plan.name} (${p.plan.times}x)</strong><span data-plan-words>${words}</span><span data-plan-reset>${reset}</span></div>`;
    }
    return html`<div class="plan-line" data-plan=${p.plan.id} title=${t("shell.plan.typicalLeft", p.typicalJobsLeft)}><strong>${p.plan.name} (${p.plan.times}x)</strong><span data-plan-window>${windowLine}</span><span data-plan-week>${weekLine}</span></div>`;
  }
  // fair-usage: the same line at the top of Settings, with the plan's name.
  private settingsUsage(): SettingsUsage | null {
    const p = this.plan;
    const usage = p ? usageWords(p) : null;
    const free = p ? freeUntilLine(p) : null;   // polish-small item 2: "Free until 21 Oct" for a trial or free pass
    return p ? { plan: `${p.plan.name} (${p.plan.times}x)`, words: usage?.words ?? "", reset: usage?.reset ?? "", free } : null;   // ui-simplify: the name always
  }
  // usage-clarity: one plain grey line above the box while 3 or fewer jobs like the recent ones are left (not when the
  // plan is used up: the Limit reached card says that).
  private lowLine(): string | null {
    const p = this.plan;
    if (!p || p.blocked || p.jobsLeft === null || p.plenty || p.jobsLeft > 3 || !p.bindingResetsAt) return null;
    const until = new Date(p.bindingResetsAt).toLocaleString(locale() ?? [], { weekday: "short", hour: "2-digit", minute: "2-digit" });
    return p.jobsLeft === 0 ? t("shell.low.lessThanOne", until) : t("shell.low.about", p.jobsLeft, until);
  }


  private renderMobileBar() {
    const chat = this.phone && this.ui.destination === "chats" && this.bridge !== null;
    // task-first: the task's name (a cell from before chats: the agent's); desktop-workspace: the agent, when not the default, in its menu.
    const task = chat ? this.chatsUi.title() : null;
    const name = chat ? task ?? "Tallis" : null;
    const renaming = name !== null && (task !== null ? this.chatsUi.header !== null : this.agents.renaming === this.chats.selected && this.agents.renameIn === "header");
    const title = name === null ? html`${markIcon(this.look, "tiny")}<strong data-look-name>${this.look?.name ?? "Tallis"}</strong>`
      : renaming ? (task !== null ? renameField(this.chatsUi.header!, name, this.chatsUi.headerActions()) : renameField({ text: this.agents.renameText, busy: this.agents.busy === this.chats.selected, error: this.agents.error }, name, this.headerRenameActions()))
      // ui-small-4 (US3): never the same name as the + New task beside it. ND3/ND6 (native Your-data journey, 2026-11-05):
      // a new task shows the product's name with the menu's chevron, not a bare "•••", and the menu holds Settings, so the
      // first screen leads to Settings. Jev: "Tallis" + chevron over Settings in the "•••" menu or a gear, 0.61; Rename stays
      // (its box shows "New task") - Jev unsure (0.62) that people read "Tallis" as renameable, my call.
      : html`<button type="button" class="header-agent" data-header-agent aria-label=${t("shell.bar.options", task === t("tasks.new") ? this.look?.name ?? "Tallis" : name)} aria-haspopup="menu" aria-expanded=${this.headerMenu ? "true" : "false"}
          ?disabled=${task === null} @click=${() => { this.headerMenu = !this.headerMenu; this.requestUpdate(); }}><span class="header-title"><span class="header-agent-name ${task === t("tasks.new") ? "sr-only" : ""}" data-chat-title data-chat-agent-id=${this.chats.selected}>${name}</span>${task === t("tasks.new") ? html`<span class="header-agent-name" aria-hidden="true" data-header-product>${this.look?.name ?? "Tallis"}</span>` : nothing}</span>${icon("chevron-down", 16)}</button>
        ${this.headerMenuView(name, task, true)}`;
    return html`<div class="mobile-bar" ?inert=${this.drawerModal()}><button class="button quiet small" data-open-menu aria-expanded=${this.ui.drawerOpen ? "true" : "false"} aria-label=${t("shell.bar.openNav")} @click=${() => { this.ui.drawerOpen = true; this.requestUpdate(); }}>${icon("menu")}<span>${t("shell.bar.tasks")}</span></button>${title}<span class="mobile-spacer"></span>${this.shownOffline() || this.chat.stop ? html`<span class="status-dot ${this.shownOffline() ? "offline" : "paused"}" data-bar-status role="img" aria-label=${t(this.shownOffline() ? "shell.rail.reconnecting" : "shell.rail.stopped")} title=${t(this.shownOffline() ? "shell.rail.reconnecting" : "shell.rail.stopped")}></span>` : nothing}${chat ? this.chatsUi.button() : nothing}</div>`;
  }
  // task-first: the agent's name in small words under a task, only when it is not the default agent.
  private agentLine() { return null; }


  private headerMenuView(name: string, task: string | null, settings = false) {
    if (!this.headerMenu || task === null) return nothing;
    const agentLine = task !== null ? this.agentLine() : null;
    const close = () => { this.headerMenu = false; this.requestUpdate(); };
    return html`<div class="agent-menu header-menu" role="menu" aria-label=${t("shell.bar.options", name)} data-header-menu>
      ${agentLine ? html`<p class="agent-menu-note" data-chat-agent>${agentLine}</p>` : nothing}
      <button type="button" role="menuitem" class="button quiet" data-header-rename @click=${() => { this.headerMenu = false; if (task !== null) void this.chatsUi.startHeaderRename(); else void this.startRename(this.chats.selected, "header"); }}>${t("shell.bar.rename")}</button>
      ${settings ? html`<button type="button" role="menuitem" class="button quiet" data-header-settings @click=${() => { this.headerMenu = false; this.selectDestination("settings"); }}>${t("settings.title")}</button>` : nothing}
      ${settings && canInstall() ? html`<button type="button" role="menuitem" class="button quiet" data-install-app data-header-install @click=${() => { this.headerMenu = false; this.requestUpdate(); void install(); }}>${t("settings.install")}</button>` : nothing}
      </div>
      <button type="button" class="agent-menu-scrim" aria-label=${t("shell.bar.closeMenu")} tabindex="-1" @click=${close}></button>`;
  }
  private titleMenu() {
    const task = this.chatsUi.title();
    const name = task ?? "Tallis";
    return { titleMenu: this.headerMenu, onTitleMenu: (open: boolean) => { this.headerMenu = open; this.requestUpdate(); }, titleMenuView: this.headerMenuView(name, task) };
  }
  // The chat's title: the task (rename renames the task); a cell from before chats keeps the agent's name and rename.
  private titleActions() {
    const task = this.chatsUi.title();
    if (task !== null) {
      return { title: task, agentId: this.chats.selected, agentLine: this.agentLine(), canRename: true, rename: this.chatsUi.header, ...this.titleMenu(),
        onStartRename: () => { void this.chatsUi.startHeaderRename(); }, ...this.chatsUi.headerActions() };
    }
    return { title: "Tallis", agentId: this.chats.selected, agentLine: null, ...this.titleMenu(),
      canRename: false,
      rename: this.agents.renaming === this.chats.selected && this.agents.renameIn === "header" ? { text: this.agents.renameText, busy: this.agents.busy === this.chats.selected, error: this.agents.error } : null,
      onStartRename: () => { void this.startRename(this.chats.selected, "header"); }, ...this.headerRenameActions() };
  }
  private headerRenameActions() {
    return {
      onRenameText: (text: string) => { this.agents.renameText = text; if (this.agents.error) this.agents.error = ""; this.requestUpdate(); },
      // A save disables the box, and a disabled box blurs: that blur is not a cancel.
      onSaveRename: () => { void this.saveRename(); }, onCancelRename: () => { if (!this.agents.busy) this.cancelRename(); },
    };
  }
  // Recording never blocks or breaks the chat: any failure leaves it off.
  // mobile-polish (2026-10-13, integrator OK): the consent line shows on a device's first visit, small, and is on screen
  // before recording starts; later visits keep it in Settings ("Recording is on"). A device that cannot remember (storage
  // blocked) sees the line every time.
  private async beginRecording(bridge: TallisBridge) {
    try {
      const status = await bridge.recordingStatus();
      if (!status.on || bridge !== this.bridge || bridge.isDisposed) return;
      const gone = () => bridge !== this.bridge || bridge.isDisposed;
      if (!recordNoticeSeen()) {
        this.recordNotice = true; this.requestUpdate();
        await this.updateComplete;
        // Review F1: a background tab draws nothing a person sees; wait until the tab shows and the line is painted.
        await shown();
        const note = this.querySelector<HTMLElement>("[data-recording-note]");
        if (gone() || !note?.checkVisibility()) return;
        markRecordNoticeSeen();
      }
      // Review F5: a log out while the recorder's code loads never starts it.
      const load = async () => { const record = (await import("@rrweb/record")).record as unknown as RecordFn; if (gone()) throw new Error("gone"); return record; };
      const stop = await startRecording({ recordingStatus: async () => status, sendRecording: (batch, keepalive) => bridge.sendRecording(batch, keepalive) }, { load });
      if (bridge !== this.bridge || bridge.isDisposed) { stop?.(); return; }
      this.stopRecording = stop; this.recording = stop !== null; this.requestUpdate();
    } catch { /* off */ }
  }
  private endRecording() { this.stopRecording?.(); this.stopRecording = null; this.recording = false; this.recordNotice = false; }
  private stopBridge() {
    if (this.runtimeRetry) clearTimeout(this.runtimeRetry); this.runtimeRetry = null;
    this.savedRecovery.reset();
    this.endRecording();
    this.unsubscribe?.(); this.unsubscribe = null; this.bridge?.dispose(); this.bridge = null; this.session = null;
    this.deliveryGeneration += 1; this.deliveryMail = null; this.notifications = newNotificationsPanel();
    this.resetAgents(); this.mailPanel = null; this.emailSettings = null; this.instructions = null; this.resetConnections();
    this.resetPane();
    this.resetOnboarding();
    this.resetFiles();
  }
  private resetOnboarding() {
    WelcomeDraft.forgetTab(); this.welcomeDraft = null;
    this.welcome = null; this.saved = null; this.mission = null; this.missionGen += 1; this.cards = []; this.ideasOpen = false; this.suggestionsOn = false; this.suggestionsGen += 1;
    this.chips = new Map(); this.chipsAsked = new Set(); if (this.chipsTimer) clearTimeout(this.chipsTimer); this.chipsTimer = null;
    this.memoryLoad = emptyLoad<readonly MemoryItem[]>([]); this.memoryPanel = newMemoryPanel();
    this.brainLoad = emptyLoad<readonly BrainPageSummary[]>([]); this.brainPanel = newBrainPanel();
    this.importPanel = newImportPanel();
    this.oldChatsPanel = newOldChatsPanel(); if (this.oldChatsTimer) clearTimeout(this.oldChatsTimer); this.oldChatsTimer = null;
    this.tablesLoad = emptyLoad<readonly TableView[]>([]); this.tablesPanel = newTablesPanel(); this.people = newPeopleState();
    this.routinesLoad = emptyLoad<readonly RoutineView[]>([]); this.routinesPending = null; this.routinesError = ""; this.routineForm = newRoutineForm();
  }
  // Another tab of this device logged out or in (review f5): this tab follows at once.
  private onStorage = (event: StorageEvent) => {
    // signin-flow: the other tab's sign-in ended (or its claim went): this one says its browser is open there.
    if ((event.key === SIGNING_KEY || event.key === null) && this.pane.elsewhere) { this.syncPane(); this.requestUpdate(); }
    // invite-rewards: Not now, or the day's ask, in another tab of this device.
    if (event.key === INVITE_ASK_KEY || event.key === null) { this.inviteAsk = inviteAskCard(Date.now()); this.requestUpdate(); }
    if (event.key === SHARE_ASK_KEY || event.key === null) { this.shareAsk = shareAskRun(Date.now()); this.requestUpdate(); }
    if (event.key !== SESSION_KEY && event.key !== null) return;
    const next = takeSession();
    if (next === this.session) return;
    this.stopBridge(); this.sessionEnded = false;
    if (next) { this.session = next; this.startBridge(next); }
    this.requestUpdate();
  };
  disconnectedCallback() { this.stopInstallWatch?.(); this.stopInstallWatch = null; if (this.runtimeRetry) clearTimeout(this.runtimeRetry); this.runtimeRetry = null; this.stopSiteWatch(); this.stopDriven(); if (this.helpPageTimer) clearInterval(this.helpPageTimer); if (this.expiryTimer) clearTimeout(this.expiryTimer); this.expiryTimer = null; this.expiryWake = 0; if (this.siteUpgradeTimer) clearInterval(this.siteUpgradeTimer); window.removeEventListener("keydown", this.onPointKey); window.removeEventListener("resize", this.follow); window.removeEventListener("resize", this.refit); window.removeEventListener("storage", this.onStorage); window.removeEventListener("pagehide", this.dropSigning); this.dropSigning(); if (this.staleTimer) clearTimeout(this.staleTimer); window.removeEventListener("popstate", this.onPopState); window.removeEventListener("keydown", this.onDrawerKey); window.removeEventListener("hashchange", this.onHashAsk);
    this.wideQuery?.removeEventListener("change", this.onWide); this.phoneQuery?.removeEventListener("change", this.onPhone); this.narrowQuery?.removeEventListener("change", this.onNarrow); document.removeEventListener("visibilitychange", this.onVisibility); window.removeEventListener("message", this.onFrame);
    for (const type of ["pointerdown", "pointermove", "keydown", "wheel"]) window.removeEventListener(type, this.onActivity, { capture: true });
    for (const type of ["resize", "scroll"]) window.visualViewport?.removeEventListener(type, this.onViewportEvent);
    window.removeEventListener("focus", this.onViewportEvent);
    for (const timer of this.viewportSettle) clearTimeout(timer);
    if (this.viewportPoll) clearInterval(this.viewportPoll);
    for (const type of ["focusin", "focusout"]) document.removeEventListener(type, this.onFocusMoved);
    this.keyboardUp(false); document.documentElement.removeAttribute("data-keyboard-pane"); document.documentElement.removeAttribute("data-unfolding"); if (this.unfoldTimer) clearTimeout(this.unfoldTimer);
    this.endRecording(); this.voiceAnswers.stop(); if (this.voiceUndoTimer) clearTimeout(this.voiceUndoTimer); this.unsubscribe?.(); this.offLang?.(); this.bridge?.dispose(); super.disconnectedCallback(); }
  firstUpdated() { window.addEventListener("resize", this.follow); window.addEventListener("resize", this.refit); }
  private refit = () => fitBox(this.querySelector<HTMLTextAreaElement>("textarea[data-composer]"), true);   // V7: a new width wraps the text anew
  // all-tasks (integrator, 2026-10-19): the shown task's address stays in the bar (#task=<agent>/<chat>), so it can be
  // kept or shared and opens that task again; another screen has none. The page's other address parts stay.
  // Each history entry whose address the screen read or wrote says so in its state (Codex review: a hash alone cannot tell
  // Back to an older entry from the same link opened again).
  private syncTaskAddress() {
    // A link's address not read yet (its hashchange comes after this render) stays for it.
    if (!this.session || (window.location.hash && !ownAddress())) return;
    const key = this.ui.destination === "chats" ? this.chatsUi.shownKey() : null;
    const hash = withTaskRoute(window.location.hash, key);
    if (hash === window.location.hash || (hash === "" && !window.location.hash)) return;
    try { window.history.replaceState({ ...historyState(), tallisTask: hash }, "", `${window.location.pathname}${window.location.search}${hash}`); } catch { /* stays */ }
  }
  updated() {
    this.noteSigning();
    this.statsLook();
    // ui-small-4 (US2, Codex review): the tabs are looked at again when the live view closes, or a wide screen turns
    // phone, while a job still runs.
    if (this.drivenTimer === null && !this.drivenLooking && this.drivenNeeded()) this.watchDriven(0);
    // QA2 and V7: nothing opens, closes or is typed while a finger swipes: no history or measuring work per frame then.
    if (this.drag === null) {
      this.backStack.sync();
      this.syncTaskAddress();
      // lane voice-mode: the spoken-answers switch comes and goes with an empty box, so the box's width changes: fit anew.
      const speakShown = this.querySelector("[data-speak-switch]") !== null;
      fitBox(this.querySelector<HTMLTextAreaElement>("textarea[data-composer]"), speakShown !== this.speakShown);   // a draft set, sent or restored
      this.speakShown = speakShown;
    }
    // phone-swipe: where the track stands, set through the style API (the page's policy refuses style attributes).
    const at = String(this.screenAt());
    this.querySelector<HTMLElement>(".work-area.with-browser")?.style.setProperty("--pane-share", String(this.paneShare));
    for (const element of this.querySelectorAll<HTMLElement>(".work-area.phone, .phone-switch")) element.style.setProperty("--p", at);
    // design pass (kd-d4): the tab says when Tallis waits for the person, so a phone's tab switcher shows it after they
    // went to their mail for a code.
    const title = pageTitle(this.look?.name ?? "Tallis", this.openHelp() ? "help" : this.chats.openCard() ? "card" : null);
    if (document.title !== title) document.title = title;
    drawIcons(document);
    this.syncDrawer();
    this.placeAgentFloat();
    this.armUndoTimer();
    this.armExpiryTimer();
    this.follow();
    // F7f: after follow(), so a chat that just overflowed is read at its bottom.
    if (!this.wide && this.session && this.ui.destination === "chats") this.maybeHint();
    if (!this.session) void this.toSignIn();
  }
  // card-polish (kd-d4-expiry): an open approval card draws again when its line changes: at 10 minutes left, at each
  // minute of the count, and when it expires (one timer, the soonest).
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryWake = 0;
  private armExpiryTimer() {
    const now = Date.now();
    let wake = Infinity;
    for (const row of this.chats.all().flatMap((state) => state.rows)) {
      if (row.kind !== "approval" || row.answer) continue;
      const left = Date.parse(row.expiresAt) - now;
      if (!Number.isFinite(left) || left <= 0) continue;
      wake = Math.min(wake, now + (left > SOON_MS ? left - SOON_MS : left % 60_000 || 60_000));
    }
    if (wake === this.expiryWake) return;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null; this.expiryWake = wake;
    if (wake !== Infinity) this.expiryTimer = setTimeout(() => { this.expiryTimer = null; this.expiryWake = 0; this.requestUpdate(); }, Math.min(wake - now + 50, 3_600_000));
  }
  // Logged out (first visit, Log out, another tab's, an ended session): to the email sign-in page when the cell has
  // one, unless the customer asked for the code form. location.replace, so Back does not land here again.
  private async toSignIn() {
    if (this.loginOptions.phase === "unknown") {
      this.loginOptions = { phase: "checking", email: null };
      // first-login: a cell that does not answer yet (starting, a slow network) is asked three times, then the screen
      // says so with Try again; only a cell that answers "no email sign-in" shows the code form alone.
      let email: string | null | undefined;
      for (let attempt = 0; attempt < 3 && email === undefined; attempt++) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500));
        email = await emailSignInUrl();
      }
      if (email === undefined) { this.loginOptions = { phase: "failed", email: null }; this.requestUpdate(); return; }
      this.loginOptions = { phase: "known", email };
      this.requestUpdate();
      return;
    }
    if (this.loginOptions.phase !== "known" || !this.loginOptions.email || this.codeAsked || this.leaving || this.session) return;
    this.leaving = true;
    window.location.replace(withLang(this.loginOptions.email));
  }
  // Instant, not smooth: a smooth scroll fires scroll events on the way down, which read as the
  // customer scrolling up and stopped the transcript following new rows. On a phone an empty chat has no rows to
  // follow: it opens at its top, so a short phone sees its heading (V3: not under the swipe hint).
  private cardToReveal: string | null = null;
  private follow = () => {
    const transcript = this.querySelector<HTMLElement>(".transcript");
    if (!this.wide && transcript?.querySelector(".chat-empty:not(.with-welcome)")) return;
    if (transcript && this.cardToReveal) {
      const proposalId = this.cardToReveal;
      this.cardToReveal = null;
      const card = Array.from(transcript.querySelectorAll<HTMLElement>("[data-proposal]:not(.closed)")).find((node) => node.dataset.proposal === proposalId);
      if (card) {
        // Move only the transcript, once. A tall card starts at its heading so the exact action can be read.
        transcript.scrollTo({ top: transcript.scrollTop + card.getBoundingClientRect().top - transcript.getBoundingClientRect().top, behavior: "instant" });
        return;
      }
    }
    if (transcript && this.ui.followed) transcript.scrollTo({ top: transcript.scrollHeight, behavior: "instant" });
  };

  // product-analytics: the account behind the session (its pseudonymous id only) and each screen once as it shows.
  private statsLook() {
    if (!this.stats) return;
    if (this.session !== this.statsSession) { this.statsSession = this.session; this.stats.account(this.session); }
    const screen = !this.session ? "login" : this.browserFull() ? "live"
      : this.ui.destination === "settings" ? (this.settingsTab ? `settings.${this.settingsTab}` : "settings") : this.ui.destination === "chats" ? "chat" : this.ui.destination;
    if (screen !== this.statsScreen) { this.statsScreen = screen; this.stats.track("screen_viewed", { screen }); }
  }
  // outcome-signals: the cell counts what the person did with a job's work; product-analytics: a result kept.
  // ux-keep-result-hint: an answer kept in Files as plain text, named from its first words.
  private async saveAnswer(text: string): Promise<boolean> {
    const bridge = this.bridge; if (!bridge) return false;
    const plain = plainText(text).trim(); if (!plain) return false;
    const words = plain.split(/\s+/).slice(0, 6).join(" ").replace(/[^\p{L}\p{N} ,.'-]/gu, "").replace(/[.\s]+$/, "").slice(0, 48).trim();
    try {
      await bridge.uploadFile(new Blob([`${plain}\n`], { type: "text/plain" }), `${words || t("chat.answerFile")}.txt`);
      this.stats?.track("useful_result", { evidence: "customer_kept" });
      if (this.ui.destination === "files") void this.loadFiles();
      return true;
    } catch { return false; }
  }
  private noteKept(signal: "copied" | "downloaded" | "shared", ref: { runId: string } | { fileId: string } | { jobId: string }) {
    this.bridge?.noteOutcome(signal, ref);
    this.stats?.track("useful_result", { evidence: "customer_kept" });
  }
  onBridge(type: string, detail?: ChatEvent) {
    if (type === "event" && detail) {
      const nativeEnd = runtimeTurnOf(detail);
      if (detail.type === "run_started" || detail.type === "run_ended" || nativeEnd) this.runSequence += 1;
      // product-analytics: only what happens while this page is open (a replayed history is not counted again).
      if (Date.parse(detail.at ?? "") >= this.loadedAt - 2000) this.stats?.observe(detail as unknown as { type: string });
      const existingApproval = detail.type === "approval_needed" && this.chat.approval(detail.proposalId);
      const siteEvent = detail as { type: string; site?: string };
      if (siteEvent.type === "site_stopped" && siteEvent.site) {
        const active = this.chats.all().filter((chat) => chat.running);
        this.siteStopTasks.set(siteEvent.site, new Set(active.length ? active : [this.chat]));
      }
      if (siteEvent.type === "site_stop_cleared" && siteEvent.site) this.siteStopTasks.delete(siteEvent.site);
      this.chats.apply(detail);
      if (detail.type === "run_started" || detail.type === "run_ended" || nativeEnd) this.menuSuccessRunId = null;
      if (nativeEnd?.state === "completed" && Date.parse(detail.at) >= this.menuObservedAt && this.menuWasVisible && this.menuMarkVisible() && !this.menuWorkingRun()) {
        const task = this.chats.all().find(state => state.liveRows().some(row => row.kind === "agent" && row.runtimeTurn?.runId === nativeEnd.runId));
        if (task && taskCharacterState(task.liveRows(), nativeEnd.runId, { offline: this.shownOffline(), pausedRunId: task.paused?.runId }) === "success") this.menuSuccessRunId = nativeEnd.runId;
      }
      // Only a new card in the shown phone conversation; history and other tasks never pull the reader away.
      if (detail.type === "approval_needed" && !existingApproval && !this.wide && this.ui.destination === "chats"
        && Date.parse(detail.at) >= this.loadedAt - 2000 && this.chat.approval(detail.proposalId)) this.cardToReveal = detail.proposalId;
      this.voiceAnswers.onEvent(detail);
      this.chatsUi.onEvent(detail);
      // An agent started in another tab or on another device: the list is read again.
      const agentId = agentOfEvent(detail);
      if (agentId && this.agents.phase === "ready" && !this.agents.list.some((agent) => agent.id === agentId) && !this.agentsAsked.has(agentId)) {
        this.agentsAsked.add(agentId); void this.loadAgents();
      }
      // Notices: a visible chat showed this event, so the cell mails nothing for it.
      this.markSeen();
      // A finished run: its chips (for "done" only, by its own run id), and the cards turn.
      if (detail.type === "run_ended" && detail.end?.code === "site_stopped" && this.automationDeniedTask()) { this.hint = false; this.closeSheet(); }
      if (nativeEnd) void this.loadPlan();
      if (detail.type === "run_ended") { void this.loadPlan(); void this.loadRelationships(detail.runId); for (const row of this.chat.rows) if (row.kind==='run_ended' && row.runId!==detail.runId) void this.loadRelationships(row.runId); }
      if (detail.type === "run_ended" && detail.state === "done") void this.loadDeliverySettings();
      // make-it-yours: the first finished job gets the "Make it yours" line: the cell says which run it is.
      // Review: also while the first read is still on its way (it may have read the log before this run ended).
      if (detail.type === "run_ended" && detail.state === "done") this.doneRuns.add(detail.runId);
      // review-ask: a job that finished now (not one replayed from history) may get the review line; the cell decides.
      // share-at-wow: the same moment, decided here from the run's own cards and receipts, once the review line is
      // settled: a run under the review line gets no share line, and an ask never shown is never counted (Codex review).
      if (detail.type === "run_ended" && detail.state === "done" && Date.parse(detail.at) >= this.loadedAt - 2000) {
        const runId = detail.runId;
        void this.claimReviewAsk(runId).then(() => { if (this.reviewAsk?.runId !== runId) this.askShare(runId); });
      }
      // cohorts: a job that ended now may make the question due (the cell decides; it waits while another job runs).
      if ((detail.type === "run_started" || detail.type === "help_needed") && Date.parse(detail.at) >= this.loadedAt - 2000) this.ellisHeld = true;
      if (detail.type === "run_ended" && detail.state === "done" && Date.parse(detail.at) >= this.loadedAt - 2000) { this.ellisHeld = false; void this.loadEllis(); }
      if (detail.type === "run_ended" && detail.state === "done" && (!this.look || (!this.look.introClosed && !this.look.firstDoneRunId))) void this.loadLook();
      if (detail.type === "run_ended") { this.scheduleChips(); if (detail.state === "done" && (this.ideasOpen || this.cards.length)) void this.loadCards(); }
      // pane-direct: a run that ends, or an agent that asks for the customer, gives the browser back: the pane tries to
      // be the customer's again (the cell decides).
      if (detail.type === "run_ended" || nativeEnd || detail.type === "help_needed" || detail.type === "customer_paused") { this.endPausing(); this.driven = false; this.syncPane(); }
      // ui-small-4 (US2): a run that starts or ends: the tabs are looked at again (or no more).
      if (detail.type === "run_started" || detail.type === "run_ended" || nativeEnd) this.watchDriven(detail.type === "run_started" ? 300 : 0);
      // first-minute: a run may open a site (the browser is looked at while it works); a sign-in asked now shows the browser.
      if (detail.type === "run_started") this.watchSite(1000);
      // polish-small item 5 (main-green): a run that starts takes the browser; a site tapped before it goes nowhere later.
      if (detail.type === "run_started" && Date.parse(detail.at) >= this.loadedAt - 2000) this.siteToOpen = null;
      if (detail.type === "help_needed" && Date.parse(detail.at) >= this.loadedAt - 2000) { this.siteShown(); this.openPaneFor("help"); this.syncPane(); }
      // The verifier: on a phone the person signed in on the Browser screen and nothing there said so: a sign-in the page shows
      // brings them back to the chat, where the card says "Signed in" (a Done already did; now the cell's own look does too).
      // signin-flow: the live screen itself says "Signed in" a moment first (where the person's eyes are), on every screen.
      // native-browse (BUGS A4): the moment is long enough to see the page signed in to (a jump right after the person's Enter
      // hid the result); then a phone turns back to the chat, unless they left the Browser screen themselves meanwhile.
      if (detail.type === "help_closed" && detail.signedIn === true && Date.parse(detail.at) >= this.loadedAt - 2000) this.flashSignedIn();
      // desktop-workspace: the work a sign-in opened the pane for is over: the conversation takes the room back (after the
      // "Signed in" moment above, when there is one: foldPane waits for it).
      if (detail.type === "run_ended" || nativeEnd || detail.type === "help_closed") this.foldPane();
      // first-login: the card and the strip know at once whether the page still shows the sign-in (then every 3 s).
      if (detail.type === "help_needed") setTimeout(() => { void this.readHelpPage(); }, 300);
      // phone-swipe: a sign-in request shows the browser screen, once per request.
      // Only a request that comes now (not one replayed from history), and only while it is still open (review f2).
      if (detail.type === "help_needed" && !this.wide && !this.helpsShown.has(detail.helpId) && Date.parse(detail.at) >= this.loadedAt - 2000) {
        this.helpsShown.add(detail.helpId);
        const helpId = detail.helpId;
        setTimeout(() => {
          const help = this.chat.help(helpId);
          if (!help || help.closed || help.handedBack || this.wide) return;
          help.pane = true;                             // its card offers Open the browser and Done signing in
          this.openSheet();
        }, 150);
      }
      // lane phone-calls: an approved call card, or a call's result, sets the live line polling (it stops by itself).
      if ((detail.type === "approval_closed" && detail.answer === "approved" && this.chat.approval(detail.proposalId)?.action === "phone.call")
        || (detail.type === "receipt" && detail.receipt?.kind === "phone.call")) this.calls().watch();
      // A card came instead of the pause (review f1): the card is the customer's decision now; nothing pauses.
      if (detail.type === "approval_needed" && this.pane.pausing) { this.endPausing(); }
      // files lane: a file Tallis made shows in an open Files tab.
      const kind = (detail as { type: string }).type;
      if ((kind === "file_made" || kind === "file_added") && this.ui.destination === "files") void this.loadFiles();
      // 7h: a table made or changed shows in an open Tables tab.
      if ((kind === "tables_changed" || kind === "table_proposal_closed") && this.ui.destination === "tables") void this.loadTables();
      // lane memory-learns: a job taught Tallis something: its line reads the text from Memory.
      if (kind === "memory_learned" && typeof (detail as { runId?: unknown }).runId === "string") void this.learned.line((detail as { runId: string }).runId);
      // routines: a routine made, run, paused or deleted shows in an open Routines tab.
      if (kind === "routine" && this.ui.destination === "routines") void this.loadRoutines();
    }
    if (type === "offline") this.offline = true;
    if (type === "online") {
      const recovered = this.offline; this.offline = false;
      if (recovered) this.checkSavedCheckpoint(true);
    }
    if (type === "session-ended") {
      this.endRecording();
      this.unsubscribe?.(); this.session = null; this.sessionEnded = true; this.bridge = null; this.resetAgents();
      this.deliveryGeneration += 1; this.deliveryMail = null; this.notifications = newNotificationsPanel();
      this.mailPanel = null; this.emailSettings = null; this.instructions = null; this.resetConnections();
      this.resetPane();
      this.resetOnboarding();
      this.resetFiles();
    }
    this.requestUpdate();
  }

  // ---- pane-direct: the browser inside the chat ---------------------------------------------------------
  // The browser is the tenant's: a sign-in open in any agent's chat, a run going or paused in any of them.
  private openHelp() { return this.chats.openHelp(); }
  private waitingTaskName() {
    const waiting = this.chats.all().filter((state) => state.paused || (!state.nativeOnly && state.rows.some((row) => row.kind === "help" && !row.closed && !row.handedBack)));
    return waiting.length > 1 ? this.chatsUi.titleOf(this.chats.selected, this.chats.selectedChat) : null;
  }
  private taskHelp() { return this.chats.nativeOnly ? undefined : this.chat.rows.find((row): row is Extract<ChatRow, { kind: "help" }> => row.kind === "help" && !row.closed && !row.handedBack); }
  private helpOnPage() {
    const help = this.taskHelp();
    const front = this.pane.tabs.find((tab) => tab.active);
    if (!help || !front || !/^https?:\/\//i.test(front.url)) return undefined;
    if (front.agent && front.agent !== this.chats.selected) return undefined;
    if (front.chatId && front.chatId !== this.chats.selectedChat) return undefined;
    // Older cells have no task metadata: only a single waiting task is unambiguous.
    if (!front.chatId && this.chats.all().filter((state) => state.rows.some((row) => row.kind === "help" && !row.closed && !row.handedBack)).length > 1) return undefined;
    return help;
  }
  private automationDeniedTask(): boolean {
    if (this.chat.running || this.chats.nativeOnly) return false;
    const last = [...this.chat.rows].reverse().find(row => row.kind === "run_ended");
    return last?.kind === "run_ended" && last.end?.code === "site_stopped";
  }
  private paneShown() { return !this.automationDeniedTask() && this.bridge !== null && (this.wide ? this.pane.wanted : this.pane.sheet || this.keeping); }
  // first-minute: the phone's Browser screen is offered once a site showed on this device, a sign-in is asked, or it is open.
  private browserOffered() { return !this.automationDeniedTask() && (this.bridge?.runtime === "openclaw" || this.siteSeen || this.pane.sheet || Boolean(this.openHelp())); }
  // A site shows in the browser, or a sign-in is asked: remembered on this device (a phone then offers its Browser screen).
  private siteShown() {
    this.stopSiteWatch();
    if (!this.siteSeen) { this.siteSeen = true; saveSiteSeen(); }
    this.requestUpdate();
  }
  // desktop-workspace (Jev unavailable, own call): the conversation is the wide screen's main area. The pane opens for now
  // when a sign-in needs it or the person taps a site; never saved as their choice (only Show browser and Hide are).
  // (Not by width: a window may start its bridge before it knows it is wide; `wanted` only shows on a wide screen.)
  private openPaneFor(reason: "help" | "use") {
    // Codex review: a site the person taps while a sign-in has the pane makes it theirs (it no longer folds by itself).
    if (this.pane.wanted) { if (reason === "use" && this.paneFor === "help") this.paneFor = "use"; return; }
    this.paneFor = reason;
    this.pane = { ...this.pane, wanted: true };
  }
  // A pane opened for a sign-in folds away once that work is over: no sign-in open and no run going.
  private foldLater = false;   // signin-flow: a fold asked for during the "Signed in" moment comes at its end
  private foldPane() {
    if (this.signedInTimer) { this.foldLater = true; return; }
    if (this.paneFor !== "help" || this.openHelp() || this.chats.running) return;
    this.paneFor = null;
    this.pane = { ...this.pane, wanted: false };
    this.syncPane();
  }
  private siteGen = 0;
  private stopSiteWatch() { this.siteGen += 1; if (this.siteTimer) clearTimeout(this.siteTimer); this.siteTimer = null; }
  private siteWatchNeeded() { return this.bridge !== null && !this.siteSeen; }
  // One look at the browser's tabs now, then every 3 s while a run works; it stops once a site shows. A look already
  // asking is kept (a run starting during the first look must not drop its answer); it looks again while a run works.
  private siteLooking: TallisBridge | null = null;
  private watchSite(delay = 0) {
    if (this.siteLooking && this.siteLooking === this.bridge) return;
    this.stopSiteWatch();
    if (!this.siteWatchNeeded()) return;
    const gen = this.siteGen;
    this.siteTimer = setTimeout(async () => {
      this.siteTimer = null;
      const bridge = this.bridge;
      if (gen !== this.siteGen || !bridge || !this.siteWatchNeeded()) return;
      if (document.visibilityState === "visible") {
        this.siteLooking = bridge;
        try {
          const { tabs } = await bridge.browserTabs();
          if (gen !== this.siteGen || bridge !== this.bridge) return;
          if (showsSite(tabs)) { this.siteShown(); return; }
        } catch { /* the next look */ } finally { if (this.siteLooking === bridge) this.siteLooking = null; }
      }
      if (gen === this.siteGen && this.chats.all().some((state) => state.running)) this.watchSite(3000);
    }, delay);
  }
  private resetPane() { this.paneGen += 1; this.stopTabs(); this.toldView = null; this.pane = closedPane(this.pane.wanted); }
  // Its frames go. Each live page closes its own session as it goes (the control page on pagehide, by its own id), so a
  // newer session of the same login in another tab is never closed from here (review f5).
  private dropFrames() {
    this.liveCode = ""; this.liveKey = false; this.liveMail = false; this.liveStep = null;
    this.linkRead += 1; this.mailLink = { open: false, busy: false, note: "" };
    // The customer's own session closes now, by its own id (the page's close path; never an unscoped hand-back).
    for (const element of this.querySelectorAll<HTMLIFrameElement>("[data-browser-frame][data-frame-mode=using]")) {
      let path: string | null = null;
      try { path = element.contentDocument?.body?.dataset.close ?? null; } catch { path = null; }
      if (path && /^\/(live|mock-live)\/[A-Za-z0-9_-]+\/close$/.test(path)) void fetch(path, { method: "POST", credentials: "same-origin", keepalive: true }).catch(() => {});
    }
    this.paneGen += 1; this.stopTabs();
    this.pane = { ...closedPane(this.pane.wanted, this.pane.sheet) };
  }
  // What the pane should show now: the customer's own browser unless a run drives it; nothing while the pane is not
  // shown, the tab is hidden, or a calm line or a failure waits for the customer.
  private desired(): PaneFrame["mode"] | null {
    if (!this.paneShown() || document.visibilityState !== "visible" || this.pane.moved || this.pane.note) return null;
    // phone-swipe: nothing new opens for a browser screen that is not shown (its kept frames stay as they are).
    if (!this.wide && !this.pane.sheet) return null;
    return this.driven || this.nativeRunDriving() ? "watching" : "using";
  }
  // item 4b: a native cell's /live/open takes the browser and stops its turn (no agent_working refusal), so while a native
  // turn runs the pane only watches; taking control stays the customer's explicit Take over (/live/pause).
  // live-tab-r6 (BUGS R1-6): and while a task waits its turn: as one turn ends the next starts at once, and a control
  // screen opened in that gap would stop it. While the person holds the browser (a pause or a sign-in hold) it is theirs.
  private nativeRunDriving() { return this.bridge?.runtime === "openclaw" && (this.chats.running || this.chats.waiting) && !this.chats.paused; }
  // v1c Q6: on a native cell the chat's Take over shows whenever this chat's turn runs, without opening the Browser first.
  // A cron run has no resumable typed takeover record. The shared browser can be watched while it works;
  // taking control would wait for global drain, possibly past the request timeout, rather than pause that run.
  private nativeScheduleActive() {
    return this.bridge?.runtime === "openclaw" && this.chats.all().some(state => state.runs.some(runId => runId.startsWith("oc_cron_")));
  }
  private nativeChatDriving() { return this.bridge?.runtime === "openclaw" && this.chat.running && !this.chat.paused; }
  // Take over from the chat means the customer wants the browser: on a native cell it opens once the take succeeds
  // (phone: the Browser tab; wide: the pane), where Let Tallis continue waits in the toolbar. Jev 0.52 (switch), my call.
  private async takeOverFromChat() {
    const native = this.nativeChatDriving();
    if (!(await this.stageClick()) || !native) return;
    if (!this.wide) { this.openSheet(); return; }
    this.openPaneFor("use"); this.syncPane(); this.requestUpdate();
  }
  private syncPane() {
    if (!this.paneShown()) { if (this.pane.frames.length || this.pane.busy) { this.dropFrames(); this.requestUpdate(); } return; }
    // The other tab's sign-in ended: its browser stays open there, so this tab says so (Use it here) and takes nothing by
    // itself (the verifier: the tab that just signed in lost its screen to the waiting one).
    if (this.pane.elsewhere && !this.signingElsewhere()) this.pane = { ...this.pane, elsewhere: false, moved: true };
    const want = this.desired();
    if (want === null || this.pane.busy || wantedMode(this.pane) === want) return;
    // signin-flow: another tab holds an open sign-in: this one does not take the screen from it.
    if (want === "using" && this.signingElsewhere()) { this.pane = { ...this.pane, elsewhere: true }; this.wakeAtStale(); this.requestUpdate(); return; }
    // Codex review: the claim goes down as the screen starts opening, not once it shows, so two tabs opening together
    // do not both pass.
    if (want === "using") { this.claimOpening = true; this.noteSigning(); }
    void this.openFrame(want);
  }
  // Codex review: a claim that goes stale (its tab killed with no pagehide) sends no storage event: this tab looks again then.
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeAtStale() {
    const claim = readSigning();
    if (this.staleTimer) clearTimeout(this.staleTimer);
    this.staleTimer = claim ? setTimeout(() => { this.staleTimer = null; this.syncPane(); this.requestUpdate(); }, Math.max(0, claim.at + SIGNING_STALE_MS - Date.now()) + 1000) : null;
  }
  // signin-flow: whether another tab of this browser holds an open sign-in (Use it here overrides it once).
  private takeHere = false;
  private signingElsewhere() {
    if (this.takeHere) return false;
    const claim = readSigning();
    return claim !== null && claim.tab !== TAB_ID && Date.now() - claim.at < SIGNING_STALE_MS;
  }
  // This tab holds an open sign-in while its own live screen shows and a sign-in card is open: it claims it (refreshed
  // as it renders), and lets it go once either ends.
  private claimedAt = 0;
  private claimOpening = false;   // this tab's own screen is on its way (openFrame)
  private noteSigning() {
    const help = this.openHelp();
    const holds = help !== undefined && SIGN_IN_REASON.test(help.reason) && (this.claimOpening || this.pane.frames.some((frame) => frame.mode === "using" && !frame.stale));
    try {
      if (holds && (Date.now() - this.claimedAt > SIGNING_REFRESH_MS || readSigning()?.tab !== TAB_ID)) {
        this.claimedAt = Date.now();
        globalThis.localStorage?.setItem(SIGNING_KEY, JSON.stringify({ tab: TAB_ID, at: this.claimedAt }));
      } else if (!holds && this.claimedAt) this.dropSigning();
    } catch { /* this tab only: the cell's own rule stands */ }
  }
  private dropSigning = () => {
    this.claimedAt = 0;
    try { if (readSigning()?.tab === TAB_ID) globalThis.localStorage?.removeItem(SIGNING_KEY); } catch { /* it goes stale */ }
  };
  // The next frame loads under the one shown and replaces it once it says it is connected (onFrame).
  private helpRetries = 0;
  private async openFrame(mode: PaneFrame["mode"]) {
    const bridge = this.bridge;
    if (!bridge) return;
    const gen = ++this.paneGen;
    const runSequence = this.runSequence;
    this.pane = { ...this.pane, busy: true, note: "" }; this.requestUpdate();
    try {
      const viewKey = this.chats.currentKey;
      const view = await bridge.browserView(this.chats.selected, this.chats.selectedChat);
      if (gen !== this.paneGen || bridge !== this.bridge || viewKey !== this.chats.currentKey) return;
      this.toldView = viewKey; this.pane = { ...this.pane, tabs: view.tabs, canAct: view.canAct, held: view.held ?? null };
      const live = mode === "using" ? await bridge.openLive(this.chats.selected, this.chats.selectedChat) : await bridge.openWatch();
      if (gen !== this.paneGen || bridge !== this.bridge) return;
      const shown = this.pane.frames.filter((frame) => frame.ready).slice(-1);
      const touch = mode === "using" && window.matchMedia?.(TOUCH_QUERY).matches === true;
      this.helpRetries = 0;
      if (mode === "using") this.takeHere = false;   // signin-flow: Use it here took the screen once
      this.pane = { ...this.pane, busy: false, frames: [...shown, { url: new URL(liveViewUrl(live.url, touch), window.location.href).href, mode, ready: false }] };
      // A run that ended (or began) while this opened was not acted on (busy): ask again for what is wanted now.
      if (this.desired() !== mode) this.syncPane();
    } catch (error: any) {
      if (gen !== this.paneGen || bridge !== this.bridge) return;
      this.pane = { ...this.pane, busy: false };
      // The cell refused the customer's own session: a run drives the browser. The pane watches it instead.
      if (mode === "using" && error instanceof ApiError && error.status === 409 && error.code === "agent_working") {
        // A newer run event supersedes this refusal; reconcile with the current state.
        if (runSequence !== this.runSequence) { this.syncPane(); return; }
        // QW1: while a sign-in is asked the run is giving the browser back: ask again shortly rather than watch it.
        if (this.openHelp() && this.helpRetries < 10) { this.helpRetries += 1; setTimeout(() => { if (gen === this.paneGen) this.syncPane(); }, 300); return; }
        this.driven = true; this.syncPane(); return;
      }
      this.helpRetries = 0;
      this.pane = { ...this.pane, note: this.failure(error, t("shell.pane.notShown")) || t("shell.pane.notShown") };
    } finally { if (mode === "using") this.claimOpening = false; this.requestUpdate(); }
  }
  private onNarrow = () => this.requestUpdate();
  // The rail is drawn narrow: chosen so, or no choice and the window is 900-1179 px wide.
  // b5 (integrator 12:05Z, ND3b): a native cell's rail starts expanded at tablet landscape (900-1179 px), so Settings is a
  // word, not a gear; the person's own choice still wins. Desktop widths are expanded already (the collapse rules live
  // only in that range).
  private railDefaultCollapsed(): boolean | null { return this.bridge?.runtime === "openclaw" ? false : null; }
  private railNarrow() { return this.ui.railCollapsed ?? this.railDefaultCollapsed() ?? this.narrowQuery?.matches === true; }
  // The person's choice as a class; a phone has its drawer instead, so the choice waits for a wider window.
  private railChoice(collapsed: string, expanded: string) {
    const choice = this.ui.railCollapsed ?? this.railDefaultCollapsed();
    return this.phone || choice === null ? "" : choice ? collapsed : expanded;
  }
  private toggleRail() {
    this.ui.railCollapsed = !this.railNarrow();
    saveRailCollapsed(this.ui.railCollapsed);
    this.requestUpdate();
  }
  private onPhone = (event: MediaQueryListEvent) => { this.phone = event.matches; this.headerMenu = false; this.onViewport(); this.requestUpdate(); };
  private onWide = (event: MediaQueryListEvent) => {
    this.wide = event.matches;
    this.onTouchCancel();
    if (this.wide) this.pane = { ...this.pane, sheet: false };
    this.syncPane(); this.watchSite(); this.requestUpdate();
  };
  // A run's view that is not looked at goes (it closes its own session); the customer's own frame stays.
  private dropWatchFrames() {
    if (!this.pane.frames.some((frame) => frame.mode === "watching")) return;
    this.paneGen += 1; this.pane = { ...this.pane, busy: false, frames: this.pane.frames.filter((frame) => frame.mode === "using" && !frame.stale) };
    this.requestUpdate();
  }
  // A hidden tab: the watch frame closes its own session (it says so and goes); the customer's session stays, so a
  // phone's trip to an authenticator app keeps the sign-in. Shown again, the pane takes the browser back.
  private onVisibility = () => {
    if (document.visibilityState !== "visible") { this.menuSuccessRunId = null; this.menuWasVisible = false; this.requestUpdate(); }
    this.armUndoTimer();   // R2-1: a hidden tab stops the Undo's count
    // The view-only frame goes (it closes its own session); the customer's own stays.
    if (document.visibilityState === "hidden") {
      this.dropWatchFrames();
      this.hiddenAt = Date.now(); noteShown();
      return;
    }
    // blank-slate OM5: back after more than 30 minutes away is a new opening.
    if (this.hiddenAt && Date.now() - this.hiddenAt > OPENED_AWAY_MS) this.chatOpened();
    if (this.hiddenAt) this.checkSavedCheckpoint(true);
    this.hiddenAt = 0;
    if (this.pane.moved) this.pane = { ...this.pane, moved: false };
    this.syncPane(); this.watchSite(); this.requestUpdate();
    this.markSeen();
    // lane telegram: back from Telegram after Link, the row shows Linked.
    if (this.ui.destination === "settings" && this.telegram.view && !this.telegram.view.linked) void this.loadTelegram();
    // Names changed on another device show when this tab is looked at again.
    if (this.agents.phase === "ready" && !this.agents.renaming && !this.agents.busy) void this.loadAgents();
  };
  private frameOf(source: MessageEventSource | null) {
    const frames = [...this.querySelectorAll<HTMLIFrameElement>("[data-browser-frame]")];
    const element = frames.find((candidate) => candidate.contentWindow === source);
    const url = element?.getAttribute("src");
    return url ? this.pane.frames.find((frame) => frame.url === url) ?? null : null;
  }
  // Only this page's own frames are heard, and only from this origin.
  private onFrame = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const frame = this.frameOf(event.source);
    const data = event.data as { source?: unknown; state?: unknown } | null;
    if (!frame || (data?.source !== "tallis-watch" && data?.source !== "tallis-live")) return;



    const current = !frame.stale && this.pane.frames.filter((candidate) => !candidate.stale).at(-1) === frame;

    if (data.state === "paste-open") {
      if (data.source !== "tallis-live" || frame.mode !== "using" || !current) return;
      this.pane = { ...this.pane, pasting: true }; this.requestUpdate();
      void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("[data-paste] input")?.focus());
      return;
    }
    if (data.state === "typing") {
      if (data.source !== "tallis-live" || frame.mode !== "using" || !current) return;
      const key = (data as { box?: unknown }).box === "sign-in";
      if (key !== this.liveKey) { this.liveKey = key; this.requestUpdate(); }
      return;
    }
    if (data.state === "page") {
      if (data.source !== "tallis-live" || frame.mode !== "using" || !current) return;
      const page = data as { focus?: unknown; code?: unknown };
      const code = typeof page.code === "string" ? page.code.slice(0, 200) : "";
      if (code !== this.liveCode) { this.liveCode = code; this.requestUpdate(); }
      const sign = (page as { sign?: unknown }).sign;
      const mail = sign === "mail";
      if (mail !== this.liveMail) { this.liveMail = mail; this.linkRead += 1; if (!mail) this.mailLink = { open: false, busy: false, note: "" }; this.requestUpdate(); }
      const step = sign === "approve" || sign === "mail_ask" ? sign : null;
      if (step !== this.liveStep) { this.liveStep = step; this.requestUpdate(); }
      // product-analytics: the kind of step the sign-in is at (a code or a password box), never the page or its words.
      this.stats?.signInStep(code || page.focus === "code" ? "code" : page.focus === "password" ? "sign_in" : null);
      if (page.focus === "password" || page.focus === "code") {
        const button = this.querySelector<HTMLElement>("[data-paste-toggle]");
        if (button) { button.classList.remove("pulse"); void button.offsetWidth; button.classList.add("pulse"); button.addEventListener("animationend", () => button.classList.remove("pulse"), { once: true }); }
      }
      return;
    }
    if (data.state === "watching" || data.state === "connected") {
      if (frame.ready) return;
      // The new frame shows; the one before it goes.
      const index = this.pane.frames.indexOf(frame);
      this.pane = { ...this.pane, frames: [{ ...frame, ready: true }, ...this.pane.frames.slice(index + 1)] };
      // browser-jobs: the watch view reads the tabs too (whose tab the live screen shows, when two jobs have one).
      this.pollTabs();
      this.requestUpdate();
      return;
    }
    if (data.state === "ended" && frame.mode === "using" && current) { this.liveCode = ""; this.liveKey = false; this.liveMail = false; this.liveStep = null; this.linkRead += 1; this.mailLink = { open: false, busy: false, note: "" }; }
    if (data.state !== "ended" || frame.stale) return;
    const newest = this.pane.frames.at(-1) === frame;
    if (frame.mode === "using") this.stopTabs();
    // Why it ended, in the cell's words: "run" (a run took the browser), "other" (another window took it). An older
    // cell says nothing: then a run that goes, with no sign-in and no pause, is taken as the reason (review f6).
    const by = (data as { by?: unknown }).by;
    const byRun = by === "run" || (by == null && this.chats.running && !this.openHelp() && !this.chats.paused);
    // QW1: a run that took the browser before it asked the customer to sign in has given it back by now: the word comes
    // late. The pane asks for the customer's own screen again instead of watching (the cell decides).
    if (newest && frame.mode === "using" && byRun && this.openHelp()) {
      this.driven = false;
      this.pane = { ...this.pane, frames: frame.ready ? this.pane.frames.map((candidate) => candidate === frame ? { ...candidate, stale: true } : candidate)
        : this.pane.frames.filter((candidate) => candidate !== frame) };
      this.syncPane(); this.requestUpdate();
      return;
    }
    // The run took the browser: its last picture stays, still and view only, until the run's view shows (never blank).
    // V1: a short run may end, or ask for the customer, before this frame hears it was cut: unless a run drives now the
    // pane asks for the customer's own browser again (a run still driving is refused by the cell, and the pane watches).
    if (newest && frame.mode === "using" && byRun) {
      const driven = this.chats.running && !this.openHelp() && !this.chats.paused;
      if (!frame.ready) { this.pane = { ...this.pane, frames: this.pane.frames.filter((candidate) => candidate !== frame) }; this.driven = driven; this.syncPane(); this.requestUpdate(); return; }
      this.driven = driven;
      this.pane = { ...this.pane, frames: this.pane.frames.map((candidate) => candidate === frame ? { ...candidate, mode: driven ? "watching" : "using", stale: true } : candidate) };
      this.syncPane(); this.requestUpdate();
      return;
    }
    this.pane = { ...this.pane, frames: this.pane.frames.filter((candidate) => candidate !== frame) };
    // Otherwise another window took it, or it closed: a calm line, and Use it here.
    if (newest && document.visibilityState === "visible") { this.pane = { ...this.pane, moved: true, tabs: [] }; this.syncPane(); }
    this.requestUpdate();
  };
  // A frame whose link no longer opens a page (the session was cut before the page loaded it: review f3): it goes,
  // and the pane asks again for what the cell allows now. Twice in a row, it says so instead.
  private frameFailures = 0;
  private onFrameLoad(url: string, element: HTMLIFrameElement) {
    const frame = this.pane.frames.find((candidate) => candidate.url === url);
    if (!frame || frame.ready) return;
    let page = true;
    try { page = element.contentDocument?.contentType === "text/html"; } catch { page = false; }
    if (page) { this.frameFailures = 0; return; }
    this.pane = { ...this.pane, frames: this.pane.frames.filter((candidate) => candidate !== frame) };
    this.frameFailures += 1;
    if (this.frameFailures >= 3) { this.frameFailures = 0; this.pane = { ...this.pane, note: t("shell.pane.notShown") }; }
    else this.driven = this.chats.running && !this.openHelp() && !this.chats.paused;
    // Not at once: a link refused now is often refused for a moment (a run starting).
    const gen = this.paneGen;
    setTimeout(() => { if (gen === this.paneGen) this.syncPane(); }, 400 * this.frameFailures);
    this.requestUpdate();
  }
  private readyFrame(mode: PaneFrame["mode"]) {
    const frame = this.pane.frames.find((candidate) => candidate.ready && candidate.mode === mode);
    return frame ? [...this.querySelectorAll<HTMLIFrameElement>("[data-browser-frame]")].find((element) => element.getAttribute("src") === frame.url) ?? null : null;
  }
  // The customer is here, working in the chat: the frame is told, so its session does not idle out.
  private onActivity = () => {
    if (!this.pane.frames.some((frame) => frame.ready)) return;
    const now = Date.now();
    if (now - this.lastRelay < 5000) return;
    this.lastRelay = now;
    for (const element of this.querySelectorAll<HTMLIFrameElement>("[data-browser-frame]")) element.contentWindow?.postMessage({ source: "tallis-chat", type: "activity" }, window.location.origin);
  };
  togglePane() {
    const wanted = !this.pane.wanted;
    if (!wanted) this.siteToOpen = null;   // polish-small item 5: a closed browser goes nowhere later
    savePaneChoice(wanted); this.paneFor = null;   // desktop-workspace: the person's own choice, kept
    this.pane = { ...this.pane, wanted };
    this.syncPane(); this.requestUpdate();
  }
  // ui-simplify U1: the divider between the chat and the browser. A drag (the pointer held by the divider, so the frame
  // never takes it) or the arrow keys set the browser's share; a double click puts it back; the device keeps it.
  private setShare(share: number, save = true) {
    const area = this.querySelector<HTMLElement>(".work-area.with-browser");
    // The chat keeps at least 360 px (its old minimum) whatever the share.
    const room = area ? Math.max(PANE_SHARE.min, (area.clientWidth - 368) / Math.max(1, area.clientWidth)) : PANE_SHARE.max;
    this.paneShare = clampShare(Math.min(share, room));
    area?.style.setProperty("--pane-share", String(this.paneShare));
    if (save) { savePaneShare(this.paneShare); this.requestUpdate(); }
  }
  private onDividerDown = (event: PointerEvent) => {
    const area = this.querySelector<HTMLElement>(".work-area.with-browser");
    if (!area || event.button !== 0) return;
    event.preventDefault();
    const box = area.getBoundingClientRect();
    this.resizing = { left: box.left, width: box.width, pointer: event.pointerId };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    area.classList.add("resizing");
  };
  private onDividerMove = (event: PointerEvent) => {
    const r = this.resizing;
    if (!r || event.pointerId !== r.pointer) return;
    this.setShare((r.left + r.width - event.clientX) / r.width, false);
  };
  private onDividerUp = (event: PointerEvent) => {
    if (!this.resizing || event.pointerId !== this.resizing.pointer) return;
    this.resizing = null;
    this.querySelector(".work-area.with-browser")?.classList.remove("resizing");
    this.setShare(this.paneShare);
  };
  private onDividerKey = (event: KeyboardEvent) => {
    const by = event.key === "ArrowLeft" ? PANE_SHARE.step : event.key === "ArrowRight" ? -PANE_SHARE.step : 0;
    const to = event.key === "Home" ? PANE_SHARE.max : event.key === "End" ? PANE_SHARE.min : by ? this.paneShare + by : null;
    if (to === null) return;
    event.preventDefault();
    this.setShare(to);
  };
  private renderDivider() {
    if (!this.wide || !this.paneShown()) return nothing;
    const percent = Math.round(this.paneShare * 100);
    return html`<div class="pane-divider" role="separator" tabindex="0" aria-orientation="vertical" aria-label=${t("browser.resize")} title=${t("browser.resize")} data-pane-divider
      aria-valuemin=${Math.round(PANE_SHARE.min * 100)} aria-valuemax=${Math.round(PANE_SHARE.max * 100)} aria-valuenow=${percent}
      @pointerdown=${this.onDividerDown} @pointermove=${this.onDividerMove} @pointerup=${this.onDividerUp} @pointercancel=${this.onDividerUp}
      @keydown=${this.onDividerKey} @dblclick=${() => this.setShare(PANE_SHARE.start)}></div>`;
  }
  // A phone's browser full screen (no top bar, no Chat and Browser switch), kept on this device.
  private browserFull() { return !this.wide && this.paneFull && this.pane.sheet && this.ui.destination === "chats" && this.bridge !== null; }
  setPaneFull(on: boolean) { this.paneFull = on; savePaneFull(on); this.requestUpdate(); }
  // Narrow screens: the browser opens over the chat; Back to chat closes it.
  // Phones: the browser screen. It takes one history entry, so the phone's Back returns to the chat (never out of Tallis).
  openSheet() {
    if (this.automationDeniedTask()) return;
    const help = this.taskHelp();
    if (help) help.pane = true;
    this.hint = false;                                   // the customer found the browser: the hint goes at once
    this.endKeep();
    this.pane = { ...this.pane, sheet: true, moved: false, note: "" }; this.syncPane(); this.requestUpdate();
  }
  // Back to the chat screen: the browser's view stays 2 minutes for an instant swipe back, then its frames go (each closes
  // its own session). Decision 24's rules are unchanged: a run that starts meanwhile still cuts the customer's session.
  // signin-flow: the site a sign-in is for, by the address its tab showed first (the cell fronts that tab with the card):
  // a provider's page met on the way ("Continue with ...") keeps the site's own name.
  private helpSite(help: { site?: string }) {
    if (!help.site) {
      const front = this.pane.tabs.find((tab) => tab.active);
      try { help.site = front && /^https?:/i.test(front.url) ? new URL(front.url).host.replace(/^www\./, "") : undefined; } catch { help.site = undefined; }
    }
    return help.site ?? null;
  }
  // signin-flow (the novice persona: "the page is called Accountly, not Fernly, so I can't tell whether it's the right
  // place"): when the page in front is on another site than the one the sign-in is for (an account provider's page on
  // the way), its domain, so the line names both. By address only, never by what the page says it is; a host of the
  // site's own domain (login.<site>) is the site itself.
  private helpProvider(help: { site?: string }) {
    const site = this.helpSite(help);
    const front = this.pane.tabs.find((tab) => tab.active);
    let host = "";
    try { host = front && /^https?:/i.test(front.url) ? new URL(front.url).host.replace(/^www\./, "") : ""; } catch { host = ""; }
    if (!site || !host) return null;
    const domain = (name: string) => /^[\d.:[\]]+$/.test(name) ? name : name.split(":")[0]!.split(".").slice(-2).join(".");
    return domain(host) === domain(site) ? null : domain(host);
  }
  private signedInTimer: ReturnType<typeof setTimeout> | null = null;
  private flashSignedIn() {
    if (this.signedInTimer) clearTimeout(this.signedInTimer);
    this.signedInTimer = setTimeout(() => {
      this.signedInTimer = null;
      if (!this.wide && this.pane.sheet) this.closeSheet();
      if (this.foldLater) { this.foldLater = false; this.foldPane(); }
      this.requestUpdate();
    }, SIGNED_IN_STAY_MS);
    this.onViewport();
    this.requestUpdate();
  }
  private expireKeptPane() {
    this.keepTimer = null;
    // Mail recovery lives in the chat card; keep that task's waiting page while the person reads mail.
    if (this.taskHelp() && !this.pane.sheet) { this.keepTimer = setTimeout(() => this.expireKeptPane(), KEEP_MS); return; }
    this.keeping = false; this.syncPane(); this.requestUpdate();
  }
  closeSheet() {
    if (!this.pane.sheet) return;
    this.siteToOpen = null;   // polish-small item 5: a closed browser goes nowhere later
    this.keeping = !this.wide && this.pane.frames.length > 0;
    if (this.keepTimer) clearTimeout(this.keepTimer);
    this.keepTimer = this.keeping ? setTimeout(() => this.expireKeptPane(), KEEP_MS) : null;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = this.keeping ? setTimeout(() => { this.watchTimer = null; if (!this.wide && !this.pane.sheet) this.dropWatchFrames(); }, WATCH_KEEP_MS) : null;
    // Nothing hidden keeps the keyboard (review f1): focus leaves the browser screen with it (it is inert from now on).
    const focused = document.activeElement;
    if (focused && this.querySelector("[data-browser-pane]")?.contains(focused)) (focused as HTMLElement).blur();
    this.pane = { ...this.pane, sheet: false, pasting: false }; this.syncPane(); this.requestUpdate();
  }
  // QA2: what Back closes, bottom first (each open one holds a history entry). Back from the browser screen shows the
  // chat; Forward shows the browser again (review f6); Back ends Point before it leaves the browser (QA14).
  private backLayers(): Layer[] {
    const layers: Layer[] = [];
    const add = (on: unknown, key: string, close: () => void) => { if (on) layers.push({ key, close: () => { close(); this.requestUpdate(); } }); };
    add(this.ui.destination !== "chats", `screen:${this.ui.destination}`, () => this.selectDestination("chats"));
    add(this.phone && this.ui.destination === "settings" && this.settingsTab !== null, "settings-tab", () => { this.settingsTab = null; });
    add(this.ui.destination === "people" && this.people.person, "person", () => { this.people.person = null; this.people.loading = null; void this.loadPeople(); });
    add(!this.wide && this.pane.sheet, "browser", () => this.closeSheet());
    add(this.pane.pointing, "point", () => this.pointMode(false));
    add(this.ui.drawerOpen, "drawer", () => { this.ui.drawerOpen = false; });
    add(this.headerMenu, "header-menu", () => { this.headerMenu = false; });
    add(this.agents.menu, "agent-menu", () => { this.agents.menu = null; });
    add(this.chatsUi.panel.menu, "chat-menu", () => { this.chatsUi.panel.menu = null; });
    add(this.accountOpen, "account-menu", () => { this.accountOpen = false; });
    add(this.lookEdit.open, "look", () => { this.lookEdit = { ...this.lookEdit, open: false }; });
    add(this.instructions, "instructions", () => { this.instructions = null; });
    add(this.emailSettings, "email", () => this.closeEmailSettings());
    add(this.feedback.open, "feedback", () => this.closeFeedback());
    add(this.mailPanel, "mail", () => this.closeMail());
    add(this.filesPanel.preview, "preview", () => this.closePreview());
    add(this.proofOpen, "proof", () => { this.proofOpen = null; });
    add(this.shareOpen, "share", () => this.closeShare());
    add(this.stepsOpen, "share-steps", () => { this.stepsOpen = null; });
    return layers;
  }
  private backStack = new BackStack(window.history, () => this.backLayers(),
    (key) => { if (key !== "browser" || this.wide || this.ui.destination !== "chats" || !this.bridge) return false; this.openSheet(); return true; });
  // all-tasks: a step back lands on an older entry, whose address may name the task shown before: the bar follows the screen.
  // A link's new address (#people, #task=) also comes with a popstate: it is left for its hashchange.
  private stopInstallWatch: (() => void) | null = null;
  private onPopState = () => { this.backStack.popped(); if (ownAddress()) this.syncTaskAddress(); };
  // retention-mails (Codex review): another example link in a tab already open changes only the address's fragment.
  private onHashAsk = () => {
    takeAsk(); if (this.bridge) void this.fillAsk();
    const people = takePeopleRoute();
    if (people) { this.peopleRoute = people; this.openPeopleRoute(); }
    // all-tasks: a new address (not Back or Forward to an entry already read) replaces a task route still waiting.
    if (!ownAddress()) { this.chatsUi.takeRoute(window.location.hash); markAddress(); }
  };
  // people-entry: the People view by its route: the list, or one person. Waits for the session when there is none yet.
  private peopleRoute: { rowId: string | null } | null = null;
  private openPeopleRoute() {
    const route = this.peopleRoute;
    if (!route || !this.bridge || this.bridge.runtime === null) return;
    this.peopleRoute = null;
    if (!this.tallisTools()) { this.selectDestination("chats"); return; }
    if (route.rowId) void this.openPerson(route.rowId);
    else this.selectDestination("people");
  }
  private endKeep() {
    if (this.keepTimer) clearTimeout(this.keepTimer);
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.keepTimer = null; this.watchTimer = null; this.keeping = false;
  }
  private leaveBrowser() {
    this.endKeep();
    this.pane = { ...this.pane, sheet: false };
    this.dropFrames();
  }

  // ---- phone-swipe: the swipe between the two screens ------------------------------------------------------
  // A swipe starts on the chat (anywhere but the composer while typing, or text being selected), on the browser's top
  // bar or on the bottom switch; never on the web page (its frame keeps its own touches) and never within 24 px of the
  // screen's sides (the phone's own back gesture). It locks to the first clear direction, so a scroll stays a scroll.
  private screenAt() { return this.drag ?? (this.pane.sheet ? 1 : 0); }
  private onTouchStart = (event: TouchEvent) => {
    if (this.wide || !this.bridge || !this.browserOffered() || event.touches.length !== 1 || this.ui.destination !== "chats") { this.touch = null; return; }
    const point = event.touches[0]!;
    if (point.clientX < EDGE_PX || point.clientX > window.innerWidth - EDGE_PX) { this.touch = null; return; }
    const target = event.target as Element | null;
    const area = target?.closest(".phone-switch") ? "switch" : target?.closest(".browser-head") ? "browser" : target?.closest(".work-area.phone .work-content") ? "chat" : null;
    if (!area || (area === "chat" && this.pane.sheet) || (area === "browser" && !this.pane.sheet)) { this.touch = null; return; }
    if (target?.closest("input, textarea, select, [contenteditable]") && (area !== "chat" || document.activeElement === target)) { this.touch = null; return; }
    if (String(window.getSelection?.() ?? "")) { this.touch = null; return; }
    this.touch = { x: point.clientX, y: point.clientY, t: performance.now(), from: this.pane.sheet ? 1 : 0, lock: null, area };
  };
  private onTouchMove = (event: TouchEvent) => {
    const touch = this.touch;
    if (!touch || event.touches.length !== 1) return;
    const point = event.touches[0]!;
    const dx = point.clientX - touch.x, dy = point.clientY - touch.y;
    if (touch.lock === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      touch.lock = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
    }
    if (touch.lock !== "x") return;
    event.preventDefault();
    this.hint = false;
    // Reduced motion (review f7): the screens stay still while the finger moves; only the end switches them.
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    this.dragged = Math.min(1, Math.max(0, touch.from - dx / window.innerWidth));
    this.drag = still ? touch.from : this.dragged;
    this.requestUpdate();
  };
  // A cancelled touch (the phone took it: a call, a system gesture) or a screen that became wide never switches (review f3).
  private onTouchCancel = () => { this.touch = null; if (this.drag !== null) { this.drag = null; this.requestUpdate(); } };
  private onTouchEnd = (event: TouchEvent) => {
    const touch = this.touch;
    this.touch = null;
    if (this.wide) { this.onTouchCancel(); return; }
    if (!touch || touch.lock !== "x" || this.drag === null) { if (this.drag !== null) { this.drag = null; this.requestUpdate(); } return; }
    const point = event.changedTouches[0];
    const dx = (point?.clientX ?? touch.x) - touch.x;
    const speed = Math.abs(dx) / Math.max(1, performance.now() - touch.t);
    const moved = Math.abs(this.dragged - touch.from);
    const toBrowser = touch.from === 0 ? (moved > SWIPE_SHARE || (speed > FLICK_PX_PER_MS && dx < 0)) : !(moved > SWIPE_SHARE || (speed > FLICK_PX_PER_MS && dx > 0));
    this.drag = null;
    if (toBrowser && !this.pane.sheet) this.openSheet();
    else if (!toBrowser && this.pane.sheet) this.closeSheet();
    else this.requestUpdate();
  };
  // The bottom switch: tap, or arrow keys between its two tabs (a tablist).
  private onSwitchKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    // Two tabs: an arrow always goes to the other one (it wraps); Home and End go to the first and the last.
    const browser = event.key === "End" ? true : event.key === "Home" ? false : !this.pane.sheet;
    if (browser) this.openSheet(); else this.closeSheet();
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`[data-screen-tab=${browser ? "browser" : "chat"}]`)?.focus());
  };
  // The one-time hint: the first time on a phone the chat slides a little and says where the browser is. Once per device;
  // storage that cannot be read or written shows it again next time and never breaks the page.
  // F7f (2026-11-05): it comes only where its row moves nothing: a chat that overflows and sits at its bottom (the
  // transcript follows its bottom as the row takes its space). Until then it is looked for again on each render; a visit
  // whose chat never overflows gets no hint, and is not counted as its one time.
  private maybeHint() {
    if (this.automationDeniedTask() || this.hintChecked || this.wide || !this.bridge || !this.siteSeen) return;   // first-minute: no hint before a site
    if (!this.atOverflowingBottom()) return;
    this.hintChecked = true;
    let seen = false;
    try { seen = globalThis.localStorage?.getItem(HINT_KEY) === "seen"; } catch { seen = false; }
    if (seen) return;
    try { globalThis.localStorage?.setItem(HINT_KEY, "seen"); } catch { /* this visit only */ }
    this.hint = true; this.hintFaded = false; this.requestUpdate();
    // After its moment the row goes when the chat still sits at its bottom (the scroller keeps the last message still);
    // read higher up, its words fade and the row waits for the bottom or a send (F7d).
    setTimeout(() => {
      if (!this.hint) return;
      if (this.atOverflowingBottom()) this.hint = false; else this.hintFaded = true;
      this.requestUpdate();
    }, HINT_MS);
  }
  private atOverflowingBottom() {
    const log = this.querySelector<HTMLElement>(".transcript");
    return Boolean(log) && this.ui.followed && log!.scrollHeight > log!.clientHeight + 1 && log!.scrollHeight - log!.scrollTop - log!.clientHeight < 2;
  }
  // A dot on Browser while Tallis works there or waits for the customer; ui-small-3 (DT4): with one word ("Live"), and
  // "Tallis is working here" for a screen reader. ui-small-4 (US1): the run's last picture (watching) counts only while a
  // run goes, so the dot goes with the done answer, not when the person's own view loads 5-15 s later. US2: a Browser
  // never opened here says Live too, while the cell's tabs say a job drives one.
  // v1c novice: while the person holds a paused browser its screen-reader words say so ("Tallis is working here" was wrong).
  private browserAttention() {
    return this.driven || (shownMode(this.pane) === "watching" && this.chats.running) || this.tabsDriven || Boolean(this.openHelp()) || this.chats.paused !== null || this.pane.pausing;
  }
  // ui-small-4 (US2, Jev 0.98: the cell's word, not "a job runs", as a research job never touches the browser): while a
  // job runs on a phone and no live view shows, one look at the tabs every 3 s.
  private tabsDriven = false;
  private drivenTimer: ReturnType<typeof setTimeout> | null = null;
  private drivenGen = 0;
  private drivenLooking = false;
  private drivenNeeded() { return this.bridge !== null && !this.wide && this.chats.running && shownMode(this.pane) === "closed"; }
  private stopDriven() {
    this.drivenGen += 1; if (this.drivenTimer) clearTimeout(this.drivenTimer); this.drivenTimer = null; this.drivenLooking = false;
    if (this.tabsDriven) { this.tabsDriven = false; this.requestUpdate(); }
  }
  private watchDriven(delay = 0) {
    if (!this.drivenNeeded()) { this.stopDriven(); return; }
    if (this.drivenTimer) clearTimeout(this.drivenTimer);
    this.drivenLooking = false;
    const gen = ++this.drivenGen;
    this.drivenTimer = setTimeout(async () => {
      this.drivenTimer = null;
      const bridge = this.bridge;
      if (gen !== this.drivenGen || !bridge) return;
      if (!this.drivenNeeded()) { this.stopDriven(); return; }
      if (document.visibilityState === "visible") {
        this.drivenLooking = true;
        try {
          const { tabs } = await bridge.browserTabs();
          if (gen !== this.drivenGen || bridge !== this.bridge) return;
          const driven = this.drivenNeeded() && tabs.some((tab) => tab.driven === true);
          if (driven !== this.tabsDriven) { this.tabsDriven = driven; this.requestUpdate(); }
        } catch { /* the next look */ } finally { if (gen === this.drivenGen) this.drivenLooking = false; }
      }
      if (gen === this.drivenGen) this.watchDriven(3000);
    }, delay);
  }
  private renderSwitch() {
    if (this.wide || this.ui.destination !== "chats" || !this.browserOffered()) return nothing;
    const onBrowser = this.pane.sheet;
    const tab = (id: "chat" | "browser", label: string, selected: boolean, dot = false) => html`<button role="tab" class="phone-tab" id=${`screen-tab-${id}`} data-screen-tab=${id}
      aria-selected=${selected ? "true" : "false"} aria-controls=${id === "chat" ? "screen-chat" : "screen-browser"} tabindex=${selected ? "0" : "-1"}
      @click=${() => { if (id === "browser") this.openSheet(); else this.closeSheet(); }}>${label}${dot ? html`<span class="phone-dot" data-browser-dot aria-hidden="true"></span><span class="phone-live" data-browser-live aria-hidden="true">${t("shell.switch.live")}</span><span class="sr-only" data-browser-sr>${this.chats.paused !== null && !this.driven && !this.pane.pausing ? t("browser.status.paused") : t("shell.switch.working")}</span>` : nothing}</button>`;
    return html`<div class="phone-switch" role="tablist" aria-label=${t("shell.switch.screens")} @keydown=${this.onSwitchKey}>
      <span class="phone-marker" aria-hidden="true"></span>${tab("chat", t("shell.switch.chat"), !onBrowser)}${tab("browser", t("shell.switch.browser"), onBrowser, this.browserAttention())}</div>`;
  }

  useHere() { this.driven = false; this.takeHere = this.pane.elsewhere; this.pane = { ...this.pane, moved: false, elsewhere: false, note: "" }; this.syncPane(); this.requestUpdate(); }
  retryPane() { this.pane = { ...this.pane, note: "", moved: false }; this.syncPane(); this.requestUpdate(); }

  // The tabs and the address line, read while the customer's own browser shows and the tab is visible.
  private stopTabs() { this.tabsGen += 1; if (this.tabsTimer) clearTimeout(this.tabsTimer); this.tabsTimer = null; }
  private pollTabs(delay = 0) {
    this.stopTabs();
    const gen = this.tabsGen;
    this.tabsTimer = setTimeout(async () => {
      const bridge = this.bridge;
      if (gen !== this.tabsGen || !bridge || shownMode(this.pane) === "closed") return;
      if (document.visibilityState === "visible") {
        try {
          // agent-browsers: the cell is told once which agent this chat looks at; its tab then shows on the live screen.
          const agentId = this.chats.selected;
          const chatId = this.chats.selectedChat;
          const viewKey = this.chats.currentKey;
          let view;
          if (this.toldView !== viewKey) {
            view = await bridge.browserView(agentId, chatId);
            if (gen !== this.tabsGen || this.chats.currentKey !== viewKey) return;
            this.toldView = viewKey;
          } else view = await bridge.browserTabs();
          if (gen !== this.tabsGen || this.chats.currentKey !== viewKey) return;
          this.pane = { ...this.pane, tabs: view.tabs, canAct: view.canAct, held: view.held ?? null }; this.requestUpdate();
          if (this.siteToOpen && view.canAct) void this.goToSite();
          else if (this.siteToOpen && this.driven) this.siteToOpen = null;   // Codex review: a run has it; no later surprise
        } catch { /* the next read */ }
      }
      if (gen === this.tabsGen) this.pollTabs(2000);
    }, delay);
  }
  // polish-small item 5: "Open shop.example" under an end report opens the customer's own live screen (as Sign in does)
  // and goes to the site once the screen is theirs. A run driving the browser keeps it: the pane watches and the wish
  // is dropped, as it is when the browser closes or 15 s pass, so it never goes there later by surprise (Codex review).
  private siteToOpen: { url: string; until: number } | null = null;
  openSiteLive(site: string) {
    if (!this.bridge) return;
    // main-green: a run that started since the last one ended drives the browser before its pane is refused (409); the
    // chat's own state says so at once.
    const driving = this.driven || (this.chats.running && !this.openHelp() && !this.chats.paused);
    this.siteToOpen = driving ? null : { url: `https://${site}/`, until: Date.now() + 15_000 };
    if (this.wide) {
      this.openPaneFor("use");
      this.pane = { ...this.pane, moved: false, note: "" };
      this.syncPane();
    } else this.openSheet();
    if (this.pane.canAct) void this.goToSite();
    this.requestUpdate();
  }
  private async goToSite() {
    const wish = this.siteToOpen;
    this.siteToOpen = null;
    if (wish && Date.now() <= wish.until) await this.navigate({ action: "go", url: wish.url });
  }
  private async navigate(request: BrowserNavRequest) {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge || !this.pane.canAct || (!this.wide && !this.pane.sheet)) return;
    try {
      const view = await bridge.browserNav(request);
      this.pane = { ...this.pane, tabs: view.tabs, canAct: view.canAct, held: view.held ?? null, address: null };
      this.readyFrame("using")?.contentWindow?.postMessage({ source: "tallis-chat", type: "focus" }, window.location.origin);
    } catch (error: any) {
      if (error?.name !== "AbortError") notify(tabError(error instanceof ApiError ? error.code : null));
    } finally { this.requestUpdate(); this.pollTabs(800); }
  }
  private paste(text: string) {
    if (!this.wide && !this.pane.sheet) return;          // nothing reaches a browser that is not shown (review f1)
    const frame = this.readyFrame("using");
    if (text && frame) frame.contentWindow?.postMessage({ source: "tallis-chat", type: "paste", text }, window.location.origin);
    // live-paste: the keys go back to the page (the next key after a password is often Enter).
    if (text && frame && this.wide) frame.focus();
    this.pane = { ...this.pane, pasting: false }; this.requestUpdate();
  }
  // live-paste: Paste types what was copied in one tap. A browser that refuses its clipboard here (or asks and is told
  // no) opens the Paste line instead, which says how in its one short placeholder.
  // Review (Codex) 4: one read at a time, and a read the customer moved on from (closed Paste, another frame) types nothing.
  private pasteRead = 0;
  private async pasteOpen(open: boolean) {
    const read = ++this.pasteRead;
    if (!open) { this.pane = { ...this.pane, pasting: false }; this.requestUpdate(); return; }
    const frame = this.readyFrame("using");
    let text = "";
    try { text = (await navigator.clipboard?.readText?.()) ?? ""; } catch { /* refused or not offered: the Paste line */ }
    if (read !== this.pasteRead || this.readyFrame("using") !== frame) return;
    if (text && text.length <= 4096) { this.paste(text); return; }
    this.pane = { ...this.pane, pasting: true }; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("[data-paste] input")?.focus());
  }
  // magic-link (SH5): Paste link reads what was copied (the person's own tap) and gives a link to the cell, which opens
  // it in the waiting tab only on that page's own site. A browser that refuses its clipboard, or a copy that is not a
  // link, opens one box to paste it into. One read at a time; a read the person moved on from opens nothing.
  private linkRead = 0;
  private async pasteLink() {
    const read = ++this.linkRead;
    // Codex review: a read that ends after the screen changed (another live screen, the page left the mail wait) opens nothing.
    const frame = this.readyFrame("using");
    let text = "";
    try { text = (await navigator.clipboard?.readText?.()) ?? ""; } catch { /* refused or not offered: the box */ }
    if (read !== this.linkRead || !this.liveMail || !frame || this.readyFrame("using") !== frame) return;
    if (/^\s*https?:\/\/\S+\s*$/i.test(text)) { await this.openLink(text); return; }
    this.mailLink = { open: true, busy: false, note: "" }; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("[data-link-form] input")?.focus());
  }
  private async openLink(text: string) {
    const bridge = this.bridge;
    if (!bridge || this.mailLink.busy || !this.helpOnPage() || !this.liveMail) return;
    this.mailLink = { ...this.mailLink, busy: true, note: "" }; this.requestUpdate();
    try {
      const view = await bridge.browserLink(text.trim());
      this.pane = { ...this.pane, tabs: view.tabs, canAct: view.canAct, held: view.held ?? null };
      // The page is on its way elsewhere: the mail line rests a few seconds, then shows again if the page still waits
      // (the screen only tells a change, so liveMail itself stays as the page last said).
      this.mailLink = { open: false, busy: false, note: "" };
      this.mailRest = Date.now() + MAIL_REST_MS;
      setTimeout(() => this.requestUpdate(), MAIL_REST_MS + 50);
    } catch (error) {
      this.mailLink = { open: this.mailLink.open, busy: false, note: errorWords(error, t("browser.link.failed")) };
    } finally { this.requestUpdate(); this.pollTabs(800); }
  }
  // A click on the browser while Tallis uses it: the agent stops at its next safe step (a send already going finishes
  // first) and the browser becomes the customer's; the click itself is not replayed (the page may have changed).
  // first-login (Jev shield_tap, 0.97): on a touch screen a tap on the picture pauses nothing (a stray tap paused the run on
  // a tablet and left "Tallis is paused" to undo); one line says Take over does it. A mouse click still takes over.
  private shieldHint = false;
  private shieldHintTimer: ReturnType<typeof setTimeout> | null = null;
  private shieldTap() {
    if (this.nativeScheduleActive() || window.matchMedia?.(TOUCH_QUERY).matches === true) {
      // The verifier (fresh context): a toast covered the send button on a tablet; the line sits in the pane, under Take over.
      this.shieldHint = true; this.requestUpdate();
      if (this.shieldHintTimer) clearTimeout(this.shieldHintTimer);
      // item 4b novice: the line carries its own Take over now (the pane's button went with the bare toolbar), so it stays
      // long enough to read and tap.
      this.shieldHintTimer = setTimeout(() => { this.shieldHint = false; this.requestUpdate(); }, 10_000);
      return;
    }
    void this.stageClick();
  }
  private async stageClick(): Promise<boolean> {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge || this.pane.pausing) return false;
    if (this.nativeScheduleActive()) { this.shieldTap(); return false; }
    this.pane = { ...this.pane, pausing: true }; this.requestUpdate();
    if (this.pausingTimer) clearTimeout(this.pausingTimer);
    this.pausingTimer = setTimeout(() => {
      if (!this.pane.pausing) return;
      this.endPausing();
      notify(t("shell.pause.notYet"));
      this.requestUpdate();
    }, 30_000);
    try {
      const answer = await bridge.pause();
      if (answer.state === "paused") { this.endPausing(); this.driven = false; this.syncPane(); return true; }
      return false;
    } catch (error: any) {
      this.endPausing();
      const card = this.chats.openCard();
      notify(error instanceof ApiError && error.code === "nothing_to_pause"
        ? (card ? "" : t("shell.pause.finishing"))
        : this.failure(error, t("shell.pause.failed")));
      return false;
    } finally { this.requestUpdate(); }
  }
  // point-at-page: Point on (the next click on the page picks a part of it, and never reaches the page) or off.
  private pointMode(on: boolean) {
    if (!this.tallisTools()) return;
    this.pointAsk += 1;
    this.pane = { ...this.pane, pointing: on && shownMode(this.pane) === "using" }; this.requestUpdate();
    if (this.pane.pointing) void this.updateComplete.then(() => (this.renderRoot.querySelector("[data-point-layer]") as HTMLElement | null)?.focus());
  }
  private async pointAt(x: number, y: number, width: number, height: number) {
    if (!this.tallisTools()) return;
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge || this.pointBusy) return;
    this.pointBusy = true;
    const ask = ++this.pointAsk;
    this.pane = { ...this.pane, pointing: false }; this.requestUpdate();
    try {
      const point = await bridge.point(x, y, width, height);
      if (ask !== this.pointAsk) return;   // cancelled meanwhile
      this.point = point;
      this.pane = { ...this.pane, mark: { x, y } };
    } catch (error: any) {
      if (ask === this.pointAsk) notify(this.failure(error, t("shell.point.failed")));
    } finally { this.pointBusy = false; this.requestUpdate(); }
  }
  private clearPoint() { this.pointAsk += 1; this.point = null; this.pane = { ...this.pane, mark: null }; this.requestUpdate(); }
  // A point is for the page it was made on: when the tab in front shows another page (or another tab), it goes.
  protected willUpdate() {
    if (this.saved !== null && this.saved !== this.chats.currentKey) this.saved = null;
    if (this.pane.pointing && shownMode(this.pane) !== "using") this.pane = { ...this.pane, pointing: false };
    // drawer-2 (verifier-6): the phone drawer closed any way (outside tap, Back, a place) takes its account menu with
    // it; left open, it covered the Settings button when the drawer came back.
    if (this.phone && !this.ui.drawerOpen && this.accountOpen) this.accountOpen = false;
    if (!this.point) return;
    const front = this.pane.tabs.find((tab) => tab.active);
    const same = (a: string, b: string) => a.split("#")[0] === b.split("#")[0];
    if (front && !same(front.url, this.point.url)) {
      this.point = null; this.pane = { ...this.pane, mark: null };
    }
  }
  private endPausing() {
    if (this.pausingTimer) clearTimeout(this.pausingTimer);
    this.pausingTimer = null;
    if (this.pane.pausing) this.pane = { ...this.pane, pausing: false };
  }
  // The "Let Tallis continue" pill: the cell takes the browser back (this view ends and shows the run).
  // b31: the paused card's Stop: the hold ends, nothing runs; the card closes when the cell says so (customer_resumed).
  private async stopHold(pauseId: string) {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge) return;
    try { await bridge.stopHold(pauseId); }
    catch (error: any) { notify(this.failure(error, t("shell.continue.failed"))); }
    finally { this.requestUpdate(); }
  }
  private async continueRun(pauseId?: string) {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge) return;
    try { await bridge.resume(pauseId); }
    catch (error: any) { notify(this.failure(error, t("shell.continue.failed"))); }
    finally { this.requestUpdate(); }
  }

  // ---- 7e: the welcome, the cards and the chips ---------------------------------------------------
  // A cell without memory (503) or an old cell (404) shows the chat as before: no welcome, no cards.
  // blank-slate OM5: chat_opened in the cell's log (ids only), for "first job within 60 s" in the digest.
  private hiddenAt = 0;
  // Codex review P2: a reload is not a new opening; the last time this device showed the chat is kept (a per-device
  // convenience: without storage, every load counts).
  // Cached on ordinary renders; only explicit revisits or a recovered connection refresh it.
  private checkSavedCheckpoint(refresh = false) {
    if (!this.tallisTools() || this.ui.destination !== "chats") return;
    const lastSavedEnd = [...this.chat.rows].reverse().find(row => row.kind === "run_ended" || row.kind === "customer");
    if (lastSavedEnd?.kind === "run_ended" && !this.chat.running && !this.chat.stop
      && (lastSavedEnd.state === "stopped" || lastSavedEnd.state === "not_done") && lastSavedEnd.outward !== "unknown") {
      const jobId = this.chat.jobOf(lastSavedEnd.runId);
      if (jobId) void this.savedRecovery.check({ runId:lastSavedEnd.runId, jobId, agentId:this.chats.selected, chatId:this.chats.selectedChat },refresh);
    }
  }
  private chatOpened(onLoad = false) {
    const bridge = this.bridge;
    if (!bridge) return;
    const last = onLoad ? lastShownAt() : 0;
    noteShown();
    if (last && Date.now() - last <= OPENED_AWAY_MS) return;
    void bridge.chatOpened(this.chats.selected, this.chats.selectedChat).catch(() => { /* a count only */ });
  }
  private async startOnboarding(bridge: TallisBridge) {
    try {
      const settings = await bridge.suggestionSettings();
      if (bridge !== this.bridge) return;
      this.suggestionsOn = settings.on;
      // Runs replayed before the setting was known get their chips now (review f5).
      this.scheduleChips();
    } catch { /* no suggestions */ }
    try {
      const view = await bridge.onboarding();
      if (bridge !== this.bridge) return;
      const draft = await WelcomeDraft.open(this.session);
      if (bridge !== this.bridge) return;
      this.welcomeDraft = draft;
      // RC1: only resume a questionnaire the person explicitly opened; first visits go straight to chat.
      if (view.state === "new") this.welcome = draft?.restore() ?? null;
      else draft?.clear();
      if (!this.welcome) await this.loadCards();
    } catch { /* no welcome */ }
    this.requestUpdate();
    if (bridge === this.bridge) await this.fillAsk();
    if (bridge === this.bridge) this.openPeopleRoute();
  }
  // retention-mails: a nudge mail's job in the box once the chat is signed in, its first [placeholder] selected; never sent.
  private async fillAsk() {
    if (this.ui.draft.trim()) return;
    const ask = takenAsk();
    if (!ask) return;
    this.ui.draft = ask; this.requestUpdate();
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
    if (!box) return;
    box.value = this.ui.draft; box.focus();
    const range = firstPlaceholder(box.value) ?? [box.value.length, box.value.length];
    box.setSelectionRange(range[0], range[1]);
  }
  async loadCards() {
    const bridge = this.bridge; const gen = this.suggestionsGen;
    const current = () => bridge === this.bridge && gen === this.suggestionsGen && this.suggestionsOn;
    if (!bridge || !this.suggestionsOn) { this.cards = []; return; }
    try { const cards = await bridge.suggestions("empty"); if (current()) this.cards = cards; }
    catch { if (current()) this.cards = []; }
    finally { this.requestUpdate(); }
  }
  // The chips of the latest two finished runs (a replayed history asks for no more), each once, by run id.
  private scheduleChips() {
    if (this.chipsTimer) return;
    this.chipsTimer = setTimeout(() => {
      this.chipsTimer = null;
      const bridge = this.bridge; const gen = this.suggestionsGen;
      if (!bridge || !this.suggestionsOn) return;
      const done = this.chats.all().flatMap((state) => state.rows.filter((row): row is Extract<ChatRow, { kind: "run_ended" }> => row.kind === "run_ended" && row.state === "done").slice(-2));
      for (const row of done) {
        if (this.chipsAsked.has(row.runId)) continue;
        this.chipsAsked.add(row.runId);
        void bridge.suggestions("after_run", row.runId).then((chips) => {
          if (bridge !== this.bridge || gen !== this.suggestionsGen || !this.suggestionsOn || !chips.length) return;
          this.chips.set(row.runId, chips.slice(0, 2)); this.requestUpdate();
        }).catch(() => { if (bridge === this.bridge) this.chipsAsked.delete(row.runId); });
      }
    }, 60);
  }



  async useSuggestion(card: Suggestion, start = false) {
    const bridge = this.bridge;
    if (!bridge) return;
    if (card.kind === "profile") { void bridge.tappedSuggestion(card.id).catch(() => {}); await this.reopenWelcome(0); return; }
    if (card.prefill === null) { void bridge.tappedSuggestion(card.id).catch(() => {}); return; }
    if (start && !firstPlaceholder(card.prefill) && !this.sending) {
      // The tap is noted first, so the cell links it to the job it starts (starter_tapped); a failed count never stops it.
      const key = this.chats.currentKey;
      await bridge.tappedSuggestion(card.id).catch(() => { /* counts only */ });
      // Codex review P1: she moved to another chat meanwhile: the job is not started there.
      if (bridge !== this.bridge || this.chats.currentKey !== key) return;
      this.ideasOpen = false;
      await this.send(card.prefill);
      return;
    }
    void bridge.tappedSuggestion(card.id).catch(() => { /* counts only */ });
    this.ui.draft = card.prefill; this.ideasOpen = false; this.requestUpdate();
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
    if (!box) return;
    box.value = this.ui.draft;
    fitBox(box, true);
    // ui-simplify: a request with no [blank] (a ready chip) is whole: Send has the focus, one tap away.
    const ready = firstPlaceholder(card.prefill) === null;
    if (ready) { this.querySelector<HTMLButtonElement>("[data-testid=chat-send]")?.focus(); return; }
    box.focus();
    const range = firstPlaceholder(box.value) ?? [box.value.length, box.value.length];
    box.setSelectionRange(range[0], range[1]);
  }
  async notNow(card: Suggestion, scope: "today" | "kind") {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      await bridge.dismissSuggestion(card.id, scope);
      if (scope === "today") this.cards = this.cards.filter((c) => c.id !== card.id);
      else for (const [runId, list] of this.chips) this.chips.set(runId, list.filter((c) => c.kind !== card.kind));
    } catch (error: any) { notify(this.failure(error, t("shell.notSavedTryAgain"))); }
    finally { this.requestUpdate(); }
  }
  toggleIdeas() { this.ideasOpen = !this.ideasOpen; this.requestUpdate(); if (this.ideasOpen) void this.loadCards(); }
  private welcomeField(field: WelcomeField, text: string) { if (this.welcome) { this.welcome[field] = text; this.welcomeDraft?.save(this.welcome); this.requestUpdate(); } }
  // Next with an empty answer is a skip. After the last question the answers go in one request.
  private welcomeNext(skip: boolean) {
    const w = this.welcome;
    if (!w || w.busy) return;
    const question = WELCOME_QUESTIONS[w.step];
    if (!question) return;
    if (skip) w[question.field] = "";
    if (!w[question.field].trim()) w.skipped.add(question.field);
    w.step += 1; w.error = ""; this.welcomeDraft?.save(w);
    if (w.step >= WELCOME_QUESTIONS.length) void this.finishWelcome(); else this.requestUpdate();
  }
  // QA8: a request was sent, so the welcome ("It becomes your first request") goes at once, here and in every new chat.
  // Its answers so far are kept (none: skipped); nothing goes back in the box. One render, for the cards (a recording
  // pays for each render).
  private dropWelcome() {
    const w = this.welcome; const bridge = this.bridge;
    if (!w || w.busy || !bridge) return;
    const answers = Object.fromEntries((["role", "target", "place", "helpWith"] as const).map((field) => [field, w[field].trim()]).filter(([, text]) => text));
    this.welcome = null;
    void bridge.answerOnboarding(Object.keys(answers).length ? answers : { skip: true }).then(() => this.loadCards(), () => { /* asked again next visit */ });
  }
  private async finishWelcome(skipAll = false) {
    const w = this.welcome; const bridge = this.bridge;
    if (!w || !bridge || w.busy) return;
    const answers = Object.fromEntries((["role", "target", "place", "helpWith"] as const).map((field) => [field, w[field].trim()]).filter(([, text]) => text));

    const none = Object.keys(answers).length === 0;
    const where = this.chats.currentKey;   // QA12 (Codex): the chat it was saved in, not the one shown when the answer comes
    w.busy = true; w.error = ""; this.requestUpdate();
    try {
      const result = await bridge.answerOnboarding(none ? { skip: true } : answers);
      if (bridge !== this.bridge) return;
      this.welcomeDraft?.clear();
      this.welcome = null; this.saved = none ? null : where;
      if (!none) void this.loadMission(bridge);
      await this.loadCards();
      // blank-slate OM3 (mockup A): her starters are the first jobs and the box stays empty; with no card to show, the
      // first job from her answers goes in the box as before.
      if (result.firstPrefill && !this.ui.draft.trim() && !this.cards.length) {
        this.ui.draft = result.firstPrefill; this.requestUpdate();
        await this.updateComplete;
        const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
        if (box) { box.value = this.ui.draft; box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
      }
    } catch (error: any) {
      if (this.welcome === w) { w.busy = false; if (!skipAll) w.step = WELCOME_QUESTIONS.length - 1; w.error = this.failure(error, t("shell.welcome.notSaved")); }
    } finally { this.requestUpdate(); }
  }
  // lane onboarding-mission: Agent 1's job as the welcome wrote it. The cell's model may rewrite it a few seconds later
  // (cell/server/mission.mjs), so it is read again a few times until it changes, while the customer has not touched it.
  private async loadMission(bridge: TallisBridge, waits = [0, 2500, 5000, 8000, 15000]) {
    const gen = ++this.missionGen;
    let first: string | null = null;
    for (const wait of waits) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (bridge !== this.bridge || gen !== this.missionGen || this.mission?.editing || this.mission?.busy) return;
      let job = "";
      try { job = (await bridge.agents()).find((agent) => agent.id === FIRST_AGENT)?.job ?? ""; } catch { return; }
      if (bridge !== this.bridge || gen !== this.missionGen || this.mission?.editing || this.mission?.busy) return;
      if (first === null) {
        if (!job) continue;   // the cell was still starting: it writes the job once it is ready
        first = job;
        this.mission = { agentId: FIRST_AGENT, text: job, editing: false, draft: "", busy: false, error: "" }; this.agentJob(FIRST_AGENT, job); this.requestUpdate();
      } else if (job !== first) {
        if (this.mission && !this.mission.editing) { this.mission.text = job; this.agentJob(FIRST_AGENT, job); this.requestUpdate(); }
        return;
      }
    }
  }
  // task-first + onboarding-mission: the new-task screen's mission is the selected agent's job; `this.mission` holds it
  // while it is edited or was just written by the welcome (it may still change to the model's line).
  private missionView(): MissionState | null {
    const agentId = this.chats.selected;
    if (this.mission?.agentId === agentId) return this.mission;
    const job = this.agents.list.find((agent) => agent.id === agentId)?.job ?? "";
    return job ? { agentId, text: job, editing: false, draft: "", busy: false, error: "" } : null;
  }
  // The agent list keeps the job too (the Instructions screen and the next new task read it from there).
  private agentJob(agentId: string, job: string) { this.agents.list = this.agents.list.map((agent) => (agent.id === agentId ? { ...agent, job } : agent)); }
  private async editMission() {
    if (!this.mission || this.mission.agentId !== this.chats.selected) this.mission = this.missionView();
    const m = this.mission;
    if (!m || m.busy) return;
    m.editing = true; m.draft = m.text; m.error = ""; this.requestUpdate();
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>("[data-mission-input]");
    if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }
  private async saveMission() {
    const m = this.mission; const bridge = this.bridge;
    if (!m || !bridge || m.busy) return;
    const job = m.draft.trim();
    if (!job) return;
    m.busy = true; m.error = ""; this.requestUpdate();
    try {
      const view = await bridge.configureAgent(m.agentId, { job });
      if (this.mission !== m) return;
      m.text = view.job ?? job; m.editing = false;
      this.agents.list = this.agents.list.map((agent) => (agent.id === view.id ? view : agent));
    } catch (error: any) { if (this.mission === m) m.error = this.failure(error, t("mission.notSaved")); }
    finally { m.busy = false; this.requestUpdate(); }
  }

  // The Memory view, or the profile card: the welcome again, with the answers given before.
  async reopenWelcome(step = 0) {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      await bridge.answerOnboarding({ reopen: true });
      const w = newWelcome(step);
      for (const item of this.memoryLoad.data) {
        const field = ({ "profile.role": "role", "profile.target": "target", "profile.place": "place", "profile.helpWith": "helpWith" } as const)[item.key ?? ""  as "profile.role"];
        if (field) w[field] = item.text;
      }
      this.welcomeDraft?.save(w);
      this.welcome = w; this.saved = null; this.ui.destination = "chats"; this.requestUpdate();
      await this.updateComplete;
      this.querySelector<HTMLInputElement>("[data-welcome-input]")?.focus();
    } catch (error: any) { notify(this.failure(error, t("shell.welcome.notOpened"))); this.requestUpdate(); }
  }

  // ---- files lane: the Files tab, file chips and attachments -------------------------------------------
  private resetFiles() {
    this.resetProofs();
    this.filesGen += 1; this.previewGen += 1;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    for (const url of this.filesPanel.thumbs.values()) URL.revokeObjectURL(url);
    if (this.filesPanel.preview?.url) URL.revokeObjectURL(this.filesPanel.preview.url);
    this.filesLoad = emptyLoad<FilesList | null>(null); this.filesPanel = newFilesPanel(); this.attachments = [];
  }
  async loadFiles() {
    const bridge = this.bridge;
    if (!bridge) return;
    const gen = ++this.filesGen;
    const panel = this.filesPanel;
    this.filesLoad = loadingLoad(this.filesLoad); this.requestUpdate();
    try {
      const list = await bridge.files(filesQuery(panel.filter, panel.query));
      if (gen !== this.filesGen || bridge !== this.bridge) return;
      this.filesLoad = settledLoad<FilesList | null>(list, list.files.length === 0);
      void this.loadThumbs(bridge, list.files);
    } catch (error: any) { if (gen === this.filesGen) this.filesLoad = failedLoad(this.filesLoad, error); }
    finally { if (gen === this.filesGen) this.requestUpdate(); }
  }
  // Small images get a thumbnail (fetched once, kept until the session ends or the file is deleted).
  private async loadThumbs(bridge: TallisBridge, files: readonly FileView[]) {
    const panel = this.filesPanel;
    for (const file of files.filter((f) => PREVIEW_IMAGE_TYPES.has(f.contentType) && f.bytes <= THUMB_MAX_BYTES && !panel.thumbs.has(f.fileId)).slice(0, 48)) {
      try {
        const blob = await bridge.fileBytes(file.fileId);
        if (bridge !== this.bridge || panel !== this.filesPanel) return;
        panel.thumbs.set(file.fileId, URL.createObjectURL(new Blob([blob], { type: file.contentType })));
        this.requestUpdate();
      } catch { /* the type icon stays */ }
    }
  }
  private async uploadFiles(list: FileList | File[] | null) {
    const bridge = this.bridge; const panel = this.filesPanel;
    const files = list ? Array.from(list) : [];
    if (!bridge || !files.length) return;
    panel.error = ""; panel.note = "";
    const failed: string[] = [];
    for (const file of files) {
      panel.uploading += 1; this.requestUpdate();
      try { await bridge.uploadFile(file); }
      catch (error: any) { failed.push(`${file.name}: ${this.failure(error, t("shell.files.notUploaded"))}`); }
      finally { panel.uploading -= 1; }
    }
    if (panel !== this.filesPanel) return;
    panel.error = failed.join(" ");
    if (files.length > failed.length) panel.note = t("shell.files.uploaded", files.length - failed.length);
    await this.loadFiles();
  }
  // Opens a file over the current view: an image or text in place, a PDF in a new tab, anything else downloads.
  private proofSrc(proofId: string): string | null {
    if (this.proofPics.has(proofId)) return this.proofPics.get(proofId) ?? null;
    this.proofPics.set(proofId, null);
    const bridge = this.bridge;
    // Codex review: a picture that arrives after the session changed is dropped, never shown to the next session.
    const gen = this.proofGen;
    if (bridge) void bridge.proofImage(proofId).then((blob) => {
      if (gen !== this.proofGen || this.bridge !== bridge) return;
      this.proofPics.set(proofId, URL.createObjectURL(blob)); this.requestUpdate();
    }).catch(() => {});
    return null;
  }
  private resetProofs() {
    this.proofGen += 1;
    for (const url of this.proofPics.values()) if (url) URL.revokeObjectURL(url);
    this.proofPics = new Map(); this.proofOpen = null;
  }
  async openFile(file: FileRef) {
    const bridge = this.bridge;
    if (!bridge) return;
    const gen = ++this.previewGen;
    const pdf = file.contentType === "application/pdf";
    // The tab opens on the tap itself (a tab opened after an await is often blocked).
    const tab = pdf && this.wide ? window.open("", "_blank") : null;
    this.releasePreview();
    this.filesPanel.preview = { file, url: null, text: null, cut: false, loading: true, error: "" }; this.requestUpdate();
    try {
      const blob = await bridge.fileBytes(file.fileId);
      if (gen !== this.previewGen) return;
      if (pdf && tab) {
        const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
        tab.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      this.filesPanel.preview = { file, ...(await previewOf(file, blob)), loading: false, error: "" };
    } catch (error: any) {
      tab?.close();
      if (gen !== this.previewGen) return;
      const gone = error instanceof ApiError && error.status === 404;
      this.filesPanel.preview = { file, url: null, text: null, cut: false, loading: false, error: gone ? t("shell.files.deleted") : this.failure(error, t("shell.files.notOpened")) };
    } finally { if (gen === this.previewGen) this.requestUpdate(); }
  }
  private releasePreview() {
    const preview = this.filesPanel.preview;
    if (!preview?.url) return;
    const url = preview.url;
    // A PDF opened from the fallback link gets the same handoff window as the automatic tab.
    if (preview.file.contentType === "application/pdf") setTimeout(() => URL.revokeObjectURL(url), 60_000);
    else URL.revokeObjectURL(url);
  }
  private closePreview() {
    this.previewGen += 1;
    this.releasePreview();
    this.filesPanel.preview = null; this.requestUpdate();
  }
  // A download is the bytes as a Blob of no particular type, saved under the file's name: never opened as a page.
  async downloadFile(file: FileRef) {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      const blob = await bridge.fileBytes(file.fileId);
      const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = url; link.download = file.name; link.rel = "noopener";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      this.noteKept("downloaded", { fileId: file.fileId });   // outcome-signals: the cell counts only files a job made
    } catch (error: any) { notify(this.failure(error, t("shell.files.notDownloaded"))); this.requestUpdate(); }
  }
  // docs-out lane: Share hands the file to the phone's share sheet (a download where there is none). The bytes are read
  // from pointerdown on and kept for the last few files, so a second tap shares at once if the first lost its activation;
  // any change in Files (a delete, a rename) forgets them (Codex review 3).
  private shared = new Map<string, Promise<globalThis.File>>();
  private shareBytes(file: FileRef): Promise<globalThis.File> | null {
    const bridge = this.bridge;
    if (!bridge) return null;
    let bytes = this.shared.get(file.fileId);
    if (!bytes) {
      bytes = bridge.fileBytes(file.fileId).then((blob) => new globalThis.File([blob], file.name, { type: file.contentType }));
      bytes.catch(() => this.shared.delete(file.fileId));
      this.shared.set(file.fileId, bytes);
      if (this.shared.size > 4) this.shared.delete(this.shared.keys().next().value!);
    }
    return bytes;
  }
  async shareFile(file: FileRef) {
    const notify = this.noticeWriter();
    if (!canShareFiles()) { void this.downloadFile(file); return; }
    try {
      const bytes = await this.shareBytes(file);
      if (bytes) { await navigator.share({ files: [bytes], title: file.name }); this.noteKept("shared", { fileId: file.fileId }); }
    } catch (error: any) {
      if (error?.name === "AbortError") return;
      const gone = error instanceof ApiError && error.status === 404;
      notify(gone ? t("files.gone") : error?.name === "NotAllowedError" ? t("files.tapShareAgain") : this.failure(error, t("files.notShared")));
      this.requestUpdate();
    }
  }
  private async filesChange(key: string, work: () => Promise<unknown>, fallback: string, after?: () => void) {
    const panel = this.filesPanel;
    panel.pending = key; panel.error = ""; panel.note = ""; this.shared.clear(); this.requestUpdate();
    try { await work(); after?.(); }
    catch (error: any) { panel.error = this.failure(error, fallback); }
    finally { panel.pending = null; await this.loadFiles(); }
  }
  private filesActions() {
    const panel = this.filesPanel; const bridge = this.bridge!;
    return {
      retry: () => { void this.loadFiles(); },
      search: (text: string) => {
        panel.query = text; this.requestUpdate();
        if (this.searchTimer) clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => { this.searchTimer = null; void this.loadFiles(); }, 250);
      },
      filter: (filter: FilesFilter) => { panel.filter = filter; if (filter === "") panel.more = false; void this.loadFiles(); },
      more: () => { panel.more = true; this.requestUpdate(); },
      upload: (files: FileList | File[] | null) => { void this.uploadFiles(files); },
      setDragging: (on: boolean) => { panel.dragging = on; this.requestUpdate(); },
      open: (file: FileRef) => { void this.openFile(file); },
      closePreview: () => this.closePreview(),
      download: (file: FileRef) => { void this.downloadFile(file); },
      useInChat: (file: FileRef) => this.useInChat(file),
      rename: (file: FileView) => { panel.renaming = panel.renaming === file.fileId ? null : file.fileId; panel.renameText = file.name; this.requestUpdate(); },
      setRename: (text: string) => { panel.renameText = text; this.requestUpdate(); },
      saveRename: (file: FileView) => {
        const name = panel.renameText.trim();
        if (name) void this.filesChange(file.fileId, () => bridge.renameFile(file.fileId, name), t("shell.files.nameNotSaved"), () => { panel.renaming = null; });
      },
      select: (fileId: string, on: boolean) => { if (on) panel.selected.add(fileId); else panel.selected.delete(fileId); this.requestUpdate(); },
      // lane undo (decision 48): one tap deletes; each delete's answer brings the Undo toast (the bridge tells the shell).
      remove: (fileIds: string[]) => {
        const ids = [...fileIds];
        void this.filesChange("delete", async () => {
          const failed: string[] = [];
          for (const id of ids) {
            // Gone already (another tab deleted it) counts as deleted.
            try { await bridge.deleteFile(id); } catch (error: any) { if (!(error instanceof ApiError && error.status === 404)) { failed.push(id); continue; } }
            panel.selected.delete(id);
            const thumb = panel.thumbs.get(id);
            if (thumb) { URL.revokeObjectURL(thumb); panel.thumbs.delete(id); }
          }
          this.attachments = this.attachments.filter((a) => !a.file || !ids.includes(a.file.fileId) || failed.includes(a.file.fileId));
          if (failed.length) throw new Error(`${failed.length} not deleted`);
        }, t("shell.files.someNotDeleted"));
      },
    };
  }
  // "Use in chat": the file goes on the next message, and the chat opens.
  useInChat(file: FileRef) {
    if (!this.tallisTools()) return;
    if (!this.attachments.some((a) => a.file?.fileId === file.fileId)) {
      if (this.attachments.length >= MAX_ATTACHMENTS) { this.notice = t("shell.files.max", MAX_ATTACHMENTS); this.requestUpdate(); return; }
      this.attachments = [...this.attachments, { key: file.fileId, name: file.name, bytes: file.bytes, state: "ready", file, error: "" }];
    }
    this.closePreview();
    this.selectDestination("chats");
  }
  // The paperclip, a drop or a paste: each file goes to your files first; the message carries its id.
  private async attachFiles(list: FileList | File[] | null) {
    if (!this.tallisTools()) return;
    const bridge = this.bridge;
    const files = list ? Array.from(list) : [];
    if (!bridge || !files.length) return;
    const room = MAX_ATTACHMENTS - this.attachments.length;
    if (files.length > room) { this.notice = t("shell.files.max", MAX_ATTACHMENTS); files.splice(Math.max(0, room)); }
    const added: Attachment[] = files.map((file) => ({ key: `up_${++this.attachSeq}`, name: file.name || t("shell.files.pasted"), bytes: file.size, state: "uploading", file: null, error: "" }));
    this.attachments = [...this.attachments, ...added]; this.requestUpdate();
    await Promise.all(files.map(async (file, index) => {
      const key = added[index]!.key;
      try {
        const view = await bridge.uploadFile(file, file.name || t("shell.files.pasted"));
        if (bridge !== this.bridge) return;
        this.updateAttachment(key, (a) => ({ ...a, name: view.name, bytes: view.bytes, state: "ready", file: { fileId: view.fileId, name: view.name, contentType: view.contentType, bytes: view.bytes } }));
      } catch (error: any) {
        this.updateAttachment(key, (a) => ({ ...a, state: "failed", error: this.failure(error, t("shell.files.notUploadedShort")) }));
      }
      this.requestUpdate();
    }));
    if (this.ui.destination === "files") void this.loadFiles();
  }

  // An upload ends in the box it was added to, even if another agent's chat is open now (named-agents lane).
  private updateAttachment(key: string, change: (attachment: Attachment) => Attachment) {
    this.attachments = this.attachments.map((a) => a.key === key ? change(a) : a);
    for (const box of this.compose.values()) box.attachments = box.attachments.map((a) => a.key === key ? change(a) : a);
  }

  // ---- 7e: the Memory tab -------------------------------------------------------------------------
  async loadMemory() {
    const bridge = this.bridge;
    if (!bridge) return;
    this.memoryLoad = loadingLoad(this.memoryLoad); this.requestUpdate();
    try {
      const [list, settings, orders] = await Promise.all([bridge.memory(), bridge.suggestionSettings().catch(() => null), bridge.orders().catch(() => [])]);
      if (bridge !== this.bridge) return;
      this.memoryPanel.orders = orders;
      this.memoryLoad = settledLoad<readonly MemoryItem[]>(list, list.length === 0);
      this.memoryPanel.settings = settings;
      if (settings) this.suggestionsOn = settings.on;
    } catch (error: any) { this.memoryLoad = failedLoad(this.memoryLoad, error); }
    finally { this.requestUpdate(); }
  }
  private async memoryChange(key: string, work: () => Promise<unknown>, fallback: string, after?: () => void) {
    const panel = this.memoryPanel;
    panel.pending = key; panel.error = ""; this.requestUpdate();
    try { await work(); after?.(); }
    catch (error: any) {
      panel.error = error instanceof ApiError && error.status === 409 && key !== "note"
        ? t("shell.changed") : this.failure(error, fallback);
      if (error instanceof ApiError && error.status === 409) panel.editing = null;
    } finally { panel.pending = null; await this.loadMemory(); }
  }
  // 7k: the imports as they are now; while one is being read, again in a second (only while the Memory tab is open).
  async loadOldChats() {
    const bridge = this.bridge;
    if (!bridge) return;
    if (this.oldChatsTimer) { clearTimeout(this.oldChatsTimer); this.oldChatsTimer = null; }
    try {
      const imports = await bridge.oldChatsImports();
      if (bridge !== this.bridge) return;
      this.oldChatsPanel.imports = imports;
      if (imports.some((v) => v.state === "reading") && this.ui.destination === "memory") this.oldChatsTimer = setTimeout(() => { void this.loadOldChats(); }, 1_000);
    } catch (error: any) { this.oldChatsPanel.error = this.failure(error, t("shell.oldChats.notLoaded")); }
    finally { this.requestUpdate(); }
  }
  private oldChatsActions() {
    const panel = this.oldChatsPanel; const bridge = this.bridge!;
    const change = async (key: string, work: () => Promise<unknown>, fallback: string) => {
      panel.pending = key; panel.error = ""; this.oldChatsSearchGen += 1; this.requestUpdate();
      try { await work(); } catch (error: any) { panel.error = this.failure(error, fallback); }
      finally { panel.pending = null; await this.loadOldChats(); }
    };
    const search = () => {
      const q = panel.query.trim();
      const gen = ++this.oldChatsSearchGen;
      if (!q) { panel.hits = null; this.requestUpdate(); return; }
      bridge.searchOldChats(q).then((hits) => { if (gen === this.oldChatsSearchGen) { panel.hits = hits; this.requestUpdate(); } })
        .catch((error) => { panel.error = this.failure(error, t("shell.oldChats.searchFailed")); this.requestUpdate(); });
    };
    return {
      pick: (file: File) => {
        panel.uploading = true; panel.error = ""; this.requestUpdate();
        bridge.uploadOldChats(file, file.name).then(() => this.loadOldChats())
          .catch((error) => { panel.error = this.failure(error, t("shell.oldChats.notUploaded")); })
          .finally(() => { panel.uploading = false; this.requestUpdate(); });
      },
      add: (id: string) => { void change(id, () => bridge.confirmOldChats(id), t("shell.oldChats.notAdded")); },
      remove: (id: string) => { void change(id, () => bridge.deleteOldChatsImport(id), t("shell.didNotWork")).then(() => { if (panel.hits) search(); }); },
      search: (q: string) => {
        panel.query = q; this.requestUpdate();
        if (this.oldChatsSearchTimer) clearTimeout(this.oldChatsSearchTimer);
        this.oldChatsSearchTimer = setTimeout(search, 250);
      },
      deleteChat: (chatId: string) => { void change(chatId, () => bridge.deleteOldChat(chatId), t("shell.oldChats.notDeleted")).then(search); },
    };
  }

  // 7i: the paste is sent once, to the customer's own cell; the preview writes nothing; Add writes only ticked lines.
  private importActions() {
    const panel = this.importPanel; const bridge = this.bridge!;
    const fail = (error: any, fallback: string) => { panel.error = this.failure(error, fallback); };
    return {
      toggle: () => {
        panel.open = true; panel.result = null; panel.error = ""; this.requestUpdate();
        if (!panel.prompt) bridge.memoryImportPrompt().then((prompt) => { panel.prompt = prompt; }).catch((error) => fail(error, t("shell.import.promptFailed"))).finally(() => this.requestUpdate());
      },
      copy: () => {
        const done = () => { panel.copied = true; this.requestUpdate(); setTimeout(() => { panel.copied = false; this.requestUpdate(); }, 2_000); };
        navigator.clipboard?.writeText(panel.prompt).then(done, () => { panel.error = t("shell.import.copyFailed"); this.requestUpdate(); });
      },
      setText: (text: string) => { panel.text = text; this.requestUpdate(); },
      read: () => {
        panel.pending = true; panel.error = ""; this.requestUpdate();
        const gen = panel.gen;
        bridge.previewMemoryImport(panel.text).then((preview) => {
          // Cancelled (or a new start) while the cell read it: drop that preview on the cell too (review f5).
          if (gen !== this.importPanel.gen) { void bridge.cancelMemoryImport(preview.importId).catch(() => {}); return; }
          panel.preview = preview; panel.text = "";
          panel.keep = new Set(preview.items.map((i) => i.id)); panel.always = new Set();
        }).catch((error) => fail(error, t("shell.import.unreadable")))
          .finally(() => { panel.pending = false; this.requestUpdate(); });
      },
      keep: (id: string, on: boolean) => {
        const keep = new Set(panel.keep); const always = new Set(panel.always);
        if (on) keep.add(id); else { keep.delete(id); always.delete(id); }
        panel.keep = keep; panel.always = always; this.requestUpdate();
      },
      // Memory takes only memoryRoom more lines; past that the card stops offering Always (review f10).
      always: (id: string, on: boolean) => { const always = new Set(panel.always); if (on && panel.keep.has(id) && always.size < (panel.preview?.memoryRoom ?? 0)) always.add(id); else if (!on) always.delete(id); panel.always = always; this.requestUpdate(); },
      add: () => {
        const preview = panel.preview;
        if (!preview) return;
        panel.pending = true; panel.error = ""; this.requestUpdate();
        // QM5: the result counts what was ticked ("Add 2" adds 2 notes), not the pages the cell put them on.
        const added = { memory: panel.always.size, learned: [...panel.keep].filter((id) => !panel.always.has(id)).length };
        bridge.confirmMemoryImport(preview.importId, { keep: [...panel.keep], always: [...panel.always] }).then((result) => {
          Object.assign(panel, newImportPanel(), { prompt: panel.prompt, result, added, gen: panel.gen + 1 });
          void this.loadMemory(); void this.loadBrain();
        }).catch((error) => {
          // 404: the preview expired or was used; anything else may have written part of it, and Add again finishes it.
          if (error instanceof ApiError && error.status === 404) { fail(error, t("shell.import.expired")); panel.preview = null; panel.keep = new Set(); panel.always = new Set(); }
          else fail(error, t("shell.import.partial"));
        }).finally(() => { panel.pending = false; this.requestUpdate(); });
      },
      cancel: () => {
        const preview = panel.preview;
        Object.assign(panel, newImportPanel(), { prompt: panel.prompt, gen: panel.gen + 1 });
        this.requestUpdate();
        if (preview) void bridge.cancelMemoryImport(preview.importId).catch(() => {});
      },
    };
  }
  private memoryActions() {
    const panel = this.memoryPanel; const bridge = this.bridge!;
    return {
      retry: () => { void this.loadMemory(); },
      toggle: (row: MemoryItem) => { panel.open = panel.open === row.id ? null : row.id; if (panel.editing && panel.editing !== panel.open) panel.editing = null; this.requestUpdate(); },
      edit: (row: MemoryItem) => { panel.editing = panel.editing === row.id ? null : row.id; panel.editText = row.text; this.requestUpdate(); },
      setEdit: (text: string) => { panel.editText = text; this.requestUpdate(); },
      save: (row: MemoryItem) => { void this.memoryChange(row.id, () => bridge.correctMemory(row.id, panel.editText.trim(), row.revision), t("shell.memory.correctionNotSaved"), () => { panel.editing = null; }); },
      // Forget: the text is gone from your cell at once; the next turn of any run no longer sees it.
      forget: (row: MemoryItem) => { void this.memoryChange(row.id, () => bridge.forgetMemory(row.id), t("shell.memory.notForgotten")); },
      share: (row: MemoryItem, on: boolean) => { void this.memoryChange(row.id, () => bridge.shareMemory(row.id, on ? "web" : "private", row.revision), t("shell.memory.switchNotSaved")); },
      setNote: (text: string) => { panel.note = text; this.requestUpdate(); },
      addNote: () => { const text = panel.note.trim(); if (text) void this.memoryChange("note", () => bridge.addMemory(text), t("shell.memory.notSaved"), () => { panel.note = ""; }); },
      exportAll: () => { void this.exportMemory(); },
      deleteOrder: (order: OrderRecord) => { void this.memoryChange(order.id, () => bridge.deleteOrder(order.id), t("shell.memory.orderNotDeleted")); },
      setSuggestions: (on: boolean) => { this.suggestionsGen += 1; void this.memoryChange("settings", () => bridge.setSuggestions({ on }), t("shell.settingNotSaved"), () => {
        this.suggestionsOn = on; if (!on) { this.cards = []; this.chips = new Map(); this.ideasOpen = false; } else { this.chipsAsked = new Set(); this.scheduleChips(); }
      }); },
      resetHidden: () => { this.suggestionsGen += 1; void this.memoryChange("settings", () => bridge.setSuggestions({ resetHidden: true }), t("shell.settingNotSaved"), () => { this.chipsAsked = new Set(); this.chips = new Map(); this.scheduleChips(); }); },
      reopenWelcome: () => { void this.reopenWelcome(0); },
    };
  }
  // ---- 7g: what Tallis learned ---------------------------------------------------------------------
  async loadBrain() {
    const bridge = this.bridge;
    if (!bridge) return;
    const query = this.brainPanel.query.trim();
    const load = ++this.brainLoads;
    this.brainLoad = loadingLoad(this.brainLoad); this.requestUpdate();
    try {
      const view = await bridge.brain(query ? { q: query } : {});
      if (bridge !== this.bridge || load !== this.brainLoads || query !== this.brainPanel.query.trim()) return;
      this.brainLoad = settledLoad<readonly BrainPageSummary[]>(view.pages, view.pages.length === 0);
    } catch (error: any) {
      // A cell without a brain (503) or an older cell (404) shows Memory as before.
      if (error instanceof ApiError && (error.status === 503 || error.status === 404)) this.brainLoad = { phase: "unavailable", data: [], message: t("shell.brain.none") };
      else this.brainLoad = failedLoad(this.brainLoad, error);
    } finally { this.requestUpdate(); }
  }
  private async brainChange(key: string, work: () => Promise<unknown>, fallback: string, after?: () => void) {
    const panel = this.brainPanel;
    panel.pending = key; panel.error = ""; this.requestUpdate();
    try { await work(); after?.(); }
    catch (error: any) {
      panel.error = error instanceof ApiError && error.status === 409 ? t("shell.changed") : this.failure(error, fallback);
      if (error instanceof ApiError && error.status === 409) { panel.editing = false; panel.page = null; panel.open = null; }
    } finally { panel.pending = null; await this.loadBrain(); }
  }
  private brainActions() {
    const panel = this.brainPanel; const bridge = this.bridge!;
    return {
      retry: () => { void this.loadBrain(); },
      search: (query: string) => {
        panel.query = query; this.requestUpdate();
        if (this.brainSearchTimer) clearTimeout(this.brainSearchTimer);
        this.brainSearchTimer = setTimeout(() => { void this.loadBrain(); }, 250);
      },
      open: (slug: string) => {
        if (panel.open === slug) { panel.open = null; panel.page = null; panel.editing = false; this.requestUpdate(); return; }
        panel.open = slug; panel.page = null; panel.editing = false; this.requestUpdate();
        bridge.brainPage(slug).then((page) => { if (panel.open === slug) { panel.page = page; this.requestUpdate(); } })
          .catch((error: any) => { panel.error = this.failure(error, t("shell.brain.pageNotOpened")); panel.open = null; this.requestUpdate(); });
      },
      edit: () => { panel.editing = !panel.editing; panel.editText = panel.page?.summary ?? ""; this.requestUpdate(); },
      setEdit: (text: string) => { panel.editText = text; this.requestUpdate(); },
      save: () => {
        const page = panel.page;
        if (!page) return;
        void this.brainChange(page.slug, () => bridge.editBrainPage(page.slug, { summary: panel.editText.trim(), revision: page.revision }).then((saved) => { panel.page = saved; }),
          t("shell.memory.correctionNotSaved"), () => { panel.editing = false; });
      },
      // Forget: the page is gone from your cell at once; the next search of any run no longer finds it.
      forget: (slug: string) => { void this.brainChange(slug, () => bridge.forgetBrainPage(slug), t("shell.memory.notForgotten"), () => { if (panel.open === slug) { panel.open = null; panel.page = null; } }); },
      exportAll: () => { void this.exportBrain(); },
      pick: (file: File) => {
        panel.added = null;
        void this.brainChange("import", () => bridge.importBrain(file).then((preview) => { panel.preview = preview; }), t("shell.brain.unreadable"));
      },
      confirmImport: () => {
        const preview = panel.preview;
        if (!preview) return;
        void this.brainChange("import", () => bridge.confirmBrainImport(preview.importId).then((result) => { panel.added = result; if (result.memory) void this.loadMemory(); }), t("shell.brain.notAdded"), () => { panel.preview = null; });
      },
      cancelImport: () => {
        const preview = panel.preview;
        panel.preview = null; this.requestUpdate();
        if (preview) void bridge.cancelBrainImport(preview.importId).catch(() => {});
      },
    };
  }
  async exportBrain() {
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      const blob = await bridge.exportBrain();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `tallis-brain-${new Date().toISOString().slice(0, 10)}.zip`; link.rel = "noopener";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error: any) { this.brainPanel.error = this.failure(error, t("shell.download.notStarted")); this.requestUpdate(); }
  }
  // Download everything: one zip of the chat, memory, brain, tables, files and orders, so leaving Tallis takes one tap.
  async downloadEverything() {
    const notify = this.noticeWriter();
    const bridge = this.bridge;
    if (!bridge || !this.capabilities().exportData || this.exporting) return;
    this.exporting = true; this.exportHanded = false; this.requestUpdate();
    try {
      const url = await bridge.exportLink();
      const link = document.createElement("a");
      link.href = url; link.download = `tallis-everything-${new Date().toISOString().slice(0, 10)}.zip`; link.rel = "noopener noreferrer";
      document.body.append(link); link.click(); link.remove();
      this.exportHanded = true;
    } catch (error: any) {
      const text = this.failure(error, t("shell.download.notFinished"));
      if (text) notify(text);
    } finally { this.exporting = false; this.requestUpdate(); }
  }
  // lane trust (7o): the access log, read when Settings opens.
  async loadAccessLog() {
    const bridge = this.bridge;
    if (!bridge) return;
    this.yourData = { ...this.yourData, logError: "" }; this.requestUpdate();
    // T5 (polish-small): the answer first, then the panel as it is now; a spread taken before the await wrote back a
    // Delete everything tapped meanwhile.
    try { const log = await bridge.accessLog(); this.yourData = { ...this.yourData, log }; }
    catch (error: any) { this.yourData = { ...this.yourData, logError: this.failure(error, t("shell.data.listNotLoaded")) || t("shell.data.listNotLoaded") }; }
    this.requestUpdate();
  }
  // Delete everything (decision 48: one confirm). "Deleted." shows only once the cell says done; while it starts again
  // its answers fail and the page asks again.
  async deleteEverything() {
    const bridge = this.bridge;
    if (!bridge || !this.capabilities().deleteData || this.yourData.step !== "confirm") return;
    this.yourData = { ...this.yourData, error: "" }; this.requestUpdate();
    try {
      const state = await bridge.deleteEverything();
      if (state === "closed") {
        this.yourData = { ...this.yourData, step: "closed" };
        this.requestUpdate();
        return;
      }
    }
    catch (error: any) {
      this.yourData = { ...this.yourData, error: errorWords(error, t("shell.data.deleteNotStarted")) };
      this.requestUpdate();
      return;
    }
    this.yourData = { ...this.yourData, step: "deleting" }; this.requestUpdate();
    const poll = async () => {
      const state = await bridge.deleteState().catch(() => null);
      if (state === "done") { this.yourData = { ...this.yourData, step: "done" }; this.requestUpdate(); return; }
      this.deletePoll = setTimeout(() => { void poll(); }, 2_000);
    };
    this.deletePoll = setTimeout(() => { void poll(); }, 1_000);
  }
  // loop-self-bugs: Send problem reports, read when Settings opens; an older cell shows no switch.
  async loadProblemReports() {
    const bridge = this.bridge;
    if (!bridge) return;
    const problems = await bridge.problemReports().catch(() => null);
    this.yourData = { ...this.yourData, problems }; this.requestUpdate();
  }
  async setProblemReports(on: boolean) {
    const bridge = this.bridge;
    if (!bridge || this.yourData.problemsBusy) return;
    this.yourData = { ...this.yourData, problems: on, problemsBusy: true, problemsError: "" }; this.requestUpdate();
    try { await bridge.setProblemReports(on); this.yourData = { ...this.yourData, problemsBusy: false }; }
    catch (error: any) { this.yourData = { ...this.yourData, problems: !on, problemsBusy: false, problemsError: this.failure(error, t("shell.settingNotSaved")) || t("shell.settingNotSaved") }; }
    this.requestUpdate();
  }
  yourDataActions() {
    return {
      setProblems: (on: boolean) => { void this.setProblemReports(on); },
      setStats: (on: boolean) => { this.stats?.setOn(on); this.requestUpdate(); },
      download: () => { void this.downloadEverything(); },
      askDelete: () => { if (!this.capabilities().deleteData) return; this.yourData = { ...this.yourData, step: "confirm", error: "" }; this.requestUpdate(); },
      cancelDelete: () => { this.yourData = { ...this.yourData, step: "idle", error: "" }; this.requestUpdate(); },
      confirmDelete: () => { void this.deleteEverything(); },
      reload: () => { location.reload(); },
      retryLog: () => { void this.loadAccessLog(); },
    };
  }
  // Push notifications (7q): the Settings row and the one ask after this device's first job. Loaded before any tap, so
  // Turn on asks for the permission inside the tap itself (Safari refuses one asked after a network wait).
  private async loadDeliverySettings() {
    const bridge = this.bridge;
    const generation = ++this.deliveryGeneration;
    this.deliveryMail = null;
    if (!bridge) return;
    const [, mail] = await Promise.all([this.loadNotifications(), bridge.mailSettings().catch(() => null)]);
    if (this.bridge !== bridge || generation !== this.deliveryGeneration) return;
    this.deliveryMail = mail;
    this.requestUpdate();
  }
  async loadNotifications() {
    const bridge = this.bridge; const panel = this.notifications;
    if (!bridge) return null;
    panel.error = ""; this.requestUpdate();
    try {
      const view = await bridge.notifications();
      if (bridge !== this.bridge) return null;
      panel.notSetUp = view === null; panel.view = view;
      this.nativePush = await nativePushState();
      panel.blocked = this.nativePush !== null ? this.nativePush === "denied" : typeof Notification !== "undefined" && Notification.permission === "denied";
      const here = view && this.nativePush === null ? await currentSubscription().catch(() => null) : null;
      const id = here ? await deviceIdOf(here.endpoint) : view ? await nativeDeviceId() : null;
      if (bridge !== this.bridge) return null;
      panel.here = !panel.blocked && id !== null && view?.devices.some((device) => device.id === id) ? id : null;
      return view;
    } catch (error: any) {
      panel.error = this.failure(error, t("shell.push.notLoaded")) || t("shell.push.notLoaded");
      return null;
    } finally { this.requestUpdate(); }
  }
  // After a job this device sent: the ask, once, when this browser can get pings and has not been asked.
  private pushAskChecked = false;   // once per page load: a cell not set up is not asked at every send
  private nativePush: NativePushState | null = null;   // QA9: the Tallis app's push state; null in a browser
  async maybeAskPush() {
    // Native cells offer job-end pings in Settings; the legacy card/sign-in ask does not apply there.
    if (!this.tallisTools()) return;
    if (this.pushAskChecked || !pushAskDue() || !this.capabilities().notifications) return;
    this.pushAskChecked = true;
    // QA9: in the app the phone asks (window.tallisNative), once its build has push; in a browser, web push.
    const native = await nativePushState();
    if (native !== null ? native !== "prompt" : pushSupport() !== "yes" || Notification.permission !== "default") return;
    const view = await this.loadNotifications();
    if ((native !== null || view?.vapidPublicKey) && view && this.notifications.here === null) { this.pushAsk = true; this.requestUpdate(); }
  }
  private pushSupportHere(): PushSupport {
    return this.nativePush === null ? pushSupport() : this.nativePush === "unavailable" ? "no" : "yes";
  }
  // make-it-yours: never two asks on one turn. While the "Make it yours" line is still to come or open, the push ask
  // waits for a later finished job than the one that has the line.
  private doneRuns = new Set<string>();
  pushAskHeld(): boolean {
    if (!this.tallisTools()) return true;
    const look = this.look;
    if (!look || look.introClosed) return false;
    return !look.firstDoneRunId || ![...this.doneRuns].some((runId) => runId !== look.firstDoneRunId);
  }
  async turnOnPush() {
    const bridge = this.bridge; const panel = this.notifications; const view = panel.view;
    if (!bridge || panel.busy || !view) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try {
      if (!view.vapidPublicKey && this.nativePush === null) throw new ApiError(503, { error: t("shell.push.notReady") });
      const device = await subscribeHere(view.vapidPublicKey ?? "");
      if (device === "denied") {
        panel.blocked = this.nativePush !== null ? (await nativePushState()) === "denied" : Notification.permission === "denied";
        if (!panel.blocked) panel.error = t("shell.push.notOn");
        return;
      }
      let next = await bridge.addPushDevice(device);
      if (!next.on) next = await bridge.changeNotifications({ on: true });
      panel.view = next;
      panel.here = device.kind === "web" ? await deviceIdOf(device.subscription.endpoint) : await deviceIdOf(device.token, "fcm");
    } catch (error: any) {
      panel.error = errorWords(error, t("shell.push.notOn"));
    } finally { panel.busy = false; this.requestUpdate(); }
  }
  async turnOffPush() {
    const bridge = this.bridge; const panel = this.notifications; const here = panel.here;
    if (!bridge || panel.busy || here === null) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try {
      panel.view = await bridge.revokePushDevice(here);
      panel.here = null;
      await (await currentSubscription().catch(() => null))?.unsubscribe().catch(() => false);
    } catch (error: any) {
      panel.error = errorWords(error, t("shell.push.notOff"));
    } finally { panel.busy = false; this.requestUpdate(); }
  }
  async setPushKind(kind: PushToggle, on: boolean) {
    const bridge = this.bridge; const panel = this.notifications;
    if (!bridge || panel.busy) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try { panel.view = await bridge.changeNotifications({ kinds: { [kind]: on } }); }
    catch (error: any) { panel.error = errorWords(error, t("shell.settingNotSaved")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  // lane telegram: the row's state; when not linked, a fresh code is minted so Link is one tap to Telegram.
  async loadTelegram() {
    const bridge = this.bridge; const panel = this.telegram;
    if (!bridge) return;
    panel.error = ""; this.requestUpdate();
    try {
      const view = await bridge.telegram();
      panel.notSetUp = view === null; panel.view = view;
      if (view && !view.linked && !codeFresh(panel.code)) panel.code = await bridge.telegramCode();
    } catch (error: any) {
      panel.error = this.failure(error, t("telegram.notLoaded")) || t("telegram.notLoaded");
    } finally { this.requestUpdate(); }
  }
  async newTelegramCode() {
    const bridge = this.bridge; const panel = this.telegram;
    if (!bridge || panel.busy) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try { panel.code = await bridge.telegramCode(); }
    catch (error: any) { panel.error = errorWords(error, t("telegram.noAnswer")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  async unlinkTelegram() {
    const bridge = this.bridge; const panel = this.telegram;
    if (!bridge || panel.busy) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try { await bridge.unlinkTelegram(); panel.code = null; panel.busy = false; await this.loadTelegram(); }
    catch (error: any) { panel.error = errorWords(error, t("telegram.notUnlinked")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  // model-choice lane: the offered models and the own key's state, from one GET /chat/models. A cell from before: no row,
  // no Model field.
  async loadModels() {
    const bridge = this.bridge; const panel = this.modelKey;
    if (!bridge) return;
    try {
      const view = await bridge.models();
      if (bridge !== this.bridge) return;
      panel.notThere = view === null; panel.view = view?.ownKey ?? null; panel.models = view?.models ?? [];
      if (panel.view) panel.error = "";
      if (this.instructions && !this.instructions.models.length && panel.models.length) this.instructions = { ...this.instructions, models: panel.models };
    } catch (error: any) {
      if (this.ui.destination === "settings") panel.error = this.failure(error, t("model.key.notLoaded")) || t("model.key.notLoaded");
    } finally { this.requestUpdate(); }
  }
  async saveModelKey() {
    const bridge = this.bridge; const panel = this.modelKey;
    if (!bridge || panel.busy || !panel.draft.trim()) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try { panel.view = await bridge.setModelKey(panel.draft); panel.draft = ""; }
    catch (error: any) { panel.error = this.cellSays(error, t("model.key.notSaved")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  async removeModelKey() {
    const bridge = this.bridge; const panel = this.modelKey;
    if (!bridge || panel.busy) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try { panel.view = await bridge.removeModelKey(); }
    catch (error: any) { panel.error = this.cellSays(error, t("model.key.notSaved")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  modelKeyActions() {
    return {
      onDraft: (text: string) => { this.modelKey.draft = text; this.modelKey.error = ""; this.requestUpdate(); },
      onSave: () => { void this.saveModelKey(); },
      onRemove: () => { void this.removeModelKey(); },
      retry: () => { void this.loadModels(); },
    };
  }
  telegramActions() {
    return {
      newCode: () => { void this.newTelegramCode(); },
      unlink: () => { void this.unlinkTelegram(); },
      retry: () => { void this.loadTelegram(); },
    };
  }
  notificationsActions() {
    return {
      turnOn: () => { void this.turnOnPush(); },
      turnOff: () => { void this.turnOffPush(); },
      setKind: (kind: PushToggle, on: boolean) => { void this.setPushKind(kind, on); },
      retry: () => { void this.loadNotifications(); },
    };
  }
  async exportMemory() {
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      const blob = await bridge.exportMemory();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = "tallis-memory.json"; link.rel = "noopener";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error: any) { this.memoryPanel.error = this.failure(error, t("shell.memory.exportFailed")); this.requestUpdate(); }
  }
  private failure(error: any, fallback: string) {
    if (error?.name === "AbortError") return "";
    return errorWords(error, fallback);
  }

  // ---- named-agents lane: the agents in the rail -----------------------------------------------------
  // In a narrow rail the menu and the rename box are fixed beside their row (CSSOM: the CSP allows no style attribute).
  private placeAgentFloat() {
    for (const float of this.querySelectorAll<HTMLElement>(".agent-menu, .agent-rename")) {
      if (getComputedStyle(float).position !== "fixed") { float.style.removeProperty("top"); float.style.removeProperty("left"); continue; }
      const row = float.closest(".agent-row")?.getBoundingClientRect();
      if (!row) continue;
      float.style.setProperty("left", `${Math.round(row.right + 6)}px`);
      float.style.setProperty("top", `${Math.round(Math.min(row.top, window.innerHeight - float.offsetHeight - 8))}px`);
    }
  }

  private resetAgents() {
    this.menuSuccessRunId = null; this.menuWasVisible = false; this.menuObservedAt = Date.now();
    this.notices.clear(); this.siteStopTasks.clear(); this.agentsGen += 1; this.chats = new AgentChats(); this.agents = newAgentPanel(); this.agentsAsked = new Set(); this.compose = new Map();
    const route = this.chatsUi.route; this.chatsUi = new ChatsUi(this); this.chatsUi.route = route;   // all-tasks: an address kept for the new session
  }
  agentName(agentId: string) { const agent = this.agents.list.find((one) => one.id === agentId); return agent ? shownName(agent) : null; }
  // The cell's list. A cell from before agents (404) has only "Your agent": no list, every message to Agent 1.
  async loadAgents() {
    const bridge = this.bridge;
    if (!bridge) return;
    if (this.runtimeRetry) clearTimeout(this.runtimeRetry); this.runtimeRetry = null;
    const gen = ++this.agentsGen;
    try {
      const list = await bridge.agents();
      if (gen !== this.agentsGen || bridge !== this.bridge) return;
      this.agents.list = list; this.agents.phase = "ready";
      this.syncRuntimeView();
      this.startRuntimeFeatures(bridge);
      if (!list.some((agent) => agent.id === this.chats.selected)) this.setSelected(FIRST_AGENT);
      this.chatsUi.loadAll(list.map((agent) => agent.id));   // task-first: the rail lists every agent's tasks
      this.openDeferredDestination();
    } catch (error: any) {
      if (gen !== this.agentsGen || bridge !== this.bridge) return;
      if (error instanceof ApiError && error.status === 404) { bridge.runtime = "tallis"; this.syncRuntimeView(); this.startRuntimeFeatures(bridge); this.agents.phase = "none"; this.setSelected(FIRST_AGENT); this.openDeferredDestination(); }
      else if (this.agents.phase === "unknown") this.setSelected(FIRST_AGENT);
      if (bridge.runtime !== null && this.agents.phase === "unknown") { this.syncRuntimeView(); this.startRuntimeFeatures(bridge); this.openDeferredDestination(); }
      if ((bridge.runtime === null || this.agents.phase === "unknown") && !bridge.isDisposed && this.isConnected) this.runtimeRetry = setTimeout(() => {
        this.runtimeRetry = null;
        if (bridge === this.bridge && !bridge.isDisposed && this.isConnected) void this.loadAgents();
      }, 3000);
    } finally { this.requestUpdate(); }
  }
  // Another agent's chat: the box keeps what was typed for each agent apart (review NA-02), and its chat counts as seen.
  // lane chats: for each chat of each agent; `chatId` switches the agent's chat too.
  // `carry`: the box goes along unchanged (words typed while New chat was opening belong to the new chat).
  setSelected(agentId: string, chatId?: string, carry = false) {
    const from = this.chats.currentKey;
    if (this.chats.selected === agentId && (chatId === undefined || this.chats.chatOf(agentId) === chatId)) return;
    // agent-browsers: another agent: the browser shows its tab (the tabs are read again at once, telling the cell).
    if (shownMode(this.pane) !== "closed") queueMicrotask(() => this.pollTabs(0));
    if (carry) { this.chats.selected = agentId; if (chatId !== undefined) this.chats.setChat(agentId, chatId); this.markSeen(); if (this.paneShown()) { this.dropFrames(); this.toldView = null; this.syncPane(); } return; }
    this.compose.set(from, { draft: this.ui.draft, attachments: this.attachments, sendingId: this.sendingId });
    this.chats.selected = agentId;
    if (chatId !== undefined) this.chats.setChat(agentId, chatId);
    const to = this.chats.currentKey;
    const next = this.compose.get(to);
    this.compose.delete(to);
    this.ui.draft = next?.draft ?? ""; this.attachments = this.tallisTools() ? next?.attachments ?? [] : []; this.sendingId = next?.sendingId ?? null;
    this.markSeen();
    if (this.paneShown()) { this.dropFrames(); this.toldView = null; this.syncPane(); }
  }
  // Notices: a visible chat acknowledges what it showed: the selected agent's chat, never past a card or a sign-in
  // still open in another agent's chat the customer has not opened since it came (review NA-04).
  private markSeen() {
    const bridge = this.bridge;
    if (!bridge || document.visibilityState !== "visible") return;
    this.chats.view(this.chats.selected, bridge.lastSeq);
    void bridge.markSeen(this.chats.seenUpTo(bridge.lastSeq));
  }
  // agent-browsers: an agent chip on the Browser screen: that agent is the one looked at (its chat too), and the Browser
  // screen stays where it is (Jev chips_select_agent 0.67).
  private selectAgentKeep(agentId: string) {
    if (!this.agents.list.some((agent) => agent.id === agentId) || this.chats.selected === agentId) return;
    this.chatsUi.arrive(agentId);
    this.setSelected(agentId); this.ui.followed = true; void this.chatsUi.load(agentId);
    saveSelectedAgent(agentId);
    this.requestUpdate();
  }
  selectAgent(agentId: string) {
    if (this.agents.phase === "ready" && !this.agents.list.some((agent) => agent.id === agentId)) return;
    this.chatsUi.arrive(agentId);   // agent-opens-latest: an empty chat gives way to the one the row shows
    if (this.chats.selected !== agentId) { this.setSelected(agentId); this.ui.followed = true; void this.chatsUi.load(agentId); }
    saveSelectedAgent(agentId);
    this.agents.menu = null;
    this.selectDestination("chats");
  }
  private async startRename(agentId: string, renameIn: "rail" | "header" = "rail") {
    const agent = this.agents.list.find((candidate) => candidate.id === agentId);
    if (!agent || this.agents.busy) return;
    this.agents = { ...this.agents, menu: null, renaming: agentId, renameIn, renameText: shownName(agent), error: "" }; this.requestUpdate();
    await this.updateComplete;
    const input = this.querySelector<HTMLInputElement>(this.renameBox());
    if (input) { input.focus(); input.select(); }
  }
  private renameBox() { return this.agents.renameIn === "header" ? "[data-chat-rename-input]" : "[data-agent-rename-input]"; }
  // Enter: the cell checks the name again and saves it whole; a refusal keeps the box open with its words.
  private async saveRename() {
    const panel = this.agents; const bridge = this.bridge; const agentId = panel.renaming;
    if (!bridge || !agentId || panel.busy) return;
    const problem = nameProblem(panel.renameText);
    if (problem) { panel.error = problem; this.requestUpdate(); return; }
    const before = panel.list.find((agent) => agent.id === agentId)?.name;
    if (before === panel.renameText.trim()) { this.cancelRename(); return; }
    panel.busy = agentId; panel.error = ""; this.requestUpdate();
    try {
      const saved = await bridge.renameAgent(agentId, panel.renameText.trim());
      if (panel !== this.agents) return;
      panel.list = panel.list.map((agent) => agent.id === saved.id ? saved : agent);
      panel.renaming = null; panel.renameText = "";
    } catch (error: any) {
      if (panel === this.agents) panel.error = this.failure(error, t("shell.agents.nameNotSaved"));
    } finally {
      if (panel === this.agents) panel.busy = null;
      this.requestUpdate();
      if (panel === this.agents && panel.renaming) void this.updateComplete.then(() => this.querySelector<HTMLInputElement>(this.renameBox())?.focus());
    }
  }
  private cancelRename() {
    if (!this.agents.renaming) return;
    const agentId = this.agents.renaming; const back = this.agents.renameIn === "header" ? (this.phone ? "[data-header-agent]" : "[data-title-menu]") : `[data-agent="${CSS.escape(agentId)}"]`;
    this.agents = { ...this.agents, renaming: null, renameIn: "rail", renameText: "", error: "" }; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>(back)?.focus());
  }
  // New agent: an empty chat of its own, opened at once. The cell refuses a sixth, with its words.
  private async newAgent() {
    const panel = this.agents; const bridge = this.bridge;
    if (!bridge || panel.busy) return;
    panel.busy = "new"; panel.error = ""; panel.menu = null; this.requestUpdate();
    try {
      const agent = await bridge.newAgent();
      if (panel !== this.agents) return;
      panel.list = [...panel.list.filter((candidate) => candidate.id !== agent.id), agent];
      panel.busy = null;
      this.selectAgent(agent.id);
    } catch (error: any) {
      if (panel === this.agents) panel.error = this.failure(error, t("shell.agents.notStarted"));
    } finally { if (panel === this.agents) panel.busy = null; this.requestUpdate(); }
  }
  // Delete hides the agent (its messages stay in the cell); the cell refuses Agent 1 and an agent with work going.
  private async deleteAgent(agentId: string) {
    const panel = this.agents; const bridge = this.bridge;
    if (!bridge || panel.busy) return;
    panel.busy = agentId; panel.error = ""; this.requestUpdate();
    try {
      await bridge.deleteAgent(agentId);
      if (panel !== this.agents) return;
      panel.list = panel.list.filter((agent) => agent.id !== agentId); panel.menu = null;
      if (this.chats.selected === agentId) { this.setSelected(FIRST_AGENT); saveSelectedAgent(FIRST_AGENT); }
    } catch (error: any) {
      if (panel === this.agents) { panel.error = this.failure(error, t("shell.agents.notDeleted")); panel.menu = null; }
    } finally { if (panel === this.agents) panel.busy = null; this.requestUpdate(); }
  }
  private agentActions() {
    const panel = this.agents;
    return {
      onSelect: (agentId: string) => this.selectAgent(agentId),
      onMenu: (agentId: string | null) => {
        panel.menu = agentId ? { agentId } : null; panel.error = ""; this.requestUpdate();
        if (agentId) void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>(`[data-agent-menu="${CSS.escape(agentId)}"] button`)?.focus());
      },
      onStartRename: (agentId: string) => { void this.startRename(agentId); },
      onRenameText: (text: string) => { panel.renameText = text; if (panel.error) panel.error = ""; this.requestUpdate(); },
      onSaveRename: () => { void this.saveRename(); },
      onCancelRename: () => this.cancelRename(),
      onDelete: (agentId: string) => { void this.deleteAgent(agentId); },
      onNew: () => { void this.newAgent(); },
      onInstructions: (agentId: string) => this.openInstructions(agentId),
    };
  }
  // 7r (lane customization): the agent's Instructions screen, filled from the cell's list.
  private openInstructions(agentId: string) {
    const agent = this.agents.list.find((candidate) => candidate.id === agentId);
    if (!agent || !this.bridge) return;
    this.agents.menu = null; this.headerMenu = false; this.ui.drawerOpen = false;
    this.instructions = { ...instructionsPanelFor(agent), models: this.modelKey.models, profiles: this.bridge.profilesAllowed || agent.ownProfile === true }; this.requestUpdate();
    void this.loadModels();
    // A phone's keyboard would cover the screen at once: focus only on a wide screen.
    if (this.wide) void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("[data-instructions-job]")?.focus());
  }
  // The cell checks every field again and answers with the lines it does not follow; with any, the screen stays open
  // and shows them; else it closes.
  private async saveInstructions() {
    const panel = this.instructions; const bridge = this.bridge;
    if (!panel || !bridge || panel.busy || instructionsProblem(panel)) return;
    const problem = nameProblem(panel.name);
    if (problem) { panel.error = problem; this.requestUpdate(); return; }
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try {
      const saved = await bridge.configureAgent(panel.agentId, { name: panel.name.trim(), job: panel.job.trim(), instructions: linesOf(panel.lines),
        ...(panel.models.length ? { modelId: panel.modelId || null } : {}),
        ...(panel.profiles && panel.ownProfile !== (this.agents.list.find((agent) => agent.id === panel.agentId)?.ownProfile === true) ? { ownProfile: panel.ownProfile } : {}) });
      if (bridge !== this.bridge) return;
      // The list takes what the cell kept even when the screen was closed meanwhile (review R4: a reopen shows it).
      this.agents.list = this.agents.list.map((agent) => agent.id === saved.id ? saved : agent);
      if (this.instructions !== panel) return;
      if ((saved.instructions ?? []).some((line) => !line.followed)) this.instructions = { ...instructionsPanelFor(saved), models: panel.models, profiles: panel.profiles };
      else { this.instructions = null; }
    } catch (error: any) {
      if (this.instructions === panel) panel.error = this.failure(error, t("shell.notSaved"));
    } finally {
      if (this.instructions === panel) panel.busy = false;
      this.requestUpdate();
    }
  }
  // ---- show-me-once: "Show Tallis how" on the live screen, the draft, Your skills ----
  // The cell's own reason alone when it gives one for a refusal (a 4xx: what to do next); else failure()'s words.
  private cellSays(error: any, fallback: string) {
    return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.message ? error.message : this.failure(error, fallback);
  }
  private async loadSkillCount() {
    const bridge = this.bridge;
    if (!bridge) return;
    try { const list = await bridge.skills(); if (bridge === this.bridge) { this.skillCount = list.length; this.requestUpdate(); } } catch { /* an older cell: no skills */ }
  }
  private showPolling(on: boolean) {
    if (this.showTimer) { clearInterval(this.showTimer); this.showTimer = null; }
    if (!on) return;
    this.showTimer = setInterval(() => {
      const bridge = this.bridge;
      if (!bridge) { this.showPolling(false); return; }
      void bridge.showState().then((state) => {
        if (bridge !== this.bridge || !this.show.recording) return;
        this.show = { ...state, busy: this.show.busy, error: state.recording ? "" : t("show.stopped") };
        if (!state.recording) { this.show.recording = state.steps.length > 0; this.showPolling(false); }
        this.requestUpdate();
      }).catch(() => {});
    }, 1500);
  }
  private async showStep(work: () => Promise<void>, fallback: string) {
    if (this.show.busy) return;
    this.show = { ...this.show, busy: true, error: "" }; this.requestUpdate();
    try { await work(); } catch (error: any) { this.show = { ...this.show, error: this.cellSays(error, fallback) }; }
    finally { this.show = { ...this.show, busy: false }; this.requestUpdate(); }
  }
  private showActions() {
    return {
      onStart: () => { void this.showStep(async () => { const bridge = this.bridge; if (!bridge) return; this.show = { ...(await bridge.showStart()), busy: true, error: "" }; this.showPolling(true); }, t("show.err.start")); },
      onCancel: () => { void this.showStep(async () => { const bridge = this.bridge; if (!bridge) return; await bridge.showCancel(); this.showPolling(false); this.show = idleShow(); }, t("show.err.cancel")); },
      onPrivate: (n: number) => { void this.showStep(async () => { const bridge = this.bridge; if (!bridge) return; this.show = { ...(await bridge.showPrivate(n)), busy: true, error: "" }; }, t("show.err.private")); },
      onDone: () => { void this.showStep(async () => {
        const bridge = this.bridge; if (!bridge) return;
        this.showPolling(false);
        const draft = await bridge.showDone();
        this.show = idleShow();
        this.draftPanel = { draft, replace: null, busy: false, error: "" };
      }, t("show.err.draft")); },
      onSkills: () => { void this.openSkills(); },
    };
  }
  private draftActions() {
    const edit = (change: (panel: DraftPanel) => void) => { const panel = this.draftPanel; if (!panel) return; change(panel); panel.error = ""; this.requestUpdate(); };
    return {
      onClose: () => { this.draftPanel = null; this.requestUpdate(); },
      onTitle: (text: string) => edit((p) => { p.draft = { ...p.draft, title: text }; }),
      onWhen: (text: string) => edit((p) => { p.draft = { ...p.draft, when: text }; }),
      onStep: (k: number, text: string) => edit((p) => { p.draft = { ...p.draft, steps: p.draft.steps.map((s, i) => (i === k ? text : s)) }; }),
      onRemove: (k: number) => edit((p) => { p.draft = { ...p.draft, steps: p.draft.steps.filter((_, i) => i !== k) }; }),
      onAdd: () => edit((p) => { p.draft = { ...p.draft, steps: [...p.draft.steps, ""] }; }),
      onSave: () => { void this.saveDraft(); },
    };
  }
  private async saveDraft() {
    const bridge = this.bridge; const panel = this.draftPanel;
    if (!bridge || !panel || panel.busy) return;
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try {
      const steps = panel.draft.steps.map((step) => step.trim()).filter(Boolean);
      await bridge.saveSkill({ ...panel.draft, steps }, panel.replace);
      if (this.draftPanel !== panel) return;
      this.draftPanel = null;
      void this.loadSkillCount();
      if (this.skillsPanel) void this.openSkills();
    } catch (error: any) {
      if (this.draftPanel === panel) panel.error = this.cellSays(error, t("draft.notSaved"));
    } finally {
      if (this.draftPanel === panel) panel.busy = false;
      this.requestUpdate();
    }
  }
  private async openSkills() {
    const bridge = this.bridge;
    if (!bridge) return;
    const panel: SkillsPanel = this.skillsPanel ?? { skills: [], running: null, values: {}, busy: true, error: "" };
    this.skillsPanel = panel; panel.busy = true; this.requestUpdate();
    try { panel.skills = await bridge.skills(); this.skillCount = panel.skills.length; }
    catch (error: any) { panel.error = this.failure(error, t("skills.notLoaded")); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  private skillsActions() {
    const panel = () => this.skillsPanel;
    return {
      onClose: () => { this.skillsPanel = null; this.requestUpdate(); },
      onRun: (name: string | null) => {
        const p = panel(); if (!p) return;
        const skill = p.skills.find((s) => s.name === name) ?? null;
        p.running = skill?.name ?? null; p.values = skill ? Object.fromEntries(skill.parameters.map((k) => [k, skill.examples[k] ?? ""])) : {}; p.error = "";
        this.requestUpdate();
      },
      onValue: (param: string, text: string) => { const p = panel(); if (!p) return; p.values = { ...p.values, [param]: text }; this.requestUpdate(); },
      onGo: () => { void this.runSkill(); },
      onEdit: (skill: SavedSkill) => { this.skillsPanel = null; this.draftPanel = { draft: { title: skill.title, when: skill.when, site: skill.site, steps: [...skill.steps], examples: { ...skill.examples } }, replace: skill.name, busy: false, error: "" }; this.requestUpdate(); },
      onDelete: (name: string) => { void this.deleteSkill(name); },
    };
  }
  private async runSkill() {
    const bridge = this.bridge; const p = this.skillsPanel;
    if (!bridge || !p || !p.running || p.busy) return;
    p.busy = true; p.error = ""; this.requestUpdate();
    try {
      await bridge.runSkill(p.running, p.values, this.chats.selected, this.chats.selectedChat);
      this.skillsPanel = null;
      if (!this.wide) this.closeSheet();
    } catch (error: any) {
      p.error = this.cellSays(error, t("skills.notStarted"));
    } finally { p.busy = false; this.requestUpdate(); }
  }
  private async deleteSkill(name: string) {
    const bridge = this.bridge; const p = this.skillsPanel;
    if (!bridge || !p || p.busy) return;
    p.busy = true; this.requestUpdate();
    try { await bridge.deleteSkill(name); p.skills = p.skills.filter((s) => s.name !== name); this.skillCount = p.skills.length; }
    catch (error: any) { p.error = this.failure(error, t("skills.notDeleted")); }
    finally { p.busy = false; this.requestUpdate(); }
  }
  private instructionsActions() {
    const edit = (change: (panel: InstructionsPanel) => void) => { const panel = this.instructions; if (!panel) return; change(panel); panel.error = ""; this.requestUpdate(); };
    return {
      onClose: () => { this.instructions = null; this.requestUpdate(); },
      onName: (text: string) => edit((panel) => { panel.name = text; }),
      onJob: (text: string) => edit((panel) => { panel.job = text; }),
      onLines: (text: string) => edit((panel) => { panel.lines = text; }),
      onModel: (modelId: string) => edit((panel) => { panel.modelId = modelId; }),
      onOwnProfile: (on: boolean) => edit((panel) => { panel.ownProfile = on; }),
      onSave: () => { void this.saveInstructions(); },
    };
  }
  // 7r: the customer's latest message in the shown chat, once the cell has it (its pin keeps it as an instruction).
  private lastOwnMessage(): { messageId: string } | null {
    const rows = this.chat.rows;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!;
      if (row.kind === "customer") return !row.pending && row.messageId ? { messageId: row.messageId } : null;
    }
    return null;
  }
  // 7r: "Keep as instruction" on the customer's own message: one line added to the shown agent's instructions.
  private async keepInstruction(text: string) {
    const notify = this.noticeWriter();
    const bridge = this.bridge; const agentId = this.chats.selected;
    if (!bridge) return;
    try {
      const saved = await bridge.addInstruction(agentId, text);
      if (bridge !== this.bridge) return;
      this.agents.list = this.agents.list.map((agent) => agent.id === saved.id ? saved : agent);
      const kept = saved.instructions?.find((line) => line.text.toLowerCase() === text.toLowerCase());
      notify(kept && !kept.followed ? t("shell.kept.notFollowed", kept.why ?? t("shell.kept.why")) : "");
    } catch (error: any) {
      notify(this.failure(error, t("shell.kept.failed")));
    }
    this.requestUpdate();
  }

  // A Tallis-only place asked before the authenticated bootstrap says which runtime this is (a connect's return
  // /?account=, an old link) waits for it: it opens once the cell is known to be Tallis, never on a native cell.
  private deferredDestination: Destination | null = null;
  private openDeferredDestination() {
    const wanted = this.deferredDestination; this.deferredDestination = null;
    if (wanted && this.tallisTools()) this.selectDestination(wanted);
  }
  selectDestination(destination: Destination) {
    if (!this.tallisTools() && !["chats", "tasks", "settings"].includes(destination)) {
      this.deferredDestination = this.bridge?.runtime === null ? destination : null;
      destination = "chats";
    } else this.deferredDestination = null;
    // ui-simplify U5: "Where Tallis has been" is Settings > Connected sites; every way in (a card, a connect's return) lands there.
    if (destination === "connections") { this.settingsTab = "sites"; destination = "settings"; void this.loadConnections(); }
    else if (destination === "settings" && this.ui.destination !== "settings") this.settingsTab = null;
    // people-entry: People opens by the rail's place (task-first) or its route (#people); agents: the account menu.
    // ui-simplify: a page's flag, not the rail's list, so Settings > Tables opens Tables when the rail does not list it.
    if (destination !== "chats" && destination !== "settings" && destination !== "agents" && destination !== "tasks" && !tabOn(destination)) return;   // chats: the task list; settings: the account menu (lane trust)
    // phone-swipe (review f4): another screen of the app on a phone: the browser's view goes now (no 2-minute keep
    // behind a screen that has no switch); its session closes by its own id.
    if (!this.wide && destination !== "chats" && (this.pane.sheet || this.keeping)) this.leaveBrowser();


    if (!this.wide && destination === "chats" && this.pane.sheet) this.closeSheet();
    this.ui.destination = destination; this.ui.drawerOpen = false;
    if (destination === "chats") this.checkSavedCheckpoint(true);
    if (destination === "memory") { void this.loadMemory(); void this.loadBrain(); void this.loadOldChats(); }
    if (destination === "tables") void this.loadTables();
    if (destination === "people") { this.people.person = null; this.people.error = ""; void this.loadPeople(); }
    if (destination === "routines") void this.loadRoutines();
    if (destination === "files") void this.loadFiles();
    if (destination === "settings") void this.loadPlan();
    // native-push-ask: a native cell that can push shows the push row in Account.
    if (destination === "settings" && !this.tallisTools() && this.capabilities().notifications) void this.loadNotifications();
    if (destination === "settings" && this.tallisTools()) { void this.learned.load(); void this.loadShares(); void this.loadAccessLog(); void this.loadProblemReports(); void this.loadNotifications(); void this.loadTelegram(); void this.loadModels(); void this.loadPeopleTracking(); if (this.bridge) void this.loadApps(this.bridge); }
    if (destination !== "chats" && this.tallisTools()) void this.loadDeleted();
    // all-tasks: wide, the search box takes the keys at once; a phone keeps its keyboard down until a tap.
    this.requestUpdate();
    if (destination === "tasks" && this.wide) void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("[data-all-search]")?.focus());
  }
  // lane undo: a delete the cell kept for Undo. Deletes close together (several files) share one toast.
  private deletedNow(view: DeletedView) {
    const open = this.undoToast && !this.undoToast.busy && !this.undoToast.error ? this.undoToast.views : [];
    this.undoToast = { views: [...open.filter((v) => v.undoId !== view.undoId), view], busy: false, error: "" };
    this.stopUndoTimer(); this.undoLeft = TOAST_MS;
    void this.loadDeleted();
    this.requestUpdate();
  }
  // R2-1: the count runs only while the toast is in the page and the tab is seen (the next update arms it).
  private armUndoTimer() {
    const seen = this.undoToast !== null && document.visibilityState === "visible" && this.querySelector("[data-undo-toast]") !== null;
    if (seen && !this.undoTimer) {
      this.undoSince = Date.now();
      this.undoTimer = setTimeout(() => { this.undoTimer = null; this.undoToast = null; this.requestUpdate(); }, this.undoLeft);
    } else if (!seen && this.undoTimer) {
      this.undoLeft = Math.max(0, this.undoLeft - (Date.now() - this.undoSince));
      clearTimeout(this.undoTimer); this.undoTimer = null;
    }
  }
  private stopUndoTimer() { if (this.undoTimer) { clearTimeout(this.undoTimer); this.undoTimer = null; } }
  async loadDeleted() {
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      const list = await bridge.deletedList();
      if (bridge !== this.bridge) return;
      this.recentlyDeleted.list = list;
      if (list.length === 0) this.recentlyDeleted.open = false;
    } catch { /* the line is a convenience: it stays as it was */ }
    finally { this.requestUpdate(); }
  }
  // Undo of some deletes: each comes back in the cell, then the views that show them are read again. A refusal (the
  // item can no longer come back) is said in words, and the rest still come back.
  private async undoDeletes(views: readonly DeletedView[]): Promise<string> {
    const bridge = this.bridge;
    if (!bridge) return "";
    let problem = "";
    for (const view of views) {
      try { await bridge.undoDelete(view.undoId); }
      catch (error: any) { problem = this.failure(error, t("shell.undo.failed")); }
    }
    await this.reloadAfterUndo(new Set(views.map((v) => v.kind)));
    void this.loadDeleted();
    return problem;
  }
  private async reloadAfterUndo(kinds: Set<DeletedKind>) {
    const any = (...list: DeletedKind[]) => list.some((k) => kinds.has(k));
    const at = this.ui.destination;
    const work: Promise<unknown>[] = [];
    if (at === "memory" && any("memory", "order", "brain_page", "old_chat")) work.push(this.loadMemory(), this.loadBrain(), this.loadOldChats());
    if (at === "tables" && any("table", "table_row")) work.push(this.loadTables());
    if (at === "people" && any("table_row")) work.push(this.loadPeople());
    if (at === "files" && any("file")) work.push(this.loadFiles());
    if (at === "settings" && this.settingsTab === "sites" && any("shop", "site_access", "mail_allowed")) work.push(this.loadConnections());
    if (any("agent")) work.push(this.loadAgents());
    if (any("chat")) work.push(...(this.agents.list.length ? this.agents.list.map((agent) => agent.id) : [this.chats.selected]).map((agentId) => this.chatsUi.load(agentId)));
    const settings = this.emailSettings;
    if (settings && any("mail_allowed") && this.bridge) work.push(this.bridge.mailSettings().then((view) => { if (this.emailSettings === settings) settings.view = view; }).catch(() => {}));
    await Promise.all(work);
  }
  // R2-1: with the phone menu open, the Undo sits in the menu under its lists (where a chat or an agent was deleted), in
  // its flow, so it covers none of the menu's buttons (QW2); closed, it sits in the content.
  private undoInMenu() { return this.ui.drawerOpen && this.phone && !this.emailSettings; }
  // drawer-tasks (review item 8): on a phone the open menu is a modal drawer. The chat behind takes no taps or focus;
  // focus moves in to the task shown (scrolled into view, so it is visible on reopen), Escape closes it like Back, and
  // focus returns to the menu button when it closes and nothing else took it.
  private drawerModal() { return this.ui.drawerOpen && this.phone; }
  private drawerWas = false;
  private onDrawerKey = (event: KeyboardEvent) => this.drawerKey(event);
  private drawerKey(event: KeyboardEvent) {
    // ui-small-3 (DT2): Escape closes the title menu (Rename, Instructions); focus goes back to the title.
    if (event.key === "Escape" && !event.defaultPrevented && this.headerMenu) {
      event.preventDefault();
      this.headerMenu = false; this.requestUpdate();
      void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>(this.phone ? "[data-header-agent]" : "[data-title-menu]")?.focus());
      return;
    }
    if (event.key !== "Escape" || event.defaultPrevented || !this.drawerModal() || this.chatsUi.panel.menu || this.chatsUi.panel.renaming || this.accountOpen) return;
    event.preventDefault();
    this.ui.drawerOpen = false; this.requestUpdate();
  }
  private syncDrawer() {
    const open = this.drawerModal();
    if (open === this.drawerWas) return;
    this.drawerWas = open;
    const rail = this.querySelector<HTMLElement>("aside.rail");
    if (open) {
      rail?.querySelector<HTMLElement>(".task-row.selected")?.scrollIntoView({ block: "nearest" });
      rail?.focus({ preventScroll: true });
      return;
    }
    const focused = document.activeElement;
    if (!focused || focused === document.body || rail?.contains(focused)) this.querySelector<HTMLElement>("[data-open-menu]")?.focus({ preventScroll: true });
  }
  private undoToastActions() {
    return {
      undo: () => {
        const toast = this.undoToast;
        if (!toast || toast.busy) return;
        toast.busy = true; this.requestUpdate();
        // Newest first, like an undo stack: each item lands back in its own place (review F2).
        void this.undoDeletes([...toast.views].reverse()).then((problem) => {
          if (this.undoToast !== toast) return;
          if (problem) { toast.busy = false; toast.error = problem; } else { this.undoToast = null; this.stopUndoTimer(); }
          this.requestUpdate();
        });
      },
      dismiss: () => { this.undoToast = null; this.stopUndoTimer(); this.requestUpdate(); },
    };
  }
  private recentlyDeletedActions() {
    const recent = this.recentlyDeleted;
    return {
      toggle: () => { recent.open = !recent.open; this.requestUpdate(); },
      undo: (view: DeletedView) => {
        if (recent.busy) return;
        recent.busy = view.undoId; recent.error = ""; this.requestUpdate();
        void this.undoDeletes([view]).then((problem) => { recent.busy = null; recent.error = problem; this.requestUpdate(); });
      },
    };
  }
  // One client id per message: a second tap after a failure repeats it, and the cell answers with the
  // first response instead of starting anything new.
  // A quick action (Connect, Connect with all) sends its own text and leaves the draft alone; its id
  // is kept per text until confirmed, so tapping it again after a failure cannot send it twice.
  // lane voice-mode: a spoken request goes as a quick one (its own text, the box left alone); its answers are spoken,
  // and it offers Undo for a few seconds. Unsent, its words land in the box so nothing said is lost.
  async send(quick?: string, spoken = false) {
    // lane chats: a message sent right after New chat goes to the new chat, not the one before it.
    if (this.chatsUi.opening) await this.chatsUi.opening;
    const bridge = this.bridge; const text = (quick ?? this.ui.draft).trim();
    if (this.sending && quick === undefined && text) { this.sendAfter = true; return; }
    if (spoken && (!bridge || this.sending)) { if (text) this.spokenToBox(this.chats.currentKey, text); return; }
    if (!bridge || !text || this.sending) return;
    const quickKey = `${this.chats.currentKey}\n${text}`;
    const clientMessageId = (quick === undefined ? this.sendingId : this.quickIds.get(quickKey)) ?? bridge.newClientMessageId();
    if (quick === undefined) this.sendingId = clientMessageId; else this.quickIds.set(quickKey, clientMessageId);
    // files lane: the files attached to the box go with a typed message (never with a quick action).
    if (quick === undefined && this.attachments.some((a) => a.state === "uploading")) return;
    const files = quick === undefined ? this.attachments.flatMap((a) => (a.state === "ready" && a.file ? [a.file] : [])) : [];
    // point-at-page: a typed message carries the point once (never a quick action).
    const point = quick === undefined ? this.point : null;
    // named-agents lane: the message goes to the agent whose chat it was typed in, even if another is picked meanwhile.
    // lane chats: and to the chat it was typed in.
    const chat = this.chat; const agentId = this.chats.selected; const chatId = this.chats.selectedChat; const key = this.chats.currentKey;
    this.sending = true;
    // fair-usage (Codex review F4): the plan as it was when the customer sent, not after this job's own use.
    const rest = mayUseRestLine(this.plan);
    // QW8: the welcome's "Saved to Memory" was for the welcome; the next job does not carry it.
    this.saved = null;
    chat.addPending(clientMessageId, text, files, point?.label ?? ""); this.ui.followed = true;
    this.hint = false;   // F7d: the hint's kept row goes with the person's own send
    // fix-li LI6 (founder cell: the words stayed in the box while the cell took 20 s, so they were sent twice): the box
    // empties at once; a send that fails puts its words back (with its id, so Send repeats the same request).
    if (quick === undefined && this.ui.draft.trim() === text) this.ui.draft = "";
    this.requestUpdate();
    this.setNotice("", key);
    try {
      const response = await bridge.send(text, clientMessageId, files.map((file) => file.fileId), agentId, point?.pointId ?? null, chatId);
      if (point && this.point?.pointId === point.pointId) this.clearPoint();
      chat.confirmPending(clientMessageId, response.messageId);
      if (response.jobId) this.stats?.track("task_sent");   // product-analytics: a request, never its words
      if (this.aiLine) { this.aiLine = false; try { globalThis.localStorage?.setItem(AI_LINE_KEY, "seen"); } catch { /* this page only */ } }
      // QA8: a request was sent: the welcome goes.
      this.dropWelcome();
      // fair-usage: a job that may use the rest of the window or the week says so under the send (a line, not a card).
      if (rest && response.jobId) chat.noteUnder(response.messageId, rest);
      if (spoken && response.jobId) { this.voiceAnswers.follow(response.jobId); this.offerVoiceUndo(response.messageId, response.jobId, text, key); }
      // The box of the agent it went to is cleared, even if another agent's chat is open now.
      if (quick !== undefined) this.quickIds.delete(quickKey);
      // Words typed into the box while this one was on its way stay there (they are the next message).
      else {
        // fix-li LI6: words set aside when an earlier send of this message failed come back now (into an empty box).
        const aside = this.setAside.get(key) ?? ""; this.setAside.delete(key);
        if (this.chats.currentKey === key) { this.sendingId = null; if (aside && !this.ui.draft.trim()) this.ui.draft = aside; this.attachments = this.attachments.filter((a) => !a.file || !files.includes(a.file)); }
        else { const kept = this.compose.get(key); this.compose.set(key, { draft: kept?.draft.trim() ? kept.draft : aside, attachments: (kept?.attachments ?? []).filter((a) => !a.file || !files.includes(a.file)), sendingId: null }); }
      }
      void this.maybeAskPush();
    } catch (error: any) {
      chat.dropPending(clientMessageId);
      this.sendAfter = false;
      // A full queue (409): nothing was recorded; the text stays in the box to send later (parallel-jobs lane).
      this.setNotice(this.failure(error, quick === undefined ? t("shell.send.notConfirmed") : t("shell.send.notConfirmedQuick")), key);
      // Its id goes with the words: Send repeats the same request, so one the cell took but whose answer was lost does
      // not run twice (Codex review F1).
      if (spoken) { this.quickIds.delete(quickKey); this.spokenToBox(key, text, clientMessageId); }
      else if (quick === undefined) this.failedToBox(key, text, clientMessageId);
    } finally {
      this.sending = false; this.requestUpdate();
      if (this.sendAfter) { this.sendAfter = false; void this.send(); }
    }
  }
  // fix-li LI6: a typed message whose send failed goes back into its box alone, with its id, so Send repeats that same
  // request (the cell may have taken it; Codex review). Words typed meanwhile are set aside and come back into the box
  // once it is sent.
  private failedToBox(key: string, text: string, sendingId: string) {
    const draft = key === this.chats.currentKey ? this.ui.draft : this.compose.get(key)?.draft ?? "";
    if (draft.trim()) this.setAside.set(key, draft);
    if (key === this.chats.currentKey) { this.ui.draft = text; this.sendingId = sendingId; this.requestUpdate(); return; }
    const kept = this.compose.get(key);
    this.compose.set(key, { draft: text, attachments: kept?.attachments ?? [], sendingId });
  }
  private setAside = new Map<string, string>();
  // lane voice-mode: words said but not sent (a failure, Undo) go to the box of their chat, after what is there.
  // A failed send's id comes too (only into an empty box: words added to a draft are a new message).
  private spokenToBox(key: string, text: string, sendingId: string | null = null) {
    const draft = key === this.chats.currentKey ? this.ui.draft : this.compose.get(key)?.draft ?? "";
    const words = draft.trim() ? `${draft.replace(/\s+$/, "")} ${text}` : text;
    const id = draft.trim() ? null : sendingId;
    if (key === this.chats.currentKey) { this.ui.draft = words; if (id) this.sendingId = id; this.requestUpdate(); return; }
    const kept = this.compose.get(key);
    this.compose.set(key, { draft: words, attachments: kept?.attachments ?? [], sendingId: id ?? kept?.sendingId ?? null });
  }
  private offerVoiceUndo(messageId: string, jobId: string, text: string, key: string) {
    if (this.voiceUndoTimer) clearTimeout(this.voiceUndoTimer);
    this.voiceUndo = { messageId, jobId, text, key, busy: false, error: "" };
    this.voiceUndoTimer = setTimeout(() => this.endVoiceUndo(), VOICE_UNDO_MS);
  }
  private endVoiceUndo() {
    if (this.voiceUndoTimer) clearTimeout(this.voiceUndoTimer);
    this.voiceUndoTimer = null;
    if (this.voiceUndo?.busy) return;              // the stop on its way ends it
    this.voiceUndo = null; this.requestUpdate();
  }
  // Undo: the job stops as Edit stops it (a queued one is cancelled; the cell refuses after an outward step), it goes
  // quiet, and the words go back in the box to edit or say again.
  private async undoVoice() {
    const undo = this.voiceUndo; const bridge = this.bridge;
    if (!undo || !bridge || undo.busy) return;
    undo.busy = true; undo.error = ""; this.requestUpdate();
    const runId = this.voiceAnswers.runOf(undo.jobId);
    this.voiceAnswers.forget(undo.jobId);
    try {
      if (runId) await bridge.stopJob(runId); else await bridge.cancelQueued(undo.jobId);
      if (this.voiceUndo === undo) this.voiceUndo = null;
      this.spokenToBox(undo.key, undo.text);
    } catch (error: any) {
      undo.busy = false; undo.error = errorWords(error, t("shell.edit.notStopped"));
      if (this.voiceUndoTimer) clearTimeout(this.voiceUndoTimer);
      this.voiceUndoTimer = setTimeout(() => this.endVoiceUndo(), VOICE_UNDO_MS);
    } finally { this.requestUpdate(); }
  }
  // Cancel on a queued request: one call; the row changes only when the stream says it was cancelled.
  // round5-fixes item 7: Edit on the last message. Its job stops (a queued one is cancelled), then its words go back in
  // the box; the edited text is sent as a new request. The cell refuses after an outward step (409): Stop on the card.
  private editState = { messageId: "", busy: false, error: "" };
  private async editLast() {
    const target = this.chat.editable(); const bridge = this.bridge;
    if (!target || !bridge || this.editState.busy) return;
    this.editState = { messageId: target.messageId, busy: true, error: "" }; this.requestUpdate();
    try {
      if (target.runId) await bridge.stopJob(target.runId); else await bridge.cancelQueued(target.jobId);
      this.editState = { messageId: "", busy: false, error: "" };
      this.ui.draft = target.text; this.requestUpdate();
      await this.updateComplete;
      const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
      if (box) { box.value = this.ui.draft; box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    } catch (error) {
      this.editState = { messageId: target.messageId, busy: false, error: (error as Error).message || t("shell.edit.notStopped") };
      this.requestUpdate();
    }
  }

  async cancelQueued(jobId: string) {
    const row = this.chat.queued(jobId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "queued") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try { await bridge.cancelQueued(jobId); }
    catch (error: any) { row.busy = false; row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.queue.cancelUnconfirmed")); }
    finally { this.requestUpdate(); }
  }
  // input-bridge (BUGS NB5): Start this one instead on a request waiting on an earlier sign-in: that sign-in's run stops (its card may
  // be in another chat); this request then starts by itself. The answer shows on the queued row.
  async replaceSignIn(jobId: string, runId: string) {
    const row = this.chat.queued(jobId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "queued") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try {
      const answer = await bridge.stopJob(runId);
      row.busy = false;
      if (!answer?.stopped) row.error = t("shell.job.movedOn");
    } catch (error: any) { row.busy = false; row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.job.notStopped")); }
    finally { this.requestUpdate(); }
  }
  // drive-it slice 3: a contact card. Use is one call; the card closes on contact_closed from the stream (a lost answer
  // may still have been recorded, and a second Use gives the same request).
  private contactDraft(contactId: string, text: string) {
    const row = this.chat.contact(contactId);
    if (row && row.state === "open") { row.draft = text; this.requestUpdate(); }
  }
  // google-connect: a change card's Approve or Not now. The cell answers with the outcome (or the same one again on a
  // second tap); its closing event also reaches every other device.
  private async accountChangeAnswer(changeId: string, answer: "approved" | "rejected") {
    const row = this.chat.accountChange(changeId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try {
      const out = await bridge.answerAccountChange(changeId, answer, row.change.cardSha256);
      const ends = ["done", "not_done", "unknown", "rejected", "expired"];
      if (ends.includes(out?.state)) {
        row.state = out.state as typeof row.state;
        row.why = typeof out.why === "string" ? out.why.slice(0, 300) : null;
        row.proof = out.proof && typeof out.proof.title === "string" ? { title: out.proof.title.slice(0, 200), lines: Array.isArray(out.proof.lines) ? out.proof.lines.filter((l): l is string => typeof l === "string").slice(0, 6) : [], link: typeof out.proof.link === "string" && /^https?:\/\//.test(out.proof.link) ? out.proof.link : null } : null;
      }
    } catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("change.unknown")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  // ---- 7h: the table card, Undo, and the Tables tab ----------------------------------------------------------------
  private async tableCardAnswer(proposalId: string, answer: "approved" | "rejected") {
    const row = this.chat.tableCard(proposalId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try {
      const { tableId } = await bridge.answerTableProposal(proposalId, answer, answer === "approved" && row.name.trim() !== row.proposal.name ? row.name.trim() : undefined);
      row.state = answer; row.tableId = tableId;
    } catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.table.cardFailed")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  private async undoTable(runId: string, tableId: string) {
    const row = this.chat.tablesChanged(runId, tableId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.undone) return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try { const r = await bridge.undoTable(tableId, runId); row.undone = { removed: r.removed, restored: r.restored, kept: r.kept ?? 0 }; if (this.ui.destination === "tables") void this.loadTables(); }
    catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.table.undoFailed")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  async loadRoutines() {
    const bridge = this.bridge;
    if (!bridge) return;
    const load = ++this.routineLoads;
    this.routinesLoad = loadingLoad(this.routinesLoad); this.requestUpdate();
    try {
      const list = await bridge.routines();
      if (bridge !== this.bridge || load !== this.routineLoads) return;
      this.routinesLoad = settledLoad<readonly RoutineView[]>(list, list.length === 0);
    } catch (error: any) {
      if (load !== this.routineLoads) return;
      if (error instanceof ApiError && (error.status === 503 || error.status === 404)) this.routinesLoad = { phase: "unavailable", data: [], message: t("routines.notInCell") };
      else this.routinesLoad = failedLoad(this.routinesLoad, error);
    } finally { this.requestUpdate(); }
  }
  private routinesActions() {
    return {
      retry: () => { void this.loadRoutines(); },
      act: async (row: RoutineView, action: "pause" | "resume" | "delete") => {
        const bridge = this.bridge;
        if (!bridge || this.routinesPending) return;
        this.routinesPending = row.routineId; this.routinesError = ""; this.requestUpdate();
        try { await bridge.routineAction(row.routineId, action); }
        catch (error: any) { this.routinesError = this.failure(error, t("shell.didNotWork")); }
        finally { this.routinesPending = null; await this.loadRoutines(); }
      },
      openForm: (open: boolean) => {
        this.routineForm = open ? { ...newRoutineForm(), open: true } : newRoutineForm();
        if (open && this.bridge) this.routineRequestId = this.bridge.newClientMessageId();
        this.requestUpdate();
        if (open) void this.updateComplete.then(() => (this.renderRoot.querySelector("[data-routine-what]") as HTMLTextAreaElement | null)?.focus());
      },
      setForm: (patch: Partial<RoutineForm>) => { this.routineForm = { ...this.routineForm, ...patch }; this.requestUpdate(); },
      save: async () => {
        const bridge = this.bridge;
        const form = this.routineForm;
        if (!bridge || form.pending) return;
        this.routineForm = { ...form, pending: true, error: "" }; this.requestUpdate();
        const trigger = form.on === "page" ? { on: "page" as const, url: form.url.trim() }
          : { on: "mail" as const, ...(form.from.trim() ? { from: form.from.trim() } : {}), ...(form.words.trim() ? { words: form.words.trim() } : {}) };
        try {
          await bridge.makeRoutine({ text: form.text.trim(), trigger, requestId: this.routineRequestId });
          this.routineForm = newRoutineForm();
        } catch (error: any) {
          this.routineForm = { ...this.routineForm, pending: false, error: this.failure(error, t("shell.didNotWork")) };
        } finally { this.requestUpdate(); await this.loadRoutines(); }
      },
    };
  }
  async loadTables() {
    const bridge = this.bridge;
    if (!bridge) return;
    const load = ++this.tableLoads;
    this.tablesLoad = loadingLoad(this.tablesLoad); this.requestUpdate();
    try {
      // people-entry: Contacts lives in People; Tables keeps the customer's own tables.
      const all = await bridge.tables();
      if (bridge !== this.bridge || load !== this.tableLoads) return;
      this.contactsTable(all);
      const list = all.filter((tb) => tb.builtIn !== "contacts");
      this.tablesLoad = settledLoad<readonly TableView[]>(list, list.length === 0);
      if (!this.tablesPanel.open || !list.some((t) => t.tableId === this.tablesPanel.open)) this.tablesPanel.open = list[0]?.tableId ?? null;
      const contacts = list.find((table) => table.builtIn === "contacts");
      if (this.wantPeople && contacts) this.tablesPanel.open = contacts.tableId;
      this.wantPeople = false;
      await this.loadRows();
    } catch (error: any) {
      if (error instanceof ApiError && (error.status === 503 || error.status === 404)) this.tablesLoad = { phase: "unavailable", data: [], message: t("shell.tables.none") };
      else this.tablesLoad = failedLoad(this.tablesLoad, error);
    } finally { this.requestUpdate(); }
  }
  private async loadRows() {
    const bridge = this.bridge; const panel = this.tablesPanel; const open = panel.open;
    if (!bridge || !open) { panel.rows = null; return; }
    try { const page = await bridge.tableRows(open, panel.query.trim() ? { q: panel.query.trim() } : {}); if (panel.open === open) panel.rows = page; }
    catch (error: any) { panel.error = this.failure(error, t("shell.tables.rowsNotLoaded")); }
    finally { this.requestUpdate(); }
  }
  private async tablesChange(key: string, work: () => Promise<unknown>, fallback: string, after?: () => void) {
    const panel = this.tablesPanel;
    panel.pending = key; panel.error = ""; this.requestUpdate();
    try { await work(); after?.(); }
    catch (error: any) {
      panel.error = error instanceof ApiError && error.status === 409 ? t("shell.tables.changed") : this.failure(error, fallback);
      if (error instanceof ApiError && error.status === 409) panel.editing = null;
    } finally { panel.pending = null; await this.loadTables(); }
  }
  private tablesActions() {
    const panel = this.tablesPanel; const bridge = this.bridge!;
    const text = (cells: Record<string, string>) => Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, v.trim() === "" ? null : v]));
    return {
      retry: () => { void this.loadTables(); },
      // drive-it slice 4: a LinkedIn export into Contacts.
      pickImport: (file: File) => {
        panel.imported = null;
        void this.tablesChange("import", () => bridge.importContacts(file).then((preview) => { panel.importPreview = preview; }), t("shell.tables.unreadable"));
      },
      confirmImport: () => {
        const preview = panel.importPreview;
        if (!preview) return;
        void this.tablesChange("import", () => bridge.confirmContactsImport(preview.importId).then((result) => { panel.imported = result; void this.loadPeople(); }), t("shell.tables.contactsNotAdded"), () => { panel.importPreview = null; });
      },
      // people-entry: Undo takes the whole import back (rows it added go, rows it updated get back what they had).
      undoImport: () => {
        const done = panel.imported;
        if (!done?.runId || !done.tableId || done.busy || done.undone) return;
        done.busy = true; panel.error = ""; this.requestUpdate();
        void bridge.undoTable(done.tableId, done.runId)
          .then((r) => { done.undone = { removed: r.removed, restored: r.restored, kept: r.kept ?? 0 }; void this.loadPeople(); })
          .catch((error) => { panel.error = this.failure(error, t("shell.undo.failed")); })
          .finally(() => { done.busy = false; this.requestUpdate(); });
      },
      cancelImport: () => {
        const preview = panel.importPreview;
        panel.importPreview = null; this.requestUpdate();
        if (preview) void bridge.cancelContactsImport(preview.importId).catch(() => {});
      },
      open: (tableId: string) => { panel.open = tableId; panel.query = ""; panel.editing = null; panel.newRow = {}; void this.loadRows(); },
      search: (q: string) => { panel.query = q; this.requestUpdate(); if (this.tableSearchTimer) clearTimeout(this.tableSearchTimer); this.tableSearchTimer = setTimeout(() => { void this.loadRows(); }, 250); },
      setNewName: (v: string) => { panel.newName = v; this.requestUpdate(); },
      setNewColumns: (v: string) => { panel.newColumns = v; this.requestUpdate(); },
      create: () => {
        const columns = panel.newColumns.split(",").map((s) => s.trim()).filter(Boolean).map((name) => ({ name, type: "text" as const }));
        void this.tablesChange("create", () => bridge.createTable(panel.newName.trim(), columns).then((t) => { panel.open = t.tableId; }), t("shell.tables.notMade"), () => { panel.newName = ""; panel.newColumns = ""; });
      },
      edit: (row: import("@tallis/contracts").TableRow | null) => { panel.editing = row?.rowId ?? null; panel.editCells = row ? Object.fromEntries(Object.entries(row.cells).map(([k, v]) => [k, v === null ? "" : String(v)])) : {}; this.requestUpdate(); },
      setEditCell: (key: string, v: string) => { panel.editCells = { ...panel.editCells, [key]: v }; this.requestUpdate(); },
      save: (row: import("@tallis/contracts").TableRow) => { const open = panel.open!; void this.tablesChange(row.rowId, () => bridge.editTableRow(open, row.rowId, text(panel.editCells), row.revision), t("shell.tables.rowNotSaved"), () => { panel.editing = null; }); },
      deleteRow: (row: import("@tallis/contracts").TableRow) => { const open = panel.open!; void this.tablesChange(row.rowId, () => bridge.deleteTableRow(open, row.rowId), t("shell.tables.rowNotDeleted")); },
      setNewCell: (key: string, v: string) => { panel.newRow = { ...panel.newRow, [key]: v }; this.requestUpdate(); },
      addRow: () => { const open = panel.open!; void this.tablesChange("add", () => bridge.addTableRow(open, text(panel.newRow)), t("shell.tables.rowNotAdded"), () => { panel.newRow = {}; }); },
      exportCsv: (table: TableView) => { void this.exportTable(table.tableId); },
      deleteTable: (table: TableView) => { void this.tablesChange("table", () => bridge.deleteTable(table.tableId), t("shell.tables.notDeleted"), () => { panel.open = null; }); },
      openPerson: (rowId: string) => { void this.openPerson(rowId); },
    };
  }
  // people-entry: the built-in Contacts table's id and stages, from a list of the tables.
  private contactsTable(list: readonly TableView[]) {
    const contacts = list.find((tb) => tb.builtIn === "contacts");
    if (!contacts) return null;
    this.people.tableId = contacts.tableId;
    this.people.stages = contacts.columns.find((c) => c.key === "c_stage")?.choices ?? [];
    return contacts.tableId;
  }
  // people-entry: the People list (who needs the customer first), a page at a time; q finds by any cell.
  async loadPeople(more = false) {
    const bridge = this.bridge; const state = this.people;
    if (!bridge) return;
    const load = ++this.peopleLoads;
    const after = more ? state.next : null;
    state.list = loadingLoad(state.list); this.requestUpdate();
    try {
      if (!state.tableId) this.contactsTable(await bridge.tables());
      const page = await bridge.peopleList({ q: state.query.trim() || undefined, after: after ?? undefined });
      if (bridge !== this.bridge || load !== this.peopleLoads) return;
      const data = after ? [...state.list.data, ...page.people] : page.people;
      state.list = settledLoad<readonly import("./types").PersonListItem[]>(data, data.length === 0);
      state.total = page.total; state.next = page.next;
    } catch (error: any) {
      if (bridge !== this.bridge || load !== this.peopleLoads) return;
      if (error instanceof ApiError && (error.status === 503 || error.status === 404)) state.list = { phase: "unavailable", data: [], message: t("shell.tables.none") };
      else state.list = failedLoad(state.list, error);
    } finally { this.requestUpdate(); }
  }
  private peopleListActions() {
    const state = this.people;
    return {
      retry: () => { void this.loadPeople(); },
      search: (q: string) => { state.query = q; this.requestUpdate(); if (this.peopleSearchTimer) clearTimeout(this.peopleSearchTimer); this.peopleSearchTimer = setTimeout(() => { void this.loadPeople(); }, 250); },
      more: () => { void this.loadPeople(true); },
      open: (rowId: string) => { void this.openPerson(rowId); },
    };
  }
  // people-track: a person's view (from the People list or a nudge), the setting, and the exports.
  async openPerson(rowId: string) {
    const bridge = this.bridge;
    if (!bridge) return;
    if (this.ui.destination !== "people") this.selectDestination("people");
    this.people.loading = rowId; this.people.error = "";
    this.requestUpdate();
    try {
      const person = await bridge.person(rowId);
      if (this.people.loading !== rowId) return;
      this.people.person = person; this.people.followUp = person.followUp ?? ""; this.people.stage = person.stage ?? ""; this.people.notes = person.notes ?? "";
      if (!this.people.tableId) this.contactsTable(await bridge.tables());
    } catch (error) { this.people.person = null; this.people.error = this.failure(error, t("shell.people.notLoaded")); }
    finally { if (this.people.loading === rowId) this.people.loading = null; this.requestUpdate(); }
  }
  async loadPeopleTracking() {
    const bridge = this.bridge;
    if (!bridge) return;
    try { this.people.on = await bridge.peopleTracking(); this.requestUpdate(); } catch { /* an older cell: the switch stays off */ }
  }
  private async peopleOfferAnswer(on: boolean) {
    const row = this.chat.peopleOffer(); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try { await bridge.setPeopleTracking(on, "offer"); row.state = on ? "yes" : "not_now"; this.people.on = on; }
    catch (error) { row.error = this.failure(error, t("shell.settingNotSaved")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  private peopleActions() {
    const bridge = this.bridge!; const state = this.people;
    return {
      close: () => { state.person = null; state.loading = null; state.error = ""; void this.loadPeople(); },
      setFollowUp: (v: string) => { state.followUp = v; this.requestUpdate(); },
      setStage: (v: string) => { state.stage = v; this.requestUpdate(); },
      setNotes: (v: string) => { state.notes = v; this.requestUpdate(); },
      // Only what changed is written, with the row's revision (a change made meanwhile says so, nothing is lost).
      save: () => {
        const p = state.person;
        if (!p || state.pending) return;
        const cells: Record<string, string | null> = {};
        if (state.followUp !== (p.followUp ?? "")) cells.c_follow_up = state.followUp || null;
        if (state.stage !== (p.stage ?? "")) cells.c_stage = state.stage || null;
        if (state.notes !== (p.notes ?? "")) cells.c_notes = state.notes.trim() ? state.notes : null;
        if (!Object.keys(cells).length) return;
        state.pending = "save"; state.error = ""; this.requestUpdate();
        void (async () => {
          try {
            const tableId = state.tableId ?? this.contactsTable(await bridge.tables());
            if (!tableId) throw new Error("no contacts");
            await bridge.editTableRow(tableId, p.rowId, cells, p.revision);
            if (state.person?.rowId === p.rowId) await this.openPerson(p.rowId);   // not when the customer went back meanwhile
          } catch (error) { state.error = error instanceof ApiError && error.status === 409 ? t("shell.tables.changed") : this.failure(error, t("shell.tables.rowNotSaved")); }
          finally { state.pending = null; this.requestUpdate(); }
        })();
      },
      // Remove: the row goes to Recently deleted (its Undo), back to the list.
      remove: () => {
        const p = state.person; const tableId = state.tableId;
        if (!p || !tableId || state.pending) return;
        state.pending = "remove"; state.error = ""; this.requestUpdate();
        void bridge.deleteTableRow(tableId, p.rowId)
          .then(() => { state.person = null; void this.loadPeople(); void this.loadDeleted(); })
          .catch((error) => { state.error = this.failure(error, t("shell.tables.rowNotDeleted")); })
          .finally(() => { state.pending = null; this.requestUpdate(); });
      },
      download: (rowId: string | null, kind: "md" | "csv" | "zip") => {
        void (async () => {
          try {
            const { blob, name } = await bridge.peopleFile(rowId, kind);
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url; link.download = name; link.rel = "noopener";
            document.body.append(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
          } catch (error) { state.error = this.failure(error, t("shell.download.notStarted")); this.requestUpdate(); }
        })();
      },
      setTracking: (on: boolean) => {
        if (state.pending) return;
        state.pending = "tracking"; state.error = ""; this.requestUpdate();
        void bridge.setPeopleTracking(on, "settings").then(() => { state.on = on; const row = this.chat.peopleOffer(); if (row?.state === "open") row.state = on ? "yes" : "not_now"; })
          .catch((error) => { state.error = this.failure(error, t("shell.settingNotSaved")); })
          .finally(() => { state.pending = null; this.requestUpdate(); });
      },
    };
  }
  async exportTable(tableId: string) {
    const bridge = this.bridge;
    if (!bridge) return;
    try {
      const { blob, name } = await bridge.exportTable(tableId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = name; link.rel = "noopener";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error: any) { this.tablesPanel.error = this.failure(error, t("shell.download.notStarted")); this.requestUpdate(); }
  }
  private async contactUse(contactId: string) {
    const row = this.chat.contact(contactId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open" || !row.draft.trim()) return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try { const { jobId } = await bridge.useContact(contactId, row.draft, true); row.state = "used"; row.jobId = jobId; row.how = "send"; }
    catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.contact.unconfirmed")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  // send-once item 4: a run works and nothing waits for the customer (an open approval or help card).
  agentDriving(): boolean {
    const states = this.chats.all();
    if (!states.some((state) => state.running)) return false;
    return !states.some((state) => state.liveRows().some((row) =>
      (row.kind === "approval" && !row.answer && !row.byContact) || (row.kind === "help" && !row.closed)));
  }
  // send-once: Try again on a "Not sent" result. One call; a lost answer may still have started it, so the button says to
  // tap again (the cell gives the same job).
  private async retryNotSent(receiptId: string) {
    const bridge = this.bridge;
    const row = this.chats.all().flatMap((state) => state.rows).find((r): r is Extract<ChatRow, { kind: "receipt" }> => r.kind === "receipt" && r.receipt.id === receiptId);
    if (!row || !bridge || row.retry !== "idle") return;
    row.retry = "busy"; row.retryError = ""; this.requestUpdate();
    try { await bridge.retryNotSent(receiptId); row.retry = "done"; }
    catch (error: any) { row.retry = "idle"; row.retryError = error?.name === "AbortError" ? "" : errorWords(error, t("shell.retry.unconfirmed")); }
    finally { this.requestUpdate(); }
  }
  // Lane recheck (decision 46): the customer's answer on an unknown outcome's own row. It only records what they saw;
  // nothing is ever tried again. The broker's receipt (settledBy customer) then comes through the stream.
  private async resolveRow(attemptId: string, state: "done" | "not_done") {
    const bridge = this.bridge;
    const row = this.chats.all().flatMap((s) => s.rows).find((r): r is Extract<ChatRow, { kind: "receipt" }> => r.kind === "receipt" && r.receipt.attemptId === attemptId && r.receipt.state === "unknown");
    if (!row || !bridge) return;
    row.answer ??= { busy: false, recorded: null, error: "" };
    if (row.answer.busy || row.answer.recorded) return;
    row.answer.busy = true; row.answer.error = ""; this.requestUpdate();
    try {
      await bridge.resolve(attemptId, state, state === "done" ? "The customer says it was sent." : "The customer says it was not sent.");
      row.answer.recorded = state;
    } catch (error: any) { row.answer.error = this.failure(error, t("shell.answerNotRecorded")); }
    finally { row.answer.busy = false; this.requestUpdate(); }
  }
  private async contactDismiss(contactId: string) {
    const row = this.chat.contact(contactId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try { await bridge.dismissContact(contactId); row.state = "dismissed"; }
    catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.couldNotSave")); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  // privacy-guard (decision 76): the card's Yes or Leave it out. A card the cell already closed (the task ended) shows so.
  private async privateAskAnswer(askId: string, answer: "yes" | "leave_out") {
    const row = this.chat.privateAsk(askId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.answer) return;
    row.busy = true; row.error = ""; this.requestUpdate();
    // The cell's closing event is the record; this only fills in when it has not come yet (Codex review 3).
    try { await bridge.answerPrivateAsk(askId, answer); row.answer = answer; }
    catch (error: any) {
      if (error?.status === 409) row.answer ??= "expired";
      else row.error = error?.name === "AbortError" ? "" : t("chat.privateAsk.failed");
    }
    finally { row.busy = false; this.requestUpdate(); }
  }
  // Message: the customer writes the text, so the box gets "Message <link>: " and the focus.
  async startMessage(url: string) {
    this.ui.draft = t("shell.messagePrefill", url); this.requestUpdate();
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
    if (box) { box.value = this.ui.draft; box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }
  // Each tap calls /broker/answer once. The card is locked from the tap and closes only on
  // approval_closed from the stream. A lost response may still have been recorded, so only a definite
  // refusal (400 or 404: the cell recorded nothing) unlocks it; anything else waits for the stream.
  // lane phone-calls: the page's call desk, made once a bridge is there.
  private callDesk: CallDesk | null = null;
  calls(): CallDesk {
    this.callDesk ??= new CallDesk({
      list: () => this.bridge ? this.bridge.calls() : Promise.resolve([]),
      end: (attemptId) => this.bridge ? this.bridge.endCall(attemptId) : Promise.reject(new Error("offline")),
      transcript: (attemptId) => this.bridge ? this.bridge.callTranscript(attemptId) : Promise.reject(new Error("offline")),
      update: () => this.requestUpdate(),
    });
    return this.callDesk;
  }
  async answer(proposalId: string, answer: "approved" | "rejected") {
    const card = this.chat.approval(proposalId); const bridge = this.bridge;
    if (!card || !bridge || card.answer || card.sending || card.sent) return;
    card.sending = answer; card.sent = true; card.sentAnswer = answer; card.error = ""; this.requestUpdate();
    // An approval carries the card's action hash: the cell and the broker approve only the action it shows.
    // reject-reason: a no carries the customer's words from the reject line, when they wrote any.
    const reason = answer === "rejected" && card.rejecting ? card.reasonDraft : "";
    try { await bridge.answer(proposalId, answer, answer === "approved" ? card.actionSha256 : null, reason); if (answer === "approved") this.askInvite(proposalId); if (answer === "approved" && card.action === "phone.call") this.calls().watch(); }
    catch (error: any) {
      const definite = error instanceof ApiError && (error.status === 400 || error.status === 404);
      if (definite) { card.sent = false; card.sentAnswer = null; }
      card.error = error?.name === "AbortError" ? "" : definite ? [errorWords(error, ""), t("shell.answer.nothingRecorded")].filter(Boolean).join(" ")
        : [errorWords(error, ""), t("shell.answer.unconfirmed")].filter(Boolean).join(" ");
    }
    finally { card.sending = null; this.requestUpdate(); }
  }
  // reject-reason: Reject opens the reason line (focused); Cancel closes it and keeps the card as it was.
  async rejectLine(proposalId: string, open: boolean) {
    const card = this.chat.approval(proposalId);
    if (!card || card.answer || card.sending || card.sent) return;
    card.rejecting = open; card.error = "";
    if (!open) card.reasonDraft = "";
    this.requestUpdate();
    if (!open) return;
    await this.updateComplete;
    this.querySelector<HTMLInputElement>(`[data-proposal="${CSS.escape(proposalId)}"] [data-reject-reason]`)?.focus();
  }
  rejectInput(proposalId: string, text: string) {
    const card = this.chat.approval(proposalId);
    if (card) card.reasonDraft = text;
  }
  // Sign in on a help card: the browser shows (beside the chat, or over it on a narrow screen), the customer's own.
  async signIn(helpId: string) {
    const help = this.chat.help(helpId);
    if (!help || !this.bridge || help.busy || help.closed) return;
    help.pane = true; this.driven = false;
    if (this.wide) this.openPaneFor("help");
    else { this.openSheet(); return; }
    this.pane = { ...this.pane, moved: false, note: "" };
    this.syncPane(); this.requestUpdate();
  }
  private helpPageTimer: ReturnType<typeof setInterval> | null = null;
  private async readHelpPage() {
    const help = this.taskHelp(); const bridge = this.bridge;
    if (!help || !bridge || help.busy || (this.wide && !this.pane.wanted)) return;
    help.shownAt ??= Date.now();
    const page = await bridge.helpPage().catch(() => null);
    // A failed read or another request cannot establish that this sign-in finished.
    help.pageSignIn = page && page.helpId === help.helpId && page.page !== null ? page.page === "sign_in" : undefined;
    if (help.pageSignIn === false && SIGN_IN_REASON.test(help.reason)) help.still = false;
    this.requestUpdate();
  }
  async handback(helpId: string, anyway = false) {
    const help = this.chat.help(helpId); const bridge = this.bridge;
    if (!help || !bridge || help.busy || help.handedBack || help.closed || help.handbackFailed) return;
    help.busy = true; help.error = ""; this.requestUpdate();
    try { await bridge.handback(helpId, anyway); help.handedBack = true; help.still = false; if (!this.wide && this.pane.sheet) this.closeSheet(); }
    // first-login (BUG MO2): the page still shows a sign-in: the card and the Browser screen say so; nothing is claimed.
    catch (error: any) { if (error instanceof ApiError && error.code === "still_sign_in") help.still = true; else { help.handbackFailed = true; help.error = t("shell.handback.failed"); if (!this.wide && this.pane.sheet) this.closeSheet(); } }
    finally { help.busy = false; this.requestUpdate(); }
  }
  // Clearing is not retrying: it records the customer's word and starts nothing. The banner goes only
  // on stop_cleared.
  async clearStop() {
    const stop = this.chat.stop; const bridge = this.bridge;
    if (!stop || !bridge || stop.busy || stop.clearing) return;
    stop.busy = true; stop.error = ""; this.requestUpdate();
    try { await bridge.clearStop(); if (this.chat.stop === stop) stop.clearing = true; }
    catch (error: any) { stop.error = this.failure(error, t("shell.stop.stillInPlace")); }
    finally { stop.busy = false; this.requestUpdate(); }
  }
  // site-guard lane: "Try again now" on a site stopped for the day, after the customer read why. One call; the line
  // goes only on site_stop_cleared. It records the customer's word and retries nothing by itself: a request waiting
  // for that site may start.
  async tryAgainSite(site: string) {
    const stop = this.chat.siteStop(site); const bridge = this.bridge;
    if (!stop || !bridge || stop.busy || stop.clearing) return;
    stop.busy = true; stop.error = ""; this.requestUpdate();
    try { await bridge.clearSiteStop(site); if (this.chat.siteStop(site) === stop) stop.clearing = true; }
    catch (error: any) { stop.error = this.failure(error, t("shell.siteStop.stillInPlace")); }
    finally { stop.busy = false; this.requestUpdate(); }
  }
  async resolve(attemptId: string, state: "done" | "not_done") {
    const stop = this.chat.stop; const bridge = this.bridge;
    if (!stop || !bridge || stop.busy || stop.resolved.has(attemptId)) return;
    stop.busy = true; stop.error = ""; this.requestUpdate();
    try {
      await bridge.resolve(attemptId, state, state === "done" ? "The customer says it was sent." : "The customer says it was not sent.");
      stop.resolved.set(attemptId, state);
    } catch (error: any) { stop.error = this.failure(error, t("shell.answerNotRecorded")); }
    finally { stop.busy = false; this.requestUpdate(); }
  }
  // Open: GET /mail/:mailId with this session, into the dialog. A later answer for a mail that is no
  // longer the open one is dropped.
  async openMail(mailId: string) {
    const bridge = this.bridge;
    if (!bridge) return;
    const panel: MailPanel = { mailId, busy: true, error: "", view: null };
    this.mailPanel = panel; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>("[data-close-mail]")?.focus());
    try {
      const view = await bridge.mail(mailId);
      if (this.mailPanel === panel) panel.view = view;
    } catch (error: any) {
      if (this.mailPanel === panel) panel.error = this.failure(error, t("shell.mail.notOpened"));
    } finally { panel.busy = false; this.requestUpdate(); }
  }
  closeMail() {
    const mailId = this.mailPanel?.mailId;
    this.mailPanel = null; this.requestUpdate();
    if (mailId) void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>(`[data-open-mail="${CSS.escape(mailId)}"]`)?.focus());
  }
  // 7d: the email settings dialog. One request at a time; every answer is the whole settings view.
  async openEmailSettings() {
    const bridge = this.bridge;
    if (!bridge) return;
    const panel = closedEmailSettings();
    this.emailSettings = panel; this.ui.drawerOpen = false; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>("[data-close-email]")?.focus());
    await this.emailChange(panel, () => bridge.mailSettings(), t("shell.email.notOpened"));
  }
  closeEmailSettings() {
    this.emailSettings = null; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>("[data-open-email]")?.focus());
  }
  private async emailChange(panel: EmailSettingsPanel, work: () => Promise<MailSettingsView>, fallback: string, after?: () => void) {
    panel.busy = true; panel.error = ""; this.requestUpdate();
    try {
      const view = await work();
      if (this.emailSettings !== panel) return;
      panel.view = view; this.deliveryMail = view; after?.();
    } catch (error: any) {
      if (this.emailSettings === panel) panel.error = error?.name === "AbortError" ? "" : errorWords(error, fallback);
    } finally { panel.busy = false; this.requestUpdate(); }
  }
  private emailActions() {
    const panel = this.emailSettings!; const bridge = this.bridge;
    const update = () => this.requestUpdate();
    const setHandle = (handle: string) => {
      if (!bridge) return;
      void this.emailChange(panel, () => bridge.setHandle(handle), t("shell.email.handleNotChanged"), () => {
        panel.editingHandle = false; panel.handleDraft = ""; panel.confirmHandle = null;
      });
    };
    return {
      onClose: () => this.closeEmailSettings(),
      onEditHandle: (on: boolean) => { panel.editingHandle = on; panel.handleDraft = ""; panel.confirmHandle = null; panel.error = ""; update(); },
      onHandleDraft: (text: string) => { panel.handleDraft = text.trim().toLowerCase(); update(); },
      // Changing an existing address retires it for good, so it asks first; the first one does not.
      onSubmitHandle: () => {
        if (!panel.handleDraft || handleProblem(panel.handleDraft) !== null || panel.busy) return;
        if (panel.view?.address) { panel.confirmHandle = panel.handleDraft; update(); } else setHandle(panel.handleDraft);
      },
      onConfirmHandle: () => { if (panel.confirmHandle && !panel.busy) setHandle(panel.confirmHandle); },
      onCancelConfirm: () => { panel.confirmHandle = null; update(); },
      onAddDraft: (text: string) => { panel.addDraft = text; update(); },
      onAdd: () => {
        const address = panel.addDraft.trim();
        if (!bridge || !address || panel.busy) return;
        void this.emailChange(panel, () => bridge.addAllowed(address), t("shell.email.notAdded"), () => { panel.addDraft = ""; });
      },
      onRemove: (address: string) => {
        if (!bridge || panel.busy) return;
        void this.emailChange(panel, () => bridge.removeAllowed(address), t("shell.email.notRemoved"));
      },
      onNotices: (on: boolean, to?: string) => {
        if (!bridge || panel.busy) return;
        void this.emailChange(panel, () => bridge.setNotices(on, to), t("shell.notSavedTryAgain"));
      },
    };
  }
  // Connections lane: back from a site's approval page (/?shop=...): the address bar is cleaned and the
  // Connections tab opens with the cell's view (the key was checked and kept, or refused, before the page came back).
  private shopReturn() {
    const back = new URLSearchParams(window.location.search).get("shop");
    if (back === null) return;
    try { window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.hash}`); } catch { /* stays */ }
    if (!this.session) return;
    this.connectionsPanel = newConnectionsPanel(["return", "connected", "cancelled", "failed"].includes(back) ? back : null);
    this.selectDestination("connections");
  }
  // google-connect: back from the consent page (/?account=...): the address bar is cleaned and the Connections tab opens
  // with the cell's card (the grant was kept, or nothing was, before the page came back).
  private accountReturn() {
    const back = new URLSearchParams(window.location.search).get("account");
    if (back === null) return;
    try { window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.hash}`); } catch { /* stays */ }
    if (!this.session) return;
    this.accountPanel = newAccountPanel(accountBackValue(back));
    this.selectDestination("connections");
  }
  private resetConnections() {
    this.connectionsGen += 1;
    this.connectionsLoad = emptyLoad<ConnectionsView | null>(null); this.connectionsPanel = newConnectionsPanel(); this.accessPanel = newAccessPanel();
    this.accountPanel = newAccountPanel();
    this.appsPanel = newAppsPanel();
  }
  // mcp-client: back from an app's consent page (/?connector=...): the address bar is cleaned and the Connections tab
  // opens with the cell's list (the tokens were kept, or nothing was, before the page came back).
  private appsReturn() {
    const back = new URLSearchParams(window.location.search).get("connector");
    if (back === null) return;
    try { window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.hash}`); } catch { /* stays */ }
    if (!this.session) return;
    this.appsPanel = newAppsPanel(appsBackValue(back));
    this.selectDestination("connections");
  }
  private async loadApps(bridge: TallisBridge) {
    const panel = this.appsPanel;
    if (panel.busy) return;
    try { const view = await bridge.apps(); if (bridge === this.bridge && panel === this.appsPanel) panel.view = view; } catch { /* the list stays */ }
    this.requestUpdate();
  }
  // One tap: the cell's hop, then the app's consent page. `rows`: the agent's offer cards that asked for it.
  private async appConnect(serverId: string, rows: { busy: boolean; error: string }[] = []) {
    const bridge = this.bridge; const panel = this.appsPanel;
    if (!bridge || panel.busy || rows.some((row) => row.busy)) return;
    panel.busy = serverId; panel.error = null; for (const row of rows) { row.busy = true; row.error = ""; }
    this.requestUpdate();
    try {
      window.location.assign(await bridge.connectApp(serverId, window.location.origin));
    } catch (error: any) {
      const text = error?.name === "AbortError" ? "" : error instanceof ApiError ? error.message : t("account.notStarted");
      panel.error = text || null; for (const row of rows) row.error = text;
      panel.busy = null; for (const row of rows) row.busy = false;
      this.requestUpdate();
    }
  }
  private async appAdd() {
    const bridge = this.bridge; const panel = this.appsPanel;
    const address = panel.address.trim();
    if (!bridge || panel.busy || !address) return;
    panel.busy = "add"; panel.addError = null; this.requestUpdate();
    try {
      window.location.assign(await bridge.addApp(address, window.location.origin));
    } catch (error: any) {
      panel.addError = error?.name === "AbortError" ? null : error instanceof ApiError ? error.message : t("apps.notAdded");
      panel.busy = null; this.requestUpdate();
    }
  }
  private async appAction(serverId: string, work: (bridge: TallisBridge) => Promise<AppsPanel["view"]>, fallback: string) {
    const bridge = this.bridge; const panel = this.appsPanel;
    if (!bridge || panel.busy) return;
    panel.busy = serverId; panel.error = null; panel.back = null; this.requestUpdate();
    try { const view = await work(bridge); if (panel === this.appsPanel) panel.view = view; }
    catch (error: any) { if (panel === this.appsPanel && error?.name !== "AbortError") panel.error = error instanceof ApiError ? error.message : fallback; }
    finally { panel.busy = null; this.requestUpdate(); }
  }
  private appsActions() {
    return {
      onConnect: (serverId: string) => { void this.appConnect(serverId); },
      onDisconnect: (serverId: string) => { void this.appAction(serverId, (bridge) => bridge.disconnectApp(serverId), t("account.notDisconnected")); },
      onCancel: () => { void this.appAction("cancel", (bridge) => bridge.cancelApp(), t("account.notCancelled")); },
      onAddressInput: (value: string) => { this.appsPanel.address = value.slice(0, 2000); this.appsPanel.addError = null; this.requestUpdate(); },
      onAdd: () => { void this.appAdd(); },
    };
  }
  // mcp-client: an app call card's answer. The cell makes the call once; the card shows the app's answer or why not.
  private async appCallAnswer(callId: string, answer: "approved" | "rejected") {
    const row = this.chat.appCall(callId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "open") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try {
      const out = await bridge.answerAppCall(callId, answer, row.call.cardSha256);
      if (["done", "not_done", "unknown", "rejected", "expired"].includes(out?.state)) { row.state = out.state as typeof row.state; row.line = typeof out.line === "string" ? out.line.slice(0, 600) : null; }
    } catch (error: any) { row.error = error?.name === "AbortError" ? "" : error instanceof ApiError ? error.message : t("change.unknown"); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  private async appCallSettle(callId: string, happened: boolean) {
    const row = this.chat.appCall(callId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.state !== "unknown") return;
    row.busy = true; row.error = ""; this.requestUpdate();
    try {
      const out = await bridge.settleAppCall(callId, happened);
      if (out?.state === "done" || out?.state === "not_done") { row.state = out.state; row.line = typeof out.line === "string" ? out.line.slice(0, 600) : null; }
    } catch (error: any) { row.error = error?.name === "AbortError" ? "" : error instanceof ApiError ? error.message : t("apps.call.notSaved"); }
    finally { row.busy = false; this.requestUpdate(); }
  }
  // google-connect: the card's read, next to the list's (a failure leaves the card as it was; the list says why).
  private async loadAccount(bridge: TallisBridge) {
    const panel = this.accountPanel;
    if (panel.busy) return;
    try { const card = await bridge.account(); if (bridge === this.bridge && panel === this.accountPanel) panel.card = card; } catch { /* the card stays */ }
    this.requestUpdate();
  }
  // One tap: the cell's hop, then the consent page. `rows`: the agent's offer cards that asked for it (busy and errors).
  private async accountConnect(rows: { busy: boolean; error: string }[] = []) {
    const bridge = this.bridge; const panel = this.accountPanel;
    if (!bridge || panel.busy || rows.some((row) => row.busy)) return;
    panel.busy = true; panel.error = null; for (const row of rows) { row.busy = true; row.error = ""; }
    this.requestUpdate();
    try {
      window.location.assign(await bridge.connectAccount(window.location.origin));
    } catch (error: any) {
      const text = errorWords(error, t("account.notStarted"));
      panel.error = text || null; for (const row of rows) row.error = text;
      panel.busy = false; for (const row of rows) row.busy = false;
      this.requestUpdate();
    }
  }
  private async accountAction(work: (bridge: TallisBridge) => Promise<AccountPanel["card"]>, fallback: string) {
    const bridge = this.bridge; const panel = this.accountPanel;
    if (!bridge || panel.busy) return;
    panel.busy = true; panel.error = null; panel.back = null; this.requestUpdate();
    try { const card = await work(bridge); if (panel === this.accountPanel) panel.card = card; }
    catch (error: any) { if (panel === this.accountPanel && error?.name !== "AbortError") panel.error = errorWords(error, fallback); }
    finally { panel.busy = false; this.requestUpdate(); }
  }
  private accountActions() {
    return {
      onConnect: () => { void this.accountConnect(); },
      onDisconnect: () => { void this.accountAction((bridge) => bridge.disconnectAccount(), t("account.notDisconnected")); },
      onCancel: () => { void this.accountAction((bridge) => bridge.cancelAccount(), t("account.notCancelled")); },
    };
  }
  async loadConnections() {
    const bridge = this.bridge;
    // Never next to a card action (review f5): the action ends with the cell's own view.
    if (!bridge || this.connectionsPanel.busy || this.accessPanel.busy) return;
    const gen = ++this.connectionsGen;
    const current = () => bridge === this.bridge && gen === this.connectionsGen;
    this.connectionsLoad = loadingLoad(this.connectionsLoad); this.requestUpdate();
    void this.loadAccount(bridge);
    void this.loadApps(bridge);
    try {
      // The whole list (access lane); a cell from before it answers 404 there, so only its connection cards show.
      const access = await bridge.access().catch((error: any) => { if (error instanceof ApiError && error.status === 404) return null; throw error; });
      const view = access ? (access.connections ?? { cards: [], canConnect: false, dismissed: [] }) : await bridge.connections();
      if (current()) {
        this.accessPanel.view = access;
        const empty = view.cards.length === 0 && !access?.sites.length && !access?.research.length && !access?.email;
        this.connectionsLoad = settledLoad<ConnectionsView | null>(view, empty);
      }
    } catch (error: any) {
      if (current()) this.connectionsLoad = failedLoad(this.connectionsLoad, error);
    } finally { this.requestUpdate(); }
  }
  // One card action at a time; each ends with the cell's own view again (the answer's, or a fresh read).
  private async siteAction(service: SiteService, work: (bridge: TallisBridge) => Promise<ConnectionsView | void>, fallback: string) {
    const bridge = this.bridge; const panel = this.connectionsPanel;
    if (!bridge || panel.busy || this.accessPanel.busy) return;
    const gen = ++this.connectionsGen;
    panel.busy = service; panel.error = null; this.requestUpdate();
    let view: ConnectionsView | void = undefined;
    try { view = await work(bridge); }
    catch (error: any) {
      if (panel === this.connectionsPanel && error?.name !== "AbortError") panel.error = { service, text: errorWords(error, fallback) };
    } finally { panel.busy = null; this.requestUpdate(); }
    if (bridge !== this.bridge || panel !== this.connectionsPanel) return;
    // No read ran during the action (loadConnections waits), so gen moved only for a new session.
    if (view && gen === this.connectionsGen) { this.connectionsLoad = settledLoad<ConnectionsView | null>(view, view.cards.length === 0 && !this.accessPanel.view?.sites.length && !this.accessPanel.view?.research.length && !this.accessPanel.view?.email); this.requestUpdate(); }
    else await this.loadConnections();
  }
  // The site's address for a connect: this card's, else the other card's (one site per Tallis), else the one typed.
  private siteAddressFor(service: SiteService) {
    const cards = this.connectionsLoad.data?.cards ?? [];
    const own = cards.find((c) => c.service === service)?.address;
    const other = cards.find((c) => c.service !== service && c.status !== "disconnected")?.address;
    return own ?? other ?? this.connectionsPanel.address.trim();
  }
  private connectionsActions() {
    const panel = this.connectionsPanel;
    const update = () => this.requestUpdate();
    return {
      onRetry: () => { void this.loadConnections(); },
      onOpenForm: (service: SiteService | null) => { panel.form = service; panel.manual = false; panel.error = null; panel.revoke = null; panel.address = ""; panel.back = null; update(); },
      onAddress: (text: string) => { panel.address = text; update(); },
      onConnect: (service: SiteService) => {
        const address = this.siteAddressFor(service);
        if (!address && service === "woocommerce") return;
        void this.siteAction(service, async (bridge) => { window.location.assign(await bridge.connect(service, address, window.location.origin)); }, t("shell.site.notStarted"));
      },
      onManual: (on: boolean) => { panel.manual = on; panel.error = null; update(); },
      onManualSubmit: (form: HTMLFormElement) => {
        const data = new FormData(form);
        const field = (name: string) => String(data.get(name) ?? "").trim();
        const entry = { address: field("address"), consumerKey: field("consumerKey"), consumerSecret: field("consumerSecret") };
        form.reset();
        void this.siteAction("woocommerce", async (bridge) => { await bridge.connectByHand(entry); panel.manual = false; panel.form = null; }, t("shell.site.keyNotChecked"));
      },
      onDisconnect: (service: SiteService) => {
        void this.siteAction(service, async (bridge) => { const out = await bridge.disconnect(service); panel.revoke = { service, lines: out.revoke, note: out.note }; }, t("shell.site.notDisconnected"));
      },
      onCancel: (service: SiteService) => { void this.siteAction(service, (bridge) => bridge.cancelConnect(service), t("shell.site.notCancelled")); },
      onCheck: (service: SiteService) => { void this.siteAction(service, (bridge) => bridge.checkConnection(service), t("shell.site.notChecked")); },
    };
  }
  private accessActions() {
    const panel = this.accessPanel;
    return {
      onSignOut: (site: string) => { void this.signOutSite(site); },
      onEmailSettings: () => { void this.openEmailSettings(); },
      onForget: (site: string) => { void this.forgetSite(site); },
    };
  }
  // history lane: forget a research row (no browser work). One action at a time, like Remove.
  private async forgetSite(site: string) {
    const bridge = this.bridge; const panel = this.accessPanel;
    if (!bridge || panel.busy || this.connectionsPanel.busy) return;
    const gen = ++this.connectionsGen;
    panel.busy = site; panel.error = null; this.requestUpdate();
    try {
      const view = await bridge.forgetSite(site);
      if (bridge === this.bridge && panel === this.accessPanel && gen === this.connectionsGen) panel.view = view;
    } catch (error: any) {
      if (panel === this.accessPanel && error?.name !== "AbortError") panel.error = { site, text: errorWords(error, t("shell.site.notForgotten")) };
    } finally { panel.busy = null; this.requestUpdate(); }
  }
  // Remove on a browser site: one tap (lane undo: the toast offers Undo). One at a time; the answer is the cell's list.
  private async signOutSite(site: string) {
    const bridge = this.bridge; const panel = this.accessPanel;
    if (!bridge || panel.busy || this.connectionsPanel.busy) return;
    const gen = ++this.connectionsGen;
    panel.busy = site; panel.error = null; this.requestUpdate();
    try {
      const view = await bridge.signOutSite(site);
      if (bridge === this.bridge && panel === this.accessPanel && gen === this.connectionsGen) panel.view = view;
    } catch (error: any) {
      if (panel === this.accessPanel && error?.name !== "AbortError") panel.error = { site, text: errorWords(error, t("shell.site.notSignedOut")) };
    } finally { panel.busy = null; this.requestUpdate(); }
  }
  // The agent's offer card in the chat: Connect opens that card on the Connections tab; Not now is kept by the cell.
  // google-connect: the calendar and files card connects in one tap from the chat itself.
  private offerConnect(service: OfferService) {
    if (service === "account") { void this.accountConnect(this.chat.offers("account")); return; }
    // mcp-client: an app connects in one tap from the chat, like the calendar.
    if (service.startsWith("app:")) { void this.appConnect(service.slice(4), this.chat.offers(service)); return; }
    this.connectionsPanel = { ...newConnectionsPanel(), form: service as SiteService };
    this.selectDestination("connections");
  }
  // stuck-jobs: "Stop this job" on a card. The cell's closing events and the run's end close the cards; a stop the cell
  // could not make (the card was answered meanwhile) says so on the card.
  private async stopJob(runId: string) {
    const bridge = this.bridge;
    const rows = this.chat.waitingCards(runId);
    if (!bridge || rows.length === 0 || rows.some((row) => row.stopping)) return;
    for (const row of rows) { row.stopping = true; row.error = ""; }
    this.requestUpdate();
    try {
      const answer = await bridge.stopJob(runId);
      if (!answer?.stopped) for (const row of rows) { row.stopping = false; row.error = t("shell.job.movedOn"); }
    } catch (error: any) {
      for (const row of rows) { row.stopping = false; row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.job.notStopped")); }
    } finally { this.requestUpdate(); }
  }
  // browser-jobs: Stop on one running job's line. The run's end on the stream closes the line; a stop the cell could not
  // make says so under it.
  private async stopRunning(runId: string) {
    const bridge = this.bridge;
    const rows = this.chats.all().flatMap((state) => state.rows.filter((row): row is Extract<ChatRow, { kind: "work" }> => row.kind === "work" && row.runId === runId && row.endedAt === null));
    if (!bridge || rows.length === 0 || rows.some((row) => row.stopping)) return;
    for (const row of rows) { row.stopping = true; row.stopError = ""; }
    this.requestUpdate();
    try {
      const answer = await bridge.stopRunning(runId);
      if (!answer?.stopped) for (const row of rows) { row.stopping = false; row.stopError = t("chat.stopRunLeft"); }
    } catch (error: any) {
      for (const row of rows) { row.stopping = false; row.stopError = error?.name === "AbortError" ? "" : error instanceof ApiError ? error.message : t("chat.stopRunFailed"); }
    } finally { this.requestUpdate(); }
  }
  // Emergency Stop all lives once in Tasks; chat controls stop only their own run. The
  // runs' ends and the cancelled lines come on the stream; a stop the cell could not make yet says so in one line.
  private stopAllState = { busy: false, error: "" };
  private jobsGoing(): number {
    return this.chats.all().reduce((n, state) => n + state.activeJobCount, 0);
  }
  private otherJobsGoing(): number {
    return this.chats.all().filter((state) => state !== this.chat).reduce((n, state) => n + state.activeJobCount, 0);
  }
  private emergencyStop() {
    const count = this.jobsGoing();
    if (!count && !this.stopAllState.busy) return nothing;
    return html`<div class="stop-all" data-stop-all-line><button type="button" class="button secondary small" data-stop-all data-testid="chat-stop-all" ?disabled=${this.stopAllState.busy} @click=${() => { void this.stopAll(); }}>${this.stopAllState.busy ? t("stopAll.stopping") : t("stopAll.button", count)}</button>${this.stopAllState.error ? html`<span class="stop-all-error" role="alert">${this.stopAllState.error}</span>` : nothing}</div>`;
  }
  private async stopAll() {
    const bridge = this.bridge;
    if (!bridge || this.stopAllState.busy) return;
    this.stopAllState = { busy: true, error: "" }; this.requestUpdate();
    try {
      const answer = await bridge.stopAll();
      this.stopAllState = { busy: false, error: answer?.left ? t("stopAll.left") : "" };
    } catch (error: any) {
      this.stopAllState = { busy: false, error: errorWords(error, t("stopAll.failed")) };
    } finally { this.requestUpdate(); }
  }
  // one-tap-job: a tick on a plan line (before the tap only).
  private planTick(planId: string, lineId: string) {
    const card = this.chat.plan(planId);
    const line = card?.lines.find((l) => l.lineId === lineId);
    if (!card || !line || card.answer || card.sending || card.sent) return;
    line.ticked = !line.ticked; this.requestUpdate();
  }
  // one-tap-job: the plan's one tap, like an approval: locked from the tap, closed only by plan_closed from the stream;
  // only a definite refusal (400 or 404: nothing was recorded) unlocks it.
  private async planAnswer(planId: string, answer: "approved" | "rejected") {
    const card = this.chat.plan(planId); const bridge = this.bridge;
    if (!card || !bridge || card.answer || card.sending || card.sent) return;
    const keep = card.lines.filter((l) => l.ticked).map((l) => l.lineId);
    if (answer === "approved" && keep.length === 0) return;
    card.sending = answer; card.sent = true; card.error = ""; this.requestUpdate();
    try { await bridge.answerPlan(planId, answer, card.planSha256, keep.length === card.lines.length ? null : keep); if (answer === "approved") this.askInvite(planId); }
    catch (error: any) {
      const definite = error instanceof ApiError && (error.status === 400 || error.status === 404);
      if (definite) card.sent = false;
      card.error = error?.name === "AbortError" ? "" : definite ? [errorWords(error, ""), t("shell.answer.nothingRecorded")].filter(Boolean).join(" ")
        : [errorWords(error, ""), t("shell.answer.unconfirmed")].filter(Boolean).join(" ");
    }
    finally { card.sending = null; this.requestUpdate(); }
  }
  // one-tap-job: an end report answer starts one follow-up job; report_answered from the stream marks it started.
  private async reportAnswer(reportId: string, questionId: string, optionId: string) {
    const row = this.chat.report(reportId); const bridge = this.bridge;
    if (!row || !bridge || row.busy || row.answered.has(questionId)) return;
    row.busy = questionId; row.error = ""; this.requestUpdate();
    try {
      const answer = await bridge.answerReport(reportId, questionId, optionId);
      // follow-ups: a check back waits in the cell; its routine event (or this answer, if it comes first) shows it.
      // routines: a repeat says its chip's words until its own event names its times.
      const option = row.report.questions.find((q) => q.questionId === questionId)?.options.find((o) => o.optionId === optionId);
      const repeat = option?.repeat ? option.label : null;
      if (answer.routineId) { if (!row.checkBacks?.has(questionId)) (row.checkBacks ??= new Map()).set(questionId, { routineId: answer.routineId, state: "scheduled", dueAt: answer.dueAt ?? null, busy: false, error: "", every: repeat }); }
      else if (answer.jobId) row.answered.set(questionId, { optionId, jobId: answer.jobId });
    }
    catch (error: any) { row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.report.notStarted")); }
    finally { row.busy = null; this.requestUpdate(); }
  }
  // follow-ups: Cancel on a check back that waits; the cell's "cancelled" event closes it.
  private async cancelCheckBack(reportId: string, questionId: string) {
    const row = this.chat.report(reportId); const bridge = this.bridge;
    const check = row?.checkBacks?.get(questionId);
    if (!row || !bridge || !check || check.busy || check.state !== "scheduled") return;
    check.busy = true; check.error = ""; this.requestUpdate();
    try { await bridge.cancelRoutine(check.routineId); check.state = "cancelled"; }
    catch (error: any) { check.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.checkBack.notCancelled")); }
    finally { check.busy = false; this.requestUpdate(); }
  }
  private async offerNotNow(service: OfferService) {
    const bridge = this.bridge;
    const rows = this.chat.offers(service);
    if (!bridge || rows.some((row) => row.busy)) return;
    for (const row of rows) { row.busy = true; row.error = ""; }
    this.requestUpdate();
    try {
      await bridge.dismissOffer(service);
      for (const row of rows) row.state = "not_now";
    } catch (error: any) {
      for (const row of rows) row.error = error?.name === "AbortError" ? "" : errorWords(error, t("shell.couldNotSave"));
    } finally { for (const row of rows) row.busy = false; this.requestUpdate(); }
  }
  openFeedback() {
    this.feedback = { ...this.feedback, open: true, error: "" }; this.ui.drawerOpen = false; this.requestUpdate();
    void this.updateComplete.then(() => this.querySelector<HTMLTextAreaElement>("textarea[data-feedback-text]")?.focus());
  }
  closeFeedback() { if (!this.feedback.busy) { this.feedback = { ...this.feedback, open: false, error: "" }; this.requestUpdate(); } }
  // One tap, one note: the box stays open with the text on a failure, and closes only once the cell kept it.
  async sendFeedback() {
    const notify = this.noticeWriter();
    const bridge = this.bridge; const text = this.feedback.text.trim();
    if (!bridge || !text || this.feedback.busy) return;
    this.feedback = { ...this.feedback, busy: true, error: "" }; this.requestUpdate();
    try {
      const { delivered } = await bridge.feedback(text);
      this.feedback = { open: false, text: "", busy: false, error: "" };
      notify(delivered ? t("shell.feedback.delivered") : t("shell.feedback.saved"));
    } catch (error: any) {
      this.feedback = { ...this.feedback, busy: false, error: this.failure(error, t("shell.feedback.notSaved")) };
    } finally { this.requestUpdate(); }
  }
  renderFeedback() {
    if (!this.feedback.open) return nothing;
    return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) this.closeFeedback(); }}>
      <form class="feedback-card" role="dialog" aria-modal="true" aria-labelledby="feedback-title" data-feedback @submit=${(event: SubmitEvent) => { event.preventDefault(); void this.sendFeedback(); }}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") this.closeFeedback(); }}>
        <h2 id="feedback-title">${t("shell.feedback.title")}</h2><p>${t("shell.feedback.intro")}</p>
        <textarea data-feedback-text aria-label=${t("shell.feedback.label")} rows="5" maxlength="4000" .value=${this.feedback.text} ?disabled=${this.feedback.busy}
          @input=${(event: Event) => { this.feedback.text = (event.currentTarget as HTMLTextAreaElement).value; this.requestUpdate(); }}></textarea>
        ${this.feedback.error ? html`<p class="form-error" role="alert">${this.feedback.error}</p>` : nothing}
        <div class="feedback-actions"><button class="button quiet" type="button" ?disabled=${this.feedback.busy} @click=${() => this.closeFeedback()}>${t("common.cancel")}</button>
          <button class="button primary" type="submit" ?disabled=${this.feedback.busy || !this.feedback.text.trim()}>${this.feedback.busy ? t("shell.feedback.sending") : t("shell.feedback.send")}</button></div>
      </form></div>`;
  }
  async submitLogin() {
    const code = this.login.code.trim();
    if (!code || this.login.busy) return;
    this.login = { ...this.login, busy: true, error: "" }; this.requestUpdate();
    try {
      const session = await loginWithCode(code);
      this.login = { code: "", busy: false, error: "" };
      this.session = session; this.sessionEnded = false;
      this.startBridge(session);
    } catch (error: any) {
      this.login = { ...this.login, busy: false, error: errorWords(error, t("shell.login.unreachable")) };
    } finally { this.requestUpdate(); }
  }
  // Log out closes this session's live screen first (review f5; best effort: the cell closes it
  // anyway after 10 idle minutes), then revokes the session on the cell (POST /logout, beta safety;
  // best effort, a lost answer still logs this device out), then forgets the session here and, through
  // the storage event, in this device's other tabs.
  async logOut() {
    const bridge = this.bridge;
    if (bridge) {
      const briefly = (work: Promise<unknown>) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, 3000))]);
      try { await briefly(bridge.handback()); } catch { /* not ours, or gone */ }
      try { await briefly(bridge.logout()); } catch { /* the cell could not be reached; this device forgets it anyway */ }
    }
    forgetSession(); this.stopBridge(); this.sessionEnded = false;
    this.requestUpdate();
  }
  endSession() { void this.logOut(); }

  private renderMock(extra = "") {
    return this.mock ? html`<div class="mock-banner ${extra}" role="status">MOCK cell · scripted · nothing is looked up or sent</div>` : nothing;
  }
  // The code screen: shown whenever this device has no session, unless the cell has email sign-in (then a short
  // "taking you" card while the browser leaves) or the answer is not in yet (nothing, so the form never flashes).
  renderPairing() {
    const email = this.loginOptions.phase === "known" ? this.loginOptions.email : null;
    if (!this.codeAsked && this.loginOptions.phase === "failed") {
      return html`<main class="pair-page"><section class="pair-card login-card" data-sign-in-failed>${this.renderMock("pair-mock")}${markIcon(null, "")}<h1>${t("shell.login.notLoaded")}</h1>
        <div class="sign-in-links"><button class="button primary" data-sign-in-retry @click=${() => { this.loginOptions = { phase: "unknown", email: null }; this.requestUpdate(); void this.toSignIn(); }}>${t("common.tryAgain")}</button><a class="button secondary" href="/?code">${t("shell.login.haveCode")}</a></div></section></main>`;
    }
    if (!this.codeAsked && this.loginOptions.phase !== "known") return html`<main class="pair-page" aria-busy="true" data-sign-in-checking></main>`;
    if (!this.codeAsked && email) {
      return html`<main class="pair-page"><section class="pair-card login-card" data-sign-in-leaving>${this.renderMock("pair-mock")}${markIcon(null, "")}<h1>${t("shell.login.taking")}</h1>
        <div class="sign-in-links"><a class="button primary" href=${withLang(email)}>${t("shell.login.withEmail")}</a><a class="button secondary" href="/?code">${t("shell.login.haveCode")}</a></div></section></main>`;
    }
    return html`<main class="pair-page"><section class="pair-card login-card">${this.renderMock("pair-mock")}${markIcon(null, "")}<h1>${this.sessionEnded ? t("shell.login.ended") : t("shell.login.logIn")}</h1>
      <form @submit=${(event: SubmitEvent) => { event.preventDefault(); void this.submitLogin(); }}><label>${t("shell.login.code")}<input name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" .value=${this.login.code} ?disabled=${this.login.busy} @input=${(event: Event) => { this.login.code = (event.currentTarget as HTMLInputElement).value; this.requestUpdate(); }}></label><button class="button primary" type="submit" ?disabled=${this.login.busy || !this.login.code.trim()}>${this.login.busy ? t("shell.login.busy") : t("shell.login.logIn")}</button></form>
      ${this.login.error ? html`<p class="form-error" role="alert">${this.login.error}</p>` : nothing}${email ? html`<p class="sign-in-links"><a class="button secondary" href=${withLang(email)}>${t("shell.login.withEmailInstead")}</a></p>` : nothing}</section></main>`;
  }
  private menuMarkVisible() { return document.visibilityState === "visible" && (this.phone ? this.ui.drawerOpen : !this.railNarrow()); }
  private menuWorkingRun() {
    return cellCharacterWorking(this.chats.all().map(state => ({ rows: state.liveRows(), runs: state.runs, pausedRunId: state.paused?.runId })), this.shownOffline());
  }
  private renderMenuMark() {
    if (this.bridge?.runtime !== "openclaw") return markIcon(this.look);
    const visible = this.menuMarkVisible();
    if (visible && !this.menuWasVisible) this.menuObservedAt = Date.now();
    this.menuWasVisible = visible;
    if (!visible) this.menuSuccessRunId = null;
    const working = visible ? this.menuWorkingRun() : null;
    const success = visible && !working ? this.menuSuccessRunId : null;
    return html`<span class="tallis-mark small menu-character" data-menu-character aria-hidden="true">${softCharacter(working ? "working" : success ? "success" : "waiting", working ?? success ?? "", 32, !!success)}</span>`;
  }

  renderRail() {
    const narrow = this.railNarrow();
    return html`<aside class="rail ${this.railChoice("collapsed", "expanded")} ${this.ui.drawerOpen ? "drawer-open" : ""}" ?data-agents-ready=${this.agents.phase !== "unknown"} tabindex=${this.drawerModal() ? "-1" : nothing} role=${this.drawerModal() ? "dialog" : nothing} aria-modal=${this.drawerModal() ? "true" : nothing} aria-label=${this.drawerModal() ? t("shell.rail.drawer") : nothing}><div class="rail-head">${this.renderMenuMark()}<strong data-look-name>${this.look?.name ?? "Tallis"} <span class="beta-tag" data-beta>${t("shell.beta")}</span></strong><button class="icon-button rail-toggle" aria-label=${t(narrow ? "shell.rail.expand" : "shell.rail.collapse")} aria-expanded=${narrow ? "false" : "true"} @click=${() => this.toggleRail()} title=${t(narrow ? "shell.rail.expand" : "shell.rail.collapse")} data-rail-toggle>${keyed(narrow, icon(narrow ? "panel-left-open" : "panel-left-close"))}</button><button class="icon-button drawer-close" aria-label=${t("shell.rail.close")} @click=${() => { this.ui.drawerOpen = false; this.requestUpdate(); }}>${icon("x")}</button></div>${this.chatsUi.railButton()}${this.chatsUi.allButton()}${this.chatsUi.list()}<nav aria-label=${t("shell.rail.workspace")}>${!this.wide && this.bridge && this.browserOffered() ? html`<button aria-label=${t("shell.switch.browser")} @click=${() => { this.selectDestination("chats"); this.openSheet(); }}>${icon("globe", 16)}<span>${t("shell.switch.browser")}</span></button>` : nothing}${(this.tallisTools() ? RAIL_PLACES : []).map((place) => { const active = this.placeActive(place.id); return html`<button class=${active ? "active" : ""} data-place=${place.id} aria-label=${t(place.label)} aria-current=${active ? "page" : nothing} @click=${() => this.openPlace(place.id)}>${icon(place.icon, 16)}<span>${t(place.label)}</span></button>`; })}</nav>${this.undoInMenu() ? undoToastView(this.undoToast, this.undoToastActions()) : nothing}${accountMenu({ tallisTools: this.tallisTools(), open: this.accountOpen, status: this.shownOffline() ? "offline" : this.chat.stop ? "paused" : "ok", plan: this.planLine(), inviteUrl: this.inviteUrl ? withLang(this.inviteUrl) : null, destination: this.ui.destination === "settings" && this.settingsTab === "sites" ? "connections" : this.ui.destination }, this.accountMenuActions())}</aside>`;
  }
  // task-first: People is the Contacts table; each other place is its own screen.
  private placeActive(id: string) {
    if (id !== "people") return this.ui.destination === id;
    if ((this.ui.destination as string) === "people") return true;
    const contacts = this.tablesLoad.data.find((table) => table.builtIn === "contacts");
    return this.ui.destination === "tables" && contacts !== undefined && this.tablesPanel.open === contacts.tableId;
  }
  private openPlace(id: string) {
    // people-entry gives People its own screen (flag "people"); until it is in, People opens the Contacts table.
    if (id === "people" && tabOn("people")) { this.selectDestination("people" as Destination); return; }
    if (id === "people") { this.wantPeople = true; this.selectDestination("tables"); return; }
    this.selectDestination(id as Destination);
  }
  private accountMenuActions() {
    return {
      toggle: (open: boolean) => { this.accountOpen = open; this.requestUpdate(); if (open) void this.loadPlan(); if (open) void this.updateComplete.then(() => this.querySelector<HTMLElement>("[data-account-menu] [role=menuitem]")?.focus()); },
      agents: () => this.selectDestination("agents"),
      tables: () => this.selectDestination("tables"),
      connections: () => this.selectDestination("connections"),
      email: () => { void this.openEmailSettings(); },
      feedback: () => this.openFeedback(),
      settings: () => this.selectDestination("settings"),
      logOut: () => this.endSession(),
    };
  }
  renderStop() {
    const stop = this.chat.stop; if (!stop) return nothing;
    const open = stop.unresolvedAttempts.filter((id) => !stop.resolved.has(id));
    return html`<div class="task-stop restricted stop-banner" role="alert"><div class="stop-copy"><strong>${t("shell.stop.title")}</strong><span class="stop-reason">${stop.reason}</span>
      ${stop.unresolvedAttempts.map((attemptId) => {
        // A change on a site the customer pasted (any-site lane): it happened or it did not; never "sent". Either
        // answer only records what the customer saw: nothing is ever tried again. card-polish (kd-d4-stop-once): the
        // reason says the outcome is unknown; each row only asks (before, a second sentence said it again).
        const change = this.chats.all().some((state) => state.rows.some((r) => r.kind === "receipt" && r.receipt.attemptId === attemptId && (r.receipt.kind === "web.other" || r.receipt.kind === "web.upload")));
        const [yes, no, unsure] = change ? [t("shell.stop.happened"), t("shell.stop.notHappened"), t("shell.stop.unsureChange")] : [t("shell.stop.sent"), t("shell.stop.notSent"), t("shell.stop.unsureSent")];
        return html`<div class="stop-attempt" data-attempt=${attemptId}>${stop.resolved.has(attemptId)
        ? html`<span>${t("shell.stop.recorded", stop.resolved.get(attemptId) === "done" ? yes : no)}</span>`
        : html`<span>${unsure}</span><button class="button secondary" data-resolve="done" ?disabled=${stop.busy} @click=${() => this.resolve(attemptId, "done")}>${yes}</button><button class="button secondary" data-resolve="not_done" ?disabled=${stop.busy} @click=${() => this.resolve(attemptId, "not_done")}>${no}</button>`}</div>`;
      })}
      ${stop.error ? html`<span class="stop-error">${stop.error}</span>` : nothing}</div>
      <button class="button secondary stop-clear" data-clear-stop ?disabled=${stop.busy || stop.clearing || open.length > 0} @click=${() => this.clearStop()}>${stop.clearing ? t("shell.clearing") : CLEAR_STOP_LABEL()}</button></div>`;
  }




  renderSiteStops() {
    const stops = this.chat.activeSiteStops().filter((stop) => this.siteStopTasks.get(stop.site)?.has(this.chat) && !this.hiddenSiteStops.has(siteStopKey(stop)));
    if (!stops.length) return nothing;
    return stops.map((stop) => html`<div class="task-stop paused site-stop-banner" role="status" data-site-stop=${stop.site}><div class="stop-copy"><strong>${t("shell.siteStop.title", stop.site)}</strong><span class="stop-reason">${stop.reason}</span>
      ${stop.error ? html`<span class="stop-error">${stop.error}</span>` : nothing}</div>
      <button class="button secondary stop-clear" data-try-again ?disabled=${stop.busy || stop.clearing} @click=${() => this.tryAgainSite(stop.site)}>${stop.clearing ? t("shell.clearing") : TRY_AGAIN_LABEL()}</button>
      <button type="button" class="icon-button site-stop-hide" data-site-stop-hide aria-label=${t("shell.siteStop.hide")} title=${t("shell.siteStop.hide")} @click=${() => this.hideSiteStop(stop)}>${icon("x", 16)}</button></div>`);
  }
  hiddenSiteStops = readHiddenSiteStops();
  // lane memory-learns: the "Tallis learned" lines and the Settings section.
  learned = new Learned({ bridge: () => this.bridge, row: (runId) => this.chat.learned(runId), update: () => this.requestUpdate() });
  private hideSiteStop(stop: { site: string; until: string }) {
    this.hiddenSiteStops.add(siteStopKey(stop));
    saveHiddenSiteStops(this.hiddenSiteStops);
    this.requestUpdate();
  }
  // integrator 2026-10-16: the rail belongs to lane task-first; its account menu opens Settings at one section with this
  // (Tables and the history page in Data and privacy and Connected sites; Email, Invite, Message the founder in Account).
  openSettingsAt(tab: SettingsTab | null = null) {
    if (!this.tallisTools() && tab !== "plan" && tab !== "account") tab = null;
    this.selectDestination("settings");
    this.settingsTab = tab;
    if (tab === "sites") void this.loadConnections();
    this.requestUpdate();
  }
  // ui-simplify U7 (design critique, high: "the Look block dominates General"): the mark and the name with one Change;
  // the picker opens on a tap (the phone's Back closes it, as the chat's Make it yours line does).
  private renderLookSettings(look: Look) {
    const open = this.lookEdit.open;
    return html`<section class="data-section look-section" aria-labelledby="look-title" data-look-settings><h2 id="look-title">${markIcon(look, "tiny")}${t("shell.look.title")}</h2>
      ${open ? html`${lookEditor(look, this.lookEdit, this.lookActions())}<div class="inline-actions"><button type="button" class="button secondary" data-look-done @click=${() => { this.lookEdit = { ...this.lookEdit, open: false }; this.requestUpdate(); }}>${t("look.done")}</button></div>`
        : html`<div class="look-row"><span data-look-current>${look.name}</span><button type="button" class="button secondary" data-look-change @click=${() => this.lookActions().onOpen()}>${t("look.change")}</button></div>`}
    </section>`;
  }
  // ui-simplify U5 (Jev: Where Tallis has been into Connected sites 0.94, Email into Account 0.73; Log out and Invite into
  // Account and tabs on the left when wide were my own calls, Jev under 0.6).
  // bug-install-banner-covers-chat: Install Tallis while Chrome says the app can be installed (Settings and the task menu).
  private installAction(): (() => void) | null { return canInstall() ? () => { void install(); } : null; }
  private renderSettings() {
    if (!this.tallisTools()) return settingsView(this.settingsTab, {
      general: nothing, data: nothing, sites: nothing,
      plan: planSettings(this.settingsUsage(), this.planLinks()),
      account: html`${languageSection({ choose: (code) => this.chooseLanguage(code) }, this.languageError)}${this.capabilities().notifications ? notificationsSection(this.notifications, this.pushSupportHere(), this.notificationsActions(), ["done"]) : nothing}
        <section class="data-section" data-account-settings><div class="settings-actions">
          <button type="button" class="button secondary" data-native-data-support @click=${() => this.openFeedback()}>${t("data.nativeSupport")}</button>
          ${dataControls({ ...this.yourData, exporting: this.exporting, downloaded: this.exportHanded },this.yourDataActions(),{ ...this.capabilities(), native: this.bridge?.runtime === "openclaw", accountClosure: this.signInBase !== null })}
          <button type="button" class="button secondary" data-log-out @click=${() => this.endSession()}>${icon("log-out", 16)}<span>${t("shell.rail.logOut")}</span></button>
        </div></section>`,
    }, { pick: tab => { this.settingsTab = tab; if (tab === "plan") void this.loadPlan(); this.requestUpdate(); }, install: this.installAction() }, ["plan", "account"]);
    const advancedKey = this.modelKey.view !== null && (this.modelKey.view.offered || this.modelKey.view.set);   // U6
    return settingsView(this.settingsTab, {
      general: html`${languageSection({ choose: (code) => this.chooseLanguage(code) }, this.languageError)}${notificationsSection(this.notifications, this.pushSupportHere(), this.notificationsActions())}${telegramSection(this.telegram, this.telegramActions())}
        ${this.look ? this.renderLookSettings(this.look) : nothing}`,
      plan: planSettings(this.settingsUsage(), this.planLinks()),
      data: html`${tabOn("tables") ? html`<section class="data-section" data-settings-tables><div class="settings-actions">
          <button type="button" class="button secondary" data-open-tables @click=${() => this.selectDestination("tables")}>${icon("table", 16)}<span>${t("shell.nav.tables")}</span></button></div></section>` : nothing}${dataSettings({ ...this.yourData, exporting: this.exporting, downloaded: this.exportHanded, ...(this.stats ? { stats: this.stats.on() } : {}) },this.yourDataActions(), this.recording,
        sharedLinksView(this.sharedLinks, (shareId) => { void this.revokeShare(shareId); }), learnedSection(this.learned.panel, this.learned.actions()), peopleSection(this.people, this.peopleActions()))}`,
      sites: html`${connectionsTab(this.connectionsLoad, this.connectionsPanel, this.connectionsActions(), this.accessPanel, this.accessActions(), html`${accountCardView(this.accountPanel, this.accountActions())}${appsCardsView(this.appsPanel, this.appsActions())}`, true)}${appsAddSection(this.appsPanel, this.appsActions())}${recentlyDeletedView(this.recentlyDeleted, this.recentlyDeletedActions())}`,
      account: html`<section class="data-section" data-account-settings><div class="settings-actions">
          <button type="button" class="button secondary" data-open-agents @click=${() => this.selectDestination("agents")}>${icon("bot", 16)}<span>${t("accountMenu.agents")}</span></button>
          <button type="button" class="button quiet danger-text" data-close-account @click=${() => { this.settingsTab = "data"; this.yourDataActions().askDelete(); void this.updateComplete.then(() => this.querySelector<HTMLElement>("[data-delete-confirm]")?.scrollIntoView({ block: "center" })); }}>${icon("trash-2", 16)}<span>${t("data.closeAccount")}</span></button>
          <button type="button" class="button secondary" data-open-email @click=${() => { void this.openEmailSettings(); }}>${icon("mail", 16)}<span>${t("shell.rail.email")}</span></button>
          ${this.inviteUrl ? html`<a class="button secondary" data-invite href=${withLang(this.inviteUrl)} target="_blank" rel="noopener">${icon("user-plus", 16)}<span>${t("shell.rail.invite")}</span></a>` : nothing}
          <button type="button" class="button secondary" data-settings-feedback @click=${() => this.openFeedback()}>${icon("message-circle", 16)}<span>${t("shell.feedback.title")}</span></button>
          <button type="button" class="button secondary" data-log-out @click=${() => this.endSession()}>${icon("log-out", 16)}<span>${t("shell.rail.logOut")}</span></button></div></section>
        ${advancedKey ? modelKeySection(this.modelKey, this.modelKeyActions()) : nothing}`,
    }, { pick: (tab) => { this.settingsTab = tab; if (tab === "sites") void this.loadConnections(); this.requestUpdate(); void this.updateComplete.then(() => this.querySelector<HTMLElement>(".settings-view")?.scrollTo({ top: 0 })); }, install: this.installAction() });
  }
  renderContent() {
    if (!this.tallisTools() && !["chats", "tasks", "settings"].includes(this.ui.destination)) this.ui.destination = "chats";
    const noop = () => {};
    // lane trust (7o): Settings, from the rail footer; ui-simplify U5: in five sections.
    if (this.ui.destination === "settings" && this.bridge) return this.renderSettings();
    // task-first: Agents are saved setups (mission, routines, own browser view), from the account menu.
    if (this.ui.destination === "tasks" && this.bridge) return html`${this.chatsUi.allView()}${this.emergencyStop()}`;
    if (this.ui.destination === "agents" && this.bridge) return html`<section class="management-view agents-view" data-agents-view><header class="view-header"><div><h1>${t("accountMenu.agents")}</h1><p class="card-note">${t("tasks.agentsLine")}</p></div></header>${agentList(this.agents, this.chats, true, this.agentActions())}</section>`;
    if (this.ui.destination !== "chats" && tabOn(this.ui.destination)) {
      const recent = recentlyDeletedView(this.recentlyDeleted, this.recentlyDeletedActions());
      if (this.ui.destination === "files" && this.bridge) return html`${filesView(this.filesLoad, this.filesPanel, this.filesActions())}${recent}`;
      if (this.ui.destination === "activity") return activityView(NOT_IN_CELL<readonly ActivityItem[]>([]), null, noop, noop, noop, (job) => this.selectAgent(job.agentId ?? FIRST_AGENT), noop, (agentId) => this.agentName(agentId));
      if (this.ui.destination === "tables" && this.bridge) return html`${tablesView(this.tablesLoad, this.tablesPanel, this.tablesActions())}${recent}`;
      if (this.ui.destination === "people" && this.bridge) return this.people.person ? personView(this.people, this.peopleActions(), Date.now())
        : html`${peopleView(this.people, this.peopleListActions(), this.tablesPanel, this.tablesActions(), Date.now())}${recent}`;
      if (this.ui.destination === "memory" && this.bridge) return html`${memoryView(this.memoryLoad, this.memoryPanel, this.memoryActions(), brainView(this.brainLoad, this.brainPanel, this.brainActions()), importView(this.importPanel, this.importActions()), oldChatsView(this.oldChatsPanel, this.oldChatsActions()))}${recent}`;
      if (this.ui.destination === "routines" && this.bridge) return html`${routinesView(this.routinesLoad, this.routinesPending, this.routinesError, this.routinesActions(), this.routineForm)}`;
    }
    const displayedPause = this.taskHelp() ? null : this.chat.paused && (this.capabilities().legacyCards || this.chat.paused.runId.startsWith("oc_")) ? this.chat.paused : null;
    const served = this.chats.served;
    this.checkSavedCheckpoint();
    const servedTask = this.paneShown() && shownMode(this.pane) !== "closed" && !this.taskHelp() && served && convKey(served.agentId, served.chatId) !== this.chats.currentKey
      ? this.chatsUi.titleOf(served.agentId, served.chatId) : null;
    return html`<div class="pane-canvas">${chatPane(this.chats.nativeOnly ? runtimeRows(this.chat.rows, this.capabilities()) : this.chat.rows, { legacyCards: !this.chats.nativeOnly, draft: this.ui.draft, busy: this.sending, blocked: Boolean(this.chat.stop), pausedRunId: displayedPause?.runId, browserDriving: !this.nativeScheduleActive() && this.chat.running && !this.taskHelp() && (shownMode(this.pane) === "watching" || this.nativeChatDriving()), onTakeOver: () => { void this.takeOverFromChat(); }, onContinue: () => { if (displayedPause) void this.continueRun(displayedPause.pauseId); }, onStopHold: () => { if (displayedPause) void this.stopHold(displayedPause.pauseId); }, status: this.chat.statusLines(Date.now()), mock: this.mock,
      ...this.titleActions(), feedback: html`${this.nativeScheduleActive() ? html`<p class="queued" role="status" data-scheduled-browser-wait>${t("chat.scheduledStop", t("stopAll.button", this.jobsGoing()))}</p>` : nothing}${this.tallisTools() ? this.renderStop() : nothing}${this.tallisTools() ? this.renderSiteStops() : nothing}${this.renderNotice()}`, servedTask, waitingTaskName: this.waitingTaskName(), browserTeaching: this.capabilities().teaching && !this.automationDeniedTask() && shownMode(this.pane) === "using" && (!this.taskHelp() || this.show.recording) ? showBar(this.show, this.skillCount, this.showActions()) : null, helpMail: Boolean(this.helpOnPage() && this.liveMail), helpMailLink: this.mailLink,
      canResumeSaved: runId => this.savedRecovery.canResume(runId),
      savedResumeBusy: runId => this.savedRecovery.busy(runId),
      savedContinued: runId => this.savedRecovery.continued(runId),
      savedResumeFailed: runId => this.savedRecovery.failed(runId),
      onResumeSaved: runId => { const notify = this.noticeWriter(); void this.savedRecovery.resume(runId).catch(error => notify(errorWords(error, t("shell.continue.failed")))); },
      onHelpPasteLink: () => { void this.pasteLink(); }, onHelpLink: (text) => { void this.openLink(text); }, agentName: (agentId) => this.agentName(agentId), phone: this.phone, relationshipReady:runId=>this.mock || this.relationshipStatus.has(runId), relationshipStatus:(runId,url)=>this.relationshipStatus.get(runId)?.get(url.replace(/\/+$/,'')), onQuick: (text) => { void this.send(text); }, onStartMessage: (url) => { void this.startMessage(url); },
      onDraft: (text) => { this.ui.draft = text; this.requestUpdate(); }, onSend: () => this.send(), onScroll: (atBottom) => { this.ui.followed = atBottom; if (atBottom && this.hint && this.hintFaded) { this.hint = false; this.requestUpdate(); } },
      voice: this.capabilities().voiceInput ? this.voice.view() : null, voiceActions: this.capabilities().voiceInput ? this.voice.actions() : undefined,
      speakAnswers: this.voiceAnswers.available ? { on: this.voiceAnswers.on, active: this.voiceAnswers.active, onToggle: () => { this.voiceAnswers.setOn(!this.voiceAnswers.on); this.requestUpdate(); } } : null,
      voiceUndo: this.voiceUndo && this.voiceUndo.key === this.chats.currentKey ? { messageId: this.voiceUndo.messageId, busy: this.voiceUndo.busy, error: this.voiceUndo.error } : null,
      onVoiceUndo: () => { void this.undoVoice(); },
      onAnswer: (id, answer) => this.answer(id, answer), onRejectLine: (id, open) => this.rejectLine(id, open), onRejectInput: (id, text) => this.rejectInput(id, text), onSignIn: (id) => this.signIn(id), onHandback: (id, anyway) => this.handback(id, anyway),
      // desktop-workspace: wide, the pane opens for now (a sheet only shows on a narrow screen).
      heldTask: (agentId, chatId) => convKey(agentId, chatId) === this.chats.currentKey ? null : { title: this.chatsUi.titleOf(agentId, chatId) },
      onGoToTask: (agentId, chatId) => this.chatsUi.select(agentId, chatId),
      onOpenBrowser: () => { if (!this.wide) { this.openSheet(); return; } this.openPaneFor("use"); this.pane = { ...this.pane, moved: false, note: "" }; this.syncPane(); this.requestUpdate(); },
      wide: this.wide, browserUnavailable: this.automationDeniedTask(), paneOpen: this.pane.wanted, onTogglePane: () => this.togglePane(),
      liveCode: this.liveCode || undefined, onOpenMail: (id) => { void this.openMail(id); }, onCancel: (jobId) => { void this.cancelQueued(jobId); }, onReplaceSignIn: (jobId, runId) => { void this.replaceSignIn(jobId, runId); },
      edit: (() => { const target = this.chat.editable(); if (!target) return null; const mine = this.editState.messageId === target.messageId; return { messageId: target.messageId, busy: mine && this.editState.busy, error: mine ? this.editState.error : "" }; })(),
      onEdit: () => { void this.editLast(); },
      ...(this.tallisTools() && this.agents.phase === "ready" && this.agentName(this.chats.selected) !== null
        ? { keep: this.lastOwnMessage(), onKeepInstruction: (text: string) => { void this.keepInstruction(text); }, onInstructions: () => this.openInstructions(this.chats.selected) } : {}),
      onOfferConnect: (service) => this.offerConnect(service), onOfferNotNow: (service) => { void this.offerNotNow(service); },
      onTableCardName: (id, name) => { const row = this.chat.tableCard(id); if (row) { row.name = name; this.requestUpdate(); } },
      onTableCardAnswer: (id, answer) => { void this.tableCardAnswer(id, answer); },
      onAccountChangeAnswer: (id, answer) => { void this.accountChangeAnswer(id, answer); },
      onAppCallAnswer: (id, answer) => { void this.appCallAnswer(id, answer); },
      onAppCallSettle: (id, happened) => { void this.appCallSettle(id, happened); },
      onOpenTable: (tableId) => { if (tableId === this.people.tableId) { this.selectDestination("people"); return; } this.tablesPanel.open = tableId; this.selectDestination("tables"); },
      onPeopleOffer: (on) => { void this.peopleOfferAnswer(on); }, onOpenPerson: (rowId) => { void this.openPerson(rowId); },
      onUndoTable: (runId, tableId) => { void this.undoTable(runId, tableId); },
      onContactDraft: (id, text) => this.contactDraft(id, text), onContactUse: (id) => { void this.contactUse(id); }, onContactDismiss: (id) => { void this.contactDismiss(id); }, onPrivateAsk: (id, answer) => { void this.privateAskAnswer(id, answer); }, onRetry: (id) => { void this.retryNotSent(id); }, onResolveAttempt: (attemptId, state) => { void this.resolveRow(attemptId, state); },
      proofOf: (receiptId) => this.chat.proofs.get(receiptId) ?? null, proofSrc: (proofId) => this.proofSrc(proofId),
      ...this.calls().actions(),
      onOpenProof: (proofId) => { this.proofOpen = proofId; this.requestUpdate(); },
      inviteAsk: this.inviteUrl && this.inviteAsk ? { cardId: this.inviteAsk, url: withLang(this.inviteUrl) } : null,
      onInviteNotNow: () => { hideInviteAsk(Date.now()); this.inviteAsk = null; this.requestUpdate(); },
      reviewAsk: this.reviewAsk && !this.chats.running ? this.reviewAsk : null, onReviewAnswer: (answer) => this.answerReviewAsk(answer),
      // Yesterday's line goes at midnight, also in a chat left open (Codex review).
      shareAsk: this.shareAsk && this.look && shareAskRun(Date.now()) === this.shareAsk ? { runId: this.shareAsk } : null, onShareAsk: (runId) => this.openShareAsk(runId),
      week: this.tallisTools() ? this.week : null, onWeekClose: () => { this.week = null; this.requestUpdate(); },
      onPlanTick: (planId, lineId) => this.planTick(planId, lineId), onPlanAnswer: (planId, answer) => { void this.planAnswer(planId, answer); },
      onReportAnswer: (reportId, questionId, optionId) => { void this.reportAnswer(reportId, questionId, optionId); },
      onOpenSite: (site) => this.openSiteLive(site),
      onCancelCheckBack: (reportId, questionId) => { void this.cancelCheckBack(reportId, questionId); },
      onOpenRoutines: () => { this.selectDestination("routines"); },
      onStopJob: (runId) => { void this.stopJob(runId); },
      welcome: this.tallisTools() ? this.welcome : null, saved: this.tallisTools() && this.saved === this.chats.currentKey, aiLine: this.aiLine, onSettings: this.phone && this.bridge?.runtime === "openclaw" ? () => this.selectDestination("settings") : undefined, cards: this.tallisTools() ? this.cards : [], ideasOpen: this.tallisTools() && this.ideasOpen, ideas: this.tallisTools() && this.suggestionsOn, chips: this.tallisTools() ? this.chips : new Map(),
      onWelcomeInput: (field, text) => this.welcomeField(field, text), onWelcomeNext: () => this.welcomeNext(false), onWelcomeSkip: () => this.welcomeNext(true),
      onWelcomeSkipAll: () => { void this.finishWelcome(true); },
      mission: this.tallisTools() ? this.missionView() : null, onMissionEdit: () => { void this.editMission(); },
      onMissionInput: (text) => { if (this.mission) { this.mission.draft = text; if (this.mission.error) this.mission.error = ""; this.requestUpdate(); } },
      onMissionSave: () => { void this.saveMission(); }, onMissionCancel: () => { if (this.mission && !this.mission.busy) { this.mission.editing = false; this.mission.error = ""; this.requestUpdate(); } },
      onCard: (card) => { void this.useSuggestion(card, true); }, onCardNotNow: (card) => { void this.notNow(card, "today"); }, onIdeas: () => this.toggleIdeas(),
      onChip: (chip) => { void this.useSuggestion(chip); }, onChipNotNow: (chip) => { void this.notNow(chip, "kind"); },
      point: this.point ? { label: this.point.label } : null, onClearPoint: () => this.clearPoint(),
      textOnly: !this.capabilities().attachments, attachments: this.capabilities().attachments ? this.attachments : [], onAttach: (files) => { void this.attachFiles(files); }, onOpenFile: (file) => { void this.openFile(file); }, onPrepareShare: (file) => { void this.shareBytes(file)?.catch(() => {}); }, onShareFile: (file) => { void this.shareFile(file); }, onOpenMemory: () => { this.memoryPanel.moreOpen = true; this.selectDestination("memory"); }, onUndoLearned: (runId, id) => { void this.learned.undo(runId, id); },
      onRemoveAttachment: (key) => { this.attachments = this.attachments.filter((a) => a.key !== key); this.requestUpdate(); },
      onContactFounder: () => this.openFeedback(), now: () => Date.now(), planBlocked: Boolean(this.plan?.blocked),
      sitePlan: this.sitePlan(), onSiteUpgradeOpened: () => this.siteUpgradeOpen(),
      planMoved: this.plan && this.firstPlanId !== null && this.plan.plan.id !== this.firstPlanId ? this.plan.plan.name : null,
      upgrade: !nativeCompanion() && this.plan?.upgrade && this.plan.plan.paidBy === "beta_credit" ? { name: this.plan.upgrade.name, times: this.plan.upgrade.times, price: this.plan.upgrade.price,
        asking: this.upgradeAsk, busy: this.upgradeBusy, baseName: "Plan 20" } : null,
      onUpgrade: () => { void this.upgrade(); }, onUpgradeNotNow: () => { this.upgradeAsk = false; this.requestUpdate(); },
      lowLine: this.lowLine(),
      otherJobs: this.chat.running ? 0 : this.otherJobsGoing(), onOtherJobs: () => this.selectDestination("tasks"),
      stopAll: this.jobsGoing() >= 1 || this.stopAllState.busy ? { count: this.jobsGoing(), ...this.stopAllState } : null, onStopAll: () => { void this.stopAll(); },
      onStopRun: (runId) => { void this.stopRunning(runId); },
      look: this.look, lookEdit: this.lookEdit, lookActions: this.lookActions(), onShare: (counts, jobId) => this.openShareChoice(counts, jobId),
      deliveryLine: (runId, at) => deliveryLine(this.chat.startOf(runId), at, this.notifications, this.deliveryMail),
      pushAsk: this.pushAsk && !this.pushAskHeld() && this.capabilities().notifications ? { busy: this.notifications.busy } : null,


      ellis: this.tallisTools() && this.ellis && !this.chats.running && !this.ellisHeld && !this.openHelp() && !this.chats.openCard() && !this.welcome && !(this.pushAsk && !this.pushAskHeld()) ? this.ellis : null, ellisActions: this.ellisActions(),
      onPushOn: () => { endPushAsk(); this.pushAsk = false; void this.turnOnPush(); },
      onPushNotNow: () => { endPushAsk(); this.pushAsk = false; this.requestUpdate(); },
      onCopied: (runId) => this.noteKept("copied", { runId }), saveAnswer: this.bridge?.runtime === "tallis" ? (text) => this.saveAnswer(text) : undefined })}</div>`;
  }
  private renderPane() {
    if (this.automationDeniedTask()) return nothing;
    if (!this.paneShown()) {
      // phone-swipe: the browser screen sits next to the chat even before it opens, so a swipe shows where it goes.
      return this.wide || this.ui.destination !== "chats" || !this.bridge ? nothing
        : html`<section class="pane browser-pane phone" id="screen-browser" role="tabpanel" aria-labelledby="screen-tab-browser" data-browser-placeholder data-testid="browser-pane"><header class="browser-head"><span class="browser-status"><span class="browser-dot" aria-hidden="true"></span>${t("shell.switch.browser")}</span></header><div class="browser-stage"><div class="browser-empty"><span>${t("shell.pane.swipe")}</span></div></div></section>`;
    }
    const help = this.helpOnPage();
    // agent-browsers: only the agent looked at's tabs (and the customer's own); chips switch agents when two have a tab.
    const viewing = this.chats.selected;
    const withTabs = tabAgents(this.pane.tabs).filter((id) => this.agentName(id) !== null);
    const agents = withTabs.length >= 2 ? this.agents.list.filter((agent) => withTabs.includes(agent.id)).map((agent) => ({ id: agent.id, name: this.agentName(agent.id) ?? agent.id })) : [];
    // desktop-workspace: one browser for every task: it names the task it last served when another task is shown.
    const served = this.chats.served;
    const servedName = served && convKey(served.agentId, served.chatId) !== this.chats.currentKey ? this.chatsUi.titleOf(served.agentId, served.chatId) : null;
    // live-tab-r5 (BUGS R1-5): another task's sign-in hold shows here (this task has no tab of its own): one line names
    // that task, and Let Tallis continue resumes its pause (the cell hands back to that task, never this one).
    const held = !help && this.chat.paused === null && this.pane.held && convKey(this.pane.held.agentId, this.pane.held.chatId) !== this.chats.currentKey ? this.pane.held : null;
    const heldName = held ? this.chatsUi.titleOf(held.agentId, held.chatId) ?? t("browser.heldTask") : null;
    return browserPane({ ...this.pane, tabs: agentTabs(this.pane.tabs, viewing) }, { helpOpen: Boolean(help), agents, current: viewing, served: servedName, heldFor: heldName, onAgent: (id) => this.selectAgentKeep(id), paused: !help && (this.chat.paused !== null || held !== null), mock: this.mock, wide: this.wide, driving: this.agentDriving(), running: this.chats.running,
      taskName: this.waitingTaskName(), takeOverAllowed: !this.nativeScheduleActive(), idleControl: !this.tallisTools(),
      help: help ? { taskName: this.waitingTaskName(), signIn: SIGN_IN_REASON.test(help.reason), busy: help.busy, error: help.error, still: help.still === true,
        done: helpDoneShown(help), anyway: helpAnywayShown(help), site: this.helpSite(help), provider: this.helpProvider(help), code: this.liveCode || undefined, key: this.liveKey || undefined,
        mail: (this.liveMail && Date.now() >= this.mailRest) || undefined, link: this.mailLink, step: this.liveStep ?? undefined, short: this.keyboardPane || undefined } : null,
      onHandback: (anyway) => { if (help) void this.handback(help.helpId, anyway); }, signedIn: this.signedInTimer !== null, liveKey: this.liveKey, keyboard: this.keyboardPane,
      onPasteLink: () => { void this.pasteLink(); }, onLink: (text) => { void this.openLink(text); },
      // ui-simplify U7: while Tallis waits for a sign-in, no "Show Tallis how" row above the page (a recording keeps its bar).
      show: !this.capabilities().teaching || (help && !this.show.recording) ? null : showBar(this.show, this.skillCount, this.showActions()),
      hidden: !this.wide && !this.pane.sheet && this.drag === null,
      full: this.paneFull, onFull: (on) => this.setPaneFull(on), onCollapse: () => { if (this.wide) this.togglePane(); else this.closeSheet(); },
      onContinue: () => { const pauseId = this.chat.paused?.pauseId ?? held?.pauseId; if (!pauseId) return; void this.continueRun(pauseId); if (!this.wide) this.closeSheet(); },
      onBack: () => this.closeSheet(), onUseHere: () => this.useHere(), onRetry: () => this.retryPane(),
      onNav: (action) => { void this.navigate({ action }); }, onGo: (text) => { void this.navigate({ action: "go", url: text }); },
      onAddress: (text) => { this.pane = { ...this.pane, address: text }; this.requestUpdate(); },
      onTab: (id) => { void this.navigate({ action: "activate", tabId: id }); }, onCloseTab: (id) => { void this.navigate({ action: "close", tabId: id }); },
      onPasteOpen: (open) => { void this.pasteOpen(open); }, onPaste: (text) => this.paste(text),
      onPointMode: (on) => this.pointMode(on), onPoint: (x, y, width, height) => { void this.pointAt(x, y, width, height); },
      onStageClick: () => { void this.stageClick(); }, onShieldTap: () => this.shieldTap(), shieldHint: this.shieldHint, onFrameLoad: (url, element) => this.onFrameLoad(url, element) });
  }
  render() {
    if (!this.session) return this.renderPairing();
    return html`<div class="workspace-shell ${this.railChoice("rail-is-collapsed", "rail-is-expanded")} ${this.browserFull() ? "browser-full" : ""}">${this.renderRail()}${this.renderMobileBar()}${this.ui.drawerOpen ? html`<button class="drawer-scrim" tabindex="-1" aria-label=${t("shell.rail.close")} @click=${() => { this.ui.drawerOpen = false; this.requestUpdate(); }}></button>` : nothing}<main class="workspace-main" ?inert=${this.drawerModal()}>${this.renderMock("workspace-mock")}${this.recordNotice ? html`<p class="record-note" role="note" data-recording-note>${CONSENT_LINE()}</p>` : nothing}<div class="work-area ${this.wide && this.paneShown() ? "with-browser" : ""} ${!this.wide && this.ui.destination === "chats" && this.bridge ? "phone" : ""} ${this.drag !== null ? "dragging" : ""} ${this.hint && !this.hintFaded ? "hinting" : ""}"><div class="work-content" id="screen-chat" role=${this.wide ? nothing : "tabpanel"} aria-labelledby=${this.wide ? nothing : "screen-tab-chat"} ?inert=${!this.wide && this.pane.sheet && this.drag === null}>${this.shownOffline() ? html`<p class="connection-line" role="status" data-offline>${t("shell.reconnecting")}</p>` : nothing}${this.ui.destination !== "chats" ? this.renderNotice() : nothing}${this.undoInMenu() || this.emailSettings ? nothing : undoToastView(this.undoToast, this.undoToastActions())}${this.renderContent()}${this.hint && this.ui.destination === "chats" ? html`<p class="phone-hint ${this.hintFaded ? "faded" : ""}" role="status" data-swipe-hint ?data-hint-faded=${this.hintFaded}>${t("shell.hint.swipe")}</p>` : nothing}</div>${this.renderDivider()}${this.renderPane()}</div>${this.renderSwitch()}${this.renderFeedback()}${this.filesPanel.preview ? filePreviewDialog(this.filesPanel.preview, { useInChat: (file) => this.useInChat(file), download: (file) => { void this.downloadFile(file); }, closePreview: () => this.closePreview() }) : nothing}${this.proofOpen ? proofDialog(this.proofPics.get(this.proofOpen) ?? null, () => { this.proofOpen = null; this.requestUpdate(); }) : nothing}${mailPanel(this.mailPanel, () => this.closeMail())}${this.emailSettings ? emailSettingsPanel(this.emailSettings, this.emailActions(), undoToastView(this.undoToast, this.undoToastActions())) : nothing}${instructionsView(this.instructions, this.instructionsActions())}${draftView(this.draftPanel, this.draftActions())}${skillsView(this.skillsPanel, this.skillsActions())}${this.renderSteps()}${this.shareOpen ? shareSheet(this.shareOpen, this.canShareFile(), { onShare: () => { void this.shareNow(); }, onClose: () => this.closeShare(), onInvite: (on) => { if (this.cardInvite) { this.cardInvite = { ...this.cardInvite, on }; this.requestUpdate(); } } }, this.cardInvite) : nothing}</main></div>`;
  }
}

customElements.define("tallis-workspace", TallisWorkspaceElement);
