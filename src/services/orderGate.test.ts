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

/*
 * FEAT-0011 — acceptance criteria for the order gate.
 *
 * The shape of nearly every test here is the same: build an intent the gate
 * approves, then mutate exactly one field of the payload after construction
 * and assert the gate refuses and names that field. A check that only ever
 * sees consistent input proves nothing.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";
import enCatalogue from "../locales/locales/en.json";
import deCatalogue from "../locales/locales/de.json";
import {
    orderGate,
    assertGatePass,
    accountFingerprint,
    registerKillSwitch,
    registerApiKeyRejected,
    registerBalanceBasis,
    registerActualPositionMode,
    registerRiskLimitCheck,
    translateRefusal,
    translateRefusalField,
    translateRefusalBareField,
    OWN_ARTICLE_KEYS,
    OrderRefusedError,
    MAX_ACCOUNT_STATE_AGE_MS,
    mutatingActionOf,
    type OrderIntent,
    type GatePass,
    type OrderRefusal,
} from "./orderGate";

const ACCOUNT = {
    provider: "bitunix",
    accountFingerprint: "abcd…wxyz",
    // FEAT-0026. The fingerprint above comes from the key, so it says nothing
    // when two accounts on one venue are involved; this names the account
    // itself. Both sides of the check carry it — see `ctx` below.
    accountId: "bitunix-first",
};

/**
 * A well-formed opening order: 1000 USDT account, 1 % risk, 500 stop
 * distance → 10 risk / 500 = 0.02 BTC.
 */
function openIntent(): OrderIntent {
    return {
        kind: "open",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.02",
            price: "50000",
            slPrice: "49500",
            tpPrice: "51000",
            leverage: "10",
            marginMode: "ISOLATED",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            side: "BUY",
            accountSize: new Decimal(1000),
            riskPercentage: new Decimal(1),
            entryPrice: new Decimal(50000),
            stopLossPrice: new Decimal(49500),
            takeProfits: [new Decimal(51000)],
            leverage: new Decimal(10),
            marginMode: "ISOLATED",
            stepSize: new Decimal("0.0001"),
            accountStateAt: Date.now(),
        },
    };
}

function reduceIntent(): OrderIntent {
    return {
        kind: "reduce",
        endpoint: "/api/orders",
        payload: {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "0.5",
            reduceOnly: false,
            tradeSide: "CLOSE",
            positionId: "pos-1",
            // BUG-1001: the hedge close shape; one-way is pinned below.
            positionMode: "HEDGE",
        },
        displayed: {
            ...ACCOUNT,
            symbol: "BTCUSDT",
            side: "BUY",
            positionAmount: new Decimal("0.5"),
            fullClose: true,
            positionId: "pos-1",
        },
    };
}

// BUG-1005: the account's actual Bitunix mode the gate reconciles a close's
// claim against. reduceIntent claims HEDGE, so that is the default.
let actualMode: "ONE_WAY" | "HEDGE" | undefined = "HEDGE";

beforeEach(() => {
    actualMode = "HEDGE";
    registerActualPositionMode(() => actualMode);
    registerBalanceBasis(null);
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
});

afterEach(() => {
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
});

describe("orderGate — baseline", () => {
    it("approves a consistent opening order", () => {
        const verdict = orderGate.verify(openIntent());
        expect(verdict.refusal).toBeNull();
        expect(verdict.approved).toBe(true);
    });

    it("approves a consistent full close", () => {
        expect(orderGate.verify(reduceIntent()).approved).toBe(true);
    });

    it("records every field it compared", () => {
        const verdict = orderGate.verify(openIntent());
        expect(verdict.checked).toEqual(
            expect.arrayContaining([
                "killSwitch",
                "account",
                "symbol",
                "side",
                "qty",
                "price",
                "stopLoss",
                "takeProfit",
                "leverage",
                "marginMode",
                "riskLimits",
            ]),
        );
    });
});

// AC: "Each checked field has a test that mutates it after construction and
// asserts refusal, with the field named in the error."
describe("orderGate — per-field mutation after construction", () => {
    const cases: Array<{
        field: string;
        mutate: (intent: OrderIntent) => void;
        base?: () => OrderIntent;
    }> = [
            {
                field: "symbol",
                mutate: (i) => {
                    i.payload.symbol = "ETHUSDT";
                },
            },
            {
                field: "side",
                mutate: (i) => {
                    i.payload.side = "SELL";
                },
            },
            {
                field: "qty",
                mutate: (i) => {
                    i.payload.qty = "0.2"; // 10x the correct size
                },
            },
            {
                field: "price",
                mutate: (i) => {
                    i.payload.price = "50001";
                },
            },
            {
                field: "stopLoss",
                mutate: (i) => {
                    i.payload.slPrice = "49000";
                },
            },
            {
                field: "takeProfit[0]",
                mutate: (i) => {
                    i.payload.tpPrice = "52000";
                },
            },
            {
                field: "leverage",
                mutate: (i) => {
                    i.payload.leverage = "20";
                },
            },
            {
                field: "marginMode",
                mutate: (i) => {
                    i.payload.marginMode = "CROSS";
                },
            },
            {
                field: "accountState",
                mutate: (i) => {
                    i.displayed.accountStateAt = Date.now() - MAX_ACCOUNT_STATE_AGE_MS - 1;
                },
            },
            {
                field: "positionId",
                base: reduceIntent,
                mutate: (i) => {
                    i.payload.positionId = "pos-2";
                },
            },
            {
                field: "reduceOnly",
                base: reduceIntent,
                mutate: (i) => {
                    i.payload.reduceOnly = false;
                    i.payload.tradeSide = "OPEN";
                },
            },
            {
                field: "orderId",
                base: () => ({
                    kind: "cancel",
                    endpoint: "/api/orders",
                    payload: { type: "cancel-order", symbol: "BTCUSDT", orderId: "o-1" },
                    displayed: { ...ACCOUNT, symbol: "BTCUSDT", orderId: "o-1" },
                }),
                mutate: (i) => {
                    i.payload.orderId = "o-2";
                },
            },
            {
                field: "symbolStatus",
                mutate: (i) => {
                    i.displayed.symbolStatus = "CANCEL_ONLY";
                },
            },
            {
                field: "isApiSupported",
                mutate: (i) => {
                    i.displayed.isApiSupported = false;
                },
            },
            {
                field: "minTradeVolume",
                mutate: (i) => {
                    i.displayed.minTradeVolume = new Decimal("0.05"); // higher than 0.02
                },
            },
            {
                field: "maxLimitOrderVolume",
                mutate: (i) => {
                    i.displayed.maxLimitOrderVolume = new Decimal("0.01"); // lower than 0.02
                },
            },
            {
                field: "maxMarketOrderVolume",
                base: () => {
                    const intent = openIntent();
                    intent.payload.orderType = "MARKET";
                    delete intent.payload.price;
                    return intent;
                },
                mutate: (i) => {
                    i.displayed.maxMarketOrderVolume = new Decimal("0.01"); // lower than 0.02
                },
            },
        ];

    for (const { field, mutate, base } of cases) {
        it(`refuses a mutated ${field} and names it`, () => {
            const intent = (base ?? openIntent)();
            expect(orderGate.verify(intent).approved).toBe(true);

            mutate(intent);

            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.refusal?.field).toBe(field);
            // The refusal has to say by how much, not just that something was wrong.
            expect(verdict.refusal?.values.field).toBe(field);
        });
    }

    it("names both the expected and the actual value", () => {
        const intent = openIntent();
        intent.payload.price = "50001";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.values.expected).toBe("50000");
        expect(refusal?.values.actual).toBe("50001");
    });

    it("reports the tolerance alongside a size mismatch", () => {
        const intent = openIntent();
        intent.payload.qty = "0.2";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.reason).toBe("sizeMismatch");
        expect(refusal?.values.expected).toBe("0.02");
        expect(refusal?.values.actual).toBe("0.2");
        expect(new Decimal(refusal!.values.tolerance).lt("0.02")).toBe(true);
    });

    it("never repairs the payload it refused", () => {
        const intent = openIntent();
        intent.payload.qty = "0.2";
        orderGate.verify(intent);
        expect(intent.payload.qty).toBe("0.2");
    });
});

// AC: "Comparisons use Decimal; a test with values that differ only in float
// representation passes rather than falsely refusing."
describe("orderGate — Decimal comparison", () => {
    it("accepts values that differ only in representation", () => {
        const intent = openIntent();
        // Same numbers, written the way a serializer might emit them.
        intent.payload.price = "50000.00";
        intent.payload.slPrice = "4.95e4";
        intent.payload.tpPrice = "51000.000000";
        intent.payload.qty = "0.0200";

        const verdict = orderGate.verify(intent);
        expect(verdict.refusal).toBeNull();
        expect(verdict.approved).toBe(true);
    });

    it("accepts sub-1e-7 prices written without scientific notation", () => {
        const intent = openIntent();
        intent.displayed.entryPrice = new Decimal("1e-7");
        intent.displayed.stopLossPrice = new Decimal("0.9e-7");
        intent.displayed.takeProfits = [new Decimal("1.2e-7")];
        intent.displayed.accountSize = new Decimal(1000);
        intent.displayed.riskPercentage = new Decimal(1);

        const riskPerUnit = new Decimal("1e-7").minus("0.9e-7").abs();
        const expectedQty = new Decimal(1000).times("0.01").div(riskPerUnit);

        intent.payload.price = "0.0000001";
        intent.payload.slPrice = "0.00000009";
        intent.payload.tpPrice = "0.00000012";
        intent.payload.qty = expectedQty.toFixed(expectedQty.decimalPlaces());

        expect(orderGate.verify(intent).refusal).toBeNull();
    });

    it("would have refused these values under a string comparison", () => {
        // Guards the test above from decaying into a tautology: the strings
        // really are different, it is only the Decimal comparison that makes
        // them equal.
        expect("50000.00").not.toBe("50000");
        expect("4.95e4").not.toBe("49500");
    });
});

describe("orderGate — size tolerance", () => {
    it("tolerates rounding down to the instrument's step size", () => {
        const intent = openIntent();
        intent.displayed.stepSize = new Decimal("0.001");
        intent.payload.qty = "0.019"; // one step below the exact 0.02
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a size one step above the derived size (BUG-0506)", () => {
        // Rounding only ever shrinks, so nothing above expected can be a
        // legitimate rounding — the old symmetric window approved this.
        const intent = openIntent();
        intent.displayed.stepSize = new Decimal("0.001");
        intent.payload.qty = "0.021"; // one step above the exact 0.02
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("qty");
        expect(refusal?.reason).toBe("sizeMismatch");
    });

    it("holds the asymmetry on a coarse step (BUG-0506)", () => {
        // 1200 USDT account, 1 % risk, 5 stop distance → 12 / 5 = 2.4
        // with a step of 1: the old window approved up to 3.4 (+42 % risk).
        const coarseIntent = (): OrderIntent => {
            const intent = openIntent();
            intent.displayed.accountSize = new Decimal(1200);
            intent.displayed.entryPrice = new Decimal(3000);
            intent.displayed.stopLossPrice = new Decimal(2995);
            intent.displayed.takeProfits = [new Decimal(3010)];
            intent.displayed.stepSize = new Decimal("1");
            intent.payload.price = "3000";
            intent.payload.slPrice = "2995";
            intent.payload.tpPrice = "3010";
            intent.payload.qty = "2.4";
            return intent;
        };

        const below = coarseIntent();
        below.payload.qty = "1.4"; // one step below: a legitimate rounding
        expect(orderGate.verify(below).approved).toBe(true);

        const above = coarseIntent();
        above.payload.qty = "3.4"; // one step above: an oversize
        expect(orderGate.verify(above).refusal?.reason).toBe("sizeMismatch");

        const halfStepUp = coarseIntent();
        halfStepUp.payload.qty = "2.9"; // the upward allowance must not scale with the step
        expect(orderGate.verify(halfStepUp).refusal?.reason).toBe("sizeMismatch");

        const noiseUp = coarseIntent();
        noiseUp.payload.qty = "2.402"; // within the 0.1 % representation allowance
        expect(orderGate.verify(noiseUp).approved).toBe(true);
    });

    it("refuses a 10x sizing error however coarse the step", () => {
        const intent = openIntent();
        intent.displayed.stepSize = new Decimal("0.001");
        intent.payload.qty = "0.2";
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });

    it("falls back to a relative floor when no step size is known", () => {
        const intent = openIntent();
        delete intent.displayed.stepSize;
        intent.payload.qty = "0.020019"; // within 0.1 %
        expect(orderGate.verify(intent).approved).toBe(true);

        intent.payload.qty = "0.021"; // 5 % out
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });

    it("refuses an open whose size cannot be derived a second way", () => {
        const intent = openIntent();
        delete intent.displayed.accountSize;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("qty.inputs");
        expect(refusal?.reason).toBe("missing");
    });

    it("refuses a zero stop distance rather than dividing by it", () => {
        const intent = openIntent();
        intent.displayed.stopLossPrice = intent.displayed.entryPrice;
        intent.payload.slPrice = String(intent.displayed.entryPrice);
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });
});

