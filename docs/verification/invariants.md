# Formal Verification & Invariant Catalog

Central map of Cachy's verified invariants, property-based test suites, and static architectural guards. Follow the repository rule: **link, never duplicate** — each invariant is defined and enforced in its linked test or formal specification.

## Verification Layers

| Layer | Tooling | Scope | Entry Points |
| :--- | :--- | :--- | :--- |
| **1. Property-Based Testing (PBT)** | `fast-check` (TS), `prop_tests.rs` (Rust) | Calculator math, OrderGate predicates, OMS model, exchange codecs, security boundaries, alert rule evaluation, JS/WASM indicator parity | [Bug-to-Property Matrix](../testing/bug-property-matrix.md) |
| **2. SMT Mathematical Proofs** | `z3-solver` (Z3) | Position sizing, liquidation/PnL arithmetic, monotonic account read ordering | `src/lib/calculators/calculator.smt.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| **3. State-Machine Model Checking** | `@informalsystems/quint` (Quint) | Concurrent OMS + Account WS/REST reconciliation, session epochs, mode isolation, ring buffer, watchdog; entry placement with attached protection | [`quint/oms_reconciliation.qnt`](quint/oms_reconciliation.qnt), [`quint/order_placement_attach.qnt`](quint/order_placement_attach.qnt) |
| **4. Static Architecture & Boundary Guards** | Vitest AST / regex / graph checks | Local-First Class A/B/C boundary, edition boundary, OrderGate bypass prevention, `decimal.js` enforcement, acyclic module graph | `src/tests/architecture/`, `scripts/audit-decimal.mjs`, `scripts/arch-cycles.mjs` |

Layer 3 is **randomized bounded model checking plus deterministic scenarios**, not an exhaustive proof: CI explores 500 traces × 30 steps per specification and replays every scripted interleaving (`run …Test`). A green run raises confidence and finds shallow violations; it does not cover every reachable state. `npm run verify:quint` additionally runs a negative control (a spec whose invariant is false from `init` must be rejected) and fails if any `run` name would be skipped by `quint test`'s default `--match '.*Test'`. `npm run verify:quint:mutations` then applies one deliberate mutation per guarded property and requires the targeted invariant to report a violation, so an invariant that no longer guards anything fails CI instead of passing quietly.

Because the model-checking step picks a random seed, a red run there is a finding, not flake: it prints the counterexample and the seed to replay with (`--seed=…`). A violation on a branch that did not touch the spec is still a property of the model — or of the code it mirrors. Re-running until it passes throws away the only signal that step produces.

## OMS & Account WS/REST Reconciliation Invariants

Modeled and checked in [`quint/oms_reconciliation.qnt`](quint/oms_reconciliation.qnt) against `src/services/accountReadOrder.ts`, `src/stores/account.svelte.ts`, `src/services/accountSession.svelte.ts`, and `src/services/omsService.ts`. "Checked by" names the evidence that actually fails when the property is removed.

| ID | Invariant | Checked by | Production Origin | Bugs / Features |
| :--- | :--- | :--- | :--- | :--- |
| `I1` | **Mode/Timestamp Pairing:** `snapshotMode` and `snapshotAt` are always set and cleared together. | Model (`invModeStampPaired`) | `src/stores/account.svelte.ts` (`#snapshotMode`, `#snapshotAt`, `markBalanceUnmeasured`, `reset`) | BUG-0565, IDEA-0563 |
| `I2` | **No Stale or Cross-Session REST Writes:** a REST response from an older session epoch, or with `seq <= applied` on its lane, never overwrites store state. | Scenario (`staleAndCrossSessionRestRejectedTest`) | `src/services/accountReadOrder.ts` (`AccountReadOrder.mayApply`) | BUG-0412, BUG-0587, FEAT-0026 |
| `I3` | **Paper Mode Isolation:** live WS pushes (`position`, `order`, `balance`) are refused while the snapshot is paper, and private WS teardown never demotes a paper snapshot. | Model (`invNoPaperContamination`) + scenario (`paperIsolationTest`) | `src/stores/account.svelte.ts` (`update*FromWs`, `markBalanceUnmeasured`) | BUG-0565 |
| `I4` | **No Silent Position Close:** a partial WS position update omitting `qty` never closes an open position or zeroes its size; only an explicit `CLOSE` event or explicit `qty === 0` closes it. | Model (`invNoSilentPositionClose`) + scenario (`partialWsPositionPreservationTest`) | `src/stores/account.svelte.ts` (`updatePositionFromWs`) | BUG-0058 |
| `I5` | **Orthogonal Metadata Preservation:** WS position updates preserve REST-only fields (`liquidationPrice`, `markPrice`, `marginRate`), OMS position updates preserve `positionId`/`positionMode`, and REST balance hydration preserves WS-only margin fields. | Model (`invMetadataPreserved`) + scenarios (`omsPositionMetadataMergeTest`, `restBalancePreservesWsMarginTest`) | `src/stores/account.svelte.ts` (`updatePositionFromWs`, `hydrateBalance`), `src/services/omsService.ts` (`updatePosition`) | BUG-0064, FEAT-0057 (position half only; the balance half cites no backlog ID) |
| `I6` | **Open Orders Non-Terminal:** `accountState.openOrders` never keeps an order whose status is in the store's close set. The WS adapter translates Bitget's lowercase statuses into that set (`normalizeBitgetOrderStatus`); the REST hydration path still stores the venue spelling, which is non-terminal by construction and therefore cannot reproduce the defect ([BUG-0860](../backlog/bugs/BUG-0860-bitget-rest-status-vocabulary.md)). | Model (`invOpenOrdersOnlyPending`) | `src/stores/account.svelte.ts` (`updateOrderFromWs`) | [BUG-0858](../backlog/bugs/BUG-0858-bitget-terminal-status-case.md), [BUG-0860](../backlog/bugs/BUG-0860-bitget-rest-status-vocabulary.md) |
| `I7` | **OMS Ring-Buffer Boundedness:** no write path leaves `omsService.orders` above `MAX_ORDERS`; venue updates and optimistic adds share one capacity-checked insert, and eviction prefers finalized orders and respects `PRESERVE_LATEST`. | Model (`invOmsRingBufferBounded`) + scenario (`omsOptimisticAddRespectsCapacityTest`) | `src/services/omsService.ts` (`insertOrder`, `pruneOrders`) | BUG-0003, [BUG-0859](../backlog/bugs/BUG-0859-optimistic-order-capacity-bypass.md) |
| `I8` | **Transition Observer Deduplication:** repeating an identical order status while resident in `omsService.orders` announces the transition at most once. Cross-eviction deduplication is delegated to `notificationService`, which suppresses repeats for `DUPLICATE_WINDOW_MS = 60_000` per `category:orderId`. | Scenario (`omsRingBufferDedupAndWatchdogTest`) | `src/services/omsService.ts` (`updateOrder`), `src/lib/notificationPolicy.ts` | FEAT-0025 |
| `I9` | **Optimistic Watchdog Safety:** `removeOrphanedOptimistic` only removes optimistic orders older than `thresholdMs` and never evicts confirmed venue orders. | Model (`invWatchdogNeverEvictsConfirmed`) | `src/services/omsService.ts` (`removeOrphanedOptimistic`) | — |
| `I10` | **Qualified Balance Exclusivity:** a balance snapshot is never simultaneously measured for both `live` and `paper`. | Structural — single `snapshotMode` field plus `readUsdtBalance(mode)`'s own gate; no separate model predicate is expressible | `src/stores/account.svelte.ts` (`readUsdtBalance`, `markBalanceUnmeasured`) | BUG-0565, IDEA-0563 |
| `I11` | **Active-Mode Snapshot Alignment:** whenever `snapshotMode` is set it strictly matches the active trading mode; `resetAccountSession` synchronously stamps `paper` before a live WS push can slip in. | Model (`invSnapshotMatchesActiveMode`) + scenario (`paperIsolationTest`) | `src/services/accountSession.svelte.ts`, `src/stores/account.svelte.ts` | BUG-0565 |

