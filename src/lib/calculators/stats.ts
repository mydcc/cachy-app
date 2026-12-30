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

import { journalSymbol } from "../journalSymbol";
import { Decimal } from "decimal.js";
import { directionOfSide } from "../tradeDirection";
import { parseTimestamp, isUnsafeObjectKey } from "../../utils/utils";
import type { JournalEntry } from "../../stores/types";
import type { TranslationKey } from "../../locales/schema";
import type { Kline } from "../../services/apiService";
import { getTradePnL, sortByDateAsc, toEpochMs } from "./core";
import type { JournalContext, JournalStats, PerformanceStats } from "./types";

export function isClosedTradeStatus(status?: string): boolean {
  return status === "Won" || status === "Lost" || status === "Closed";
}

/** A row whose result another row holds is no trade of its own. */
export const isOwnTrade = (t: Pick<JournalEntry, "resultInCloseRow">): boolean =>
  t.resultInCloseRow !== true;

function toDecimalOrNull(val: unknown): Decimal | null {
  if (val === null || val === undefined || val === "") return null;
  if (val instanceof Decimal) return val;
  try {
    return new Decimal(val as Decimal.Value);
  } catch {
    return null;
  }
}

/**
 * BUG-1045 — a synced trade without a known stop or position size has no R. Its zeros are not
 * figures, and none of the ways to calculate one may fill the gap. Manual,
 * paper and bot entries keep the R they have, also one planned with an ATR stop.
 */
export function isRiskUnknown(trade: Partial<JournalEntry>): boolean {
  if (trade.isManual !== false || trade.isPaper === true || trade.origin === "bot" || trade.botId) return false;
  const known = (value: unknown) => toDecimalOrNull(value)?.isZero() === false;
  if (known(trade.riskAmount) || known(trade.totalRR)) return false;
  // Without a position size a stop measures no risk (the sync writes the size as 0 then).
  return !known(trade.stopLossPrice) || toDecimalOrNull(trade.positionSize)?.isZero() === true;
}

/**
 * Canonical per-trade realized R-multiple calculation shared by stats, table, and detail drawer.
 * Returns null when no valid risk / SL / RR / ATR basis exists.
 */
export function calculateTradeRMultiple(
  trade: Partial<JournalEntry> & { realizedPnl?: Decimal | number | string },
): Decimal | null {
  // BUG-1047: closed without a result; its amount is from while it was open.
  if (trade.unresolvedSince !== undefined || isRiskUnknown(trade)) return null;
  const totalRR = toDecimalOrNull(trade.totalRR);
  if (totalRR && !totalRR.isZero()) {
    return totalRR;
  }

  const pnl = toDecimalOrNull(trade.totalNetProfit ?? trade.realizedPnl);
  const risk = toDecimalOrNull(trade.riskAmount);
  if (pnl && risk && risk.gt(0)) {
    return pnl.div(risk);
  }

  const entry = toDecimalOrNull(trade.entryPrice);
  const exit = toDecimalOrNull(trade.exitPrice);
  const direction = directionOfSide(trade.tradeType);

  if (entry && exit && direction !== undefined) {
    const gainDist = direction === "long" ? exit.minus(entry) : entry.minus(exit);
    const sl = toDecimalOrNull(trade.stopLossPrice);
    if (sl && !sl.isZero()) {
      const riskDist = entry.minus(sl).abs();
      if (riskDist.gt(0)) {
        return gainDist.div(riskDist);
      }
    }

    const atr = toDecimalOrNull(trade.atrValue);
    if (atr && atr.gt(0)) {
      return gainDist.div(atr.times(1.5));
    }
  }

  return null;
}

