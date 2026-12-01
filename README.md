# Acme Call Center — Playwright E2E for real-time voice

A small inbound call center (agents, a call queue, ring timeouts, voicemail) and a **Playwright + TypeScript** suite that tests it the way a QA engineer tests a production softphone: several agents in one test, real browser microphone access, live updates, and the edge cases routing tends to get wrong.

> **Portfolio project.** In my day job I test a browser-based call-center console for a client, including real inbound calls placed through Twilio and answered in the browser. That code is private, so I built this app to show the same testing approach in the open. Everything here is fictional.

![Active call panel: customer, participants, queue and controls](docs/active-call-panel.png)

## Run it

Requires Node 20+.

```bash
npm install
npx playwright install chromium
npm test                 # starts the app and runs UI + API tests (about 45 s)
npm run test:api         # API tests only, no browser (about 12 s)
npm run test:headed      # watch the agents take calls
SLOWMO=500 npm run test:headed   # the same, slowed down to follow each step
npm start                # just the app → http://localhost:4500
```

Open the app in two browser windows to be two agents, and place calls with `curl -X POST localhost:4500/test/calls -H 'Content-Type: application/json' -d '{"from":"+15550100001"}'`.

## What the tests cover

| Spec | Scenarios |
|---|---|
| `active-call.spec.ts` | The incoming call shows the customer's name and the queue. After answering: direction, queue, timer, the **customer card** from the directory, **both participants** (caller and agent) with live status, the queue wait time and call ID, all checked against the call record. **Hold puts the caller on hold, mute marks the agent as muted**, and both together. An unknown number shows as an unknown caller. |
| `incoming-call.spec.ts` | Ring → answer → timer → **live audio from the microphone** → mute/unmute → hang up → call log. Caller hangs up mid-call. Caller hangs up while ringing. |
| `api/api.spec.ts` | **Every API operation** with its success and error responses (400 bad input or malformed JSON, 404 unknown agent or call, 409 wrong state), each **validated against `openapi.yaml`**. A full call lifecycle through the API, the event stream's first event, and a final test that **fails if any documented response is never exercised**. |
| `routing.spec.ts` | **Calls go only to agents in their task queue** (Billing vs Orders & Returns). Longest-available agent gets the call. **Decline → next agent** (two agents in one test). **Ring timeout → agent set to Not ready → next agent.** Not-ready agents are skipped and the call waits. Voicemail when everyone declines. Voicemail after the queue timeout. |
| `agent-console.spec.ts` | **Blocked microphone** keeps the agent Not ready (UI and server agree). Status locked during a call. A ringing call **survives a page reload**. Signing out removes the agent from routing. The call log updates live for other agents. |

36 tests (18 UI, 18 API), run one at a time against one server and reset before each test. They pass consistently (`--repeat-each=3`: 108/108).

## Screenshots

**Two agents in one test:** Ana declined, so the call rings on Ben's console.

![Two agents: Ana declined, Ben's console rings](docs/two-agents-routing.png)

| Incoming call | Blocked microphone |
|---|---|
| ![Incoming call with Answer and Decline](docs/incoming-call.png) | ![Microphone blocked: the agent stays Not ready](docs/blocked-microphone.png) |

**Playwright HTML report:** 18 passed, 0 flaky.

![Playwright HTML report](docs/playwright-report.png)

## How the suite is built

- **Several agents per test.** The `signIn` fixture opens each agent in its own browser context, so a routing test can have Ana decline while Ben's console rings, and assert both screens.
- **Real media, no prompts.** Chromium runs with `--use-fake-device-for-media-stream` (a test tone as the microphone) and `--use-fake-ui-for-media-stream`, and the context grants `microphone`. The test checks that audio reaches the call by reading a live level meter, and that mute really silences it.
- **Blocked-microphone case.** A context without the permission plus an init script that makes `getUserMedia` fail, which is how a browser behaves when the user blocked the mic.
- **The caller is an interface.** Tests place and end calls through `Caller` (`tests/support/caller.ts`). `SimulatedCaller` uses the app's test API; a Twilio caller that places real calls through the Twilio REST API can implement the same interface, so the same specs run against real telephony.
- **UI and backend both asserted.** Every flow checks what the agent sees *and* the call record (status, assigned agent, end reason, mute) through the API.
- **Time-based rules, tested quickly.** Ring and queue timeouts are configurable; the suite runs them at 4 s and 8 s (`tests/support/timings.ts`).
- **Page object + fixtures.** `tests/pages/agent.page.ts` holds every locator (`data-testid` only) and agent action; specs read like the scenarios.
- **CI.** GitHub Actions runs type-checking and the suite on every push and uploads the HTML report with traces and videos of failures.

## API

The app's REST API is described in [`openapi.yaml`](openapi.yaml) (OpenAPI 3.1): agents, queues, calls, the agent actions (answer, decline, hang up, mute, hold), the live event stream, and the `/test` endpoints that act as the phone network in simulated mode. The running app serves it at `/api/openapi.yaml`, so you can load it into Swagger UI, Postman or Insomnia.

```bash
npm run lint:api      # validates the spec (Redocly, also runs in CI)
```

Every schema is strict (`additionalProperties: false`), so the API tests catch any field the app adds or drops without updating the contract.

**How the API tests use it:** `tests/support/openapi.ts` loads the whole spec into Ajv (JSON Schema 2020-12) and validates each response against the schema documented for its exact operation and status code, so nothing is copied into the tests by hand. Every checked (operation, status) pair is recorded, and the last test lists any documented response that no test reached.

**What the API tests found** while being written:
- The event stream sent a `status` event before the documented `snapshot`.
- An unknown agent's event stream sent the 200 stream headers before failing, so the 404 never reached the client.
- Five call actions return 400 for malformed JSON, which the spec didn't document.

## The app

- `app/server.js`: zero-dependency Node server with a REST API and Server-Sent Events for live updates
- `app/routing.js`: routing rules (task queues, longest-available agent, decline → next, ring timeout → Not ready, voicemail), plus hold and mute
- `app/directory.js`: the fictional customer directory and task queues
- `app/public/`: the agent console (vanilla JS); `voice.js` handles the microphone side of a call
- `/test/*` endpoints act as the phone network in simulated mode: place a call, hang up as the caller, read a call, reset

## Roadmap

- **Twilio mode:** a `/voice` webhook returning TwiML that dials the available agent's browser client, the Twilio Voice JS SDK in the console, and a `TwilioCaller` for the suite. It would run on demand in CI with secrets; simulated mode stays the default.
- Agent-to-agent transfer and hold.

## License

MIT
