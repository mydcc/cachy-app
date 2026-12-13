---
id: BUG-0954
title: "Open Bitunix position appears in History, Positions tab stays empty, older History trades missing"
type: bug
status: ready
branch: fix/positions-tab-and-history
priority: P1
area: exchange
created: "2026-12-13"
milestone: none
editions: ["community", "pro", "private"]
data_class: none
adr: none
depends_on: []
---

# Open Bitunix position shows in History; Positions tab empty; older trades missing

## Symptom

A live Bitunix position (opened directly on Bitunix web UI during
BUG-0579 protocol A, 2026-12-13) is misrepresented in Cachy in three
ways at once:

1. **History shows the still-open position's entry order as a trade:**
   Historie tab (filter „Letzte 30 Tage“) lists one entry —
   `SOLUSDT`, badge `UNBEKANNT VERKAUF`, `57.6`, qty `0.16`,
   `13.12., 18:44`, fee `0.0039` — while the position is open.
2. **Positionen tab shows `(0)`** and „Keine offenen Positionen“,
   although margin is used (`Verfügbar 148.54 USDT`, `Margin 0.93 USDT`
   — consistent with 0.16 SOL at ~57.6, 10x). Only after opening the
   chart view did the position reappear as an open position in the UI.
3. **All other historical trades are missing** from History — only the
   single entry above is shown, regardless of the „Alle“/30-day
   filters being available.

A trader relying on Cachy sees „no position, one unknown sell in
history“ for a position that is live and margined on the venue — the
inverse of the truth, on the money display itself.

## Evidence

*Demonstrated* — screenshot by the account holder, 2026-12-13 ~18:44
(dev.cachy.app, Bitunix live): Marktaktivität `Verfügbar 148.54 USDT /
Margin 0.93 USDT / Gesamt PnL 0 USDT`, tabs `Positionen (0)`,
`Orders (0)`, Historie active with the single `UNBEKANNT VERKAUF`
entry; Kontoguthaben field `149.442021`. Holder confirms the position
is still open on Bitunix and that opening the chart made it reappear
as open. Same session, wire proof (BUG-0579 Live evidence II): the
venue pushed `position OPEN` for this position on the private socket —
but the deployed app never subscribes (login-reply defect), so no
push can reach the store; whatever REST path should have populated
Positions apparently ran only on chart mount.

## Holder correction (2026-12-13)

- Point 1 is **not a defect**: History correctly listed the one short
  entry order that existed at that time. Only the unmapped type badge
  (`UNBEKANNT`) was wrong.
- Point 2 (position missing under Positionen) and point 3 (older trades
  missing) stand.

## Progress (branch `fix/positions-tab-and-history`)

- Point 2: fixed. Positions were REST-read only on mount, key/account
  change and WS push; the visible panel now also reconciles every 5 s.
- Badge: the history/pending mapping now falls back to `orderType`, the
  name in the venue's response table. Inferred from docs, not yet seen on
  the wire.
- Point 3: **open**. Venue docs: history reaches back 90 days at most
  (3 days for cancelled orders) and the request sends no `skip`. Age of
  the missing trades is unknown.

## State (2026-12-13)

The branch `fix/positions-tab-and-history` merged as #4956, which covers point 2
(REST reconciliation every 5 s). Point 3 and most acceptance criteria are still
open (see Progress and Acceptance criteria), so the item is **not** done.

The `in-progress` claim was dropped after that merge: a merged branch with a
live claim fails `npm run backlog:check:stale` for every open PR and stops other
agents from picking the item up. Whoever continues this starts from the
remaining criteria above, not from the branch.

## Cause

Unknown, three candidate mechanisms to separate in the fix (do not
conflate): (a) WS position pushes never arrive in the deployed build
(login defect — fixed by BUG-0579's PR, but REST polling alone should
still populate Positionen); (b) the REST position fetch is triggered
by chart mount instead of account data load, or its result is dropped
by a stale-snapshot/paper-mode guard; (c) the history query maps the
entry order (order CREATE/CLOSE pair from a market fill) into a trade
row with an unmapped side (`UNBEKANNT`), and its date/limit window
drops older trades. Which of these fire is to be proven per sub-defect
with a test each — a fix that only addresses (a) via WS will still
leave (b)/(c) for accounts where the socket is down.

## Fix

1. Reproduce each sub-defect with a failing test first (store/REST
   mapping level): open position from REST snapshot must land in
   Positionen without chart mount; history must not list an open
   position's entry order as a closed trade; history window must
   return the holder's older trades (or state its real limit in UI).
2. Fix the trigger/mapping the tests indict; keep WS and REST paths
   converging on the same store shape.
3. Human review before merge (money display path).

## Acceptance criteria

- [ ] Test: REST position snapshot populates Positionen (0 → 1) with
      no chart mount and no WS push
- [ ] Test: an open position's entry order does not appear in History
      as a trade; side is never rendered `UNBEKANNT` for a mapped fill
- [ ] History shows the account's older trades within the selected
      window (or the UI states the actual limit and the query matches
      it) — proven against recorded/fixture venue payloads
- [ ] Live re-check on dev after deploy: holder-opened Bitunix
      position appears in Positionen immediately, absent from History,
      older trades present
- [ ] Targeted tests green; human review before merge

## Out of scope

- The WS login/channel fixes themselves (BUG-0579 PR) — this item is
  about store/REST/history correctness with the socket down or up.
- The rejected bracket-order path (BUG-0953).

## Links

- BUG-0579 — Live evidence II (position OPEN frame observed on the
  wire while the deployed app showed nothing)
- BUG-0953 — Cachy bracket-order rejection found in the same session
- Screenshot 2026-12-13 18:44 (holder-provided, described verbatim
  under Evidence)
