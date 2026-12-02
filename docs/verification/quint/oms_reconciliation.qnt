// Copyright (C) 2026 MYDCT
//
// Formal specification of Cachy's Order Management System (OMS) and Account
// WebSocket / REST reconciliation protocol.
//
// Modeled directly against production code:
//   - src/services/accountReadOrder.ts  (session epoch & per-lane monotonic tickets)
//   - src/stores/account.svelte.ts      (WS/REST reconciliation, mode isolation, metadata merge)
//   - src/services/omsService.ts        (ring buffer, optimistic watchdog, transition dedup)
//
// Historical bugs & features formally verified here:
//   - BUG-0003: OMS ring buffer boundedness and PRESERVE_LATEST protection
//   - BUG-0058: Partial WS position push without qty must never close an open position
//   - BUG-0064: Partial WS position push without positionId/positionMode preserves known values
//   - BUG-0412 / BUG-0587 / FEAT-0026: Stale / cross-session REST responses cannot overwrite newer state
//   - BUG-0565: Live WS pushes must never contaminate a paper-mode snapshot
//   - FEAT-0025: Transition observer deduplicates repeated terminal status reports
//   - FEAT-0057: REST balance hydration preserves WS-only margin fields; WS preserves REST position fields
//   - IDEA-0563: Private WS teardown demotes live balance to unmeasured without touching paper snapshots
//   - BUG-0858: Bitget terminal order statuses are lowercase (model scope: Bitunix's close set)
//   - BUG-0859: addOptimisticOrder bypasses the ring-buffer capacity check
//
// One module on purpose: the eight checked invariants and the eight scenarios
// share a single state schema, so splitting the file would split the state
// relation and turn every cross-cutting invariant into a duplicated definition.

module oms_reconciliation {

  // ---------------------------------------------------------------------------
  // Types & Small-Scope Constants (tractable for bounded model checking)
  // ---------------------------------------------------------------------------

  type Mode =
    | ModeNone
    | ModeLive
    | ModePaper

  type OrderStatus =
    | OrdPending
    | OrdFilled
    | OrdCancelled
    | OrdRejected
    | OrdExpired

  type ReadTicket = {
    seq: int,
    session: int,
    mode: Mode,
  }

  type AccPosition = {
    size: int,
    hasRestFields: bool, // liquidationPrice / markPrice / marginRate (REST-only)
  }

  type OmsOrder = {
    status: OrderStatus,
    isOptimistic: bool,
    insertedAt: int,
    insertSeq: int,
  }

  type OmsPosition = {
    amount: int,
    hasPosId: bool,
    hasPosMode: bool,
  }

  // Scaled-down ring buffer parameters preserving exact algorithmic structure
  // (production: MAX_ORDERS = 2000, PRESERVE_LATEST = 20, OPTIMISTIC_TTL = 30000ms).
  pure val MAX_ORDERS = 4
  pure val PRESERVE_LATEST = 2
  pure val OPTIMISTIC_TTL = 3

  pure val ORDER_IDS = Set(1, 2, 3, 4, 5, 6)
  pure val POS_IDS = Set(1, 2, 3)

  pure def isFinalized(s: OrderStatus): bool =
    s == OrdFilled or s == OrdCancelled or s == OrdRejected or s == OrdExpired

  pure def mapRemove(m: int -> a, k: int): int -> a =
    m.keys().exclude(Set(k)).mapBy(id => m.get(id))

  // ---------------------------------------------------------------------------
  // State Variables
  // ---------------------------------------------------------------------------

  // Logical clock (strictly positive once stamped)
  var clock: int

  // Active trading mode (ModeLive or ModePaper) managed by resetAccountSession
  var activeMode: Mode

  // Session epoch & per-lane monotonic read-order tickets (accountReadOrder.ts)
  var session: int
  var posIssued: int
  var posApplied: int
  var ordIssued: int
  var ordApplied: int
  var balIssued: int
  var balApplied: int

  var inFlightPos: Set[ReadTicket]
  var inFlightOrd: Set[ReadTicket]
  var inFlightBal: Set[ReadTicket]

  // Account store state (account.svelte.ts)
  var snapshotMode: Mode
  var snapshotAt: int
  var accPositions: int -> AccPosition
  var accOpenOrders: int -> OrderStatus
  var balanceKnown: bool
  var balanceWsMarginKnown: bool

  // OMS store state (omsService.ts)
  var omsOrders: int -> OmsOrder
  var omsInsertCounter: int
  var omsPositions: int -> OmsPosition
  var announcedCount: int
  var lastAnnounced: int -> OrderStatus

  // Ghost safety-violation counters (must remain 0 in every reachable state)
  var paperContaminations: int
  var silentPositionCloses: int
  var lostMetadataEvents: int
  var confirmedWatchdogEvictions: int

  // ---------------------------------------------------------------------------
  // Initial State
  // ---------------------------------------------------------------------------

