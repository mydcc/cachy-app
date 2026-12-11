---
id: BUG-0885
title: A recovered fill of a grid that is not running can be lost on reload
type: bug
status: done
assignee: claude
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: A
adr: ADR-0031
depends_on: []
---

# BUG-0885 — A recovered fill of a grid that is not running can be lost on reload

## Symptom

A fill recovered by a venue read for a grid that is not running may never
reach the journal, and with it not the daily-loss counter.

## Evidence

**Derived.** The fill book persists its booked marks at once but queues the
fill in memory (`createLiveFillBook`,
`src/services/alertEngine/liveGridVenue.ts`). The queue is drained by
`env.fills()`, which the beat calls only while a live grid is running
(`src/services/alertEngine/liveGridWiring.ts`). A reload before that drops the
queue, and the persisted mark makes the next read ignore the fill.

## Cause

The mark is written before the fill is journalled.

## Fix

A booked fill is stored with its order's mark in one write and dropped only once
the journal has reached the device (`journalState.persistNow`). A reload in
between hands it out again; the journal id `live:<order>:<size>` keeps it from
being booked twice. A fill the runtime got while the journal could not be stored
is marked delivered, so a replay only journals it, and the beat drains waiting
fills even when no grid runs.

## Acceptance criteria

- [x] A test reloads between the venue read and the drain and fails without the fix
- [x] The fill is journalled exactly once

## Out of scope

- Changing how fills are priced.

## Links

- [`BUG-0883`](BUG-0883-live-grid-stalls-on-an-order-the-venue-forgot.md)
- [ADR-0031](../../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md)
