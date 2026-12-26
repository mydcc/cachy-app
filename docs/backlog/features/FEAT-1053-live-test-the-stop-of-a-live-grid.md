---
id: FEAT-1053
title: Test by hand that a live grid's stop arrives, and what happens when it does not
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0031
depends_on: [BUG-1037, FEAT-1052, BUG-1039]
target_date: 2026-12-27
agent_eligible: false
---

# FEAT-1053 — Test by hand that a live grid's stop arrives, and what happens when it does not

**A manual test on a real account. Only the owner runs it.** No code is written
here. Button and field names are the German ones shown in Cachy.

## Problem

BUG-1037 (the stop came 105 seconds after the fill), FEAT-1052 (warning and
"Jetzt schließen") and BUG-1039 (the grid reset a stop moved by hand) are tested
only against a simulated exchange. Nobody has seen yet that Bitunix behaves the
same way.

## Proposal

Three parts. Part A comes first and can be done alone. Part C continues with the
position from part A. Part B needs a new grid and is the riskiest.

### Before you start

- [ ] Cachy runs a version that contains all three changes: **1.6.0-beta.735 or
      later**.
- [ ] Only one Cachy tab is open, and no other live grid runs.
- [ ] Bitunix is the active account, paper trading is off.
- [ ] On Bitunix: hedge mode, isolated margin for the symbol, and the leverage
      the grid will use.
- [ ] You hold no position and no order of your own on that symbol and side.
- [ ] Einstellungen → "Risiko & Kill Switch": "Live-Grids erlauben" is on, and
      Max. Hebel, Max. Verlust pro Tag, the automatic kill switch and both
      live-grid budgets are set, as low as the test allows.
- [ ] Cachy does not ask for a confirmation before each order.
- [ ] Bitunix is open in a second window, showing the position and its TP/SL.

**Stay at the screen** until the grid is stopped. Move the stop by hand only in
part C.

**Emergency exit, any time:** close the position on Bitunix by hand, then
"Grid stoppen" in Cachy.

### Part A — the stop arrives within seconds

1. Automatisierung → "Grid-Bot erstellen". SOLUSDT, short (the case of BUG-1037),
   "Relativ zum Start", the smallest budget Cachy accepts, a stop above the range,
   "Position beim Start eröffnen" off. Keep the range narrow so that a level fills
   soon.
2. "Live schalten". Write down the price at **"Börsen-Stop (Mark-Preis)"** from the
   question, then confirm.
3. Wait for the first fill. Write down its time.
4. Watch the position on Bitunix. Write down when the stop appears.
   **Expected: within about 5 seconds.**
   **If there is none after 30 seconds: set one by hand on Bitunix, then
   "Grid stoppen". The test has failed.**
5. Check the stop on Bitunix: whole position, mark price, the price from step 2.
   With a relative range, the price follows from the start price.
6. Let a second level fill, if it happens soon. The stop stays and covers the
   larger position.
7. Reload Cachy. The stop stays on Bitunix, and the grid is "Aktiv" again.
8. For part C, go on there now. Otherwise: "Grid stoppen". On Bitunix, the grid's orders and the position are gone.
   Cachy may first say that closing was not completed; that should settle within
   seconds. Bitunix is what counts.

### Part C — your own stop and take-profit stay

Continues after step A7, with the grid running and its stop on Bitunix. The
examples are for a short: its stop is above the price, its take-profit below.

1. On Bitunix, change the stop of the **whole position**: trigger mark price, a
   price between the current price and the grid's stop, far enough away not to
   trigger. In the same place, set a take-profit well below the price.
2. Wait two minutes. Meanwhile switch between the tabs of the TP/SL list in Cachy.
   **Expected:** both prices on Bitunix stay as you set them, the grid's orders
   still rest, and the bot list says nothing about the stop.
   **If the stop jumps back to the grid's price, the test has failed.** The
   position is still protected by the grid's stop. Write it down and go to step 5.
3. Delete the take-profit on Bitunix. Wait one minute. **Expected:** it stays gone,
   and your stop is still there.
4. Move the stop further away than the grid's. **Expected within about 40 seconds:**
   it is back at the grid's price, and the bot list says "SHORT-Stop in SOLUSDT: Das
   Grid hat den Stop auf der Börse von … auf … gesetzt."
