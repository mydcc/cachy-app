// Copyright (C) 2026 MYDCT
//
// Formal specification of grid-bot ownership of a (symbol, side) slot: start,
// ladder placement, fills, stop, crash/restart, paper on/off, book reset and
// deletion, against a manual trader acting on the same symbol and side.
//
// Modeled directly against production code:
//   - src/services/alertEngine/gridRuntime.ts  (startGridInternal, placeMissingOrders,
//                                                stopGridInternal, reconcileGridUnlocked,
//                                                withGridLock, handleBookReset,
//                                                isSlotReservedForOther)
//   - src/services/alertEngine/gridState.ts    (findGridSlotConflict, reservedGridSlots,
//                                                isGridOccupyingSlot)
//   - src/services/paperExchange.ts            (PAPER_GRID_SLOT_RESERVED on every opening order)
//   - src/components/alerts/bots/BotsTab.svelte (confirmDelete; gridStore.deleteGrid
//                                                 itself is unguarded)
//
// Decisions encoded:
//   - ADR-0026 point 2 / ADR-0027 points 2, 7, 8: a (symbol, side) has one owner;
//     a grid refuses to start over a manual position or another bot
//   - ADR-0027 point 3: stopping cancels before it closes and leaves no orders behind
//   - ADR-0028 points 1, 4, 6: a grid executes against the paper account only;
//     reservations are per account, so a live position on the same symbol and
//     side is not a conflict
//
// Scale: one symbol and side, two grids, a two-level ladder, one manual trader.
// The account binding is by consequence level (ADR-0028 decision 1), so "the
// bot's account" is the paper account; there is no epoch counter to compare.

module grid_ownership {

  // ---------------------------------------------------------------------------
  // Types & constants
  // ---------------------------------------------------------------------------

  type Status =
    | SArmed
    | SActive
    | SPaused
    | SStopping
    | SClosed
    | SDeleted // the document is gone; its runtime record with it

  type Acct = Paper | Live

  type Kind =
    | KOpen  // opening limit order (grid:<id>:s<i>:open)
    | KClose // reduce-only counter-order (grid:<id>:s<i>:close)

  // A resting order. `seq` keeps two otherwise identical orders distinct, so a
  // duplicate placement is visible as a second element.
  type Leg = { seq: int, owner: int, slot: int, kind: Kind, acct: Acct }

  type OpKind = OpStart | OpReconcile | OpStop

  // An in-flight runtime call holding the grid's lock (withGridLock).
  // `pending` is the placement plan computed from one snapshot of the book.
  type Op = { id: int, kind: OpKind, pending: Set[(int, Kind)], failed: bool, prev: Status }

  pure val MANUAL = 0
  pure val GRIDS = Set(1, 2)
  pure val SLOTS = Set(0, 1)

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  var status: int -> Status       // persisted runtime record (gridStore)
  var legs: Set[Leg]              // resting orders, both accounts
  var filled: int -> Set[int]     // grid -> ladder slots holding a share of its paper position
  var manualPos: Set[Acct]        // where the manual trader holds a position on this side
  var paperOn: bool               // paper trading enabled (the grid's account is executing)
  var ops: int -> Set[Op]         // in-memory only; lost on a crash
  var seq: int

  // Ghost: a grid's own cancel / close removed an order it does not own, or one
  // on another account.
  var foreignTouches: int

  // BUG-0862: grids that accepted an order while they no longer occupied the
  // slot — the late placement across a book reset, or after the grid was
  // deleted. Recorded per grid, because the late order is not the end of it: it
  // can fill into a position, and its stop then runs beside a manual position.
  // The exemptions below follow this set instead of a stored flag, so a grid
  // that never took a late order stays checked.
  var lateOwnerGrids: Set[int]

  // ---------------------------------------------------------------------------
  // Helpers mirroring production predicates
  // ---------------------------------------------------------------------------

  // isGridOccupyingSlot
  pure def occupying(s: Status): bool = s == SActive or s == SPaused or s == SStopping

  // The grid has orders or a position on the paper book.
  def gridHolds(g: int): bool =
    legs.exists(l => l.owner == g and l.acct == Paper) or filled.get(g).size() > 0

  def manualHoldsPaper: bool =
    manualPos.contains(Paper) or legs.exists(l => l.owner == MANUAL and l.acct == Paper and l.kind == KOpen)

