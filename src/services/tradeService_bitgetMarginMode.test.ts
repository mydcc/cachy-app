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

/**
 * BUG-1117 / BUG-1118 — live Bitget orders through the real signer.
 *
 * `tradeService_closeSingleBitget.test.ts` sets `remoteMarginMode` by hand and
 * mocks the signer, so it cannot see either defect: the margin mode nothing
 * writes on Bitget, and the cancel-all the flash close never sends. Here the
 * signer runs for real, `fetch` is stubbed, and `remoteMarginMode` stays
 * undefined — the state a Bitget session is actually in.
 */
import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { tradeService } from "./tradeService";
import { tradeState } from "../stores/trade.svelte";
import { omsService } from "./omsService";
import { toastService } from "./toastService.svelte";
import type { OMSPosition } from "./omsTypes";

vi.mock("./omsService", () => ({
    omsService: {
        getPositions: vi.fn(),
        updatePosition: vi.fn(),
        removePosition: vi.fn(),
        addOptimisticOrder: vi.fn(),
        removeOrder: vi.fn(),
        getOrder: vi.fn(),
        updateOrder: vi.fn(),
    },
}));

vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitget",
        ...migrateAccounts({
            apiKeys: {
                bitget: { key: "test-key", secret: "test-secret", passphrase: "test-pass" },
            },
        }),
        appAccessToken: "test-token",
        secretsReady: Promise.resolve(),
    },
}));

vi.mock("../stores/market.svelte", () => ({
    marketState: { symbolMeta: {}, data: {} },
}));

vi.mock("../stores/account.svelte", () => ({
    accountState: { hydratePositions: vi.fn() },
}));

vi.mock("./logger", () => ({
    logger: { warn: vi.fn(), error: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

vi.mock("./toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

interface SentRequest {
    url: string;
    type: string;
    venueBody: Record<string, unknown> | null;
}

const sent: SentRequest[] = [];
let failCancelAll = false;
let venueMarginMode: string | undefined = "cross";

const fetchStub = vi.fn(async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    const raw = String(init?.body ?? "");
    let type = "-";
    let venueBody: Record<string, unknown> | null = null;
    try {
        const parsed = JSON.parse(raw) as { type?: string; venueBody?: string };
        type = parsed.type ?? "-";
        venueBody = parsed.venueBody ? (JSON.parse(parsed.venueBody) as Record<string, unknown>) : null;
    } catch {
        // Reads without a JSON body record as "-".
    }
    sent.push({ url: url.replace(/^.*\/api/, "/api"), type, venueBody });

    if (url.includes("/api/positions")) {
        const body = {
            success: true,
            data: {
                positions: [
                    {
                        symbol: "BTCUSDT",
                        side: "long",
                        size: "0.5",
                        entryPrice: "50000",
                        markPrice: "51000",
                        leverage: "10",
                        ...(venueMarginMode === undefined ? {} : { marginMode: venueMarginMode }),
                    },
                ],
            },
        };
        return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    }
    if (type === "cancel-all" && failCancelAll) {
        return new Response(JSON.stringify({ success: false, error: "cancel refused" }), {
            status: 400,
            headers: { "content-type": "application/json" },
        });
    }
    const body = { success: true, code: "0", data: { orderId: "1" } };
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
});

function useLiveOmsStore() {
    let store: OMSPosition[] = [];
    vi.mocked(omsService.getPositions).mockImplementation(() => [...store]);
    vi.mocked(omsService.updatePosition).mockImplementation((p) => {
        const at = store.findIndex((e) => e.symbol === p.symbol && e.side === p.side);
        const entry = { ...p } as OMSPosition;
        if (at >= 0) store[at] = { ...store[at], ...entry };
        else store.push(entry);
    });
    vi.mocked(omsService.removePosition).mockImplementation((symbol, side) => {
        store = store.filter((e) => !(e.symbol === symbol && e.side === side));
    });
    vi.mocked(omsService.getOrder).mockImplementation(() => ({ id: "x" }) as never);
}

describe("BUG-1117/1118 — Bitget margin mode and cancel-all through the real signer", () => {
    beforeEach(() => {
        sent.length = 0;
        failCancelAll = false;
        venueMarginMode = "cross";
        vi.clearAllMocks();
        fetchStub.mockClear();
        vi.stubGlobal("fetch", fetchStub);
        useLiveOmsStore();
        // The state a Bitget session is in: nothing has ever written this.
        tradeState.remoteMarginMode = undefined;
    });

    it("closes a Bitget position with the margin mode the position carries", async () => {
        await tradeService.closePosition({
            symbol: "BTCUSDT",
            positionSide: "long",
            forceFullClose: true,
        });

        const orders = sent.filter((s) => s.url.startsWith("/api/orders"));
        expect(orders).toHaveLength(1);
        expect(orders[0].type).toBe("place-order");
        expect(orders[0].venueBody?.["marginMode"]).toBe("crossed");
        expect(orders[0].venueBody?.["symbol"]).toBe("BTCUSDT");
    });

    it("refuses the close when the venue omits the margin mode (BUG-1117 provenance)", async () => {
        venueMarginMode = undefined;

        await expect(
            tradeService.closePosition({
                symbol: "BTCUSDT",
                positionSide: "long",
                forceFullClose: true,
            }),
        ).rejects.toThrow("bitunixErrors.MARGIN_MODE_UNKNOWN");
        expect(sent.filter((s) => s.url.startsWith("/api/orders"))).toHaveLength(0);
    });

    it("flash-closes and then cancels the symbol's resting orders", async () => {
        const result = await tradeService.flashClosePosition("BTCUSDT", "long", Date.now());

        expect(result.success).toBe(true);
        const orders = sent.filter((s) => s.url.startsWith("/api/orders"));
        expect(orders.map((o) => o.type)).toEqual(["place-order", "cancel-all"]);
        expect(orders[0].venueBody?.["marginMode"]).toBe("crossed");
        expect(orders[1].venueBody).toEqual({ category: "USDT-FUTURES", symbol: "BTCUSDT" });
        expect(vi.mocked(toastService.error)).not.toHaveBeenCalled();
    });

    it("tells the trader when the post-close cancel fails", async () => {
        failCancelAll = true;

        const result = await tradeService.flashClosePosition("BTCUSDT", "long", Date.now());

        expect(result.success).toBe(true);
        const shown = vi
            .mocked(toastService.error)
            .mock.calls.map((c) => String(c[0]));
        expect(shown.some((m) => m.includes("resting orders for BTCUSDT"))).toBe(true);
    });
});
