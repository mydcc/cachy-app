import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Decimal from "decimal.js";
import type { JournalEntry } from "../stores/types";
import { CONSTANTS } from "../lib/constants";

const {
    mockShowToast,
    mockModalShow,
    mockJournalSet,
    mockJournalFlush,
    mockEntries,
    mockUpdateEntry,
} = vi.hoisted(() => ({
    mockShowToast: vi.fn(),
    mockModalShow: vi.fn(async () => true),
    mockJournalSet: vi.fn(),
    mockJournalFlush: vi.fn(async () => {}),
    mockEntries: [] as JournalEntry[],
    mockUpdateEntry: vi.fn(),
}));

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./storageService", () => ({
    storageService: {
        getItem: vi.fn(async () => null),
        setItem: vi.fn(async () => {}),
    },
}));
vi.mock("./marketWatcher", () => ({ marketWatcher: {} }));
vi.mock("./connectionManager", () => ({ connectionManager: {} }));
vi.mock("../locales/i18n", () => ({
    _: {
        subscribe: (fn: (val: (key: string, opts?: unknown) => string) => void) => {
            fn((key: string, opts?: unknown) =>
                opts ? `${key}:${JSON.stringify(opts)}` : key,
            );
            return () => {};
        },
    },
}));
vi.mock("../stores/ui.svelte", () => ({
    uiState: { showToast: mockShowToast },
}));
vi.mock("../stores/modal.svelte", () => ({
    modalState: { show: mockModalShow },
}));
vi.mock("../stores/settings.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../stores/settings.svelte")>();
    return {
        ...actual,
        settingsState: { useUtcDateParsing: true },
    };
});
vi.mock("../stores/journal.svelte", () => ({
    journalState: {
        get entries() {
            return mockEntries;
        },
        allStoredEntries: () => mockEntries,
        set: mockJournalSet,
        updateEntry: mockUpdateEntry,
        flush: mockJournalFlush,
    },
}));

import { app } from "./app";

