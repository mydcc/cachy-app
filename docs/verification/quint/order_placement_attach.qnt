// Copyright (C) 2026 MYDCT
//
// Formal specification of placing an entry together with its protection
// (stop-loss / take-profit), and of confirming that protection at the venue.
//
// Modeled directly against production code:
//   - src/services/orderPlacementService.ts  (placeEntryGroup, confirmProtection,
//                                             anyOnPosition, replaceStop)
//   - src/services/tradeService.ts           (OrderStatusUnknownError on a timed-out entry)
//
// There is no rollback and no emergency close in this protocol, by design:
// "The entry is never automatically closed" (orderPlacementService.ts header,
// FEAT-0013 / FEAT-0021). A stop that does not land is retried a bounded number
// of times and then surfaced loudly as UNPROTECTED. The invariants below check
// that design, not a close-on-failure one.
//
// Historical bugs & features formally verified here:
//   - FEAT-0021: a missing stop is detected, retried, reported as unprotected,
//     and the entry is never closed or sent twice
//   - BUG-0290:  the retry re-places the stop through the standalone path
//   - BUG-0502:  only a stop this request produced settles the check, not a
//     pre-existing one or one at the wrong price or side
//   - BUG-0503:  a venue without a standalone stop path spends no retries
//   - BUG-0524:  a stop on another position does not settle the check
//
// Scale: one placement per trace. The venue, a concurrent placement on the
// other hedge side, and the asynchronous attach step are the environment.

module order_placement_attach {

  // ---------------------------------------------------------------------------
  // Types & constants
  // ---------------------------------------------------------------------------

  type Phase =
    | PIdle          // nothing sent yet
    | PEntryInFlight // tradeService.placeOrder awaiting the venue
    | PConfirm       // confirmProtection reading the plans
    | PReplace       // replaceStop + STOP_RETRY_DELAY_MS before the next read
    | PDone          // a PlacementResult was returned

  // A plan at the venue, from this request's point of view.
  type PlanSt =
    | PlanAbsent
    | PlanPending // requested, not visible yet (Bitunix attaches asynchronously)
    | PlanResting

  // ProtectionState in production, plus "no result yet".
  type Prot =
    | ProtUnset
    | ProtNone
    | ProtAttached
    | ProtPlaced
    | ProtFailed

  type EntryOutcome =
    | EntryAccepted
    | EntryRejected      // gate refusal or venue rejection: nothing sent / nothing opened
    | EntryUnknownLanded // timed out, but the venue did open it
    | EntryUnknownLost   // timed out, and the venue did not open it

  type CandKind =
    | KindOwn      // the stop this request produced
    | KindForeign  // new, same price and side, but on another position (hedge)
    | KindStale    // in the before-image (BUG-0502)
    | KindMismatch // new, but wrong trigger price or side (BUG-0502)

  type PlanPos =
    | PosOwn
    | PosOther
    | PosNone // the venue reported no position id on the plan

  type PosRes =
    | PosUnresolved
    | PosKnown
    | PosUnknown // resolvePositionId gave up (null)

  type Cand = {
    kind: CandKind,
    isNew: bool,       // absent from the before-image
    priceSideOk: bool, // triggerPriceMatches && sideCompatible
    pos: PlanPos,
  }

  // production: STOP_RETRY_ATTEMPTS = 2
  pure val STOP_RETRY_ATTEMPTS = 2

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  // The trader's plan and the venue's capabilities, fixed per placement.
  var wantsStop: bool
  var wantsTarget: bool
  var attach: bool          // caps.tpSlAtEntry || paperState.enabled
  var replacePossible: bool // caps.tpSlStandalone
  var plansCarryPosId: bool // whether the venue stamps positionId on plans

  // Protocol
  var phase: Phase
  var attempt: int
  var entryPos: PosRes // memoised per confirmation (resolveEntryPosition)

