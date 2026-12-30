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
import { CONSTANTS } from "../constants";
import type { JournalEntry } from "../../stores/types";
import { isUnsafeObjectKey } from "../../utils/utils";
import { getTradePnL, sortByDateAsc, toEpochMs } from "./core";
import { directionOfSide } from "../tradeDirection";
import {
  calculateJournalStats,
  calculatePerformanceStats,
  getTagData,
  isOwnTrade,
  getDisciplineData as getDisciplineStats, isRiskUnknown } from "./stats";
import type { JournalContext } from "./types";

// Re-export getDisciplineData from stats for consumers who expect it here, or use the alias
export const getDisciplineData = getDisciplineStats;

export function getPerformanceData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  // 1. Equity Curve
  let cumulative = new Decimal(0);
  const equityCurve = closedTrades.map((t) => {
    const pnl = getTradePnL(t);
    cumulative = cumulative.plus(pnl);
    // chart edge (f64 per ADR-0021): LineChart takes numbers
    return { x: t.date, y: cumulative.toNumber() };
  });

  // 2. Drawdown Series
  let peak = new Decimal(0);
  let currentDrawdown = new Decimal(0);
  let runningPnl = new Decimal(0);
  const drawdownSeries = closedTrades.map((t) => {
    const pnl = getTradePnL(t);
    runningPnl = runningPnl.plus(pnl);
    if (runningPnl.gt(peak)) peak = runningPnl;
    currentDrawdown = runningPnl.minus(peak); // Should be negative or zero
    // chart edge (f64 per ADR-0021)
    return { x: t.date, y: currentDrawdown.toNumber() };
  });

  // 3. Monthly Stats
  const monthlyStats: { [key: string]: Decimal } = {};
  closedTrades.forEach((t) => {
    const date = new Date(t.date);
    const monthKey = `${date.getFullYear()}-${String(
      date.getMonth() + 1,
    ).padStart(2, "0")}`;
    const pnl = getTradePnL(t);
    monthlyStats[monthKey] = (monthlyStats[monthKey] || new Decimal(0)).plus(
      pnl,
    );
  });
  const monthlyLabels = Object.keys(monthlyStats).sort();
  // chart edge (f64 per ADR-0021)
  const monthlyData = monthlyLabels.map((k) => monthlyStats[k].toNumber());

  return { equityCurve, drawdownSeries, monthlyLabels, monthlyData };
}

