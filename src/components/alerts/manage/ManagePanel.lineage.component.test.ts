// @vitest-environment happy-dom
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
 * FEAT-0847 — an alarm row names the bots derived from it.
 *
 * Against the real core: the link is the core's content hash, and a stand-in
 * hash would prove only that the stand-in agrees with itself. Kept apart from
 * `ManagePanel.component.test.ts` so loading the core cannot change what
 * that file's cases see.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

vi.mock("../../../services/alertEngine/cutoverNotice", () => ({
  shouldShowCutoverNotice: () => Promise.resolve(false),
  acknowledgeCutoverNotice: vi.fn(),
}));

vi.mock("../../../locales/i18n", () => {
  const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
    let current: unknown = en;
    for (const part of key.split(".")) current = (current as Record<string, unknown>)?.[part];
    if (typeof current !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      current,
    );
  };
  const readable = <T,>(value: T) => ({
    subscribe: (fn: (val: T) => void) => {
      fn(value);
      return () => {};
    },
  });
  return { _: readable(translate), locale: readable("en") };
});

import ManagePanel from "./ManagePanel.svelte";
import { ruleSchema } from "../../../lib/rules/ruleSchema";
import type { RuleDocument } from "../../../lib/rules/types";
import { alertState } from "../../../stores/alerts.svelte";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");
const RULES_KEY = "cachy_rules_v1";

function alarm(id: string, name: string): RuleDocument {
  return {
    schema_version: ruleSchema.schemaVersion() as RuleDocument["schema_version"],
    id,
    name,
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value: "70000" },
      timeframe: "1h",
    },
    action: { consequence_level: "notify" },
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
  };
}

function botFrom(id: string, name: string, parent: RuleDocument): RuleDocument {
  return {
    ...alarm(id, name),
    action: {
      consequence_level: "simulate",
      order: {
        side: "buy",
        size_basis: "percent_of_equity",
        size: "1",
        stop: { basis: "percent_of_entry", distance: "2" },
      },
    },
    enabled: false,
    provenance: {
      source: "human",
      created_at_ms: 2,
      derived_from_hash: ruleSchema.contentHash(parent),
    },
  };
}

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

describe("FEAT-0847: an alarm names the bots derived from it", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    localStorage.clear();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
    localStorage.clear();
  });

  function render(rules: RuleDocument[]): HTMLElement {
    localStorage.setItem(RULES_KEY, JSON.stringify(rules));
    alertState.rulesVersion += 1;
    component = mount(ManagePanel, { target, props: { view: "alerts" } });
    flushSync();
    return target;
  }

  const lineageOf = (id: string) =>
    target.querySelector(`[data-testid="alert-lineage-${id}"]`)?.textContent?.trim();

  it("lists the bots promoted from the alarm as it stands", () => {
    const source = alarm("a1", "breakout");
    render([source, botFrom("b1", "bot one", source), botFrom("b2", "bot two", source)]);

    expect(lineageOf("a1")).toBe(
      en.dashboard.alerts.manageList.derivedBots.replace("{names}", "bot one, bot two"),
    );
  });

  it("says nothing once the alarm was edited after the promotion", () => {
    const source = alarm("a1", "breakout");
    const bot = botFrom("b1", "bot one", source);
    // Identity follows content: the alarm with another threshold is no
    // longer what the bot was derived from. (A rename is not a content
    // change: the hash covers the strategy, not its label.)
    const edited: RuleDocument = {
      ...source,
      conditions: { ...source.conditions, right: { kind: "constant", value: "71000" } } as RuleDocument["conditions"],
    };
    render([edited, bot]);

    expect(target.querySelector('[data-testid="alert-row-a1"]')).not.toBeNull();
    expect(lineageOf("a1")).toBeUndefined();
  });

  it("says nothing for an alarm nothing was derived from", () => {
    render([alarm("a1", "breakout")]);

    expect(lineageOf("a1")).toBeUndefined();
  });
});
