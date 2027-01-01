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

import type { JournalEntry } from "../stores/types";
import {
  coerceJournalStatus,
  CLOSED_JOURNAL_STATUSES,
} from "./journalStatus";
import { generateId, parseDecimal } from "../utils/utils";

export const VALID_REPAIR_TIMEFRAMES = new Set([
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "8h",
  "12h",
  "1d",
  "3d",
  "1w",
]);

/**
 * Validates and normalizes a trade timeframe string against supported exchange
 * kline intervals. Returns `undefined` for empty or unknown values so callers
 * fail closed instead of silently guessing a 15m interval.
 */
export function normalizeRepairTimeframe(raw?: string): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  return VALID_REPAIR_TIMEFRAMES.has(lower) ? lower : undefined;
}

const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/**
 * BUG-1047 — the moment a synced entry was marked as closed without a result.
 * `null` for a mark that cannot be that moment: `Date.parse` alone would read
 * "1" or a day in local time as some earlier day and lift the daily limit.
 */
export function unresolvedMarkTime(
  entry: Pick<JournalEntry, "date" | "unresolvedSince">,
): number | null {
  if (!UTC_TIMESTAMP.test(entry.unresolvedSince ?? "")) return null;
  const at = Date.parse(entry.unresolvedSince ?? "");
  return Number.isNaN(at) || at < Date.parse(entry.date) ? null : at;
}

/**
 * The mark of a position whose close time is not known: now. A clock behind the
 * venue's must not put it before the opening, where no mark counts as a date.
 */
export const markNow = (openedAt: number, now = Date.now()): string =>
  new Date(Math.max(now, openedAt || 0)).toISOString();

/** The mark an entry carries. One set before its opening by a clock behind is set again; any other stays as written. */
export const markOf = (mark: string | undefined, openedAt: number, now = Date.now()): string =>
  mark === undefined || (UTC_TIMESTAMP.test(mark) && Date.parse(mark) < openedAt) ? markNow(openedAt, now) : mark;

/**
 * BUG-1014 — a synced position closed by its status alone still holds the
 * unrealised amount from while it was open. Taken as its result, that figure
 * would count towards the day and keep the real one out, so the entry waits
 * for a result instead. A sync opens it again if the venue still lists it.
 */
export function withResultAsked(
  trade: JournalEntry,
  updates: Partial<JournalEntry>,
  now = Date.now(),
): Partial<JournalEntry> {
  const closes = updates.status !== undefined && updates.status !== "Open";
  if (trade.status !== "Open" || trade.resultIsNet !== true) return updates;
  if (!closes || updates.totalNetProfit !== undefined) return updates;
  return { ...updates, status: "Open", unresolvedSince: markOf(trade.unresolvedSince, Date.parse(trade.date), now) };
}

