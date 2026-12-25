---
id: FEAT-1015
title: "Account-wide Close All on Bitunix closes positions one per second"
type: feature
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
---

# FEAT-1015 — Account-wide Close All on Bitunix closes positions one per second

## Problem

Close All closes symbol after symbol. With N symbols the last position stays exposed for about N seconds. A trader expects everything to close at once.

## Evidence

**Demonstrated** (2026-12-25): toasts `Closing positions (1/2)`, `(2/2)`; both closed, account flat. By design since BUG-0970: Bitunix rejects `close_all_position` without `symbol` (10002, observed 2026-12-15) and limits it to 1 request/s/uid; `closeAllPositions.ts` paces the calls.

## Proposal

Evaluate closing per position with `flash_close_position` (documented at 5 requests/s/uid) or another documented batch path, dispatched in parallel within the limit. Keep the fail-closed verification after the flatten.

## Acceptance criteria

- [ ] The candidate endpoints and their documented limits are compared here
- [ ] A decision is recorded, including what happens on a partial failure
- [ ] If changed: tests cover pacing, partial failure and the flat verification

## Out of scope

Bitget bulk close; the confirmation dialog.
