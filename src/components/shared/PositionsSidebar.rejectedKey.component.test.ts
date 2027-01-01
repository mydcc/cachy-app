// @vitest-environment happy-dom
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
 * BUG-1020 — a key the venue stops accepting is named where the balance is,
 * and the figures it leaves behind are marked. Runs the real balance poll
 * against the real panel; only the venue's answers are made up.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { accountState } from "../../stores/account.svelte";
import { accountVerification } from "../../stores/accountVerification.svelte";
import { BALANCE_POLL_MS, liveBalanceSync } from "../../stores/liveBalanceSync.svelte";
import { uiState } from "../../stores/ui.svelte";
import { resetAccountFetchSingleflightForTest } from "../../services/accountFetchSingleflight";
import en from "../../locales/locales/en.json";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const KEY = "test-key-0123456789";
const ECHOED = "a1".repeat(32);
let venueText = "Token invalid";
vi.mock("../../stores/settings.svelte", () => ({
    settingsState: {
        apiProvider: "bitunix",
        activeAccountId: "acc-1",
        accounts: [
            {
                id: "acc-1",
                name: "Main account",
                exchange: "bitunix",
                keys: { key: "test-key-0123456789", secret: "test-secret-0123456789" },
            },
        ],
        hideUnfilledOrders: false,
        showStalePriceBadge: true,
        positionViewMode: "detailed",
    },
}));
vi.mock("../../stores/paperTrading.svelte", () => ({
    paperState: { enabled: false, fills: [], positions: [] },
}));
vi.mock("../../services/paperAccountFeed", () => ({ paperAccountFeed: () => null }));
vi.mock("../../stores/market.svelte", () => ({ marketState: { data: {} } }));
vi.mock("../../stores/trade.svelte", () => ({ tradeState: { accountSize: "", update: vi.fn() } }));
vi.mock("../../services/marketWatcher", () => ({
    marketWatcher: { register: vi.fn(), unregister: vi.fn() },
}));
vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: { isStale: () => false, ensureFresh: vi.fn(), invalidate: vi.fn() },
}));

const { venueCapabilities, resetVenueCapabilities } = await import("../../tests/helpers/venueCapabilities.svelte");
const cancelOrder = vi.fn();
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ capabilities: venueCapabilities, supports: {}, trading: { cancelOrder } }),
}));

vi.mock("../../lib/appAuth", () => ({ appFetch: vi.fn() }));
import { appFetch } from "../../lib/appAuth";
const appFetchMock = vi.mocked(appFetch);

async function stubComponent() {
    return { default: (await import("../../tests/helpers/EmptyStub.svelte")).default };
}
vi.mock("./ActiveAccountChip.svelte", stubComponent);
vi.mock("./PositionsList.svelte", async () => ({
    default: (await import("../../tests/helpers/PositionsListTrigger.svelte")).default,
}));
vi.mock("./OrderHistoryList.svelte", stubComponent);
vi.mock("./OpenOrdersList.svelte", async () => ({
    default: (await import("../../tests/helpers/OpenOrdersTrigger.svelte")).default,
}));
vi.mock("./TpSlList.svelte", stubComponent);

vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const lookup = (key: string) =>
        key.split(".").reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
    const translate = (key: string, options?: { values?: Record<string, string> }) =>
        Object.entries(options?.values ?? {}).reduce(
            (text, [name, value]) => text.split(`{${name}}`).join(value),
            lookup(key) ?? key,
        );
    return { _: readable(translate), locale: readable("en"), setLocale: vi.fn() };
});

import PositionsSidebar from "./PositionsSidebar.svelte";
import { webcrypto } from "node:crypto";

// happy-dom ships no `crypto.subtle`, which signing needs.
Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });

let host: HTMLElement;
let panel: unknown;
let stopSync: () => void;
let venue: "accepts" | "rejects" | "rejects-account" | "offline";

const position = {
    positionId: "id-BTCUSDT",
    symbol: "BTCUSDT",
    side: "LONG",
    size: "2",
    entryPrice: "100",
    unrealizedPnL: "10",
    margin: "20",
    leverage: "10",
    marginMode: "ISOLATION",
};

function answer(url: string) {
    if (venue === "offline") throw new Error("offline");
    if (venue === "rejects" || (venue === "rejects-account" && url === "/api/account")) {
        return {
            success: false,
            error: {
                code: "UPSTREAM_REJECTED",
                message: venueText,
                details: { venueCode: "10003", venueMessage: "Token invalid" },
            },
        };
    }
    if (url === "/api/positions") return { success: true, data: { positions: [position] } };
    if (url === "/api/account") {
        return { success: true, data: { positionMode: "ONE_WAY", available: "149.47", margin: "20", frozen: "0" } };
    }
    return { orders: [] };
}

