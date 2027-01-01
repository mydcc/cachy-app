---
id: FEAT-1107
title: Audit the whole codebase for behaviour that differs between exchanges outside the adapter
type: feature
status: specced
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
---

# FEAT-1107 — Exchange adapter parity audit

## Problem

The adapter exists so that the application does not have to know which exchange
is behind it. A trader must get the same behaviour on every venue, and a feature
built once must work on all of them, including venues added later. That does not
hold today: after a new private login, Bitget read nothing and Bitunix only the
open orders (fixed in PR #5326). Nothing would have caught the difference, and
nothing tells us how many more there are.

## Proposal

Audit the whole codebase and record, per venue, what goes through the adapter
and what is still defined separately. The result is a document and one backlog
item per divergence, plus a proposal for the target architecture.

Starting points, seen in the code on 2027-01-01 and not yet analysed:

- `src/routes/+page.svelte` and `src/stores/alerts.svelte.ts` import the
  private-stream events directly from `bitunixWs`.
- `bitgetWs.ts` announces no private-stream gap, so consumers of that signal
  hear nothing on Bitget.
- Bitget's balance is polled over REST; its `account` channel has no verified
  mapping (`bitgetAdapter.ts`).
- `accountState.requestSync()` does nothing unless `PositionsSidebar` is
  mounted, which is the only place that registers the callback.
- The sidebar polls positions and open orders every 5 s as a fallback.
- 112 comparisons against a venue name in 52 source files outside
  `src/services/exchange/`.
- Two WebSocket services implement login, subscription and dispatch separately.

## Acceptance criteria

- [ ] A matrix lists every adapter port method, capability and stream event per
      venue as same, different or missing, with the file that implements it
- [ ] Every venue-dependent branch outside `src/services/exchange/` is
      classified: wire format, declared capability, or divergence
- [ ] For position, order, fill, balance and TP/SL, the matrix states per venue
      whether the value is pushed or polled and the worst-case delay until the
      trader sees a change
- [ ] Every divergence has its own backlog item stating the money consequence
- [ ] A proposal (ADR) says how stream behaviour moves behind the adapter and
      names the files a third venue would have to touch
- [ ] A proposal says which check fails when a venue lacks a behaviour or code
      outside the adapter depends on a venue (conformance suite, import rule)

## Out of scope

Fixing the divergences, and adding a further exchange.

## Open questions

None blocking.

## Links

- `src/services/exchange/`, `src/services/exchange/adapterConformance.test.ts`
- `src/services/bitunixWs.ts`, `src/services/bitgetWs.ts`
- `docs/adr/0040-a-connection-is-what-the-stream-delivers.md`
- PR #5318, #5326, #5327
