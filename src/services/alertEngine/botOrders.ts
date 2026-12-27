/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * FEAT-0396 — what happens when a bot's conditions hold.
 *
 * ## No second path
 *
 * ADR-0012 decision 5: "every automated order enters through the gate a human
 * click enters. No privileged path, no latency exception." So this builds the
 * same `EntryPlan` the calculator's Place Order panel builds and hands it to
 * the same `orderPlacementService.placeEntryGroup`. From there the route is
 * identical — `tradeService.placeOrder` → `gatedRequest` → `OrderGate` — and
 * FEAT-0013's risk limits apply to a bot's order because they sit inside that
 * gate, not because anything here re-implements them.
 *
 * `paperExchange` sits *behind* `tradeService.signedRequest`, so "goes to the
 * paper account" is a property of the transport rather than of a separate
 * route. That is why nothing in this file mentions the simulator.
 *
 * ## A decorator, not a sink
 *
 * `withBotOrders` wraps whichever sink the caller already chose, passes every
 * firing through unchanged, and only then looks at whether this one submits.
 * Announcing and acting are different consequences of one event, and a sink
 * that swallowed the announcement in order to place an order would be the
 * second dialect ADR-0012 decision 2 forbids.
 *
 * ## Two switches, both the trader's
 *
 * A bot submits only when the trader armed it *and* paper trading is on. The
 * second is not a safety net bolted on here — it is what this item's scope
 * means: a bot proposes an order into paper, and live sending is FEAT-0035.
 * A bot that cannot submit says so once, rather than sitting armed and silent.
 *
 * Class A (ADR-0001): the rule, the sizes and the simulated balance all stay
 * on the device. Nothing here logs a condition.
 */

import { Decimal } from "decimal.js";

import type { OrderIntent, StopDistance } from "../../lib/rules/types";
import { ruleSchema } from "../../lib/rules/ruleSchema";
import { logger } from "../logger";
import { BOT_PAPER_ONLY_MESSAGE_KEY } from "../orderGate";
import type { orderPlacementService } from "../orderPlacementService";
import { isBot } from "./botStore";
import { botAccountUnavailable, executingBotAccount } from "./botAccount";
import {
    entryRiskAmount,
    limitReasonsFor,
    openRiskOfRow,
    type BotLimitReason,
    type OwnedRowLite,
    type RestingOrderLite,
} from "./botGuards";
import type { FiringSink, RuleFiring } from "./ruleEvaluationLoop";
import { readClosedCandles, readFormingCandles } from "./ruleLoopWiring";
import { slotKey } from "./botState";

/**
 * Where the stop sits, given the entry the order is about to take.
 *
 * Long stops sit below the entry and short stops above it — the side decides
 * the direction, so a document never has to carry one and cannot carry a
 * contradictory one.
 */
export function stopPriceFor(
  entryPrice: Decimal,
  side: OrderIntent["side"],
  stop: StopDistance,
): Decimal {
  const fraction = new Decimal(stop.distance).div(100);
  return side === "buy"
    ? entryPrice.times(new Decimal(1).minus(fraction))
    : entryPrice.times(new Decimal(1).plus(fraction));
}

/**
 * How large the position is, in the base asset.
 *
 * Each basis is its own formula on purpose. "2" is meaningless without saying
 * whether it is two contracts, two percent of equity or two percent of risk,
 * and this is the one place that turns the answer into a quantity — the core
 * deliberately carries no price, so it cannot do this itself.
 *
 * `percent_risk` divides by the distance to the stop, which is why the core
 * refuses that basis without one: the denominator would be zero and the
 * position unbounded.
 */
export function quantityFor(
  order: OrderIntent,
  equity: Decimal,
  entryPrice: Decimal,
  stopPrice: Decimal,
): Decimal {
  const size = new Decimal(order.size);

  switch (order.size_basis) {
    case "base_quantity":
      return size;
    case "quote_notional":
      return size.div(entryPrice);
    case "percent_of_equity":
      return equity.times(size).div(100).div(entryPrice);
    case "percent_risk":
      return equity.times(size).div(100).div(entryPrice.minus(stopPrice).abs());
  }
}

