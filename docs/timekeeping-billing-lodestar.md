# Timekeeping, Billing & Lodestar

> **What this document is based on:** the real Clarra code is private and isn't in this repo.
> Part A explains the sandbox (checked against `mcp-sandbox/src/domain.ts`). Part B describes the expected design, based on the onboarding guide
> (sections 2.1, 2.2, 2.3 and 3.1) plus standard legal billing practice (UTBMS, LEDES, lodestar). Confirm it once you have repo access.

## Why litigation billing is different
Many plaintiff firms work on **contingency**: they get paid a percentage of the recovery, not by the hour. They still log time carefully, because:
- **Courts award fees** in class actions, mass torts and fee-shifting cases based on the hours recorded (the **lodestar**).
- **Common benefit funds** in MDLs pay firms for work that benefited all plaintiffs. Payment depends on the time submitted and approved.
- **Insurance defense** firms bill hourly to insurers under strict billing guidelines, with electronic invoices (LEDES) and line-item rejections.
- Managing partners **forecast** fee recovery against time invested (Growth tier: "lodestar/recovery forecasting").

So time entries are evidence: they have to be accurate, specific, made around the time of the work, and auditable.

## Part A: The sandbox
```ts
interface Timeslip { id, matterId, userId, hours /* 0.1 steps */, utbmsCode, narrative, rate }
```
- `createTimeslip` rejects hours that aren't positive multiples of 0.1 (6-minute increments). `userId` comes from the token. The rate is set on the server (fixed at 450), never taken from the caller.
- `get_timeslips` drops `rate` for users without `BillingView` (Exchange co-counsel).
- The MCP tool needs `confirm=true` before saving (human-in-the-loop).
- It has **no** rates table, approvals, invoices, LEDES, lodestar or recoveries. Everything below is design.

## Part B: Expected design

### 1. Time capture
```
Timeslip (TenantId, MatterId, UserId, WorkDate (DateOnly), Hours (decimal(5,1)),
          TaskCode, ActivityCode, ExpenseCode?, Narrative, Billable, NoCharge,
          RateSnapshot, RateSourceId, Amount, Status, Source: Manual|Timer|AI|Import|MCP,
          SubmittedAt, ApprovedBy/At, InvoiceId?, LockedAt?)
```
- **Increments:** 0.1 hour is the standard. Timers measure real seconds and **round up** to the next 0.1 (some firms or clients use 0.25, so the increment may be configurable). Round once, in one place, using `decimal`, never `double`.
- **Work date vs entered time:** `WorkDate` is the day in the *timekeeper's* local time (a `DateOnly`), not a UTC timestamp converted later. A 11 PM Lahore entry mustn't move to another day. Entry timestamps (`CreatedAt`) are UTC.
- **Real-time timers (guide 3.1):** the start time is stored on the server, so the timer survives refreshes, multiple tabs and devices. Only one timer runs at a time per user (or there are explicit rules for parallel ones). A stop turns it into a draft timeslip. Watch for timers left running for days, and for clock differences between browser and server.
- **AI-generated timeslips (guide 3.2 item 5):** drafts built from user activity (documents opened, emails, calendar). They must be **drafts that the timekeeper reviews**, never automatically submitted, because inflated or invented time is an ethics problem.
- **Narratives:** courts and insurers reject vague entries ("review file") and **block billing** (several tasks lumped into one entry with one total). Expect narrative linting, or AI suggestions.

### 2. UTBMS codes and LEDES
- **UTBMS** (Uniform Task-Based Management System) standardises codes for litigation work:
  - **Task codes:** `L100` Case Assessment, `L200` Pre-Trial Pleadings and Motions, `L300` Discovery (`L310` Written Discovery, `L330` Depositions), `L400` Trial Preparation and Trial, `L500` Appeal.
  - **Activity codes:** `A101` Plan and prepare, `A102` Research, `A103` Draft/revise, `A104` Review/analyze, `A106` Communicate with client, and others.
  - **Expense codes:** `E101` Copying, `E110` Out-of-town travel, and others.
- **LEDES** (Legal Electronic Data Exchange Standard) is the electronic invoice format insurers and corporate clients require. **LEDES 1998B** is a pipe-delimited text file (the most common); **LEDES XML 2.x** is used for richer data.
  - Each line has invoice, matter, timekeeper id/name/classification (Partner, Associate, Paralegal), date, task, activity, units, rate and total.
  - Totals must add up exactly, and the format is strict (`[]` line endings, a header line, field order). Expect a dedicated serializer with golden-file tests.
- **Billing guidelines and e-billing portals:** insurers set rules (no more than 0.2 for an email, no paralegal rate for clerical work, cap on hours per day). Invoices are uploaded to portals that reject single lines. Look for a rules engine that checks entries before invoicing, and a way to handle reductions and appeals.

### 3. Rates
```
Rate (TenantId, Scope: Default|Timekeeper|Classification|Client|Matter, TimekeeperId?, MatterId?,
      Amount, Currency, EffectiveFrom, EffectiveTo)
```
- **Resolve the most specific rate that applies on the work date:** matter + timekeeper, then matter + classification, then client, then timekeeper default, then firm default.
- **Snapshot** the rate on the timeslip when it's approved or invoiced, so later rate changes don't rewrite history. For lodestar, though, courts sometimes use **current** rates to make up for delayed payment. Keep both the historic snapshot and the ability to recalculate at current rates.
- Rates are **sensitive**: hidden from Exchange co-counsel, experts and clients unless they're on the invoice (sandbox `BillingView`). This also applies to MCP and AI outputs and to report exports.

