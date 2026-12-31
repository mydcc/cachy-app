---
id: BUG-1093
title: "A quote inside a CSV cell merges two imported rows"
type: bug
status: done
priority: P1
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# BUG-1093 — A quote inside a CSV cell merges two imported rows

## Symptom

Two rows that each hold one `"` in a cell, such as `5" move` in the notes, are
imported as one trade. The second trade is missing and nothing is reported.

## Evidence

*Demonstrated*: `parseCSVContentDetailed` returned one entry and
`skippedCount: 0` for such a file.

## Cause

The record splitter toggled its quoted state on every `"`, also in the middle of
an unquoted cell.

## Fix

A quote opens a quoted cell only as the cell's first character. A quoted cell
that is not closed, or has text after its closing quote, refuses the whole file
and names the line. Record and cell splitting share one tokenizer.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix
- [x] A badly closed quoted cell imports nothing and names the line

## Out of scope

- A cell that starts with `"` and whose partner sits at the end of a later
  cell: that is a valid multi-line cell.