  // Venue
  var entryOpen: bool
  var ownStop: PlanSt
  var ownTarget: PlanSt
  var staleStop: bool    // pre-existing, captured in beforeIds
  var foreignStop: bool
  var mismatchStop: bool

  // The PlacementResult
  var resEntryPlaced: bool
  var resStatusUnknown: bool
  var resStop: Prot
  var resTarget: Prot
  var resUnprotected: bool

  // Ghost counters and flags (not production state)
  var entrySends: int
  var autoCloses: int
  var replaceCalls: int
  var claimByOwn: bool      // the settling read saw this request's own stop
  var claimByFailOpen: bool // ...or settled only through the documented fail-open

  // ---------------------------------------------------------------------------
  // Helpers mirroring production predicates
  // ---------------------------------------------------------------------------

  // matchesIntent: new, priced as requested, side-compatible.
  pure def matchesIntent(c: Cand): bool = c.isNew and c.priceSideOk

  // anyOnPosition's per-candidate test: unknown on either side confirms.
  pure def onPosition(c: Cand, res: PosRes): bool =
    c.pos == PosNone or res != PosKnown or c.pos == PosOwn

  pure def tag(carry: bool, p: PlanPos): PlanPos = if (carry) p else PosNone

  // The plans visible at the venue, from this request's point of view. Only a
  // plan that is there becomes a candidate; `matchesIntent` then decides which
  // of them may settle the check.
  pure def stopCandidates: Set[Cand] = {
    val own = { kind: KindOwn, isNew: true, priceSideOk: true, pos: tag(plansCarryPosId, PosOwn) }
    val foreignPlan = { kind: KindForeign, isNew: true, priceSideOk: true, pos: tag(plansCarryPosId, PosOther) }
    val stalePlan = { kind: KindStale, isNew: false, priceSideOk: true, pos: tag(plansCarryPosId, PosOther) }
    val mismatchedPlan = { kind: KindMismatch, isNew: true, priceSideOk: false, pos: tag(plansCarryPosId, PosOwn) }
    Set(
      if (ownStop == PlanResting) Set(own) else Set(),
      if (foreignStop) Set(foreignPlan) else Set(),
      if (staleStop) Set(stalePlan) else Set(),
      if (mismatchStop) Set(mismatchedPlan) else Set(),
    ).flatten()
  }

  pure def settledProt(isAttached: bool): Prot = if (isAttached) ProtAttached else ProtPlaced

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------

  action initWith(stop: bool, target: bool, att: bool, standalone: bool, carry: bool, stale: bool): bool = all {
    wantsStop' = stop,
    wantsTarget' = target,
    attach' = att,
    replacePossible' = standalone,
    plansCarryPosId' = carry,
    phase' = PIdle,
    attempt' = 0,
    entryPos' = PosUnresolved,
    entryOpen' = false,
    ownStop' = PlanAbsent,
    ownTarget' = PlanAbsent,
    staleStop' = stale,
    foreignStop' = false,
    mismatchStop' = false,
    resEntryPlaced' = false,
    resStatusUnknown' = false,
    resStop' = ProtUnset,
    resTarget' = ProtUnset,
    resUnprotected' = false,
    entrySends' = 0,
    autoCloses' = 0,
    replaceCalls' = 0,
    claimByOwn' = false,
    claimByFailOpen' = false,
  }

  action init = {
    nondet stop = oneOf(Set(true, false))
    nondet target = oneOf(Set(true, false))
    nondet att = oneOf(Set(true, false))
    nondet standalone = oneOf(Set(true, false))
    nondet carry = oneOf(Set(true, false))
    nondet stale = oneOf(Set(true, false))
    initWith(stop, target, att, standalone, carry, stale)
  }

  action unchangedConfig = all {
    wantsStop' = wantsStop,
    wantsTarget' = wantsTarget,
    attach' = attach,
    replacePossible' = replacePossible,
    plansCarryPosId' = plansCarryPosId,
  }

