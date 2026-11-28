import { expect, test } from "../fixtures/callcenter.fixture";
import { TEST_TIMINGS } from "../support/timings";

test.describe("Call routing", () => {
  test("the agent who has been available longest gets the call", async ({ signIn, caller }) => {
    const ben = await signIn("ben");
    const ana = await signIn("ana");
    await ben.goAvailable();
    await ana.goAvailable();

    const call = await caller.dial();

    await ben.expectRinging(call.from);
    await expect(ana.incoming).toBeHidden();
    expect((await call.record()).offeredTo).toBe("ben");
  });

  test("a call is offered only to agents in its task queue", async ({ signIn, caller }) => {
    // Ben handles Orders & Returns only; Cleo handles Billing only.
    const ben = await signIn("ben");
    const cleo = await signIn("cleo");
    await ben.goAvailable();
    await cleo.goAvailable();

    const billing = await caller.dial({ queue: "billing" });
    await cleo.expectRinging(billing.from);
    await expect(cleo.incomingQueue).toHaveText("Billing");
    await expect(ben.incoming).toBeHidden();
    expect((await billing.record()).offeredTo).toBe("cleo");

    const orders = await caller.dial({ queue: "orders" });
    await ben.expectRinging(orders.from);
    await expect(ben.incomingQueue).toHaveText("Orders & Returns");
  });

  test("a declined call goes to the next available agent", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    const ben = await signIn("ben");
    await ana.goAvailable();
    await ben.goAvailable();
    const call = await caller.dial();

    await test.step("Ana declines", async () => {
      await ana.expectRinging(call.from);
      await ana.decline();
      await expect(ana.status).toHaveText("Available");
    });

    await test.step("Ben is offered the call and answers", async () => {
      await ben.expectRinging(call.from);
      await ben.answer();
      const record = await call.expectStatus("in-progress");
      expect(record.agentId).toBe("ben");
    });

    await test.step("Ana is not offered the same call again", async () => {
      await expect(ana.idle).toContainText("Waiting for calls");
      await expect(ana.logRow(call.id)).toContainText("Ben Okafor");
    });
  });

  test("an unanswered call moves on and the agent is set to Not ready", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    const ben = await signIn("ben");
    await ana.goAvailable();
    await ben.goAvailable();
    const call = await caller.dial();

    await ana.expectRinging(call.from);
    // Nobody touches Ana's console: the ring timeout expires.
    await expect(ana.incoming).toBeHidden({ timeout: TEST_TIMINGS.ringTimeoutMs + 3_000 });
    await expect(ana.notice).toHaveText(`Missed call from ${call.from}. Your status is now Not ready.`);
    await expect(ana.status).toHaveText("Not ready");

    await ben.expectRinging(call.from);
  });

  test("a Not ready agent is never offered calls; the call waits until someone is available", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    const call = await caller.dial();

    await expect(ana.status).toHaveText("Not ready");
    await call.expectStatus("queued");
    await expect(ana.incoming).toBeHidden();

    // The waiting call is offered the moment Ana becomes available, so her status goes straight to Ringing.
    await ana.statusSelect.selectOption({ label: "Available" });
    await ana.expectRinging(call.from);
  });

  test("the call goes to voicemail when every signed-in agent declines", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();

    await ana.expectRinging(call.from);
    await ana.decline();

    expect((await call.expectStatus("voicemail")).endReason).toBe("no-agent-answered");
    await expect(ana.logRow(call.id)).toContainText("Voicemail");
  });

  test("the call goes to voicemail when nobody picks it up within the queue timeout", async ({ caller }) => {
    const call = await caller.dial();

    await call.expectStatus("queued");
    const record = await call.expectStatus("voicemail", TEST_TIMINGS.queueTimeoutMs + 3_000);
    expect(record.endReason).toBe("queue-timeout");
  });
});
