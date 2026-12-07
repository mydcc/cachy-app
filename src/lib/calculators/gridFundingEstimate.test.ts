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
import { Decimal } from "decimal.js";
import type { GridReplayFill } from "./gridBacktest";
import { estimateGridFunding, loadFundingSettlements, type FundingSettlement } from "./gridFundingEstimate";

const H = 3_600_000;
const D = (v: string | number) => new Decimal(v);

const fill = (candleIndex: number, side: "buy" | "sell", quantity = "1"): GridReplayFill => ({
  candleIndex,
  slotIndex: 0,
  leg: side === "buy" ? "open" : "close",
  side,
  price: D(100),
  quantity: D(quantity),
  liquidity: "maker",
  fee: D(0),
});
const at = (fundingTime: number, rate = "0.001", mark: string | null = "100"): FundingSettlement => ({
  fundingTime,
  fundingRate: D(rate),
  markPrice: mark === null ? null : D(mark),
});
const hours = [0, H, 2 * H, 3 * H];
const estimate = (fills: GridReplayFill[], settlements: FundingSettlement[], candleOpenTimes = hours, candleMs = H) =>
  estimateGridFunding({ fills, candleOpenTimes, candleMs, settlements });

describe("estimateGridFunding (FEAT-0904)", () => {
  it("charges a long the position it holds at the settlement, at the mark price", () => {
    const got = estimate([fill(0, "buy", "2")], [at(2 * H)]);
    expect(got?.paid.toString()).toBe("0.2");
    expect(got?.settlements).toBe(1);
  });

  it("pays a short at a positive rate and charges it at a negative one", () => {
    expect(estimate([fill(0, "sell")], [at(2 * H)])?.paid.toString()).toBe("-0.1");
    expect(estimate([fill(0, "sell")], [at(2 * H, "-0.001")])?.paid.toString()).toBe("0.1");
  });

  it("counts nothing before the opening, after the close or outside the replay", () => {
    const got = estimate([fill(1, "buy"), fill(2, "sell")], [at(H), at(3 * H), at(9 * H)]);
    expect(got?.paid.toString()).toBe("0");
    expect(got?.settlements).toBe(0);
  });

  it("takes the worse side of a candle the settlement falls inside", () => {
    const days = [0, 4 * H];
    // Opened somewhere in the first candle: the grid may have held it at 2 h.
    expect(estimate([fill(0, "buy")], [at(2 * H)], days, 4 * H)?.paid.toString()).toBe("0.1");
    // Closed somewhere in the second: it may still have held it at 6 h.
    expect(estimate([fill(0, "buy"), fill(1, "sell")], [at(6 * H)], days, 4 * H)?.paid.toString()).toBe("0.1");
  });

  it("charges what was reachable inside a candle whose fills cancel out", () => {
    const days = [0, 4 * H];
    const got = estimate([fill(1, "buy"), fill(1, "sell")], [at(6 * H)], days, 4 * H);
    expect(got?.paid.toString()).toBe("0.1");
    expect(got?.settlements).toBe(1);
  });

  it("takes every buy of the candle before any sell when longs pay", () => {
    const days = [0, 4 * H];
    const fills = [fill(0, "buy"), fill(1, "buy", "2"), fill(1, "sell", "3")];
    expect(estimate(fills, [at(6 * H)], days, 4 * H)?.paid.toString()).toBe("0.3");
    // Longs receive: the lowest reachable position, all sells first.
    expect(estimate(fills, [at(6 * H, "-0.001")], days, 4 * H)?.paid.toString()).toBe("0.2");
  });

  it("gives no estimate when a held settlement states no mark price", () => {
    expect(estimate([fill(0, "buy")], [at(2 * H, "0.001", null)])).toBeNull();
  });
});

describe("loadFundingSettlements (FEAT-0904)", () => {
  const rows = (...times: number[]) => times.map((n) => at(n * H));
  // As served: the venue leaves out the row at its `endTime`, and the proxy
  // asks for the full hour after the one requested.
  const paged = (venue: FundingSettlement[], size = 2) =>
    vi.fn(async (endTime: number) =>
      venue.filter((s) => s.fundingTime < (Math.floor(endTime / H) + 1) * H).slice(-size),
    );
  const load = async (from: number, to: number, venue: FundingSettlement[], size?: number) =>
    (await loadFundingSettlements(from * H, to * H, paged(venue, size)))?.map((s) => s.fundingTime / H) ?? null;

  it("pages back until the window is covered", async () => {
    expect(await load(2, 5, rows(1, 2, 3, 4, 5))).toEqual([2, 3, 4, 5]);
  });

  it("gives nothing when the history ends inside the window", async () => {
    expect(await load(0, 5, rows(1, 2, 3, 4, 5))).toBeNull();
  });

  it("gives nothing for a hole inside the window", async () => {
    expect(await load(1, 6, rows(1, 2, 3, 5, 6), 10)).toBeNull();
  });

  it("gives nothing when the newest due settlement is missing", async () => {
    expect(await load(1, 6, rows(1, 2, 3, 4), 10)).toBeNull();
    expect(await load(1, 5, rows(1, 2, 3, 4), 10)).toBeNull();
  });

  it("gives nothing when the only spacing is wider than the venue's longest", async () => {
    expect(await load(1, 20, rows(1, 17), 10)).toBeNull();
  });

  it("ignores uneven spacing before the window", async () => {
    expect(await load(10, 12, rows(1, 9, 10, 11, 12), 10)).toEqual([10, 11, 12]);
  });

  it("gives nothing for a row without a readable time", async () => {
    const venue = [...rows(1, 2, 3), { ...at(0), fundingTime: 0 }];
    expect(await loadFundingSettlements(H, 3 * H, async () => venue)).toBeNull();
  });

  it("stops at the page cap", async () => {
    const page = vi.fn(async (endTime: number) => [at(Math.floor(endTime / H) * H)]);
    expect(await loadFundingSettlements(H, 1000 * H, page)).toBeNull();
    expect(page).toHaveBeenCalledTimes(25);
  });

  it("asks for no further page once aborted", async () => {
    const ctl = new AbortController();
    const page = vi.fn(async (endTime: number) => {
      ctl.abort();
      return rows(1, 2, 3, 4, 5).filter((s) => s.fundingTime <= endTime).slice(-2);
    });
    expect(await loadFundingSettlements(H, 5 * H, page, ctl.signal)).toBeNull();
    expect(page).toHaveBeenCalledTimes(1);
  });

  it("leaves a failed read to the caller", async () => {
    await expect(
      loadFundingSettlements(H, 5 * H, async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
  });
});
