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

/** The venue's maximum. */
export const ORDERS_PAGE_SIZE = 100;
/**
 * A walk bound per list, not a target: a corrupt cursor could otherwise keep
 * the loop asking for pages forever. 50 pages is five thousand orders.
 */
export const ORDERS_MAX_PAGES = 50;

/** One page of `/api/sync/orders`; `nextEndTime` is the oldest opening time on it. */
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
  let reason: unknown = "page limit reached";

  for (let page = 0; page < ORDERS_MAX_PAGES; page++) {
    let answer: OrderPage<T>;
    try {
      answer = await readPage(source, endTime);
    } catch (e) {
      reason = e;
      break;
    }
    if (!Array.isArray(answer.data)) {
      reason = "answer without a list";
      break;
    }
    if (answer.data.length === 0) return { orders: [...orders.values()], completeFrom: 0 };
    for (const order of answer.data) orders.set(keyOf(order), order);

    const oldest = answer.nextEndTime;
    if (typeof oldest !== "number" || (endTime !== undefined && oldest > endTime)) {
      reason = "no older page to ask for";
      break;
    }
    // The end time is inclusive: orders of the page's last moment can continue
    // on the next one. A page of that moment alone has them all, unless it is full.
    if (oldest !== endTime) endTime = oldest;
    else if (answer.data.length < ORDERS_PAGE_SIZE) endTime = oldest - 1;
    else {
      reason = "one moment fills a whole page";
      break;
    }
  }

  console.warn(`Order sync incomplete (${source}):`, reason);
  return { orders: [...orders.values()], completeFrom: endTime === undefined ? Infinity : endTime + 1 };
}

/**
 * The account's order history from the venue's three lists (BUG-1049). Each is
 * walked by its own times: a shared cursor follows the densest list and skips
 * orders of the others. A list that cannot be read to its end is named.
 */
export async function readOrderHistory<T extends object>(
  readPage: ReadPage<T>,
): Promise<{ orders: T[]; incomplete: SyncOrderSource[]; completeFrom: number }> {
  const lists = await Promise.all(SYNC_ORDER_SOURCES.map((source) => readList(source, readPage)));
  return {
    orders: lists.flatMap((list) => list.orders),
    incomplete: SYNC_ORDER_SOURCES.filter((_, i) => lists[i].completeFrom > 0),
    completeFrom: Math.max(...lists.map((list) => list.completeFrom)),
  };
}