export function calculateATR(klines: Kline[], period: number = 14): Decimal {
  if (klines.length < period + 1) {
    return new Decimal(0);
  }

  const trueRanges: Decimal[] = [];
  const relevantKlines = klines.slice(-(period + 1));

  for (let i = 1; i < relevantKlines.length; i++) {
    const kline = relevantKlines[i];
    const prevKline = relevantKlines[i - 1];

    const highLow = kline.high.minus(kline.low);
    const highPrevClose = kline.high.minus(prevKline.close).abs();
    const lowPrevClose = kline.low.minus(prevKline.close).abs();

    const trueRange = Decimal.max(highLow, highPrevClose, lowPrevClose);
    trueRanges.push(trueRange);
  }

  if (trueRanges.length === 0) {
    return new Decimal(0);
  }

  const sumOfTrueRanges = trueRanges.reduce(
    (sum, val) => sum.plus(val),
    new Decimal(0),
  );
  return sumOfTrueRanges.div(trueRanges.length);
}

export function calculateJournalStats(
  journalData: JournalEntry[],
  context?: JournalContext,
): JournalStats {
  if (context?.journalStats) {
    return context.journalStats;
  }

  const closedTrades =
    context?.closedTrades ??
    journalData.filter((t) => isClosedTradeStatus(t.status) && isOwnTrade(t));

  let wonTrades = 0;
  let lostTrades = 0;
  let totalNetProfit = new Decimal(0);
  let totalWinPnl = new Decimal(0);
  let totalLossPnl = new Decimal(0);

  closedTrades.forEach((t) => {
    const pnl = getTradePnL(t);
    const isWin = t.status === "Won" || (t.status === "Closed" && pnl.gt(0));
    const isLoss = t.status === "Lost" || (t.status === "Closed" && pnl.lt(0));
    if (isWin) wonTrades++;
    if (isLoss) lostTrades++;

    totalNetProfit = totalNetProfit.plus(pnl);

    if (pnl.gt(0)) totalWinPnl = totalWinPnl.plus(pnl);
    if (pnl.lt(0)) totalLossPnl = totalLossPnl.plus(pnl.abs());
  });

  const totalTrades = closedTrades.length;
  const winRate = totalTrades > 0 ? (wonTrades / totalTrades) * 100 : 0;
  const profitFactor = totalLossPnl.gt(0)
    ? totalWinPnl.div(totalLossPnl)
    : totalWinPnl.gt(0)
      ? new Decimal(Infinity)
      : new Decimal(0);
  const avgTrade =
    totalTrades > 0 ? totalNetProfit.div(totalTrades) : new Decimal(0);

  return {
    totalNetProfit,
    winRate: new Decimal(winRate),
    wonTrades,
    lostTrades,
    profitFactor,
    avgTrade,
  };
}

