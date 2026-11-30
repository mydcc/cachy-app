---
id: FEAT-0844
title: Turn an alert into a bot from the inspector's Trade section
type: feature
status: done
shipped: unreleased
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: A
adr: none
depends_on: [FEAT-0843]
parent: FEAT-0842
assignee: opencode
branch: feature/inspector-trade-layer
---

# FEAT-0844 — Trade section: turn an alert into a bot

Phase 2a of FEAT-0842.

## Problem

Since FEAT-0843 the composer shows section ③ Trade, but on an alert it is
only a sentence and a link to the desk. Turning the open alert into a bot
still means leaving the composer, finding the alert again in the desk's
promote popover and picking it from a dropdown of every alert.

## Proposal

Section ③ on an alert offers the order a bot would add — side, size basis,
size, stop distance — and a "Turn into a bot" button that calls the existing
`promoteAlertToBot` on the open alert. The alert stays as it is; the bot is
written beside it, disarmed, exactly as the desk's promote path does.

The button is only live when the promotion would use what the trader sees:

- a new, never-armed draft has no stored alert to promote — the section says
  to arm it first;
- a stored alert with unsaved edits would be promoted as last armed — the
  section says to arm the edits first;
- a drawing alert would lose its line (the bot gets a new id the drawing
  ledger does not know) — the section says so and offers nothing.

## Acceptance criteria

- [x] On a stored, unchanged alert, section ③ creates a disarmed bot from
      side, size basis, size and stop, and says so; the alert is unchanged.
- [x] A missing stop, a core refusal or a vanished alert is reported in the
      section, naming the field where the core names one.
- [x] New drafts, edited drafts and drawing alerts cannot be promoted, and
      the section says why in visible text.
- [x] DE/EN locale parity; component tests cover each state.

## Out of scope

- Editing a bot's order, exits, firing policy or limits in the inspector
  (FEAT-0842 phase 2b).
- Creating a bot directly without an alert (phase 2b).
- Removing the desk's promote popover (phase 5).

## Open questions

None.

## Links

- FEAT-0842, FEAT-0843
- `src/services/alertEngine/promoteAlert.ts`
- `src/components/alerts/bots/BotsTab.svelte` (`promote()`)
