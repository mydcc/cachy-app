---
id: BUG-0928
title: Opening a stored bot that has exits throws while the inspector mounts its Trade section
type: bug
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: fix/bot-inspector-exits-clone
---

# BUG-0928 — Opening a stored bot that has exits throws while the inspector mounts its Trade section

## Symptom

A trader opens a stored bot that carries at least one exit condition. The
inspector's Trade section (③) throws `DataCloneError: [object Array] could not
be cloned` while it mounts. The bot's order, stop, exits and limits cannot be
viewed or edited. Since #4682 retired the desk's bot form, the inspector is the
only place to edit a bot. Saving a bot that has exits reloads it into the
inspector, so the section fails right after that save as well.

## Evidence

**Demonstrated** in a component test, not observed in a running build.
`TradeSection.component.test.ts` sets `alertPanelState.botSnapshot` the same
way `loadForEdit` does: a `structuredClone` of the stored rule assigned to the
store field. With any `exits` in that rule, mounting the section throws:

```
DataCloneError: [object Array] could not be cloned.
 ❯ tradeFormOf src/components/alerts/bots/botTradeForm.ts:247
     exits: bot.exits ? structuredClone(bot.exits) : undefined,
 ❯ TradeSection src/components/alerts/inspector/TradeSection.svelte:108
```

No test opened a bot with exits in the inspector: the exit cases lived in the
desk's `BotEditor.component.test.ts`, which #4682 deleted. That deletion also
removed the BUG-0832 guards. This item restores them, and restoring them is
how the defect was found.

## Cause

`alertPanelState.botSnapshot` was declared as deep `$state` (#4661, FEAT-0846).
Reading it returns a Svelte proxy, and `structuredClone` throws on proxies.
`tradeFormOf` clones `bot.exits`, so a bot without exits never reached the
throwing call.

## Fix

Declare `botSnapshot` as `$state.raw`. It is the conflict snapshot "exactly as
it was read": code only ever replaces it and never edits it in place, so the
field needs no deep reactivity. Readers now get the plain object, and
the `editingBot` getter, which only checks for presence, still updates on
reassignment.

## Acceptance criteria

- [x] A stored bot with a mark-price exit and a coarser-timeframe exit opens in
      the inspector. Adding a row and saving keeps both exits byte-identical
      (BUG-0832).
- [x] Such a row renders read-only, as a sentence with its remove button, and
      removing it removes only that row (BUG-0832).
- [x] Each of those tests goes red when `botSnapshot` is deep `$state` again,
      and when any of the three BUG-0832 representability checks is reverted.

## Out of scope

- Other `structuredClone` calls on store state. None reads `botSnapshot`.
- `gridSnapshot` (`alertPanel.svelte.ts`) is still deep `$state`. Nothing
  passes it to `structuredClone` today, so it is not a defect, but a future
  `structuredClone(gridSnapshot)` would repeat this bug.

## Links

- Introduced by #4661 (FEAT-0846). The BUG-0832 guards were lost in #4682.
- BUG-0832, FEAT-0927