5. One thing only Bitunix can answer: in Cachy press F12 → "Network", filter for
   `tpsl`, open the TP/SL list, and look at the response of the newest request.
   Write down whether the row of this stop has an `slQty`, and whether it is
   empty, 0 or a number. **Do not copy ids or signatures.**
6. "Grid stoppen". On Bitunix, the orders, the position and its stop are gone.

### Part B — the stop does not arrive

Bitunix cannot be made to refuse a stop safely. Instead, the browser blocks the
stop requests. To the grid this looks like an exchange that does not take the
stop. Closing uses another path and is not blocked.

**The position then really has no stop on the exchange.** Use the smallest size,
stay at the screen, and keep the Cachy tab open. Do not reload Cachy while the
block is on. Skip this part when the market moves fast.

**Set the block (Chrome):** in the Cachy tab press F12 → menu ⋮ → "More tools" →
"Request conditions" (older versions: "Network request blocking"). Turn blocking
on and add the pattern `*://*:*/api/tpsl*`. Leave DevTools open: closing it ends
the block.

First run, the stop comes back:

1. Start the grid as in part A. Set the block **before** the first fill.
2. Wait for the fill. **Expected within about 15 seconds** in the bot list:
   "SHORT-Position in SOLUSDT: kein Stop auf der Börse. Cachy versucht es weiter
   und eröffnet nichts Neues."
3. Wait 30 seconds. Nothing is closed, and no new opening order appears on Bitunix.
4. Click "Jetzt schließen". The question names side, quantity, symbol and account.
   Cancel it. Bitunix shows no new order.
5. Remove the block. **Expected: the stop is on Bitunix within seconds, and the
   warning disappears.** If not, use the emergency exit.
6. "Grid stoppen".

Second run, you close:

1. Start again, set the block before the first fill, wait for the warning.
2. "Jetzt schließen" → "Zum Marktpreis schließen".
3. **Expected:** exactly one market close on Bitunix, the position is gone, and
   the grid ends as "Abgeschlossen". Cachy may first say that closing was not
   completed.
4. **Remove the block.** Otherwise Cachy cannot set any TP/SL from this tab.

### What to note

For every step that differs: time, what Bitunix showed, what Cachy showed, and a
screenshot of both. In part A always the two times from steps 3 and 4.

| Step | Time | Bitunix | Cachy | As expected? |
| --- | --- | --- | --- | --- |
| A3 first fill | | | | |
| A4 stop appears | | | | |
| C2 own stop and take-profit stay | | | | |
| C4 wider stop comes back | | | | |
| C5 `slQty` in the response | | | | |
| B1 warning appears | | | | |
| B1 stop after unblocking | | | | |
| B2 market close | | | | |

## Acceptance criteria

- [ ] A: the stop is on Bitunix within about 5 seconds of the first fill
- [ ] A: it covers the whole position, on the mark price, at the announced price
- [ ] A: it is still there after a second fill (if one came) and after a reload
- [ ] A: stopping the grid leaves neither orders nor a position
- [ ] C: a closer stop and a take-profit set by hand are unchanged after two minutes
- [ ] C: a deleted take-profit stays gone, a wider stop is restored and named
- [ ] C: it is written down whether Bitunix sends an `slQty` for a whole-position stop
- [ ] B: the warning appears, nothing new opens and nothing closes unasked
- [ ] B: once requests get through again, the stop is set and the warning is gone
- [ ] B: "Jetzt schließen" sends exactly one close and ends the grid
- [ ] Every deviation has its own backlog item

## Out of scope

- A closer stop on the last price, or for part of the position. Tested only
  against the simulated exchange.
- A refusal by Bitunix itself. Tested only against the simulated exchange.
- A neutral grid holding both sides. Also tested only there.

## Links

- [BUG-1037](../bugs/BUG-1037-live-grid-position-gets-its-venue-stop-late.md)
- [FEAT-1052](FEAT-1052-warn-and-offer-close-when-the-venue-refuses-a-grids-stop.md)
- [BUG-1039](../bugs/BUG-1039-live-grid-silently-resets-a-manually-set-stop.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md), decisions 5 and 8
