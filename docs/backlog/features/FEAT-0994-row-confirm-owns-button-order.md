---
id: FEAT-0994
title: Let RowConfirm own the order of its answer buttons
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: [FEAT-0991]
---

# FEAT-0994 — Let RowConfirm own the order of its answer buttons

Follow-up to the review of FEAT-0991 (finding 2 and the long-term note).

## Problem

FEAT-0991 put "Cancel" before the action in every confirmation. The review of
that PR still found two questions that kept the old order, because every
question builds its own buttons by hand: eight call sites, three markups
(`Button`, native `<button>` with local classes, Tailwind utility classes). The
order held only by convention, and the questions that close positions or stop
grids are exactly where a swapped order costs money: the first tab stop after
the question must never be the action.

## Proposal

`RowConfirm` takes the answer as props and renders the buttons itself:

- `cancelLabel`, `actionLabel`, `onaction`; optional `actionDisabled`,
  `actionTone` (`danger` default, `accent`), `cancelTestid`, `actionTestid`
- cancel is always first, the action second; cancel calls `oncancel`, the same
  handler Escape uses
- the required answer props are given together, or not at all (a type error
  otherwise; the runtime guard checks all three); a question with its own
  layout (`LiveGridConfirm`) keeps using
  children only
- `Button` gets an optional `testid` so the shared buttons keep their hooks

The simple questions move onto it: grid and bot delete, grid stop and end of an
orphaned grid in `BotsTab`, settle in `LiveGridUnsettled`, alert delete in
`AlertRow`, adopt in `AuthoringTab`, veto removal in `VetoSection` and the grid
stop in `BotsList`. Extra content that used to sit between the buttons (the
journal and held-fill controls of a grid delete) now comes before them, so the
answer is the last thing in the question.

## Acceptance criteria

- [x] `RowConfirm` renders cancel before the action, whatever the call site
      passes, and Escape and the cancel button both call `oncancel`
- [x] A disabled action stays disabled and does not fire
- [x] The eight simple questions render no answer buttons of their own
- [x] Existing hooks (`data-testid`) of the migrated buttons are unchanged
- [x] The order is asserted once on the component, so a new question cannot
      drift without a test failing

## Out of scope

- `LiveGridConfirm`: a full dialog with its own fields and a different focus
  rule
- The bot-kill question in the sidebar `BotsList` (`bot-kill-confirm`): it is
  a plain paragraph without `RowConfirm`'s focus and Escape behaviour; moving
  it would change how it takes focus, which is its own decision
- Visual comparison: the migrated buttons now share the `Button` look
  (`ghost` and `danger`, size `xs`). Not checked on screen.

## Open questions

None.

## Links

- [FEAT-0991](FEAT-0991-alert-composer-and-desk-wording.md)
- `src/components/shared/RowConfirm.svelte`
