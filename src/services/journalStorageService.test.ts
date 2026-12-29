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
  JOURNAL_WAL_MAX_BYTES,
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
    service.endReset();
    await service.close();
    await deleteJournalDb();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("migrates legacy journal with Decimal precision, disambiguates colliding IDs, and quarantines phantom/corrupt shapes", async () => {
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
      { id: "t-corrupt", date: "2026-12-02T00:00:00.000Z", symbol: "SOLUSDT", targets: [null] },
      {},
      { id: "missing-date", symbol: "XRPUSDT" },
      null,
      42,
      ["nested-array"],
    ];
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status !== "ready") return;

    expect(res.migratedFromLegacy).toBe(true);
    expect(res.entries).toHaveLength(2);
    // targets:[null], {}, {missing-date}, null, 42, [] are all quarantined (no UNKNOWN/Closed phantom trades).
    expect(res.quarantined).toHaveLength(6);
    expect(res.entries.some((e) => e.symbol === "UNKNOWN")).toBe(false);
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    const btc = res.entries.find((e) => e.symbol === "BTCUSDT");
    const eth = res.entries.find((e) => e.symbol === "ETHUSDT");
    expect(btc?.id).toBe("t-1");
    expect(btc?.realizedPnl).toBeInstanceOf(Decimal);
    expect(btc?.realizedPnl?.toString()).toBe("123.4567890123");
    expect(eth?.id).toBe("t-1__dup_1");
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

  it("fails closed on unreadable WAL and rejects invalid nextSeq/seq/order payloads", async () => {
    const corruptWal = "{broken-wal";
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY, corruptWal);

    expect(await service.loadAll()).toEqual({
      status: "unreadable",
      source: "wal",
      rawText: corruptWal,
    });
    expect(
      service.appendWalOpsSync({ upserts: [makeEntry({ id: "t-new" })] }),
    ).toEqual({
      ok: false,
      reason: "unreadable",
      rawText: corruptWal,
    });

    // Reject nextSeq <= max(seq)
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY,
      JSON.stringify({
        version: 1,
        nextSeq: 1,
        ops: [{ seq: 5, opId: "shared:5", op: "clear" }],
      }),
    );
    expect((await service.loadAll()).status).toBe("unreadable");

    // Reject non-monotonic seq
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY,
      JSON.stringify({
        version: 1,
        nextSeq: 5,
        ops: [
          { seq: 3, opId: "shared:3", op: "clear" },
          { seq: 2, opId: "shared:2", op: "delete", id: "x" },
        ],
      }),
    );
    expect((await service.loadAll()).status).toBe("unreadable");

    // Reject non-numeric op.order
    localStorage.setItem(
      CONSTANTS.LOCAL_STORAGE_JOURNAL_WAL_KEY,
      JSON.stringify({
        version: 1,
        nextSeq: 3,
        ops: [{ seq: 1, opId: "shared:1", op: "put", order: "5", entry: { id: "x" } }],
      }),
    );
    expect((await service.loadAll()).status).toBe("unreadable");
  });

  it("isolates per-tab WALs, prunes by exact opId, keeps monotonic nextSeq, and skips already-flushed seqs", async () => {
    const tabB = new JournalStorageService();
    const wA = service.appendWalOpsSync({ upserts: [makeEntry({ id: "from-a" })] });
    const wB = tabB.appendWalOpsSync({ upserts: [makeLiveGridEntry("from-b", "bot-99")] });
    expect(wA.ok && wB.ok).toBe(true);
    if (!wA.ok || !wB.ok) return;

    // Neither tab overwrote the other's write; boot replays both.
    await service.close();
    await tabB.close();
    const boot = new JournalStorageService();
    const loadRes = await boot.loadAll();
    expect(loadRes.status).toBe("ready");
    if (loadRes.status === "ready") {
      expect(loadRes.replayedWalCount).toBe(2);
      expect(loadRes.entries.map((e) => e.id).sort()).toEqual(["from-a", "from-b"]);
    }
    expect(boot.readGridFillIdsSync()).toEqual(new Set(["from-b"]));

    // Partial opId prune leaves newer WAL ops untouched
    const w3 = boot.appendWalOpsSync({ upserts: [makeEntry({ id: "t-3" })] });
    const w4 = boot.appendWalOpsSync({ deletes: ["from-b"] });
    expect(w3.ok && w4.ok).toBe(true);
    if (w3.ok && w4.ok) {
      await boot.commitChanges(
        { upserts: [makeEntry({ id: "t-3" })] },
        w3.opIds,
        w3.maxSeq,
      );
      const walAfter = boot.readWal();
      expect(walAfter.ok).toBe(true);
      if (walAfter.ok) {
        expect(walAfter.state.ops).toHaveLength(1);
        expect(walAfter.state.ops[0].op).toBe("delete");
        expect(walAfter.state.nextSeq).toBeGreaterThan(2);
      }
    }
    await boot.close();
  });

  it("enforces WAL oversize cap on both op count and UTF-16 byte length", () => {
    const tooMany = Array.from({ length: JOURNAL_WAL_MAX_OPS + 1 }, (_, i) =>
      makeEntry({ id: `e-${i}` }),
    );
    expect(service.appendWalOpsSync({ replaceAll: tooMany })).toEqual({
      ok: false,
      reason: "oversize",
    });

    // Single op exceeding JOURNAL_WAL_MAX_BYTES UTF-16 bytes
    const hugeNotes = "x".repeat(Math.ceil(JOURNAL_WAL_MAX_BYTES / 2) + 100);
    expect(
      service.appendWalOpsSync({
        upserts: [makeEntry({ id: "huge", notes: hugeNotes })],
      }),
    ).toEqual({
      ok: false,
      reason: "oversize",
    });
  });

  it("rejects mixed replaceAll + upserts/deletes and missing IDs", async () => {
    const mixed = {
      replaceAll: [makeEntry({ id: "a" })],
      upserts: [makeEntry({ id: "b" })],
    };
    expect(service.appendWalOpsSync(mixed)).toEqual({ ok: false, reason: "error" });
    await expect(service.commitChanges(mixed)).rejects.toThrow();

    const noId = { ...makeEntry({ id: "x" }), id: "" } as JournalEntry;
    expect(service.appendWalOpsSync({ upserts: [noId] })).toEqual({
      ok: false,
      reason: "error",
    });
    await expect(service.commitChanges({ upserts: [noId] })).rejects.toThrow();
  });

  it("merges pre-hydration IDB entries with legacy tradeJournal instead of wiping IDB, and protects TOCTOU/fingerprint", async () => {
    // 1. Pre-hydration commit + legacy tradeJournal -> BOTH survive after loadAll
    await service.commitChanges({
      upserts: [makeEntry({ id: "idb-pre", symbol: "SOLUSDT" })],
    });
    const legacyPayload = JSON.stringify([
      {
        id: "legacy-1",
        date: "2026-12-01T00:00:00.000Z",
        symbol: "BTCUSDT",
        status: "Won",
        tags: [],
      },
    ]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, legacyPayload);

    await service.close();
    const boot1 = new JournalStorageService();
    const res1 = await boot1.loadAll();
    expect(res1.status).toBe("ready");
    if (res1.status === "ready") {
      expect(res1.migratedFromLegacy).toBe(true);
      expect(res1.entries.map((e) => e.id).sort()).toEqual(["idb-pre", "legacy-1"]);
    }
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    // 2. Crash recovery: exact same legacyPayload left behind IS cleaned up
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, legacyPayload);
    await boot1.close();
    const boot2 = new JournalStorageService();
    const res2 = await boot2.loadAll();
    expect(res2.status).toBe("ready");
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();

    // 3. Different tradeJournal appearing after migration is NOT silently deleted
    const differentLegacy = JSON.stringify([
      {
        id: "other-restore",
        date: "2026-12-02T00:00:00.000Z",
        symbol: "ETHUSDT",
        status: "Won",
        tags: [],
      },
    ]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, differentLegacy);
    await boot2.close();
    const boot3 = new JournalStorageService();
    const res3 = await boot3.loadAll();
    expect(res3.status).toBe("ready");
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBe(differentLegacy);
    await boot3.close();
  });

  it("fresh install marks migrated so a later stale tradeJournal cannot trigger migration", async () => {
    const fresh = await service.loadAll();
    expect(fresh.status).toBe("ready");
    await service.commitChanges({ upserts: [makeEntry({ id: "new-entry" })] });
    await service.close();

    const staleLegacy = JSON.stringify([
      {
        id: "stale-old",
        date: "2026-01-01T00:00:00.000Z",
        symbol: "BTCUSDT",
        status: "Won",
        tags: [],
      },
    ]);
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, staleLegacy);

    const next = new JournalStorageService();
    const res = await next.loadAll();
    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.migratedFromLegacy).toBe(false);
      expect(res.entries.map((e) => e.id)).toEqual(["new-entry"]);
    }
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBe(staleLegacy);
    await next.close();
  });

  it("returns error instead of empty when localStorage.getItem throws SecurityError", async () => {
    vi.mocked(localStorage.getItem).mockImplementationOnce(() => {
      throw new DOMException("Access denied", "SecurityError");
    });
    const res = await service.loadAll();
    expect(res.status).toBe("error");
  });

  it("signals corrupt grid-ID receipt without clobbering it and repairs on demand", async () => {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY, "{bad-receipt");
    await service.commitChanges({ upserts: [makeLiveGridEntry("g-1")] });

    const res = await service.loadAll();
    expect(res.status).toBe("ready");
    if (res.status === "ready") {
      expect(res.gridReceiptCorrupt).toBe(true);
      expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_GRID_IDS_KEY)).toBe(
        "{bad-receipt",
      );
      expect(service.repairGridFillReceipt(res.entries)).toBe(true);
      expect(service.readGridFillIdsSync()).toEqual(new Set(["g-1"]));
    }
  });

  it("latches out writes on beginReset() so unload saves cannot undo a factory reset", async () => {
    await service.loadAll();
    await service.beginReset();

    expect(service.appendWalOpsSync({ upserts: [makeEntry({ id: "post-reset" })] })).toEqual({
      ok: false,
      reason: "reset",
    });
    expect((await service.loadAll()).status).toBe("error");
  });

  it("enforces ADR-0032 save proof on clearAll() and supersedes queued pre-clear commits", async () => {
    await service.loadAll();
    const commitBeforeClear = service.commitChanges({
      upserts: [makeLiveGridEntry("g-1")],
    });
    await service.clearAll({ confirmed: true });
    expect(await commitBeforeClear).toBe(false);
    expect(await service.commitChanges({ deletes: ["none"] })).toBe(true);

    expect(await service.exportAllRecords()).toHaveLength(0);

    // Unreadable legacy requires rawText proof before clearAll succeeds
    const corrupt = "{broken";
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, corrupt);
    await expect(service.clearAll({ confirmed: false })).rejects.toThrow();
    await expect(service.clearAll({ confirmed: true })).rejects.toThrow();
    await service.clearAll({ confirmed: true, savedUnreadableRawTexts: [corrupt] });
    expect(localStorage.getItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY)).toBeNull();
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

  it("classifies quota levels including localStorage usage at ok/warning/critical", async () => {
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

  it("preserves exact insertion order across delete/re-add and strips internal _order on export", async () => {
    const legacy = [
      { id: "z-first", date: "2026-12-01T00:00:00.000Z", symbol: "BTCUSDT", status: "Won", tags: [] },
      { id: "a-second", date: "2026-12-02T00:00:00.000Z", symbol: "ETHUSDT", status: "Won", tags: [] },
      { id: "m-third", date: "2026-12-03T00:00:00.000Z", symbol: "SOLUSDT", status: "Won", tags: [] },
    ];
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY, JSON.stringify(legacy));

    const migrated = await service.loadAll();
    expect(migrated.status).toBe("ready");
    if (migrated.status === "ready") {
      expect(migrated.entries.map((e) => e.id)).toEqual(["z-first", "a-second", "m-third"]);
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