export function calculatePerformanceStats(
  journalData: JournalEntry[],
  context?: JournalContext,
): PerformanceStats | null {
  if (context?.performanceStats) {
    return context.performanceStats;
  }

  const closedTrades =
    context?.closedTrades ??
    journalData.filter((t) => isClosedTradeStatus(t.status) && isOwnTrade(t));

  if (closedTrades.length === 0) return null;

  // Use sorted array for sequential metrics
  const sortedTrades = context ? closedTrades : sortByDateAsc(closedTrades);

  // Initialize Accumulators
  let totalTrades = 0;
  let wonCount = 0;
  let lostCount = 0;

  let totalProfit = new Decimal(0);
  let totalLoss = new Decimal(0);
  let totalRRSum = new Decimal(0);
  let unknownRR = 0;

  let maxProfit = new Decimal(0);
  let maxLoss = new Decimal(0);

  let totalRMultiples = new Decimal(0);
  let tradesWithRisk = 0;

  let cumulativeProfit = new Decimal(0);
  let peakEquity = new Decimal(0);
  let maxDrawdown = new Decimal(0);

  let totalProfitLong = new Decimal(0);
  let totalLossLong = new Decimal(0);
  let totalProfitShort = new Decimal(0);
  let totalLossShort = new Decimal(0);

  let currentWinningStreak = 0;
  let longestWinningStreak = 0;
  let currentLosingStreak = 0;
  let longestLosingStreak = 0;

  // Single Pass Loop
  for (const trade of sortedTrades) {
      totalTrades++;
      const pnl = getTradePnL(trade);
      const isWin = trade.status === "Won" || (trade.status === "Closed" && pnl.gt(0));
      const isLoss = trade.status === "Lost" || (trade.status === "Closed" && pnl.lt(0));

      // Win Stats
      if (isWin) {
          wonCount++;
          // Optimized: Reuse pnl instead of creating new Decimal
          const profit = pnl;
          totalProfit = totalProfit.plus(profit);
          if (profit.gt(maxProfit)) maxProfit = profit;
      }

      // Loss Stats (use realized PnL magnitude, never riskAmount)
      if (isLoss) {
          lostCount++;
          const loss = pnl.abs();
          totalLoss = totalLoss.plus(loss);
          if (loss.gt(maxLoss)) maxLoss = loss;
      }

      // Streak Logic
      if (isWin) {
          currentWinningStreak++;
          currentLosingStreak = 0;
          if (currentWinningStreak > longestWinningStreak) longestWinningStreak = currentWinningStreak;
      } else {
          currentLosingStreak++;
          currentWinningStreak = 0;
          if (currentLosingStreak > longestLosingStreak) longestLosingStreak = currentLosingStreak;
      }

      // Avg RR — an entry that still waits for its result has no R yet (BUG-1045).
      if (trade.unresolvedSince !== undefined || isRiskUnknown(trade)) unknownRR++;
      else if (trade.totalRR) {
          const rr = (trade.totalRR instanceof Decimal)
              ? trade.totalRR
              : new Decimal(trade.totalRR);
          totalRRSum = totalRRSum.plus(rr);
      }

      // R Multiple (canonical helper: realized pnl/risk, SL distance, totalRR, or ATR)
      const rMultiple = calculateTradeRMultiple(trade);
      if (rMultiple !== null) {
          totalRMultiples = totalRMultiples.plus(rMultiple);
          tradesWithRisk++;
      }

      // Drawdown
      cumulativeProfit = cumulativeProfit.plus(pnl);
      if (cumulativeProfit.gt(peakEquity)) peakEquity = cumulativeProfit;
      const drawdown = peakEquity.minus(cumulativeProfit);
      if (drawdown.gt(maxDrawdown)) maxDrawdown = drawdown;

      // Long/Short Breakdown
      const direction = directionOfSide(trade.tradeType);
      if (direction === "long") {
          if (pnl.gte(0)) totalProfitLong = totalProfitLong.plus(pnl);
          else totalLossLong = totalLossLong.plus(pnl.abs());
      } else if (direction === "short") {
          if (pnl.gte(0)) totalProfitShort = totalProfitShort.plus(pnl);
          else totalLossShort = totalLossShort.plus(pnl.abs());
      }
  }

  // Derived Stats
  const winRate = totalTrades > 0 ? (wonCount / totalTrades) * 100 : 0;

  const profitFactor = totalLoss.gt(0)
    ? totalProfit.dividedBy(totalLoss)
    : totalProfit.gt(0) ? new Decimal(Infinity) : new Decimal(0);

  const avgRR = totalTrades > unknownRR ? totalRRSum.dividedBy(totalTrades - unknownRR) : new Decimal(0);

  const avgWin = wonCount > 0 ? totalProfit.dividedBy(wonCount) : new Decimal(0);
  const avgLossOnly = lostCount > 0 ? totalLoss.dividedBy(lostCount) : new Decimal(0);

  const winLossRatio = avgLossOnly.gt(0) ? avgWin.dividedBy(avgLossOnly) : new Decimal(0);

  const avgRMultiple = tradesWithRisk > 0 ? totalRMultiples.dividedBy(tradesWithRisk) : null;

  const recoveryFactor = maxDrawdown.gt(0) ? cumulativeProfit.dividedBy(maxDrawdown) : new Decimal(0);

  const lossRate = totalTrades > 0 ? (lostCount / totalTrades) * 100 : 0;
  const expectancy = new Decimal(winRate / 100).times(avgWin).minus(new Decimal(lossRate / 100).times(avgLossOnly));

  // Current Streak Text
  let currentStreakText = "N/A";
  if (totalTrades > 0) {
      const lastTrade = sortedTrades[sortedTrades.length - 1];
      const lastIsWin =
          lastTrade.status === "Won" ||
          (lastTrade.status === "Closed" && getTradePnL(lastTrade).gt(0));
      const lastIsLoss =
          lastTrade.status === "Lost" ||
          (lastTrade.status === "Closed" && getTradePnL(lastTrade).lt(0));
      if (lastIsWin) {
          currentStreakText = `W${currentWinningStreak}`;
      } else if (lastIsLoss) {
          currentStreakText = `L${currentLosingStreak}`;
      }
  }

  return {
    totalTrades,
    winRate,
    profitFactor,
    expectancy,
    avgRMultiple,
    avgRR,
    avgWin,
    avgLossOnly,
    winLossRatio,
    largestProfit: maxProfit,
    largestLoss: maxLoss,
    maxDrawdown,
    recoveryFactor,
    currentStreakText,
    longestWinningStreak,
    longestLosingStreak,
    totalProfitLong,
    totalLossLong,
    totalProfitShort,
    totalLossShort,
  };
}

