// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/** BUG-1081: a CSV import in one tab must not remove what another tab saved. */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../stores/types";
import { CONSTANTS } from "../lib/constants";
import { safeLocalStorage } from "../utils/storageWrapper";

const { mockShowToast } = vi.hoisted(() => ({ mockShowToast: vi.fn() }));

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./storageService", () => ({
  storageService: { getItem: vi.fn(async () => null), setItem: vi.fn(async () => {}) },
}));
vi.mock("./marketWatcher", () => ({ marketWatcher: {} }));
vi.mock("./connectionManager", () => ({ connectionManager: {} }));
vi.mock("./dataRepairService", () => ({
  dataRepairService: { scanForMissingAtr: vi.fn(() => 0), repairMissingAtr: vi.fn(async () => {}) },
}));
vi.mock("../locales/i18n", () => ({
  _: {
    subscribe: (fn: (val: (key: string) => string) => void) => {
      fn((key: string) => key);
      return () => {};
    },
  },
}));
vi.mock("../stores/ui.svelte", () => ({
  uiState: { showToast: mockShowToast, showError: vi.fn(), showFeedback: vi.fn() },
}));
vi.mock("../stores/modal.svelte", () => ({ modalState: { show: vi.fn() } }));
vi.mock("../stores/settings.svelte", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stores/settings.svelte")>();
  return { ...actual, settingsState: { useUtcDateParsing: true, journalPaperTrades: true } };
});

import { app } from "./app";
import { buildImportPlan, emptyChoices } from "./csvImportReview";
import { journalState } from "../stores/journal.svelte";
import { JournalStorageService, journalStorageService } from "./journalStorageService";

const CSV = [
  "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg",
  "csv-1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000",
].join("\n");

function entry(id: string): JournalEntry {
  return {
    id,
    date: "2026-08-31T10:00:00.000Z",
    exitDate: "2026-08-31T11:00:00.000Z",
    symbol: "ETHUSDT",
    tradeType: "long",
    status: "Lost",
    totalNetProfit: new Decimal("-250"),
    riskAmount: new Decimal("100"),
    targets: [],
    calculatedTpDetails: [],
  } as unknown as JournalEntry;
}

/** What the device holds, read the way a freshly opened tab reads it. */
async function storedIds(): Promise<string[]> {
  const result = await openOtherTab().loadAll();
  if (result.status !== "ready") throw new Error(result.status);
  return result.entries.map((e) => String(e.id)).sort();
}

/** Closed after each test, so a failed one does not block the next. */
const otherTabs: JournalStorageService[] = [];
function openOtherTab(): JournalStorageService {
  const tab = new JournalStorageService();
  otherTabs.push(tab);
  return tab;
}

async function importCsv(duringReview: () => Promise<unknown>): Promise<void> {
  let flushed = false;
  const flush = journalState.flush.bind(journalState);
  const spy = vi.spyOn(journalState, "flush").mockImplementation(async () => {
    const stored = await flush();
    flushed = true;
    return stored;
  });
  app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
    await duringReview();
    return emptyChoices();
  });
  await vi.waitFor(() => expect(flushed).toBe(true), { timeout: 5000 });
  spy.mockRestore();
}

