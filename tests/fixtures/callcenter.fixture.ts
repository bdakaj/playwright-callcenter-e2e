import { test as base, expect, type BrowserContext } from "@playwright/test";
import { AgentPage, type AgentId } from "../pages/agent.page";
import { SimulatedCaller, type Caller } from "../support/caller";

type Fixtures = {
  /** Resets calls and agents before every test (auto). */
  resetApp: void;
  /** The far end of the call. */
  caller: Caller;
  /** Signs an agent in, in a fresh browser context, so several agents can share one test. */
  signIn: (id: AgentId, options?: { microphone?: "allowed" | "blocked" }) => Promise<AgentPage>;
};

export const test = base.extend<Fixtures>({
  resetApp: [
    async ({ request }, use) => {
      const res = await request.post("/test/reset");
      expect(res.ok(), "the app must run with simulated telephony").toBeTruthy();
      await use();
    },
    { auto: true },
  ],

  caller: async ({ request }, use) => {
    await use(new SimulatedCaller(request));
  },

  signIn: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (id, { microphone = "allowed" } = {}) => {
      const context = await browser.newContext({ baseURL, permissions: microphone === "allowed" ? ["microphone"] : [] });
      contexts.push(context);
      const page = await context.newPage();
      if (microphone === "blocked") {
        // What a browser does when the user has blocked the microphone for the site.
        await page.addInitScript(() => {
          navigator.mediaDevices.getUserMedia = () =>
            Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
        });
      }
      const agent = new AgentPage(page, id);
      await agent.signIn();
      return agent;
    });
    for (const c of contexts) await c.close();
  },
});

export { expect };
