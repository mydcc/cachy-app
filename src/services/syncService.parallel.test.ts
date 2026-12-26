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

import { describe, it, expect, beforeEach, vi } from "vitest";

const appFetchMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/appAuth", () => ({ appFetch: appFetchMock }));

vi.mock("../stores/settings/accounts", () => ({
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
const journalFlushMock = vi.hoisted(() => vi.fn(async () => {}));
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

vi.mock("./accountEpoch.svelte", () => ({
    accountEpoch: {
        current: () => ({}),
        isCurrent: () => true,
    },
}));

vi.mock("./apiService", () => ({
    apiService: { fetchBitunixKlines: vi.fn(async () => []) },
}));

vi.mock("../locales/i18n", () => ({
    _: {
        subscribe: (run: (value: (key: string) => string) => void) => {
            run((key: string) => key);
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
import { rmsService } from "./rmsService";
import { riskState } from "../stores/riskLimits.svelte";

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
        const resolvers = new Map<string, (value: unknown) => void>();
        appFetchMock.mockImplementation(
            (url: string) =>
                new Promise((resolve) => {
                    resolvers.set(url, resolve);
                }),
        );

        const done = syncService.syncBitunixPositions();

        // Since FEAT-0405 each request is signed before it is dispatched, and
        // signing resolves on a real macrotask. Yield until all three have
        // landed rather than guessing how many hops that takes; the property
        // under test is unchanged, because sequential code would still stop
        // after the first dispatch and wait for its response.
        for (let attempt = 0; attempt < 50 && resolvers.size < 3; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }

        expect([...resolvers.keys()].sort()).toEqual([
            "/api/sync/orders",
            "/api/sync/positions-history",
            "/api/sync/positions-pending",
        ]);

        for (const resolve of resolvers.values()) resolve(okResponse({ data: [] }));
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
        expect(uiMocks.showError).toHaveBeenCalledWith("apiErrors.syncIncomplete");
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
        expect(uiMocks.showError).toHaveBeenCalledWith("apiErrors.syncUnresolved");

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
        const grid = { id: "live:o-1:0.1", origin: "bot", botId: "g-1", isManual: true, status: "Lost", symbol: "BTCUSDT", tradeType: "long", venuePositionId: "POS-1", date: new Date().toISOString() };
        journalEntriesMock.current = [...journal(), grid];

        await sync({ history: [closedPos()] });

        // Its loss is in the grid's own rows; closing this one too would count it twice.
        expect(journal().map((e) => e.id)).toEqual([grid.id]);
    });
});
