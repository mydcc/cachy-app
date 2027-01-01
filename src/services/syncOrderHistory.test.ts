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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ORDERS_MAX_PAGES, ORDERS_PAGE_SIZE, readOrderHistory } from "./syncOrderHistory";
import type { SyncOrderSource } from "../utils/exchange/venueQueries";

interface Row {
  orderId?: string;
  id?: string;
  ctime?: number;
}

const T = 1_700_000_000_000;
const rows = (name: string, count: number, step: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ orderId: `${name}-${i}`, ctime: T - i * step }));

/** Pages as the route answers them: newest first, the cursor is the oldest time. */
const venue =
  (lists: Partial<Record<SyncOrderSource, Row[]>>, size = ORDERS_PAGE_SIZE, inclusive = true) =>
  async (source: SyncOrderSource, endTime: number | undefined) => {
    const data = (lists[source] ?? []).filter((r) => endTime === undefined || (r.ctime ?? 0) < endTime + (inclusive ? 1 : 0)).slice(0, size);
    const times = data.flatMap((r) => (r.ctime ? [r.ctime] : []));
    return { data, nextEndTime: times.length > 0 ? Math.min(...times) : null };
  };
const ids = (orders: Row[]) => orders.map((o) => o.orderId ?? o.id).sort();

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** The history plus the time from which all lists are complete. */
async function readHistory(...args: Parameters<typeof readOrderHistory>) {
  const result = await readOrderHistory(...args);
  return { ...result, completeFrom: Math.max(...Object.values(result.lists).map((list) => list.completeFrom)) };
}

