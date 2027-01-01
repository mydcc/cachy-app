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
 * BUG-0494 — a bot's order carries its paper provenance.
 *
 * The bot's `paperEnabled()` pre-check and the transport's paper seam each
 * re-read mutable global state with an `await` and a module fetch between
 * them. A switch flipped in between used to send a never-clicked order to
 * the real venue. Stamped `bot`, the order is refused while paper trading is
 * off — at gate approval time and, as defence in depth, at the transport
 * seam — instead of falling through to the live branch.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({
    apiProvider: "bitunix",
    accounts: [
        {
            id: "bitunix",
            name: "Bitunix",
            exchange: "bitunix",
            keys: { key: "test-key-1234", secret: "test-secret" },
        },
    ],
    activeAccountId: "bitunix",
    journalPaperTrades: true,
}));
vi.mock("../stores/settings.svelte", () => ({ settingsState: settings }));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), add: vi.fn() },
}));

vi.mock("../lib/appAuth", () => ({
    appFetch: vi.fn(),
    appAuthHeaders: () => ({}),
}));

const exchangeSignedFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../utils/exchange/browserSigning", async (importOriginal) => {
    const original = await importOriginal<typeof import("../utils/exchange/browserSigning")>();
    return { ...original, exchangeSignedFetch: exchangeSignedFetchMock };
});

import { tradeService } from "./tradeService";
import { setPaperPriceFeed } from "./paperExchange";
import { appFetch } from "../lib/appAuth";
import { paperState } from "../stores/paperTrading.svelte";
import { marketState } from "../stores/market.svelte";
import { tradeState } from "../stores/trade.svelte";
import { accountState } from "../stores/account.svelte";
import {
    registerKillSwitch,
    registerLiveGridAdmission,
    registerRiskLimitCheck,
    BOT_PAPER_ONLY_MESSAGE_KEY,
} from "./orderGate";

/**
 * A well-formed manual-shaped entry: 1000 USDT account, 1 % risk, 500 stop
 * distance → 10 / 500 = 0.02 BTC, so the gate's re-derivation agrees.
 */
function entryParams(origin: "manual" | "bot") {
    return {
        symbol: "BTCUSDT",
        side: "BUY" as const,
        origin,
        orderType: "MARKET" as const,
        qty: new Decimal("0.02"),
        stopLoss: { price: new Decimal(49500) },
        displayed: {
            accountSize: new Decimal(1000),
            riskPercentage: new Decimal(1),
            entryPrice: new Decimal(50000),
            stopLossPrice: new Decimal(49500),
        },
    };
}

beforeEach(() => {
    localStorage.clear();
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    exchangeSignedFetchMock.mockReset();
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
    // The flipped state: the bot's pre-check saw paper on, the transport
    // reads it off.
    paperState.setEnabled(false);
    // A live open needs a known position mode (BUG-1041).
    accountState.setPositionMode("ONE_WAY");
});

afterEach(() => {
    registerKillSwitch(null);
    registerRiskLimitCheck(null);
    registerLiveGridAdmission(null);
});

