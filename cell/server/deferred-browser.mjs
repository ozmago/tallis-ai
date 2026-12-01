// CDP is optional at HTTP startup. A browser operation waits for its own bounded connection; chat does not.
// One pending opening and one stable session object, so watches and run recovery follow every replacement.
const resolved = new WeakMap();
export const resolvedBrowser = session => resolved.get(session)?.() ?? session;

export function deferredBrowser(open, { closeLate = true } = {}) {
  let current = null, opening = null, closed = false;
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) { try { fn(session); } catch { /* a watcher cannot stop recovery */ } } };
  const methods = {
    mode: 'attach',
    alive: () => current?.alive() ?? false,
    answers: async (ms) => current ? current.answers(ms) : false,
    onReconnect: fn => listeners.add(fn),
    async ensure(opts = {}) {
      if (closed) throw new Error('browser session closed');
      if (current) return current.ensure(opts);
      if (!opening) {
        let expired = false, timer;
        const connected = Promise.resolve().then(open).then(async next => {
          if (closed || expired) {
            // A mirror is borrowed from the agent, and two openings may resolve to the same handle.
            if (closeLate && next !== current) await next.close();
            throw new Error('browser session closed');
          }
          current = next;
          next.onReconnect(notify);
          notify();
          return true;
        });
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(new Error('browser did not connect in time')); }, opts.waitMs ?? 5000);
        });
        opening = Promise.race([connected, deadline]).finally(() => { clearTimeout(timer); opening = null; });
      }
      return opening;
    },
    async close() { closed = true; if (current) await current.close(); },
  };
  const session = new Proxy(methods, {
    get(target, key) {
      if (key in target) return target[key];
      const value = current?.[key] ?? null;
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  resolved.set(session, () => current);
  return session;
}

// Unknown outward outcomes are observed in a fresh read-only tab, including after a browserless startup.
export async function prepareRecheck(session) {
  await session.page?.close().catch(() => {});
  await session.ensure({ waitMs: 20_000 });
}
