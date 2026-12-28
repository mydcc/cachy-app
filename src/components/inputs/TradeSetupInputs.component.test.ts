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
 * FEAT-0346 — TradeSetupInputs is the entry point of every calculation: the
 * symbol and the entry/stop prices the rest of the app sizes against. The
 * tests pin the input contract — the field keeps what was typed, only a
 * complete decimal reaches the store, and the symbol/ATR controls call back
 * rather than acting on their own.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Decimal } from "decimal.js";
import { SvelteMap } from "svelte/reactivity";
import en from "../../locales/locales/en.json";

const dictionary = en as Record<string, unknown>;

function getNestedTranslation(path: string): string {
    let current: unknown = dictionary;
    for (const part of path.split(".")) {
        if (!current || typeof current !== "object") return path;
        current = (current as Record<string, unknown>)[part];
    }
    return typeof current === "string" ? current : path;
}

const tradeStateMock = vi.hoisted(() => {
    const state: Record<string, unknown> = {
        symbol: "BTCUSDT",
        entryPrice: "50000",
        stopLossPrice: "48000",
        useAtrSl: false,
        atrMode: "auto",
        atrValue: "500",
        atrMultiplier: "2",
        isPositionSizeLocked: false,
        lockedPositionSize: null,
        applySymbolRefresh: vi.fn(),
    };
    state.update = vi.fn((fn: (s: Record<string, unknown>) => Record<string, unknown>) => {
        Object.assign(state, fn({ ...state }));
    });
    return state;
});
vi.mock("../../stores/trade.svelte", () => ({ tradeState: tradeStateMock }));

const settingsMock = vi.hoisted(() => ({
    autoUpdatePriceInput: false,
    showTooltips: false,
    favoriteTimeframes: [] as string[],
}));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settingsMock }));

vi.mock("../../stores/market.svelte", () => ({
    marketState: { data: {}, symbolMeta: {} },
}));
vi.mock("../../stores/ui.svelte", () => ({ uiState: { showError: vi.fn() } }));
vi.mock("../../stores/results.svelte", () => ({ resultsState: { positionSize: "" } }));

vi.mock("../../services/fundingRateService.svelte", () => ({
    fundingRateService: { historyState: {}, fetchHistory: vi.fn(async () => undefined) },
}));
vi.mock("../../services/trackingService", () => ({ trackCustomEvent: vi.fn() }));
vi.mock("../../services/onboardingService", () => ({
    onboardingService: { trackFirstInput: vi.fn() },
}));
vi.mock("../../services/app", () => ({
    app: {
        fetchAllAnalysisData: vi.fn(async () => undefined),
        updateSymbolSuggestions: vi.fn(),
    },
}));

vi.mock("../../utils/symbolUtils", () => ({ normalizeSymbol: (s: string) => s }));
const realNumberInput = vi.hoisted(() => ({ on: false }));
vi.mock("../../utils/inputUtils", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../utils/inputUtils")>();
    return {
        ...actual,
        numberInput: (...args: Parameters<typeof actual.numberInput>) =>
            realNumberInput.on ? actual.numberInput(...args) : { destroy() {} },
    };
});
vi.mock("../../actions/inputEnhancements", () => ({
    enhancedInput: () => ({ destroy() {} }),
}));
vi.mock("../../lib/actions/portal", () => ({ portal: () => ({ destroy() {} }) }));
vi.mock("../../utils/utils", async (importOriginal) => ({
    debounce: (fn: (...args: unknown[]) => void) => {
        const wrapped = (...args: unknown[]) => fn(...args);
        wrapped.cancel = () => {};
        return wrapped;
    },
    formatDynamicDecimal: (await importOriginal<typeof import("../../utils/utils")>()).formatDynamicDecimal,
}));

vi.mock("../../lib/windows/WindowManager.svelte", () => ({
    windowManager: { open: vi.fn() },
}));
vi.mock("../../lib/windows/implementations/SymbolPickerWindow.svelte", () => ({
    SymbolPickerWindow: class {},
}));

// The real en.json, so a label assertion checks the copy that actually ships.
vi.mock("../../locales/i18n", async () => {
    const { i18nModule } = await import("../../tests/helpers/i18nMessages");
    const { writable } = await import("svelte/store");
    return { ...i18nModule(), locale: writable("en") };
});

import TradeSetupInputs from "./TradeSetupInputs.svelte";
import { fundingRateService } from "../../services/fundingRateService.svelte";
import { marketState } from "../../stores/market.svelte";
import { resultsState } from "../../stores/results.svelte";
import { trackCustomEvent } from "../../services/trackingService";
import { locale } from "../../locales/i18n";

const track = vi.mocked(trackCustomEvent);

