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
 * FEAT-0370 — the three Bitunix sync endpoints (history, pending, orders)
 * are independent, so they must be dispatched concurrently and a transient
 * failure of a non-critical endpoint must not discard valid history trades.
 */

import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from "vitest";
import { Decimal } from "decimal.js";

const appFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/appAuth", () => ({ appFetch: appFetchMock }));

// The account is resolved for real (BUG-1050); only the keys are made up.
vi.mock("../stores/settings/accounts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../stores/settings/accounts")>()),
    keysForActiveAccount: () => ({ key: "test-key", secret: "test-secret" }),
}));
vi.mock("../stores/settings.svelte", () => ({
    settingsState: {
        entitlement: { isPro: true },
        accounts: [],
        activeAccountId: "acct-active",
        apiProvider: "bitunix",
    },
}));

const journalSetMock = vi.hoisted(() => vi.fn());
const journalApplySyncDiffMock = vi.hoisted(() => vi.fn());
const journalFlushMock = vi.hoisted(() => vi.fn(async () => true));
const journalEntriesMock = vi.hoisted(() => ({ current: [] as unknown[] }));
const journalBeyondLimitMock = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("../stores/journal.svelte", () => ({
    journalState: {
        get entries() {
            return journalEntriesMock.current;
        },
        allStoredEntries: () => [
            ...journalBeyondLimitMock.current,
            ...journalEntriesMock.current,
        ],
        allStoredTradeIds: () => {
            const ids = new Set<string>();
            for (const item of [...journalBeyondLimitMock.current, ...journalEntriesMock.current]) {
                const rec = item as { tradeId?: unknown; venuePositionId?: unknown; id?: unknown } | null;
                if (!rec) continue;
                if (typeof rec.tradeId === "string" && rec.tradeId) ids.add(rec.tradeId);
                if (typeof rec.venuePositionId === "string" && rec.venuePositionId) ids.add(rec.venuePositionId);
                if (typeof rec.id === "string" && rec.id) ids.add(rec.id);
            }
            return ids;
        },
        set: journalSetMock,
        applySyncDiff: (diff: {
            upserts: ReadonlyArray<{ id: string | number; date: string }>;
            deleteIds?: ReadonlyArray<string | number>;
            sortByDateDesc?: boolean;
        }) => {
            const res = journalApplySyncDiffMock(diff);
            if (res === false) return false;
            const deleteSet = new Set((diff.deleteIds ?? []).map(String));
            const upsertIds = new Set(diff.upserts.map((u) => String(u.id)));
            const next = (journalEntriesMock.current as Array<{ id: string | number; date: string }>).filter(
                (e) => !deleteSet.has(String(e.id)) && !upsertIds.has(String(e.id)),
            );
            // Like the store: one row per id, the last write wins.
            next.push(...new Map(diff.upserts.map((u) => [String(u.id), u])).values());
            if (diff.sortByDateDesc) {
                next.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
            }
            journalEntriesMock.current = next;
            return true;
        },
        flush: journalFlushMock,
    },
}));

// FEAT-0879 review 2, N3 — the live grids the sync sees; none unless a test sets them.
const gridStoreMock = vi.hoisted(() => ({ grids: [] as unknown[], states: {} as Record<string, unknown> }));
vi.mock("./alertEngine/gridStore", () => ({
    readGrids: () => gridStoreMock.grids,
    readGridStates: () => gridStoreMock.states,
}));

const uiMocks = vi.hoisted(() => ({
    update: vi.fn(),
    setSyncProgress: vi.fn(),
    showError: vi.fn(),
    showFeedback: vi.fn(),
}));
vi.mock("../stores/ui.svelte", () => ({ uiState: uiMocks }));

const epochMock = vi.hoisted(() => ({ current: true }));
vi.mock("./accountEpoch.svelte", () => ({
    accountEpoch: {
        current: () => ({}),
        isCurrent: () => epochMock.current,
    },
}));

vi.mock("./apiService", () => ({
    apiService: { fetchBitunixKlines: vi.fn(async () => []) },
}));

const translateMock = vi.hoisted(() => vi.fn((key: string, _options?: { values?: Record<string, unknown> }) => key));
vi.mock("../locales/i18n", () => ({
    _: {
        subscribe: (run: (value: typeof translateMock) => void) => {
            run(translateMock);
            return () => {};
        },
    },
}));

vi.mock("./trackingService", () => ({ trackCustomEvent: vi.fn() }));
vi.mock("../lib/calculator", () => ({
    calculator: { calculateATR: () => undefined },
}));
vi.mock("./feeRateService", () => ({
    refreshDerivedFeeRates: vi.fn(async () => null),
}));

import { syncService } from "./syncService";
import { settingsState } from "../stores/settings.svelte";
import { rmsService } from "./rmsService";
import { riskState } from "../stores/riskLimits.svelte";
import { getLeakageData } from "../lib/calculators/stats";
import type { JournalEntry } from "../stores/types";
import { CONSTANTS } from "../lib/constants";

// The day's limit is read against the clock: a run across midnight UTC would
// put the fixtures' close times on the day before.
const NOON = Date.parse("2026-12-27T12:00:00.000Z");
vi.useFakeTimers({ toFake: ["Date"], now: NOON });
beforeEach(() => {
    vi.setSystemTime(NOON);
});
afterAll(() => {
    vi.useRealTimers();
});

function okResponse(body: unknown) {
    return { ok: true, json: async () => body };
}

function historyPosition() {
    const now = Date.now();
    return {
        positionId: "POS-1",
        symbol: "BTCUSDT",
        side: "Buy",
        ctime: now - 3_600_000,
        mtime: now,
        entryPrice: "50000",
        closePrice: "51000",
        leverage: "10",
        realizedPNL: "100",
        funding: "0",
        fee: "1",
        maxQty: "0.1",
    };
}

function lastJournalWrite(): unknown[] {
    expect(journalApplySyncDiffMock).toHaveBeenCalled();
    expect(journalSetMock).not.toHaveBeenCalled();
    return journalEntriesMock.current;
}

beforeEach(() => {
    vi.clearAllMocks();
    journalEntriesMock.current = [];
    syncService._syncLock = false;
});

describe("syncBitunixPositions — concurrent dispatch", () => {
    it("dispatches history, pending and orders requests before any of them resolves", async () => {
        const dispatched: Array<[string, (value: unknown) => void]> = [];
        appFetchMock.mockImplementation(
            (url: string) =>
                new Promise((resolve) => {
                    dispatched.push([url, resolve]);
                }),
        );

        const done = syncService.syncBitunixPositions();

        // Since FEAT-0405 each request is signed before it is dispatched, and
        // signing resolves on a real macrotask. Yield until all have
        // landed rather than guessing how many hops that takes; the property
        // under test is unchanged, because sequential code would still stop
        // after the first dispatch and wait for its response.
        for (let attempt = 0; attempt < 50 && dispatched.length < 4; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }

        // The order lists are walked apart (BUG-1049).
        expect(dispatched.map(([url]) => url).sort()).toEqual([
            "/api/sync/orders",
            "/api/sync/orders",
            "/api/sync/positions-history",
            "/api/sync/positions-pending",
        ]);

        for (const [, resolve] of dispatched) resolve(okResponse({ data: [] }));
        await done;
        expect(syncService._syncLock).toBe(false);
    });
});

describe("syncBitunixPositions — partial failure tolerance", () => {
    it("still imports history trades when the pending endpoint fails", async () => {
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-pending") return { ok: false };
            if (url === "/api/sync/orders") return okResponse({ data: [] });
            return okResponse({ data: [historyPosition()] });
        });

        await syncService.syncBitunixPositions();

        const written = lastJournalWrite();
        expect(written.some((e) => (e as { tradeId: string }).tradeId === "POS-1")).toBe(true);
        // The sync is honestly reported as incomplete instead of a full success.
        expect(uiMocks.showError).toHaveBeenCalledWith("apiErrors.syncIncomplete");
    });

    it("still imports history trades when the orders endpoint fails", async () => {
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/orders") return { ok: false };
            if (url === "/api/sync/positions-pending") return okResponse({ data: [] });
            return okResponse({ data: [historyPosition()] });
        });

        await syncService.syncBitunixPositions();

        const written = lastJournalWrite();
        expect(written.some((e) => (e as { tradeId: string }).tradeId === "POS-1")).toBe(true);
        expect(uiMocks.showError).toHaveBeenCalledWith("apiErrors.syncOrdersIncomplete");
    });

    describe("one of the order lists (BUG-1049)", () => {
        const position = historyPosition();
        const stop = { orderId: "SL-1", positionId: "POS-1", symbol: "BTCUSDT", side: "BUY", status: "FILLED", slPrice: "49000", ctime: position.ctime - 60_000, mtime: position.ctime };
        type Page = { ok: boolean; json?: () => Promise<unknown> };
        /** The trade list holds the stop; `tpsl` answers the calls of its own list in turn, then with nothing older. */
        const syncWith = async (tpsl: Page[] = [], closed: Record<string, unknown> = position) => {
            const bodies: Array<{ source: string; endTime?: number }> = [];
            const pages = [...tpsl];
            appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
                if (url === "/api/sync/positions-history") return okResponse({ data: [closed] });
                if (url !== "/api/sync/orders") return okResponse({ data: [] });
                const body = JSON.parse(init.body) as { source: string; endTime?: number };
                bodies.push(body);
                if (body.source === "tpsl") return pages.shift() ?? okResponse({ data: [], nextEndTime: null });
                if (body.source === "trade" && (body.endTime ?? Infinity) >= stop.ctime) {
                    return okResponse({ data: [stop], nextEndTime: stop.ctime });
                }
                return okResponse({ data: [], nextEndTime: null });
            });
            await syncService.syncBitunixPositions();
            const [entry] = lastJournalWrite() as Array<{ tradeId: string; stopLossPrice: { toString(): string } }>;
            expect(entry.tradeId).toBe("POS-1");
            return { stop: entry.stopLossPrice.toString(), bodies };
        };
        const listNames = () =>
            translateMock.mock.calls.filter(([key]) => key === "apiErrors.syncOrdersIncomplete").map(([, options]) => options?.values?.lists);

        it("names a position whose size is missing, keeping its stop without an R (BUG-1045)", async () => {
            const { maxQty: _absent, ...unsized } = position;

            const { stop: price } = await syncWith([], unsized);

            expect(price).toBe("49000");
            const [entry] = journalEntriesMock.current as JournalEntry[];
            expect([String(entry.riskAmount), String(entry.totalRR)]).toEqual(["0", "0"]);
            expect(translateMock).toHaveBeenCalledWith("apiErrors.syncSizeUnknown", { values: { symbols: "BTCUSDT" } });
            expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncSizeUnknown");
        });

        it("is read to its end, each on its own, and nothing is reported", async () => {
            const { stop: price, bodies } = await syncWith();
            expect(price).toBe("49000");
            expect(bodies.filter(({ source }) => source === "trade").map(({ endTime }) => endTime)).toEqual([undefined, stop.ctime + 1, stop.ctime, stop.ctime - 1]);
            expect(bodies.filter(({ source }) => source !== "trade").map(({ endTime }) => endTime)).toEqual([undefined]);
            expect(uiMocks.showError).not.toHaveBeenCalled();
        });

        it("is named when it fails, and the entry order's stop still counts", async () => {
            const { stop: price } = await syncWith([{ ok: false }]);
            expect(price).toBe("49000");
            expect(listNames()).toEqual(["apiErrors.syncOrderLists.tpsl"]);
            expect(uiMocks.showError).toHaveBeenCalledWith("apiErrors.syncOrdersIncomplete");
        });

        it("is named beside the others that fail", async () => {
            appFetchMock.mockImplementation(async (url: string) =>
                url === "/api/sync/orders" ? { ok: false } : okResponse({ data: url === "/api/sync/positions-history" ? [position] : [] }),
            );
            await syncService.syncBitunixPositions();
            expect(listNames()).toEqual(["apiErrors.syncOrderLists.trade, apiErrors.syncOrderLists.tpsl"]);
        });

        it.each([
            ["is read to its end", null, "49000"],
            ["ends before the order was created", stop.ctime + 1, "0"],
        ])("takes an order that names no position only where the trade list %s", async (_case, endsAt, expected) => {
            const { positionId: _unnamed, ...alike } = stop;
            const row = { ...alike, price: position.entryPrice };
            appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
                if (url === "/api/sync/positions-history") return okResponse({ data: [position] });
                if (url !== "/api/sync/orders") return okResponse({ data: [] });
                const { source, endTime } = JSON.parse(init.body) as { source: string; endTime?: number };
                if (source !== "trade") return okResponse({ data: [], nextEndTime: null });
                // Where the list breaks off, the second page fails.
                if (endsAt !== null) return endTime === undefined ? okResponse({ data: [row], nextEndTime: endsAt }) : { ok: false };
                if ((endTime ?? Infinity) >= row.ctime) return okResponse({ data: [row], nextEndTime: row.ctime });
                return okResponse({ data: [], nextEndTime: null });
            });
            await syncService.syncBitunixPositions();
            const [entry] = lastJournalWrite() as Array<{ stopLossPrice: unknown }>;
            expect(String(entry.stopLossPrice)).toBe(expected);
        });

        it("keeps an alike order's stop and names the failed list when tpsl fails", async () => {
            const { positionId: _unnamed, ...alike } = stop;
            const row = { ...alike, price: position.entryPrice };
            appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
                if (url === "/api/sync/positions-history") return okResponse({ data: [position] });
                if (url !== "/api/sync/orders") return okResponse({ data: [] });
                const { source, endTime } = JSON.parse(init.body) as { source: string; endTime?: number };
                if (source === "tpsl") return { ok: false };
                if (source !== "trade") return okResponse({ data: [], nextEndTime: null });
                if ((endTime ?? Infinity) >= row.ctime) return okResponse({ data: [row], nextEndTime: row.ctime });
                return okResponse({ data: [], nextEndTime: null });
            });
            await syncService.syncBitunixPositions();
            const [entry] = lastJournalWrite() as Array<{ stopLossPrice: unknown }>;
            expect(String(entry.stopLossPrice)).toBe("49000");
            expect(listNames()).toEqual(["apiErrors.syncOrderLists.tpsl"]);
        });

        it("tells the trader when an entry order's stop cannot be assigned", async () => {
            const { slPrice: _unreadable, ...unreadable } = stop;
            appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
                if (url === "/api/sync/positions-history") return okResponse({ data: [position] });
                if (url !== "/api/sync/orders") return okResponse({ data: [] });
                const { source, endTime } = JSON.parse(init.body) as { source: string; endTime?: number };
                if (source !== "trade") return okResponse({ data: [], nextEndTime: null });
                if ((endTime ?? Infinity) >= unreadable.ctime) return okResponse({ data: [{ ...unreadable, slPrice: "not-a-price" }], nextEndTime: unreadable.ctime });
                return okResponse({ data: [], nextEndTime: null });
            });
            await syncService.syncBitunixPositions();
            expect(uiMocks.showError).toHaveBeenCalledWith(expect.stringContaining("apiErrors.syncEntryStopUnknown"));
        });

        it.each<[string, Record<string, unknown>]>([
            ["a resting stop of the same symbol", { type: "STOP_MARKET", stopPrice: "49000", createTime: position.ctime - 60_000 }],
            ["a take-profit", { type: "TAKE_PROFIT_MARKET", stopPrice: "52000", createTime: position.ctime - 60_000 }],
            ["another position's entry order", { ...stop, positionId: "POS-9" }],
        ])("never takes %s for the stop", async (_case, row) => {
            appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
                if (url === "/api/sync/positions-history") return okResponse({ data: [position] });
                if (url !== "/api/sync/orders") return okResponse({ data: [] });
                const { endTime } = JSON.parse(init.body) as { endTime?: number };
                return okResponse(endTime === undefined ? { data: [row], nextEndTime: position.ctime - 60_000 } : { data: [], nextEndTime: null });
            });
            await syncService.syncBitunixPositions();
            const [entry] = lastJournalWrite() as Array<{ stopLossPrice: unknown; riskAmount: unknown; totalRR: unknown }>;
            expect([entry.stopLossPrice, entry.riskAmount, entry.totalRR].map(String)).toEqual(["0", "0", "0"]);
        });
    });

    it("aborts without touching the journal when the history endpoint fails", async () => {
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") return { ok: false };
            return okResponse({ data: [] });
        });

        await syncService.syncBitunixPositions();

        expect(journalSetMock).not.toHaveBeenCalled();
        expect(syncService._syncLock).toBe(false);
    });
});

