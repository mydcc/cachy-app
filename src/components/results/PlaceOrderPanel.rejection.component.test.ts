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
 * BUG-0953 — surface venue rejection details in both the toast and alert
 * banner instead of hiding them behind a generic failure message, while
 * keeping SIGNING_* masked, ICU braces safe, and ORDER_STATUS_UNKNOWN free of
 * speculative detail.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import en from "../../locales/locales/en.json";
import type { TradingPairInfo } from "../../stores/market/types";

import PlaceOrderPanel from "./PlaceOrderPanel.svelte";
import { BitunixApiError } from "../../services/trade/tradeErrors";
import { tradeCalculator } from "../../services/tradeCalculator.svelte";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({ apiProvider: "bitunix", autoUpdatePriceInput: false }));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));

vi.mock("../../stores/paperTrading.svelte", () => ({
    paperState: { enabled: false, config: {} },
}));

vi.mock("../../stores/results.svelte", () => ({ resultsState: { isMarginExceeded: false } }));

vi.mock("../../stores/accountVerification.svelte", async (importOriginal) => {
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

vi.mock("../../services/exchangeCapabilities", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("../../services/exchangeCapabilities")>();
    return { ...actual, isKnownExchange: () => true };
});

const placeEntryGroupMock = vi.hoisted(() => vi.fn());
vi.mock("../../services/orderPlacementService", () => ({
    orderPlacementService: { placeEntryGroup: placeEntryGroupMock },
    narrowTradeType: (t: string) => {
        const n = t.toLowerCase();
        return n === "long" || n === "short" ? n : null;
    },
}));

const showMock = vi.hoisted(() => vi.fn(async () => true));
const showErrorMock = vi.hoisted(() => vi.fn());
const toastErrorMock = vi.hoisted(() => vi.fn());
const toastSuccessMock = vi.hoisted(() => vi.fn());

vi.mock("../../stores/modal.svelte", () => ({ modalState: { show: showMock } }));
vi.mock("../../stores/ui.svelte", () => ({ uiState: { showError: showErrorMock } }));
vi.mock("../../services/toastService.svelte", () => ({
    toastService: { error: toastErrorMock, success: toastSuccessMock },
}));

vi.mock("../../stores/trade.svelte", () => ({
    tradeState: {
        symbol: "SOLUSDT",
        tradeType: "long",
        entryPrice: "80",
        stopLossPrice: "77.33",
        useAtrSl: false,
        targets: [{ price: "86.50", percentage: 100 }],
        leverage: "10",
        accountSize: "1000",
        riskPercentage: "1",
        remoteMarginMode: "CROSSED",
        remoteAccountStateAt: Date.now(),
        get currentTradeData() {
            return {
                symbol: "SOLUSDT",
                tradeType: "long",
                targets: [{ price: new Decimal("86.50"), percentage: 100 }],
                accountSize: new Decimal("1000"),
                riskPercentage: new Decimal("1"),
                leverage: new Decimal("10"),
                positionSize: new Decimal("3.7"),
                entryPrice: new Decimal("80"),
                stopLossPrice: new Decimal("77.33"),
                requiredMargin: new Decimal("29.6"),
            };
        },
    },
}));

const metaStore: Record<string, TradingPairInfo> = {
    SOLUSDT: {
        minTradeVolume: "0.1",
        pricePrecision: 2,
        quantityPrecision: 1,
        tickSize: "0.01",
        symbolStatus: "OPEN",
        baseCoin: "SOL",
        quoteCoin: "USDT",
    },
};
vi.mock("../../stores/market.svelte", () => ({
    marketState: {
        get symbolMeta() {
            return metaStore;
        },
        metaRetryDelay: () => null,
        get data() {
            return {};
        },
        setSymbolMeta: vi.fn(),
    },
    META_FETCH_RETRY_MS: 30_000,
}));

vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({
        capabilities: { tpSlAtEntry: true, tpSlStandalone: true },
        account: {
            fetchTradingPairInfo: vi.fn().mockResolvedValue(undefined),
            fetchLeverageMarginMode: vi.fn().mockResolvedValue(undefined),
        },
    }),
}));

