/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { Decimal } from "decimal.js";
import { CONSTANTS } from "../constants";
import type {
  TradeValues,
  BaseMetrics,
  IndividualTpResult,
  TotalMetrics,
  JournalEntry,
} from "../../stores/types";

/**
 * Epoch milliseconds for a journal date field, `NaN` when unreadable.
 *
 * `Date.parse` is the string fast path (no `Date` object allocation). A
 * non-string is taken as epoch milliseconds already, because a hand-edited
 * or externally-written localStorage blob can hold those and `Date.parse`
 * rejects the bare digits outright (`NaN`).
 */
export function toEpochMs(value: string | number): number {
  if (typeof value !== "string") return value;
  return Date.parse(value);
}

/**
 * Ascending chronological order by `JournalEntry.date`.
 *
 * A Schwartzian transform: the timestamp is read once per trade up front
 * instead of twice per comparison, so a sort of N trades reads N dates rather
 * than the ~2·N·log2(N) an inline `new Date(x).getTime()` comparator would.
 *
 * `NaN` (an unparseable date) sorts last instead of acting as a barrier: a
 * comparator subtraction against `NaN` is `false` in all three directions, so
 * the bad row would answer "equal to everything", never move, and leave the
 * surrounding rows in input order while the result still looks sorted. Same
 * decision `sortJournalRows` makes for the journal table.
 *
 * Does not mutate the array it is given, and preserves the relative order of
 * trades sharing a timestamp (`Array.prototype.sort` is stable and the
 * decorated array keeps input order before sorting).
 */
export function sortByDateAsc<T extends { date: string }>(trades: T[]): T[] {
  return trades
    .map((t) => ({
      t,
      ts: toEpochMs(t.date),
    }))
    .sort((a, b) => {
      if (isNaN(a.ts)) return isNaN(b.ts) ? 0 : 1;
      if (isNaN(b.ts)) return -1;
      return a.ts - b.ts;
    })
    .map(({ t }) => t);
}

export function getTradePnL(t: JournalEntry): Decimal {
  // If we have a calculated totalNetProfit, use it preferably (even for manual trades if available)
  if (t.totalNetProfit !== undefined && t.totalNetProfit !== null) {
    const val = new Decimal(t.totalNetProfit);
    if (!val.isZero()) return val;
  }

  if (t.isManual === false) {
    return new Decimal(t.totalNetProfit || 0);
  }

  // Manual trades fallback logic based on Status
  if (t.status === "Won") return new Decimal(t.totalNetProfit || 0);
  // For Lost manual trades, we should not assume -1R loss automatically as it skews data.
  // User must enter the actual loss amount.
  // NOTE: If the user inputs 0 (or forgets), it stays 0. This is intended to avoid false "auto-calculated" losses.
  if (t.status === "Lost") {
    return new Decimal(t.totalNetProfit || 0);
  }
  return new Decimal(0);
}

/**
 * Entry price adjusted so an immediate exit nets zero PnL — accounts for the
 * entry fee already paid and the assumed exit fee. `feePercent` is a
 * percentage (e.g. "0.0140" for 0.014%), not a fraction.
 *
 * FEAT-0253: the two legs can carry different rates — a limit entry is a maker
 * fill while the exit is assumed taker — so `exitFeePercent` is separate. It
 * defaults to `feePercent`, which is exactly the flat-rate behaviour every
 * existing caller had. Using one rate when the legs actually differ would put
 * break-even on the optimistic side of the truth, which is the failure this
 * whole item exists to stop.
 */
export function calculateBreakEvenPrice(
  entryPrice: Decimal,
  feePercent: Decimal,
  tradeType: string,
  exitFeePercent?: Decimal,
): Decimal {
  const entryFactor = feePercent.div(100);
  const exitFactor = (exitFeePercent ?? feePercent).div(100);
  if (tradeType === CONSTANTS.TRADE_TYPE_LONG) {
    // When exitFee >= 100%, no finite positive exit price can ever break even;
    // dividing by (1 - exitFactor) <= 0 would yield Division-by-Zero or a negative price.
    if (exitFactor.gte(1)) return new Decimal(Infinity);
    return Decimal.max(
      0,
      entryPrice.times(entryFactor.plus(1)).div(new Decimal(1).minus(exitFactor)),
    );
  }
  // When exitFee <= -100% (extreme maker rebate), (1 + exitFactor) <= 0 would
  // divide by zero (Infinity/NaN) or invert the sign.
  if (exitFactor.lte(-1)) return new Decimal(0);
  return Decimal.max(
    0,
    entryPrice.times(new Decimal(1).minus(entryFactor)).div(exitFactor.plus(1)),
  );
}

