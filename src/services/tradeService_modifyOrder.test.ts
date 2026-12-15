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

/*
 * BUG-0548 review follow-up — the `modifyOrder` constructor does real
 * mapping work (live-order fallbacks, the `previousQuantity` the gate
 * compares against, the guarded `accountSize`), but every modify test
 * hand-builds its intent and bypasses the constructor. A regression in
 * the mapping would stay green and reopen the hole silently. These cases
 * go through `modifyOrder` with a mocked live read and assert what
 * reaches the gate and the wire.
 */

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import { tradeService } from "./tradeService";
import { rmsService } from "./rmsService";
import { orderGate, registerBalanceBasis, type OrderIntent } from "./orderGate";
import { paperExchange, setPaperLeverageFeed, setPaperPriceFeed } from "./paperExchange";
import { tradeState } from "../stores/trade.svelte";
import { settingsState } from "../stores/settings.svelte";
import { riskState } from "../stores/riskLimits.svelte";
import { accountState } from "../stores/account.svelte";
import { paperState } from "../stores/paperTrading.svelte";
import type { NormalizedOrder } from "../types/exchange";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("./omsService", () => ({
    omsService: {
        getPositions: vi.fn(() => []),
        updatePosition: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        getOrder: vi.fn(),
        updateOrder: vi.fn(),
    },
}));

vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitunix",
        ...migrateAccounts({ apiKeys: { bitunix: { key: "test-key", secret: "test-secret" } } }),
        appAccessToken: "test-token",
        secretsReady: Promise.resolve(),
        feeRates: { bitunix: { maker: "0.02", taker: "0.05" } },
    },
}));

vi.mock("../stores/market.svelte", async () => {
    const { Decimal } = await import("decimal.js");
    return {
        marketState: {
            data: { BTCUSDT: { lastPrice: new Decimal(60000) } },
            symbolMeta: {},
        },
    };
});

