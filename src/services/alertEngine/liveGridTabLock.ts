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
 * FEAT-0879 stage 3b (H9) — one tab trades live.
 *
 * Every open tab runs its own grid runtime over the same stored grids. Two of
 * them executing one live grid would lay its ladder twice at the venue and
 * count its budget once. The tab that holds this lock executes; any other
 * reads live grids as running elsewhere and places nothing. Where the
 * browser offers no locks at all, no tab holds it: unseen is not alone.
 */

/** The slice of the Web Locks API this needs (`navigator.locks`). */
export interface TabLocks {
  request(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: { name: string } | null) => Promise<unknown> | unknown,
  ): Promise<unknown>;
  request(
    name: string,
    callback: (lock: { name: string }) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

export interface LiveTabLock {
  /** Whether this tab is the one that trades live. */
  held(): boolean;
  /** The browser offers no locks: no tab will ever hold one. */
  readonly unsupported?: boolean;
  /** Let go, so another tab can take over. */
  release(): void;
  /** Runs `fn` when this tab trades live: now, or once the other tab lets go. */
  whenHeld(fn: () => void): void;
}

export const LIVE_TAB_LOCK_NAME = "cachy-live-grids";

export function acquireLiveTabLock(locks: TabLocks | undefined): LiveTabLock {
  let held = false;
  let granted = false;
  let queued = false;
  let release: () => void = () => undefined;
  let released = false;
  const waiting: Array<() => void> = [];

  const hold = (lock: { name: string } | null): Promise<void> | undefined => {
    if (lock === null || released) return undefined;
    granted = true;
    held = true;
    for (const fn of waiting.splice(0)) fn();
    // The lock lasts as long as this promise stays pending.
    return new Promise<void>((resolve) => {
      release = () => {
        held = false;
        resolve();
      };
    });
  };

  if (locks !== undefined) {
    void locks
      .request(LIVE_TAB_LOCK_NAME, { ifAvailable: true }, hold)
      .then(() => {
        // Another tab holds it: queue behind it and take over when it lets go.
        if (granted || queued || released) return;
        queued = true;
        return locks.request(LIVE_TAB_LOCK_NAME, hold);
      })
      .catch(() => {
        held = false;
      });
  }

  return {
    unsupported: locks === undefined,
    held: () => held,
    release() {
      released = true;
      release();
    },
    whenHeld(fn) {
      if (held) fn();
      else waiting.push(fn);
    },
  };
}
