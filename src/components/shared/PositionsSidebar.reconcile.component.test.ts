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
import { fromStore, writable } from "svelte/store";
import { accountState } from "../../stores/account.svelte";
import { accountEpoch } from "../../services/accountEpoch.svelte";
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

/*
 * BUG-1036 — the open orders are kept current on every tab. The count in the
 * tab and the lines on the chart both come from `accountState.openOrders`.
 */
describe("BUG-1036 — open orders are kept current whatever tab is open", () => {
    let venueOrders: string[] = [];
    let mode: "up" | "down" | "malformed" | "refused" = "up";
    let skips: string[] = [];
    let startedAt: number[] = [];
    let holdRead: Promise<void> | null = null;
    const reads = () => skips.length;

    const count = () => text("tab-orders");
    const ids = () => accountState.openOrders.map((o) => o.orderId);
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `o-${i}`);
    const holdReads = () => {
        let release!: () => void;
        holdRead = new Promise<void>((resolve) => (release = resolve));
        return () => {
            holdRead = null;
            release();
        };
    };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        venueOrders = [];
        mode = "up";
        skips = [];
        startedAt = [];
        holdRead = null;
        routeFetch();
        const base = appFetchMock.getMockImplementation()!;
        appFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            if (!String(url).startsWith("/api/orders")) return base(url, init);
            const skip = Number(JSON.parse(String(init?.body)).skip ?? 0);
            skips.push(String(skip));
            startedAt.push(performance.now());
            const answer = venueOrders.slice(skip, skip + 100).map((orderId) => ({
                orderId, symbol: "BTCUSDT", side: "sell", type: "limit",
                price: "42000", amount: "2", filled: "0", status: "NEW", time: 1,
            }));
            if (holdRead) await holdRead;
            if (mode === "down") throw new Error("offline");
            const body = { up: { orders: answer }, malformed: {}, refused: { error: "venue said no" } }[mode];
            return { ok: true, json: async () => body } as Response;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        settings.apiProvider = "bitunix";
        accountState.registerSyncCallback(null);
    });

    function render(fetchEnabled = true) {
        const shown = writable(fetchEnabled);
        const current = fromStore(shown);
        mounted.push(
            mount(PositionsSidebar, { target: host, props: { get fetchEnabled() { return current.current; } } }) as never,
        );
        return shown;
    }
    async function renderWith(orders: string[]) {
        venueOrders = orders;
        render();
        await settleUntil(() => accountState.openOrders.length === orders.length && reads() > 0);
        // The next read may follow at once.
        await settle(400);
    }

    it("counts the venue's orders after a load on the Positions tab, with one read", async () => {
        await renderWith(["1", "2"]);
        expect(count()).toContain("2");
        expect(reads()).toBe(1);
    });

    it("reads once the keys are ready, though they were not at the load", async () => {
        const { accounts } = settings;
        const stored = writable<typeof accounts>([]);
        const current = fromStore(stored);
        Object.defineProperty(settings, "accounts", { get: () => current.current, configurable: true });
        try {
            venueOrders = ["1"];
            render();
            await settle();
            expect(reads()).toBe(0);

            stored.set(accounts);
            await settleUntil(() => ids().join() === "1");
        } finally {
            Object.defineProperty(settings, "accounts", { value: accounts, writable: true, configurable: true, enumerable: true });
        }
    });

    it("drops cancelled orders on the sync that follows a cancel, though no push came", async () => {
        await renderWith(["1", "2", "3"]);
        venueOrders = [];
        // What the trade service asks for after every order it sent, a grid's cancels included.
        accountState.requestSync();
        await settleUntil(() => ids().length === 0);
        expect(count()).not.toMatch(/[1-9]/);
    });

    it("follows the venue with the regular check", async () => {
        await renderWith(["1"]);
        venueOrders = ["2", "3"];
        vi.advanceTimersByTime(5_000);
        await settleUntil(() => ids().join() === "2,3");
    });

    it("reads when the page comes back to the front, and not while it is hidden", async () => {
        await renderWith(["1"]);
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        venueOrders = ["2"];
        const before = reads();
        vi.advanceTimersByTime(15_000);
        await settle();
        expect(reads()).toBe(before);

        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await settleUntil(() => ids().join() === "2");
    });

    it("reads nothing from the hidden instance, and once it is shown", async () => {
        venueOrders = ["1"];
        const shown = render(false);
        vi.advanceTimersByTime(15_000);
        await settle();
        expect(reads()).toBe(0);

        shown.set(true);
        await settleUntil(() => ids().join() === "1");
    });

    it.each(["down", "malformed"] as const)("keeps the list where a check gets no list (%s)", async (outcome) => {
        await renderWith(["1"]);
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settle(400);
        mode = outcome;
        const before = reads();
        vi.advanceTimersByTime(5_000);
        await settleUntil(() => reads() > before);
        await settle();
        expect(ids()).toEqual(["1"]);
        expect(host.textContent).not.toContain(en.apiErrors.failedToLoadOrders);
    });

    it("says when an empty list could not be read, until it can be", async () => {
        mode = "down";
        render();
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settleUntil(() => host.textContent!.includes(en.apiErrors.failedToLoadOrders));
        await settle(400);
        vi.advanceTimersByTime(5_000);
        await settle();
        expect(host.textContent).toContain(en.apiErrors.failedToLoadOrders);

        mode = "up";
        await settle(400);
        vi.advanceTimersByTime(5_000);
        await settleUntil(() => !host.textContent!.includes(en.apiErrors.failedToLoadOrders));
        expect(host.textContent).toContain(en.dashboard.noOpenOrders);
    });

    it("shows a read the trader asked for during another one, its spinner and the venue's refusal", async () => {
        await renderWith(["1"]);
        const spinner = () => host.querySelector('[role="status"]');
        const releaseFirst = holdReads();
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);
        expect(spinner()).toBeNull();
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        flushSync();
        accountState.requestSync("orders");
        await settle();
        expect(spinner()).not.toBeNull();

        releaseFirst();
        const releaseSecond = holdReads();
        await settle(100);
        expect(spinner()).not.toBeNull();
        mode = "refused";
        releaseSecond();
        await settleUntil(() => host.textContent!.includes("venue said no"));
        expect(spinner()).toBeNull();
    });

    it("stops the spinner when a read it waits for cannot run any more", async () => {
        await renderWith(["1"]);
        const release = holdReads();
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settle();
        expect(host.querySelector('[role="status"]')).not.toBeNull();

        const { accounts } = settings;
        settings.accounts = [];
        try {
            release();
            await settleUntil(() => host.querySelector('[role="status"]') === null);
        } finally {
            settings.accounts = accounts;
        }
    });

    it("answers a burst of cancels with two reads, the last one after the last cancel", async () => {
        await renderWith(["1", "2", "3"]);
        const before = reads();
        const release = holdReads();
        for (const left of [["2", "3"], ["3"], []]) {
            accountState.requestSync();
            await settle(50);
            venueOrders = left;
        }
        release();
        await settleUntil(() => ids().length === 0);
        await settle(400);
        expect(reads()).toBe(before + 2);
    });

    it("leaves a pause between two reads", async () => {
        await renderWith(["1"]);
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 2);
        // A timer may fire a moment early.
        expect(startedAt[before + 1] - startedAt[before]).toBeGreaterThan(240);
    });

    it("does not wait for the previous account's read", async () => {
        await renderWith(["1"]);
        const release = holdReads();
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);

        accountEpoch.rotate("account-switch");
        accountState.reset();
        holdRead = null;
        venueOrders = ["other"];
        accountState.requestSync("orders");
        await settleUntil(() => ids().join() === "other");
        release();
        await settle();
        expect(ids()).toEqual(["other"]);
    });

    it("runs one read at a time after a switch during the pause", async () => {
        await renderWith(["1"]);
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);
        await settle(50);
        accountEpoch.rotate("account-switch");
        const release = holdReads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 2);
        await settle(400);
        accountState.requestSync("orders");
        await settle();
        expect(reads()).toBe(before + 2);
        release();
        await settleUntil(() => reads() === before + 3);
    });

    it("goes on after a read that never ends", async () => {
        await renderWith(["1"]);
        holdReads();
        const before = reads();
        vi.advanceTimersByTime(5_000);
        await settleUntil(() => reads() === before + 1);
        holdRead = null;
        venueOrders = ["2"];
        const now = Date.now.bind(Date);
        vi.spyOn(Date, "now").mockImplementation(() => now() + 8_000);
        vi.advanceTimersByTime(5_000);
        await settleUntil(() => ids().join() === "2");
    });

    it("reads nothing more once the panel is gone", async () => {
        await renderWith(["1"]);
        const release = holdReads();
        const before = reads();
        accountState.requestSync("orders");
        await settleUntil(() => reads() === before + 1);
        accountState.requestSync("orders");
        for (const component of mounted) unmount(component as never);
        mounted = [];
        release();
        await settle(400);
        expect(reads()).toBe(before + 1);
    });

    it("reads every page of the venue's list", async () => {
        await renderWith(rows(150));
        expect(skips).toEqual(["0", "90"]);
        expect(ids()).toEqual(rows(150));
    });

    it("reads Bitget's list once, which takes no page, and keeps it where an answer has none", async () => {
        const account = settings.accounts[0] as { exchange: string; keys: Record<string, string> };
        const before = { ...account };
        Object.assign(account, { exchange: "bitget", keys: { ...account.keys, passphrase: "test-passphrase" } });
        settings.apiProvider = "bitget";
        try {
            await renderWith(rows(100));
            expect(skips).toEqual(["0"]);

            mode = "malformed";
            vi.advanceTimersByTime(5_000);
            await settleUntil(() => reads() === 2);
            await settle();
            expect(ids()).toEqual(rows(100));
        } finally {
            Object.assign(account, before);
        }
    });
});

