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
depends_on: [FEAT-0985, BUG-0983, FEAT-0986, FEAT-0988]
agent_eligible: false
---

# FEAT-0984 — Live Bitunix verification for BUG-0971, BUG-0970, BUG-0953, and BUG-0969

## Problem

Fixes for `BUG-0971`, `BUG-0970`, `BUG-0953`, and `BUG-0969` are merged into
`develop` with unit/component coverage, and follow-up hardening (`FEAT-0985`,
`BUG-0983`, `FEAT-0986`, `FEAT-0988`) updates the exact error, confirmation, and
envelope surfaces under test. Coding agents never place, modify, or close live
exchange orders. Without a tracked human smoke-test item sequenced after those
hardening PRs, the live Bitunix checks could either be forgotten or executed
against an outdated build.

## Proposal

Once `FEAT-0985`, `BUG-0983`, `FEAT-0986`, and `FEAT-0988` are merged into
`develop`, run a single compact live Bitunix smoke-test sequence as the account
holder on a small test position, covering all four fixes in an executable order
(entry -> chart TP/SL drag -> partial + 100 % dialog close -> fresh 1-2 small
positions -> account-wide Close All -> mandatory end-state flat check) plus two
opportunistic wire-payload observations, record the tested build SHA and outcome,
mark `docs/TODO.md` `#38`–`#41` resolved (`✅`), and flip this item to `done`.

### Safety preconditions & redaction rules

- **Blast-radius guard:** Before starting, confirm the Bitunix test account
  holds **zero unrelated open positions** (account-wide Close All closes every
  open position on the account).
- **Test sizing:** Use minimum viable contract size (e.g. notional <= $25,
  low leverage 1–2x).
- **Build & evidence recording:** Record the tested commit SHA
  (`git rev-parse --short HEAD` / deployed build) and date in the resolution
  notes of `FEAT-0984` and `docs/TODO.md` `#38`–`#41`.
- **Redaction scope for any captured payload:** Never commit raw account
  traffic. Before sharing or committing any snippet (only to
  `src/services/exchange/__fixtures__/bitunix/rest/` per `FEAT-0989` and
  `bitget/rest/README.md`), strip all credentials, API keys, signatures,
  `userId`, `orderId`, `positionId`, `clientId`, account balances, and personal
  trade prices/timestamps (prefer empty-list envelopes or field-name-only notes
  in `README.md`).

## Acceptance criteria

- [ ] **Preconditions recorded:** Zero unrelated open positions confirmed on
      the Bitunix account; minimum test sizing used; tested build SHA and date
      recorded with results
- [ ] **Step 1 — BUG-0953 (`TODO.md` #40, Bracket market entry):** Place a
      small live Bitunix MARKET bracket order on a precision-2 symbol
      (`SOLUSDT` with attached SL and TP). Confirm Bitunix accepts the rounded
      order cleanly, or capture the redacted `venueBody` + response and verify
      toast & alert banner show the concrete venue code/message (never literal
      `apiErrors.generic`)
- [ ] **Step 2 — BUG-0969 (`TODO.md` #41, Chart TP/SL drag):** On the open
      position from Step 1, drag the SL (or TP) line in `CandleChartView`
      (keeping `TpSlEditModal` available for comparison) and confirm Bitunix
      updates it cleanly — or, if rejected, surfaces the concrete venue error
      (never literal `apiErrors.generic`) and logs `TP/SL drag update failed`
      with `rawMessage`, `code`, and `orderIdSource`
- [ ] **Step 3 — BUG-0971 (`TODO.md` #38, Close-position dialog):** On the open
      position from Step 1, execute **both** a partial close **and** a 100 %
      close via the Positions tab close dialog and confirm Bitunix accepts
      `tradeSide: "CLOSE"` + `positionId` + `reduceOnly: false` without error
      `30019`
- [ ] **Step 4 — BUG-0970 (`TODO.md` #39, Account-wide Close All):** Open 1–2
      small fresh live positions (across distinct symbols to exercise
      sequential pacing), trigger account-wide Close All (without symbol),
      verify the confirmation dialog reflects live exchange reconciliation
      (`FEAT-0986`), and confirm all positions close cleanly and `verifyFlat`
      confirms flat without `10002` or rate-limit errors. If any failure
      occurs, verify the toast surfaces the concrete venue/gate reason instead
      of only `"Close-All fehlgeschlagen für: all"`
- [ ] **Step 5 — End-state safety check (mandatory, even on failure/abort):**
      Confirm on Bitunix directly that the account is completely flat with zero
      stray resting orders or TP/SL plans left open
- [ ] **Step 6 — Wire observations (opportunistic during the run):** Note in
      `src/services/exchange/__fixtures__/bitunix/rest/README.md` (or this
      item's close note, strictly redacted) whether (a) modifying a resting
      Bitunix close leg triggers any `modifyOrder` margin refusal after
      `reduceOnly: false`, and (b) live Bitunix `get_pending_orders` /
      `get_history_trades` responses include a `tradeSide` field
- [ ] Mark `docs/TODO.md` entries `#38`–`#41` resolved (`✅`)

## Out of scope

- Any automated agent execution against live exchange accounts.
- Code changes (tracked in follow-up items if a live check uncovers a new gap).

## Open questions

None — ready for the account holder once `FEAT-0985`, `BUG-0983`, `FEAT-0986`,
and `FEAT-0988` are merged.

## Links

- `docs/TODO.md` (`#38`, `#39`, `#40`, `#41`)
- `BUG-0971` — Close-position dialog order rejected on Bitunix with 30019
- `BUG-0970` — Account-wide Close All without symbol fails on Bitunix
- `BUG-0953` — Bitunix bracket market order 10002/502 error surfacing
- `BUG-0969` — Chart TP/SL drag modify error surfacing and synthetic leg id refusal
- `FEAT-0985`, `BUG-0983`, `FEAT-0986`, `FEAT-0988`, `FEAT-0989`
