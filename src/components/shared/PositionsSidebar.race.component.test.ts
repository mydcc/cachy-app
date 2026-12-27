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
 * BUG-0412 — overlapping account reads race with last-wins and no ordering.
 *
 * The sidebar mounts twice (desktop + mobile, CSS-hidden still mounted),
 * each instance fetches on mount and on keys change into the same store,
 * and nothing sequences the responses: whichever lands last wins, even a
 * stale pre-write response landing after a fresh post-write one. Observed
 * live: a fresh ONE_WAY `/api/account` body in Network next to a Hedge
 * chip, five identical account POSTs within 1.25 s of reload.
 *
 * The control test proves the harness (deferred plumbing assigns values);
 * the race test pins the defect and must fail until reads are sequenced
 * or single-flighted.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { accountState } from "../../stores/account.svelte";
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
            // FEAT-0405 A5 — same reason as
            // PositionsSidebar.live-position.component.test.ts: the signer runs
            // the venue key-shape check client-side now, so one-character
            // placeholders are refused before dispatch.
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

vi.mock("../../services/exchange", () => ({ activeExchange: () => ({ capabilities: {}, supports: {} }) }));

vi.mock("../../lib/appAuth", () => ({ appFetch: vi.fn() }));
import { appFetch } from "../../lib/appAuth";
const appFetchMock = vi.mocked(appFetch);

async function stubComponent() {
    return { default: (await import("../../tests/helpers/EmptyStub.svelte")).default };
}
vi.mock("./ActiveAccountChip.svelte", stubComponent);
vi.mock("./PositionsList.svelte", stubComponent);
vi.mock("./AccountSummary.svelte", stubComponent);
vi.mock("./OpenOrdersList.svelte", stubComponent);
vi.mock("./OrderHistoryList.svelte", stubComponent);
vi.mock("./TpSlList.svelte", stubComponent);
vi.mock("./ClosePositionModal.svelte", stubComponent);
vi.mock("./ConfirmActionModal.svelte", stubComponent);
vi.mock("./AdjustMarginModal.svelte", stubComponent);
vi.mock("./AddToPositionModal.svelte", stubComponent);
vi.mock("./TpSlCreateModal.svelte", stubComponent);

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
import { accountEpoch } from "../../services/accountEpoch.svelte";
import { resetAccountFetchSingleflightForTest } from "../../services/accountFetchSingleflight";
import { createHash, webcrypto } from "node:crypto";

