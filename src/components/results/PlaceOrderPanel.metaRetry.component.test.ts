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

/**
 * BUG-0961 — the panel's metadata retry must outlive the failure it retries.
 *
 * The effect asks the store for the *remaining wait* (`metaRetryDelay`), not
 * for a boolean. A failed read writes the attempt into `metaFetchState`, which
 * re-runs the effect after Svelte ran the previous run's cleanup — the classic
 * way a retry timer dies. This test drives the real store, so the reactive
 * write is the one production performs; the loader itself is mocked at the
 * exchange boundary and records a failed attempt exactly as it would.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({
    apiProvider: "bitunix" as string,
    autoUpdatePriceInput: true,
}));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));

const paperStateMock = vi.hoisted(() => ({ enabled: false }));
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

vi.mock("../../stores/paperTrading.svelte", () => ({ paperState: paperStateMock }));

const tradeInput = vi.hoisted(() => ({ symbol: "ETHUSDT" }));

vi.mock("../../stores/trade.svelte", () => ({
    tradeState: {
        get symbol() {
            return tradeInput.symbol;
        },
        get currentTradeData() {
            return null;
        },
        get remoteAccountStateAt() {
            return Date.now();
        },
    },
}));

const fetchCalls = vi.hoisted(() => [] as string[]);
// `vi.mock` factories are hoisted, so the store cannot be imported statically
// here; the test installs the recorder after the imports below.
const recordFailure = vi.hoisted(() => ({
    note: (_symbol: string) => undefined,
}));
vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({
        account: {
            fetchTradingPairInfo: async (symbol: string) => {
                fetchCalls.push(symbol);
                // A failed read: the loader records the attempt and writes no
                // entry, exactly as `fetchKeyedMeta` does on a miss. The
                // microtask keeps the production order — timer armed, failure
                // lands afterwards — rather than writing inside the effect.
                await Promise.resolve();
                recordFailure.note(symbol);
            },
        },
    }),
}));

vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    const en = (await import("../../locales/locales/en.json")).default;
    const lookup = (key: string): string =>
        key
            .split(".")
            .reduce<unknown>(
                (acc, part) => (acc as Record<string, unknown>)?.[part],
                en,
            ) as string;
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

import { marketState } from "../../stores/market.svelte";
import { normalizeSymbol } from "../../utils/symbolUtils";
import PlaceOrderPanel from "./PlaceOrderPanel.svelte";

recordFailure.note = (symbol: string) => {
    marketState.noteMetaFetch(normalizeSymbol(symbol, "bitunix"), false, "bitunix");
};

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

beforeEach(() => {
    vi.useFakeTimers();
    fetchCalls.length = 0;
    settings.apiProvider = "bitunix";
    tradeInput.symbol = "ETHUSDT";
    marketState.reset();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
    marketState.reset();
    vi.useRealTimers();
});

async function settle(rounds = 4) {
    for (let i = 0; i < rounds; i++) {
        flushSync();
        await Promise.resolve();
    }
    flushSync();
}

describe("BUG-0961 — the metadata retry survives the failed read", () => {
    it("re-arms from the store's remaining cooldown instead of dying in it", async () => {
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();

        expect(fetchCalls).toEqual(["ETHUSDT"]);
        // The failure is in the store, so the effect sees a cooldown, not a
        // fresh read: this is the window the old boolean check ended in.
        expect(marketState.metaRetryDelay("ETHUSDT", "bitunix")).toBeGreaterThan(0);

        await vi.advanceTimersByTimeAsync(29_000);
        await settle();
        expect(fetchCalls).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(1_000);
        await settle();
        expect(fetchCalls).toHaveLength(2);
    });

    it("stops retrying once the entry lands for the active venue", async () => {
        component = mount(PlaceOrderPanel, { target: host }) as never;
        await settle();
        expect(fetchCalls).toHaveLength(1);

        marketState.setSymbolMeta("ETHUSDT", {
            symbol: "ETHUSDT",
            venue: "bitunix",
            basePrecision: 4,
            quotePrecision: 2,
        });
        await settle();
        await vi.advanceTimersByTimeAsync(120_000);
        await settle();

        expect(fetchCalls).toHaveLength(1);
    });
});