  action unchangedVenue = all {
    entryOpen' = entryOpen,
    ownStop' = ownStop,
    ownTarget' = ownTarget,
    staleStop' = staleStop,
    foreignStop' = foreignStop,
    mismatchStop' = mismatchStop,
  }

  action unchangedResult = all {
    resEntryPlaced' = resEntryPlaced,
    resStatusUnknown' = resStatusUnknown,
    resStop' = resStop,
    resTarget' = resTarget,
    resUnprotected' = resUnprotected,
  }

  action unchangedGhosts = all {
    entrySends' = entrySends,
    autoCloses' = autoCloses,
    replaceCalls' = replaceCalls,
    claimByOwn' = claimByOwn,
    claimByFailOpen' = claimByFailOpen,
  }

  action unchangedProtocol = all {
    phase' = phase,
    attempt' = attempt,
    entryPos' = entryPos,
  }

  // ---------------------------------------------------------------------------
  // Protocol actions
  // ---------------------------------------------------------------------------

  // tradeService.placeOrder: one request, protection riding along when `attach`.
  action submitEntry = all {
    phase == PIdle,
    phase' = PEntryInFlight,
    entrySends' = entrySends + 1,
    attempt' = attempt,
    entryPos' = entryPos,
    autoCloses' = autoCloses,
    replaceCalls' = replaceCalls,
    claimByOwn' = claimByOwn,
    claimByFailOpen' = claimByFailOpen,
    unchangedConfig,
    unchangedVenue,
    unchangedResult,
  }

  // The venue answers. `stopLands` / `targetLands` say whether an attached leg
  // was actually turned into a plan: the place_order response does not say.
  action entryResolves(outcome: EntryOutcome, stopLands: bool, targetLands: bool): bool = {
    val accepted = outcome == EntryAccepted
    val opened = accepted or outcome == EntryUnknownLanded
    val nextStop = if (opened and attach and wantsStop and stopLands) PlanPending else PlanAbsent
    val nextTarget = if (opened and attach and wantsTarget and targetLands) PlanPending else PlanAbsent
    all {
      phase == PEntryInFlight,
      entryOpen' = opened,
      ownStop' = nextStop,
      ownTarget' = nextTarget,
      staleStop' = staleStop,
      foreignStop' = foreignStop,
      mismatchStop' = mismatchStop,
      // From here an accepted entry exists; nothing below may undo it. Anything
      // else reports nothing sent (or not known to be), so nothing unprotected.
      phase' = if (accepted and (wantsStop or wantsTarget)) PConfirm else PDone,
      resEntryPlaced' = (accepted and not(wantsStop) and not(wantsTarget)),
      resStatusUnknown' = (outcome == EntryUnknownLanded or outcome == EntryUnknownLost),
      resStop' = if (accepted and (wantsStop or wantsTarget)) resStop else ProtNone,
      resTarget' = if (accepted and (wantsStop or wantsTarget)) resTarget else ProtNone,
      resUnprotected' = false,
      attempt' = 0,
      entryPos' = entryPos,
      unchangedConfig,
      unchangedGhosts,
    }
  }

