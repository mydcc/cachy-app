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
 * BUG-0954 — a position opened outside Cachy must appear without a WS push
 * and without a remount: the visible panel reconciles positions over REST.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { accountState } from "../../stores/account.svelte";
import { resetAccountFetchSingleflightForTest } from "../../services/accountFetchSingleflight";
import en from "../../locales/locales/en.json";

vi.mock("../../services/logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const settings = vi.hoisted(() => ({
    apiProvider: "bitunix" as string,
    activeAccountId: "acc-1",
    accounts: [
        {
            id: "acc-1",
            name: "test",
            exchange: "bitunix",
            // FEAT-0405 A5 — the signer now runs the venue's key-shape check
            // client-side (it replaced the server's `validateKeys`, see
            // browserSigning.ts), so single-character placeholders are refused
            // before dispatch and the request never leaves.
            keys: { key: "test-key-0123456789", secret: "test-secret-0123456789" },
        },
    ],
    hideUnfilledOrders: false,
    // BUG-0512: shipped default — stale display on, so seeded positions
    // keep resolving exactly like production.
    showStalePriceBadge: true,
    positionViewMode: "detailed",
}));
vi.mock("../../stores/settings.svelte", () => ({ settingsState: settings }));

vi.mock("../../stores/paperTrading.svelte", () => ({
    // FEAT-0808: the sidebar's bot-ownership join iterates `positions`, so
    // the mock mirrors the real store's always-array field.
    paperState: { enabled: false, fills: [] as unknown[], positions: [] as unknown[] },
}));

vi.mock("../../services/paperAccountFeed", () => ({ paperAccountFeed: () => null }));

vi.mock("../../stores/market.svelte", () => ({ marketState: { data: {} } }));

vi.mock("../../stores/trade.svelte", () => ({ tradeState: {} }));

vi.mock("../../services/marketWatcher", () => ({
    marketWatcher: { register: vi.fn(), unregister: vi.fn() },
}));

vi.mock("../../stores/tpsl.svelte", () => ({
    tpSlState: { isStale: () => false, ensureFresh: vi.fn(), invalidate: vi.fn() },
}));

/**
 * The venue's own declaration of what it takes (FEAT-0017). Reactive, and read
 * through `venueCapabilities.svelte.ts` rather than a hoisted plain object, so
 * a test can switch venue *after* mounting — which is the only way a gate
 * written as a snapshot instead of a `$derived` can be caught. Defaults keep
 * the fixture this file was written against: a venue that cannot scale in and
 * cannot take a standalone plan.
 */
const { venueCapabilities, resetVenueCapabilities } = await import(
    "../../tests/helpers/venueCapabilities.svelte"
);

vi.mock("../../services/exchange", () => ({
    activeExchange: () => ({ capabilities: venueCapabilities, supports: {} }),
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
vi.mock("./AccountSummary.svelte", stubComponent);
vi.mock("./OpenOrdersList.svelte", stubComponent);
vi.mock("./OrderHistoryList.svelte", stubComponent);
vi.mock("./TpSlList.svelte", stubComponent);
vi.mock("./ClosePositionModal.svelte", async () => ({
    default: (await import("../../tests/helpers/PositionProbeModal.svelte")).default,
}));
vi.mock("./ConfirmActionModal.svelte", stubComponent);
vi.mock("./AdjustMarginModal.svelte", stubComponent);
vi.mock("./AddToPositionModal.svelte", stubComponent);
vi.mock("./TpSlCreateModal.svelte", async () => ({
    default: (await import("../../tests/helpers/PositionProbeModal.svelte")).default,
}));

function lookup(key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], en) as string;
}

vi.mock("../../locales/i18n", async () => {
    const { readable: r } = await import("svelte/store");
    return {
        _: r((key: string) => lookup(key) ?? key),
        locale: r("en"),
        setLocale: vi.fn(),
    };
});

import PositionsSidebar from "./PositionsSidebar.svelte";
import { webcrypto } from "node:crypto";

// happy-dom ships no `crypto.subtle`, and `signCachyRequest` refuses to run
// without it (browserSigning.ts — INSECURE_CONTEXT, ADR-0013 failure mode 3),
// so every signed request would be swallowed by the component's catch. Node's
// WebCrypto is the same API the browser exposes, so the component signs a real
// envelope here exactly as it does in production.
Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });

let host: HTMLElement;
let mounted: unknown[] = [];

const positionBody = () => ({
    success: true,
    data: {
        positions: [
            {
                positionId: "id-BTCUSDT",
                symbol: "BTCUSDT",
                side: "LONG",
                size: "2",
                entryPrice: "100",
                unrealizedPnL: "10",
                margin: "20",
                leverage: "10",
                marginMode: "ISOLATION",
            },
        ],
    },
});