describe("BUG-1081 — CSV import beside another tab", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    await journalState.reload({ discardPending: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (journalStorageService.isRestoreHeld) await journalStorageService.endRestore();
    for (const tab of otherTabs.splice(0)) await tab.close();
  });

  it("asks for no decision when the journal cannot be read", async () => {
    const review = vi.fn(async () => emptyChoices());
    const commit = vi.spyOn(journalStorageService, "commitChanges");
    vi.spyOn(journalStorageService, "loadAll").mockResolvedValue({
      status: "error",
      error: new Error("IDB gone"),
    });

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), review);

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.unreadableKept", "error"),
    );
    expect(review).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it("keeps a trade another tab booked while the import was open", async () => {
    const otherTab = openOtherTab();

    await importCsv(() => otherTab.commitChanges({ upserts: [entry("loss-other-tab")] }));

    const both = [expect.stringMatching(/^csv-/), "loss-other-tab"];
    expect(await storedIds()).toEqual(both);
    // The daily loss limit reads the store, so this tab has to see it too.
    expect(journalState.entries.map((e) => String(e.id)).sort()).toEqual(both);
  });

  it("plans the import from what the device holds, not from the tab's old copy", async () => {
    const otherTab = openOtherTab();
    // Imported once here, then edited in the other tab.
    await importCsv(async () => {});
    const [imported] = journalState.entries;
    await otherTab.loadAll();
    await otherTab.commitChanges({ upserts: [{ ...imported, notes: "other tab" }] });

    let seenByReview: string | undefined;
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      seenByReview = journalState.entries[0]?.notes;
      return null;
    });

    await vi.waitFor(() => expect(seenByReview).toBe("other tab"));
  });

  it("takes no import into a journal it could not load", () => {
    const hydrationState = journalState.hydrationState;
    journalState.hydrationState = "error";

    expect(journalState.importEntries([entry("late")])).toBe(false);
    expect(journalState.entries).toEqual([]);
    journalState.hydrationState = hydrationState;
  });

  it("takes no import while a restore is running", () => {
    journalStorageService.beginRestore();

    expect(journalState.importEntries([entry("late")])).toBe(false);
    expect(journalState.entries).toEqual([]);
  });

  it("takes no import while the whole journal is still to be written", async () => {
    journalState.set([entry("kept")]);

    expect(journalState.importEntries([entry("late")])).toBe(false);
    expect(journalState.entries.map((e) => String(e.id))).toEqual(["kept"]);
    expect(await journalState.flush()).toBe(true);
  });

  it("takes no import while the whole journal is being written", async () => {
    let release!: (committed: boolean) => void;
    const commit = vi
      .spyOn(journalStorageService, "commitChanges")
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => (release = resolve)));
    journalState.set([entry("kept")]);
    const flushing = journalState.flush();
    await vi.waitFor(() => expect(commit).toHaveBeenCalled());

    const taken = journalState.importEntries([entry("late")]);
    // Released first, so that a failure does not leave the write hanging.
    release(true);
    expect(taken).toBe(false);
    expect(await flushing).toBe(true);
  });

  it("says that a restore is running when it starts during the import", async () => {
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      journalStorageService.beginRestore();
      return emptyChoices();
    });

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.restoreInProgress", "error"),
    );
    expect(mockShowToast).not.toHaveBeenCalledWith("journal.unreadableKept", "error");
  });

  it("imports nothing when the journal is reloaded again while it is being read", async () => {
    const commit = vi.spyOn(journalStorageService, "commitChanges");
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      const loadAll = journalStorageService.loadAll.bind(journalStorageService);
      vi.spyOn(journalStorageService, "loadAll").mockImplementationOnce(() => {
        void journalState.reload();
        return loadAll();
      });
      return emptyChoices();
    });

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.csvJournalReloaded", "error"),
    );
    expect(commit).not.toHaveBeenCalled();
  });

  it("says so when the imported trades could not be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      vi.spyOn(journalStorageService, "commitChanges").mockRejectedValue(new Error("IDB full"));
      return emptyChoices();
    });

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.csvNotSaved", "error"),
    );
  });

  it("does not read the journal again while a restore is running", async () => {
    const loadAll = vi.spyOn(journalStorageService, "loadAll");
    journalStorageService.beginRestore();

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => emptyChoices());

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.restoreInProgress", "error"),
    );
    expect(loadAll).not.toHaveBeenCalled();
  });

  it("imports nothing while a factory reset is deleting the journal", async () => {
    vi.spyOn(journalState, "isDeviceResetting", "get").mockReturnValue(true);
    const commit = vi.spyOn(journalStorageService, "commitChanges");

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => emptyChoices());

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.csvJournalReloaded", "error"),
    );
    expect(commit).not.toHaveBeenCalled();
  });

  it("says that nothing was saved when the store refuses the import", async () => {
    vi.spyOn(journalState, "importEntries").mockReturnValue(false);

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => emptyChoices());

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.saveError", "error"),
    );
  });

  it("does not warn about unsaved trades when the import writes none", async () => {
    const flush = vi.spyOn(journalState, "flush").mockResolvedValue(false);
    const [row] = buildImportPlan(CSV, [], emptyChoices(), { useUtcDateParsing: true }).writes;
    // Known when the review began and gone now: deleted meanwhile, not written.
    const choices = { ...emptyChoices(), known: new Set([String(row.id).toLowerCase()]) };

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => choices);

    await vi.waitFor(() => expect(flush).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockShowToast).not.toHaveBeenCalledWith("journal.csvNotSaved", "error");
  });

  it("imports nothing when the journal cannot be read again", async () => {
    await importCsv(async () => {});
    mockShowToast.mockClear();
    const commit = vi.spyOn(journalStorageService, "commitChanges");

    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      vi.spyOn(journalStorageService, "loadAll").mockResolvedValue({
        status: "error",
        error: new Error("IDB gone"),
      });
      return emptyChoices();
    });

    await vi.waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("journal.unreadableKept", "error"),
    );
    expect(commit).not.toHaveBeenCalled();
  });
});