export function getQualityData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  // 1. Win/Loss Distribution (Old) - Keep for backward compatibility if needed
  let won = 0;
  let lost = 0;

  // 1b. Enhanced 6-Segment Distribution
  let winLong = 0,
    winShort = 0,
    lossLong = 0,
    lossShort = 0,
    beLong = 0,
    beShort = 0;

  // Detailed Stats calculation vars
  let totalWin = new Decimal(0);
  let totalLoss = new Decimal(0); // Absolute value
  let countWin = 0;
  let countLoss = 0;

  let countLong = 0;
  let countLongWin = 0;
  let countShort = 0;
  let countShortWin = 0;

  // 2. R-Multiple Buckets Initialization
  const buckets: { [key: string]: number } = {
    "<-1R": 0,
    "-1R to 0R": 0,
    "0R to 1R": 0,
    "1R to 2R": 0,
    "2R to 3R": 0,
    ">3R": 0,
  };

  // 3. Cumulative R Curve Initialization
  let cumulativeR = new Decimal(0);
  const cumulativeRCurve: { x: string; y: number }[] = [];

  closedTrades.forEach((t) => {
    if (t.status === "Won") won++;
    else if (t.status === "Lost") lost++;

    const pnl = getTradePnL(t);
    const direction = directionOfSide(t.tradeType);
    const isLong = direction === CONSTANTS.TRADE_TYPE_LONG;
    const isShort = direction === CONSTANTS.TRADE_TYPE_SHORT;

    // Stats Aggregation
    if (isLong) {
      countLong++;
      if (pnl.gt(0)) countLongWin++;
    } else if (isShort) {
      countShort++;
      if (pnl.gt(0)) countShortWin++;
    }

    if (pnl.gt(0)) {
      totalWin = totalWin.plus(pnl);
      countWin++;
    } else if (pnl.lt(0)) {
      totalLoss = totalLoss.plus(pnl.abs());
      countLoss++;
    }

    // Segment Logic
    if (pnl.gt(0)) {
      if (isLong) winLong++;
      else if (isShort) winShort++;
    } else if (pnl.lt(0)) {
      if (isLong) lossLong++;
      else if (isShort) lossShort++;
    } else {
      // Break Even (PnL == 0)
      if (isLong) beLong++;
      else if (isShort) beShort++;
    }

    // R-Multiple Logic & Cumulative R
    let rDec = new Decimal(0);
    if (t.riskAmount && new Decimal(t.riskAmount).gt(0)) {
      rDec = pnl.div(t.riskAmount);
      // audit: R-multiple bucketing is dimensionless ratio logic, not money
      const rVal = rDec.toNumber();

      // Bucket Logic
      if (rVal < -1) buckets["<-1R"]++;
      else if (rVal < 0) buckets["-1R to 0R"]++;
      else if (rVal < 1) buckets["0R to 1R"]++;
      else if (rVal < 2) buckets["1R to 2R"]++;
      else if (rVal < 3) buckets["2R to 3R"]++;
      else buckets[">3R"]++;
    }

    cumulativeR = cumulativeR.plus(rDec);
    // chart edge (f64 per ADR-0021)
    cumulativeRCurve.push({ x: t.date, y: cumulativeR.toNumber() });
  });

  const winLossData = [won, lost];

  const sixSegmentData = [
    winLong,
    winShort,
    lossLong,
    lossShort,
    beLong,
    beShort,
  ];

  // Detailed Stats
  const avgWin = countWin > 0 ? totalWin.div(countWin) : new Decimal(0);
  const avgLoss = countLoss > 0 ? totalLoss.div(countLoss) : new Decimal(0);
  const profitFactor = totalLoss.gt(0)
    ? totalWin.div(totalLoss)
    : totalWin.gt(0)
      ? new Decimal(Infinity)
      : new Decimal(0);

  const winRate = closedTrades.length > 0 ? countWin / closedTrades.length : 0;
  const lossRate =
    closedTrades.length > 0 ? countLoss / closedTrades.length : 0;
  const expectancy = avgWin.times(winRate).minus(avgLoss.times(lossRate));

  const winRateLong = countLong > 0 ? (countLongWin / countLong) * 100 : 0;
  const winRateShort = countShort > 0 ? (countShortWin / countShort) * 100 : 0;

  const detailedStats = {
    profitFactor,
    avgWin,
    avgLoss,
    expectancy,
    winRateLong,
    winRateShort,
  };

  // 4. KPI
  const stats = calculateJournalStats(journal, context);

  return {
    winLossData,
    sixSegmentData,
    detailedStats,
    rHistogram: buckets,
    cumulativeRCurve,
    stats,
  };
}

