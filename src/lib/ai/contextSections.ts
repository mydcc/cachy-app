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
 * The sections of the AI chat context, as pure functions of the data they
 * describe.
 *
 * `aiState.gatherContext()` owns the reads and the fetches (stores, CMC, news,
 * klines); every shape the model sees is built here. Keeping the two apart
 * means the shapes can be tested without stores, and the store method reads
 * as the list of sections it assembles.
 */

import { Decimal } from "decimal.js";
import type { MarketData } from "../../stores/market/types";
import type { JournalEntry } from "../../stores/types";
import type { Position } from "../../stores/account.svelte";
import type { TechnicalsData } from "../../services/technicalsTypes";
import type { CmcCoinMetadata, CmcGlobalMetrics } from "../../services/cmcService";
import type { NewsItem } from "../../services/newsTypes";
import { TechnicalsPresenter } from "../../utils/technicalsPresenter";
import { getRelativeTimeString } from "../utils/timeUtils";
import { isOwnTrade } from "../calculators/stats";
import { stripMarkdownLinks } from "./prompts/contextFormatter";

/** Headlines passed to the model; more cost tokens without adding signal. */
const NEWS_HEADLINE_LIMIT = 5;
/** Book levels summed for the bid/ask imbalance. */
const IMBALANCE_DEPTH = 5;
/** Book levels quoted verbatim. */
const QUOTED_LEVELS = 3;

/**
 * Market data for `symbol`, trying it as given, then upper- and lowercase.
 * Null without a symbol; undefined when no key matches.
 */
export function lookupMarketData(
  market: Record<string, MarketData>,
  symbol: string | null | undefined,
): MarketData | null | undefined {
  return symbol
    ? market[symbol] || market[symbol.toUpperCase()] || market[symbol.toLowerCase()]
    : null;
}

export type CmcSection = {
  global: Record<string, unknown> | string;
  symbolMetadata: Record<string, unknown> | string;
};

/** CMC market intelligence, or null when neither source answered. */
export function cmcSection(
  globalMetrics: CmcGlobalMetrics | null,
  coinMeta: CmcCoinMetadata | null,
): CmcSection | null {
  if (!globalMetrics && !coinMeta) return null;
  return {
    global: globalMetrics
      ? {
        btcDominance: globalMetrics.btc_dominance,
        marketCap: globalMetrics.total_market_cap,
        volume24h: globalMetrics.total_volume_24h,
        activeCoins: globalMetrics.active_cryptocurrencies,
      }
      : "Unavailable",
    symbolMetadata: coinMeta
      ? {
        name: coinMeta.name,
        slug: coinMeta.slug,
        tags: coinMeta.tags,
        dateAdded: coinMeta.date_added,
      }
      : "Unavailable",
  };
}

/** The newest headlines, or null when there are none. */
export function newsSection(
  newsItems: readonly NewsItem[] | null | undefined,
  lang: "de" | "en",
): Array<Record<string, unknown>> | null {
  if (!newsItems || newsItems.length === 0) return null;
  return newsItems.slice(0, NEWS_HEADLINE_LIMIT).map((n) => ({
    // BUG-0473: strip markdown links/URLs — headlines and source
    // names are untrusted third-party data and must not smuggle
    // prompt content.
    title: stripMarkdownLinks(n.title),
    source: stripMarkdownLinks(n.source),
    publishedAt: n.published_at, // ISO timestamp for reference
    ago: getRelativeTimeString(n.published_at, lang), // Correctly calculated relative time
  }));
}

export type PortfolioStats = {
  totalTrades: number;
  winrate: string;
  totalPnl: string;
  accountSize: string;
};

