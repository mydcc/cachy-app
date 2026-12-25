---
id: FEAT-0984
title: Live Bitunix verification for BUG-0971, BUG-0970, BUG-0953, and BUG-0969
type: feature
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: [FEAT-0985, BUG-0983, FEAT-0986, BUG-0979, FEAT-0988, FEAT-0989]
agent_eligible: false
---

# FEAT-0984 — Live Bitunix verification for BUG-0971, BUG-0970, BUG-0953, and BUG-0969

## Problem

Fixes for `BUG-0971`, `BUG-0970`, `BUG-0953`, and `BUG-0969` are merged into
`develop` with unit/component coverage, and follow-up hardening (`FEAT-0985`,
`BUG-0983`, `FEAT-0986`, `BUG-0979`, `FEAT-0988`, plus `FEAT-0989`'s fixture
README destination — which transitively follows compile-time-only `FEAT-0987`)
updates the exact error, modal, confirmation, codec, and envelope surfaces under
test. Coding agents never place, modify, or close live exchange orders. Without
a tracked human smoke-test item sequenced after those hardening PRs, the live
Bitunix checks could either be forgotten or executed against an outdated build.

## Proposal

Once all `depends_on` items (`FEAT-0985`, `BUG-0983`, `FEAT-0986`, `BUG-0979`,
`FEAT-0988`, `FEAT-0989`) are merged into `develop`, run a single compact live
Bitunix smoke-test sequence as the account holder on a small test position,
covering all four fixes plus `BUG-0983`'s modal edit path in an executable
order (entry -> chart TP/SL drag + modal TP/SL edit -> partial + 100 % dialog
close -> fresh 1-2 small positions hydrated in cache -> re-confirm blast-radius
guard -> account-wide Close All -> mandatory active flatten + end-state flat
check) plus two opportunistic wire-payload observations, record the tested full
commit SHA and outcome in a `## Resolution` section appended to this file, mark
`docs/TODO.md` `#38`–`#41` resolved (`✅`), and flip this item to `done`.

### Safety preconditions & redaction rules

- **Blast-radius guard & account exclusivity:** Before starting — and again
  **directly before Step 4 (account-wide Close All)** — confirm the Bitunix
  test account holds **zero unrelated open positions** and that no bots, live
  grids, or second devices are placing orders on the same account during the
  run (account-wide Close All closes every open position on the account).
- **Test sizing (mandatory cap):** Use minimum viable contract size with
  notional **<= $25** and **1–2x** leverage. Record the actual symbol(s),
  notional, and leverage used in `## Resolution`.
- **Build & evidence recording:** Append a `## Resolution` section to this
  file (`FEAT-0984`) containing the full 40-char commit SHA
  (`git rev-parse HEAD`, plus deployed build version if applicable), UTC date,
  tested symbol(s)/notional/leverage, and per-step pass/fail/skipped notes,
  and add a brief status line with date + SHA to `docs/TODO.md` `#38`–`#41`.
- **Redaction scope for any captured payload:** Never commit raw account
  traffic. Before sharing or committing any snippet (only to
  `src/services/exchange/__fixtures__/bitunix/rest/` per `FEAT-0989` and
  `bitget/rest/README.md`), strip all credentials, API keys, signatures,
  `userId`, `orderId`, `positionId`, `clientId`, account balances,
  quantities/sizes, margin/PnL values, and personal trade prices/timestamps
  (prefer empty-list envelopes or field-name-only notes in `README.md`).

## Acceptance criteria

- [x] **Preconditions recorded:** Zero unrelated open positions and exclusive
      account use (no active bots/grids/second device) confirmed on the Bitunix
      account; test sizing strictly <= $25 notional at 1–2x leverage; full
      40-char commit SHA, UTC date, and actual symbol/notional/leverage
      recorded in `## Resolution`