  // reservedGridSlots over readGrids(): a grid reserves the slot while it occupies
  // it or holds orders / a position there. Deleted grids are not in readGrids().
  def reservedByGridOtherThan(g: int): bool =
    GRIDS.exists(h => h != g and status.get(h) != SDeleted and (occupying(status.get(h)) or gridHolds(h)))

  // findGridSlotConflict on the paper book: another occupying grid, or any
  // position or opening order on the slot that this grid does not own.
  def startConflict(g: int): bool = or {
    GRIDS.exists(h => h != g and status.get(h) != SDeleted and occupying(status.get(h))),
    manualPos.contains(Paper),
    GRIDS.exists(h => h != g and filled.get(h).size() > 0),
    legs.exists(l => l.acct == Paper and l.kind == KOpen and l.owner != g),
  }

  // placeMissingOrders' plan: skip a slot with a resting order of this grid;
  // a filled slot gets its counter-order; an empty slot gets an opening order
  // only while the grid is active (paused grids place no openings).
  def plan(g: int, st: Status): Set[(int, Kind)] =
    SLOTS
      .filter(s => not(legs.exists(l => l.owner == g and l.slot == s and l.acct == Paper)))
      .filter(s => filled.get(g).contains(s) or st == SActive)
      .map(s => if (filled.get(g).contains(s)) (s, KClose) else (s, KOpen))

  // withGridLock: one in-flight call per grid.
  def lockFree(g: int): bool = ops.get(g) == Set()

  // BotsTab confirmDelete (src/components/alerts/bots/BotsTab.svelte): an armed or
  // closed grid without orders or a position.
  def deletable(g: int): bool =
    (status.get(g) == SArmed or status.get(g) == SClosed) and not(gridHolds(g))

  // cancelOrdersOwnedBy(gridId) on the paper book.
  pure def cancels(g: int, l: Leg): bool = l.owner == g and l.acct == Paper

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------

  action init = all {
    status' = GRIDS.mapBy(_ => SArmed),
    legs' = Set(),
    filled' = GRIDS.mapBy(_ => Set()),
    manualPos' = Set(),
    paperOn' = true,
    ops' = GRIDS.mapBy(_ => Set()),
    seq' = 0,
    foreignTouches' = 0,
    lateOwnerGrids' = Set(),
  }

  // ---------------------------------------------------------------------------
  // Grid runtime
  // ---------------------------------------------------------------------------

