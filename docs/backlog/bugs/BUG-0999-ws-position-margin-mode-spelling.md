---
id: BUG-0999
title: WS position pushes store margin mode as "isolation", disagreeing with the REST snapshot
type: bug
status: done
assignee: opencode
branch: fix/bug-0993-ws-marginmode-spelling
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-0999 — WS position pushes store margin mode as "isolation", disagreeing with the REST snapshot

## Symptom

In the FEAT-0967 shadow test on `dev.cachy.app`, two `positions`
divergences were recorded while the account held one isolated Bitunix
position (`2974866908922430777`) on 2026-12-16 at 11:48:44 and 11:49:39 UTC:

```
store 1, venue 1; only venue []; only store []; changed [2974866908922430777]
```

Same count, same id, shape differed for about 55 s, then agreed again.
The holder confirmed the position was isolated. No store write or refusal
is involved in shadow mode, so nothing reached the trader's money; but an
enforced AccountSync would read this as a divergent positions lane after
every WS push on an isolated position.

## Evidence

**Demonstrated** — the shadow divergence records above, plus a failing
test before the fix.

- `src/utils/server/venues/bitunix.ts:993-999` normalizes Bitunix REST
  `marginMode` to `"cross"` or `"isolated"`, and `hydratePositions`
  (`src/stores/account.svelte.ts:639`) stores `"isolated"`.
- `updatePositionFromWs` lowercased the WS push value only
  (`src/stores/account.svelte.ts:398-400`, `422`): `ISOLATION` became
  `"isolation"`.
- The shadow comparison (`positionEntry` in
  `src/stores/bitunixAccountShadow.svelte.ts:97`) lowercases
  `marginMode` but does not map the suffixes, so `"isolation"` in the
  store differs from `"isolated"` from the venue REST read — same id,
  same count, changed shape. The next REST hydration rewrites the store
  entry to `"isolated"`, which is why the divergence cleared itself.
- Side effect: `addToPosition.ts:215` checks `position.marginMode ===
  "isolated"`; `"isolation"` made it label the gate intent `CROSS`.
  The payload carries no `marginMode`, so the gate's comparison does not
  act on that label.
- Cross positions were unaffected because `CROSS` lowercases to `cross`.

## Cause

The position store uses the REST/hydrated `"cross" | "isolated"`
vocabulary, but the WS writer lowercased the venue's raw `ISOLATION`
spelling instead of normalizing it to `"isolated"`.

## Fix

- Add `storeMarginMode()` in `src/stores/account.svelte.ts` mapping any
  `isolat*` value to `"isolated"` and anything else to `"cross"`, and
  use it in both branches of `updatePositionFromWs`.
- Add tests: `account.test.ts` asserts the stored mode after a push
  (`ISOLATION`/`CROSS`, new and existing position), and
  `bitunixAccountShadow.component.test.ts` asserts reconciliation agrees
  after a WS push on an isolated position hydrated from REST.

## Acceptance criteria

- [x] A test reproduces the WS `ISOLATION` → `isolation` store value
      and fails without the fix
- [x] The store holds `isolated`/`cross` after WS pushes
- [x] Shadow reconciliation agrees after a WS push on an isolated
      position
- [x] Targeted tests pass (`account.test.ts`, shadow component test)

## Out of scope

- The order store's `marginMode` tooltip field (raw venue spelling is
  pinned by existing tests).
- Changing the shadow comparison or the ADR-0037 criteria.
- The live enforcement PR; the two 2026-12-16 divergences were reviewed
  by the holder as caused by this mismatch.

## Links

- FEAT-0967 — Bitunix AccountSync shadow owner
- `docs/bitunix-api/08_websocket.md` — Position Channel payload