  // One pass of confirmProtection's loop: forced re-read, then settle, retry or
  // give up. `resolvesKnown` is resolvePositionId's answer, asked at most once
  // per confirmation and only when a candidate carries a position id.
  action confirmRead(resolvesKnown: bool): bool = {
    val matching = stopCandidates.filter(c => matchesIntent(c))
    val needsPos = matching.exists(c => c.pos != PosNone)
    val res =
      if (needsPos and entryPos == PosUnresolved) (if (resolvesKnown) PosKnown else PosUnknown)
      else entryPos
    val settledBy = matching.filter(c => onPosition(c, res))
    val stopFound = wantsStop and settledBy.size() > 0
    val targetFound = wantsTarget and ownTarget == PlanResting
    val stopSettled = not(wantsStop) or stopFound
    val targetSettled = not(wantsTarget) or targetFound
    val retry = not(stopSettled) and attempt < STOP_RETRY_ATTEMPTS and replacePossible
    all {
      phase == PConfirm,
      entryPos' = res,
      attempt' = attempt,
      if (stopSettled and targetSettled) all {
        phase' = PDone,
        resEntryPlaced' = true,
        resStatusUnknown' = false,
        resStop' = if (wantsStop) settledProt(attach) else ProtNone,
        resTarget' = if (wantsTarget) settledProt(attach) else ProtNone,
        resUnprotected' = false,
        claimByOwn' = settledBy.exists(c => c.kind == KindOwn),
        claimByFailOpen' = settledBy.exists(c => c.kind == KindForeign and (c.pos == PosNone or res != PosKnown)),
      } else if (retry) all {
        phase' = PReplace,
        unchangedResult,
        claimByOwn' = claimByOwn,
        claimByFailOpen' = claimByFailOpen,
      } else all {
        phase' = PDone,
        resEntryPlaced' = true,
        resStatusUnknown' = false,
        resStop' = if (wantsStop) (if (stopFound) settledProt(attach) else ProtFailed) else ProtNone,
        resTarget' = if (wantsTarget) (if (targetFound) settledProt(attach) else ProtFailed) else ProtNone,
        resUnprotected' = (wantsStop and not(stopFound)),
        claimByOwn' = settledBy.exists(c => c.kind == KindOwn),
        claimByFailOpen' = settledBy.exists(c => c.kind == KindForeign and (c.pos == PosNone or res != PosKnown)),
      },
      entrySends' = entrySends,
      autoCloses' = autoCloses,
      replaceCalls' = replaceCalls,
      unchangedConfig,
      unchangedVenue,
    }
  }

  // replaceStop then the retry delay. `positionResolved` is replaceStop's own
  // resolvePositionId (not the memoised one); `placeOk` is placePositionTpSl.
  //
  // Deliberately guarded by the phase alone: only `confirmRead` can enter
  // PReplace, and only after checking `replacePossible` (BUG-0503). A second
  // guard here would turn a retry on a venue without a standalone path into a
  // deadlock instead of a bounded-retry violation, and P3 would stop seeing it.
  action replaceStop(positionResolved: bool, placeOk: bool): bool = all {
    phase == PReplace,
    phase' = PConfirm,
    attempt' = attempt + 1,
    entryPos' = entryPos,
    replaceCalls' = replaceCalls + 1,
    ownStop' =
      if (replacePossible and positionResolved and placeOk and ownStop == PlanAbsent) PlanPending
      else ownStop,
    entryOpen' = entryOpen,
    ownTarget' = ownTarget,
    staleStop' = staleStop,
    foreignStop' = foreignStop,
    mismatchStop' = mismatchStop,
    entrySends' = entrySends,
    autoCloses' = autoCloses,
    claimByOwn' = claimByOwn,
    claimByFailOpen' = claimByFailOpen,
    unchangedConfig,
    unchangedResult,
  }

  // ---------------------------------------------------------------------------
  // Environment
  // ---------------------------------------------------------------------------

  action venueLandsStop = all {
    ownStop == PlanPending,
    ownStop' = PlanResting,
    entryOpen' = entryOpen,
    ownTarget' = ownTarget,
    staleStop' = staleStop,
    foreignStop' = foreignStop,
    mismatchStop' = mismatchStop,
    unchangedConfig, unchangedProtocol, unchangedResult, unchangedGhosts,
  }

  action venueLandsTarget = all {
    ownTarget == PlanPending,
    ownTarget' = PlanResting,
    entryOpen' = entryOpen,
    ownStop' = ownStop,
    staleStop' = staleStop,
    foreignStop' = foreignStop,
    mismatchStop' = mismatchStop,
    unchangedConfig, unchangedProtocol, unchangedResult, unchangedGhosts,
  }

