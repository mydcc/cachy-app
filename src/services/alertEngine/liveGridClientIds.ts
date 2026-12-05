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

import { BitunixApiError } from "../trade/tradeErrors";

/**
 * Whether the venue frees a `clientId` once its order has ended is not
 * documented, so an id that was accepted is never sent again: later orders of
 * the same slot and leg carry a cycle suffix. A request nobody answered keeps
 * its id, so the venue can still refuse the double.
 */

/** Bitunix: "Client ID duplicate". */
const DUPLICATE_CLIENT_ID = "30042";

const MAX_TRACKED_IDS = 2000;

export interface ClientCycleStore {
  read: () => Readonly<Record<string, unknown>>;
  write: (all: Record<string, number>) => void;
}

export interface ClientIdCycles {
  /** The id the next order of this slot and leg goes out under. */
  wire: (clientId: string) => string;
  /** The id `wire` named is taken: the next order gets a new one. */
  advance: (clientId: string) => void;
}

export function isDuplicateClientId(error: unknown): boolean {
  return error instanceof BitunixApiError && String(error.code) === DUPLICATE_CLIENT_ID;
}

export function createClientIdCycles(store?: ClientCycleStore): ClientIdCycles {
  const cycles = new Map<string, number>();
  for (const [id, cycle] of Object.entries(store?.read() ?? {})) {
    if (typeof cycle === "number" && Number.isSafeInteger(cycle) && cycle > 0) cycles.set(id, cycle);
  }
  return {
    wire(clientId) {
      const cycle = cycles.get(clientId);
      return cycle === undefined ? clientId : `${clientId}:c${cycle}`;
    },
    advance(clientId) {
      const next = (cycles.get(clientId) ?? 0) + 1;
      cycles.delete(clientId);
      cycles.set(clientId, next);
      while (cycles.size > MAX_TRACKED_IDS) cycles.delete(cycles.keys().next().value as string);
      try {
        store?.write(Object.fromEntries(cycles));
      } catch {
        // Kept in memory; after a reload the venue's duplicate answer moves it on.
      }
    },
  };
}
