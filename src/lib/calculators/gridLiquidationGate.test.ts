/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * FEAT-0874 — the liquidation gate, worked by hand. With a maintenance rate
 * and fee of zero a single long level of 1 @ 100 posts 100 / L of margin and
 * liquidates at 100 − 100 / L; a short level at 100 + 100 / L.
 */

import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";

import type { GridSlot } from "./gridLadder";
import { gridLiquidationGate, maxSafeGridLeverage } from "./gridLiquidationGate";
import type { PositionTier } from "../../stores/market/types";

const d = (v: string | number) => new Decimal(v);
const longSlot: GridSlot = { index: 0, side: "long", openPrice: d(100), closePrice: d(110), quantity: d(1) };
const shortSlot: GridSlot = { index: 1, side: "short", openPrice: d(100), closePrice: d(90), quantity: d(1) };
const tiers = (maxLeverage: number): PositionTier[] => [
  { level: 1, startValue: null, endValue: null, leverage: maxLeverage, maintenanceMarginRate: d(0) },
];

const gate = (over: Partial<Parameters<typeof gridLiquidationGate>[0]>) =>
  gridLiquidationGate({
    slots: [longSlot],
    leverage: d(5),
    feeRate: d(0),
    tiers: tiers(50),
    stops: { long: d(90), short: null },
    ...over,
  });

describe("FEAT-0874 — the liquidation gate of a grid start", () => {
  it("clears a start whose liquidation lies beyond its stop", () => {
    // 5x: liquidation at 80, below the stop at 90.
    const res = gate({});
    expect(res.verdict).toBe("clear");
    expect(res.checks[0].liquidationPrice?.toString()).toBe("80");
  });

  it("refuses a start that only the liquidating close's fee pushes before its stop (BUG-0902)", () => {
    // 10x, fee 0.1 %: the opening-fee-only model liquidates at 90.1, below a stop at 90.15;
    // paying the close as well moves it to 90.19, above the stop.
    const res = gate({ leverage: d(10), feeRate: d("0.001"), stops: { long: d("90.15"), short: null } });
    expect(res.verdict).toBe("refused");
  });

  it("names the terms it leaves out on every verdict (BUG-0902)", () => {
    expect(gate({}).unmodelled).toEqual(["funding", "tier-per-fill", "partial-reduction"]);
    expect(gate({ leverage: d(20) }).unmodelled).toContain("funding");
  });

  it("refuses a start that liquidates before its stop and names the highest safe leverage", () => {
    // 20x: liquidation at 95, above the stop at 90. Safe while 100 / L > 10, so up to 9x:
    // at 10x the liquidation sits on the stop itself.
    const res = gate({ leverage: d(20) });
    expect(res.verdict).toBe("refused");
    if (res.verdict !== "refused") return;
    expect(res.reason).toBe("liquidation-before-stop");
    expect(res.maxSafeLeverage?.toString()).toBe("9");
  });

  it("refuses a liquidation exactly on the stop: the price reaches it first", () => {
    // 10x: liquidation at 90, the stop at 90.
    const res = gate({ leverage: d(10) });
    expect(res.verdict).toBe("refused");
    expect(res.checks[0].liquidationPrice?.toString()).toBe("90");
  });

  it("asks for confirmation when the liquidation cannot be computed from the venue's figures", () => {
    // A maintenance rate of 100 % is no figure a venue states: the estimate is
    // unknown, which is a risk to confirm, never a clear start.
    const bad: PositionTier[] = [
      { level: 1, startValue: null, endValue: null, leverage: 50, maintenanceMarginRate: d(1) },
    ];
    const res = gate({ tiers: bad });
    expect(res.verdict === "confirm" && res.risks).toEqual(["tiers-unknown"]);
  });

  it("refuses a leverage above the tier's limit", () => {
    // A stop at 99.5 tolerates up to 200x (100 / L ≥ 0.5): only the tier's 50x binds.
    const res = gate({ leverage: d(60), stops: { long: d("99.5"), short: null } });
    expect(res.verdict).toBe("refused");
    if (res.verdict !== "refused") return;
    expect(res.reason).toBe("leverage-above-limit");
    expect(res.maxSafeLeverage?.toString()).toBe("50");
  });

  it("asks for confirmation without a price stop or without tiers, naming each reason", () => {
    const noStop = gate({ stops: { long: null, short: null } });
    expect(noStop.verdict === "confirm" && noStop.risks).toEqual(["no-price-stop"]);
    const noTiers = gate({ tiers: undefined });
    expect(noTiers.verdict === "confirm" && noTiers.risks).toEqual(["tiers-unknown"]);
    const neither = gate({ tiers: [], stops: { long: null, short: null } });
    expect(neither.verdict === "confirm" && neither.risks).toEqual(["no-price-stop", "tiers-unknown"]);
  });

  it("still refuses a liquidation before the stop when the tiers are unknown", () => {
    // Unknown tiers read as no maintenance margin, the optimistic case: refused even so.
    expect(gate({ tiers: undefined, leverage: d(20) }).verdict).toBe("refused");
  });

  it("checks each direction of a neutral grid against its own stop", () => {
    // Long safe below 10x (stop 90); short liquidates at 100 + 100 / L, safe while
    // that lies beyond the stop at 105, so below 20x. Together: 9x.
    const input = {
      slots: [longSlot, shortSlot],
      leverage: d(15),
      feeRate: d(0),
      tiers: tiers(50),
      stops: { long: d(90), short: d(105) },
    };
    const res = gridLiquidationGate(input);
    expect(res.verdict).toBe("refused");
    expect(res.checks.map((c) => `${c.direction}:${c.beforeStop}`)).toEqual([
      "long:true",
      "short:false",
    ]);
    expect(maxSafeGridLeverage(input)?.toString()).toBe("9");
  });

  it("has no safe leverage when even 1x liquidates before the stop", () => {
    // 1x liquidates at 0 for a long, so no stop above that can be unsafe; a short at 200.
    const res = gridLiquidationGate({
      slots: [shortSlot],
      leverage: d(2),
      feeRate: d(0),
      tiers: tiers(50),
      stops: { long: null, short: d(250) },
    });
    expect(res.verdict === "refused" && res.maxSafeLeverage).toBeNull();
  });
});
