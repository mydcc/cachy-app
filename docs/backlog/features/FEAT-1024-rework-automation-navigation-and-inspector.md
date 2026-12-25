---
id: FEAT-1024
title: "Rework the navigation and inspector of the Automation window"
type: feature
status: idea
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# FEAT-1024 — Rework the navigation and inspector of the Automation window

Umbrella item. Children: [FEAT-1025](FEAT-1025-symbol-field-in-the-inspector.md),
[FEAT-1026](FEAT-1026-replace-native-dropdowns.md).

**Before any design or code: interview the owner.** The list below is what stood
out during a live test, not a complete review and not a specification.

## Problem

Reported 2026-12-25 while setting up a live grid (`1.6.0-beta.731`, German UI).
The trader does not know where they are or what the next button creates.

Navigation

- "New alert" is always at the top right, whatever tab is open.
- In the grid inspector a second "New alert" button leaves the grid form while
  the Grids tab stays selected.
- "Create bot" on the Bots tab opens the inspector as an alert ("ALERT",
  "Unnamed rule"). It becomes a bot only through section 3.
- With the bot form filled in, three competing buttons are visible: "New alert",
  "Create bot" and "Arm alert".
- The window header says `Live` while the inspector says `Grid · Paper`, without
  saying what each one refers to.

Grid inspector

- The direction options are too wordy ("Long (buy low, sell high)") and are cut
  off in the closed field.
- Two `?` buttons, in the inspector header and in the form, open the same help.
- With the Automation window maximised, that help opens behind it, so nothing
  seems to happen.
- Changing the symbol in the main form does not change the inspector's symbol.
  That is correct, but not visible: the inspector's ATR hint names no symbol, so
  LINKUSDT's ATR (0.02) was taken for a wrong SOLUSDT value (0.207). It also
  rounds to two decimals, which is coarse for a price near 8.
- The trend filter does not explain what it does or what to enter. "The close is
  at least" was followed by an empty field, and the trader entered a distance
  (0.3) where an absolute price is expected. A filter like that is always true.

Reported later the same day, with screenshots of the grid form

- The inspector scrolls inside the window. The grid form needs four screens, so
  it cannot be taken in at once, while most of the window width stays empty. The
  same applies on the Bots tab.
- Entries are lost when the window is closed; the trader has to type everything
  again.
- The window is ineffective, not intuitive and unfriendly (owner's verdict).
  Explanations are stacked line by line between the controls. Hint texts are
  fine; a UI concept that gives them a place is missing.

Reported while starting the grid live

- The window as a whole is so cluttered that the owner had trouble finding what
  to click next for the task at hand: two create buttons per screen area plus
  "New alert", several bot sections, a wide table and a warning banner.
- A freshly saved grid meant for live trading shows "Paper" and "Account
  unavailable" with a warning, before "Run live" was ever offered as the next
  step. "Run live" sits in the row's menu.
- The start dialog lists "Max loss per day: Not set" among the limits, but says
  that this blocks the start only after "Run live" is clicked.

- A stopped live grid leaves the sidebar while two unusable paper grids stay
  there; it can only be started again from the Automation window.

- "Run live" on a paper grid creates a second grid of the same name; paper and
  live copies sit side by side and the trader cannot tell which to use.

## Proposal

Open. The interview decides the structure; candidates raised by the owner:

- One create button that matches the open tab.
- The inspector states from the start what is being created: alert, bot or grid.
- One primary button per state.
- Optional: offer to take over the symbol of the main form.

## Money consequence

A trader who misreads paper and live, or enters a distance as a price, starts a
grid that behaves differently from what they intended.

## Acceptance criteria

- [ ] The interview is held and its decisions are recorded here
- [ ] Closing and reopening the window keeps an unsaved entry
- [ ] The form can be taken in without long scrolling on a wide window
- [ ] Every point under Problem is solved, moved to its own item or declined
- [ ] The inspector names the kind being created before the first input
- [ ] The trend filter says that it takes a price and shows the current one
- [ ] The ATR hint names symbol and timeframe
- [ ] The grid help opens in front of a maximised Automation window

## Out of scope

Rule evaluation, order placement and the limits for live grids.

## Open questions

All design decisions: see the interview note at the top.

## Links

- [FEAT-0909](FEAT-0909-alarm-editor-in-inspector.md) — alerts edited in the inspector; decide together
- `src/components/alerts/controlcenter/ControlCenterView.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