// The reads a new private login asks for run over REST while the socket is
// already delivering again, so an answer can be older than the store.
describe("a read does not undo what was pushed while it was under way", () => {
    let releases: Array<() => void> = [];
    let hold = "";

    beforeEach(() => {
        releases = [];
        hold = "";
        routeFetch();
        const base = appFetchMock.getMockImplementation()!;
        appFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
            const answer = await base(url, init);
            if (String(url) === hold) await new Promise<void>((resolve) => releases.push(resolve));
            return answer;
        });
    });

    async function render() {
        mounted.push(
            mount(PositionsSidebar, { target: host, props: { fetchEnabled: true } }) as never,
        );
        await settleUntil(() => open() === 1 && accountState.assets.length === 1);
    }

    /** Asks for the sync a login asks for and holds the answer of `url`. */
    async function syncHolding(url: string) {
        hold = url;
        accountState.requestSync();
        await settleUntil(() => releases.length === 1);
    }

    const symbols = () => accountState.positions.map((p) => p.symbol).sort();

    it("does not bring back a position closed meanwhile", async () => {
        await render();
        await syncHolding("/api/positions");

        accountState.updatePositionFromWs({ positionId: "id-BTCUSDT", event: "CLOSE" });
        releases[0]();
        await settle();

        expect(symbols()).toEqual([]);
    });

    it("keeps a position opened meanwhile", async () => {
        await render();
        await syncHolding("/api/positions");

        // The push asks for a further read; it stays held, so the assertion
        // sees what the first, older answer left behind.
        accountState.updatePositionFromWs({
            positionId: "id-ETHUSDT",
            symbol: "ETHUSDT",
            side: "LONG",
            qty: "1",
        });
        releases[0]();
        await settleUntil(() => releases.length === 2);

        expect(symbols()).toEqual(["BTCUSDT", "ETHUSDT"]);
    });

    it("keeps a balance pushed meanwhile", async () => {
        await render();
        await syncHolding("/api/account");

        accountState.updateBalanceFromWs({ coin: "USDT", available: "500" });
        releases[0]();
        await settle();

        expect(accountState.assets[0].available.toString()).toBe("500");
    });
});