/**
 * Required margin, net loss and entry fee for a given position size — the
 * three `BaseMetrics` fields that scale with it. Split out from
 * `calculateBaseMetrics` so a caller that rounds `positionSize` to the
 * exchange's precision *after* the initial calculation (as the calculator
 * UI does, to match what will actually be ordered) can re-derive these
 * from the rounded size instead of leaving them reflecting the pre-rounding
 * one — see BUG-0252.
 */
/**
 * The rate each leg of the trade pays, as a percentage.
 *
 * FEAT-0253: `values.fees` is the flat rate and stays the fallback, so a
 * caller that knows nothing about maker/taker keeps its old behaviour exactly.
 * When the caller *does* know — the calculator UI resolves the entry role from
 * the selected order type and the exit role from the user's declared
 * assumption — it passes `entryFees`/`exitFees` and the legs diverge.
 *
 * Deliberately no store or settings import here: `core.ts` is pure maths over
 * `TradeValues`, and which role applies is a UI decision, not an arithmetic
 * one.
 */
export function legFeePercents(
  values: Pick<TradeValues, "fees" | "entryFees" | "exitFees">,
): { entry: Decimal; exit: Decimal } {
  return {
    entry: values.entryFees ?? values.fees,
    exit: values.exitFees ?? values.fees,
  };
}

export function deriveMoneyMetrics(
  positionSize: Decimal,
  values: Pick<
    TradeValues,
    "entryPrice" | "stopLossPrice" | "leverage" | "fees" | "entryFees" | "exitFees"
  >,
  riskAmount: Decimal,
): { requiredMargin: Decimal; netLoss: Decimal; entryFee: Decimal } {
  const orderVolume = positionSize.times(values.entryPrice);
  const requiredMargin = values.leverage.gt(0)
    ? orderVolume.div(values.leverage)
    : orderVolume;
  const { entry, exit } = legFeePercents(values);
  const entryFee = orderVolume.times(entry.div(100));
  // The stop-out leg is charged at the exit rate — assumed taker by default,
  // the expensive side, because which way the position actually closes is
  // unknowable while the plan is being made (FEAT-0253, decision 3).
  const slExitFee = positionSize
    .times(values.stopLossPrice)
    .times(exit.div(100));
  const netLoss = riskAmount.plus(entryFee).plus(slExitFee);
  return { requiredMargin, netLoss, entryFee };
}

export function calculateBaseMetrics(
  values: TradeValues,
  tradeType: string,
): BaseMetrics | null {
  const riskAmount = values.accountSize.times(values.riskPercentage.div(100));
  const riskPerUnit = values.entryPrice.minus(values.stopLossPrice).abs();
  if (riskPerUnit.isZero()) return null;

  const positionSize = riskAmount.div(riskPerUnit);
  const { requiredMargin, netLoss, entryFee } = deriveMoneyMetrics(
    positionSize,
    values,
    riskAmount,
  );

  const legs = legFeePercents(values);
  const breakEvenPrice = calculateBreakEvenPrice(
    values.entryPrice,
    legs.entry,
    tradeType,
    legs.exit,
  );

  const mmr = values.maintenanceMarginRate || new Decimal(0);

  // Clamp liquidation price to valid domain boundaries:
  // - Long: [0, entryPrice] (mmr >= 1/leverage implies immediate liquidation at entry)
  // - Short: >= entryPrice (and never negative)
  const liquidationPrice = values.leverage.gt(0)
    ? tradeType === CONSTANTS.TRADE_TYPE_LONG
      ? Decimal.max(
          0,
          Decimal.min(
            values.entryPrice,
            values.entryPrice.times(
              new Decimal(1).minus(new Decimal(1).div(values.leverage)).plus(mmr),
            ),
          ),
        )
      : Decimal.max(
          0,
          values.entryPrice,
          values.entryPrice.times(
            new Decimal(1).plus(new Decimal(1).div(values.leverage)).minus(mmr),
          ),
        )
    : new Decimal(0);

  return {
    positionSize,
    requiredMargin,
    netLoss,
    breakEvenPrice,
    liquidationPrice,
    entryFee,
    riskAmount,
  };
}

