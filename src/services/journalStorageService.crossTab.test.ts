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

/**
 * @vitest-environment happy-dom
 */

/** BUG-1081 — a tab working from an older copy must not overwrite another tab. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { Decimal } from "decimal.js";
import { CONSTANTS } from "../lib/constants";
import { JournalStorageService } from "./journalStorageService";
import type { JournalEntry } from "../stores/types";

vi.mock("$app/env", () => ({ browser: true }));

function entry(id: string, extra: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id,
    symbol: "BTCUSDT",
    date: "2027-01-01T10:00:00.000Z",
    status: "Open",
    tradeType: "long",
    notes: "",
    tags: [],
    targets: [],
    totalNetProfit: new Decimal(0),
    ...extra,
  } as JournalEntry;
}

const tabs: JournalStorageService[] = [];

function tab(): JournalStorageService {
  const service = new JournalStorageService();
  tabs.push(service);
  return service;
}

async function load(service: JournalStorageService): Promise<JournalEntry[]> {
  const result = await service.loadAll();
  if (result.status !== "ready") throw new Error(result.status);
  return result.entries;
}

async function stored(): Promise<Record<string, unknown>[]> {
  return (await tab().exportAllRecords()) as Record<string, unknown>[];
}

/** Writes a record as an older build would, past the service. */
async function putRaw(record: Record<string, unknown>): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CONSTANTS.INDEXED_DB_JOURNAL_NAME, CONSTANTS.INDEXED_DB_JOURNAL_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction("entries", "readwrite");
  tx.objectStore("entries").put(record);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Two tabs that both read the same journal. */
async function twoTabs(initial: JournalEntry[] = [entry("t1")]) {
  const seed = tab();
  await load(seed);
  await seed.commitChanges({ replaceAll: initial });
  const a = tab();
  const b = tab();
  const aEntries = await load(a);
  const bEntries = await load(b);
  return { a, b, aEntries, bEntries };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});

afterEach(async () => {
  await Promise.all(tabs.splice(0).map((service) => service.close()));
});

