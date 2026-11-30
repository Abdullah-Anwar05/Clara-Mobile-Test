# Workflow & Docketing Automation Engine

> **What this document is based on:** the real Clarra code is private and isn't in this repo.
> Part A explains the small part the sandbox covers (checked against the code). Part B describes the expected design,
> based on the onboarding guide (sections 2.1, 3.2 item 3 and 5.2) plus standard .NET and Azure patterns. Confirm it on Day 1.

## Why this matters more than anything else
A missed court deadline can get a case dismissed and lead to a malpractice claim. So this subsystem's priorities, in order, are:
1. **Never lose an event.** A trigger that fired must produce its actions.
2. **Never duplicate harmfully.** Retries mustn't create 5 copies of a task or send an email twice.
3. **Compute dates correctly.** That means business days, court holidays and time zones.
4. **Closed loop.** A deadline isn't "done" until someone explicitly verifies it, and the system escalates when nobody does.

## Part A: The sandbox (`mcp-sandbox/src/domain.ts`)
```ts
interface Deadline { id, matterId, title,
  dueUtc: string;          // "2026-12-15T07:59:00Z"
  courtTimeZone: string;   // "America/Los_Angeles"
  verified: boolean }      // closed-loop flag
```
- **Store the instant, display in the court's zone.** `listUpcomingDeadlines` compares `dueUtc` against the current UTC time and adds `dueInCourtTime` using `toLocaleString(..., { timeZone: courtTimeZone })`.
- `07:59Z` on Dec 15 is **11:59 PM PST on Dec 14** in a California court. The "date" depends on the zone, which is exactly the shift-by-a-day bug in guide 5.2. Storing the instant together with the court's zone avoids it.
- `verified: false` on D-2 represents an unconfirmed docket entry. The MCP tool description tells the LLM what that means.
- There are **no** triggers, actions, queues, holiday calendars or escalation. Everything below is design.

## Part B: The expected design

### 1. Rules: trigger → conditions → actions (per tenant, no code)
```
WorkflowRule (TenantId, Name, IsEnabled, Version, MatterTypeId?)
  Trigger:    { type: "MatterStatusChanged", to: "Discovery" }
              { type: "CourtDateAdded", eventType: "TrialDate" }
              { type: "CustomFieldChanged", key: "stage" }        ← links to custom-fields-engine.md
              { type: "Schedule", cron: "..." }
  Conditions: [ { field: "matter.type", op: "eq", value: "MassTort" } ]
  Actions:    [ { type: "CreateTasks", templateId, assignTo: "role:Paralegal" },
                { type: "CreateDeadline", offset: { days: -30, kind: "court" }, from: "trigger.date" },
                { type: "SendEmail", templateId, to: "matter.team" },
                { type: "CalendarInvite", provider: "Graph" } ]
```
- **Version** each rule, and record which version ran. When a firm edits a rule, deadlines that already exist shouldn't change silently.
- Plan gating: Essentials has "basic workflow triggers"; bigger tiers get more. Expect limits checks.

### 2. Event pipeline (asynchronous, durable)
```
API: save matter ──► same DB transaction writes Outbox row (MatterStatusChanged, TenantId, MatterId, EventId)
Outbox relay ──► Azure Service Bus topic
Rule-matching worker ──► loads tenant's enabled rules, evaluates conditions
                     ──► enqueues one ActionJob per action (ActionJobId = hash(EventId, RuleId, ActionIndex))
Action workers ──► execute idempotently ──► record result ──► audit log
Failures ──► retry with backoff ──► dead-letter queue ──► alert + visible "automation failed" on the matter
```
- **Transactional outbox:** if the event is published *after* the commit without an outbox, a crash in between loses the trigger. If it's published *before* the commit, an event can fire for a save that was rolled back.
- **Idempotency:** Service Bus delivers *at least once*. Each action needs a deterministic id and a unique constraint or "already processed" table, so a redelivery does nothing. For emails and calendar invites, which are external side effects, record "sent" *before* acknowledging the message, and use provider idempotency keys where they exist.
- **Tenant context in workers:** there's no HTTP request, so the message must carry `TenantId`, and the worker sets `ITenantContext` before querying (see `tenant-isolation-and-exchange.md`). A worker using `IgnoreQueryFilters()` "for convenience" is a leak risk.
- **Loops:** action A changes a field, which triggers rule B, which triggers A again. Look for a depth limit or a causation chain on events.
- **Ordering:** status changes from Intake to Discovery to Trial in quick succession may be processed out of order. Look for session or partition keys per matter, or version checks.

