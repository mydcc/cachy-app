---
id: FEAT-0981
title: Name refused fields readably and tie errors to their inputs in the alert composer and grid editor
type: feature
status: in-progress
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0980]
assignee: opencode
branch: feature/alert-desk-error-messages
---

# FEAT-0981 — Readable refusals in the alert composer and grid editor

Second of five UI/UX items from a review of the alert composer
(`AlertPanelView`) and the automation desk (`ControlCenterView`). The first
is FEAT-0980 (money and state).

## Problem

- **Field paths instead of names (M7).** Refusals from the rule core show
  their raw document path: `AlertPanelView.svelte` (unclaimed refusals) and
  `AuthoringTab.svelte` (AI draft refusals) render `<code>{refusal.field}</code>`,
  e.g. `conditions.of[1].right.value`, `action.order.stop.distance`,
  `relative_range.stop_pct`. A trader cannot map that to a field on screen.
- **Errors not tied to inputs (M8).** `GridBotEditor.svelte` marks the
  refused input with `aria-invalid`, but the message sits at the bottom of a
  long form without `aria-describedby`, and focus stays on the save button,
  so the trader scrolls to find what is wrong. `ComboLeafRow.svelte` prints a
  row's refusals below the row without linking them to the row's inputs. In
  `BotsTab.svelte` (promote form) only the stop-distance input is linked;
  the size input is not.
- **Numbers parsed without a check (m14).** `ComboPriceLeaf.svelte` (lookback)
  and `ComboIndicatorLeaf.svelte` (period params) pass `Number(raw)` on
  without a check, so an empty or invalid input becomes `0` or `NaN` in the
  draft, and the refusal comes later and names a path.

## Proposal

1. One pure helper maps a refusal path to a readable label: condition
   number, side (left/right), and the field's existing UI label, e.g.
   "Condition 2 · comparison value", "Veto", "Order · stop distance",
   "Range · stop". Unknown paths fall back to the raw path, so nothing is
   hidden. Both refusal lists use it; the raw path stays available as a
   `title` for support.
2. Grid editor: the refusal paragraph gets an id, the refused input points to
   it with `aria-describedby`, and the refused input receives focus after a
   failed save (scrolled into view). The same for the start-dialog refusal.
3. Combo rows: each row's refusal gets an id and the row's fieldset points to
   it with `aria-describedby`.
4. Promote form: the size input gets the same `aria-invalid`/`aria-describedby`
   wiring as the stop distance.
5. Lookback and indicator periods are accepted only as positive integers;
   anything else does not write `NaN` or `0` into the draft. The input then
   shows the value the draft keeps (what arms is what reads on screen), is
   marked invalid, and a hint linked with `aria-describedby` names the kept
   value.

## Acceptance criteria

- [ ] Refusal lists in the alert panel and the AI authoring tab show a
      readable field label for every path the core emits for alert rules,
      and the raw path only as a fallback
- [ ] A unit test covers the path-to-label mapping, including nested
      `conditions.of[i].of[j]` paths and the fallback
- [ ] After a refused save in the grid editor, focus lands on the refused
      input, and that input's `aria-describedby` names the refusal text
- [ ] A refused combo row is linked to its message via `aria-describedby`
- [ ] The promote form's size input is wired like the stop distance
- [ ] Empty, negative, fractional or non-numeric lookback/period input does
      not reach the draft; the input shows the kept value, is marked invalid
      and links a hint naming that value
- [ ] German and English strings for every new text

## Out of scope

- Heading levels, focus after row confirms, live regions (item 3)
- Layout, touch targets, font sizes (item 4)
- Number formatting (`toFixed`), glossary, button order (item 5)
- Changing the refusal paths or codes the Rust core emits
- Moving focus to the first refused combo row after a refused arm (item 3,
  with the other focus work)
- Readable names for grid document paths in `GridEditorHost` (`sizing.*`,
  `relative_range.*`, `stop_out[i]`): the grid editor refuses those fields
  itself before the core sees them

## Open questions

None.

## Links

- FEAT-0980
- `src/components/alerts/AlertPanelView.svelte`
- `src/components/alerts/tabs/AuthoringTab.svelte`
- `src/components/alerts/bots/GridBotEditor.svelte`
- `src/components/alerts/bots/BotsTab.svelte`
- `src/components/alerts/tabs/combo/ComboLeafRow.svelte`
- `src/components/alerts/tabs/combo/ComboPriceLeaf.svelte`
- `src/components/alerts/tabs/combo/ComboIndicatorLeaf.svelte`
- `technicals-wasm/src/rule/refusal.rs`