describe("FEAT-0879 review #8 — a live grid's position is not imported a second time", () => {
    const gridEntry = (venuePositionId: string) => ({
        id: "live:o-1:0.1",
        origin: "bot",
        botId: "g-1",
        isManual: true,
        status: "Won",
        exitOrigin: "bot",
        totalNetProfit: "99",
        symbol: "BTCUSDT",
        date: new Date().toISOString(),
        venuePositionId,
    });

    it("skips a closed position the live grid already journalled fill by fill", async () => {
        journalEntriesMock.current = [gridEntry("POS-1")];
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") return okResponse({ data: [historyPosition()] });
            return okResponse({ data: [] });
        });

        await syncService.syncBitunixPositions();

        const imported = journalApplySyncDiffMock.mock.calls.flatMap(
            ([diff]) => (diff as { upserts: Array<{ tradeId?: string }> }).upserts,
        );
        // Counted twice, the day's loss would stop the trader at half the limit.
        expect(imported.some((e) => e.tradeId === "POS-1")).toBe(false);
    });

    it("skips an open position a live grid holds", async () => {
        journalEntriesMock.current = [gridEntry("POS-2")];
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-pending") {
                return okResponse({
                    data: [{ positionId: "POS-2", symbol: "BTCUSDT", side: "LONG", qty: "0.1", avgOpenPrice: "50000", ctime: Date.now() }],
                });
            }
            return okResponse({ data: [] });
        });

        await syncService.syncBitunixPositions();

        const imported = journalApplySyncDiffMock.mock.calls.flatMap(
            ([diff]) => (diff as { upserts: Array<{ tradeId?: string }> }).upserts,
        );
        expect(imported.some((e) => e.tradeId === "POS-2")).toBe(false);
    });

    it("skips an open position on a side a running live grid holds, before any entry names it (N3)", async () => {
        // The grid's first fill was journalled before the venue named the
        // position, so no entry carries its id yet.
        journalEntriesMock.current = [];
        gridStoreMock.grids = [{ id: "g-1", symbol: "BTCUSDT", side: "long", consequence_level: "send" }];
        gridStoreMock.states = { "g-1": { status: "active", liveAccountId: "acct-active" } };
        const pending = (positionId: string, side: string) => ({
            positionId,
            symbol: "BTCUSDT",
            side,
            qty: "0.1",
            avgOpenPrice: "50000",
            ctime: Date.now(),
        });
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-pending") {
                return okResponse({ data: [pending("POS-3", "LONG"), pending("POS-4", "SHORT")] });
            }
            return okResponse({ data: [] });
        });

        try {
            await syncService.syncBitunixPositions();
        } finally {
            gridStoreMock.grids = [];
            gridStoreMock.states = {};
        }

        const imported = journalApplySyncDiffMock.mock.calls.flatMap(
            ([diff]) => (diff as { upserts: Array<{ tradeId?: string }> }).upserts,
        );
        expect(imported.some((e) => e.tradeId === "POS-3")).toBe(false);
        // The short side is the trader's own: it is imported as before.
        expect(imported.some((e) => e.tradeId === "POS-4")).toBe(true);
    });
});


describe("FEAT-0879 review 3 R13 — a grid's round trip the position id never reached", () => {
    const row = (over: Record<string, unknown> = {}) => ({
        id: "live:o-2:0.1",
        origin: "bot",
        botId: "g-1",
        isManual: true,
        isPaper: false,
        provider: "bitunix",
        accountId: "acct-active",
        status: "Won",
        exitOrigin: "bot",
        totalNetProfit: "99",
        symbol: "BTCUSDT",
        tradeType: "long",
        date: new Date(Date.now() - 1_800_000).toISOString(),
        entryDate: new Date(Date.now() - 1_800_000).toISOString(),
        ...over,
    });

    async function imported(entry: Record<string, unknown>) {
        journalEntriesMock.current = [entry];
        journalApplySyncDiffMock.mockClear();
        journalSetMock.mockClear();
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") return okResponse({ data: [historyPosition()] });
            return okResponse({ data: [] });
        });
        await syncService.syncBitunixPositions();
        return journalApplySyncDiffMock.mock.calls
            .flatMap(([diff]) => (diff as { upserts: Array<{ tradeId?: string }> }).upserts)
            .some((e) => e.tradeId === "POS-1");
    }

    it("skips a position whose lifetime covers a live grid fill on its side", async () => {
        // Opened and closed inside a socket gap: no row learned the position's id.
        expect(await imported(row())).toBe(false);
    });

    it.each([
        ["another side", { tradeType: "short" }],
        ["another account", { accountId: "acct-other" }],
        ["a fill outside the position's lifetime", { entryDate: new Date(Date.now() - 7_200_000).toISOString(), date: new Date(Date.now() - 7_200_000).toISOString() }],
        ["a paper row", { isPaper: true }],
        ["a manual row", { botId: undefined, origin: "manual" }],
    ])("imports it when the only row is of %s", async (_label, over) => {
        expect(await imported(row(over))).toBe(true);
    });

    it("dates the journal once per sync, not once per history position", async () => {
        // 200 bot rows on the same side whose dates fall outside every position,
        // so each position dates all of them.
        const long = new Date(Date.now() - 365 * 24 * 3_600_000).toISOString();
        journalEntriesMock.current = Array.from({ length: 200 }, (_, i) =>
            row({ id: `live:o-${i}:0.1`, entryDate: long }),
        );
        const history = Array.from({ length: 100 }, (_, i) => ({ ...historyPosition(), positionId: `H-${i}` }));
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") return okResponse({ data: history });
            return okResponse({ data: [] });
        });

        const parse = vi.spyOn(Date, "parse");
        try {
            await syncService.syncBitunixPositions();
            // One pass over the rows dates them; matching parses nothing.
            expect(parse.mock.calls.length).toBeLessThan(1_000);
        } finally {
            parse.mockRestore();
        }
    });
});

describe("BUG-0956 — syncService deduplicates beyondLimit tradeIds and bot venuePositionIds", () => {
    beforeEach(() => {
        journalEntriesMock.current = [];
        journalBeyondLimitMock.current = [];
        journalSetMock.mockClear();
        appFetchMock.mockReset();
    });

    it("does not re-import history positions whose tradeId or venuePositionId only exists in beyondLimit", async () => {
        journalBeyondLimitMock.current = [
            { id: "old-1", tradeId: "HIST-100", symbol: "BTCUSDT", tradeType: "long", status: "Won" },
            { id: "live:o-1:0.1", venuePositionId: "BOT-POS-200", symbol: "ETHUSDT", tradeType: "long", status: "Won" },
        ];
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") {
                return okResponse({
                    data: [
                        {
                            positionId: "HIST-100",
                            symbol: "BTCUSDT",
                            side: "BUY",
                            entryPrice: "50000",
                            closePrice: "51000",
                            realizedPNL: "100",
                            fee: "0",
                            qty: "0.1",
                            ctime: String(Date.now() - 10 * 86_400_000),
                            mtime: String(Date.now() - 10 * 86_400_000),
                        },
                        {
                            positionId: "BOT-POS-200",
                            symbol: "ETHUSDT",
                            side: "BUY",
                            entryPrice: "3000",
                            closePrice: "3100",
                            realizedPNL: "50",
                            fee: "0",
                            qty: "1",
                            ctime: String(Date.now() - 10 * 86_400_000),
                            mtime: String(Date.now() - 10 * 86_400_000),
                        },
                    ],
                });
            }
            return okResponse({ data: [] });
        });

        await syncService.syncBitunixPositions();

        const importedIds = journalApplySyncDiffMock.mock.calls
            .flatMap(([diff]) => (diff as { upserts: Array<{ tradeId?: string }> }).upserts)
            .map((e) => e.tradeId);
        expect(importedIds).not.toContain("HIST-100");
        expect(importedIds).not.toContain("BOT-POS-200");
    });

    it("does not call recordHistorySync() when applySyncDiff refuses the write (FEAT-0964)", async () => {
        const recordSpy = vi.spyOn(riskState, "recordHistorySync");
        journalApplySyncDiffMock.mockReturnValueOnce(false);
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-history") return okResponse({ data: [historyPosition()] });
            return okResponse({ data: [] });
        });

        await syncService.syncBitunixPositions();

        expect(journalApplySyncDiffMock).toHaveBeenCalledTimes(1);
        expect(journalSetMock).not.toHaveBeenCalled();
        expect(recordSpy).not.toHaveBeenCalled();
    });
});

