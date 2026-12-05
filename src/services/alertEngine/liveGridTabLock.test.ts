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

import { describe, it, expect, vi } from "vitest";

import { acquireLiveTabLock, type TabLocks } from "./liveGridTabLock";

/** The Web Locks API's queueing behaviour, shared between "tabs". */
function fakeLocks(): TabLocks {
  const holder = new Map<string, () => void>();
  const waiting = new Map<string, Array<() => void>>();

  const serveNext = (name: string): void => {
    if (holder.has(name)) return;
    waiting.get(name)?.shift()?.();
  };

  const run = (
    name: string,
    callback: (lock: { name: string } | null) => unknown,
  ): Promise<unknown> => {
    let letGo: () => void = () => undefined;
    // Held until the callback's promise settles, as the browser holds it.
    new Promise<void>((resolve) => (letGo = resolve));
    let released = false;
    const releaseLock = (): void => {
      if (released) return;
      released = true;
      holder.delete(name);
      letGo();
      serveNext(name);
    };
    holder.set(name, releaseLock);
    // Like the browser: the lock is granted at request time, the callback
    // runs later, and it is held until the callback's promise settles.
    return Promise.resolve()
      .then(() => callback({ name }))
      .finally(releaseLock);
  };

  return {
    request(
      name: string,
      optionsOrCallback: unknown,
      maybeCallback?: unknown,
    ): Promise<unknown> {
      const callback = (typeof optionsOrCallback === "function"
        ? optionsOrCallback
        : maybeCallback) as (lock: { name: string } | null) => unknown;
      const ifAvailable = typeof optionsOrCallback !== "function";
      if (holder.has(name)) {
        // `ifAvailable` answers null at once; a plain request waits its turn.
        if (ifAvailable) return Promise.resolve().then(() => callback(null));
        return new Promise((resolve) => {
          const queue = waiting.get(name) ?? [];
          queue.push(() => {
            void run(name, callback).then(resolve);
          });
          waiting.set(name, queue);
        });
      }
      return run(name, callback);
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

  it("takes over when the tab holding the lock lets go", async () => {
    const locks = fakeLocks();
    const first = acquireLiveTabLock(locks);
    await flush();
    const second = acquireLiveTabLock(locks);
    await flush();
    expect(first.held()).toBe(true);
    expect(second.held()).toBe(false);

    const onHeld = vi.fn();
    second.whenHeld(onHeld);
    expect(onHeld).not.toHaveBeenCalled();

    first.release();
    await flush();

    expect(second.held()).toBe(true);
    expect(onHeld).toHaveBeenCalledTimes(1);
    second.release();
  });

  it("runs a callback at once when this tab already trades", async () => {
    const lock = acquireLiveTabLock(fakeLocks());
    await flush();

    const onHeld = vi.fn();
    lock.whenHeld(onHeld);

    expect(onHeld).toHaveBeenCalledTimes(1);
    lock.release();
  });

  it("does not take over after it let go", async () => {
    const locks = fakeLocks();
    const first = acquireLiveTabLock(locks);
    await flush();
    const second = acquireLiveTabLock(locks);
    await flush();

    second.release();
    first.release();
    await flush();

    expect(second.held()).toBe(false);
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