/**
 * What share of equity this position puts at risk, as a percentage.
 *
 * The gate re-derives an `open`'s size from exactly this number and refuses a
 * payload that disagrees (FEAT-0011), so it is computed from the quantity that
 * will actually be sent rather than from the intent that produced it. For
 * `percent_risk` the two coincide, which is the arithmetic checking itself.
 */
export function riskPercentageFor(
  quantity: Decimal,
  equity: Decimal,
  entryPrice: Decimal,
  stopPrice: Decimal,
): Decimal {
  return quantity.times(entryPrice.minus(stopPrice).abs()).div(equity).times(100);
}

/**
 * BUG-0963 — entry and stop as the venue can carry them (ADR-0035).
 *
 * The entry moves against the trader (a buy up, a sell down) and the stop
 * towards the entry, so rounding never enlarges the loss the size is computed
 * from beyond what the rounded pair itself shows. Null when the two no longer
 * differ by a tick in the right direction.
 */
export function pricesAtPrecision(
  livePrice: Decimal,
  side: OrderIntent["side"],
  stop: StopDistance,
  precision: number,
): { entryPrice: Decimal; stopPrice: Decimal } | null {
  const rounding = side === "buy" ? Decimal.ROUND_UP : Decimal.ROUND_DOWN;
  const entryPrice = livePrice.toDecimalPlaces(precision, rounding);
  const stopPrice = stopPriceFor(entryPrice, side, stop).toDecimalPlaces(precision, rounding);
  const beyondEntry = side === "buy" ? stopPrice.lt(entryPrice) : stopPrice.gt(entryPrice);
  return entryPrice.gt(0) && stopPrice.gt(0) && beyondEntry ? { entryPrice, stopPrice } : null;
}

/** Why a bot that fired did not submit. Developer-facing English. */
export type BotOrderRefusal =
  | "paper-trading-off"
  | "no-order"
  | "reduce-only-unsupported"
  | "no-stop"
  | "no-entry-price"
  | "no-live-price"
  | "stale-anchor-price"
  | "no-equity"
  | "no-price-precision"
  | "stop-inside-tick"
  | "size-not-positive"
  | "book-unreadable"
  | "level-not-supported"
  | "submission-in-flight"
  | "position-already-open"
  | "slot-reserved"
  | "policy-once"
  | "limit-entries-day"
  | "limit-positions"
  | "limit-risk"
  | "limit-budget";

/**
 * FEAT-0822 — the pure limit reasons translated into this lane's refusal
 * vocabulary. One table, both directions readable: a refusal here always
 * names a limit the document states, and a limit the document states always
 * has a refusal word for itself.
 */
const LIMIT_REFUSALS: Record<BotLimitReason, BotOrderRefusal> = {
    "policy-once": "policy-once",
    "entries-day": "limit-entries-day",
    positions: "limit-positions",
    risk: "limit-risk",
    budget: "limit-budget",
};

/**
 * Which way a position on a symbol faces, as the position books spell it.
 *
 * `long`/`short`, not `OrderIntent["side"]` — `Position.side` and
 * `PaperPosition.side` are both this pair, and a reader asked about `"buy"`
 * would match nothing and pass everything.
 */
export type PositionSide = "long" | "short";

/**
 * The store reads this module needs, as ports rather than imports.
 *
 * Required, not defaulted: a service may not import a store
 * (`eslint.architecture.boundaries.js`), and the boundary is worth more than
 * the convenience — the store layer owns state, so the store layer is where the
 * real environment is assembled. `alerts.svelte.ts` builds it.
 *
 * The same discipline `RuleEvaluationLoop` uses for its candle readers, and it
 * buys the same thing: the arithmetic above is the part worth testing
 * exhaustively, and testing it should not require a paper account to exist.
 */
