# Architecture

## Domain invariants

- Each record contains exactly one accountable owner snapshot from creation through resolution and reopening. Ownership moves through an explicit transfer with a reason and an eligible recipient. Changing availability never vacates the assignment.
- The owner coordinates requester updates, SLA tracking, and closure. Handoff proposals may be initiated by the owner or operations. The demo UI represents a shared operations console. It has no authenticated identities, so it does not enforce actor roles.
- A single pending handoff can coexist with a single active accepted handoff. Acceptance makes the target the active specialist and adopts the handoff’s next action and ETA. Decline and escalation leave existing specialist execution in place.
- Each mutation produces a new record snapshot and appends frozen events. Event timestamps cannot precede the previous event. Equal timestamps preserve append order. Events never change retroactively when people or handoffs change.

## Case and handoff state machines

```mermaid
stateDiagram-v2
    [*] --> NEW
    NEW --> IN_PROGRESS: meaningful update or handoff accepted
    NEW --> OpenStatus: edit status or escalate
    state OpenStatus {
        IN_PROGRESS --> WAITING_CUSTOMER
        WAITING_CUSTOMER --> IN_PROGRESS
        IN_PROGRESS --> ESCALATED
        ESCALATED --> IN_PROGRESS
        WAITING_CUSTOMER --> ESCALATED
        ESCALATED --> WAITING_CUSTOMER
    }
    NEW --> RESOLVED: resolve
    OpenStatus --> RESOLVED: resolve
    RESOLVED --> IN_PROGRESS: reopen
```

An open case can be resolved from any open status. Resolving records closure, clears its customer-action requirement and active specialist, and declines any pending handoff with a timeline event. Reopening preserves the original accountable owner and history.

```mermaid
stateDiagram-v2
    [*] --> PENDING_ACCEPTANCE: propose packet
    PENDING_ACCEPTANCE --> ACCEPTED: accept and assign specialist
    PENDING_ACCEPTANCE --> DECLINED: decline or resolve case
    PENDING_ACCEPTANCE --> ESCALATED: escalate the case
```

Handoff responses are terminal. Once the pending slot is free, operations can propose a new packet. A dashboard SLA breach flags the packet for action while its state remains pending.

## Time to first meaningful update and risk

Each HTTP operation uses one clock reading. The domain reads timestamps from the record and the supplied `now`. A meaningful update is an operator-tagged message reporting substantive progress or a customer communication. Internal notes, automated receipts, and workflow events leave the first and last meaningful update timestamps alone.

| Risk | Rule |
| --- | --- |
| Delayed first update | An open case is still awaiting a first meaningful update and exceeds the priority target. Targets are 60 minutes for P1, 120 for P2, and 240 for P3. A late update clears the alert and preserves the SLA breach. |
| Unaccepted handoff | A pending packet exceeds its configured acceptance deadline. |
| Stale case | The last meaningful update, or creation before the first update, is more than 24 hours old. This also triggers if the expected completion time passes without a meaningful update after that ETA. |
| Unavailable owner | The current owner’s directory availability is `UNAVAILABLE`. The case card offers the configured backup if eligible. |

Deadlines are inclusive. The first instant past a deadline is a breach. Resolved cases have no live risk flags. For SLA calculation, use the measured first-update time when available. Before the first update, measure through the current time for open cases or through closure for resolved cases. Portfolio first-update breaches include resolved cases. Average and nearest-rank p95 use measured first-update times only and are empty until there is a measurement. Department workload counts open case ownership, active specialist assignments, and pending packets separately.

## Request lifecycle

```text
Browser queue and case card
          | GET or JSON mutation
          v
Node HTTP server --> route and validate
          |          resolve IDs and read the clock
          v
Domain engine --> next record + appended events --> in-memory case map
          |
          +--> buildCaseCard and computeMetrics --> JSON --> safe DOM rendering
```

The server commits each validated transition synchronously after reading the request body. Availability changes compute all affected case snapshots before swapping them into the maps. Reset recreates the directory and cases using time offsets from the current clock. The dashboard refreshes periodically while visible, with the shared card and KPI calculations derived from the same case records.

## Persistence and authentication

For a persistent deployment, store people, cases, handoffs, and append-only events in SQLite or Postgres. Use a non-null owner foreign key on cases, foreign keys for backups and specialists, and a partial unique index for pending handoffs per case. Update the case, handoff, and timeline within one transaction. When adding multiple writers, use row locks or a case version to prevent lost updates. Keep the domain functions and projections independent of the storage adapter.

Authenticate operators and derive the actor from the session. Authorize the owner and operations staff to propose handoffs, the target department to accept or decline them, and designated supervisors to escalate or transfer accountability. Record actor IDs on events, restrict demo reset to development, and expose customer updates through a separate authorized view.
