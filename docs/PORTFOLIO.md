# CaseFlow AI

CaseFlow AI is an original case-management prototype for service operations. It uses synthetic cases to demonstrate how a team can spot missed updates, stalled handoffs, stale work, and gaps in owner coverage from a single queue.

## CV summary

- Built a dependency-free Node.js case-management prototype that tracks first-update SLAs, specialist handoffs, and accountable-owner transfers across a shared case queue.
- Tested the case state transitions and HTTP APIs with 13 automated tests, plus a Chromium end-to-end check covering operator workflows and keyboard accessibility.

## Problem and operating principle

A case can involve several departments from intake to closure. When ownership and progress are spread across tools, it is hard to tell who owes the requester an update or whether a specialist has accepted work. CaseFlow AI gives each case **one accountable owner and one Shared Case Card**. A specialist accepts a defined packet of work. The owner remains responsible for requester communication, SLA follow-up, and closure until an explicit transfer.

## What the prototype shows

- A searchable case queue with live risk filters and portfolio-wide KPIs. The queue uses a table on wide screens and cards on phones.
- A Shared Case Card with the owner, active and pending specialist work, next action, expected completion, customer action, and a timestamped timeline.
- Handoff packets with an acceptance deadline, next action, and expected completion. A responder can accept, decline, or escalate, and each outcome appears in the timeline.
- Owner availability, explicit ownership transfer, and one-click transfer to an eligible backup. Operators can create, update, resolve, and reopen cases.
- Six resettable scenarios covering four distinct risks, a healthy active case, and a completed audit.

## Architecture and testing

A zero-dependency Node.js 24 server validates JSON requests and manages the in-memory records. The case engine takes a record and a supplied clock, enforces transitions, and appends immutable events. The browser uses HTML, CSS and JavaScript with native dialogs, labelled controls, and DOM rendering through `textContent`.

`npm test` runs the domain and loopback HTTP suites. The separate `npm run test:e2e` suite uses the Chromium DevTools Protocol to exercise workflows, check accessible names and overflow at 390, 820 and 1280 pixels, and optionally capture PNGs. Run it on a host that can launch Chrome or Edge.

## Metric definitions

| Metric | Definition |
| --- | --- |
| Open cases | All cases whose status is other than Resolved. |
| Time to first meaningful update (TTFMU) | Minutes from creation to the first operator-tagged substantive update. Automated receipts and internal notes are excluded. |
| Average and p95 TTFMU | Arithmetic mean and nearest-rank 95th percentile of cases with a recorded first meaningful update, including resolved cases. Both are empty until the first measurement. |
| Delayed updates | Open cases still awaiting their first meaningful update past 60, 120 or 240 minutes for P1, P2 or P3. The live alert clears on update. The recorded SLA keeps the late outcome. |
| Unaccepted handoffs | Open cases with a pending packet past its acceptance deadline. |
| Stale cases | Open cases whose last meaningful update is more than 24 hours old, measured from creation if needed, or whose ETA passed without a meaningful update after that ETA. |
| Owner unavailable | Open cases whose accountable owner is marked unavailable. |

## Scope and limitations

All people, companies, cases, and activity are synthetic. The displayed metrics measure the demo records. Risk flags and SLA calculations use deterministic rules. Operators classify updates manually, and the prototype makes no model calls. Data is in memory and resettable, and the local prototype has no authentication, role permissions, persistent storage, integrations, or notifications. SLA calculations use elapsed minutes, including nights and weekends.