vi.mock("./logger", () => ({
    logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

function liveOrder(overrides: Partial<NormalizedOrder> = {}): NormalizedOrder {
    return {
        id: "1",
        orderId: "o-9",
        clientId: "c-9",
        symbol: "BTCUSDT",
        type: "order",
        side: "BUY",
        price: "50000",
        amount: "0.2",
        filled: "0",
        status: "NEW",
        time: Date.now(),
        fee: "0",
        realizedPNL: "0",
        tpPrice: "51000",
        tpStopType: "MARK_PRICE",
        tpOrderType: "MARKET",
        slPrice: "49000",
        slStopType: "MARK_PRICE",
        slOrderType: "MARKET",
        ...overrides,
    };
}

// Every intent the constructor verifies, in order — the mapping under test
// is what the gate saw, not what the test hand-built.
const seen: OrderIntent[] = [];
const realVerify = orderGate.verify.bind(orderGate);
vi.spyOn(orderGate, "verify").mockImplementation((intent: OrderIntent) => {
    seen.push(intent);
    return realVerify(intent);
});

const originalAccountSize = tradeState.accountSize;
const originalLeverage = tradeState.leverage;

function lastIntent(): OrderIntent {
    expect(seen).toHaveLength(1);
    return seen[0];
}

function mockLive(amount: Partial<NormalizedOrder> = {}) {
    vi.spyOn(tradeService, "getOrderDetail").mockResolvedValue(liveOrder(amount));
    return vi.spyOn(tradeService, "signedRequest").mockResolvedValue({ orderId: "o-9" });
}

function wireParams(spy: ReturnType<typeof mockLive>): Record<string, unknown> {
    return spy.mock.calls[0][1] as Record<string, unknown>;
}

beforeEach(() => {
    vi.clearAllMocks();
    seen.length = 0;
    accountState.reset();
    riskState.resetLimits();
    tradeState.accountSize = "1000";
    settingsState.apiProvider = "bitunix";
    rmsService.installGateHooks();
});

afterEach(() => {
    registerBalanceBasis(null);
    setPaperPriceFeed(() => null);
    setPaperLeverageFeed(() => null);
    paperState.setEnabled(false);
    paperState.resetBook();
    tradeState.accountSize = originalAccountSize;
    tradeState.leverage = originalLeverage;
    accountState.reset();
    rmsService.uninstallGateHooks();
    riskState.resetLimits();
    vi.restoreAllMocks();
    // The module-level verify spy is re-armed after the restore so later
    // files sharing the module still record.
    vi.spyOn(orderGate, "verify").mockImplementation((intent: OrderIntent) => {
        seen.push(intent);
        return realVerify(intent);
    });
});

describe("modifyOrder — constructor mapping reaches the gate intact", () => {
    it("maps previousQuantity from the live amount and modifyQuantity from params", async () => {
        const wire = mockLive();

        await tradeService.modifyOrder({ orderId: "o-9", qty: "1" });

        const intent = lastIntent();
        expect(intent.displayed.previousQuantity?.toString()).toBe("0.2");
        expect(intent.displayed.modifyQuantity?.toString()).toBe("1");
        expect(wireParams(wire).qty).toBeDefined();
        expect(wire).toHaveBeenCalledTimes(1);
    });

    it("falls back qty, price and stops to the live order when params omit them", async () => {
        const wire = mockLive();

        await tradeService.modifyOrder({ orderId: "o-9" });

        const params = wireParams(wire);
        expect(params.qty).toBe("0.2");
        expect(params.price).toBe("50000");
        expect(params.slPrice).toBe("49000");
        expect(params.tpPrice).toBe("51000");
        // Same size as resting — an exempt price-only-shaped amendment.
        expect(lastIntent().displayed.modifyQuantity?.toString()).toBe("0.2");
    });

    it("keeps a price-only amendment approved and on the live size", async () => {
        const wire = mockLive();

        await tradeService.modifyOrder({ orderId: "o-9", price: "50100" });

        expect(wireParams(wire).qty).toBe("0.2");
        expect(wireParams(wire).price).not.toBe("50000");
        expect(wire).toHaveBeenCalledTimes(1);
    });

    /*
     * The venue split on the quantity a price-only amendment carries.
     *
     * Bitunix documents `qty` as required on modify_order ("exchange
     * requirement"), so the backfill above is what keeps a price-only amend
     * working there. Bitget UTA takes qty and/or price, so the field can be
     * left off entirely — and leaving it off is the only choice that is safe
     * while its replace-vs-delta semantics stay unverified (open question 6,
     * `docs/bitget-api/15_uta_writes.md`). Under delta semantics the backfill
     * would inflate the order on every price step.
     *
     * Both halves are pinned because either one alone would pass by accident:
     * a change that dropped the backfill everywhere would fail the Bitunix case
     * above, and one that kept it everywhere would fail the Bitget case below.
     */
    it("stops backfilling the quantity into a Bitget price-only amendment", async () => {
        settingsState.apiProvider = "bitget";
        const wire = mockLive();

        await tradeService.modifyOrder({ orderId: "o-9", price: "50100" });

        // Asserted as undefined rather than absent: this boundary is the raw
        // intent payload, and `completeIntent` passes it through untouched. The
        // key is dropped on the wire by `cleanPayload` inside the venue body
        // builder, which `bitgetUtaModify.test.ts` pins separately
        // ("modifies price only"). What matters here is that the *value* stops
        // being the resting size.
        const params = wireParams(wire);
        expect(params.qty).toBeUndefined();
        expect(params.price).toBe("50100");
    });

    it("sends the caller's quantity on Bitget when there is one", async () => {
        settingsState.apiProvider = "bitget";
        const wire = mockLive();

        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.5" });

        expect(wireParams(wire).qty).toBe("0.5");
    });

    it("still measures a Bitget price-only amendment against the size cap", async () => {
        // Guards a property, not the change: this case refuses with or without
        // the venue split in place, because the cap reads `params.qty` with its
        // own live fallback rather than the payload. That is exactly why it is
        // worth pinning — a later edit that made the cap read the payload would
        // quietly disable it on Bitget, and nothing else here would notice.
        settingsState.apiProvider = "bitget";
        mockLive();
        riskState.setLimit("maxPositionSizeUsdt", "1");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", price: "50100" }),
        ).rejects.toMatchObject({ refusal: { field: "maxPositionSize" } });
    });

    it.each(["0", "-5", "bogus"])(
        "maps an unusable tradeState accountSize (%s) to undefined, not zero",
        async (size) => {
            mockLive();
            tradeState.accountSize = size;

            await tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" });

            expect(lastIntent().displayed.accountSize).toBeUndefined();
        },
    );

    it("maps a funded accountSize through to the percent cap", async () => {
        mockLive();

        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" });

        expect(lastIntent().displayed.accountSize?.toString()).toBe("1000");
    });

    it("refuses an enlargement the percent cap cannot measure", async () => {
        mockLive();
        tradeState.accountSize = "0";
        riskState.setLimit("maxPositionSizePercent", "1");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "maxPositionSizePercent", reason: "missing" },
        });
    });

    it("refuses a corrupt live amount typed instead of throwing raw", async () => {
        const wire = mockLive({ amount: "bogus" });

        // Union behavior with the modify-quantity guard: the corrupt reading
        // refuses with a named field before the gate ever runs — still
        // fail-closed (no transport), but earlier and louder than the
        // increase-path measurement this case originally pinned.
        await expect(
            tradeService.modifyOrder({ orderId: "o-9" }),
        ).rejects.toMatchObject({ refusal: { field: "modifyQuantity" } });
        expect(wire).not.toHaveBeenCalled();
    });

    it("refuses an enlargement past the absolute cap end to end", async () => {
        mockLive();
        riskState.setLimit("maxPositionSizeUsdt", "10000");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            refusal: { field: "maxPositionSize", values: { actual: "50000" } },
        });
    });

    it("refuses a shrink whose notional the size cap rejects end to end", async () => {
        const wire = mockLive();
        // 0.1 × 50 000 = 5 000 notional against a 1 USDT cap. This asserted
        // the opposite until BUG-0568: the cap was quantity-shaped, so the
        // shrink's own notional was never measured — only its loss was, and
        // the loss ceiling clears this amendment easily.
        riskState.setLimit("maxPositionSizeUsdt", "1");
        riskState.setLimit("maxLossPerTradeUsdt", "10000");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "maxPositionSize", reason: "riskLimit" },
        });
        expect(wire).not.toHaveBeenCalled();
    });

    it("approves a shrink the size cap contains, end to end", async () => {
        const wire = mockLive();
        // The ordinary shrink, unchanged: 5 000 notional inside a 10 000 cap,
        // and the loss ceiling still measures it (BUG-0567).
        riskState.setLimit("maxPositionSizeUsdt", "10000");
        riskState.setLimit("maxLossPerTradeUsdt", "10000");

        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" });

        expect(wire).toHaveBeenCalledTimes(1);
    });

    it("measures a price-only amendment against the size cap", async () => {
        mockLive();
        // No quantity in the request: `modifyOrder` falls back to the resting
        // size, so this reaches the gate as an *equal-quantity* amendment —
        // which is why the gate's size exemption, keyed on a quantity that is
        // absent, does not cover the app's real price-change path (BUG-0568).
        riskState.setLimit("maxPositionSizeUsdt", "1");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", price: "50100" }),
        ).rejects.toMatchObject({ refusal: { field: "maxPositionSize" } });
    });

    it("refuses a shrink the percent cap cannot measure", async () => {
        const wire = mockLive();
        // A percentage cap needs the account equity, and a corrupt equity maps
        // to undefined (BUG-0508). The same refusal already stands for an
        // enlargement; a shrink inherits it, which is a risk-reducing amend
        // refused for an unmeasurable cap. Fail-closed and consistent, so it
        // stays — pinned here so it is chosen rather than inherited.
        tradeState.accountSize = "0";
        riskState.setLimit("maxPositionSizePercent", "1");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" }),
        ).rejects.toMatchObject({
            refusal: { field: "maxPositionSizePercent", reason: "missing" },
        });
        expect(wire).not.toHaveBeenCalled();
    });

    it("refuses a shrink that widens the stop past the loss ceiling end to end", async () => {
        const wire = mockLive();
        riskState.setLimit("maxLossPerTradeUsdt", "400");

        // 0.1 × 10 000 = 1000 plus fees: the constructor maps the widened
        // stop through and the gate refuses before any signed request.
        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "0.1", slPrice: "40000" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { field: "maxLossPerTrade", reason: "riskLimit" },
        });
        expect(wire).not.toHaveBeenCalled();
    });

    it("refuses an over-margin quantity increase end to end before transport (IDEA-0566)", async () => {
        const wire = mockLive({ leverage: "10" });
        // Resting 0.2 @ 50 000 / 10x = 1 000 frozen; 1.0 @ 50 000 / 10x = 5 000 -> delta 4 000 > 1 000 available
        accountState.hydrateBalance({ available: "1000", margin: "0", frozen: "1000" }, "live");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                reason: "riskLimit",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "1000", actual: "4000" },
            },
        });
        expect(wire).not.toHaveBeenCalled();
    });

    it("approves a funded quantity increase end to end (crediting resting frozen margin)", async () => {
        const wire = mockLive({ leverage: "10" });
        // Resting 0.2 @ 50 000 / 10x = 1 000 frozen; delta to 1.0 is 4 000 <= 4 000 available
        accountState.hydrateBalance({ available: "4000", margin: "0", frozen: "1000" }, "live");

        await tradeService.modifyOrder({ orderId: "o-9", qty: "1" });
        expect(wire).toHaveBeenCalledTimes(1);
    });

    it("refuses a partially filled modify against full amended notional (omits previousPrice)", async () => {
        const wire = mockLive({ leverage: "10", filled: "0.1" });
        // Partial fill omits previousPrice: full 5 000 > 4 500 refuses even though 4 000 delta would fit
        accountState.hydrateBalance({ available: "4500", margin: "0", frozen: "500" }, "live");

        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "4500", actual: "5000" },
            },
        });
        expect(wire).not.toHaveBeenCalled();
    });

    it("refuses a Bitget price-inflated equal-quantity amend past availableMargin", async () => {
        // Gate-shape coverage only: Bitget server-side executeOrder does not yet
        // implement `order-detail` (pre-existing gap in restSigningPlan.ts /
        // venues/bitget.ts), so this test mocks `getOrderDetail` to pin the
        // Bitget `payload.qty === undefined` path.
        settingsState.apiProvider = "bitget";
        const wire = mockLive({ leverage: "10", amount: "0.2", tpPrice: undefined });
        accountState.hydrateBalance({ available: "1000", margin: "0", frozen: "1000" }, "live");

        // 0.2 × 500 000 / 10 = 10 000 - 1 000 frozen = 9 000 delta > 1 000 available
        await expect(
            tradeService.modifyOrder({ orderId: "o-9", price: "500000" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "1000", actual: "9000" },
            },
        });
        const intent = lastIntent();
        expect(intent.payload.qty).toBeUndefined();
        expect(intent.displayed.modifyQuantity?.toString()).toBe("0.2");
        expect(wire).not.toHaveBeenCalled();
    });

    it("approves a funded reducing amend even at zero available and refuses a price-inflated reducing amend", async () => {
        const wire = mockLive({ leverage: "10", amount: "0.2", tpPrice: undefined });
        accountState.hydrateBalance({ available: "0", margin: "0", frozen: "1000" }, "live");

        // 0.1 × 50 000 / 10 = 500 - 1 000 frozen = -500 delta <= 0 => approved even with 0 available
        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" });
        expect(wire).toHaveBeenCalledTimes(1);

        // 0.1 × 500 000 / 10 = 5 000 - 1 000 frozen = 4 000 delta > 1 000 available => refused
        accountState.hydrateBalance({ available: "1000", margin: "0", frozen: "1000" }, "live");
        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "0.1", price: "500000" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "1000", actual: "4000" },
            },
        });
        expect(wire).toHaveBeenCalledTimes(1);
    });

    it("records availableMarginUnmeasured when balance is not loaded on a modify", async () => {
        const wire = mockLive({ leverage: "10" });

        await tradeService.modifyOrder({ orderId: "o-9", qty: "1" });
        expect(wire).toHaveBeenCalledTimes(1);
        const verdict = realVerify(lastIntent());
        expect(verdict.approved).toBe(true);
        expect(verdict.checked).toContain("availableMarginUnmeasured");
        expect(verdict.checked).not.toContain("availableMargin");
    });

    it("exempts reduceOnly modifies from margin ceiling and balanceBasis at service level", async () => {
        registerBalanceBasis(() => null);
        const wire = mockLive({
            reduceOnly: true,
            side: "SELL",
            price: "51000",
            amount: "0.5",
            leverage: "10",
            tpPrice: undefined,
            slPrice: undefined,
        });
        accountState.hydrateBalance({ available: "100", margin: "0", frozen: "0" }, "live");

        await tradeService.modifyOrder({ orderId: "o-9", price: "50500" });
        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.3" });
        expect(wire).toHaveBeenCalledTimes(2);
    });

    it("enforces confirmed balanceBasis and accountSize <= basis through tradeService.modifyOrder", async () => {
        const wire = mockLive({ leverage: "10", tpPrice: undefined });
        accountState.hydrateBalance({ available: "6000", margin: "0", frozen: "1000" }, "live");

        // Unconfirmed balanceBasis refuses enlarging modify, allows reducing modify
        registerBalanceBasis(() => null);
        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { messageKey: "orderGate.liveBalanceUnconfirmed" },
        });
        await tradeService.modifyOrder({ orderId: "o-9", qty: "0.1" });
        expect(wire).toHaveBeenCalledTimes(1);

        // Confirmed balanceBasis < tradeState.accountSize refuses enlarging modify
        tradeState.accountSize = "1000";
        registerBalanceBasis(() => new Decimal(500));
        await expect(
            tradeService.modifyOrder({ orderId: "o-9", qty: "1" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: { messageKey: "orderGate.accountSizeAboveBalance" },
        });

        // Confirmed balanceBasis >= tradeState.accountSize approves funded enlarging modify
        registerBalanceBasis(() => new Decimal(1000));
        await tradeService.modifyOrder({ orderId: "o-9", qty: "1" });
        expect(wire).toHaveBeenCalledTimes(2);
    });

    it("returns flat paper order-detail with placement-time leverage so real tradeService.modifyOrder enforces 10x margin", async () => {
        paperState.resetBook();
        paperState.setEnabled(true);
        tradeState.leverage = "10";
        setPaperPriceFeed((s) => (s === "BTCUSDT" ? new Decimal(50000) : null));
        setPaperLeverageFeed(() => {
            const raw = tradeState.leverage;
            return raw ? new Decimal(raw) : null;
        });

        // Production placeOrder payload carries no `leverage`; simulator captures it from the feed at placement.
        const placed = (await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.2",
            price: "50000",
        })) as { data: { orderId: string } };
        // Mutating tradeState.leverage afterwards must NOT change the resting order's 10x leverage.
        tradeState.leverage = "2";
        accountState.hydrateBalance({ available: "6000", margin: "0", frozen: "0" }, "paper");

        // 1 × 50 000 / 10 = 5 000 <= 6 000 => succeeds through real getOrderDetail + paperExchange
        await tradeService.modifyOrder({ orderId: placed.data.orderId, qty: "1" });
        expect(paperState.orders[0]?.qty).toBe("1");

        // 1.5 × 50 000 / 10 = 7 500 > 6 000 => refused at gate
        await expect(
            tradeService.modifyOrder({ orderId: placed.data.orderId, qty: "1.5" }),
        ).rejects.toMatchObject({
            name: "OrderRefusedError",
            refusal: {
                field: "availableMargin",
                messageKey: "orderGate.insufficientMargin",
                values: { limit: "6000", actual: "7500" },
            },
        });
        expect(paperState.orders[0]?.qty).toBe("1");
    });
});
