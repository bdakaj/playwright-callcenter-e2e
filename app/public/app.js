"use strict";

const $ = (id) => document.getElementById(id);

const STATUS_LABEL = {
  offline: "Offline",
  "not-ready": "Not ready",
  available: "Available",
  ringing: "Ringing",
  "on-call": "On call",
};

const RESULT_LABEL = {
  queued: "Waiting",
  ringing: "Ringing",
  "in-progress": "In progress",
  completed: "Completed",
  voicemail: "Voicemail",
  abandoned: "Caller hung up",
};

const END_REASON = {
  "agent-hangup": "you hung up",
  "caller-hangup": "the caller hung up",
  "agent-disconnected": "you were disconnected",
};

const state = {
  agentId: sessionStorage.getItem("agentId"),
  call: null,
  events: null,
  ringTimer: 0,
  callTimer: 0,
};

const voice = new SimulatedVoice({ onLevel: (v) => ($("micLevel").value = v) });

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ---------------- sign in ---------------- */

async function showSignIn() {
  $("signIn").hidden = false;
  $("console").hidden = true;
  $("agentBar").hidden = true;
  const { agents } = await api("/api/agents");
  const list = $("agentList");
  list.innerHTML = "";
  for (const a of agents) {
    const b = document.createElement("button");
    b.className = "btn agent";
    b.setAttribute("data-testid", `sign-in-${a.id}`);
    b.textContent = a.name;
    b.addEventListener("click", () => signIn(a.id));
    list.appendChild(b);
  }
}

function signIn(id) {
  state.agentId = id;
  sessionStorage.setItem("agentId", id);
  startConsole();
}

async function signOut() {
  await api(`/api/agents/${state.agentId}/status`, { status: "offline" }).catch(() => {});
  state.events?.close();
  sessionStorage.removeItem("agentId");
  state.agentId = null;
  showSignIn();
}

/* ---------------- console ---------------- */

function startConsole() {
  $("signIn").hidden = true;
  $("console").hidden = false;
  $("agentBar").hidden = false;
  state.events?.close();
  state.events = new EventSource(`/api/agents/${state.agentId}/events`);
  state.events.onmessage = (e) => handle(JSON.parse(e.data));
  loadLog();
}

function handle(ev) {
  switch (ev.type) {
    case "snapshot":
      renderAgent(ev.agent);
      state.ringTimeoutMs = ev.ringTimeoutMs;
      if (ev.call?.status === "ringing") showIncoming(ev.call, ev.ringTimeoutMs);
      else if (ev.call?.status === "in-progress") showActive(ev.call);
      else showIdle();
      break;
    case "status":
      renderAgent(ev.agent);
      if (!state.call) showIdle();
      break;
    case "call-offered":
      showIncoming(ev.call, ev.ringTimeoutMs);
      break;
    case "call-cancelled":
      if (state.call?.id === ev.callId) {
        notice(
          ev.reason === "caller-hangup" ? `${state.call.from} hung up before you answered.`
          : ev.reason === "missed" ? `Missed call from ${state.call.from}. Your status is now Not ready.`
          : null
        );
        state.call = null;
        showIdle();
      }
      break;
    case "call-connected":
      showActive(ev.call);
      break;
    case "call-updated":
      state.call = ev.call;
      renderMute();
      break;
    case "call-ended":
      notice(`Call with ${ev.call.from} ended: ${END_REASON[ev.call.endReason] || "call ended"}.`);
      voice.stop();
      state.call = null;
      showIdle();
      break;
    case "calls-changed":
      loadLog();
      break;
  }
}

function renderAgent(agent) {
  $("agentName").textContent = agent.name;
  $("agentStatus").textContent = STATUS_LABEL[agent.status] || agent.status;
  $("agentStatus").dataset.status = agent.status;
  const select = $("statusSelect");
  select.disabled = agent.status === "ringing" || agent.status === "on-call";
  if (agent.status === "available" || agent.status === "not-ready") select.value = agent.status;
  state.status = agent.status;
}

function showIdle() {
  clearInterval(state.ringTimer);
  clearInterval(state.callTimer);
  $("incoming").hidden = true;
  $("active").hidden = true;
  $("idle").hidden = false;
  const available = state.status === "available";
  $("idleTitle").textContent = available ? "Waiting for calls" : "You're not ready";
  $("idleText").textContent = available
    ? "Incoming calls will appear here."
    : "Set your status to Available to start receiving calls.";
}