  // startGridInternal: everything from the conflict check to the `active` write
  // runs without an await, so check and claim are one step.
  action beginStart(g: int): bool = all {
    lockFree(g),
    paperOn,
    status.get(g) == SArmed or status.get(g) == SClosed,
    status.get(g) == SClosed implies not(gridHolds(g)), // "exposure-remaining"
    not(startConflict(g)),
    status' = status.set(g, SActive),
    ops' = ops.set(g, ops.get(g).union(Set({ id: seq, kind: OpStart, pending: plan(g, SActive), failed: false, prev: status.get(g) }))),
    legs' = legs,
    filled' = filled,
    manualPos' = manualPos,
    paperOn' = paperOn,
    seq' = seq + 1,
    foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // reconcileGridUnlocked for an active or paused grid (restart, resume, fills).
  action beginReconcile(g: int): bool = all {
    lockFree(g),
    paperOn,
    status.get(g) == SActive or status.get(g) == SPaused,
    ops' = ops.set(g, ops.get(g).union(Set({ id: seq, kind: OpReconcile, pending: plan(g, status.get(g)), failed: false, prev: status.get(g) }))),
    status' = status,
    legs' = legs,
    filled' = filled,
    manualPos' = manualPos,
    paperOn' = paperOn,
    seq' = seq + 1,
    foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // One placeGridOrder through OrderGate into the exchange. The order is routed
  // to whichever account is executing; the gate refuses a bot-stamped order
  // unless paper is on (BUG-0494); the paper exchange refuses an opening order
  // on a slot another grid reserves; a reduce-only order needs a position.
  // `gateOk` is every other refusal (budget, step size, venue rules).
  action placeStep(g: int, op: Op, entry: (int, Kind), gateOk: bool): bool = {
    val acct = if (paperOn) Paper else Live
    val accepted = and {
      gateOk,
      paperOn,
      entry._2 == KOpen implies not(reservedByGridOtherThan(g)),
      entry._2 == KClose implies filled.get(g).contains(entry._1),
    }
    val nextOp = { ...op, pending: op.pending.exclude(Set(entry)), failed: op.failed or not(accepted) }
    all {
      ops.get(g).contains(op),
      op.pending.contains(entry),
      ops' = ops.set(g, ops.get(g).exclude(Set(op)).union(Set(nextOp))),
      legs' =
        if (accepted) legs.union(Set({ seq: seq, owner: g, slot: entry._1, kind: entry._2, acct: acct }))
        else legs,
      seq' = if (accepted) seq + 1 else seq,
      status' = status,
      filled' = filled,
      manualPos' = manualPos,
      paperOn' = paperOn,
      foreignTouches' = foreignTouches,
      lateOwnerGrids' = if (accepted and not(occupying(status.get(g))))
        lateOwnerGrids.union(Set(g)) else lateOwnerGrids,
    }
  }

  // The call returns. A start with a refused placement cancels what it owns and
  // restores the previous record — even when that cancel throws (the rollback in
  // the catch block runs regardless).
  action finishPlacement(g: int, op: Op, cancelOk: bool): bool = {
    val rollingBack = op.kind == OpStart and op.failed
    val removed = if (rollingBack and cancelOk) legs.filter(l => cancels(g, l)) else Set()
    all {
      ops.get(g).contains(op),
      op.kind != OpStop,
      op.pending == Set(),
      ops' = ops.set(g, ops.get(g).exclude(Set(op))),
      legs' = legs.exclude(removed),
      foreignTouches' =
        foreignTouches + removed.filter(l => not(l.owner == g and l.acct == Paper)).size(),
      lateOwnerGrids' = lateOwnerGrids,
      status' =
        if (rollingBack and status.get(g) != SDeleted) status.set(g, op.prev) else status,
      filled' = filled,
      manualPos' = manualPos,
      paperOn' = paperOn,
      seq' = seq,
    }
  }

  action pause(g: int): bool = all {
    lockFree(g),
    status.get(g) == SActive,
    status' = status.set(g, SPaused),
    legs' = legs, filled' = filled, manualPos' = manualPos, paperOn' = paperOn,
    ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  action resume(g: int): bool = all {
    lockFree(g),
    paperOn,
    status.get(g) == SPaused,
    status' = status.set(g, SActive),
    ops' = ops.set(g, ops.get(g).union(Set({ id: seq, kind: OpReconcile, pending: plan(g, SActive), failed: false, prev: SPaused }))),
    legs' = legs, filled' = filled, manualPos' = manualPos, paperOn' = paperOn,
    seq' = seq + 1, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // stopGridInternal, first half: persist `stopping`, then cancel synchronously.
  // A cancel that throws returns "cancel-failed" with the grid left stopping.
  // Also how a restart resumes a persisted `stopping` grid.
  action beginStop(g: int, cancelOk: bool): bool = {
    val removed = if (cancelOk) legs.filter(l => cancels(g, l)) else Set()
    all {
      lockFree(g),
      paperOn,
      occupying(status.get(g)) or (status.get(g) == SClosed and gridHolds(g)),
      status' = status.set(g, SStopping),
      legs' = legs.exclude(removed),
      foreignTouches' =
        foreignTouches + removed.filter(l => not(l.owner == g and l.acct == Paper)).size(),
      lateOwnerGrids' = lateOwnerGrids,
      ops' = if (cancelOk) ops.set(g, ops.get(g).union(Set({ id: seq, kind: OpStop, pending: Set(), failed: false, prev: status.get(g) }))) else ops,
      filled' = filled,
      manualPos' = manualPos,
      paperOn' = paperOn,
      seq' = if (cancelOk) seq + 1 else seq,
    }
  }

  // Second half: close the owned position through the gate (paper only), then
  // write `closed`. A refused close leaves the grid stopping.
  action finishStop(g: int, op: Op, closeOk: bool): bool = {
    val hasPos = filled.get(g).size() > 0
    val closed = not(hasPos) or (closeOk and paperOn)
    all {
      ops.get(g).contains(op),
      op.kind == OpStop,
      ops' = ops.set(g, ops.get(g).exclude(Set(op))),
      filled' = if (closed) filled.set(g, Set()) else filled,
      status' = if (closed and status.get(g) == SStopping) status.set(g, SClosed) else status,
      legs' = legs,
      manualPos' = manualPos,
      paperOn' = paperOn,
      seq' = seq,
      foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
    }
  }

  // ---------------------------------------------------------------------------
  // Environment
  // ---------------------------------------------------------------------------

  // A resting order fills. The paper simulator does not tick while paper is off.
  action fill(l: Leg): bool = all {
    legs.contains(l),
    l.acct == Paper implies paperOn,
    legs' = legs.exclude(Set(l)),
    manualPos' = if (l.owner == MANUAL and l.kind == KOpen) manualPos.union(Set(l.acct)) else manualPos,
    filled' =
      if (l.owner == MANUAL) filled
      else if (l.kind == KOpen) filled.set(l.owner, filled.get(l.owner).union(Set(l.slot)))
      else filled.set(l.owner, filled.get(l.owner).exclude(Set(l.slot))),
    status' = status, paperOn' = paperOn, ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // The manual trader opens on whichever account is executing. On paper the
  // exchange refuses an opening order on a slot a grid reserves.
  action manualOpen(market: bool): bool = {
    val acct = if (paperOn) Paper else Live
    all {
      acct == Paper implies not(reservedByGridOtherThan(MANUAL)),
      manualPos' = if (market) manualPos.union(Set(acct)) else manualPos,
      legs' =
        if (market) legs
        else legs.union(Set({ seq: seq, owner: MANUAL, slot: 0, kind: KOpen, acct: acct })),
      seq' = if (market) seq else seq + 1,
      status' = status, filled' = filled, paperOn' = paperOn, ops' = ops, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
    }
  }

  action manualCloseOrCancel(acct: Acct): bool = all {
    manualPos.contains(acct) or legs.exists(l => l.owner == MANUAL and l.acct == acct),
    manualPos' = manualPos.exclude(Set(acct)),
    legs' = legs.filter(l => not(l.owner == MANUAL and l.acct == acct)),
    status' = status, filled' = filled, paperOn' = paperOn, ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // The trader switches paper trading on or off (gridRuntime.configure bumps
  // its generation; calls already in flight keep running).
  action togglePaper = all {
    paperOn' = not(paperOn),
    status' = status, legs' = legs, filled' = filled, manualPos' = manualPos,
    ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // Reload or crash: every in-flight call and lock is gone, the persisted
  // records and the book stay.
  action crash = all {
    ops' = GRIDS.mapBy(_ => Set()),
    status' = status, legs' = legs, filled' = filled, manualPos' = manualPos,
    paperOn' = paperOn, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // paperTradingService.resetBook → handleBookReset: the paper book is wiped and
  // every occupying grid is written `closed`. Calls in flight are not cancelled.
  action bookReset = all {
    legs' = legs.filter(l => l.acct == Live),
    filled' = GRIDS.mapBy(_ => Set()),
    manualPos' = manualPos.exclude(Set(Paper)),
    status' = GRIDS.mapBy(g => if (occupying(status.get(g))) SClosed else status.get(g)),
    paperOn' = paperOn, ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // BotsTab confirmDelete: only an armed or closed grid without a position or
  // resting orders on the paper book.
  action deleteGrid(g: int): bool = all {
    deletable(g),
    status' = status.set(g, SDeleted),
    legs' = legs, filled' = filled, manualPos' = manualPos, paperOn' = paperOn,
    ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  action step = any {
    nondet g = oneOf(GRIDS)
    any {
      beginStart(g),
      beginReconcile(g),
      pause(g),
      resume(g),
      nondet cancelOk = oneOf(Set(true, false))
      beginStop(g, cancelOk),
      deleteGrid(g),
      all {
        ops.get(g).size() > 0,
        nondet op = oneOf(ops.get(g))
        any {
          all {
            op.pending.size() > 0,
            nondet entry = oneOf(op.pending)
            nondet gateOk = oneOf(Set(true, false))
            placeStep(g, op, entry, gateOk),
          },
          nondet cancelOk = oneOf(Set(true, false))
          finishPlacement(g, op, cancelOk),
          nondet closeOk = oneOf(Set(true, false))
          finishStop(g, op, closeOk),
        },
      },
    },
    all {
      legs.size() > 0,
      nondet l = oneOf(legs)
      fill(l),
    },
    nondet market = oneOf(Set(true, false))
    manualOpen(market),
    nondet acct = oneOf(Set(Paper, Live))
    manualCloseOrCancel(acct),
    togglePaper,
    crash,
    bookReset,
  }

  // ---------------------------------------------------------------------------
  // Invariants
  // ---------------------------------------------------------------------------

  // Everyone holding the paper slot: grids that occupy it or hold orders or a
  // position there, and the manual trader.
  def paperOwners: Set[int] =
    GRIDS.filter(g => (status.get(g) != SDeleted and occupying(status.get(g))) or gridHolds(g))
      .union(if (manualHoldsPaper) Set(MANUAL) else Set())

  // BUG-0862, and the only thing G1 and G3 exempt. handleBookReset writes
  // `closed` without stopping calls in flight, and placeMissingOrders does not
  // re-check its grid between awaits; the paper exchange checks only other
  // grids' reservations, so a late order can land beside a manual position, can
  // fill into a position, and leaves a grid whose stop then runs beside a manual
  // position. All three keep a grid that took a late order in the slot's owner
  // set, so the exemption follows that grid rather than a stored flag:
  // G1 exempts a slot one of whose current owners is such a grid, G3 only a
  // deleted one that still holds. Every other grid stays checked, which a
  // recorded boolean could not promise. The two `...Bug0862Test` scenarios pin
  // that the path is reachable.
  def lateOrderOwnerOnSlot: bool =
    paperOwners.exists(o => lateOwnerGrids.contains(o))

  def deletedLateOrderOwner: bool =
    GRIDS.exists(g => lateOwnerGrids.contains(g) and status.get(g) == SDeleted and gridHolds(g))

  // G1 (ADR-0026 point 2, ADR-0027 points 2, 7, 8): at most one owner per slot.
  val invSingleOwner = lateOrderOwnerOnSlot or paperOwners.size() <= 1

  // G2 (ADR-0028): a grid's orders sit on its own account only, and a grid's
  // cancel never removes an order it does not own or one on another account.
  val invGridActsOnOwnAccountOnly = and {
    legs.forall(l => l.owner != MANUAL implies l.acct == Paper),
    foreignTouches == 0,
  }

  // G3: no orphan loses its owner — every grid order or position belongs to a
  // grid that still exists, so exactly one grid can adopt or clean it up.
  val invNoOwnerlessOrphan =
    deletedLateOrderOwner or GRIDS.forall(g => gridHolds(g) implies status.get(g) != SDeleted)

  // G4: one resting order per ladder slot; an opening order only on an empty
  // slot, a counter-order only on a filled one — a restart never re-opens a level.
  val invNoDuplicateLeg = GRIDS.forall(g => SLOTS.forall(s => and {
    legs.filter(l => l.owner == g and l.slot == s).size() <= 1,
    filled.get(g).contains(s) implies not(legs.exists(l => l.owner == g and l.slot == s and l.kind == KOpen)),
    not(filled.get(g).contains(s)) implies not(legs.exists(l => l.owner == g and l.slot == s and l.kind == KClose)),
  }))

  val invAllSafety = and {
    invSingleOwner,
    invGridActsOnOwnAccountOnly,
    invNoOwnerlessOrphan,
    invNoDuplicateLeg,
  }

  // ---------------------------------------------------------------------------
  // Scenario helpers: the in-flight call of a grid is unique (its lock).
  // ---------------------------------------------------------------------------

  pure val NO_OP: Op = { id: -1, kind: OpReconcile, pending: Set(), failed: false, prev: SArmed }
  pure val NO_LEG: Leg = { seq: -1, owner: -1, slot: -1, kind: KOpen, acct: Paper }

  def theOp(g: int): Op = ops.get(g).fold(NO_OP, (_, o) => o)

  action placeFor(g: int, slot: int, kind: Kind, gateOk: bool): bool = all {
    ops.get(g).size() == 1,
    placeStep(g, theOp(g), (slot, kind), gateOk),
  }

  action finishFor(g: int, cancelOk: bool): bool = all {
    ops.get(g).size() == 1,
    finishPlacement(g, theOp(g), cancelOk),
  }

  action finishStopFor(g: int, closeOk: bool): bool = all {
    ops.get(g).size() == 1,
    finishStop(g, theOp(g), closeOk),
  }

  action fillOf(owner: int, slot: int, kind: Kind): bool = {
    val matching = legs.filter(l => l.owner == owner and l.slot == slot and l.kind == kind)
    all {
      matching.size() == 1,
      fill(matching.fold(NO_LEG, (_, l) => l)),
    }
  }

  // The production refusal each guard mirrors, as a state predicate. `fail()`
  // is used only as the last step of a run: it leaves no state to continue from.
  def startRefused(g: int): bool = startConflict(g) or not(paperOn)
  def manualPaperOpenRefused: bool = reservedByGridOtherThan(MANUAL)

  action stutter = all {
    status' = status, legs' = legs, filled' = filled, manualPos' = manualPos,
    paperOn' = paperOn, ops' = ops, seq' = seq, foreignTouches' = foreignTouches, lateOwnerGrids' = lateOwnerGrids,
  }

  // Advance grid g's in-flight work by one deterministic step: place the next
  // pending order (gate accepts), else return the call, else do nothing.
  action settle(g: int): bool = {
    val placing = ops.get(g).filter(o => o.pending.size() > 0)
    val anyOp = ops.get(g).fold(NO_OP, (_, o) => o)
    if (placing.size() > 0) {
      val op = placing.fold(NO_OP, (_, o) => o)
      placeStep(g, op, op.pending.fold((-1, KOpen), (_, e) => e), true)
    } else if (ops.get(g).size() > 0) {
      if (anyOp.kind == OpStop) finishStop(g, anyOp, true) else finishPlacement(g, anyOp, true)
    } else stutter
  }

  action tryReconcile(g: int): bool =
    if (lockFree(g) and paperOn and (status.get(g) == SActive or status.get(g) == SPaused)) beginReconcile(g)
    else stutter

  action tryDelete(g: int): bool = if (deletable(g)) deleteGrid(g) else stutter

  def pendingOf(g: int): Set[(int, Kind)] = ops.get(g).fold(Set(), (acc, op) => acc.union(op.pending))

  // ---------------------------------------------------------------------------
  // Scenarios (gridRuntime.test.ts failure modes and ADR decisions)
  // ---------------------------------------------------------------------------

  // ADR-0027 point 8: a second grid on the same (symbol, side) is refused.
  run secondGridRefusedOnOccupiedSlotTest = {
    init
      .then(beginStart(1))
      .expect(and { startRefused(2), invAllSafety })
      .then(beginStart(2).fail())
  }

  // "enforces (symbol, side) exclusivity against manual positions": both ways.
  run manualAndGridExcludeEachOtherTest = {
    init
      .then(manualOpen(true))
      .expect(startRefused(1))
      .then(manualCloseOrCancel(Paper))
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .expect(and { manualPaperOpenRefused, invAllSafety })
      .then(manualOpen(false).fail())
  }

  // ADR-0028 point 6: a live position on the same symbol and side is another
  // account's reservation, not a conflict.
  run livePositionDoesNotBlockGridTest = {
    init
      .then(togglePaper)
      .then(manualOpen(true))
      .then(togglePaper)
      .then(beginStart(1))
      .expect(and { status.get(1) == SActive, manualPos == Set(Live), invAllSafety })
  }

  // "mid-ladder reload": a restart re-plans only the slot with no resting order.
  run restartDoesNotDuplicateLegTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(crash)
      .then(beginReconcile(1))
      .expect(pendingOf(1) == Set((1, KOpen)))
      .then(placeFor(1, 1, KOpen, true))
      .then(finishFor(1, true))
      .expect(and { legs.filter(l => l.owner == 1).size() == 2, invAllSafety })
  }

  // "rebalances filled levels into reduce-only counter-orders": after a fill and
  // a restart the level gets its counter-order, never a second opening order.
  run filledLevelGetsCounterNotReopenTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(placeFor(1, 1, KOpen, true))
      .then(finishFor(1, true))
      .then(fillOf(1, 0, KOpen))
      .then(crash)
      .then(beginReconcile(1))
      .expect(pendingOf(1) == Set((0, KClose)))
      .then(placeFor(1, 0, KClose, true))
      .then(finishFor(1, true))
      .expect(invAllSafety)
  }

  // "recovers cleanly from a persisted stopping state (crash between cancel and
  // close)": the stop resumes, closes, and leaves nothing behind.
  run stopResumesAfterCrashTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(placeFor(1, 1, KOpen, true))
      .then(finishFor(1, true))
      .then(fillOf(1, 0, KOpen))
      .then(beginStop(1, true))
      .then(crash)
      .expect(status.get(1) == SStopping)
      .then(beginStop(1, true))
      .then(finishStopFor(1, true))
      .expect(and {
        status.get(1) == SClosed,
        not(gridHolds(1)),
        invAllSafety,
      })
  }

  // "rolls back partial orders and restores pre-start state on OrderGate startup
  // refusal" — and when that cancel throws, the leftover stays the grid's own:
  // no other grid can take the slot, and a restart adopts it without a duplicate.
  run failedStartRollbackKeepsLeftoverOwnedTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(placeFor(1, 1, KOpen, false))
      .then(finishFor(1, false))
      .expect(and { status.get(1) == SArmed, gridHolds(1), startRefused(2), invAllSafety })
      .then(beginStart(1))
      .expect(and { pendingOf(1) == Set((1, KOpen)), invAllSafety })
  }

  // The delete guard: a grid that still holds an order cannot be deleted.
  run deleteRefusedWhileHoldingTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(placeFor(1, 1, KOpen, false))
      .then(finishFor(1, false))
      .then(deleteGrid(1).fail())
  }

  // "refuses send-level or disabled-paper execution": paper turned off in the
  // middle of a start refuses the next order instead of routing it live.
  run accountSwitchRefusesPlacementTest = {
    init
      .then(beginStart(1))
      .then(togglePaper)
      .then(placeFor(1, 0, KOpen, true))
      .expect(not(legs.exists(l => l.acct == Live)))
      .then(placeFor(1, 1, KOpen, true))
      .then(finishFor(1, true))
      .expect(and { status.get(1) == SArmed, legs == Set(), invAllSafety })
  }

  // BUG-0862: a book reset closes the grid but not its in-flight start; a manual
  // trade takes the slot; the late grid order still lands beside it.
  run bookResetLateGridOrderBug0862Test = {
    init
      .then(beginStart(1))
      .then(bookReset)
      .then(manualOpen(true))
      .then(placeFor(1, 0, KOpen, true))
      .expect(and {
        lateOrderOwnerOnSlot,
        paperOwners == Set(MANUAL, 1),
      })
  }

  // BUG-0862: the same race with the closed grid deleted meanwhile leaves an
  // order whose owner no longer exists and reserves nothing.
  run deletedGridLateOrderBug0862Test = {
    init
      .then(beginStart(2))
      .then(bookReset)
      .then(deleteGrid(2))
      .then(placeFor(2, 1, KOpen, true))
      .expect(and {
        lateOrderOwnerOnSlot,
        deletedLateOrderOwner,
        gridHolds(2),
        status.get(2) == SDeleted,
        not(reservedByGridOtherThan(MANUAL)),
      })
  }

  // ---------------------------------------------------------------------------
  // Invariant-only scenarios: drive the interleaving a mutation needs and assert
  // nothing but the invariant, so a red run means the invariant itself broke.
  // Random simulation rarely reaches these chains (six to eight specific steps).
  // ---------------------------------------------------------------------------

  // G4 under a restart: reconciling a fully placed ladder places nothing new.
  run restartReconcileKeepsOneOrderPerLevelTest = {
    init
      .then(beginStart(1))
      .then(settle(1)).then(settle(1)).then(settle(1))
      .then(crash)
      .then(tryReconcile(1))
      .then(settle(1)).then(settle(1)).then(settle(1))
      .expect(invNoDuplicateLeg)
  }

  // G4 under concurrency: a second reconcile while one is in flight is held by
  // the lock, so a filled level gets one counter-order, not two.
  run concurrentReconcileHeldByLockTest = {
    init
      .then(beginStart(1))
      .then(settle(1)).then(settle(1)).then(settle(1))
      .then(fillOf(1, 0, KOpen))
      .then(tryReconcile(1))
      .then(tryReconcile(1))
      .then(settle(1)).then(settle(1)).then(settle(1)).then(settle(1))
      .expect(invNoDuplicateLeg)
  }

  // G3: a grid whose failed start left an order behind cannot be deleted.
  run leftoverOrderBlocksDeletionTest = {
    init
      .then(beginStart(1))
      .then(placeFor(1, 0, KOpen, true))
      .then(placeFor(1, 1, KOpen, false))
      .then(finishFor(1, false))
      .then(tryDelete(1))
      .expect(invNoOwnerlessOrphan)
  }
}
