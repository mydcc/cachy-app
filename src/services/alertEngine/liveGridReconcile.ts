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
 * FEAT-0879 stage 3b (H3) — reading the venue's book into the cache.
 *
 * The cache starts unreadable and turns stale after a gap, a refusal or an
 * order nobody owns; nothing is placed until it was read again. The pending
 * list alone cannot recover a gap: an order that filled while nobody listened
 * is no longer pending, so it would simply vanish and its fill with it. Every
 * resting grid order missing from the list is therefore asked for by id.
 */

import { gridClientIdOf } from "./liveGridVenue";
import { isResting, type LiveBookOrder, type LiveBookPosition } from "./liveGridBook";
import type { LiveVenueBook, VenueSnapshot } from "./liveVenueBook";

export interface VenueReadPorts {
  /** The account's pending orders, as the venue lists them now. */
  pendingOrders: () => Promise<readonly LiveBookOrder[]>;
  positions: () => Promise<readonly LiveBookPosition[]>;
  /** One order's final state; `null` when the venue does not know it. */
  orderDetail: (orderId: string) => Promise<LiveBookOrder | null>;
}

export async function readVenueSnapshot(
  cached: readonly LiveBookOrder[],
  ports: VenueReadPorts,
): Promise<VenueSnapshot> {
  const [pending, positions] = await Promise.all([ports.pendingOrders(), ports.positions()]);
  const listed = new Set(pending.map((order) => order.orderId));
  const vanished = cached.filter(
    (order) =>
      isResting(order) &&
      !listed.has(order.orderId) &&
      order.clientId !== undefined &&
      gridClientIdOf(order.clientId) !== null,
  );
  const finals = await Promise.all(
    vanished.map(async (order) => {
      const detail = await ports.orderDetail(order.orderId);
      // Without it the fill (or the cancel) stays unknown, and a book that
      // guesses either way places against a ladder that is not there.
      if (detail === null) throw new Error(`order-detail-missing:${order.orderId}`);
      return detail;
    }),
  );
  return { orders: [...pending, ...finals], positions };
}

export interface VenueReconciler {
  /**
   * Reads the venue when the book owes a read; `true` once the book is
   * current. Concurrent callers share one read.
   */
  ensure(): Promise<boolean>;
}

export function createVenueReconciler(
  book: Pick<LiveVenueBook, "orders" | "applySnapshot" | "needsReconcile" | "beginRead" | "abortRead">,
  ports: VenueReadPorts,
  onError: (error: unknown) => void = () => undefined,
): VenueReconciler {
  let running: Promise<boolean> | null = null;

  const run = async (): Promise<boolean> => {
    book.beginRead();
    try {
      const snapshot = await readVenueSnapshot(book.orders(), ports);
      book.applySnapshot(snapshot);
      return true;
    } catch (error) {
      book.abortRead();
      // The book stays owed: placements remain refused until a read lands.
      onError(error);
      return false;
    }
  };

  return {
    ensure() {
      if (running !== null) return running;
      if (!book.needsReconcile()) return Promise.resolve(true);
      running = run().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
