// The agent's own address in the cell (7c, lanes/email.md). Started only when CellConfig.mail is set.
// - Every pollSeconds the poller pulls this tenant's S3 prefix with mail_credential (packages/mail).
// - An instruction mail starts a job through the same path as POST /chat (CellAgentHost.sendChat,
//   via "email"); it waits while a run is active.
// - Every other mail is an email_received event: masked subject, the sender's address, a note.
// - When a job that came by email ends, its summary goes back to that customer address in the same
//   thread (MailReplier: at most once, never retried; the chat says when it did not leave).
// - 7d: the customer's email settings (the handle, the allowed addresses, the proofs) live in
//   /data/mail/settings.json; the handle and IAM's reply recipients change only through the host's
//   MailProvisioner. A phrase is only ever in the settings view.
// The mail credential is read from its secret file by the AWS clients only, at each call; it is never
// passed to the agent loop, the event log or a log line.
// Email self-serve (lanes/email-self-serve.md): a cell with no mail_credential mounted (vended) asks the host's
// provisioner for one hour of its tenant's role (POST /credentials) and keeps it in this closure's memory only:
// never in a file, the event log, a log line, the settings or anything the agent host is given. Such a cell may
// start with no address: the poller waits until the customer chooses one in Email settings, then starts at once,
// with no restart.
import { join } from "node:path";

import { openCellNotices } from "./notices.mjs";

export const MAIL_SECRET = "mail_credential";

function isConflict(error) {
  return error?.statusCode === 409;
}

// files-2 slice 4: what the chat says when an instruction mail's attachments were not all kept (counts only, no names).
export const MAIL_FILES_SKIPPED_ONE = "One attachment of your mail was not kept (a forwarded mail's attachment, over 10, over 25 MB, or over the room in your files).";
export const MAIL_FILES_SKIPPED = (n) => `${n} attachments of your mail were not kept (a forwarded mail's attachments, over 10, over 25 MB, or over the room in your files).`;