describe("BUG-1047 — a position synced while open is closed by a later sync", () => {
    type Entry = Record<string, unknown> & { id: string; tradeId?: string; status: string };
    type Answer = unknown[] | "down";
    const opened = Date.now() - 3_600_000;
    const pendingPos = (over: Record<string, unknown> = {}) => ({
        positionId: "POS-1",
        symbol: "BTCUSDT",
        side: "BUY",
        qty: "0.1",
        entryPrice: "50000",
        unrealizedPNL: "3",
        ctime: opened,
        ...over,
    });
    const closedPos = (over: Record<string, unknown> = {}) => ({
        ...historyPosition(),
        ctime: opened,
        realizedPNL: "-20",
        fee: "0",
        ...over,
    });
    let recordSpy: ReturnType<typeof vi.spyOn>;
    let asked: string[];

    /** One sync against the venue as described; `single` answers a read by position id. */
    async function sync(venue: { pending?: Answer; history?: unknown[]; single?: Answer }): Promise<void> {
        const reply = (answer: Answer) => (answer === "down" ? { ok: false } : okResponse({ data: answer }));
        appFetchMock.mockImplementation(async (url: string, init?: { body?: unknown }) => {
            if (url === "/api/sync/positions-pending") return reply(venue.pending ?? []);
            if (url.startsWith("/api/tpsl")) return okResponse({ rows: [] });
            if (url !== "/api/sync/positions-history") return okResponse({ data: [] });
            const { positionId } = JSON.parse(String(init?.body)) as { positionId?: string };
            if (positionId === undefined) return reply(venue.history ?? []);
            asked.push(positionId);
            return reply(venue.single ?? []);
        });
        await syncService.syncBitunixPositions();
    }
    const journal = () => journalEntriesMock.current as Entry[];
    const only = () => {
        expect(journal()).toHaveLength(1);
        return journal()[0];
    };

    beforeEach(() => {
        journalBeyondLimitMock.current = [];
        asked = [];
        recordSpy = vi.spyOn(riskState, "recordHistorySync");
    });

    it("books and marks the account whose keys were read, not the stored one of the other venue (BUG-1050)", async () => {
        const settings = settingsState as unknown as { accounts: unknown[]; activeAccountId: string };
        const account = (id: string, exchange: string) => ({ id, exchange, name: id, keys: { key: "k", secret: "s" } });
        settings.accounts = [account("bg-1", "bitget"), account("bx-1", "bitunix")];
        settings.activeAccountId = "bg-1";
        riskState.setDailyLossScope("perAccount");
        try {
            await sync({ history: [closedPos()] });

            expect(only()).toMatchObject({ accountId: "bx-1", status: "Lost" });
            expect(recordSpy).toHaveBeenLastCalledWith("bx-1");
            const day = rmsService.assessDailyLoss();
            expect(day).toMatchObject({ complete: true, cause: null });
            expect(day.loss.toString()).toBe("-20");
        } finally {
            riskState.setDailyLossScope("all");
            settings.accounts = [];
            settings.activeAccountId = "acct-active";
        }
    });

    it("books the loss on the next sync, in the same entry, and the day counts it", async () => {
        await sync({ pending: [pendingPos()] });
        const id = only().id;
        expect(only().status).toBe("Open");

        await sync({ history: [closedPos()] });

        expect(only()).toMatchObject({ id, tradeId: "POS-1", status: "Lost", accountId: "acct-active" });
        expect(String(only().totalNetProfit)).toBe("-20");
        const day = rmsService.assessDailyLoss();
        expect(day).toMatchObject({ complete: true, cause: null });
        expect(day.loss.toString()).toBe("-20");
    });

    const hinted = () =>
        translateMock.mock.calls
            .filter(([key]) => String(key).startsWith("apiErrors.syncStopMoved"))
            .map(([, options]) => options?.values?.symbols);

    it.each([
        ["stored", () => {}, "apiErrors.syncStopMovedToNotes"],
        ["not stored", () => journalFlushMock.mockResolvedValueOnce(false), "journal.saveError apiErrors.syncStopMovedUnsaved"],
    ])("moves an open entry's stop to the notes and names the symbol, %s (BUG-1045)", async (_case, arrange, message) => {
        await sync({ pending: [pendingPos(), pendingPos({ positionId: "POS-2" })] });
        for (const e of journal()) Object.assign(e, { stopLossPrice: "95" });
        translateMock.mockClear();
        arrange();

        await sync({ history: [closedPos(), closedPos({ positionId: "POS-2" })] });

        for (const e of journal()) {
            expect(String(e.stopLossPrice)).toBe("0");
            expect(e.notes).toContain("journal.stopBeforeClose");
        }
        expect(translateMock).toHaveBeenCalledWith("journal.stopBeforeClose", { values: { stop: "95" } });
        expect(hinted()).toEqual(["BTCUSDT"]);
        expect(uiMocks.showError).toHaveBeenLastCalledWith(message);
    });

    it("keeps what the trader entered, and replaces only the note the sync wrote", async () => {
        await sync({ pending: [pendingPos(), pendingPos({ positionId: "POS-2", symbol: "ETHUSDT" })] });
        const theirs = { notes: "my reason", tags: ["breakout"], screenshot: "https://img.example/1.png", timeframe: "4h" };
        Object.assign(journal().find((e) => e.tradeId === "POS-1")!, theirs);

        await sync({ history: [closedPos(), closedPos({ positionId: "POS-2", symbol: "ETHUSDT" })] });

        expect(journal().find((e) => e.tradeId === "POS-1")).toMatchObject({ status: "Lost", ...theirs });
        expect(journal().find((e) => e.tradeId === "POS-2")?.notes).toContain("Synced Position");
    });

    it("matches records without a position id by symbol and opening time", async () => {
        await sync({ pending: [pendingPos({ positionId: undefined })] });
        await sync({
            history: [
                closedPos({ positionId: undefined }),
                closedPos({ positionId: undefined, ctime: opened - 60_000, realizedPNL: "5" }),
            ],
        });

        expect(journal().map((e) => [e.status, String(e.totalNetProfit)]).sort()).toEqual([
            ["Lost", "-20"],
            ["Won", "5"],
        ]);
    });

    it("reads a position by its id when the history page no longer lists it", async () => {
        await sync({ pending: [pendingPos()] });
        await sync({ history: [], single: [closedPos()] });

        expect(asked).toEqual(["POS-1"]);
        expect(only()).toMatchObject({ status: "Lost", unresolvedSince: undefined });
    });

    it.each<[string, Answer]>([
        ["nothing", []],
        ["an error", "down"],
        ["another position", [closedPos({ positionId: "POS-9" })]],
    ])("marks the entry and keeps it when the venue answers with %s", async (_case, single) => {
        await sync({ pending: [pendingPos()] });
        await sync({ single, pending: [pendingPos({ positionId: "POS-2", symbol: "ETHUSDT" })] });

        const entry = journal().find((e) => e.tradeId === "POS-1")!;
        expect(entry.status).toBe("Open");
        expect(Date.parse(String(entry.unresolvedSince))).toBeGreaterThan(opened);
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: false, cause: "unresolved-position" });
        // A read that failed is named too: the venue gave no answer at all.
        const incomplete = single === "down" ? " apiErrors.syncIncomplete" : "";
        expect(uiMocks.showError).toHaveBeenLastCalledWith(`apiErrors.syncUnresolved${incomplete}`);

        const since = entry.unresolvedSince;
        await sync({ single: [] , pending: [pendingPos({ positionId: "POS-2", symbol: "ETHUSDT" })] });
        expect(journal().find((e) => e.tradeId === "POS-1")!.unresolvedSince).toBe(since);
    });

    it("resolves a marked entry once the venue names its result, or lists it again", async () => {
        const marked = async () => {
            journalEntriesMock.current = [];
            await sync({ pending: [pendingPos()] });
            await sync({});
            expect(only().unresolvedSince).toBeDefined();
        };
        await marked();
        await sync({ history: [closedPos()] });
        expect(only()).toMatchObject({ status: "Lost", unresolvedSince: undefined });

        await marked();
        await sync({ pending: [pendingPos()] });
        expect(only()).toMatchObject({ status: "Open", unresolvedSince: undefined });
    });

    it("closes and deletes nothing, and is not complete, when the open positions cannot be read", async () => {
        await sync({ pending: [pendingPos(), pendingPos({ positionId: "POS-2", symbol: "ETHUSDT" })] });
        recordSpy.mockClear();

        await sync({ pending: "down", history: [closedPos(), closedPos({ positionId: "NEW", symbol: "SOLUSDT" })] });

        expect(journal().map((e) => [e.tradeId, e.status, e.unresolvedSince]).sort()).toEqual([
            ["NEW", "Lost", undefined],
            ["POS-1", "Open", undefined],
            ["POS-2", "Open", undefined],
        ]);
        expect(asked).toEqual([]);
        expect(recordSpy).not.toHaveBeenCalled();
    });

    it("resolves an entry from before accounts were recorded, and stamps the account", async () => {
        await sync({ pending: [pendingPos()] });
        delete only().accountId;

        await sync({ history: [closedPos()] });

        expect(only()).toMatchObject({ status: "Lost", accountId: "acct-active" });
    });

    it("leaves bot, paper, manual, grid and other accounts' entries alone", async () => {
        const base = { symbol: "BTCUSDT", tradeType: "long", status: "Open", isManual: false, accountId: "acct-active", date: new Date(opened).toISOString() };
        const others = [
            { ...base, id: "bot", tradeId: "T-1", origin: "bot", botId: "b-1" },
            { ...base, id: "paper", tradeId: "T-2", isPaper: true },
            { ...base, id: "manual", tradeId: "T-3", isManual: true },
            { ...base, id: "grid", tradeId: "T-4", venuePositionId: "G-1" },
            { ...base, id: "other", tradeId: "T-5", accountId: "acct-other" },
        ];
        journalEntriesMock.current = others.map((e) => ({ ...e }));

        await sync({ pending: [pendingPos()] });

        expect(asked).toEqual([]);
        expect(journal().filter((e) => e.tradeId !== "POS-1")).toEqual(expect.arrayContaining(others));
        expect(journal()).toHaveLength(others.length + 1);
    });

    it("leaves the entry open while a live grid holds that side at the venue", async () => {
        await sync({ pending: [pendingPos()] });
        gridStoreMock.grids = [{ id: "g-1", symbol: "BTCUSDT", side: "long", consequence_level: "send" }];
        gridStoreMock.states = { "g-1": { status: "active", liveAccountId: "acct-active" } };
        try {
            await sync({ pending: [pendingPos()] });
        } finally {
            gridStoreMock.grids = [];
            gridStoreMock.states = {};
        }

        expect(only()).toMatchObject({ status: "Open" });
        expect(only().unresolvedSince).toBeUndefined();
    });

    it("lets a result the trader entered during the sync stand", async () => {
        await sync({ pending: [pendingPos()] });
        const { apiService } = await import("./apiService");
        vi.mocked(apiService.fetchBitunixKlines).mockImplementationOnce(async () => {
            journalEntriesMock.current = [{ ...only(), status: "Lost", totalNetProfit: "-25" }];
            return [];
        });

        await sync({ history: [closedPos()] });

        expect(only()).toMatchObject({ status: "Lost", totalNetProfit: "-25" });
    });

    it("drops the open entry when a live grid has booked that position itself", async () => {
        await sync({ pending: [pendingPos()] });
        const grid = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, status: "Lost", exitOrigin: "bot", totalNetProfit: "-20", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), grid];

        await sync({ history: [closedPos()] });

        // Its loss is in the grid's own rows; closing this one too would count it twice.
        expect(journal().map((e) => e.id)).toEqual([grid.id]);
    });

    it("waits for a grid whose opening is still open, instead of dropping the entry", async () => {
        await sync({ pending: [pendingPos()] });
        const grid = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, status: "Open", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), grid];

        await sync({ history: [closedPos()], single: [closedPos()] });

        const entry = journal().find((e) => e.tradeId === "POS-1")!;
        expect(entry).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
        // The grid books the result; read here as well it would count twice.
        expect(asked).toEqual([]);

        // Closed by hand it still carries no result, so the entry stays.
        Object.assign(journal().find((e) => e.id === grid.id)!, { status: "Closed" });
        await sync({});
        expect(journal()).toHaveLength(2);

        Object.assign(journal().find((e) => e.id === grid.id)!, { resultInCloseRow: true });
        const close = { ...grid, id: "live:exit:POS-1", status: "Lost", exitOrigin: "bot", totalNetProfit: "-5", resultInCloseRow: undefined, exitDate: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), close];
        // Only a part is booked: dropping the entry would hide the other 15.
        await sync({ single: [closedPos()] });
        expect(journal()).toHaveLength(3);
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: false, cause: "unresolved-position" });

        Object.assign(journal().find((e) => e.id === close.id)!, { totalNetProfit: "-20" });
        await sync({ single: [closedPos()] });
        expect(journal().map((e) => e.id)).toEqual([grid.id, close.id]);
    });

    it("does not settle an entry with a record that names no close time", async () => {
        await sync({ pending: [pendingPos()] });
        await sync({ history: [closedPos({ mtime: undefined })], single: [closedPos({ mtime: undefined })] });

        expect(only()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
    });

    const synced = (tradeId: string, over: Record<string, unknown> = {}) => ({
        id: `e-${tradeId}`, tradeId, symbol: "BTCUSDT", tradeType: "long", status: "Open", isManual: false,
        accountId: "acct-active", date: new Date(opened).toISOString(), ...over,
    });
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

    it("asks for new entries first, and no longer for one marked a week ago", async () => {
        const old = daysAgo(30);
        journalEntriesMock.current = [
            synced("MARKED", { date: old, unresolvedSince: daysAgo(2) }),
            synced("OLD", { date: old, unresolvedSince: daysAgo(8), symbol: "OLDUSDT" }),
            synced("NEW"),
        ];
        await sync({});
        expect(asked).toEqual(["NEW", "MARKED"]);
        expect(journal().map((e) => e.unresolvedSince === undefined)).toEqual([false, false, false]);

        // The badge in the journal still shows it; the sync stops repeating it.
        journalEntriesMock.current = journal().filter((e) => e.tradeId === "OLD");
        await sync({});
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncNoNewData");
    });

    it("stops asking after three failed reads, and holds the day for every entry", async () => {
        journalEntriesMock.current = ["A", "B", "C", "D", "E"].map((id) => synced(id));
        await sync({ single: "down" });

        expect(asked).toHaveLength(3);
        expect(journal().every((e) => e.status === "Open" && e.unresolvedSince !== undefined)).toBe(true);
    });

    it("sends the venue only ids it could have issued", async () => {
        journalEntriesMock.current = [synced("../secret note"), synced("POS-7")];
        await sync({});

        expect(asked).toEqual(["POS-7"]);
        // How long a read may take is tested with `readClosedPositions`; here it has to arrive.
        const read = appFetchMock.mock.calls.find(([, init]) => String(init?.body).includes("POS-7"));
        expect(read?.[1].signal).toBeInstanceOf(AbortSignal);
    });

    it("keeps what the trader changed on a listed position while the sync ran", async () => {
        const since = daysAgo(0);
        journalEntriesMock.current = [
            synced("NOTED"),
            synced("SETTLED", { unresolvedSince: since }),
            synced("GONE"),
        ];
        await sync({
            pending: ["NOTED", "SETTLED"].map((positionId) => pendingPos({ positionId })),
            get single() {
                journalEntriesMock.current = journal().map((e) =>
                    e.tradeId === "NOTED" ? { ...e, notes: "typed meanwhile" }
                    : e.tradeId === "SETTLED" ? { ...e, status: "Lost", totalNetProfit: "-9", unresolvedSince: undefined }
                    : e,
                );
                return [];
            },
        });

        expect(asked).toEqual(["GONE"]);
        const noted = journal().find((e) => e.tradeId === "NOTED")!;
        expect([noted.notes, String(noted.totalNetProfit)]).toEqual(["typed meanwhile", "3"]);
        expect(journal().find((e) => e.tradeId === "SETTLED")).toMatchObject({ status: "Lost", totalNetProfit: "-9" });
    });

    it.each([
        ["the store refuses the write", () => journalApplySyncDiffMock.mockReturnValueOnce(false)],
        ["the write does not reach the device", () => journalFlushMock.mockResolvedValueOnce(false)],
    ])("does not count as a sync when %s", async (_case, fail) => {
        await sync({ pending: [pendingPos()] });
        recordSpy.mockClear();
        uiMocks.showFeedback.mockClear();
        fail();

        await sync({ history: [closedPos()] });

        expect(recordSpy).not.toHaveBeenCalled();
        expect(uiMocks.showFeedback).not.toHaveBeenCalled();
        expect(uiMocks.showError).toHaveBeenLastCalledWith("journal.saveError");
    });

    it("settles an entry whose stored position id is a number", async () => {
        journalEntriesMock.current = [synced("123456", { tradeId: 123456 })];
        await sync({ single: [closedPos({ positionId: "123456" })] });

        expect(asked).toEqual(["123456"]);
        expect(only()).toMatchObject({ id: "e-123456", status: "Lost" });
    });

    it.each<[string, Answer, string]>([
        ["books the venue's result", [closedPos()], "-20"],
        ["marks it when the venue names none", [], "3"],
    ])("does not take a status set during the sync for a result: %s", async (_case, answer, amount) => {
        await sync({ pending: [pendingPos()] });
        await sync({
            get single() {
                journalEntriesMock.current = [{ ...only(), status: "Won", exitDate: new Date().toISOString() }];
                return answer;
            },
        });

        expect(String(only().totalNetProfit)).toBe(amount);
        expect(rmsService.assessDailyLoss()).toMatchObject(
            amount === "-20" ? { complete: true } : { complete: false, cause: "unresolved-position" },
        );
    });

    it("counts a position once when two entries hold it, and deletes neither", async () => {
        journalEntriesMock.current = [synced("POS-1", { id: "a", notes: "mine" }), synced("POS-1", { id: "b" })];
        await sync({ history: [closedPos()] });

        expect(journal()).toHaveLength(2);
        expect(journal().every((e) => e.unresolvedSince === undefined)).toBe(true);
        expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");

        // The same for one left over beside a result that is already booked.
        journalEntriesMock.current = [...journal(), synced("POS-1", { id: "c" })];
        await sync({ history: [closedPos()] });
        expect(journal()).toHaveLength(3);
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
        expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");

        // The emptied entries ask for no sync of their own on a later day.
        journalEntriesMock.current = journal().filter((e) => e.resultInCloseRow === true);
        expect(journal()).toHaveLength(2);
        riskState.recordHistorySync("acct-active", Date.parse(daysAgo(1)));
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
    });

    it("settles by symbol and opening time when only the closed record lacks the id", async () => {
        await sync({ pending: [pendingPos()] });
        const { id } = only();
        const history = [closedPos({ positionId: undefined })];
        await sync({ history });
        expect(only()).toMatchObject({ id, status: "Lost" });

        await sync({ history });
        expect(only().id).toBe(id);
    });

    it("imports no result beside its open entry while the open positions cannot be read", async () => {
        await sync({ pending: [pendingPos({ positionId: undefined })] });
        const history = [closedPos({ positionId: undefined })];
        await sync({ pending: "down", history });
        expect(only().status).toBe("Open");

        await sync({ history });
        expect(only().status).toBe("Lost");
    });

    it.each([
        ["Lost", 1],
        ["Open", 2],
    ])("leaves the result to a grid row that never learned the position id (%s)", async (status, left) => {
        await sync({ pending: [pendingPos()] });
        const grid = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active", status, exitOrigin: status === "Lost" ? "bot" : undefined, totalNetProfit: status === "Lost" ? "-20" : "0", symbol: "BTCUSDT", tradeType: "long", entryDate: new Date(opened + 60_000).toISOString(), date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), grid];

        await sync({ history: [closedPos()] });

        expect(journal()).toHaveLength(left);
        // Booked by the grid it is done; until then the day is held.
        expect(journal().filter((e) => e.unresolvedSince !== undefined)).toHaveLength(left - 1);
        expect(journal().find((e) => e.id === grid.id)).toMatchObject({ status });
    });

    it.each([
        ["seconds before it opened", { exitDate: new Date(opened - 3_000).toISOString() }],
        ["within its lifetime, closed by hand without a result", { entryDate: new Date(opened + 60_000).toISOString(), exitOrigin: undefined }],
    ])("keeps the entry beside a grid trade %s", async (_case, over) => {
        await sync({ pending: [pendingPos()] });
        const grid = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active", status: "Closed", exitOrigin: "bot", symbol: "BTCUSDT", tradeType: "long", exitDate: new Date(opened + 90_000).toISOString(), entryDate: new Date(opened - 600_000).toISOString(), date: new Date().toISOString(), ...over };
        journalEntriesMock.current = [...journal(), grid];

        await sync({ history: [closedPos()], single: [closedPos()] });

        // Whose result it is cannot be told, so the day is held and the trader decides.
        expect(journal().find((e) => e.tradeId === "POS-1")).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
        expect(rmsService.assessDailyLoss().complete).toBe(false);
    });

    it("books the venue's result once the open rows of a grid that ended are deleted", async () => {
        await sync({ pending: [pendingPos()] });
        const row = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, status: "Open", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), row];
        await sync({ history: [closedPos()] });
        expect(journal().find((e) => e.tradeId === "POS-1")).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });

        journalEntriesMock.current = journal().filter((e) => e.id !== row.id);
        await sync({ history: [closedPos()] });
        expect(only()).toMatchObject({ status: "Lost", unresolvedSince: undefined });
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
    });

    it("drops an entry without a position id once the grid has booked that position", async () => {
        await sync({ pending: [pendingPos({ positionId: undefined })] });
        const row = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, status: "Closed", resultInCloseRow: true, symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", date: new Date().toISOString() };
        const close = { ...row, id: "live:exit:POS-1", status: "Lost", resultInCloseRow: undefined, exitOrigin: "bot", totalNetProfit: "-20" };
        journalEntriesMock.current = [...journal(), row, close];

        await sync({ history: [closedPos()] });
        expect(journal().map((e) => e.id)).toEqual([row.id, close.id]);
    });

    it.each([
        ["the whole result", "-20", 1, null],
        ["only a part of it", "-5", 2, "unresolved-position"],
    ])("imports no record without an id beside grid rows that hold %s", async (_case, amount, left, cause) => {
        await sync({ pending: [pendingPos({ positionId: undefined })] });
        const close = { id: "live:exit:POS-1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active", status: "Lost", exitOrigin: "bot", totalNetProfit: amount, symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", entryDate: new Date(opened + 60_000).toISOString(), exitDate: new Date().toISOString(), date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), close];

        await sync({ history: [closedPos({ positionId: undefined })] });

        expect(journal()).toHaveLength(left);
        expect(journal().filter((e) => e.status === "Lost").map((e) => e.id)).toEqual([close.id]);
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: cause === null, cause });
    });

    it.each([
        ["leaves out what the grid booked", { totalNetProfit: "-20" }, null],
        ["holds it beside only a part", { totalNetProfit: "-5" }, "-5"],
        ["holds it beside an opening without a result", { status: "Open", exitOrigin: undefined, exitDate: undefined, totalNetProfit: "0" }, "0"],
    ])("with no entry waiting for a record without an id: %s", async (_case, over, counted) => {
        const row = { id: "live:exit:POS-1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active", status: "Lost", exitOrigin: "bot", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", entryDate: new Date(opened + 60_000).toISOString(), exitDate: new Date().toISOString(), date: new Date().toISOString(), ...over };
        journalEntriesMock.current = [row];

        await sync({ history: [closedPos({ positionId: undefined })] });

        const day = rmsService.assessDailyLoss();
        if (counted === null) {
            expect(journal()).toEqual([row]);
            expect([day.loss.toString(), day.complete]).toEqual(["-20", true]);
            return;
        }
        // Booked in full it would count the grid's part twice.
        expect(journal()).toHaveLength(2);
        expect(journal().find((e) => e.id !== row.id)).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
        expect(day.loss.toString()).toBe(counted);
        expect(day).toMatchObject({ complete: false, cause: "unresolved-position" });
    });

    describe("BUG-1055 — a closed position waits while a live grid may still book it", () => {
        const at = (ms: number) => new Date(ms).toISOString();
        const MINUTE = 60_000;
        const closed = opened + 30 * MINUTE;
        const run = { status: "active", liveAccountId: "acct-active", startedAt: opened - MINUTE };
        const useGrid = (state: Record<string, unknown> = {}, grid: Record<string, unknown> = {}) => {
            gridStoreMock.grids = [{ id: "g-1", symbol: "BTCUSDT", side: "long", consequence_level: "send", ...grid }];
            gridStoreMock.states = { "g-1": { ...run, ...state } };
        };
        const position = () => closedPos({ mtime: closed });
        const row = (over: Record<string, unknown> = {}): Entry => ({
            id: "live:exit:POS-1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix",
            accountId: "acct-active", symbol: "BTCUSDT", tradeType: "long", status: "Lost", exitOrigin: "venue", venuePositionId: "POS-1",
            totalNetProfit: "-20", entryDate: at(opened), date: at(opened), exitDate: at(closed), ...over,
        });
        const held = { complete: false, cause: "unresolved-position" };
        afterEach(() => {
            gridStoreMock.grids = [];
            gridStoreMock.states = {};
            localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY);
        });
        /** A fill the grid has not journalled yet, as the engine keeps it on the device. */
        const owe = (gridId = "g-1") => {
            const fill = { gridId, slotIndex: 0, leg: "open", orderId: "o-1", qty: "0.1", price: "50000", at: opened, cumulative: "0.1" };
            localStorage.setItem(
                CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
                JSON.stringify({ "o-1": { cum: "0.1", notional: "5000", fee: "0", feeThrough: "0", queued: [fill] } }),
            );
        };

        it("counts the result once when the grid writes it after the sync", async () => {
            useGrid();
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status: "Open", unresolvedSince: at(closed) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);

            journalEntriesMock.current = [...journal(), row()];
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
            await sync({ history: [position()] });
            expect(only().id).toBe("live:exit:POS-1");
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
        });

        it("neither doubles nor books it while the grid has written nothing", async () => {
            useGrid();
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
            const before = JSON.stringify(journal());
            await sync({ history: [position()], single: [position()] });
            expect(JSON.stringify(journal())).toBe(before);
        });

        it.each([
            ["is paused", { status: "paused" }, {}],
            ["is stopping", { status: "stopping" }, {}],
            ["holds both sides", {}, { side: "neutral" }],
            ["names no start", { startedAt: undefined }, {}],
            ["names no account", { liveAccountId: undefined }, {}],
            ["started after it opened, but within the clock difference", { startedAt: opened + 5 * MINUTE }, {}],
            ["ended ten minutes ago", { status: "closed", endedAt: NOON - 10 * MINUTE }, {}],
        ])("waits when the grid %s", async (_case, state, grid) => {
            useGrid(state, grid);
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status: "Open", unresolvedSince: at(closed) });
        });

        it("waits when the grids cannot be read", async () => {
            gridStoreMock.grids = null as never;
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
        });

        it.each([
            ["started after the close", { startedAt: closed + MINUTE }, {}],
            ["started while it was open", { startedAt: opened + 5 * MINUTE + 1 }, {}],
            ["runs on another account", { liveAccountId: "acct-other" }, {}],
            ["holds the other side", {}, { side: "short" }],
            ["trades another symbol", {}, { symbol: "ETHUSDT" }],
            ["is a paper grid", {}, { consequence_level: "paper" }],
            ["ended more than ten minutes ago", { status: "closed", endedAt: NOON - 10 * MINUTE - 1 }, {}],
            ["ended at a time nobody recorded", { status: "closed" }, {}],
            ["is only armed", { status: "armed" }, {}],
        ])("books it at once when the grid %s", async (_case, state, grid) => {
            useGrid(state, grid);
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status: "Lost" });
            expect(only().unresolvedSince).toBeUndefined();
        });

        it.each([
            ["before it opened", NOON - 8 * MINUTE - 1, "Lost"],
            ["before it opened, but within the clock difference", NOON - 8 * MINUTE, "Open"],
        ])("tells a position of a grid that ended a moment ago %s", async (_case, endedAt, status) => {
            useGrid({ status: "closed", endedAt });
            await sync({ history: [closedPos({ ctime: NOON - 3 * MINUTE, mtime: NOON - 2 * MINUTE })] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status });
        });

        // Its fills reach the journal whatever became of its run since.
        it.each([
            ["ended long ago", { status: "closed", endedAt: NOON - 24 * 60 * MINUTE }],
            ["ended at a time nobody recorded", { status: "closed" }],
            ["is armed again", { status: "armed" }],
            ["was started again after the close", { startedAt: closed + 10 * MINUTE }],
        ])("waits when a grid that still owes the journal a fill %s", async (_case, state) => {
            useGrid(state);
            owe();
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
        });

        it("waits when the state of a grid that owes a fill is gone", async () => {
            useGrid();
            gridStoreMock.states = {};
            owe();
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
        });

        it.each([
            ["another grid", "g-2", {}, {}],
            ["a grid on another account", "g-1", { liveAccountId: "acct-other" }, {}],
            ["a paper grid", "g-1", {}, { consequence_level: "paper" }],
        ])("books it when the owed fill is of %s", async (_case, gridId, state, grid) => {
            useGrid({ status: "closed", ...state }, grid);
            owe(gridId);
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Lost" });
        });

        it("books it when the grid never ran", async () => {
            useGrid();
            gridStoreMock.states = {};
            await sync({ history: [position()] });
            expect(only()).toMatchObject({ status: "Lost" });
        });

        it("waits with a position whose opening time cannot be read", async () => {
            useGrid();
            await sync({ history: [closedPos({ ctime: "", mtime: closed })] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
        });

        it("waits for any grid on the symbol when the venue names no side, whatever the entry says", async () => {
            await sync({ pending: [pendingPos()] });
            useGrid({}, { side: "short" });
            await sync({ history: [closedPos({ side: undefined, mtime: closed })] });
            expect(only()).toMatchObject({ status: "Open", tradeType: "long", unresolvedSince: at(closed) });
        });

        it("holds the day an entry synced while open closed, not the day of the sync", async () => {
            const day = 24 * 60 * MINUTE;
            await sync({ pending: [pendingPos({ ctime: opened - day })] });
            useGrid({ startedAt: opened - day });
            await sync({ history: [closedPos({ ctime: opened - day, mtime: closed - day })] });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(closed - day) });
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
        });

        it("waits with a position without a symbol, and goes on with the others", async () => {
            useGrid();
            await sync({ history: [closedPos({ positionId: "POS-0", symbol: undefined, mtime: closed }), position()] });
            expect(journal()).toHaveLength(2);
            for (const entry of journal()) expect(entry).toMatchObject({ status: "Open", unresolvedSince: at(closed) });
        });

        it("books it in the same entry once the grid can no longer write it", async () => {
            useGrid();
            await sync({ history: [position()] });
            const { id } = only();
            useGrid({ status: "closed", endedAt: NOON - 11 * MINUTE });
            await sync({ history: [position()], single: [position()] });
            expect(only()).toMatchObject({ id, status: "Lost", unresolvedSince: undefined });
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
        });
    });

    describe("BUG-1054 — a closed position is left out only for a result the grid booked", () => {
        const at = (ms: number) => new Date(ms).toISOString();
        const gridRow = (over: Record<string, unknown> = {}): Entry => ({
            id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix",
            accountId: "acct-active", symbol: "BTCUSDT", tradeType: "long", status: "Lost", exitOrigin: "bot",
            totalNetProfit: "-5", entryDate: at(opened + 60_000), date: at(opened + 60_000), exitDate: at(opened + 120_000), ...over,
        });
        const open = { status: "Open", exitOrigin: undefined, exitDate: undefined, totalNetProfit: "0" };
        const own = () => journal().find((e) => e.tradeId === "POS-1");
        const held = { complete: false, cause: "unresolved-position" };
        const snapshot = () => JSON.parse(JSON.stringify(journal())) as unknown;

        it.each([
            ["another trade's result in the same time", {}],
            ["a row that is still open, in the same time", open],
            ["a part of its result, by its id", { venuePositionId: "POS-1" }],
            ["a row that is still open, by its id", { ...open, venuePositionId: "POS-1" }],
            ["a symbol written differently, and another result", { symbol: "btcusdt" }],
            ["a row closed without a result, by its id", { status: "Closed", resultInCloseRow: true, exitOrigin: undefined, totalNetProfit: "0", venuePositionId: "POS-1" }],
            // It ended as this one opened, so the same amount is another loss.
            ["the same amount of a trade from before it opened", { entryDate: at(opened - 60_000), date: at(opened - 2_000), exitDate: at(opened - 2_000), totalNetProfit: "-20" }],
            // Dated by its close alone, it can be the end of an earlier trade.
            ["the same amount closed as it opened, its own opening unknown", { entryDate: at(opened + 2_000), date: at(opened + 2_000), exitDate: at(opened + 2_000), totalNetProfit: "-20" }],
        ])("holds the day beside %s, and does not count it", async (_case, over) => {
            const row = gridRow(over);
            journalEntriesMock.current = [row];
            await sync({ history: [closedPos()] });

            expect(own()).toMatchObject({ status: "Open", tradeType: "long", unresolvedSince: expect.any(String), accountId: "acct-active" });
            expect(journal()).toHaveLength(2);
            const day = rmsService.assessDailyLoss();
            expect(day).toMatchObject(held);
            expect(day.loss.toString()).toBe(String(row.totalNetProfit));
            expect(uiMocks.showError).toHaveBeenLastCalledWith(expect.stringContaining("apiErrors.syncUnresolved"));

            // Another sync knows nothing more: it neither doubles nor books it.
            const before = snapshot();
            await sync({ history: [closedPos()], single: [closedPos()] });
            expect(snapshot()).toEqual(before);
        });

        it.each([
            ["by its id", { venuePositionId: "POS-1" }],
            ["in the same time", {}],
            ["under a symbol written differently", { symbol: "btcusdt" }],
            ["in rows that only know their close", { entryDate: undefined, date: at(opened - 3_600_000) }],
        ])("leaves out what the grid booked itself: %s", async (_case, over) => {
            const rows = [gridRow(over), gridRow({ ...over, id: "live:o-2:0.1", totalNetProfit: "-15" })];
            journalEntriesMock.current = rows;
            await sync({ history: [closedPos()] });
            expect(journal()).toEqual(rows);
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
        });

        it("goes again once the grid has booked the rest", async () => {
            const row = gridRow({ venuePositionId: "POS-1" });
            journalEntriesMock.current = [row];
            await sync({ history: [closedPos()] });
            expect(own()).toMatchObject({ status: "Open" });
            const rest = gridRow({ venuePositionId: "POS-1", id: "live:exit:POS-1", totalNetProfit: "-15" });
            journalEntriesMock.current = [...journal(), rest];
            await sync({ history: [closedPos()] });
            expect(journal().map((e) => e.id).sort()).toEqual([rest.id, row.id].sort());
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
        });

        it("is booked once the open row of a grid that ended is deleted", async () => {
            const row = gridRow({ ...open, venuePositionId: "POS-1" });
            journalEntriesMock.current = [row];
            await sync({ history: [closedPos()] });
            journalEntriesMock.current = journal().filter((e) => e.id !== row.id);
            await sync({ history: [closedPos()] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status: "Lost", unresolvedSince: undefined });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
        });

        it.each([["what is missing", "-15", {}], ["0", "0", { status: "Closed", resultInCloseRow: true }]])("stays settled once the trader entered %s", async (_case, totalNetProfit, over) => {
            journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1" })];
            await sync({ history: [closedPos()] });
            const now = at(Date.now());
            Object.assign(own()!, { status: "Lost", totalNetProfit, date: now, exitDate: now, unresolvedSince: undefined, ...over });
            const before = snapshot();
            await sync({ history: [closedPos()] });
            expect(snapshot()).toEqual(before);
        });

        it("holds an entry that waits to the day its position closed, and books nothing", async () => {
            const row = gridRow({ venuePositionId: "POS-1" });
            await sync({ pending: [pendingPos()] });
            const { id } = only();
            journalEntriesMock.current = [...journal(), row];
            const closed = closedPos({ fee: "1" });
            await sync({ history: [closed] });

            expect(journal()).toHaveLength(2);
            expect(own()).toMatchObject({ id, status: "Open", unresolvedSince: at(Number(closed.mtime)) });
            expect(String(own()!.totalFees)).toBe("1");
            const day = rmsService.assessDailyLoss();
            expect([day.loss.toString(), day.cause]).toEqual(["-5", "unresolved-position"]);

            // It has all the venue names, so the next sync does not write it again.
            const waiting = own();
            await sync({ history: [closed] });
            expect(own()).toBe(waiting);
        });

        it("does not hide it behind the other side's settled entry of the same opening time", async () => {
            const other = synced("OTHER", { tradeId: `OPEN-BTCUSDT-${opened}`, tradeType: "short", status: "Won", totalNetProfit: "4", exitDate: at(Date.now()) });
            journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1" }), other];
            await sync({ history: [closedPos()] });
            expect(own()).toMatchObject({ status: "Open", tradeType: "long", unresolvedSince: expect.any(String) });
            expect(journal()).toHaveLength(3);
        });

        it("adds nothing for a record without an id whose entry, settled by its id, is there", async () => {
            const settled = synced("POS-1", { status: "Lost", totalNetProfit: "-15", entryDate: at(opened), date: at(Date.now()), exitDate: at(Date.now()) });
            const rows = [gridRow({ venuePositionId: "POS-1" }), settled];
            journalEntriesMock.current = rows;
            await sync({ history: [closedPos({ positionId: undefined })] });
            expect(journal()).toEqual(rows);
        });

        it("holds a position whose result the venue does not name", async () => {
            journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1" })];
            await sync({ history: [closedPos({ realizedPNL: "" })] });
            expect(own()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
        });

        it("holds only the day the position closed", async () => {
            const day = 86_400_000;
            const ctime = opened - 3 * day;
            const mtime = opened - day;
            journalEntriesMock.current = [gridRow({ entryDate: at(ctime + 1000), date: at(ctime + 1000), exitDate: at(ctime + 2000) })];
            await sync({ history: [closedPos({ ctime, mtime })] });
            expect(own()).toMatchObject({ status: "Open", unresolvedSince: at(mtime) });
            expect(journal()).toHaveLength(2);
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            expect(rmsService.assessDailyLoss(mtime + 1000)).toMatchObject(held);
        });

        it("does not date a loss by its opening when the venue names no close time", async () => {
            await sync({ history: [closedPos({ ctime: opened - 86_400_000, mtime: undefined })] });
            expect(only()).toMatchObject({ tradeId: "POS-1", status: "Open", unresolvedSince: at(Date.now()) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
        });

        it("counts it once when the record names neither an id nor a close time", async () => {
            journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1", totalNetProfit: "-20" })];
            await sync({ history: [closedPos({ positionId: undefined, mtime: undefined })] });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
            expect(journal()).toHaveLength(2);
            expect(journal()[1]).toMatchObject({ tradeId: `OPEN-BTCUSDT-${opened}`, status: "Open", unresolvedSince: at(Date.now()) });
        });

        it("does not book a record without an id beside a grid's close at its opening", async () => {
            const time = at(opened + 2_000);
            journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1", entryDate: time, date: time, exitDate: time, totalNetProfit: "-20" })];
            await sync({ history: [closedPos({ positionId: undefined })] });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
            expect(journal()).toHaveLength(2);
            expect(journal()[1]).toMatchObject({ tradeId: `OPEN-BTCUSDT-${opened}`, status: "Open", unresolvedSince: expect.any(String) });
        });

        it.each(["venuePositionId", "tradeId", "id"])("books a position that only a paper row names as %s", async (field) => {
            journalEntriesMock.current = [gridRow({ [field]: "POS-1", isPaper: true, totalNetProfit: "-20" })];
            await sync({ history: [closedPos()] });
            expect(journal()).toHaveLength(2);
            expect(journal().find((entry) => entry.isPaper !== true)).toMatchObject({ tradeId: "POS-1", status: "Lost" });
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });
            expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
        });

        it("marks an entry no earlier than it opened when this clock is behind", async () => {
            const ahead = Date.now() + 60_000;
            journalEntriesMock.current = [synced("POS-1", { date: at(ahead) })];
            await sync({});
            expect(only()).toMatchObject({ unresolvedSince: at(ahead) });
        });

        it.each([
            ["not listed", {}],
            ["closed at a time the venue does not name", { history: [closedPos({ mtime: undefined })] }],
        ])("sets a mark from before the opening again when the position is %s", async (_case, venue) => {
            journalEntriesMock.current = [synced("POS-1", { unresolvedSince: at(opened - 60_000) })];
            await sync(venue);
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: at(Date.now()) });
        });

        it("does not stop at an imported row without a symbol", async () => {
            journalEntriesMock.current = [gridRow({ id: "imported", botId: undefined, symbol: undefined }), gridRow()];
            await sync({ history: [closedPos()] });
            expect(own()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
        });
    });

    it("does not import a record without an id once the trader entered what the grid lacks", async () => {
        const row = { id: "live:exit:POS-1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active", status: "Lost", exitOrigin: "bot", totalNetProfit: "-5", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", entryDate: new Date(opened + 60_000).toISOString(), exitDate: new Date().toISOString(), date: new Date().toISOString() };
        const booked = synced("OPEN", { tradeId: `OPEN-BTCUSDT-${opened}`, status: "Lost", totalNetProfit: "-15", entryDate: new Date(opened).toISOString(), date: new Date().toISOString(), exitDate: new Date().toISOString() });
        journalEntriesMock.current = [row, booked];

        await sync({ history: [closedPos({ positionId: undefined })] });

        expect(journal()).toHaveLength(2);
        expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
    });

    it("opens a listed position again whose status was set while the sync ran", async () => {
        journalEntriesMock.current = [synced("POS-1"), synced("GONE", { symbol: "ETHUSDT" })];
        await sync({
            pending: [pendingPos()],
            get single() {
                journalEntriesMock.current = journal().map((e) =>
                    e.tradeId === "POS-1" ? { ...e, status: "Lost", exitDate: new Date().toISOString() } : e,
                );
                return [];
            },
        });

        expect(asked).toEqual(["GONE"]);
        expect(journal().find((e) => e.tradeId === "POS-1")).toMatchObject({ status: "Open", exitDate: undefined });
    });

    it("asks by the position id once the venue has named it", async () => {
        await sync({ pending: [pendingPos({ positionId: undefined })] });
        const { id } = only();
        await sync({ pending: [pendingPos()] });
        expect(only()).toMatchObject({ id, tradeId: "POS-1" });

        await sync({ single: [closedPos()] });
        expect(asked).toEqual(["POS-1"]);
        expect(only()).toMatchObject({ id, status: "Lost" });
    });

    it("refreshes no entry of the trader that carries the same id", async () => {
        const own = synced("POS-1", { id: "own", isManual: true, totalNetProfit: "1" });
        journalEntriesMock.current = [{ ...own }];
        await sync({ pending: [pendingPos()] });

        expect(journal().find((e) => e.id === "own")).toEqual(own);
        expect(journal()).toHaveLength(2);
    });

    it("records the account on an old entry it marks", async () => {
        journalEntriesMock.current = [synced("POS-1", { accountId: undefined })];
        await sync({});
        expect(only()).toMatchObject({ accountId: "acct-active", unresolvedSince: expect.any(String) });
    });

    it("opens an entry again that was closed by hand while the venue still lists it", async () => {
        const booked = new Date().toISOString();
        journalEntriesMock.current = [
            synced("POS-1", { status: "Lost", totalNetProfit: "-50", entryDate: new Date(opened).toISOString(), date: booked, exitDate: booked }),
        ];
        await sync({ pending: [pendingPos()] });
        // A closed status beside the live figure would book +3 as the result.
        expect(only()).toMatchObject({ status: "Open", exitDate: undefined, date: new Date(opened).toISOString() });

        await sync({ history: [closedPos()] });
        expect(only()).toMatchObject({ status: "Lost" });
        expect(String(only().totalNetProfit)).toBe("-20");
    });

    it("writes nothing once the account changed", async () => {
        await sync({ pending: [pendingPos()] });
        const before = journal().map((e) => ({ ...e }));
        recordSpy.mockClear();
        try {
            await sync({
                get single() {
                    epochMock.current = false;
                    return [closedPos()];
                },
            });
        } finally {
            epochMock.current = true;
        }
        expect(asked).toEqual(["POS-1"]);
        expect(journal()).toEqual(before);
        expect(recordSpy).not.toHaveBeenCalled();
    });

    it("does not name an entry the trader settled while the sync ran", async () => {
        journalEntriesMock.current = [synced("POS-1", { unresolvedSince: daysAgo(0) })];
        uiMocks.showError.mockClear();
        await sync({
            get single() {
                // A new object, as the store writes it.
                journalEntriesMock.current = [{ ...only(), status: "Lost", totalNetProfit: "-9", unresolvedSince: undefined }];
                return [];
            },
        });
        expect(only()).toMatchObject({ status: "Lost", totalNetProfit: "-9", unresolvedSince: undefined });
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncNoNewData");
    });
});

