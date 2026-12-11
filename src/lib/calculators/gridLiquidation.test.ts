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
import { Decimal } from "decimal.js";
import type { GridSlot } from "./gridLadder";
import { gridPathLiquidation, tierForNotional } from "./gridLiquidation";

function slot(index: number, open: string, close: string, qty = "1"): GridSlot {
  return {
    index,
    openPrice: new Decimal(open),
    closePrice: new Decimal(close),
    quantity: new Decimal(qty),
  };
}

const base = {
  feeRate: new Decimal(0),
  maintenanceMarginRate: new Decimal(0),
  stopOutPrice: null,
};

describe("gridPathLiquidation — a long ladder filled from the top down", () => {
  it("liquidates one level at entry × (1 − 1/leverage) without fees or maintenance", () => {
    const res = gridPathLiquidation("long", [slot(0, "100", "105")], {
      ...base,
      leverage: new Decimal(10),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.price?.toString()).toBe("90");
    expect(res.value.filledLevels).toBe(1);
    expect(res.value.truncated).toBe(false);
  });

  it("moves the liquidation up by the maintenance rate", () => {
    const res = gridPathLiquidation("long", [slot(0, "100", "105")], {
      ...base,
      leverage: new Decimal(10),
      maintenanceMarginRate: new Decimal("0.005"),
    });

    expect(res.ok && res.value.price?.toString()).toBe(new Decimal(90).div("0.995").toString());
  });

  it("takes the opening fee out of the margin and pays the liquidating close's fee (BUG-0902)", () => {
    const res = gridPathLiquidation("long", [slot(0, "100", "105")], {
      ...base,
      leverage: new Decimal(10),
      feeRate: new Decimal("0.001"),
    });

    // margin 10 − fee 0.1 = 9.9 → (100 − 9.9) / (1 − 0.001): the close costs the fee again
    expect(res.ok && res.value.price?.toString()).toBe(new Decimal("90.1").div("0.999").toString());
  });

  it("counts the liquidating close's fee for a short as well (BUG-0902)", () => {
    const res = gridPathLiquidation("short", [slot(0, "100", "95")], {
      ...base,
      leverage: new Decimal(10),
      feeRate: new Decimal("0.001"),
    });

    // (100 + 9.9) / (1 + 0.001)
    expect(res.ok && res.value.price?.toString()).toBe(new Decimal("109.9").div("1.001").toString());
  });

  it("refuses figures whose maintenance rate and fee together reach the whole notional", () => {
    const res = gridPathLiquidation("long", [slot(0, "100", "105")], {
      ...base,
      leverage: new Decimal(10),
      maintenanceMarginRate: new Decimal("0.6"),
      feeRate: new Decimal("0.4"),
    });

    expect(res).toEqual({ ok: false, reason: "invalid-input" });
  });

  it("averages the levels it fills before it liquidates", () => {
    const res = gridPathLiquidation(
      "long",
      [slot(0, "95", "100"), slot(1, "100", "105")],
      { ...base, leverage: new Decimal(10) },
    );

    // cost 195, margin 19.5, two units → (195 − 19.5) / 2
    expect(res.ok && res.value.price?.toString()).toBe("87.75");
    expect(res.ok && res.value.filledLevels).toBe(2);
  });

  it("stops the path at the level the liquidation comes before", () => {
    const res = gridPathLiquidation(
      "long",
      [slot(0, "93", "96"), slot(1, "96", "100"), slot(2, "100", "104")],
      { ...base, leverage: new Decimal(20) },
    );

    // after 100: 95 < 96 fills; after 96: (196 − 9.8) / 2 = 93.1 ≥ 93 liquidates first
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.price?.toString()).toBe("93.1");
    expect(res.value.filledLevels).toBe(2);
    expect(res.value.truncated).toBe(true);
    expect(res.value.insideRange).toBe(true);
  });

  it("says the stop-out cannot fire when the liquidation comes first", () => {
    const res = gridPathLiquidation(
      "long",
      [slot(0, "93", "96"), slot(1, "96", "100"), slot(2, "100", "104")],
      { ...base, leverage: new Decimal(20), stopOutPrice: new Decimal(92) },
    );

    expect(res.ok && res.value.beforeStopOut).toBe(true);
  });

  it("answers no liquidation for an unlevered ladder", () => {
    const res = gridPathLiquidation("long", [slot(0, "100", "105")], {
      ...base,
      leverage: new Decimal(1),
      stopOutPrice: new Decimal(80),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.price).toBeNull();
    expect(res.value.insideRange).toBe(false);
    expect(res.value.beforeStopOut).toBe(false);
  });
});

describe("gridPathLiquidation — a short ladder filled from the bottom up", () => {
  it("liquidates one level at entry × (1 + 1/leverage) / (1 + maintenance)", () => {
    const res = gridPathLiquidation("short", [slot(0, "100", "95")], {
      ...base,
      leverage: new Decimal(10),
      maintenanceMarginRate: new Decimal("0.005"),
    });

    expect(res.ok && res.value.price?.toString()).toBe(new Decimal(110).div("1.005").toString());
  });

  it("fills every level it reaches first and reports the liquidation above the range", () => {
    const res = gridPathLiquidation(
      "short",
      [slot(0, "100", "96"), slot(1, "104", "100"), slot(2, "107", "104")],
      { ...base, leverage: new Decimal(20), stopOutPrice: new Decimal(110) },
    );

    // 105 > 104, then 107.1 > 107, then (15.55 + 311) / 3
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.price?.toString()).toBe("108.85");
    expect(res.value.filledLevels).toBe(3);
    expect(res.value.truncated).toBe(false);
    expect(res.value.insideRange).toBe(false);
    expect(res.value.beforeStopOut).toBe(true);
  });
});

describe("gridPathLiquidation — refuses what it cannot answer", () => {
  it.each([
    ["no slots", [], new Decimal(10), new Decimal(0)],
    ["zero leverage", [slot(0, "100", "105")], new Decimal(0), new Decimal(0)],
    ["maintenance of 100 %", [slot(0, "100", "105")], new Decimal(10), new Decimal(1)],
  ])("%s", (_label, slots, leverage, mmr) => {
    const res = gridPathLiquidation("long", slots as GridSlot[], {
      ...base,
      leverage,
      maintenanceMarginRate: mmr,
    });
    expect(res).toEqual({ ok: false, reason: "invalid-input" });
  });
});

describe("tierForNotional", () => {
  const tiers = [
    { level: 1, startValue: new Decimal(0), endValue: new Decimal(50000), leverage: 125, maintenanceMarginRate: new Decimal("0.004") },
    { level: 2, startValue: new Decimal(50000), endValue: new Decimal(200000), leverage: 100, maintenanceMarginRate: new Decimal("0.005") },
    { level: 3, startValue: new Decimal(200000), endValue: null, leverage: 50, maintenanceMarginRate: new Decimal("0.01") },
  ];

  it("picks the tier the notional falls in", () => {
    expect(tierForNotional(tiers, new Decimal(60000))).toEqual({
      maintenanceMarginRate: new Decimal("0.005"),
      maxLeverage: new Decimal(100),
    });
  });

  it("uses the open-ended top tier above every bound", () => {
    expect(tierForNotional(tiers, new Decimal(1e9))?.maxLeverage.toString()).toBe("50");
  });

  it("answers null without tiers", () => {
    expect(tierForNotional(undefined, new Decimal(100))).toBeNull();
    expect(tierForNotional([], new Decimal(100))).toBeNull();
  });
});
