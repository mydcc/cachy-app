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

/**
 * BUG-1046 — closed positions for the History tab, with their TP/SL rows. Read
 * only. Everything is matched by position id. An amount the venue does not name
 * readably stays unknown: a zero would read as a measured result.
 */

import type { Decimal } from "decimal.js";
import { exchangeSignedFetch, type ExchangeKeys, type SignedFetch } from "../utils/exchange/browserSigning";
import { buildPositionsHistoryQueryParams, buildSyncOrdersQueryParams } from "../utils/exchange/venueQueries";
import { parseTimestamp } from "../utils/utils";
import { priceOf, venueAmount, venueResult } from "./syncOpenPositions";

export interface ClosedPosition {
  positionId: string;
  symbol: string;
  side?: string;
  leverage?: string;
  openedAt?: number;
  closedAt?: number;
  qty?: Decimal;
  entryPrice?: Decimal;
  closePrice?: Decimal;
  /** Trading fees, as a cost. */
  fee?: Decimal;
  /** As the venue states it: received is positive (FEAT-0913). */
  funding?: Decimal;
  /** The venue's result, net of fee and funding (BUG-1014). */
  net?: Decimal;
  /** `net + fee - funding`; unknown unless all three are read. */
  pricePnl?: Decimal;
}

export interface PositionStopRow {
  id: string;
  at?: number;
  status: string;
  slPrice?: Decimal;
  slQty?: Decimal;
  tpPrice?: Decimal;
  tpQty?: Decimal;
}

type Raw = Record<string, unknown>;

const timeOf = (raw: unknown): number | undefined =>
  typeof raw === "string" || typeof raw === "number" ? parseTimestamp(raw) || undefined : undefined;

export function toClosedPosition(raw: Raw): ClosedPosition | undefined {
  if (!raw.positionId || typeof raw.symbol !== "string" || !raw.symbol) return undefined;
  const fee = venueAmount(raw.fee)?.abs();
  const funding = venueAmount(raw.funding) ?? undefined;
  const net = venueResult(raw as Parameters<typeof venueResult>[0]) ?? undefined;
  return {
    positionId: String(raw.positionId),
    symbol: raw.symbol,
    side: typeof raw.side === "string" ? raw.side : undefined,
    leverage: raw.leverage ? String(raw.leverage) : undefined,
    openedAt: timeOf(raw.ctime),
    closedAt: timeOf(raw.mtime),
    qty: priceOf(raw.maxQty),
    entryPrice: priceOf(raw.entryPrice),
    closePrice: priceOf(raw.closePrice),
    fee,
    funding,
    net,
    pricePnl: net && fee && funding ? net.plus(fee).minus(funding) : undefined,
  };
}

async function listOf(response: Response): Promise<{ rows: Raw[]; nextEndTime?: unknown }> {
  const body = (await response.json()) as { data?: unknown; error?: unknown; nextEndTime?: unknown };
  if (body?.error) throw new Error(String(body.error));
  if (!response.ok || !Array.isArray(body?.data) || body.data.some((row) => !row || typeof row !== "object")) {
    throw new Error("apiErrors.fetchFailed");
  }
  return { rows: body.data as Raw[], nextEndTime: body.nextEndTime };
}

/** One page, newest first. Throws rather than answering with a shorter list. */
export async function readClosedPositions(
  keys: ExchangeKeys,
  page: { skip: number; limit: number },
  fetchFn: SignedFetch,
): Promise<{ positions: ClosedPosition[]; hasMore: boolean; nextSkip: number }> {
  const payload = { limit: page.limit, ...(page.skip > 0 ? { skip: page.skip } : {}) };
  const { rows } = await listOf(
    await exchangeSignedFetch({
      cachyPath: "/api/sync/positions-history",
      keys,
      fetchFn,
      payload,
      queryParams: buildPositionsHistoryQueryParams(payload),
    }),
  );
  return {
    positions: rows.flatMap((row) => toClosedPosition(row) ?? []),
    hasMore: rows.length >= page.limit,
    nextSkip: page.skip + rows.length,
  };
}

const PAGE = 100;
const MAX_PAGES = 5;
/** Room between the venue's order and position clocks. */
const SLACK_MS = 60_000;

const stopRow = (raw: Raw): PositionStopRow => ({
  id: String(raw.id ?? raw.orderId),
  at: timeOf(raw.ctime),
  status: String(raw.status ?? ""),
  slPrice: priceOf(raw.slPrice),
  slQty: priceOf(raw.slQty),
  tpPrice: priceOf(raw.tpPrice),
  tpQty: priceOf(raw.tpQty),
});

/**
 * The ended TP/SL rows of one position, oldest first. The venue filters by time
 * only, so it reads from the close back to the opening; `complete: false` when
 * it did not get that far.
 */
export async function readPositionStops(
  keys: ExchangeKeys,
  position: Pick<ClosedPosition, "positionId" | "openedAt" | "closedAt">,
  fetchFn: SignedFetch,
): Promise<{ rows: PositionStopRow[]; complete: boolean }> {
  const own = new Map<string, PositionStopRow>();
  let complete = false;
  let endTime = position.closedAt === undefined ? undefined : position.closedAt + SLACK_MS;
  /** Every row seen, the oldest time read, and the size of the page before. */
  const seen = new Set<string>();
  let reached: number | undefined;
  let size = 0;
  try {
    for (let page = 0; page < MAX_PAGES && !complete; page++) {
      const query = { limit: PAGE, ...(endTime === undefined ? {} : { endTime }) };
      const { rows, nextEndTime } = await listOf(
        await exchangeSignedFetch({
          cachyPath: "/api/sync/orders",
          keys,
          fetchFn,
          payload: { source: "tpsl", ...query },
          queryParams: buildSyncOrdersQueryParams(query),
        }),
      );
      if (rows.length === 0) {
        // The end only if no moment is left that filled its page.
        complete = reached === undefined || (endTime !== undefined && endTime <= reached && size < PAGE);
        break;
      }
      // Pages overlap: one of unknown rows alone means some between are missing.
      if (reached !== undefined && !rows.some((raw) => seen.has(stopRow(raw).id))) break;
      for (const raw of rows) {
        seen.add(stopRow(raw).id);
        if (String(raw.positionId) !== position.positionId) continue;
        const row = stopRow(raw);
        own.set(row.id, row);
      }
      const oldest = timeOf(nextEndTime);
      if (oldest === undefined || typeof nextEndTime !== "number") break;
      // No row of this position can be older than the position itself.
      complete = position.openedAt !== undefined && oldest < position.openedAt - SLACK_MS;
      // A page can split its last moment; step below it once nothing older comes.
      endTime = endTime !== undefined && nextEndTime === reached ? endTime - 1 : nextEndTime + 1;
      reached = nextEndTime;
      size = rows.length;
    }
  } catch (e) {
    console.warn("[History] TP/SL rows could not be read completely", e);
    complete = false;
  }
  return { rows: [...own.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)), complete };
}
