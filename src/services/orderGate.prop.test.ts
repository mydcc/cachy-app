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

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fc from "fast-check";
import { Decimal } from "decimal.js";
import {
  orderGate,
  assertGatePass,
  registerKillSwitch,
  registerRiskLimitCheck,
  registerConfirmationCheck,
  stableStringify,
  OrderRefusedError,
  BOT_PAPER_ONLY_MESSAGE_KEY,
  MUTATING_ORDER_ACTIONS,
  type OrderIntent,
  type GatePass,
} from "./orderGate";

const ACCOUNT = {
  provider: "bitunix",
  accountFingerprint: "abcd…wxyz",
  accountId: "bitunix-prop",
};

function resetHooks(): void {
  registerKillSwitch(null);
  registerRiskLimitCheck(null);
  registerConfirmationCheck(null);
}

function makeOpenIntent(overrides: {
  accountSize: Decimal;
  riskPercentage: Decimal;
  entryPrice: Decimal;
  stopLossPrice: Decimal;
  qty: Decimal;
  stepSize: Decimal;
  leverage?: Decimal;
  side?: "BUY" | "SELL";
  tpPrice?: Decimal;
  paperMode?: boolean;
  origin?: "manual" | "bot";
  availableMargin?: Decimal;
}): OrderIntent {
  const side = overrides.side ?? "BUY";
  const leverage = overrides.leverage ?? new Decimal(10);
  const payload: Record<string, unknown> = {
    type: "place-order",
    symbol: "BTCUSDT",
    side,
    orderType: "LIMIT",
    qty: overrides.qty.toString(),
    price: overrides.entryPrice.toString(),
    slPrice: overrides.stopLossPrice.toString(),
    leverage: leverage.toString(),
    marginMode: "ISOLATED",
  };
  if (overrides.tpPrice) {
    payload.tpPrice = overrides.tpPrice.toString();
  }
  return {
    kind: "open",
    origin: overrides.origin,
    endpoint: "/api/orders",
    payload,
    displayed: {
      ...ACCOUNT,
      symbol: "BTCUSDT",
      side,
      accountSize: overrides.accountSize,
      riskPercentage: overrides.riskPercentage,
      entryPrice: overrides.entryPrice,
      stopLossPrice: overrides.stopLossPrice,
      takeProfits: overrides.tpPrice ? [overrides.tpPrice] : undefined,
      leverage,
      marginMode: "ISOLATED",
      stepSize: overrides.stepSize,
      paperMode: overrides.paperMode,
      availableMargin: overrides.availableMargin,
      accountStateAt: Date.now(),
    },
  };
}

