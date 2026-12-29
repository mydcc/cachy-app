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
import { emptyChoices } from "./csvImportReview";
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
  const result = await new JournalStorageService().loadAll();
  if (result.status !== "ready") throw new Error(result.status);
  return result.entries.map((e) => String(e.id)).sort();
}

async function importCsv(duringReview: () => Promise<unknown>): Promise<void> {
  const done = new Promise<void>((resolve) => {
    const flush = journalState.flush.bind(journalState);
    vi.spyOn(journalState, "flush").mockImplementation(async () => {
      const stored = await flush();
      resolve();
      return stored;
    });
  });
  app.importFromCSV(new File([CSV], "other.csv", { type: "text/csv" }), async () => {
    await duringReview();
    return emptyChoices();
  });
  await done;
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps a trade another tab booked while the import was open", async () => {
    const otherTab = new JournalStorageService();

    await importCsv(() => otherTab.commitChanges({ upserts: [entry("loss-other-tab")] }));

    const both = [expect.stringMatching(/^csv-/), "loss-other-tab"];
    expect(await storedIds()).toEqual(both);
    // The daily loss limit reads the store, so this tab has to see it too.
    expect(journalState.entries.map((e) => String(e.id)).sort()).toEqual(both);
    await otherTab.close();
  });

  it("plans the import from what the device holds, not from the tab's old copy", async () => {
    const otherTab = new JournalStorageService();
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
    await otherTab.close();
  });

  it("takes no import into a journal it could not load", () => {
    const hydrationState = journalState.hydrationState;
    journalState.hydrationState = "error";

    expect(journalState.importEntries([entry("late")])).toBe(false);
    expect(journalState.entries).toEqual([]);
    journalState.hydrationState = hydrationState;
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