function lookup(key: string): string | undefined {
    const val = key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en);
    return typeof val === "string" ? val : undefined;
}

const i18nControl = vi.hoisted(() => ({ throwForKeys: new Set<string>() }));

/**
 * Mirrors svelte-i18n's real ICU parser closely enough to catch raw `{...}`
 * passed directly into `$_()` without `values` (which throws in production).
 */
vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    return {
        _: r((key: string, options?: { values?: Record<string, unknown> }) => {
            if (i18nControl.throwForKeys.has(key)) {
                throw new Error(`Simulated i18n crash for ${key}`);
            }
            const template = lookup(key);
            if (template === undefined) {
                if (/\{[^}]+\}/.test(key)) {
                    throw new Error(`ICU syntax error on unescaped raw string: ${key}`);
                }
                return key;
            }
            if (!options?.values) return template;
            return template.replace(/\{(\w+)\}/g, (_, k) =>
                String(options.values?.[k] ?? `{${k}}`),
            );
        }),
    };
});

let host: HTMLDivElement;
let instance: Record<string, unknown> | undefined;

async function submit(): Promise<void> {
    const btn = host.querySelector<HTMLButtonElement>("button.submit-btn");
    expect(btn, "PlaceOrderPanel submit button must be rendered").not.toBeNull();
    expect(btn?.disabled, "PlaceOrderPanel submit button must be enabled").toBe(false);
    btn!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
}

beforeEach(() => {
    tradeCalculator.pending = false;
    showMock.mockClear();
    showMock.mockResolvedValue(true);
    showErrorMock.mockClear();
    toastErrorMock.mockClear();
    toastSuccessMock.mockClear();
    placeEntryGroupMock.mockReset();

    host = document.createElement("div");
    document.body.appendChild(host);
    instance = mount(PlaceOrderPanel, { target: host });
    flushSync();
});

afterEach(() => {
    if (instance) {
        unmount(instance);
        instance = undefined;
    }
    host?.remove();
    vi.restoreAllMocks();
});

