import { expect, test } from "../fixtures/callcenter.fixture";
import { CUSTOMERS } from "../support/directory";

test.describe("Active call panel", () => {
  test("an answered call shows the customer, both participants and the call context", async ({ signIn, caller }) => {
    const maya = CUSTOMERS.mayaChen;
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial({ from: maya.number, queue: "orders" });

    await test.step("the incoming call already says who is calling and from which queue", async () => {
      await ana.expectRinging(maya.number);
      await expect(ana.incomingName).toHaveText(maya.name);
      await expect(ana.incomingQueue).toHaveText("Orders & Returns");
    });

    await test.step("after answering: direction, queue and timer", async () => {
      await ana.answer();
      await expect(ana.callDirection).toHaveText("Inbound");
      await expect(ana.callQueue).toHaveText("Orders & Returns");
      await expect(ana.timer).toHaveText(/^00:0[1-9]$/, { timeout: 5_000 });
    });

    await test.step("the customer card is filled from the directory", async () => {
      await expect(ana.customerName).toHaveText(maya.name);
      await expect(ana.activeCaller).toHaveText(maya.number);
      await expect(ana.customer.getByTestId("customer-id")).toHaveText(maya.id);
      await expect(ana.customer.getByTestId("customer-tier")).toHaveText(maya.tier);
      await expect(ana.customer.getByTestId("customer-since")).toHaveText(maya.customerSince);
      await expect(ana.customer.getByTestId("customer-open-orders")).toHaveText(maya.openOrders);
      await expect(ana.page.getByTestId("customer-unknown")).toBeHidden();
    });

    await test.step("two participants: the caller and the agent, both connected", async () => {
      await expect(ana.participants).toHaveCount(2);
      const callerRow = ana.participant("caller");
      await expect(callerRow.name).toHaveText(maya.name);
      await expect(callerRow.role).toHaveText(`Caller · ${maya.number}`);
      await expect(callerRow.status).toHaveText("Connected");
      const agentRow = ana.participant("agent");
      await expect(agentRow.name).toHaveText("Ana Petrova (you)");
      await expect(agentRow.role).toHaveText("Agent");
      await expect(agentRow.status).toHaveText("Connected");
    });

    await test.step("call ID and queue wait time match the call record", async () => {
      const record = await call.expectStatus("in-progress");
      await expect(ana.callId).toHaveText(record.id);
      const waited = Math.round(((record.answeredAt ?? 0) - record.createdAt) / 1000);
      await expect(ana.callWaitTime).toHaveText(`0:${String(waited).padStart(2, "0")}`);
      expect(record.participants.map((p) => [p.role, p.name, p.status])).toEqual([
        ["caller", maya.name, "connected"],
        ["agent", "Ana Petrova", "connected"],
      ]);
    });

    await test.step("the call log names the customer and the queue", async () => {
      const row = ana.logRow(call.id);
      await expect(row).toContainText(`${maya.name} (${maya.number})`);
      await expect(row).toContainText("Orders & Returns");
      await expect(row).toContainText("In progress");
    });
  });

  test("hold and mute show on the right participant", async ({ signIn, caller }) => {
    const sofia = CUSTOMERS.sofiaMarin;
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial({ from: sofia.number });
    await ana.expectRinging(sofia.number);
    await ana.answer();

    await test.step("hold puts the caller on hold, not the agent", async () => {
      await ana.holdButton.click();
      await expect(ana.holdButton).toHaveText("Resume");
      await expect(ana.holdButton).toHaveAttribute("aria-pressed", "true");
      await expect(ana.participant("caller").status).toHaveText("On hold");
      await expect(ana.participant("agent").status).toHaveText("Connected");
      expect((await call.record()).onHold).toBe(true);
    });

    await test.step("resume reconnects the caller", async () => {
      await ana.holdButton.click();
      await expect(ana.holdButton).toHaveText("Hold");
      await expect(ana.participant("caller").status).toHaveText("Connected");
      expect((await call.record()).onHold).toBe(false);
    });

    await test.step("mute marks the agent as muted, not the caller", async () => {
      await ana.muteButton.click();
      await expect(ana.participant("agent").status).toHaveText("Muted");
      await expect(ana.participant("caller").status).toHaveText("Connected");
    });

    await test.step("hold and mute together", async () => {
      await ana.holdButton.click();
      await expect(ana.participant("caller").status).toHaveText("On hold");
      await expect(ana.participant("agent").status).toHaveText("Muted");
      const record = await call.record();
      expect([record.onHold, record.muted]).toEqual([true, true]);
    });
  });

  test("a caller who isn't in the directory is shown as an unknown caller", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();

    await ana.expectRinging(call.from);
    await expect(ana.incomingName).toHaveText("Unknown caller");
    await ana.answer();

    await expect(ana.customerName).toHaveText("Unknown caller");
    await expect(ana.activeCaller).toHaveText(call.from);
    await expect(ana.page.getByTestId("customer-unknown")).toHaveText("No customer record for this number.");
    await expect(ana.customer.getByTestId("customer-tier")).toHaveCount(0);
    await expect(ana.participant("caller").name).toHaveText("Unknown caller");
  });
});