/**
 * Normalizes a plain object into a properly typed JournalEntry with Decimal instances.
 * This is crucial for data loaded from localStorage or imported via CSV.
 *
 * `trade` stays `any`: it's untrusted external data (localStorage, CSV import)
 * of genuinely unknown shape, touched by name, by a dynamic-key loop, and by
 * two nested `.map()`s below — the type safety this function actually
 * provides is at the return boundary (`JournalEntry`), not the input. Typing
 * the input as `unknown` would just push the same `any` onto every one of
 * those access points without catching anything new.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeJournalEntry(trade: any): JournalEntry {
  if (!trade || typeof trade !== "object") {
    // Return a minimal valid dummy if completely malformed
    return {
      id: generateId(),
      date: new Date().toISOString(),
      symbol: "UNKNOWN",
      tradeType: "long",
      status: "Closed",
      tags: [],
    } as unknown as JournalEntry;
  }
  const newTrade = { ...trade };

  // Normalize ID to string for consistent comparisons
  if (newTrade.id !== undefined && newTrade.id !== null) {
    newTrade.id = String(newTrade.id);
  }

  // Numerical fields that must be Decimal
  const decimalFields = [
    "accountSize",
    "riskPercentage",
    "entryPrice",
    "exitPrice",
    "stopLossPrice",
    "currentStopPrice",
    "leverage",
    "fees",
    "atrValue",
    "atrMultiplier",
    "totalRR",
    "totalNetProfit",
    "netLoss",
    "riskAmount",
    "totalFees",
    "entryFee",
    "exitFee",
    "maxPotentialProfit",
    "positionSize",
    "fundingFee",
    "tradingFee",
    "realizedPnl",
    "mae",
    "mfe",
    "efficiency",
  ];

  // An entry price nobody named stays unknown; parsed, it would become a zero.
  if (newTrade.entryPrice === undefined || newTrade.entryPrice === null) delete newTrade.entryPrice;
  // BUG-1045 — and a current stop nobody read.
  if (newTrade.currentStopPrice === undefined || newTrade.currentStopPrice === null || newTrade.currentStopPrice === "") delete newTrade.currentStopPrice;
  // BUG-1044 — likewise a funding fee that was not read.
  if (newTrade.fundingFee === undefined || newTrade.fundingFee === null || newTrade.fundingFee === "") delete newTrade.fundingFee;

  decimalFields.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(newTrade, key)) {
      newTrade[key] = parseDecimal(newTrade[key]);
    }
  });
  // No stop rests at 0: that is a cell for "none".
  if (newTrade.currentStopPrice?.isZero()) delete newTrade.currentStopPrice;

  // Handle nested targets array
  if (newTrade.targets && Array.isArray(newTrade.targets)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reasoning as normalizeJournalEntry's trade param above
    newTrade.targets = newTrade.targets.map((tp: any) => ({
      ...tp,
      price: parseDecimal(tp.price),
      percent: parseDecimal(tp.percent),
      isLocked: !!tp.isLocked,
    }));
  } else {
    newTrade.targets = [];
  }

  // Handle nested calculatedTpDetails
  if (
    newTrade.calculatedTpDetails &&
    Array.isArray(newTrade.calculatedTpDetails)
  ) {
    newTrade.calculatedTpDetails = newTrade.calculatedTpDetails.map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reasoning as normalizeJournalEntry's trade param above
      (tp: any) => ({
        ...tp,
        netProfit: parseDecimal(tp.netProfit),
        riskRewardRatio: parseDecimal(tp.riskRewardRatio),
        priceChangePercent: parseDecimal(tp.priceChangePercent),
        returnOnCapital: parseDecimal(tp.returnOnCapital),
        partialVolume: parseDecimal(tp.partialVolume),
        exitFee: parseDecimal(tp.exitFee),
        percentSold: parseDecimal(tp.percentSold),
      }),
    );
  } else {
    newTrade.calculatedTpDetails = [];
  }

  // Default flags and arrays
  if (newTrade.isManual === undefined) newTrade.isManual = true;
  if (!Array.isArray(newTrade.tags)) newTrade.tags = [];
  if (newTrade.timeframe !== undefined) {
    newTrade.timeframe = normalizeRepairTimeframe(newTrade.timeframe);
  }

  // BUG-0499: a status no counter understands must not flow through as a
  // string the union never named — coerce it to the legacy terminal status
  // so amount and close-day completeness apply instead of silent exclusion.
  newTrade.status = coerceJournalStatus(newTrade.status);

  // BUG-0499: `exitDate` is newer than the journal, so legacy rows predate
  // it. A closed entry loaded without one gets its row date as close day —
  // the same attribution the gate used implicitly before, now explicit and
  // measurable, so history cannot poison today. Open entries are left
  // alone: they have no close day yet.
  if (
    !newTrade.exitDate &&
    CLOSED_JOURNAL_STATUSES.has(newTrade.status) &&
    newTrade.date
  ) {
    newTrade.exitDate = newTrade.date;
  }

  return newTrade as JournalEntry;
}