export interface BotOrderEnvironment {
  /**
   * BUG-0963 — how many decimal places the venue's prices of this symbol
   * carry, or undefined when that cannot be learned. No default: an unknown
   * precision refuses the order (ADR-0035). A promise only when it has to be
   * read first, so a known one costs no turn of the event loop.
   */
  quotePrecision: (symbol: string) => number | undefined | Promise<number | undefined>;
  paperEnabled: () => boolean;
  equity: () => Decimal;
  exchange: () => string;
  /** The close of the candle the rule fired on, or null when it is not held. */
  closeAt: (symbol: string, timeframe: string, anchorMs: number) => Decimal | null;
  /** The freshest price the engine holds, or null when the series is not held. */
  livePrice: (symbol: string, timeframe: string) => Decimal | null;
  /**
   * Is a position on this symbol already open, facing this way?
   *
   * FEAT-0488 — this is the limit that bounds *how many* entries a bot may
   * make. Nothing between "the conditions hold" and "an order is submitted"
   * bounded the count, and `frequency: "every_time"` answers yes however often
   * the rule has fired, so each entry was sized against an equity figure the
   * previous one had already moved.
   *
   * It reads the book rather than remembering what this rule opened, and that
   * is the whole point: a per-rule memory cannot see a position the trader
   * opened by hand or that another rule opened, and stacking onto a foreign
   * position is one of the two failures this port exists to stop.
   *
   * **One window is still open, and it is not this one to close.** The
   * in-flight guard is keyed by rule id, and the rule loop dispatches firings
   * synchronously in a loop over every rule on a close. So two *different* bot
   * rules on the same symbol and direction, both firing on the same close,
   * both read the book before either fill has landed and both submit; the
   * simulator then averages the second into the first as one position at
   * double the size. The count is still bounded — the next close sees the
   * position and refuses — but that close is the fix, not this read.
   *
   * Closing it means reserving on `(symbol, side)` rather than on rule id,
   * which is a behaviour change on a money path and belongs in its own review.
   * `withBotOrders`' in-flight guard is deliberately left per-rule because the
   * backlog item scopes it that way: the rate is already bounded by the
   * evaluation gate, and only the count was unbounded.
   */
  hasOpenPosition: (symbol: string, side: PositionSide) => boolean;
  /**
   * FEAT-0822 — the entries this bot has landed, durable: `total` is what the
   * `once` policy expires against, `today` what the day cap counts.
   */
  entryActivityOf: (botId: string) => { total: number; day: string; today: number };
  /** FEAT-0822 — count one landed entry; never for an attempt that refused. */
  recordEntry: (botId: string) => void;
  /**
   * FEAT-0822 — the rows this bot owns, plain, for the position cap and the
   * budget. The same book `hasOpenPosition` reads, filtered to ownership.
   *
   * `null` when the book could not be read at all: a degraded read is not
   * "no owned rows" (that would unbind the position and budget caps exactly
   * when the trader cannot check them), it is a refusal of its own —
   * fail-closed, the same word the exit lane gives the same state.
   */
  ownedPositionsOf: (botId: string) => OwnedRowLite[] | null;
  /**
   * FEAT-0822 — the resting orders, so each owned row's stop can be read
   * where the risk arithmetic lives once (`botGuards.openRiskOfRow`).
   */
  restingOrders: () => readonly RestingOrderLite[];
  /**
   * FEAT-0822 — every suppressed or refused action, for the guard log. The
   * store counts repeats per reason; this is the collector, not the filter.
   */
  recordGuard: (botId: string, reason: string, anchorMs?: number) => void;
  place: typeof orderPlacementService.placeEntryGroup;
}