// happy-dom ships no `crypto.subtle`, and `signCachyRequest` refuses to run
// without it (browserSigning.ts — INSECURE_CONTEXT, ADR-0013 failure mode 3),
// so every signed request would be swallowed by the component's catch. Node's
// WebCrypto is the same API the browser exposes, so the component signs a real
// envelope here exactly as it does in production.
//
// Only the hash is computed in place. WebCrypto hashes on libuv's threadpool,
// so two reads could reach `appFetch` in the opposite order to the one they
// started in. The component ranks reads by start, the mocks below by arrival,
// and the race tests then called the newer read "stale" and failed at random.
const subtle = new Proxy(webcrypto.subtle, {
    get(target, prop) {
        if (prop === "digest") return hashInPlace;
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
    },
});
async function hashInPlace(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> {
    const hash = createHash(algorithm.replace("-", "")).update(data).digest();
    return new Uint8Array(hash).buffer;
}
Object.defineProperty(globalThis, "crypto", {
    value: {
        subtle,
        getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
        randomUUID: webcrypto.randomUUID.bind(webcrypto),
    },
    configurable: true,
});

type PendingAccount = { mode: string; resolve: (body: unknown) => void };
let pendingAccounts: PendingAccount[] = [];
let host: HTMLElement;
let mounted: unknown[] = [];

const accountBody = (positionMode: string) => ({
    success: true,
    data: { positionMode, available: "0", margin: "0", frozen: "0" },
});

function routeFetch(firstMode: string, restMode: string) {
    let calls = 0;
    pendingAccounts = [];
    appFetchMock.mockImplementation(async (url: string) => {
        if (String(url) === "/api/account") {
            const n = calls++;
            const mode = n === 0 ? firstMode : restMode;
            const json = await new Promise<unknown>((resolve) => {
                pendingAccounts.push({ mode, resolve });
            });
            return { ok: true, json: async () => json };
        }
        if (String(url) === "/api/positions") {
            return { ok: true, json: async () => ({ success: true, data: { positions: [] } }) };
        }
        return { ok: true, json: async () => ({ orders: [] }) };
    });
}

/**
 * Let the component's signed requests reach `appFetch`.
 *
 * Macrotasks, not just microtasks: signing resolves in place (see `subtle`
 * above), but the effects and timers that start the reads do not. A deferred
 * response cannot land however long this waits — the mock holds it open — so
 * the budget is an upper bound on the wait, not a race against one.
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
 * Yield macrotasks until `condition` holds — for the reads whose *number* is
 * what the test asserts on, not their timing.
 *
 * A fixed budget long enough on an idle machine is still short on a loaded
 * one. Waiting for the count itself removes the guess.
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

async function resolvePending(mode: string | null) {
    const matching = pendingAccounts.filter((p) => mode === null || p.mode === mode);
    pendingAccounts = pendingAccounts.filter((p) => mode !== null && p.mode !== mode);
    for (const p of matching) p.resolve(accountBody(p.mode));
    await settle();
}

async function mountSidebar() {
    const component = mount(PositionsSidebar, { target: host, props: {} });
    mounted.push(component);
    await settle();
}

beforeEach(() => {
    vi.clearAllMocks();
    accountState.reset();
    resetAccountFetchSingleflightForTest();
    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    for (const component of mounted) unmount(component as never);
    mounted = [];
    host.remove();
});

describe("BUG-0412 — overlapping account reads", () => {
    /**
     * Overlapping account reads, the oldest first. One mount starts two (from
     * `onMount` and from the key effect), and the sync request a third — each a
     * *different* single-flight key, so BUG-0423 cannot coalesce them. The
     * first carries the older answer. All three must be waiting before one is
     * answered, or the last would never be.
     */
    async function overlappingReads() {
        routeFetch("HEDGE", "ONE_WAY");
        await mountSidebar();
        accountState.requestSync();
        await settleUntil(() => pendingAccounts.length >= 3);
    }

    it("control: a fresh response landing last wins", async () => {
        await overlappingReads();

        // Stale first, fresh after: final state follows the last landing.
        await resolvePending("HEDGE");
        expect(accountState.positionMode).toBe("HEDGE");
        await resolvePending("ONE_WAY");
        expect(accountState.positionMode).toBe("ONE_WAY");
    });

    it("a stale response landing last must not overwrite a fresher one", async () => {
        await overlappingReads();

        // Fresh responses land first...
        await resolvePending("ONE_WAY");
        expect(accountState.positionMode).toBe("ONE_WAY");
        // ...then the stale first read lands last. It must lose.
        await resolvePending("HEDGE");
        expect(accountState.positionMode).toBe("ONE_WAY");
    });
});

/*
 * BUG-0421 — the same race, one panel over.
 *
 * `fetchPositions` guards itself with a `loadingPositions` flag, but that
 * flag is per component instance and the panel mounts twice. Two instances
 * hold two flags, neither sees the other's request, and the last response to
 * land wins — so a stale read can resurrect a position the trader has closed.
 */

type PendingPositions = { symbols: string[]; resolve: (body: unknown) => void };
let pendingPositions: PendingPositions[] = [];

const positionsBody = (symbols: string[]) => ({
    success: true,
    data: {
        positions: symbols.map((symbol) => ({
            symbol,
            positionId: `id-${symbol}`,
            side: "LONG",
            qty: "1",
            entryValue: "100",
            avgOpenPrice: "100",
            unrealizedPNL: "0",
            margin: "10",
            leverage: "10",
            marginMode: "ISOLATION",
        })),
    },
});

