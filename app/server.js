#!/usr/bin/env node
"use strict";

/**
 * Acme Call Center — a small inbound call center for E2E testing practice.
 *
 * Agents sign in, go Available, and get offered inbound calls in the browser.
 * Routing (queue, ring timeout, decline → next agent, voicemail) lives here.
 *
 * Telephony modes:
 *   simulated (default) — calls are created through the /test API; the browser
 *                         uses the microphone but no carrier is involved.
 *   twilio              — planned: Twilio webhooks create calls, the browser
 *                         uses the Twilio Voice SDK.
 *
 * Zero dependencies: node built-ins only.
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createRouter } = require("./routing");

const PORT = Number(process.env.PORT || 4500);
const HOST = process.env.HOST || "127.0.0.1";
const MODE = process.env.TELEPHONY || "simulated";
const PUBLIC_DIR = path.join(__dirname, "public");

const router = createRouter({
  ringTimeoutMs: Number(process.env.RING_TIMEOUT_MS || 15_000),
  queueTimeoutMs: Number(process.env.QUEUE_TIMEOUT_MS || 30_000),
  agents: [
    { id: "ana", name: "Ana Petrova", queues: ["orders", "billing"] },
    { id: "ben", name: "Ben Okafor", queues: ["orders"] },
    { id: "cleo", name: "Cleo Martin", queues: ["billing"] },
  ],
});

/* ------------------------------------------------------------------ *
 * Server-Sent Events: one stream per open agent page
 * ------------------------------------------------------------------ */

/** agentId → Set of open responses */
const streams = new Map();

router.on("agent", (agentId, event) => {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of streams.get(agentId) || []) res.write(payload);
});

router.on("broadcast", (event) => {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const set of streams.values()) for (const res of set) res.write(payload);
});

function openStream(req, res, agentId) {
  // Sign the agent in before the stream exists: an unknown agent is still a plain
  // 404, and the sign-in's own status event can't arrive ahead of the snapshot.
  router.connect(agentId);
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write("retry: 1000\n\n");
  res.write(`data: ${JSON.stringify({ type: "snapshot", ...router.snapshot(agentId) })}\n\n`);
  if (!streams.has(agentId)) streams.set(agentId, new Set());
  streams.get(agentId).add(res);

  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(ping);
    const set = streams.get(agentId);
    set.delete(res);
    // A reload closes and reopens the stream; only sign out if no page comes back.
    if (!set.size) setTimeout(() => !set.size && router.disconnect(agentId), 1500);
  });
}

/* ------------------------------------------------------------------ *
 * HTTP helpers
 * ------------------------------------------------------------------ */

function send(res, code, body) {
  const json = JSON.stringify(body);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(json);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1e5) reject(Object.assign(new Error("Body too large"), { status: 413 }));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
  });
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const full = path.join(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: "Forbidden" });
  fs.readFile(full, (err, buf) => {
    if (err) return send(res, 404, { error: "Not found" });
    res.writeHead(200, { "Content-Type": `${MIME[path.extname(full)] || "application/octet-stream"}; charset=utf-8` });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------ *
 * Routes
 * ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const route = (method, re) => req.method === method && p.match(re);
  let m;

  try {
    if (req.method === "GET" && p === "/api/openapi.yaml") {
      res.writeHead(200, { "Content-Type": "application/yaml; charset=utf-8" });
      return fs.createReadStream(path.join(__dirname, "..", "openapi.yaml")).pipe(res);
    }
    if (req.method === "GET" && p === "/api/config") {
      return send(res, 200, { mode: MODE, ringTimeoutMs: router.ringTimeoutMs });
    }
    if (req.method === "GET" && p === "/api/agents") return send(res, 200, { agents: router.agents() });
    if (req.method === "GET" && p === "/api/calls") return send(res, 200, { calls: router.calls() });
    if (req.method === "GET" && p === "/api/queues") return send(res, 200, { queues: router.queues() });

    if ((m = route("GET", /^\/api\/agents\/([\w-]+)\/events$/))) return openStream(req, res, m[1]);

    if ((m = route("POST", /^\/api\/agents\/([\w-]+)\/status$/))) {
      const { status } = await readJson(req);
      return send(res, 200, { agent: router.setStatus(m[1], status) });
    }

    if ((m = route("POST", /^\/api\/calls\/([\w-]+)\/(answer|decline|hangup|mute|hold)$/))) {
      const body = await readJson(req);
      const [, callId, action] = m;
      const call =
        action === "answer" ? router.answer(callId, body.agent)
        : action === "decline" ? router.decline(callId, body.agent)
        : action === "hangup" ? router.agentHangup(callId, body.agent)
        : action === "hold" ? router.setHold(callId, body.agent, !!body.onHold)
        : router.setMuted(callId, body.agent, !!body.muted);
      return send(res, 200, { call });
    }

    /* Test API: stands in for the carrier in simulated mode only. */
    if (MODE === "simulated" && p.startsWith("/test/")) {
      if (req.method === "POST" && p === "/test/reset") {
        router.reset();
        return send(res, 200, { ok: true });
      }
      if (req.method === "POST" && p === "/test/calls") {
        const { from, queue } = await readJson(req);
        return send(res, 201, { call: router.inbound(String(from || "+15550000000"), queue || undefined) });
      }
      if ((m = route("GET", /^\/test\/calls\/([\w-]+)$/))) return send(res, 200, { call: router.call(m[1]) });
      if ((m = route("POST", /^\/test\/calls\/([\w-]+)\/hangup$/))) {
        return send(res, 200, { call: router.callerHangup(m[1]) });
      }
    }

    if (p.startsWith("/api/") || p.startsWith("/test/")) return send(res, 404, { error: "Unknown endpoint" });
    return serveStatic(res, p);
  } catch (err) {
    return send(res, err.status || 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Acme Call Center (${MODE} telephony) → http://localhost:${PORT}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