### 4. Lifecycle and controls
```
Draft → Submitted → Approved (attorney/billing partner) → Billed (on invoice) → Paid / Written off
                  ↘ Rejected (back to Draft with reason)
```
- After **Billed**, entries are **locked**. Corrections are credit or adjustment entries, never silent edits. The audit log records every change (who, old value, new value).
- **Write-downs** (the firm reduces time before billing) and **write-offs** (unpaid amounts) are recorded separately. Lodestar reports often need hours *before* write-downs, and also *after*.
- **Period close:** months may be locked for accounting.
- Plan gating: basic timekeeping is in every tier; advanced forecasting is in Growth and up.

### 5. Invoices
- Created per matter (or per client) for a period from approved entries plus expenses, then discounts, then taxes where they apply.
- Money is `decimal`, rounded per line to the currency's precision, with a defined rule for line totals vs invoice totals (LEDES requires them to match exactly).
- Invoice numbering is per tenant, without gaps, and created under a lock or with a sequence (concurrency bug risk).
- **Finalizing or sending an invoice is a high-risk write.** It needs human confirmation in the UI or MCP (see `ai-and-mcp-layer.md`).
- **Trust (IOLTA) accounting:** client money held in trust is heavily regulated (no mixing with firm money, three-way reconciliation). Check whether Clarra handles trust accounting or integrates with an accounting system (QuickBooks, Xero, Aderant, Elite).

### 6. Lodestar
**Lodestar = Σ (reasonable hours × reasonable hourly rate)**, usually per timekeeper, then totalled.
```
Partner A    120.0 h × $750 = $ 90,000
Associate B  340.5 h × $450 = $153,225
Paralegal C  210.0 h × $200 = $ 42,000
Lodestar                      $285,225
```
- **Multiplier:** courts may apply a multiplier for risk, complexity or results (e.g. ×1.5), or reduce the amount.
- **Lodestar cross-check:** in common-fund cases, courts often award a **percentage of the fund** (e.g. 25%) and then compare it with the lodestar. *Implied multiplier = percentage fee ÷ lodestar.*
  - Example: a $10M settlement at 25% is a $2.5M fee. With the $285,225 lodestar above, the implied multiplier is 8.8, which a court may question.
- **Fee petitions:** the court gets time reports grouped by timekeeper, by task (UTBMS category) and by period, with narratives. Expect reports that can exclude non-compensable time (clerical work, entries rejected as block billing, travel at reduced rates).
- **MDL common benefit time:** firms submit time to a plaintiffs' steering committee under a court order (specific categories, monthly deadlines, rules about what counts). Expect tagging (`CommonBenefit: true`, category) and exports in the format the order requires.
- **Forecasting (Growth tier):** projected lodestar = recorded + budgeted remaining hours × rates, compared against expected recovery × the fee percentage. This drives decisions about which cases to fund.

### 7. Recoveries, liens and fee splits
In a mass tort the money flows like this:
```
Gross settlement (per plaintiff or global)
 − attorney fee (contingency %, maybe court-capped; common benefit assessment e.g. 6–10%)
 − case costs (expenses advanced by the firm)
 − liens (Medicare/Medicaid, private health insurers, hospital liens; must be resolved before paying out)
 = net to client
Attorney fee split among co-counsel / referring firms per fee agreements (percentages, by phase)
```
- Thousands of plaintiffs mean **per-plaintiff ledgers**, shared costs split across plaintiffs (by a formula), and **settlement grids** (payout by injury tier or points).
- **Contingent liability:** the potential exposure and expected value of open matters. These are reporting and forecasting numbers, not accounting entries.
- Accuracy and audit requirements are at least as strict as for invoices: every allocation must be explainable to the court and the client (closing statements).
- **Exchange:** co-counsel may see their fee-split share but not the other firm's internal time and rates. That's field and row-level visibility again.

### 8. Analytics (managing partners and legal ops)
| Metric | Definition |
|---|---|
| Utilization | Billable hours ÷ available hours (target, e.g., 1,800 per year) |
| Realization | Billed ÷ worked value (shows write-downs); collected ÷ billed (collection realization) |
| WIP | Approved but not yet billed value |
| A/R aging | Unpaid invoices grouped by 30/60/90+ days |
| Matter budget vs actual | Hours and fees per phase (UTBMS) against budget |
| Lodestar vs projected fee | Per matter or portfolio |
Usually built on a reporting store or read model (pre-aggregated tables, a data warehouse, Power BI or Synapse), not live queries over millions of timeslips. Watch tenant filtering in the reporting store too.

### 9. AI and MCP touchpoints
- `create_timeslip` (MCP or AI): a draft only, with confirmation; increment and code validation on the server; rate resolved on the server.
- "Summarize my unbilled time on matter X" or "how close is our lodestar to the 25% fee": read tools that return aggregates, not every entry, and respect `BillingView`.
- Narrative improvement: AI may rewrite vague narratives, but must not invent tasks or change hours.

## Common bugs to look for
- `double` or `float` for hours, rates or money; rounding in several places; LEDES totals off by a cent.
- `WorkDate` built from a UTC timestamp, shifting entries to the wrong day (or month, which affects period close).
- Rate looked up with today's date instead of the work date; history rewritten when rates change.
- Billed or locked entries editable through the API, imports or MCP (only the UI blocks it).
- Rates or internal narratives leaking to Exchange guests, exports or AI answers.
- Timers duplicated across tabs or devices; drift between client and server clocks.
- AI or MCP timeslips submitted without review.
- Invoice number races; double-submitting an invoice to an e-billing portal.
- Reports summing across tenants in the reporting store; analytics showing a firm's rates to the wrong users.