describe("orderGate — modify quantities (BUG-0505)", () => {
    function modifyOrderIntent(): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-9",
                symbol: "BTCUSDT",
                qty: "1",
                price: "50000",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-9",
                entryPrice: new Decimal(50000),
                modifyQuantity: new Decimal(1),
            },
        };
    }

    function tpslPlaceIntent(): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "place",
                symbol: "BTCUSDT",
                params: {
                    symbol: "BTCUSDT",
                    positionId: "pos-1",
                    slPrice: "49500",
                    slQty: "0.3",
                    slStopType: "MARK_PRICE",
                    slOrderType: "MARKET",
                },
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                positionId: "pos-1",
                positionSide: "LONG",
                entryPrice: new Decimal(50000),
                positionAmount: new Decimal("0.5"),
                stopLossPrice: new Decimal(49500),
                stopLossQty: new Decimal("0.3"),
            },
            priceFields: { takeProfit: "params.tpPrice", stopLoss: "params.slPrice" },
            qtyFields: {
                takeProfit: "params.tpQty",
                takeProfitOrderType: "params.tpOrderType",
                stopLoss: "params.slQty",
                stopLossOrderType: "params.slOrderType",
            },
        };
    }

    it("refuses a TP level on the wrong side of entry", () => {
        const intent = tpslPlaceIntent();
        const params = intent.payload.params as Record<string, unknown>;
        params.tpPrice = "49000";
        intent.displayed.takeProfits = [new Decimal(49000)];

        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.messageKey).toBe("orderGate.invalidTpSl");
    });

    it("refuses a TP/SL request without side and entry context", () => {
        const intent = tpslPlaceIntent();
        delete intent.displayed.positionSide;
        delete intent.displayed.entryPrice;

        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.messageKey).toBe("orderGate.missing");
    });

    it("refuses a modify whose payload quantity differs from the displayed quantity", () => {
        const intent = modifyOrderIntent();
        expect(orderGate.verify(intent).approved).toBe(true);

        intent.payload.qty = "1.5";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("qty");
        expect(refusal?.reason).toBe("mismatch");
    });

    it("reads a TP/SL quantity nested under params.slQty", () => {
        const intent = tpslPlaceIntent();
        expect(orderGate.verify(intent).approved).toBe(true);

        // Mutating only the nested quantity field must refuse — this is the
        // field no reader could reach before the fix.
        (intent.payload.params as Record<string, unknown>).slQty = "0.4";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("stopLossQty");
        expect(refusal?.reason).toBe("mismatch");
    });

    it("refuses a modify quantity outside the venue volume limits", () => {
        const below = modifyOrderIntent();
        below.displayed.minTradeVolume = new Decimal("2");
        expect(orderGate.verify(below).refusal?.field).toBe("minTradeVolume");

        const above = modifyOrderIntent();
        above.displayed.maxLimitOrderVolume = new Decimal("0.5");
        expect(orderGate.verify(above).refusal?.field).toBe("maxLimitOrderVolume");
    });

    it("refuses a modify quantity that is not a whole multiple of the step", () => {
        const intent = modifyOrderIntent();
        intent.displayed.stepSize = new Decimal("0.3");
        expect(orderGate.verify(intent).refusal?.field).toBe("stepSize");
    });

    it("bounds a stop quantity by the position it protects", () => {
        const intent = tpslPlaceIntent();
        (intent.payload.params as Record<string, unknown>).slQty = "0.6"; // position holds 0.5
        intent.displayed.stopLossQty = new Decimal("0.6"); // as shown, but unprotectable
        expect(orderGate.verify(intent).refusal?.field).toBe("stopLossQty");
    });

    it("refuses a modify that sends a quantity with no displayed counterpart", () => {
        const intent = modifyOrderIntent();
        delete intent.displayed.modifyQuantity;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.reason).toBe("missing");
        expect(refusal?.field).toBe("qty.inputs");
    });

    it("records the quantity field on an approved modify", () => {
        expect(orderGate.verify(modifyOrderIntent()).checked).toContain("qty");
        expect(orderGate.verify(tpslPlaceIntent()).checked).toContain("stopLossQty");
    });

    it("approves modifies that send no quantity at all unchanged", () => {
        // The position-wide plan shape: prices only, no qty on the wire.
        const intent: OrderIntent = {
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "place-position",
                symbol: "BTCUSDT",
                params: {
                    symbol: "BTCUSDT",
                    positionId: "pos-1",
                    slPrice: "49500",
                    slStopType: "MARK_PRICE",
                },
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                positionId: "pos-1",
                positionSide: "LONG",
                entryPrice: new Decimal(50000),
                stopLossPrice: new Decimal(49500),
            },
            priceFields: { takeProfit: "params.tpPrice", stopLoss: "params.slPrice" },
        };
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.checked).not.toContain("qty");
        expect(verdict.checked).not.toContain("stopLossQty");
    });
});

describe("orderGate — reduce-only sizing", () => {
    it("refuses a close larger than the position", () => {
        const intent = reduceIntent();
        intent.payload.qty = "0.6";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("qty");
        expect(refusal?.values.expected).toBe("<= 0.5");
    });

    it("allows a partial close below the position size", () => {
        const intent = reduceIntent();
        intent.displayed.fullClose = false;
        intent.displayed.minTradeVolume = new Decimal("0.1");
        intent.payload.qty = "0.25";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a partial qty when a full close was declared", () => {
        const intent = reduceIntent();
        intent.payload.qty = "0.25";
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });

    it("refuses a non-positive qty", () => {
        const intent = reduceIntent();
        intent.payload.qty = "0";
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });
});

