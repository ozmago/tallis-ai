// Independent of the host's occupied browser slots and of customer HTTP requests. A listening CDP port is not health.
import { connectBrowser } from './browser-window.mjs';
import { supervisorRestartChromium } from './browser-language.mjs';

export async function browserResponds(cdpPort = 9222, { timeoutMs = 1500, onFailure = () => {} } = {}) {
  let cdp;
  let stage = 'connect', reported = false;
  const fail = (method, error, targetId) => {
    if (reported) return;
    reported = true;
    const reason = /time|did not answer/i.test(String(error?.message ?? error)) ? 'timeout' : 'closed-or-protocol-error';
    // No page URLs, customer content or raw protocol errors in diagnostics.
    onFailure({ method, reason, ...(targetId ? { targetId } : {}) });
  };
  try {
    cdp = await connectBrowser(cdpPort, { timeoutMs });
    const crashed = new Set();
    cdp.onEvent(event => { if (event.method === 'Inspector.targetCrashed') crashed.add(event.sessionId); });
    stage = 'Browser.getVersion';
    await cdp.send('Browser.getVersion');
    stage = 'Target.getTargets';
    const { targetInfos } = await cdp.send('Target.getTargets');
    // Observe only: never reload, click or replay a request. Three failed ticks tolerate navigation/context turnover.
    await Promise.all(targetInfos.filter(t => t.type === 'page').map(async target => {
      let sessionId, method = 'Target.attachToTarget';
      try {
        ({ sessionId } = await cdp.send(method, { targetId: target.targetId, flatten: true }));
        // As Playwright's CDP attachment does: Inspector reports an already-crashed renderer on enable.
        // A retired crashed page is recovered by its job; it is not proof the whole browser is hung.
        method = 'Inspector.enable';
        await cdp.send(method, {}, sessionId);
        if (crashed.has(sessionId)) return;
        method = 'Runtime.evaluate';
        await cdp.send(method, { expression: '1', returnByValue: true }, sessionId);
      } catch (error) {
        if (sessionId && crashed.has(sessionId)) return;
        fail(method, error, target.targetId);
        throw error;
      } finally {
        if (sessionId) await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      }
    }));
    return true;
  } catch (error) { fail(stage, error); return false; }
  finally { cdp?.close(); }
}

export class BrowserWatchdog {
  constructor({ cdpPort = 9222, probe = null, restart = () => supervisorRestartChromium(), failures = 3,
    intervalMs = 5000, cooldownMs = 60_000, now = Date.now, mayRestart = () => true, log = line => process.stderr.write(`${line}\n`) } = {}) {
    Object.assign(this, { probe, restart, failures, intervalMs, cooldownMs, now, mayRestart, log });
    this.probe ??= () => browserResponds(cdpPort, { onFailure: failure => { this.lastFailure = failure; } });
    this.failed = 0;
    this.lastRestart = -Infinity;
    this.pending = null;
    this.timer = null;
  }
  check() {
    this.pending ??= this.tick().finally(() => { this.pending = null; });
    return this.pending;
  }
  async tick() {
    this.lastFailure = null;
    let healthy = false;
    try { healthy = await this.probe(); } catch { /* unhealthy */ }
    if (healthy) { this.failed = 0; return true; }
    if (!this.mayRestart()) { this.failed = 0; return false; }
    this.failed++;
    if (this.failed < this.failures || this.now() - this.lastRestart < this.cooldownMs) return false;
    this.lastRestart = this.now();
    this.failed = 0;
    const why = this.lastFailure;
    this.log('browser watchdog: repeated CDP failure; restarting chromium' + (why ? ` (${why.method}: ${why.reason}${why.targetId ? `; target ${why.targetId}` : ''})` : ''));
    try { await this.restart(); } catch { this.log('browser watchdog: chromium restart failed; will retry after cooldown'); }
    return false;
  }
  start() {
    if (this.timer) return;
    // setTimeout after settlement: no queued probes while a restart is slow.
    let stopped = false;
    const next = () => { if (stopped) return; this.timer = setTimeout(() => { void this.check().finally(next); }, this.intervalMs); this.timer.unref?.(); };
    this.stop = () => { stopped = true; clearTimeout(this.timer); this.timer = null; };
    next();
  }
  stop() {}
}
