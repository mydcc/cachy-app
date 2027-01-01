import { afterEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import { csvService } from "./csvService";
import type { JournalEntry } from "../stores/types";

describe("BUG-1080 — Cachy's export keeps its entry time", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads the exported day and time as UTC on a machine outside UTC", () => {
    vi.stubEnv("TZ", "Europe/Berlin");
    expect(new Date("2026-03-01T00:00:00Z").getTimezoneOffset()).toBe(-60);
    const text = csvService.generateCSVContent([
      {
        id: "1",
        date: "2026-03-01T22:30:00.000Z",
        symbol: "BTCUSDT",
        tradeType: "long",
        status: "Open",
        entryPrice: new Decimal("65000"),
      } as JournalEntry,
    ]);
    const [read] = csvService.parseCSVContentDetailed(text).entries;
    expect(read?.date).toBe("2026-03-01T22:30:00.000Z");
  });

  it.each(["", "t1"])("derives the same id in any time zone, id %j", (id) => {
    const text = `ID,Datum,Uhrzeit,Symbol,Typ,Status,Einstieg\n${id},2026-03-01,22:30:00,BTCUSDT,Long,Open,65000`;
    const ids = () => csvService.parseCSVContentDetailed(text).entries.map((entry) => String(entry.id));
    vi.stubEnv("TZ", "UTC");
    const inUtc = ids();
    vi.stubEnv("TZ", "Europe/Berlin");
    expect(new Date("2026-03-01T00:00:00Z").getTimezoneOffset()).toBe(-60);
    expect(ids()).toEqual(inUtc);
    expect(inUtc).toHaveLength(1);
  });
});