describe("orderGate — reduce step size (FEAT-0256)", () => {
    /** A position of 0.5 on an instrument whose step is 0.1, minimum 0.1. */
    function steppedReduce(): OrderIntent {
        const intent = reduceIntent();
        intent.displayed.fullClose = false;
        intent.displayed.stepSize = new Decimal("0.1");
        intent.displayed.minTradeVolume = new Decimal("0.1");
        intent.payload.qty = "0.2";
        return intent;
    }

    it("allows a partial close that is a whole multiple of the step", () => {
        expect(orderGate.verify(steppedReduce()).approved).toBe(true);
    });

    it("refuses a partial close that the venue could not fill", () => {
        const intent = steppedReduce();
        intent.payload.qty = "0.25";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("stepSize");
        expect(refusal?.messageKey).toBe("orderGate.stepSize");
        expect(refusal?.values.step).toBe("0.1");
        expect(refusal?.values.actual).toBe("0.25");
    });

    it("records that it checked the step", () => {
        expect(orderGate.verify(steppedReduce()).checked).toContain("stepSize");
    });

    it("does not apply the step rule to a full close", () => {
        // The exemption that matters most. An exchange can hold a size that is
        // not a whole multiple of the current step — after a partial
        // liquidation, or when the step itself changed — and the only order
        // that closes such a position is one for exactly that size. Applying
        // the rule here would lock the trader inside their own position.
        const intent = reduceIntent();
        intent.displayed.fullClose = true;
        intent.displayed.stepSize = new Decimal("0.3");
        intent.displayed.positionAmount = new Decimal("0.7");
        intent.payload.qty = "0.7";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("does not refuse when the instrument's step is unknown", () => {
        // Metadata that has not loaded is an absence, not a violation.
        const intent = steppedReduce();
        delete intent.displayed.stepSize;
        intent.payload.qty = "0.25";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("does not refuse when the step is zero or negative", () => {
        const intent = steppedReduce();
        intent.displayed.stepSize = new Decimal(0);
        intent.payload.qty = "0.25";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("still enforces the position ceiling ahead of the step rule", () => {
        // An oversized close is refused for being oversized — the more
        // specific failure — rather than for its remainder.
        const intent = steppedReduce();
        intent.payload.qty = "0.65";
        expect(orderGate.verify(intent).refusal?.field).toBe("qty");
    });
});

describe("orderGate — reduce minimum trade volume (BUG-0509)", () => {
    /** A position of 0.5, step 0.1, venue minimum 0.1. */
    function minReduce(): OrderIntent {
        const intent = reduceIntent();
        intent.displayed.fullClose = false;
        intent.displayed.stepSize = new Decimal("0.1");
        intent.displayed.minTradeVolume = new Decimal("0.1");
        intent.payload.qty = "0.2";
        return intent;
    }

    it("refuses a partial close below the venue minimum", () => {
        // Step-valid (0.05 is a multiple of 0.01) but below the 0.1
        // minimum — isolates the minimum rule from the step rule.
        const intent = minReduce();
        intent.displayed.stepSize = new Decimal("0.01");
        intent.payload.qty = "0.05";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("minTradeVolume");
        expect(refusal?.messageKey).toBe("orderGate.minTradeVolume");
        expect(refusal?.values.limit).toBe("0.1");
        expect(refusal?.values.actual).toBe("0.05");
    });

    it("records that it checked the minimum", () => {
        expect(orderGate.verify(minReduce()).checked).toContain("minTradeVolume");
    });

    it("approves a partial close at the venue minimum", () => {
        const intent = minReduce();
        intent.payload.qty = "0.1";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("does not apply the minimum to a full close below it", () => {
        // The exemption that keeps small positions closable: a position of
        // 0.05 under a 0.1 minimum must still go out in full.
        const intent = reduceIntent();
        intent.displayed.positionAmount = new Decimal("0.05");
        intent.displayed.minTradeVolume = new Decimal("0.1");
        intent.payload.qty = "0.05";
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("refuses a partial close whose minimum never loaded", () => {
        // Fail closed per BUG-0501 (decision #3553): an unmeasurable size is
        // not a verified size. Full closes stay exempt.
        const intent = minReduce();
        delete intent.displayed.minTradeVolume;
        intent.payload.qty = "0.2";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("minTradeVolume");
        expect(refusal?.reason).toBe("missing");
    });
});

describe("orderGate — account state freshness", () => {
    it("refuses an open when the account state has never been read", () => {
        const intent = openIntent();
        delete intent.displayed.accountStateAt;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("accountState");
        expect(refusal?.reason).toBe("stale");
    });

    it("does not gate a close on account-state freshness", () => {
        // Closing is exactly what a trader needs when the cached account read
        // has gone stale; refusing there would be the wrong failure mode.
        const intent = reduceIntent();
        intent.displayed.leverage = new Decimal(10);
        intent.displayed.accountStateAt = Date.now() - MAX_ACCOUNT_STATE_AGE_MS * 10;
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("does not gate a paper order on it either", () => {
        // Nothing stamps `accountStateAt` in paper mode — there is no exchange
        // read to stamp it — so applying the check refuses every simulated
        // order, which defeats the point of a practice mode.
        const intent = openIntent();
        intent.displayed.paperMode = true;
        delete intent.displayed.accountStateAt;
        expect(orderGate.verify(intent).approved).toBe(true);
    });

    it("still refuses a live order that has no account read", () => {
        // The paper exemption must not be reachable by omission: absent
        // paperMode means live, and live still needs a fresh read.
        const intent = openIntent();
        delete intent.displayed.accountStateAt;
        expect(orderGate.verify(intent).refusal?.field).toBe("accountState");
    });

    it("refuses a stamp ahead of the clock, and names no age (BUG-1056)", () => {
        vi.setSystemTime(1_800_000_000_000);
        const intent = openIntent();
        intent.displayed.accountStateAt = Date.now() + 1;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("accountState");
        expect(refusal?.messageKey).toBe("orderGate.clockChanged");
        expect(refusal?.values?.age).toBe("∞");
        vi.useRealTimers();
    });

    it("names no age for a read that was never stamped (BUG-1056)", () => {
        const intent = openIntent();
        intent.displayed.accountStateAt = undefined;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.messageKey).toBe("orderGate.stale");
        expect(refusal?.values?.age).toBe("∞");
    });

    it.each([0, MAX_ACCOUNT_STATE_AGE_MS])("accepts a read %i ms old (BUG-1056)", (age) => {
        vi.setSystemTime(1_800_000_000_000);
        const intent = openIntent();
        intent.displayed.accountStateAt = Date.now() - age;
        expect(orderGate.verify(intent).approved).toBe(true);
        vi.useRealTimers();
    });

    it("names the age and the limit, so the message can say them", () => {
        // The refusal text interpolates {field}, {age} and {max}. A caller that
        // renders `messageKey` without these values shows the trader the raw
        // placeholders — which is exactly what shipped once.
        const intent = openIntent();
        intent.displayed.accountStateAt = Date.now() - MAX_ACCOUNT_STATE_AGE_MS * 3;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.values.field).toBe("accountState");
        expect(Number(refusal?.values.age)).toBeGreaterThanOrEqual(
            Math.round((MAX_ACCOUNT_STATE_AGE_MS * 3) / 1000),
        );
        expect(refusal?.values.max).toBe(String(MAX_ACCOUNT_STATE_AGE_MS / 1000));
    });
});

describe("orderGate — rendering a refusal", () => {
    // A fake `$_`: substitutes {placeholders}, and echoes the key back when it
    // has no entry, the way svelte-i18n does.
    const MESSAGES: Record<string, string> = {
        "orderGate.stale":
            "Order refused: the account state ({field}) is {age}s old, older than the {max}s limit. Refresh it and try again.",
        "orderGate.fields.accountState": "account state",
        "orderGate.insufficientMargin":
            "Order refused: the order needs {actual} margin but only {limit} is available. The order was not sent.",
    };
    const t = (key: string, options?: { values?: Record<string, string> }) => {
        const template = MESSAGES[key];
        if (template === undefined) return key;
        return template.replace(/\{(\w+)\}/g, (_m, name) => options?.values?.[name] ?? `{${name}}`);
    };

    it("fills in the field, the age and the limit", () => {
        const intent = openIntent();
        intent.displayed.accountStateAt = Date.now() - 120_000;
        const refusal = orderGate.verify(intent).refusal!;

        const text = translateRefusal(refusal, t);
        expect(text).toContain("account state");
        expect(text).toContain("120s old");
        expect(text).toContain("60s limit");
        // The bug this file is guarding against.
        expect(text).not.toContain("{");
    });

    it("falls back to the raw field name when it has no translation", () => {
        const refusal = {
            field: "takeProfit[0]",
            reason: "mismatch",
            messageKey: "orderGate.mismatch",
            values: { field: "takeProfit[0]" },
        };
        // svelte-i18n echoes an unknown key; the raw name beats showing the
        // trader a dotted key path.
        expect(translateRefusal(refusal, t)).not.toContain("orderGate.fields.");
    });

    it("renders the insufficient-margin refusal without raw placeholders", () => {
        // 0.02 BTC × 50000 / 10 = 100 required against 5 available.
        const intent = openIntent();
        intent.displayed.availableMargin = new Decimal(5);
        const refusal = orderGate.verify(intent).refusal!;
        expect(refusal.messageKey).toBe("orderGate.insufficientMargin");

        const text = translateRefusal(refusal, t);
        expect(text).toContain("100");
        expect(text).toContain("5");
        expect(text).not.toContain("{");
    });
});

describe("orderGate — FEAT-0013 seam", () => {
    it("refuses when the kill switch is engaged", () => {
        registerKillSwitch(() => true);
        const verdict = orderGate.verify(openIntent());
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.field).toBe("killSwitch");
    });

    it("checks the kill switch before anything else", () => {
        registerKillSwitch(() => true);
        const intent = openIntent();
        intent.payload.symbol = "ETHUSDT";
        // Even with another field wrong, the kill switch is the answer.
        expect(orderGate.verify(intent).refusal?.field).toBe("killSwitch");
    });

    it("passes the intent to a registered risk-limit check and honours its refusal", () => {
        const check = vi.fn(() => ({
            field: "riskLimit",
            reason: "riskLimit" as const,
            messageKey: "orderGate.riskLimit",
            values: { field: "riskLimit", detail: "daily loss cap" },
        }));
        registerRiskLimitCheck(check);

        const verdict = orderGate.verify(openIntent());
        expect(check).toHaveBeenCalledOnce();
        expect(verdict.refusal?.field).toBe("riskLimit");
    });

    it("approves when no limits are registered", () => {
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });
});

// AC: "A refusal produces no network call at all — asserted against a mocked
// transport." AC: "The gate runs with the network down."
describe("orderGate — submit", () => {
    it("never reaches the transport on refusal", async () => {
        const transport = vi.fn();
        const intent = openIntent();
        intent.payload.qty = "0.2";

        await expect(orderGate.submit(intent, transport)).rejects.toBeInstanceOf(
            OrderRefusedError,
        );
        expect(transport).not.toHaveBeenCalled();
    });

    it("carries the refusal detail on the thrown error", async () => {
        const intent = openIntent();
        intent.payload.symbol = "ETHUSDT";
        await expect(orderGate.submit(intent, vi.fn())).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "symbol", values: { expected: "BTCUSDT", actual: "ETHUSDT" } },
        });
    });

    it("verifies with the network down", async () => {
        const globalFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(
            new Error("ENETDOWN"),
        );
        try {
            const bad = openIntent();
            bad.payload.side = "SELL";
            expect(orderGate.verify(bad).refusal?.field).toBe("side");
            expect(orderGate.verify(openIntent()).approved).toBe(true);
            expect(globalFetch).not.toHaveBeenCalled();
        } finally {
            globalFetch.mockRestore();
        }
    });

    it("hands the transport a pass the transport accepts", async () => {
        const intent = openIntent();
        const result = await orderGate.submit(intent, async (pass) => {
            assertGatePass(
                {
                    endpoint: intent.endpoint,
                    payload: intent.payload,
                    provider: ACCOUNT.provider,
                    accountFingerprint: ACCOUNT.accountFingerprint,
                    accountId: ACCOUNT.accountId,
                    paperMode: false,
                },
                pass,
            );
            return "sent";
        });
        expect(result).toBe("sent");
    });
});

// AC: "Every order-placing path in the codebase reaches the exchange only
// through the gate — proven by a test that adds a call site bypassing it and
// fails."
describe("orderGate — the transport is unreachable without a pass", () => {
    const ctx = (payload: Record<string, unknown>) => ({
        endpoint: "/api/orders",
        payload,
        provider: ACCOUNT.provider,
        accountFingerprint: ACCOUNT.accountFingerprint,
        accountId: ACCOUNT.accountId,
        paperMode: false,
    });

    it.each(["place", "place-position"])(
        "refuses an ungated TP/SL %s request",
        (action) => {
            expect(() => assertGatePass(ctx({ action, symbol: "BTCUSDT" }))).toThrow(
                OrderRefusedError,
            );
        },
    );

    it.each(["place", "place-position"])(
        "refuses a TP/SL action shadowed by a read-only type",
        (action) => {
            expect(() =>
                assertGatePass(ctx({ type: "history", action, symbol: "BTCUSDT" })),
            ).toThrow(OrderRefusedError);
        },
    );

    it("refuses conflicting mutating action fields", () => {
        expect(() =>
            assertGatePass(
                ctx({ action: "place", type: "cancel-all", symbol: "BTCUSDT" }),
            ),
        ).toThrow(OrderRefusedError);
    });

    it.each(["place", "place-position"])(
        "refuses a URL-only TP/SL %s request without a pass",
        (action) => {
            expect(() =>
                assertGatePass({
                    ...ctx({ symbol: "BTCUSDT" }),
                    endpoint: `/api/tpsl?action=${action}`,
                }),
            ).toThrow(OrderRefusedError);
        },
    );

    it("consumes a pass presented with conflicting discriminators", async () => {
        const intent = reduceIntent();
        let captured: GatePass | null = null;
        await orderGate.submit(intent, async (pass) => {
            captured = pass;
            return "held";
        });
        expect(captured).not.toBeNull();

        const mismatched = {
            ...ctx(intent.payload),
            payload: { ...intent.payload, action: "place" },
        };
        let mismatchedError: unknown;
        try {
            assertGatePass(mismatched, captured!);
        } catch (error) {
            mismatchedError = error;
        }
        expect(mismatchedError).toMatchObject({ refusal: { field: "action" } });

        let reusedError: unknown;
        try {
            assertGatePass(ctx(intent.payload), captured!);
        } catch (error) {
            reusedError = error;
        }
        expect(reusedError).toMatchObject({ refusal: { field: "gate" } });
    });

    it("rejects a mutating request with no pass at all", () => {
        // This is the bypassing call site: it constructs a payload and heads
        // straight for the transport.
        expect(() =>
            assertGatePass(ctx({ type: "place-order", symbol: "BTCUSDT", qty: "1" })),
        ).toThrow(OrderRefusedError);
    });

    it.each([
        "place-order",
        "close-position",
        "close-all-positions",
        "flash-close-position",
        "cancel-order",
        "cancel-all",
        "modify-order",
    ])("rejects %s without a pass", (type) => {
        expect(() => assertGatePass(ctx({ type, symbol: "BTCUSDT" }))).toThrow(
            OrderRefusedError,
        );
    });

    it("rejects a forged pass", () => {
        const forged = {} as GatePass;
        expect(() =>
            assertGatePass(ctx({ type: "cancel-all" }), forged),
        ).toThrow(OrderRefusedError);
    });

    it("lets read-only requests through untouched", () => {
        expect(() => assertGatePass(ctx({ type: "history" }))).not.toThrow();
        expect(() => assertGatePass(ctx({ type: "pending" }))).not.toThrow();
        expect(() => assertGatePass(ctx({ type: "order-detail" }))).not.toThrow();
    });

    it("refuses to reuse a pass", async () => {
        const intent = reduceIntent();
        let captured: GatePass | null = null;
        await orderGate.submit(intent, async (pass) => {
            captured = pass;
            assertGatePass(ctx(intent.payload), pass);
        });
        expect(() => assertGatePass(ctx(intent.payload), captured!)).toThrow(
            OrderRefusedError,
        );
    });

    it("refuses a pass replayed against a different action", async () => {
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(ctx({ ...intent.payload, type: "cancel-all" }), pass),
            ),
        ).rejects.toMatchObject({ refusal: { field: "action" } });
    });

    it("refuses a pass replayed against a different symbol", async () => {
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(ctx({ ...intent.payload, symbol: "ETHUSDT" }), pass),
            ),
        ).rejects.toMatchObject({ refusal: { field: "symbol" } });
    });

    it("refuses when the account changed between approval and transmission", async () => {
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(
                    { ...ctx(intent.payload), provider: "bitget" },
                    pass,
                ),
            ),
        ).rejects.toMatchObject({ refusal: { field: "account" } });
    });

    it("refuses when the API key changed between approval and transmission", async () => {
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(
                    { ...ctx(intent.payload), accountFingerprint: "othe…rkey" },
                    pass,
                ),
            ),
        ).rejects.toMatchObject({ refusal: { field: "account" } });
    });

    /*
     * FEAT-0026's acceptance criterion, and the case the item's own audit
     * wrongly recorded as already satisfied.
     *
     * Two accounts on one venue: same provider, same key string, different
     * account. `accountFingerprint` derives from the key, so it cannot see
     * this — both sides fingerprint identically and agree. Before the account
     * id was carried in the pass, the order went out on whichever account the
     * venue lookup happened to return, while the screen named the other one.
     */
    it("refuses when the account was switched under the order, on one venue", async () => {
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(
                    { ...ctx(intent.payload), accountId: "bitunix-second" },
                    pass,
                ),
            ),
        ).rejects.toMatchObject({ refusal: { field: "account" } });
    });

    it("names the accounts in the refusal, not the key material", async () => {
        const intent = reduceIntent();
        const err = await orderGate
            .submit(intent, async (pass) =>
                assertGatePass(
                    { ...ctx(intent.payload), accountId: "bitunix-second" },
                    pass,
                ),
            )
            .catch((e) => e as { refusal: { values: Record<string, unknown> } });

        // An id is not credential material, so it may be shown. The trader has
        // to be able to tell *which* account the order would have gone to.
        expect(err.refusal.values.actual).toBe("bitunix-second");
    });

    /*
     * The compatibility half. Every caller that predates FEAT-0026 builds a
     * `displayed` block with no `accountId`, and those must keep working —
     * `DisplayedState`'s contract is that an absent field is not compared.
     */
    it("does not compare an account id the pass never carried", async () => {
        const intent = reduceIntent();
        delete (intent.displayed as { accountId?: string }).accountId;

        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass(
                    { ...ctx(intent.payload), accountId: "anything-at-all" },
                    pass,
                ),
            ),
        ).resolves.not.toThrow();
    });

    it("refuses when paper mode changed between approval and transmission", async () => {
        // FEAT-0012. The dangerous direction is believing you are simulating
        // while live, so a mode that moved under the order stops it.
        const intent = reduceIntent();
        await expect(
            orderGate.submit(intent, async (pass) =>
                assertGatePass({ ...ctx(intent.payload), paperMode: true }, pass),
            ),
        ).rejects.toMatchObject({
            refusal: { field: "mode", values: { expected: "live", actual: "paper" } },
        });
    });

    it("classifies every mutating action and no read-only one", () => {
        expect(mutatingActionOf({ type: "place-order" })).toBe("place-order");
        expect(mutatingActionOf({ action: "cancel" })).toBe("cancel");
        expect(mutatingActionOf({ action: "place" })).toBe("place");
        expect(mutatingActionOf({ action: "place-position" })).toBe("place-position");
        // BUG-0687: the add-a-leg endpoint moves money like the others and
        // must be classified, or it would travel without a pass.
        expect(mutatingActionOf({ action: "modify-position" })).toBe("modify-position");
        expect(mutatingActionOf({ type: "history", action: "place" })).toBe("place");
        expect(mutatingActionOf({ type: "history", action: "place-position" })).toBe(
            "place-position",
        );
        expect(mutatingActionOf({}, "/api/tpsl?action=place")).toBe("place");
        expect(mutatingActionOf({}, "/api/tpsl?action=place-position")).toBe(
            "place-position",
        );
        expect(mutatingActionOf({}, "/api/tpsl?action=modify-position")).toBe(
            "modify-position",
        );
        expect(mutatingActionOf({ type: "history" })).toBeNull();
        expect(mutatingActionOf({})).toBeNull();
    });
});

