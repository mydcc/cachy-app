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
 * FEAT-0846 — saving a bot edited in the inspector, against the real core and
 * the real store. The question worth a real core is which save happens: the
 * signal comparison is the core's content hash, and a fake would agree with
 * whatever the test expected.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

import { isRuleRefusedError, ruleSchema } from "../../lib/rules/ruleSchema";
import type { Condition, OrderIntent, RuleDocument } from "../../lib/rules/types";
import { RuleConflictError } from "./armRule";
import { BotNotFoundError, saveBotEdit } from "./editBot";
import { RULES_STORAGE_KEY } from "./migrateAlertsToRules";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

const NOW = 1_757_030_400_000;

function compare(value: string): Condition {
  return {
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "gte",
    right: { kind: "constant", value },
    timeframe: "1h",
  };
}

const ORDER: OrderIntent = {
  side: "buy",
  size_basis: "percent_of_equity",
  size: "1",
  stop: { basis: "percent_of_entry", distance: "2" },
};

function storedBot(): RuleDocument {
  return {
    schema_version: ruleSchema.schemaVersion() as RuleDocument["schema_version"],
    id: "bot-1",
    name: "breakout",
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: compare("50000"),
    action: { consequence_level: "simulate", order: ORDER },
    take_profit: { basis: "percent_of_entry", distance: "4" },
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
  };
}

function stored(): RuleDocument[] {
  return JSON.parse(localStorage.getItem(RULES_STORAGE_KEY) ?? "[]") as RuleDocument[];
}

function seed(bot: RuleDocument = storedBot()): RuleDocument {
  const validated = ruleSchema.validate(bot);
  localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify([validated]));
  return validated;
}

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

beforeEach(() => {
  localStorage.clear();
});

describe("saving a bot edited in the inspector (FEAT-0846)", () => {
  it("saves a signal edit in place when the bot holds nothing", () => {
    const snapshot = seed();
    const edited = { ...snapshot, conditions: compare("60000"), name: "renamed" };

    const saved = saveBotEdit(
      { snapshot, edited, order: ORDER, layer: {}, exposed: false },
      NOW,
    );

    expect(saved.derived).toBe(false);
    expect(stored()).toHaveLength(1);
    const [bot] = stored();
    expect(bot.id).toBe("bot-1");
    expect(bot.name).toBe("renamed");
    expect(bot.conditions).toEqual(compare("60000"));
    expect(bot.action.consequence_level).toBe("simulate");
    expect(bot.provenance).toEqual(snapshot.provenance);
  });

  it("writes the trade layer the form says, removing what it left out", () => {
    const snapshot = seed();

    saveBotEdit(
      {
        snapshot,
        edited: snapshot,
        order: { ...ORDER, size: "2" },
        layer: { max_positions: 2 },
        exposed: false,
      },
      NOW,
    );

    const [bot] = stored();
    expect(bot.action.order?.size).toBe("2");
    expect(bot.max_positions).toBe(2);
    expect(bot).not.toHaveProperty("take_profit");
  });

  it("keeps the notify frequency on screen when no firing policy decides it", () => {
    const snapshot = seed();

    saveBotEdit(
      {
        snapshot,
        edited: { ...snapshot, frequency: "every_time" },
        order: ORDER,
        layer: {},
        exposed: false,
      },
      NOW,
    );

    expect(stored()[0].frequency).toBe("every_time");
  });

  it("never changes whether the bot is armed or how far it may act", () => {
    const snapshot = seed();

    saveBotEdit(
      {
        snapshot,
        edited: {
          ...snapshot,
          enabled: false,
          action: { consequence_level: "notify" },
        },
        order: ORDER,
        layer: {},
        exposed: false,
      },
      NOW,
    );

    const [bot] = stored();
    expect(bot.enabled).toBe(true);
    expect(bot.action.consequence_level).toBe("simulate");
  });

  it("writes a derived, paused version when a bot that holds something changes its signal", () => {
    const snapshot = seed();
    const edited = { ...snapshot, conditions: compare("60000") };

    const saved = saveBotEdit(
      { snapshot, edited, order: ORDER, layer: {}, exposed: true },
      NOW,
    );

    expect(saved.derived).toBe(true);
    const rules = stored();
    expect(rules).toHaveLength(2);
    // The old bot is exactly as it was: it still manages what it holds.
    expect(rules.find((rule) => rule.id === "bot-1")).toEqual(snapshot);
    const version = rules.find((rule) => rule.id !== "bot-1")!;
    expect(version.id).toBe(saved.bot.id);
    expect(version.conditions).toEqual(compare("60000"));
    expect(version.enabled).toBe(false);
    expect(version.action.consequence_level).toBe("simulate");
    expect(version.provenance).toEqual({
      source: "human",
      created_at_ms: NOW,
      derived_from_hash: ruleSchema.contentHash(snapshot),
    });
  });

  it("saves in place on a bot that holds something when only the trade layer changed", () => {
    const snapshot = seed();

    const saved = saveBotEdit(
      {
        snapshot,
        edited: structuredClone(snapshot),
        order: { ...ORDER, size: "3" },
        layer: { take_profit: { basis: "percent_of_entry", distance: "6" } },
        exposed: true,
      },
      NOW,
    );

    expect(saved.derived).toBe(false);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].action.order?.size).toBe("3");
  });

  it("treats a rebuilt but equal condition as the same signal", () => {
    const snapshot = seed();
    // Same content, keys in another order — what an editor that rebuilds the
    // object produces.
    const rebuilt = {
      timeframe: "1h",
      right: { value: "50000", kind: "constant" },
      op: "gte",
      left: { field: "close", kind: "price" },
      kind: "compare",
    } as unknown as Condition;

    const saved = saveBotEdit(
      { snapshot, edited: { ...snapshot, conditions: rebuilt }, order: ORDER, layer: {}, exposed: true },
      NOW,
    );

    expect(saved.derived).toBe(false);
    expect(stored()).toHaveLength(1);
  });

  it("refuses a save against a bot that changed since it was opened", () => {
    const snapshot = seed();
    seed({ ...storedBot(), name: "changed elsewhere" });

    expect(() =>
      saveBotEdit({ snapshot, edited: snapshot, order: ORDER, layer: {}, exposed: false }, NOW),
    ).toThrow(RuleConflictError);
    expect(stored()[0].name).toBe("changed elsewhere");
  });

  it("refuses a save for a bot that is gone", () => {
    const snapshot = seed();
    localStorage.setItem(RULES_STORAGE_KEY, "[]");

    let refused: unknown;
    try {
      saveBotEdit({ snapshot, edited: snapshot, order: ORDER, layer: {}, exposed: false }, NOW);
    } catch (e) {
      refused = e;
    }

    expect(refused).toBeInstanceOf(BotNotFoundError);
    // Its own wording: "changed in another tab" would send the trader to
    // reload a bot that no longer exists.
    expect((refused as BotNotFoundError).translationKey).toBe("settings.automation.botGone");
    expect(stored()).toEqual([]);
  });

  it("keeps a model's lineage when the version is derived", () => {
    const snapshot = seed({
      ...storedBot(),
      provenance: { source: "model", created_at_ms: 1 },
    });
    const edited = { ...snapshot, conditions: compare("60000") };

    const saved = saveBotEdit(
      { snapshot, edited, order: ORDER, layer: {}, exposed: true },
      NOW,
    );

    // A derived version of a model's bot is still a model's bot.
    expect(saved.bot.provenance.source).toBe("model");
    expect(saved.bot.provenance.created_at_ms).toBe(NOW);
    expect(saved.bot.provenance.derived_from_hash).toBe(ruleSchema.contentHash(snapshot));
  });

  it("does not carry an expiry that already passed into the derived version", () => {
    const snapshot = seed({ ...storedBot(), valid_until_ms: NOW - 1 });
    const edited = { ...snapshot, conditions: compare("60000") };

    const saved = saveBotEdit(
      { snapshot, edited, order: ORDER, layer: {}, exposed: true },
      NOW,
    );

    // The old window described the bot being versioned; a version that is
    // dead before it is armed would never fire.
    expect(saved.bot).not.toHaveProperty("valid_until_ms");
  });

  it("keeps an expiry that is still open on the derived version", () => {
    const snapshot = seed({ ...storedBot(), valid_until_ms: NOW + 60_000 });
    const edited = { ...snapshot, conditions: compare("60000") };

    const saved = saveBotEdit(
      { snapshot, edited, order: ORDER, layer: {}, exposed: true },
      NOW,
    );

    expect(saved.bot.valid_until_ms).toBe(NOW + 60_000);
  });

  it("writes nothing when the core refuses the result", () => {
    const snapshot = seed();
    let refused: unknown;
    try {
      saveBotEdit(
        { snapshot, edited: snapshot, order: { ...ORDER, size: "0" }, layer: {}, exposed: false },
        NOW,
      );
    } catch (e) {
      refused = e;
    }

    expect(isRuleRefusedError(refused)).toBe(true);
    expect(stored()).toEqual([snapshot]);
  });
});

