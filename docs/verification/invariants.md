# Formal Verification & Invariant Catalog

Central map of Cachy's verified invariants, property-based test suites, and static architectural guards. Follow the repository rule: **link, never duplicate** — each invariant is defined and enforced in its linked test or formal specification.

## Verification Layers

| Layer | Tooling | Scope | Entry Points |
| :--- | :--- | :--- | :--- |
| **1. Property-Based Testing (PBT)** | `fast-check` (TS), `prop_tests.rs` (Rust) | Calculator math, OrderGate predicates, OMS model, exchange codecs, security boundaries, alert rule evaluation, JS/WASM indicator parity | [Bug-to-Property Matrix](../testing/bug-property-matrix.md) |
| **2. SMT Mathematical Proofs** | `z3-solver` (Z3) | Position sizing, liquidation/PnL arithmetic, monotonic account read ordering | `src/lib/calculators/calculator.smt.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| **3. State-Machine Model Checking** | `@informalsystems/quint` (Quint) | Concurrent OMS + Account WS/REST reconciliation, session epochs, mode isolation, ring buffer, watchdog; entry placement with attached protection; grid-bot slot ownership | [`quint/oms_reconciliation.qnt`](quint/oms_reconciliation.qnt), [`quint/order_placement_attach.qnt`](quint/order_placement_attach.qnt), [`quint/grid_ownership.qnt`](quint/grid_ownership.qnt) |
| **4. Exhaustive Enumeration** | `cargo test` (Rust) | WASM oscillator kernels: RSI/MFI, Stochastic %K, Williams %R — every input of a stated finite domain | [`technicals-wasm/src/kernels.rs`](../../technicals-wasm/src/kernels.rs) |
| **5. Static Architecture & Boundary Guards** | Vitest AST / regex / graph checks | Local-First Class A/B/C boundary, edition boundary, OrderGate bypass prevention, `decimal.js` enforcement, acyclic module graph | `src/tests/architecture/`, `scripts/audit-decimal.mjs`, `scripts/arch-cycles.mjs` |

Layer 3 is **randomized bounded model checking plus deterministic scenarios**, not an exhaustive proof: CI explores 500 traces × 30 steps per specification and replays every scripted interleaving (`run …Test`). A green run raises confidence and finds shallow violations; it does not cover every reachable state. `npm run verify:quint` additionally runs a negative control (a spec whose invariant is false from `init` must be rejected) and fails if any `run` name would be skipped by `quint test`'s default `--match '.*Test'`. `npm run verify:quint:mutations` then applies one deliberate mutation per guarded property and requires the targeted invariant to report a violation, so an invariant that no longer guards anything fails CI instead of passing quietly. Where a violation needs a chain of steps random simulation does not draw, the mutation names an invariant-only scenario instead, which must pass on the real spec and fail on the mutated one with the invariant's own `expect`.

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
| `I6` | **Open Orders Non-Terminal:** `accountState.openOrders` never keeps an order whose status is in the store's close set. The WS adapter and both Bitget order reads translate the venue's lowercase statuses (`normalizeBitgetOrderStatus`); the pending read returns non-terminal orders only, so the close set stays fed by the WS path ([BUG-0860](../backlog/bugs/BUG-0860-bitget-rest-status-vocabulary.md)). | Model (`invOpenOrdersOnlyPending`) | `src/stores/account.svelte.ts` (`updateOrderFromWs`) | [BUG-0858](../backlog/bugs/BUG-0858-bitget-terminal-status-case.md), [BUG-0860](../backlog/bugs/BUG-0860-bitget-rest-status-vocabulary.md) |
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
| `P2` | **An Open Entry Is Never Silent:** an entry open at the venue whose stop is not reported protected is reported loudly — `unprotected`, or status unknown ("check your open orders and positions") when the entry request timed out or the stop's plans could not be read (`protectionKnown: false`, BUG-0941; the Quint model does not cover the second case yet). | Model (`invOpenEntryNeverSilent`) + scenarios (`stopMissingReportedUnprotectedTest`, `timedOutEntryReportedUnknownTest`); mutations: `unprotected` never set, timeout reported as a plain rejection | `confirmProtection`, `placeEntryGroup` (`OrderStatusUnknownError` branch) | FEAT-0021 |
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

## Grid-Bot Ownership Invariants

Modeled and checked in [`quint/grid_ownership.qnt`](quint/grid_ownership.qnt) against `src/services/alertEngine/gridRuntime.ts` (`startGridInternal`, `placeMissingOrders`, `stopGridInternal`, `reconcileGridUnlocked`, `withGridLock`, `handleBookReset`), `src/services/alertEngine/gridState.ts` (`findGridSlotConflict`, `reservedGridSlots`), the reservation check in `src/services/paperExchange.ts`, and the delete guard in `src/components/alerts/bots/BotsTab.svelte` (`confirmDelete`). One `(symbol, side)`, two grids, a two-level ladder, and a manual trader on both accounts; crash/restart, paper on/off and book reset are environment steps.

| ID | Invariant | Checked by | Production Origin | ADRs / Bugs |
| :--- | :--- | :--- | :--- | :--- |
| `G1` | **One Owner per Slot:** on the paper book, at most one of — a grid occupying the slot, a grid holding orders or a position there, the manual trader — holds `(symbol, side)`. | Model (`invSingleOwner`) + scenarios (`secondGridRefusedOnOccupiedSlotTest`, `manualAndGridExcludeEachOtherTest`); mutations: start ignores another grid, start ignores a manual position, exchange books a manual order on a grid slot, exchange books a grid's late order after a book reset (scenario) | `findGridSlotConflict`; check and `active` write with no await between; `isGridSlotReservedForOther` and `isGridEntryRefused` in `paperExchange` | ADR-0026 (2), ADR-0027 (2, 7, 8); [BUG-0862](../backlog/bugs/BUG-0862-grid-placement-survives-book-reset.md) |
| `G2` | **A Grid Acts on Its Own Account Only:** on the paper book, every grid order sits there, and a grid's cancel removes only its own paper orders — never another owner's, never a live one. Live grids are the separate, gated path of [ADR-0031](../adr/0031-a-live-grid-trades-one-account-inside-the-traders-own-limits.md) and are not modeled here. | Model (`invGridActsOnOwnAccountOnly`) + scenarios (`livePositionDoesNotBlockGridTest`, `accountSwitchRefusesPlacementTest`); mutations: gate routes a bot order live, stop cancels by symbol. Both halves are regression guards: no unmutated trace can violate them, because `placeStep` books only while paper is on and every removal goes through `cancels`. | OrderGate paper-only bot lane (BUG-0494), `cancelOrdersOwnedBy` | ADR-0028 (1, 4, 6) |
| `G3` | **No Ownerless Orphan:** every grid order or position belongs to a grid that still exists, so the one grid that can adopt it (by `botId` and client order id) or clean it up is still there. | Model (`invNoOwnerlessOrphan`) + scenarios (`failedStartRollbackKeepsLeftoverOwnedTest`, `deleteRefusedWhileHoldingTest`, `leftoverOrderBlocksDeletionTest`); mutations: a grid holding orders can be deleted (scenario), exchange books the late order of a deleted grid (scenario) | `confirmDelete` in `src/components/alerts/bots/BotsTab.svelte` (calls `removeGrid`; `gridStore.deleteGrid` itself is unguarded), start rollback | ADR-0027 (3); [BUG-0862](../backlog/bugs/BUG-0862-grid-placement-survives-book-reset.md) |
| `G4` | **No Duplicate Level:** one resting order per grid level; an opening order only on an empty level, a counter-order only on a filled one — a restart or a concurrent reconcile never re-opens a level. | Model (`invNoDuplicateLeg`) + scenarios (`restartDoesNotDuplicateLegTest`, `filledLevelGetsCounterNotReopenTest`, `restartReconcileKeepsOneOrderPerLevelTest`, `concurrentReconcileHeldByLockTest`); mutations: plan ignores resting orders (scenario), plan re-opens a filled level, reconcile without the lock (scenario) | `placeMissingOrders` (`restingByClientId`, `latestSlotFill`), `withGridLock` | ADR-0027 (4) |

**Resolved finding.** The model found [BUG-0862](../backlog/bugs/BUG-0862-grid-placement-survives-book-reset.md): a placement in flight across a paper book reset was not re-checked and could land beside a manual position or, after the closed grid was deleted, with no owner. The paper exchange now asks again at the last point (`isGridEntryRefused`): a grid's opening order is refused unless its grid is still stored, active and alone on the slot, and `placeMissingOrders` ends a pass once a book reset, a delete or a reconfigure lands between its awaits. `G1` and `G3` hold without exemption; `bookResetLateGridOrderBug0862Test` and `deletedGridLateOrderBug0862Test` pin the refusal, and two invariant-only scenarios carry the mutations.

### Model Simplifications (grid)

- **Account binding.** The item spoke of an "account epoch". Production binds a grid by consequence level (ADR-0028 decision 1): `simulate` means the paper account, with no epoch counter. `G2` therefore checks the account each order lands on; paper on/off and `configure()`'s generation are modeled as routing plus the gate's paper-only refusal.
- **Quantities.** A level is filled or not; the position is the set of filled levels. Partial fills, `gridOwnedAmount` and manual adds into a grid position (`allowManualGridAdds`) are not modeled.
- **Trend filter, start trigger, stop-out.** Not modeled; they change which orders are wanted, not who owns the slot.
- **The exchange's cross-grid check on a grid order, and the manual half of its entry check.** An active grid's reservation already keeps a manual entry and another grid off its slot, and since BUG-0862 the entry check refuses a grid that is no longer active, so neither half is load-bearing in the model and neither has a mutation of its own. Both stay in production as defence in depth.
- **Random reach.** Simulation reaches every witness listed in the PR but rarely the six-to-eight-step chains behind a duplicate level or a deleted holder; those mutations are caught by invariant-only scenarios.
## Indicator Kernel Invariants

Checked in [`technicals-wasm/src/kernels.rs`](../../technicals-wasm/src/kernels.rs) (`mod exhaustive`) against the kernels the WASM calculator calls from `initialize`, `update` and `shift`. Each test walks **every** input of its domain, so on that domain the property is proven, not sampled; it is not a proof for inputs outside it. Kani was tried first and could not decide `rust_decimal`'s division in useful time — [FEAT-0857](../backlog/features/FEAT-0857-kani-technicals-wasm.md) has the measurements.

Domains: **grid** = every mantissa `0..=255` at every scale `0..=4` (1 280 values); **window grid** = the same with mantissas `0..=63` (320 values); **small** = every whole number `-128..=127`; **extremes** = 14 values from `0` and `1e-28` to `Decimal::MAX`.

| ID | Invariant | Domain | Production Origin | Bugs |
| :--- | :--- | :--- | :--- | :--- |
| `K1` | **RSI/MFI bounded:** `ratio_oscillator(up, down)` never panics and lies in `[0, 100]`; reads exactly 100 when `down = 0`, exactly 0 when `up = 0 < down`, `>= 50` when `up >= down` and `<= 50` when `up <= down`. | all grid pairs, all extreme pairs | RSI in `update`, MFI in `update` | BUG-0315, BUG-0849 |
| `K2` | **%K and %R bounded on a well-formed window:** for `low <= close <= high`, `stochastic_k` lies in `[0, 100]` and `williams_r` in `[-100, 0]`; they agree (`%K − %R = 100` within `1e-24`); a flat window reads 50 / −50, a close at the high 100 / 0 and at the low 0 / −100. | well-formed small, window-grid and extreme triples | Stochastic in `initialize`, `update`, `shift`; Williams %R in `update` | — |
| `K3` | **%K and %R panic-free on any window of small magnitude**, well-formed or not. | all small triples | same | — |

Not covered: an ill-formed window at extreme magnitude **panics** — [BUG-0863](../backlog/bugs/BUG-0863-oscillator-kernel-overflow-on-close-outside-window.md), pinned by `bug_0863_…` tests that go red once it is fixed. The window loops' slice indexing in `lib.rs` is sampled by `prop_tests.rs`, not proven. Five deliberate kernel mutations were each caught by the property they break (FEAT-0857).

## Running Formal Checks

```bash
# Typecheck, run deterministic scenario tests, and run randomized bounded model checking
npm run verify:quint

# Deeper local run against the Rust evaluator
QUINT_BACKEND=rust QUINT_SAMPLES=10000 QUINT_STEPS=40 npm run verify:quint

# Prove each invariant catches a deliberate mutation of its guard
npm run verify:quint:mutations

# Walk the indicator kernels' domains exhaustively (~36 s)
cargo test --manifest-path technicals-wasm/Cargo.toml --lib kernels::

# Run Z3 SMT formal tests
bash scripts/run-lowpri.sh npx vitest run --project=unit src/lib/calculators/calculator.smt.test.ts src/services/accountReadOrder.formal.test.ts
```