describe("orderGate — symbol", () => {
    it("refuses a symbol the payload names but the UI never showed", () => {
        const intent = reduceIntent();
        delete intent.displayed.symbol;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("symbol");
        expect(refusal?.reason).toBe("missing");
    });

    it("compares the symbol on an account-wide bulk action that names one", () => {
        const bulk: OrderIntent = {
            kind: "bulk",
            endpoint: "/api/orders",
            payload: { type: "cancel-all", symbol: "BTCUSDT" },
            displayed: { ...ACCOUNT, symbol: "BTCUSDT" },
        };
        expect(orderGate.verify(bulk).approved).toBe(true);

        bulk.payload.symbol = "ETHUSDT";
        expect(orderGate.verify(bulk).refusal?.field).toBe("symbol");
    });

    it("has nothing to compare on an account-wide bulk action with no symbol", () => {
        expect(
            orderGate.verify({
                kind: "bulk",
                endpoint: "/api/orders",
                payload: { type: "cancel-all", symbol: undefined },
                displayed: { ...ACCOUNT },
            }).approved,
        ).toBe(true);
    });

    it("requires a symbol on anything that moves a position", () => {
        const intent = reduceIntent();
        delete intent.payload.symbol;
        delete intent.displayed.symbol;
        expect(orderGate.verify(intent).refusal?.field).toBe("symbol");
    });
});

describe("orderGate — identifiers that arrive as Decimals", () => {
    it("compares an order ID that reached the payload as a Decimal", () => {
        const intent: OrderIntent = {
            kind: "cancel",
            endpoint: "/api/tpsl",
            payload: {
                action: "cancel",
                symbol: "BTCUSDT",
                orderId: new Decimal("1234567890123456789.123"),
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "1234567890123456789.123",
            },
        };
        expect(orderGate.verify(intent).approved).toBe(true);

        intent.payload.orderId = new Decimal("1234567890123456789.124");
        expect(orderGate.verify(intent).refusal?.field).toBe("orderId");
    });
});

describe("orderGate — prototype pollution", () => {
    it("does not resolve a price inherited from Object.prototype", () => {
        const polluted = Object.create({ price: "50000" }) as Record<string, unknown>;
        Object.assign(polluted, {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            qty: "0.02",
            slPrice: "49500",
            tpPrice: "51000",
            leverage: "10",
            marginMode: "ISOLATED",
        });
        const intent = openIntent();
        intent.payload = polluted;
        // The inherited `price` must not answer for a price the order never set.
        expect(orderGate.verify(intent).refusal?.field).toBe("price");
    });
});

// AC: "Refusal messages exist in German and English."
describe("orderGate — refusal messages", () => {
    it("translates the field name into the message", () => {
        const refusal = orderGate.verify({
            ...openIntent(),
            payload: { ...openIntent().payload, symbol: "ETHUSDT" },
        }).refusal!;

        const t = (key: string, options?: { values?: Record<string, string> }) => {
            if (key === "orderGate.fields.symbol") return "das Symbol";
            if (key === "orderGate.mismatch") {
                return `Order abgelehnt: ${options?.values?.field} (${options?.values?.expected} / ${options?.values?.actual})`;
            }
            return key;
        };

        expect(translateRefusal(refusal, t)).toBe(
            "Order abgelehnt: das Symbol (BTCUSDT / ETHUSDT)",
        );
    });

    it("falls back to the raw field name when no translation exists", () => {
        const intent = openIntent();
        intent.payload.tpPrice = "52000";
        const refusal = orderGate.verify(intent).refusal!;
        // svelte-i18n echoes an unknown key back.
        const echo = (key: string, options?: { values?: Record<string, string> }) =>
            key === "orderGate.mismatch" ? `field=${options?.values?.field}` : key;
        expect(translateRefusal(refusal, echo)).toBe("field=takeProfit[0]");
    });
});

// BUG-0569. The audit panel shows a refusal without the surrounding gate
// sentence, so it needs the field half of `translateRefusal` on its own.
// These pin that half's contract, and — the reason it is a separate export —
// that it cannot disagree with the toast.
describe("translateRefusalField", () => {
    /** svelte-i18n's real behaviour: an unknown key comes back unchanged. */
    const echo = (key: string) => key;
    const withField = (field: string) => (key: string) =>
        key === `orderGate.fields.${field}` ? "the position size" : key;

    it("names a field the way a trader reads it, not the way the code does", () => {
        expect(translateRefusalField("qty", withField("qty"))).toBe("the position size");
    });

    it("falls back to the raw name rather than a dotted key path", () => {
        // "takeProfit[0]" is a real field value the gate produces and there is
        // no `orderGate.fields.takeProfit[0]` entry, by design.
        expect(translateRefusalField("takeProfit[0]", echo)).toBe("takeProfit[0]");
        expect(translateRefusalField("takeProfit[0]", echo)).not.toContain("orderGate.fields");
    });

    it("treats an echoed key as untranslated, not as its own value", () => {
        // The `t` below returns the key for everything, which is exactly what
        // svelte-i18n does for a missing entry. Naively trusting the return
        // value would print "orderGate.fields.qty" to the trader.
        const t = (key: string) => key;
        expect(translateRefusalField("qty", t)).toBe("qty");
    });

    it("passes an empty field through instead of looking up the root key", () => {
        expect(translateRefusalField("", echo)).toBe("");
    });

    it("gives the toast and the panel the same word for the same field", () => {
        // AC 3, as an invariant rather than a spot check: whatever the panel
        // resolves, the toast's message must contain. The component test runs
        // this over the shipped dictionary; here the stub keeps it pinned to
        // the pure module, with no Svelte or JSON in the way.
        for (const field of ["qty", "accountState", "takeProfit[0]"]) {
            const t = (key: string, options?: { values?: Record<string, string> }) => {
                if (key === `orderGate.fields.${field}`) return `the ${field}`;
                if (key === "orderGate.mismatch") {
                    return `Order refused: ${options?.values?.field} does not match.`;
                }
                return key;
            };
            const refusal = {
                field,
                reason: "mismatch",
                messageKey: "orderGate.mismatch",
                values: { field },
            } satisfies OrderRefusal;

            expect(translateRefusal(refusal, t)).toContain(translateRefusalField(field, t));
        }
    });
});