/** Signing answers off the microtask queue, so conditions are waited for. */
async function until(condition: () => boolean, budgetMs = 9_000) {
    const deadline = performance.now() + budgetMs;
    while (!condition()) {
        if (performance.now() > deadline) throw new Error("until: condition never held");
        await new Promise((resolve) => setTimeout(resolve, 5));
        flushSync();
    }
}

const notice = () => host.querySelector('[data-testid="account-notice"]')?.textContent?.trim() ?? "";
const figuresMarked = () => host.querySelectorAll('[data-track-id="account-outdated-badge"]').length;
const listMarked = () => host.querySelector('[data-testid="account-lists-outdated"]') !== null;
const poll = () => vi.advanceTimersByTime(BALANCE_POLL_MS);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    venue = "accepts";
    venueText = "Token invalid";
    appFetchMock.mockImplementation((async (url: string) => {
        const body = answer(String(url));
        return { ok: true, json: async () => body };
    }) as never);
    accountState.reset();
    accountVerification.resetForTest();
    resetAccountFetchSingleflightForTest();
    host = document.createElement("div");
    document.body.appendChild(host);
    stopSync = liveBalanceSync.start();
    panel = mount(PositionsSidebar, { target: host });
    flushSync();
    await until(() => liveBalanceSync.status === "live" && accountState.positions.length === 1);
}, 10_000);

afterEach(() => {
    unmount(panel as never);
    stopSync();
    host.remove();
    resetVenueCapabilities();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("BUG-1020 — a rejected key after a successful load", { timeout: 20_000 }, () => {
    it("names the account, marks the figures and keeps them, and clears when the key works again", async () => {
        expect(notice()).toBe("");
        expect(figuresMarked()).toBe(0);
        expect(listMarked()).toBe(false);

        venue = "rejects";
        poll();
        await until(() => notice() !== "");
        expect(notice()).toContain("Main account");
        expect(notice()).toContain("rejects the API key");
        expect(host.querySelector('[role="alert"]')).not.toBeNull();
        expect(host.textContent).not.toContain(KEY);
        expect(figuresMarked()).toBe(4);
        expect(listMarked()).toBe(true);
        expect(host.textContent).toContain("149.47");
        expect(accountState.positions).toHaveLength(1);

        venue = "accepts";
        poll();
        await until(() => notice() === "");
        expect(figuresMarked()).toBe(0);
        expect(listMarked()).toBe(false);
    });

    it("shows the panel's own error line only without a notice", async () => {
        venue = "rejects-account";
        // A sync read left over from the setup absorbs a request and may be
        // outranked, so the panel is asked until its own read has answered.
        await until(() => {
            if (host.textContent!.includes("Token invalid")) return true;
            accountState.requestSync("all");
            return false;
        });
        expect(notice()).toBe("");
        poll();
        await until(() => notice() !== "");
        expect(host.textContent).not.toContain("Token invalid");

        venue = "accepts";
        poll();
        await until(() => notice() === "");
        await until(() => !host.textContent!.includes("Token invalid"));
    });

    it("masks a venue message that echoes a secret in the panel's error line (BUG-1092)", async () => {
        venue = "rejects-account";
        venueText = `bad signature ${ECHOED}`;
        await until(() => {
            if (host.textContent!.includes(en.apiErrors.generic)) return true;
            accountState.requestSync("all");
            return false;
        });
        expect(host.textContent).not.toContain(ECHOED);
    });

    it("masks a secret in a cancel refusal that is returned, not thrown (BUG-1092)", async () => {
        const showError = vi.spyOn(uiState, "showError");
        cancelOrder.mockResolvedValueOnce({ error: `bad signature ${ECHOED}` });
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        flushSync();
        host.querySelector<HTMLElement>('[data-testid="cancel-order"]')!.click();
        await until(() => showError.mock.calls.length > 0);
        expect(showError.mock.calls[0][0]).toContain(en.apiErrors.generic);
        expect(showError.mock.calls[0][0]).not.toContain(ECHOED);
    });

    it("marks orders and stops too, but neither history nor bots", async () => {
        venueCapabilities.tpSlStandalone = true;
        venue = "rejects";
        poll();
        await until(listMarked);
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        flushSync();
        expect(listMarked()).toBe(true);
        host.querySelector<HTMLElement>('[data-testid="tab-tpsl"]')!.click();
        flushSync();
        expect(listMarked()).toBe(true);
        // Closed trades and rules on this device do not depend on the read.
        for (const tab of ["history", "bots"]) {
            host.querySelector<HTMLElement>(`[data-testid="tab-${tab}"]`)!.click();
            flushSync();
            expect(listMarked()).toBe(false);
        }
    });

    it("does not blame the key while the venue cannot be reached", async () => {
        const later = Date.now() + 11_000;
        venue = "offline";
        vi.spyOn(Date, "now").mockReturnValue(later);
        poll();
        await until(() => notice() !== "");
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(notice()).toContain("Main account");
        expect(notice()).not.toContain("API key");
        expect(figuresMarked()).toBe(4);
    });
});
