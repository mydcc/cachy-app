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

import { describe, expect, it } from "vitest";
import type { RuleDocument } from "../rules/types";
import { buildRuleLineage } from "./ruleLineage";

function rule(id: string, opts: { bot?: boolean; from?: string; name?: string } = {}): RuleDocument {
  return {
    schema_version: 2,
    id,
    name: opts.name ?? id,
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value: "100" },
      timeframe: "1h",
    },
    action: opts.bot
      ? {
          consequence_level: "simulate",
          order: { side: "buy", size_basis: "percent_of_equity", size: "1" },
        }
      : { consequence_level: "notify" },
    enabled: false,
    provenance: {
      source: "human",
      created_at_ms: 1,
      ...(opts.from ? { derived_from_hash: opts.from } : {}),
    },
  } as RuleDocument;
}

// The hash stands in for the core's: one per id, so the tests read plainly.
const hashOf = (r: RuleDocument) => `hash-of-${r.id}-0123456789`;
const isBot = (r: RuleDocument) => r.action.consequence_level === "simulate";

describe("resolving a derived rule's origin", () => {
  it("names the alarm a bot was promoted from", () => {
    const alarm = rule("a1", { name: "breakout" });
    const bot = rule("b1", { bot: true, from: hashOf(alarm) });

    expect(buildRuleLineage([alarm, bot], hashOf, isBot).originOf(bot)).toEqual({
      kind: "alarm",
      id: "a1",
      name: "breakout",
    });
  });

  it("names the bot a version was derived from", () => {
    const original = rule("b1", { bot: true, name: "v1" });
    const version = rule("b2", { bot: true, from: hashOf(original) });

    expect(buildRuleLineage([original, version], hashOf, isBot).originOf(version)).toMatchObject({
      kind: "bot",
      id: "b1",
    });
  });

  it("keeps the short hash when the origin no longer matches", () => {
    const bot = rule("b1", { bot: true, from: "deadbeefdeadbeefcafe" });

    expect(buildRuleLineage([bot], hashOf, isBot).originOf(bot)).toEqual({
      kind: "unknown",
      shortHash: "deadbeefdead",
    });
  });

  it("names neither of two rules that share one content hash", () => {
    // `duplicateRule` keeps the content and changes the id; the hash ignores
    // the id, so both carry it and neither is the origin.
    const alarm = rule("a1", { name: "breakout" });
    const copy = rule("a2", { name: "breakout" });
    const bot = rule("b1", { bot: true, from: "shared-content-hash" });
    // Same content, different ids — the core hashes content, not labels.
    const shared = (r: RuleDocument) => (r.name === "breakout" ? "shared-content-hash" : hashOf(r));

    expect(buildRuleLineage([alarm, copy, bot], shared, isBot).originOf(bot)).toEqual({
      kind: "unknown",
      shortHash: "shared-conte",
    });
  });

  it("says nothing for a rule that was not derived", () => {
    const bot = rule("b1", { bot: true });
    expect(buildRuleLineage([bot], hashOf, isBot).originOf(bot)).toBeNull();
  });

  it("reads an unnamed origin as unnamed, not as an empty name", () => {
    const alarm = rule("a1", { name: "  " });
    const bot = rule("b1", { bot: true, from: hashOf(alarm) });

    expect(buildRuleLineage([alarm, bot], hashOf, isBot).originOf(bot)).toMatchObject({ name: null });
  });

  it("leaves a rule the hash refuses out, and keeps the others", () => {
    const broken = rule("x");
    const alarm = rule("a1");
    const bot = rule("b1", { bot: true, from: hashOf(alarm) });
    const refusing = (r: RuleDocument) => {
      if (r.id === "x") throw new Error("refused");
      return hashOf(r);
    };

    const lineage = buildRuleLineage([broken, alarm, bot], refusing, isBot);
    expect(lineage.originOf(bot)).toMatchObject({ kind: "alarm", id: "a1" });
    expect(lineage.derivedBotsOf("x")).toEqual([]);
  });
});

describe("listing what was derived from a rule", () => {
  it("lists the bots derived from an alarm as it stands now", () => {
    const alarm = rule("a1");
    const one = rule("b1", { bot: true, from: hashOf(alarm) });
    const two = rule("b2", { bot: true, from: hashOf(alarm) });
    const other = rule("b3", { bot: true, from: "something-else" });

    const lineage = buildRuleLineage([alarm, one, two, other], hashOf, isBot);
    expect(lineage.derivedBotsOf("a1").map((r) => r.id)).toEqual(["b1", "b2"]);
  });

  it("does not count an alarm duplicated from an alarm as a bot", () => {
    const alarm = rule("a1");
    const copy = rule("a2", { from: hashOf(alarm) });

    expect(buildRuleLineage([alarm, copy], hashOf, isBot).derivedBotsOf("a1")).toEqual([]);
  });

  it("lists nothing for an unknown id", () => {
    expect(buildRuleLineage([], hashOf, isBot).derivedBotsOf("nope")).toEqual([]);
  });
});

describe("BUG-0838 — an origin recorded under its legacy hash", () => {
  // A rule written with `100.0` was hashed at that scale before the fix; the
  // core now hashes it as `100` and offers the old hash as its legacy one.
  const legacyOf = (r: RuleDocument) => (r.id === "a1" ? "legacy-of-a1-0123456789" : hashOf(r));

  it("names the alarm a bot derived from before decimals were normalised", () => {
    const alarm = rule("a1", { name: "breakout" });
    const bot = rule("b1", { bot: true, from: "legacy-of-a1-0123456789" });

    const lineage = buildRuleLineage([alarm, bot], hashOf, isBot, legacyOf);
    expect(lineage.originOf(bot)).toEqual({ kind: "alarm", id: "a1", name: "breakout" });
    expect(lineage.derivedBotsOf("a1").map((r) => r.id)).toEqual(["b1"]);
  });
});
