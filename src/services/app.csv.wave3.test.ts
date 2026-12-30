import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Decimal from "decimal.js";
import type { JournalEntry } from "../stores/types";
import { CONSTANTS } from "../lib/constants";

const {
    mockShowToast,
    mockAsk,
    mockJournalImport,
    mockJournalFlush,
    mockEntries,
    mockUpdateEntry,
    restore,
} = vi.hoisted(() => ({
    mockShowToast: vi.fn(),
    mockAsk: vi.fn(),
    mockJournalImport: vi.fn(),
    mockJournalFlush: vi.fn(async () => {}),
    mockEntries: [] as JournalEntry[],
    mockUpdateEntry: vi.fn(),
    restore: { running: false },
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
    modalState: { show: vi.fn() },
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
        ready: Promise.resolve(),
        get entries() {
            return mockEntries;
        },
        allStoredEntries: () => mockEntries,
        importEntries: mockJournalImport,
        reload: vi.fn(async () => true),
        get isRestoring() {
            return restore.running;
        },
        clear: vi.fn(),
        updateEntry: mockUpdateEntry,
        flush: mockJournalFlush,
    },
}));

import { app } from "./app";
import { modalState } from "../stores/modal.svelte";
import { csvService } from "./csvService";
import { buildImportPlan, emptyChoices } from "./csvImportReview";
import { importUnresolved } from "../stores/importUnresolved.svelte";

