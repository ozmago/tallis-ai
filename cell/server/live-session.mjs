import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

function sha256(value) {
  return createHash("sha256").update(value).digest();
}

function matchesHash(value, expected) {
  return typeof value === "string"
    && Buffer.isBuffer(expected)
    && timingSafeEqual(sha256(value), expected);
}

function signToken(claims, key) {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export class LiveSessionManager {
  constructor({
    tenantId,
    inactivityExpirySeconds = 600,
    maxLifetimeSeconds = 3600,
    now = () => Date.now(),
    rotateVncCredential,
    // What runs when a session closes (and on the retry after a failure). Control: the same rotation.
    // Watch (chat-split): stops the view-only VNC server and replaces its secret.
    releaseVncCredential = rotateVncCredential,
    // "control" (the customer holds the screen) or "watch" (view only, chat-split). Each mode has its own
    // manager, token audience, secret and backend: a watch session never becomes a control session.
    mode = "control",
    // A link nobody opened closes its session after this long (null: only the usual expiry). The chat
    // may drop a watch answer it no longer wants; nothing else would close that session.
    unusedExpirySeconds = null,
    // pane-direct: told when a session starts closing (the control screen then stops letting the customer's own
    // requests through the agent's gate). Never throws into the manager.
    onClosed = () => {},
    rotationRetryMs = 1000,
    tokenSigningKey,
    // Tests pass a test clock's timers together with its now(), so expiry and retry never race the
    // wall clock.
    timers = { setTimeout, clearTimeout },
  }) {
    this.timers = timers;
    this.tenantId = tenantId;
    this.inactivityExpirySeconds = inactivityExpirySeconds;
    this.maxLifetimeSeconds = maxLifetimeSeconds;
    this.now = now;
    this.rotateVncCredential = rotateVncCredential;
    this.releaseVncCredential = releaseVncCredential;
    this.mode = mode;
    this.unusedExpirySeconds = unusedExpirySeconds;
    this.onClosed = onClosed;
    this.rotationRetryMs = rotationRetryMs;
    this.tokenSigningKey = tokenSigningKey;
    this.current = null;
    this.closedIds = new Set();
    // pane-direct: why each recent session ended, for its page: "run" (a run took the browser), "other" (another
    // window took it over), else its close reason.
    this.endedBy = new Map();
    this.transition = Promise.resolve();
    this.rotationHealthy = true;
    this.rotationRetryTimer = null;
  }

  status() {
    return this.current?.state === "open" ? "open" : "none";
  }

  isCredentialHealthy() {
    return this.rotationHealthy;
  }

  // sessionId: the customer session asking (its sid). Only the session that holds the live screen
  // may replace or close it; another gets LIVE_SESSION_OPEN until it closes or expires (review f4).
  // pane-direct (decision 24): takeOver lets another session of the same customer take it instead (the one in
  // front has the browser; the older one closes as "revoked"). `may` is asked before anything changes and again
  // just before the session opens (nothing is awaited between that answer and the open): false refuses with
  // AGENT_WORKING, and a secret made meanwhile is replaced again.
  async open(customerId, { sessionId = null, takeOver = false, may = null } = {}) {
    const refuse = () => {
      const error = new Error("your agent is using the browser");
      error.code = "AGENT_WORKING";
      return error;
    };
    return this.runTransition(async () => {
      await this.expireIfNeededUnlocked();
      if (may && !may()) throw refuse();
      if (!this.rotationHealthy) {
        const error = new Error("live-view credential rotation is unavailable");
        error.code = "LIVE_VIEW_UNAVAILABLE";
        throw error;
      }
      // The customer may open the browser at any time [cell round 5], for example again after
      // closing its tab: the open session is closed (its viewer disconnected, the VNC password
      // rotated) and a new one opens, but only for the session that opened it.
      if (this.current?.state === "open") {
        const sameCustomer = takeOver && this.current.customerId === customerId;
        if (!this.heldBy(sessionId) && !sameCustomer) {
          const error = new Error("the live screen is open in another session");
          error.code = "LIVE_SESSION_OPEN";
          throw error;
        }
        this.endedBy.set(this.current.id, "other");
        await this.closeUnlocked("revoked");
        // The old secret may still work (its release failed and is retried): nothing new opens on it.
        if (!this.rotationHealthy) {
          const error = new Error("live-view credential rotation is unavailable");
          error.code = "LIVE_VIEW_UNAVAILABLE";
          throw error;
        }
      }

      const openedAtMs = this.now();
      const expiresAtMs = openedAtMs
        + Math.min(this.inactivityExpirySeconds, this.maxLifetimeSeconds, this.unusedExpirySeconds ?? Infinity) * 1000;
      const token = signToken({
        aud: this.mode === "watch" ? "tallis-live-watch" : "tallis-live-view",
        tenantId: this.tenantId,
        customerId,
        exp: Math.floor(expiresAtMs / 1000),
        nonce: randomBytes(32).toString("base64url"),
      }, this.tokenSigningKey);
      const vncPassword = await this.rotateCredentialUnlocked();
      if (vncPassword === null) {
        const error = new Error("live-view credential rotation is unavailable");
        error.code = "LIVE_VIEW_UNAVAILABLE";
        throw error;
      }
      // A run took the browser while the secret was made: nothing opens on it, and it stops working.
      if (may && !may()) {
        await this.releaseCredentialUnlocked();
        throw refuse();
      }
      const id = randomUUID();
      this.current = {
        id,
        tenantId: this.tenantId,
        customerId,
        sessionId,
        tokenSha256: sha256(token),
        tokenUsed: false,
        controllerSha256: null,
        openedAt: new Date(openedAtMs).toISOString(),
        lastActivityAt: new Date(openedAtMs).toISOString(),
        inactivityExpirySeconds: this.inactivityExpirySeconds,
        controller: "customer",
        mode: this.mode,
        state: "open",
        clipboard: false,
        fileTransfer: false,
        vncPassword,
        sockets: new Set(),
      };
      this.scheduleExpiry();

      return {
        token,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
    });
  }

  async consume(token) {
    return this.runTransition(async () => {
      await this.expireIfNeededUnlocked();
      const session = this.current;
      if (!session || session.state !== "open" || session.tokenUsed
        || !matchesHash(token, session.tokenSha256)) return null;
      session.tokenUsed = true;
      this.touch(session);
      const controllerToken = randomBytes(32).toString("base64url");
      session.controllerSha256 = sha256(controllerToken);
      return {
        id: session.id,
        controllerToken,
        vncPassword: session.vncPassword,
      };
    });
  }

  async authorize(sessionId, controllerToken, { recordActivity = false } = {}) {
    return this.runTransition(async () => {
      await this.expireIfNeededUnlocked();
      const session = this.current;
      if (!session || session.state !== "open" || session.id !== sessionId) {
        return { ok: false, status: 410 };
      }
      if (!matchesHash(controllerToken, session.controllerSha256)) {
        return { ok: false, status: 401 };
      }
      if (recordActivity) this.touch(session);
      return { ok: true, session };
    });
  }

  attachSocket(session, socket) {
    session.sockets.add(socket);
    socket.once("close", () => session.sockets.delete(socket));
  }

  async close(reason) {
    return this.runTransition(() => this.closeUnlocked(reason));
  }

  // pane-direct: at once, with nothing awaited (a run is about to take the browser): the open session stops
  // answering (authorize refuses it from here on) and its sockets are cut; the secret is replaced right after,
  // in turn with other work. Its close reason is `reason`. False when nothing was open.
  cutNow(reason) {
    const session = this.current;
    if (!session || session.state !== "open") return false;
    session.state = "cutting";
    this.endedBy.set(session.id, "run");
    for (const socket of session.sockets) socket.destroy();
    try { this.onClosed(session); } catch { /* a listener never stops the cut */ }
    void this.runTransition(async () => {
      if (session.state !== "cutting") return;
      session.state = "open";
      await this.closeUnlocked(reason);
    }).catch(() => {});
    return true;
  }

  // pane-direct: why a session that is no longer open ended ("run", "other", or its close reason), or null.
  endedReason(id) {
    return this.endedBy.get(id) ?? null;
  }

  // Is this still the open session? (Work that waited may run after its session closed.)
  isOpen(id) {
    return this.current?.state === "open" && this.current.id === id;
  }

  // The customer session holding the open live screen, or null.
  holder() {
    return this.current?.state === "open" ? this.current.sessionId : null;
  }

  // Makes sure no secret from before works (a server restart may have left one): as after a close.
  async release() {
    return this.runTransition(async () => {
      if (this.current?.state === "open") return false;
      return this.releaseCredentialUnlocked();
    });
  }

  heldBy(sessionId) {
    return typeof sessionId === "string" && sessionId.length > 0 && this.current?.sessionId === sessionId;
  }

  // The customer's Done for a browser they opened: closes it only for the session holding it.
  // "none" when nothing is open, "closed", or "other" (another session holds it).
  async closeFor(sessionId, reason) {
    return this.runTransition(async () => {
      await this.expireIfNeededUnlocked();
      if (this.current?.state !== "open") return "none";
      if (!this.heldBy(sessionId)) return "other";
      await this.closeUnlocked(reason);
      return "closed";
    });
  }

  // Closes the open session only when it is still the one named (a page closing itself must never
  // close a newer session).
  async closeIf(id, reason) {
    return this.runTransition(async () => {
      if (this.current?.state !== "open" || this.current.id !== id) return false;
      return this.closeUnlocked(reason);
    });
  }

  async closeUnlocked(reason) {
    const session = this.current;
    if (!session || session.state !== "open") return false;
    session.state = "closing";
    session.closeReason = reason;
    try { this.onClosed(session); } catch { /* a listener never stops the close */ }
    this.timers.clearTimeout(session.expiryTimer);
    this.closedIds.add(session.id);
    if (this.closedIds.size > 100) this.closedIds.delete(this.closedIds.values().next().value);
    if (!this.endedBy.has(session.id)) this.endedBy.set(session.id, reason);
    if (this.endedBy.size > 100) this.endedBy.delete(this.endedBy.keys().next().value);
    for (const socket of session.sockets) socket.destroy();
    await this.releaseCredentialUnlocked();
    session.state = "closed";
    if (this.current === session) this.current = null;
    return true;
  }

  async rotateCredentialUnlocked() {
    try {
      const credential = await this.rotateVncCredential();
      this.rotationHealthy = true;
      return credential;
    } catch {
      this.rotationHealthy = false;
      this.scheduleRotationRetry();
      return null;
    }
  }

  // After a close, and on the retry after any failure: no session is open then, so the old secret must
  // stop working (control: a new one; watch: the view-only server is stopped).
  async releaseCredentialUnlocked() {
    try {
      await this.releaseVncCredential();
      this.rotationHealthy = true;
      return true;
    } catch {
      this.rotationHealthy = false;
      this.scheduleRotationRetry();
      return false;
    }
  }

  scheduleRotationRetry() {
    if (this.rotationRetryTimer !== null) return;
    this.rotationRetryTimer = this.timers.setTimeout(() => {
      this.rotationRetryTimer = null;
      // Never under an open session, and never once the credential is healthy again (review f3): a late
      // retry would stop or rotate the secret the open session uses.
      void this.runTransition(() => (this.rotationHealthy || this.current?.state === "open"
        ? null : this.releaseCredentialUnlocked())).catch(() => {});
    }, this.rotationRetryMs);
    this.rotationRetryTimer.unref();
  }

  touch(session) {
    if (this.current !== session || session.state !== "open") return;
    session.lastActivityAt = new Date(this.now()).toISOString();
    this.scheduleExpiry();
  }

  async expireIfNeeded() {
    return this.runTransition(() => this.expireIfNeededUnlocked());
  }

  async expireIfNeededUnlocked() {
    const session = this.current;
    if (!session || session.state !== "open") return false;
    const expiresAt = this.expirationTime(session);
    if (this.now() < expiresAt) return false;
    return this.closeUnlocked("expired");
  }

  runTransition(operation) {
    const result = this.transition.then(operation, operation);
    this.transition = result.catch(() => {});
    return result;
  }

  expirationTime(session) {
    const inactivityExpiry = Date.parse(session.lastActivityAt)
      + this.inactivityExpirySeconds * 1000;
    const hardExpiry = Date.parse(session.openedAt) + this.maxLifetimeSeconds * 1000;
    const unusedExpiry = !session.tokenUsed && this.unusedExpirySeconds !== null
      ? Date.parse(session.openedAt) + this.unusedExpirySeconds * 1000 : Infinity;
    return Math.min(inactivityExpiry, hardExpiry, unusedExpiry);
  }

  scheduleExpiry() {
    const session = this.current;
    if (!session || session.state !== "open") return;
    this.timers.clearTimeout(session.expiryTimer);
    const expiresAt = this.expirationTime(session);
    session.expiryTimer = this.timers.setTimeout(() => {
      void this.expireIfNeeded();
    }, Math.max(0, expiresAt - this.now()));
    session.expiryTimer.unref();
  }
}
