---
id: FEAT-1110
title: Record per venue what each adapter port, capability and stream event does
type: feature
status: ready
priority: P1
milestone: none
editions: [community, pro, private]
area: exchange
data_class: none
adr: none
depends_on: []
parent: FEAT-1107
---

# FEAT-1110 — Record per venue what each adapter port, capability and stream event does

## Problem

Nobody can say which adapter behaviour is the same on Bitunix and Bitget, which
differs and which is missing. Differences are found only when a trader hits one.

## Proposal

Write `docs/exchange-parity/matrix.md`: one row per member of `ExchangeAdapter`
and its ports, per field of `ExchangeCapabilities`, `TradingSupport` and
`AdapterStreams`, and per stream event a consumer can receive. Classes and rules
are in FEAT-1107.

Starting points at `72b559d63`, not yet analysed:

- `bitgetAdapter.ts` declares `supports.tpSl`, `leverageMarginMode` and
  `accountSettings` as false, and `streams.trades` as false.
- `bitgetAdapter.ts` resolves funding-rate history as an empty list.
- Only `bitunixWs.ts` exports a gap listener (phases `teardown`, `aborted`,
  `resume`) and a rejected-login listener. Both venues show the rejection toast.
- Both services re-read the account on their own after a login; Bitget also on
  some position pushes.
- Bitunix subscribes position, order, balance and TP/SL privately; Bitget order
  and position only, and no Bitget push has been observed live (BUG-1109).

## Acceptance criteria

- [ ] Every member of the port interfaces and every capability field in
      `src/services/exchange/types.ts` and `capabilityTypes.ts` has a row
- [ ] Every private and public stream event has a row; gap listener,
      rejected-login listener and re-read triggers each have their own
- [ ] Each row says same, different or missing per venue and names the
      implementing file
- [ ] Bitget behaviour that only code and vendor docs support is marked "not
      observed live"
- [ ] Every divergence has its own backlog item stating the money consequence,
      or links the item that already covers it

## Out of scope

Fixing divergences. Push or poll timing (FEAT-1111). Branches outside
`src/services/exchange/` (FEAT-1112, FEAT-1113).

## Open questions

None blocking.

## Links

- `src/services/exchange/types.ts`, `capabilityTypes.ts`, `bitunixAdapter.ts`,
  `bitgetAdapter.ts`
- `src/services/bitunixWs.ts`, `src/services/bitgetWs.ts`
- FEAT-1107, BUG-1109, BUG-1116
