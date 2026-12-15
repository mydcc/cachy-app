// @vitest-environment jsdom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { Decimal } from "decimal.js";
import type { JournalEntry } from "../../stores/types";
import { CONSTANTS } from "../../lib/constants";

const mockExportToCSV = vi.fn();
const mockCreateBackup = vi.fn();
const mockModalShow = vi.fn();

vi.mock("../../services/app", () => ({
  app: {
    importFromCSV: vi.fn(),
    deleteTrade: vi.fn(),
    updateTrade: vi.fn(),
    syncBitunixHistory: vi.fn(),
    exportToCSV: (...args: unknown[]) => mockExportToCSV(...args),
    clearJournal: vi.fn(),
  },
}));

vi.mock("../../services/backupService", () => ({
  createBackup: (...args: unknown[]) => mockCreateBackup(...args),
}));

vi.mock("../../stores/modal.svelte", () => ({
  modalState: {
    show: (...args: unknown[]) => mockModalShow(...args),
  },
}));

import JournalContent from "./JournalContent.svelte";
import { journalStorageService } from "../../services/journalStorageService";
import { journalState } from "../../stores/journal.svelte";
import { uiState } from "../../stores/ui.svelte";
import {
  BACKUP_REMINDER_INTERVAL_MS,
  recordExternalBackup,
} from "../../services/backupReminderService";

function makeEntries(count: number): JournalEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t-${i}`,
    date: "2026-01-01T00:00:00.000Z",
    exitDate: "2026-01-01T01:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Won",
    accountSize: new Decimal(1000),
    riskPercentage: new Decimal(1),
    leverage: new Decimal(1),
    fees: new Decimal(0),
    entryPrice: new Decimal(50000),
    stopLossPrice: new Decimal(49000),
    totalRR: new Decimal(1),
    totalNetProfit: new Decimal(10),
    riskAmount: new Decimal(10),
    totalFees: new Decimal(0),
    maxPotentialProfit: new Decimal(10),
    notes: "",
    targets: [],
    calculatedTpDetails: [],
    isManual: true,
    isPaper: false,
  })) as JournalEntry[];
}

describe("FEAT-0966 — proactive local backup reminder UI", () => {
  let host: HTMLDivElement;
  let mounted: object | null = null;

  beforeEach(() => {
    localStorage.clear();
    mockExportToCSV.mockReset();
    mockCreateBackup.mockReset();
    mockModalShow.mockReset();
    vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
      used: 1024,
      quota: 500 * 1024 * 1024,
      percentUsed: 1,
      localStorageUsed: 1024,
      level: "ok",
    });
    journalState.hydrationState = "ready";
    journalState.entries = makeEntries(12);
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (mounted) {
      unmount(mounted);
      mounted = null;
    }
    host.remove();
    vi.restoreAllMocks();
  });

  it("is hidden when journal has fewer than 10 entries", async () => {
    journalState.entries = makeEntries(5);
    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();

    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).toBeNull();
  });

  it("uses the shared encryption-choice flow on Export JSON and hides on completion", async () => {
    mockModalShow
      .mockResolvedValueOnce(true) // confirm: encrypt backup
      .mockResolvedValueOnce("secret-pw"); // prompt: password
    mockCreateBackup.mockImplementation(async () => {
      recordExternalBackup();
      return { downloaded: true, journalIncluded: true };
    });

    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();

    const banner = host.querySelector('[data-testid="journal-backup-reminder-banner"]');
    expect(banner).not.toBeNull();

    const jsonBtn = host.querySelector<HTMLButtonElement>("#journal-backup-reminder-json");
    expect(jsonBtn).not.toBeNull();
    jsonBtn!.click();
    await vi.waitFor(() => {
      expect(mockCreateBackup).toHaveBeenCalledWith("secret-pw");
    });
    flushSync();

    expect(mockModalShow).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).toBeNull();
  });

  it("shows an error toast when backup download omits journal or rejects", async () => {
    const showErrorSpy = vi.spyOn(uiState, "showError").mockImplementation(() => {});
    mockModalShow.mockResolvedValue(false); // unencrypted
    mockCreateBackup.mockResolvedValueOnce({ downloaded: true, journalIncluded: false });

    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();

    const jsonBtn = host.querySelector<HTMLButtonElement>("#journal-backup-reminder-json");
    jsonBtn!.click();
    await vi.waitFor(() => {
      expect(showErrorSpy).toHaveBeenCalledTimes(1);
    });

    mockCreateBackup.mockRejectedValueOnce(new Error("boom"));
    jsonBtn!.click();
    await vi.waitFor(() => {
      expect(showErrorSpy).toHaveBeenCalledTimes(2);
    });
  });

  it("renders overdue day count when last backup is >= 30 days old", async () => {
    recordExternalBackup(Date.now() - BACKUP_REMINDER_INTERVAL_MS - 5 * 86_400_000);
    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();

    const banner = host.querySelector('[data-testid="journal-backup-reminder-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("35");
  });

  it("wires Export CSV and Remind later snooze", async () => {
    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();

    const csvBtn = host.querySelector<HTMLButtonElement>("#journal-backup-reminder-csv");
    expect(csvBtn).not.toBeNull();
    csvBtn!.click();
    expect(mockExportToCSV).toHaveBeenCalledTimes(1);

    const snoozeBtn = host.querySelector<HTMLButtonElement>("#journal-backup-reminder-snooze");
    expect(snoozeBtn).not.toBeNull();
    snoozeBtn!.click();
    flushSync();

    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).toBeNull();
  });

  it("yields to quota warning banner and reappears once quota warning is dismissed", async () => {
    vi.spyOn(journalStorageService, "getQuotaStatus").mockResolvedValue({
      used: 85 * 1024 * 1024,
      quota: 100 * 1024 * 1024,
      percentUsed: 85,
      localStorageUsed: 1024,
      level: "warning",
    });

    mounted = mount(JournalContent, { target: host }) as object;
    await vi.waitFor(() => {
      flushSync();
      expect(host.querySelector('[data-testid="journal-quota-banner"]')).not.toBeNull();
    });
    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).toBeNull();

    const dismissBtn = host.querySelector<HTMLButtonElement>("#journal-quota-dismiss");
    expect(dismissBtn).not.toBeNull();
    dismissBtn!.click();
    flushSync();

    expect(host.querySelector('[data-testid="journal-quota-banner"]')).toBeNull();
    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).not.toBeNull();
  });

  it("reacts to cross-tab StorageEvent updates on cachy_backup_reminder_v1", async () => {
    mounted = mount(JournalContent, { target: host }) as object;
    await Promise.resolve();
    flushSync();
    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).not.toBeNull();

    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY,
      JSON.stringify({ lastBackupAt: Date.now(), snoozedUntil: null }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: CONSTANTS.LOCAL_STORAGE_BACKUP_REMINDER_KEY }),
    );
    flushSync();

    expect(host.querySelector('[data-testid="journal-backup-reminder-banner"]')).toBeNull();
  });
});
