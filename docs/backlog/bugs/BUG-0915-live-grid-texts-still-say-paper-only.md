---
id: BUG-0915
title: Texts still say a grid trades on paper only
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: ADR-0031
depends_on: []
---

# BUG-0915 — Texts still say a grid trades on paper only

## Symptom

The rule inspector labels a stored live grid "Grid · Paper" and says a grid never places a live order. The risk settings say running a grid on an exchange account comes in a later update. The automation window's header shows a "Paper" badge while paper trading is off.

## Evidence

**Demonstrated** for the inspector: a test with a stored live grid read "Grid · Paper". A test with paper trading off found the header badge. The settings sentence was rendered unconditionally.

## Cause

The texts predate live grids (FEAT-0879).

## Money consequence

A trader can take a live grid for a paper one.

## Fix

The inspector's badge and hint follow the grid's consequence level. The settings sentence states how a grid goes live. The header badge shows only while paper trading is on.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

Everything not named above.
