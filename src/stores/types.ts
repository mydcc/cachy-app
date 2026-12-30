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

export interface TradeValues {
  accountSize: Decimal;
  riskPercentage: Decimal;
  entryPrice: Decimal;
  leverage: Decimal;
  /**
   * The flat fee rate, a PERCENTAGE (`0.06` = 0.06%). Stays the fallback for
   * both legs so a caller that knows nothing about maker/taker is unaffected.
   */
  fees: Decimal;
  /**
   * FEAT-0253: the entry leg's rate when the caller knows the order type —
   * `MARKET` is a taker fill, `LIMIT` a maker fill. Falls back to `fees`.
   */
  entryFees?: Decimal;
  /**
   * FEAT-0253: the exit leg's rate. Assumed taker by default because how the
   * position actually closes is unknowable while the plan is made — a risk
   * tool errs toward overstating cost. Falls back to `fees`.
   */
  exitFees?: Decimal;
  maintenanceMarginRate?: Decimal; // Optional: Maintenance Margin Rate (e.g. 0.005 for 0.5%)
  symbol: string;
  useAtrSl: boolean;
  atrValue: Decimal;
  atrMultiplier: Decimal;
  stopLossPrice: Decimal;
  targets: Array<{ price: Decimal; percent: Decimal; isLocked: boolean }>;
  totalPercentSold: Decimal;
  tags?: string[];
}

export interface BaseMetrics {
  positionSize: Decimal;
  requiredMargin: Decimal;
  netLoss: Decimal;
  breakEvenPrice: Decimal;
  liquidationPrice: Decimal;
  entryFee: Decimal;
  riskAmount: Decimal;
}

export interface IndividualTpResult {
  netProfit: Decimal;
  riskRewardRatio: Decimal;
  priceChangePercent: Decimal;
  returnOnCapital: Decimal;
  partialVolume: Decimal;
  exitFee: Decimal;
  index: number;
  percentSold: Decimal;
}

export interface TotalMetrics {
  totalNetProfit: Decimal;
  totalRR: Decimal;
  totalFees: Decimal;
  maxPotentialProfit: Decimal;
  riskAmount: Decimal;
}

export interface CurrentTradeData
  extends TradeValues, BaseMetrics, TotalMetrics {
  tradeType: string;
  status: JournalStatus;
  calculatedTpDetails: IndividualTpResult[];
}

export type FeeRateType = "maker" | "taker";

// The status vocabulary lives in `src/lib/journalStatus.ts` — the
// architecture boundaries let every layer import values from `lib`, while
// value imports from `stores/*` are gated. Re-exported here so the
// `JournalEntry` interface and its statuses stay defined in one place.
import type { JournalStatus } from "../lib/journalStatus";
import {
  KNOWN_JOURNAL_STATUSES,
  CLOSED_JOURNAL_STATUSES,
  coerceJournalStatus,
} from "../lib/journalStatus";

export type { JournalStatus };
export {
  KNOWN_JOURNAL_STATUSES,
  CLOSED_JOURNAL_STATUSES,
  coerceJournalStatus,
};

