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
 * FEAT-0813 -- the condition list as a tree editor: the lock it shows on a
 * rule it cannot represent, groups as cards, leaf kinds, refusals on a nested
 * leaf, and the warmup line the core states.
 * FEAT-0843 -- conditions are added from the add menu, already set to what
 * was picked, and every kind lands in this one list.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

import en from "../../../locales/locales/en.json";
import SignalConditions from "./SignalConditions.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { ruleSchema } from "../../../lib/rules/ruleSchema";
import { MAX_COMBO_CONDITIONS } from "../../../lib/alerts/comboConditionForm";
import type { Condition } from "../../../lib/rules/types";

const SYMBOL = "BTCUSDT";
const dictionary = en as Record<string, unknown>;

/** The mock translates with a regex; this resolves the one ICU shape the copy uses. */
function resolvePlurals(template: string, values?: Record<string, unknown>): string {
  return template.replace(
    /\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g,
    (_m, name: string, one: string, other: string) =>
      (Number(values?.[name]) === 1 ? one : other).replace("#", String(values?.[name])),
  );
}

function getNestedTranslation(path: string): string {
  let current: unknown = dictionary;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : path;
}

vi.mock("../../../locales/i18n", () => {
  const translate = (key: string, opts?: { values?: Record<string, unknown> }) =>
    resolvePlurals(getNestedTranslation(key), opts?.values).replace(/\{(\w+)\}/g, (_m, name: string) =>
      String(opts?.values?.[name] ?? `{${name}}`),
    );
  return {
    _: {
      subscribe: (fn: (val: typeof translate) => void) => {
        fn(translate);
        return () => {};
      },
    },
    locale: {
      subscribe: (fn: (val: string) => void) => {
        fn("en");
        return () => {};
      },
    },
  };
});

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

const rsi = (value: string): Condition => ({
  kind: "compare",
  left: { kind: "indicator", indicator: { id: "rsi", params: { period: 14 } } },
  op: "gt",
  right: { kind: "constant", value },
  timeframe: "1h",
});

