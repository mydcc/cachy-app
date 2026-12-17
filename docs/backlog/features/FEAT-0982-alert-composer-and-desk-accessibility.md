---
id: FEAT-0982
title: Make the alert composer and automation desk usable by keyboard and screen reader
type: feature
status: done
priority: P2
milestone: none
editions: [community, pro, private]
area: alerts
data_class: none
adr: none
depends_on: [FEAT-0981]
---

# FEAT-0982 — Accessibility of the alert composer and automation desk

Third of five UI/UX items from a review of the alert composer
(`AlertPanelView`) and the automation desk (`ControlCenterView`), after
FEAT-0980 (money and state) and FEAT-0981 (readable refusals).

## Problem

- **Unnamed operator selects (M9, WCAG 4.1.2).** `GridBotEditor` (trigger and
  trend rows) and `BotExitsEditor` label the operator select with `&nbsp;`.
- **Focus lost after a confirmation (M10, 2.4.3).** After confirming a delete,
  stop or end question the asking row or the question is gone and focus lands
  on `<body>`. `LiveGridUnsettled` moves focus neither into its question nor
  back.
- **Heading order (M11, 1.3.1).** The composer's sections ①–③ have no heading
  while their content uses `h4`; the desk jumps from `h2` to `h4`; the grid
  start dialog is titled with `h5`.
- **AI draft result not announced (M12, 4.1.3).** The result arrives with no
  persistent live region and no `aria-busy`.
- **Focus trap counts hidden elements (m2).** In template or AI mode the
  composer's last focusable may sit in a `hidden` section, so Tab escapes.
- **Chatty live regions (m3).** The rule sentence is `aria-live` and the
  liquidation warnings are `role="alert"`, so both repeat on every keystroke.
- **Busy states (m12).** A running action only disables its buttons.
- **Small items (m15).** The filter button reads its "▾"; the control table
  is a tab stop even when nothing scrolls; after a refused arm focus stays on
  the button although a combo row is refused.

## Proposal

1. Operator selects get a visually hidden label.
2. After a confirmed action, focus moves to the nearest visible region around
   the question (the table, the panel); settling an unsettled order hands on to
   the next order's button.
3. Section titles and notice titles become headings in order (`h3`, then `h4`).
4. A persistent status region announces the AI draft's outcome; the section
   carries `aria-busy` while sending.
5. The focus trap skips elements that are not rendered.
6. The rule sentence loses `aria-live`; liquidation warnings are announced
   through one region whose text changes only when the set of warnings does.
7. Running actions are marked `aria-busy` — on the region that stays
   reachable, not only on buttons that are disabled while busy.
8. "▾" is `aria-hidden`; the table is focusable only when it overflows; a
   refused arm or bot save focuses the first marked field or combo row.

## Acceptance criteria

- [x] No operator select is without an accessible name
- [x] After confirming delete, stop, end, remove-veto, adopt or settle, focus
      is on a visible element, not `<body>`
- [x] No heading level is skipped in the composer and the desk
- [x] The AI draft outcome is in a live region that exists before the request
- [x] Tab stays inside the composer in every mode
- [x] Typing in the composer or grid editor does not re-announce an unchanged
      sentence or warning set
- [x] Each change has a component test
- [x] German and English strings for every new text

## Out of scope

- Layout, including filters and sorting disappearing on the Bots and Grids
  tabs, touch targets and font sizes (item 4)
- Number formatting, glossary, button order (item 5)
- The grid help "?" existing only on the desk (feature parity, not access)

## Open questions

None.
