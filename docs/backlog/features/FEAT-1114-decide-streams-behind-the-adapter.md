---
id: FEAT-1114
title: Decide how stream behaviour moves behind the adapter and what enforces parity
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: [FEAT-1110, FEAT-1111, FEAT-1112, FEAT-1113]
parent: FEAT-1107
---

# FEAT-1114 — Decide how stream behaviour moves behind the adapter and what enforces parity

## Problem

Adding a behaviour, or a third venue, means finding by hand every place that
knows a venue. Nothing fails when one venue lacks what the other has.

## Proposal

Write an ADR from the four audits: which stream behaviour becomes part of the
adapter, which files a third venue touches, and which check fails on a missing
behaviour or a venue dependency outside the adapter. Add `docs/exchange-parity/`
to the map in `docs/README.md`. The Bitunix gap event has three phases
(`teardown`, `aborted`, `resume`) that the decision keeps or migrates.

## Acceptance criteria

- [ ] The ADR says how stream behaviour (events, gaps, rejected logins, resync)
      moves behind the adapter
- [ ] It names the files a third venue would have to touch
- [ ] It says which check fails when a venue lacks a behaviour, or code outside
      the adapter depends on a venue (conformance suite, import rule)
- [ ] It states the money consequence of each option
- [ ] Follow-up items for the implementation exist
- [ ] `docs/README.md` links `docs/exchange-parity/`
- [ ] FEAT-1107 is flipped to `done` with its criteria ticked, in the same PR

## Out of scope

Implementing the decision. Adding a venue.

## Open questions

The content depends on the results of the four audits.

## Links

- `docs/adr/0007-exchange-adapter-boundary.md`,
  `docs/adr/0040-a-connection-is-what-the-stream-delivers.md`
- `src/services/exchange/adapterConformance.test.ts`
- Already shared: `src/services/exchange/streamSupervisor.ts`,
  `loginRejectedNotice.ts`
- Resync callers: `src/stores/account.svelte.ts`,
  `src/stores/liveBalanceSync.svelte.ts`,
  `src/components/shared/PositionsSidebar.svelte`
- FEAT-1107, BUG-1115, BUG-1116