describe("BUG-1014 — the venue's result is net, and its funding is positive when received", () => {
    type Entry = Record<string, unknown>;
    const opened = Date.now() - 3_600_000;
    // One record names one close time, however often it is read.
    const closedAt = Date.now();
    /** The live example: SOLUSDT short, venue result +0.0657 before costs. */
    const closed = (over: Entry = {}) => ({
        ...historyPosition(),
        positionId: "SOL-1",
        symbol: "SOLUSDT",
        side: "SELL",
        ctime: opened,
        mtime: closedAt,
        maxQty: "0.73",
        entryPrice: "60.12",
        closePrice: "60.03",
        realizedPNL: "0.0322276",
        fee: "0.03683799",
        funding: "0.00336559",
        ...over,
    });
    const pending = (over: Entry = {}) => ({
        positionId: "SOL-1",
        symbol: "SOLUSDT",
        side: "SELL",
        qty: "0.73",
        entryPrice: "60.12",
        unrealizedPNL: "0.0657",
        funding: "0.00336559",
        ctime: opened,
        ...over,
    });
    async function sync(venue: { pending?: unknown[]; history?: unknown[] }): Promise<void> {
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-pending") return okResponse({ data: venue.pending ?? [] });
            return okResponse({ data: url === "/api/sync/positions-history" ? (venue.history ?? []) : [] });
        });
        await syncService.syncBitunixPositions();
    }
    const amounts = () =>
        (journalEntriesMock.current as Entry[]).map((e) => ({
            status: e.status,
            net: String(e.totalNetProfit),
            fees: String(e.totalFees),
            funding: String(e.fundingFee),
            marked: e.resultIsNet,
        }));

    beforeEach(() => {
        journalBeyondLimitMock.current = [];
    });

    it("books the live example as the venue states it, and the statistics find its gross", async () => {
        await sync({ history: [closed()] });

        expect(amounts()).toEqual([
            { status: "Won", net: "0.0322276", fees: "0.03683799", funding: "-0.00336559", marked: true },
        ]);
        const { waterfallData } = getLeakageData(journalEntriesMock.current as JournalEntry[]);
        expect(waterfallData.grossProfit.toString()).toBe("0.0657");
        expect(waterfallData.netResult.toString()).toBe("0.0322276");
    });

    it("books paid funding as a cost", async () => {
        await sync({ history: [closed({ realizedPNL: "0.01886201", funding: "-0.01" })] });

        expect(amounts()).toEqual([
            { status: "Won", net: "0.01886201", fees: "0.03683799", funding: "0.01", marked: true },
        ]);
    });

    it("counts the venue's loss towards the day, fee and funding once", async () => {
        await sync({ history: [closed({ realizedPNL: "-20", fee: "1", funding: "3" })] });

        const day = rmsService.assessDailyLoss();
        expect(day).toMatchObject({ complete: true, cause: null });
        expect(day.loss.toString()).toBe("-20");
    });

    it("keeps funding out of the fees of an open position, with the sign of a cost", async () => {
        await sync({ pending: [pending()] });
        expect(amounts()).toEqual([
            { status: "Open", net: "0.0657", fees: "0", funding: "-0.00336559", marked: true },
        ]);
    });

    it("rewrites an open entry from an older version, and closes it with the venue's result", async () => {
        await sync({ pending: [pending()] });
        const old = journalEntriesMock.current as Entry[];
        journalEntriesMock.current = [{ ...old[0], totalFees: "0.00336559", fundingFee: "0.00336559", resultIsNet: undefined }];

        await sync({ pending: [pending()] });
        expect(amounts()).toEqual([
            { status: "Open", net: "0.0657", fees: "0", funding: "-0.00336559", marked: true },
        ]);

        journalEntriesMock.current = [{ ...old[0], totalFees: "0.00336559", fundingFee: "0.00336559", resultIsNet: undefined }];
        await sync({ history: [closed()] });
        expect(amounts()).toEqual([
            { status: "Won", net: "0.0322276", fees: "0.03683799", funding: "-0.00336559", marked: true },
        ]);
    });

    describe("a closed position whose result the venue does not name", () => {
        const only = () => {
            expect(journalEntriesMock.current).toHaveLength(1);
            return (journalEntriesMock.current as Entry[])[0];
        };
        const held = { complete: false, cause: "unresolved-position" };

        it.each([undefined, null, "", "NaN", "n/a"])("is kept without one and holds the day: %s", async (realizedPNL) => {
            await sync({ history: [closed({ realizedPNL })] });

            expect(only()).toMatchObject({ tradeId: "SOL-1", status: "Open", exitDate: undefined });
            expect(only().unresolvedSince).toEqual(expect.any(String));
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
            expect(uiMocks.showError).toHaveBeenLastCalledWith(expect.stringContaining("apiErrors.syncUnresolved"));
        });

        it("does not settle an entry that waits for it", async () => {
            await sync({ pending: [pending()] });
            const { id } = only();
            await sync({ history: [closed({ realizedPNL: "" })] });

            expect(only()).toMatchObject({ id, status: "Open", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
        });

        const figures = () => {
            const e = only();
            return { exit: String(e.exitPrice), fees: String(e.totalFees), funding: String(e.fundingFee), net: e.resultIsNet };
        };
        const named = { exit: "60.03", fees: "0.03683799", funding: "-0.00336559", net: true };

        it("keeps what the venue does name on an entry that waited", async () => {
            await sync({ pending: [pending()] });
            const entry = { ...only(), notes: "mine", tags: ["a"] };
            journalEntriesMock.current = [entry];
            await sync({ history: [closed({ realizedPNL: "" })] });

            expect(figures()).toEqual(named);
            expect(only()).toMatchObject({ id: entry.id, tradeId: "SOL-1", notes: "mine", tags: ["a"], status: "Open", date: entry.date, exitDate: undefined });

            const before = only();
            await sync({ history: [closed({ realizedPNL: "" })] });
            expect(only()).toBe(before);
            expect(uiMocks.showError).toHaveBeenLastCalledWith(expect.stringContaining("apiErrors.syncUnresolved"));
        });

        it("keeps the day of an entry marked before, and fills in what was missing", async () => {
            await sync({ pending: [pending()] });
            vi.setSystemTime(NOON + 60_000);
            await sync({ history: [] });
            const { unresolvedSince } = only();
            expect(unresolvedSince).toBe(new Date(NOON + 60_000).toISOString());
            await sync({ history: [closed({ realizedPNL: "" })] });

            expect(figures()).toEqual(named);
            expect(only()).toMatchObject({ status: "Open", unresolvedSince });
        });

        const long = { ctime: Date.now() - 10 * 86_400_000, mtime: Date.now() - 9 * 86_400_000 };
        const nameless = expect.stringContaining("apiErrors.syncUnresolved");

        it.each([["a new one", []], ["one that waited", [pending(long)]]])("is named once, however long ago it closed: %s", async (_case, open) => {
            if (open.length > 0) await sync({ pending: open });
            const history = [closed({ ...long, realizedPNL: "", closePrice: "" })];
            uiMocks.showError.mockClear();
            await sync({ history });
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: new Date(long.mtime).toISOString() });
            expect(uiMocks.showError).toHaveBeenLastCalledWith(nameless);

            // Without an exit price either, the entry is still written only once.
            const before = only();
            uiMocks.showError.mockClear();
            await sync({ history });
            expect(only()).toBe(before);
            expect(uiMocks.showError).not.toHaveBeenCalledWith(nameless);
        });

        it("still gets its costs when it was marked more than a week ago, without a new warning", async () => {
            await sync({ pending: [pending(long)] });
            const unresolvedSince = new Date(Date.now() - 8 * 86_400_000).toISOString();
            journalEntriesMock.current = [{ ...only(), unresolvedSince }];
            uiMocks.showError.mockClear();
            await sync({ history: [closed({ ...long, realizedPNL: "" })] });

            expect(figures()).toEqual(named);
            expect(only()).toMatchObject({ status: "Open", unresolvedSince });
            expect(uiMocks.showError).not.toHaveBeenCalledWith(nameless);
        });

        it.each([{ entryPrice: "n/a" }, { closePrice: "n/a" }, { fee: "NaN" }, { openFee: "n/a" }])("says that a field is unreadable also when it writes nothing: %j", async (over) => {
            await sync({ pending: [pending(long)] });
            await sync({ history: [closed({ ...long, realizedPNL: "" })] });
            const before = only();
            uiMocks.showError.mockClear();
            await sync({ history: [closed({ ...long, realizedPNL: "", ...over })] });
            expect(only()).toBe(before);
            expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
        });

        it("is named also when the trader deletes the waiting entry during the sync", async () => {
            await sync({ pending: [pending()] });
            const { id } = only();
            const history = [closed({ realizedPNL: "" })];
            appFetchMock.mockImplementation(async (url: string, init?: { body?: unknown }) => {
                if (url !== "/api/sync/positions-history") return okResponse({ data: [] });
                // The read by id comes after the journal was looked at.
                if (!String(init?.body).includes("positionId")) return okResponse({ data: history });
                journalEntriesMock.current = [];
                return okResponse({ data: [] });
            });
            uiMocks.showError.mockClear();
            await syncService.syncBitunixPositions();

            expect(only().id).not.toBe(id);
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
            expect(uiMocks.showError).toHaveBeenLastCalledWith(nameless);
        });

        it("does not book a result without a close time, but keeps the costs", async () => {
            await sync({ pending: [pending()] });
            await sync({ history: [closed({ realizedPNL: "-20", mtime: undefined })] });

            expect(figures()).toEqual(named);
            expect(only()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
        });

        it.each(["SOL-1", undefined])("is one entry over several syncs, and takes the result once named: id %s", async (positionId) => {
            await sync({ history: [closed({ positionId, realizedPNL: undefined })] });
            const { id } = only();
            await sync({ history: [closed({ positionId, realizedPNL: undefined })] });
            expect(only().id).toBe(id);

            await sync({ history: [closed({ positionId, realizedPNL: "-20" })] });
            expect(only()).toMatchObject({ id, status: "Lost", unresolvedSince: undefined });
            const day = rmsService.assessDailyLoss();
            expect([day.complete, day.loss.toString()]).toEqual([true, "-20"]);
        });

        it.each(["SOL-1", undefined])("is not imported again beside the trader's own result: id %s", async (positionId) => {
            await sync({ history: [closed({ positionId, realizedPNL: undefined })] });
            const now = new Date().toISOString();
            journalEntriesMock.current = [{ ...only(), status: "Lost", totalNetProfit: "-20", date: now, exitDate: now, unresolvedSince: undefined }];

            await sync({ history: [closed({ positionId, realizedPNL: "-20" })] });
            expect(only()).toMatchObject({ status: "Lost", totalNetProfit: "-20" });
        });

        it("holds the day it closed, not today, also for an entry that waited", async () => {
            const days = (n: number) => Date.now() - n * 86_400_000;
            const times = { ctime: days(4), mtime: days(3) };
            await sync({ pending: [pending(times)] });
            await sync({ history: [closed({ ...times, realizedPNL: undefined })] });

            expect(only()).toMatchObject({ status: "Open", unresolvedSince: new Date(times.mtime).toISOString() });
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
        });

        it.each([undefined, 0])("is one entry also without an id and an opening time: %s", async (ctime) => {
            const nameless = { positionId: undefined, ctime };
            await sync({ history: [closed({ ...nameless, realizedPNL: undefined })] });
            const { id } = only();
            await sync({ history: [closed({ ...nameless, realizedPNL: undefined })] });
            expect(only().id).toBe(id);

            await sync({ history: [closed({ ...nameless, realizedPNL: "-20" })] });
            expect(only()).toMatchObject({ id, status: "Lost", unresolvedSince: undefined });
            await sync({ history: [closed({ ...nameless, realizedPNL: "-20" })] });
            expect(only().id).toBe(id);
        });

        it("does not hold today for one that closed on an earlier day", async () => {
            const days = (n: number) => Date.now() - n * 86_400_000;
            await sync({ history: [closed({ realizedPNL: undefined, ctime: days(4), mtime: days(3) })] });
            expect(only().unresolvedSince).toEqual(expect.any(String));
            expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
        });
    });

    it.each([0, "0"])("books a named zero as a result: %j", async (realizedPNL) => {
        await sync({ history: [closed({ realizedPNL })] });
        expect(amounts()).toMatchObject([{ status: "Lost", net: "0" }]);
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
    });

    it.each([
        ["fee", { fee: "NaN" }, { fees: "0", funding: "-0.00336559" }],
        ["funding", { funding: "n/a" }, { fees: "0.03683799", funding: "undefined" }],
    ])("books the venue's result also when the %s cannot be read", async (_case, over, costs) => {
        await sync({ history: [closed({ realizedPNL: "-20", ...over })] });
        expect(amounts()).toEqual([{ status: "Lost", net: "-20", ...costs, marked: true }]);
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
    });

    it("keeps an earlier funding reading of an open position when a later one cannot be read (BUG-1044)", async () => {
        await sync({ pending: [pending()] });
        const [before] = journalEntriesMock.current as Entry[];
        const read = String(before.fundingFee);
        await sync({ pending: [pending({ funding: "n/a" })] });
        const [after] = journalEntriesMock.current as Entry[];
        expect(before.fundingFee).not.toBeUndefined();
        expect(String(after.fundingFee)).toBe(read);
    });

    it.each(["n/a", "NaN"])("syncs an open position whose funding cannot be read, and says so: %s", async (funding) => {
        for (const _round of ["new", "known"]) {
            uiMocks.showError.mockClear();
            await sync({ pending: [pending({ funding })], history: [closed({ positionId: "OTHER", symbol: "ETHUSDT", realizedPNL: "-20" })] });
            const open = (journalEntriesMock.current as Entry[]).find((e) => e.tradeId === "SOL-1");
            expect(open).toMatchObject({ status: "Open", notes: "Open Position. Funding: —" });
            // BUG-1044 — not read is not a fee of zero.
            expect(open?.fundingFee).toBeUndefined();
            expect(journalEntriesMock.current).toHaveLength(2);
            expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
        }
    });

    it.each([{ closePrice: "n/a" }, { entryPrice: "n/a" }, { openFee: "n/a" }, { closeFee: "NaN" }])("books the venue's result beside another unreadable field, and says so: %j", async (over) => {
        await sync({ history: [closed({ realizedPNL: "-20", ...over })] });
        expect(amounts()).toMatchObject([{ status: "Lost", net: "-20", fees: "0.03683799" }]);
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
    });

    it.each(["n/a", undefined])("keeps the entry price known from while the position was open: %s", async (entryPrice) => {
        await sync({ pending: [pending()] });
        await sync({ history: [closed({ realizedPNL: "-20", entryPrice })] });
        const [entry] = journalEntriesMock.current as Entry[];
        expect([entry.status, String(entry.entryPrice), String(entry.exitPrice)]).toEqual(["Lost", "60.12", "60.03"]);
    });

    it.each([{ closePrice: "" }, { entryPrice: "" }])("measures nothing against a price that is missing: %j", async (over) => {
        await sync({ history: [closed({ realizedPNL: "-20", fee: "0.04", ...over })] });
        const [entry] = journalEntriesMock.current as Entry[];
        // Neither leg can be weighted by its notional.
        expect([String(entry.entryFee), String(entry.exitFee)]).toEqual(["0.02", "0.02"]);
    });

    it.each(["n/a", ""])("keeps costs it already knows when a later record names none: %j", async (none) => {
        await sync({ pending: [pending()] });
        await sync({ history: [closed({ realizedPNL: "" })] });
        await sync({ history: [closed({ realizedPNL: "-20", fee: none, funding: none })] });
        expect(amounts()).toEqual([{ status: "Lost", net: "-20", fees: "0.03683799", funding: "-0.00336559", marked: true }]);
    });

    it.each(["n/a", ""])("keeps the exit price it already knows when a later record names none: %j", async (closePrice) => {
        await sync({ pending: [pending()] });
        await sync({ history: [closed({ realizedPNL: "" })] });
        await sync({ history: [closed({ realizedPNL: "-20", closePrice })] });
        const [entry] = journalEntriesMock.current as Entry[];
        expect([entry.status, String(entry.exitPrice)]).toEqual(["Lost", "60.03"]);
    });

    it("takes no costs from an entry of an older version", async () => {
        await sync({ pending: [pending()] });
        journalEntriesMock.current = (journalEntriesMock.current as Entry[]).map((e) => ({ ...e, resultIsNet: undefined, totalFees: "0.5", fundingFee: "0.5" }));
        await sync({ history: [closed({ realizedPNL: "-20", fee: "", funding: "" })] });
        expect(amounts()).toEqual([{ status: "Lost", net: "-20", fees: "0", funding: "undefined", marked: true }]);
    });

    it.each([["60.12", ["1.88", "1.12"]], ["", [undefined, undefined]]])("measures the excursion only from a known entry price: %j", async (entryPrice, excursion) => {
        const { apiService } = await import("./apiService");
        const bar = { open: new Decimal(60), high: new Decimal(62), low: new Decimal(59), close: new Decimal(60), volume: new Decimal(1), time: opened };
        vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => [bar] as never);
        const { calculator } = await import("../lib/calculator");
        const atr = vi.spyOn(calculator, "calculateATR").mockReturnValue(new Decimal(2));
        try {
            await sync({ history: [closed({ entryPrice })] });
        } finally {
            atr.mockRestore();
            vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => []);
        }
        const [entry] = journalEntriesMock.current as Entry[];
        expect(entry.timeframe).toEqual(expect.any(String));
        // The range of the candles does not depend on the entry.
        expect(String(entry.atrValue)).toBe("2");
        expect([entry.mae, entry.mfe].map((d) => d?.toString())).toEqual(excursion);
    });

    it("measures no excursion for a side that cannot be read (BUG-1048)", async () => {
        const { apiService } = await import("./apiService");
        const bar = { open: new Decimal(60), high: new Decimal(62), low: new Decimal(59), close: new Decimal(60), volume: new Decimal(1), time: opened };
        vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => [bar] as never);
        try {
            await sync({ history: [closed({ side: "?" })] });
        } finally {
            vi.mocked(apiService.fetchBitunixKlines).mockImplementation(async () => []);
        }
        const [entry] = journalEntriesMock.current as Entry[];
        expect(entry.timeframe).toEqual(expect.any(String));
        expect([entry.mae, entry.mfe]).toEqual([undefined, undefined]);
    });

    it("takes absent costs for none", async () => {
        await sync({ history: [closed({ realizedPNL: "-20", fee: undefined, funding: "" })] });
        expect(amounts()).toEqual([{ status: "Lost", net: "-20", fees: "0", funding: "undefined", marked: true }]);
        expect(uiMocks.showError).not.toHaveBeenCalled();
    });

    it("leaves live grid, bot, paper, manual and already closed entries as they are", async () => {
        const base = { status: "Lost", tradeType: "short", totalNetProfit: "-3", totalFees: "1", fundingFee: "0.5", provider: "bitunix", accountId: "acct-active", entryDate: "2026-01-02T10:00:00.000Z", date: "2026-01-02T11:00:00.000Z", exitDate: "2026-01-02T11:00:00.000Z" };
        const others = [
            { ...base, id: "grid", symbol: "ETHUSDT", origin: "bot", botId: "g-1", isManual: true, isPaper: false, exitOrigin: "bot", venuePositionId: "ETH-1" },
            { ...base, id: "paper", symbol: "SOLUSDT", tradeId: "P-1", isManual: false, isPaper: true, status: "Open" },
            { ...base, id: "paper-bot", symbol: "SOLUSDT", tradeId: "P-2", origin: "bot", isManual: false, isPaper: true },
            { ...base, id: "manual", symbol: "SOLUSDT", isManual: true },
            // Open and unknown to the venue: one taken for a synced entry would be marked.
            { ...base, id: "manual-open", symbol: "SOLUSDT", tradeId: "M-1", isManual: true, status: "Open" },
            { ...base, id: "bot-open", symbol: "SOLUSDT", tradeId: "B-1", origin: "bot", isManual: false, isPaper: false, status: "Open" },
            { ...base, id: "synced-before", symbol: "SOLUSDT", tradeId: "SOL-0", isManual: false },
        ];
        journalEntriesMock.current = others;

        await sync({
            pending: [pending({ positionId: "SOL-2" })],
            history: [closed(), closed({ positionId: "SOL-0" }), closed({ positionId: "ETH-1", symbol: "ETHUSDT", realizedPNL: "-3" })],
        });

        const after = journalEntriesMock.current as Entry[];
        expect(after).toHaveLength(others.length + 2);
        for (const entry of others) expect(after.find((e) => e.id === entry.id)).toEqual(entry);
    });
});