describe("BUG-0494 — paper provenance", () => {
    it("refuses a bot-stamped order while paper is off and sends nothing live", async () => {
        const outcome = await tradeService.placeOrder(entryParams("bot")).then(
            (result) => ({ sent: true as const, result }),
            (error: unknown) => ({ sent: false as const, error }),
        );

        // Asserted first so a regression names the live request, not just a
        // missing refusal: on the pre-fix code this fails with one call.
        expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
        expect(outcome.sent).toBe(false);
        if (!outcome.sent) {
            expect(outcome.error).toMatchObject({
                refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
            });
        }
    });

    it("names paper trading, not the position mode, when both are missing (BUG-1041)", async () => {
        // Switching paper off also clears the account's position mode.
        accountState.reset();

        await expect(tradeService.placeOrder(entryParams("bot"))).rejects.toMatchObject({
            refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
        });
        expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
    });

    it("still sends a manual order while paper is off", async () => {
        exchangeSignedFetchMock.mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({ code: "0", data: {} }),
        });

        await tradeService.placeOrder(entryParams("manual"));

        expect(exchangeSignedFetchMock).toHaveBeenCalledTimes(1);
    });

    it("refuses at the transport seam even with a gate pass in hand", async () => {
        // Defence in depth, independent of the gate: provenance outranks the
        // pass, so no pass minting is needed to prove it.
        await expect(
            tradeService.signedRequest(
                "/api/orders",
                { type: "place-order", symbol: "BTCUSDT" },
                undefined,
                undefined,
                "bot",
            ),
        ).rejects.toMatchObject({
            refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
        });
        expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
    });

    it.each(["place", "place-position"])(
        "refuses a direct signed TP/SL %s request before transport",
        async (action) => {
            vi.mocked(appFetch).mockClear();

            await expect(
                tradeService.signedRequest("/api/tpsl", {
                    action,
                    symbol: "BTCUSDT",
                }),
            ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.bypassed" } });

            expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
            expect(appFetch).not.toHaveBeenCalled();
        },
    );

    it("leaves an unstamped transport call on its exact behaviour", async () => {
        // Absent means "not a bot order": without a pass this is still the
        // bypass refusal, not the provenance one.
        await expect(
            tradeService.signedRequest("/api/orders", { type: "place-order", symbol: "BTCUSDT" }),
        ).rejects.toMatchObject({ refusal: { messageKey: "orderGate.bypassed" } });
    });

    it("routes the bot's attribution through the seam into the simulated book (FEAT-0806)", async () => {
        paperState.setEnabled(true);
        paperState.resetBook();
        setPaperPriceFeed(() => new Decimal(50000));

        await tradeService.placeOrder({
            ...entryParams("bot"),
            attribution: { botId: "rule-1", ruleId: "rule-1", strategyHash: "ab".repeat(32) },
        });

        const position = paperState.positions[0];
        expect(position.origin).toBe("bot");
        expect(position.botId).toBe("rule-1");
        expect(position.ruleId).toBe("rule-1");
        expect(position.strategyHash).toBe("ab".repeat(32));
        // The paper branch is the only consumer: nothing reached a venue.
        expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
    });

    it("keeps the attribution off the live wire (FEAT-0806)", async () => {
        exchangeSignedFetchMock.mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({ code: "0", data: {} }),
        });

        // Manual origin with a stamped attribution is the paranoid case:
        // the boundary guard drops the identity in paper mode, and the live
        // wire never sees it either way.
        await tradeService.placeOrder({
            ...entryParams("manual"),
            attribution: { botId: "rule-1", ruleId: "rule-1", strategyHash: "ab".repeat(32) },
        });

        expect(exchangeSignedFetchMock).toHaveBeenCalledTimes(1);
        const wire = JSON.stringify(exchangeSignedFetchMock.mock.calls[0]);
        expect(wire).not.toContain("rule-1");
        expect(wire).not.toContain("ab".repeat(32));
        expect(wire).not.toContain('"origin"');
        expect(wire).not.toContain("strategyHash");
        expect(wire).not.toContain("botId");
    });
});

describe("FEAT-0879 — a live grid's order at the transport seam (ADR-0031 decision 4)", () => {
    const gridOpening = () =>
        tradeService.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "open",
            price: new Decimal(49000),
            qty: new Decimal("0.01"),
            clientId: "grid:grid-1:s0:open",
            attribution: { botId: "grid-1", ruleId: "grid-1", strategyHash: "ab".repeat(32) },
            leverage: new Decimal(5),
        });

    it("sends nothing while no live grid admission is registered", async () => {
        await expect(gridOpening()).rejects.toMatchObject({
            refusal: { messageKey: BOT_PAPER_ONLY_MESSAGE_KEY },
        });
        expect(exchangeSignedFetchMock).not.toHaveBeenCalled();
    });

    it("lets the order through once the gate admitted it as a live grid's", async () => {
        registerLiveGridAdmission((intent) => intent.attribution?.botId === "grid-1");
        // The gate dates the account state a live opening's leverage is read against.
        tradeState.remoteAccountStateAt = Date.now();
        accountState.reset();
        accountState.updateBalanceFromWs({ coin: "USDT", available: "5000", margin: "0", frozen: "0" });
        exchangeSignedFetchMock.mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({ code: "0", data: {} }),
        });

        await gridOpening();

        expect(exchangeSignedFetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("FEAT-0879 review 3 R7 — a live opening is dated by its own symbol's read", () => {
    it("goes out when the grid read its symbol just now, however old the symbol panel's read is", async () => {
        registerLiveGridAdmission((intent) => intent.attribution?.botId === "grid-1");
        tradeState.remoteAccountStateAt = Date.now() - 600_000;
        accountState.reset();
        accountState.updateBalanceFromWs({ coin: "USDT", available: "5000", margin: "0", frozen: "0" });
        exchangeSignedFetchMock.mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({ code: "0", data: {} }),
        });

        await tradeService.placeGridOrder({
            symbol: "BTCUSDT",
            gridSide: "long",
            leg: "open",
            price: new Decimal(49000),
            qty: new Decimal("0.01"),
            clientId: "grid:grid-1:s0:open",
            attribution: { botId: "grid-1", ruleId: "grid-1", strategyHash: "ab".repeat(32) },
            leverage: new Decimal(5),
            accountStateAt: Date.now(),
        });

        expect(exchangeSignedFetchMock).toHaveBeenCalledTimes(1);
    });
});
