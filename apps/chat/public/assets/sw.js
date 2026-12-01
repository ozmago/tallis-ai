// Tallis's service worker (lane push-notifications, contract 7q): it only shows pings and opens the chat. It caches
// nothing and sees no request of the page. A ping holds { title, body, kind } and nothing else; a newer ping of the same
// kind replaces an older one (tag).
const KINDS = ["card", "help", "done", "limit", "scheduled_failed", "job_failed"];

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const kind = KINDS.includes(data.kind) ? data.kind : "done";
  const title = typeof data.title === "string" && data.title.length <= 40 ? data.title : "Tallis";
  const body = typeof data.body === "string" && data.body.length <= 80 ? data.body : "Tallis has news for you";
  event.waitUntil(self.registration.showNotification(title, {
    body, tag: kind, renotify: kind === "card" || kind === "help", icon: "/assets/icon-192.png", badge: "/assets/badge-192.png", data: { kind },
  }));
});

// A tap opens the chat: an open Tallis window is focused, else a new one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) return open.focus();
    return self.clients.openWindow("/");
  })());
});