  // Another placement (the other hedge side, or a bot) puts a plan on the symbol.
  action otherPlanAppears(foreign: bool): bool = all {
    if (foreign) all { not(foreignStop), foreignStop' = true, mismatchStop' = mismatchStop }
    else all { not(mismatchStop), mismatchStop' = true, foreignStop' = foreignStop },
    entryOpen' = entryOpen,
    ownStop' = ownStop,
    ownTarget' = ownTarget,
    staleStop' = staleStop,
    unchangedConfig, unchangedProtocol, unchangedResult, unchangedGhosts,
  }

  action idle = all {
    phase == PDone,
    unchangedConfig, unchangedProtocol, unchangedVenue, unchangedResult, unchangedGhosts,
  }

  action step = any {
    submitEntry,
    nondet outcome = oneOf(Set(EntryAccepted, EntryRejected, EntryUnknownLanded, EntryUnknownLost))
    nondet stopLands = oneOf(Set(true, false))
    nondet targetLands = oneOf(Set(true, false))
    entryResolves(outcome, stopLands, targetLands),
    nondet resolvesKnown = oneOf(Set(true, false))
    confirmRead(resolvesKnown),
    nondet positionResolved = oneOf(Set(true, false))
    nondet placeOk = oneOf(Set(true, false))
    replaceStop(positionResolved, placeOk),
    venueLandsStop,
    venueLandsTarget,
    nondet foreign = oneOf(Set(true, false))
    otherPlanAppears(foreign),
    idle,
  }

  // ---------------------------------------------------------------------------
  // Invariants
  // ---------------------------------------------------------------------------

  def claimsProtected: bool =
    phase == PDone and wantsStop and (resStop == ProtAttached or resStop == ProtPlaced)

  // P1: never reported protected unless the settling read saw this request's own
  // stop resting at the venue — or settled through anyOnPosition's documented
  // fail-open (a same-price, same-side stop whose position cannot be told apart).
  val invProtectedClaimHasOwnStop =
    claimsProtected implies (claimByOwn or claimByFailOpen)

  // P2 (stands in for "no unprotected entry without an emergency close"): an
  // entry open at the venue that is not reported protected is reported loudly —
  // UNPROTECTED, or status unknown with "check your positions".
  val invOpenEntryNeverSilent =
    (phase == PDone and entryOpen and wantsStop and not(claimsProtected))
      implies (resUnprotected or resStatusUnknown)

  // P3 (stands in for "emergency close at most once"): the entry is sent once and
  // never closed by the placement; stop re-placement is bounded and happens only
  // where a standalone path exists (BUG-0503).
  val invEntryOnceNeverClosedRetriesBounded = and {
    entrySends <= 1,
    autoCloses == 0,
    replaceCalls <= STOP_RETRY_ATTEMPTS,
    replacePossible or replaceCalls == 0,
  }

  // P4: a rejected entry leaves nothing behind and goes looking for nothing.
  val invRejectedEntryLeavesNothing =
    (phase == PDone and not(resEntryPlaced) and not(resStatusUnknown)) implies and {
      not(entryOpen),
      ownStop == PlanAbsent,
      ownTarget == PlanAbsent,
      replaceCalls == 0,
      not(resUnprotected),
      resStop == ProtNone,
      resTarget == ProtNone,
    }

  // P5: the take-profit half makes the same claim as the stop half, so it needs
  // the same evidence: this request's own target resting at the venue.
  val invTargetClaimHasRestingOwnTarget =
    (phase == PDone and wantsTarget and (resTarget == ProtAttached or resTarget == ProtPlaced))
      implies ownTarget == PlanResting

  // P6: "the entry was placed" describes an entry that is there.
  val invEntryClaimHasEntry = resEntryPlaced implies entryOpen

  val invAllSafety = and {
    invProtectedClaimHasOwnStop,
    invOpenEntryNeverSilent,
    invEntryOnceNeverClosedRetriesBounded,
    invRejectedEntryLeavesNothing,
    invTargetClaimHasRestingOwnTarget,
    invEntryClaimHasEntry,
  }

  // ---------------------------------------------------------------------------
  // Scenarios (historical failure modes from orderPlacementService.test.ts)
  // ---------------------------------------------------------------------------