function routePositions(first: string[], rest: string[]) {
    let calls = 0;
    pendingPositions = [];
    appFetchMock.mockImplementation(async (url: string) => {
        if (String(url) === "/api/positions") {
            const n = calls++;
            const symbols = n === 0 ? first : rest;
            const json = await new Promise<unknown>((resolve) => {
                pendingPositions.push({ symbols, resolve });
            });
            return { ok: true, json: async () => json };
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

async function resolvePositions(match: (p: PendingPositions) => boolean) {
    const matching = pendingPositions.filter(match);
    pendingPositions = pendingPositions.filter((p) => !match(p));
    for (const p of matching) p.resolve(positionsBody(p.symbols));
    await settle();
}

describe("BUG-0421 — overlapping position reads", () => {
    it("a stale response must not resurrect a position that was closed", async () => {
        // First read still sees the open position; every later read sees it gone.
        routePositions(["BTCUSDT"], []);
        await mountSidebar();
        await mountSidebar();

        // The fresh read lands first: the position is closed.
        await resolvePositions((p) => p.symbols.length === 0);
        expect(accountState.positions.map((p) => p.symbol)).toEqual([]);

        // The stale read lands last. A closed position must stay closed.
        await resolvePositions((p) => p.symbols.length > 0);
        expect(accountState.positions.map((p) => p.symbol)).toEqual([]);

        // Each panel queued one more read behind its first; answer those too.
        await resolvePositions(() => true);
        expect(pendingPositions).toEqual([]);
    });
});

/*
 * BUG-0587 — `fetchPendingOrders` is the one store-writing read in this panel
 * that takes no ticket.
 *
 * `fetchPositions` guards itself with `positionsReadOrder.begin()` /
 * `mayApply()` (BUG-0421, directly above). This sibling hydrates the same store
 * and checks nothing, so a pending-orders response that lands after the trader
 * switched account is written into the new session's store. BUG-0565 stamped a
 * provenance mode on every write; nothing on this path consults it, so the
 * stamp is set and then ignored.
 */

type PendingOrders = { orders: unknown[]; resolve: (body: unknown) => void };
let pendingOrders: PendingOrders[] = [];

const orderBody = (orders: unknown[]) => ({ orders });

function routePendingOrders(orders: unknown[]) {
    pendingOrders = [];
    appFetchMock.mockImplementation(async (url: string) => {
        if (String(url).includes("/api/orders")) {
            const json = await new Promise<unknown>((resolve) => {
                pendingOrders.push({ orders, resolve });
            });
            return { ok: true, json: async () => json };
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
        return { ok: true, json: async () => ({ success: true, data: { positions: [] } }) };
    });
}

async function resolvePendingOrders() {
    const matching = pendingOrders;
    pendingOrders = [];
    for (const p of matching) p.resolve(orderBody(p.orders));
    await settle();
}

describe("BUG-0587 — a pending-orders read that lands after an account switch", () => {
    it("control: without a session rotation the live snapshot is applied", async () => {
        routePendingOrders([{ orderId: "o-1" }]);
        await mountSidebar();
        await settleUntil(() => pendingOrders.length >= 1);
        await resolvePendingOrders();

        expect(accountState.openOrders.length).toBe(1);
        expect(accountState.snapshotMode).toBe("live");
    });

    it("must not stamp a stale live snapshot over the session that replaced it", async () => {
        routePendingOrders([{ orderId: "stale-live-order" }]);
        await mountSidebar();
        await settleUntil(() => pendingOrders.length >= 1);

        // The trader switches account mid-flight, which rotates the session.
        accountEpoch.rotate("account-switch");

        // The response now belongs to the previous session. It must be dropped:
        // applying it would put the old account's resting orders under the new
        // one.
        //
        // Asserted on the list, not on `snapshotMode`: the panel's *account*
        // read is a different lane that resolves immediately here and stamps
        // the mode on its own, so the mode says nothing about this write. The
        // control above is what makes an empty list meaningful — without a
        // rotation the same response does land.
        await resolvePendingOrders();

        expect(accountState.openOrders.map((o) => o.orderId)).toEqual([]);
    });
});

/*
 * BUG-1035 — opening the Orders tab reads the orders again. The chart tells a
 * live grid's orders by their client id, so that read must not lose it.
 */
describe("BUG-1035 — the read of the Orders tab", () => {
    it("keeps the client id of a live grid's order, from the read and from a push during it", async () => {
        const order = { symbol: "BTCUSDT", side: "sell", type: "limit", price: "42000", amount: "2", filled: "0", status: "NEW", time: 1 };
        routePendingOrders([
            { ...order, orderId: "1", clientId: "grid:g1:s1:open" },
            { ...order, orderId: "2" },
        ]);
        await mountSidebar();
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settleUntil(() => pendingOrders.length >= 1);
        await settle();
        accountState.updateOrderFromWs({
            orderId: "2", clientId: "grid:g1:s2:open", orderStatus: "PART_FILLED", symbol: "BTCUSDT",
            side: "SELL", type: "LIMIT", price: "42000", qty: "2", dealAmount: "1",
        });
        await resolvePendingOrders();

        expect(accountState.openOrders.map((o) => [o.orderId, o.clientId, o.filled.toString()])).toEqual([
            ["1", "grid:g1:s1:open", "0"],
            ["2", "grid:g1:s2:open", "1"],
        ]);
    });

    it("does not bring back an order that was filled during the read", async () => {
        const order = {
            orderId: "1", symbol: "BTCUSDT", side: "sell", type: "limit",
            price: "42000", amount: "2", filled: "0", status: "NEW", time: 1,
        };
        routePendingOrders([order]);
        await mountSidebar();
        accountState.updateOrderFromWs({ orderId: "1", orderStatus: "NEW", symbol: "BTCUSDT", side: "SELL", price: "42000" });
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settle();
        accountState.updateOrderFromWs({ orderId: "1", orderStatus: "FILLED" });
        await resolvePendingOrders();

        expect(accountState.openOrders).toEqual([]);
    });

    it.each(["answers", "fails"])("is over once the venue %s", async (outcome) => {
        const begin = vi.spyOn(accountState, "beginOrdersRead");
        appFetchMock.mockImplementation((async (url: string) => {
            if (outcome === "fails" && String(url).includes("/api/orders")) throw new Error("offline");
            return { ok: true, json: async () => ({ orders: [] }) };
        }) as never);
        await mountSidebar();
        host.querySelector<HTMLElement>('[data-testid="tab-orders"]')!.click();
        await settle();
        const reads = begin.mock.results.map((result) => result.value as { pushes: unknown[] });
        begin.mockRestore();
        expect(reads.length).toBeGreaterThan(0);

        accountState.updateOrderFromWs({ orderId: "1", orderStatus: "NEW", symbol: "BTCUSDT" });
        expect(reads.flatMap((read) => read.pushes)).toEqual([]);
    });

    it("runs on any tab when messages may have been missed", async () => {
        const readsOf = (path: string) => appFetchMock.mock.calls.filter(([url]) => String(url).includes(path)).length;
        const reads = () => readsOf("/api/orders");
        appFetchMock.mockImplementation((async () => ({ ok: true, json: async () => ({ orders: [] }) })) as never);
        await mountSidebar();
        await settleUntil(() => reads() > 0);
        await settle(400);
        const before = reads();

        // After a login only the orders: a venue that keeps closing the stream
        // must not set off the account and position reads each time.
        const others = readsOf("/api/account") + readsOf("/api/positions");
        accountState.requestSync("orders");
        await settleUntil(() => reads() > before);
        await settle(400);
        expect(reads()).toBe(before + 1);
        expect(readsOf("/api/account") + readsOf("/api/positions")).toBe(others);

        accountState.requestSync("all");
        await settleUntil(() => reads() > before + 1 && readsOf("/api/account") + readsOf("/api/positions") > others);
        await settle(400);
        expect(reads()).toBe(before + 2);
        expect(readsOf("/api/account") + readsOf("/api/positions")).toBeGreaterThan(others);
    });
});