const BASE_PROPS = {
    symbol: "BTCUSDT",
    entryPrice: "50000",
    useAtrSl: false,
    atrValue: "500",
    atrMultiplier: "2",
    stopLossPrice: "48000",
    atrMode: "auto" as const,
    atrTimeframe: "1h",
    atrFormulaDisplay: "",
    showAtrFormulaDisplay: false,
    isPriceFetching: false,
    isAtrFetching: false,
    symbolSuggestions: [] as string[],
    showSymbolSuggestions: false,
};

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    vi.clearAllMocks();
    tradeStateMock.entryPrice = "50000";
    tradeStateMock.symbol = "BTCUSDT";
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component as never);
    component = null;
    host.remove();
});

function render(overrides: Record<string, unknown> = {}) {
    component = mount(TradeSetupInputs, {
        target: host,
        props: { ...BASE_PROPS, ...overrides },
    }) as never;
    flushSync();
}

function input(id: string): HTMLInputElement {
    const el = host.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) throw new Error(`#${id} not rendered`);
    return el;
}

function typeInto(el: HTMLInputElement, value: string) {
    el.dispatchEvent(new Event("focus"));
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

describe("FEAT-0346 — TradeSetupInputs feeds only complete numbers to the store", () => {
    it("renders the symbol, entry and stop-loss values it was given", () => {
        render();

        expect(input("symbol-input").value).toBe("BTCUSDT");
        expect(input("entry-price-input").value).toBe("50000");
        expect(input("stop-loss-price-input").value).toBe("48000");
    });

    it("writes a valid entry price into the trade store", () => {
        render();

        typeInto(input("entry-price-input"), "51234.5");

        expect(tradeStateMock.entryPrice).toBe("51234.5");
    });

    it("holds back a number that is still being typed", () => {
        render();

        typeInto(input("entry-price-input"), "123.");

        // A trailing dot is a complete decimal only in the user's head; the
        // store must not receive "123." as a price.
        expect(tradeStateMock.entryPrice).toBe("50000");
        expect(input("entry-price-input").value).toBe("123.");
    });

    it("routes the ATR stop-loss switch through its callback", () => {
        const ontoggleatrinputs = vi.fn();
        render({ ontoggleatrinputs });

        input("use-atr-sl-checkbox").click();

        expect(ontoggleatrinputs).toHaveBeenCalledTimes(1);
        expect(typeof ontoggleatrinputs.mock.calls[0][0]).toBe("boolean");
    });

    it("selects a symbol suggestion through its callback", () => {
        const onselectsymbolsuggestion = vi.fn();
        render({
            symbolSuggestions: ["ETHUSDT"],
            showSymbolSuggestions: true,
            onselectsymbolsuggestion,
        });

        const suggestion = [...host.querySelectorAll<HTMLElement>('[role="button"]')].find(
            (el) => el.textContent?.trim() === "ETHUSDT",
        );
        expect(suggestion).toBeTruthy();
        suggestion?.click();

        expect(onselectsymbolsuggestion).toHaveBeenCalledWith("ETHUSDT");
        expect(track).toHaveBeenCalledWith("Symbol", "SelectSuggestion");
    });

    it("reports a price fetch without naming the pair", () => {
        render();

        const button = host.querySelector<HTMLButtonElement>(
            '[data-track-id="btn-fetch-price"]',
        );
        expect(button).toBeTruthy();
        button!.click();
        flushSync();

        expect(track).toHaveBeenCalledWith("Price", "Fetch");
    });

    it("reports an ATR fetch without naming the pair", () => {
        const onfetchatr = vi.fn();
        // The ATR fetch button only exists in the ATR stop-loss mode.
        render({ onfetchatr, useAtrSl: true });

        const button = host.querySelector<HTMLButtonElement>(
            '[data-track-id="btn-fetch-atr"]',
        );
        expect(button).toBeTruthy();
        button!.click();
        flushSync();

        expect(onfetchatr).toHaveBeenCalledTimes(1);
        expect(track).toHaveBeenCalledWith("ATR", "Fetch");
    });
});

describe("BUG-0559 — the funding estimate carries the trade direction", () => {
    const COST_LABEL = "dashboard.tradeSetupInputs.holdingCost24hCost";
    const INCOME_LABEL = "dashboard.tradeSetupInputs.holdingCost24hIncome";

    // entry 50000 x position size 1 = 50000 notional, x 0.0003 a day = 15 USDT.
    function seedFundingEstimate() {
        tradeStateMock.tradeType = "long";
        resultsState.positionSize = "1";
        fundingRateService.historyState = {
            BTCUSDT: {
                items: [],
                avg7d: new Decimal("0.0001"),
                perDay: new Decimal("0.0003"),
                coveredDays: 7,
                minRate: new Decimal("0.0001"),
                maxRate: new Decimal("0.0001"),
                fetchedAt: 0,
                isLoading: false,
                error: null,
            },
        };
    }

    function seedFundingInterval(fundingInterval: number) {
        marketState.data["BTCUSDT"] = {
            symbol: "BTCUSDT",
            lastPrice: null,
            indexPrice: null,
            markPrice: null,
            fundingRate: null,
            nextFundingTime: null,
            fundingInterval,
            klines: {},
        };
    }

    const estimateText = () => host.querySelector('[data-testid="funding-estimate-24h"]')?.textContent?.trim();

    beforeEach(() => {
        seedFundingEstimate();
    });

    afterEach(() => {
        delete tradeStateMock.tradeType;
        resultsState.positionSize = "";
        fundingRateService.historyState = {};
        delete marketState.data["BTCUSDT"];
    });

    it("calls a long's funding estimate a cost with the danger class", () => {
        render();

        expect(host.textContent).toContain(getNestedTranslation(COST_LABEL));
        expect(host.textContent).not.toContain(getNestedTranslation(INCOME_LABEL));
        expect(estimateText()).toBe("15 USDT");
        const estimate = host.querySelector('[data-testid="funding-estimate-24h"]');
        expect(estimate?.classList.contains("text-[var(--danger-ink)]")).toBe(true);
        expect(estimate?.classList.contains("text-[var(--success-ink)]")).toBe(false);
    });

    it("calls a short's funding estimate income with the success class", () => {
        tradeStateMock.tradeType = "short";
        render();

        expect(host.textContent).toContain(getNestedTranslation(INCOME_LABEL));
        expect(host.textContent).not.toContain(getNestedTranslation(COST_LABEL));
        // A positive amount: the label already says that it is received (BUG-1042).
        expect(estimateText()).toBe("15 USDT");
        const estimate = host.querySelector('[data-testid="funding-estimate-24h"]');
        expect(estimate?.classList.contains("text-[var(--success-ink)]")).toBe(true);
        expect(estimate?.classList.contains("text-[var(--danger-ink)]")).toBe(false);
    });

    it.each([["long", INCOME_LABEL, "success"], ["short", COST_LABEL, "danger"]])("turns it round for a negative rate: %s", (tradeType, label, ink) => {
        tradeStateMock.tradeType = tradeType;
        fundingRateService.historyState.BTCUSDT.perDay = new Decimal("-0.0003");
        render();

        expect(host.textContent).toContain(getNestedTranslation(label));
        expect(estimateText()).toBe("15 USDT");
        const classes = [...host.querySelector('[data-testid="funding-estimate-24h"]')!.classList];
        expect(classes.filter((name) => name.endsWith("-ink)]"))).toEqual([`text-[var(--${ink}-ink)]`]);
    });

    it("says when the average covers less than 7 days", () => {
        settingsMock.showTooltips = true;
        const texts = () => {
            render();
            const hint = host.querySelector('[data-testid="funding-estimate-days"]')?.textContent;
            host.querySelector('[data-testid="funding-estimate-24h"]')!.parentElement!.firstElementChild!
                .dispatchEvent(new MouseEvent("mouseenter"));
            flushSync();
            const all = document.body.textContent;
            unmount(component as never);
            component = null;
            return { hint, all };
        };
        expect(texts().hint).toBeUndefined();

        fundingRateService.historyState.BTCUSDT.coveredDays = 6.9;
        const { hint, all } = texts();
        expect(hint).toBe("(from only 6.9 days of rates)");
        expect(all).toContain("average rate of the last 6.9 days");
        settingsMock.showTooltips = false;
    });

    it("shows two decimals from 1 USDT on", () => {
        fundingRateService.historyState.BTCUSDT.perDay = new Decimal("0.000302468");
        render();
        expect(estimateText()).toBe("15.12 USDT");
        unmount(component as never);

        fundingRateService.historyState.BTCUSDT.perDay = new Decimal("0.000024688");
        render();
        expect(estimateText()).toBe("1.23 USDT");
    });

    it.each([["0.0000002", "0.01 USDT"], ["0.0000000002", "<0.0001 USDT"]])("writes the amount with a decimal point in the German UI: %s a day", (perDay, text) => {
        (locale as unknown as { set: (value: string) => void }).set("de");
        fundingRateService.historyState.BTCUSDT.perDay = new Decimal(perDay);
        render();
        expect(estimateText()).toBe(text);
        (locale as unknown as { set: (value: string) => void }).set("en");
    });

    it("does not round the estimate of a small position to 0", () => {
        // 0.73 x 60 x 0.007684 % x 3, a real SOLUSDT short.
        tradeStateMock.tradeType = "short";
        resultsState.positionSize = "0.73";
        fundingRateService.historyState.BTCUSDT.perDay = new Decimal("0.00023052");
        render({ entryPrice: "60" });
        expect(estimateText()).toBe("0.0101 USDT");
        unmount(component as never);

        // Still not nothing.
        fundingRateService.historyState.BTCUSDT.perDay = new Decimal("0.000001");
        render({ entryPrice: "60" });
        expect(estimateText()).toBe("<0.0001 USDT");
    });

    it("hides the estimate without an average", () => {
        fundingRateService.historyState.BTCUSDT.perDay = null;
        render();
        expect(estimateText()).toBeUndefined();
    });

    it("normalizes mixed-case short directions", () => {
        tradeStateMock.tradeType = "ShOrT";
        render();

        expect(host.textContent).toContain(getNestedTranslation(INCOME_LABEL));
    });

    it("hides the estimate for an unknown direction", () => {
        tradeStateMock.tradeType = "unknown";
        render();

        expect(host.querySelector('[data-testid="funding-estimate-24h"]')).toBeNull();
        expect(host.textContent).not.toContain(getNestedTranslation(COST_LABEL));
        expect(host.textContent).not.toContain(getNestedTranslation(INCOME_LABEL));
    });

    // It was taken as 8 hours while unknown: half the funding of a 4 h contract.
    it.each([4, 0])("takes the settlements from the history, not from the interval of the market data: %i", (interval) => {
        seedFundingInterval(interval);
        render();
        expect(estimateText()).toBe("15 USDT");
    });
});

describe("BUG-1028 — a number without its leading zero", () => {
    beforeEach(() => {
        realNumberInput.on = true;
        tradeStateMock.useAtrSl = true;
        tradeStateMock.atrMode = "manual";
        tradeStateMock.atrMultiplier = "";
    });

    const manualAtr = { useAtrSl: true, atrMode: "manual" as const };
    afterEach(() => {
        realNumberInput.on = false;
        tradeStateMock.useAtrSl = false;
        tradeStateMock.atrMode = "auto";
        tradeStateMock.atrMultiplier = "2";
        (tradeStateMock.update as ReturnType<typeof vi.fn>).mockImplementation(
            (fn: (s: object) => object) => {
                Object.assign(tradeStateMock, fn({ ...tradeStateMock }));
            },
        );
    });

    /** As bound in the app: what the field writes to the store comes back as its prop. */
    function renderBound(key: string, initial: string, props: Record<string, unknown> = {}) {
        const stored = new SvelteMap<string, string | null>([[key, initial]]);
        (tradeStateMock.update as ReturnType<typeof vi.fn>).mockImplementation(
            (fn: (s: object) => Record<string, string | null>) => {
                const next = fn({ ...tradeStateMock });
                Object.assign(tradeStateMock, next);
                stored.set(key, next[key]);
            },
        );
        const bound = Object.defineProperty({ ...BASE_PROPS, ...props }, key, {
            enumerable: true,
            get: () => stored.get(key) ?? "",
        });
        component = mount(TradeSetupInputs, { target: host, props: bound }) as never;
        flushSync();
    }

    function multiplier(): HTMLInputElement {
        const el = host.querySelector<HTMLInputElement>('input[name="atrMultiplier"]');
        if (!el) throw new Error("multiplier not rendered");
        return el;
    }

    function leave(el: HTMLInputElement) {
        el.dispatchEvent(new Event("blur"));
        flushSync();
    }

    it.each([".5", ",5"])("keeps the ATR multiplier %j as 0.5 on leaving", (typed) => {
        renderBound("atrMultiplier", "", manualAtr);

        typeInto(multiplier(), typed);
        leave(multiplier());

        expect(multiplier().value).toBe("0.5");
        expect(tradeStateMock.atrMultiplier).toBe("0.5");
    });

    it("stores 0 for an unreadable ATR multiplier, never the empty value that means 1.2", () => {
        renderBound("atrMultiplier", "2", manualAtr);

        typeInto(multiplier(), "1.000,5");
        leave(multiplier());

        expect(multiplier().value).toBe("1.000,5");
        expect(multiplier().dataset.unreadable).toBe("true");
        expect(tradeStateMock.atrMultiplier).toBe("0");
    });

    it("keeps an unreadable entry price on screen and sizes against nothing", () => {
        renderBound("entryPrice", "50000");
        const entry = input("entry-price-input");

        typeInto(entry, "1.000,5");
        leave(entry);

        expect(entry.value).toBe("1.000,5");
        expect(entry.dataset.unreadable).toBe("true");
        expect(tradeStateMock.entryPrice).toBeNull();
    });
});
