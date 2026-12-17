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
import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";
import { refusalFieldLabel } from "./refusalFieldLabel";

function translator(messages: Record<string, unknown>) {
  return (key: string, options?: { values?: Record<string, string | number> }): string => {
    const found = key.split(".").reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      messages,
    );
    if (typeof found !== "string") throw new Error(`missing translation ${key}`);
    return found.replace(/\{(\w+)\}/g, (_m, name: string) => String(options?.values?.[name] ?? ""));
  };
}

const t = translator(en as Record<string, unknown>);

describe("refusalFieldLabel (FEAT-0981)", () => {
  it.each([
    ["conditions", "Conditions"],
    ["conditions.of[1]", "Condition 2"],
    ["conditions.of[1].right", "Condition 2 · comparison value"],
    ["conditions.of[2].of[0].left.lookback", "Condition 3.1 · Lookback"],
    ["conditions.of.0.left", "Condition 1 · watched value"],
    ["conditions[0].timeframe", "Condition 1 · Timeframe"],
    ["conditions.left.lookback", "Conditions · Lookback"],
    ["veto", "Veto"],
    ["veto.of[0].right", "Veto condition 1 · comparison value"],
    ["symbol", "Symbol"],
    ["trigger_timeframe", "Timeframe"],
    ["valid_until_ms", "Valid until"],
    ["note", "Note"],
    ["trigger_methods", "Announce on"],
    ["entry_trigger", "Entry timing"],
    ["budget_cap", "Total risk budget"],
    ["schema_version", "format version"],
    ["id", "rule ID"],
    ["conditions.of[2].from", "Condition 3 · session start"],
    ["conditions.of[2].to", "Condition 3 · session end"],
    ["veto.of[0].timezone", "Veto condition 1 · time zone"],
    ["conditions.of[0].left.feed", "Condition 1 · feed"],
    ["", "Rule"],
    ["action.consequence_level", "What happens on trigger"],
    ["action.order.size", "Size"],
    ["action.order.stop.distance", "Stop distance (% of entry)"],
    ["action.order.stop.basis", "Stop distance (% of entry)"],
    ["exits[0].when", "Exit 1 · condition"],
    ["exits[1].fraction", "Exit 2 · share closed"],
    ["exits[0].when.of[1].left.lookback", "Exit 1 · condition 2 · Lookback"],
    ["exits", "Exits"],
    ["conditions.of[0].left.period", "Condition 1 · Period"],
    ["take_profit.distance", "Take profit"],
  ])("names %s as %s", (path, label) => {
    expect(refusalFieldLabel(path, t)).toBe(label);
  });

  it.each(["provenance.derived_from_hash", "constructor", "toString"])(
    "keeps the raw path %j when it has no word for it",
    (path) => {
      expect(refusalFieldLabel(path, t)).toBe(path);
    },
  );

  it("has a German word for every path it names", () => {
    const deT = translator(de as Record<string, unknown>);
    expect(refusalFieldLabel("veto.of[0].of[1].params.std_dev", deT)).toBe(
      "Veto-Bedingung 1.2 · Indikator-Einstellung",
    );
    expect(refusalFieldLabel("veto.of[0].of[1].params.period", deT)).toBe("Veto-Bedingung 1.2 · Periode");
    expect(refusalFieldLabel("", deT)).toBe("Regel");
    expect(refusalFieldLabel("exits[0].fraction", deT)).toBe("Ausstieg 1 · geschlossener Anteil");
  });
});
