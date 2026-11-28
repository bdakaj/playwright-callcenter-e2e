import { expect, test } from "../fixtures/callcenter.fixture";

test.describe("Incoming call", () => {
  test("agent answers, talks with live audio, mutes and hangs up", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();

    const call = await caller.dial();

    await test.step("the call rings for the available agent", async () => {
      await ana.expectRinging(call.from);
      await expect(ana.ringCountdown).toHaveText(/^[1-4]$/);
      await call.expectStatus("ringing");
    });

    await test.step("answering connects the call and starts the timer", async () => {
      await ana.answer();
      await expect(ana.activeCaller).toHaveText(call.from);
      await expect(ana.timer).toHaveText(/^00:0[2-9]$/, { timeout: 6_000 });
      expect((await call.expectStatus("in-progress")).agentId).toBe("ana");
    });

    await test.step("the microphone sends live audio", async () => {
      await expect(ana.micIndicator).toHaveText("Microphone live");
      await expect.poll(() => ana.micLevelValue()).toBeGreaterThan(0);
    });

    await test.step("mute silences the microphone and is stored on the call", async () => {
      await ana.muteButton.click();
      await expect(ana.micIndicator).toHaveText("Muted");
      await expect(ana.muteButton).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => ana.micLevelValue()).toBe(0);
      await expect.poll(async () => (await call.record()).muted).toBe(true);
    });

    await test.step("unmute brings the audio back", async () => {
      await ana.muteButton.click();
      await expect(ana.micIndicator).toHaveText("Microphone live");
      await expect.poll(() => ana.micLevelValue()).toBeGreaterThan(0);
    });

    await test.step("hanging up completes the call and frees the agent", async () => {
      await ana.hangUp();
      await expect(ana.notice).toHaveText(`Call with ${call.from} ended: you hung up.`);
      await expect(ana.status).toHaveText("Available");
      await expect(ana.idle).toContainText("Waiting for calls");
      const done = await call.expectStatus("completed");
      expect(done.endReason).toBe("agent-hangup");
    });

    await test.step("the call log shows the completed call", async () => {
      const row = ana.logRow(call.id);
      await expect(row).toContainText(call.from);
      await expect(row).toContainText("Ana Petrova");
      await expect(row).toContainText("Completed");
      await expect(row).toContainText(/\d+ s/);
    });
  });

  test("caller hangs up during the call", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();
    await ana.expectRinging(call.from);
    await ana.answer();

    await call.hangUp();

    await expect(ana.active).toBeHidden();
    await expect(ana.notice).toHaveText(`Call with ${call.from} ended: the caller hung up.`);
    await expect(ana.status).toHaveText("Available");
    expect((await call.expectStatus("completed")).endReason).toBe("caller-hangup");
  });

  test("caller hangs up while the call is still ringing", async ({ signIn, caller }) => {
    const ana = await signIn("ana");
    await ana.goAvailable();
    const call = await caller.dial();
    await ana.expectRinging(call.from);

    await call.hangUp();

    await expect(ana.incoming).toBeHidden();
    await expect(ana.notice).toHaveText(`${call.from} hung up before you answered.`);
    await expect(ana.status).toHaveText("Available");
    await call.expectStatus("abandoned");
    await expect(ana.logRow(call.id)).toContainText("Caller hung up");
  });
});
