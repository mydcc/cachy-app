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
 * FEAT-0069 — a complete Bitunix order.
 *
 * This is also the first path with an `open` intent, so it is where the
 * FEAT-0011 gate's size recomputation and FEAT-0013's risk limits stop being
 * theoretical.
 */

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitunix",
        ...migrateAccounts({ apiKeys: { bitunix: { key: "test-key-1234", secret: "s" } } }),
    },
}));
vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), add: vi.fn() },
}));

import { tradeService } from "./tradeService";
import { buildBitunixPlaceOrderBody } from "../utils/exchange/bitunixBodies";
import { accountState } from "../stores/account.svelte";
import { marketState } from "../stores/market.svelte";
import { paperState } from "../stores/paperTrading.svelte";
import { accountEpoch } from "./accountEpoch.svelte";
import {
    registerKillSwitch,
    registerRiskLimitCheck,
    registerAuditRecorder,
    OrderRefusedError,
    type OrderAttempt,
} from "./orderGate";

/** 1000 USDT account, 1 % risk, 500 stop distance → 10 / 500 = 0.02 BTC. */
function displayed() {
    return {
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        entryPrice: new Decimal(50000),
        stopLossPrice: new Decimal(49500),
        takeProfits: [new Decimal(51000)],
        leverage: new Decimal(10),
        marginMode: "ISOLATED",
        accountStateAt: Date.now(),
    };
}

function baseParams() {
    return {
        symbol: "BTCUSDT" as const,
        side: "BUY" as const,
        // BUG-0494 — these cases exercise manual flows.
        origin: "manual" as const,
        orderType: "LIMIT" as const,
        qty: new Decimal("0.02"),
        price: new Decimal(50000),
        takeProfit: { price: new Decimal(51000) },
        stopLoss: { price: new Decimal(49500) },
        displayed: displayed(),
    };
}

let sent: Array<Record<string, unknown>> = [];

