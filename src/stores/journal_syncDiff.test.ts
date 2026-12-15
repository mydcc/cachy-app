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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({
    browser: true,
}));

const mockUiState = vi.hoisted(() => ({
    showError: vi.fn(),
    showFeedback: vi.fn(),
}));
vi.mock("./ui.svelte", () => ({
    uiState: mockUiState,
}));

const mockSettings = vi.hoisted(() => ({
    journalPaperTrades: true,
}));
vi.mock("./settings.svelte", () => ({
    settingsState: mockSettings,
}));

vi.mock("../services/dataRepairService", () => ({
    dataRepairService: {
        scanForMissingAtr: vi.fn(() => 0),
        repairMissingAtr: vi.fn(async () => {}),
    },
}));

const localStorageMock = (() => {
    let store: Record<string, string> = {};
    return {
        getItem: vi.fn((key: string) => store[key] ?? null),
        setItem: vi.fn((key: string, value: string) => {
            store[key] = value;
        }),
        removeItem: vi.fn((key: string) => {
            delete store[key];
        }),
        clear: vi.fn(() => {
            store = {};
        }),
        key: vi.fn((i: number) => Object.keys(store)[i] ?? null),
        get length() {
            return Object.keys(store).length;
        },
    };
})();
Object.defineProperty(global, "localStorage", { value: localStorageMock });

import { JournalManager, journalState } from "./journal.svelte";
import type { JournalEntry } from "./types";
import { CONSTANTS } from "../lib/constants";
import { journalStorageService } from "../services/journalStorageService";

function makeEntry(id: string, overrides: Partial<JournalEntry> = {}): JournalEntry {
    return {
        id,
        date: "2026-12-01T10:00:00.000Z",
        exitDate: "2026-12-01T11:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        accountSize: new Decimal(1000),
        riskPercentage: new Decimal(1),
        leverage: new Decimal(10),
        fees: new Decimal("0.05"),
        entryPrice: new Decimal(50000),
        stopLossPrice: new Decimal(49500),
        totalRR: new Decimal(1),
        totalNetProfit: new Decimal(100),
        riskAmount: new Decimal(10),
        totalFees: new Decimal(1),
        maxPotentialProfit: new Decimal(20),
        notes: "",
        targets: [],
        calculatedTpDetails: [],
        isPaper: false,
        ...overrides,
    } as JournalEntry;
}

async function resetJournalDb() {
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
    });
}

describe("JournalManager.applySyncDiff (FEAT-0964)", () => {
    beforeEach(async () => {
        journalState.destroy();
        vi.clearAllMocks();
        localStorageMock.clear();
        await resetJournalDb();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("commits incremental upserts and deletes without replaceAll on 5,000+ entries", async () => {
        const initial: JournalEntry[] = [];
        for (let i = 0; i < 5010; i++) {
            initial.push(
                makeEntry(`seed-${i}`, {
                    date: new Date(1_764_000_000_000 - i * 1000).toISOString(),
                }),
            );
        }
        initial.push(
            makeEntry("open-stale", {
                status: "Open",
                isManual: false,
                date: "2026-12-02T10:00:00.000Z",
            }),
        );

        await journalStorageService.commitChanges({ replaceAll: initial });

        const manager = new JournalManager();
        await manager.ready;
        expect(manager.entries).toHaveLength(5011);

        const commitSpy = vi.spyOn(journalStorageService, "commitChanges");

        const upserts = [
            makeEntry("seed-0", { notes: "refreshed-by-sync" }),
            ...Array.from({ length: 10 }, (_, idx) =>
                makeEntry(`sync-new-${idx}`, {
                    date: new Date(1_764_100_000_000 + idx * 1000).toISOString(),
                }),
            ),
        ];

        const ok = manager.applySyncDiff({
            upserts,
            deleteIds: ["open-stale"],
            sortByDateDesc: true,
        });
        expect(ok).toBe(true);

        // Synchronous WAL flush stays bounded and succeeds on 5k+ journal
        expect(manager.persistNow()).toBe(true);

        await manager.flush();

        expect(commitSpy).toHaveBeenCalledTimes(1);
        const [changes] = commitSpy.mock.calls[0];
        expect(changes.replaceAll).toBeUndefined();
        expect(changes.upserts).toHaveLength(11);
        expect(changes.deletes).toEqual(["open-stale"]);
        expect(manager.entries).toHaveLength(5020);
        expect(manager.entries.find((e) => e.id === "seed-0")?.notes).toBe("refreshed-by-sync");
        expect(manager.entries.some((e) => e.id === "open-stale")).toBe(false);

        manager.destroy();
    });

    it("preserves concurrent patchEntry edits when applySyncDiff runs", async () => {
        const manager = new JournalManager();
        await manager.ready;

        manager.set([
            makeEntry("manual-1", { notes: "before" }),
            makeEntry("open-1", { status: "Open", isManual: false }),
        ]);
        await manager.flush();

        manager.patchEntry("manual-1", { notes: "concurrent-edit" });
        const ok = manager.applySyncDiff({
            upserts: [makeEntry("sync-1")],
            deleteIds: ["open-1"],
            sortByDateDesc: true,
        });

        expect(ok).toBe(true);
        expect(manager.entries.find((e) => e.id === "manual-1")?.notes).toBe("concurrent-edit");
        expect(manager.entries.some((e) => e.id === "sync-1")).toBe(true);
        expect(manager.entries.some((e) => e.id === "open-1")).toBe(false);

        manager.destroy();
    });

    it("fails closed when hydration is not ready or journal is unreadable", async () => {
        localStorageMock.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, "{not-valid-json");
        const manager = new JournalManager();
        await manager.ready;

        expect(manager.hydrationState).toBe("unreadable");
        const ok = manager.applySyncDiff({
            upserts: [makeEntry("blocked-1")],
            deleteIds: [],
        });

        expect(ok).toBe(false);
        expect(manager.entries).toHaveLength(0);

        manager.destroy();
    });
});
