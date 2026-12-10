---
id: FEAT-0927
title: Add guard tests for four bug fixes no test could catch reverting
type: feature
status: done
shipped: unreleased
priority: P3
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
assignee: opencode
branch: test/bug-guard-gaps
---

# FEAT-0927 — Add guard tests for four bug fixes no test could catch reverting

## Problem

`docs/testing/bug-property-matrix.md` counts a done bug as covered when its
area has a property suite. Of the 211 bugs counted that way, 24 are named in
no test. In a scratch copy, the fix of each was reverted wherever there was
code to revert:

- 17 bugs: an existing test goes red.
- 4 bugs: the suite stays green.
  - **BUG-0781**: nothing tests the 15 s deadline on order writes, or that
    a write cut off by it is reported as "status unknown". On this path a
    retry could open a second position.
  - **BUG-0782**: nothing tests the retry after a failed `indexedDB.open` or
    the quota-eviction path.
  - **BUG-0357**: the multi-subscriber test never sends a message while both
    message subscribers are attached, so a subscriber that displaces the
    previous one passes.
  - **BUG-0372**: nothing stops the SpacetimeDB module from logging chat
    text again; those logs outlive the 90-day retention.
- 3 bugs: nothing left to revert in this way. BUG-0588 was closed without a
  code change. BUG-0443's builder tabs were removed in #4682. BUG-0832's
  guards were deleted with the desk's bot form in #4682; restoring them
  exposed a separate defect, tracked as BUG-0928.

## Proposal

Add one test per gap, aimed at the reverted fix:

- `src/services/tradeService_orderDeadline.test.ts`: the write gets a 15 s
  `AbortSignal.timeout` and the read gets none. An aborted write becomes
  `OrderStatusUnknownError` with its cause. An aborted read and a non-abort
  failure pass through unchanged.
- `src/services/storageService.recovery.test.ts`: a failed open is retried on
  the next use. A quota error evicts only the oldest chunk of that
  market/timeframe, retries once and warns once per episode. Any other write
  error evicts nothing.
- `src/services/cloudService.test.ts`: a message sent while both subscribers
  are attached reaches both.
- `src/tests/architecture/no_chat_text_in_server_logs.test.ts`: no `console`
  call in `server/spacetimedb/src` passes message text, a row or a message
  object.

## Acceptance criteria

- [x] Each new or changed test goes red when the fix it guards is reverted
      (mutation run in a scratch copy, listed in the PR).
- [x] No production code changes.

## Out of scope

- Reworking the matrix generator so that "covered" means a named test, not an
  area with a suite.
- BUG-0928 and the restored BUG-0832 guards (separate PR).

## Open questions

- None.

## Links

- `docs/testing/bug-property-matrix.md`
- BUG-0781, BUG-0782, BUG-0357, BUG-0372, BUG-0928