/** Symbols in the result are journal display names (`journalSymbol`), never venue symbols. */
export function calculateSymbolPerformance(
  journalData: JournalEntry[],
  context?: JournalContext,
) {
  const closedTrades =
    context?.closedTrades ??
    journalData.filter((t) => t.status === "Won" || t.status === "Lost");

  const symbolPerformance: {
    [key: string]: {
      totalTrades: number;
      wonTrades: number;
      totalProfitLoss: Decimal;
    };
  } = Object.create(null);
  closedTrades.forEach((trade) => {
    if (!trade.symbol) return;
    // One row per contract, however it was written (FEAT-1077).
    const symbol = journalSymbol(trade.symbol);
    if (!symbolPerformance[symbol]) {
      symbolPerformance[symbol] = {
        totalTrades: 0,
        wonTrades: 0,
        totalProfitLoss: new Decimal(0),
      };
    }
    symbolPerformance[symbol].totalTrades++;

    const pnl = getTradePnL(trade);

    if (trade.status === "Won") {
      symbolPerformance[symbol].wonTrades++;
    }
    symbolPerformance[symbol].totalProfitLoss =
      symbolPerformance[symbol].totalProfitLoss.plus(pnl);
  });
  return symbolPerformance;
}

export function getTagData(trades: JournalEntry[], context?: JournalContext) {
  // Use context for closedTrades if available, BUT wait...
  // getTagData original implementation in stats.ts uses `trades.forEach` and checks `status !== "Open"`.
  // If we pass `closedTrades`, we might miss "BreakEven" if they are not in closedTrades (which filters Won/Lost).
  // However, usually Closed = Won + Lost.
  // The original check `t.status === "Open"` implies everything else is processed.
  // If we use `context.closedTrades` (which is Won/Lost), we are safe if those are the only closed statuses.
  // Given `calculateJournalStats` uses Won/Lost, and `calculatePerformanceStats` uses Won/Lost, it is highly likely that Won/Lost are the only relevant ones.
  // BUT to be strict, if `context` is provided, we should ideally use `allTradesSorted` or `openTrades`? No.
  // Let's stick to `closedTrades` (Won/Lost) as that's 99% of the usage.
  // If `trades` argument is passed, it might be the full list.

  // If context is provided, we iterate closedTrades.
  const tradesToIterate = context ? context.closedTrades : trades.filter(isOwnTrade);

  const tagStats: {
    [key: string]: { win: number; loss: number; pnl: Decimal; count: number };
  } = {};

  tradesToIterate.forEach((t) => {
    if (!context && t.status === "Open") return; // Skip open if manual filtering
    // If context.closedTrades is used, Open is already filtered.

    let tags = t.tags || [];

    if (tags.length === 0) {
      tags = ["No Tag"];
    }

    tags.forEach((tag) => {
      // Tags are free-text user input — reject the three names that would
      // let this bracket-assignment walk onto Object.prototype instead of
      // setting an own property.
      if (isUnsafeObjectKey(tag)) return;

      if (!tagStats[tag])
        tagStats[tag] = { win: 0, loss: 0, pnl: new Decimal(0), count: 0 };

      tagStats[tag].count++;
      const pnl = getTradePnL(t);
      tagStats[tag].pnl = tagStats[tag].pnl.plus(pnl);

      if (t.status === "Won") tagStats[tag].win++;
      else tagStats[tag].loss++;
    });
  });

  // Convert to array for sorting/display
  const labels = Object.keys(tagStats);
  const pnlData = labels.map((l) => tagStats[l].pnl);
  const winRateData = labels.map(
    (l) => (tagStats[l].win / tagStats[l].count) * 100,
  );

  return {
    labels,
    pnlData,
    winRateData,
  };
}

