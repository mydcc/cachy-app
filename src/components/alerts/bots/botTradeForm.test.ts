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

/**
 * FEAT-0845 — the trade form both hosts share.
 *
 * The size cases are the ones that matter: the check exists only to catch
 * what the core's parser rejects *without naming a field*, so it must accept
 * everything the parser accepts (`.5`, `1.`, `+5` — normalised by the core)
 * and leave everything the core *checks* (a size of `0`) to the core, which
 * names the field.
 */

import { describe, expect, it } from "vitest";
import type { ExitRule } from "../../../lib/rules/types";
import {
  emptyTradeForm,
  orderOf,
  tradeFieldOf,
  tradeFormViolation,
  tradeLayerOf,
  type BotTradeForm,
} from "./botTradeForm";

function form(overrides: Partial<BotTradeForm> = {}): BotTradeForm {
  return { ...emptyTradeForm(), stopDistance: "2", ...overrides };
}

function exit(overrides: Partial<ExitRule> = {}): ExitRule {
  return {
    when: {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value: "60000" },
      timeframe: "1h",
    },
    close: "all",
    ...overrides,
  } as ExitRule;
}

describe("sizes the core's parser takes are left alone", () => {
  for (const size of ["1", "0.5", ".5", "1.", "+5", "5.0", "007"]) {
    it(`accepts ${JSON.stringify(size)}`, () => {
      expect(tradeFormViolation(form({ size }))).toBeNull();
    });
  }

  it("leaves a size of 0 to the core, which names the field", () => {
    expect(tradeFormViolation(form({ size: "0" }))).toBeNull();
  });

  for (const size of ["", "  ", "abc", "1,5", "1e3", ".", "+"]) {
    it(`refuses ${JSON.stringify(size)} at the size field`, () => {
      expect(tradeFormViolation(form({ size }))).toEqual({
        key: "settings.automation.editor.sizeDecimal",
        field: "size",
      });
    });
  }
});

describe("the checks the form owns", () => {
  it("asks for a stop before anything else", () => {
    expect(tradeFormViolation(form({ stopDistance: " " }))).toEqual({
      key: "settings.automation.stopRequired",
      field: "stop",
    });
  });

  it("lets a stored bot without a stop be saved without inventing one", () => {
    expect(
      tradeFormViolation(form({ stopDistance: "", size: "2" }), { stopOptional: true }),
    ).toBeNull();
  });

  it("still refuses an empty size when the stop is optional", () => {
    expect(tradeFormViolation(form({ stopDistance: "", size: "" }), { stopOptional: true })).toEqual(
      {
        key: "settings.automation.editor.sizeDecimal",
        field: "size",
      },
    );
  });

  it("refuses an exit compared against an empty constant", () => {
    const empty = exit({
      when: {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "gte",
        right: { kind: "constant", value: "" },
        timeframe: "1h",
      },
    } as Partial<ExitRule>);

    expect(tradeFormViolation(form({ exits: [exit(), empty] }))).toEqual({
      key: "settings.automation.editor.valueRequired",
      field: "exit-1-value",
    });
  });

  it("refuses a partial exit without a fraction", () => {
    expect(tradeFormViolation(form({ exits: [exit({ close: "partial" })] }))).toEqual({
      key: "settings.automation.editor.fractionRequired",
      field: "exit-0-fraction",
    });
  });

  it("refuses a limit that is not a whole number", () => {
    expect(
      tradeFormViolation(form({ firing: { ...emptyTradeForm().firing, maxPositions: "1.5" } })),
    ).toEqual({
      key: "settings.automation.editor.countWholeNumber",
      field: "maxPositions",
    });
  });

  it("accepts whole-number limits and leaves empty ones out of the count", () => {
    expect(
      tradeFormViolation(
        form({ firing: { ...emptyTradeForm().firing, maxPositions: "2", maxEntriesPerDay: "" } }),
      ),
    ).toBeNull();
  });
});

describe("turning the form into document fields", () => {
  it("trims the order and keeps money as the text that was typed", () => {
    expect(orderOf(form({ size: " 0.5 ", stopDistance: " 2 " }))).toEqual({
      side: "buy",
      size_basis: "percent_of_equity",
      size: "0.5",
      stop: { basis: "percent_of_entry", distance: "2" },
    });
  });

  it("writes no stop at all when the form has none", () => {
    // An empty distance would be a distance the core has to parse and refuse;
    // a bot stored without a stop keeps none.
    expect(orderOf(form({ stopDistance: " " }))).not.toHaveProperty("stop");
  });

  it("carries only what the trader set", () => {
    expect(tradeLayerOf(form(), undefined)).toEqual({});
  });

  it("opens the announcement gate for `multi` and leaves it alone otherwise", () => {
    const firing = emptyTradeForm().firing;
    expect(tradeLayerOf(form({ firing: { ...firing, policy: "multi" } }), "once")).toEqual({
      firing_policy: "multi",
      frequency: "once_per_candle_close",
    });
    expect(tradeLayerOf(form({ firing: { ...firing, policy: "once" } }), "every_time")).toEqual({
      firing_policy: "once",
      frequency: "every_time",
    });
  });

  it("converts the counts and keeps the caps as text", () => {
    expect(
      tradeLayerOf(
        form({
          target: "5",
          firing: {
            policy: undefined,
            maxPositions: "2",
            maxEntriesPerDay: "3",
            maxRiskPerPosition: "1.5",
            budgetCap: "500",
            entryTrigger: "confirmation",
          },
        }),
        undefined,
      ),
    ).toEqual({
      take_profit: { basis: "percent_of_entry", distance: "5" },
      max_positions: 2,
      max_entries_per_day: 3,
      max_risk_per_position: "1.5",
      budget_cap: "500",
      entry_trigger: "confirmation",
    });
  });
});

describe("anchoring a core refusal", () => {
  it("maps the paths the core names onto the fields the trader sees", () => {
    expect(tradeFieldOf("action.order.size")).toBe("size");
    expect(tradeFieldOf("action.order.stop.distance")).toBe("stop");
    expect(tradeFieldOf("exits[1].fraction")).toBe("exit-1-fraction");
    expect(tradeFieldOf("take_profit.distance")).toBe("take-profit");
    expect(tradeFieldOf("max_positions")).toBe("maxPositions");
    expect(tradeFieldOf("max_entries_per_day")).toBe("maxEntriesPerDay");
    expect(tradeFieldOf("max_risk_per_position")).toBe("maxRiskPerPosition");
    expect(tradeFieldOf("budget_cap")).toBe("budgetCap");
    expect(tradeFieldOf("entry_trigger")).toBe("entry-trigger");
  });

  it("answers null for a path with no field on screen", () => {
    expect(tradeFieldOf("action.order")).toBeNull();
    expect(tradeFieldOf("")).toBeNull();
  });
});
