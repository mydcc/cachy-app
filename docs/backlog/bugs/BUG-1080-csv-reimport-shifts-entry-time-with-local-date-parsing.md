---
id: BUG-1080
title: Re-importing Cachy's export shifts the entry time when UTC date parsing is off
type: bug
status: done
assignee: opencode
priority: P3
milestone: none
editions: [community, pro, private]
area: data
data_class: A
adr: none
depends_on: []
---

# BUG-1080 — Re-importing Cachy's export shifts the entry time when UTC date parsing is off

## Symptom

A trade new to the journal, imported from Cachy's own export, is stored with an
entry time off by the time zone offset.

## Evidence

Reproduced under `TZ=Europe/Berlin`: an entry at 22:30 UTC came back as 21:30 UTC. `generateCSVContent` writes `Datum` and `Uhrzeit`
from `toISOString()`; `parseCSVContentDetailed` reads them as local time when
`useUtcDateParsing` is false. The setting defaults to true and no control in the
interface changes it.

## Cause

The two columns carry no time zone.

## Fix

The setting is removed. `Datum` and `Uhrzeit` are always read as UTC, which is
how Cachy exports them and what every user of the default already had. A stored
`false` is ignored. CSV trade ids are unchanged: they were already derived from
the UTC reading.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The test passes with the fix

## Out of scope

`Exit Date`, which is exported with its zone and drives the daily loss limit.