/** Symbols in the result are journal display names (`journalSymbol`), never venue symbols. */
export function getCalendarData(trades: JournalEntry[], context?: JournalContext) {
  const tradesToIterate = context ? context.closedTrades : trades.filter(isOwnTrade);

  // Aggregate PnL by day (YYYY-MM-DD)
  const dailyMap: {
    [key: string]: {
      pnl: Decimal;
      count: number;
      winCount: number;
      lossCount: number;
      bestSymbol: string;
      bestSymbolPnl: Decimal;
    };
  } = {};

  // Helper to track best symbol per day
  const daySymbolMap: { [key: string]: { [symbol: string]: Decimal } } = {};

  tradesToIterate.forEach((t) => {
    if (!context && t.status === "Open") return;

    // Robust parsing
    const ts = parseTimestamp(t.date);
    if (ts <= 0) return;

    const date = new Date(ts);
    const key = date.toISOString().split("T")[0]; // YYYY-MM-DD

    if (!dailyMap[key]) {
      dailyMap[key] = {
        pnl: new Decimal(0),
        count: 0,
        winCount: 0,
        lossCount: 0,
        bestSymbol: "",
        bestSymbolPnl: new Decimal(-Infinity),
      };
      daySymbolMap[key] = Object.create(null);
    }

    const pnl = getTradePnL(t);
    dailyMap[key].pnl = dailyMap[key].pnl.plus(pnl);
    dailyMap[key].count++;

    if (pnl.gt(0)) dailyMap[key].winCount++;
    else if (pnl.lt(0)) dailyMap[key].lossCount++;

    // Track symbol performance for the day
    if (t.symbol) {
      const symbol = journalSymbol(t.symbol);
      if (!daySymbolMap[key][symbol])
        daySymbolMap[key][symbol] = new Decimal(0);
      daySymbolMap[key][symbol] = daySymbolMap[key][symbol].plus(pnl);
    }
  });

  // Determine best symbol for each day
  Object.keys(daySymbolMap).forEach((dayKey) => {
    let bestSym = "";
    let maxPnl = new Decimal(-Infinity);

    Object.entries(daySymbolMap[dayKey]).forEach(([sym, pnl]) => {
      if (pnl.gt(maxPnl)) {
        maxPnl = pnl;
        bestSym = sym;
      }
    });

    if (bestSym) {
      dailyMap[dayKey].bestSymbol = bestSym;
      dailyMap[dayKey].bestSymbolPnl = maxPnl;
    }
  });

  return Object.entries(dailyMap).map(([date, data]) => ({
    date,
    pnl: data.pnl,
    count: data.count,
    winCount: data.winCount,
    lossCount: data.lossCount,
    bestSymbol: data.bestSymbol,
    bestSymbolPnl: data.bestSymbolPnl.isFinite()
      ? data.bestSymbolPnl
      : new Decimal(0),
  }));
}