function showIncoming(call, ringTimeoutMs) {
  state.call = call;
  notice(null);
  $("idle").hidden = true;
  $("active").hidden = true;
  $("incoming").hidden = false;
  $("incomingName").textContent = call.customer?.name || "Unknown caller";
  $("incomingCaller").textContent = call.from;
  $("incomingQueue").textContent = call.queueName;
  const until = Date.now() + ringTimeoutMs;
  const tick = () => ($("ringCountdown").textContent = Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  tick();
  clearInterval(state.ringTimer);
  state.ringTimer = setInterval(tick, 250);
}

function showActive(call) {
  state.call = call;
  clearInterval(state.ringTimer);
  $("idle").hidden = true;
  $("incoming").hidden = true;
  $("active").hidden = false;
  renderCallDetails(call);
  const tick = () => {
    const s = Math.floor((Date.now() - call.answeredAt) / 1000);
    $("callTimer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  };
  tick();
  clearInterval(state.callTimer);
  state.callTimer = setInterval(tick, 250);
  renderMute();
}

const PARTICIPANT_STATUS = { connected: "Connected", muted: "Muted", "on-hold": "On hold" };
const mmss = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function renderCallDetails(call) {
  $("callQueue").textContent = call.queueName;
  $("callWait").textContent = mmss(call.answeredAt - call.createdAt);
  $("callId").textContent = call.id;
  $("activeCaller").textContent = call.from;

  const c = call.customer;
  $("customerName").textContent = c ? c.name : "Unknown caller";
  $("customerUnknown").hidden = !!c;
  const details = $("customerDetails");
  details.innerHTML = "";
  if (c) {
    for (const [label, value, id] of [
      ["Customer ID", c.id, "customer-id"],
      ["Tier", c.tier, "customer-tier"],
      ["Customer since", c.customerSince, "customer-since"],
      ["Open orders", String(c.openOrders), "customer-open-orders"],
    ]) {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      dd.setAttribute("data-testid", id);
      details.append(dt, dd);
    }
  }
  renderParticipants(call);
}

function renderParticipants(call) {
  const list = $("participants");
  list.innerHTML = "";
  for (const p of call.participants) {
    const li = document.createElement("li");
    li.setAttribute("data-testid", "participant-row");
    li.dataset.role = p.role;
    const you = p.role === "agent" && p.id === state.agentId;
    const name = document.createElement("span");
    name.className = "p-name";
    name.setAttribute("data-testid", "participant-name");
    name.textContent = you ? `${p.name} (you)` : p.name;
    const role = document.createElement("span");
    role.className = "dim";
    role.setAttribute("data-testid", "participant-role");
    role.textContent = p.role === "caller" ? `Caller · ${p.number}` : "Agent";
    const status = document.createElement("span");
    status.className = "p-status";
    status.dataset.status = p.status;
    status.setAttribute("data-testid", "participant-status");
    status.textContent = PARTICIPANT_STATUS[p.status] || p.status;
    li.append(name, role, status);
    list.appendChild(li);
  }
}

function renderMute() {
  const call = state.call;
  const muted = !!call?.muted;
  const onHold = !!call?.onHold;
  $("muteBtn").textContent = muted ? "Unmute" : "Mute";
  $("muteBtn").setAttribute("aria-pressed", String(muted));
  $("micIndicator").textContent = muted ? "Muted" : "Microphone live";
  $("holdBtn").textContent = onHold ? "Resume" : "Hold";
  $("holdBtn").setAttribute("aria-pressed", String(onHold));
  if (call?.participants) renderParticipants(call);
}

function notice(text) {
  const n = $("notice");
  n.hidden = !text;
  n.textContent = text || "";
}

/* ---------------- actions ---------------- */

$("statusSelect").addEventListener("change", async (e) => {
  const status = e.target.value;
  $("micError").hidden = true;
  if (status === "available") {
    try {
      await voice.checkMicrophone();
    } catch {
      $("micError").hidden = false;
      e.target.value = "not-ready";
      return;
    }
  }
  notice(null);
  await api(`/api/agents/${state.agentId}/status`, { status });
});

$("answerBtn").addEventListener("click", async () => {
  const call = state.call;
  try {
    await voice.start();
  } catch {
    $("micError").hidden = false;
    return;
  }
  try {
    await api(`/api/calls/${call.id}/answer`, { agent: state.agentId });
  } catch (err) {
    voice.stop();
    notice(err.message);
  }
});

$("declineBtn").addEventListener("click", () => {
  api(`/api/calls/${state.call.id}/decline`, { agent: state.agentId }).catch((err) => notice(err.message));
});

$("muteBtn").addEventListener("click", async () => {
  const muted = !state.call.muted;
  voice.setMuted(muted);
  await api(`/api/calls/${state.call.id}/mute`, { agent: state.agentId, muted });
});

$("holdBtn").addEventListener("click", async () => {
  await api(`/api/calls/${state.call.id}/hold`, { agent: state.agentId, onHold: !state.call.onHold });
});

$("hangupBtn").addEventListener("click", () => {
  api(`/api/calls/${state.call.id}/hangup`, { agent: state.agentId }).catch((err) => notice(err.message));
});

$("signOut").addEventListener("click", signOut);

/* ---------------- call log ---------------- */

async function loadLog() {
  const { calls } = await api("/api/calls");
  const { agents } = await api("/api/agents");
  const name = (id) => agents.find((a) => a.id === id)?.name || "—";
  const body = $("logBody");
  body.innerHTML = "";
  for (const c of calls.slice(0, 20)) {
    const tr = document.createElement("tr");
    tr.setAttribute("data-testid", "call-row");
    tr.dataset.callId = c.id;
    tr.dataset.status = c.status;
    const dur = c.answeredAt && c.endedAt ? Math.round((c.endedAt - c.answeredAt) / 1000) + " s" : "—";
    for (const text of [
      new Date(c.createdAt).toLocaleTimeString(),
      c.customer ? `${c.customer.name} (${c.from})` : c.from,
      c.queueName,
      name(c.agentId),
      RESULT_LABEL[c.status] || c.status,
      dur,
    ]) {
      const td = document.createElement("td");
      td.textContent = text;
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
  $("logEmpty").hidden = calls.length > 0;
}

/* ---------------- boot ---------------- */

(async () => {
  const cfg = await api("/api/config");
  $("modeBadge").hidden = false;
  $("modeBadge").textContent = cfg.mode === "simulated" ? "Simulated telephony" : "Twilio";
  if (state.agentId) startConsole();
  else showSignIn();
})();
