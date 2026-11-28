import { expect, type Locator, type Page } from "@playwright/test";

export type AgentId = "ana" | "ben" | "cleo";
export type SettableStatus = "Available" | "Not ready";

/** One agent's console, in its own browser context. */
export class AgentPage {
  readonly status: Locator;
  readonly statusSelect: Locator;
  readonly idle: Locator;
  readonly incoming: Locator;
  readonly incomingCaller: Locator;
  readonly ringCountdown: Locator;
  readonly active: Locator;
  readonly activeCaller: Locator;
  readonly timer: Locator;
  readonly micIndicator: Locator;
  readonly micLevel: Locator;
  readonly micError: Locator;
  readonly notice: Locator;
  readonly muteButton: Locator;
  readonly holdButton: Locator;
  readonly incomingName: Locator;
  readonly incomingQueue: Locator;
  readonly callQueue: Locator;
  readonly callDirection: Locator;
  readonly callWaitTime: Locator;
  readonly callId: Locator;
  readonly customer: Locator;
  readonly customerName: Locator;
  readonly participants: Locator;

  constructor(readonly page: Page, readonly id: AgentId) {
    this.status = page.getByTestId("agent-status");
    this.statusSelect = page.getByTestId("status-select");
    this.idle = page.getByTestId("idle-panel");
    this.incoming = page.getByTestId("incoming-call");
    this.incomingCaller = page.getByTestId("incoming-caller");
    this.ringCountdown = page.getByTestId("ring-countdown");
    this.active = page.getByTestId("active-call");
    this.activeCaller = page.getByTestId("active-caller");
    this.timer = page.getByTestId("call-timer");
    this.micIndicator = page.getByTestId("mic-indicator");
    this.micLevel = page.getByTestId("mic-level");
    this.micError = page.getByTestId("mic-error");
    this.notice = page.getByTestId("call-notice");
    this.muteButton = page.getByTestId("mute-toggle");
    this.holdButton = page.getByTestId("hold-toggle");
    this.incomingName = page.getByTestId("incoming-name");
    this.incomingQueue = page.getByTestId("incoming-queue");
    this.callQueue = page.getByTestId("call-queue");
    this.callDirection = page.getByTestId("call-direction");
    this.callWaitTime = page.getByTestId("call-wait-time");
    this.callId = page.getByTestId("call-id");
    this.customer = page.getByTestId("call-customer");
    this.customerName = page.getByTestId("customer-name");
    this.participants = page.getByTestId("participant-row");
  }

  async signIn() {
    await this.page.goto("/");
    await this.page.getByTestId(`sign-in-${this.id}`).click();
    await expect(this.status).toHaveText("Not ready");
  }

  async setStatus(status: SettableStatus) {
    await this.statusSelect.selectOption({ label: status });
    await expect(this.status).toHaveText(status);
  }

  async goAvailable() {
    await this.setStatus("Available");
    await expect(this.idle).toContainText("Waiting for calls");
  }

  async expectRinging(from: string) {
    await expect(this.incoming).toBeVisible();
    await expect(this.incomingCaller).toHaveText(from);
    await expect(this.status).toHaveText("Ringing");
  }

  async answer() {
    await this.page.getByTestId("answer-call").click();
    await expect(this.active).toBeVisible();
    await expect(this.status).toHaveText("On call");
  }

  async decline() {
    await this.page.getByTestId("decline-call").click();
    await expect(this.incoming).toBeHidden();
  }

  async hangUp() {
    await this.page.getByTestId("hangup-call").click();
    await expect(this.active).toBeHidden();
  }

  /** The fake microphone plays a tone, so live audio shows up as a level above zero. */
  micLevelValue() {
    return this.micLevel.evaluate((m: HTMLMeterElement) => m.value);
  }

  /** A row in the active call's participant list. */
  participant(role: "caller" | "agent") {
    const row = this.page.locator(`[data-testid="participant-row"][data-role="${role}"]`);
    return {
      row,
      name: row.getByTestId("participant-name"),
      role: row.getByTestId("participant-role"),
      status: row.getByTestId("participant-status"),
    };
  }

  logRow(callId: string) {
    return this.page.locator(`[data-testid="call-row"][data-call-id="${callId}"]`);
  }

  async signOut() {
    await this.page.getByTestId("sign-out").click();
    await expect(this.page.getByTestId("sign-in")).toBeVisible();
  }
}
