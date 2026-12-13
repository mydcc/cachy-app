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

import { apiService, ApiStatusError, type Kline } from "./apiService";
import { calculator } from "../lib/calculator";
import { isClosedTradeStatus } from "../lib/calculators/stats";
import { normalizeSymbol } from "../utils/symbolUtils";
import { logger } from "./logger";
import { journalRepairPort } from "./journalRepairPort";
import {
  VALID_REPAIR_TIMEFRAMES,
  normalizeRepairTimeframe,
} from "../lib/journalEntry";
import type { JournalEntry } from "../stores/types";
import pLimit from "p-limit";

export { VALID_REPAIR_TIMEFRAMES, normalizeRepairTimeframe };

const REPAIR_COOLDOWN_KEY = "cachy_repair_cooldown_v1";
const REPAIR_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const cooldownMemory = new Map<string, number>();

function readCooldownStore(): Record<string, number> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(REPAIR_COOLDOWN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function isOnRepairCooldown(kind: "atr" | "mfe", id: string | number): boolean {
  const key = `${kind}:${String(id)}`;
  const now = Date.now();
  const memTs = cooldownMemory.get(key);
  if (memTs !== undefined && now - memTs < REPAIR_COOLDOWN_MS) return true;
  const stored = readCooldownStore()[key];
  if (typeof stored === "number" && now - stored < REPAIR_COOLDOWN_MS) {
    cooldownMemory.set(key, stored);
    return true;
  }
  return false;
}

function markRepairCooldown(kind: "atr" | "mfe", id: string | number): void {
  const key = `${kind}:${String(id)}`;
  const now = Date.now();
  cooldownMemory.set(key, now);
  if (typeof localStorage === "undefined") return;
  try {
    const store = readCooldownStore();
    store[key] = now;
    for (const [k, ts] of Object.entries(store)) {
      if (typeof ts !== "number" || now - ts >= REPAIR_COOLDOWN_MS) {
        delete store[k];
      }
    }
    localStorage.setItem(REPAIR_COOLDOWN_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function clearRepairCooldown(kind: "atr" | "mfe", id: string | number): void {
  const key = `${kind}:${String(id)}`;
  cooldownMemory.delete(key);
  if (typeof localStorage === "undefined") return;
  try {
    const store = readCooldownStore();
    if (key in store) {
      delete store[key];
      localStorage.setItem(REPAIR_COOLDOWN_KEY, JSON.stringify(store));
    }
  } catch {
    // Ignore storage errors
  }
}

function patchJournalEntry(id: string | number, partial: Partial<JournalEntry>): void {
  const port = journalRepairPort();
  if (typeof port.patchEntry === "function") {
    port.patchEntry(id, partial);
    return;
  }
  const latest = port.entries.find((e) => String(e.id) === String(id));
  if (latest) {
    port.updateEntry({ ...latest, ...partial });
  }
}

/**
 * Selects an MFE/MAE candle resolution from a trade's actual duration so
 * short scalps get fine-grained 1m/5m excursions and multi-day swings stay
 * within candle fetch limits, without requiring a global timeframe setting.
 */
export function selectMfeMaeInterval(
  entryDate?: string,
  exitDate?: string,
): "1m" | "5m" | "15m" | "1h" {
  if (!entryDate || !exitDate) return "5m";
  const start = new Date(entryDate).getTime();
  const end = new Date(exitDate).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return "5m";
  }
  const durationMs = end - start;
  const HOUR_MS = 60 * 60 * 1000;
  if (durationMs <= 2 * HOUR_MS) return "1m";
  if (durationMs <= 24 * HOUR_MS) return "5m";
  if (durationMs <= 7 * 24 * HOUR_MS) return "15m";
  return "1h";
}

// Helper to try multiple providers
async function fetchSmartKlines(
  symbol: string,
  interval: string,
  limit: number,
  start?: number,
  end?: number,
  knownProvider?: "bitunix" | "bitget" | "custom",
): Promise<{ klines: Kline[]; provider: "bitunix" | "bitget" } | null> {
  // If "custom" or unknown string, default to checking list.
  // We prioritize known provider if set and valid.
  const candidates: ("bitunix" | "bitget")[] =
    knownProvider === "bitunix" || knownProvider === "bitget"
      ? [knownProvider]
      : ["bitunix", "bitget"];

  // If user has a preferred provider in settings, maybe prioritize that?
  // But legacy data is likely Bitunix.
  // If we don't know, checking Bitunix first is safer for legacy data.

  try {
    const promises: Promise<{ klines: Kline[]; provider: "bitunix" | "bitget" }>[] = [];

    if (candidates.includes("bitunix")) {
      promises.push(
        apiService
          .fetchBitunixKlines(
            normalizeSymbol(symbol, "bitunix"),
            interval,
            limit,
            start,
            end,
            "normal",
          )
          .then((klines) => {
            if (klines && klines.length > 0) {
              return { klines, provider: "bitunix" as const };
            }
            throw new Error("apiErrors.symbolNotFound");
          })
          .catch((e: unknown) => {
            const isNotFound =
              (e instanceof Error && e.message === "apiErrors.symbolNotFound") ||
              (e instanceof ApiStatusError && e.status === 404);
            if (!isNotFound) {
              logger.warn(
                "journal",
                `[DataRepair] bitunix fetch failed for ${symbol}: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
            throw e;
          }),
      );
    }

    if (candidates.includes("bitget")) {
      promises.push(
        apiService
          .fetchBitgetKlines(
            normalizeSymbol(symbol, "bitget"),
            interval,
            limit,
            start,
            end,
            "normal",
          )
          .then((klines) => {
            if (klines && klines.length > 0) {
              return { klines, provider: "bitget" as const };
            }
            throw new Error("apiErrors.symbolNotFound");
          })
          .catch((e: unknown) => {
            const isNotFound =
              (e instanceof Error && e.message === "apiErrors.symbolNotFound") ||
              (e instanceof ApiStatusError && e.status === 404);
            if (!isNotFound) {
              logger.warn(
                "journal",
                `[DataRepair] bitget fetch failed for ${symbol}: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
            throw e;
          }),
      );
    }

    return await Promise.any(promises);
  } catch {
    return null;
  }
}

// Repair-level paging (BUG-0479): one provider call is capped (Bitunix walks
// at most MAX_KLINE_PAGES x 200 rows, Bitget answers a single window), so a
// chunk wider than one response must be assembled from consecutive pages.
// Pages walk backwards from endTs; each call passes start=undefined so the
// provider returns the most recent `limit` candles at/before pageEnd.
const REPAIR_FETCH_PAGE_LIMIT = 1000;
const REPAIR_FETCH_MAX_PAGES = 10;

async function fetchKlinesForRange(
  symbol: string,
  interval: string,
  startTs: number,
  endTs: number,
  knownProvider?: "bitunix" | "bitget" | "custom",
): Promise<{ klines: Kline[]; provider: "bitunix" | "bitget" } | null> {
  const byTime = new Map<number, Kline>();
  let provider: "bitunix" | "bitget" | undefined;
  let pageEnd: number | undefined = endTs;
  for (let page = 0; page < REPAIR_FETCH_MAX_PAGES; page++) {
    const result = await fetchSmartKlines(
      symbol,
      interval,
      REPAIR_FETCH_PAGE_LIMIT,
      undefined,
      pageEnd,
      provider ?? knownProvider
    );
    if (!result || result.klines.length === 0) break;
    if (!provider) provider = result.provider;
    let added = 0;
    for (const k of result.klines) {
      const t = Number(k.time);
      if (!byTime.has(t)) {
        byTime.set(t, k);
        added++;
      }
    }
    let oldest = Number.POSITIVE_INFINITY;
    for (const t of byTime.keys()) {
      if (t < oldest) oldest = t;
    }
    if (oldest <= startTs) break;
    // Upstream replays the same window: stop instead of spinning forever.
    if (added === 0) break;
    pageEnd = oldest - 1;
  }
  if (!provider || byTime.size === 0) return null;
  const klines = [...byTime.values()].sort((a, b) => Number(a.time) - Number(b.time));
  return { klines, provider };
}

// True when `klines` (ascending) covers the whole [startTs, endTs] window:
// the first candle reaches back to (or beyond) the start and the last candle
// reaches (or overshoots) the end. Anything less must not be persisted.
function repairWindowCovers(
  klines: Kline[],
  startTs: number,
  endTs: number,
  msPerCandle: number,
): boolean {
  if (klines.length === 0) return false;
  const first = Number(klines[0].time);
  const last = Number(klines[klines.length - 1].time);
  return first <= startTs && last + msPerCandle >= endTs;
}

export const dataRepairService = {
  /**
   * Scans the journal for closed trades that have a known `timeframe` but are
   * missing `atrValue`. Trades without a `timeframe` are skipped (fail-closed).
   * @returns The number of repairable trades needing ATR calculation.
   */
  /**
   * Scans the journal for closed real trades that are missing an ATR value AND
   * have a valid `timeframe` stored (fail-closed: never guesses a timeframe).
   */
  scanForMissingAtr(respectCooldown = false): number {
    const trades = journalRepairPort().entries;
    let count = 0;
    for (const t of trades) {
      if (
        !t.isPaper &&
        isClosedTradeStatus(t.status) &&
        !t.atrValue &&
        Boolean(normalizeRepairTimeframe(t.timeframe)) &&
        (!respectCooldown || !isOnRepairCooldown("atr", t.id))
      ) {
        count++;
      }
    }
    return count;
  },

  /**
   * Scans for closed real trades missing an ATR value that cannot be repaired
   * automatically because they have no valid `timeframe` set yet.
   */
  scanForBlockedAtr(): number {
    const trades = journalRepairPort().entries;
    let count = 0;
    for (const t of trades) {
      if (
        !t.isPaper &&
        isClosedTradeStatus(t.status) &&
        !t.atrValue &&
        !normalizeRepairTimeframe(t.timeframe)
      ) {
        count++;
      }
    }
    return count;
  },

  /**
   * Iterates through closed real trades with a known `timeframe` and fetches
   * historical klines on each trade's own timeframe to calculate ATR(14).
   * Fail-closed: trades without a valid `timeframe` are never guessed.
   *
   * @param onProgress Callback (current, total, message)
   * @param force If true, recalculates even if atrValue already exists
   * @param respectCooldown If true, skips trades that recently failed repair
   */
  async repairMissingAtr(
    onProgress: (current: number, total: number, message: string) => void,
    force: boolean = false,
    respectCooldown: boolean = false,
  ) {
    const allTrades = journalRepairPort().entries;
    const targets = allTrades.filter(
      (t) =>
        !t.isPaper &&
        isClosedTradeStatus(t.status) &&
        (force || !t.atrValue) &&
        Boolean(normalizeRepairTimeframe(t.timeframe)) &&
        (!respectCooldown || !isOnRepairCooldown("atr", t.id)),
    );

    const total = targets.length;
    if (total === 0) {
      onProgress(0, 0, "Keine Trades zum Reparieren gefunden.");
      return;
    }

    let processed = 0;
    let failed = 0;

    const limit = pLimit(5); // Concurrency limit

    // Helper to parse interval to ms
    const parseIntervalMs = (inv: string) => {
      const unit = inv.slice(-1);
      const val = parseInt(inv.slice(0, -1)) || 1;
      switch(unit) {
        case 'm': return val * 60 * 1000;
        case 'h': return val * 60 * 60 * 1000;
        case 'd': return val * 24 * 60 * 60 * 1000;
        case 'w': return val * 7 * 24 * 60 * 60 * 1000;
        default: return 15 * 60 * 1000;
      }
    };

    // Group by symbol, timeframe, and provider so each trade gets ATR on its own timeframe
    const chunks: { symbol: string, timeframe: string, provider?: "bitunix" | "bitget" | "custom", startTs: number, endTs: number, trades: typeof targets }[] = [];

    const symbolGroups = new Map<string, typeof targets>();
    for (const t of targets) {
      const timeStr = t.entryDate || t.date;
      const timestamp = new Date(timeStr).getTime();
      if (isNaN(timestamp)) {
        logger.warn(
          "journal",
          `[DataRepair] Invalid date for trade ${t.id}, skipping.`,
        );
        failed++;
        processed++;
        onProgress(processed, total, `Skipped ${t.symbol}...`);
        continue;
      }

      const tf = normalizeRepairTimeframe(t.timeframe)!;
      const k = `${t.symbol}_${tf}_${t.provider || 'default'}`;
      if (!symbolGroups.has(k)) symbolGroups.set(k, []);
      symbolGroups.get(k)!.push(t);
    }

    for (const groupTrades of symbolGroups.values()) {
      const timeframe = normalizeRepairTimeframe(groupTrades[0].timeframe)!;
      const msPerCandle = parseIntervalMs(timeframe);
      const MAX_SPAN_MS = 900 * msPerCandle;

      groupTrades.sort((a, b) => {
          const ta = new Date(a.entryDate || a.date).getTime();
          const tb = new Date(b.entryDate || b.date).getTime();
          return ta - tb;
      });

      let currentChunk: typeof chunks[0] | null = null;
      for (const t of groupTrades) {
        const timeStr = t.entryDate || t.date;
        const s = new Date(timeStr).getTime();

        const reqStart = s - (200 * msPerCandle);
        const reqEnd = s;

        if (!currentChunk) {
          currentChunk = { symbol: t.symbol, timeframe, provider: t.provider, startTs: reqStart, endTs: reqEnd, trades: [t] };
        } else {
          const proposedEnd = Math.max(currentChunk.endTs, reqEnd);
          const proposedStart = Math.min(currentChunk.startTs, reqStart);
          if (proposedEnd - proposedStart <= MAX_SPAN_MS) {
            currentChunk.startTs = proposedStart;
            currentChunk.endTs = proposedEnd;
            currentChunk.trades.push(t);
          } else {
            chunks.push(currentChunk);
            currentChunk = { symbol: t.symbol, timeframe, provider: t.provider, startTs: reqStart, endTs: reqEnd, trades: [t] };
          }
        }
      }
      if (currentChunk) chunks.push(currentChunk);
    }

    const promises = chunks.map((chunk) => limit(async () => {
      try {
        // Page across provider per-call caps so the whole lookback window is
        // covered, then verify per trade below (BUG-0479).
        const result = await fetchKlinesForRange(
          chunk.symbol,
          chunk.timeframe,
          chunk.startTs,
          chunk.endTs,
          chunk.provider
        );

        if (result && result.klines.length > 0) {
          for (const trade of chunk.trades) {
            try {
              const timeStr = trade.entryDate || trade.date;
              const timestamp = new Date(timeStr).getTime();

              const tradeKlines = result.klines.filter(k => Number(k.time) <= timestamp);
              const recentKlines = tradeKlines.slice(-25);

              if (recentKlines.length >= 14) {
                const atr = calculator.calculateATR(recentKlines, 14);

                if (atr && !atr.isNaN()) {
                  patchJournalEntry(trade.id, {
                    atrValue: atr,
                    provider: trade.provider || result.provider,
                  });
                  clearRepairCooldown("atr", trade.id);
                } else {
                  markRepairCooldown("atr", trade.id);
                  failed++;
                }
              } else {
                markRepairCooldown("atr", trade.id);
                failed++;
              }
            } catch {
              markRepairCooldown("atr", trade.id);
              failed++;
            } finally {
              processed++;
              onProgress(
                processed,
                total,
                `Repariere ${trade.symbol} (${trade.date})...`,
              );
            }
          }
        } else {
          for (const trade of chunk.trades) {
            markRepairCooldown("atr", trade.id);
            failed++;
            processed++;
            onProgress(
              processed,
              total,
              `Repariere ${trade.symbol} (${trade.date})...`,
            );
          }
        }
      } catch (e) {
        logger.error(
          "journal",
          `[DataRepair] Failed to repair ${chunk.symbol}`,
          e,
        );
        for (const trade of chunk.trades) {
          markRepairCooldown("atr", trade.id);
          failed++;
          processed++;
          onProgress(
            processed,
            total,
            `Repariere ${trade.symbol} (${trade.date})...`,
          );
        }
      }
    }));

    await Promise.all(promises);

    const successCount = total - failed;
    onProgress(
      total,
      total,
      failed > 0
        ? `Reparatur abgeschlossen. ${successCount} erfolgreich, ${failed} fehlgeschlagen.`
        : "Reparatur abgeschlossen.",
    );
  },

  /**
   * Scans for closed real trades with valid entry/exit timestamps that are missing MFE or MAE.
   */
  scanForMissingMfeMae(respectCooldown = false): number {
    const trades = journalRepairPort().entries;
    let count = 0;
    for (const t of trades) {
      if (
        !t.isPaper &&
        isClosedTradeStatus(t.status) &&
        (t.mfe === undefined || t.mae === undefined) &&
        Boolean(t.entryDate && t.exitDate) &&
        (!respectCooldown || !isOnRepairCooldown("mfe", t.id))
      ) {
        const s = new Date(t.entryDate!).getTime();
        const e = new Date(t.exitDate!).getTime();
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
          count++;
        }
      }
    }
    return count;
  },

  /**
   * Repairs MFE/MAE by fetching historical data during the trade's lifetime.
   */
  async repairMfeMae(
    onProgress: (current: number, total: number, message: string) => void,
    respectCooldown: boolean = false,
  ) {
    const allTrades = journalRepairPort().entries;
    const targets = allTrades.filter(
      (t) =>
        !t.isPaper &&
        isClosedTradeStatus(t.status) &&
        (t.mfe === undefined || t.mae === undefined) &&
        Boolean(t.entryDate && t.exitDate) &&
        (!respectCooldown || !isOnRepairCooldown("mfe", t.id)),
    );

    const total = targets.length;
    if (total === 0) {
      onProgress(0, 0, "Keine Trades für MFE/MAE-Reparatur.");
      return;
    }

    let processed = 0;
    let failed = 0;
    const Decimal = (await import("decimal.js")).default;

    const limit = pLimit(5); // Concurrency limit

    // Helper to parse interval to ms
    const parseIntervalMs = (inv: string) => {
      const unit = inv.slice(-1);
      const val = parseInt(inv.slice(0, -1)) || 1;
      switch(unit) {
        case 'm': return val * 60 * 1000;
        case 'h': return val * 60 * 60 * 1000;
        case 'd': return val * 24 * 60 * 60 * 1000;
        case 'w': return val * 7 * 24 * 60 * 60 * 1000;
        default: return 5 * 60 * 1000; // default 5m
      }
    };

    // Group by symbol, provider, and duration-derived interval
    const chunks: {
      symbol: string;
      provider?: "bitunix" | "bitget" | "custom";
      interval: string;
      msPerCandle: number;
      startTs: number;
      endTs: number;
      trades: typeof targets;
    }[] = [];

    const symbolGroups = new Map<string, { interval: string; trades: typeof targets }>();
    for (const t of targets) {
      if (!t.entryDate || !t.exitDate) {
        failed++;
        processed++;
        onProgress(processed, total, `Skipped ${t.symbol}...`);
        continue;
      }
      const s = new Date(t.entryDate).getTime();
      const e = new Date(t.exitDate).getTime();
      if (isNaN(s) || isNaN(e) || e <= s) {
        failed++;
        processed++;
        onProgress(processed, total, `Skipped ${t.symbol}...`);
        continue;
      }
      const tradeInterval = selectMfeMaeInterval(t.entryDate, t.exitDate);
      const k = `${t.symbol}_${t.provider || 'default'}_${tradeInterval}`;
      if (!symbolGroups.has(k)) {
        symbolGroups.set(k, { interval: tradeInterval, trades: [] });
      }
      symbolGroups.get(k)!.trades.push(t);
    }

    for (const { interval: chunkInterval, trades: groupTrades } of symbolGroups.values()) {
      const msPerCandle = parseIntervalMs(chunkInterval);
      const MAX_SPAN_MS = 900 * msPerCandle; // safe limit < 1000

      // Sort by entry time
      groupTrades.sort((a, b) => new Date(a.entryDate!).getTime() - new Date(b.entryDate!).getTime());

      let currentChunk: typeof chunks[0] | null = null;
      for (const t of groupTrades) {
        const s = new Date(t.entryDate!).getTime();
        const e = new Date(t.exitDate!).getTime();

        if (!currentChunk) {
          currentChunk = {
            symbol: t.symbol,
            provider: t.provider,
            interval: chunkInterval,
            msPerCandle,
            startTs: s,
            endTs: e,
            trades: [t],
          };
        } else {
          const proposedEnd = Math.max(currentChunk.endTs, e);
          if (proposedEnd - currentChunk.startTs <= MAX_SPAN_MS) {
            currentChunk.endTs = proposedEnd;
            currentChunk.trades.push(t);
          } else {
            chunks.push(currentChunk);
            currentChunk = {
              symbol: t.symbol,
              provider: t.provider,
              interval: chunkInterval,
              msPerCandle,
              startTs: s,
              endTs: e,
              trades: [t],
            };
          }
        }
      }
      if (currentChunk) chunks.push(currentChunk);
    }

    const promises = chunks.map((chunk) => limit(async () => {
      try {
        // Page across provider per-call caps so chunks wider than one
        // response are fully assembled; never trust a partial window (BUG-0479).
        const result = await fetchKlinesForRange(
          chunk.symbol,
          chunk.interval,
          chunk.startTs,
          chunk.endTs,
          chunk.provider
        );

        if (result && result.klines.length > 0) {
          for (const trade of chunk.trades) {
            try {
              const startTs = new Date(trade.entryDate!).getTime();
              const endTs = new Date(trade.exitDate!).getTime();

              const tradeKlines = result.klines.filter(k => {
                const kt = Number(k.time);
                return kt + chunk.msPerCandle > startTs && kt <= endTs;
              });

              // Abort instead of persisting a truncated calculation: a partial
              // window would stamp the journal with wrong MFE/MAE forever.
              if (tradeKlines.length > 0 && repairWindowCovers(tradeKlines, startTs, endTs, chunk.msPerCandle)) {
                let highest = new Decimal(0);
                let lowest = new Decimal(tradeKlines[0].low);

                for (const k of tradeKlines) {
                  const h = new Decimal(k.high);
                  const l = new Decimal(k.low);
                  if (h.gt(highest)) highest = h;
                  if (l.lt(lowest)) lowest = l;
                  if (new Decimal(lowest).eq(0)) lowest = l;
                }

                const entryPrice = new Decimal(trade.entryPrice);
                let mfe = new Decimal(0);
                let mae = new Decimal(0);

                if (trade.tradeType?.toLowerCase() === "long") {
                  mfe = highest.minus(entryPrice);
                  mae = entryPrice.minus(lowest);
                } else {
                  mfe = entryPrice.minus(lowest);
                  mae = highest.minus(entryPrice);
                }

                patchJournalEntry(trade.id, {
                  mfe: mfe,
                  mae: mae,
                  provider: trade.provider || result.provider,
                });
                clearRepairCooldown("mfe", trade.id);
              } else {
                markRepairCooldown("mfe", trade.id);
                failed++;
              }
            } catch {
              markRepairCooldown("mfe", trade.id);
              failed++;
            } finally {
              processed++;
              onProgress(processed, total, `MFE/MAE für ${trade.symbol}...`);
            }
          }
        } else {
          for (const trade of chunk.trades) {
            markRepairCooldown("mfe", trade.id);
            failed++;
            processed++;
            onProgress(processed, total, `MFE/MAE für ${trade.symbol}...`);
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg !== "apiErrors.symbolNotFound") {
          logger.error(
            "journal",
            `[DataRepair] MFE/MAE Err ${chunk.symbol}`,
            e,
          );
        }
        for (const trade of chunk.trades) {
          markRepairCooldown("mfe", trade.id);
          failed++;
          processed++;
          onProgress(processed, total, `MFE/MAE für ${trade.symbol}...`);
        }
      }
    }));

    await Promise.all(promises);

    const successCount = total - failed;
    onProgress(
      total,
      total,
      failed > 0
        ? `MFE/MAE Berechnungen fertig. ${successCount} erfolgreich, ${failed} fehlgeschlagen.`
        : "MFE/MAE Berechnungen fertig.",
    );
  },

  /**
   * Scans for symbols on real trades that do not match the clean format (e.g. uppercase, no separators).
   */
  scanForInvalidSymbols(): number {
    const trades = journalRepairPort().entries;
    let count = 0;
    for (const t of trades) {
      if (t.isPaper) continue;
      const clean = normalizeSymbol(t.symbol, "default");
      if (t.symbol !== clean) {
        count++;
      }
    }
    return count;
  },

  /**
   * Normalizes symbols on real trades to standard format (e.g. BTCUSDT).
   */
  async repairSymbols(
    onProgress: (current: number, total: number, message: string) => void,
  ) {
    const allTrades = journalRepairPort().entries;
    const targets = allTrades.filter(
      (t) => !t.isPaper && t.symbol !== normalizeSymbol(t.symbol, "default"),
    );

    const total = targets.length;
    if (total === 0) {
      onProgress(0, 0, "Symbole bereits sauber.");
      return;
    }

    for (const trade of targets) {
      const clean = normalizeSymbol(trade.symbol, "default");

      if (clean !== trade.symbol) {
        patchJournalEntry(trade.id, {
          symbol: clean,
        });
      }
    }

    onProgress(total, total, "Symbole bereinigt.");
  },
};