/** Symbols in the result are journal display names (`journalSymbol`), never venue symbols. */
export function getDirectionData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );

  // 1. Long vs Short
  let longPnl = new Decimal(0);
  let shortPnl = new Decimal(0);
  closedTrades.forEach((t) => {
    const pnl = getTradePnL(t);
    const direction = directionOfSide(t.tradeType);
    if (direction === CONSTANTS.TRADE_TYPE_LONG) longPnl = longPnl.plus(pnl);
    else if (direction === CONSTANTS.TRADE_TYPE_SHORT) shortPnl = shortPnl.plus(pnl);
  });

  // 2. Symbol Performance (Top 5 / Bottom 5)
  // Symbols come from imported files; an object without a prototype has no
  // inherited "toString" to trip over.
  const symbolMap: { [key: string]: Decimal } = Object.create(null);
  closedTrades.forEach((t) => {
    const pnl = getTradePnL(t);
    const symbol = journalSymbol(t.symbol);
    symbolMap[symbol] = (symbolMap[symbol] || new Decimal(0)).plus(pnl);
  });

  const sortedSymbols = Object.entries(symbolMap).sort((a, b) =>
    b[1].cmp(a[1]),
  );
  const topSymbols = sortedSymbols.slice(0, 5);
  const bottomSymbols = sortedSymbols.slice(-5).reverse(); // Worst first

  // 3. Direction Evolution (Cumulative PnL)
  let cumLong = new Decimal(0);
  let cumShort = new Decimal(0);
  const longCurve: { x: string; y: number }[] = [];
  const shortCurve: { x: string; y: number }[] = [];

  // Sort trades by date for evolution
  const sortedByDate = context ? closedTrades : sortByDateAsc(closedTrades);

  sortedByDate.forEach((t) => {
    const pnl = getTradePnL(t);
    const direction = directionOfSide(t.tradeType);
    if (direction === CONSTANTS.TRADE_TYPE_LONG) {
      cumLong = cumLong.plus(pnl);
    } else if (direction === CONSTANTS.TRADE_TYPE_SHORT) {
      cumShort = cumShort.plus(pnl);
    }
    longCurve.push({ x: t.date, y: cumLong.toNumber() }); // chart edge (f64 per ADR-0021)
    shortCurve.push({ x: t.date, y: cumShort.toNumber() }); // chart edge (f64 per ADR-0021)
  });

  return {
    longPnl,
    shortPnl,
    topSymbols: {
      labels: topSymbols.map((s) => s[0]),
      data: topSymbols.map((s) => s[1]),
    },
    bottomSymbols: {
      labels: bottomSymbols.map((s) => s[0]),
      data: bottomSymbols.map((s) => s[1]),
    },
    longCurve,
    shortCurve,
  };
}

export function getCostData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );

  // 1. Gross vs Net PnL (Total)
  let totalGross = new Decimal(0);
  let totalNet = new Decimal(0);
  let totalFees = new Decimal(0);

  closedTrades.forEach((t) => {
    const net = getTradePnL(t);
    const fees = t.totalFees || new Decimal(0);
    const funding = t.fundingFee || new Decimal(0);
    const trading = t.tradingFee || new Decimal(0);

    const totalFee = fees.plus(funding).plus(trading);

    totalNet = totalNet.plus(net);
    totalFees = totalFees.plus(totalFee);
    totalGross = totalGross.plus(net).plus(totalFee); // Gross = Net + Fees (since Net = Gross - Fees)
  });

  // 2. Cumulative Fees
  let cumFees = new Decimal(0);
  const feeCurve = (context ? closedTrades : sortByDateAsc(closedTrades))
    .map((t) => {
      const fees = t.totalFees || new Decimal(0);
      const funding = t.fundingFee || new Decimal(0);
      const trading = t.tradingFee || new Decimal(0);
      cumFees = cumFees.plus(fees).plus(funding).plus(trading);
      // chart edge (f64 per ADR-0021)
      return { x: t.date, y: cumFees.toNumber() };
    });

  // 3. Fee Structure
  let sumTrading = new Decimal(0);
  let sumFunding = new Decimal(0);
  closedTrades.forEach((t) => {
    // Fallback to fees if tradingFee is not set; a synced trade holds it in totalFees.
    sumTrading = sumTrading.plus(t.tradingFee || (t.resultIsNet === true ? t.totalFees : t.fees) || 0);
    // Received funding is no cost, so it has no slice.
    sumFunding = sumFunding.plus(Decimal.max(0, t.fundingFee || 0));
  });

  return {
    gross: totalGross,
    net: totalNet,
    feeCurve,
    feeStructure: {
      trading: sumTrading,
      funding: sumFunding,
    },
  };
}