describe("saving a reduce-only bot (BUG-0978)", () => {
  const reduceOnly = (): RuleDocument => {
    const bot = storedBot();
    // No stop: the core refuses one on a reduce-only order.
    const order: OrderIntent = { side: "sell", size_basis: "percent_of_equity", size: "1", reduce_only: true };
    delete bot.take_profit;
    return { ...bot, action: { ...bot.action, order } };
  };
  const form: OrderIntent = { side: "sell", size_basis: "percent_of_equity", size: "1" };

  it("keeps the flag the form does not carry", () => {
    const snapshot = seed(reduceOnly());

    saveBotEdit({ snapshot, edited: snapshot, order: form, layer: {}, exposed: false }, NOW);

    expect(stored()[0].action.order).toEqual({ ...form, reduce_only: true });
  });

  it("keeps it on the derived version of an exposed bot", () => {
    const snapshot = seed(reduceOnly());
    const edited = { ...snapshot, conditions: compare("60000") };

    const saved = saveBotEdit({ snapshot, edited, order: form, layer: {}, exposed: true }, NOW);

    expect(saved.derived).toBe(true);
    expect(saved.bot.action.order?.reduce_only).toBe(true);
  });

  it("is refused with a stop typed, and writes nothing", () => {
    const snapshot = seed(reduceOnly());
    const before = stored();

    expect(() =>
      saveBotEdit(
        {
          snapshot,
          edited: snapshot,
          order: { ...form, stop: { basis: "percent_of_entry", distance: "2" } },
          layer: {},
          exposed: false,
        },
        NOW,
      ),
    ).toThrow();
    expect(stored()).toEqual(before);
  });

  it("adds no flag to a bot stored without one", () => {
    const snapshot = seed();

    saveBotEdit({ snapshot, edited: snapshot, order: ORDER, layer: {}, exposed: false }, NOW);

    expect(stored()[0].action.order?.reduce_only).toBeFalsy();
  });
});
