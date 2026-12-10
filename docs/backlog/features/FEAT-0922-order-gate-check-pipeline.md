---
id: FEAT-0922
title: Run OrderGate.verify as a chain of named checks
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
---

# FEAT-0922 — Run `OrderGate.verify` as a chain of named checks

## Problem

`OrderGate.verify()` in `src/services/orderGate.ts` was a 439-line method with
a cyclomatic complexity of 103. Size, prices, TP/SL direction, account state
and margin already lived in `checkX(intent, checked)` methods; kill switch,
provenance, live grid hold, account, symbol, exchange capabilities, side,
reduce-only and the ID checks were still inline. The refusal precedence — the
property every gate test depends on — had to be read off 400 lines.

## Proposal

Move each inline block, verbatim, into a method of the existing shape
`check…(intent, checked): OrderRefusal | null`, and make `verify` a `??` chain
over all checks in the old order. `??` stops at the first refusal, so the
chain is both the precedence and the audit trail (`checked`).

New methods: `checkKillSwitch`, `checkProvenance` (incl. the live grid hold),
`checkAccountIdentity`, `checkSymbol` (incl. symbol status and API support),
`checkCapabilities`, `checkSide`, `checkCloseAndIdentity` (reduce-only,
position ID, order ID), `checkExposure` (account state and margin, for
`open`/`add`/`grid` only), `checkRiskLimits`, `checkConfirmation`.

## Acceptance criteria

- [x] No check, condition, refusal payload or `checked` entry changes; blocks move verbatim, `return refuse(x)` becomes `return x`
- [x] A differential run of the new `verify` against the `develop` copy returns the same verdict and `checked` trail for 60 000 generated intents across three perturbation rates, reaching every refusal field and 4 168 approvals
- [x] Swapping two checks in the chain, or dropping one `checked` entry, makes that differential run fail
- [x] `verify` drops from complexity 103 / 439 lines to 14 / 27 lines; no new method exceeds 27
- [x] All OrderGate, trade service and architecture tests pass unchanged

## Out of scope

- `checkSize` (complexity 39) and the other existing `check…` methods.
- Any change to what the gate refuses or in which order.

## Open questions

None.

## Links

- `src/services/orderGate.ts`
- `src/services/orderGate.prop.test.ts`
