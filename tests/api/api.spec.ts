import { expect, test } from "../fixtures/callcenter.fixture";
import { covered, documentedResponses, expectMatchesSpec, markCovered } from "../support/openapi";
import type { CallRecord } from "../support/caller";

/**
 * API tests: every operation in openapi.yaml, its success and error responses,
 * each body validated against the spec. The last test fails if any documented
 * response was never exercised.
 */

type CallBody = { call: CallRecord };

/** Opens an agent's event stream (that's how an agent signs in) and returns the first event. */
async function openStream(baseURL: string, agentId: string) {
  const controller = new AbortController();
  const res = await fetch(`${baseURL}/api/agents/${agentId}/events`, { signal: controller.signal });
  const reader = res.body!.getReader();
  let text = "";
  while (!text.includes("data: ")) text += new TextDecoder().decode((await reader.read()).value);
  const line = text.split("\n").find((l) => l.startsWith("data: "))!;
  return {
    status: res.status,
    contentType: res.headers.get("content-type") || "",
    first: JSON.parse(line.slice(6)),
    /** Closes the stream and waits out the app's 1.5 s reload grace until the agent is offline. */
    async close() {
      controller.abort();
      await expect
        .poll(async () => {
          const { agents } = await (await fetch(`${baseURL}/api/agents`)).json();
          return agents.find((a: { id: string }) => a.id === agentId).status;
        }, { timeout: 5_000 })
        .toBe("offline");
    },
  };
}

test.describe.configure({ mode: "serial" });

test.describe("Console data", () => {
  test("GET /api/config", async ({ request }) => {
    const body = await expectMatchesSpec<{ mode: string }>(await request.get("/api/config"), "get", "/api/config", 200);
    expect(body.mode).toBe("simulated");
  });

  test("GET /api/agents lists the three agents with their queues", async ({ request }) => {
    const { agents } = await expectMatchesSpec<{ agents: { id: string; queues: string[] }[] }>(
      await request.get("/api/agents"), "get", "/api/agents", 200
    );
    expect(agents.map((a) => [a.id, a.queues])).toEqual([
      ["ana", ["orders", "billing"]],
      ["ben", ["orders"]],
      ["cleo", ["billing"]],
    ]);
  });

  test("GET /api/queues", async ({ request }) => {
    const { queues } = await expectMatchesSpec<{ queues: { id: string }[] }>(await request.get("/api/queues"), "get", "/api/queues", 200);
    expect(queues.map((q) => q.id)).toEqual(["orders", "billing"]);
  });

  test("GET /api/calls is empty after a reset and newest-first after calls", async ({ request, caller }) => {
    let { calls } = await expectMatchesSpec<{ calls: CallRecord[] }>(await request.get("/api/calls"), "get", "/api/calls", 200);
    expect(calls).toEqual([]);
    const first = await caller.dial();
    const second = await caller.dial();
    ({ calls } = await expectMatchesSpec<{ calls: CallRecord[] }>(await request.get("/api/calls"), "get", "/api/calls", 200));
    expect(calls.map((c) => c.id)).toEqual([second.id, first.id]);
  });
});

