import { APIRequestContext, expect } from "@playwright/test";

export type CallStatus = "queued" | "ringing" | "in-progress" | "completed" | "voicemail" | "abandoned";

export interface CallRecord {
  id: string;
  from: string;
  status: CallStatus;
  agentId: string | null;
  offeredTo: string | null;
  muted: boolean;
  endReason: string | null;
}

/** The far end of a call. Tests only talk to this interface, so a real Twilio caller can replace the simulated one. */
export interface Caller {
  dial(from?: string): Promise<CallHandle>;
}

export interface CallHandle {
  readonly id: string;
  readonly from: string;
  hangUp(): Promise<void>;
  record(): Promise<CallRecord>;
  expectStatus(status: CallStatus, timeout?: number): Promise<CallRecord>;
}

let sequence = 0;
/** Fictional numbers from the 555 range, unique per call so rows are easy to find. */
export const testNumber = () => `+1555010${String(++sequence % 10_000).padStart(4, "0")}`;

/** Places calls through the app's test API (simulated telephony). */
export class SimulatedCaller implements Caller {
  constructor(private readonly request: APIRequestContext) {}

  async dial(from = testNumber()): Promise<CallHandle> {
    const res = await this.request.post("/test/calls", { data: { from } });
    expect(res.status(), await res.text()).toBe(201);
    const { call } = (await res.json()) as { call: CallRecord };
    const request = this.request;

    const record = async () => {
      const r = await request.get(`/test/calls/${call.id}`);
      expect(r.ok()).toBeTruthy();
      return ((await r.json()) as { call: CallRecord }).call;
    };

    return {
      id: call.id,
      from,
      record,
      async hangUp() {
        const r = await request.post(`/test/calls/${call.id}/hangup`);
        expect(r.ok()).toBeTruthy();
      },
      async expectStatus(status, timeout = 10_000) {
        await expect.poll(async () => (await record()).status, { timeout, message: `call ${call.id} → ${status}` }).toBe(status);
        return record();
      },
    };
  }
}
