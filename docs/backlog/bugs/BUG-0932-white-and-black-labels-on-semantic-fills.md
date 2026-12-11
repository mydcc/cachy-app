---
id: BUG-0932
title: Hard-coded white and black labels on accent and danger fills are unreadable in many themes
type: bug
status: in-progress
assignee: claude
branch: fix/bug-0932-fill-label-contrast
priority: P2
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-0932 — Hard-coded white and black labels on accent and danger fills are unreadable in many themes

## Symptom

Selected chips and primary buttons (flash cards, TP/SL create and edit, close
position, channel and iframe windows) are hard or impossible to read in many
themes.

## Evidence

**Demonstrated** by measurement, found in the review of BUG-0760: ten sites paint
`--accent-color` or `--danger-color` under `text-white` / `text-black`. White on
`--accent-color` is below 4.5:1 in 22 of 28 themes (worst 1.13).

## Cause

The label is a fixed colour while the fill follows the theme. The contrast gate
only banned `--btn-*-text` on semantic fills.

## Fix

Use the gated button pairs (`--btn-<role>-bg` / `-hover-bg` / `-text`) and extend
the source scan to hard-coded white and black labels.

## Acceptance criteria

- [ ] The gate fails on a white or black label on a semantic fill
- [ ] No such site is left

## Out of scope

Labels on fills that are not theme semantic colours.

## Links

- [BUG-0760](BUG-0760-hover-and-mixed-button-pairs-outside-the-gate.md)
