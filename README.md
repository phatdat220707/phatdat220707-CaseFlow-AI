# CaseFlow AI

CaseFlow AI is a local portfolio demo for service operations. The queue shows which cases need attention. Each Shared Case Card brings together progress, accountability, specialist handoffs, SLA deadlines, and the case timeline.

**One Case, One Accountable Owner, One Shared Case Card.** The accountable owner coordinates customer communication, progress, SLAs, and closure. A department can take on specialist work while the same person remains accountable for the case.

All companies, departments, people, cases, and activity in the demo are synthetic. Any resemblance to real people or organizations is coincidental.

## Quickstart

Use Node.js 24. From the project directory, run `npm start` and open [the local operations workspace](http://127.0.0.1:4173). No dependency installation is required and the app works offline. The supplied Windows runtime can launch it directly with `E:\node.exe src/index.mjs`.

The server binds to `127.0.0.1`. Set `PORT` to select a different local port. This MVP stores changes in memory. Restarting the server or choosing **Reset demo** restores the six scenarios.

## Synthetic scenarios

| Case | Scenario | Try it |
| --- | --- | --- |
| CF-1042 | An HVAC and power outage opened 4½ hours ago with only an automated receipt. | Post a meaningful update. The first response time appears and the SLA breach is retained. |
| CF-1041 | Billing & Finance has a handoff pending for 2½ hours. | Accept, decline, or escalate the handoff. The accountable owner stays assigned. |
| CF-1040 | An elevator inspection was last updated 28 hours ago and its ETA expired 6 hours ago. | Post the latest inspection progress and enter a revised ETA. |
| CF-1039 | The loading dock repair has an unavailable owner and an accepted Vendor Dispatch handoff. | Transfer to the backup owner in one click and verify the specialist assignment. |
| CF-1038 | A water pressure case received a meaningful update after 12 minutes and has an accepted Field Engineering handoff. | Review the SLA and active handoff. |
| CF-1037 | An access audit received a meaningful update after 10 minutes and is resolved. | Review the closure timeline or reopen the case. |

Search matches case identifiers, titles, requesters, owners, and specialist departments. Scenario filters change the queue while the KPI cards and department workload describe the whole portfolio.

## API

JSON mutations use `Content-Type: application/json`. Datetimes use ISO 8601 with a timezone. Unknown fields and invalid payloads return `400`. Unknown identifiers return `404`. Invalid state transitions return `409`. Error responses contain an `error` message.

| Method and path | Payload or result |
| --- | --- |
| `GET /api/health` | Health status |
| `GET /api/dashboard` | Portfolio metrics, case cards, people directory, and specialist departments. Use `filter=all\|delayed\|unaccepted\|stale\|unavailable\|healthy` and/or `search=...`. |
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

Run `npm test`. To use the bundled Windows runtime directly, run `E:\node.exe --test --test-isolation=none`. The npm script uses this mode so Node can run the suite in environments that restrict child processes. On a host that allows child-process creation, `E:\node.exe --test` also runs both suites. HTTP tests use a random loopback port and need no running server.

See [ARCHITECTURE.md](ARCHITECTURE.md) for state transitions, SLA rules, and persistence options.
