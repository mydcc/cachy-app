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

import { SYNC_ORDER_SOURCES, type SyncOrderSource } from "../utils/exchange/venueQueries";
import { parseTimestamp } from "../utils/utils";

/** The venue's maximum. */
export const ORDERS_PAGE_SIZE = 100;
/**
 * A walk bound per list, not a target: a corrupt cursor could otherwise keep
 * the loop asking for pages forever. 50 pages is just under five thousand orders.
 */
export const ORDERS_MAX_PAGES = 50;

/** One page of `/api/sync/orders`; `nextEndTime` is the oldest creation time on it. */
interface OrderPage<T> {
  data?: T[];
  nextEndTime?: number | null;
}

type ReadPage<T> = (source: SyncOrderSource, endTime: number | undefined) => Promise<OrderPage<T>>;

const keyOf = (order: object): string => {
  const { orderId, id } = order as { orderId?: unknown; id?: unknown };
  return String(orderId ?? id ?? JSON.stringify(order));
};

/** `completeFrom` is the time from which no order of the list is missing; 0 when it was read to its end. */
async function readList<T extends object>(source: SyncOrderSource, readPage: ReadPage<T>) {
  const orders = new Map<string, T>();
  let endTime: number | undefined;
  /** Oldest time read so far, and the size of the page before. */
  let reached: number | undefined;
  let size = 0;
  let reason: unknown = "page limit reached";

  for (let page = 0; page < ORDERS_MAX_PAGES; page++) {
    let answer: OrderPage<T>;
    try {
      answer = await readPage(source, endTime);
    } catch (e) {
      reason = e;
      break;
    }
    if (!Array.isArray(answer?.data) || answer.data.some((order) => !order)) {
      reason = "answer without a readable list";
      break;
    }
    if (answer.data.length === 0) {
      // Nothing older. Not proven if known orders are gone, or the last moment filled its page.
      const ended = reached === undefined || (endTime! <= reached && size < ORDERS_PAGE_SIZE);
      if (ended) return { orders: [...orders.values()], completeFrom: 0 };
      reason = "ended without proof";
      break;
    }
    // Pages overlap, so one of unknown orders alone means some between are missing.
    if (reached !== undefined && !answer.data.some((order) => orders.has(keyOf(order)))) {
      reason = "gap between two pages";
      break;
    }
    for (const order of answer.data) orders.set(keyOf(order), order);

    const oldest = answer.nextEndTime;
    if (typeof oldest !== "number" || (endTime !== undefined && oldest > endTime)) {
      reason = "no older page to ask for";
      break;
    }
    // A page can split the orders of its last moment, and whether the venue's end
    // time is inclusive is not documented. One more covers that moment either way;
    // once nothing older comes, step below it.
    endTime = endTime !== undefined && oldest === reached ? endTime - 1 : oldest + 1;
    reached = oldest;
    size = answer.data.length;
  }

  console.warn(`Order sync incomplete (${source}):`, reason);
  // In milliseconds, also where the venue names seconds.
  const completeFrom = reached === undefined ? Infinity : parseTimestamp(reached + 1);
  return { orders: [...orders.values()], completeFrom };
}

/**
 * The account's order history from the venue's three lists (BUG-1049). Each is
 * walked by its own times, as one cursor for all would follow the densest list
 * and skip orders of the others. A list that cannot be read to its end is named.
 */
export async function readOrderHistory<T extends object>(
  readPage: ReadPage<T>,
): Promise<{
  orders: T[];
  incomplete: SyncOrderSource[];
  lists: Record<SyncOrderSource, { orders: T[]; completeFrom: number }>;
}> {
  const lists = await Promise.all(SYNC_ORDER_SOURCES.map((source) => readList(source, readPage)));
  return {
    orders: lists.flatMap((list) => list.orders),
    incomplete: SYNC_ORDER_SOURCES.filter((_, i) => lists[i].completeFrom > 0),
    lists: Object.fromEntries(SYNC_ORDER_SOURCES.map((source, i) => [source, lists[i]])) as Record<
      SyncOrderSource,
      (typeof lists)[number]
    >,
  };
}
