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
import {
  JOURNAL_WAL_MAX_OPS,
  JournalStorageService,
} from "./journalStorageService";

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

/** Matches the real shape produced by `liveGridJournalEntry` (`liveGridOps.ts`). */
function makeLiveGridEntry(id: string, botId = "grid-42"): JournalEntry {
  return makeEntry({
    id,
    origin: "bot",
    botId,
    ruleId: botId,
    status: "Closed",
    isManual: true,
    isPaper: false,
  } as Partial<JournalEntry> & { id: string });
}

async function deleteJournalDb(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(CONSTANTS.INDEXED_DB_JOURNAL_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("deleteDatabase failed"));
    req.onblocked = () =>
      reject(new Error("deleteDatabase blocked by leaked connection"));
  });
}

describe("JournalStorageService (FEAT-0959, ADR-0036)", () => {
  let service: JournalStorageService;
  const originalNavigator = globalThis.navigator;

  beforeEach(async () => {
    localStorage.clear();
    await deleteJournalDb();
    service = new JournalStorageService();
  });

  afterEach(async () => {
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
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
        id: "t-1",
        date: "2026-12-02T00:00:00.000Z",
        symbol: "ETHUSDT",
        tradeType: "short",
        status: "Lost",
        realizedPnl: "-50.25",
        tags: [],
      },
      {
        id: "t-corrupt",
        symbol: "SOLUSDT",
        targets: [null],
      },
      null,
      42,
      ["nested-array"],
    ];
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status !== "ready") return;

    expect(res.migratedFromLegacy).toBe(true);
    // Only the 2 valid entries survive; targets:[null], null, 42, and [] are quarantined (no UNKNOWN dummy).
    expect(res.entries).toHaveLength(2);
    expect(res.quarantined).toHaveLength(4);
    expect(res.entries.some((e) => e.symbol === "UNKNOWN")).toBe(false);
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    const btc = res.entries.find((e) => e.symbol === "BTCUSDT");
    const eth = res.entries.find((e) => e.symbol === "ETHUSDT");
    expect(btc?.id).toBe("t-1");
    expect(btc?.realizedPnl).toBeInstanceOf(Decimal);
    expect(btc?.realizedPnl?.toString()).toBe("123.4567890123");
    expect(eth?.id).toBe("t-1__dup_1");

    await service.close();
    const service2 = new JournalStorageService();
    const res2 = await service2.loadAll();
    expect(res2.status).toBe("ready");
    if (res2.status === "ready") {
      expect(res2.migratedFromLegacy).toBe(false);
      expect(res2.entries).toHaveLength(2);
      expect(res2.quarantined).toHaveLength(4);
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
      realizedPnl: "1.25",
      tags: [],
    }));
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.entries).toHaveLength(1250);
      expect(res.entries[0]?.id).toBe("trade-0");
      expect(res.entries[1249]?.id).toBe("trade-1249");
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

  it("fails closed on unreadable WAL and rejects invalid seq/shape payloads (ADR-0032)", async () => {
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

    // Reject non-integer/out-of-order seqs and empty put IDs
    const badSeqWal = JSON.stringify({
      version: 1,
      nextSeq: 0,
      ops: [{ seq: 1, op: "put", entry: { id: "" } }],
    });
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, badSeqWal);
    const badRead = service.readWal();
    expect(badRead.ok).toBe(false);

    const nonMonotonicWal = JSON.stringify({
      version: 1,
      nextSeq: 5,
      ops: [
        { seq: 3, op: "clear" },
        { seq: 2, op: "delete", id: "x" },
      ],
    });
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, nonMonotonicWal);
    expect(service.readWal().ok).toBe(false);
  });

  it("writes WAL synchronously using real botId/ruleId fields, replays on boot, and keeps monotonic nextSeq on prune", async () => {
    const e1 = makeEntry({ id: "t-1", realizedPnl: new Decimal("10") });
    const e1Updated = makeEntry({ id: "t-1", realizedPnl: new Decimal("99") });
    const gridEntry = makeLiveGridEntry("grid-fill-1", "bot-99");

    const w1 = service.appendWalOpsSync({ upserts: [e1] });
    expect(w1.ok).toBe(true);
    const w2 = service.appendWalOpsSync({ upserts: [e1Updated, gridEntry] });
    expect(w2.ok).toBe(true);
    if (!w2.ok) return;

    const walBefore = service.readWal();
    expect(walBefore.ok).toBe(true);
    if (walBefore.ok) {
      expect(walBefore.state.ops).toHaveLength(2);
    }

    await service.close();
    const reloaded = new JournalStorageService();
    const loadRes = await reloaded.loadAll();
    expect(loadRes.status).toBe("ready");
    if (loadRes.status === "ready") {
      expect(loadRes.replayedWalCount).toBe(2);
      expect(loadRes.entries).toHaveLength(2);
      expect(loadRes.entries.find((e) => e.id === "t-1")?.realizedPnl?.toString()).toBe("99");
    }

    // WAL key remains with empty ops and monotonic nextSeq (never resets to 1)
    const afterBootWal = reloaded.readWal();
    expect(afterBootWal.ok).toBe(true);
    if (afterBootWal.ok) {
      expect(afterBootWal.state.ops).toEqual([]);
      expect(afterBootWal.state.nextSeq).toBeGreaterThan(1);
    }
    expect(reloaded.readGridFillIdsSync()).toEqual(new Set(["grid-fill-1"]));

    // Partial opId prune keeps newer WAL ops written during an in-flight IDB commit
    const w3 = reloaded.appendWalOpsSync({ upserts: [makeEntry({ id: "t-3" })] });
    const w4 = reloaded.appendWalOpsSync({ deletes: ["grid-fill-1"] });
    expect(w3.ok && w4.ok).toBe(true);
    if (w3.ok && w4.ok) {
      await reloaded.commitChanges(
        { upserts: [makeEntry({ id: "t-3" })] },
        new Set(w3.opIds),
      );
      const afterPartial = reloaded.readWal();
      expect(afterPartial.ok).toBe(true);
      if (afterPartial.ok) {
        expect(afterPartial.state.ops).toHaveLength(1);
        expect(afterPartial.state.ops[0].op).toBe("delete");
      }
    }
    await reloaded.close();
  });

  it("enforces WAL oversize cap without blocking or writing oversized replaceAll payloads", () => {
    const tooMany = Array.from({ length: JOURNAL_WAL_MAX_OPS + 1 }, (_, i) =>
      makeEntry({ id: `e-${i}` }),
    );
    const res = service.appendWalOpsSync({ replaceAll: tooMany });
    expect(res).toEqual({ ok: false, reason: "oversize" });
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY)).toBeNull();
  });

  it("reports quota failure synchronously for DOMException and cross-realm QuotaExceededError", () => {
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
      throw { name: "QuotaExceededError" };
    });
    const res = service.appendWalOpsSync({
      upserts: [makeEntry({ id: "t-quota" })],
    });
    expect(res).toEqual({ ok: false, reason: "quota" });
  });

  it("detects concurrent WAL modification via CAS and never falsely returns ok:true on lost write", () => {
    const prevImpl = vi.mocked(localStorage.getItem).getMockImplementation();
    let readCount = 0;
    vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
      const val = prevImpl ? prevImpl(key) : null;
      if (key === CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY) {
        readCount++;
        // Simulate another tab mutating the WAL between read and write on every attempt
        if (readCount % 3 === 0) {
          return JSON.stringify({ version: 1, nextSeq: 99, ops: [] });
        }
      }
      return val;
    });

    try {
      const res = service.appendWalOpsSync({
        upserts: [makeEntry({ id: "t-cas" })],
      });
      expect(res).toEqual({ ok: false, reason: "error" });
    } finally {
      vi.mocked(localStorage.getItem).mockImplementation(prevImpl ?? (() => null));
    }
  });

  it("rejects entries without a valid ID in both WAL and commitChanges", async () => {
    const noIdEntry = { ...makeEntry({ id: "temp" }), id: "" } as JournalEntry;
    expect(service.appendWalOpsSync({ upserts: [noIdEntry] })).toEqual({
      ok: false,
      reason: "error",
    });
    await expect(service.commitChanges({ upserts: [noIdEntry] })).rejects.toThrow();
  });

  it("does not delete legacy tradeJournal when commitChanges ran before loadAll or fingerprint mismatches", async () => {
    // 1. commitChanges before loadAll must NOT mark legacy migration complete
    await service.commitChanges({
      upserts: [makeEntry({ id: "idb-pre", symbol: "SOLUSDT" })],
    });
    const legacyPayload = JSON.stringify([
      { id: "legacy-1", symbol: "BTCUSDT", status: "Won", tags: [] },
    ]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, legacyPayload);

    await service.close();
    const boot1 = new JournalStorageService();
    const res1 = await boot1.loadAll();
    expect(res1.status).toBe("ready");
    if (res1.status === "ready") {
      expect(res1.migratedFromLegacy).toBe(true);
      expect(res1.entries.map((e) => e.id)).toEqual(["legacy-1"]);
    }
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    // 2. If a different tradeJournal appears AFTER migration, do NOT delete it silently
    const differentLegacy = JSON.stringify([
      { id: "other-restore", symbol: "ETHUSDT", status: "Won", tags: [] },
    ]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, differentLegacy);
    await boot1.close();

    const boot2 = new JournalStorageService();
    const res2 = await boot2.loadAll();
    expect(res2.status).toBe("ready");
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBe(differentLegacy);
    await boot2.close();
  });

  it("returns error instead of empty when localStorage.getItem throws SecurityError", async () => {
    vi.mocked(localStorage.getItem).mockImplementationOnce(() => {
      throw new DOMException("Access denied", "SecurityError");
    });
    const res = await service.loadAll();
    expect(res.status).toBe("error");
  });

  it("preserves an unreadable grid-ID receipt on loadAll instead of clobbering it", async () => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY, "{bad-receipt");
    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY)).toBe(
      "{bad-receipt",
    );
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
    Object.defineProperty(globalThis, "navigator", {
      value: { storage: { estimate: estimateSpy } },
      configurable: true,
      writable: true,
    });

    estimateSpy.mockResolvedValueOnce({ usage: 100, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("ok");

    estimateSpy.mockResolvedValueOnce({ usage: 820, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("warning");

    estimateSpy.mockResolvedValueOnce({ usage: 960, quota: 1000 });
    expect((await service.getQuotaStatus()).level).toBe("critical");
  });

  it("requires explicit ADR-0032 confirmation on clearAll() and clears IDB + WAL + receipts when confirmed", async () => {
    await service.loadAll();
    await service.commitChanges({
      upserts: [makeLiveGridEntry("g-1")],
    });
    expect(service.readGridFillIdsSync()).toEqual(new Set(["g-1"]));
    expect(await service.exportAllRecords()).toHaveLength(1);

    await expect(service.clearAll({ confirmed: false })).rejects.toThrow();
    expect(await service.exportAllRecords()).toHaveLength(1);

    await service.clearAll({ confirmed: true });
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