  action init = all {
    clock' = 1,
    activeMode' = ModeLive,
    session' = 1,
    posIssued' = 0,
    posApplied' = 0,
    ordIssued' = 0,
    ordApplied' = 0,
    balIssued' = 0,
    balApplied' = 0,
    inFlightPos' = Set(),
    inFlightOrd' = Set(),
    inFlightBal' = Set(),
    snapshotMode' = ModeNone,
    snapshotAt' = 0,
    accPositions' = Map(),
    accOpenOrders' = Map(),
    balanceKnown' = false,
    balanceWsMarginKnown' = false,
    omsOrders' = Map(),
    omsInsertCounter' = 0,
    omsPositions' = Map(),
    announcedCount' = 0,
    lastAnnounced' = Map(),
    paperContaminations' = 0,
    silentPositionCloses' = 0,
    lostMetadataEvents' = 0,
    confirmedWatchdogEvictions' = 0,
  }

  // ---------------------------------------------------------------------------
  // Helpers for Unchanged Sub-states
  // ---------------------------------------------------------------------------

  action unchangedReadOrder = all {
    activeMode' = activeMode,
    session' = session,
    posIssued' = posIssued,
    posApplied' = posApplied,
    ordIssued' = ordIssued,
    ordApplied' = ordApplied,
    balIssued' = balIssued,
    balApplied' = balApplied,
    inFlightPos' = inFlightPos,
    inFlightOrd' = inFlightOrd,
    inFlightBal' = inFlightBal,
  }

  action unchangedAccount = all {
    snapshotMode' = snapshotMode,
    snapshotAt' = snapshotAt,
    accPositions' = accPositions,
    accOpenOrders' = accOpenOrders,
    balanceKnown' = balanceKnown,
    balanceWsMarginKnown' = balanceWsMarginKnown,
  }

  action unchangedOms = all {
    omsOrders' = omsOrders,
    omsInsertCounter' = omsInsertCounter,
    omsPositions' = omsPositions,
    announcedCount' = announcedCount,
    lastAnnounced' = lastAnnounced,
  }

  action unchangedGhosts = all {
    paperContaminations' = paperContaminations,
    silentPositionCloses' = silentPositionCloses,
    lostMetadataEvents' = lostMetadataEvents,
    confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
  }

  // ---------------------------------------------------------------------------
  // 1. Time Progression & Account / Mode Switch (accountEpoch + accountState.reset)
  // ---------------------------------------------------------------------------

  action tickClock = all {
    clock' = clock + 1,
    unchangedReadOrder,
    unchangedAccount,
    unchangedOms,
    unchangedGhosts,
  }

  // Switching account or trading mode increments the epoch and resets stores
  // (src/services/accountSession.svelte.ts: resetAccountSession).
  // When entering ModePaper, paperTradingService.syncToStores() synchronously stamps
  // snapshotMode = ModePaper in the same turn so live WS pushes cannot slip in.
  // In-flight REST tickets from the previous session remain in the network and MUST
  // be rejected by mayApply().
  action switchAccountOrMode(nextMode: Mode): bool = all {
    nextMode != ModeNone,
    clock' = clock + 1,
    activeMode' = nextMode,
    session' = session + 1,
    posIssued' = posIssued,
    posApplied' = posApplied,
    ordIssued' = ordIssued,
    ordApplied' = ordApplied,
    balIssued' = balIssued,
    balApplied' = balApplied,
    inFlightPos' = inFlightPos,
    inFlightOrd' = inFlightOrd,
    inFlightBal' = inFlightBal,
    snapshotMode' = if (nextMode == ModePaper) ModePaper else ModeNone,
    snapshotAt' = if (nextMode == ModePaper) clock + 1 else 0,
    accPositions' = Map(),
    accOpenOrders' = Map(),
    balanceKnown' = nextMode == ModePaper,
    balanceWsMarginKnown' = false,
    omsOrders' = Map(),
    omsInsertCounter' = omsInsertCounter,
    omsPositions' = Map(),
    announcedCount' = announcedCount,
    lastAnnounced' = Map(),
    unchangedGhosts,
  }

  // ---------------------------------------------------------------------------
  // 2. REST Read Lanes (accountReadOrder.ts + account.svelte.ts hydrate*)
  // ---------------------------------------------------------------------------

  action beginPositionsRead = all {
    inFlightPos.size() < 4,
    clock' = clock + 1,
    activeMode' = activeMode,
    session' = session,
    posIssued' = posIssued + 1,
    posApplied' = posApplied,
    ordIssued' = ordIssued,
    ordApplied' = ordApplied,
    balIssued' = balIssued,
    balApplied' = balApplied,
    inFlightPos' = inFlightPos.union(Set({ seq: posIssued + 1, session: session, mode: activeMode })),
    inFlightOrd' = inFlightOrd,
    inFlightBal' = inFlightBal,
    unchangedAccount,
    unchangedOms,
    unchangedGhosts,
  }

