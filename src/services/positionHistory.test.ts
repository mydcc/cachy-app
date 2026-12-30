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

import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPositionsHistoryQueryParams } from "../utils/exchange/venueQueries";
import { readClosedPositions, readPositionStops, toClosedPosition } from "./positionHistory";

const keys = { apiKey: "test-key", apiSecret: "test-secret" };
const raw = {
  positionId: "POS-1",
  symbol: "BTCUSDT",
  side: "LONG",
  maxQty: "0.1",
  entryPrice: "50000",
  closePrice: "51000",
  leverage: 10,
  fee: "0.5",
  funding: "-0.2",
  realizedPNL: "99.3",
  ctime: 1_700_000_000_000,
  mtime: 1_700_000_100_000,
};
const answers = (...bodies: unknown[]) => {
  let call = 0;
  const sent: Record<string, unknown>[] = [];
  const fetchFn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return { ok: true, json: async () => bodies[Math.min(call++, bodies.length - 1)] } as Response;
  });
  return { fetchFn, sent };
};
const figure = (value?: { toFixed(): string }) => value?.toFixed();

describe("BUG-1046 — a closed position's figures", () => {
  it("takes the venue's result as net and derives the price result from it", () => {
    const p = toClosedPosition(raw)!;
    expect([figure(p.net), figure(p.fee), figure(p.funding), figure(p.pricePnl)]).toEqual([
      "99.3",
      "0.5",
      "-0.2",
      "100",
    ]);
  });

  it.each([
    ["fee", "fee"],
    ["funding", "funding"],
    ["realizedPNL", "net"],
  ] as const)("leaves what needs an unread %s unknown, never 0", (field, figureName) => {
    const p = toClosedPosition({ ...raw, [field]: "n/a" })!;
    expect(p.pricePnl).toBeUndefined();
    expect(p[figureName]).toBeUndefined();
  });

  it("lists no row it cannot tell apart", () => {
    expect(toClosedPosition({ ...raw, positionId: undefined })).toBeUndefined();
  });

  it("pages with skip", async () => {
    expect(buildPositionsHistoryQueryParams({ limit: 20, skip: 40 })).toEqual({ limit: "20", skip: "40" });
    const { fetchFn, sent } = answers({ data: [raw] });
    const page = await readClosedPositions(keys, { skip: 20, limit: 20 }, fetchFn);
    expect(sent[0]).toMatchObject({ limit: 20, skip: 20 });
    expect([page.positions.length, page.hasMore, page.nextSkip]).toEqual([1, false, 21]);
  });

  it.each([{ error: "apiErrors.generic" }, { data: null }])("reports %j instead of an empty list", async (body) => {
    await expect(readClosedPositions(keys, { skip: 0, limit: 20 }, answers(body).fetchFn)).rejects.toThrow();
  });
});

describe("BUG-1046 — the TP/SL rows of one position", () => {
  const position = toClosedPosition(raw)!;
  const row = (id: string, ctime: number, over: Record<string, unknown> = {}) => ({
    id,
    positionId: "POS-1",
    slPrice: "49000",
    status: "CANCELED",
    ctime,
    ...over,
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps its own rows, oldest first, and reads back to its opening", async () => {
    const { fetchFn } = answers(
      {
        data: [row("B", raw.ctime + 50), row("X", raw.ctime + 40, { positionId: "POS-2" })],
        nextEndTime: raw.ctime + 40,
      },
      {
        data: [row("X", raw.ctime + 40, { positionId: "POS-2" }), row("A", raw.ctime + 10), row("OLD", raw.ctime - 120_000, { positionId: "POS-0" })],
        nextEndTime: raw.ctime - 120_000,
      },
    );
    const stops = await readPositionStops(keys, position, fetchFn);
    expect([stops.rows.map((r) => r.id), stops.complete]).toEqual([["A", "B"], true]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an empty page below a full one", Array.from({ length: 100 }, (_, i) => row(`F${i}`, raw.ctime + 10)), []],
    ["a page that shares no row with the one before", [row("A", raw.ctime + 30)], [row("B", raw.ctime + 5)]],
  ])("does not claim completeness after %s", async (_case, first, second) => {
    const { fetchFn } = answers(
      { data: first, nextEndTime: first[first.length - 1].ctime },
      { data: second, nextEndTime: second.length ? second[0].ctime : null },
      // Served again, then nothing older: without the overlap check this reads as the end.
      { data: second, nextEndTime: second.length ? second[0].ctime : null },
      { data: [], nextEndTime: null },
    );
    expect((await readPositionStops(keys, position, fetchFn)).complete).toBe(false);
  });

  it("says when it could not read back to the opening", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fetchFn } = answers(
      { data: [row("A", raw.ctime + 10)], nextEndTime: raw.ctime + 10 },
      { error: "apiErrors.generic" },
    );
    const stops = await readPositionStops(keys, position, fetchFn);
    expect([stops.rows.length, stops.complete]).toEqual([1, false]);
  });
});