describe("BUG-0951 — app CSV export/import error handling and Blob download", () => {
    let originalFileReader: typeof FileReader;
    let originalCreateObjectURL: typeof URL.createObjectURL;
    let originalRevokeObjectURL: typeof URL.revokeObjectURL;
    let originalDocument: typeof document | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        mockEntries.length = 0;
        originalFileReader = globalThis.FileReader;
        originalCreateObjectURL = URL.createObjectURL;
        originalRevokeObjectURL = URL.revokeObjectURL;
        originalDocument = globalThis.document;
    });

    afterEach(() => {
        globalThis.FileReader = originalFileReader;
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
        if (originalDocument === undefined) {
            delete (globalThis as { document?: Document }).document;
        } else {
            globalThis.document = originalDocument;
        }
    });

    it("exportToCSV downloads via Blob + ObjectURL instead of data URI", async () => {
        mockEntries.push({
            id: "t-blob-1",
            date: "2026-02-10T12:00:00.000Z",
            symbol: "BTCUSDT",
            tradeType: "long",
            status: "Won",
            entryPrice: new Decimal("50000"),
            stopLossPrice: new Decimal("49000"),
            totalNetProfit: new Decimal("100"),
            riskAmount: new Decimal("50"),
            totalRR: new Decimal("2"),
            notes: "Note with #hashtag",
            tags: ["#tag1"],
            targets: [],
            calculatedTpDetails: [],
        } as unknown as JournalEntry);

        let capturedBlob: Blob | null = null;
        const clickSpy = vi.fn();
        const anchorMock = { href: "", download: "", click: clickSpy };

        URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
            capturedBlob = blob as Blob;
            return "blob:mock-journal-csv";
        });
        URL.revokeObjectURL = vi.fn();
        (globalThis as { document: { createElement: (tag: string) => unknown } }).document = {
            createElement: vi.fn(() => anchorMock),
        };

        app.exportToCSV();

        expect(capturedBlob).not.toBeNull();
        const bytes = Array.from(new Uint8Array(await capturedBlob!.arrayBuffer()).slice(0, 3));
        expect(bytes).toEqual([0xef, 0xbb, 0xbf]);
        const blobText = await capturedBlob!.text();
        expect(blobText).toContain("#hashtag");
        expect(anchorMock.href).toBe("blob:mock-journal-csv");
        expect(anchorMock.download).toBe("Journal.csv");
        expect(clickSpy).toHaveBeenCalledTimes(1);
        const reminderRaw = localStorage.getItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY);
        expect(reminderRaw).not.toBeNull();
        expect(JSON.parse(reminderRaw!).lastBackupAt).toEqual(expect.any(Number));
    });

    it("exportToCSV does not record backup timestamp when journal is empty", () => {
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY);
        app.exportToCSV();
        expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY)).toBeNull();
    });

    it("importFromCSV surfaces reader.onerror via uiState.showToast", () => {
        class MockErrorFileReader {
            onerror: (() => void) | null = null;
            onload: ((e: ProgressEvent<FileReader>) => void) | null = null;
            readAsText() {
                this.onerror?.();
            }
        }
        globalThis.FileReader = MockErrorFileReader as unknown as typeof FileReader;

        app.importFromCSV(new File(["bad"], "bad.csv", { type: "text/csv" }));

        expect(mockShowToast).toHaveBeenCalledWith("journal.csvReadError", "error");
    });

    it("importFromCSV surfaces parse errors via catch toast", async () => {
        class MockInvalidCsvFileReader {
            onerror: (() => void) | null = null;
            onload: ((e: ProgressEvent<FileReader>) => void) | null = null;
            readAsText() {
                this.onload?.({
                    target: { result: "ColA,ColB\n1,2" },
                } as unknown as ProgressEvent<FileReader>);
            }
        }
        globalThis.FileReader = MockInvalidCsvFileReader as unknown as typeof FileReader;

        app.importFromCSV(new File(["ColA,ColB\n1,2"], "invalid.csv", { type: "text/csv" }));
        await Promise.resolve();

        expect(mockShowToast).toHaveBeenCalledWith(
            expect.stringContaining("journal.csvMissingColumns"),
            "error",
        );
    });

    it("importFromCSV shows skipped rows warning toast when invalid rows are skipped", async () => {
        const csvWithSkipped = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
            "t-1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000",
            "t-2,invalid-date,10:00:00,ETHUSDT,Short,Lost,3000",
        ].join("\n");

        class MockSkippedCsvFileReader {
            onerror: (() => void) | null = null;
            onload: ((e: ProgressEvent<FileReader>) => void) | null = null;
            readAsText() {
                this.onload?.({
                    target: { result: csvWithSkipped },
                } as unknown as ProgressEvent<FileReader>);
            }
        }
        globalThis.FileReader = MockSkippedCsvFileReader as unknown as typeof FileReader;

        app.importFromCSV(new File([csvWithSkipped], "partial.csv", { type: "text/csv" }));
        await new Promise((r) => setTimeout(r, 10));

        expect(mockShowToast).toHaveBeenCalledWith(
            'journal.csvSkippedRowsColumns:{"values":{"count":"1","columns":"Datum"}}',
            "warning",
        );
        expect(mockJournalSet).toHaveBeenCalledTimes(1);
    });

    it("importFromCSV says how many stored trades the file replaces (BUG-1075)", async () => {
        mockEntries.push({ id: "1" } as unknown as JournalEntry);
        const csv = [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
            "1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000",
            "2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000",
        ].join("\n");

        class MockReader {
            onerror: (() => void) | null = null;
            onload: ((e: ProgressEvent<FileReader>) => void) | null = null;
            readAsText() {
                this.onload?.({ target: { result: csv } } as unknown as ProgressEvent<FileReader>);
            }
        }
        globalThis.FileReader = MockReader as unknown as typeof FileReader;

        app.importFromCSV(new File([csv], "replace.csv", { type: "text/csv" }));
        await new Promise((r) => setTimeout(r, 10));

        expect(mockModalShow).toHaveBeenCalledWith(
            "modals.import.title",
            'modals.import.message:{"values":{"count":2,"shown":"2"}} modals.import.replaceNote:{"values":{"count":1,"shown":"1"}}',
            "confirm",
        );
    });

    const importText = async (csv: string) => {
        class MockReader {
            onerror: (() => void) | null = null;
            onload: ((e: ProgressEvent<FileReader>) => void) | null = null;
            readAsText() {
                this.onload?.({ target: { result: csv } } as unknown as ProgressEvent<FileReader>);
            }
        }
        globalThis.FileReader = MockReader as unknown as typeof FileReader;
        app.importFromCSV(new File([csv], "import.csv", { type: "text/csv" }));
        await new Promise((r) => setTimeout(r, 10));
    };

    const twoRows = (second: string) =>
        [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
            "1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000",
            second,
        ].join("\n");

    it("importFromCSV states skipped rows in the confirmation (BUG-1075)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Offen,3000"));

        expect(mockModalShow.mock.calls[0][1]).toContain(
            'modals.import.skippedNoteColumns:{"values":{"count":1,"shown":"1","columns":"Status"}}',
        );
    });

    it("importFromCSV asks again when the replaced count changes (BUG-1075)", async () => {
        mockModalShow.mockImplementationOnce(async () => {
            mockEntries.push({ id: "1" } as unknown as JournalEntry);
            return true;
        });
        mockModalShow.mockImplementationOnce(async () => false);

        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));

        expect(mockModalShow).toHaveBeenCalledTimes(2);
        expect(mockModalShow.mock.calls[1][1]).toContain("modals.import.replaceNote");
        expect(mockJournalSet).not.toHaveBeenCalled();
    });

    it.each([
        ["in the confirmation", "2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"],
        ["in the warning when no row is left", "2,2026-02-01,10:00:00,ETHUSDT,Short,Offen,3000"],
    ])("importFromCSV says %s which stored trades stay unchanged (BUG-1075)", async (where, second) => {
        mockEntries.push({ id: "1" } as unknown as JournalEntry);
        mockModalShow.mockImplementation(async () => false);
        const first = where === "in the confirmation" ? "1,,10:00:00,BTCUSDT,Long,Won,50000" : "1,2026-02-01,10:00:00,BTCUSDT,Long,Offen,50000";
        await importText(["ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg", first, second].join("\n"));

        const shown =
            where === "in the confirmation"
                ? String(mockModalShow.mock.calls[0][1])
                : String(mockShowToast.mock.calls[0][0]);
        expect(shown).toContain('modals.import.skippedKeptNote:{"values":{"count":1,"shown":"1"}}');
    });

    it("exportToCSV exports allStoredEntries including beyondLimit from a real JournalManager", async () => {
        const actualJournal = await vi.importActual<typeof import("../stores/journal.svelte")>(
            "../stores/journal.svelte",
        );
        const { normalizeJournalEntry } = await import("../lib/journalEntry");
        const realManager = new actualJournal.JournalManager();
        for (let i = 0; i < 1005; i++) {
            realManager.addEntry(
                normalizeJournalEntry({
                    id: i === 0 ? "overflow-oldest-1" : `trade-${i}`,
                    date: new Date(Date.UTC(2025, 0, 1) + i * 60_000).toISOString(),
                    exitDate: new Date(Date.UTC(2025, 0, 1) + i * 60_000).toISOString(),
                    symbol: i === 0 ? "ETHUSDT" : "BTCUSDT",
                    tradeType: "long",
                    status: "Won",
                    accountSize: "1000",
                    riskPercentage: "1",
                    leverage: "5",
                    fees: "0",
                    entryPrice: "2000",
                    stopLossPrice: "1900",
                    totalRR: "2",
                    totalNetProfit: "200",
                    riskAmount: "100",
                    totalFees: "0",
                    maxPotentialProfit: "200",
                    notes: i === 0 ? "overflow-row" : "",
                    targets: [],
                    calculatedTpDetails: [],
                }),
            );
        }
        expect(realManager.entries).toHaveLength(1005);
        expect(realManager.allStoredEntries()).toHaveLength(1005);

        const { journalState } = await import("../stores/journal.svelte");
        const prevAllStored = journalState.allStoredEntries;
        (journalState as { allStoredEntries: () => JournalEntry[] }).allStoredEntries = () =>
            realManager.allStoredEntries();

        const capturedBlobs: Blob[] = [];
        URL.createObjectURL = vi.fn((blob: Blob) => {
            capturedBlobs.push(blob);
            return "blob:test";
        });
        URL.revokeObjectURL = vi.fn();
        globalThis.document = {
            createElement: vi.fn(() => ({ href: "", download: "", click: vi.fn() })),
        } as unknown as Document;

        try {
            app.exportToCSV();
            expect(capturedBlobs).toHaveLength(1);
            const csvText = await capturedBlobs[0].text();
            expect(csvText).toContain("overflow-oldest-1");
            expect(csvText).toContain("ETHUSDT");
            expect(csvText).toContain("trade-1004");
        } finally {
            (journalState as { allStoredEntries: () => JournalEntry[] }).allStoredEntries =
                prevAllStored;
            realManager.destroy();
        }
    });
});

describe("BUG-1014 — a status set by hand on a synced open position", () => {
    it.each(["updateTrade", "updateTradeStatus"] as const)("asks for the result: %s", async (write) => {
        mockUpdateEntry.mockClear();
        mockEntries.length = 0;
        mockEntries.push({ id: "s-1", status: "Open", resultIsNet: true, totalNetProfit: new Decimal(7) } as JournalEntry);

        if (write === "updateTrade") await app.updateTrade("s-1", { status: "Won" });
        else await app.updateTradeStatus("s-1", "Won");

        expect(mockUpdateEntry).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ id: "s-1", status: "Open", unresolvedSince: expect.any(String) }),
        );
    });
});
