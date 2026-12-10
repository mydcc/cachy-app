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

import { describe, expect, it } from "vitest";
import { AI_ALLOWED_ACTIONS_DEFAULT } from "./actionPolicy";
import { droppedActionNames, triageAiActions } from "./actionTriage";

const ALLOWED = [...AI_ALLOWED_ACTIONS_DEFAULT];
const CONTEXT = { REAL_TIME_PRICE: "60000" };

const setup = (entry: number, sl: number, tp: unknown) => [
  { action: "setEntryPrice", value: entry },
  { action: "setStopLoss", value: sl },
  tp,
];

describe("triageAiActions", () => {
  it("sorts each entry into exactly one bucket: malformed, invalid, blocked or permitted", () => {
    const triage = triageAiActions(
      [
        42,
        null,
        { action: 5 },
        { action: "setLeverage", value: "high" },
        { action: "setLeverage", value: 20 },
        { action: "openPosition", value: 1 },
        { action: "setNotes", value: "plan" },
      ],
      ALLOWED,
      CONTEXT,
    );
    expect(triage.malformedCount).toBe(3);
    // The schema knows no `openPosition`, so a name outside the catalog is
    // already invalid; `blocked` holds valid actions the user switched off.
    expect(triage.invalid.map((a) => a.action)).toEqual(["setLeverage", "openPosition"]);
    expect(triage.blocked.map((a) => a.action)).toEqual(["setLeverage"]);
    expect(triage.permitted.map((a) => a.action)).toEqual(["setNotes"]);
  });

  it("checks only permitted prices against the context (BUG-0704)", () => {
    const blockedPrice = triageAiActions([{ action: "setEntryPrice", value: 12345 }], [], CONTEXT);
    expect(blockedPrice.priceCheck.unverified).toEqual([]);

    const permittedPrice = triageAiActions([{ action: "setEntryPrice", value: 12345 }], ALLOWED, CONTEXT);
    expect(permittedPrice.priceCheck.unverified.map((u) => u.action)).toEqual(["setEntryPrice"]);
  });

  it.each([
    ["1.4 below the floor", setup(100, 90, { action: "setTakeProfit", index: 0, value: 114 }), "1.40"],
    ["exactly 1.5 is not low", setup(100, 90, { action: "setTakeProfit", index: 0, value: 115 }), null],
    ["addTakeProfit counts as the first target", setup(100, 90, { action: "addTakeProfit", value: 105 }), "0.50"],
    ["a second target alone is not a setup", setup(100, 90, { action: "setTakeProfit", index: 1, value: 105 }), null],
    ["a zero stop distance has no ratio", setup(100, 100, { action: "setTakeProfit", index: 0, value: 105 }), null],
  ])("flags low reward-to-risk: %s", (_name, actions, expected) => {
    expect(triageAiActions(actions, ALLOWED, CONTEXT).lowRiskReward).toBe(expected);
  });

  it("measures only permitted actions", () => {
    const actions = setup(100, 90, { action: "setTakeProfit", index: 0, value: 105 });
    const withoutStop = ALLOWED.filter((a) => a !== "setStopLoss");
    expect(triageAiActions(actions, withoutStop, CONTEXT).lowRiskReward).toBeNull();
  });
});

describe("droppedActionNames", () => {
  const label = (count: number) => `${count} dropped`;
  const action = (name: string) => ({ action: name });

  it("is null when nothing was dropped", () => {
    expect(droppedActionNames({ blocked: [], invalid: [], malformedCount: 0 }, label)).toBeNull();
  });

  it("lists blocked, then invalid, then one count for malformed plus invalid", () => {
    expect(
      droppedActionNames(
        { blocked: [action("setLeverage")], invalid: [action("setRisk")], malformedCount: 2 },
        label,
      ),
    ).toEqual(["setLeverage", "setRisk", "3 dropped"]);
    expect(
      droppedActionNames({ blocked: [action("openPosition")], invalid: [], malformedCount: 0 }, label),
    ).toEqual(["openPosition"]);
  });
});