- [x] **Step 1 — BUG-0953 (`TODO.md` #40, Bracket market entry):** Place a
      small live Bitunix MARKET bracket order on a precision-2 symbol
      (`SOLUSDT` with attached SL and TP). Confirm Bitunix accepts the rounded
      order cleanly. **Failure branch:** if rejected, capture the redacted
      `venueBody` + response and verify toast & alert banner show the concrete
      venue code/message (never literal `apiErrors.generic`), note the failure
      in `## Resolution`, mark Steps 2–3 explicitly as `skipped` (never
      `passed`; keep their sub-checks and corresponding TODO entries unticked
      until re-run, unless a non-bug sizing error is corrected and retried
      once), and proceed either to Step 4 (opening fresh small positions) or
      directly to Step 5 (abort)
- [x] **Step 2 — BUG-0969 & BUG-0983 (`TODO.md` #41, Chart TP/SL drag + Modal
      edit):** On the open position from Step 1, (a) drag the SL (or TP) line
      in `CandleChartView` and confirm Bitunix updates it cleanly — or, if
      rejected, surfaces the concrete venue error (never literal
      `apiErrors.generic`) and logs `TP/SL drag update failed` with
      `rawMessage`, `code`, and `orderIdSource`; and (b) open `TpSlEditModal`,
      nudge SL or TP by 1 tick, click Save (confirming the `modify-order`
      confirmation dialog if enabled, or observing immediate dispatch if
      disabled), and confirm Bitunix updates it cleanly (or surfaces concrete
      formatted errors on rejection; an unresolvable-ID local refusal counts as
      a failure)
- [x] **Step 3 — BUG-0971 (`TODO.md` #38, Close-position dialog):** On the open
      position from Step 1, execute **both** a partial close **and** a 100 %
      close via the Positions tab close dialog and confirm Bitunix accepts
      `tradeSide: "CLOSE"` + `positionId` + `reduceOnly: false` without error
      `30019`. *(For one-way accounts BUG-1001 superseded this shape with the
      opposite side + `reduceOnly: true`; the checked box and Resolution record
      the one-way shape verified live 2026-12-18.)* **Failure branch:** record the partial-close and 100 %-close
      outcomes separately in `## Resolution`; if the partial close fails, mark
      the partial sub-check `failed` (a subsequent 100 %-close success does
      **not** pass the partial sub-check), then either attempt the 100 % close
      (recording its outcome separately) or abort directly to Step 5, and
      confirm the position is 100 % flat before entering Step 4 so no residual
      position contaminates Step 4's count
- [x] **Step 4 — BUG-0970 & FEAT-0986 (`TODO.md` #39, Account-wide Close All):**
      Open 1–2 small fresh live positions (across distinct symbols to exercise
      sequential pacing), **re-confirm zero unrelated open positions**, wait
      until the new position(s) are hydrated and visible in Cachy's Positions
      tab (non-empty local cache), then trigger account-wide Close All (without
      symbol). Record the verbatim confirmation dialog text in `## Resolution`
      and verify it displays the cached count and notional **plus** the live
      exchange reconciliation note (`FEAT-0986` — if the fallback verify-only
      message `closeAllConfirmVerifyMessage` appears instead, the `FEAT-0986`
      sub-check is **not** met: cancel the dialog, wait/re-sync until the cache
      is hydrated, and re-trigger Close All). Then confirm all positions close
      cleanly and `verifyFlat` confirms flat without `10002` or rate-limit
      errors. **Failure branch:** if any failure occurs, verify the toast
      surfaces the concrete venue/gate reason instead of only
      `"Close-All fehlgeschlagen für: all"`, then proceed directly to Step 5
- [x] **Step 5 — Active flatten & end-state safety check (mandatory, even on
      failure/abort):** If any test position, resting order, or TP/SL plan
      remains open after failure or abort, actively close/cancel it directly on
      Bitunix; then confirm directly on Bitunix that the account is 100 % flat
      with zero stray resting orders or TP/SL plans left open
- [x] **Step 6 — Wire observations (opportunistic during the run):** Record in
      `src/services/exchange/__fixtures__/bitunix/rest/README.md` (created by
      `FEAT-0989`, strictly following the redaction rules above) an explicit
      `observed: <details>` or `not observed: <reason>` entry for both: (a)
      whether modifying a resting Bitunix close leg triggers any `modifyOrder`
      margin refusal after `reduceOnly: false`, and (b) whether live Bitunix
      `get_pending_orders` / `get_history_trades` responses include a
      `tradeSide` field
- [x] Record the outcome in `## Resolution` of this file (marking any unrun
      sub-step `skipped`, never `passed`) and mark `docs/TODO.md` entries
      `#38`–`#41` resolved (`✅`) only for sub-checks that passed

## Out of scope

- Any automated agent execution against live exchange accounts.
- Code changes (tracked in follow-up items if a live check uncovers a new gap).

## Open questions

None — ready for the account holder once `FEAT-0985`, `BUG-0983`, `FEAT-0986`,
`BUG-0979`, `FEAT-0988`, and `FEAT-0989` are merged.

## Links

- `docs/TODO.md` (`#38`, `#39`, `#40`, `#41`)
- `BUG-0971` — Close-position dialog order rejected on Bitunix with 30019
- `BUG-0970` — Account-wide Close All without symbol fails on Bitunix
- `BUG-0953` — Bitunix bracket market order 10002/502 error surfacing
- `BUG-0969` — Chart TP/SL drag modify error surfacing and synthetic leg id refusal
- `FEAT-0985`, `BUG-0983`, `FEAT-0986`, `BUG-0979`, `FEAT-0987`, `FEAT-0988`, `FEAT-0989`

## Resolution

Live runs by the account holder on 2026-12-18 (agent observed only).
The **beta-723 re-test** ran `dev.cachy.app` build `1797619424022`,
full commit `ac241a7f03bf1f941b59f5c3f3a6f205cdb2435a`
(`1.6.0-beta.723`); an **earlier same-day run** supplied the Step 4
Close All result and its build/commit was not recorded. Symbol
SOLUSDT, short, one-way, isolated, 2x. No venue identifiers, balances
or prices are recorded here (redaction rules above).

**Preconditions (not recorded):** the actual notional (only "within
the ≤$25 cap" is recalled, not the exact figure), the zero-unrelated-
positions confirmation, exclusive account use, and the Step 4
re-confirmation were not separately recorded. The `Preconditions`
checkbox above stays unticked for that reason. Per-step outcome:

- **Step 1 (bracket entry, TODO #40): passed.** Bitunix accepted the
  small MARKET bracket entry with attached TP/SL (beta-723 re-test).
- **Step 2 (chart drag + modal edit, TODO #41): failed.**
  - *2a chart drag (beta-723):* dragging the TP and SL lines in the
    chart window failed with an error toast. The Cachy audit log
    records `modify` attempts against `/api/tpsl` as failed with
    `BitunixApiError` / the literal `apiErrors.generic`; the toast text
    and warn log were not captured. Tracked as BUG-1003.
  - *2b modal edit:* in the earlier same-day run the account holder
    reported that `TpSlEditModal` prefilled wrong trigger values and
    that editing one leg appeared to change both. The beta-723 re-test
    did not capture a modal edit attempt, its prefilled values, or its
    save outcome; tracked as BUG-1002.
  TODO #41 stays open.
- **Step 3 (close dialog, TODO #38): passed, with the BUG-1001 shape.**
  Both a partial close and a 100 % close through the dialog were
  accepted on the one-way account (beta-723 re-test). The payload was
  the mode-aware shape from BUG-1001 (opposite side, `reduceOnly: true`,
  `tradeSide: "CLOSE"`, `positionId`) — not the `reduceOnly: false`
  hedge shape named in the Step 3 text above, which BUG-1001 superseded
  for one-way accounts. Bitunix Trade History shows the opening fill and
  the two closing fills; the Order History tab showed "No Data" for
  filled orders.
- **Step 4 (account-wide Close All, TODO #39): close passed, sub-checks
  skipped.** In the earlier same-day run (build not recorded),
  account-wide Close All closed the test position cleanly and the
  account verified flat, with no `10002`. That run opened one test
  position, not the 1–2 positions across distinct symbols described in
  the step. The verbatim confirmation-dialog text, the cache-hydration
  / `FEAT-0986` fallback-message sub-check, and any rate-limit check
  were not recorded, so those sub-checks are `skipped`, not `passed`.
- **Step 5 (flat end state): partially verified, box unticked.**
  Bitunix showed 0 positions, 0 open orders and 0 used margin after the
  beta-723 run; zero stray TP/SL plans were not separately checked.
- **Step 6 (wire observations): not observed.** (a) No `modifyOrder`
  margin refusal was observed as such; the beta-723 modify failures
  were chart drags and surfaced only the generic message (BUG-1003),
  and the toast/log were not captured. (b) No REST payload was inspected
  for a `tradeSide` field; the venue UI shows fills without that field.
  Recorded in `src/services/exchange/__fixtures__/bitunix/rest/README.md`.

This item stays `ready`: Step 2 failed, Step 4 sub-checks and Step 5's
TP/SL-plan check were skipped, and the preconditions were not recorded.
It flips to `done` only after BUG-1002/BUG-1003 land and the account
holder re-runs Step 2 plus the skipped Step 4 readings and Step 5 check.

### Run of 2026-12-25 (account holder; agent guided from screenshots)

`dev.cachy.app`, `1.6.0-beta.731` (app version as reported; release commit
`325839693`, deployed build not hashed). SOLUSDT and LINKUSDT, long, one-way,
isolated, 2x. No bots, no other positions or devices (confirmed by the trader).
Notional about 224 USDT (SOL) and 13 USDT (LINK): the SOL size exceeds the
25 USDT cap by the trader's own decision, so the Preconditions box stays open.

- **Step 2: passed.** Dragging TP and SL in the chart changed both values
  without error. Editing through the TP/SL modal worked (trader report); the
  other leg stayed unchanged.
- **Step 4: passed.** Two symbols. Dialog: "This closes 2 cached position(s)
  with a total notional of … USDT at market, and checks the exchange live to
  close any additional open positions on this account. This cannot be undone."
  Closed one after the other, no `10002`, no rate-limit error (see FEAT-1015).
- **Step 5: passed.** Positions, open orders and used margin zero in Cachy and
  on Bitunix; pending TP/SL list in Cachy empty.
- **Step 6: observed.** (a) No modify refusal seen. (b) `get_history_trades`
  (via `/api/sync`) carries no `tradeSide`; `side` and `reduceOnly` are present.
  `get_pending_orders` not observed: no resting order during the run.

Found on the way: BUG-1014, BUG-1016, BUG-1017, BUG-1018.

### Repeat run within the cap, 2026-12-25

Same build session as above (commit `325839693c3a697bd4f955166287ac138b0847e5`,
`1.6.0-beta.731`; not re-read). SOLUSDT 0.12 and LINKUSDT 1.01, long, 2x,
isolated, one-way; total notional 15.54 USDT. Positions and orders were zero at
the start (screenshot); no bots or second device, as confirmed for the run above.

- **Bracket entries: passed**, both symbols, stop and target attached.
- **Step 2: passed.** Chart drag and modal edit changed TP/SL.
- **Close All: passed.** LINK was closed by its stop while the confirmation
  dialog was open (trader report); "Yes" closed SOL and the toast reported one
  position closed, no error. The two-symbol case is covered by the run above.
  See BUG-1023 for the outdated dialog.
- **Step 5: passed.** 0 positions, 0 orders, 0 margin in Cachy.
- **Preconditions: met by this run** (within the cap, zero positions at the
  start, exclusive use, full SHA), which supersedes the open box noted above and
  in the earlier sections.
