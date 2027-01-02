---
id: BUG-1115
title: The exchange boundary test misses dynamic imports and the routes
type: bug
status: specced
priority: P2
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# BUG-1115 — The exchange boundary test misses dynamic imports and the routes

## Symptom

The test that should keep venue modules out of components, stores and
calculations passes while such imports exist.

## Evidence

**Demonstrated** at `72b559d63`:
`src/tests/architecture/exchange_boundary.test.ts` passes (16 of 16) with

- `src/stores/alerts.svelte.ts` importing `services/bitunixWs` (line 1791) and
  `services/tradeService` (lines 441, 801, 1765) through `await import(…)`, and
  naming `tradeService` in an `import(…)` type (line 1294);
- `src/stores/liveGridMount.ts` naming `tradeService` the same way (line 103);
- `src/routes/+page.svelte` importing `services/bitunixWs` statically (line 34).

ADR-0007 forbids these modules in `src/stores/`. `src/routes/` is not in its
list, but the first criterion of FEAT-0227 says no consumer references
`bitunixWs`.

## Cause

Both scanners in the test, the layer guard and the socket guard over
`src/services/`, match only `from "…"`. The layer guard's roots are
`components`, `stores` and `lib`.

## Money consequence

None directly. A further venue-specific dependency can be added unnoticed, which
is how one venue ends up with a signal the other does not send.

## Fix

In both scanners, match `await import("…")`, `typeof import("…")` and bare
`import "…"` too, and treat a `$lib/` path like a relative one. Guard
`src/routes/` except `src/routes/api/`, the server gateway that speaks venue
dialects. List the existing sites as an exact set, each with its reason.

## Acceptance criteria

- [ ] Synthetic `await import(…)`, `typeof import(…)` and bare `import "…"` are
      flagged by both scanners, and these tests fail without the fix
- [ ] The guarded files include `src/routes/+page.svelte` and nothing under
      `src/routes/api/`
- [ ] A site that is not on the exception list fails the test, and so does an
      entry that is no longer needed

## Out of scope

Moving the events or the calls behind the adapter (FEAT-1114).

## Links

- `src/tests/architecture/exchange_boundary.test.ts`
- `docs/adr/0007-exchange-adapter-boundary.md`
- FEAT-1107, FEAT-0227
