/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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

import {
  clearShadowLedger,
  compareShadowLedger,
  readShadowLedger,
  recordFiring,
  SHADOW_LEDGER_MAX_RECORDS,
  SHADOW_LEDGER_STORAGE_KEY,
  type ShadowFiringRecord,
} from "./shadowLedger";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function legacy(id: string, recordedAtMs: number, symbol = "BTCUSDT"): ShadowFiringRecord {
  return { source: "legacy", recordedAtMs, symbol, id, price: "100" };
}

function shadow(
  id: string,
  recordedAtMs: number,
  symbol = "BTCUSDT",
  anchorMs = CANDLE_OPEN_MS,
): ShadowFiringRecord {
  return {
    source: "shadow",
    recordedAtMs,
    symbol,
    id,
    timeframe: "1m",
    anchorMs,
    verdict: "fires",
  };
}

/**
 * Epoch-scale timestamps on purpose. An earlier version of `delaysMs`
 * subtracted a wall-clock `recordedAtMs` from the candle's `anchorMs`, which
 * looks plausible with small synthetic numbers and produces the candle's age —
 * or a large negative — with real ones. These constants are what makes that
 * class of mistake fail the test rather than pass it.
 */
const CANDLE_OPEN_MS = 1_757_030_400_000;
const CANDLE_CLOSE_MS = CANDLE_OPEN_MS + 60_000;

/** What `notifyingRuleSink` records once the cutover is live — not "shadow". */
function ruleFiring(
  id: string,
  recordedAtMs: number,
  symbol = "BTCUSDT",
  anchorMs = CANDLE_OPEN_MS,
): ShadowFiringRecord {
  return {
    source: "rule",
    recordedAtMs,
    symbol,
    id,
    timeframe: "1m",
    anchorMs,
    verdict: "fires",
  };
}