beforeEach(() => {
    sent = [];
    accountState.setPositionMode("ONE_WAY");
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerAuditRecorder(null);
    marketState.setSymbolMeta("BTCUSDT", {
        symbol: "BTCUSDT",
        venue: "bitunix",
        basePrecision: 4,
        quotePrecision: 2,
        minTradeVolume: null,
        maxLimitOrderVolume: null,
        maxMarketOrderVolume: null,
        minLeverage: 1,
        maxLeverage: 125,
        defaultLeverage: 10,
        priceProtectScope: null,
        symbolStatus: "OPEN",
        isApiSupported: true,
    });
    vi.spyOn(tradeService, "signedRequest").mockImplementation(async (_e, payload) => {
        sent.push(payload);
        return { code: "0", data: { orderId: "o-1", clientId: payload.clientId } };
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerAuditRecorder(null);
});

describe("BUG-1041 — the account's position mode decides whether the open names its side", () => {
    // `sent` is the Cachy payload; the venue body is what Bitunix judges.
    const wire = () => buildBitunixPlaceOrderBody(sent[0] as never) as Record<string, unknown>;

    it("names it on a hedge account", async () => {
        accountState.setPositionMode("HEDGE");
        await tradeService.placeOrder(baseParams());
        expect(wire().tradeSide).toBe("OPEN");
    });

    it("does not on a one-way account", async () => {
        await tradeService.placeOrder(baseParams());
        expect(JSON.parse(JSON.stringify(wire()))).not.toHaveProperty("tradeSide");
    });

    it("reads an unknown mode with a deadline before it sends", async () => {
        accountState.reset();
        const read = vi
            .spyOn(tradeService, "fetchPositionMode")
            .mockImplementation(async () => accountState.setPositionMode("HEDGE"));
        await tradeService.placeOrder(baseParams());
        expect(read).toHaveBeenCalledTimes(1);
        expect(read.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
        expect(wire().tradeSide).toBe("OPEN");
    });

    it("reads the mode again after the API key was edited", async () => {
        // An edited key ends the session but keeps what is displayed.
        accountState.setPositionMode("ONE_WAY");
        accountEpoch.rotate("account-switch");
        expect(accountState.positionMode).toBe("ONE_WAY");
        const read = vi
            .spyOn(tradeService, "fetchPositionMode")
            .mockImplementation(async () => accountState.setPositionMode("HEDGE"));
        await tradeService.placeOrder(baseParams());
        expect(read).toHaveBeenCalledTimes(1);
        expect(wire().tradeSide).toBe("OPEN");
    });

    it("refuses when the mode stays unknown", async () => {
        accountState.reset();
        vi.spyOn(tradeService, "fetchPositionMode").mockResolvedValue(undefined);
        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { messageKey: "tradeErrors.positionModeUnknownOpen" },
        });
        expect(sent).toEqual([]);
    });

    it("refuses when the account is switched while the mode is read", async () => {
        accountState.reset();
        vi.spyOn(tradeService, "fetchPositionMode").mockImplementation(async () => {
            accountEpoch.rotate("account-switch");
            accountState.setPositionMode("HEDGE");
        });
        await expect(tradeService.placeOrder(baseParams())).rejects.toBeInstanceOf(
            OrderRefusedError,
        );
        expect(sent).toEqual([]);
    });

    it("does not ask for a mode on a paper order", async () => {
        accountState.reset();
        const read = vi.spyOn(tradeService, "fetchPositionMode").mockResolvedValue(undefined);
        paperState.setEnabled(true);
        try {
            await tradeService.placeOrder({
                ...baseParams(),
                displayed: { ...displayed(), paperMode: true },
            });
        } finally {
            paperState.setEnabled(false);
        }
        expect(read).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
        expect(sent[0].tradeSide).toBeUndefined();
    });
});

// AC: "An order placed with TP and SL set produces the position and its
// protective orders from a single place_order request."
describe("FEAT-0069 — TP and SL travel with the entry", () => {
    it("sends entry, take-profit and stop-loss in one request", async () => {
        await tradeService.placeOrder(baseParams());

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.02",
            price: "50000",
            tpPrice: "51000",
            slPrice: "49500",
        });
    });

    it("defaults the trigger and order types rather than leaving them unset", async () => {
        await tradeService.placeOrder(baseParams());
        expect(sent[0]).toMatchObject({
            tpStopType: "MARK_PRICE",
            tpOrderType: "MARKET",
            slStopType: "MARK_PRICE",
            slOrderType: "MARKET",
        });
    });

    it("carries a LIMIT plan's own order price", async () => {
        await tradeService.placeOrder({
            ...baseParams(),
            takeProfit: {
                price: new Decimal(51000),
                orderType: "LIMIT",
                orderPrice: new Decimal("51000.1"),
            },
        });
        expect(sent[0]).toMatchObject({
            tpOrderType: "LIMIT",
            tpOrderPrice: "51000.1",
        });
    });

    it("omits the take-profit fields when no target was asked for", async () => {
        const params = baseParams();
        delete (params as Partial<typeof params>).takeProfit;
        await tradeService.placeOrder({
            ...params,
            displayed: { ...displayed(), takeProfits: undefined },
        });

        expect(sent[0].tpPrice).toBeUndefined();
        expect(sent[0].slPrice).toBe("49500");
    });

    it("refuses an entry with no stop at all, because its size is unverifiable", async () => {
        const params = baseParams();
        delete (params as Partial<typeof params>).stopLoss;

        // Not an oversight: FEAT-0011 derives the expected size from the stop
        // distance, so an entry without a stop has no second derivation to
        // check the quantity against. In an app whose whole premise is sizing
        // from a stop, refusing is the right answer — but it does mean
        // `placeOrder` cannot place a stop-less order.
        await expect(
            tradeService.placeOrder({
                ...params,
                displayed: { ...displayed(), stopLossPrice: undefined as never },
            }),
        ).rejects.toBeInstanceOf(OrderRefusedError);
        expect(sent).toHaveLength(0);
    });
});

// AC: "Every submission carries a unique clientId; resubmitting the same
// attempt reuses it."
describe("FEAT-0069 — client order id", () => {
    it("generates one per submission", async () => {
        const { clientId } = await tradeService.placeOrder(baseParams());
        expect(clientId).toMatch(/^cachy-/);
        expect(sent[0].clientId).toBe(clientId);
    });

    it("gives two separate attempts different ids", async () => {
        const a = await tradeService.placeOrder(baseParams());
        const b = await tradeService.placeOrder(baseParams());
        // Two deliberate identical entries — scaling in — must not collide,
        // which is why the id is not derived from the order's content.
        expect(a.clientId).not.toBe(b.clientId);
    });

    it("reuses the id when a caller retries the same attempt", async () => {
        const first = await tradeService.placeOrder(baseParams());
        await tradeService.placeOrder({ ...baseParams(), clientId: first.clientId });

        // A retry after an ambiguous response is exactly when a fresh id
        // would double the order.
        expect(sent[1].clientId).toBe(first.clientId);
    });

    it("fits the exchange's 64-character limit", () => {
        for (let i = 0; i < 50; i++) {
            expect(tradeService.newClientOrderId().length).toBeLessThanOrEqual(64);
        }
    });

    it("does not repeat itself across many calls", () => {
        const ids = new Set(
            Array.from({ length: 500 }, () => tradeService.newClientOrderId()),
        );
        expect(ids.size).toBe(500);
    });

    it("reaches the audit trail, so an attempt is identifiable after a crash", async () => {
        const attempts: OrderAttempt[] = [];
        registerAuditRecorder((a) => attempts.push(a));

        const { clientId } = await tradeService.placeOrder(baseParams());

        expect(attempts).toHaveLength(1);
        expect(attempts[0].payload.clientId).toBe(clientId);
    });
});