function routeFetch() {
    appFetchMock.mockImplementation(async (url: string) => {
        if (String(url) === "/api/positions") {
            return { ok: true, json: async () => positionBody() };
        }
        if (String(url) === "/api/account") {
            return {
                ok: true,
                json: async () => ({
                    success: true,
                    data: { positionMode: "ONE_WAY", available: "0", margin: "0", frozen: "0" },
                }),
            };
        }
        return { ok: true, json: async () => ({ orders: [] }) };
    });
}

/**
 * Let the component's signed requests reach `appFetch`.
 *
 * A macrotask, not just a microtask: the signer's WebCrypto call
 * (`crypto.subtle.sign`) resolves off the microtask queue, so a microtask-only
 * flush returns while the request is still in flight and the assertion runs
 * against an empty store.
 *
 * Budgeted in wall-clock time rather than in turns. How many macrotasks the
 * signer needs is decided by when its libuv threadpool callback comes back,
 * which stretches past any fixed turn count when the suite runs parallel to
 * other files. A deferred response cannot land however long this waits — the
 * mock holds it open — so the budget is an upper bound on the wait, not a
 * race against one.
 */
async function settle(budgetMs = 200) {
    const deadline = Date.now() + budgetMs;
    do {
        flushSync();
        await new Promise((resolve) => setTimeout(resolve, 0));
    } while (Date.now() < deadline);
    flushSync();
}

/**
 * Yield macrotasks until `condition` holds, for the reads whose *result* the
 * test asserts on.
 *
 * `settle`'s budget is a guess at how long the signer's WebCrypto callback
 * takes, and that guess is only wrong on a loaded machine — which is where
 * these assertions used to see an empty store. Waiting for the hydration
 * itself removes the guess.
 */
async function settleUntil(condition: () => boolean, budgetMs = 3000): Promise<void> {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline) {
        flushSync();
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("settleUntil: condition never held");
}

function text(testid: string): string {
    return host.querySelector(`[data-testid="${testid}"]`)?.textContent?.trim() ?? "";
}

beforeEach(() => {
    vi.clearAllMocks();
    resetVenueCapabilities();
    resetAccountFetchSingleflightForTest();
    accountState.reset();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    for (const component of mounted) unmount(component as never);
    mounted = [];
    host.remove();
});


const open = () => accountState.positions.length;

describe("BUG-0954 — positions are reconciled over REST", () => {
    let venueHasPosition = false;
    let venueDown = false;
    let reads = 0;
    let holdRead: Promise<void> | null = null;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        venueHasPosition = false;
        venueDown = false;
        reads = 0;
        holdRead = null;
        routeFetch();
        const base = appFetchMock.getMockImplementation()!;
        appFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (String(url) !== "/api/positions") return base(url, init);
            reads++;
            if (holdRead) await holdRead;
            if (venueDown) throw new Error("offline");
            const body = venueHasPosition ? positionBody() : { success: true, data: { positions: [] } };
            return { ok: true, json: async () => body } as Response;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    async function render(fetchEnabled = true) {
        mounted.push(mount(PositionsSidebar, { target: host, props: { fetchEnabled } }) as never);
        await settle();
    }

    it("shows a position opened on the venue after the panel mounted", async () => {
        await render();
        expect(open()).toBe(0);

        venueHasPosition = true;
        vi.advanceTimersByTime(5_000);
        await settle();

        expect(open()).toBe(1);
    });

    it("keeps the last confirmed list when a reconciliation read fails", async () => {
        venueHasPosition = true;
        await render();
        await settleUntil(() => open() === 1);

        venueDown = true;
        const before = reads;
        vi.advanceTimersByTime(5_000);
        await settle();

        expect(reads).toBeGreaterThan(before);
        expect(open()).toBe(1);
        // The real list swaps rows and close buttons for any error text.
        expect(text("list-error")).toBe("");
    });

    it("runs a foreground read that arrived during a background one", async () => {
        await render();
        const before = reads;
        let release!: () => void;
        holdRead = new Promise<void>((resolve) => (release = resolve));
        vi.advanceTimersByTime(5_000);
        await settle();

        accountState.requestSync();
        holdRead = null;
        release();
        await settle();

        expect(reads).toBe(before + 2);
    });

    it("does not poll from the hidden instance", async () => {
        await render(false);
        const before = reads;

        vi.advanceTimersByTime(15_000);
        await settle();

        expect(reads).toBe(before);
    });
});
