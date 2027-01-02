---
id: BUG-1106
title: Repeated online events reconnect faster than the retry delay
type: bug
status: done
priority: P3
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: ADR-0040
depends_on: []
---

# BUG-1106 — Repeated online events reconnect faster than the retry delay

## Symptom

On a flapping network each browser `online` event drops a socket that is not yet
delivering and opens a new one at once, so attempts can follow each other faster
than the 1 s or 5 s retry delay.

## Evidence

**Demonstrated** by the two BUG-1106 cases in `streamSupervisor.test.ts`, which
failed before the fix. `handleOnline` in `src/services/exchange/streamSupervisor.ts` sets
the next attempt to now and does not count the dropped socket as a failure. Only
the 30 s pause after venue-side closes is honoured.

## Cause

`online` is meant to bring the next attempt forward and has no spacing of its own.

## Fix

Keep the immediate first retry and apply a minimum spacing to further ones.

## Acceptance criteria

- [x] A test reproduces the defect and fails without the fix
- [x] The first `online` event after an outage still reconnects at once
- [x] Further events within the retry delay open no additional socket
- [x] An attempt dropped by an `online` event counts towards the slow retries

## Out of scope

The shared connection budget across tabs (FEAT-1103).

## Links

Found in the review of PR #5318.
