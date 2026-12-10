# CaseFlow AI

CaseFlow AI is a case-management prototype for service teams. A shared queue flags overdue customer updates, stalled handoffs, stale cases, and unavailable owners. Each case keeps a named accountable owner, an SLA record, and a timeline of decisions.

[Quick demo](#try-it-in-one-minute) · [Mobile view](docs/screenshots/mobile-queue.png) · [Architecture](ARCHITECTURE.md) · [Verification evidence](docs/EVIDENCE.md)

![Desktop dashboard showing the case queue, SLA risk counters, and the selected case's owner, next action, and timeline controls](docs/screenshots/desktop-dashboard.png)

**Demo scope:** Six synthetic cases, rule-based risk and SLA calculation, and manual classification of customer updates. The prototype runs locally with in-memory state. It uses no model or external service and has no user accounts.

## Quickstart

With Node.js 24, run `npm start` from the repository root and open [the local operations workspace](http://127.0.0.1:4173). There are no dependencies to install. If you have Node but no npm, run `node src/index.mjs`.

The server binds to `127.0.0.1`. Set `PORT` to use another port. Restart the server or choose **Reset demo** to restore all six scenarios.

## Try it in one minute

1. Click **Delayed update** and open **CF-1042**. Post a meaningful update such as “Confirmed the affected zones and shared the recovery plan.” The live alert clears and the first-update SLA still shows **Breached**.
2. Click **Unaccepted** and open **CF-1041**. Accept the Billing & Finance handoff. The department becomes the active specialist and Daniel Ho remains the accountable owner.
3. Click **Owner unavailable** and open **CF-1039**. Transfer to the backup owner. Sofia Alvarez takes ownership and Vendor Dispatch remains the active specialist.

See the [full walkthrough](docs/DEMO.md) and [portfolio overview](docs/PORTFOLIO.md) for additional workflows and metric definitions.

## Synthetic scenarios

| Case | Scenario | Try it |
| --- | --- | --- |
| CF-1042 | An HVAC and power outage opened 4½ hours ago with only an automated receipt. | Post a meaningful update. TTFMU appears, the alert clears, and the SLA keeps the late result. |
| CF-1041 | Billing & Finance has a handoff pending for 2½ hours. | Accept, decline, or escalate the handoff. The accountable owner stays assigned. |
| CF-1040 | An elevator inspection was last updated 28 hours ago and its ETA expired 6 hours ago. | Post the latest inspection progress to clear the stale alert. |
| CF-1039 | The loading dock repair has an unavailable owner and an accepted Vendor Dispatch handoff. | Transfer to the backup owner in one click and verify the specialist assignment. |
| CF-1038 | A water pressure case received a meaningful update after 12 minutes and has an accepted Field Engineering handoff. | Review the SLA and active handoff. |
| CF-1037 | An access audit received a meaningful update after 10 minutes and is resolved. | Review the closure timeline or reopen the case. |

Search matches case identifiers, titles, requesters, owners, and specialist departments. Risk filters change the queue while the seven KPI cards and department workload describe the whole portfolio. **Healthy** shows cases with no active risks. If an action clears the selected case's risk, its Shared Case Card stays open while the queue updates.

## API

JSON mutations use `Content-Type: application/json`. Datetimes use ISO 8601 with a timezone. Unknown fields and invalid payloads return `400`. Unknown identifiers return `404`. Invalid state transitions return `409`. Error responses contain an `error` message.

| Method and path | Payload or result |
| --- | --- |
| `GET /api/health` | Health status |
| `GET /api/dashboard` | Portfolio metrics, case cards, people directory, and specialist departments. Use `filter=all\|delayed\|unaccepted\|stale\|unavailable\|healthy` and/or `search=...`. `delayedFirstUpdatesCount` tracks live alerts, and `ttfmuBreachCount` includes recorded SLA breaches. |
| `GET /api/cases/:id` | Shared Case Card |
| `POST /api/cases` | `title`, `requester`, `priority`, `ownerId`, `nextAction`. Optional `expectedCompletionAt` and `customerActionRequired`. Returns `201` with the card and a `Location` header. |
| `POST /api/cases/:id/updates` | `kind` (`meaningful` or `internal`) and `message` |
| `POST /api/cases/:id/handoffs` | `targetDepartment`, `summary`, `nextAction`, `expectedCompletionAt`, and integer `slaMinutes`. Returns `201`. |
| `POST /api/cases/:id/handoffs/:handoffId/respond` | `action` (`accept`, `decline`, or `escalate`) and an optional `reason` |
| `POST /api/cases/:id/owner` | `ownerId` and `reason` |
| `POST /api/cases/:id/status` | One or more of `status`, `nextAction`, `expectedCompletionAt` (use `null` to clear it), and `customerActionRequired`. Set status to `RESOLVED` to close or `IN_PROGRESS` to reopen. |
| `PATCH /api/people/:id/availability` | `availability` (`AVAILABLE`, `BUSY`, or `UNAVAILABLE`). Returns the updated person and affected case IDs. |
| `POST /api/demo/reset` | Empty body or `{}`. Returns the restored dashboard. |

## Tests

Run `npm test` or `node --test --test-isolation=none`. This runs the domain and HTTP suites. The HTTP tests start their own server on a random loopback port.

On a host that can launch Chrome or Edge, run `npm run test:e2e`. The script starts its own server on a random loopback port and uses a temporary headless browser profile. It checks the dashboard, workflows, validation, keyboard navigation, accessible names, overflow, and browser errors. The runner checks standard Windows browser paths or uses the executable in `CHROME_PATH`.

Run `npm run test:e2e -- --screenshots ./screenshots` to save `desktop-dashboard.png`, `desktop-case-card.png`, `mobile-queue.png`, and `mobile-card.png`. Without npm, use `node tests/e2e-browser.mjs --screenshots ./screenshots`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for state transitions, SLA rules, and persistence options.