export function getDurationData(journal: JournalEntry[], context?: JournalContext) {
  // Scatter: x = Duration (minutes), y = PnL ($)
  // This function uses ALL trades except OPEN.
  // context.closedTrades contains "Won" and "Lost".
  // If we assume Closed = Won | Lost, we can use context.
  const tradesToIterate = context ? context.closedTrades : journal.filter((t) => t.status !== "Open" && isOwnTrade(t));

  const scatterData = tradesToIterate
    .map((t) => {
      let startTs = 0;
      let endTs = 0;

      if (t.entryDate) {
        startTs = toEpochMs(t.entryDate);
      } else if (t.isManual !== false) {
        startTs = toEpochMs(t.date);
      }

      if (t.isManual === false) {
        endTs = toEpochMs(t.date);
      } else {
        if (t.exitDate) endTs = toEpochMs(t.exitDate);
      }

      if (startTs > 0 && endTs > 0 && !isNaN(startTs) && !isNaN(endTs)) {
        const diff = endTs - startTs;
        if (diff > 0) {
          const durationMinutes = diff / 1000 / 60;
          const pnl = getTradePnL(t);
          // chart edge (f64 per ADR-0021): scatter takes numbers
          const y = pnl.toNumber();
          return {
            x: durationMinutes,
            y,
            r: 6,
            l: `${journalSymbol(t.symbol)}: ${Math.round(durationMinutes)}m -> $${pnl.toFixed(2)}`,
          };
        }
      }
      return null;
    })
    .filter((d) => d !== null);

  return { scatterData };
}

/** Symbols in the result are journal display names (`journalSymbol`), never venue symbols. */
export function getAssetData(journal: JournalEntry[], context?: JournalContext) {
  const tradesToIterate = context ? context.closedTrades : journal.filter(isOwnTrade); // If context, only closed. If not, filtered inside loop.

  const symbolStats: {
    [key: string]: { win: number; loss: number; pnl: Decimal; count: number };
  } = Object.create(null);

  tradesToIterate.forEach((t) => {
    if (!context && t.status === "Open") return;
    const sym = journalSymbol(t.symbol);
    // Reject the three property names that would let this
    // bracket-assignment walk onto Object.prototype instead of setting an
    // own property.
    if (isUnsafeObjectKey(sym)) return;
    if (!symbolStats[sym])
      symbolStats[sym] = { win: 0, loss: 0, pnl: new Decimal(0), count: 0 };

    symbolStats[sym].count++;

    const pnl = getTradePnL(t);
    symbolStats[sym].pnl = symbolStats[sym].pnl.plus(pnl);

    if (t.status === "Won") symbolStats[sym].win++;
    else symbolStats[sym].loss++;
  });

  // Bubble Data: x=WinRate, y=PnL, r=Count (scaled)
  const bubbleData = Object.keys(symbolStats).map((sym) => {
    const s = symbolStats[sym];
    const winRate = s.count > 0 ? (s.win / s.count) * 100 : 0;
    return {
      x: winRate,
      // chart edge (f64 per ADR-0021)
      y: s.pnl.toNumber(),
      r: Math.min(Math.max(s.count * 2, 5), 30), // Scale radius
      l: `${sym}: ${s.count} Trades, ${(winRate ?? 0).toFixed(
        1,
      )}% Win, $${s.pnl.toFixed(2)}`, // Label for tooltip
    };
  });

  return {
    bubbleData,
  };
}

export function getRiskData(journal: JournalEntry[], context?: JournalContext) {
  // Scatter: x = Risk Amount ($), y = Realized PnL ($)
  // Context safe (Won/Lost).
  const tradesToIterate = context ? context.closedTrades : journal.filter((t) => t.status !== "Open" && isOwnTrade(t));

  const scatterData = tradesToIterate
    .filter((t) => t.riskAmount && t.riskAmount.gt(0))
    .map((t) => {
      const pnl = getTradePnL(t);
      const risk = t.riskAmount;
      // chart edge (f64 per ADR-0021): scatter takes numbers
      return {
        x: risk.toNumber(),
        y: pnl.toNumber(),
        r: 6,
        l: `${journalSymbol(t.symbol)} (${t.status}): Risk $${risk.toFixed(2)} -> PnL $${pnl.toFixed(2)}`,
      };
    });

  return {
    scatterData,
  };
}

