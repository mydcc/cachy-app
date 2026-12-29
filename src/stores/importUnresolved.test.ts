import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("$app/env", () => ({ browser: true }));

import { importUnresolved, mayCloseOn, type UnresolvedRow } from "./importUnresolved.svelte";
import { CONSTANTS } from "../lib/constants";

const KEY = CONSTANTS.LOCAL_STORAGE_IMPORT_UNRESOLVED_KEY;
const day = Date.parse("2026-02-02T00:00:00.000Z");
const row = (key: string, over: Partial<UnresolvedRow> = {}): UnresolvedRow => ({
  key,
  row: 2,
  id: key,
  symbol: "BTCUSDT",
  status: "Lost",
  amount: "-80",
  paper: false,
  open: false,
  ...over,
});

describe("unresolved import rows", () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ["no close date", {}, true],
    ["closed today", { exitAt: "2026-02-02T00:00:00.000Z" }, true],
    ["closed yesterday", { exitAt: "2026-02-01T23:59:59.999Z" }, false],
    ["still open", { open: true }, false],
  ])("may be today with %s: %s", (_, over, expected) => {
    expect(mayCloseOn(row("a", over), day)).toBe(expected);
  });

  it("stores a row once however often its file is imported", () => {
    expect(importUnresolved.add([row("a")])).toBe(true);
    importUnresolved.add([row("a"), row("b")]);
    expect(importUnresolved.list.rows.map((r) => r.key)).toEqual(["a", "b"]);
    expect(importUnresolved.blocksDay(day)).toBe(true);

    importUnresolved.remove((r) => r.key === "a");
    importUnresolved.remove(() => true);
    expect(importUnresolved.blocksDay(day)).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each(["not json", "{}", "[1]"])("blocks on stored text it cannot read and keeps it: %s", (raw) => {
    localStorage.setItem(KEY, raw);
    expect(importUnresolved.blocksDay(day)).toBe(true);
    expect(importUnresolved.add([row("a")])).toBe(false);
    expect(localStorage.getItem(KEY)).toBe(raw);
    importUnresolved.clear();
    expect(importUnresolved.blocksDay(day)).toBe(false);
  });

  it.each([
    ["open against its status", [{ ...row("a"), open: true }]],
    ["a date that is no ISO time", [row("a", { exitAt: "1970" })]],
    ["a symbol that is no text", [{ ...row("a"), symbol: 123 }]],
    ["only a key and a flag", [{ key: "a", open: false }]],
    ["one key twice", [row("a"), row("a")]],
  ])("blocks on a stored row with %s", (_, rows) => {
    localStorage.setItem(KEY, JSON.stringify(rows));
    expect(importUnresolved.list.damaged).toBe(true);
    expect(importUnresolved.blocksDay(day)).toBe(true);
  });

  it("refuses rows beyond what it can hold", () => {
    expect(importUnresolved.add(Array.from({ length: 2001 }, (_, i) => row(`k${i}`)))).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the stored row when another one brings the same key", () => {
    importUnresolved.add([row("a")]);
    importUnresolved.add([row("a", { exitAt: "2000-01-01T00:00:00.000Z" })]);
    expect(importUnresolved.blocksDay(day)).toBe(true);
  });

  it("holds the day when the storage cannot be read", () => {
    const get = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(importUnresolved.blocksDay(day)).toBe(true);
    get.mockRestore();
  });
});