/** Win rate and net PnL over `entries`, plus the given account size. */
export function portfolioStats(
  entries: readonly JournalEntry[],
  accountSize: string,
): PortfolioStats {
  // BUG-1047: a marked entry has no result to count yet, and one booked in
  // another row has none of its own.
  const journal = entries.filter((t) => t.unresolvedSince === undefined && isOwnTrade(t));
  const totalTrades = journal.length;
  const wins = journal.filter((t) => new Decimal(t.totalNetProfit || 0).gt(0)).length;
  const winrate =
    totalTrades > 0 ? ((wins / totalTrades) * 100).toFixed(1) + "%" : "0%";
  const totalPnl = journal
    .reduce((sum: Decimal, t) => sum.plus(new Decimal(t.totalNetProfit || 0)), new Decimal(0))
    .toFixed(2);
  return { totalTrades, winrate, totalPnl, accountSize };
}

/** The indicator readout of one timeframe, formatted for the model. */
export function technicalsSection(
  data: TechnicalsData,
  timeframe: string,
  precision: number,
  pivotType: string | undefined,
): Record<string, unknown> {
  return {
    timeframe,
    summary: data.summary,
    confluence: data.confluence
      ? {
        score: Number(data.confluence.score.toFixed(2)), // audit: safe — display formatting: score is a signal percentage for AI text output, not a stored financial value
        level: data.confluence.level,
        contributing: data.confluence.contributing,
      }
      : "N/A",
    divergences:
      data.divergences && data.divergences.length > 0
        ? data.divergences.map((d) => ({
          type: d.type,
          indicator: d.indicator,
          side: d.side,
          priceStart: TechnicalsPresenter.formatVal(d.priceStart, precision),
          priceEnd: TechnicalsPresenter.formatVal(d.priceEnd, precision),
        }))
        : [],
    oscillators: Object.fromEntries(
      data.oscillators.map((v) => [v.name, TechnicalsPresenter.formatVal(v.value, 2)]),
    ),
    movingAverages: data.movingAverages.map((m) => ({
      name: m.name,
      value: TechnicalsPresenter.formatVal(m.value, precision),
      action: m.action,
    })),
    pivots: data.pivots?.classic ? {
      type: pivotType,
      classic: Object.fromEntries(
        Object.entries(data.pivots.classic).map(([k, v]) => [
          k,
          TechnicalsPresenter.formatVal(Number(v), precision), // audit: safe — display formatter: converts Decimal indicator signal to number for text rendering
        ]),
      ),
    } : undefined,
    volatility: data.volatility
      ? {
        atr: TechnicalsPresenter.formatVal(data.volatility.atr, precision),
        bbPercentP: (data.volatility.bb && typeof data.volatility.bb.percentP !== 'undefined')
          ? TechnicalsPresenter.formatVal(data.volatility.bb.percentP, 2)
          : "0",
      }
      : "N/A",
  };
}

/** The trend bias of a higher timeframe, attached to the technicals section. */
export function higherTimeframeSection(
  trendData: TechnicalsData,
  timeframe: string,
): Record<string, unknown> {
  return {
    timeframe,
    summary: trendData.summary, // e.g. "STRONG_BUY"
    ema200Action: trendData.movingAverages.find(m => m.name === "EMA 200")?.action || "Unknown",
    rsi: TechnicalsPresenter.formatVal(trendData.oscillators.find(o => o.name === "RSI")?.value, 2),
  };
}

type Depth = NonNullable<MarketData["depth"]>;

/** Spread relative to the best bid, bucketed for the model. */
function spreadStatus(spreadPercent: Decimal): string {
  if (spreadPercent.lt(0.02)) return "Ultra Tight (Highly Liquid)";
  if (spreadPercent.lt(0.05)) return "Normal/Liquid";
  if (spreadPercent.lt(0.15)) return "Wide (Wait for better fills)";
  return "Extreme Gap (Illiquid/Volatility Spikes)";
}

/** Share of bid volume in the top of the book, bucketed for the model. */
function imbalanceStatus(bidRatio: Decimal): string {
  if (bidRatio.gt(0.8)) return "Extreme Buy Pressure (Snapshot)";
  if (bidRatio.gt(0.6)) return "Bullish Skew (Snapshot)";
  if (bidRatio.lt(0.2)) return "Extreme Sell Pressure (Snapshot)";
  if (bidRatio.lt(0.4)) return "Bearish Skew (Snapshot)";
  return "Balanced (No immediate directional edge)";
}