describe("OrderGate — Property-Based Invariants (fast-check)", () => {
  beforeEach(resetHooks);
  afterEach(resetHooks);

  it("FEAT-0013: engaged kill switch refuses every intent kind regardless of fields", () => {
    registerKillSwitch(() => true);
    fc.assert(
      fc.property(
        fc.constantFrom(
          "open" as const,
          "add" as const,
          "reduce" as const,
          "cancel" as const,
          "modify" as const,
          "bulk" as const,
          "grid" as const,
        ),
        fc.boolean(),
        (kind, paperMode) => {
          const verdict = orderGate.verify({
            kind,
            endpoint: "/api/orders",
            payload: { type: "place-order", symbol: "BTCUSDT" },
            displayed: { ...ACCOUNT, symbol: "BTCUSDT", paperMode },
          });
          expect(verdict.approved).toBe(false);
          expect(verdict.refusal?.reason).toBe("killSwitch");
          expect(verdict.refusal?.field).toBe("killSwitch");
        },
      ),
      { numRuns: 50 },
    );
  });

  it("BUG-0494: bot-origin intents (and grid intents) are always refused when paperMode is not explicitly true", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(false, undefined),
        fc.constantFrom(
          "open" as const,
          "add" as const,
          "reduce" as const,
          "cancel" as const,
          "modify" as const,
          "bulk" as const,
          "grid" as const,
        ),
        (paperMode, kind) => {
          const verdict = orderGate.verify({
            kind,
            origin: "bot",
            endpoint: "/api/orders",
            payload: { type: "place-order", symbol: "BTCUSDT" },
            displayed: { ...ACCOUNT, symbol: "BTCUSDT", paperMode },
          });
          expect(verdict.approved).toBe(false);
          expect(verdict.refusal?.field).toBe("mode");
          expect(verdict.refusal?.reason).toBe("unsupported");
          expect(verdict.refusal?.messageKey).toBe(BOT_PAPER_ONLY_MESSAGE_KEY);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("BUG-0506: one-sided size tolerance accepts floor-to-step rounding and refuses step-scaled oversizing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 100_000 }).map((n) => new Decimal(n)),
        fc.integer({ min: 10, max: 500 }).map((n) => new Decimal(n).div(100)), // 0.1% .. 5%
        fc.integer({ min: 1000, max: 100_000 }).map((n) => new Decimal(n)),
        fc.integer({ min: 10, max: 500 }).map((n) => new Decimal(n)),
        fc.constantFrom(new Decimal("0.001"), new Decimal("0.01"), new Decimal("0.1")),
        (accountSize, riskPercentage, entryPrice, stopDist, stepSize) => {
          const stopLossPrice = entryPrice.minus(stopDist);
          fc.pre(stopLossPrice.gt(0));

          const expected = accountSize.times(riskPercentage.div(100)).div(stopDist);
          const floored = expected.div(stepSize).floor().times(stepSize);
          fc.pre(floored.gt(0));

          // Floor-rounded size must be approved
          const okVerdict = orderGate.verify(
            makeOpenIntent({
              accountSize,
              riskPercentage,
              entryPrice,
              stopLossPrice,
              qty: floored,
              stepSize,
            }),
          );
          expect(okVerdict.approved).toBe(true);
          expect(okVerdict.refusal).toBeNull();

          // Oversized by a full step above the 0.1% upward tolerance must be refused
          const upwardTol = expected.times(new Decimal("0.001"));
          const oversized = expected.plus(Decimal.max(stepSize, upwardTol.times(2)));
          const badVerdict = orderGate.verify(
            makeOpenIntent({
              accountSize,
              riskPercentage,
              entryPrice,
              stopLossPrice,
              qty: oversized,
              stepSize,
            }),
          );
          expect(badVerdict.approved).toBe(false);
          expect(badVerdict.refusal?.field).toBe("qty");
          expect(badVerdict.refusal?.reason).toBe("sizeMismatch");
        },
      ),
      { numRuns: 150 },
    );
  });

  it("BUG-0501 & BUG-0509: reduce enforces position ceiling and partial-close minTradeVolume, while fullClose stays exempt", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }).map((n) => new Decimal(n).div(100)), // 0.01 .. 5.00
        fc.integer({ min: 1, max: 100 }).map((n) => new Decimal(n).div(100)), // extra
        (positionAmount, extra) => {
          // 1) Oversized reduce (> positionAmount) must always be refused
          const oversizedVerdict = orderGate.verify({
            kind: "reduce",
            endpoint: "/api/orders",
            payload: {
              type: "place-order",
              symbol: "BTCUSDT",
              side: "SELL",
              reduceOnly: true,
              qty: positionAmount.plus(extra).toString(),
            },
            displayed: {
              ...ACCOUNT,
              symbol: "BTCUSDT",
              side: "SELL",
              positionAmount,
              minTradeVolume: new Decimal("0.01"),
              stepSize: new Decimal("0.01"),
            },
          });
          expect(oversizedVerdict.approved).toBe(false);
          expect(oversizedVerdict.refusal?.field).toBe("qty");

          // 2) Partial close without minTradeVolume metadata must fail closed (BUG-0501)
          const unmeasuredPartial = orderGate.verify({
            kind: "reduce",
            endpoint: "/api/orders",
            payload: {
              type: "place-order",
              symbol: "BTCUSDT",
              side: "SELL",
              reduceOnly: true,
              qty: positionAmount.toString(),
            },
            displayed: {
              ...ACCOUNT,
              symbol: "BTCUSDT",
              side: "SELL",
              positionAmount,
              fullClose: false,
            },
          });
          expect(unmeasuredPartial.approved).toBe(false);
          expect(unmeasuredPartial.refusal?.field).toBe("minTradeVolume");
          expect(unmeasuredPartial.refusal?.reason).toBe("missing");

          // 3) Full close of a dust position (< minTradeVolume) must still be approved so trader is never locked in
          const dustFullClose = orderGate.verify({
            kind: "reduce",
            endpoint: "/api/orders",
            payload: {
              type: "place-order",
              symbol: "BTCUSDT",
              side: "SELL",
              reduceOnly: true,
              qty: positionAmount.toString(),
            },
            displayed: {
              ...ACCOUNT,
              symbol: "BTCUSDT",
              side: "SELL",
              positionAmount,
              fullClose: true,
              minTradeVolume: positionAmount.plus(10),
              stepSize: new Decimal("0.333"),
            },
          });
          expect(dustFullClose.approved).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("BUG-0511 & BUG-0549: add refuses unmeasured margin and refuses when required margin exceeds availableMargin", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }).map((n) => new Decimal(n).div(10)), // qty
        fc.integer({ min: 100, max: 50_000 }).map((n) => new Decimal(n)), // price
        fc.integer({ min: 1, max: 50 }).map((n) => new Decimal(n)), // leverage
        (qty, price, leverage) => {
          // Missing availableMargin on add -> fail closed (BUG-0511)
          const missingMargin = orderGate.verify({
            kind: "add",
            endpoint: "/api/orders",
            payload: {
              type: "place-order",
              symbol: "BTCUSDT",
              side: "BUY",
              orderType: "LIMIT",
              qty: qty.toString(),
              price: price.toString(),
              leverage: leverage.toString(),
              marginMode: "ISOLATED",
            },
            displayed: {
              ...ACCOUNT,
              symbol: "BTCUSDT",
              side: "BUY",
              addQuantity: qty,
              entryPrice: price,
              leverage,
              marginMode: "ISOLATED",
              accountStateAt: Date.now(),
            },
          });
          expect(missingMargin.approved).toBe(false);
          expect(missingMargin.refusal?.field).toBe("availableMargin");
          expect(missingMargin.refusal?.reason).toBe("missing");

          // Required margin strictly > availableMargin -> refused (BUG-0549)
          const required = qty.times(price).div(leverage);
          const insufficient = required.times(new Decimal("0.99"));
          const tooExpensive = orderGate.verify({
            kind: "add",
            endpoint: "/api/orders",
            payload: {
              type: "place-order",
              symbol: "BTCUSDT",
              side: "BUY",
              orderType: "LIMIT",
              qty: qty.toString(),
              price: price.toString(),
              leverage: leverage.toString(),
              marginMode: "ISOLATED",
            },
            displayed: {
              ...ACCOUNT,
              symbol: "BTCUSDT",
              side: "BUY",
              addQuantity: qty,
              entryPrice: price,
              leverage,
              marginMode: "ISOLATED",
              availableMargin: insufficient,
              accountStateAt: Date.now(),
            },
          });
          expect(tooExpensive.approved).toBe(false);
          expect(tooExpensive.refusal?.field).toBe("availableMargin");
          expect(tooExpensive.refusal?.reason).toBe("riskLimit");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("BUG-0550: refuses any open order whose stop-loss is on the wrong side of entry with exact refusal metadata", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("BUY" as const, "SELL" as const),
        fc.integer({ min: 1000, max: 50_000 }).map((n) => new Decimal(n)),
        fc.integer({ min: 10, max: 500 }).map((n) => new Decimal(n)),
        (side, entryPrice, offset) => {
          // Wrong side: BUY with sl > entry, SELL with sl < entry
          const wrongSl = side === "BUY" ? entryPrice.plus(offset) : entryPrice.minus(offset);
          fc.pre(wrongSl.gt(0));

          const accountSize = new Decimal(10_000);
          const riskPercentage = new Decimal(1);
          const expected = accountSize.times(riskPercentage.div(100)).div(offset);
          const stepSize = new Decimal("0.0001");
          const qty = expected.div(stepSize).floor().times(stepSize);
          fc.pre(qty.gt(0));

          const verdict = orderGate.verify(
            makeOpenIntent({
              accountSize,
              riskPercentage,
              entryPrice,
              stopLossPrice: wrongSl,
              qty,
              stepSize,
              side,
            }),
          );
          expect(verdict.approved).toBe(false);
          expect(verdict.refusal?.field).toBe("stopLoss");
          expect(verdict.refusal?.reason).toBe("unsupported");
          expect(verdict.refusal?.messageKey).toBe("orderGate.invalidTpSl");
        },
      ),
      { numRuns: 100 },
    );
  });

  it("BUG-0507: stableStringify is invariant under key permutation across flat and nested objects", () => {
    const arbLeaf = fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null));
    const arbNested = fc.dictionary(
      fc.string({ minLength: 1, maxLength: 8 }),
      fc.oneof(arbLeaf, fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), arbLeaf)),
    );

    const reverseKeysDeep = (val: unknown): unknown => {
      if (val === null || typeof val !== "object" || Array.isArray(val)) return val;
      return Object.fromEntries(
        Object.entries(val as Record<string, unknown>)
          .reverse()
          .map(([k, v]) => [k, reverseKeysDeep(v)]),
      );
    };

    fc.assert(
      fc.property(arbNested, (obj) => {
        expect(stableStringify(obj)).toBe(stableStringify(reverseKeysDeep(obj)));
      }),
      { numRuns: 150 },
    );
  });

  it("assertGatePass rejects any forged GatePass object with field='gate' and orderGate.bypassed", () => {
    const actions = Array.from(MUTATING_ORDER_ACTIONS);
    fc.assert(
      fc.property(
        fc.constantFrom(...actions),
        fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.string()),
        (action, forged) => {
          let caught: unknown = null;
          try {
            assertGatePass(
              {
                provider: "bitunix",
                accountFingerprint: "abcd…wxyz",
                endpoint: "/api/orders",
                payload: { type: action, action, symbol: "BTCUSDT" },
                paperMode: false,
              },
              forged as unknown as GatePass,
            );
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(OrderRefusedError);
          const refused = caught as OrderRefusedError;
          expect(refused.refusal.field).toBe("gate");
          expect(refused.refusal.reason).toBe("missing");
          expect(refused.refusal.messageKey).toBe("orderGate.bypassed");
        },
      ),
      { numRuns: 100 },
    );
  });
});
