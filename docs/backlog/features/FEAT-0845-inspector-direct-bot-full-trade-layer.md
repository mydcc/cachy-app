---
id: FEAT-0845
title: Create a bot in the inspector with the full condition tree and trade layer
type: feature
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0844]
parent: FEAT-0842
assignee: opencode
branch: feature/inspector-bot-layer
---

# FEAT-0845 — Trade section: a whole bot from the composer

Phase 2b of FEAT-0842.

## Problem

Since FEAT-0844, section ③ can turn a stored alert into a bot, but only with
side, size and stop. Exits, take-profit, firing policy and limits still mean
opening the desk's bot editor afterwards. And a bot cannot be made from the
rule on screen at all: a new draft has to be armed as an alert first, and the
desk's own create form can only express one price comparison — not the
condition tree, the veto or the evaluation mode the composer builds.

## Proposal

Section ③ carries the whole trade layer, reusing the desk's sections:
side, size basis, size, stop (as today), then `BotExitsEditor` (exits and
take-profit) and `BotFiringEditor` (firing policy and limits).

The press depends on what the draft is:

| Draft | Press | Result |
|---|---|---|
| stored, unchanged alert | "Turn into a bot" | `promoteAlertToBot` with the trade layer; the alert stays, the bot records it as its source |
| new draft | "Create a bot" | `createBotDraft` from the draft — full condition tree, veto, evaluation mode, notify settings; no alert is armed |
| stored alert with unsaved edits | "Create a bot" | as above, from what is on screen; the stored alert keeps its last armed version, and the section says so |
| drawing alert | none | unchanged from FEAT-0844: the bot would lose the line |

Both presses produce a disarmed bot. The form checks shared with the desk's
bot editor (stop required, size a plain decimal, exit values, partial-exit
fractions, whole-number counts) move into one helper both use.

`createBotDraft` gains `evaluation_mode`, `veto`, `trigger_methods`,
`valid_until_ms` and `note`; `promoteAlertToBot` gains the optional trade
layer, applied before the write and validated with it.

## Acceptance criteria

- [x] On a new or edited draft, section ③ creates a disarmed bot carrying the
      draft's full condition tree, veto, evaluation mode and notify settings.
- [x] Both presses carry exits, take-profit, firing policy and limits.
- [x] An incomplete or refused signal is not turned into a bot; the section
      says to fix section ① first.
- [x] An empty or non-decimal size is refused in the form, anchored to the
      size field, in both the section and the desk's bot editor.
- [x] The desk's bot editor keeps its behaviour (its tests stay green).
- [x] DE/EN locale parity; component tests cover each press.

## Out of scope

- Opening an existing bot in the inspector to edit it, and saving condition
  edits on a bot with an open position as a new derived version (phase 2c).
- The level badge switching to BOT while ③ is filled (phase 2c, with editing).
- Removing the desk's create form and promote popover (phase 5).

## Open questions

None.

## Links

- FEAT-0842, FEAT-0844
- `src/services/alertEngine/promoteAlert.ts`
- `src/components/alerts/bots/BotEditor.svelte`