  // FEAT-0021 happy path: Bitunix attaches entry, stop and target in one request.
  run attachedHappyPathTest = {
    initWith(true, true, true, true, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, true, true))
      .then(venueLandsStop)
      .then(venueLandsTarget)
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        resStop == ProtAttached,
        resTarget == ProtAttached,
        not(resUnprotected),
        claimByOwn,
        invAllSafety,
      })
  }

  // FEAT-0021 "entry filled, stop missing": retried twice, then reported
  // unprotected; never a second entry, never a close.
  run stopMissingReportedUnprotectedTest = {
    initWith(true, false, true, true, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, false, false))
      .then(confirmRead(true))
      .then(replaceStop(true, false))
      .then(confirmRead(true))
      .then(replaceStop(false, true))
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        entryOpen,
        resStop == ProtFailed,
        resUnprotected,
        entrySends == 1,
        replaceCalls == STOP_RETRY_ATTEMPTS,
        autoCloses == 0,
        invAllSafety,
      })
  }

  // BUG-0290: the retry re-places the stop and it lands before the next read.
  run stopRecoversOnRetryTest = {
    initWith(true, false, true, true, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, false, false))
      .then(confirmRead(true))
      .then(replaceStop(true, true))
      .then(venueLandsStop)
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        resStop == ProtAttached,
        not(resUnprotected),
        replaceCalls == 1,
        invAllSafety,
      })
  }

  // BUG-0503: no standalone stop path (Bitget) — no retries, honest outcome on
  // the first pass.
  run noStandalonePathNoRetryTest = {
    initWith(true, false, false, false, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, true, false))
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        resStop == ProtFailed,
        resUnprotected,
        replaceCalls == 0,
        invAllSafety,
      })
  }

  // BUG-0502: a pre-existing stop, or a new one at the wrong price or side, does
  // not settle the check.
  run staleOrMismatchedStopDoesNotSettleTest = {
    initWith(true, false, true, false, true, true)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, false, false))
      .then(otherPlanAppears(false))
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        resStop == ProtFailed,
        resUnprotected,
        invAllSafety,
      })
  }

  // BUG-0524: a same-price stop on another position does not settle the check
  // once the entry's position is known...
  run otherPositionStopDoesNotSettleTest = {
    initWith(true, false, true, false, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, false, false))
      .then(otherPlanAppears(true))
      .then(confirmRead(true))
      .expect(and {
        phase == PDone,
        resUnprotected,
        entryPos == PosKnown,
        invAllSafety,
      })
  }

  // ...and does settle it when the entry's position cannot be resolved: the
  // documented fail-open, recorded so P1 is not read as stronger than it is.
  run otherPositionFailOpenTest = {
    initWith(true, false, true, false, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryAccepted, false, false))
      .then(otherPlanAppears(true))
      .then(confirmRead(false))
      .expect(and {
        phase == PDone,
        resStop == ProtAttached,
        not(claimByOwn),
        claimByFailOpen,
        invAllSafety,
      })
  }

  // FEAT-0021 "the entry itself fails": nothing sent, nothing to look for.
  run rejectedEntryLeavesNothingTest = {
    initWith(true, true, true, true, true, true)
      .then(submitEntry)
      .then(entryResolves(EntryRejected, true, true))
      .expect(and {
        phase == PDone,
        not(resEntryPlaced),
        not(resUnprotected),
        not(entryOpen),
        replaceCalls == 0,
        invAllSafety,
      })
  }

  // A timed-out entry that did land is reported as status unknown, not as
  // placed and not as unprotected.
  run timedOutEntryReportedUnknownTest = {
    initWith(true, false, false, true, true, false)
      .then(submitEntry)
      .then(entryResolves(EntryUnknownLanded, false, false))
      .expect(and {
        phase == PDone,
        entryOpen,
        not(resEntryPlaced),
        resStatusUnknown,
        not(resUnprotected),
        invAllSafety,
      })
  }
}
