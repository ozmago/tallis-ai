import {readSelectedPageRead} from '../../packages/agent/src/selected-page-read.ts';
// agent-process lane (backlog ch-agent-process): the cell's Runner, built the same way in the cell server and in the
// agent loop's own process (agent-process.mjs).
//
// `services` is what a run reaches of the cell: the customer's stores (files, brain, tables, old chats), its cards and
// sinks (contacts, questions, phone calls, help), the customer's profile, the agent's instructions, the steps the chat
// shows. In the cell server they are the cell's own objects; in the agent's process each is a copy that calls the cell
// server over the channel (agent-services.mjs). `local` is what the run's own process holds: the agent broker, the model
// clients, the catalog, the web and public reads, and the browser tools (openTools).
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";

export const OUTWARD_TOOLS = new Set(["outwardAction", "continueOutward"]);

export function cellRunnerDeps({ stateRoot, configTimeZone, services: s, local: l }) {
  return {
    stateRoot,
    ...(s.phone ? { phone: s.phone } : {}),
    // The TODAY line of each turn, in the customer's time zone (country lane's config.json timeZone; UTC when absent).
    ...(typeof configTimeZone === "string" ? { timeZone: configTimeZone } : {}),
    // i18n-es: the LANGUAGE line of each turn, the customer's language as the chat set it (Settings, or the browser).
    language: () => s.language(),
    onStep: (runId, tool, args) => s.onStep(runId, tool, args),
    // drive-it lane: a research-slot run moves to the site browser (only a cell with the research slot has such runs).
    moveToBrowser: (request) => s.moveToBrowser(request),
    contacts: s.contacts,                      // send-once rule 4: propose only; Use and Send are the customer's
    plans: true,                               // one-tap-job (decision 46): gather, one plan card, one end report
    onPage: (page) => s.onPage(page),
    onWebRead: (url) => s.onWebRead(url),
    broker: l.broker,
    model: l.model,
    ...(l.researchModel ? { researchModel: l.researchModel } : {}),
    ...(l.split ? { split: l.split } : {}),
    ...(l.web ? { web: l.web, publicRead: l.publicRead, lookPage: l.lookPage } : {}),
    // codex-gap (item 4): a research run's one short question, posted in its agent's chat; the answer comes back by admit.
    ask: { ask: (question) => s.ask(question) },
    // privacy-guard (decision 76): the one tap question before a protected value leaves; the tap comes back by privateAnswer.
    privateAsk: { ask: (question) => s.privateAsk(question) },
    // b29: the review-only card (nothing on it answers anything).
    reviewOnly: { post: (card) => s.reviewOnly?.post?.(card) ?? false },
    // sc3 slice 1: a message the customer sends from their own app, one card each (never sent by Tallis).
    handToApp: { post: (card) => s.handToApp?.post?.(card) ?? false, join: (o) => s.handToApp?.join?.(o) ?? false },
    ...(s.site ? { site: s.site } : {}),
    ...(s.account ? { account: s.account } : {}),
    apps: l.apps,
    siteOffer: s.siteOffer,
    ...(s.routinesForJob ? { routinesForJob: s.routinesForJob } : {}),
    ...(s.customerProfile ? { customerProfile: s.customerProfile } : {}),
    agentInstructions: (jobId) => s.agentInstructions(jobId),
    // model-choice lane: the model the job's agent picked (only an offered one), else the cell's own.
    picked: { forJob: (jobId) => l.pickedClient(s.pickedModelFor(jobId)), byId: l.pickedClient },
    ...(s.customerMemory ? { customerMemory: s.customerMemory } : {}),
    ...(s.preferences ? { preferences: s.preferences } : {}),
    // lane chats (item 4): startFresh opens a new chat of the run's agent for real.
    freshChat: { open: (runId, request) => s.freshChat(runId, request) },
    ...(s.files ? { files: s.files } : {}),
    ...(s.brain ? { brain: s.brain } : {}),
    ...(s.oldChats ? { oldChats: s.oldChats } : {}),
    ...(s.tables ? { tables: s.tables } : {}),
    // chat-context lane: searchChat reads this agent's older turns from the log at each call.
    ...(s.relationships ? { relationships:s.relationships } : {}),
    ...(s.chatTurns ? { chatTurns: s.chatTurns } : {}),
    catalog: l.catalog,
    help: s.help,
    ...(l.progressCheck ? { progressCheck: l.progressCheck } : {}),
    openTools: l.openTools,
  };
}

