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
 * BUG-1045 — the stop the exchange holds, or last held, on a position. Shown in
 * the journal and never counted for R: a plan can be moved in place, so it says
 * nothing about the risk taken at the opening.
 */

import type { Decimal } from "decimal.js";
import { buildTpslReadQueryParams } from "../utils/exchange/venueQueries";
import { exchangeSignedFetch, type ExchangeKeys, type SignedFetch } from "../utils/exchange/browserSigning";
import { priceOf } from "./syncOpenPositions";
import { readLegFields } from "./tpslNormalize";
import { tpSlRowScope } from "./tpSlRowScope";

/** A TP/SL row, resting or ended, as far as the current stop needs it. */
export interface TpSlStopRow {
  positionId?: string;
  symbol?: string;
  status?: string;
  slPrice?: string | number | null;
}

/** `read: false` settles nothing: what the journal holds stays. */
export type CurrentStop = { read: false } | { read: true; price: Decimal | undefined };

const NOT_READ: CurrentStop = { read: false };

/** Ended rows that rested to the end; a cancelled one was replaced or removed. */
const LASTED = new Set(["FILLED", "SYSTEM_CANCELED"]);
const REMOVED = new Set(["CANCELED"]);

const namesStop = (row: TpSlStopRow): boolean => !/^-?0*\.?0*$/.test(String(row.slPrice ?? "").trim());

const ofPosition = (rows: readonly TpSlStopRow[], positionId: string) =>
  rows.filter((row) => String(row.positionId ?? "") === positionId && namesStop(row));

/**
 * The position plan's stop; without one, the only stop. Several others at
 * different prices are unknown rather than picked from.
 */
function chosen(rows: readonly TpSlStopRow[], size: Decimal | undefined): CurrentStop {
  const stops = rows.map((row) => priceOf(row.slPrice));
  if (stops.some((stop) => stop === undefined)) return NOT_READ;
  const whole = rows.filter((row) => {
    const fields = row as Record<string, unknown>;
    return tpSlRowScope(readLegFields(fields, "tp"), readLegFields(fields, "sl"), size) === "position";
  });
  if (whole.length === 1) return { read: true, price: priceOf(whole[0].slPrice) };
  const [first] = stops;
  return { read: true, price: stops.every((stop) => stop!.eq(first!)) ? first : undefined };
}

export interface StopPosition {
  positionId: string;
  symbol: string;
  size: Decimal | undefined;
}

/** From the resting list of an open position; `rows` is `null` when it could not be read. */
export function restingStopOf(rows: readonly TpSlStopRow[] | null, position: StopPosition): CurrentStop {
  if (rows === null || position.positionId === "") return NOT_READ;
  // A stop that names no position may be this one's.
  if (rows.some((row) => !row.positionId && row.symbol === position.symbol && namesStop(row))) return NOT_READ;
  return chosen(ofPosition(rows, position.positionId), position.size);
}

/** From the ended rows of a closed position; `completeFrom` as the order reader names it. */
export function endedStopOf(
  rows: readonly TpSlStopRow[],
  completeFrom: number,
  position: StopPosition & { openedAt: number },
): CurrentStop {
  if (position.positionId === "" || position.openedAt <= 0 || position.openedAt < completeFrom) return NOT_READ;
  const own = ofPosition(rows, position.positionId);
  // No row at all says nothing; the stop may have been seen while it rested.
  if (own.length === 0) return NOT_READ;
  const status = (row: TpSlStopRow) => String(row.status ?? "").toUpperCase();
  if (own.some((row) => !LASTED.has(status(row)) && !REMOVED.has(status(row)))) return NOT_READ;
  return chosen(own.filter((row) => LASTED.has(status(row))), position.size);
}

/** The field to write over an entry, or nothing where the lists settled nothing. */
export const currentStopField = (stop: CurrentStop): { currentStopPrice?: Decimal } =>
  stop.read ? { currentStopPrice: stop.price } : {};

const PAGE = 100;
const MAX_PAGES = 5;

/**
 * All resting TP/SL rows of the account, or `null` when they cannot be read
 * completely: a row not seen may be the stop.
 */
export async function readRestingStops(
  keys: ExchangeKeys,
  fetchFn: SignedFetch,
): Promise<TpSlStopRow[] | null> {
  const rows: TpSlStopRow[] = [];
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = { limit: String(PAGE), ...(page > 0 ? { skip: String(page * PAGE) } : {}) };
      const response = await exchangeSignedFetch({
        cachyPath: "/api/tpsl",
        action: "pending",
        keys,
        fetchFn,
        payload: { exchange: "bitunix", action: "pending", params },
        queryParams: buildTpslReadQueryParams(params),
      });
      if (!response.ok) throw new Error("non-OK response");
      const answer = (await response.json()) as { rows?: unknown; error?: unknown };
      const chunk = Array.isArray(answer) ? answer : answer?.rows;
      if (answer?.error || !Array.isArray(chunk) || chunk.some((row) => !row || typeof row !== "object")) {
        throw new Error("answer without a readable list");
      }
      rows.push(...(chunk as TpSlStopRow[]));
      if (chunk.length < PAGE) return rows;
    }
    throw new Error("page limit reached");
  } catch (e) {
    console.warn("[Sync] Resting TP/SL orders could not be read; known stops stay", e);
    return null;
  }
}
