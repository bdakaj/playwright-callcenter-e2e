import { expect, test } from "../fixtures/callcenter.fixture";

test.describe("Agent console", () => {
  test("an agent with a blocked microphone cannot go Available", async ({ signIn, caller, request }) => {
    const ana = await signIn("ana", { microphone: "blocked" });

    await ana.statusSelect.selectOption({ label: "Available" });

    await expect(ana.micError).toBeVisible();
    await expect(ana.micError).toContainText("Microphone access is blocked");
    await expect(ana.status).toHaveText("Not ready");
    await expect(ana.statusSelect).toHaveValue("not-ready");

    // The server agrees, so no call is offered to an agent who can't hear it.
    const { agents } = await (await request.get("/api/agents")).json();
    expect(agents.find((a: { id: string }) => a.id === "ana").status).toBe("not-ready");
    const call = await caller.dial();
    await call.expectStatus("queued");
  });

  test("the status can't be changed while a call is ringing or connected", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();

    await ana.expectRinging(call.from);
    await expect(ana.statusSelect).toBeDisabled();

    await ana.answer();
    await expect(ana.statusSelect).toBeDisabled();

    await ana.hangUp();
    await expect(ana.statusSelect).toBeEnabled();
  });

  test("a ringing call survives a page reload", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();
    await ana.expectRinging(call.from);

    await ana.page.reload();

    await ana.expectRinging(call.from);
    await ana.answer();
    await call.expectStatus("in-progress");
  });

  test("signing out takes the agent out of routing", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();

    await ana.signOut();

    const call = await caller.dial();
    await call.expectStatus("queued");
  });

  test("the call log is shared live between agents", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    const ben = await signIn("ben");
    await ana.goAvailable();
    const call = await caller.dial();
    await ana.expectRinging(call.from);
    await ana.answer();

    // Ben was not involved, but sees the call appear and change in his log.
    await expect(ben.logRow(call.id)).toContainText("In progress");
    await ana.hangUp();
    await expect(ben.logRow(call.id)).toContainText("Completed");
  });
});