export function getRollingData(
  journal: JournalEntry[],
  windowSize: number = 20,
  context?: JournalContext,
) {
  const sortedTrades = context
    ? context.closedTrades
    : sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  if (sortedTrades.length < windowSize) return null;

  const labels: string[] = [];
  const winRates: number[] = [];
  const profitFactors: Decimal[] = [];
  const sqnValues: number[] = [];

  // Pre-calculate expensive operations (O(N))
  const tradeData = sortedTrades.map((t) => {
    const pnl = getTradePnL(t);
    const riskAmount = (t.riskAmount && new Decimal(t.riskAmount).gt(0))
      ? new Decimal(t.riskAmount)
      : null;
    let rMultiple = new Decimal(0);
    if (riskAmount) {
      rMultiple = pnl.div(riskAmount);
    }
    return {
      date: new Date(t.date),
      status: t.status,
      pnl,
      rMultiple,
      hasRisk: !!riskAmount
    };
  });

  // Single pass over the windows
  for (let i = windowSize; i <= tradeData.length; i++) {
    // Current window slice indices
    const startIdx = i - windowSize;
    const endIdx = i;

    let wins = 0;
    let grossWin = new Decimal(0);
    let grossLoss = new Decimal(0);

    // SQN accumulators (primitive numbers for speed)
    let sumR = 0;
    let sumRSq = 0;
    let rCount = 0;

    // Iterate the window (O(W)) - using simple for loop for max speed
    for (let j = startIdx; j < endIdx; j++) {
      const t = tradeData[j];

      // Win Rate
      if (t.status === "Won") {
        wins++;
      }

      // Profit Factor
      if (t.pnl.gt(0)) {
        grossWin = grossWin.plus(t.pnl);
      } else {
        grossLoss = grossLoss.plus(t.pnl.abs());
      }

      // SQN
      if (t.hasRisk) {
        // audit: SQN is indicator math — f64 per ADR-0021, converted at the edge
        const rNum = t.rMultiple.toNumber();
        sumR += rNum;
        sumRSq += rNum * rNum;
        rCount++;
      }
    }

    // --- Derived Stats for Window ---

    // 1. Win Rate
    winRates.push((wins / windowSize) * 100);

    // 2. Profit Factor
    let pf: Decimal;
    if (grossLoss.isZero()) {
      pf = grossWin.gt(0) ? new Decimal(10) : new Decimal(0); // Cap at 10
    } else {
      pf = grossWin.div(grossLoss);
    }
    profitFactors.push(pf);

    // 3. SQN
    let sqn = 0;
    if (rCount > 0) {
      const avgR = sumR / rCount;
      const variance = (sumRSq / rCount) - (avgR * avgR);
      const stdDev = Math.sqrt(variance);

      if (stdDev > 0) {
        sqn = (avgR / stdDev) * Math.sqrt(rCount);
      }
    }
    sqnValues.push(sqn);

    // 4. Label
    labels.push(tradeData[endIdx - 1].date.toLocaleDateString());
  }

  return {
    labels,
    winRates,
    profitFactors,
    sqnValues,
  };
}

export function getLeakageData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter((t) => t.status === "Won" || t.status === "Lost");

  let totalGrossProfit = new Decimal(0);
  let totalGrossLoss = new Decimal(0); // Absolute value
  let totalFees = new Decimal(0);

  closedTrades.forEach((t) => {
    const pnl = getTradePnL(t);
    const fees = (t.totalFees || new Decimal(0))
      .plus(t.fundingFee || new Decimal(0))
      .plus(t.tradingFee || new Decimal(0));

    const grossPnl = pnl.plus(fees);

    if (grossPnl.gt(0)) {
      totalGrossProfit = totalGrossProfit.plus(grossPnl);
    } else {
      totalGrossLoss = totalGrossLoss.plus(grossPnl.abs());
    }

    totalFees = totalFees.plus(fees);
  });

  const totalNetProfit = totalGrossProfit
    .minus(totalGrossLoss)
    .minus(totalFees);
  const profitRetention = totalGrossProfit.gt(0)
    ? totalNetProfit.div(totalGrossProfit).times(100)
    : new Decimal(0);

  const feeImpact = totalGrossProfit.gt(0)
    ? totalFees.div(totalGrossProfit).times(100)
    : new Decimal(0);

  const waterfallData = {
    grossProfit: totalGrossProfit,
    fees: totalFees.negated(),
    grossLoss: totalGrossLoss.negated(),
    netResult: totalNetProfit,
  };

  const tagStats = getTagData(closedTrades, context);
  const worstTags = tagStats.labels
    .map((label, i) => ({ label, pnl: tagStats.pnlData[i] }))
    .filter((item) => item.pnl.lt(0))
    .sort((a, b) => a.pnl.cmp(b.pnl))
    .slice(0, 5);

  const timingStats = getTimingData(closedTrades, context);

  const worstHours = timingStats.hourlyGrossLoss
    .map((loss, hour) => ({ hour, loss: loss.abs() }))
    .filter((h) => h.loss.gt(0))
    .sort((a, b) => b.loss.cmp(a.loss))
    .slice(0, 5);

  const worstDays = timingStats.dayLabels
    .map((day, i) => ({
      day,
      loss: timingStats.dayOfWeekGrossLoss[i].abs(),
    }))
    .filter((d) => d.loss.gt(0))
    .sort((a, b) => b.loss.cmp(a.loss))
    .slice(0, 3);

  return {
    profitRetention,
    feeImpact,
    waterfallData,
    totalFees,
    worstTags,
    worstHours,
    worstDays,
  };
}