export interface JournalEntry {
  id: number | string;
  date: string;
  entryDate?: string; // For duration calculation
  /**
   * When the trade's result became real money.
   *
   * Duration stats use this as the end of the holding period; the daily-loss
   * gate attributes the close to this day. Writers set it whenever a status
   * becomes closed — a closed entry without one cannot be placed in time, and
   * the gate treats the day as unmeasurable rather than guessing (BUG-0499).
   */
  exitDate?: string;
  symbol: string;
  /** "long" or "short"; "unknown" where a venue named no side that can be read (BUG-1048). */
  tradeType: string;
  status: JournalStatus;
  accountSize: Decimal;
  riskPercentage: Decimal;
  leverage: Decimal;
  fees: Decimal;
  /** Absent when the venue named none; a zero would read as a price (BUG-1048). */
  entryPrice?: Decimal;
  exitPrice?: Decimal;
  /** The stop R counts with, from the entry; 0 means unknown (BUG-1045). */
  stopLossPrice: Decimal;
  /** The stop the exchange holds, or last held; absent when unknown. Never counts for R. */
  currentStopPrice?: Decimal;
  atrValue?: Decimal;
  mae?: Decimal;
  mfe?: Decimal;
  efficiency?: Decimal;
  totalRR: Decimal;
  totalNetProfit: Decimal;
  riskAmount: Decimal;
  totalFees: Decimal;
  entryFee?: Decimal;
  exitFee?: Decimal;
  entryFeeType?: FeeRateType;
  exitFeeType?: FeeRateType;
  feeMode?: "maker_maker" | "maker_taker" | "taker_taker" | "taker_maker";
  maxPotentialProfit: Decimal;
  notes: string;
  targets: Array<{ price: Decimal; percent: Decimal; isLocked: boolean }>;
  calculatedTpDetails: IndividualTpResult[];
  // Extended fields for Bitunix sync
  tradeId?: string; // Bitunix trade ID
  /**
   * FEAT-0879 — the venue position a live grid's fill belongs to. The history
   * sync leaves such a position alone: the grid already journalled it fill by
   * fill, and importing it again would count its loss twice.
   */
  venuePositionId?: string;
  /**
   * FEAT-0879 — an opening's row closed by its slot: its result, fee included,
   * is booked in the close's row. Its own zero is not a missing amount.
   */
  resultInCloseRow?: boolean;
  /**
   * BUG-1047 — when a sync first found this position closed without the venue
   * naming its result. Not a status: an unknown one is rewritten on load. The
   * amount is the last one from while it was open. Cleared by a later sync or
   * by the trader's own result.
   */
  unresolvedSince?: string;
  /**
   * BUG-1014 — a synced entry whose result is net as the venue states it, with
   * `fundingFee` as a cost and not part of `totalFees`. Synced entries without
   * it are from before and count fee and funding twice. While the entry is
   * open its amount is the unrealised one, taken as the price result alone.
   */
  resultIsNet?: boolean;
  orderId?: string;
  /** What funding cost; negative when it was received. */
  fundingFee?: Decimal;
  tradingFee?: Decimal;
  realizedPnl?: Decimal;
  isManual?: boolean;
  /**
   * True for a simulated fill from paper trading (FEAT-0012), which never
   * moved real money. FEAT-0013's daily-loss counter filters on this flag
   * explicitly rather than assuming paper trades never reach the journal —
   * an incidental exclusion is one refactor away from being none at all.
   */
  isPaper?: boolean;
  tags?: string[];
  screenshot?: string;
  positionSize?: Decimal;
  provider?: "bitunix" | "bitget" | "custom";
  /**
   * Which account the entry came from — FEAT-0026.
   *
   * Optional, and deliberately so: an entry written before this shipped has
   * none, an older build ignores it, and no migration is needed. Absent means
   * "from whichever account was on `provider` at the time", which is exactly
   * true while there was one account per venue.
   */
  accountId?: string;
  /**
   * FEAT-0806 — who opened this trade. Absent on every entry written before
   * this field means "manual or unknown", which is the honest answer —
   * nothing back-fills a guess.
   *
   * `botId` is the grouping key the per-bot analytics (FEAT-0812) will
   * answer "which bot works?" with — no reader exists yet, the entry
   * records the fact first; `ruleId` the rule-store lookup key; today a
   * bot is its rule, so both carry the
   * rule's id. `strategyHash` is the 64-hex version the rule fired under.
   */
  origin?: "bot" | "manual";
  botId?: string;
  ruleId?: string;
  strategyHash?: string;
  /**
   * FEAT-0812 — who ended the trade, stamped once when the entry completes.
   *
   * `origin` is an open-time fact and deliberately stays one (see
   * `paperExchange`: attribution is stamped on the opening fill only), so the
   * exit needs a fact of its own. Without it a position a bot opened and a
   * human closed by hand reads as the bot's own exit, and the track record
   * credits the bot with a decision it never made.
   *
   * Absent means the entry is still open, or closed before this field
   * existed. The track record reads an absent value on a closed bot trade as
   * the bot's exit — which is what the figures said before this shipped, and
   * a back-filled guess would be worse than leaving history unchanged.
   */
  exitOrigin?: "bot" | "manual";
  /**
   * Optional chart/strategy timeframe (e.g. "15m", "1h", "4h") the trade was
   * planned or evaluated on. Absent means unknown (e.g. venue-synced or legacy
   * entries); ATR repair is fail-closed and only computes when known.
   */
  timeframe?: string;
}

export interface JournalGroupSummary {
  id: string;
  symbol: string;
  isGroup: true;
  totalTrades: number;
  wonTrades: number;
  totalProfitLoss: Decimal;
  totalFees: Decimal;
  entryFee?: Decimal;
  exitFee?: Decimal;
  fundingFee?: Decimal;
  trades: JournalEntry[];
  status: "Group";
  tradeType: "group";
  date: string;
  entryPrice: Decimal;
  totalNetProfit: Decimal;
  totalRR: Decimal;
  /** No trade of the group has a known R, so `totalRR` says nothing. */
  rrUnknown?: boolean;
}

export type JournalTableRow = JournalEntry | JournalGroupSummary;