describe("BUG-1081 — writes from a tab with an older copy", () => {
  it("combines changes to different fields", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], status: "Lost" }] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "later" }] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toMatchObject([{ status: "Lost", notes: "later" }]);
    expect(conflicts).not.toHaveBeenCalled();
  });

  it("keeps the saved value when the same field was changed in both", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "first" }] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "second" }] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toMatchObject([{ notes: "first" }]);
    expect(conflicts).toHaveBeenCalledWith(["BTCUSDT"], ["t1"]);
  });

  it("does not bring back a trade another tab deleted", async () => {
    const { a, b, bEntries } = await twoTabs();
    await a.commitChanges({ deletes: ["t1"] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "x" }] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toEqual([]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("does not delete a trade another tab changed", async () => {
    const { a, b, aEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], status: "Lost" }] });
    const conflicts = vi.fn();

    await b.commitChanges({ deletes: ["t1"] }, undefined, undefined, { onConflict: conflicts });

    expect(await stored()).toMatchObject([{ status: "Lost" }]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("does not replace a journal another tab added to", async () => {
    const { a, b } = await twoTabs();
    await a.commitChanges({ upserts: [entry("t2")] });
    const conflicts = vi.fn();

    await b.commitChanges({ replaceAll: [] }, undefined, undefined, { onConflict: conflicts });

    expect((await stored()).map((r) => r.id)).toEqual(["t1", "t2"]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("does not replace a restored journal from before the restore", async () => {
    const { a, b } = await twoTabs();
    a.beginRestore();
    await a.commitChanges({ replaceAll: [entry("t1", { notes: "backup" })] }, undefined, undefined, {
      restore: true,
    });

    await b.commitChanges({ replaceAll: [] });

    expect(await stored()).toMatchObject([{ notes: "backup" }]);
  });

  it("books one exchange trade once when two tabs sync it", async () => {
    const { a, b } = await twoTabs([]);
    const synced = (id: string) => entry(id, { tradeId: "venue-1", isManual: false });
    await a.commitChanges({ upserts: [synced("from-a")] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [synced("from-b")] }, undefined, undefined, { onConflict: conflicts });

    expect((await stored()).map((r) => r.id)).toEqual(["from-a"]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("does not replay a closing tab's older edit over a newer one", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "first" }] });
    expect(b.appendWalOpsSync({ upserts: [{ ...bEntries[0], notes: "second" }] }).ok).toBe(true);

    const result = await tab().loadAll();

    expect(result.status === "ready" && result.walConflicts).toEqual(["BTCUSDT"]);
    expect(await stored()).toMatchObject([{ notes: "first" }]);
  });

  it("does not replay a closing tab's clear over newer trades", async () => {
    const { a, b } = await twoTabs();
    await new Promise((resolve) => setTimeout(resolve, 2));
    await a.commitChanges({ upserts: [entry("t2")] });
    expect(b.appendWalOpsSync({ replaceAll: [] }).ok).toBe(true);

    await tab().loadAll();

    expect((await stored()).map((r) => r.id)).toEqual(["t1", "t2"]);
  });

  it("still writes a tab's own consecutive changes", async () => {
    const { a, aEntries } = await twoTabs();
    const conflicts = vi.fn();
    for (const notes of ["one", "two"]) {
      await a.commitChanges({ upserts: [{ ...aEntries[0], notes }] }, undefined, undefined, {
        onConflict: conflicts,
      });
    }
    await a.commitChanges({ deletes: ["t1"] }, undefined, undefined, { onConflict: conflicts });

    expect(await stored()).toEqual([]);
    expect(conflicts).not.toHaveBeenCalled();
  });

  it("does not replace back a trade another tab deleted", async () => {
    const { a, b, bEntries } = await twoTabs();
    await a.commitChanges({ deletes: ["t1"] });
    const conflicts = vi.fn();

    await b.commitChanges({ replaceAll: bEntries }, undefined, undefined, { onConflict: conflicts });

    expect(await stored()).toEqual([]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("records no receipt for a grid fill that was kept out", async () => {
    const fill = entry("live:o-1:1", { origin: "bot", botId: "g1", ruleId: "g1" });
    const { a, b, bEntries } = await twoTabs([fill]);
    await a.commitChanges({ deletes: [fill.id] });

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "x" }] });

    expect([...(b.readGridFillIdsSync() ?? [])]).toEqual([]);
  });

  it("keeps out a write to an id it never read and another tab wrote", async () => {
    const { a, b } = await twoTabs([]);
    await a.commitChanges({ upserts: [entry("same", { notes: "first" })] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [entry("same", { notes: "second" })] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toMatchObject([{ notes: "first" }]);
    expect(conflicts).toHaveBeenCalledWith(["BTCUSDT"], ["same"]);
  });

  it("does not take a difference of representation for another tab's change", async () => {
    const seed = tab();
    await load(seed);
    await seed.commitChanges({ replaceAll: [entry("t1")] });
    await putRaw({ ...(await stored())[0], id: "t1", totalNetProfit: 1.5, _rev: undefined });
    const a = tab();
    const b = tab();
    const aEntries = await load(a);
    const bEntries = await load(b);
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "theirs" }] });
    const conflicts = vi.fn();

    await b.commitChanges(
      { upserts: [{ ...bEntries[0], totalNetProfit: new Decimal(2) }] },
      undefined,
      undefined,
      { onConflict: conflicts },
    );

    expect(conflicts).not.toHaveBeenCalled();
    expect(await stored()).toMatchObject([{ notes: "theirs", totalNetProfit: "2" }]);
  });

  it("combines again when the same older copy is changed twice", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], status: "Lost" }] });
    for (const notes of ["one", "two"]) {
      await b.commitChanges({ upserts: [{ ...bEntries[0], notes }] });
    }

    expect(await stored()).toMatchObject([{ status: "Lost", notes: "two" }]);
  });

  it("keeps the older base of an edit made while reading", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "first" }] });
    const pending = new Set<string>();
    const reading = b.loadAll({ pending: () => pending });
    pending.add("t1");
    await reading;
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "second" }] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toMatchObject([{ notes: "first" }]);
    expect(conflicts).toHaveBeenCalled();
  });

  it("compares against what was read, not against an entry repaired in place", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs([entry("t1", { tags: ["a"] })]);
    bEntries[0].tags.push("repaired");
    await a.commitChanges({ upserts: [{ ...aEntries[0], tags: ["theirs"] }] });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [bEntries[0]] }, undefined, undefined, { onConflict: conflicts });

    expect(conflicts).toHaveBeenCalled();
    expect(await stored()).toMatchObject([{ tags: ["theirs"] }]);
  });

  it("does not bring a deleted trade back from a replacement written while closing", async () => {
    const { a, b, bEntries } = await twoTabs([entry("t1"), entry("t2")]);
    expect(b.appendWalOpsSync({ replaceAll: [bEntries[0], { ...bEntries[1], notes: "edited" }] }).ok).toBe(true);
    await a.commitChanges({ deletes: ["t1"] });

    const result = await tab().loadAll();

    expect((await stored()).map((record) => record.id)).toEqual(["t2"]);
    expect(result.status === "ready" && result.walConflicts).toEqual(["BTCUSDT"]);
    expect(result.status === "ready" && result.replaceRefused).toBe(true);
  });

  it("applies a replacement written while closing that adds a trade", async () => {
    const { b, bEntries } = await twoTabs();
    expect(b.appendWalOpsSync({ replaceAll: [bEntries[0], entry("new")] }).ok).toBe(true);

    await tab().loadAll();

    expect((await stored()).map((record) => record.id).sort()).toEqual(["new", "t1"]);
  });

  it("does not clear the journal for a tab that closed before its first read", async () => {
    const seed = tab();
    await load(seed);
    await seed.commitChanges({ replaceAll: [entry("t1")] });
    expect(tab().appendWalOpsSync({ replaceAll: [] }).ok).toBe(true);

    await tab().loadAll();

    expect(await stored()).toHaveLength(1);
  });

  it("applies a clear written while closing over what that tab had read", async () => {
    const { b } = await twoTabs();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await load(b);
    expect(b.appendWalOpsSync({ replaceAll: [] }).ok).toBe(true);

    await tab().loadAll();

    expect(await stored()).toEqual([]);
  });

  it("reports nothing when a closing tab wrote what the other tab had written", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "same" }] });
    expect(b.appendWalOpsSync({ upserts: [{ ...bEntries[0], notes: "same" }] }).ok).toBe(true);

    const result = await tab().loadAll();

    expect(result.status === "ready" && result.walConflicts).toEqual([]);
  });

  it("neither refuses nor combines a change both tabs made alike", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "same" }] });
    const onConflict = vi.fn();
    const onMerged = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "same" }] }, undefined, undefined, {
      onConflict,
      onMerged,
    });

    expect(onConflict).not.toHaveBeenCalled();
    expect(onMerged).not.toHaveBeenCalled();
  });

  it("combines a removed field with another tab's change", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs([entry("t1", { exitDate: "2027-01-02T10:00:00.000Z" })]);
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "theirs" }] });

    await b.commitChanges({ upserts: [{ ...bEntries[0], exitDate: undefined }] });

    const [record] = await stored();
    expect(record.notes).toBe("theirs");
    expect(record.exitDate).toBeUndefined();
  });

  it.each([
    ["a manual entry beside an unread synced one", [] as JournalEntry[], true],
    ["a second synced entry of a position it has read", [entry("s1", { tradeId: "p1", isManual: false })], false],
  ])("takes %s", async (_name, initial, isManual) => {
    const { a, b } = await twoTabs(initial);
    if (initial.length === 0) await a.commitChanges({ upserts: [entry("s1", { tradeId: "p1", isManual: false })] });
    const onConflict = vi.fn();

    await b.commitChanges({ upserts: [entry("s2", { tradeId: "p1", isManual })] }, undefined, undefined, {
      onConflict,
    });

    expect(onConflict).not.toHaveBeenCalled();
    expect((await stored()).map((record) => record.id).sort()).toEqual(["s1", "s2"]);
  });

  it("checks a change written while closing before the first read", async () => {
    const seed = tab();
    await load(seed);
    await seed.commitChanges({ replaceAll: [entry("t1", { notes: "stored" })] });
    expect(tab().appendWalOpsSync({ upserts: [entry("t1", { notes: "early" })] }).ok).toBe(true);

    await tab().loadAll();

    expect(await stored()).toMatchObject([{ notes: "stored" }]);
  });

  it("keeps trades added after a clear that is kept out", async () => {
    const { a, b } = await twoTabs();
    await new Promise((resolve) => setTimeout(resolve, 2));
    await a.commitChanges({ upserts: [entry("t2")] });
    expect(b.appendWalOpsSync({ replaceAll: [] }).ok).toBe(true);
    expect(b.appendWalOpsSync({ upserts: [entry("late")] }).ok).toBe(true);

    const result = await tab().loadAll();

    expect(result.status === "ready" && result.replaceRefused).toBe(true);
    expect((await stored()).map((r) => r.id).sort()).toEqual(["late", "t1", "t2"]);
  });

  it("replays a tab's clear and the edit of a trade it keeps", async () => {
    const { b, bEntries } = await twoTabs();
    expect(b.appendWalOpsSync({ replaceAll: [] }).ok).toBe(true);
    expect(b.appendWalOpsSync({ upserts: [{ ...bEntries[0], notes: "again" }] }).ok).toBe(true);

    await tab().loadAll();

    expect(await stored()).toMatchObject([{ id: "t1", notes: "again" }]);
  });

  it("keeps the older base of an edit that is still pending while reading again", async () => {
    const { a, b, aEntries, bEntries } = await twoTabs();
    await a.commitChanges({ upserts: [{ ...aEntries[0], notes: "first" }] });
    await b.loadAll({ pending: () => new Set(["t1"]) });
    const conflicts = vi.fn();

    await b.commitChanges({ upserts: [{ ...bEntries[0], notes: "second" }] }, undefined, undefined, {
      onConflict: conflicts,
    });

    expect(await stored()).toMatchObject([{ notes: "first" }]);
    expect(conflicts).toHaveBeenCalled();
  });
});
