// Minimal service worker: makes the app installable. Network only (no caching), so an updated
// server is picked up immediately and nothing about conversations is stored on the phone.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
