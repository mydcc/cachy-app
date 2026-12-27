---
id: BUG-1062
title: "The journal menu for entries per page is cut off"
type: bug
status: ready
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

Let the menu open outside the clipped area, or upwards when there is no room
below. Check whether the shared select component should do this for every place
that uses it. The rounded corners of the table stay.

## Money consequence

None.

## Acceptance criteria

- [ ] All page sizes are visible and can be clicked, with one and with many rows
- [ ] The same holds at phone width
- [ ] A browser test clicks a page size and fails without the fix
- [ ] The table keeps its rounded corners

## Out of scope

Other changes to the journal table.