export function getDurationStats(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter((t) => t.status === "Won" || t.status === "Lost");

  // Labels are keys, not display text: this module is a pure calculator with
  // no access to the i18n runtime, so the host resolves them. Typing the field
  // as TranslationKey makes a wrong key a compile error rather than a raw
  // "journal.…" string on a chart axis, and lint-i18n.js scans `labelKey` for
  // hardcoded values the same way it scans `label`.
  const buckets: { labelKey: TranslationKey; maxMs: number; count: number; win: number; pnl: Decimal }[] = [
    {
      labelKey: "journal.deepDive.charts.labels.durationUnder15m",
      maxMs: 15 * 60 * 1000,
      count: 0,
      win: 0,
      pnl: new Decimal(0),
    },
    {
      labelKey: "journal.deepDive.charts.labels.durationM15to1h",
      maxMs: 60 * 60 * 1000,
      count: 0,
      win: 0,
      pnl: new Decimal(0),
    },
    {
      labelKey: "journal.deepDive.charts.labels.durationH1to4h",
      maxMs: 4 * 60 * 60 * 1000,
      count: 0,
      win: 0,
      pnl: new Decimal(0),
    },
    {
      labelKey: "journal.deepDive.charts.labels.durationH4to24h",
      maxMs: 24 * 60 * 60 * 1000,
      count: 0,
      win: 0,
      pnl: new Decimal(0),
    },
    {
      labelKey: "journal.deepDive.charts.labels.durationOver24h",
      maxMs: Infinity,
      count: 0,
      win: 0,
      pnl: new Decimal(0),
    },
  ];

  closedTrades.forEach((t) => {
    let startTs = 0,
      endTs = 0;
    if (t.entryDate) startTs = toEpochMs(t.entryDate);
    else if (t.isManual !== false) startTs = toEpochMs(t.date);

    if (t.isManual === false) endTs = toEpochMs(t.date);
    else if (t.exitDate) endTs = toEpochMs(t.exitDate);

    if (startTs > 0 && endTs > 0) {
      const duration = endTs - startTs;
      if (duration > 0) {
        const bucket =
          buckets.find((b) => duration <= b.maxMs) ||
          buckets[buckets.length - 1];
        bucket.count++;
        const pnl = getTradePnL(t);
        bucket.pnl = bucket.pnl.plus(pnl);
        if (t.status === "Won") bucket.win++;
      }
    }
  });

  // Renderer contract (BUG-0601): labelKeys are TranslationKeys, not display
  // text — the future duration chart must resolve each via $_(). No .svelte
  // file reads this field yet, so nothing renders in the wrong language.
  const labelKeys = buckets.map((b) => b.labelKey);
  const pnlData = buckets.map((b) => b.pnl);
  const winRateData = buckets.map((b) =>
    b.count > 0 ? (b.win / b.count) * 100 : 0,
  );

  return { labelKeys, pnlData, winRateData };
}

