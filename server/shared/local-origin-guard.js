import { PORT } from "./environment.js";

// ─── Local-origin guard ───────────────────────────────────────────────────────
// This server binds to loopback, but any browser tab on the machine can still
// reach it. Without a check, a random web page could issue cross-origin requests
// that drive privileged actions (change DNS, disable the firewall, overwrite
// clamd.conf, install cron jobs). In the packaged app the webview never talks to
// this port directly — the axum proxy relays its requests (forwarding the real
// browser Origin / Sec-Fetch-Site) — so we reject anything that is not
// same-origin with the app.
//
// Allowed origins: this server's own PORT (dev: `node index.js` + browser), plus
// the public axum port passed as CLAMAV_PUBLIC_PORT (packaged app).
const ALLOWED_ORIGINS = (() => {
  const ports = new Set([PORT]);
  const pub = Number(process.env.CLAMAV_PUBLIC_PORT);
  if (Number.isInteger(pub) && pub > 0) ports.add(pub);
  const hosts = ["127.0.0.1", "localhost", "[::1]"];
  const set = new Set();
  for (const p of ports) for (const h of hosts) set.add(`http://${h}:${p}`);
  return set;
})();

function hostIsLoopback(hostHeader) {
  if (!hostHeader) return true; // non-browser client (health probe, curl, tests)
  const h = String(hostHeader).trim();
  // Bracketed IPv6: `[::1]` or `[::1]:port`.
  if (h.startsWith("[")) {
    return h.slice(1).split("]")[0] === "::1";
  }
  // Otherwise strip a trailing `:port`, but not when the remainder is itself a
  // bare IPv6 literal (still contains a colon, e.g. `::1`).
  let host = h;
  const lastColon = h.lastIndexOf(":");
  if (lastColon !== -1) {
    const portPart = h.slice(lastColon + 1);
    const leftPart = h.slice(0, lastColon);
    if (/^\d+$/.test(portPart) && !leftPart.includes(":")) host = leftPart;
  }
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/** Express middleware: reject anything that is not same-origin with the app. */
export function requireLocalOrigin(req, res, next) {
  if (!hostIsLoopback(req.headers["host"])) {
    return res.status(403).json({ error: "Forbidden: request Host is not a loopback address" });
  }
  const site = req.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") {
    return res.status(403).json({ error: "Forbidden: cross-origin request blocked" });
  }
  const origin = req.headers["origin"];
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({ error: "Forbidden: origin not allowed" });
  }
  next();
}
