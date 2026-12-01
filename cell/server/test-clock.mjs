// A test clock for the cell's timers: now() and the setTimeout/clearTimeout pair move only when a test
// calls advance(). Timers fire in time order, and the promises they start settle before the next one.
async function settle() {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

export function testClock(startMs = Date.parse("2026-09-25T00:00:00.000Z")) {
  let nowMs = startMs;
  let nextId = 0;
  const pending = new Map();
  return {
    now: () => nowMs,
    timers: {
      setTimeout(callback, delayMs = 0) {
        const handle = { id: (nextId += 1), unref() { return handle; }, ref() { return handle; } };
        pending.set(handle.id, { at: nowMs + Math.max(0, Number(delayMs) || 0), callback });
        return handle;
      },
      clearTimeout(handle) {
        if (handle) pending.delete(handle.id);
      },
    },
    pendingTimers: () => pending.size,
    async advance(ms) {
      const until = nowMs + ms;
      await settle();
      for (;;) {
        let due = null;
        for (const [id, timer] of pending) {
          if (timer.at <= until && (due === null || timer.at < due.at || (timer.at === due.at && id < due.id))) {
            due = { id, ...timer };
          }
        }
        if (due === null) break;
        pending.delete(due.id);
        nowMs = due.at;
        due.callback();
        await settle();
      }
      nowMs = until;
      await settle();
    },
  };
}