describe("FEAT-0813/FEAT-0843: the Signal condition list", () => {
  let target: HTMLElement;
  let mounted: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset(SYMBOL);
  });

  afterEach(() => {
    if (mounted) unmount(mounted);
    mounted = null;
    target.remove();
  });

  function open(): HTMLElement {
    mounted = mount(SignalConditions, { target, props: { symbol: SYMBOL } });
    flushSync();
    return target;
  }

  function click(el: Element | null): void {
    if (!el) throw new Error("nothing to click");
    (el as HTMLElement).click();
    flushSync();
  }

  /** Opens the add menu `menu` and picks the item `item` from it. */
  function pick(el: HTMLElement, menu: string, item: string): void {
    click(el.querySelector(`[data-testid="${menu}"]`));
    click(el.querySelector(`[data-testid="${menu}-menu"] [data-item="${item}"]`));
  }

  it("locks a rule with more conditions than the cap, names the cap, and leaves the rule alone", () => {
    const oversized: Condition = {
      kind: "group",
      op: "all",
      of: Array.from({ length: MAX_COMBO_CONDITIONS + 1 }, (_, i) => rsi(String(50 + i))),
    };
    alertPanelState.draft.conditions = oversized;

    const el = open();

    const lock = el.querySelector('[data-testid="combo-locked"]');
    expect(lock?.getAttribute("data-lock-reason")).toBe("too_many");
    expect(lock?.textContent).toContain(String(MAX_COMBO_CONDITIONS));
    expect(el.querySelector('[data-testid="combo-leaf"]')).toBeNull();
    expect(plain(alertPanelState.draft.conditions)).toEqual(oversized);
  });

  it("locks a NOR group as unsupported instead of rewriting it", () => {
    const nor: Condition = { kind: "group", op: "none", of: [rsi("70")] };
    alertPanelState.draft.conditions = nor;

    const el = open();

    expect(
      el.querySelector('[data-testid="combo-locked"]')?.getAttribute("data-lock-reason"),
    ).toBe("unsupported");
    expect(plain(alertPanelState.draft.conditions)).toEqual(nor);
  });

  it("adds a group as a card and writes it into the draft as a nested group", () => {
    const el = open();
    pick(el, "signal-add", "indicator-rsi");
    pick(el, "signal-add-group", "indicator-macd");

    const group = el.querySelector('[data-testid="combo-group"]');
    expect(group).not.toBeNull();
    expect(group?.querySelectorAll('[data-testid="combo-leaf"]')).toHaveLength(1);

    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(tree.of).toHaveLength(2);
    expect(tree.of[1].kind).toBe("group");
  });

  it("adds the picked pattern as a row already set to it", () => {
    const el = open();
    pick(el, "signal-add", "pattern-morning_star");

    expect(el.querySelector('[data-testid="combo-leaf"]')?.getAttribute("data-leaf-kind")).toBe(
      "pattern",
    );
    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toMatchObject({ kind: "pattern", pattern: "morning_star" });
    // The menu closes after a pick.
    expect(el.querySelector('[data-testid="signal-add-menu"]')).toBeNull();
  });

  it("filters the menu as the trader types and adds the first match on Enter", () => {
    const el = open();
    click(el.querySelector('[data-testid="signal-add"]'));
    const search = el.querySelector<HTMLInputElement>('[data-testid="signal-add-menu"] input[type="search"]');
    if (!search) throw new Error("no search field");
    expect(document.activeElement).toBe(search);

    search.value = "macd";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    const items = [...el.querySelectorAll('[data-testid="signal-add-menu"] [data-item]')];
    expect(items.map((item) => item.getAttribute("data-item"))).toEqual(["indicator-macd"]);

    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flushSync();
    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toMatchObject({ left: { kind: "indicator", indicator: { id: "macd" } } });
  });

  it("closes the menu on Escape without adding anything", () => {
    const el = open();
    click(el.querySelector('[data-testid="signal-add"]'));
    const search = el.querySelector('[data-testid="signal-add-menu"] input');
    if (!search) throw new Error("no search field");
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();

    expect(el.querySelector('[data-testid="signal-add-menu"]')).toBeNull();
    expect(el.querySelectorAll('[data-testid="combo-leaf"]')).toHaveLength(0);
    expect(document.activeElement).toBe(el.querySelector('[data-testid="signal-add"]'));
  });

  it("leaves Escape on a closed add button to the window, which dismisses the composer", () => {
    const el = open();
    const trigger = el.querySelector('[data-testid="signal-add"]');
    if (!trigger) throw new Error("no add button");
    const reachedWindow = vi.fn();
    window.addEventListener("keydown", reachedWindow);

    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.removeEventListener("keydown", reachedWindow);

    expect(reachedWindow).toHaveBeenCalledTimes(1);
  });

  it("closes the menu when focus tabs out of it", () => {
    const el = open();
    click(el.querySelector('[data-testid="signal-add"]'));
    const search = el.querySelector('[data-testid="signal-add-menu"] input');
    if (!search) throw new Error("no search field");

    search.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    flushSync();

    expect(el.querySelector('[data-testid="signal-add-menu"]')).toBeNull();
  });

  it("says how the rows are joined, between the rows and in the toolbar", () => {
    const el = open();
    pick(el, "signal-add", "indicator-rsi");
    pick(el, "signal-add", "pattern-hammer");

    expect(el.querySelector(".join")?.textContent?.trim()).toBe(
      getNestedTranslation("dashboard.alerts.inspector.join.all"),
    );
    click(el.querySelector('[data-testid="signal-op"] [data-value="any"]'));

    expect(el.querySelector(".join")?.textContent?.trim()).toBe(
      getNestedTranslation("dashboard.alerts.inspector.join.any"),
    );
    const tree = alertPanelState.draft.conditions;
    expect(tree?.kind === "group" && tree.op).toBe("any");
  });

  it("says a leaf is unfinished and keeps arming off while it is", () => {
    const el = open();
    pick(el, "signal-add", "indicator-rsi");
    pick(el, "signal-add", "price");

    expect(el.querySelector('[data-testid="combo-incomplete"]')).not.toBeNull();
    expect(alertPanelState.incompleteConditions).toBe(true);
    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(tree.of).toHaveLength(1);

    const input = el
      .querySelectorAll('[data-testid="combo-leaf"]')[1]
      .querySelector<HTMLInputElement>('input[inputmode="decimal"]');
    if (!input) throw new Error("no threshold input on the price row");
    input.value = "60000";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    expect(el.querySelector('[data-testid="combo-incomplete"]')).toBeNull();
    expect(alertPanelState.incompleteConditions).toBe(false);
  });

  it("numbers groups by group, not by their position among the rows", () => {
    const el = open();
    pick(el, "signal-add", "indicator-rsi");
    pick(el, "signal-add", "indicator-rsi");
    pick(el, "signal-add-group", "indicator-rsi");

    expect(el.querySelector('[data-testid="combo-group"] .group-title')?.textContent).toBe(
      getNestedTranslation("dashboard.alerts.combo.groupLabel").replace("{index}", "1"),
    );
  });

  it("shows a refusal on the nested leaf the core named, not under the tree", () => {
    alertPanelState.draft.conditions = {
      kind: "group",
      op: "all",
      of: [rsi("70"), { kind: "group", op: "any", of: [rsi("30"), rsi("20")] }],
    };
    const el = open();

    alertPanelState.refusals = [
      {
        code: "test_refusal",
        field: "conditions.of[1].of[1]",
        i18n_key: "rules.refusal.test_refusal",
        detail: "test",
      },
    ];
    flushSync();

    const nestedLeaves = el.querySelectorAll('[data-testid="combo-group"] [data-testid="combo-leaf"]');
    expect(nestedLeaves).toHaveLength(2);
    expect(nestedLeaves[0].querySelector(".refusal")).toBeNull();
    expect(nestedLeaves[1].querySelector(".refusal")?.textContent).toBe(
      "rules.refusal.test_refusal",
    );
    expect(el.querySelectorAll(".refusal")).toHaveLength(1);
    // FEAT-0981 — the refused row names its refusal to assistive technology.
    const describedBy = nestedLeaves[1].getAttribute("aria-describedby");
    expect(describedBy, "the refused row is not tied to its message").toBeTruthy();
    expect(el.querySelector(`[id="${describedBy}"]`)).toBe(nestedLeaves[1].querySelector(".refusal"));
    expect(nestedLeaves[0].hasAttribute("aria-describedby")).toBe(false);
  });

  it("says so when the draft needs more history than the ceiling, instead of hiding the line", () => {
    const rsiRef = { kind: "indicator", indicator: { id: "rsi", params: { period: 14 } } } as const;
    alertPanelState.draft.conditions = {
      kind: "group",
      op: "all",
      of: [
        {
          kind: "compare",
          left: rsiRef,
          op: "gte",
          right: { kind: "window", agg: "max", lookback: 500, of: rsiRef },
          timeframe: alertPanelState.draft.trigger_timeframe,
        } as Condition,
      ],
    };

    const el = open();

    expect(el.querySelector('[data-testid="combo-locked"]')).toBeNull();
    expect(el.querySelector('[data-testid="combo-warmup"]')?.getAttribute("data-too-deep")).toBe("true");
  });

  it("a price row reads the candle value and series chosen on the row itself", () => {
    const el = open();
    pick(el, "signal-add", "price");
    const row = el.querySelector('[data-testid="combo-leaf"]');
    const field = [...(row?.querySelectorAll<HTMLSelectElement>("select") ?? [])].find((select) =>
      [...select.options].some((option) => option.value === "hlc3"),
    );
    if (!field) throw new Error("no candle value select");
    field.value = "high";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    click(row!.querySelector('[role="radio"][data-value="mark"]'));
    const input = el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[inputmode="decimal"]');
    if (!input) throw new Error("no threshold input");
    input.value = "60000";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toMatchObject({ left: { kind: "price", field: "high", source: "mark" } });
  });

  it("FEAT-0815: a session row with a preset writes a UTC window into the draft", () => {
    const el = open();
    pick(el, "signal-add", "session");
    const presets = el.querySelectorAll<HTMLSelectElement>('[data-testid="combo-leaf"] select')[0];
    presets.value = "asia";
    presets.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();

    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toEqual({ kind: "session", from: "00:00", to: "08:00", timezone: "UTC" });
  });

  it("FEAT-0815: a regime count that is not whole snaps back to the draft's value", () => {
    const el = open();
    pick(el, "signal-add", "regime");
    const period = el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[inputmode="numeric"]');
    if (!period) throw new Error("no period input");
    period.value = "14.5";
    period.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();

    expect(period.value).toBe("14");
    const tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toMatchObject({ left: { kind: "atr_percentile", period: 14 } });
  });

  it.each(["", "0", "-3", "1.5"])(
    "FEAT-0981: keeps an indicator period of %j out of the draft and marks the input",
    (typed) => {
      alertPanelState.draft.conditions = { kind: "group", op: "all", of: [rsi("70")] };
      const el = open();
      const period = el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[type="number"]');
      if (!period) throw new Error("no period input");

      period.value = typed;
      period.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();

      const tree = alertPanelState.draft.conditions;
      if (tree?.kind !== "group") throw new Error("expected a group in the draft");
      expect(plain(tree.of[0])).toMatchObject({ left: { indicator: { params: { period: 14 } } } });
      expect(period.getAttribute("aria-invalid")).toBe("true");
      // The input shows the period that arms, and a hint says why.
      expect(period.value).toBe("14");
      const hint = el.querySelector(`#${CSS.escape(period.getAttribute("aria-describedby") ?? "")}`);
      expect(hint?.textContent).toContain("14");

      period.value = "21";
      period.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
      const next = alertPanelState.draft.conditions;
      if (next?.kind !== "group") throw new Error("expected a group in the draft");
      expect(plain(next.of[0])).toMatchObject({ left: { indicator: { params: { period: 21 } } } });
      expect(period.hasAttribute("aria-invalid")).toBe(false);
      expect(period.hasAttribute("aria-describedby")).toBe(false);
    },
  );

  it("FEAT-0981: a fresh indicator does not inherit the previous one's invalid period", () => {
    alertPanelState.draft.conditions = { kind: "group", op: "all", of: [rsi("70")] };
    const el = open();
    const period = () => el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[type="number"]')!;
    period().value = "0";
    period().dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(period().getAttribute("aria-invalid")).toBe("true");

    const indicator = [...el.querySelectorAll<HTMLSelectElement>('[data-testid="combo-leaf"] select')].find((select) =>
      [...select.options].some((option) => option.value === "cci"),
    )!;
    indicator.value = "cci";
    indicator.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();

    expect(period().value).toBe("20");
    expect(period().hasAttribute("aria-invalid")).toBe(false);
  });

  it.each(["", "0", "-3", "1.5"])(
    "FEAT-0981: keeps a lookback of %j out of the draft and shows the one that arms",
    (typed) => {
      const el = open();
      pick(el, "signal-add", "price");
      const kind = [...el.querySelectorAll<HTMLSelectElement>('[data-testid="combo-leaf"] select')].find((select) =>
        [...select.options].some((option) => option.value === "rise_reaches"),
      )!;
      kind.value = "rise_reaches";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
      const lookback = el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[type="number"][min="1"]')!;
      const kept = lookback.value;
      const before = JSON.stringify(alertPanelState.draft.conditions);

      lookback.value = typed;
      lookback.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();

      expect(JSON.stringify(alertPanelState.draft.conditions), "an invalid lookback reached the draft").toBe(before);
      expect(lookback.getAttribute("aria-invalid")).toBe("true");
      expect(lookback.value, "the input does not show the lookback that arms").toBe(kept);
      const hint = el.querySelector(`#${CSS.escape(lookback.getAttribute("aria-describedby") ?? "")}`);
      expect(hint?.textContent).toContain(kept);
    },
  );

  it("FEAT-0981: keeps the lookback mark between percent kinds and drops it when the lookback goes", () => {
    const el = open();
    pick(el, "signal-add", "price");
    const kindSelect = () =>
      [...el.querySelectorAll<HTMLSelectElement>('[data-testid="combo-leaf"] select')].find((select) =>
        [...select.options].some((option) => option.value === "rise_reaches"),
      )!;
    const setKind = (kind: string) => {
      const select = kindSelect();
      select.value = kind;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      flushSync();
    };
    const lookback = () => el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[type="number"][min="1"]');
    setKind("rise_reaches");
    const before = JSON.stringify(alertPanelState.draft.conditions);

    lookback()!.value = "0";
    lookback()!.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(JSON.stringify(alertPanelState.draft.conditions), "a zero lookback reached the draft").toBe(before);
    expect(lookback()!.getAttribute("aria-invalid")).toBe("true");

    // Same input, same kept value: the mark stays.
    setKind("fall_reaches");
    expect(lookback()!.getAttribute("aria-invalid")).toBe("true");

    setKind("rises_above");
    expect(lookback()).toBeNull();
    setKind("rise_reaches");
    expect(lookback()!.hasAttribute("aria-invalid")).toBe(false);
  });

  it("opens a bare stored condition as a one-row list instead of locking it", () => {
    alertPanelState.draft.conditions = rsi("70");
    const el = open();

    expect(el.querySelector('[data-testid="combo-locked"]')).toBeNull();
    expect(el.querySelectorAll('[data-testid="combo-leaf"]')).toHaveLength(1);
  });

  it("lets an indicator row choose the price it is computed over, spelled as the core stores it", () => {
    const el = open();
    pick(el, "signal-add", "indicator-rsi");
    const source = [...el.querySelectorAll<HTMLSelectElement>('[data-testid="combo-leaf"] select')].find(
      (select) => select.value === "close" && [...select.options].some((option) => option.value === "hl2"),
    );
    if (!source) throw new Error("no price source select on the RSI row");

    source.value = "hl2";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    let tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0])).toMatchObject({ left: { indicator: { id: "rsi", field: "hl2" } } });

    // Back to the default: no field at all, so the hash is the one before.
    source.value = "close";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    tree = alertPanelState.draft.conditions;
    if (tree?.kind !== "group") throw new Error("expected a group in the draft");
    expect(plain(tree.of[0]).left).not.toHaveProperty("indicator.field");
  });

  it("states the warmup the core computes for the draft", () => {
    alertPanelState.draft.conditions = { kind: "group", op: "all", of: [rsi("70")] };

    const el = open();

    const line = el.querySelector('[data-testid="combo-warmup"]');
    expect(line).not.toBeNull();
    const expected = ruleSchema.warmupCandles(plain(alertPanelState.draft));
    expect(line?.textContent).toContain(String(expected));
  });
});

/** The draft is a rune proxy; compare plain values. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