describe("accountFingerprint", () => {
    it("never returns the key itself", () => {
        const key = "AKIAEXAMPLEKEY123456";
        const fingerprint = accountFingerprint(key);
        expect(fingerprint).not.toBe(key);
        expect(fingerprint).not.toContain("EXAMPLEKEY");
        expect(fingerprint).toMatch(/^[0-9a-f]+#\d+$/);
    });

    it("does not leak a short key wholesale", () => {
        const fingerprint = accountFingerprint("abc");
        expect(fingerprint).not.toContain("abc");
        expect(fingerprint).toMatch(/^[0-9a-f]+#\d+$/);
    });

    it("is stable and distinguishes accounts", () => {
        expect(accountFingerprint("key-one-aaaa")).toBe(accountFingerprint("key-one-aaaa"));
        expect(accountFingerprint("key-one-aaaa")).not.toBe(accountFingerprint("key-two-bbbb"));
    });

    it("tells two same-length short keys apart (BUG-0570)", () => {
        // Same first two characters, same length: the old slice form
        // returned "ke…5" for both, so a mid-signing key swap went unseen.
        expect(accountFingerprint("key-a")).not.toBe(accountFingerprint("key-b"));
    });

    it("has a defined answer for a missing key", () => {
        expect(accountFingerprint(undefined)).toBe("none");
        expect(accountFingerprint("")).toBe("none");
    });
});

describe("FEAT-0067 — trading pair metadata validation", () => {
    it("refuses an order below minTradeVolume", () => {
        const intent = openIntent();
        intent.displayed.minTradeVolume = new Decimal("0.05");
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("minTradeVolume");
        expect(refusal?.values.limit).toBe("0.05");
        expect(refusal?.values.actual).toBe("0.02");
    });

    it("refuses a limit order above maxLimitOrderVolume", () => {
        const intent = openIntent();
        intent.payload.orderType = "LIMIT";
        intent.displayed.maxLimitOrderVolume = new Decimal("0.01");
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxLimitOrderVolume");
        expect(refusal?.values.limit).toBe("0.01");
        expect(refusal?.values.actual).toBe("0.02");
    });

    it("refuses a market order above maxMarketOrderVolume", () => {
        const intent = openIntent();
        intent.payload.orderType = "MARKET";
        delete intent.payload.price;
        intent.displayed.maxMarketOrderVolume = new Decimal("0.01");
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("maxMarketOrderVolume");
        expect(refusal?.values.limit).toBe("0.01");
        expect(refusal?.values.actual).toBe("0.02");
    });

    it("refuses when symbolStatus is CANCEL_ONLY", () => {
        const intent = openIntent();
        intent.displayed.symbolStatus = "CANCEL_ONLY";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("symbolStatus");
        expect(refusal?.values.status).toBe("CANCEL_ONLY");
    });

    it("refuses when symbolStatus is STOP", () => {
        const intent = openIntent();
        intent.displayed.symbolStatus = "STOP";
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("symbolStatus");
        expect(refusal?.values.status).toBe("STOP");
    });

    it("refuses when isApiSupported is false", () => {
        const intent = openIntent();
        intent.displayed.isApiSupported = false;
        const refusal = orderGate.verify(intent).refusal;
        expect(refusal?.field).toBe("isApiSupported");
    });

    it("approves when all trading pair limits and statuses are satisfied", () => {
        const intent = openIntent();
        intent.displayed.minTradeVolume = new Decimal("0.001");
        intent.displayed.maxLimitOrderVolume = new Decimal("100");
        intent.displayed.symbolStatus = "OPEN";
        intent.displayed.isApiSupported = true;
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });
});

describe("orderGate — provenance (BUG-0494)", () => {
    it("refuses a bot-stamped intent while paper trading is off", () => {
        // The flip case: the bot's pre-check saw paper on, the gate reads
        // the mode fresh at approval time and sees it off. Without the
        // stamp the gate would approve this as a live order.
        const intent = openIntent();
        intent.origin = "bot";
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.messageKey).toBe("orderGate.botPaperOnly");
    });

    it("approves the same bot-stamped intent in paper mode", () => {
        const intent = openIntent();
        intent.origin = "bot";
        intent.displayed.paperMode = true;
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("leaves manual and unstamped intents on their exact behaviour", () => {
        const manual = openIntent();
        manual.origin = "manual";
        expect(orderGate.verify(manual).approved).toBe(true);
        // Absent means "not a bot order": every pre-provenance call site
        // (closes, cancels, modifies) is unaffected.
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });
});

describe("orderGate — an open above the free balance is refused (BUG-0549)", () => {
    // 0.02 BTC × 50000 / 10 = 100 USDT of required margin.
    it("refuses an open whose required margin exceeds the available balance", () => {
        const intent = openIntent();
        intent.displayed.availableMargin = new Decimal(5);
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.field).toBe("availableMargin");
        expect(verdict.refusal?.messageKey).toBe("orderGate.insufficientMargin");
        // AC: the refusal names both numbers — balance held and margin needed.
        expect(verdict.refusal?.values).toMatchObject({ limit: "5", actual: "100" });
        expect(verdict.checked).toContain("availableMargin");
    });

    it("approves the same open when the balance covers the margin", () => {
        const intent = openIntent();
        intent.displayed.availableMargin = new Decimal(200);
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
        // The check ran and compared — an approve must not pass by skip.
        expect(verdict.checked).toContain("availableMargin");
    });

    it("keeps skipping an open while the balance has not loaded (BUG-0511)", () => {
        // The loaded-balance refusal above is what BUG-0549 adds; an absent
        // reading still leaves the risk-derived size check as the open's
        // ceiling, so the baseline intent stays approved.
        const intent = openIntent();
        expect(intent.displayed.availableMargin).toBeUndefined();
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
        // Deliberate, recorded skip (IDEA-0563, decided P2: warn, don't
        // block): the comparison did not run, but the audit shows the
        // decision instead of an omission.
        expect(verdict.checked).not.toContain("availableMargin");
        expect(verdict.checked).toContain("availableMarginUnmeasured");
    });

    it("treats a non-finite balance like an absent one", () => {
        // NaN compares false against everything, so measuring against it
        // would approve with the check marked as run. Unmeasurable instead.
        const open = openIntent();
        open.displayed.availableMargin = new Decimal(NaN);
        const openVerdict = orderGate.verify(open);
        expect(openVerdict.approved).toBe(true);
        expect(openVerdict.checked).not.toContain("availableMargin");
        expect(openVerdict.checked).toContain("availableMarginUnmeasured");
    });

    it("approves an open that exactly consumes the available balance", () => {
        // The refusal fires above the balance, not at it: required == available
        // leaves nothing, but nothing is overspent.
        const intent = openIntent();
        intent.displayed.availableMargin = new Decimal(100);
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
        expect(verdict.checked).toContain("availableMargin");
    });
});

// BUG-0597 — UTA states direction transactionally while `displayed.side`
// keeps the position convention, so the gate verifies the triple
// (displayed position, posSide, payload direction) on reduce intents
// instead of direct side parity.
describe("orderGate — UTA side triple on reduce intents", () => {
    function utaCloseIntent(overrides: {
        displayedSide?: string;
        payloadSide?: string;
        posSide?: string | null;
        reduceOnly?: boolean;
        provider?: string;
    } = {}): OrderIntent {
        const intent = reduceIntent();
        // Default is the hedge close-long triple; pass posSide: null to
        // exercise the posSide-less (one-way) shape.
        const posSide = overrides.posSide === undefined ? "LONG" : overrides.posSide;
        return {
            ...intent,
            payload: {
                ...intent.payload,
                side: overrides.payloadSide ?? "SELL",
                ...(posSide === null ? {} : { posSide }),
                reduceOnly: overrides.reduceOnly ?? false,
                tradeSide: "CLOSE",
            },
            displayed: {
                ...intent.displayed,
                provider: overrides.provider ?? "bitget",
                side: overrides.displayedSide ?? "BUY",
            },
        };
    }

    it("approves a hedge close-long triple", () => {
        const verdict = orderGate.verify(utaCloseIntent());

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("refuses a flipped posSide and names it", () => {
        // SELL into a SHORT opens instead of closing the displayed long.
        const verdict = orderGate.verify(utaCloseIntent({ posSide: "SHORT" }));

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.field).toBe("posSide");
    });

    it("refuses a payload direction that does not close the named side", () => {
        const verdict = orderGate.verify(
            utaCloseIntent({ posSide: "LONG", payloadSide: "BUY" }),
        );

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.field).toBe("side");
    });

    it("approves a one-way close with inverted direction and reduceOnly", () => {
        const verdict = orderGate.verify(
            utaCloseIntent({ posSide: null, reduceOnly: true }),
        );

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("refuses a same-side one-way close, which is never a close", () => {
        const verdict = orderGate.verify(
            utaCloseIntent({ posSide: null, reduceOnly: true, payloadSide: "BUY" }),
        );

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.field).toBe("side");
    });

    it("leaves non-UTA reduce intents on direct parity", () => {
        // Bitunix keeps the position convention on the payload: displayed
        // BUY against payload SELL must still refuse, UTA rules or not.
        const verdict = orderGate.verify(reduceIntent());

        expect(verdict.approved).toBe(true);
        const mutated = reduceIntent();
        (mutated.payload as Record<string, unknown>).side = "SELL";
        const refused = orderGate.verify(mutated);

        expect(refused.approved).toBe(false);
        expect(refused.refusal?.field).toBe("side");
    });

    it("approves Bitunix reduce close with tradeSide=CLOSE and reduceOnly=false (BUG-0971)", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = false;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("refuses live Bitunix tradeSide=CLOSE with reduceOnly=false when positionId is missing (BUG-0971)", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = false;
        delete intent.payload.positionId;
        delete intent.displayed.positionId;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionId",
            reason: "missing",
            messageKey: "orderGate.missing",
        });
    });

    it("allows paper Bitunix tradeSide=CLOSE with reduceOnly=false when positionId is missing", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = false;
        delete intent.payload.positionId;
        delete intent.displayed.positionId;
        intent.displayed.paperMode = true;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("allows Bitget UTA hedge close with reduceOnly=false and tradeSide=CLOSE without positionId", () => {
        const intent = utaCloseIntent({ posSide: "LONG", reduceOnly: false });
        delete intent.payload.positionId;
        delete intent.displayed.positionId;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });
});

// BUG-0575 (#3693). `orderGate.invalidTpSl` is the one template whose own
// article precedes {field} ("the {field} price" / "Der {field}-Preis"), while
// the label it receives already carries one ("the take profit" /
// "der Take-Profit"). These render through the shipped dictionaries —
// imported, not copied — so the tests fail when the catalogue regresses,
// not just when the code does. Same import shape as the component tests.
describe("orderGate — invalidTpSl article", () => {
    /** Dotted-key lookup with svelte-i18n's echo-back for a missing entry. */
    function catalogueT(catalogue: object) {
        return (key: string, options?: { values?: Record<string, string> }) => {
            const template = key
                .split(".")
                .reduce<unknown>(
                    (node, part) =>
                        typeof node === "object" && node !== null
                            ? (node as Record<string, unknown>)[part]
                            : undefined,
                    catalogue,
                );
            if (typeof template !== "string") return key;
            return template.replace(/\{(\w+)\}/g, (_m, name) => options?.values?.[name] ?? "?");
        };
    }

    const VALUES = {
        actual: "-5",
        entryPrice: "50000",
        side: "long",
        limit: "100",
        age: "120",
        max: "60",
        expected: "E",
    };

    function invalidTpSlRefusal(field: string) {
        return {
            field,
            reason: "unsupported",
            messageKey: "orderGate.invalidTpSl",
            values: { field, ...VALUES },
        } satisfies OrderRefusal;
    }

    it.each([
        ["takeProfit", "Order refused: the take profit price -5 is not valid for this long position with entry price 50,000. The order was not sent."],
        ["stopLoss", "Order refused: the stop loss price -5 is not valid for this long position with entry price 50,000. The order was not sent."],
    ])("renders the English %s refusal without a doubled article", (field, expected) => {
        expect(translateRefusal(invalidTpSlRefusal(field), catalogueT(enCatalogue))).toBe(expected);
    });

    it.each([
        ["takeProfit", "Order abgelehnt: Der Take-Profit-Preis -5 ist für diese long-Position mit Einstiegskurs 50,000 ungültig. Die Order wurde nicht gesendet."],
        ["stopLoss", "Order abgelehnt: Der Stop-Loss-Preis -5 ist für diese long-Position mit Einstiegskurs 50,000 ungültig. Die Order wurde nicht gesendet."],
    ])("renders the German %s refusal without a doubled article", (field, expected) => {
        expect(translateRefusal(invalidTpSlRefusal(field), catalogueT(deCatalogue))).toBe(expected);
    });

    it.each([...OWN_ARTICLE_KEYS])("renders %s without a doubled article in both locales", (messageKey) => {
        for (const catalogue of [enCatalogue, deCatalogue]) {
            const text = translateRefusal(
                { field: "takeProfit", reason: "unsupported", messageKey, values: { field: "takeProfit", ...VALUES, referencePrice: "1" } },
                catalogueT(catalogue),
            );
            expect(text).not.toContain("{");
            expect(text).not.toContain("orderGate.");
            expect(text).not.toMatch(/the the|der der/i);
        }
    });

    it("falls back from a missing bare label to the article form, then raw", () => {
        // The chain is bare → fields.* → raw name, the same totality contract
        // translateRefusalField keeps: a future field without a bare entry
        // renders today's doubled article rather than a dotted key path.
        // Visible by design — only takeProfit/stopLoss reach invalidTpSl.
        const stub = (key: string) =>
            key === "orderGate.fields.qty" ? "the position size" : key;
        expect(translateRefusalBareField("takeProfit", catalogueT(enCatalogue))).toBe("take profit");
        expect(translateRefusalBareField("qty", stub)).toBe("the position size");
        expect(translateRefusalBareField("nope", stub)).toBe("nope");
        expect(translateRefusalBareField("", stub)).toBe("");
    });

    it("keeps the article labels in every other {field} template", () => {
        // AC2/AC3 as a full-set regression: all {field} templates under
        // orderGate except those with their own article, both locales, rendered with the real
        // article label. If a future template gains its own article, the
        // doubled-article assertion below catches it here, not in prod.
        for (const [catalogue, label] of [
            [enCatalogue, "the take profit"],
            [deCatalogue, "der Take-Profit"],
        ] as const) {
            for (const key of fieldTemplateKeys(catalogue)) {
                if (OWN_ARTICLE_KEYS.has(key)) continue;
                const refusal = {
                    field: "takeProfit",
                    reason: "unsupported",
                    messageKey: key,
                    values: { field: "takeProfit", ...VALUES },
                } satisfies OrderRefusal;
                const text = translateRefusal(refusal, catalogueT(catalogue));
                expect(text).toContain(label);
                expect(text).not.toContain("{");
                expect(text).not.toMatch(/the the|der der/i);
            }
        }
    });

    /** Every dotted key under orderGate whose template takes {field}. */
    function fieldTemplateKeys(catalogue: { orderGate: Record<string, unknown> }): string[] {
        const keys: string[] = [];
        const walk = (node: unknown, prefix: string) => {
            if (typeof node === "string") {
                if (node.includes("{field}")) keys.push(prefix);
                return;
            }
            if (typeof node === "object" && node !== null) {
                for (const [part, child] of Object.entries(node)) {
                    walk(child, prefix ? `${prefix}.${part}` : part);
                }
            }
        };
        walk(catalogue.orderGate, "orderGate");
        return keys;
    }
});

describe("balance basis (BUG-0947)", () => {
    afterEach(() => registerBalanceBasis(null));

    it("is part of verifying a live open", () => {
        registerBalanceBasis(() => null);
        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe("orderGate.liveBalanceUnconfirmed");
    });

    it("refuses a live open sized above the confirmed balance", () => {
        registerBalanceBasis(() => new Decimal(150));
        expect(orderGate.verify(openIntent()).refusal?.messageKey).toBe("orderGate.accountSizeAboveBalance");
    });

    it("leaves paper orders alone", () => {
        registerBalanceBasis(() => null);
        const intent = openIntent();
        intent.displayed.paperMode = true;
        expect(orderGate.verify(intent).checked).not.toContain("balanceBasis");
    });
});

describe("rejected API key (BUG-1020)", () => {
    beforeEach(() => registerApiKeyRejected(() => true));
    afterEach(() => registerApiKeyRejected(null));

    it("is the reason a live open is refused, ahead of an old account state", () => {
        const intent = openIntent();
        intent.displayed.accountStateAt = 0;
        const verdict = orderGate.verify(intent);
        expect(verdict.refusal?.messageKey).toBe("orderGate.apiKeyRejected");
        expect(verdict.checked).toContain("apiKey");
    });

    it("leaves a paper open alone", () => {
        const intent = openIntent();
        intent.displayed.paperMode = true;
        expect(orderGate.verify(intent).checked).not.toContain("apiKey");
    });

    it("lets a live close through", () => {
        const verdict = orderGate.verify(reduceIntent());
        expect(verdict.approved).toBe(true);
        expect(verdict.checked).not.toContain("apiKey");
    });

    it("lets a live open pass once the key is accepted", () => {
        registerApiKeyRejected(() => false);
        expect(orderGate.verify(openIntent()).approved).toBe(true);
    });
});

describe("orderGate — prospective margin ceiling on modifies (IDEA-0566)", () => {
    afterEach(() => registerBalanceBasis(null));

    function enlargingModify(overrides: Partial<OrderIntent["displayed"]> = {}): OrderIntent {
        return {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-9",
                symbol: "BTCUSDT",
                qty: "1",
                price: "50000",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-9",
                entryPrice: new Decimal(50000),
                modifyQuantity: new Decimal(1),
                previousQuantity: new Decimal("0.2"),
                leverage: new Decimal(10),
                availableMargin: new Decimal(1000),
                ...overrides,
            },
        };
    }

    it("refuses a quantity-increasing modify without previousPrice when full margin exceeds availableMargin", () => {
        // Without previousPrice: fails closed to full 1 × 50000 / 10 = 5000 > 1000
        const verdict = orderGate.verify(enlargingModify());
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "availableMargin",
            reason: "riskLimit",
            messageKey: "orderGate.insufficientMargin",
            values: {
                field: "availableMargin",
                limit: "1000",
                actual: "5000",
            },
        });
        expect(verdict.checked).toContain("availableMargin");
    });

    it("credits resting frozen margin on live accounts (incremental delta) and distinguishes paper mode", () => {
        // Live equity 6000: resting 1.0 @ 50000 at 10x locks 5000 frozen, leaving 1000 available.
        const liveBase: Partial<OrderIntent["displayed"]> = {
            previousQuantity: new Decimal("1"),
            previousPrice: new Decimal("50000"),
            leverage: new Decimal(10),
            availableMargin: new Decimal(1000),
        };

        // Funded increase: 1.0 -> 1.1 @ 50000 => delta 500 <= 1000
        const fundedInc = enlargingModify({ ...liveBase, modifyQuantity: new Decimal("1.1") });
        fundedInc.payload.qty = "1.1";
        expect(orderGate.verify(fundedInc).approved).toBe(true);

        // Exact boundary: 1.0 -> 1.2 @ 50000 => delta 1000 <= 1000
        const exactInc = enlargingModify({ ...liveBase, modifyQuantity: new Decimal("1.2") });
        exactInc.payload.qty = "1.2";
        expect(orderGate.verify(exactInc).approved).toBe(true);

        // Over-margin increase: 1.0 -> 1.3 @ 50000 => delta 1500 > 1000
        const overInc = enlargingModify({ ...liveBase, modifyQuantity: new Decimal("1.3") });
        overInc.payload.qty = "1.3";
        const overVerdict = orderGate.verify(overInc);
        expect(overVerdict.approved).toBe(false);
        expect(overVerdict.refusal).toMatchObject({
            field: "availableMargin",
            messageKey: "orderGate.insufficientMargin",
            values: { limit: "1000", actual: "1500" },
        });

        // Price-only tweak up: 1.0 @ 50000 -> 1.0 @ 50100 => delta 10 <= 1000
        const priceUp = enlargingModify({
            ...liveBase,
            modifyQuantity: new Decimal("1"),
            entryPrice: new Decimal(50100),
        });
        priceUp.payload.price = "50100";
        expect(orderGate.verify(priceUp).approved).toBe(true);

        // Price-only tweak down with availableMargin 0: delta -100 <= 0 => approved without availableMargin audit
        const priceDown = enlargingModify({
            ...liveBase,
            modifyQuantity: new Decimal("1"),
            entryPrice: new Decimal(49000),
            availableMargin: new Decimal(0),
        });
        priceDown.payload.price = "49000";
        const priceDownVerdict = orderGate.verify(priceDown);
        expect(priceDownVerdict.approved).toBe(true);
        expect(priceDownVerdict.checked).not.toContain("availableMargin");
        expect(priceDownVerdict.checked).not.toContain("availableMarginUnmeasured");

        // Reducing modify 1.0 -> 0.5 @ 50000 with availableMargin 0 => delta -2500 <= 0 => approved without availableMargin audit
        const reduce = enlargingModify({
            ...liveBase,
            modifyQuantity: new Decimal("0.5"),
            availableMargin: new Decimal(0),
        });
        reduce.payload.qty = "0.5";
        const reduceVerdict = orderGate.verify(reduce);
        expect(reduceVerdict.approved).toBe(true);
        expect(reduceVerdict.checked).not.toContain("availableMargin");
        expect(reduceVerdict.checked).not.toContain("availableMarginUnmeasured");

        // BUG-0568 price-inflated shrink: 1.0 @ 50000 -> 0.9 @ 500000 => delta 40000 > 1000 => refused
        const pumpedShrink = enlargingModify({
            ...liveBase,
            modifyQuantity: new Decimal("0.9"),
            entryPrice: new Decimal(500000),
        });
        pumpedShrink.payload.qty = "0.9";
        pumpedShrink.payload.price = "500000";
        const pumpedVerdict = orderGate.verify(pumpedShrink);
        expect(pumpedVerdict.approved).toBe(false);
        expect(pumpedVerdict.refusal).toMatchObject({
            field: "availableMargin",
            messageKey: "orderGate.insufficientMargin",
            values: { limit: "1000", actual: "40000" },
        });

        // Paper mode (frozen: "0") does NOT credit previousPrice; compares full newRequired
        const paperOk = enlargingModify({
            ...liveBase,
            paperMode: true,
            availableMargin: new Decimal(6000),
            modifyQuantity: new Decimal("1.1"),
        });
        paperOk.payload.qty = "1.1";
        expect(orderGate.verify(paperOk).approved).toBe(true);

        const paperOver = enlargingModify({
            ...liveBase,
            paperMode: true,
            availableMargin: new Decimal(6000),
            modifyQuantity: new Decimal("1.3"),
        });
        paperOver.payload.qty = "1.3";
        const paperVerdict = orderGate.verify(paperOver);
        expect(paperVerdict.approved).toBe(false);
        expect(paperVerdict.refusal).toMatchObject({
            field: "availableMargin",
            messageKey: "orderGate.insufficientMargin",
            values: { limit: "6000", actual: "6500" },
        });
    });

    it("names a rejected API key when a modify enlarges the order, not when it shrinks it (BUG-1020)", () => {
        registerApiKeyRejected(() => true);
        try {
            expect(orderGate.verify(enlargingModify()).refusal?.messageKey).toBe("orderGate.apiKeyRejected");
            const smaller = enlargingModify({
                previousQuantity: new Decimal("1"),
                previousPrice: new Decimal("50000"),
                modifyQuantity: new Decimal("0.5"),
            });
            smaller.payload.qty = "0.5";
            expect(orderGate.verify(smaller).approved).toBe(true);
        } finally {
            registerApiKeyRejected(null);
        }
    });

    it("enforces balanceBasis on manual live exposure-increasing modifies while exempting reduces, paper, and bot", () => {
        registerBalanceBasis(() => null);

        // Manual live increase with unconfirmed balanceBasis -> refused
        const unconfirmed = orderGate.verify(enlargingModify());
        expect(unconfirmed.approved).toBe(false);
        expect(unconfirmed.refusal).toMatchObject({
            field: "accountSize",
            reason: "stale",
            messageKey: "orderGate.liveBalanceUnconfirmed",
        });
        expect(unconfirmed.checked).toContain("balanceBasis");

        // Live reduce (delta <= 0) is NOT blocked by unconfirmed balanceBasis
        const liveReduce = enlargingModify({
            previousQuantity: new Decimal("1"),
            previousPrice: new Decimal("50000"),
            modifyQuantity: new Decimal("0.5"),
        });
        liveReduce.payload.qty = "0.5";
        expect(orderGate.verify(liveReduce).approved).toBe(true);

        // Paper modify is NOT blocked by unconfirmed balanceBasis
        expect(
            orderGate.verify(enlargingModify({ paperMode: true, availableMargin: new Decimal(6000) }))
                .approved,
        ).toBe(true);

        // Live bot modify is refused earlier by provenance (botPaperOnly) before balanceBasis runs
        const liveBotModify = enlargingModify({ availableMargin: new Decimal(6000) });
        liveBotModify.origin = "bot";
        const liveBotVerdict = orderGate.verify(liveBotModify);
        expect(liveBotVerdict.approved).toBe(false);
        expect(liveBotVerdict.refusal?.messageKey).toBe("orderGate.botPaperOnly");
        expect(liveBotVerdict.checked).not.toContain("balanceBasis");

        // Paper bot modify is NOT blocked by unconfirmed balanceBasis
        const paperBotModify = enlargingModify({ paperMode: true, availableMargin: new Decimal(6000) });
        paperBotModify.origin = "bot";
        const paperBotVerdict = orderGate.verify(paperBotModify);
        expect(paperBotVerdict.approved).toBe(true);
        expect(paperBotVerdict.checked).not.toContain("balanceBasis");

        // Confirmed balanceBasis smaller than displayed.accountSize MUST refuse (BUG-0947 / RMS percentage cap parity)
        registerBalanceBasis(() => new Decimal(150));
        const overAccountSize = orderGate.verify(
            enlargingModify({ accountSize: new Decimal(1000), availableMargin: new Decimal(6000) }),
        );
        expect(overAccountSize.approved).toBe(false);
        expect(overAccountSize.checked).toContain("balanceBasis");
        expect(overAccountSize.refusal).toMatchObject({
            field: "accountSize",
            reason: "riskLimit",
            messageKey: "orderGate.accountSizeAboveBalance",
            values: { limit: "150", actual: "1000" },
        });

        // Confirmed balanceBasis >= displayed.accountSize passes
        const withinAccountSize = orderGate.verify(
            enlargingModify({ accountSize: new Decimal(150), availableMargin: new Decimal(6000) }),
        );
        expect(withinAccountSize.approved).toBe(true);
        expect(withinAccountSize.checked).toContain("balanceBasis");
    });

    it("exempts reduceOnly modifies from margin ceiling and balanceBasis", () => {
        registerBalanceBasis(() => null);
        const reduceOnlyIntent = enlargingModify({
            reduceOnly: true,
            availableMargin: new Decimal(0),
        });
        const verdict = orderGate.verify(reduceOnlyIntent);
        expect(verdict.approved).toBe(true);
        expect(verdict.checked).not.toContain("availableMargin");
        expect(verdict.checked).not.toContain("availableMarginUnmeasured");
        expect(verdict.checked).not.toContain("balanceBasis");
    });

    it("fails closed on unmeasurable price or NaN/Infinity qty/price when availableMargin is present", () => {
        // Missing price + finite availableMargin -> refused with missing("price")
        const missingPrice = enlargingModify({ entryPrice: undefined });
        delete missingPrice.payload.price;
        const missingVerdict = orderGate.verify(missingPrice);
        expect(missingVerdict.approved).toBe(false);
        expect(missingVerdict.checked).not.toContain("availableMargin");
        expect(missingVerdict.checked).toContain("price");
        expect(missingVerdict.refusal).toMatchObject({
            field: "price",
            reason: "missing",
            messageKey: "orderGate.missing",
        });

        // Zero price + finite availableMargin -> refused
        const zeroPrice = enlargingModify({ entryPrice: new Decimal(0) });
        zeroPrice.payload.price = "0";
        const zeroPriceVerdict = orderGate.verify(zeroPrice);
        expect(zeroPriceVerdict.checked).not.toContain("availableMargin");
        expect(zeroPriceVerdict.checked).toContain("price");
        expect(zeroPriceVerdict.refusal).toMatchObject({
            field: "price",
            reason: "missing",
            messageKey: "orderGate.missing",
        });

        // Non-finite price + finite availableMargin -> refused
        for (const badPrice of ["NaN", "Infinity"]) {
            const intent = enlargingModify({ entryPrice: undefined });
            intent.payload.price = badPrice;
            const badPriceVerdict = orderGate.verify(intent);
            expect(badPriceVerdict.checked).not.toContain("availableMargin");
            expect(badPriceVerdict.checked).toContain("price");
            expect(badPriceVerdict.refusal).toMatchObject({
                field: "price",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }

        // Missing/zero price with absent availableMargin -> records availableMarginUnmeasured skip
        const unmeasuredMissingPrice = enlargingModify({
            entryPrice: undefined,
            availableMargin: undefined,
        });
        delete unmeasuredMissingPrice.payload.price;
        const skipVerdict = orderGate.verify(unmeasuredMissingPrice);
        expect(skipVerdict.approved).toBe(true);
        expect(skipVerdict.checked).toContain("availableMarginUnmeasured");

        // NaN/Infinity modifyQuantity without payload.qty + finite availableMargin -> refused (never NaN-bypass)
        for (const badQty of [new Decimal(NaN), new Decimal(Infinity)]) {
            const intent = enlargingModify({ modifyQuantity: badQty });
            delete intent.payload.qty;
            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.checked).not.toContain("availableMargin");
            expect(verdict.checked).toContain("qty");
            expect(verdict.refusal).toMatchObject({
                field: "qty",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }

        // Present non-finite payload.qty with finite displayed.modifyQuantity -> refused by checkModifyQuantities (never skipped)
        for (const badPayloadQty of [new Decimal(NaN), new Decimal(Infinity), "NaN"]) {
            const intent = enlargingModify({ modifyQuantity: new Decimal(1) });
            intent.payload.qty = badPayloadQty;
            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.refusal).toMatchObject({
                field: "qty",
                reason: "mismatch",
            });
        }

        // Present-invalid payload.qty with displayed.modifyQuantity: undefined AND availableMargin: undefined -> refused
        for (const badPayloadQty of ["bogus", new Decimal(NaN)]) {
            const intent = enlargingModify({
                modifyQuantity: undefined,
                availableMargin: undefined,
            });
            intent.payload.qty = badPayloadQty;
            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.refusal).toMatchObject({
                field: "qty.inputs",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }

        // Present non-finite Decimal payload.price with undefined entryPrice -> refused as missing("price")
        for (const badPayloadPrice of [new Decimal(NaN), new Decimal(Infinity)]) {
            const intent = enlargingModify({ entryPrice: undefined });
            intent.payload.price = badPayloadPrice;
            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.checked).not.toContain("availableMargin");
            expect(verdict.checked).toContain("price");
            expect(verdict.refusal).toMatchObject({
                field: "price",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }

        // Discriminating present-invalid payload.price with finite displayed.entryPrice -> refused, never falls back to entryPrice
        for (const badPayloadPrice of ["NaN", new Decimal(NaN), "", null]) {
            const intent = enlargingModify({
                entryPrice: new Decimal(50000),
                availableMargin: new Decimal(6000),
            });
            intent.payload.orderType = "MARKET";
            intent.payload.price = badPayloadPrice;
            const verdict = orderGate.verify(intent);
            expect(verdict.approved).toBe(false);
            expect(verdict.checked).not.toContain("availableMargin");
            expect(verdict.checked).toContain("price");
            expect(verdict.refusal).toMatchObject({
                field: "price",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }

        // Non-finite previousQuantity / previousPrice never trigger old-margin credit or required <= 0 early-approval
        for (const badBaseline of [new Decimal(NaN), new Decimal(Infinity)]) {
            const badPrevQty = orderGate.verify(
                enlargingModify({ previousQuantity: badBaseline, previousPrice: new Decimal(50000) }),
            );
            expect(badPrevQty.approved).toBe(false);
            expect(badPrevQty.refusal).toMatchObject({
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "1000", actual: "5000" },
            });

            const badPrevPrice = orderGate.verify(
                enlargingModify({ previousQuantity: new Decimal(1), previousPrice: badBaseline }),
            );
            expect(badPrevPrice.approved).toBe(false);
            expect(badPrevPrice.refusal).toMatchObject({
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "1000", actual: "5000" },
            });
        }
    });

    it("approves a funded quantity-increasing modify and exact-boundary margin", () => {
        const funded = orderGate.verify(enlargingModify({ availableMargin: new Decimal(6000) }));
        expect(funded.approved).toBe(true);
        expect(funded.checked).toContain("availableMargin");

        const exact = orderGate.verify(enlargingModify({ availableMargin: new Decimal(5000) }));
        expect(exact.approved).toBe(true);
        expect(exact.checked).toContain("availableMargin");
    });

    it("records availableMarginUnmeasured when balance is absent or non-finite on a measured modify", () => {
        const absent = orderGate.verify(enlargingModify({ availableMargin: undefined }));
        expect(absent.approved).toBe(true);
        expect(absent.checked).not.toContain("availableMargin");
        expect(absent.checked).toContain("availableMarginUnmeasured");

        for (const nonFinite of [new Decimal(NaN), new Decimal(Infinity)]) {
            const verdict = orderGate.verify(enlargingModify({ availableMargin: nonFinite }));
            expect(verdict.approved).toBe(true);
            expect(verdict.checked).not.toContain("availableMargin");
            expect(verdict.checked).toContain("availableMarginUnmeasured");
        }
    });

    it("falls back to 1x notional when leverage is absent, non-positive, or non-finite", () => {
        // 1 × 50000 = 50000 > 10000
        for (const lev of [undefined, new Decimal(0), new Decimal(-5), new Decimal(NaN), new Decimal(Infinity)]) {
            const verdict = orderGate.verify(
                enlargingModify({ leverage: lev, availableMargin: new Decimal(10000) }),
            );
            expect(verdict.approved).toBe(false);
            expect(verdict.refusal?.messageKey).toBe("orderGate.insufficientMargin");
            expect(verdict.refusal?.values.actual).toBe("50000");
        }
    });

    it("approves a reducing modify at a sane funded price", () => {
        const intent = enlargingModify({
            modifyQuantity: new Decimal("0.1"),
            previousQuantity: new Decimal("0.2"),
            availableMargin: new Decimal(1000),
        });
        intent.payload.qty = "0.1";
        // 0.1 × 50000 / 10 = 500 <= 1000
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(true);
        expect(verdict.checked).toContain("availableMargin");
    });

    it("refuses a reducing modify whose inflated price exceeds availableMargin (BUG-0568 parity)", () => {
        const intent = enlargingModify({
            entryPrice: new Decimal(500000),
            modifyQuantity: new Decimal("0.9"),
            previousQuantity: new Decimal(1),
            availableMargin: new Decimal(10000),
        });
        intent.payload.qty = "0.9";
        intent.payload.price = "500000";
        // 0.9 × 500000 / 10 = 45000 > 10000
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.messageKey).toBe("orderGate.insufficientMargin");
        expect(verdict.refusal?.values).toMatchObject({ limit: "10000", actual: "45000" });
    });

    it("refuses an equal-quantity modify with inflated price, including Bitget shape without payload.qty", () => {
        const intent = enlargingModify({
            provider: "bitget",
            entryPrice: new Decimal(500000),
            modifyQuantity: new Decimal("0.9"),
            previousQuantity: new Decimal("0.9"),
            availableMargin: new Decimal(10000),
        });
        delete intent.payload.qty;
        intent.payload.price = "500000";
        // 0.9 × 500000 / 10 = 45000 > 10000
        const verdict = orderGate.verify(intent);
        expect(verdict.approved).toBe(false);
        expect(verdict.refusal?.messageKey).toBe("orderGate.insufficientMargin");
    });

    it("keeps quantity-less price-only modifies exempt without touching availableMargin checks", () => {
        const intent: OrderIntent = {
            kind: "modify",
            endpoint: "/api/orders",
            payload: {
                type: "modify-order",
                orderId: "o-9",
                symbol: "BTCUSDT",
                price: "500000",
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                orderId: "o-9",
                entryPrice: new Decimal(500000),
                availableMargin: new Decimal(1),
            },
        };
        const withTinyBalance = orderGate.verify(intent);
        expect(withTinyBalance.approved).toBe(true);
        expect(withTinyBalance.checked).not.toContain("availableMargin");
        expect(withTinyBalance.checked).not.toContain("availableMarginUnmeasured");

        delete intent.displayed.availableMargin;
        const withoutBalance = orderGate.verify(intent);
        expect(withoutBalance.approved).toBe(true);
        expect(withoutBalance.checked).not.toContain("availableMargin");
        expect(withoutBalance.checked).not.toContain("availableMarginUnmeasured");
    });

    it("keeps TP/SL modifies exempt without touching availableMargin checks", () => {
        const intent: OrderIntent = {
            kind: "modify",
            endpoint: "/api/tpsl",
            payload: {
                exchange: "bitunix",
                action: "place",
                symbol: "BTCUSDT",
                params: {
                    symbol: "BTCUSDT",
                    positionId: "pos-1",
                    slPrice: "49500",
                    slQty: "0.3",
                    slStopType: "MARK_PRICE",
                    slOrderType: "MARKET",
                },
            },
            displayed: {
                ...ACCOUNT,
                symbol: "BTCUSDT",
                positionId: "pos-1",
                positionSide: "LONG",
                entryPrice: new Decimal(50000),
                positionAmount: new Decimal("0.5"),
                stopLossPrice: new Decimal(49500),
                stopLossQty: new Decimal("0.3"),
                availableMargin: new Decimal(1),
            },
            priceFields: { takeProfit: "params.tpPrice", stopLoss: "params.slPrice" },
            qtyFields: {
                takeProfit: "params.tpQty",
                takeProfitOrderType: "params.tpOrderType",
                stopLoss: "params.slQty",
                stopLossOrderType: "params.slOrderType",
            },
        };
        const withTinyBalance = orderGate.verify(intent);
        expect(withTinyBalance.approved).toBe(true);
        expect(withTinyBalance.checked).not.toContain("availableMargin");
        expect(withTinyBalance.checked).not.toContain("availableMarginUnmeasured");

        delete intent.displayed.availableMargin;
        const withoutBalance = orderGate.verify(intent);
        expect(withoutBalance.approved).toBe(true);
        expect(withoutBalance.checked).not.toContain("availableMargin");
        expect(withoutBalance.checked).not.toContain("availableMarginUnmeasured");

        // /api/tpsl carrying payload.qty + modifyQuantity + unconfirmed balanceBasis stays exempt
        registerBalanceBasis(() => null);
        const tpslWithQty: OrderIntent = {
            ...intent,
            payload: { ...intent.payload, qty: "1" },
            displayed: {
                ...intent.displayed,
                modifyQuantity: new Decimal(1),
                availableMargin: new Decimal(1),
            },
        };
        const tpslQtyVerdict = orderGate.verify(tpslWithQty);
        expect(tpslQtyVerdict.approved).toBe(true);
        expect(tpslQtyVerdict.checked).not.toContain("availableMargin");
        expect(tpslQtyVerdict.checked).not.toContain("availableMarginUnmeasured");
        expect(tpslQtyVerdict.checked).not.toContain("balanceBasis");
    });

    it("refuses over-margin modify before transport runs", async () => {
        const transport = vi.fn();
        await expect(orderGate.submit(enlargingModify(), transport)).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
            },
        });
        expect(transport).not.toHaveBeenCalled();
    });
});