export function getMarketData(journal: JournalEntry[], context?: JournalContext) {
  const tradesToIterate = context ? context.closedTrades : journal.filter(isOwnTrade);

  let longWin = 0,
    longTotal = 0;
  let shortWin = 0,
    shortTotal = 0;
  const leverageBuckets: { [key: string]: number } = {
    "1-5x": 0,
    "6-10x": 0,
    "11-20x": 0,
    "21-50x": 0,
    "50x+": 0,
  };

  tradesToIterate.forEach((t) => {
    if (!context && t.status === "Open") return;

    const direction = directionOfSide(t.tradeType);
    if (direction === CONSTANTS.TRADE_TYPE_LONG) {
      longTotal++;
      if (t.status === "Won") longWin++;
    } else if (direction === CONSTANTS.TRADE_TYPE_SHORT) {
      shortTotal++;
      if (t.status === "Won") shortWin++;
    }

    // audit: leverage is a config multiplier (1-50x), not money
    const lev = t.leverage ? t.leverage.toNumber() : 1;
    if (lev <= 5) leverageBuckets["1-5x"]++;
    else if (lev <= 10) leverageBuckets["6-10x"]++;
    else if (lev <= 20) leverageBuckets["11-20x"]++;
    else if (lev <= 50) leverageBuckets["21-50x"]++;
    else leverageBuckets["50x+"]++;
  });

  const longWinRate = longTotal > 0 ? (longWin / longTotal) * 100 : 0;
  const shortWinRate = shortTotal > 0 ? (shortWin / shortTotal) * 100 : 0;

  return {
    longShortWinRate: [longWinRate, shortWinRate],
    leverageDist: Object.values(leverageBuckets),
    leverageLabels: Object.keys(leverageBuckets),
  };
}

export function getPsychologyData(journal: JournalEntry[], context?: JournalContext) {
  // Streak Analysis
  const sorted = context
    ? context.closedTrades
    : sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  let currentWinStreak = 0;
  let currentLossStreak = 0;
  const winStreaks: number[] = [];
  const lossStreaks: number[] = [];

  sorted.forEach((t) => {
    if (t.status === "Won") {
      if (currentLossStreak > 0) {
        lossStreaks.push(currentLossStreak);
        currentLossStreak = 0;
      }
      currentWinStreak++;
    } else if (t.status === "Lost") {
      if (currentWinStreak > 0) {
        winStreaks.push(currentWinStreak);
        currentWinStreak = 0;
      }
      currentLossStreak++;
    }
  });
  if (currentWinStreak > 0) winStreaks.push(currentWinStreak);
  if (currentLossStreak > 0) lossStreaks.push(currentLossStreak);

  // Histogram of streaks
  const winStreakCounts: { [key: number]: number } = {};
  const lossStreakCounts: { [key: number]: number } = {};

  winStreaks.forEach(
    (s) => (winStreakCounts[s] = (winStreakCounts[s] || 0) + 1),
  );
  lossStreaks.forEach(
    (s) => (lossStreakCounts[s] = (lossStreakCounts[s] || 0) + 1),
  );

  // Prepare labels (1 to max streak)
  const maxStreak = Math.max(...winStreaks, ...lossStreaks, 0);
  const streakLabels = Array.from({ length: maxStreak }, (_, i) =>
    (i + 1).toString(),
  );

  const winStreakData = streakLabels.map(
    (l) => winStreakCounts[parseInt(l)] || 0,
  );
  const lossStreakData = streakLabels.map(
    (l) => lossStreakCounts[parseInt(l)] || 0,
  );

  return {
    winStreakData,
    lossStreakData,
    streakLabels,
  };
}