describe("BUG-1048 — side and entry price as the venue names them", () => {
    type Entry = Record<string, unknown> & { id: string };
    // Not on a full second: such a time may be rounded.
    const opened = Date.now() - 3_600_000 + 123;
    // One record names one close time, however often it is read.
    const closedAt = Date.now();
    const base = { positionId: "POS-1", symbol: "BTCUSDT", side: "SHORT", ctime: opened };
    const pending = (over: Record<string, unknown> = {}) => ({ ...base, qty: "0.1", avgOpenPrice: "50000", unrealizedPNL: "3", ...over });
    const closed = (over: Record<string, unknown> = {}) => ({
        ...base, maxQty: "0.1", entryPrice: "50000", closePrice: "50200", realizedPNL: "-20", fee: "1", funding: "0", mtime: closedAt, ...over,
    });
    async function sync(venue: { pending?: unknown[]; history?: unknown[] }): Promise<void> {
        appFetchMock.mockImplementation(async (url: string) => {
            if (url === "/api/sync/positions-pending") return okResponse({ data: venue.pending ?? [] });
            return okResponse({ data: url === "/api/sync/positions-history" ? (venue.history ?? []) : [] });
        });
        await syncService.syncBitunixPositions();
    }
    const journal = () => journalEntriesMock.current as Entry[];
    const only = () => {
        expect(journal()).toHaveLength(1);
        return journal()[0];
    };
    const held = { complete: false, cause: "unresolved-position" };
    const gridRow = (over: Record<string, unknown> = {}) => ({
        id: "live:exit:1", origin: "bot", botId: "g-1", isManual: true, isPaper: false, provider: "bitunix", accountId: "acct-active",
        status: "Lost", exitOrigin: "bot", symbol: "BTCUSDT", tradeType: "long", totalNetProfit: "-20",
        entryDate: new Date(opened + 60_000).toISOString(), exitDate: new Date().toISOString(), date: new Date().toISOString(), ...over,
    });

    beforeEach(() => {
        journalEntriesMock.current = [];
        journalBeyondLimitMock.current = [];
        uiMocks.showError.mockClear();
    });

    it.each([["SHORT", "short"], ["SELL", "short"], ["LONG", "long"], ["BUY", "long"]])("stores %s as %s, open and closed", async (side, tradeType) => {
        await sync({ pending: [pending({ side })] });
        expect(only()).toMatchObject({ status: "Open", tradeType });
        expect(String(only().entryPrice)).toBe("50000");

        journalEntriesMock.current = [];
        await sync({ history: [closed({ side })] });
        expect(only()).toMatchObject({ status: "Lost", tradeType });
    });

    it("corrects an open entry an older version stored as long without a price", async () => {
        await sync({ pending: [pending()] });
        journalEntriesMock.current = [{ ...only(), tradeType: "long", entryPrice: "0" }];
        await sync({ pending: [pending()] });
        expect(only().tradeType).toBe("short");
        expect(String(only().entryPrice)).toBe("50000");
    });

    it("keeps an entry price unknown until the venue names one, and then keeps that", async () => {
        const price = () => (only().entryPrice === undefined ? null : String(only().entryPrice));
        await sync({ pending: [pending({ avgOpenPrice: undefined })] });
        expect(price()).toBeNull();
        await sync({ pending: [pending()] });
        expect(price()).toBe("50000");
        await sync({ pending: [pending({ avgOpenPrice: "0" })] });
        expect(price()).toBe("50000");

        journalEntriesMock.current = [];
        await sync({ history: [closed({ entryPrice: undefined })] });
        expect(only()).toMatchObject({ status: "Lost" });
        expect(price()).toBeNull();

        journalEntriesMock.current = [];
        await sync({ history: [closed({ entryPrice: undefined, avgOpenPrice: "50000" })] });
        expect(price()).toBe("50000");
    });

    describe.each([undefined, "", "1", "BOTH"])("without a side that can be read: %s", (side) => {
        it("stores an open position without guessing one, and says so", async () => {
            await sync({ pending: [pending({ side })] });
            expect(only()).toMatchObject({ status: "Open", tradeType: "unknown" });
            expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
        });

        it("keeps a closed one as unresolved and holds the day, once", async () => {
            await sync({ history: [closed({ side })] });
            const entry = only();
            expect(entry).toMatchObject({ tradeId: "POS-1", status: "Open", tradeType: "unknown", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
            expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncUnresolved apiErrors.syncIncomplete");

            await sync({ history: [closed({ side })] });
            expect(only()).toBe(entry);
        });
    });

    it.each(["POS-1", undefined])("books a closed position whose side is known from while it was open: entry of %s", async (positionId) => {
        await sync({ pending: [pending({ positionId })] });
        await sync({ history: [closed({ side: undefined })] });
        expect(only()).toMatchObject({ status: "Lost", tradeType: "short", unresolvedSince: undefined });
        expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
    });

    it("settles the same entry once the venue names the side", async () => {
        await sync({ pending: [pending({ side: "?" })] });
        const { id } = only();
        await sync({ history: [closed({ side: "?" })] });
        expect(only()).toMatchObject({ id, status: "Open", tradeType: "unknown" });
        expect(rmsService.assessDailyLoss()).toMatchObject(held);

        await sync({ history: [closed()] });
        expect(only()).toMatchObject({ id, status: "Lost", tradeType: "short", unresolvedSince: undefined });
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true, cause: null });
    });

    it.each([{ avgOpenPrice: "n/a" }, { avgOpenPrice: undefined, entryPrice: "n/a" }])("says that an entry price could not be read: %j", async (over) => {
        await sync({ pending: [pending(over)] });
        expect(only()).toMatchObject({ status: "Open", entryPrice: undefined });
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");

        journalEntriesMock.current = [];
        uiMocks.showError.mockClear();
        await sync({ history: [closed({ entryPrice: undefined, ...over })] });
        expect(only()).toMatchObject({ status: "Lost", entryPrice: undefined });
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
    });

    it.each([{ side: "?" }, { entryPrice: undefined }])("fills in what a waiting entry did not know: %j", async (over) => {
        await sync({ history: [closed({ realizedPNL: "", ...over })] });
        await sync({ history: [closed({ realizedPNL: "" })] });
        expect(only()).toMatchObject({ status: "Open", tradeType: "short" });
        expect(String(only().entryPrice)).toBe("50000");
    });

    it.each(["long", "short"])("does not import an open position without a side while a live grid holds the %s one", async (gridSide) => {
        gridStoreMock.grids = [{ id: "g-1", symbol: "BTCUSDT", side: gridSide, consequence_level: "send" }];
        gridStoreMock.states = { "g-1": { status: "active", liveAccountId: "acct-active" } };
        try {
            await sync({ pending: [pending({ side: "?" }), pending({ side: "?", positionId: "POS-2", symbol: "ETHUSDT" })] });
        } finally {
            gridStoreMock.grids = [];
            gridStoreMock.states = {};
        }
        expect(only()).toMatchObject({ symbol: "ETHUSDT" });
    });

    it.each([
        ["nothing about the grid's own position", "SHORT", false],
        ["that it left out one that may not be the grid's", "?", true],
    ])("says %s", async (_case, side, reported) => {
        gridStoreMock.grids = [{ id: "g-1", symbol: "BTCUSDT", side: "short", consequence_level: "send" }];
        gridStoreMock.states = { "g-1": { status: "active", liveAccountId: "acct-active" } };
        try {
            await sync({ pending: [pending({ side, avgOpenPrice: "n/a", funding: "n/a" })] });
        } finally {
            gridStoreMock.grids = [];
            gridStoreMock.states = {};
        }
        expect(journal()).toHaveLength(0);
        const said = uiMocks.showError.mock.calls.some(([key]) => String(key).includes("apiErrors.syncIncomplete"));
        expect(said).toBe(reported);
    });

    // The amounts agree in all of these; the rows name no position, or another one.
    describe.each([
        ["long", undefined], ["short", undefined], ["long", "POS-9"],
    ])("without a side, beside a %s grid's equal result of position %s", (tradeType, venuePositionId) => {
        const row = gridRow({ tradeType, venuePositionId });
        const own = () => journal().find((e) => e.tradeId === "POS-1");

        it.each([["with an id", "POS-1"], ["without one", undefined]])("is kept as unresolved: a record %s", async (_case, positionId) => {
            journalEntriesMock.current = [row];
            await sync({ history: [closed({ side: "?", positionId })] });
            expect(journal()).toHaveLength(2);
            expect(journal().find((e) => e.id !== row.id)).toMatchObject({ status: "Open", tradeType: "unknown" });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
        });

        it("does not delete the entry that waited", async () => {
            await sync({ pending: [pending({ side: "?" })] });
            const { id } = only();
            journalEntriesMock.current = [...journal(), row];
            await sync({ history: [closed({ side: "?" })] });
            expect(own()).toMatchObject({ id, status: "Open", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);
        });
    });

    const settledAt = (entry: Entry, totalNetProfit: string): Entry => {
        const now = new Date().toISOString();
        return { ...entry, status: Number(totalNetProfit) < 0 ? "Lost" : "Won", totalNetProfit, date: now, exitDate: now, unresolvedSince: undefined };
    };

    // The form tells the trader to enter 0 where the grid booked it all.
    it.each(["POS-1", undefined])("stays settled at 0 beside a grid's row, also once the venue names the id: entry of %s", async (positionId) => {
        const row = gridRow();
        const oneWay = { positionMode: "ONE_WAY" };
        await sync({ pending: [pending({ ...oneWay, side: "?", positionId })] });
        await sync({ history: [] });
        const settled = { ...settledAt(only(), "0"), status: "Closed", resultInCloseRow: true };
        journalEntriesMock.current = [row, settled];
        await sync({ history: [closed({ ...oneWay, side: "?" })] });
        await sync({ history: [closed(oneWay)] });
        expect(journal()).toHaveLength(2);
        expect(journal().find((e) => e.id === settled.id)).toEqual(settled);
        const day = rmsService.assessDailyLoss();
        expect([day.loss.toString(), day.complete]).toEqual(["-20", true]);
    });

    it("does not book a result again that was entered before the venue named the position's id", async () => {
        await sync({ pending: [pending({ positionId: undefined })] });
        await sync({ history: [] });
        const settled = settledAt(only(), "-20");
        journalEntriesMock.current = [settled];
        await sync({ history: [closed()] });
        expect(only()).toEqual(settled);
        expect(rmsService.assessDailyLoss().loss.toString()).toBe("-20");
    });

    describe("beside an entry settled without the position's id, opened in the same moment", () => {
        const settled = (over: Record<string, unknown> = {}): Entry => ({
            ...settledAt({ id: "other" }, "-5"), symbol: "BTCUSDT", tradeType: "short", isManual: false, accountId: "acct-active",
            tradeId: `OPEN-BTCUSDT-${opened}`, entryDate: new Date(opened).toISOString(), ...over,
        });
        const second = opened - 123;
        const inSecond = (over: Record<string, unknown> = {}) =>
            settled({ tradeId: `OPEN-BTCUSDT-${second}`, entryDate: new Date(second).toISOString(), ...over });
        const booked = () => journal().find((e) => e.tradeId === "POS-1");
        const twin = closed({ positionId: "POS-2", side: "LONG", realizedPNL: "-5" });

        it.each([
            ["a paper trade", settled({ isPaper: true }), {}],
            ["an open paper trade", settled({ isPaper: true, status: "Open", exitDate: undefined }), {}],
            ["another account's", settled({ accountId: "acct-other" }), {}],
            ["one that still waits, its time written differently", settled({ status: "Open", exitDate: undefined, tradeId: `OPEN-BTCUSDT-${opened}.0` }), {}],
            ["the other side", settled({ tradeType: "long" }), {}],
            ["the other side of a hedge", settled({ tradeType: "long" }), { positionMode: "HEDGE" }],
            // Two positions, one after the other, can share a time that only names the second.
            ["the same side, time in seconds", inSecond(), { ctime: second / 1000 }],
            ["the same side, time rounded to seconds", inSecond(), { ctime: second }],
            ["the other side, one position at a time, time in seconds", inSecond({ tradeType: "long" }), { positionMode: "ONE_WAY", ctime: second / 1000 }],
            ["no side, one position at a time, time rounded to seconds", inSecond({ tradeType: "unknown" }), { positionMode: "ONE_WAY", ctime: second }],
        ])("books the loss: %s", async (_case, entry, over) => {
            journalEntriesMock.current = [entry];
            await sync({ history: [closed(over)] });
            expect(booked()).toMatchObject({ status: "Lost" });
            expect(String(booked()!.totalNetProfit)).toBe("-20");
        });

        // The other of two positions may have closed long ago, or its list may not be readable.
        it.each(["HEDGE", undefined, "?"])("hides no loss where a side is unknown and there can be two positions: mode %s", async (positionMode) => {
            const unknown = settled({ tradeType: "unknown" });
            journalEntriesMock.current = [unknown];
            await sync({ history: [closed({ positionMode })] });
            expect(booked()).toMatchObject({ status: "Lost" });

            journalEntriesMock.current = [unknown];
            await sync({ history: [closed({ positionMode, side: "?" })] });
            expect(booked()).toMatchObject({ status: "Open", unresolvedSince: expect.any(String) });
            expect(rmsService.assessDailyLoss()).toMatchObject(held);

            journalEntriesMock.current = [settled()];
            await sync({ history: [closed({ positionMode, side: "?" })] });
            expect(booked()).toMatchObject({ status: "Open" });
        });

        it("books the loss for an entry that waits under the position's own id", async () => {
            await sync({ pending: [pending()] });
            journalEntriesMock.current = [...journal(), settled({ tradeType: "unknown" })];
            await sync({ history: [closed()] });
            expect(booked()).toMatchObject({ status: "Lost", unresolvedSince: undefined });
        });

        it.each([
            ["the same side", settled(), {}],
            ["no side, but one position at a time", settled({ tradeType: "unknown" }), { positionMode: "ONE_WAY" }],
            // An older version stored every short as long.
            ["a wrong side, but one position at a time", settled({ tradeType: "long" }), { positionMode: "ONE_WAY" }],
            ["the same side beside its opposite", settled(), { twin: true }],
        ])("does not book it again: %s", async (_case, entry, { twin: both, ...over }: { twin?: boolean; positionMode?: string }) => {
            journalEntriesMock.current = [entry];
            await sync({ history: [closed(over), ...(both ? [twin] : [])] });
            expect(booked()).toBeUndefined();
        });
    });

    it("does not take a position without an opening time for one already settled", async () => {
        const other = settledAt({ id: "other", ...gridRow({ origin: undefined, botId: undefined, isManual: false, tradeType: "short" }), tradeId: "OPEN-BTCUSDT-undefined" } as Entry, "-5");
        journalEntriesMock.current = [other];
        await sync({ history: [closed({ ctime: undefined })] });
        expect(journal().map((e) => e.tradeId).sort()).toEqual(["OPEN-BTCUSDT-undefined", "POS-1"]);
    });

    it("leaves out a closed position without a side that a grid's row names", async () => {
        journalEntriesMock.current = [gridRow({ venuePositionId: "POS-1" })];
        await sync({ history: [closed({ side: "?" })] });
        expect(only()).toMatchObject({ id: "live:exit:1" });
    });

    it("holds the day the position closed, also when it was marked before", async () => {
        const marked = new Date(Date.now() - 2 * 86_400_000).toISOString();
        const ctime = Date.now() - 3 * 86_400_000;
        await sync({ pending: [pending({ side: "?", ctime })] });
        journalEntriesMock.current = [{ ...only(), unresolvedSince: marked }];
        expect(rmsService.assessDailyLoss()).toMatchObject({ complete: true });

        const mtime = Date.now();
        await sync({ history: [closed({ side: "?", ctime, mtime })] });
        expect(only()).toMatchObject({ status: "Open", unresolvedSince: new Date(mtime).toISOString() });
        expect(rmsService.assessDailyLoss()).toMatchObject(held);

        // The same figures under an earlier mark: they alone do not make it complete.
        journalEntriesMock.current = [{ ...only(), unresolvedSince: marked }];
        await sync({ history: [closed({ side: "?", ctime, mtime })] });
        expect(only().unresolvedSince).toBe(new Date(mtime).toISOString());
    });

    it("does not move a mark for a record that names no close time", async () => {
        const marked = new Date(Date.now() - 2 * 86_400_000).toISOString();
        const ctime = Date.now() - 3 * 86_400_000;
        await sync({ pending: [pending({ ctime })] });
        journalEntriesMock.current = [{ ...only(), unresolvedSince: marked }];
        await sync({ history: [closed({ ctime, mtime: undefined })] });
        expect(only()).toMatchObject({ status: "Open", unresolvedSince: marked });
        expect(String(only().exitPrice)).toBe("50200");
    });

    it("keeps it unresolved beside a grid that booked something else, so no loss is hidden", async () => {
        journalEntriesMock.current = [gridRow({ totalNetProfit: "4" })];
        await sync({ history: [closed({ side: "?" })] });
        expect(journal()).toHaveLength(2);
        expect(journal().find((e) => e.tradeId === "POS-1")).toMatchObject({ status: "Open", tradeType: "unknown" });
        expect(rmsService.assessDailyLoss()).toMatchObject(held);
    });
});

describe("BUG-1045 — the current stop follows the exchange, apart from the stop R counts with", () => {
    type Row = Record<string, unknown>;
    const opened = NOON - 3_600_000;
    const openPos = { positionId: "POS-1", symbol: "BTCUSDT", side: "BUY", ctime: opened, avgOpenPrice: "50000", leverage: "10", qty: "0.1", unrealizedPNL: "0", funding: "0" };
    const closedPos = { ...historyPosition(), positionId: "POS-1", ctime: opened, mtime: NOON };
    /** The order whose fill opened the position, with the stop R counts with. */
    const entryOrder = { orderId: "E-1", positionId: "POS-1", symbol: "BTCUSDT", side: "BUY", status: "FILLED", slPrice: "49000", ctime: opened - 1_000, mtime: opened };
    const plan = (slPrice: string | null, over: Row = {}) => ({ id: "TS-1", positionId: "POS-1", symbol: "BTCUSDT", slPrice, tpPrice: null, status: "SYSTEM_CANCELED", ctime: opened + 1_000, ...over });

    type Venue = { history?: Row[]; pending?: Row[]; trade?: Row[]; ended?: Row[]; resting?: Row[] | "down" };
    const venue = ({ history = [], pending = [], trade = [], ended = [], resting = [] }: Venue) => {
        appFetchMock.mockImplementation(async (url: string, init: { body: string }) => {
            if (url === "/api/sync/positions-history") return okResponse({ data: history });
            if (url === "/api/sync/positions-pending") return okResponse({ data: pending });
            if (url.startsWith("/api/tpsl")) return resting === "down" ? { ok: false } : okResponse({ rows: resting });
            const body = JSON.parse(init.body) as { source: string; endTime?: number };
            const rows = (body.source === "trade" ? trade : ended).filter((r) => (r.ctime as number) <= (body.endTime ?? Infinity));
            return okResponse({ data: rows, nextEndTime: rows.length ? Math.min(...rows.map((r) => r.ctime as number)) : null });
        });
    };
    const sync = async (answers: Venue) => {
        venue(answers);
        await syncService.syncBitunixPositions();
        return (journalEntriesMock.current as JournalEntry[])[0];
    };
    const stops = (e: JournalEntry) => [String(e.stopLossPrice), e.currentStopPrice === undefined ? "unknown" : String(e.currentStopPrice)];

    it("imports an open position with its resting stop, without counting it for R", async () => {
        const entry = await sync({ pending: [openPos], resting: [plan("49500", { status: undefined })] });
        expect(stops(entry)).toEqual(["0", "49500"]);
        expect(String(entry.totalRR)).toBe("0");
    });

    it("takes over a moved and then a removed stop", async () => {
        await sync({ pending: [openPos], resting: [plan("49500")] });
        expect(stops(await sync({ pending: [openPos], resting: [plan("49800")] }))).toEqual(["0", "49800"]);
        expect(stops(await sync({ pending: [openPos], resting: [] }))).toEqual(["0", "unknown"]);
    });

    it("keeps a known stop when the resting list cannot be read, and says so", async () => {
        await sync({ pending: [openPos], resting: [plan("49500")] });
        const entry = await sync({ pending: [openPos], resting: "down" });
        expect(stops(entry)).toEqual(["0", "49500"]);
        expect(uiMocks.showError).toHaveBeenLastCalledWith("apiErrors.syncIncomplete");
    });

    it.each([
        ["several stops and no position plan", [plan("49500", { slQty: "0.05" }), plan("49600", { id: "TS-2", slQty: "0.05" })], "unknown"],
        ["the position plan among partial ones", [plan("49500", { slQty: "0.05" }), plan("49600", { id: "TS-2" })], "49600"],
        ["another position's stop", [plan("49500", { positionId: "POS-2" })], "unknown"],
        ["a take-profit only", [plan(null, { tpPrice: "52000" })], "unknown"],
    ])("reads %s", async (_case, resting, current) => {
        expect(stops(await sync({ pending: [openPos], resting }))).toEqual(["0", current]);
    });

    it("shows the last stop of a closed position and counts R from the entry order's", async () => {
        const entry = await sync({
            history: [closedPos],
            trade: [entryOrder],
            ended: [plan("49700"), plan("49100", { id: "TS-0", status: "CANCELED" })],
        });
        expect(stops(entry)).toEqual(["49000", "49700"]);
        expect(String(entry.totalRR)).toBe("1");
    });

    it("leaves R unknown where only a later stop is known", async () => {
        const entry = await sync({ history: [closedPos], ended: [plan("49700")] });
        expect(stops(entry)).toEqual(["0", "49700"]);
        expect(String(entry.totalRR)).toBe("0");
    });

    it("keeps the stop an open entry held when the closed lists name none", async () => {
        await sync({ pending: [openPos], resting: [plan("49500")] });
        expect(stops(await sync({ history: [closedPos] }))).toEqual(["0", "49500"]);
    });

    it("clears it on closing when the trader had removed the stop", async () => {
        await sync({ pending: [openPos], resting: [plan("49500")] });
        const entry = await sync({ history: [closedPos], ended: [plan("49500", { status: "CANCELED" })] });
        expect(stops(entry)).toEqual(["0", "unknown"]);
    });

    it("leaves an entry whose result the trader changed during the sync to the next one", async () => {
        const imported = await sync({ history: [closedPos] });
        // A second, new position keeps the sync busy after it read the journal.
        venue({ history: [closedPos, { ...closedPos, positionId: "POS-2" }], trade: [entryOrder] });
        const { apiService } = await import("./apiService");
        vi.mocked(apiService.fetchBitunixKlines).mockImplementationOnce(async () => {
            journalEntriesMock.current = [{ ...imported, totalNetProfit: new Decimal("-25") }];
            return [];
        });
        await syncService.syncBitunixPositions();
        const entry = (journalEntriesMock.current as JournalEntry[]).find((e) => e.tradeId === "POS-1")!;
        expect([String(entry.stopLossPrice), String(entry.totalNetProfit)]).toEqual(["0", "-25"]);
    });

    it("adds the stops at the next complete read to an entry imported without them", async () => {
        await sync({ history: [closedPos] });
        const entry = await sync({ history: [closedPos], trade: [entryOrder], ended: [plan("49700")] });
        expect(stops(entry)).toEqual(["49000", "49700"]);
        expect([String(entry.riskAmount), String(entry.totalRR)]).toEqual(["100", "1"]);
        expect(journalEntriesMock.current).toHaveLength(1);
        expect(uiMocks.showError).not.toHaveBeenCalledWith("apiErrors.syncNoNewData", expect.anything());
    });
});
