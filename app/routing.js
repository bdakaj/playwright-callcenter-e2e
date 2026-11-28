"use strict";

/**
 * Call routing: agents, the inbound queue, offers, ring timeouts and voicemail.
 *
 * Rules
 *  - A call waits in a task queue and is offered only to agents in that queue,
 *    one Available agent at a time: the one who has been Available longest.
 *  - Declined → offered to the next agent. Not answered within the ring
 *    timeout → that agent is set to Not ready and the call moves on.
 *  - Voicemail when every signed-in agent of the queue has declined or missed the call, or
 *    when it has waited longer than the queue timeout.
 *  - With nobody signed in, a call waits (up to the queue timeout) for someone.
 */

const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const { QUEUES, lookup } = require("./directory");

const SETTABLE = new Set(["available", "not-ready", "offline"]);

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function createRouter({ ringTimeoutMs, queueTimeoutMs, agents: seed }) {
  const bus = new EventEmitter();
  let agents = new Map();
  let calls = new Map();
  const timers = new Map();

  function reset() {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    calls = new Map();
    agents = new Map(
      seed.map((a) => [a.id, { ...a, status: agents.get(a.id)?.online ? "not-ready" : "offline", online: !!agents.get(a.id)?.online, availableSince: null }])
    );
    for (const a of agents.values()) pushStatus(a);
    bus.emit("broadcast", { type: "calls-changed" });
  }

  const publicAgent = ({ id, name, status, queues }) => ({ id, name, status, queues });
  const queueName = (id) => QUEUES.find((q) => q.id === id)?.name || id;

  /** Who is on the call right now: the caller, and the agent once answered. */
  function participants(c) {
    if (c.status !== "in-progress") return [];
    const a = agents.get(c.agentId);
    return [
      {
        role: "caller",
        name: c.customer?.name || "Unknown caller",
        number: c.from,
        status: c.onHold ? "on-hold" : "connected",
      },
      { role: "agent", id: a.id, name: a.name, status: c.muted ? "muted" : "connected" },
    ];
  }

  const publicCall = (c) => ({
    id: c.id,
    from: c.from,
    direction: "inbound",
    queue: c.queue,
    queueName: queueName(c.queue),
    customer: c.customer,
    status: c.status,
    agentId: c.agentId,
    offeredTo: c.offeredTo,
    skipped: [...c.skipped],
    muted: c.muted,
    onHold: c.onHold,
    participants: participants(c),
    endReason: c.endReason,
    createdAt: c.createdAt,
    answeredAt: c.answeredAt,
    endedAt: c.endedAt,
  });

  function agent(id) {
    const a = agents.get(id);
    if (!a) throw fail(404, `Unknown agent ${id}`);
    return a;
  }
  function call(id) {
    const c = calls.get(id);
    if (!c) throw fail(404, `Unknown call ${id}`);
    return c;
  }

  function pushStatus(a) {
    bus.emit("agent", a.id, { type: "status", agent: publicAgent(a) });
    bus.emit("broadcast", { type: "agents-changed" });
  }
  function setAgentStatus(a, status) {
    a.status = status;
    a.availableSince = status === "available" ? Date.now() : null;
    pushStatus(a);
  }
  function callsChanged() {
    bus.emit("broadcast", { type: "calls-changed" });
  }
  function clearTimer(key) {
    clearTimeout(timers.get(key));
    timers.delete(key);
  }

  /* ---------------- offers ---------------- */

  function dispatch() {
    const queued = [...calls.values()].filter((c) => c.status === "queued").sort((a, b) => a.createdAt - b.createdAt);
    for (const c of queued) {
      const online = [...agents.values()].filter((a) => a.online && a.status !== "offline" && a.queues.includes(c.queue));
      const remaining = online.filter((a) => !c.skipped.has(a.id));
      if (online.length && !remaining.length) {
        toVoicemail(c, "no-agent-answered");
        continue;
      }
      const next = remaining
        .filter((a) => a.status === "available")
        .sort((a, b) => a.availableSince - b.availableSince)[0];
      if (next) offer(c, next);
    }
  }

  function offer(c, a) {
    c.status = "ringing";
    c.offeredTo = a.id;
    setAgentStatus(a, "ringing");
    bus.emit("agent", a.id, { type: "call-offered", call: publicCall(c), ringTimeoutMs });
    timers.set(`ring:${c.id}`, setTimeout(() => missed(c, a), ringTimeoutMs));
    callsChanged();
  }

  /** Take the offer back from the ringing agent (decline, miss, caller hangup). */
  function withdraw(c, reason) {
    const a = agents.get(c.offeredTo);
    clearTimer(`ring:${c.id}`);
    c.offeredTo = null;
    if (a) bus.emit("agent", a.id, { type: "call-cancelled", callId: c.id, reason });
    return a;
  }

  function missed(c, a) {
    if (c.status !== "ringing" || c.offeredTo !== a.id) return;
    withdraw(c, "missed");
    c.skipped.add(a.id);
    setAgentStatus(a, "not-ready");
    requeue(c);
  }

  function requeue(c) {
    c.status = "queued";
    if (Date.now() - c.createdAt >= queueTimeoutMs) return toVoicemail(c, "queue-timeout");
    callsChanged();
    dispatch();
  }

  function toVoicemail(c, reason) {
    clearTimer(`queue:${c.id}`);
    c.status = "voicemail";
    c.endReason = reason;
    c.endedAt = Date.now();
    callsChanged();
  }

  function end(c, status, reason) {
    clearTimer(`queue:${c.id}`);
    c.status = status;
    c.endReason = reason;
    c.endedAt = Date.now();
    const a = agents.get(c.agentId);
    if (a) {
      bus.emit("agent", a.id, { type: "call-ended", call: publicCall(c) });
      if (a.status === "on-call") setAgentStatus(a, a.online ? "available" : "offline");
    }
    callsChanged();
    dispatch();
  }

  /* ---------------- public API ---------------- */

  reset();

  return {
    ringTimeoutMs,
    on: (event, fn) => bus.on(event, fn),
    reset,

    agents: () => [...agents.values()].map(publicAgent),
    calls: () => [...calls.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicCall),
    call: (id) => publicCall(call(id)),

    snapshot(agentId) {
      const a = agent(agentId);
      const mine = [...calls.values()].find(
        (c) => (c.status === "ringing" && c.offeredTo === a.id) || (c.status === "in-progress" && c.agentId === a.id)
      );
      return { agent: publicAgent(a), call: mine ? publicCall(mine) : null, ringTimeoutMs };
    },

    connect(agentId) {
      const a = agent(agentId);
      a.online = true;
      if (a.status === "offline") setAgentStatus(a, "not-ready");
    },

    disconnect(agentId) {
      const a = agent(agentId);
      a.online = false;
      for (const c of calls.values()) {
        if (c.status === "ringing" && c.offeredTo === a.id) {
          withdraw(c, "agent-offline");
          c.skipped.add(a.id);
          setAgentStatus(a, "offline");
          requeue(c);
        } else if (c.status === "in-progress" && c.agentId === a.id) {
          setAgentStatus(a, "offline");
          end(c, "completed", "agent-disconnected");
        }
      }
      if (a.status !== "offline") setAgentStatus(a, "offline");
      dispatch();
    },

    setStatus(agentId, status) {
      const a = agent(agentId);
      if (!SETTABLE.has(status)) throw fail(400, `Status must be one of: ${[...SETTABLE].join(", ")}`);
      if (a.status === "ringing" || a.status === "on-call") throw fail(409, "Finish the current call first");
      setAgentStatus(a, status);
      dispatch();
      return publicAgent(a);
    },

    queues: () => QUEUES,

    /** A call arrives from the carrier (or the test API in simulated mode). */
    inbound(from, queue = "orders") {
      if (!QUEUES.some((q) => q.id === queue)) throw fail(400, `Unknown queue ${queue}`);
      const c = {
        id: randomUUID().slice(0, 8),
        from,
        queue,
        customer: lookup(from),
        onHold: false,
        status: "queued",
        agentId: null,
        offeredTo: null,
        skipped: new Set(),
        muted: false,
        endReason: null,
        createdAt: Date.now(),
        answeredAt: null,
        endedAt: null,
      };
      calls.set(c.id, c);
      timers.set(`queue:${c.id}`, setTimeout(() => c.status === "queued" && toVoicemail(c, "queue-timeout"), queueTimeoutMs));
      callsChanged();
      dispatch();
      return publicCall(c);
    },

    answer(callId, agentId) {
      const c = call(callId);
      const a = agent(agentId);
      if (c.status !== "ringing" || c.offeredTo !== a.id) throw fail(409, "This call is no longer ringing for you");
      clearTimer(`ring:${c.id}`);
      clearTimer(`queue:${c.id}`);
      c.status = "in-progress";
      c.agentId = a.id;
      c.offeredTo = null;
      c.answeredAt = Date.now();
      setAgentStatus(a, "on-call");
      bus.emit("agent", a.id, { type: "call-connected", call: publicCall(c) });
      callsChanged();
      return publicCall(c);
    },

    decline(callId, agentId) {
      const c = call(callId);
      const a = agent(agentId);
      if (c.status !== "ringing" || c.offeredTo !== a.id) throw fail(409, "This call is no longer ringing for you");
      withdraw(c, "declined");
      c.skipped.add(a.id);
      setAgentStatus(a, "available");
      requeue(c);
      return publicCall(c);
    },

    agentHangup(callId, agentId) {
      const c = call(callId);
      if (c.status !== "in-progress" || c.agentId !== agentId) throw fail(409, "You are not on this call");
      end(c, "completed", "agent-hangup");
      return publicCall(c);
    },

    callerHangup(callId) {
      const c = call(callId);
      if (c.status === "queued" || c.status === "ringing") {
        const a = c.status === "ringing" ? withdraw(c, "caller-hangup") : null;
        clearTimer(`queue:${c.id}`);
        c.status = "abandoned";
        c.endReason = "caller-hangup";
        c.endedAt = Date.now();
        if (a) setAgentStatus(a, "available");
        callsChanged();
        dispatch();
      } else if (c.status === "in-progress") {
        end(c, "completed", "caller-hangup");
      }
      return publicCall(c);
    },

    setMuted(callId, agentId, muted) {
      const c = call(callId);
      if (c.status !== "in-progress" || c.agentId !== agentId) throw fail(409, "You are not on this call");
      c.muted = muted;
      bus.emit("agent", agentId, { type: "call-updated", call: publicCall(c) });
      return publicCall(c);
    },

    setHold(callId, agentId, onHold) {
      const c = call(callId);
      if (c.status !== "in-progress" || c.agentId !== agentId) throw fail(409, "You are not on this call");
      c.onHold = onHold;
      bus.emit("agent", agentId, { type: "call-updated", call: publicCall(c) });
      callsChanged();
      return publicCall(c);
    },
  };
}

module.exports = { createRouter };
