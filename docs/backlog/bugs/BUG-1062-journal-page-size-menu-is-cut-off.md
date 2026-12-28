---
id: BUG-1062
title: "The journal menu for entries per page is cut off"
type: bug
status: done
assignee: opencode
branch: fix/bug-1062
priority: P3
milestone: none
editions: [community, pro, private]
area: journal
data_class: A
adr: none
depends_on: []
---

# BUG-1062 — The journal menu for entries per page is cut off

## Symptom

The menu "Items per page" below the journal table opens, but only a thin strip of
it is visible. The page size cannot be changed with the mouse.

## Evidence

**Demonstrated** (2026-12-27, 1.6.0-beta.748): the menu was 170 px high and held
all five sizes, of which about 8 px were visible.

## Cause

The menu opens downwards inside `.journal-table-container` (`JournalTable.svelte`),
which has `overflow: hidden`, and so has the surrounding panel. Both cut it off at
their lower edge.

## Fix

The open menu must not be clipped by the table. With one row there is too little room
both below and above, so opening upwards is not enough: the menu is rendered outside
the clipping containers, or its height is capped to the free space and it scrolls.
Every other place that uses `SelectDropdown` stays as it is. The rounded corners of the
table stay.

## Money consequence

None.

## Acceptance criteria

- [x] All page sizes can be reached and clicked, the first and the last too, with one and with many rows
- [x] The same holds at phone width and at 200 % zoom
- [x] The menu can be used with the keyboard: arrows, Enter, Escape, and the focus stays on the field
- [x] A browser test clicks a page size and fails without the fix
- [x] The table keeps its rounded corners, and other menus open as before

## Out of scope

Other changes to the journal table. The direction of other menus.

## Done

`SelectDropdown` has a `floating` option, used by the page-size field only: the list
is drawn in the top layer, placed at the field, opens upwards when there is more
room there and scrolls when neither side fits.