describe("BUG-1086 — a cancel forced by a collision", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    await journalState.reload({ discardPending: true });
  });
  afterEach(() => vi.restoreAllMocks());

  it("holds the rows and writes nothing", async () => {
    const commit = vi.spyOn(journalStorageService, "commitChanges");
    const held = {
      key: "a", row: 2, id: "1", symbol: "BTCUSDT", status: "Lost", amount: "-80", paper: false, open: false,
    };
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => ({
      ...emptyChoices(),
      heldOnCancel: [held],
    }));
    await vi.waitFor(() => expect(mockShowToast).toHaveBeenCalledWith("journal.csvIdCollision", "error"), {
      timeout: 5000,
    });
    expect(JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY) ?? "[]")).toEqual([held]);
    expect(journalState.entries).toHaveLength(0);
    expect(commit).not.toHaveBeenCalled();
  });
});

describe("BUG-1086 — an import the app gives up holds what it would have booked", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    await journalState.reload({ discardPending: true });
  });
  afterEach(() => vi.restoreAllMocks());

  const heldIds = (): string[] =>
    JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY) ?? "[]").map(
      (r: { id: string }) => r.id,
    );
  const run = async (toast: string, duringReview: () => unknown = () => {}) => {
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
      duringReview();
      return emptyChoices();
    });
    await vi.waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(toast, "error"), { timeout: 5000 });
  };

  it("after the journal could not be read again", async () => {
    await run("journal.csvJournalReloaded", () => vi.spyOn(journalState, "reload").mockResolvedValue(false));
    expect(heldIds()).toEqual(["csv-1"]);
  });

  it("after the journal refused the write", async () => {
    vi.spyOn(journalState, "importEntries").mockReturnValue(false);
    await run("journal.saveError");
    expect(heldIds()).toEqual(["csv-1"]);
  });

  it("after the save failed", async () => {
    vi.spyOn(journalStorageService, "commitChanges").mockRejectedValue(new Error("disk full"));
    await run("journal.csvNotSaved");
    expect(heldIds()).toEqual(["csv-1"]);
  });

  it("holds nothing once saved", async () => {
    app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => emptyChoices());
    await vi.waitFor(() => expect(journalState.entries).toHaveLength(1), { timeout: 5000 });
    await journalState.flush();
    expect(heldIds()).toEqual([]);
  });
});

/** The store of held rows refuses every write. */
function refuseHold() {
  // Spied on the wrapper: a spy on happy-dom's localStorage outlives its test.
  const set = safeLocalStorage.setItem.bind(safeLocalStorage);
  vi.spyOn(safeLocalStorage, "setItem").mockImplementation((key: string, value: string) =>
    key === CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY ? false : set(key, value),
  );
}

