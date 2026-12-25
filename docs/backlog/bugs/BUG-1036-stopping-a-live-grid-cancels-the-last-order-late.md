---
id: BUG-1036
title: "Stopping a live grid cancels the last order more than ten seconds late"
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: ADR-0027
depends_on: []
---

# BUG-1036 — Stopping a live grid cancels the last order more than ten seconds late

## Symptom

On "Stop", Cachy reacted with a long delay and the third of three resting
orders was cancelled only more than ten seconds later (trader report,
2026-12-25, Bitunix). An earlier stop the same day removed all three at once.

## Evidence

One observation by the trader, without timestamps or logs. The cause is not
known. Placing orders after a start also took up to about ten seconds on the
same day.

## Fix

Measure the cancel path, then shorten it or show that the stop is still running
and how many orders still rest.

## Money consequence

An order that still rests after "Stop" can fill and open a position the trader
believes to be impossible.

## Acceptance criteria

- [ ] The cause of the delay is recorded here
- [ ] While a stop runs, the grid says so and counts the orders still resting
- [ ] A test with a slow cancel covers it

## Out of scope

Venue latency that Cachy cannot influence.