test.describe("Agents", () => {
  test("the event stream signs the agent in and starts with a snapshot", async ({ baseURL }) => {
    const stream = await openStream(baseURL!, "ana");
    try {
      expect(stream.status).toBe(200);
      expect(stream.contentType).toContain("text/event-stream");
      expect(stream.first).toMatchObject({ type: "snapshot", agent: { id: "ana", status: "not-ready" }, call: null });
      markCovered("get", "/api/agents/{agentId}/events", 200);
    } finally {
      await stream.close();
    }
  });

  test("the event stream of an unknown agent is a 404", async ({ request }) => {
    const body = await expectMatchesSpec<{ error: string }>(
      await request.get("/api/agents/nobody/events"), "get", "/api/agents/{agentId}/events", 404
    );
    expect(body.error).toContain("nobody");
  });

  test("POST status: 200, then 400 for an unknown status and 404 for an unknown agent", async ({ request }) => {
    const ok = await expectMatchesSpec<{ agent: { status: string } }>(
      await request.post("/api/agents/ana/status", { data: { status: "available" } }), "post", "/api/agents/{agentId}/status", 200
    );
    expect(ok.agent.status).toBe("available");

    await expectMatchesSpec(await request.post("/api/agents/ana/status", { data: { status: "on-break" } }), "post", "/api/agents/{agentId}/status", 400);
    await expectMatchesSpec(await request.post("/api/agents/nobody/status", { data: { status: "available" } }), "post", "/api/agents/{agentId}/status", 404);
  });

  test("POST status is a 409 while a call is ringing for the agent", async ({ request, caller, baseURL }) => {
    const stream = await openStream(baseURL!, "ana");
    try {
      await request.post("/api/agents/ana/status", { data: { status: "available" } });
      await (await caller.dial()).expectStatus("ringing");
      const body = await expectMatchesSpec<{ error: string }>(
        await request.post("/api/agents/ana/status", { data: { status: "not-ready" } }), "post", "/api/agents/{agentId}/status", 409
      );
      expect(body.error).toBe("Finish the current call first");
    } finally {
      await stream.close();
    }
  });
});

test.describe("Calls: the full lifecycle", () => {
  test("ring → answer → mute → hold → hang up, every response matches the spec", async ({ request, baseURL }) => {
    const stream = await openStream(baseURL!, "ana");
    try {
      await request.post("/api/agents/ana/status", { data: { status: "available" } });

      const { call } = await expectMatchesSpec<CallBody>(
        await request.post("/test/calls", { data: { from: "+15550104412", queue: "orders" } }), "post", "/test/calls", 201
      );
      expect(call).toMatchObject({ status: "ringing", offeredTo: "ana", customer: { name: "Maya Chen" }, participants: [] });

      const read = await expectMatchesSpec<CallBody>(await request.get(`/test/calls/${call.id}`), "get", "/test/calls/{callId}", 200);
      expect(read.call.id).toBe(call.id);

      const answered = await expectMatchesSpec<CallBody>(
        await request.post(`/api/calls/${call.id}/answer`, { data: { agent: "ana" } }), "post", "/api/calls/{callId}/answer", 200
      );
      expect(answered.call).toMatchObject({ status: "in-progress", agentId: "ana", offeredTo: null });
      expect(answered.call.participants.map((p) => p.role)).toEqual(["caller", "agent"]);

      const muted = await expectMatchesSpec<CallBody>(
        await request.post(`/api/calls/${call.id}/mute`, { data: { agent: "ana", muted: true } }), "post", "/api/calls/{callId}/mute", 200
      );
      expect(muted.call.participants.find((p) => p.role === "agent")!.status).toBe("muted");

      const held = await expectMatchesSpec<CallBody>(
        await request.post(`/api/calls/${call.id}/hold`, { data: { agent: "ana", onHold: true } }), "post", "/api/calls/{callId}/hold", 200
      );
      expect(held.call.participants.find((p) => p.role === "caller")!.status).toBe("on-hold");

      const ended = await expectMatchesSpec<CallBody>(
        await request.post(`/api/calls/${call.id}/hangup`, { data: { agent: "ana" } }), "post", "/api/calls/{callId}/hangup", 200
      );
      expect(ended.call).toMatchObject({ status: "completed", endReason: "agent-hangup", participants: [] });
      expect(ended.call.endedAt).toBeGreaterThanOrEqual(ended.call.answeredAt!);
    } finally {
      await stream.close();
    }
  });

  test("decline sends the call to voicemail when nobody else is in the queue", async ({ request, baseURL }) => {
    const stream = await openStream(baseURL!, "cleo");
    try {
      await request.post("/api/agents/cleo/status", { data: { status: "available" } });
      const { call } = await expectMatchesSpec<CallBody>(await request.post("/test/calls", { data: { queue: "billing" } }), "post", "/test/calls", 201);
      const declined = await expectMatchesSpec<CallBody>(
        await request.post(`/api/calls/${call.id}/decline`, { data: { agent: "cleo" } }), "post", "/api/calls/{callId}/decline", 200
      );
      expect(declined.call).toMatchObject({ status: "voicemail", endReason: "no-agent-answered", skipped: ["cleo"] });
    } finally {
      await stream.close();
    }
  });

  test("the caller hangs up while queued: the call is abandoned", async ({ request }) => {
    const { call } = await expectMatchesSpec<CallBody>(await request.post("/test/calls", { data: {} }), "post", "/test/calls", 201);
    expect(call.status).toBe("queued");
    const hung = await expectMatchesSpec<CallBody>(await request.post(`/test/calls/${call.id}/hangup`), "post", "/test/calls/{callId}/hangup", 200);
    expect(hung.call).toMatchObject({ status: "abandoned", endReason: "caller-hangup" });
  });
});

