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

- [x] Shadow mode runs on Bitunix and reports divergence counts and
      would-refuse reasons (input + age) without refusing any order it
      does not already refuse today.
- [x] Positions and open orders carry read stamps; a venue/account/mode
      switch invalidates all three inputs at once.
- [x] Test: after a switch, a risk-increasing intent is refused under
      ADR-0037 with the stale input and age named; a close/stop/cancel is
      not refused (shadow report only, then enforced after promotion).
- [x] Test: push/REST divergence marks the account unconfirmed until the
      next agreement; an empty list from a failed read does not.
- [ ] Promotion criteria (below) are all met and the shadow evidence is
      reviewed in this item before enforcement is switched on.
- [ ] 👤 Human review before enforcement (execution path, sizing basis).

## State (shadow step)

Merged: PR #4997, squash `ec1a6bf17` on `develop`. The shadow owner runs in
builds from `develop` and collects evidence during normal use; the promotion
criteria below fill from that evidence. The item is back to `ready` while it
waits on that evidence and its review; enforcement is claimed again in a
separate step once the criteria are met.

What exists:

- `src/services/accountSync/` — `syncCondition.ts` (ADR-0037 rule 2 as a
  pure function, 15 s window, intent classification), `accountShadow.ts`
  (reconciliation core), `shadowLog.ts` (local evidence and the promotion
  criteria report).
- `src/stores/bitunixAccountShadow.svelte.ts` — the lifecycle, started next
  to `liveBalanceSync` in `src/routes/+page.svelte`. Every 5 s it reads
  `/api/positions` and `/api/orders?action=pending` for live Bitunix and
  compares them with the account store. Agreement under the current epoch
  stamps the input; disagreement marks it divergent until the next
  agreement. It writes nothing to the account store. Compared: side, size,
  entry, leverage, margin mode (positions); side, type, quantity, price,
  filled, TP/SL (orders). Not compared: mark/liquidation price and
  unrealised PnL (move without a push) and `reduceOnly` (the order channel
  never carries it).
- Inconclusive, never agree or diverge: a failed or hung read (aborted
  after 8 s, and when the owner stops), an answer from before a switch or
  key edit, one overtaken by a later read, a change of the compared lane
  content during the read (a write that leaves it as it was, such as the
  panel's own poll, is no race), or a store lane nothing has written since
  its reset (`positionsLiveRevision` / `openOrdersLiveRevision` in the
  account store, 0 = untouched). Every inconclusive cycle names its reason
  (`report().inconclusiveReasons`), so a permanent failure is visible.
- A stamp of an earlier epoch survives a settled switch, so a would-refuse
  after it reads `previousEpoch` with the age of the old read (ADR-0037
  rule 4), not `absent`. A switch is a change of venue, account or mode;
  editing the keys rotates the epoch but is not counted.
- `liveBalanceSync` reports each balance read as agree/diverge/inconclusive
  against the balance the store held, after applying it exactly as before,
  and exposes `readStamp()`: the last confirming read, stamped when issued.
  A push that overtakes the read adds no confirmation. The first read after
  a private-stream gap is compared with the balance the trader saw, not
  skipped.
- The order gate hands every `verifyOrThrow` verdict to the observer, which
  cannot change it (a throw is rethrown outside the call stack).
- `onPrivateStreamGap` now passes `teardown` (an authenticated stream was
  lost), `aborted` (torn down before it authenticated) or `resume`; a
  teardown followed by a resume counts as one reconnect, and a switch drops
  a pending teardown. Switches count only while the owner runs live.
- Evidence lives in localStorage (`cachy_account_sync_shadow_v1`, last 200
  divergences and would-refuses). It is written shortly after a note, never
  inside the order gate's call, and at once on page hide. Read it in
  DevTools: `cachyAccountSyncShadow.report()`, `.records()` (every entry),
  `.markReviewed()`, `.clear()`.
- `report().criteriaMet` covers six criteria. Five are measured: trading
  days, switches, reconnects, activity, divergence rate. `activityDays` is a
  proxy: days on which a position or resting order appeared, went or changed
  between two agreeing reads — it cannot tell this app's order from one
  placed elsewhere. The sixth, `reviewed` ("every divergence explained,
  every would-refuse reviewed"), is the human step: read `.records()`,
  explain each divergence, then call `.markReviewed()`. A record that left
  the 200-entry ring before it was marked is counted in
  `unreviewed.lost` and keeps `reviewed` unmet until `.clear()` starts a
  new window — review before the ring turns over.

Known limits of the shadow step, to settle before enforcement:

- `modify` and `bulk` intents are counted as unclassified, not evaluated:
  telling a quantity-increasing modify or a widened stop apart needs the
  position it modifies (IDEA-0566, BUG-0567).
- A full page of resting orders (100) is inconclusive, never confirmed.
- Divergence is measured against the store as push and the existing panel
  reads keep it; whether enforcement needs the owner to also *apply* its
  reads (open orders have no periodic read besides this one) is a question
  the shadow evidence answers.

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
