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

import { describe, it, expect, beforeAll } from "vitest";
import { Decimal } from "decimal.js";
import { init as initZ3 } from "z3-solver";
import { CONSTANTS } from "../constants";
import type { TradeValues } from "../../stores/types";
import {
  calculateBaseMetrics,
  calculateBreakEvenPrice,
  calculateIndividualTp,
} from "./core";

/**
 * Formal SMT proofs (UNSAT) and automated counterexample witnesses (SAT)
 * over the real-arithmetic specification of `src/lib/calculators/core.ts`
 * and `src/services/orderGate.ts` (BUG-0506).
 */
describe("Calculator & OrderGate — Formal SMT Verification (Z3)", () => {
  let Z3Context: Awaited<ReturnType<typeof initZ3>>["Context"];

  beforeAll(async () => {
    const z3 = await initZ3();
    Z3Context = z3.Context;
  }, 30_000);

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

  it("PROVES (UNSAT): OrderGate one-sided size tolerance (BUG-0506) caps actual stop-loss risk at <= 1.001 * riskAmount", async () => {
    const { Solver, Real, And } = Z3Context("ordergate_tolerance_proof");
    const riskAmount = Real.const("risk_amount");
    const stopDist = Real.const("stop_dist");
    const qty = Real.const("qty");

    const expected = riskAmount.div(stopDist);
    const upwardTol = expected.mul(Real.val("0.001"));
    const actualRisk = qty.mul(stopDist);

    const solver = new Solver();
    solver.add(
      And(
        riskAmount.gt(0),
        stopDist.gt(0),
        qty.gt(0),
        // OrderGate upper bound: qty <= expected + 0.001 * expected
        qty.le(expected.add(upwardTol)),
      ),
    );
    // Negated invariant: can actualRisk ever exceed 1.001 * riskAmount?
    solver.add(actualRisk.gt(riskAmount.mul(Real.val("1.001"))));

    expect(await solver.check()).toBe("unsat");
  });

  it("FINDS COUNTEREXAMPLE (SAT): implicit invariant violation in calculateIndividualTp when Long TP < entryPrice", async () => {
    const { Solver, Real, And } = Z3Context("tp_wrong_side_cex");
    const entry = Real.const("entry");
    const tp = Real.const("tp");
    const posSize = Real.const("pos_size");
    const fee = Real.const("fee"); // percentage

    // core.ts computes gainPerUnit = |tp - entry| without checking trade direction
    const absGain = entry.sub(tp); // when tp < entry
    const gross = absGain.mul(posSize);
    const entryFee = posSize.mul(entry).mul(fee).div(100);
    const exitFee = posSize.mul(tp).mul(fee).div(100);
    const netProfit = gross.sub(entryFee).sub(exitFee);

    const solver = new Solver();
    solver.add(
      And(
        entry.eq(50000),
        tp.gt(0),
        tp.lt(entry), // WRONG SIDE for a LONG trade!
        posSize.eq(1),
        fee.eq(Real.val("0.06")),
        netProfit.gt(0), // Yet core.ts reports positive profit!
      ),
    );

    expect(await solver.check()).toBe("sat");
    const model = solver.model();
    const cexTp = new Decimal(model.eval(tp).toString().includes("/")
      ? (() => {
          const [num, den] = model.eval(tp).toString().split("/");
          return new Decimal(num).div(den);
        })()
      : model.eval(tp).toString());

    // Confirm the Z3 witness directly against the real TypeScript implementation
    const values: TradeValues = {
      accountSize: new Decimal(10_000),
      riskPercentage: new Decimal(1),
      entryPrice: new Decimal(50_000),
      stopLossPrice: new Decimal(49_000),
      leverage: new Decimal(10),
      fees: new Decimal("0.06"),
      totalPercentSold: new Decimal(100),
      maintenanceMarginRate: new Decimal("0.005"),
    };
    const base = calculateBaseMetrics(values, CONSTANTS.TRADE_TYPE_LONG)!;
    const tpResult = calculateIndividualTp(cexTp, new Decimal(100), base, values, 0);

    // Witness confirmed: tp < entryPrice for a LONG, yet netProfit > 0 because of .abs()
    expect(cexTp.lt(values.entryPrice)).toBe(true);
    expect(tpResult.netProfit.gt(0)).toBe(true);
  });

  it("FINDS COUNTEREXAMPLE (SAT): implicit invariant violation in calculateBaseMetrics liquidationPrice when mmr > 1/leverage", async () => {
    const { Solver, Real, And } = Z3Context("liq_mmr_cex");
    const entry = Real.const("entry");
    const leverage = Real.const("leverage");
    const mmr = Real.const("mmr");

    // core.ts: liquidationPrice (LONG) = entry * (1 - 1/leverage + mmr)
    const liqLong = entry.mul(Real.val(1).sub(Real.val(1).div(leverage)).add(mmr));

    const solver = new Solver();
    solver.add(
      And(
        entry.eq(50_000),
        leverage.ge(1),
        leverage.le(125),
        mmr.ge(0),
        mmr.le(Real.val("0.05")),
        // Counterexample: LONG liquidation price strictly ABOVE entry price!
        liqLong.gt(entry),
      ),
    );

    expect(await solver.check()).toBe("sat");
    const model = solver.model();
    const parseZ3Real = (val: { toString(): string }): Decimal => {
      const s = val.toString().trim();
      const sexp = s.match(/^\(\/\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\)$/);
      if (sexp) return new Decimal(sexp[1]).div(sexp[2]);
      if (s.includes("/")) {
        const [n, d] = s.split("/");
        return new Decimal(n.trim()).div(d.trim());
      }
      return new Decimal(s);
    };
    const cexLeverage = parseZ3Real(model.eval(leverage));
    const cexMmr = parseZ3Real(model.eval(mmr));

    const base = calculateBaseMetrics(
      {
        accountSize: new Decimal(10_000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(50_000),
        stopLossPrice: new Decimal(49_000),
        leverage: cexLeverage,
        fees: new Decimal("0.06"),
        totalPercentSold: new Decimal(100),
        maintenanceMarginRate: cexMmr,
      },
      CONSTANTS.TRADE_TYPE_LONG,
    )!;

    // Witness confirmed: LONG liquidation price > entryPrice when mmr > 1/leverage
    expect(base.liquidationPrice.gt(new Decimal(50_000))).toBe(true);
  });

  it("FINDS COUNTEREXAMPLE (SAT): calculateBreakEvenPrice produces a negative price when exitFeePercent > 100", async () => {
    const { Solver, Real, And } = Z3Context("be_fee_gt_100_cex");
    const entry = Real.const("entry");
    const fIn = Real.const("f_in");
    const fOut = Real.const("f_out");

    const beLong = entry.mul(fIn.div(100).add(1)).div(Real.val(1).sub(fOut.div(100)));

    const solver = new Solver();
    solver.add(And(entry.eq(100), fIn.eq(0), fOut.gt(100), fOut.le(200), beLong.lt(0)));
    expect(await solver.check()).toBe("sat");

    const be = calculateBreakEvenPrice(
      new Decimal(100),
      new Decimal(0),
      CONSTANTS.TRADE_TYPE_LONG,
      new Decimal(150),
    );
    expect(be.lt(0)).toBe(true);
  });
});