export async function openCellMail({
  config,
  eventLog,
  host,
  stateRoot = "/data",
  secretsDir = "/run/secrets",
  bucket = null,
  sender = null,
  resolver = undefined,
  now = () => Date.now(),
  mailPackage = null,
  // The cell log (the server's stderr). Email 2e: one line per failed reply, with the provider's error
  // code and the mail id only; never the AWS message (it names ARNs), the summary or the key.
  log = (line) => process.stderr.write(`${line}\n`),
  // 7d: the host's MailProvisioner (HttpMailProvisioner with mail_provision_credential), or null:
  // then the handle cannot change and IAM's reply recipients are not updated from the cell.
  provisioner = null,
  // Notices (lanes/notices.md): the cell's public https origin for the link (CellConfig.publicOrigin), or
  // null (the mail then says "Open Tallis" with no link), and the timers the 10-minute checks use.
  publicOrigin = null,
  timers = { setTimeout, clearTimeout },
  // Email self-serve: true when no mail_credential is mounted; the AWS credentials then come from the
  // provisioner. clientsFor (tests): makes the bucket and the sender from the credential source.
  vended = false,
  clientsFor = null,
  // files-2 slice 4: the customer's file store; an instruction mail's own attachments go there and onto its job.
  // Null: they are not kept (the chat says how many).
  files = null,
  // keys-and-spend: the cell's own model key's credit (credit.mjs keyCreditProbe), for the low-credit notice; or null.
  creditProbe = null,
  // lane undo (7l): the cell's bin of deleted items (undo.mjs), or null (Remove takes the address out at once).
  undo = null,
  // weekly-summary: the customer's IANA zone (config.json timeZone) for the week's Monday mail; null: UTC.
  timeZone = null,
}) {
  const mail = mailPackage ?? await import("../../packages/mail/src/index.ts");
  const credentialPath = join(secretsDir, MAIL_SECRET);
  if (vended && provisioner === null) throw new Error("a cell without mail_credential needs the host's mail provisioner");
  // Memory only (never returned, never logged): the grant lives inside this object.
  const vendedCredentials = vended ? new mail.VendedMailCredentials({ source: provisioner, now }) : null;
  const credentials = vendedCredentials ? () => vendedCredentials.get() : null;
  const store = new mail.MailStore({ dir: join(stateRoot, "mail"), now });
  // 7d: the live settings (settings.json in /data/mail). CellMailConfig seeds them at the first start
  // only; from then on the customer's choices in the chat are what the poller and the replier read.
  const settingsStore = new mail.MailSettingsStore({
    path: join(stateRoot, "mail", "settings.json"),
    seed: { address: config.address ?? null, customerAddresses: config.customerAddresses },
    now,
  });
  // lane undo (7l): an allowed address the customer removed is held for 24 h. It stops giving orders, getting replies
  // and notices at once; it stays in settings.json and in IAM's reply recipients (still reserved) until the purge
  // removes it the usual way, through the provisioner. Undo only lets go of the hold: no IAM change.
  // A hold stays until its purge succeeds, past its 24 h too (review F4: a refused purge never lets the address back in);
  // only an Undo inside the 24 h lets go of it.
  const holds = () => (undo ? undo.entries().filter((e) => e.kind === "mail_allowed") : []);
  const heldEntries = () => holds().filter((e) => Date.parse(e.purgeAt) > now());
  const held = () => new Set(holds().map((e) => mail.addressKey(String(e.data?.address ?? ""))));
  const shownAddresses = () => { const h = held(); return settingsStore.allowedAddresses.filter((a) => !h.has(mail.addressKey(a))); };
  const live = settingsStore.liveSettings();
  const settings = undo ? { get address() { return live.address; }, get customerAddresses() { return shownAddresses(); } } : live;
  const shownView = () => {
    const view = settingsStore.view();
    const h = held();
    if (h.size === 0) return view;
    const allowed = view.allowed.filter((a) => !h.has(mail.addressKey(a.address)));
    const to = view.notices?.to && !h.has(mail.addressKey(view.notices.to)) ? view.notices.to : (allowed[0]?.address ?? null);
    return { ...view, allowed, ...(view.notices ? { notices: { ...view.notices, to } } : {}) };
  };
  const noticeRecipient = () => {
    const to = settingsStore.noticeRecipient();
    if (to === null || !held().has(mail.addressKey(to))) return to;
    return settingsStore.noticesOn ? (shownAddresses()[0] ?? null) : null;
  };
  const made = credentials && clientsFor ? clientsFor(credentials) : null;
  const awsOptions = credentials ? { credentials } : { credentialPath };
  const s3 = made?.bucket ?? bucket ?? new mail.S3MailBucket({ region: config.region, bucket: config.bucket, ...awsOptions });
  const ses = made?.sender ?? sender ?? new mail.SesMailSender({ region: config.region, ...awsOptions });
  // Notices go through the same sender and the same live settings: on or off, and which of the customer's
  // allowed addresses, is their choice in Email settings. Replies and notices share the 20-a-day total.
  const noticeStore = new mail.NoticeStore({ dir: join(stateRoot, "mail", "notices"), now });
  const replier = new mail.MailReplier({ store, sender: ses, settings, now, noticesToday: () => noticeStore.countedSince(86_400_000) });
  const noticer = new mail.MailNoticer({
    store: noticeStore, sender: ses, settings, publicOrigin, now,
    // Native cells hide Email settings; no legacy notice kind, replay or weekly mail may leave there.
    isOn: () => host?.runtime !== "openclaw" && settingsStore.noticesOn,
    recipient: noticeRecipient,
    repliesToday: () => store.sentSince(86_400_000),
  });

  const note = (text) => eventLog.append({ type: "agent_message", text });

  // files-2 slice 4: an instruction mail's own attachments into the customer's files, each keyed by mail and part so a
  // second delivery (after a crash) stores none twice. Read again from the raw mail and checked against the record's
  // hashes. All or none: when the files' room or count cannot take them all, none is stored and they count as skipped.
  async function mailFiles(record) {
    const refs = Array.isArray(record.instruction.attachments) ? record.instruction.attachments : [];
    let skipped = Number(record.instruction.attachmentsSkipped) || 0;
    if (refs.length === 0) return { files: [], skipped };
    if (files === null) return { files: [], skipped: skipped + refs.length };
    const raw = store.raw(record.mailId);
    const parts = raw ? await mail.attachmentBytes(raw, refs) : [];
    skipped += refs.length - parts.length;
    const stored = parts.map((part) => files.entries().find((file) => file.key === `mail:${record.mailId}:${part.ref.index}`)).filter(Boolean);
    const needed = parts.filter((part) => !stored.some((file) => file.key === `mail:${record.mailId}:${part.ref.index}`));
    const { bytes, maxTenantBytes, files: count, maxFiles } = files.usage();
    if (needed.reduce((sum, part) => sum + part.content.length, 0) > maxTenantBytes - bytes || count + needed.length > maxFiles) {
      return { files: stored, skipped: skipped + needed.length };
    }
    // All or none (review F1): a PDF's text, or an upload at the same time, can take room the check above did not see;
    // then the ones this delivery added are removed again and none goes to the job.
    const added = [];
    try {
      for (const part of needed) {
        added.push(await files.add({ source: "email", origin: "email", name: part.ref.name, body: part.content, key: `mail:${record.mailId}:${part.ref.index}` }));
      }
    } catch {
      for (const file of added) await files.remove(file.fileId).catch(() => {});
      return { files: stored, skipped: skipped + needed.length };
    }
    return { files: [...stored, ...added], skipped };
  }

  // Hands one stored record on. true: done; false: try again at the next tick.
  async function deliver(record) {
    if (record.proof) {
      // 7d: a proof mail that passed its checks moves its address to allowed, once. The phrase may
      // have been used or expired since the check: then nothing is added, and the chat says so.
      // Email 2c: the address is a reply recipient too, so IAM takes it first, through the provisioner;
      // with no provisioner nothing is added, and while it is unreachable the proof mail waits.
      const outcome = await proveAddress(record);
      if (outcome === "wait") return false;
      if (outcome !== "added" && outcome !== "already") {
        const note = outcome === "refused"
          ? "The phrase in this mail was already used or has expired, so its address was not added. Try again from Email settings."
          : `${outcome === "unavailable" ? UNAVAILABLE : REFUSAL_TEXT[outcome] ?? "That change was refused."} So this mail's address was not added.`;
        record = store.update(record.mailId, { kind: "unverified", note, view: { ...record.view, kind: "unverified" } });
        if (outcome === "refused") void syncRecipients();
      }
    }
    if (record.kind !== "instruction") {
      eventLog.append({
        type: "email_received",
        mailId: record.mailId,
        from: record.eventFrom,
        subject: record.eventSubject,
        kind: record.kind,
        note: record.note,
      });
      return true;
    }
    // A busy slot queues the job (parallel-jobs lane); a full queue answers 409 and the mail is tried again later.
    if (!host?.ready) return false;
    const untrusted = record.instruction.data
      ? mail.wrapExternalContent(record.instruction.data, { source: "email", taskName: "quoted or forwarded part of the customer's mail" })
      : "";
    const attached = await mailFiles(record);
    try {
      const response = await host.sendChat({
        text: record.instruction.text,
        clientMessageId: `mail:${record.mailId}`,
        via: "email",
        mailId: record.mailId,
        untrusted,
        ...(attached.files.length ? { files: attached.files } : {}),
      });
      if (response.jobId) store.update(record.mailId, { jobId: response.jobId });
      if (attached.skipped > 0 && !store.get(record.mailId)?.attachmentsNoted) {
        // The emailed result says it too (review F4): the count is kept with the mail's record.
        store.update(record.mailId, { attachmentsNoted: true, attachmentsNotKept: attached.skipped });
        note(attached.skipped === 1 ? MAIL_FILES_SKIPPED_ONE : MAIL_FILES_SKIPPED(attached.skipped));
      }
      return true;
    } catch (error) {
      if (isConflict(error)) return false;
      throw error;
    }
  }

  const poller = new mail.MailPoller({
    bucket: s3,
    prefix: config.prefix,
    store,
    settings,
    now,
    ...(resolver ? { resolver } : {}),
    onRecord: deliver,
    onNote: note,
    proofs: () => settingsStore.proofs(),
  });

  // Settings changes and every call to the provisioner one at a time, so a sync never overtakes a change.
  let changes = Promise.resolve();
  const serial = (work) => {
    const next = changes.then(work, work);
    changes = next.catch(() => undefined);
    return next;
  };

  // 7d: IAM's reply recipients follow the allowed list, through the host's MailProvisioner only.
  // Email 2c: a change to the list reaches IAM first; the cell's list changes only once IAM took it, so
  // the two never disagree after a 200. A refusal changes neither.
  // Email 2d (SYNC-01/R1): the wanted list and the operation (remove an address, or a proof adding one)
  // are on disk before the provisioner is called. After a crash, or an answer that never came, the cell
  // finishes that change first: it sends the same list again (the provisioner takes a retry without a
  // new charge, and a list IAM already holds is a no-op), then applies the operation. So a change that
  // reached IAM is never undone by sending the old list, which the day's limit may refuse. A refusal of
  // a new change means IAM never took it: the change is dropped. A refusal of a resumed one does not
  // (IAM may hold its list; the provisioner's free-retry window may have passed): it stays stored, the
  // old list is never sent, and it is tried again at each poll (review EMAIL2D-04). One change at a
  // time: every settings change (the handle too, EMAIL2D-01) and every proof waits for the stored one.
  function listFor(op) {
    if (op.kind === "remove") return settingsStore.allowedWithout(op.address);
    const check = settingsStore.checkProof(op.proof);
    return check.state === "ok" ? check.allowed : null;
  }
  // A proof's list was checked before the change began, so it is committed as stored, never checked
  // again against pending entries that may have changed since (review EMAIL2D-03).
  function applyOp(op) {
    return op.kind === "remove" ? settingsStore.remove(op.address) : settingsStore.commitProof(op.proof);
  }
  // Throws when the provisioner does not answer, or refuses a resumed change (it stays stored); a
  // refusal of a new change comes back.
  async function change(op, list, { resumed = false } = {}) {
    if (!resumed) settingsStore.beginChange(list, op);
    const result = await provisioner.setReplyRecipients(list);
    if ("refused" in result) {
      if (resumed) throw new Error("the stored change was refused; it is tried again at the next poll");
      settingsStore.dropChange();
      return result;
    }
    const outcome = applyOp(op);
    settingsStore.endChange(list);
    return { outcome };
  }
  // A handle change is stored the same way (review EMAIL2D-05): the provisioner answers the handle a
  // tenant already has without counting an attempt, so a lost answer is confirmed at the next poll. A
  // refusal of a resumed one: rate_limited may hide a partial change (it stays stored and is tried
  // again); any other refusal means it was never this tenant's (dropped).
  async function handleChange(handle, { resumed = false } = {}) {
    if (!resumed) settingsStore.beginHandle(handle);
    const result = await provisioner.setHandle(handle);
    if ("refused" in result) {
      if (resumed && result.refused === "rate_limited") throw new Error("the stored handle change was refused; it is tried again at the next poll");
      settingsStore.dropHandle();
      return result;
    }
    const address = String(result.address ?? "");
    if (!address.startsWith(`${handle}@`) || !/^[a-z0-9-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(address)) throw new Error("the provisioner answered an unexpected address");
    settingsStore.endHandle(address);
    // A new address: the role's sender tag changed (a new grant), and the poller starts now if it waited.
    vendedCredentials?.invalidate();
    setImmediate(() => { if (!stopped) void tick(); });
    return { address };
  }
  // The stored changes first: recipients (the provisioner refuses a handle change while one is
  // unfinished), then the handle.
  async function settle() {
    const stored = settingsStore.pendingChange;
    if (stored !== null) await change(stored.op, stored.list, { resumed: true });
    const handle = settingsStore.pendingHandle;
    if (handle !== null) await handleChange(handle, { resumed: true });
  }
  // The cell's own list to IAM (a plain sync, nothing else changes): "unsynced" is on disk first, so a
  // crash at any point sends it again at the next start.
  async function pushAllowed() {
    const list = settingsStore.allowedAddresses;
    settingsStore.markUnsynced();
    const result = await provisioner.setReplyRecipients(list);
    if ("refused" in result) return;
    const held = settingsStore.allowedAddresses;
    if (held.length === list.length && held.every((a) => list.includes(a))) settingsStore.markSynced(list);
  }
  function syncRecipients() {
    return serial(async () => {
      if (provisioner === null) return;
      await settle();
      if (settingsStore.needsSync()) await pushAllowed();
    }).catch(() => undefined);
  }
  // "added" | "already" | "refused" | "unavailable" | "wait" | a provisioner refusal code.
  const proveAddress = (record) => serial(async () => {
    // Its expiry is judged at the time the mail arrived and passed its checks, so a proof that waits for
    // the provisioner is not lost (review f7); it is still single-use and needs its pending entry.
    const proof = { ...record.proof, mailId: record.mailId, at: Date.parse(record.receivedAt) };
    const check = settingsStore.checkProof(proof);
    if (check.state !== "ok") return check.state;
    if (provisioner === null) return "unavailable";
    try {
      await settle();
      const list = listFor({ kind: "proof", proof });
      if (list === null) return settingsStore.checkProof(proof).state;
      const result = await change({ kind: "proof", proof }, list);
      return "refused" in result ? result.refused : result.outcome;
    } catch {
      return "wait";   // no answer: the stored change is finished at the next poll, and the mail waits
    }
  });
  const HANDLE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,31}$/;
  const REFUSAL_TEXT = {
    handle_taken: "That address is taken, or was used before: addresses are never given twice.",
    handle_reserved: "That name is reserved. Choose another.",
    handle_invalid: "An address name is 3 to 32 lowercase letters, digits and single hyphens.",
    rate_limited: "Too many changes today. Try again tomorrow.",
    recipients_limit: "That is more addresses than allowed, or a Tallis address.",
  };
  const UNAVAILABLE = "Email changes are not available right now. Try again later.";
  const unavailable = () => new mail.SettingsError(UNAVAILABLE, 503);
  const refusal = (code) => Object.assign(new mail.SettingsError(REFUSAL_TEXT[code] ?? "That change was refused.", code === "rate_limited" ? 429 : 409), { refused: code });
  const settingsApi = {
    view: () => shownView(),
    // Notices: "Email me when Tallis needs me" on or off, and to which allowed address (never free text).
    // One at a time with the other changes, so a removal never races a pick.
    setNotices: (body) => serial(async () => settingsStore.setNotices(body)),
    // The customer picks or changes the agent's handle; the host's MailProvisioner changes AWS (the
    // receipt rule and the tenant's FromAddress) and retires the old handle for good.
    setHandle: (handle) => serial(async () => {
      if (typeof handle !== "string" || !HANDLE.test(handle)) throw refusal("handle_invalid");
      if (provisioner === null) throw unavailable();
      await settle();   // the provisioner refuses a handle change while a recipient change is unfinished
      const result = await handleChange(handle);
      if ("refused" in result) throw refusal(result.refused);
      return settingsStore.view();
    }),
    // Email 2c: an allowed address is also a reply recipient, which only the provisioner can change.
    addAllowed: (address) => serial(async () => {
      // An address held for undo comes back as it was (no proof needed: it never left IAM).
      const hold = typeof address === "string" ? heldEntries().find((e) => mail.addressKey(String(e.data?.address ?? "")) === mail.addressKey(address.trim())) : undefined;
      if (hold) { await undo.undo(hold.undoId); return shownView(); }
      if (provisioner === null) throw unavailable();
      await settle();   // a new phrase would replace the one a stored proof holds (EMAIL2D-03)
      return settingsStore.addPending(address);
    }),
    removeAllowed: (address) => serial(async () => {
      // Without a provisioner nothing here changes, a pending proof included (review f8).
      if (provisioner === null) throw unavailable();
      const missing = () => new mail.SettingsError("That address is not in your settings.", 404);
      if (typeof address !== "string") throw missing();
      if (undo && held().has(mail.addressKey(address))) throw missing();
      await settle();
      // lane undo: an allowed address is held, not removed; the provisioner is called at the purge.
      if (undo && settingsStore.allowedWithout(address) !== null) {
        const key = mail.addressKey(address);
        const name = settingsStore.allowedAddresses.find((a) => mail.addressKey(a) === key) ?? address;
        const deleted = undo.put({ kind: "mail_allowed", name, data: { address: name } });
        return { ...shownView(), deleted };
      }
      const next = settingsStore.allowedWithout(address);
      // IAM first; the cell's list changes only once IAM holds the new one (email 2c). A pending proof
      // only changes nothing in IAM.
      let removed;
      if (next === null) removed = settingsStore.remove(address);
      else {
        const result = await change({ kind: "remove", address }, next);
        if ("refused" in result) throw refusal(result.refused);
        removed = result.outcome;
      }
      if (!removed) throw missing();
      return shownView();
    }),
  };

  // The purge of a held address: removed the usual way (IAM first, then the cell's list). Throws when the provisioner
  // is missing, does not answer or refuses (the hold stays and the next sweep tries again).
  undo?.register("mail_allowed", {
    restore: () => {},
    purge: (entry) => serial(async () => {
      const address = String(entry.data?.address ?? "");
      if (settingsStore.allowedWithout(address) === null) return;
      if (provisioner === null) throw new Error("no provisioner");
      await settle();
      const next = settingsStore.allowedWithout(address);
      if (next === null) return;
      const result = await change({ kind: "remove", address }, next);
      if ("refused" in result) throw new Error(`refused: ${result.refused}`);
    }),
  });

  // Replies: one queue, so two run_ended events never race for the same record.
  let queue = Promise.resolve();
  const jobOfRun = (runId) => eventLog.after(0).find((e) => e.type === "run_started" && e.runId === runId)?.jobId ?? null;
  function reply(event) {
    queue = queue.then(async () => {
      const jobId = jobOfRun(event.runId);
      const record = jobId ? store.byJob(jobId) : null;
      if (!jobId || !record) return;
      // files-2 slice 4: attachments of the customer's mail that were not kept are said in the emailed result too.
      const notKept = Number(record.attachmentsNotKept) || 0;
      const summary = notKept > 0 ? `${event.summary}\n\n${notKept === 1 ? MAIL_FILES_SKIPPED_ONE : MAIL_FILES_SKIPPED(notKept)}` : event.summary;
      const outcome = await replier.replyToRun({ runId: event.runId, jobId, summary });
      if (outcome.errorCode) {
        try { log(`mail reply failed: ${outcome.errorCode} (mail ${outcome.mailId})`); } catch { /* a log must not stop the chat note */ }
      }
      if (outcome.note && outcome.state !== "sent") note(outcome.note);
    }).catch(() => note("I could not email the result. It is here in the chat."));
    return queue;
  }

  // A reply that was mid-send when the cell stopped is unknown: said once, never sent again. A job
  // that ended while the cell was down gets its reply now.
  for (const record of replier.recoverPending()) note(record.note ?? "I am not sure the result email left.");
  for (const event of eventLog.after(0)) {
    if (event.type === "run_ended" && !store.sent(event.runId)) void reply(event);
  }
  const unsubscribe = eventLog.subscribe((event) => { if (event.type === "run_ended") void reply(event); });

  const notices = openCellNotices({
    eventLog,
    noticer,
    seenPath: join(stateRoot, "mail", "notices", "seen.json"),
    isEmailRun: (runId) => { const jobId = jobOfRun(runId); return jobId !== null && store.byJob(jobId) !== null; },
    now,
    timers,
    log,
    creditProbe,
    // trust-small (NA-06): the agent a notice is about, by the name the customer gave it.
    agentOf: (runId) => host?.agentNameOfRun?.(runId) ?? null,
    timeZone,
  });

  let timer = null;
  let stopped = false;
  const tick = async () => {
    await syncRecipients();
    // No address yet: there is no receipt rule and no grant; nothing to pull until the customer chooses one.
    if (settingsStore.address === null) return null;
    try { return await poller.tick(); } catch { return null; }   // S3 unreachable: the mail waits there
  };
  function start(setTimer = setInterval) {
    if (timer || stopped) return;
    void tick();
    timer = setTimer(() => { void tick(); }, Math.max(15, Number(config.pollSeconds) || 60) * 1000);
    timer.unref?.();
  }

  return {
    store,
    poller,
    replier,
    noticer,
    notices,
    settings: settingsApi,
    settingsStore,
    syncRecipients,
    tick,
    start,
    drain: () => queue,
    // GET /mail/:mailId: the customer's view (codes not masked), or null.
    view(mailId) {
      return store.get(mailId)?.view ?? null;
    },
    close() {
      stopped = true;
      if (timer) clearInterval(timer);
      unsubscribe();
      notices.close();
    },
  };
}
