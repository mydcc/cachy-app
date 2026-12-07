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
import Decimal from "decimal.js";
import type { PaperFill } from "../../stores/paperTrading.svelte";
import { gridRunFunding, gridRunPnl } from "./gridRunPnl";

let seq = 0;
function fill(
  leg: "open" | "close",
  slot: number,
  price: string,
  fee: string,
  extra: Partial<PaperFill> = {},
): PaperFill {
  seq += 1;
  return {
    fillId: `paper-fill-${seq}`,
    orderId: `paper-order-${seq}`,
    clientOrderId: `grid:grid-1:s${slot}:${leg}`,
    symbol: "BTCUSDT",
    side: "BUY",
    tradeSide: leg === "open" ? "OPEN" : "CLOSE",
    orderType: "LIMIT",
    qty: "1",
    price,
    fee,
    realizedPnl: "0",
    positionId: "paper-pos-1",
    createdAt: seq,
    origin: "bot",
    botId: "grid-1",
    ...extra,
  };
}

describe("gridRunPnl", () => {
  it("books one completed cycle net of both fees", () => {
    const fills = [
      fill("open", 0, "100", "0.02"),
      fill("close", 0, "101", "0.0202", { realizedPnl: "0.9798" }),
    ];

    const pnl = gridRunPnl("grid-1", fills, {});

    expect(pnl.gridProfit.toString()).toBe("0.9598");
    expect(pnl.cycles).toBe(1);
    expect(pnl.realized.toString()).toBe("0.9598");
  });

  it("matches a close only with its own slot, leaving the other slot as inventory", () => {
    const fills = [
      fill("open", 1, "100", "0.02"),
      fill("open", 0, "99", "0.0198"),
      // closed against the netted average 99.5, as the paper account books it
      fill("close", 0, "100", "0.02", { realizedPnl: "0.48" }),
    ];

    const pnl = gridRunPnl("grid-1", fills, {});

    // (100 − 99) − 0.0198 − 0.02
    expect(pnl.gridProfit.toString()).toBe("0.9602");
    expect(pnl.cycles).toBe(1);
    // 0.48 − both opening fees: the slot still open has cost its fee already
    expect(pnl.realized.toString()).toBe("0.4402");
  });

  it("counts a short cycle when the close is below the open", () => {
    const fills = [
      fill("open", 0, "100", "0", { side: "SELL" }),
      fill("close", 0, "99", "0", { realizedPnl: "1" }),
    ];

    expect(gridRunPnl("grid-1", fills, {}).gridProfit.toString()).toBe("1");
  });

  it("matches the newest open of a slot first", () => {
    const fills = [
      fill("open", 0, "100", "0"),
      fill("close", 0, "101", "0"),
      fill("open", 0, "99", "0"),
      fill("close", 0, "100", "0"),
    ];

    const pnl = gridRunPnl("grid-1", fills, {});

    expect(pnl.cycles).toBe(2);
    expect(pnl.gridProfit.toString()).toBe("2");
  });

  it("reads only this run and only this grid", () => {
    const before = fill("open", 0, "90", "0");
    const fills = [
      before,
      fill("open", 0, "95", "0", { botId: "grid-2", clientOrderId: "grid:grid-2:s0:open" }),
      fill("close", 0, "100", "0", { realizedPnl: "10" }),
    ];

    const pnl = gridRunPnl("grid-1", fills, { startedAfterFillId: before.fillId });

    // The close's open lies before the run: realised, but no cycle.
    expect(pnl.cycles).toBe(0);
    expect(pnl.gridProfit.toString()).toBe("0");
    expect(pnl.realized.toString()).toBe("10");
  });

  it("counts the bot's share of a close someone else made, and only that share", () => {
    const before = fill("open", 0, "95", "0");
    const open = fill("open", 0, "100", "1");
    // A flash close of the whole position: the bot's share carries its own
    // realised PnL against the bot's entry; the manual share is not ours.
    const flash = fill("close", 0, "90", "9", {
      origin: "manual",
      botId: undefined,
      clientOrderId: undefined,
      realizedPnl: "-180",
      botShareQty: "1",
      botShareFee: "9",
      botShareRealizedPnl: "-19",
    });

    const pnl = gridRunPnl("grid-1", [before, open, flash], {
      startedAfterFillId: before.fillId,
    });

    // The run's own open fee, then the share the flash close took.
    expect(pnl.realized.toString()).toBe("-20");
    expect(pnl.cycles).toBe(0);
    expect(pnl.gridProfit.toString()).toBe("0");
  });

  it("ignores a foreign close of a position this grid never touched", () => {
    const open = fill("open", 0, "100", "0");
    const foreign = fill("close", 0, "90", "1", {
      origin: "manual",
      botId: undefined,
      clientOrderId: undefined,
      positionId: "paper-pos-other",
      realizedPnl: "-10",
      botShareQty: "1",
      botShareRealizedPnl: "-5",
    });

    const pnl = gridRunPnl("grid-1", [open, foreign], {
      startedAfterFillId: open.fillId,
    });

    expect(pnl.realized.toString()).toBe("0");
  });

  it("falls back to the start time when the boundary fill was evicted", () => {
    const fills = [
      fill("open", 0, "100", "1", { createdAt: 10 }),
      fill("open", 1, "101", "1", { createdAt: 20 }),
    ];

    const pnl = gridRunPnl("grid-1", fills, {
      startedAfterFillId: "paper-fill-evicted",
      startedAt: 20,
    });

    expect(pnl.realized.toString()).toBe("-1");
  });
});