/**
 * The candle the verdict was computed on, by open time.
 *
 * Looked up by `anchorMs` rather than taken as "the last one": a firing is
 * handled after the store has already applied it, and on a busy series the
 * newest candle may no longer be the one that fired. The closed series answers
 * ordinary rules and the forming series answers `intrabar` ones, which is the
 * same split the loop itself makes.
 */
export function closeAtAnchor(symbol: string, timeframe: string, anchorMs: number): Decimal | null {
  for (const read of [readClosedCandles, readFormingCandles]) {
    const candle = read(symbol, timeframe).find((c) => c.open_time_ms === anchorMs);
    if (candle) return new Decimal(candle.close);
  }
  return null;
}

/**
 * The close of the candle currently forming — the freshest price the engine
 * holds, updated on every tick.
 *
 * BUG-0489 — this is what a market order is sized and stopped against, not
 * the anchor close. `closeAtAnchor` proves *which* candle the verdict belongs
 * to; this answers what the market looks like *now*. One price doing both
 * jobs is what sized every bot from the past. Null when the series is not
 * held at all, which refuses rather than falls back: a bot that does nothing
 * and says so beats one sized on a stale close.
 */
export function livePriceAt(symbol: string, timeframe: string): Decimal | null {
  const forming = readFormingCandles(symbol, timeframe);
  if (forming.length === 0) return null;
  try {
    const close = new Decimal(forming[forming.length - 1].close);
    return close.isFinite() ? close : null;
  } catch {
    return null;
  }
}

/**
 * How far the market may have moved from the fired candle before the firing
 * no longer describes the trade.
 *
 * A fixed fraction, not a per-rule field: a per-rule field is a schema change
 * and moves the content hash. A submission runs milliseconds after its close,
 * so 1% is a tripwire for a stale anchor (a late-processed or backfilled
 * firing, BUG-0483's shape) rather than a slippage control — in normal
 * operation the drift is a tick, and the guard never trips.
 */
export const MAX_ANCHOR_PRICE_DRIFT = 0.01;

/**
 * Turns one firing into an order, or says why it could not.
 *
 * Returns the refusal rather than throwing it: the caller is a sink on the
 * market hot path, and a bot whose size cannot be computed must not cost every
 * other rule its evaluation.
 *
 * One exception, added with FEAT-0806: the plan's `strategyHash` comes from
 * `ruleSchema.contentHash`, which can throw when the core is unavailable or
 * refuses the document. That is unreachable for a real firing — evaluation
 * ran through the same core a whole loop earlier, and the loader swap is
 * test-only — and the hot path's `.catch` still contains it, as a log line
 * rather than a trader-facing refusal.
 */