const sumVolume = (levels: [string, string][]) =>
  levels
    .slice(0, IMBALANCE_DEPTH)
    .reduce((sum: Decimal, l) => sum.plus(new Decimal(l[1] || 0)), new Decimal(0));

/** Spread and imbalance of a book; "Unknown" when either side is empty. */
function orderbookReading(depth: Depth | undefined) {
  if (!depth || depth.bids.length === 0 || depth.asks.length === 0) {
    return {
      imbalance: "Unknown",
      imbalanceStatus: "Balanced",
      spread: "Unknown",
      spreadStatus: "Unknown",
    };
  }
  const bestBid = new Decimal(depth.bids[0][0]);
  const bestAsk = new Decimal(depth.asks[0][0]);
  const spreadVal = bestAsk.minus(bestBid);

  const totalBidVol = sumVolume(depth.bids);
  const totalVol = totalBidVol.plus(sumVolume(depth.asks));
  const bidRatio = totalVol.isZero() ? new Decimal(0.5) : totalBidVol.div(totalVol);

  return {
    imbalance: (bidRatio.times(100).toNumber()).toFixed(1) + "% Bids",
    imbalanceStatus: imbalanceStatus(bidRatio),
    spread: spreadVal.toFixed(5),
    spreadStatus: spreadStatus(spreadVal.div(bestBid).times(100)),
  };
}

/** Ticker, funding and order book of the active symbol. */
export function marketDetailsSection(marketData: MarketData): Record<string, unknown> {
  const depth = marketData.depth;
  return {
    currentPrice: marketData.lastPrice
      ? marketData.lastPrice.toString()
      : "Unknown",
    high24h: marketData.highPrice
      ? marketData.highPrice.toString()
      : undefined,
    low24h: marketData.lowPrice
      ? marketData.lowPrice.toString()
      : undefined,
    // The exact value, not a rounded one. The context is the model's only
    // source for calculations, so it keeps the machine format (dot decimal,
    // no thousands separator); shortening belongs to the prose, where the
    // prompt allows at most two decimals (SAFETY RULES → NUMBER
    // PRESENTATION). `Math.round(Number(…))` here was both a precision loss
    // and a decimal-audit violation.
    volume24h: marketData.volume ? marketData.volume.toString() : undefined,
    fundingRate: marketData.fundingRate
      ? marketData.fundingRate.times(100).toFixed(4) + "%"
      : "N/A",
    nextFunding: marketData.nextFundingTime
      ? new Date(marketData.nextFundingTime).toISOString()
      : "N/A",
    orderbook: depth
      ? {
        ...orderbookReading(depth),
        topBids: depth.bids
          .slice(0, QUOTED_LEVELS)
          .map((b: [string, string]) => Number(b[0])), // audit: safe — orderbook bid prices converted to numbers for AI prompt text (not used in arithmetic)
        topAsks: depth.asks
          .slice(0, QUOTED_LEVELS)
          .map((a: [string, string]) => Number(a[0])), // audit: safe — orderbook ask prices converted to numbers for AI prompt text (not used in arithmetic)
      }
      : null,
  };
}

/** Open positions with ROI on margin; "N/A" when entry or size is zero. */
export function openPositionsSection(
  positions: readonly Position[],
): Array<Record<string, unknown>> {
  return positions.map((p) => ({
    symbol: p.symbol,
    side: p.side,
    size: p.size.toString(),
    entry: p.entryPrice.toString(),
    pnl: p.unrealizedPnl.toString(),
    roi:
      !p.entryPrice.isZero() && !p.size.isZero()
        ? p.unrealizedPnl
          .div(p.entryPrice.times(p.size).div(p.leverage))
          .times(100)
          .toFixed(2) + "%"
        : "N/A",
  }));
}