describe("orderGate — BUG-1001 Bitunix close by position mode", () => {
    beforeEach(() => {
        actualMode = "ONE_WAY";
    });

    function oneWayCloseIntent(): OrderIntent {
        const intent = reduceIntent();
        intent.payload.side = "SELL";
        intent.payload.reduceOnly = true;
        intent.payload.positionMode = "ONE_WAY";
        return intent;
    }

    it("approves a live one-way close that sells reduce-only against the displayed long", () => {
        const verdict = orderGate.verify(oneWayCloseIntent());

        expect(verdict.refusal).toBeNull();
        expect(verdict.approved).toBe(true);
    });

    it("refuses a live one-way close on the position's own side, which buys onto it", () => {
        // The live 2026-12-18 shape: BUY + tradeSide CLOSE on a one-way long.
        const intent = oneWayCloseIntent();
        intent.payload.side = "BUY";

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "side",
            reason: "mismatch",
            values: { expected: "SELL", actual: "BUY" },
        });
    });

    it("approves a live one-way close that buys reduce-only against the displayed short (BUG-1008)", () => {
        // The shape verified live on 2026-12-18: short SOL closed with BUY.
        const intent = oneWayCloseIntent();
        intent.displayed.side = "SELL";
        intent.payload.side = "BUY";

        const verdict = orderGate.verify(intent);

        expect(verdict.refusal).toBeNull();
        expect(verdict.approved).toBe(true);
    });

    it("refuses a live one-way close that sells onto the displayed short (BUG-1008)", () => {
        const intent = oneWayCloseIntent();
        intent.displayed.side = "SELL";
        intent.payload.side = "SELL";

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "side",
            reason: "mismatch",
            values: { expected: "BUY", actual: "SELL" },
        });
    });

    it("refuses a live one-way close without reduceOnly", () => {
        const intent = oneWayCloseIntent();
        intent.payload.reduceOnly = false;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "reduceOnly",
            reason: "mismatch",
            values: { expected: "true", actual: "false" },
        });
    });

    it("refuses a live Bitunix tradeSide=CLOSE that names no position mode", () => {
        const intent = reduceIntent();
        delete intent.payload.positionMode;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionMode",
            reason: "missing",
            messageKey: "orderGate.missing",
        });
    });
});