// AC: "`effect` is selectable (GTC default, IOC, FOK, POST_ONLY) for limit
// orders and omitted for market orders."
describe("FEAT-0069 — time in force", () => {
    it("defaults a limit order to GTC", async () => {
        await tradeService.placeOrder(baseParams());
        expect(sent[0].effect).toBe("GTC");
    });

    it.each(["IOC", "FOK", "POST_ONLY"] as const)("sends %s when asked", async (effect) => {
        await tradeService.placeOrder({ ...baseParams(), effect });
        expect(sent[0].effect).toBe(effect);
    });

    it("omits it for a market order", async () => {
        await tradeService.placeOrder({
            ...baseParams(),
            orderType: "MARKET",
            price: undefined,
            effect: "IOC",
        });
        // Documented as meaningful only for LIMIT; sending it anyway would
        // put a value in the audit record that the exchange ignored.
        expect(sent[0].effect).toBeUndefined();
    });
});

// AC: "All prices/quantities pass through decimal.js formatting; no native
// float serialisation."
describe("FEAT-0069 — Decimal formatting", () => {
    it("never emits scientific notation for a low-priced asset", async () => {
        // 1000 USDT at 1 % risk over a 1e-8 stop distance is 1e9 units — the
        // gate recomputes it, so the test has to send the real number.
        await tradeService.placeOrder({
            ...baseParams(),
            qty: new Decimal("1e9"),
            price: new Decimal("1e-7"),
            takeProfit: { price: new Decimal("1.2e-7") },
            stopLoss: { price: new Decimal("0.9e-7") },
            displayed: {
                ...displayed(),
                entryPrice: new Decimal("1e-7"),
                stopLossPrice: new Decimal("0.9e-7"),
                takeProfits: [new Decimal("1.2e-7")],
                accountSize: new Decimal(1000),
                riskPercentage: new Decimal(1),
            },
        });

        // The exchange rejects "1e-7"; that is what formatApiNum exists for.
        for (const key of ["price", "tpPrice", "slPrice"]) {
            expect(String(sent[0][key])).not.toMatch(/e-/i);
        }
        expect(sent[0].price).toBe("0.0000001");
    });

    it("emits strings, never numbers", async () => {
        await tradeService.placeOrder(baseParams());
        for (const key of ["qty", "price", "tpPrice", "slPrice"]) {
            expect(typeof sent[0][key]).toBe("string");
        }
    });
});

// This is the first `open` intent in the codebase — the gate's strongest
// checks and every risk limit only ever applied to one, so until now they
// were reachable from tests alone.
describe("FEAT-0069 — the open path is gated", () => {
    it("is refused when the size disagrees with a fresh calculation", async () => {
        await expect(
            tradeService.placeOrder({ ...baseParams(), qty: new Decimal("0.2") }),
        ).rejects.toMatchObject({ refusal: { field: "qty" } });
        expect(sent).toHaveLength(0);
    });

    it("is refused when the kill switch is engaged", async () => {
        registerKillSwitch(() => true);
        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { field: "killSwitch" },
        });
        expect(sent).toHaveLength(0);
    });

    it("is refused by a risk limit", async () => {
        registerRiskLimitCheck(() => ({
            field: "maxPositionSize",
            reason: "riskLimit" as const,
            messageKey: "orderGate.riskLimit",
            values: { field: "maxPositionSize", limit: "1", actual: "1000" },
        }));
        await expect(tradeService.placeOrder(baseParams())).rejects.toBeInstanceOf(
            OrderRefusedError,
        );
        expect(sent).toHaveLength(0);
    });

    it("is refused when the displayed stop disagrees with the payload", async () => {
        await expect(
            tradeService.placeOrder({
                ...baseParams(),
                stopLoss: { price: new Decimal(49000) },
            }),
        ).rejects.toMatchObject({ refusal: { field: "stopLoss" } });
    });

    it("is refused when the account state is stale", async () => {
        await expect(
            tradeService.placeOrder({
                ...baseParams(),
                displayed: { ...displayed(), accountStateAt: undefined },
            }),
        ).rejects.toMatchObject({ refusal: { field: "accountState" } });
    });

    it("tolerates rounding down to the instrument's step size (BUG-0506)", async () => {
        // basePrecision 4 → step 0.0001. Rounding only ever shrinks, so one
        // step below passes and one step above refuses.
        await expect(
            tradeService.placeOrder({ ...baseParams(), qty: new Decimal("0.0199") }),
        ).resolves.toBeDefined();
        await expect(
            tradeService.placeOrder({ ...baseParams(), qty: new Decimal("0.0201") }),
        ).rejects.toMatchObject({ refusal: { field: "qty", reason: "sizeMismatch" } });
    });
});