describe("FEAT-0872 — the run PnL of a trailed short grid", () => {
  it("books a cycle on a slot below index 0", () => {
    const fills = [
      fill("open", -1, "100", "0.02", { side: "SELL" }),
      fill("close", -1, "99", "0.0198", { side: "SELL", realizedPnl: "0.9802" }),
    ];

    const pnl = gridRunPnl("grid-1", fills, {});

    // (100 − 99) − 0.02 − 0.0198
    expect(pnl.cycles).toBe(1);
    expect(pnl.gridProfit.toString()).toBe("0.9602");
  });
});

describe("FEAT-0871 — the run PnL of a neutral grid", () => {
  it("counts each level in the direction its opening fill traded", () => {
    const fills = [
      fill("open", 0, "100", "0"), // long level: buy 100
      fill("close", 0, "125", "0"), // … sell 125: +25
      fill("open", 2, "175", "0", { side: "SELL" }), // short level: sell 175
      fill("close", 2, "150", "0"), // … buy 150: +25
    ];

    const pnl = gridRunPnl("grid-1", fills, {});

    expect(pnl.gridProfit.toString()).toBe("50");
    expect(pnl.cycles).toBe(2);
  });
});

describe("gridRunFunding (FEAT-0904)", () => {
  const D = (v: string) => new Decimal(v);

  it("is the position's funding less the baseline the run recorded", () => {
    const got = gridRunFunding(
      { positionIds: { long: "p1" }, fundingBaseline: { p1: "-1.5" } },
      [{ positionId: "p1", funding: D("-2.25") }],
    );
    expect(got?.toString()).toBe("-0.75");
  });

  it("treats a position opened after the start as new (no baseline = zero)", () => {
    const got = gridRunFunding({ positionIds: { short: "p2" } }, [
      { positionId: "p2", funding: D("0.4") },
    ]);
    expect(got?.toString()).toBe("0.4");
  });

  it("is null, not zero, when the run's position funding was not read", () => {
    expect(
      gridRunFunding({ positionIds: { long: "p1" } }, [{ positionId: "p1" }]),
    ).toBeNull();
    expect(gridRunFunding({ positionIds: { long: "p1" } }, [])).toBeNull();
    expect(gridRunFunding(undefined, [])).toBeNull();
  });
});