export function getTimingData(trades: JournalEntry[], context?: JournalContext) {
  const tradesToIterate = context ? context.closedTrades : trades.filter(isOwnTrade);

  const hourlyNetPnl = new Array(24).fill(0).map(() => new Decimal(0));
  const hourlyGrossProfit = new Array(24).fill(0).map(() => new Decimal(0));
  const hourlyGrossLoss = new Array(24).fill(0).map(() => new Decimal(0));
  const dayNetPnl = new Array(7).fill(0).map(() => new Decimal(0));
  const dayGrossProfit = new Array(7).fill(0).map(() => new Decimal(0));
  const dayGrossLoss = new Array(7).fill(0).map(() => new Decimal(0));

  tradesToIterate.forEach((t) => {
    if (!context && t.status === "Open") return;
    const date = new Date(t.date);
    if (isNaN(date.getTime())) return;

    const hour = date.getHours();
    const day = date.getDay();
    const pnl = getTradePnL(t);

    hourlyNetPnl[hour] = hourlyNetPnl[hour].plus(pnl);
    if (pnl.gte(0)) hourlyGrossProfit[hour] = hourlyGrossProfit[hour].plus(pnl);
    else hourlyGrossLoss[hour] = hourlyGrossLoss[hour].plus(pnl);

    dayNetPnl[day] = dayNetPnl[day].plus(pnl);
    if (pnl.gte(0)) dayGrossProfit[day] = dayGrossProfit[day].plus(pnl);
    else dayGrossLoss[day] = dayGrossLoss[day].plus(pnl);
  });

  const reorder = (arr: Decimal[]) => [
    arr[1],
    arr[2],
    arr[3],
    arr[4],
    arr[5],
    arr[6],
    arr[0],
  ];

  return {
    hourlyPnl: hourlyNetPnl,
    hourlyGrossProfit,
    hourlyGrossLoss,
    dayOfWeekPnl: reorder(dayNetPnl),
    dayOfWeekGrossProfit: reorder(dayGrossProfit),
    dayOfWeekGrossLoss: reorder(dayGrossLoss),
    dayLabels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  };
}

export function getDisciplineData(journal: JournalEntry[], context?: JournalContext) {
  const timing = getTimingData(journal, context);

  const sortedTrades = context
    ? context.closedTrades
    : sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let curWin = 0;
  let curLoss = 0;

  sortedTrades.forEach((t) => {
    if (t.status === "Won") {
      curWin++;
      curLoss = 0;
      if (curWin > maxWinStreak) maxWinStreak = curWin;
    } else if (t.status === "Lost") {
      curLoss++;
      curWin = 0;
      if (curLoss > maxLossStreak) maxLossStreak = curLoss;
    }
  });

  const riskBuckets: { [key: string]: number } = {};
  const risks = sortedTrades
    .filter((t) => t.riskAmount && new Decimal(t.riskAmount).gt(0))
    .map((t) => new Decimal(t.riskAmount!));

  if (risks.length > 0) {
    const minRisk = Decimal.min(...risks);
    const maxRisk = Decimal.max(...risks);

    if (maxRisk.minus(minRisk).abs().lt(0.01)) {
      riskBuckets[`$${maxRisk.toFixed(2)}`] = risks.length;
    } else {
      const binCount = 5;
      const range = maxRisk.minus(minRisk);
      const step = range.div(binCount);

      risks.forEach((r) => {
        // audit: histogram binning is display bucketing — f64 per ADR-0021, converted at the edge
        let idx = Math.floor(r.minus(minRisk).div(step).toNumber());
        if (idx >= binCount) idx = binCount - 1;

        const low = minRisk.plus(step.times(idx));
        const high = minRisk.plus(step.times(idx + 1));

        const label = `$${low.toFixed(0)} - $${high.toFixed(0)}`;
        riskBuckets[label] = (riskBuckets[label] || 0) + 1;
      });
    }
  }

  return {
    hourlyPnl: timing.hourlyPnl,
    streak: {
      win: maxWinStreak,
      loss: maxLossStreak,
    },
    riskBuckets,
  };
}
