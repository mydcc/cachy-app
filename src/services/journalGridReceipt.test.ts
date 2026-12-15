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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({
  browser: true,
}));
import { CONSTANTS } from "../lib/constants";
import {
  JOURNAL_GRID_RECEIPT_MAX_IDS,
  JournalWalHelper,
  readPendingGridFillIdsFromStorage,
} from "./journalWalService";
import { gridJournalHold } from "./alertEngine/liveGridFillHold";
import { liveFillId, type LiveSlotFill } from "./alertEngine/liveGridVenue";
import type { JournalEntry } from "../stores/types";

function makeGridEntry(index: number, dateMs: number): JournalEntry {
  const iso = new Date(dateMs).toISOString();
  return {
    id: `live:ord-${index}:${index}`,
    date: iso,
    exitDate: iso,
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Closed",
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
    origin: "bot",
    botId: "grid-1",
    ruleId: "grid-1",
    isManual: true,
    isPaper: false,
  } as JournalEntry;
}

describe("FEAT-0966 — bounded fail-closed grid-fill receipt", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("caps cachy_journal_grid_ids_v1 at JOURNAL_GRID_RECEIPT_MAX_IDS across 5,500 historical fills (ascending and descending)", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const total = 5500;
    const ascending = Array.from({ length: total }, (_, i) => makeGridEntry(i, baseMs + i * 1000));

    expect(wal.syncGridFillIdsFromEntries(ascending)).toBe(true);
    const rawAsc = JSON.parse(
      localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY) ?? "[]",
    ) as string[];
    expect(rawAsc).toHaveLength(JOURNAL_GRID_RECEIPT_MAX_IDS);
    expect(rawAsc).not.toContain(`live:ord-0:0`);
    expect(rawAsc).toContain(`live:ord-${total - 1}:${total - 1}`);
    expect(rawAsc).toContain(
      `live:ord-${total - JOURNAL_GRID_RECEIPT_MAX_IDS}:${total - JOURNAL_GRID_RECEIPT_MAX_IDS}`,
    );

    const descending = [...ascending].reverse();
    expect(wal.syncGridFillIdsFromEntries(descending, { force: true })).toBe(true);
    const rawDesc = JSON.parse(
      localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY) ?? "[]",
    ) as string[];
    expect(rawDesc).toHaveLength(JOURNAL_GRID_RECEIPT_MAX_IDS);
    expect(rawDesc).not.toContain(`live:ord-0:0`);
    expect(rawDesc).toContain(`live:ord-${total - 1}:${total - 1}`);
  });

  it("prunes oldest settled IDs during incremental upserts beyond JOURNAL_GRID_RECEIPT_MAX_IDS", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const initial = Array.from({ length: JOURNAL_GRID_RECEIPT_MAX_IDS }, (_, i) =>
      makeGridEntry(i, baseMs + i * 1000),
    );
    expect(wal.syncGridFillIdsFromEntries(initial)).toBe(true);

    const extra = Array.from({ length: 25 }, (_, i) =>
      makeGridEntry(JOURNAL_GRID_RECEIPT_MAX_IDS + i, baseMs + (JOURNAL_GRID_RECEIPT_MAX_IDS + i) * 1000),
    );
    expect(wal.updateGridFillIdsForChanges({ upserts: extra })).toBe(true);

    const stored = wal.readGridFillIdsSync();
    expect(stored).not.toBeNull();
    expect(stored!.size).toBe(JOURNAL_GRID_RECEIPT_MAX_IDS);
    expect(stored!.has("live:ord-0:0")).toBe(false);
    expect(stored!.has("live:ord-24:24")).toBe(false);
    expect(stored!.has("live:ord-25:25")).toBe(true);
    expect(
      stored!.has(
        `live:ord-${JOURNAL_GRID_RECEIPT_MAX_IDS + 24}:${JOURNAL_GRID_RECEIPT_MAX_IDS + 24}`,
      ),
    ).toBe(true);
  });

  it("never prunes an older fill that is still queued in fill marks or held by ADR-0032", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const queuedFill: LiveSlotFill = {
      gridId: "grid-1",
      slotIndex: 0,
      leg: "open",
      orderId: "ord-queued-old",
      qty: new Decimal("0.01"),
      price: new Decimal("50000"),
      at: baseMs,
      cumulative: new Decimal("0.010"),
    };
    const expectedQueuedId = liveFillId(queuedFill)!;
    expect(expectedQueuedId).toBe("live:ord-queued-old:0.01");

    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
      JSON.stringify({
        "ord-queued-old": {
          cum: "0.010",
          notional: "500",
          fee: "0",
          feeThrough: "0",
          queued: [
            {
              gridId: "grid-1",
              slotIndex: 0,
              leg: "open",
              orderId: "ord-queued-old",
              qty: "0.01",
              price: "50000",
              at: baseMs,
              cumulative: "0.010",
            },
          ],
        },
      }),
    );
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILLS_HELD_KEY,
      JSON.stringify(["live:ord-held-old:1"]),
    );

    const pending = readPendingGridFillIdsFromStorage();
    expect(pending.has(expectedQueuedId)).toBe(true);
    expect(pending.has("live:ord-held-old:1")).toBe(true);

    const oldQueuedEntry = {
      ...makeGridEntry(0, baseMs),
      id: expectedQueuedId,
    };
    const oldHeldEntry = {
      ...makeGridEntry(1, baseMs + 1000),
      id: "live:ord-held-old:1",
    };
    const newerEntries = Array.from({ length: JOURNAL_GRID_RECEIPT_MAX_IDS + 200 }, (_, i) =>
      makeGridEntry(i + 10, baseMs + (i + 10) * 1000),
    );

    expect(wal.syncGridFillIdsFromEntries([oldQueuedEntry, oldHeldEntry, ...newerEntries])).toBe(
      true,
    );

    const stored = wal.readGridFillIdsSync()!;
    expect(stored.has(expectedQueuedId)).toBe(true);
    expect(stored.has("live:ord-held-old:1")).toBe(true);
    // Non-protected old fills were pruned down to JOURNAL_GRID_RECEIPT_MAX_IDS.
    expect(stored.size).toBe(JOURNAL_GRID_RECEIPT_MAX_IDS + 2);

    // liveGridFillHold sees the queued fill as journalled (not "waiting" when held list is cleared).
    localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILLS_HELD_KEY);
    expect(gridJournalHold("grid-1")).toBeNull();
  });

  it("keeps liveGridFillHold fail-closed ('waiting') when an active fill is unjournalled", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const entries = Array.from({ length: 1200 }, (_, i) => makeGridEntry(i, baseMs + i * 1000));
    expect(wal.syncGridFillIdsFromEntries(entries)).toBe(true);

    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
      JSON.stringify({
        "ord-unjournalled": {
          cum: "0.5",
          notional: "25000",
          fee: "0",
          feeThrough: "0",
          queued: [
            {
              gridId: "grid-1",
              slotIndex: 2,
              leg: "open",
              orderId: "ord-unjournalled",
              qty: "0.5",
              price: "50000",
              at: baseMs + 999999,
              cumulative: "0.5",
            },
          ],
        },
      }),
    );

    expect(gridJournalHold("grid-1")).toBe("waiting");
    vi.restoreAllMocks();
  });

  it("skips localStorage.setItem on duplicate incremental upserts and preserves recency order on edits", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const initial = Array.from({ length: JOURNAL_GRID_RECEIPT_MAX_IDS }, (_, i) =>
      makeGridEntry(i, baseMs + i * 1000),
    );
    expect(wal.syncGridFillIdsFromEntries(initial)).toBe(true);

    const setItemSpy = vi.spyOn(localStorage, "setItem");
    setItemSpy.mockClear();

    // Re-upserting an existing entry (e.g. second call from executeCommitChanges) must be a true no-op.
    expect(wal.updateGridFillIdsForChanges({ upserts: [initial[0]] })).toBe(true);
    expect(setItemSpy).not.toHaveBeenCalled();

    // Verify oldest entry (ord-0) was NOT promoted ahead of newer entries when ord-1000 arrives.
    const newest = makeGridEntry(JOURNAL_GRID_RECEIPT_MAX_IDS, baseMs + JOURNAL_GRID_RECEIPT_MAX_IDS * 1000);
    expect(wal.updateGridFillIdsForChanges({ upserts: [newest] })).toBe(true);
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    const stored = wal.readGridFillIdsSync()!;
    expect(stored.has("live:ord-0:0")).toBe(false);
    expect(stored.has("live:ord-1:1")).toBe(true);
    expect(stored.has(`live:ord-${JOURNAL_GRID_RECEIPT_MAX_IDS}:${JOURNAL_GRID_RECEIPT_MAX_IDS}`)).toBe(true);

    setItemSpy.mockRestore();
  });

  it("sorts bulk newest-first incremental upserts by timestamp before pruning", () => {
    const wal = new JournalWalHelper();
    const baseMs = Date.UTC(2026, 0, 1);
    const newestFirst = Array.from({ length: JOURNAL_GRID_RECEIPT_MAX_IDS + 50 }, (_, i) =>
      makeGridEntry(i, baseMs + i * 1000),
    ).reverse();

    expect(wal.updateGridFillIdsForChanges({ upserts: newestFirst })).toBe(true);

    const stored = wal.readGridFillIdsSync()!;
    expect(stored.size).toBe(JOURNAL_GRID_RECEIPT_MAX_IDS);
    expect(stored.has("live:ord-0:0")).toBe(false);
    expect(stored.has("live:ord-49:49")).toBe(false);
    expect(stored.has("live:ord-50:50")).toBe(true);
    expect(
      stored.has(
        `live:ord-${JOURNAL_GRID_RECEIPT_MAX_IDS + 49}:${JOURNAL_GRID_RECEIPT_MAX_IDS + 49}`,
      ),
    ).toBe(true);
  });
});
