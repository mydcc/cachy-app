---
id: FEAT-0967
title: Add Bitunix AccountSync in shadow mode, then enforce ADR-0037
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0037
depends_on: [BUG-0947]
---

# FEAT-0967 — Add Bitunix AccountSync in shadow mode, then enforce ADR-0037

## Problem

The gate can say "balance confirmed under this session" (BUG-0947) but not
"balance, positions and open orders are current". There is no freshness
stamp for positions or open orders, push and REST can disagree unnoticed,
and bots are exempt from confirmation because the 5 s poll is throttled in
background tabs. ADR-0037 defines the rule; nothing measures the data it
would act on.

## Proposal

Build the Bitunix account-sync owner behind ADR-0037, in shadow mode first:

- One service owns the Bitunix account picture: WebSocket push (`balance`,
  `tpsl` channels, proven live under BUG-0579) applied to the account
  store, REST reconciliation every 5 s as backstop (D3).
- Every input the gate needs carries its read stamp: balance (exists,
  `#snapshotAt`), positions, open orders/plans.
- Shadow mode logs, locally only (Class A — nothing leaves the device):
  push/REST divergences, and every order that _would_ be refused under
  ADR-0037 rule 2 (older than 15 s, previous epoch, divergent) with the
  input and age named. Nothing new is refused in shadow mode.
- After the shadow evidence is reviewed, a separate step switches on
  enforcement of the currency/divergence refusals and ends the bot
  exemption (ADR-0037 rule 5).
- An empty positions/plans result counts as proof only from a successful
  read under the current `accountEpoch` (ADR-0037, forbidden list).

## Acceptance criteria

- [ ] Shadow mode runs on Bitunix and reports divergence counts and
      would-refuse reasons (input + age) without refusing any order it
      does not already refuse today.
- [ ] Positions and open orders carry read stamps; a venue/account/mode
      switch invalidates all three inputs at once.
- [ ] Test: after a switch, a risk-increasing intent is refused under
      ADR-0037 with the stale input and age named; a close/stop/cancel is
      not refused (shadow report only, then enforced after promotion).
- [ ] Test: push/REST divergence marks the account unconfirmed until the
      next agreement; an empty list from a failed read does not.
- [ ] Promotion criteria (below) are all met and the shadow evidence is
      reviewed in this item before enforcement is switched on.
- [ ] 👤 Human review before enforcement (execution path, sizing basis).

## Out of scope

- Bitget AccountSync — FEAT-0968, behind the Bitunix-proven owner.
- Changing the 15 s window, the classification, or the bot exemption —
  ADR-0037 governs; changes need an amendment there.
- Server-side sync of any account data (Class A never leaves the device).

## Promotion criteria (shadow → enforcement)

Calendar time is not the gate; observed events are. Enforcement starts
only when shadow has seen all of the following — with active trading use
this is days, not weeks; unused calendars do not count:

- At least 3 active trading days with the sync owner running against the
  live Bitunix account.
- At least 10 account/venue/mode switches observed by the sync owner.
- At least 5 WebSocket disconnect/reconnect cycles observed.
- At least 1 real session with orders/fills flowing through the sync
  (eager sync after place/close included).
- Divergence rate below 0.1 % of reconciliation cycles, and every single
  divergence explained in the shadow log (race window, channel gap or
  mapping bug). One unexplained divergence blocks promotion.
- Every would-refuse in the shadow log reviewed: none may be a refusal
  enforcement would have issued wrongly.

The numbers may be tightened from the first shadow data; loosening them
needs the account holder's explicit word in this item.

## Open questions

- Whether submit-time refresh (IDEA-0563 option 2) is needed if shadow
  shows the 15 s window refusing too often.

## Links

- ADR-0037 (the rule), BUG-0947 (confirmed-balance refusal that shipped),
  BUG-0579 (Bitunix private channel names), IDEA-0563 (superseded in part),
  IDEA-0566 (quantity-increasing modifies fall under the same rule),
  FEAT-0968 (Bitget behind this owner)