### Model Simplifications

Recorded so the model is not read as a stronger claim than it is:

- **Ticket lanes.** Production has four lanes (`accountReadOrder`, `leverageReadOrder`, `positionsReadOrder`, `pendingOrdersReadOrder`); balances take tickets from `accountReadOrder`, not a lane of their own. The spec models three lanes with a separate balance lane and omits leverage. A separate lane can only *accept more* than the shared counter would, so I2's guarantee is not strengthened by the split, but cross-lane starvation is not modeled.
- **Scale.** `MAX_ORDERS = 4`, `PRESERVE_LATEST = 2`, `OPTIMISTIC_TTL = 3`, six order ids, three position ids. Production is 2000 / 20 / 30 s.
- **Eviction order.** The model stamps a fresh insertion sequence on every update; production's `Map.set` keeps an existing key's original insertion position, so a re-updated order sits further back in production's eviction queue than in the model's. The size bound (I7) is unaffected. `omsOptimisticAddRespectsCapacityTest` asserts a specific victim, but only after four fresh inserts, where both orderings agree.
- **Balance metadata.** One boolean stands in for the five fields `hydrateBalance` preserves, so I5's balance half is a single-field check.
- **Terminal statuses.** The model treats `rejected` and `expired` as finalized. Production's `updateOrderFromWs` splices out only `FILLED`, `CANCELED`, and `PART_FILLED_CANCELED` and stores the other two in `openOrders`. I6 is therefore checked for the store's close set, not for every status the model calls terminal.


## Order Placement & Attach-Protection Invariants

Modeled and checked in [`quint/order_placement_attach.qnt`](quint/order_placement_attach.qnt) against `src/services/orderPlacementService.ts` (`placeEntryGroup`, `confirmProtection`, `anyOnPosition`, `replaceStop`) and the timed-out-entry path in `src/services/tradeService.ts`. The protocol has **no rollback and no emergency close**: an entry is never closed automatically (FEAT-0013, FEAT-0021). A stop that does not land is retried a bounded number of times and then reported as UNPROTECTED. "Mutation" names the change in `scripts/verify-quint-mutations.mjs` that the invariant must catch.