describe("shadowLedger", () => {
  beforeEach(() => {
    localStorage.clear();
    // restore, not clear: one test replaces `setItem` with a throwing stub,
    // and clearAllMocks would leave that implementation in place for every
    // test after it.
    vi.restoreAllMocks();
  });

  describe("recording", () => {
    it("appends records in order", () => {
      recordFiring(legacy("a1", 1_000));
      recordFiring(shadow("a1", 1_000));

      const { records } = readShadowLedger();

      expect(records.map((r) => r.source)).toEqual(["legacy", "shadow"]);
    });

    it("drops the oldest once the cap is reached", () => {
      for (let i = 0; i < SHADOW_LEDGER_MAX_RECORDS + 10; i++) {
        recordFiring(legacy(`a${i}`, i));
      }

      const { records } = readShadowLedger();

      expect(records).toHaveLength(SHADOW_LEDGER_MAX_RECORDS);
      // The first ten are gone, the newest survived.
      expect(records[0].id).toBe("a10");
      expect(records[records.length - 1].id).toBe(`a${SHADOW_LEDGER_MAX_RECORDS + 9}`);
    });

    it("reports a failed write instead of throwing", () => {
      // The failure is provoked through the record rather than by replacing
      // localStorage: the test environment hands out a Proxy that refuses
      // both a spy and an assignment on `setItem`. A record that cannot be
      // serialised takes the same catch as a quota error, which is the branch
      // under test — recording must report, never throw.
      const circular = { ...legacy("a1", 1_000) } as Record<string, unknown>;
      circular.self = circular;

      expect(recordFiring(circular as unknown as ShadowFiringRecord)).toBe(false);
      expect(readShadowLedger().records).toEqual([]);
    });
  });

  describe("reading once per change — FEAT-0992", () => {
    const ledgerParses = (parse: { mock: { calls: unknown[][] } }) =>
      parse.mock.calls.filter(([text]) => typeof text === "string" && text.includes('"records"')).length;

    it("parses the stored ledger once for any number of readers", () => {
      recordFiring(legacy("a1", 1_000));
      const parse = vi.spyOn(JSON, "parse");

      readShadowLedger();
      readShadowLedger();
      readShadowLedger();

      expect(ledgerParses(parse)).toBe(1);
    });

    it("shows a record written after a read", () => {
      recordFiring(legacy("a1", 1_000));
      expect(readShadowLedger().records).toHaveLength(1);

      recordFiring(shadow("a1", 2_000));

      expect(readShadowLedger().records.map((r) => r.source)).toEqual(["legacy", "shadow"]);
    });

    it("shows a write from another tab, which changes the stored text behind our back", () => {
      recordFiring(legacy("a1", 1_000));
      expect(readShadowLedger().records).toHaveLength(1);

      localStorage.setItem(
        SHADOW_LEDGER_STORAGE_KEY,
        JSON.stringify({ schema_version: 1, records: [legacy("a1", 1_000), legacy("a2", 2_000), legacy("a3", 3_000)] }),
      );

      expect(readShadowLedger().records).toHaveLength(3);
    });

    it("shows an empty ledger after a clear", () => {
      recordFiring(legacy("a1", 1_000));
      expect(readShadowLedger().records).toHaveLength(1);

      clearShadowLedger();

      expect(readShadowLedger().records).toEqual([]);
    });

    it("keeps what one reader does to its copy from the next reader", () => {
      recordFiring(legacy("a1", 1_000));

      readShadowLedger().records.push(legacy("intruder", 9_000));

      expect(readShadowLedger().records.map((r) => r.id)).toEqual(["a1"]);
    });

    it("keeps a field mutation by one reader from the next reader", () => {
      recordFiring(legacy("a1", 1_000));

      const [record] = readShadowLedger().records;
      try {
        record!.id = "mutated";
      } catch {
        // Cached records are frozen at parse time; the refusal is the point.
        // Either way the next reader must still see the stored id.
      }

      expect(readShadowLedger().records[0].id).toBe("a1");
    });

    it("parses an unreadable stored text once, not once per reader", () => {
      localStorage.setItem(SHADOW_LEDGER_STORAGE_KEY, "not json");
      const parse = vi.spyOn(JSON, "parse");

      readShadowLedger();
      readShadowLedger();

      expect(parse.mock.calls.filter(([t]) => t === "not json")).toHaveLength(1);
    });

    it("parses a structurally unusable ledger once, not once per reader", () => {
      localStorage.setItem(
        SHADOW_LEDGER_STORAGE_KEY,
        JSON.stringify({ schema_version: 1 }),
      );
      const parse = vi.spyOn(JSON, "parse");

      readShadowLedger();
      readShadowLedger();

      expect(
        parse.mock.calls.filter(
          ([t]) => typeof t === "string" && t.includes('"schema_version"'),
        ),
      ).toHaveLength(1);
    });
  });

  describe("reading", () => {
    it("returns an empty ledger when nothing was written", () => {
      expect(readShadowLedger().records).toEqual([]);
    });

    it("keeps the good records when one is corrupt", () => {
      localStorage.setItem(
        SHADOW_LEDGER_STORAGE_KEY,
        JSON.stringify({
          schema_version: 1,
          records: [legacy("a1", 1_000), { source: "nonsense" }, shadow("a1", 1_000)],
        }),
      );

      expect(readShadowLedger().records).toHaveLength(2);
    });

    it("starts fresh on an unusable file", () => {
      localStorage.setItem(SHADOW_LEDGER_STORAGE_KEY, "not json");

      expect(readShadowLedger().records).toEqual([]);
    });

    it("clears on request", () => {
      recordFiring(legacy("a1", 1_000));
      clearShadowLedger();

      expect(readShadowLedger().records).toEqual([]);
    });
  });

  describe("comparison", () => {
    it("counts both sequences", () => {
      recordFiring(legacy("a1", 1_000));
      recordFiring(shadow("a1", 1_000));
      recordFiring(legacy("a2", 2_000));

      const comparison = compareShadowLedger();

      expect(comparison.legacyCount).toBe(2);
      expect(comparison.shadowCount).toBe(1);
    });

    it("measures the delay between the two wall-clock firing times", () => {
      // Legacy fired mid-candle, 30s after it opened; the rule path fired 50ms
      // after that candle closed.
      recordFiring(legacy("a1", CANDLE_OPEN_MS + 30_000));
      recordFiring(shadow("a1", CANDLE_CLOSE_MS + 50));

      expect(compareShadowLedger().delaysMs).toEqual([30_050]);
    });

    it("never reports a delay on the scale of an epoch timestamp", () => {
      recordFiring(legacy("a1", CANDLE_OPEN_MS + 30_000));
      recordFiring(shadow("a1", CANDLE_CLOSE_MS + 50));

      // A candle's open time subtracted from a wall clock is ~1.7e12, not a
      // delay. Anything past an hour here means the two sides are being
      // compared on different footings again.
      const [delay] = compareShadowLedger().delaysMs;
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThan(3_600_000);
    });

    it("surfaces a legacy firing the rule path never saw", () => {
      // The touch-and-recover case: a spike crossed and closed back below.
      recordFiring(legacy("a1", CANDLE_OPEN_MS + 30_000));

      const comparison = compareShadowLedger();

      expect(comparison.legacyOnly.map((r) => r.id)).toEqual(["a1"]);
      expect(comparison.delaysMs).toEqual([]);
    });

    it("surfaces a shadow firing with no legacy counterpart", () => {
      recordFiring(shadow("a1", CANDLE_CLOSE_MS));

      expect(compareShadowLedger().shadowOnly.map((r) => r.id)).toEqual(["a1"]);
    });

    it("does not pair records across symbols", () => {
      recordFiring(legacy("a1", CANDLE_OPEN_MS + 30_000, "BTCUSDT"));
      recordFiring(shadow("a1", CANDLE_CLOSE_MS, "ETHUSDT"));

      const comparison = compareShadowLedger();

      expect(comparison.legacyOnly).toHaveLength(1);
      expect(comparison.shadowOnly).toHaveLength(1);
      expect(comparison.delaysMs).toEqual([]);
    });

    it("counts a live rule firing ('rule' source) the same as a shadow one", () => {
      // Once the cutover notifies, notifyingRuleSink records source: "rule",
      // not "shadow". A comparison that only recognised "shadow" would read a
      // live session's ledger as if the rule engine had never fired —
      // reporting the exact silent gap the shadow run exists to catch.
      recordFiring(legacy("a1", CANDLE_OPEN_MS + 30_000));
      recordFiring(ruleFiring("a1", CANDLE_CLOSE_MS + 50));

      const comparison = compareShadowLedger();

      expect(comparison.shadowCount).toBe(1);
      expect(comparison.legacyOnly).toEqual([]);
      expect(comparison.delaysMs).toEqual([30_050]);
    });

    it("pairs a re-armed alert's second firing with its own counterpart, not the first one again", () => {
      // Review round 4's finding: a trader re-arms an alert after it fires,
      // and it fires a second time later in the same 500-record window —
      // ordinary usage, not an edge case. The second legacy firing must pair
      // with the second rule-path firing, not the first one all over again.
      const cycle1 = CANDLE_CLOSE_MS;
      const cycle2 = CANDLE_CLOSE_MS + 10 * 60_000; // ten minutes later

      recordFiring(legacy("a1", cycle1 - 30_000));
      recordFiring(ruleFiring("a1", cycle1 + 50));
      recordFiring(legacy("a1", cycle2 - 20_000));
      recordFiring(ruleFiring("a1", cycle2 + 80));

      const comparison = compareShadowLedger();

      // Fails on the un-fixed code: the second delay would be measured
      // against the FIRST rule-path record again — a huge, meaningless
      // number spanning the ten minutes between cycles, not a second ~30s
      // delay.
      expect(comparison.delaysMs).toEqual([30_050, 20_080]);
      expect(comparison.legacyOnly).toEqual([]);
      expect(comparison.shadowOnly).toEqual([]);
    });

    it("leaves a genuinely unmatched extra firing in the appropriate *Only list", () => {
      // One rule-path firing consumed by the paired legacy firing above it;
      // a second, unpaired one (no matching legacy firing ever arrived) must
      // still surface rather than being silently absorbed by FIFO matching.
      recordFiring(legacy("a1", CANDLE_OPEN_MS));
      recordFiring(ruleFiring("a1", CANDLE_CLOSE_MS));
      recordFiring(ruleFiring("a1", CANDLE_CLOSE_MS + 5 * 60_000));

      const comparison = compareShadowLedger();

      expect(comparison.delaysMs).toHaveLength(1);
      expect(comparison.shadowOnly.map((r) => r.recordedAtMs)).toEqual([CANDLE_CLOSE_MS + 5 * 60_000]);
    });
  });
});
