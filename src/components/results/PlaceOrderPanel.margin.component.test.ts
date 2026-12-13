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
 * BUG-0549 — the calculator can show the margin-exceeded warning while the
 * place control still offers the order.
 *
 * The warning lives next to the results, the refusal lives in the gate; the
 * panel itself was the one surface that had to say yes first. These cases
 * flip the calculator's flag and the live balance behind the gate's back
 * and assert the button follows both — the refusal path itself is covered
 * in orderGate.test.ts and tradeService_placeOrder.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../locales/locales/en.json";
import { accountState } from "../../stores/account.svelte";

import type { TradingPairInfo } from "../../stores/market/types";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({
    apiProvider: "bitunix" as string,
    autoUpdatePriceInput: true,
}));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));

const paperStateMock = vi.hoisted(() => ({ enabled: false }));
// BUG-0560: live entry waits for a private-account verdict, and an account
// nobody has read counts as unknown — these cases are about volume limits, TP
// legs and margin, so the account is put in the verified state here rather than
// re-tested per file. `PlaceOrderPanel.verification.component.test.ts` owns that
// gate.
vi.mock("../../stores/accountVerification.svelte", async (importOriginal) => {
    // Only the store's behaviour is faked here. Its constants and the real
    // `credentialPresence` come from the module itself, so a new export can
    // never silently break a test that happens to fake the whole store.
    const actual =
        await importOriginal<typeof import("../../stores/accountVerification.svelte")>();
    return {
        ...actual,
        accountVerification: {
            statusFor: () => "verified",
            startClock: () => () => undefined,
        },
        subjectFor: () => ({
            id: "acct-1",
            exchange: "bitunix",
            keys: { key: "k", secret: "s" },
        }),
        ensureCurrent: vi.fn(async () => undefined),
    };
});

vi.mock("../../stores/paperTrading.svelte", () => ({ paperState: paperStateMock }));

const resultsMock = vi.hoisted(() => ({ isMarginExceeded: false }));
vi.mock("../../stores/results.svelte", () => ({ resultsState: resultsMock }));

const mockTradeData = vi.hoisted(() => ({
    symbol: "BTCUSDT",
    tradeType: "long",
    positionSize: null as Decimal | null,
    entryPrice: null as Decimal | null,
    stopLossPrice: null as Decimal | null,
    targets: [] as Array<{ price: Decimal; percentage: number }>,
    accountSize: null as Decimal | null,
    riskPercentage: null as Decimal | null,
    leverage: null as Decimal | null,
    requiredMargin: null as Decimal | null,
    remoteAccountStateAt: Date.now(),
    remoteMarginMode: "ISOLATION",
}));

vi.mock("../../stores/trade.svelte", () => ({
    tradeState: {
        get symbol() {
            return mockTradeData.symbol;
        },
        get leverage() {
            return mockTradeData.leverage?.toString() ?? "";
        },
        get remoteMarginMode() {
            return mockTradeData.remoteMarginMode;
        },
        get currentTradeData() {
            return {
                symbol: mockTradeData.symbol,
                tradeType: mockTradeData.tradeType,
                positionSize: mockTradeData.positionSize,
                entryPrice: mockTradeData.entryPrice,
                stopLossPrice: mockTradeData.stopLossPrice,
                targets: mockTradeData.targets,
                accountSize: mockTradeData.accountSize,
                riskPercentage: mockTradeData.riskPercentage,
                leverage: mockTradeData.leverage,
                requiredMargin: mockTradeData.requiredMargin,
            };
        },
        get remoteAccountStateAt() {
            return mockTradeData.remoteAccountStateAt;
        },
        set entryOrderType(_value: string) {
            // The panel mirrors its entry type into the store; irrelevant here.
        },
    },
}));

const mockSymbolMetaStore = vi.hoisted(() => ({
    symbolMeta: {} as Record<string, TradingPairInfo>,
}));

vi.mock("../../stores/market.svelte", () => ({
    marketState: {
        get symbolMeta() {
            return mockSymbolMetaStore.symbolMeta;
        },
        // BUG-0961: the panel asks the store for the wait. A cached entry
        // for the other venue reads as "due"; a current one has nothing to retry.
        metaRetryDelay: (symbol: string, venue?: string) => {
            const entry = (mockSymbolMetaStore.symbolMeta as Record<string, { venue?: string } | undefined>)[symbol];
            // Fixtures may omit the venue; production entries always carry one.
            return entry === undefined || (entry.venue !== undefined && entry.venue !== venue)
                ? 0
                : null;
        },
        get data() {
            return {};
        },
        setSymbolMeta: (symbol: string, meta: TradingPairInfo) => {
            mockSymbolMetaStore.symbolMeta[symbol] = meta;
        },
    },
    META_FETCH_RETRY_MS: 30_000,
}));

vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({
        account: {
            fetchTradingPairInfo: vi.fn().mockResolvedValue(undefined),
            fetchLeverageMarginMode: vi.fn().mockResolvedValue(undefined),
        },
    }),
}));

const showMock = vi.hoisted(() => vi.fn());
vi.mock("../../stores/modal.svelte", () => ({ modalState: { show: showMock } }));

