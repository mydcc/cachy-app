---
id: BUG-1096
title: The position-mode write test fails under load and drags the next test with it
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: execution
data_class: none
adr: none
depends_on: []
# assignee:            # required while status: in-progress (who is working this)
---

# BUG-1096 — The position-mode write test fails under load and drags the next test with it

## Symptom

In one full run, two tests of
`src/services/tradeService_accountSettings.test.ts` failed. Both cover the
position-mode write (BUG-0410). A red run on an order path that goes green on
retry teaches people to ignore it.

No wrong behaviour of the app has been seen.

## Evidence

**Demonstrated once** (full suite, 2026-12-31):

- "shows what the venue reports, not what was requested" (line 327):
  `Error: read-back never settled`.
- "still resyncs the sidebar when one is mounted" (line 342): the sync callback
  was called 2 times instead of 1.

The file alone passed 29/29 right after, and the next full run passed. The
change under test did not touch `src/services/`.

## Cause

**Not proven**, derived from the code:

- `runWithReadBack` (line 382) gives the pending call 20 rounds (line 398). Each
  round advances fake time and yields one real macrotask. Signing resolves on
  real macrotasks, so on a loaded machine 20 yields may not be enough.
- The second failure follows from the first: the unfinished write is still
  pending when the next test registers its sync callback, and calls it.

## Fix

In the test file only:

- Wait for the call to settle, bounded by real time, not by a round count.
- Leave nothing pending or registered after a test, also when it fails.

## Acceptance criteria

- [ ] Signing that takes more than 20 macrotasks reproduces the failure before the
      fix
- [ ] The same delay passes with the fix
- [ ] A failing test in the block does not make the following one fail

## Out of scope

`READ_BACK_DELAYS_MS` and any production code.

## Links

- `src/services/tradeService_accountSettings.test.ts`
