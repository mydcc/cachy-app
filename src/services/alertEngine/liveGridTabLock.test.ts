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

import { describe, it, expect } from "vitest";

import { acquireLiveTabLock, type TabLocks } from "./liveGridTabLock";

/** The Web Locks API's `ifAvailable` behaviour, shared between "tabs". */
function fakeLocks(): TabLocks {
  const held = new Set<string>();
  return {
    // Like the browser: the lock is granted at request time, the callback
    // runs later.
    request(name, _options, callback) {
      if (held.has(name)) return Promise.resolve().then(() => callback(null));
      held.add(name);
      return Promise.resolve()
        .then(() => callback({ name }))
        .finally(() => held.delete(name));
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("FEAT-0879 H9 — one tab trades live", () => {
  it("lets the first tab trade and keeps the second one out", async () => {
    const locks = fakeLocks();

    const first = acquireLiveTabLock(locks);
    const second = acquireLiveTabLock(locks);
    await flush();

    expect(first.held()).toBe(true);
    expect(second.held()).toBe(false);
    first.release();
    second.release();
  });

  it("hands the lock to a tab that asks again after the first let go", async () => {
    const locks = fakeLocks();
    const first = acquireLiveTabLock(locks);
    await flush();
    first.release();
    await flush();

    const next = acquireLiveTabLock(locks);
    await flush();

    expect(next.held()).toBe(true);
    next.release();
  });

  it("holds nothing where the browser offers no locks: no tab may trade unseen", async () => {
    const lock = acquireLiveTabLock(undefined);
    await flush();

    expect(lock.held()).toBe(false);
  });

  it("holds nothing before the browser answered", () => {
    const lock = acquireLiveTabLock(fakeLocks());

    expect(lock.held()).toBe(false);
    lock.release();
  });
});