const placeEntryGroupMock = vi.hoisted(() => vi.fn());
vi.mock("../../services/orderPlacementService", () => ({
    orderPlacementService: { placeEntryGroup: placeEntryGroupMock },
    // Mirrors the real helper (see the doubleSubmit spec): the panel
    // narrows the free-string trade direction through it.
    narrowTradeType: (tradeType: string) => {
        const normalized = tradeType.toLowerCase();
        if (normalized === "long" || normalized === "short") return normalized;
        return null;
    },
}));

vi.mock("../../services/toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("../../stores/ui.svelte", () => ({
    uiState: { showError: vi.fn() },
}));

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    return {
        _: r((key: string, options?: { values?: Record<string, unknown> }) => {
            const template = lookup(key) ?? key;
            if (!options?.values) return template;
            return Object.entries(options.values).reduce(
                (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
                template,
            );
        }),
        locale: r("en"),
        setLocale: vi.fn(),
    };
});

import PlaceOrderPanel from "./PlaceOrderPanel.svelte";

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

const TRADABLE: TradingPairInfo = {
    symbol: "BTCUSDT",
    basePrecision: 4,
    quotePrecision: 2,
    minTradeVolume: new Decimal("0.001"),
    maxLimitOrderVolume: new Decimal("100"),
    maxMarketOrderVolume: new Decimal("50"),
    symbolStatus: "OPEN",
    isApiSupported: true,
};

beforeEach(() => {
    vi.clearAllMocks();
    settings.apiProvider = "bitunix";
    settings.autoUpdatePriceInput = true;
    resultsMock.isMarginExceeded = false;
    mockSymbolMetaStore.symbolMeta = { BTCUSDT: { ...TRADABLE } };
    mockTradeData.positionSize = new Decimal("0.02");
    mockTradeData.entryPrice = new Decimal("50000");
    mockTradeData.stopLossPrice = new Decimal("49000");
    mockTradeData.targets = [{ price: new Decimal("52000"), percentage: 100 }];
    mockTradeData.accountSize = new Decimal("1000");
    mockTradeData.riskPercentage = new Decimal("1");
    mockTradeData.leverage = new Decimal("10");
    // 0.02 × 50000 / 10 = 100 of required margin for the live-balance cases.
    mockTradeData.requiredMargin = new Decimal("100");
    mockTradeData.remoteAccountStateAt = Date.now();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    // reset(), not a bare asset clear: a direct assignment would leave the
    // provenance stamp behind for the next test to inherit (BUG-0565).
    accountState.reset();
});

async function settle(rounds = 6) {
    for (let i = 0; i < rounds; i++) {
        flushSync();
        await Promise.resolve();
    }
    flushSync();
}

function submitButton(): HTMLButtonElement {
    const button = host.querySelector<HTMLButtonElement>("button.submit-btn");
    if (!button) throw new Error("submit button not rendered");
    return button;
}

describe("BUG-0549 — the place control follows the margin-exceeded flag", () => {
    it("disables submit while the calculator reports the margin as exceeded", async () => {
        resultsMock.isMarginExceeded = true;
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(true);
        // Affordance, not enforcement: even a click that got through must
        // not place — enforcement lives in the gate.
        submitButton().click();
        await settle();
        expect(placeEntryGroupMock).not.toHaveBeenCalled();
    });

    it("keeps submit usable for a funded entry", async () => {
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        // AC: nothing about a funded open changed — same state, same control.
        expect(submitButton().disabled).toBe(false);
    });

    it("disables submit when the live balance cannot fund the margin", async () => {
        // Calculator flag off — only the live leg decides here.
        accountState.hydrateBalance({ available: "50", margin: "0", frozen: "0" }, "live");
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(true);
        submitButton().click();
        await settle();
        expect(placeEntryGroupMock).not.toHaveBeenCalled();
    });

    it("keeps submit usable when the live balance covers the margin", async () => {
        accountState.hydrateBalance({ available: "200", margin: "0", frozen: "0" }, "live");
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(false);
    });

    it("names both numbers when only the live balance cannot fund the margin", async () => {
        // The calculator flag stays green here (typed size covers it) while
        // the control stays disabled — the note must explain the dead end
        // with the figures the gate will measure.
        accountState.hydrateBalance({ available: "50", margin: "0", frozen: "0" }, "live");
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(true);
        expect(host.textContent).toContain("Needs 100 margin but only 50 is free");
    });

    it("hints that the venue decides while the balance has not loaded", async () => {
        // No hydration: the gate records an availableMarginUnmeasured skip
        // and approves, so the panel stays usable — but it says so instead
        // of staying quiet (IDEA-0563, decided P2: warn, don't block).
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(false);
        expect(host.textContent).toContain(
            "Balance not loaded — the venue decides whether this order is funded.",
        );
    });

    it("treats a non-finite balance like an unloaded one, not a shortfall", async () => {
        // NaN compares false against everything: the gate records a skip
        // and approves, so the panel must hint rather than disable.
        accountState.assets = [
            { currency: "USDT", available: new Decimal(NaN) },
        ] as never;
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(submitButton().disabled).toBe(false);
        expect(host.textContent).toContain(
            "Balance not loaded — the venue decides whether this order is funded.",
        );
    });
});
