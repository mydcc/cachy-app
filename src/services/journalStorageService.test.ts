/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Decimal from "decimal.js";

vi.mock("$app/env", () => ({
  browser: true,
}));

import { CONSTANTS } from "../lib/constants";
import type { JournalEntry } from "../stores/types";
import { JournalStorageService } from "./journalStorageService";

function makeEntry(overrides: Partial<JournalEntry> & { id: string }): JournalEntry {
  return {
    date: "2026-12-10T10:00:00.000Z",
    exitDate: "2026-12-10T12:00:00.000Z",
    symbol: "BTCUSDT",
    tradeType: "long",
    status: "Won",
    entryPrice: new Decimal("95000.123456"),
    exitPrice: new Decimal("96500.654321"),
    stopLossPrice: new Decimal("94000"),
    positionSize: new Decimal("0.25"),
    accountSize: new Decimal("10000"),
    riskPercentage: new Decimal("1"),
    riskAmount: new Decimal("100"),
    realizedPnl: new Decimal("375.13271625"),
    totalRR: new Decimal("1.5"),
    tags: [],
    ...overrides,
  } as JournalEntry;
}

async function deleteJournalDb(): Promise<void> {
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

describe("JournalStorageService (FEAT-0959, ADR-0036)", () => {
  let service: JournalStorageService;

  beforeEach(async () => {
    localStorage.clear();
    await deleteJournalDb();
    service = new JournalStorageService();
  });

  afterEach(async () => {
    await service.close();
    await deleteJournalDb();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("migrates legacy localStorage journal including Decimal precision, colliding IDs, and quarantines corrupt items", async () => {
    const legacy = [
      {
        id: "t-1",
        date: "2026-12-01T00:00:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Won",
        realizedPnl: "123.4567890123",
        entryPrice: "90000.5",
        tags: [],
      },
      {
        // Colliding ID must be disambiguated instead of silently overwritten
        id: "t-1",
        date: "2026-12-02T00:00:00.000Z",
        symbol: "ETHUSDT",
        tradeType: "short",
        status: "Lost",
        realizedPnl: "-50.25",
        tags: [],
      },
      {
        // Corrupt nested targets throws inside normalizeJournalEntry -> quarantined, not dropped
        id: "t-corrupt",
        symbol: "SOLUSDT",
        targets: [null],
      },
    ];
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status !== "ready") return;

    expect(res.migratedFromLegacy).toBe(true);
    expect(res.entries).toHaveLength(2);
    expect(res.quarantined).toHaveLength(1);
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    const btc = res.entries.find((e) => e.symbol === "BTCUSDT");
    const eth = res.entries.find((e) => e.symbol === "ETHUSDT");
    expect(btc?.id).toBe("t-1");
    expect(btc?.realizedPnl).toBeInstanceOf(Decimal);
    expect(btc?.realizedPnl?.toString()).toBe("123.4567890123");
    expect(eth?.id).toBe("t-1__dup_1");

    // Second load reads directly from IndexedDB
    await service.close();
    const service2 = new JournalStorageService();
    const res2 = await service2.loadAll();
    expect(res2.status).toBe("ready");
    if (res2.status === "ready") {
      expect(res2.migratedFromLegacy).toBe(false);
      expect(res2.entries).toHaveLength(2);
      expect(res2.quarantined).toHaveLength(1);
    }
    await service2.close();
  });

  it("migrates >1,000 legacy entries completely without any 1,000-entry beyondLimit cutoff", async () => {
    const legacy = Array.from({ length: 1250 }, (_, idx) => ({
      id: `trade-${idx}`,
      date: "2026-11-01T00:00:00.000Z",
      symbol: "BTCUSDT",
      tradeType: "long",
      status: "Won",
      pnl: "1.25",
      tags: [],
    }));
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.entries).toHaveLength(1250);
    }
  });

  it("fails closed on unreadable legacy localStorage journal without touching stored text (ADR-0032)", async () => {
    const corrupt = '[{"id":"t-1", truncated';
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, corrupt);

    const res = await service.loadAll();
    expect(res).toEqual({
      status: "unreadable",
      source: "legacy",
      rawText: corrupt,
    });
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBe(corrupt);
  });

  it("fails closed on unreadable WAL and blocks further WAL appends (ADR-0032)", async () => {
    const corruptWal = "{broken-wal";
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, corruptWal);

    const loadRes = await service.loadAll();
    expect(loadRes).toEqual({
      status: "unreadable",
      source: "wal",
      rawText: corruptWal,
    });

    const walRes = service.appendWalOpsSync({
      upserts: [makeEntry({ id: "t-new" })],
    });
    expect(walRes).toEqual({
      ok: false,
      reason: "unreadable",
      rawText: corruptWal,
    });
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY)).toBe(corruptWal);
  });

  it("writes WAL synchronously, compacts per ID, replays on boot, and prunes committed seqs", async () => {
    const e1 = makeEntry({ id: "t-1", realizedPnl: new Decimal("10") });
    const e1Updated = makeEntry({ id: "t-1", realizedPnl: new Decimal("99") });
    const e2 = makeEntry({ id: "t-2", gridId: "grid-1" });

    const w1 = service.appendWalOpsSync({ upserts: [e1] });
    expect(w1.ok).toBe(true);
    const w2 = service.appendWalOpsSync({ upserts: [e1Updated, e2] });
    expect(w2.ok).toBe(true);
    if (!w2.ok) return;

    const walBefore = service.readWal();
    expect(walBefore.ok).toBe(true);
    if (walBefore.ok) {
      // Compacted: only 2 ops (latest t-1 + t-2), not 3
      expect(walBefore.state.ops).toHaveLength(2);
    }

    // Simulate page reload before IDB flush: new service replays WAL into IDB
    await service.close();
    const reloaded = new JournalStorageService();
    const loadRes = await reloaded.loadAll();
    expect(loadRes.status).toBe("ready");
    if (loadRes.status === "ready") {
      expect(loadRes.replayedWalCount).toBe(2);
      expect(loadRes.entries).toHaveLength(2);
      expect(loadRes.entries.find((e) => e.id === "t-1")?.realizedPnl?.toString()).toBe("99");
    }

    // WAL should now be pruned/removed and grid ID receipt populated
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY)).toBeNull();
    expect(reloaded.readGridFillIdsSync()).toEqual(new Set(["t-2"]));

    // Partial prune keeps newer WAL ops written during in-flight IDB commit
    const w3 = reloaded.appendWalOpsSync({ upserts: [makeEntry({ id: "t-3" })] });
    const w4 = reloaded.appendWalOpsSync({ deletes: ["t-2"] });
    expect(w3.ok && w4.ok).toBe(true);
    if (w3.ok && w4.ok) {
      await reloaded.commitChanges({ upserts: [makeEntry({ id: "t-3" })] }, w3.maxSeq);
      const afterPartial = reloaded.readWal();
      expect(afterPartial.ok).toBe(true);
      if (afterPartial.ok) {
        expect(afterPartial.state.ops).toHaveLength(1);
        expect(afterPartial.state.ops[0].op).toBe("delete");
      }
    }
    await reloaded.close();
  });

  it("reports quota failure synchronously when localStorage throws QuotaExceededError", () => {
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    const res = service.appendWalOpsSync({
      upserts: [makeEntry({ id: "t-quota" })],
    });
    expect(res).toEqual({ ok: false, reason: "quota" });
  });

  it("does not overwrite already-migrated IDB data if legacy localStorage cleanup crashed previously", async () => {
    await service.commitChanges({
      replaceAll: [makeEntry({ id: "idb-newer", symbol: "SOLUSDT" })],
    });
    // Simulate leftover legacy key after interrupted cleanup
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY,
      JSON.stringify([{ id: "stale-legacy", symbol: "BTCUSDT", tags: [] }]),
    );

    await service.close();
    const nextBoot = new JournalStorageService();
    const res = await nextBoot.loadAll();
    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.migratedFromLegacy).toBe(false);
      expect(res.entries.map((e) => e.id)).toEqual(["idb-newer"]);
    }
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();
    await nextBoot.close();
  });

  it("recovers after a blocked indexedDB.open timeout (BUG-0782)", async () => {
    const fastTimeoutService = new JournalStorageService({ openTimeoutMs: 30 });
    const realOpen = indexedDB.open.bind(indexedDB);
    let blockNext = true;

    vi.spyOn(indexedDB, "open").mockImplementation(((name: string, version?: number) => {
      if (blockNext) {
        blockNext = false;
        const fakeReq = {} as IDBOpenDBRequest;
        queueMicrotask(() => {
          fakeReq.onblocked?.(new Event("blocked") as IDBVersionChangeEvent);
        });
        return fakeReq;
      }
      return realOpen(name, version);
    }) as typeof indexedDB.open);

    const firstResult = await fastTimeoutService.loadAll();
    expect(firstResult.status).toBe("error");
    if (firstResult.status === "error") {
      expect((firstResult.error as Error).name).toBe("IndexedDBBlockedError");
    }

    const secondResult = await fastTimeoutService.loadAll();
    expect(secondResult.status).toBe("ready");
    await fastTimeoutService.close();
  });

  it("classifies quota levels at ok (<80%), warning (>=80%), and critical (>=95%)", async () => {
    const estimateSpy = vi.fn();
    vi.stubGlobal("navigator", {
      storage: { estimate: estimateSpy },
    });

    estimateSpy.mockResolvedValueOnce({ usage: 100, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("ok");

    estimateSpy.mockResolvedValueOnce({ usage: 820, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("warning");

    estimateSpy.mockResolvedValueOnce({ usage: 960, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("critical");
  });

  it("clears IDB, WAL, and grid-ID receipts cleanly on clearAll()", async () => {
    await service.loadAll();
    await service.commitChanges({
      upserts: [makeEntry({ id: "g-1", gridId: "grid-1" })],
    });
    expect(service.readGridFillIdsSync()).toEqual(new Set(["g-1"]));
    expect(await service.exportAllRecords()).toHaveLength(1);

    await service.clearAll();
    expect(service.readGridFillIdsSync()).toEqual(new Set());
    expect(await service.exportAllRecords()).toHaveLength(0);
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY)).toBeNull();
  });

  it("preserves exact insertion order despite non-lexicographic IDs and strips internal _order on export", async () => {
    const legacy = [
      { id: "z-first", symbol: "BTCUSDT", status: "Won", tags: [] },
      { id: "a-second", symbol: "ETHUSDT", status: "Won", tags: [] },
      { id: "m-third", symbol: "SOLUSDT", status: "Won", tags: [] },
    ];
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const migrated = await service.loadAll();
    expect(migrated.status).toBe("ready");
    if (migrated.status === "ready") {
      expect(migrated.entries.map((e) => e.id)).toEqual([
        "z-first",
        "a-second",
        "m-third",
      ]);
      expect("_order" in (migrated.entries[0] as unknown as Record<string, unknown>)).toBe(false);
    }

    // Update middle entry in place and append a fourth with lexicographically early ID
    await service.commitChanges({
      upserts: [
        makeEntry({ id: "a-second", symbol: "ETHUSDT", notes: "edited" }),
        makeEntry({ id: "0-fourth", symbol: "XRPUSDT" }),
      ],
    });

    await service.close();
    const next = new JournalStorageService();
    const reloaded = await next.loadAll();
    expect(reloaded.status).toBe("ready");
    if (reloaded.status === "ready") {
      expect(reloaded.entries.map((e) => e.id)).toEqual([
        "z-first",
        "a-second",
        "m-third",
        "0-fourth",
      ]);
    }

    const exported = await next.exportAllRecords();
    expect(exported.map((r) => r.id)).toEqual([
      "z-first",
      "a-second",
      "m-third",
      "0-fourth",
    ]);
    expect(exported.some((r) => "_order" in r)).toBe(false);
    await next.close();
  });
});