describe("orderGate — BUG-1005 claimed position mode vs actual", () => {
    function oneWayClaim(): OrderIntent {
        const intent = reduceIntent();
        intent.payload.side = "SELL";
        intent.payload.reduceOnly = true;
        intent.payload.positionMode = "ONE_WAY";
        return intent;
    }

    it("refuses a HEDGE claim with the same-side shape on a one-way account", () => {
        // The BUG-1001 adding shape, passed off as hedge.
        actualMode = "ONE_WAY";

        const verdict = orderGate.verify(reduceIntent());

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionMode",
            reason: "mismatch",
            values: { expected: "ONE_WAY", actual: "HEDGE" },
        });
    });

    it("refuses a ONE_WAY claim with the inverted shape on a hedge account", () => {
        actualMode = "HEDGE";

        const verdict = orderGate.verify(oneWayClaim());

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionMode",
            reason: "mismatch",
            values: { expected: "HEDGE", actual: "ONE_WAY" },
        });
    });

    it("approves matching ONE_WAY and HEDGE claims", () => {
        actualMode = "ONE_WAY";
        expect(orderGate.verify(oneWayClaim()).refusal).toBeNull();

        actualMode = "HEDGE";
        const hedge = orderGate.verify(reduceIntent());
        expect(hedge.refusal).toBeNull();
        expect(hedge.checked).toContain("actualPositionMode");
    });

    it("refuses when the actual mode is unknown instead of trusting the claim", () => {
        actualMode = undefined;

        const verdict = orderGate.verify(reduceIntent());

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionMode",
            reason: "missing",
            messageKey: "orderGate.missing",
        });
    });

    it("refuses when no actual-mode source is registered", () => {
        registerActualPositionMode(null);

        const verdict = orderGate.verify(reduceIntent());

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({ field: "positionMode", reason: "missing" });
    });

    it("asks the source about the position the close names", () => {
        const source = vi.fn(() => "HEDGE" as const);
        registerActualPositionMode(source);

        orderGate.verify(reduceIntent());

        expect(source).toHaveBeenCalledWith("pos-1");
    });

    it("leaves paper closes alone", () => {
        registerActualPositionMode(null);
        const intent = reduceIntent();
        intent.payload.reduceOnly = true;
        intent.displayed.paperMode = true;

        expect(orderGate.verify(intent).approved).toBe(true);
    });
});