export async function submitBotOrder(
  firing: RuleFiring,
  env: BotOrderEnvironment,
): Promise<BotOrderRefusal | null> {
  const order = firing.rule.action.order;
  // `isBot` keys off `consequence_level` alone, so a document whose level says
  // it submits but whose intent is missing reaches this line. `RuleAction`
  // refuses that combination, so this should be unreachable through the core —
  // which is exactly why it gets its own reason instead of borrowing another
  // one. A refusal that names the wrong cause is worse than no refusal: it
  // sends whoever reads the log looking for a stop that was never the problem.
  if (!order) return "no-order";

  // FEAT-0825 / ADR-0028 — the bot's own account must be the executing one.
  // Resolved through the one binding function rather than read as "is paper
  // on?", so the lifecycle chip (`account_unavailable`) and this refusal can
  // never disagree, and FEAT-0035's exchange accounts change one place.
  if (botAccountUnavailable(firing.rule, executingBotAccount(env.paperEnabled()))) {
    return "paper-trading-off";
  }

  // Refused here rather than caught by the stop check below.
  //
  // `EntryPlan` carries no reduce flag and `orderPlacementService` knows none,
  // so a `reduce_only` intent submitted through this path would open exposure
  // instead of closing it — the precise opposite of what the document says.
  // The core keeps a `reduce_only` intent from carrying a stop
  // (`RefusalCode::StopNotHonoured`), so today such a bot would fall into
  // `no-stop` and stop there. That is an accident of two unrelated rules
  // lining up, not a decision: relax the stop requirement — an ATR basis, a
  // closing order that needs none — and the accident stops protecting anyone.
  // Closing an open position from a rule is FEAT-0035's scope, so until then
  // this says so in one line that cannot drift.
  if (order.reduce_only) return "reduce-only-unsupported";

  if (!order.stop) return "no-stop";

  // BUG-0963 — learned here, before any book is read: every read below then
  // runs in one turn up to `env.place`, as it did before. Judged further down.
  const known = env.quotePrecision(firing.rule.symbol);
  const precision = known instanceof Promise ? await known : known;

  // FEAT-0822 — the document's own limits, checked before any market state:
  // these are facts about the bot, not about the market it is entering. The
  // pure function answers for both the enforcement question and the row's
  // `limit reached` state, so the two can never disagree.
  //
  // The risk and budget halves wait until the quantity exists below — they
  // price the entry being submitted, which is not knowable yet.
  const owned = env.ownedPositionsOf(firing.rule.id);
  if (owned === null) return "book-unreadable";
  const resting = env.restingOrders();
  const risks = owned.map((row) => openRiskOfRow(row, resting));
  // `null` (an unmeasurable row) never reads as zero: the budget's room
  // becomes unprovable, and an unprovable budget is a refused entry, not a
  // free one. The pure function holds that word via `riskUnmeasurable`.
  const riskUnmeasurable = risks.some((risk) => risk === null);
  const riskUsed = risks.reduce<Decimal>(
      (sum, risk) => sum.plus(risk ?? 0),
      new Decimal(0),
  );
  const activity = env.entryActivityOf(firing.rule.id);
  const limitReasons = limitReasonsFor({
      policy: firing.rule.firing_policy ?? "once_per_candle",
      entriesTotal: activity.total,
      entriesToday: activity.today,
      maxPositions: firing.rule.max_positions,
      maxEntriesPerDay: firing.rule.max_entries_per_day,
      maxRiskPerPosition: firing.rule.max_risk_per_position,
      budgetCap: firing.rule.budget_cap,
      ownedCount: owned.length,
      riskUsed,
      riskUnmeasurable,
  });
  const earlyLimit = limitReasons.find(
      (reason) => reason !== "risk" && reason !== "budget",
  ) as BotLimitReason | undefined;
  if (earlyLimit) return LIMIT_REFUSALS[earlyLimit];

  // FEAT-0488 — after every shape refusal and before every market-state one.
  // A bot that already holds the position has a durable explanation, and a
  // trader who is told `no-live-price` instead will go looking for a price
  // problem that is not there.
  //
  // Refused rather than sized smaller: the item asks for a limit, and a limit
  // the trader did not write is not one. A bot that wants to scale into an open
  // position is FEAT-0035's question, answered by a rule that says so.
  if (env.hasOpenPosition(firing.rule.symbol, order.side === "buy" ? "long" : "short")) {
    return "position-already-open";
  }

  // BUG-0489 — the anchor close proves which candle the verdict belongs to,
  // and that is all it proves. A market order fills at the current price, so
  // quantity, stop and declared risk are computed from the live price. Sizing
  // from the anchor close fills further away the longer the trigger timeframe
  // is, and `percent_risk` — the sizing this calculator exists for — carries
  // the entry price twice, so it drifts the most.
  const anchorClose = env.closeAt(firing.rule.symbol, firing.rule.trigger_timeframe, firing.anchorMs);
  if (!anchorClose || anchorClose.lte(0)) return "no-entry-price";

  const livePrice = env.livePrice(firing.rule.symbol, firing.rule.trigger_timeframe);
  if (!livePrice || livePrice.lte(0)) return "no-live-price";

  if (livePrice.minus(anchorClose).abs().div(anchorClose).gt(MAX_ANCHOR_PRICE_DRIFT)) {
    return "stale-anchor-price";
  }

  const equity = env.equity();
  if (equity.lte(0)) return "no-equity";

  if (precision === undefined || !Number.isInteger(precision) || precision < 0 || precision > 18) {
    return "no-price-precision";
  }
  const prices = pricesAtPrecision(livePrice, order.side, order.stop, precision);
  if (!prices) return "stop-inside-tick";
  const { entryPrice, stopPrice } = prices;
  const quantity = quantityFor(order, equity, entryPrice, stopPrice);
  if (!quantity.isFinite() || quantity.lte(0)) return "size-not-positive";

  // FEAT-0822 — the priced halves of the limits, checked the moment the
  // entry's risk is knowable: what this submission would add, against the
  // document's own ceiling and the budget its rows already hold.
  const entryRisk = entryRiskAmount(entryPrice, quantity, stopPrice);
  const pricedLimit = limitReasonsFor({
      policy: firing.rule.firing_policy ?? "once_per_candle",
      entriesTotal: activity.total,
      entriesToday: activity.today,
      maxPositions: firing.rule.max_positions,
      maxEntriesPerDay: firing.rule.max_entries_per_day,
      maxRiskPerPosition: firing.rule.max_risk_per_position,
      budgetCap: firing.rule.budget_cap,
      ownedCount: owned.length,
      riskUsed,
      riskUnmeasurable,
      entryRisk,
  }).find((reason) => reason === "risk" || reason === "budget") as BotLimitReason | undefined;
  if (pricedLimit) return LIMIT_REFUSALS[pricedLimit];

  const result = await env.place({
    exchange: env.exchange(),
    symbol: firing.rule.symbol,
    // BUG-0494 — the provenance travels with the order. The pre-check above
    // reads mutable global state and the transport reads it again after an
    // `await` plus a module fetch; a switch flipped in between used to send
    // this to the real venue. Stamped `bot`, the gate and the transport
    // refuse it while paper trading is off instead of falling through.
    origin: "bot",
    // FEAT-0806 — identity travels with the provenance, in origin's lane,
    // as one shape (BotAttribution) rather than three loose fields.
    // botId and ruleId carry the acting rule's id (a bot is its rule —
    // botStore); strategyHash is the version the rule fired under. If the
    // core were down, no firing could have reached this line, so the hash is
    // computed rather than defaulted.
    attribution: {
        botId: firing.rule.id,
        ruleId: firing.rule.id,
        strategyHash: ruleSchema.contentHash(firing.rule),
    },
    tradeType: order.side === "buy" ? "long" : "short",
    // Market only, and not by accident: attribution is stamped on the fill
    // that opens the book row, and a resting order carries none (`PaperOrder`
    // has no attribution fields), so a bot limit entry would silently lose
    // its owner at fill time and read as manual. Extending bots to resting
    // entries means threading the stamp onto `PaperOrder` first (FEAT-0806
    // review finding).
    entryType: "market",
    qty: quantity,
    entryPrice,
    stopLossPrice: stopPrice,
    // A rule says where to get out at a loss, never where to take profit:
    // there is no field for one, and inventing a target the trader did not
    // write is the opposite of what a checkable strategy is for.
    takeProfits: [],
    accountSize: equity,
    riskPercentage: riskPercentageFor(quantity, equity, entryPrice, stopPrice),
  });

  // BUG-0494 — the flip case lands here, not in the pre-check above: paper
  // was on when this ran and off when the gate or transport saw the stamped
  // order. `placeEntryGroup` reports a refusal as a result rather than
  // throwing, so without this the trader's toast would never fire. Only the
  // provenance refusal maps — anything else keeps today's behaviour, and a
  // refusal that names the wrong cause is worse than a silent one.
  if (!result.entryPlaced && result.refusal?.messageKey === BOT_PAPER_ONLY_MESSAGE_KEY) {
    return "paper-trading-off";
  }

  // FEAT-0822 — the entry landed, so the counters count it: `fired_count`
  // counts attempts (a firing that announced and submitted nothing still
  // fired), while the `once` policy and the day cap count entries. Counted
  // here rather than in the sink, so a future lane that places through a
  // different decorator cannot forget it.
  if (result.entryPlaced) {
    env.recordEntry(firing.rule.id);
  }

  return null;
}

