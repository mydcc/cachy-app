---
id: FEAT-0991
title: Consistent wording, number formats and confirmations in the alert composer and automation desk
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0990]
---

# FEAT-0991 — Wording and formats of the alert composer and automation desk

Fifth of five UI/UX items from a review of the alert composer
(`AlertPanelView`) and the automation desk (`ControlCenterView`), after
FEAT-0990 (layout).

## Problem

- **Terms drift (m6).** The composer's reset button said "New rule" while its
  status line and the desk said "New alert"; German texts mixed "Alert" and
  "Alarm".
- **"Arm alert" while editing (m7).** The composer's main button reads "Arm
  alert" even when the trader is saving a change to an alarm that is already
  armed, and nothing shows that a draft differs from what is stored.
- **Numbers written with a point (m10).** PnL, fees, worst case, backtest
  figures and the distance to the last price used `toFixed`, so a German UI
  showed `1234.50` inside German sentences.
- **Confirmation buttons switch sides (m11).** Delete, stop and end questions
  put the action first; the live-grid questions put "Cancel" first.
- **Raw backticks in refusals.** 19 refusal texts wrap the field in Markdown
  backticks, which are shown as stray marks now that the field is a readable
  label (FEAT-0981).
- **Counts without a plural.** "Paused 1 signal bots", "Cancel 1 resting
  order(s)", "At most 1 steps".
- **Enhancements from the review.** The empty alarm list only pointed to the
  chart and the bell; the log button showed the ledger's size instead of what
  is new; start buttons of grids said only "Start" in every row, with no hint
  whether it runs on a live account; the composer's way to begin a new alarm
  looked like the templates.

## Proposal

1. One glossary (below), applied to both locales.
2. Saving an alarm that is already armed reads "Save changes" and reports
   "Changes saved." Saving a paused or spent alarm stores it armed, so its
   button keeps saying so ("Save and arm") — the label must not hide that a
   press arms (`alertPanel.svelte.ts` sets `enabled: true` for the draft).
3. The composer shows "Unsaved changes" next to its status when the draft
   differs from what was loaded or armed.
4. A fixed-places decimal formatter writes the digits from `Decimal` and takes
   only the separators from `Intl`, so money figures keep their precision.
   Used for PnL, grid risk and backtest figures, the editor's ATR and spacing
   hints and the distance to the last price.
5. Confirmation buttons are "Cancel", then the action, in every question.
6. Refusal texts name the field in quotation marks; counts use ICU plurals.
7. The empty alarm list offers "New alert"; the log button shows the firings
   since the log was last open (session-only, like the sidebar badge); a grid's
   start or arm button names the grid and "Live" or "Paper"; the composer's
   new-alarm button is primary and the templates and AI draft sit in their own
   group.

## Glossary

| Term (DE / EN) | Means | Used for |
|---|---|---|
| Alarm / alert | Only notifies; never places an order | Every list, button and message about an alarm. "Alert" is not used in German. |
| Bot / bot | An alarm's signal plus a paper order | Bot rows, bot editor |
| Grid / grid | A grid bot | Grid rows, grid editor |
| Regel / rule | The stored document behind an alarm or bot | Only where the kind is open: name field, "This rule means", refusals |
| Neuer Alarm / New alert | Starts a fresh alarm draft | Desk button, composer reset button, empty list |
| scharf schalten / arm | Switches a rule on | New alarms, and saving a paused or spent alarm |
| Änderungen speichern / Save changes | Stores an edit of an armed alarm | Composer main button while editing |

## Acceptance criteria

- [x] The composer's reset button and status line use the same term; no German
      text in alerts, automation or the chart's alert menu says "Alert"
- [x] Editing an armed alarm says "Save changes" and reports "Changes saved.";
      a paused or spent alarm says "Save and arm" and reports "Alarm armed."
- [x] A changed draft shows "Unsaved changes" in the composer; an unchanged one
      does not
- [x] PnL, grid risk, backtest and last-price distance follow the app's
      language, keep every digit, and never show `-0.00`
- [x] Every confirmation shows "Cancel" before the action
- [x] No refusal text contains a backtick
- [x] Counts in the listed texts are right for one and for several, in both
      languages
- [x] The empty alarm list has a "New alert" button; the log button shows the
      unread count and names it in its accessible name; a grid's start button
      names the grid and Live or Paper

## Out of scope

- Price figures (`toFixed()` without places in sentences): they keep the
  exchange's own precision and are not money totals
- The sidebar list (`BotsList`): its start buttons already carry the grid name
- A persistent "log last read" instant: it would be Class A metadata
  (`docs/adr/0001-local-first-boundary.md`)
- Plural forms for typed limits in the bot editor's read-back ("at most {count}
  positions"): the count is the trader's raw text, not a number

## Open questions

None.

## Links

- [FEAT-0990](FEAT-0990-alert-composer-and-desk-layout.md)
- `src/lib/i18n/formatDecimal.ts`
- `src/locales/i18n.alertPlurals.component.test.ts`