  action completePositionsRead(ticket: ReadTicket, posId: int, hasPos: bool): bool = {
    val allowed = (ticket.session == session) and (ticket.seq > posApplied)
    val isStale = (ticket.session != session) or (ticket.seq <= posApplied)
    all {
      inFlightPos.contains(ticket),
      clock' = clock + 1,
      activeMode' = activeMode,
      session' = session,
      posIssued' = posIssued,
      posApplied' = if (allowed) ticket.seq else posApplied,
      ordIssued' = ordIssued,
      ordApplied' = ordApplied,
      balIssued' = balIssued,
      balApplied' = balApplied,
      inFlightPos' = inFlightPos.exclude(Set(ticket)),
      inFlightOrd' = inFlightOrd,
      inFlightBal' = inFlightBal,
      snapshotMode' = if (allowed) ticket.mode else snapshotMode,
      snapshotAt' = if (allowed) clock + 1 else snapshotAt,
      accPositions' =
        if (allowed)
          if (hasPos) Map(posId -> { size: 10, hasRestFields: true })
          else Map()
        else accPositions,
      accOpenOrders' = accOpenOrders,
      balanceKnown' = balanceKnown,
      balanceWsMarginKnown' = balanceWsMarginKnown,
      unchangedOms,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  action beginOrdersRead = all {
    inFlightOrd.size() < 4,
    clock' = clock + 1,
    activeMode' = activeMode,
    session' = session,
    posIssued' = posIssued,
    posApplied' = posApplied,
    ordIssued' = ordIssued + 1,
    ordApplied' = ordApplied,
    balIssued' = balIssued,
    balApplied' = balApplied,
    inFlightPos' = inFlightPos,
    inFlightOrd' = inFlightOrd.union(Set({ seq: ordIssued + 1, session: session, mode: activeMode })),
    inFlightBal' = inFlightBal,
    unchangedAccount,
    unchangedOms,
    unchangedGhosts,
  }

  action completeOrdersRead(ticket: ReadTicket, orderId: int, hasOrd: bool): bool = {
    val allowed = (ticket.session == session) and (ticket.seq > ordApplied)
    val isStale = (ticket.session != session) or (ticket.seq <= ordApplied)
    all {
      inFlightOrd.contains(ticket),
      clock' = clock + 1,
      activeMode' = activeMode,
      session' = session,
      posIssued' = posIssued,
      posApplied' = posApplied,
      ordIssued' = ordIssued,
      ordApplied' = if (allowed) ticket.seq else ordApplied,
      balIssued' = balIssued,
      balApplied' = balApplied,
      inFlightPos' = inFlightPos,
      inFlightOrd' = inFlightOrd.exclude(Set(ticket)),
      inFlightBal' = inFlightBal,
      snapshotMode' = if (allowed) ticket.mode else snapshotMode,
      snapshotAt' = if (allowed) clock + 1 else snapshotAt,
      accPositions' = accPositions,
      accOpenOrders' =
        if (allowed)
          if (hasOrd) Map(orderId -> OrdPending)
          else Map()
        else accOpenOrders,
      balanceKnown' = balanceKnown,
      balanceWsMarginKnown' = balanceWsMarginKnown,
      unchangedOms,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  action beginBalanceRead = all {
    inFlightBal.size() < 4,
    clock' = clock + 1,
    activeMode' = activeMode,
    session' = session,
    posIssued' = posIssued,
    posApplied' = posApplied,
    ordIssued' = ordIssued,
    ordApplied' = ordApplied,
    balIssued' = balIssued + 1,
    balApplied' = balApplied,
    inFlightPos' = inFlightPos,
    inFlightOrd' = inFlightOrd,
    inFlightBal' = inFlightBal.union(Set({ seq: balIssued + 1, session: session, mode: activeMode })),
    unchangedAccount,
    unchangedOms,
    unchangedGhosts,
  }

  // FEAT-0057: hydrateBalance preserves existing WS-only margin fields.
  action completeBalanceRead(ticket: ReadTicket): bool = {
    val allowed = (ticket.session == session) and (ticket.seq > balApplied)
    val isStale = (ticket.session != session) or (ticket.seq <= balApplied)
    val nextWsMargin = if (allowed) balanceWsMarginKnown else balanceWsMarginKnown
    all {
      inFlightBal.contains(ticket),
      clock' = clock + 1,
      activeMode' = activeMode,
      session' = session,
      posIssued' = posIssued,
      posApplied' = posApplied,
      ordIssued' = ordIssued,
      ordApplied' = ordApplied,
      balIssued' = balIssued,
      balApplied' = if (allowed) ticket.seq else balApplied,
      inFlightPos' = inFlightPos,
      inFlightOrd' = inFlightOrd,
      inFlightBal' = inFlightBal.exclude(Set(ticket)),
      snapshotMode' = if (allowed) ticket.mode else snapshotMode,
      snapshotAt' = if (allowed) clock + 1 else snapshotAt,
      accPositions' = accPositions,
      accOpenOrders' = accOpenOrders,
      balanceKnown' = if (allowed) true else balanceKnown,
      balanceWsMarginKnown' = nextWsMargin,
      unchangedOms,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' =
        if (allowed and balanceWsMarginKnown and not(nextWsMargin)) lostMetadataEvents + 1
        else lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Account Store WS Updates (account.svelte.ts)
  // ---------------------------------------------------------------------------

  // BUG-0565 + BUG-0058 + FEAT-0057:
  // - Refused when snapshotMode == ModePaper.
  // - Closes position ONLY when isCloseEvent or (hasExplicitQty and qty == 0).
  // - Partial push omitting qty preserves existing size > 0 and REST-only fields.
  action wsUpdatePosition(
    posId: int,
    isCloseEvent: bool,
    hasExplicitQty: bool,
    qty: int,
    hasSide: bool
  ): bool = {
    val refused = snapshotMode == ModePaper
    val isClose = isCloseEvent or (hasExplicitQty and qty == 0)
    val hasEntry = accPositions.keys().contains(posId)
    val nextPositions =
      if (refused) accPositions
      else if (isClose)
        if (hasEntry) mapRemove(accPositions, posId) else accPositions
      else if (hasEntry)
        accPositions.set(posId, {
          size: if (hasExplicitQty) qty else accPositions.get(posId).size,
          hasRestFields: accPositions.get(posId).hasRestFields, // preserve REST-only fields
        })
      else if (hasSide)
        accPositions.put(posId, {
          size: if (hasExplicitQty) qty else 0,
          hasRestFields: false,
        })
      else
        accPositions // missing side on unknown position -> ignore & trigger syncCallback

    val silentCloseOccurred =
      not(refused) and hasEntry and (accPositions.get(posId).size > 0) and
      not(isCloseEvent) and not(hasExplicitQty) and
      (not(nextPositions.keys().contains(posId)) or nextPositions.get(posId).size == 0)

    val restMetadataLost =
      not(refused) and hasEntry and not(isClose) and
      accPositions.get(posId).hasRestFields and
      (not(nextPositions.keys().contains(posId)) or not(nextPositions.get(posId).hasRestFields))

    all {
      POS_IDS.contains(posId),
      qty >= 0,
      clock' = clock + 1,
      unchangedReadOrder,
      snapshotMode' = if (refused) snapshotMode else ModeLive,
      snapshotAt' = if (refused) snapshotAt else clock + 1,
      accPositions' = nextPositions,
      accOpenOrders' = accOpenOrders,
      balanceKnown' = balanceKnown,
      balanceWsMarginKnown' = balanceWsMarginKnown,
      unchangedOms,
      paperContaminations' =
        if (refused and (nextPositions != accPositions)) paperContaminations + 1
        else paperContaminations,
      silentPositionCloses' =
        if (silentCloseOccurred) silentPositionCloses + 1
        else silentPositionCloses,
      lostMetadataEvents' =
        if (restMetadataLost) lostMetadataEvents + 1
        else lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  // BUG-0565: WS order update refused in paper mode; terminal statuses remove from openOrders.
  action wsUpdateOrder(orderId: int, status: OrderStatus): bool = {
    val refused = snapshotMode == ModePaper
    val hasEntry = accOpenOrders.keys().contains(orderId)
    val nextOpenOrders =
      if (refused) accOpenOrders
      else if (isFinalized(status))
        if (hasEntry) mapRemove(accOpenOrders, orderId) else accOpenOrders
      else
        accOpenOrders.put(orderId, OrdPending)

    all {
      ORDER_IDS.contains(orderId),
      clock' = clock + 1,
      unchangedReadOrder,
      snapshotMode' = if (refused) snapshotMode else ModeLive,
      snapshotAt' = if (refused) snapshotAt else clock + 1,
      accPositions' = accPositions,
      accOpenOrders' = nextOpenOrders,
      balanceKnown' = balanceKnown,
      balanceWsMarginKnown' = balanceWsMarginKnown,
      unchangedOms,
      paperContaminations' =
        if (refused and (nextOpenOrders != accOpenOrders)) paperContaminations + 1
        else paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  // BUG-0565 + FEAT-0057: WS wallet push sets balance and WS-only margin fields; refused in paper mode.
  action wsUpdateBalance = {
    val refused = snapshotMode == ModePaper
    all {
      clock' = clock + 1,
      unchangedReadOrder,
      snapshotMode' = if (refused) snapshotMode else ModeLive,
      snapshotAt' = if (refused) snapshotAt else clock + 1,
      accPositions' = accPositions,
      accOpenOrders' = accOpenOrders,
      balanceKnown' = if (refused) balanceKnown else true,
      balanceWsMarginKnown' = if (refused) balanceWsMarginKnown else true,
      unchangedOms,
      unchangedGhosts,
    }
  }

  // IDEA-0563: Private WS disconnect demotes live measurement to unmeasured;
  // paper snapshots are authoritative and MUST NOT be demoted.
  action wsDisconnectDemoteBalance = all {
    clock' = clock + 1,
    unchangedReadOrder,
    snapshotMode' = if (snapshotMode == ModeLive) ModeNone else snapshotMode,
    snapshotAt' = if (snapshotMode == ModeLive) 0 else snapshotAt,
    accPositions' = accPositions,
    accOpenOrders' = accOpenOrders,
    balanceKnown' = balanceKnown,
    balanceWsMarginKnown' = balanceWsMarginKnown,
    unchangedOms,
    unchangedGhosts,
  }

  // ---------------------------------------------------------------------------
  // 4. OMS Order Ring Buffer, Optimistic Watchdog & Position Merge (omsService.ts)
  // ---------------------------------------------------------------------------

  // Picks the oldest finalized order if one exists, otherwise the oldest order
  // outside the PRESERVE_LATEST protection window (BUG-0003).
  pure def pickEvictionCandidate(orders: int -> OmsOrder): int = {
    val ids = orders.keys()
    val finalizedIds = ids.filter(id => isFinalized(orders.get(id).status))
    if (finalizedIds.size() > 0) {
      // Oldest finalized order by insertSeq
      finalizedIds.fold(-1, (best, id) =>
        if (best == -1 or orders.get(id).insertSeq < orders.get(best).insertSeq) id else best
      )
    } else if (ids.size() > PRESERVE_LATEST) {
      // Oldest order overall (guaranteed outside PRESERVE_LATEST window since size > PRESERVE_LATEST)
      ids.fold(-1, (best, id) =>
        if (best == -1 or orders.get(id).insertSeq < orders.get(best).insertSeq) id else best
      )
    } else {
      -1
    }
  }

  // OMS updateOrder: ring-buffer eviction on capacity + transition observer dedup (FEAT-0025).
  action omsUpdateOrder(orderId: int, status: OrderStatus): bool = {
    val isKnown = omsOrders.keys().contains(orderId)
    val needsEvict = not(isKnown) and (omsOrders.keys().size() >= MAX_ORDERS)
    val evictId = if (needsEvict) pickEvictionCandidate(omsOrders) else -1
    val afterEvict =
      if (evictId != -1) mapRemove(omsOrders, evictId)
      else omsOrders
    val nextSeq = omsInsertCounter + 1
    val newEntry: OmsOrder = {
      status: status,
      isOptimistic: false,
      insertedAt: clock + 1,
      insertSeq: nextSeq,
    }
    val nextOrders = afterEvict.put(orderId, newEntry)

    // FEAT-0025: announce iff previous?.status !== order.status while resident in omsOrders.
    // (Cross-eviction deduplication is intentionally delegated to notificationService —
    // see src/services/omsService.ts lines 88-96.)
    val statusChanged =
      not(isKnown) or (omsOrders.get(orderId).status != status)
    all {
      ORDER_IDS.contains(orderId),
      clock' = clock + 1,
      unchangedReadOrder,
      unchangedAccount,
      omsOrders' = nextOrders,
      omsInsertCounter' = nextSeq,
      omsPositions' = omsPositions,
      announcedCount' = if (statusChanged) announcedCount + 1 else announcedCount,
      lastAnnounced' = if (statusChanged) lastAnnounced.put(orderId, status) else lastAnnounced,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  // OMS addOptimisticOrder: marks order optimistic without announcing a venue transition.
  //
  // Production does NOT check capacity here — `omsService.addOptimisticOrder` is a
  // bare `orders.set(...)` (src/services/omsService.ts:115), unlike `updateOrder`,
  // which prunes at MAX_ORDERS. The model reproduces that gap instead of closing it:
  // an over-capacity state can therefore only originate here, which is what
  // `invOmsRingBufferBounded` asserts. Closing the gap is BUG-0859.
  action omsAddOptimisticOrder(orderId: int): bool = {
    val isKnown = omsOrders.keys().contains(orderId)
    val nextSeq = omsInsertCounter + 1
    val newEntry: OmsOrder = {
      status: OrdPending,
      isOptimistic: true,
      insertedAt: clock + 1,
      insertSeq: nextSeq,
    }
    all {
      ORDER_IDS.contains(orderId),
      not(isKnown),
      clock' = clock + 1,
      unchangedReadOrder,
      unchangedAccount,
      omsOrders' = omsOrders.put(orderId, newEntry),
      omsInsertCounter' = nextSeq,
      omsPositions' = omsPositions,
      announcedCount' = announcedCount,
      lastAnnounced' = lastAnnounced,
      unchangedGhosts,
    }
  }

  // Watchdog: removes ONLY optimistic orders strictly older than OPTIMISTIC_TTL.
  action omsWatchdogClean = {
    val now = clock + 1
    val toDelete = omsOrders.keys().filter(id =>
      omsOrders.get(id).isOptimistic and (now - omsOrders.get(id).insertedAt > OPTIMISTIC_TTL)
    )
    val evictedConfirmed = toDelete.filter(id => not(omsOrders.get(id).isOptimistic))
    val keptIds = omsOrders.keys().exclude(toDelete)
    all {
      clock' = now,
      unchangedReadOrder,
      unchangedAccount,
      omsOrders' = keptIds.mapBy(id => omsOrders.get(id)),
      omsInsertCounter' = omsInsertCounter,
      omsPositions' = omsPositions,
      announcedCount' = announcedCount,
      lastAnnounced' = lastAnnounced,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions + evictedConfirmed.size(),
    }
  }

  // BUG-0064: OMS updatePosition preserves existing positionId & positionMode on partial WS pushes.
  action omsUpdatePosition(posId: int, amount: int, hasPosId: bool, hasPosMode: bool): bool = {
    val hasEntry = omsPositions.keys().contains(posId)
    val merged: OmsPosition = {
      amount: amount,
      hasPosId: hasPosId or (hasEntry and omsPositions.get(posId).hasPosId),
      hasPosMode: hasPosMode or (hasEntry and omsPositions.get(posId).hasPosMode),
    }
    val metadataLost =
      hasEntry and (
        (omsPositions.get(posId).hasPosId and not(merged.hasPosId)) or
        (omsPositions.get(posId).hasPosMode and not(merged.hasPosMode))
      )
    all {
      POS_IDS.contains(posId),
      amount >= 0,
      clock' = clock + 1,
      unchangedReadOrder,
      unchangedAccount,
      omsOrders' = omsOrders,
      omsInsertCounter' = omsInsertCounter,
      omsPositions' = omsPositions.put(posId, merged),
      announcedCount' = announcedCount,
      lastAnnounced' = lastAnnounced,
      paperContaminations' = paperContaminations,
      silentPositionCloses' = silentPositionCloses,
      lostMetadataEvents' = if (metadataLost) lostMetadataEvents + 1 else lostMetadataEvents,
      confirmedWatchdogEvictions' = confirmedWatchdogEvictions,
    }
  }

  // ---------------------------------------------------------------------------
  // Next-State Relation (all possible concurrent interleavings)
  // ---------------------------------------------------------------------------

  action step = any {
    tickClock,
    nondet nextMode = oneOf(Set(ModeLive, ModePaper))
    switchAccountOrMode(nextMode),
    wsUpdateBalance,
    wsDisconnectDemoteBalance,
    omsWatchdogClean,
    beginPositionsRead,
    beginOrdersRead,
    beginBalanceRead,
    all {
      inFlightPos.size() > 0,
      nondet t = oneOf(inFlightPos)
      nondet posId = oneOf(POS_IDS)
      nondet hasPos = oneOf(Set(true, false))
      completePositionsRead(t, posId, hasPos),
    },
    all {
      inFlightOrd.size() > 0,
      nondet t = oneOf(inFlightOrd)
      nondet orderId = oneOf(ORDER_IDS)
      nondet hasOrd = oneOf(Set(true, false))
      completeOrdersRead(t, orderId, hasOrd),
    },
    all {
      inFlightBal.size() > 0,
      nondet t = oneOf(inFlightBal)
      completeBalanceRead(t),
    },
    nondet posId = oneOf(POS_IDS)
    nondet isCloseEvent = oneOf(Set(true, false))
    nondet hasExplicitQty = oneOf(Set(true, false))
    nondet qty = oneOf(Set(0, 5, 10))
    nondet hasSide = oneOf(Set(true, false))
    wsUpdatePosition(posId, isCloseEvent, hasExplicitQty, qty, hasSide),
    nondet orderId = oneOf(ORDER_IDS)
    nondet status = oneOf(Set(OrdPending, OrdFilled, OrdCancelled, OrdRejected, OrdExpired))
    wsUpdateOrder(orderId, status),
    nondet orderId = oneOf(ORDER_IDS)
    nondet status = oneOf(Set(OrdPending, OrdFilled, OrdCancelled, OrdRejected, OrdExpired))
    omsUpdateOrder(orderId, status),
    nondet orderId = oneOf(ORDER_IDS)
    omsAddOptimisticOrder(orderId),
    nondet posId = oneOf(POS_IDS)
    nondet amount = oneOf(Set(0, 5))
    nondet hasPosId = oneOf(Set(true, false))
    nondet hasPosMode = oneOf(Set(true, false))
    omsUpdatePosition(posId, amount, hasPosId, hasPosMode),
  }

  // ---------------------------------------------------------------------------
  // Safety Invariants
  // ---------------------------------------------------------------------------

  // I1: snapshotMode and snapshotAt are always paired (both set or both cleared).
  val invModeStampPaired =
    (snapshotMode == ModeNone) == (snapshotAt == 0)

  // I2 (BUG-0412 / BUG-0587 / FEAT-0026) is not expressible as a ghost counter here:
  // `allowed` and `isStale` are complements over the same pre-state, so a
  // "stale write happened" counter can never increment in the unmutated model.
  // The lane ordering is instead pinned by `staleAndCrossSessionRestRejectedTest`,
  // which fails if the `mayApply` guard is removed.

  // I3 (BUG-0565): Live WS pushes never contaminate paper-mode state.
  val invNoPaperContamination =
    paperContaminations == 0

  // I4 (BUG-0058): Partial WS position pushes without explicit qty never close an open position.
  val invNoSilentPositionClose =
    silentPositionCloses == 0

  // I5 (BUG-0064 & FEAT-0057): WS/REST merges never drop orthogonal metadata fields.
  val invMetadataPreserved =
    lostMetadataEvents == 0

  // I6: accountState.openOrders never contains a finalized order.
  val invOpenOrdersOnlyPending =
    accOpenOrders.keys().forall(id => not(isFinalized(accOpenOrders.get(id))))

  // I7 (BUG-0003, BUG-0859): the venue-update path keeps the map bounded.
  //     Production's `addOptimisticOrder` does not capacity-check
  //     (src/services/omsService.ts:115), so over-capacity is tolerated only
  //     while an optimistic order is resident. Remove the eviction from
  //     `omsUpdateOrder` and this fails with no optimistic order in the map.
  val invOmsRingBufferBounded =
    omsOrders.keys().size() <= MAX_ORDERS or
    omsOrders.keys().exists(id => omsOrders.get(id).isOptimistic)

  // I8 (FEAT-0025) is likewise scenario-verified, not ghost-verified: `statusChanged`
  // and "repeat while resident" are mutually exclusive by construction, so a counter
  // on their conjunction is dead. `omsRingBufferDedupAndWatchdogTest` fails if the
  // status-change guard is removed.

  // I9: Optimistic watchdog never evicts a confirmed (non-optimistic) order.
  val invWatchdogNeverEvictsConfirmed =
    confirmedWatchdogEvictions == 0

  // I10 (BUG-0565 / IDEA-0563) is structural, not checkable here: `snapshotMode`
  // is a single value, so "measured for live and for paper at the same time"
  // cannot be expressed as a falsifiable predicate. The teeth of the balance
  // qualification are I1 (stamp pairing) and I11 (stamp matches the active mode),
  // plus `readUsdtBalance(mode)`'s own `snapshotMode !== mode` gate in
  // src/stores/account.svelte.ts. No ghost counter, no invariant.

  // I11 (BUG-0565): Whenever a snapshot is present, its mode strictly matches activeMode.
  val invSnapshotMatchesActiveMode =
    (snapshotMode == ModeNone) or (snapshotMode == activeMode)

  // Combined safety invariant checked across all reachable states.
  val invAllSafety = and {
    invModeStampPaired,
    invNoPaperContamination,
    invNoSilentPositionClose,
    invMetadataPreserved,
    invOpenOrdersOnlyPending,
    invOmsRingBufferBounded,
    invWatchdogNeverEvictsConfirmed,
    invSnapshotMatchesActiveMode,
  }

  // ---------------------------------------------------------------------------
  // Executable Scenario Tests (`quint test`)
  // ---------------------------------------------------------------------------

  // BUG-0565: Paper snapshot refuses live WS position, order, and balance pushes,
  // and private WS disconnect does NOT demote a paper snapshot.
  run paperIsolationTest = {
    init
      .then(switchAccountOrMode(ModePaper))
      .then(beginPositionsRead)
      .then(completePositionsRead({ seq: 1, session: 2, mode: ModePaper }, 1, true))
      .then(wsUpdatePosition(1, true, true, 0, true)) // live WS CLOSE must be refused
      .then(wsUpdateOrder(1, OrdPending))             // live WS order must be refused
      .then(wsUpdateBalance)                          // live WS wallet must be refused
      .then(wsDisconnectDemoteBalance)                // WS teardown must not demote paper
      .expect(
        snapshotMode == ModePaper and
        accPositions.keys().contains(1) and
        accPositions.get(1).size == 10 and
        accOpenOrders.keys().size() == 0 and
        invAllSafety
      )
  }

  // BUG-0058 + FEAT-0057: Partial WS position update omitting qty preserves open size
  // and REST-only fields (liqPrice/markPrice/marginRate); explicit qty=0 closes it.
  run partialWsPositionPreservationTest = {
    init
      .then(beginPositionsRead)
      .then(completePositionsRead({ seq: 1, session: 1, mode: ModeLive }, 1, true))
      .then(wsUpdatePosition(1, false, false, 0, true)) // PnL-only push without qty
      .expect(
        accPositions.keys().contains(1) and
        accPositions.get(1).size == 10 and
        accPositions.get(1).hasRestFields and
        invAllSafety
      )
      .then(wsUpdatePosition(1, false, true, 0, true))  // explicit qty=0 closes
      .expect(
        not(accPositions.keys().contains(1)) and
        invAllSafety
      )
  }

  // BUG-0412 / BUG-0587 / FEAT-0026: Out-of-order REST reads and cross-session REST
  // responses are discarded while newer/current-session reads apply cleanly.
  run staleAndCrossSessionRestRejectedTest = {
    init
      .then(beginPositionsRead) // ticket 1, session 1
      .then(beginPositionsRead) // ticket 2, session 1
      .then(completePositionsRead({ seq: 2, session: 1, mode: ModeLive }, 2, true))
      .then(completePositionsRead({ seq: 1, session: 1, mode: ModeLive }, 1, true)) // stale seq!
      .expect(
        accPositions.keys() == Set(2) and
        posApplied == 2 and
        invAllSafety
      )
      .then(beginOrdersRead)                 // ticket 1, session 1
      .then(switchAccountOrMode(ModeLive))   // session becomes 2, stores reset
      .then(completeOrdersRead({ seq: 1, session: 1, mode: ModeLive }, 1, true)) // stale session!
      .expect(
        accOpenOrders.keys().size() == 0 and
        snapshotMode == ModeNone and
        invAllSafety
      )
  }

  // FEAT-0057: REST balance hydration preserves WS-only margin fields.
  run restBalancePreservesWsMarginTest = {
    init
      .then(wsUpdateBalance)
      .then(beginBalanceRead)
      .then(completeBalanceRead({ seq: 1, session: 1, mode: ModeLive }))
      .expect(
        balanceKnown and
        balanceWsMarginKnown and
        invAllSafety
      )
  }

  // IDEA-0563: Private WS teardown demotes live snapshot to unmeasured (ModeNone, snapshotAt=0).
  run wsDisconnectDemotesLiveBalanceTest = {
    init
      .then(wsUpdateBalance)
      .expect(snapshotMode == ModeLive and balanceKnown)
      .then(wsDisconnectDemoteBalance)
      .expect(
        snapshotMode == ModeNone and
        snapshotAt == 0 and
        invAllSafety
      )
  }

  // BUG-0003 + FEAT-0025 + Watchdog: OMS ring buffer stays bounded at MAX_ORDERS,
  // duplicate terminal updates announce once, and watchdog only evicts stale optimistic orders.
  run omsRingBufferDedupAndWatchdogTest = {
    init
      .then(omsAddOptimisticOrder(1))
      .then(omsUpdateOrder(2, OrdFilled))
      .then(omsUpdateOrder(2, OrdFilled)) // duplicate terminal push
      .expect(announcedCount == 1 and invAllSafety)
      .then(omsUpdateOrder(3, OrdPending))
      .then(omsUpdateOrder(4, OrdPending))
      .then(omsUpdateOrder(5, OrdPending)) // exceeds MAX_ORDERS=4 -> evicts finalized order 2
      .expect(
        omsOrders.keys().size() == MAX_ORDERS and
        not(omsOrders.keys().contains(2)) and
        omsOrders.keys().contains(5) and
        invAllSafety
      )
      .then(omsWatchdogClean) // order 1 is optimistic and age > OPTIMISTIC_TTL=3 -> evicted
      .expect(
        not(omsOrders.keys().contains(1)) and
        omsOrders.keys().contains(3) and
        omsOrders.keys().contains(4) and
        omsOrders.keys().contains(5) and
        invAllSafety
      )
  }

  // BUG-0064: OMS updatePosition preserves known positionId & positionMode across partial pushes.
  run omsPositionMetadataMergeTest = {
    init
      .then(omsUpdatePosition(1, 5, true, true))
      .then(omsUpdatePosition(1, 5, false, false)) // partial PnL push omitting id & mode
      .expect(
        omsPositions.get(1).hasPosId and
        omsPositions.get(1).hasPosMode and
        invAllSafety
      )
  }

  // BUG-0859: the optimistic add path has no capacity check in production, so it is
  // the only way past MAX_ORDERS. The model reproduces that instead of hiding it,
  // which is why `invOmsRingBufferBounded` tolerates over-capacity only while an
  // optimistic order is resident.
  run omsOptimisticAddBypassesCapacityTest = {
    init
      .then(omsUpdateOrder(1, OrdPending))
      .then(omsUpdateOrder(2, OrdPending))
      .then(omsUpdateOrder(3, OrdPending))
      .then(omsUpdateOrder(4, OrdPending)) // size == MAX_ORDERS, venue path bounded
      .expect(
        omsOrders.keys().size() == MAX_ORDERS and
        omsOrders.keys().forall(id => not(omsOrders.get(id).isOptimistic))
      )
      .then(omsAddOptimisticOrder(5)) // production does not prune here
      .expect(
        omsOrders.keys().size() == MAX_ORDERS + 1 and
        omsOrders.get(5).isOptimistic and
        invAllSafety
      )
  }
}