describe("BUG-1086 — every abort holds, and says what happened", () => {
  const HEAD = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg,Is Paper";
  const MIXED = [HEAD, "1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,", "2,2026-02-01,10:00:00,ETHUSDT,Short,WIN,3000,"].join("\n");
  const PAPER = [HEAD, "1,2026-02-01,10:00:00,BTCUSDT,Long,Won,50000,true"].join("\n");

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    await journalState.reload({ discardPending: true });
  });
  afterEach(() => vi.restoreAllMocks());

  const heldIds = (): string[] =>
    JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY) ?? "[]")
      .map((r: { id: string }) => r.id)
      .sort();
  const run = async (text: string, toast: string, duringReview: () => unknown = () => {}) => {
    app.importFromCSV(new File([text], "m.csv", { type: "text/csv" }), async () => {
      duringReview();
      return emptyChoices();
    });
    await vi.waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(toast, "error"), { timeout: 5000 });
  };

  it("holds booked and skipped rows of an import given up after the review", async () => {
    await run(MIXED, "journal.csvJournalReloaded", () => vi.spyOn(journalState, "reload").mockResolvedValue(false));
    expect(heldIds()).toEqual(["1", "2"]);
  });

  it("holds the file's rows when given up before the review", async () => {
    vi.spyOn(journalState, "reload").mockResolvedValue(false);
    await run(MIXED, "journal.csvJournalReloaded");
    expect(heldIds()).toEqual(["1", "2"]);
  });

  it("holds the file's rows when the journal cannot be read", async () => {
    vi.spyOn(journalState, "hydrationState", "get").mockReturnValue("error");
    await run(MIXED, "journal.unreadableKept");
    expect(heldIds()).toEqual(["1", "2"]);
  });

  it("holds after an error thrown while booking", async () => {
    vi.spyOn(journalState, "importEntries").mockImplementation(() => {
      throw new Error("boom");
    });
    await run(CSV, "boom");
    expect(heldIds()).toEqual(["csv-1"]);
  });

  it("never holds a paper row", async () => {
    vi.spyOn(journalStorageService, "commitChanges").mockRejectedValue(new Error("disk full"));
    await run(PAPER, "journal.csvNotSaved");
    expect(heldIds()).toEqual([]);
  });

  it("does not claim nothing was imported when only the hold fails after booking", async () => {
    vi.spyOn(journalStorageService, "commitChanges").mockRejectedValue(new Error("disk full"));
    refuseHold();
    await run(CSV, "journal.csvNotSavedNotHeld");
    expect(mockShowToast).not.toHaveBeenCalledWith("journal.csvUnresolvedNotStored", "error");
  });
});

describe("BUG-1086 — a thrown error holds exactly what is not saved", () => {
  const HEAD = "ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg";
  const FILE = (status: string) => [HEAD, `1,2026-02-01,10:00:00,BTCUSDT,Long,${status},50000`].join("\n");

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    await journalStorageService.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    await journalState.reload({ discardPending: true });
  });
  afterEach(() => vi.restoreAllMocks());

  const heldIds = (): string[] =>
    JSON.parse(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY) ?? "[]").map(
      (r: { id: string }) => r.id,
    );
  const run = async (text: string) => {
    app.importFromCSV(new File([text], "t.csv", { type: "text/csv" }), async (file, options) => {
      const choices = emptyChoices();
      for (const c of buildImportPlan(file, journalState.entries, choices, options).changes) {
        choices.changes.set(c.key, { choice: "replace", seen: c.fingerprint });
      }
      return choices;
    });
    await vi.waitFor(() => expect(mockShowToast).toHaveBeenCalledWith("boom", "error"), { timeout: 5000 });
  };
  const booms = () => {
    throw new Error("boom");
  };

  it("holds what was still to be booked, not what already stands", async () => {
    journalState.importEntries(buildImportPlan(FILE("Won"), [], emptyChoices(), { useUtcDateParsing: true }).writes);
    await journalState.flush();
    vi.spyOn(journalState, "importEntries").mockImplementation(booms);
    await run([FILE("Won"), "2,2026-02-01,11:00:00,ETHUSDT,Short,Lost,3000"].join("\n"));
    expect(heldIds()).toEqual(["2"]);
  });

  it("holds nothing once the trades are saved", async () => {
    const flush = journalState.flush.bind(journalState);
    vi.spyOn(journalState, "flush").mockImplementation(async () => {
      const saved = await flush();
      vi.spyOn(journalState, "allStoredEntries").mockImplementation(booms);
      return saved;
    });
    await run(FILE("Lost"));
    expect(heldIds()).toEqual([]);
  });

  it("does not speak of imported trades when nothing was booked", async () => {
    vi.spyOn(journalState, "importEntries").mockImplementation(booms);
    refuseHold();
    await run(FILE("Lost"));
    expect(mockShowToast).toHaveBeenCalledWith("journal.csvUnresolvedNotStored", "error");
    expect(mockShowToast).not.toHaveBeenCalledWith("journal.csvNotSavedNotHeld", "error");
  });
});