### 3. Deadline math (the hard part)
A rule like "30 days before trial" or "within 21 court days after service" needs:
| Concept | Detail |
|---|---|
| **Calendar vs court/business days** | Court days skip weekends and that court's holidays |
| **Holiday calendars** | Per jurisdiction (federal, each state, sometimes each county or court), with yearly data and observed-date rules (a holiday on Saturday is observed Friday) |
| **Roll-forward rules** | If the computed day falls on a weekend or holiday, move to the next court day (e.g. FRCP 6(a)); some rules move backward |
| **Direction** | "30 days before" counts backward and rolls *earlier*; check how the code handles this |
| **Service method extensions** | Some rules add days for mail service, for example. Possibly modelled as offsets |
| **Time of day** | Court filing cutoffs (e.g. 11:59 PM court time for e-filing). Compute in the court's zone, then convert to UTC |

**The safe algorithm:** do date-only arithmetic in the **court's local calendar** (`DateOnly` and a holiday set), then attach the cutoff time in the court's `TimeZoneInfo`, then convert to a UTC `DateTimeOffset` for storage. Never add 30 × 24 hours to a UTC instant: a DST change in between shifts the time by an hour.

```csharp
DateOnly due = CourtCalendar.AddCourtDays(court, trialDate, -30, Roll.Backward);
var local = due.ToDateTime(court.FilingCutoff);                       // Unspecified kind, court-local
DateTimeOffset dueUtc = TimeZoneInfo.ConvertTimeToUtc(local, court.TimeZone);
```
**Rules-based docketing services:** many litigation systems license court-rules data (CompuLaw and Court Rules-style providers) rather than maintaining holiday and rule tables in house. Ask whether Clarra uses one or computes everything itself.

**Recalculation:** if the trial date moves, dependent deadlines must be recalculated. That needs a link from each generated deadline to its source event and rule version, and a choice about deadlines someone has edited by hand (usually: don't overwrite; flag for review instead).

### 4. Closed-loop docketing
- **State machine:** `Proposed → Docketed → Verified → Completed` (plus `Vacated` and `Rescheduled`). Only specific roles can verify, and verification records who and when.
- **Escalation:** scheduled jobs check T-30, T-7, T-1 and overdue. They notify the assignee, then the supervising attorney, then the docketing clerk. These jobs must also be idempotent (one reminder per threshold).
- **Calendar sync:** Microsoft Graph or Google invites are a *copy*. Clarra is the source of truth. Deleting the Outlook event mustn't delete the deadline, and the sync must survive token refresh and revocation (guide 3.2 item 4).
- **Audit:** every change to a deadline (date, verification, rule recalculation) goes in the immutable log. It's evidence if a deadline is ever disputed.

### 5. AI and MCP
- **AI extraction from filings** (a "scheduling order sets trial for..." sentence becomes a CourtDateAdded event) must create **Proposed**, never Verified, deadlines, citing the source page (guide 4.2 item 5). Invented dates (guide 5.4) are especially dangerous here.
- **MCP:** `list_upcoming_deadlines` is safe as a read. Any tool that creates, moves or verifies a deadline is a high-risk write. It needs human confirmation, and preferably can't verify anything (a human verifies in the Clarra UI).
- Return both `dueUtc` and the court-local display time, as the sandbox does, so the LLM doesn't reinterpret the time zone itself.

### Code review checklist
- [ ] Event written through an outbox (or the same transaction), not a fire-and-forget publish after commit.
- [ ] Action handlers are idempotent with deterministic ids; external sends record their status first.
- [ ] Workers set tenant context from the message; no unexplained `IgnoreQueryFilters()`.
- [ ] Deadline math runs on `DateOnly` in the court's calendar and zone, then converts to UTC `DateTimeOffset`. No `DateTime.Now`, no `DateTimeKind.Unspecified` persisted.
- [ ] Holiday data covers the year being computed; there's a failing or alerting path when it's missing (don't quietly treat a holiday as a court day).
- [ ] Roll direction is correct for "before" versus "after" rules.
- [ ] Rule edits are versioned; recalculation respects manually edited deadlines.
- [ ] Trigger loops are bounded; events for one matter are processed in order.
- [ ] AI-created deadlines are Proposed and cite their source.
- [ ] Tests use a fixed clock (`TimeProvider`), DST change dates, year boundaries and holiday edge cases.

## Questions for Day 1
1. Which queue is used (Service Bus, Storage Queues, Hangfire), and is there an outbox?
2. Where are the rule definitions and the rule-matching engine (project or folder)? Is a rules engine library used?
3. Are court rules and holidays licensed from a provider or maintained in house? Who updates the holiday data each year?
4. How are deadlines recalculated when a triggering date moves, and what happens to deadlines edited by hand?
5. What's the verification and escalation chain, and which roles can verify?
6. How are failed automations shown to users? Is there a dead-letter dashboard?
7. Do AI-extracted dates go into the docket automatically or through review?
