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
- [ ] The same page says "Kill Switch ist aus". While it is on, no order opens.
- [ ] Confirmations are off for "Order aufgeben" and "Order stornieren".
- [ ] Bitunix is open in a second window or in its app, showing positions, TP/SL
      and open orders.

**Stay at the screen, with the Cachy tab open,** until the grid is stopped and
Bitunix shows no order and no position. Cachy sets stops only while its tab runs.
Move the stop by hand only in part C.

### Stopping, and the emergency exit

**Stopping:** "Stopp" → "Grid stoppen" in Cachy. It cancels the grid's orders
first and closes the position after that. Then check Bitunix: **no order and no
position within 30 seconds.** If Cachy says that closing was not completed, or
the grid stays on "Wird gestoppt", stop it once more. It does not retry by
itself.

**Emergency exit, any time:** stop the grid as above. If Cachy refuses, does not
react within 30 seconds or is not available, use Bitunix, in this order:

1. Cancel all of the grid's orders on the symbol. An order left there can open a
   new position after you closed.
2. Close the position.
3. Check that no order and no position is left.
4. Remove the block from part B, if it is set. Only then reload Cachy, and stop
   the grid there if it still runs.

**The position vanishes in the middle of a step, or the grid says
"Abgeschlossen":** a stop or the take-profit fired. Check that Bitunix shows
neither order nor position, and stop the grid if it still runs. Write down time
and price. That part has no result; it did not fail.

### Part A — the stop arrives within seconds

1. Automatisierung → "Grid-Bot erstellen". SOLUSDT, short (the case of BUG-1037),
   **"Feste Preise"** with a narrow range around the current price, the smallest
   budget Cachy accepts, a stop above the range, "Position beim Start eröffnen"
   off. Fixed prices matter: with "Relativ zum Start" the question in step 2 shows
   only a percentage.
2. "Live schalten". Write down the price at **"Börsen-Stop (Mark-Preis)"** from the
   question, then confirm.
3. Wait for the first fill and write down its time. **No fill after 10 minutes:**
   stop the grid and start again with a range closer to the price.
4. Watch the position on Bitunix. Write down when the stop appears.
   **Expected: within about 5 to 10 seconds.** Later than that but within 30 is a
   deviation to write down.
   **If there is none after 30 seconds: emergency exit. The test has failed.**
5. Check the stop on Bitunix: whole position, mark price, the price from step 2.
   One price step of difference is rounding.
6. If a second level fills within 5 minutes: the stop stays and covers the larger
   position. Otherwise go on.
7. Reload Cachy. The stop stays on Bitunix, and the grid is "Aktiv" again.
8. For part C, go on there now. Otherwise stop the grid.

### Part C — your own stop and take-profit stay

Continues after step A7, with the grid running and its stop on Bitunix. The
examples are for a short: its stop is above the price, its take-profit below.

1. On Bitunix, change the stop of the **whole position**: trigger mark price, a
   price between the current mark price and the grid's stop, with clear distance
   to the mark price. In the same place, set a take-profit well below the price.
2. Wait two minutes. Meanwhile switch between the tabs of the TP/SL list in Cachy.
   **Expected:** both prices on Bitunix stay as you set them, the grid's orders
   still rest, and the bot list says nothing about the stop.
   **If the stop jumps back to the grid's price, the test has failed.** The
   position is still protected by the grid's stop. Write it down and go to step 5.
3. Delete only the take-profit on Bitunix. Wait one minute. **Expected:** it stays
   gone, and your stop is still there. If Bitunix offers to delete only both
   together, skip this step and write that down.
4. Move the stop further away than the grid's. **Expected within 60 seconds:** it
   is back at the grid's price. The bot list says "SHORT-Stop in SOLUSDT: Das Grid
   hat den Stop auf der Börse von … auf … gesetzt. …" If it says instead "Auf der
   Börse fehlte der Stop. …", write that down, because it belongs to step 5.
   **If the stop is not back after 60 seconds, the test has failed.** Your wider
   stop still protects the position. Stop the grid after step 5.
5. One thing only Bitunix can answer: in Cachy press F12 → "Network" and filter
   for `action=pending`. Cachy reads the list about every 30 seconds. Open the
   newest `tpsl` request and its response. Write down whether the row of this stop
   has an `slQty`, and whether it is empty, 0 or a number. **Do not copy or
   photograph ids, signatures or headers.**
6. Stop the grid. The position's stop is gone as well.

### Part B — the stop does not arrive

Bitunix cannot be made to refuse a stop safely. Instead, the browser blocks the
stop requests. To the grid this looks like an exchange that does not take the
stop. Cancelling and closing use other paths and are not blocked.

**The position then really has no stop on the exchange.** Skip this part when the
market moves fast. Use the smallest size, and do not reload Cachy while the block
is on.

**Limits for both runs.** Write down the stop price from the question and the time
of the fill. End the run with the emergency exit

- as soon as the mark price reaches that stop price, or
- **90 seconds after the fill**, if the position has no stop and is still open.

**Set the block (Chrome):** in the Cachy tab press F12 → menu ⋮ → "More tools" →
"Request conditions" (older versions: "Network request blocking"). Turn blocking
on and add the pattern `*://*:*/api/tpsl*`. Leave DevTools open: closing it ends
the block.

First run, the stop comes back:

1. Create the grid as in part A. **Set the block, then "Live schalten".** No fill
   after 10 minutes: stop the grid, then remove the block.
2. After the fill, **expected within about 15 seconds** in the bot list:
   "SHORT-Position in SOLUSDT: kein Stop auf der Börse. Cachy versucht es weiter
   und eröffnet nichts Neues." For a moment it may add "Die Börse führt die
   Position noch nicht auf. …" and show no button.
   **No warning after 30 seconds:** look at Bitunix. With a stop there, the block
   did not work: stop the grid, the run has no result. Without a stop: emergency
   exit, the test has failed.
3. Watch for 20 seconds. Nothing is closed, and no new opening order appears on
   Bitunix.
4. Click "Jetzt schließen". The question names side, quantity, symbol and account.
   Cancel it with "Weiterlaufen lassen". Bitunix shows no new order. If you confirmed by
   mistake, the grid closes and ends: check Bitunix and go on with the second run.
5. Remove the block. **Expected: the stop is on Bitunix within about 10 seconds,
   and the warning disappears.** If not, use the emergency exit.
6. Stop the grid.

Second run, you close:

1. Start a new grid the same way, with the block set first. Wait for the warning.
2. "Jetzt schließen" → "Zum Marktpreis schließen".
3. **Expected:** exactly one market close on Bitunix, no order and no position
   left, and the grid ends as "Abgeschlossen". Cachy may also answer:
   - closing was not completed: check Bitunix, then stop the grid once more
   - the exchange could not be read, nothing was sent: try once more, then use the
     emergency exit
   - a stop rests by now, nothing was sent: the block did not work. Stop the grid,
     the run has no result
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

- [ ] A: the stop is on Bitunix within about 5 to 10 seconds of the first fill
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