// browser-jobs: one outward step at a time on a site, across browser jobs: `run` goes when the step before it on the
// same site ended (a claim, its click and its check never overlap in two tabs).
export function siteSendLock() {
  const locks = new Map();
  return {
    withSiteSend(site, run) {
      const key = typeof site === "string" && site ? site : "";
      const before = locks.get(key) ?? Promise.resolve();
      const mine = before.then(run, run);
      const settled = mine.then(() => {}, () => {});
      locks.set(key, settled);
      void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
      return mine;
    },
  };
}

// browser-jobs: every outward tool of a run's tools waits for the site's lock (host.withSiteSend), keyed by the site of
// the page the step starts on. Every other member is the tools' own.
export function oneSendPerSite(tools, page, host) {
  return new Proxy(tools, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function" || !OUTWARD_TOOLS.has(String(name))) return typeof value === "function" ? value.bind(target) : value;
      return (...args) => {
        // Codex BJ-05: a step continued after a card keys on the site of the action the card approved (the page may have
        // moved on meanwhile); a new step on the page it starts on.
        let site = "";
        const approved = String(name) === "continueOutward" ? args[0]?.input?.canonicalUrl : null;
        try { site = siteKeyOf(typeof approved === "string" ? approved : page()?.url?.() ?? "") ?? ""; } catch { /* no page: one lock for all */ }
        return host.withSiteSend(site, () => Reflect.get(target, name).apply(target, args));
      };
    },
    set(target, name, value) { return Reflect.set(target, name, value); },
    has(target, name) { return Reflect.has(target, name); },
  });
}

// ops-hardening (reconnect): each run opens its tools on a page that answers (a new connection when the cell's Chromium
// restarted), and reopens them once before a page step if the page goes before its outward action.
// `tabForJob(jobId)`: the run's own tab (its browser place's, a BrowserSession); `sendLock`: one outward step per site.
export function cellOpenTools({ browserPackage, stateRoot, allowedOrigins, isBlockedHostnameOrIp, resolvesPublic, resolvePinnedHostname,
  uploads = null, rentedAddress = null, browser, fixture, rentedBypass, neverSites, tabForJob, sendLock }) {
  const { PageTools, reconnectingTools, rentedFallback } = browserPackage;
  return async (context) => {
    const bound = readSelectedPageRead(stateRoot, context.job);
    const selected = bound ? new URL(bound.page.url) : null;
    const options = (page) => ({
      page,
      broker: context.broker,
      job: context.job,
      runId: context.runId,
      modelId: context.modelId,
      stateRoot,
      runDir: context.runDir,
      maxTokens: context.maxTokens,
      help: context.help,
      waitHook: context.waitHook,
      stopRequested: context.stopRequested,
      retryBudget: context.retryBudget,
      onArtifact: context.onArtifact,
      allowedOrigins: selected ? [...new Set([...allowedOrigins, selected.origin])] : allowedOrigins,
      ...(selected ? { site: browserPackage.genericSite({ origin: selected.origin, domain: selected.hostname, ...(fixture ? { fixture: true } : {}) }) } : {}),
      ownsContext: true,
      blockedHost: isBlockedHostnameOrIp,
      resolvesPublic,
      // post-once lane: the gate sends a claimed request itself; it connects only to the public addresses checked here.
      pinnedLookup: async (hostname) => (await resolvePinnedHostname(hostname)).lookup,
      // files-2 slice 5: web.upload's file, only as stored and approved (check: no bytes; read: after the claim).
      ...(uploads ? { files: uploads } : {}),
    });
    // proxy-fallback lane: the run's tools on the cell's own tab, and a rented tab for the job's one site once it
    // refused the cell (rented.ts). Its tab gets the run's options, read only.
    const fallback = rentedAddress ? rentedFallback({
      job: context.job,
      browser,
      policy: rentedAddress.policyFor(context.job.id, context.runId, fixture ? rentedBypass : undefined),
      neverSites,
      onEvent: (event) => rentedAddress.note(context.runId, event),
      create: (page, extra) => PageTools.create({ ...options(page), ...extra }),
    }) : null;
    // browser-jobs: the run's own tab (its browser place's), and one outward step at a time per site across jobs.
    const tab = await tabForJob(context.job.id);
    const tools = await reconnectingTools(tab, (page) => PageTools.create({ ...options(page), ...(fallback ? { refusalsReturn: fallback.refusalsReturn } : {}) }));
    const own = fallback ? fallback.wrap(tools) : tools;
    return sendLock ? oneSendPerSite(own, () => tab.page, sendLock) : own;
  };
}