describe("FEAT-0067 — trading pair metadata rounding and limits in placeOrder", () => {
    it("rounds quantity to basePrecision and price to quotePrecision", async () => {
        marketState.setSymbolMeta("BTCUSDT", {
            symbol: "BTCUSDT",
            venue: "bitunix",
            basePrecision: 2,
            quotePrecision: 1,
            minTradeVolume: null,
            maxLimitOrderVolume: null,
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 125,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "OPEN",
            isApiSupported: true,
        });

        await tradeService.placeOrder({
            ...baseParams(),
            qty: new Decimal("0.02"),
            price: new Decimal("50000.2"),
            takeProfit: { price: new Decimal("51000.3") },
            stopLoss: { price: new Decimal("49500.9") },
            displayed: {
                ...displayed(),
                entryPrice: new Decimal("50000.2"),
                stopLossPrice: new Decimal("49500.9"),
                takeProfits: [new Decimal("51000.3")],
                stepSize: new Decimal("0.01"),
            },
        });

        expect(sent).toHaveLength(1);
        expect(sent[0].qty).toBe("0.02");
        expect(sent[0].price).toBe("50000.2");
        expect(sent[0].tpPrice).toBe("51000.3");
        expect(sent[0].slPrice).toBe("49500.9");
    });

    it("refuses an order below minTradeVolume with a limit message", async () => {
        marketState.setSymbolMeta("BTCUSDT", {
            symbol: "BTCUSDT",
            venue: "bitunix",
            basePrecision: 4,
            quotePrecision: 2,
            minTradeVolume: "0.1",
            maxLimitOrderVolume: null,
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 125,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "OPEN",
            isApiSupported: true,
        });

        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { field: "minTradeVolume", values: { limit: "0.1", actual: "0.02" } },
        });
        expect(sent).toHaveLength(0);
    });

    it("refuses an order above maxLimitOrderVolume", async () => {
        marketState.setSymbolMeta("BTCUSDT", {
            symbol: "BTCUSDT",
            venue: "bitunix",
            basePrecision: 4,
            quotePrecision: 2,
            minTradeVolume: null,
            maxLimitOrderVolume: "0.01",
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 125,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "OPEN",
            isApiSupported: true,
        });

        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { field: "maxLimitOrderVolume", values: { limit: "0.01", actual: "0.02" } },
        });
        expect(sent).toHaveLength(0);
    });

    it("refuses an order when symbolStatus is not OPEN", async () => {
        marketState.setSymbolMeta("BTCUSDT", {
            symbol: "BTCUSDT",
            venue: "bitunix",
            basePrecision: 4,
            quotePrecision: 2,
            minTradeVolume: null,
            maxLimitOrderVolume: null,
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 125,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "CANCEL_ONLY",
            isApiSupported: true,
        });

        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { field: "symbolStatus", values: { status: "CANCEL_ONLY" } },
        });
        expect(sent).toHaveLength(0);
    });

    it("refuses an order when isApiSupported is false", async () => {
        marketState.setSymbolMeta("BTCUSDT", {
            symbol: "BTCUSDT",
            venue: "bitunix",
            basePrecision: 4,
            quotePrecision: 2,
            minTradeVolume: null,
            maxLimitOrderVolume: null,
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 125,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "OPEN",
            isApiSupported: false,
        });

        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            refusal: { field: "isApiSupported" },
        });
        expect(sent).toHaveLength(0);
    });
});