export function calculateIndividualTp(
  tpPrice: Decimal,
  currentTpPercent: Decimal,
  baseMetrics: BaseMetrics,
  values: TradeValues,
  index: number,
  tradeType?: string,
): IndividualTpResult {
  const { positionSize, requiredMargin, riskAmount } = baseMetrics;
  // Use signed directional PnL instead of `.abs()` so an inverted TP
  // (e.g. Long with tpPrice < entryPrice) reports a loss rather than a fake gain.
  const resolvedTradeType =
    tradeType ||
    (values.stopLossPrice.lt(values.entryPrice)
      ? CONSTANTS.TRADE_TYPE_LONG
      : CONSTANTS.TRADE_TYPE_SHORT);
  const gainPerUnit =
    resolvedTradeType === CONSTANTS.TRADE_TYPE_LONG
      ? tpPrice.minus(values.entryPrice)
      : values.entryPrice.minus(tpPrice);
  const positionPart = positionSize.times(currentTpPercent.div(100));
  const grossProfitPart = gainPerUnit.times(positionPart);
  // FEAT-0253: each leg at its own rate. A take-profit is out of scope for
  // per-leg modelling of its own (a TP is usually a resting limit, i.e. maker),
  // so it deliberately inherits the same conservative exit assumption as the
  // stop-out rather than quietly getting a cheaper one.
  const legs = legFeePercents(values);
  const exitFee = positionPart.times(tpPrice).times(legs.exit.div(100));
  const entryFeePart = positionPart
    .times(values.entryPrice)
    .times(legs.entry.div(100));
  const netProfit = grossProfitPart.minus(entryFeePart).minus(exitFee);
  const riskForPart = riskAmount.times(currentTpPercent.div(100));
  const riskRewardRatio = riskForPart.gt(0)
    ? netProfit.div(riskForPart)
    : new Decimal(0);
  const priceChangePercent = values.entryPrice.gt(0)
    ? tpPrice.minus(values.entryPrice).div(values.entryPrice).times(100)
    : new Decimal(0);
  const returnOnCapital =
    requiredMargin.gt(0) && currentTpPercent.gt(0)
      ? netProfit
        .div(requiredMargin.times(currentTpPercent.div(100)))
        .times(100)
      : new Decimal(0);
  return {
    netProfit,
    riskRewardRatio,
    priceChangePercent,
    returnOnCapital,
    partialVolume: positionPart,
    exitFee,
    index: index,
    percentSold: currentTpPercent,
  };
}

export function calculateTotalMetrics(
  targets: Array<{ price: Decimal; percent: Decimal }>,
  baseMetrics: BaseMetrics,
  values: TradeValues,
  tradeType: string,
): TotalMetrics {
  const { positionSize, entryFee, riskAmount } = baseMetrics;
  const legs = legFeePercents(values);
  let totalNetProfit = new Decimal(0);
  let weightedRRSum = new Decimal(0);
  let totalFees = new Decimal(0);

  targets.forEach((tp, index) => {
    if (tp.price.gt(0) && tp.percent.gt(0)) {
      const { netProfit, riskRewardRatio } = calculateIndividualTp(
        tp.price,
        tp.percent,
        baseMetrics,
        values,
        index,
        tradeType,
      );
      totalNetProfit = totalNetProfit.plus(netProfit);
      const entryFeePart = positionSize
        .times(tp.percent.div(100))
        .times(values.entryPrice)
        .times(legs.entry.div(100));
      const exitFeePart = positionSize
        .times(tp.percent.div(100))
        .times(tp.price)
        .times(legs.exit.div(100));
      totalFees = totalFees.plus(entryFeePart).plus(exitFeePart);
      weightedRRSum = weightedRRSum.plus(
        riskRewardRatio.times(tp.percent.div(100)),
      );
    }
  });

  const validTpPrices = targets
    .filter((t) => t.price.gt(0))
    .map((t) => t.price);
  let maxPotentialProfit = new Decimal(0);
  if (validTpPrices.length > 0) {
    const bestTpPrice =
      tradeType === CONSTANTS.TRADE_TYPE_LONG
        ? Decimal.max(...validTpPrices)
        : Decimal.min(...validTpPrices);
    const gainPerUnitFull =
      tradeType === CONSTANTS.TRADE_TYPE_LONG
        ? bestTpPrice.minus(values.entryPrice)
        : values.entryPrice.minus(bestTpPrice);
    const grossProfitFull = gainPerUnitFull.times(positionSize);
    const exitFeeFull = positionSize
      .times(bestTpPrice)
      .times(legs.exit.div(100));
    maxPotentialProfit = grossProfitFull.minus(entryFee).minus(exitFeeFull);
  }

  const totalRR = values.totalPercentSold.gt(0)
    ? weightedRRSum.div(values.totalPercentSold.div(100))
    : new Decimal(0);
  return { totalNetProfit, totalRR, totalFees, maxPotentialProfit, riskAmount };
}