/**
 * Wraps a sink so that a fired bot also submits.
 *
 * Every firing reaches `inner` first and unchanged, including a bot's:
 * announcing and acting are two consequences of one event, and a trader who
 * armed a bot still wants to know it fired.
 *
 * `reported` keeps each reason to one message per rule. A bot firing on a 1m
 * series with paper trading switched off would otherwise produce a toast a
 * minute, and a warning that arrives that often is one a trader learns to
 * dismiss without reading.
 */
export function withBotOrders(
  inner: FiringSink,
  env: BotOrderEnvironment,
  onRefusal: (firing: RuleFiring, refusal: BotOrderRefusal) => void = logRefusal,
  /**
   * FEAT-0807 — receives the in-flight ids after every change and once at
   * sink creation, so a fresh engine resets whatever the previous one left
   * in the projection. The guard stays owned by this closure; the observer
   * only ever sees it. Optional so every pre-0807 caller keeps its exact
   * shape.
   */
  onInFlight?: (ids: ReadonlySet<string>) => void,
): FiringSink {
  const reported = new Set<string>();

  /**
   * FEAT-0488 — one message per rule *and* reason.
   *
   * Shared by all three refusal paths so the in-flight guard cannot drift from
   * the other two: a refusal that skipped this would toast once a candle.
   *
   * FEAT-0822 — every refusal lands in the guard log first, before the
   * toast throttle: the log is where "why did my bot not act?" is answered,
   * and its store counts repeats per reason itself, so the toast's
   * once-per-reason must not mute the counting.
   */
  const report = (firing: RuleFiring, refusal: BotOrderRefusal): void => {
    try {
      env.recordGuard(firing.rule.id, refusal, firing.anchorMs);
    } catch (e) {
      // A diagnostic log must not take down the lane it diagnoses.
      logger.error(
        "alerts",
        `[BotOrders] Guard log write failed for ${firing.rule.id}: ${refusal}`,
        e,
      );
    }
    const seen = `${firing.rule.id}:${refusal}`;
    if (reported.has(seen)) return;
    reported.add(seen);
    onRefusal(firing, refusal);
  };

  /**
   * FEAT-0822 — the ownership reservations this sink holds: `(symbol, side)`
   * → the rule id whose submission is traveling. Cross-rule, because the
   * in-flight guard above is deliberately per-rule and the netting window
   * is exactly two different rules on one close. Held only while the
   * submission is outstanding — the book read on the *next* close is the
   * durable guard, and a reservation that outlived its submission would
   * refuse a re-entry the trader legitimately wants after a refusal was
   * fixed.
   */
  const reserved = new Map<string, string>();

  /**
   * FEAT-0488 — the rule ids with a submission still outstanding.
   *
   * One sink is built per engine start, so this is machine-wide: two closes
   * arriving together (a backfill, a busy series) meet the same set.
   *
   * Released in `finally`, never in `then` or `catch`. A throw that leaked the
   * slot would silence the rule for the rest of the session, and a rule that
   * stops submitting looks exactly like a strategy that stopped finding setups.
   * A `place` that never settles therefore stops the rule rather than stacking
   * it — the failure direction is the safe one.
   */
  const inFlight = new Set<string>();
  onInFlight?.(inFlight);

  return (firing) => {
    inner(firing);
    if (!isBot(firing.rule)) {
      // BUG-0487 — `isBot` answers "does this belong on the bots surface",
      // not "does this submit". A `send` document carries a fully-formed order
      // intent the core validated, but there is no `send` path until FEAT-0035
      // builds one. Dropping it silently reads as a strategy that found no
      // setup, so it gets its own refusal through the same channel rather
      // than the silent `return` below. Deliberately not submitted here:
      // this item must not become a foothold for live sending.
      if (firing.rule.action?.consequence_level === "send") {
        report(firing, "level-not-supported");
      }
      return;
    }

    // FEAT-0822 — the ownership reservation, same synchronous discipline as
    // the in-flight check below: the loop dispatches one close's firings in
    // a single turn, so this map is the only thing standing between two
    // rules reading "no position" and the simulator averaging them into one
    // row (the window `hasOpenPosition`'s own documentation names as not its
    // to close). Checked BEFORE the in-flight guard takes its slot — a
    // refused firing must leave no state behind it, and the in-flight slot
    // is released by the submission's `finally`, which a refused firing
    // never starts. The loser is refused with a reason that names the race;
    // the reservation releases when the submission settles — the next
    // close's book read is the durable guard.
    const slot = slotKey(
      firing.rule.symbol,
      // A missing intent (the core refuses that combination) reads as a
      // long slot here only so the reservation still runs: the submission
      // below refuses with its own reason before anything is placed.
      firing.rule.action.order?.side === "sell" ? "short" : "long",
    );
    const holder = reserved.get(slot);
    if (holder !== undefined && holder !== firing.rule.id) {
      report(firing, "slot-reserved");
      return;
    }

    // Taken and checked synchronously, before `submitBotOrder` is entered: the
    // promise it returns is precisely what "in flight" means, so a guard
    // consulted after an `await` would already be one firing too late. Refused
    // rather than queued — a rule's next firing is its own decision to make.
    if (inFlight.has(firing.rule.id)) {
      report(firing, "submission-in-flight");
      return;
    }
    inFlight.add(firing.rule.id);
    // Contained on this side too, for the same reason as the release-side
    // notify below: an observer that throws here would leak the slot for
    // the whole session — the `.finally` release still runs (it is a
    // separate chain link), but this call must not turn a taken guard into
    // an unhandled rejection either.
    try {
      onInFlight?.(inFlight);
    } catch (e) {
      logger.error("alerts", `[BotOrders] In-flight observer failed for ${firing.rule.id}`, e);
    }
    reserved.set(slot, firing.rule.id);

    void submitBotOrder(firing, env)
      .then((refusal) => {
        if (refusal) report(firing, refusal);
      })
      .catch((e: unknown) => {
        // The order path throws for reasons a bot cannot fix — a refused gate,
        // a venue that rejected the entry. `placeEntryGroup` already reports
        // those through its result; what must not happen is an unhandled
        // rejection taking the tab down from a background candle close.
        logger.error(
          "alerts",
          `bot ${firing.rule.id} could not submit: ${e instanceof Error ? e.message : String(e)}`,
        );
      })
      .finally(() => {
        inFlight.delete(firing.rule.id);
        // FEAT-0822 — the reservation releases with the submission, and
        // only if this rule still holds it: a settled refusal frees the
        // slot for the next close, and a map a later fire already re-took
        // is not this rule's to delete.
        if (reserved.get(slot) === firing.rule.id) {
          reserved.delete(slot);
        }
        try {
          onInFlight?.(inFlight);
        } catch (e) {
          // The notify sits after the release, so an observer that throws
          // must not turn a settled submission into an unhandled rejection
          // — the guard is already released, which is the state the throw
          // would otherwise have masked.
          logger.error("alerts", `[BotOrders] In-flight observer failed for ${firing.rule.id}`, e);
        }
      });
  };
}

/** The default report: say it in the log, once per rule and reason. */
export const logRefusal = (firing: RuleFiring, refusal: BotOrderRefusal): void => {
  logger.warn("alerts", `bot ${firing.rule.id} fired but submitted nothing: ${refusal}`);
};