describe("readOrderHistory (BUG-1049)", () => {
  it("returns every order of a dense and a sparse list, once", async () => {
    const lists = { trade: rows("trade", 250, 1_000), tpsl: rows("tpsl", 3, 90_000_000) };
    const result = await readHistory(venue(lists));
    expect(result).toMatchObject({ incomplete: [], completeFrom: 0 });
    expect(ids(result.orders)).toEqual(ids([...lists.trade, ...lists.tpsl]));
  });

  // Whether the venue's end time is inclusive is not documented.
  it.each([true, false])("returns orders of one moment that a page splits, end time inclusive: %s", async (inclusive) => {
    const trade = [...rows("trade", 99, 1_000), ...["a", "b", "c"].map((orderId) => ({ orderId, ctime: T - 99_000 })), { orderId: "old", ctime: T - 200_000 }];
    const result = await readHistory(venue({ trade }, ORDERS_PAGE_SIZE, inclusive));
    expect(ids(result.orders)).toEqual(ids(trade));
    expect(result).toMatchObject({ incomplete: [], completeFrom: 0 });
  });

  // BUG-1045: the venue has no list of trigger orders; asked for, it made every sync incomplete.
  it("asks only for the lists the venue has", async () => {
    const read = vi.fn(venue({}));
    await readHistory(read);
    expect(read.mock.calls.map(([source]) => source).sort()).toEqual(["tpsl", "trade"]);
  });

  it("keeps rows without an id apart", async () => {
    const tpsl = [{ id: "1", ctime: T }, { ctime: T - 1 }, { ctime: T - 2 }];
    const result = await readHistory(venue({ tpsl }));
    expect(result.orders).toHaveLength(3);
  });

  it("returns a row once that changed between two pages, as it was read last", async () => {
    let call = 0;
    const result = await readHistory(async (source, endTime) => {
      const page = await venue({ tpsl: [{ id: "1", ctime: T }] })(source, endTime);
      return { ...page, data: page.data.map((row) => ({ ...row, status: `read-${++call}` })) };
    });
    expect(result.orders).toEqual([{ id: "1", ctime: T, status: "read-3" }]);
  });

  it.each<[string, unknown]>([
    ["is null", null],
    ["holds an empty row", { data: [null], nextEndTime: null }],
  ])("keeps the other lists where an answer %s", async (_case, answer) => {
    const read = venue({ trade: rows("trade", 2, 1_000) });
    const result = await readHistory(async (source, endTime) =>
      source === "tpsl" ? (answer as { data: Row[]; nextEndTime: null }) : read(source, endTime),
    );
    expect(result).toMatchObject({ incomplete: ["tpsl"], completeFrom: Infinity });
    expect(result.orders).toHaveLength(2);
  });

  it("names a list that ends before the orders already read from it", async () => {
    let call = 0;
    const read = venue({ tpsl: rows("tpsl", 3, 1_000) });
    const result = await readHistory(async (source, endTime) =>
      source === "tpsl" && ++call > 1 ? { data: [], nextEndTime: null } : read(source, endTime),
    );
    expect(result).toMatchObject({ incomplete: ["tpsl"], completeFrom: T - 2_000 + 1 });
    expect(result.orders).toHaveLength(3);
  });

  it.each<[string, number, number]>([
    ["at once", 1, Infinity],
    ["on its second page", 2, T - 99_000 + 1],
  ])("names a list that fails %s and keeps the others", async (_case, failing, completeFrom) => {
    const read = venue({ trade: rows("trade", 250, 1_000), tpsl: rows("tpsl", 3, 1_000) });
    let calls = 0;
    const result = await readHistory(async (source, endTime) => {
      if (source === "trade" && ++calls === failing) throw new Error("down");
      return read(source, endTime);
    });
    expect(result).toMatchObject({ incomplete: ["trade"], completeFrom });
    expect(ids(result.orders)).toEqual(expect.arrayContaining(["tpsl-0", "tpsl-1", "tpsl-2"]));
    expect(result.orders).toHaveLength(failing === 1 ? 3 : 103);
  });

  it("names a list that is longer than the page limit", async () => {
    const tpsl = rows("tpsl", ORDERS_MAX_PAGES + 5, 1_000);
    const result = await readHistory(venue({ tpsl }, 2));
    expect(result.incomplete).toEqual(["tpsl"]);
    // Two per page, the first of them known from the page before.
    expect(result.completeFrom).toBe(tpsl[ORDERS_MAX_PAGES].ctime! + 1);
  });

  it.each<[string, { data?: Row[]; nextEndTime?: number | null }]>([
    ["names no time to go on from", { data: [{ orderId: "1" }], nextEndTime: null }],
    ["carries no list", {}],
  ])("names a list whose answer %s", async (_case, answer) => {
    const result = await readHistory(async (source) => (source === "tpsl" ? answer : { data: [], nextEndTime: null }));
    expect(result).toMatchObject({ incomplete: ["tpsl"], completeFrom: Infinity });
  });

  it("stops at an endpoint that ignores the end time", async () => {
    const read = vi.fn(async (source: SyncOrderSource) =>
      source === "tpsl" ? { data: [{ orderId: "1", ctime: T }], nextEndTime: T } : { data: [], nextEndTime: null },
    );
    const result = await readHistory(read);
    expect(result.incomplete).toEqual(["tpsl"]);
    expect(result.orders).toHaveLength(1);
    expect(read.mock.calls.filter(([source]) => source === "tpsl")).toHaveLength(4);
  });

  it("gives the time it is complete from in milliseconds where the venue names seconds", async () => {
    const seconds = T / 1000;
    const read = venue({ tpsl: [{ orderId: "1", ctime: seconds }] });
    let calls = 0;
    const result = await readHistory(async (source, endTime) => {
      if (source === "tpsl" && ++calls === 2) throw new Error("down");
      return read(source, endTime);
    });
    expect(result.completeFrom).toBe(T + 1000);
  });

  // The venue may cap a page below the size asked for.
  it.each([[true, 100], [false, 100], [true, 50], [false, 50]])("names a list where one moment fills a whole page, end time inclusive: %s, %s a page", async (inclusive, size) => {
    const trade = [...Array.from({ length: ORDERS_PAGE_SIZE + 1 }, (_, i) => ({ orderId: `same-${i}`, ctime: T })), { orderId: "old", ctime: T - 1 }];
    const result = await readHistory(venue({ trade }, size, inclusive));
    expect(result).toMatchObject({ incomplete: ["trade"], completeFrom: T + 1 });
  });

  it("names a list whose oldest moment fills a whole page", async () => {
    const trade = Array.from({ length: ORDERS_PAGE_SIZE + 1 }, (_, i) => ({ orderId: `same-${i}`, ctime: T }));
    const result = await readHistory(venue({ trade }));
    expect(result).toMatchObject({ incomplete: ["trade"], completeFrom: T + 1 });
  });
});