export function getTagEvolution(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    sortByDateAsc(journal.filter((t) => t.status === "Won" || t.status === "Lost"));

  // Identify Top 5 Tags by Abs PnL
  const tagStats = getTagData(closedTrades, context);
  const topTags = tagStats.labels
    .map((label, i) => ({ label, pnl: tagStats.pnlData[i].abs() }))
    .sort((a, b) => b.pnl.cmp(a.pnl))
    .slice(0, 5)
    .map((t) => t.label);

  const datasets = topTags.map((tag) => {
    let cumulative = new Decimal(0);
    const data: { x: string; y: number }[] = [];

    closedTrades.forEach((t) => {
      const tags = t.tags && t.tags.length > 0 ? t.tags : ["No Tag"];
      if (tags.includes(tag)) {
        cumulative = cumulative.plus(getTradePnL(t));
        // chart edge (f64 per ADR-0021)
        data.push({ x: t.date, y: cumulative.toNumber() });
      }
    });
    return { label: tag, data };
  });

  return { datasets };
}

export function getConfluenceData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );

  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const matrix = Array.from({ length: 7 }, (_, dayIdx) => {
    return {
      day: days[dayIdx],
      hours: Array.from({ length: 24 }, (_, hourIdx) => ({
        hour: hourIdx,
        pnl: new Decimal(0),
        count: 0,
      })),
    };
  });

  closedTrades.forEach((t) => {
    const date = new Date(t.date);
    if (isNaN(date.getTime())) return;
    const day = date.getDay(); // 0-6
    const hour = date.getHours(); // 0-23

    const pnl = getTradePnL(t);
    matrix[day].hours[hour].pnl = matrix[day].hours[hour].pnl.plus(pnl);
    matrix[day].hours[hour].count++;
  });

  // Reorder to Mon-Sun
  const reorderedMatrix = [
    matrix[1],
    matrix[2],
    matrix[3],
    matrix[4],
    matrix[5],
    matrix[6],
    matrix[0],
  ];

  return reorderedMatrix.map((row) => ({
    day: row.day,
    hours: row.hours.map((h) => ({
      hour: h.hour,
      pnl: h.pnl,
      count: h.count,
    })),
  }));
}

export function getMonteCarloData(
  journal: JournalEntry[],
  simulations: number = 100,
  horizon: number = 100,
  context?: JournalContext
) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );
  // audit: Monte Carlo resampling is stochastic indicator math — f64 per ADR-0021
  const pnlDistribution = closedTrades.map((t) => getTradePnL(t).toNumber());

  if (pnlDistribution.length < 5) return null; // Need enough data

  const paths: number[][] = [];
  const finalEquityValues: number[] = [];

  // Run Simulations
  for (let s = 0; s < simulations; s++) {
    let currentEquity = 0; // Relative to start of simulation
    const path: number[] = [0];

    for (let h = 0; h < horizon; h++) {
      // Random sample with replacement
      const randomIndex = Math.floor(Math.random() * pnlDistribution.length);
      const randomPnL = pnlDistribution[randomIndex];
      currentEquity += randomPnL;
      path.push(currentEquity);
    }

    paths.push(path);
    finalEquityValues.push(currentEquity);
  }

  // Calculate Percentiles per Step for the "Cone"
  const upperPath: number[] = []; // 90th percentile
  const medianPath: number[] = []; // 50th percentile
  const lowerPath: number[] = []; // 10th percentile

  for (let h = 0; h <= horizon; h++) {
    const valuesAtStep = paths.map((p) => p[h]).sort((a, b) => a - b);

    const idx10 = Math.floor(simulations * 0.1);
    const idx50 = Math.floor(simulations * 0.5);
    const idx90 = Math.floor(simulations * 0.9);

    lowerPath.push(valuesAtStep[idx10]);
    medianPath.push(valuesAtStep[idx50]);
    upperPath.push(valuesAtStep[idx90]);
  }

  // We can also return a few random paths for visualization flavor
  const randomPaths = paths.slice(0, 3);

  return {
    labels: Array.from({ length: horizon + 1 }, (_, i) => i),
    upperPath,
    medianPath,
    lowerPath,
    randomPaths,
  };
}