| ID | Invariant | Checked by | Production Origin | Bugs / Features |
| :--- | :--- | :--- | :--- | :--- |
| `P1` | **No Protected Claim Without the Own Stop:** a result reporting the stop `attached`/`placed` was settled by a read that saw the stop *this request* produced resting at the venue — or by `anyOnPosition`'s documented fail-open, when a same-price, same-side stop's position cannot be told apart from the entry's. | Model (`invProtectedClaimHasOwnStop`) + scenarios (`staleOrMismatchedStopDoesNotSettleTest`, `otherPositionStopDoesNotSettleTest`, `otherPositionFailOpenTest`); mutations: before-image ignored, price/side ignored, position filter removed | `matchesIntent`, `anyOnPosition`, `confirmProtection` | BUG-0502, BUG-0524 |
| `P2` | **An Open Entry Is Never Silent:** an entry open at the venue whose stop is not reported protected is reported loudly — `unprotected`, or status unknown ("check your open orders and positions") when the entry request timed out. | Model (`invOpenEntryNeverSilent`) + scenarios (`stopMissingReportedUnprotectedTest`, `timedOutEntryReportedUnknownTest`); mutations: `unprotected` never set, timeout reported as a plain rejection | `confirmProtection`, `placeEntryGroup` (`OrderStatusUnknownError` branch) | FEAT-0021 |
| `P3` | **One Entry, Never Closed, Bounded Retries:** the entry is sent once per placement and never closed by it; the stop is re-placed at most `STOP_RETRY_ATTEMPTS` times, and never where the venue has no standalone path. | Model (`invEntryOnceNeverClosedRetriesBounded`) + scenarios (`stopMissingReportedUnprotectedTest`, `stopRecoversOnRetryTest`, `noStandalonePathNoRetryTest`); mutations: unbounded retry, retry without a standalone path, retry re-sends the entry, auto-close on failure | `confirmProtection` retry loop, `replaceStop` | FEAT-0021, BUG-0290, BUG-0503 |
| `P4` | **A Rejected Entry Leaves Nothing:** a refused or rejected entry opens nothing, places no protection, re-places nothing, and is not reported unprotected. | Model (`invRejectedEntryLeavesNothing`) + scenario (`rejectedEntryLeavesNothingTest`); mutation: a rejected entry opens a position | `placeEntryGroup` (catch branch) | FEAT-0021 |
| `P5` | **No Take-Profit Claim Without the Own Target:** a result reporting the take-profit `attached`/`placed` is backed by a target this request produced resting at the venue. | Model (`invTargetClaimHasRestingOwnTarget`) + scenario (`attachedHappyPathTest`); mutation: target confirmed without a resting plan | `confirmProtection` (target half) | FEAT-0021 |
| `P6` | **An Entry Claim Describes an Entry:** `entryPlaced` is true only when the entry exists at the venue; a rejected or timed-out request never reports one. | Model (`invEntryClaimHasEntry`) + scenarios (`attachedHappyPathTest`, `rejectedEntryLeavesNothingTest`); mutation: rejected entry reported as placed | `placeEntryGroup` | FEAT-0021 |

### Model Simplifications (placement)

- **One placement per trace.** Concurrency is represented by the environment: the asynchronous attach step, and another placement putting a plan on the same symbol. Two placements racing each other through `confirmProtection` are not modeled.
- **Plan identity.** Every plan carries an id; production's id-less fallback to price plus side (the accepted residual in `matchesIntent`) is not modeled.
- **Candidates.** One plan of each kind (own, foreign, pre-existing, mismatched), all on the stop leg. The take-profit leg is modeled as this request's own plan appearing or not; a foreign plan settling the target half (production matches it the same way) is not modeled, so P5 is weaker than P1.
- **What "resting" means.** P1 is about the settling read. A stop the venue cancels after that read is outside the protocol.
- **Fail-open is a residual, not a guarantee.** `otherPositionFailOpenTest` records that a same-price, same-side stop on another hedge position settles the check when the entry's position id cannot be resolved. That matches production's stated design: a missing id must not turn a confirmation into a false alarm.

## Running Formal Checks

```bash
# Typecheck, run deterministic scenario tests, and run randomized bounded model checking
npm run verify:quint

# Deeper local run against the Rust evaluator
QUINT_BACKEND=rust QUINT_SAMPLES=10000 QUINT_STEPS=40 npm run verify:quint

# Prove each invariant catches a deliberate mutation of its guard
npm run verify:quint:mutations

# Run Z3 SMT formal tests
bash scripts/run-lowpri.sh npx vitest run --project=unit src/lib/calculators/calculator.smt.test.ts src/services/accountReadOrder.formal.test.ts
```

## Planned Extensions

Tracked in the backlog, not here:

- [FEAT-0856](../backlog/features/FEAT-0856-grid-ownership-model.md) — grid ownership and orphan recovery model.
- [FEAT-0857](../backlog/features/FEAT-0857-kani-technicals-wasm.md) — Kani harnesses for the WASM indicator kernels.