describe("orderGate — BUG-0971 Bitunix close guards", () => {
    it("refuses live Bitunix hedge tradeSide=CLOSE with reduceOnly=true (BUG-0971 30019 guard)", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = true;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "reduceOnly",
            reason: "mismatch",
            values: { expected: "false", actual: "true" },
        });
    });

    it("refuses live Bitunix tradeSide=CLOSE when only payload.positionId is missing", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = false;
        delete intent.payload.positionId;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionId",
            reason: "missing",
            messageKey: "orderGate.missing",
        });
    });

    it("refuses live Bitunix tradeSide=CLOSE when displayed.positionId is missing", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = false;
        delete intent.displayed.positionId;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "positionId",
            reason: "missing",
            messageKey: "orderGate.missing",
        });
    });

    it("refuses live Bitunix tradeSide=CLOSE when displayed.positionAmount is missing, non-Decimal, zero, negative, or non-finite", () => {
        for (const badAmount of [
            undefined,
            null as unknown as Decimal,
            new Decimal(0),
            new Decimal(-1),
            new Decimal(Number.NaN),
            new Decimal(Number.POSITIVE_INFINITY),
        ]) {
            const intent = reduceIntent();
            intent.payload.reduceOnly = false;
            intent.displayed.positionAmount = badAmount;

            const verdict = orderGate.verify(intent);

            expect(verdict.approved).toBe(false);
            expect(verdict.refusal).toMatchObject({
                field: "positionAmount",
                reason: "missing",
                messageKey: "orderGate.missing",
            });
        }
    });

    it("refuses non-reduce place-order intent carrying tradeSide=CLOSE so open lanes cannot bypass reduce guards", () => {
        const intent = openIntent();
        intent.payload.tradeSide = "CLOSE";

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(false);
        expect(verdict.refusal).toMatchObject({
            field: "tradeSide",
            reason: "mismatch",
            values: { expected: "OPEN", actual: "CLOSE" },
        });
    });

    it("allows Bitget UTA one-way close with reduceOnly=true and no positionId", () => {
        const intent = reduceIntent();
        intent.displayed.provider = "bitget";
        intent.payload.side = "SELL";
        intent.payload.reduceOnly = true;
        delete intent.payload.tradeSide;
        delete intent.payload.positionId;
        delete intent.displayed.positionId;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });

    it("allows paper Bitunix tradeSide=CLOSE with reduceOnly=true", () => {
        const intent = reduceIntent();
        intent.payload.reduceOnly = true;
        intent.displayed.paperMode = true;

        const verdict = orderGate.verify(intent);

        expect(verdict.approved).toBe(true);
        expect(verdict.refusal).toBeNull();
    });
});

describe("BUG-1074 — figures in a refusal", () => {
    const echo = (_key: string, options?: { values?: Record<string, string> }) => JSON.stringify(options?.values ?? {});

    it("groups the amounts from 1,000 up", () => {
        const values = { field: "availableMargin", limit: "65000.5", actual: "<= 1500" };
        const text = translateRefusal({ messageKey: "orderGate.insufficientMargin", values }, echo);

        expect(text).toContain('"limit":"65,000.5"');
        expect(text).toContain('"actual":"<= 1,500"');
        // What the audit log keeps stays unformatted.
        expect(values.limit).toBe("65000.5");
    });

    it("leaves an id and a name as they are", () => {
        const id = translateRefusal(
            { messageKey: "orderGate.mismatch", values: { field: "positionId", expected: "12345678", actual: "87654321" } },
            echo,
        );
        const name = translateRefusal(
            { messageKey: "orderGate.mismatch", values: { field: "symbol", expected: "1000PEPEUSDT", actual: "BTCUSDT" } },
            echo,
        );

        expect(id).toContain('"expected":"12345678"');
        expect(name).toContain('"expected":"1000PEPEUSDT"');
    });
});