export function getExecutionEfficiencyData(journal: JournalEntry[], context?: JournalContext) {
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );

  const scatterPoints = closedTrades
    .map((t) => {
      // We need MFE and MAE
      if (!t.mfe || !t.mae) return null;
      // BUG-1045: without a known stop its prices would stand on the R axes.
      if (isRiskUnknown(t)) return null;

      // audit: efficiency ratios feed the scatter directly — f64 edge per ADR-0021
      const mfe = new Decimal(t.mfe).toNumber();
      const mae = new Decimal(t.mae).toNumber();
      const pnl = new Decimal(getTradePnL(t)).toNumber();
      const risk = new Decimal(t.riskAmount || 0).toNumber();

      // Calculate efficiency: Realized / MFE (if MFE > 0)
      const efficiency = mfe > 0 ? (pnl / mfe) * 100 : 0;

      // R-Multiples for Axes (if risk is present)
      // If no risk, fallback to absolute or percentage?
      // User preferred R-Multiples.
      const useR = risk > 0;
      const x = useR ? mae / risk : mae;
      const y = useR ? mfe / risk : mfe;
      const pnlR = useR ? pnl / risk : pnl;
      const unit = useR ? "R" : "";

      return {
        x, // MAE
        y, // MFE
        r: 6,
        pnl: pnlR,
        l: `${journalSymbol(t.symbol)}: MAE ${x.toFixed(2)}${unit}, MFE ${y.toFixed(2)}${unit}, PnL ${pnlR.toFixed(2)}${unit} (Eff: ${efficiency.toFixed(0)}%)`,
        rawPnl: pnl, // Used for coloring
      };
    })
    .filter((p) => p !== null);

  return { scatterPoints };
}

export function getVisualRiskRadarData(journal: JournalEntry[], context?: JournalContext) {
  const stats = calculateJournalStats(journal, context);
  // Need metrics normalized to 0-100 (or close) for Radar chart
  // Dimensions: Win Rate, Profit Factor, R-Ratio, Drawdown Score, Expectancy Score

  const winRate = stats.winRate.toNumber(); // 0-100, display score

  // Profit Factor: Benchmark 3.0 = 100%
  // audit: radar scores are 0-100 display values — f64 per ADR-0021
  const pf = stats.profitFactor.isFinite() ? stats.profitFactor.toNumber() : 10;
  const pfScore = (Math.min(pf, 5) / 5) * 100; // Cap at 5 for score

  // Drawdown: Need Max Drawdown from performance stats
  const perf = calculatePerformanceStats(journal, context);
  // Recovery Factor is also good.
  // Let's use Recovery Factor or Drawdown.
  // Drawdown (MaxDD): Lower is better.
  // If MaxDD is 0 -> Score 100. If MaxDD is 50% account -> Score 0?
  // But MaxDD is in currency usually. We need % relative to account size.
  // Without account history, it's hard.
  // Let's use Recovery Factor (Net Profit / MaxDD).
  // Benchmark 5.0 = 100%
  const rf = perf?.recoveryFactor.toNumber() || 0;
  const rfScore = (Math.min(rf, 10) / 10) * 100;

  // R-Multiple (Avg Win / Avg Loss) is implicitly Profit Factor if WinRate is 50%.
  // Let's use Risk-Reward Ratio (Avg Win / Avg Loss).
  const avgWin = perf?.avgWin.toNumber() || 0;
  const avgLoss = perf?.avgLossOnly.toNumber() || 1; // Avoid div 0
  const rr = avgLoss > 0 ? avgWin / avgLoss : 0;
  // Benchmark 1:3 -> Score 100?
  const rrScore = (Math.min(rr, 4) / 4) * 100;

  // Expectancy (in R). perf.expectancy itself is per-trade in $, not R, so
  // avgRMultiple is used below instead.
  // audit: radar scores are 0-100 display values — f64 per ADR-0021
  const avgR = perf?.avgRMultiple?.toNumber() || 0;
  // Benchmark 0.5R per trade = 100?
  const expScore = Math.min(Math.max(avgR, 0), 1) * 100;

  return {
    labels: [
      "Win Rate",
      "Profit Factor",
      "Risk/Reward",
      "Recovery",
      "Expectancy",
    ],
    data: [winRate, pfScore, rrScore, rfScore, expScore],
    raw: {
      winRate: winRate,
      pf: pf,
      rr: rr,
      rf: rf,
      exp: avgR,
    },
  };
}

