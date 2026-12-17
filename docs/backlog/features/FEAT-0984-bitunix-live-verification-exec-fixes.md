---
id: FEAT-0984
title: Live Bitunix verification for BUG-0971, BUG-0970, BUG-0953, and BUG-0969
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
agent_eligible: false
---

# FEAT-0984 — Live Bitunix verification for BUG-0971, BUG-0970, BUG-0953, and BUG-0969

## Problem

Fixes for `BUG-0971`, `BUG-0970`, `BUG-0953`, and `BUG-0969` are merged into
`develop` with unit/component coverage, but coding agents never place, modify,
or close live exchange orders. Without a tracked human smoke-test item, the
live Bitunix verification steps stay outside the backlog mirror and risk being
forgotten.

## Proposal

Run a single compact live Bitunix smoke-test sequence on a small position
(e.g. `SOLUSDT` with attached TP and SL) as the account holder, covering all
four fixes and two open wire-payload observations in one pass, then mark
`docs/TODO.md` `#38`–`#41` resolved (`✅`) and flip this item to `done`.

## Acceptance criteria

- [ ] **BUG-0953 (`TODO.md` #40 — Bracket market entry):** Place a small live
      Bitunix MARKET bracket order on a precision-2 symbol (`SOLUSDT` with SL
      and TP). Confirm Bitunix accepts the rounded order cleanly, or capture
      the sanitized `venueBody` + response and verify toast & alert banner show
      the concrete venue code/message (never literal `apiErrors.generic`)
- [ ] **BUG-0969 (`TODO.md` #41 — Chart TP/SL drag):** Drag the SL (or TP) line
      in `CandleChartView` and confirm Bitunix updates it cleanly (or surfaces
      the concrete venue error and `TP/SL drag update failed` warn log with
      `rawMessage`, `code`, and `orderIdSource`)
- [ ] **BUG-0971 (`TODO.md` #38 — Close-position dialog):** Execute a partial
      close (and/or 100 % close) via the Positions tab close dialog and confirm
      Bitunix accepts `tradeSide: "CLOSE"` + `positionId` + `reduceOnly: false`
      without error `30019`
- [ ] **BUG-0970 (`TODO.md` #39 — Account-wide Close All):** Trigger
      account-wide Close All (without symbol) with 1–2 small live positions open
      and confirm all positions close cleanly and `verifyFlat` confirms flat
      without `10002` or rate-limit errors
- [ ] **Wire observations (opportunistic during the run):** Note whether (a) a
      resting Bitunix close leg triggers any `modifyOrder` margin refusal after
      `reduceOnly: false`, and (b) live Bitunix `get_pending_orders` /
      `get_history_trades` responses include a `tradeSide` field (anonymized
      payload snippet if present, no keys/signatures)
- [ ] Mark `docs/TODO.md` entries `#38`–`#41` resolved (`✅`)

## Out of scope

- Any automated agent execution against live exchange accounts.
- Code changes (tracked in follow-up items if a live check uncovers a new gap).

## Open questions

None — ready for the account holder to execute on a live Bitunix account.

## Links

- `docs/TODO.md` (`#38`, `#39`, `#40`, `#41`)
- `BUG-0971` — Close-position dialog order rejected on Bitunix with 30019
- `BUG-0970` — Account-wide Close All without symbol fails on Bitunix
- `BUG-0953` — Bitunix bracket market order 10002/502 error surfacing
- `BUG-0969` — Chart TP/SL drag modify error surfacing and synthetic leg id refusal
