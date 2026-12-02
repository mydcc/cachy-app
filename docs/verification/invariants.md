# Formal Verification & Invariant Catalog

Central map of Cachy's formally verified invariants, property-based test suites, and static architectural guards. Follow the repository rule: **link, never duplicate** — each invariant is defined and enforced in its linked test or formal specification.

## Verification Layers

| Layer | Tooling | Scope | Entry Points |
| :--- | :--- | :--- | :--- |
| **1. Property-Based Testing (PBT)** | `fast-check` (TS), `prop_tests.rs` (Rust) | Calculator math, OrderGate predicates, OMS model, exchange codecs, security boundaries, alert rule evaluation, JS/WASM indicator parity | [Bug-to-Property Matrix](../testing/bug-property-matrix.md) |
| **2. SMT Mathematical Proofs** | `z3-solver` (Z3) | Position sizing, liquidation/PnL arithmetic, monotonic account read ordering | `src/lib/calculators/calculator.smt.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| **3. State-Machine Model Checking** | `@informalsystems/quint` (Quint) | Concurrent OMS + Account WS/REST reconciliation, session epochs, mode isolation, ring buffer, watchdog | [`quint/oms_reconciliation.qnt`](quint/oms_reconciliation.qnt) |
| **4. Static Architecture & Boundary Guards** | Vitest AST / regex / graph checks | Local-First Class A/B/C boundary, edition boundary, OrderGate bypass prevention, `decimal.js` enforcement, acyclic module graph | `src/tests/architecture/`, `scripts/audit-decimal.mjs`, `scripts/arch-cycles.mjs` |

## OMS & Account WS/REST Reconciliation Invariants

Modeled and checked in [`quint/oms_reconciliation.qnt`](quint/oms_reconciliation.qnt) against `src/services/accountReadOrder.ts`, `src/stores/account.svelte.ts`, and `src/services/omsService.ts`.

| ID | Invariant | Production Origin | Bugs / Features Covered |
| :--- | :--- | :--- | :--- |
| `I1` | **Mode/Timestamp Pairing:** `snapshotMode` and `snapshotAt` are always set and cleared together. | `src/stores/account.svelte.ts` (`#snapshotMode`, `#snapshotAt`, `markBalanceUnmeasured`, `reset`) | BUG-0565, IDEA-0563 |
| `I2` | **No Stale or Cross-Session REST Writes:** A REST response from an older `accountEpoch` session or with `seq <= applied` on its lane (`positions`, `orders`, `balance`) never overwrites store state. | `src/services/accountReadOrder.ts` (`AccountReadOrder.mayApply`) | BUG-0412, BUG-0587, FEAT-0026 |
| `I3` | **Paper Mode Isolation:** Live WebSocket pushes (`position`, `order`, `balance`) are refused while `snapshotMode === "paper"`, and private WS teardown never demotes a paper snapshot. | `src/stores/account.svelte.ts` (`update*FromWs`, `markBalanceUnmeasured`) | BUG-0565 |
| `I4` | **No Silent Position Close:** A partial WS position update omitting `qty` never closes an open position or zeroes its size; only an explicit `CLOSE` event or explicit `qty === 0` closes it. | `src/stores/account.svelte.ts` (`updatePositionFromWs`) | BUG-0058 |
| `I5` | **Orthogonal Metadata Preservation:** WS position updates preserve REST-only fields (`liquidationPrice`, `markPrice`, `marginRate`) and OMS `positionId`/`positionMode`; REST balance hydration preserves WS-only margin fields. | `src/stores/account.svelte.ts` (`updatePositionFromWs`, `hydrateBalance`), `src/services/omsService.ts` (`updatePosition`) | BUG-0064, FEAT-0057 |
| `I6` | **Open Orders Non-Terminal:** `accountState.openOrders` contains only non-finalized orders; terminal WS statuses (`FILLED`, `CANCELED`, `PART_FILLED_CANCELED`) splice them out. | `src/stores/account.svelte.ts` (`updateOrderFromWs`) | — |
| `I7` | **OMS Ring-Buffer Boundedness:** `omsService.orders` never exceeds `MAX_ORDERS`; eviction prefers finalized orders and respects `PRESERVE_LATEST`. | `src/services/omsService.ts` (`updateOrder`, `pruneOrders`) | BUG-0003 |
| `I8` | **Transition Observer Deduplication:** Repeating an identical order status while resident in `omsService.orders` (e.g. REST poll + WS push repeating `filled`) announces the transition at most once. Cross-eviction deduplication after ring-buffer eviction is delegated to `notificationService` (confirmed by Quint trace exploration). | `src/services/omsService.ts` (`updateOrder`) | FEAT-0025 |
| `I9` | **Optimistic Watchdog Safety:** `removeOrphanedOptimistic` only removes optimistic orders older than `thresholdMs` and never evicts confirmed venue orders. | `src/services/omsService.ts` (`removeOrphanedOptimistic`) | — |
| `I10` | **Qualified Balance Exclusivity:** A balance snapshot is never simultaneously measured for both `live` and `paper` modes; private WS disconnect demotes `live` to unmeasured. | `src/stores/account.svelte.ts` (`readUsdtBalance`, `markBalanceUnmeasured`) | BUG-0565, IDEA-0563 |
| `I11` | **Active-Mode Snapshot Alignment:** Whenever `snapshotMode` is set, it strictly matches the active trading mode; `resetAccountSession` synchronously stamps `paper` before any live WS push can slip in. | `src/services/accountSession.svelte.ts`, `src/stores/account.svelte.ts` | BUG-0565 |

## Running Formal Checks

```bash
# Typecheck, run deterministic scenario tests, and run randomized bounded model checking
npm run verify:quint

# Run Z3 SMT formal tests
bash scripts/run-lowpri.sh npx vitest run --project=unit src/lib/calculators/calculator.smt.test.ts src/services/accountReadOrder.formal.test.ts
```

## Planned Extensions

- **Order Placement & Attach-Protection Protocol (Phase 2.2):** Quint model of `placeOrder` → SL/TP attachment → partial-failure rollback / emergency close.
- **Grid Bot Ownership & Orphan Recovery (Phase 2.3):** Quint model of grid leg lifecycle across restarts and venue desyncs.
- **Rust WASM Memory & Panic Freedom (Phase 2.4):** Kani harnesses for `technicals-wasm/` indicator kernels.