// BUG-0380 — a quantity that is not a whole multiple of the symbol's step is
// refused by the venue, after the user has already confirmed. It has to reach
// the exchange already aligned.
describe("BUG-0380 — qty is clamped to the symbol step before it travels", () => {
    it("rounds a between-steps quantity down to the nearest step", async () => {
        await tradeService.placeOrder({
            ...baseParams(),
            qty: new Decimal("0.0234"),
            displayed: { ...displayed(), stepSize: new Decimal("0.01") },
        });

        // 0.0234 is not a multiple of 0.01; floor(0.0234 / 0.01) = 2.
        expect(sent).toHaveLength(1);
        expect(sent[0].qty).toBe("0.02");
    });

    it("leaves an aligned quantity untouched", async () => {
        await tradeService.placeOrder({
            ...baseParams(),
            qty: new Decimal("0.02"),
            displayed: { ...displayed(), stepSize: new Decimal("0.01") },
        });
        expect(sent[0].qty).toBe("0.02");
    });

    it("derives the step from basePrecision when none is displayed", async () => {
        // basePrecision 4 → step 0.0001; 0.02005 is half a step out.
        await tradeService.placeOrder({ ...baseParams(), qty: new Decimal("0.02005") });
        expect(sent[0].qty).toBe("0.02");
    });
});

describe("BUG-0549 — an open the account cannot fund never reaches the wire", () => {
    beforeEach(() => {
        // reset(), not a bare asset clear: a direct assignment would leave
        // the provenance stamp behind for the next test to inherit (BUG-0565).
        accountState.reset();
        accountState.setPositionMode("ONE_WAY");
    });

    afterEach(() => {
        accountState.reset();
    });

    it("refuses locally and sends no signed request when the balance is short", async () => {
        // required margin = 0.02 BTC × 50000 / 10 = 100 USDT.
        accountState.hydrateBalance({ available: "50", margin: "0", frozen: "0" }, "live");

        await expect(tradeService.placeOrder(baseParams())).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "50", actual: "100" },
            },
        });
        expect(sent).toHaveLength(0);
    });

    it("places the same order once the balance covers the margin", async () => {
        accountState.hydrateBalance({ available: "200", margin: "0", frozen: "0" }, "live");
        await tradeService.placeOrder(baseParams());
        expect(sent).toHaveLength(1);
    });

    it("measures a paper open against the paper account's own balance", async () => {
        // Paper diverts inside signedRequest, i.e. after the gate — so the
        // refusal has to come from the same store the paper balance hydrates
        // (AC5), and nothing may have reached the transport by then.
        accountState.hydrateBalance({ available: "50", margin: "0", frozen: "0" }, "live");

        await expect(
            tradeService.placeOrder({
                ...baseParams(),
                displayed: { ...displayed(), paperMode: true },
            }),
        ).rejects.toMatchObject({
            refusal: { field: "availableMargin", messageKey: "orderGate.insufficientMargin" },
        });
        expect(sent).toHaveLength(0);
    });
});

describe("BUG-0953 — Bitunix precision-2 bracket market order wire payload", () => {
    it("forwards ADR-0035 precision-2 SOLUSDT bracket prices cleanly into the signed Bitunix body", async () => {
        marketState.setSymbolMeta("SOLUSDT", {
            symbol: "SOLUSDT",
            venue: "bitunix",
            basePrecision: 1,
            quotePrecision: 2,
            minTradeVolume: new Decimal("0.1"),
            maxLimitOrderVolume: null,
            maxMarketOrderVolume: null,
            minLeverage: 1,
            maxLeverage: 100,
            defaultLeverage: 10,
            priceProtectScope: null,
            symbolStatus: "OPEN",
            isApiSupported: true,
        });

        await tradeService.placeOrder({
            symbol: "SOLUSDT",
            side: "BUY",
            origin: "manual",
            orderType: "MARKET",
            qty: new Decimal("3.7"),
            takeProfit: { price: new Decimal("86.50") },
            stopLoss: { price: new Decimal("77.33") },
            displayed: {
                accountSize: new Decimal("1000"),
                riskPercentage: new Decimal("1"),
                entryPrice: new Decimal("80"),
                stopLossPrice: new Decimal("77.33"),
                takeProfits: [new Decimal("86.50")],
                leverage: new Decimal("10"),
                marginMode: "ISOLATED",
                accountStateAt: Date.now(),
            },
        });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
            type: "place-order",
            symbol: "SOLUSDT",
            side: "BUY",
            orderType: "MARKET",
            qty: "3.7",
            slPrice: "77.33",
            tpPrice: "86.5",
        });
        expect(sent[0].price).toBeUndefined();

        const wire = buildBitunixPlaceOrderBody(sent[0]);
        expect(wire).toMatchObject({
            symbol: "SOLUSDT",
            side: "BUY",
            orderType: "MARKET",
            reduceOnly: false,
            qty: "3.7",
            slPrice: "77.33",
            slStopType: "MARK_PRICE",
            slOrderType: "MARKET",
            tpPrice: "86.5",
            tpStopType: "MARK_PRICE",
            tpOrderType: "MARKET",
        });
        expect(wire.price).toBeUndefined();
    });
});