export function getVolatilityMatrixData(journal: JournalEntry[], context?: JournalContext) {
  // Bin by ATR
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => (t.status === "Won" || t.status === "Lost") && t.atrValue,
    );

  // We also need to filter by atrValue being present, which context.closedTrades might include ones without atrValue.
  // So we filter again.
  const tradesWithAtr = closedTrades.filter(t => t.atrValue);

  if (tradesWithAtr.length === 0) return null;

  const atrs = tradesWithAtr.map((t) => new Decimal(t.atrValue!));
  const sumAtr = atrs.reduce((a, b) => a.plus(b), new Decimal(0));
  const avgAtr = sumAtr.div(atrs.length);

  const buckets = {
    low: { count: 0, pnl: new Decimal(0), win: 0 },
    normal: { count: 0, pnl: new Decimal(0), win: 0 },
    high: { count: 0, pnl: new Decimal(0), win: 0 },
  };

  tradesWithAtr.forEach((t) => {
    const val = new Decimal(t.atrValue!);
    const pnl = getTradePnL(t);
    let bucketKey: "low" | "normal" | "high" = "normal";

    if (val.lt(avgAtr.times(0.8))) bucketKey = "low";
    else if (val.gt(avgAtr.times(1.2))) bucketKey = "high";

    buckets[bucketKey].count++;
    buckets[bucketKey].pnl = buckets[bucketKey].pnl.plus(pnl);
    if (t.status === "Won") buckets[bucketKey].win++;
  });

  const mapData = (k: "low" | "normal" | "high") => ({
    count: buckets[k].count,
    pnl: buckets[k].pnl,
    winRate:
      buckets[k].count > 0 ? (buckets[k].win / buckets[k].count) * 100 : 0,
  });

  return {
    low: mapData("low"),
    normal: mapData("normal"),
    high: mapData("high"),
    avgAtr,
  };
}

export function getSystemQualityData(journal: JournalEntry[], context?: JournalContext) {
  // SQN is in sqnValues (array).
  // But let's recalculate simply.
  const closedTrades =
    context?.closedTrades ??
    journal.filter(
      (t) => t.status === "Won" || t.status === "Lost",
    );
  const rMultiples: number[] = [];
  closedTrades.forEach((t) => {
    if (t.riskAmount && new Decimal(t.riskAmount).gt(0)) {
      // audit: SQN is indicator math — f64 per ADR-0021, converted at the edge
      rMultiples.push(getTradePnL(t).div(t.riskAmount).toNumber());
    }
  });

  // SQN needs sample size, of the trades that have an R (BUG-1045).
  const count = rMultiples.length;
  if (count < 30) return null;

  const avgR = rMultiples.reduce((a, b) => a + b, 0) / rMultiples.length;
  const variance =
    rMultiples.reduce((sum, r) => sum + Math.pow(r - avgR, 2), 0) /
    rMultiples.length;
  const stdDev = Math.sqrt(variance);

  const sqn = stdDev > 0 ? (avgR / stdDev) * Math.sqrt(count) : 0;

  // Classification
  let classification = "Poor";
  if (sqn >= 1.6) classification = "Average";
  if (sqn >= 2.0) classification = "Good";
  if (sqn >= 2.5) classification = "Excellent";
  if (sqn >= 3.0) classification = "Holy Grail";
  if (sqn >= 5.0) classification = "Legendary";

  return {
    sqn,
    classification,
    avgR,
    stdDev,
    count,
  };
}
