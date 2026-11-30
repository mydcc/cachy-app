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

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Decimal } from "decimal.js";
import { init as initZ3, killThreads } from "z3-solver";
import { CONSTANTS } from "../constants";
import type { TradeValues } from "../../stores/types";
import {
  calculateBaseMetrics,
  calculateBreakEvenPrice,
  calculateIndividualTp,
} from "./core";

function makeTradeValues(overrides: Partial<TradeValues> = {}): TradeValues {
  return {
    accountSize: new Decimal(10_000),
    riskPercentage: new Decimal(1),
    entryPrice: new Decimal(50_000),
    stopLossPrice: new Decimal(49_000),
    leverage: new Decimal(10),
    fees: new Decimal("0.06"),
    symbol: "BTCUSDT",
    useAtrSl: false,
    atrValue: new Decimal(0),
    atrMultiplier: new Decimal(1),
    targets: [],
    totalPercentSold: new Decimal(100),
    maintenanceMarginRate: new Decimal("0.005"),
    ...overrides,
  };
}

/**
 * Formal SMT proofs (UNSAT) over the real-arithmetic specification of
 * `src/lib/calculators/core.ts` and `src/services/orderGate.ts` (BUG-0506).
 */
describe("Calculator & OrderGate — Formal SMT Verification (Z3)", () => {
  let Z3Context: Awaited<ReturnType<typeof initZ3>>["Context"];
  let z3Em: Awaited<ReturnType<typeof initZ3>>["em"] | undefined;

  beforeAll(async () => {
    const z3 = await initZ3();
    Z3Context = z3.Context;
    z3Em = z3.em;
  }, 30_000);

  afterAll(async () => {
    if (z3Em) {
      await killThreads(z3Em);
    }
  });

  it("PROVES (UNSAT): Long & Short break-even prices sit on the adverse side of entry and net zero PnL", async () => {
    const { Solver, Real, And, Or } = Z3Context("be_proof");
    const entry = Real.const("entry");
    const fIn = Real.const("f_in");
    const fOut = Real.const("f_out");

    const domain = And(
      entry.gt(0),
      fIn.ge(0),
      fIn.lt(1),
      fOut.ge(0),
      fOut.lt(1),
    );

    // Long: beLong = entry * (1 + fIn) / (1 - fOut)
    const beLong = entry.mul(fIn.add(1)).div(Real.val(1).sub(fOut));
    const longNetPnl = beLong.sub(entry).sub(entry.mul(fIn)).sub(beLong.mul(fOut));

    const longSolver = new Solver();
    longSolver.add(domain);
    // Try to find ANY counterexample where beLong < entry OR netPnl != 0
    longSolver.add(Or(beLong.lt(entry), longNetPnl.neq(0)));
    expect(await longSolver.check()).toBe("unsat");

    // Short: beShort = entry * (1 - fIn) / (1 + fOut)
    const beShort = entry.mul(Real.val(1).sub(fIn)).div(fOut.add(1));
    const shortNetPnl = entry.sub(beShort).sub(entry.mul(fIn)).sub(beShort.mul(fOut));

    const shortSolver = new Solver();
    shortSolver.add(domain);
    shortSolver.add(Or(beShort.gt(entry), shortNetPnl.neq(0)));
    expect(await shortSolver.check()).toBe("unsat");
  });

  it("PROVES (UNSAT): valid calculateBaseMetrics inputs always yield positionSize > 0 and netLoss >= riskAmount", async () => {
    const { Solver, Real, And, Or } = Z3Context("base_metrics_proof");
    const account = Real.const("account");
    const riskPct = Real.const("risk_pct");
    const entry = Real.const("entry");
    const sl = Real.const("sl");
    const stopDist = Real.const("stop_dist");
    const fIn = Real.const("f_in");
    const fOut = Real.const("f_out");

    const riskAmount = account.mul(riskPct).div(100);
    const positionSize = riskAmount.div(stopDist);
    const entryFee = positionSize.mul(entry).mul(fIn).div(100);
    const slExitFee = positionSize.mul(sl).mul(fOut).div(100);
    const netLoss = riskAmount.add(entryFee).add(slExitFee);

    const solver = new Solver();
    solver.add(
      And(
        account.gt(0),
        riskPct.gt(0),
        riskPct.le(100),
        entry.gt(0),
        sl.gt(0),
        stopDist.gt(0),
        Or(stopDist.eq(entry.sub(sl)), stopDist.eq(sl.sub(entry))),
        fIn.ge(0),
        fOut.ge(0),
      ),
    );
    // Negated invariant: can positionSize <= 0 OR netLoss < riskAmount?
    solver.add(Or(positionSize.le(0), netLoss.lt(riskAmount)));

    expect(await solver.check()).toBe("unsat");
  });

  it("PROVES (UNSAT): OrderGate one-sided size tolerance (BUG-0506) caps risk at <= 1.001 * riskAmount and bounds floor-to-step loss", async () => {
    const { Solver, Real, And, Or } = Z3Context("ordergate_tolerance_proof");
    const riskAmount = Real.const("risk_amount");
    const stopDist = Real.const("stop_dist");
    const stepSize = Real.const("step_size");
    const qty = Real.const("qty");

    const expected = riskAmount.div(stopDist);
    const upwardTol = expected.mul(Real.val("0.001"));
    const actualRisk = qty.mul(stopDist);

    // 1) Upward bound: any qty <= expected + 0.001 * expected caps actualRisk <= 1.001 * riskAmount
    const upperSolver = new Solver();
    upperSolver.add(
      And(
        riskAmount.gt(0),
        stopDist.gt(0),
        qty.gt(0),
        qty.le(expected.add(upwardTol)),
      ),
    );
    upperSolver.add(actualRisk.gt(riskAmount.mul(Real.val("1.001"))));
    expect(await upperSolver.check()).toBe("unsat");

    // 2) Floor-to-step lower bound: any floor-rounded qty in (expected - stepSize, expected]
    //    never exceeds riskAmount and stays strictly above riskAmount - stepSize * stopDist.
    const floorSolver = new Solver();
    floorSolver.add(
      And(
        riskAmount.gt(0),
        stopDist.gt(0),
        stepSize.gt(0),
        qty.gt(0),
        qty.le(expected),
        qty.gt(expected.sub(stepSize)),
      ),
    );
    floorSolver.add(
      Or(
        actualRisk.gt(riskAmount),
        actualRisk.le(riskAmount.sub(stepSize.mul(stopDist))),
      ),
    );
    expect(await floorSolver.check()).toBe("unsat");
  });

  it("PROVES (UNSAT): signed directional calculateIndividualTp never reports non-negative netProfit for an inverted TP", async () => {
    const { Solver, Real, And } = Z3Context("tp_directional_proof");
    const entry = Real.const("entry");
    const tp = Real.const("tp");
    const posSize = Real.const("pos_size");
    const fIn = Real.const("f_in");
    const fOut = Real.const("f_out");

    const entryFee = posSize.mul(entry).mul(fIn).div(100);
    const exitFee = posSize.mul(tp).mul(fOut).div(100);

    // Long: gain = (tp - entry) * posSize; inverted when tp < entry
    const longNet = tp.sub(entry).mul(posSize).sub(entryFee).sub(exitFee);
    const longSolver = new Solver();
    longSolver.add(
      And(
        entry.gt(0),
        tp.gt(0),
        tp.lt(entry),
        posSize.gt(0),
        fIn.ge(0),
        fOut.ge(0),
        longNet.ge(0),
      ),
    );
    expect(await longSolver.check()).toBe("unsat");

    // Short: gain = (entry - tp) * posSize; inverted when tp > entry
    const shortNet = entry.sub(tp).mul(posSize).sub(entryFee).sub(exitFee);
    const shortSolver = new Solver();
    shortSolver.add(
      And(
        entry.gt(0),
        tp.gt(entry),
        posSize.gt(0),
        fIn.ge(0),
        fOut.ge(0),
        shortNet.ge(0),
      ),
    );
    expect(await shortSolver.check()).toBe("unsat");

    // Confirm against hardened TypeScript implementation
    const longValues = makeTradeValues();
    const longBase = calculateBaseMetrics(longValues, CONSTANTS.TRADE_TYPE_LONG)!;
    const longInverted = calculateIndividualTp(
      new Decimal(48_000),
      new Decimal(100),
      longBase,
      longValues,
      0,
      CONSTANTS.TRADE_TYPE_LONG,
    );
    expect(longInverted.netProfit.lt(0)).toBe(true);

    const shortValues = makeTradeValues({ stopLossPrice: new Decimal(51_000) });
    const shortBase = calculateBaseMetrics(shortValues, CONSTANTS.TRADE_TYPE_SHORT)!;
    const shortInverted = calculateIndividualTp(
      new Decimal(52_000),
      new Decimal(100),
      shortBase,
      shortValues,
      0,
      CONSTANTS.TRADE_TYPE_SHORT,
    );
    expect(shortInverted.netProfit.lt(0)).toBe(true);
  });

  it("PROVES (UNSAT): clamped calculateBaseMetrics liquidationPrice always stays within [0, entry] for Long and >= max(0, entry) for Short", async () => {
    const { Solver, Real, And, Or, If } = Z3Context("liq_bounds_proof");
    const entry = Real.const("entry");
    const leverage = Real.const("leverage");
    const mmr = Real.const("mmr");

    // Long: max(0, min(entry, entry * (1 - 1/leverage + mmr)))
    const rawLong = entry.mul(Real.val(1).sub(Real.val(1).div(leverage)).add(mmr));
    const cappedLong = If(rawLong.lt(entry), rawLong, entry);
    const clampedLong = If(cappedLong.gt(0), cappedLong, Real.val(0));

    const longSolver = new Solver();
    longSolver.add(
      And(
        entry.gt(0),
        leverage.gt(0),
        mmr.ge(0),
        Or(clampedLong.lt(0), clampedLong.gt(entry)),
      ),
    );
    expect(await longSolver.check()).toBe("unsat");

    // Short: max(0, entry, entry * (1 + 1/leverage - mmr))
    const rawShort = entry.mul(Real.val(1).add(Real.val(1).div(leverage)).sub(mmr));
    const maxEntryRaw = If(rawShort.gt(entry), rawShort, entry);
    const clampedShort = If(maxEntryRaw.gt(0), maxEntryRaw, Real.val(0));

    const shortSolver = new Solver();
    shortSolver.add(
      And(
        entry.gt(0),
        leverage.gt(0),
        mmr.ge(0),
        Or(clampedShort.lt(0), clampedShort.lt(entry)),
      ),
    );
    expect(await shortSolver.check()).toBe("unsat");

    // Confirm extreme mmr > 1/leverage against hardened TypeScript implementation
    const extremeLong = calculateBaseMetrics(
      makeTradeValues({ leverage: new Decimal(100), maintenanceMarginRate: new Decimal("0.05") }),
      CONSTANTS.TRADE_TYPE_LONG,
    )!;
    expect(extremeLong.liquidationPrice.eq(new Decimal(50_000))).toBe(true);

    const extremeShort = calculateBaseMetrics(
      makeTradeValues({
        stopLossPrice: new Decimal(51_000),
        leverage: new Decimal(100),
        maintenanceMarginRate: new Decimal("0.05"),
      }),
      CONSTANTS.TRADE_TYPE_SHORT,
    )!;
    expect(extremeShort.liquidationPrice.eq(new Decimal(50_000))).toBe(true);
  });

  it("PROVES (UNSAT): guarded calculateBreakEvenPrice never produces a negative price across all fee and rebate regimes", async () => {
    const { Solver, Real, And, If } = Z3Context("be_extreme_fees_proof");
    const entry = Real.const("entry");
    const fIn = Real.const("f_in"); // percentage
    const fOut = Real.const("f_out"); // percentage

    // Long finite branch (fOut < 100): max(0, entry * (1 + fIn/100) / (1 - fOut/100))
    const rawBeLong = entry.mul(fIn.div(100).add(1)).div(Real.val(1).sub(fOut.div(100)));
    const clampedBeLong = If(rawBeLong.gt(0), rawBeLong, Real.val(0));

    const longSolver = new Solver();
    longSolver.add(And(entry.gt(0), fOut.lt(100), clampedBeLong.lt(0)));
    expect(await longSolver.check()).toBe("unsat");

    // Short branch (fOut > -100): max(0, entry * (1 - fIn/100) / (1 + fOut/100))
    const rawBeShort = entry.mul(Real.val(1).sub(fIn.div(100))).div(fOut.div(100).add(1));
    const clampedBeShort = If(rawBeShort.gt(0), rawBeShort, Real.val(0));

    const shortSolver = new Solver();
    shortSolver.add(And(entry.gt(0), fOut.gt(-100), clampedBeShort.lt(0)));
    expect(await shortSolver.check()).toBe("unsat");

    // Confirm boundary guards (Long fOut >= 100 -> +Infinity; Short fOut <= -100 -> 0, never NaN)
    const longInf = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(0),
      CONSTANTS.TRADE_TYPE_LONG,
      new Decimal(150),
    );
    expect(longInf.isFinite()).toBe(false);
    expect(longInf.gt(0)).toBe(true);

    const shortRebate = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(100),
      CONSTANTS.TRADE_TYPE_SHORT,
      new Decimal(-100),
    );
    expect(shortRebate.isNaN()).toBe(false);
    expect(shortRebate.eq(0)).toBe(true);
  });
});
