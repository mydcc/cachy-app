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
and what is still defined separately. The result is a set of documents in
`docs/exchange-parity/` and one backlog item per divergence, plus a proposal for
the target architecture.

This item is the umbrella. The work is in its sub-items:

| Item | Delivers | File in `docs/exchange-parity/` |
| --- | --- | --- |
| FEAT-1110 | Ports, capabilities and stream events per venue | `matrix.md` |
| FEAT-1111 | Push or poll and delay per account value | `latency.md` |
| FEAT-1112 | Venue branches on the order path | `branches-order-path.md` |
| FEAT-1113 | Venue branches everywhere else | `branches-consumers.md` |
| FEAT-1114 | ADR: streams behind the adapter, enforcing checks | — |

The four audits are independent of each other. FEAT-1114 needs all four.

## Rules for the audits

Classes for a venue-dependent branch or behaviour:

- **Wire format** — the venues spell the same request, response, stored value or
  display name differently; the trader sees the same behaviour.
- **Declared capability** — a venue cannot do it, or Cachy has no verified format,
  and a declaration (`capabilities`, `supports`, `streams`) says so to the UI and
  the gate.
- **Divergence** — the trader gets different behaviour that no declaration
  explains. It gets its own backlog item stating the money consequence.

A finding that an existing item already covers is linked, not filed again.
One audit files each new divergence and the others link it: FEAT-1110 for a
missing or different port, capability or stream event, FEAT-1111 for timing,
FEAT-1112 and FEAT-1113 for branches in their paths that are neither.

A **venue-dependent branch** is any of: a comparison with a venue name, a default
to a venue, a substring or membership check, a venue-keyed table, a read of a
venue declaration (`capabilities`, `supports`, `streams`), a venue-named import,
function, component or file, and a missing check where one venue needs it. A
module that holds one venue's wire format and nothing else is listed once.

Counting rule for venue comparisons: lines under `src/` in `*.ts`, `*.svelte`
and `*.js`, outside comments, that compare with `"bitunix"` or `"bitget"` (`===`,
`!==`, `==`, `!=`, `case`, any letter case). Not counted: test, bench and harness
files, `src/tests/`, `src/locales/` and `src/services/exchange/`. At `72b559d63`
that is 114 lines in 54 files: 45 in 23 for FEAT-1112, 69 in 31 for FEAT-1113.

Venue defaults, a `||` or `??` fallback to a venue name in the same files: 60
lines in 24 files, 18 in 6 for FEAT-1112 and 42 in 18 for FEAT-1113.

Substring and membership checks are in neither number but in scope, for example
`services/api/requestManager.ts` and `services/dataRepairService.ts`
(FEAT-1113) and `utils/exchange/restSigningPlan.ts` (FEAT-1112).

## Starting points

Seen in the code on 2027-01-01 and not yet analysed:

- `src/routes/+page.svelte` and `src/stores/alerts.svelte.ts` import the
  private-stream events directly from `bitunixWs` (BUG-1115).
- `bitgetWs.ts` exports no listener for a private-stream gap or a rejected
  login, so consumers of those signals hear nothing on Bitget. It does re-read
  the account after a login and shows the same rejection toast.
- Bitget's balance is polled over REST; its `account` channel has no verified
  mapping (`bitgetAdapter.ts`).
- `accountState.requestSync()` does nothing unless the fetch-enabled
  `PositionsSidebar` instance is mounted, the only place that registers the
  callback.
- The sidebar polls positions and open orders every 5 s as a fallback.
- The two WebSocket services share `StreamSupervisor` and the rejected-login
  notice; login framing, subscribe frames and dispatch are separate.

## Acceptance criteria

- [ ] A matrix lists every adapter port method, capability and stream event per
      venue as same, different or missing, with the file that implements it
      (FEAT-1110)
- [ ] Every venue-dependent branch outside `src/services/exchange/` is
      classified: wire format, declared capability, or divergence (FEAT-1112,
      FEAT-1113)
- [ ] For position, order, fill, balance and TP/SL, the matrix states per venue
      whether the value is pushed or polled and the worst-case delay until the
      trader sees a change (FEAT-1111)
- [ ] Every divergence has its own backlog item stating the money consequence
      (all four audits)
- [ ] A proposal (ADR) says how stream behaviour moves behind the adapter and
      names the files a third venue would have to touch (FEAT-1114)
- [ ] A proposal says which check fails when a venue lacks a behaviour or code
      outside the adapter depends on a venue (conformance suite, import rule)
      (FEAT-1114)

## Out of scope

Fixing the divergences, and adding a further exchange.

## Open questions

None blocking.

## Links

- `src/services/exchange/`, `src/services/exchange/adapterConformance.test.ts`
- `src/services/bitunixWs.ts`, `src/services/bitgetWs.ts`
- `docs/adr/0040-a-connection-is-what-the-stream-delivers.md`
- BUG-1115, BUG-1116 (found while splitting this item)
- PR #5318, #5326, #5327