test.describe("Calls: errors", () => {
  test("every call action on an unknown call is a 404", async ({ request }) => {
    for (const action of ["answer", "decline", "hangup", "mute", "hold"] as const) {
      const body = await expectMatchesSpec<{ error: string }>(
        await request.post(`/api/calls/nope/${action}`, { data: { agent: "ana", muted: true, onHold: true } }),
        "post", `/api/calls/{callId}/${action}`, 404
      );
      expect(body.error).toBe("Unknown call nope");
    }
    await expectMatchesSpec(await request.get("/test/calls/nope"), "get", "/test/calls/{callId}", 404);
    await expectMatchesSpec(await request.post("/test/calls/nope/hangup"), "post", "/test/calls/{callId}/hangup", 404);
  });

  test("call actions that don't fit the call's state are a 409", async ({ request, caller }) => {
    const call = await caller.dial(); // queued: nobody is signed in
    for (const action of ["answer", "decline", "hangup", "mute", "hold"] as const) {
      await expectMatchesSpec(
        await request.post(`/api/calls/${call.id}/${action}`, { data: { agent: "ana", muted: true, onHold: true } }),
        "post", `/api/calls/{callId}/${action}`, 409
      );
    }
  });

  test("another agent can't answer a call that is ringing for someone else", async ({ request, caller, baseURL }) => {
    const stream = await openStream(baseURL!, "ana");
    try {
      await request.post("/api/agents/ana/status", { data: { status: "available" } });
      const call = await caller.dial();
      await call.expectStatus("ringing");
      const body = await expectMatchesSpec<{ error: string }>(
        await request.post(`/api/calls/${call.id}/answer`, { data: { agent: "ben" } }), "post", "/api/calls/{callId}/answer", 409
      );
      expect(body.error).toBe("This call is no longer ringing for you");
      expect((await call.record()).status).toBe("ringing");
    } finally {
      await stream.close();
    }
  });

  test("an unknown queue is a 400", async ({ request }) => {
    const body = await expectMatchesSpec<{ error: string }>(await request.post("/test/calls", { data: { queue: "sales" } }), "post", "/test/calls", 400);
    expect(body.error).toBe("Unknown queue sales");
  });

  test("a malformed JSON body is a 400 on every endpoint that reads one", async ({ request }) => {
    const endpoints = [
      ["/api/agents/ana/status", "/api/agents/{agentId}/status"],
      ...(["answer", "decline", "hangup", "mute", "hold"] as const).map((a) => [`/api/calls/any/${a}`, `/api/calls/{callId}/${a}`]),
      ["/test/calls", "/test/calls"],
    ] as const;
    for (const [url, template] of endpoints) {
      // Raw bytes: a string would be JSON-encoded by Playwright and arrive as valid JSON.
      const res = await request.post(url, { headers: { "Content-Type": "application/json" }, data: Buffer.from("{not json") });
      const body = await expectMatchesSpec<{ error: string }>(res, "post", template, 400);
      expect(body.error, url).toBe("Invalid JSON");
    }
  });
});

test.describe("Test API", () => {
  test("POST /test/reset", async ({ request }) => {
    await expectMatchesSpec(await request.post("/test/reset"), "post", "/test/reset", 200);
  });
});

test("every documented response is covered by a test", () => {
  const missing = documentedResponses().filter((r) => !covered.has(r));
  expect(missing, "responses in openapi.yaml that no test exercised").toEqual([]);
});