describe("BUG-0951 — app CSV export/import error handling and Blob download", () => {
    let originalFileReader: typeof FileReader;
    let originalCreateObjectURL: typeof URL.createObjectURL;
    let originalRevokeObjectURL: typeof URL.revokeObjectURL;
    let originalDocument: typeof document | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        mockEntries.length = 0;
        mockAsk.mockImplementation(async () => emptyChoices());
        // As the store does: what is imported is added to or replaces what it holds.
        mockJournalImport.mockImplementation((list: JournalEntry[]) => {
            for (const entry of list) {
                const at = mockEntries.findIndex((e) => String(e.id) === String(entry.id));
                if (at === -1) mockEntries.push(entry);
                else mockEntries[at] = entry;
            }
            return true;
        });
        mockJournalFlush.mockResolvedValue(true);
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

        app.importFromCSV(new File(["bad"], "bad.csv", { type: "text/csv" }), mockAsk);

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

        app.importFromCSV(new File(["ColA,ColB\n1,2"], "invalid.csv", { type: "text/csv" }), mockAsk);
        await Promise.resolve();

        expect(mockShowToast).toHaveBeenCalledWith(
            expect.stringContaining("journal.csvMissingColumns"),
            "error",
        );
        expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY)).toBeNull();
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

        app.importFromCSV(new File([csvWithSkipped], "partial.csv", { type: "text/csv" }), mockAsk);
        await new Promise((r) => setTimeout(r, 10));

        expect(mockShowToast).toHaveBeenCalledWith(
            'journal.csvSkippedRowsColumns:{"values":{"count":"1","columns":"Datum"}}',
            "warning",
        );
        expect(mockJournalImport).toHaveBeenCalledTimes(1);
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
        app.importFromCSV(new File([csv], "import.csv", { type: "text/csv" }), mockAsk);
        await new Promise((r) => setTimeout(r, 10));
    };

    const twoRows = (second: string) =>
        [
            "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
            "1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000",
            second,
        ].join("\n");

    it("importFromCSV writes what was decided in the review (BUG-1075)", async () => {
        mockEntries.push({ id: "1", date: "2026-02-01T10:00:00.000Z", symbol: "BTCUSDT", tradeType: "long", status: "Open" } as JournalEntry);

        const rows = twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000");
        await importText(rows.replace("Long,Won,50000", "Long,Open,50000"));

        expect(mockAsk).toHaveBeenCalledTimes(1);
        const written = mockJournalImport.mock.calls[0][0] as JournalEntry[];
        expect(written.map((e) => [e.id, e.status, e.entryPrice?.toString()])).toEqual([
            ["1", "Open", "50000"],
            ["2", "Lost", "3000"],
        ]);
    });

    it("adds no second message when a running restore refused the import (BUG-1083)", async () => {
        // The restore starts after the journal was read, before the write.
        mockJournalImport.mockImplementationOnce(() => {
            restore.running = true;
            return false;
        });
        try {
            await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        } finally {
            restore.running = false;
        }
        expect(mockJournalImport).toHaveBeenCalledTimes(1);
        expect(mockShowToast).not.toHaveBeenCalledWith("journal.unreadableKept", "error");
    });

    it("importFromCSV writes nothing when the review is cancelled", async () => {
        mockAsk.mockImplementation(async () => null);

        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));

        expect(mockJournalImport).not.toHaveBeenCalled();
    });

    it("importFromCSV says which stored trades stay unchanged when no row is left (BUG-1075)", async () => {
        mockEntries.push({ id: "1" } as unknown as JournalEntry);

        await importText(
            ["ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg", "1,,10:00:00,BTCUSDT,Long,Won,50000"].join("\n"),
        );

        expect(mockAsk).not.toHaveBeenCalled();
        expect(String(mockShowToast.mock.calls[0][0])).toContain(
            'modals.import.skippedKeptNote:{"values":{"count":1,"shown":"1"}}',
        );
    });

    const held = () => importUnresolved.list.rows.map((r) => [r.id, r.column]);

    it("importFromCSV keeps the rows that did not reach the journal (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        expect(held()).toEqual([["2", "Status"]]);
    });

    it("importFromCSV keeps them when no row can be read at all (FEAT-1079)", async () => {
        await importText(["ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg", "1,,10:00:00,BTCUSDT,Long,Won,50000"].join("\n"));
        expect(held()).toEqual([["1", "Datum"]]);
    });

    it("importFromCSV keeps nothing when the review is cancelled (FEAT-1079)", async () => {
        mockAsk.mockImplementation(async () => null);
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        expect(held()).toEqual([]);
    });

    it("importFromCSV releases a row once its trade is in the journal (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        expect(held()).toEqual([]);
    });

    it("importFromCSV keeps a row whose corrected trade is still open (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Open,3000"));
        expect(held()).toEqual([["2", "Status"]]);
    });

    it("importFromCSV writes nothing when the rows cannot be stored (FEAT-1079)", async () => {
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY, "not json");
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        expect(mockJournalImport).not.toHaveBeenCalled();
        expect(mockShowToast).toHaveBeenCalledWith("journal.csvUnresolvedNotStored", "error");
    });

    const winThen = async (second: string) => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        await importText(twoRows(second));
    };

    it("importFromCSV keeps a row while the journal could not be saved (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        mockJournalFlush.mockResolvedValue(false);
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        // BUG-1086: the loss that was not saved holds too.
        expect(held()).toEqual([["2", "Status"], ["2", undefined]]);
    });

    it("importFromCSV releases no row against a paper trade (FEAT-1079)", async () => {
        mockEntries.push({ id: "2", date: "2026-02-01T10:00:00.000Z", symbol: "ETHUSDT", tradeType: "short", status: "Lost", isPaper: true } as JournalEntry);
        await winThen("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3100");
        expect(held()).toEqual([["2", "Status"]]);
    });

    it("importFromCSV releases a row whose trade already stands in the journal (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        const corrected = twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000");
        const { entries } = csvService.parseCSVContentDetailed(corrected, { useUtcDateParsing: true });
        mockEntries.push(...entries);
        await importText(corrected);
        expect(held()).toEqual([]);
        expect(mockShowToast).not.toHaveBeenCalledWith(
            "journal.unresolvedImport.notReleased",
            "error",
        );
    });

    it("importFromCSV keeps a row whose trade left the journal while it was saved (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        mockJournalFlush.mockImplementation(async () => {
            mockEntries.length = 0;
            return true;
        });
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        expect(held()).toEqual([["2", "Status"]]);
    });

    it("importFromCSV keeps a row whose trade is not the one that was saved (BUG-1082)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        mockJournalFlush.mockImplementation(async () => {
            // Every trade is replaced while the save runs, so none is known to be saved.
            mockEntries.splice(0, mockEntries.length, ...mockEntries.map((e) => ({ ...e })));
            return true;
        });
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        expect(held()).toEqual([["2", "Status"]]);
        expect(mockShowToast).toHaveBeenCalledWith("journal.unresolvedImport.notReleased", "error");
    });

    it("importFromCSV says the rows stay held when the journal could not be saved (BUG-1082)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        mockJournalFlush.mockImplementation(async () => false);
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        // BUG-1086: the loss that was not saved holds too.
        expect(held()).toEqual([["2", "Status"], ["2", undefined]]);
        expect(mockShowToast).toHaveBeenCalledWith("journal.unresolvedImport.notReleased", "error");
    });

    it("importFromCSV says when held rows could not be released (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        const remove = vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
            throw new Error("denied");
        });
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,Lost,3000"));
        remove.mockRestore();
        expect(mockShowToast).toHaveBeenCalledWith("journal.unresolvedImport.notReleased", "error");
    });

    it("clearJournal keeps the unresolved rows (FEAT-1079)", async () => {
        await importText(twoRows("2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000"));
        vi.mocked(modalState.show).mockResolvedValueOnce(true);
        await app.clearJournal();
        expect(held()).toEqual([["2", "Status"]]);
    });

    it("importFromCSV refuses a file no journal export reaches", () => {
        const big = new File(["x".repeat(5 * 1024 * 1024 + 1)], "big.csv", { type: "text/csv" });

        app.importFromCSV(big, mockAsk);

        expect(mockAsk).not.toHaveBeenCalled();
        expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining("journal.csvTooLarge"), "error");
    });

    it("importFromCSV writes nothing when two writes share an ID", async () => {
        const choices = emptyChoices();
        choices.conflicts.set("1", "all");
        const rows = ["1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000", "1,2026-02-01,10:00:00,BTCUSDT,Long,Lost,50000"];
        const header = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg";
        const split = buildImportPlan([header, ...rows].join("\n"), [], choices, { useUtcDateParsing: true }).writes[1].id;
        mockAsk.mockImplementation(async () => choices);

        const broken = "9,2026-02-01,10:00:00,ETHUSDT,Short,WIN,1";
        await importText([header, ...rows, `${split},2026-02-01,10:00:00,BTCUSDT,Long,Won,9`, broken].join("\n"));
        expect(importUnresolved.list.rows.map((r) => r.id)).toContain("9");

        expect(mockJournalImport).not.toHaveBeenCalled();
        expect(mockShowToast).toHaveBeenCalledWith("journal.csvIdCollision", "error");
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
