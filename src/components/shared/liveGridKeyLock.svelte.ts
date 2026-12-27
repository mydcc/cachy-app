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

import { createSubscriber } from "svelte/reactivity";

import { liveGridLocksKeys } from "../../services/alertEngine/liveGrid";
import { readGrids, readGridStates, subscribeGridStore } from "../../services/alertEngine/gridStore";

/** Makes what reads the grids run again when they change, in this tab or another. */
export const watchGrids = createSubscriber((update) => {
  const off = subscribeGridStore(update);
  // Another tab's grids arrive as storage events, not through the store.
  window.addEventListener("storage", update);
  return () => {
    off();
    window.removeEventListener("storage", update);
  };
});

/** Reactive: whether a running live grid keeps this account's keys from being edited. */
export function areKeysLocked(accountId: string): boolean {
  watchGrids();
  try {
    return liveGridLocksKeys(readGrids(), readGridStates(), accountId);
  } catch {
    return true;
  }
}