describe("BUG-0953 — entry rejection detail surfacing in toast and banner", () => {
    it("surfaces the Bitunix venue code/message in both toast and alert banner", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "Bitunix Error: 10002 Parameter error",
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledTimes(1);
        expect(toastErrorMock).toHaveBeenCalledWith(
            "The order was not placed: Bitunix Error: 10002 Parameter error",
        );

        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert).not.toBeNull();
        expect(alert?.textContent ?? "").toContain("Bitunix Error: 10002 Parameter error");
    });

    it("shows the translation of a venue code with the venue message (BUG-1091)", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "Another order operation",
            errorDetailKey: "bitunixErrors.10009",
        });

        await submit();

        const expected = `${lookup("bitunixErrors.10009")!} (Another order operation)`;
        expect(toastErrorMock).toHaveBeenCalledWith(`The order was not placed: ${expected}`);
        expect(host.querySelector('[role="alert"]')?.textContent ?? "").toContain(expected);
    });

    it.each(["bitunixErrors.10008", "bitunixErrors.99999"])(
        "keeps the venue message alone for %s (BUG-1091)",
        async (errorDetailKey) => {
            placeEntryGroupMock.mockResolvedValueOnce({
                entryPlaced: false,
                stopLoss: "none",
                takeProfit: "none",
                unprotected: false,
                errorKey: "orderEntry.errors.entryRejected",
                errorDetail: "qty is wrong",
                errorDetailKey,
            });

            await submit();

            expect(toastErrorMock).toHaveBeenCalledWith("The order was not placed: qty is wrong");
        },
    );

    it("masks SIGNING_* codes in both toast and alert banner", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "SIGNING_BODY_MISMATCH",
        });

        await submit();

        const generic = lookup("apiErrors.generic")!;
        expect(toastErrorMock).toHaveBeenCalledWith(
            `The order was not placed: ${generic}`,
        );
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.textContent ?? "").toContain(generic);
        expect(alert?.textContent ?? "").not.toContain("SIGNING_");
    });

    it("does not pass raw venue prose with ICU braces through svelte-i18n", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "Bitunix Error: invalid {slPrice} precision",
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledWith(
            "The order was not placed: Bitunix Error: invalid {slPrice} precision",
        );
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.textContent ?? "").toContain("Bitunix Error: invalid {slPrice} precision");
    });

    it("translates known dotted i18n keys without placeholders", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "bitunixErrors.10002",
        });

        await submit();

        const translated = lookup("bitunixErrors.10002")!;
        expect(toastErrorMock).toHaveBeenCalledWith(
            `The order was not placed: ${translated}`,
        );
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.textContent ?? "").toContain(translated);
        expect(alert?.textContent ?? "").not.toContain("bitunixErrors.10002");
    });

    it("falls back to apiErrors.generic for unknown dotted keys and unresolved placeholders", async () => {
        const generic = lookup("apiErrors.generic")!;

        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "bitunixErrors.10008",
        });
        await submit();
        expect(toastErrorMock).toHaveBeenLastCalledWith(
            `The order was not placed: ${generic}`,
        );
        expect(host.querySelector('[role="alert"]')?.textContent ?? "").not.toContain("{value}");

        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: "bitunixErrors.99999",
        });
        await submit();
        expect(toastErrorMock).toHaveBeenLastCalledWith(
            `The order was not placed: ${generic}`,
        );
        expect(host.querySelector('[role="alert"]')?.textContent ?? "").not.toContain(
            "bitunixErrors.99999",
        );
    });

    it("surfaces a code-only BitunixApiError in the catch banner while keeping uiState.showError generic", async () => {
        placeEntryGroupMock.mockRejectedValueOnce(
            new BitunixApiError("10002", "apiErrors.generic"),
        );

        await submit();

        expect(showErrorMock).toHaveBeenCalledWith(lookup("orderEntry.errors.entryRejected"));
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert).not.toBeNull();
        expect(alert?.textContent ?? "").toContain("API Error (10002)");
    });

    it("keeps gate-refusal detail out of toast and banner even when errorDetail is set", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderGate.killSwitch",
            refusal: {
                field: "killSwitch",
                reason: "blocked",
                messageKey: "orderGate.killSwitch",
                values: {},
            },
            errorDetail: "API Error (10002)",
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledWith(lookup("orderGate.killSwitch"));
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.querySelector(".detail")).toBeNull();
        expect(alert?.textContent ?? "").not.toContain("10002");
    });

    it("keeps statusUnknown detail out of toast and banner even when errorDetail is set", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.statusUnknown",
            errorDetail: "API Error (10002)",
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledWith(lookup("orderEntry.errors.statusUnknown"));
        const alert = host.querySelector<HTMLElement>('[role="alert"]');
        expect(alert?.querySelector(".detail")).toBeNull();
        expect(alert?.textContent ?? "").not.toContain("10002");
    });

    it("keeps statusUnknown and gate refusals free of detail suffixes", async () => {
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.statusUnknown",
            errorDetail: undefined,
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledWith(lookup("orderEntry.errors.statusUnknown"));
        expect(host.querySelector('[role="alert"] .detail')).toBeNull();
    });

    it("FEAT-0985: masks SIGNING_* with digits, Bearer tokens, and >=32-char hex strings to exact apiErrors.generic with zero residue", async () => {
        const generic = lookup("apiErrors.generic")!;
        const hex = "deadbeef0123456789abcdef01234567";

        for (const [raw, leaked] of [
            ["Prefix SIGNING_ERR_401 suffix", "SIGNING_ERR_401"],
            ["Upstream Bearer secret.jwt.token failed", "secret.jwt.token"],
            [`Digest ${hex} rejected`, hex],
        ] as const) {
            toastErrorMock.mockClear();
            placeEntryGroupMock.mockResolvedValueOnce({
                entryPlaced: false,
                stopLoss: "none",
                takeProfit: "none",
                unprotected: false,
                errorKey: "orderEntry.errors.entryRejected",
                errorDetail: raw,
            });

            await submit();

            expect(toastErrorMock).toHaveBeenCalledWith(`The order was not placed: ${generic}`);
            const detailEl = host.querySelector<HTMLElement>('[role="alert"] .detail');
            expect(detailEl?.textContent?.trim()).toBe(generic);
            expect(detailEl?.textContent ?? "").not.toContain(leaked);
        }
    });

    it("FEAT-0985: preserves raw venue detail longer than 200 chars without truncation (maxLength: null)", async () => {
        const longDetail = `Venue rejection detail: ${"M".repeat(240)}`;
        placeEntryGroupMock.mockResolvedValueOnce({
            entryPlaced: false,
            stopLoss: "none",
            takeProfit: "none",
            unprotected: false,
            errorKey: "orderEntry.errors.entryRejected",
            errorDetail: longDetail,
        });

        await submit();

        expect(toastErrorMock).toHaveBeenCalledWith(`The order was not placed: ${longDetail}`);
        const detailEl = host.querySelector<HTMLElement>('[role="alert"] .detail');
        expect(detailEl?.textContent?.trim()).toBe(longDetail);
        expect(detailEl?.textContent ?? "").not.toContain("…");
    });

    it("FEAT-0985: renders no detail suffix for whitespace errorDetail (reaching detailText) or empty/absent errorDetail", async () => {
        const base = lookup("orderEntry.errors.entryRejected")!;

        // Whitespace passes truthy call-site guards and reaches detailText; empty/absent are guarded upstream.
        for (const emptyDetail of ["   \t\n ", "", undefined]) {
            toastErrorMock.mockClear();
            placeEntryGroupMock.mockResolvedValueOnce({
                entryPlaced: false,
                stopLoss: "none",
                takeProfit: "none",
                unprotected: false,
                errorKey: "orderEntry.errors.entryRejected",
                errorDetail: emptyDetail,
            });

            await submit();

            expect(toastErrorMock).toHaveBeenCalledWith(base);
            expect(host.querySelector('[role="alert"] .detail')).toBeNull();
        }
    });

    it("FEAT-0985: falls back to localized apiErrors.generic when translating a dotted key throws, and degrades to empty without crashing if generic also throws", async () => {
        const generic = lookup("apiErrors.generic")!;
        const base = lookup("orderEntry.errors.entryRejected")!;
        i18nControl.throwForKeys.add("bitunixErrors.10002");
        try {
            placeEntryGroupMock.mockResolvedValueOnce({
                entryPlaced: false,
                stopLoss: "none",
                takeProfit: "none",
                unprotected: false,
                errorKey: "orderEntry.errors.entryRejected",
                errorDetail: "bitunixErrors.10002",
            });

            await submit();

            expect(toastErrorMock).toHaveBeenCalledWith(`The order was not placed: ${generic}`);
            const detailEl = host.querySelector<HTMLElement>('[role="alert"] .detail');
            expect(detailEl?.textContent?.trim()).toBe(generic);

            // If apiErrors.generic itself also throws, panel renders base error without crashing
            toastErrorMock.mockClear();
            i18nControl.throwForKeys.add("apiErrors.generic");
            placeEntryGroupMock.mockResolvedValueOnce({
                entryPlaced: false,
                stopLoss: "none",
                takeProfit: "none",
                unprotected: false,
                errorKey: "orderEntry.errors.entryRejected",
                errorDetail: "bitunixErrors.10002",
            });

            await submit();

            expect(toastErrorMock).toHaveBeenCalledWith(base);
            expect(host.querySelector('[role="alert"] .detail')).toBeNull();
        } finally {
            i18nControl.throwForKeys.clear();
        }
    });
});
