// @vitest-environment happy-dom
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
 * FEAT-0389 -- the shell's own acceptance criteria, exercised through the DOM.
 *
 * Three of them are here because nothing else can check them: a banner that
 * survives a tab switch, a sentence that tracks the document, and a refusal
 * that lands against its field instead of in one generic message. The builder
 * tabs are stubs today, so this suite deliberately drives the document
 * directly rather than through a form that does not exist yet.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../locales/locales/en.json";
import AlertPanelView from "./AlertPanelView.svelte";
import { alertPanelState } from "../../stores/alertPanel.svelte";
import { alertState } from "../../stores/alerts.svelte";
import { drawingStore } from "../../stores/drawings.svelte";
import { marketState } from "../../stores/market.svelte";
import { uiState } from "../../stores/ui.svelte";
import { readRuleStates, RULE_STATE_STORAGE_KEY } from "../../services/alertEngine/ruleStateStore";
import { RULES_STORAGE_KEY } from "../../services/alertEngine/migrateAlertsToRules";
import { Decimal } from "decimal.js";
import type { Condition } from "../../lib/rules/types";

vi.mock("../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Stubbed so "Escape closes without arming" can assert against the one call
// that would write a rule, rather than against a side effect of it. Nothing
// else in this suite reaches armRule -- the arm button is disabled until a
// builder produces a condition.
const armRuleSpy = vi.fn();
vi.mock("../../services/alertEngine/armRule", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../services/alertEngine/armRule")>();
  return {
    ...actual,
    // Only the write is stubbed. The readers — `readRuleStore` in particular —
    // stay real, so `loadForEdit` exercises the same seam production does.
    armRule: (...args: unknown[]) => armRuleSpy(...args),
  };
});

// FEAT-0752: the drawing branch arms through the anchor path instead of
// `armRule`. Stubbed so the test asserts which path the button chose and what
// the footer contributed, without writing a rule.
const armDrawingAlertSpy = vi.hoisted(() =>
  vi.fn(() => ({ ok: true as const, rule: { id: "drawing-rule" } })),
);
vi.mock("../../services/alertEngine/createDrawingAlert", () => ({
  armDrawingAlert: (...args: unknown[]) => armDrawingAlertSpy(...args),
  buildDrawingAlert: vi.fn(),
}));

/** The document a drawing seed carries: a plain price-against-a-level compare. */
const drawingCondition: Condition = {
  kind: "compare",
  left: { kind: "price", field: "close" },
  op: "gte",
  right: { kind: "constant", value: "70000" },
  timeframe: "1h",
};

const dictionary = en as Record<string, unknown>;

function getNestedTranslation(
  path: string,
  options?: { values?: Record<string, unknown> },
): string {
  let current: unknown = dictionary;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current !== "string") return path;
  if (!options?.values) return current;
  return Object.entries(options.values).reduce(
    (acc, [k, v]) => acc.replace(new RegExp(`\\{${k}\\}`, "g"), String(v)),
    current,
  );
}

vi.mock("../../locales/i18n", () => {
  const translate = (key: string, options?: { values?: Record<string, unknown> }) =>
    getNestedTranslation(key, options);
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

describe("FEAT-0389: AlertPanelView shell", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    localStorage.clear();
    alertPanelState.closePanel();
    alertPanelState.reset("BTCUSDT");
    alertState.engineStatus = "idle";
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
    alertState.engineStatus = "idle";
  });

  function render() {
    if (component) unmount(component);
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    return target;
  }

  /** Waits for the active tab's dynamic import to resolve and paint. */
  async function settleTab() {
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
  }

  it("renders every tab in the strip as a tab", () => {
    const el = render();
    const tabs = [...el.querySelectorAll('[role="tab"]')].map((t) => t.textContent?.trim());
    expect(tabs).toEqual([
      "Templates",
      // FEAT-0817. An on-ramp, not a builder: a trader arrives with a
      // description and leaves towards Combo, which is where `adopt` sends
      // them — so it sits beside Templates rather than among the builders.
      "AI draft",
      "Combo",
      "Price",
      "Indicators",
      "Candlesticks",
      "Manage",
    ]);
  });

  /** Seeds a drawing draft on a symbol of its own, so tests cannot share price state. */
  function seedDrawing(symbol: string) {
    const drawing = drawingStore.addHorizontal(symbol, "70000");
    alertPanelState.seed({
      symbol,
      tab: "drawing",
      condition: drawingCondition,
      drawing: { id: drawing.id, symbol },
    });
    return drawing;
  }

  /** Gives the symbol a fresh ticker, as the websocket would. */
  function quote(symbol: string, price: string, ageMs = 0): void {
    const data = marketState.getOrCreateSymbol(symbol);
    data.lastPrice = new Decimal(price);
    data.lastPriceUpdatedAt = Date.now() - ageMs;
  }

  function clickArm(): void {
    const el = render();
    const armButton = el.querySelector<HTMLButtonElement>(".arm-btn");
    expect(armButton).not.toBeNull();
    armButton!.click();
  }

  it("shows the drawing tab and Manage, with the header fixed — FEAT-0752", () => {
    seedDrawing("TABUSDT");
    alertPanelState.setTimeframe("30m");

    const el = render();
    const tabs = [...el.querySelectorAll('[role="tab"]')].map((t) =>
      t.textContent?.trim(),
    );

    expect(tabs).toEqual(["Drawing", "Manage"]);
    expect(
      el.querySelector("#alert-tab-drawing")?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      el.querySelector("#alert-tab-manage")?.getAttribute("aria-selected"),
    ).toBe("false");
    expect(
      el.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby"),
    ).toBe("alert-tab-drawing");

    // The market is the line's; price source and evaluation mode are not read
    // by a drawing rule, so they must not pretend to be editable.
    const symbol = el.querySelector<HTMLInputElement>('header input[type="text"]');
    expect(symbol?.disabled).toBe(true);
    const selects = [...el.querySelectorAll<HTMLSelectElement>("header select")];
    expect(selects[0]?.disabled).toBe(true); // price source
    expect(selects[1]?.disabled).toBe(false); // timeframe is the rule's anchor
    expect(selects[2]?.disabled).toBe(true); // evaluation mode

    // A chart timeframe the panel does not list still renders in the select.
    const options = [...selects[1].options].map((o) => o.textContent?.trim());
    expect(options).toContain("30m");

    // The footer is the editable half; the snapshot sentence is deliberately
    // hidden for a drawing draft.
    expect(el.querySelector(".panel-footer")).not.toBeNull();
    expect(el.querySelector(".sentence-text")).toBeNull();
  });

  it("arms a drawing through the anchor path with the footer's fields — FEAT-0752", () => {
    const drawing = seedDrawing("ARMUSDT");
    quote("ARMUSDT", "69000"); // not the seeded 70000: the arm press reads now
    alertPanelState.draft.frequency = "every_time";
    alertPanelState.draft.trigger_methods = ["sound"];
    alertPanelState.draft.note = "line watch";
    alertPanelState.setEvaluationMode("intrabar");
    alertPanelState.draft.provenance = { source: "model", created_at_ms: 7 };
    const validate = vi
      .spyOn(alertPanelState, "validateDraft")
      .mockReturnValue(alertPanelState.draft);

    const before = Date.now();
    // Read before the press: a successful arm hands the draft a new id.
    const armedId = alertPanelState.draft.id;
    const armedTimeframe = alertPanelState.draft.trigger_timeframe;
    clickArm();

    // The drawing branch must not fall through to the plain rule path.
    expect(armRuleSpy).not.toHaveBeenCalled();
    expect(armDrawingAlertSpy).toHaveBeenCalledTimes(1);
    const request = armDrawingAlertSpy.mock.calls[0][0] as {
      drawing?: { id: string };
      id?: string;
      currentPrice: Decimal;
      nowMs: number;
      timeframe: string;
      evaluationMode?: string;
      provenance?: { source: string; created_at_ms: number };
      lifecycle?: {
        frequency?: string;
        trigger_methods?: string[];
        note?: string;
      };
    };
    expect(request.drawing).toMatchObject({ id: drawing.id });
    expect(request.id).toBe(armedId);
    expect(request.currentPrice.toString()).toBe("69000");
    expect(request.timeframe).toBe(armedTimeframe);
    expect(request.nowMs).toBeGreaterThanOrEqual(before);
    expect(request.nowMs).toBeLessThanOrEqual(Date.now());
    // FEAT-0542: a drawing rule loaded for editing keeps the mode and the
    // provenance the draft carries; only the level is rebuilt from the line.
    expect(request.evaluationMode).toBe("intrabar");
    expect(request.provenance).toEqual({ source: "model", created_at_ms: 7 });
    expect(request.lifecycle).toMatchObject({
      frequency: "every_time",
      trigger_methods: ["sound"],
      note: "line watch",
    });

    validate.mockRestore();
  });

  it("does not arm when the core refuses the draft — FEAT-0752", () => {
    seedDrawing("REFUSEUSDT");
    quote("REFUSEUSDT", "69000");
    const validate = vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(null);

    clickArm();

    expect(armDrawingAlertSpy).not.toHaveBeenCalled();
    validate.mockRestore();
  });

  it("says the drawing is gone instead of arming — FEAT-0752", () => {
    alertPanelState.seed({
      symbol: "GONEUSDT",
      tab: "drawing",
      condition: drawingCondition,
      drawing: { id: "deleted-drawing", symbol: "GONEUSDT" },
    });
    const toast = vi.spyOn(uiState, "showToast");

    clickArm();

    expect(armDrawingAlertSpy).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      en.dashboard.alerts.panel.drawingMissing,
      "error",
    );
    toast.mockRestore();
  });

  it("refuses without a price and reports a stale one — FEAT-0752", () => {
    const validate = vi
      .spyOn(alertPanelState, "validateDraft")
      .mockReturnValue(alertPanelState.draft);
    seedDrawing("NOPRICEUSDT");
    const toast = vi.spyOn(uiState, "showToast");
    clickArm();
    expect(armDrawingAlertSpy).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(en.chartView.drawings.alertNoPrice, "error");

    seedDrawing("STALEUSDT");
    quote("STALEUSDT", "69000", 60 * 60 * 1000);
    clickArm();
    expect(armDrawingAlertSpy).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      en.dashboard.alerts.panel.priceStale,
      "error",
    );
    toast.mockRestore();
    validate.mockRestore();
  });

  it("reports a refused arm and leaves the list version alone — FEAT-0752", () => {
    seedDrawing("LINEUSDT");
    quote("LINEUSDT", "70000");
    const validate = vi
      .spyOn(alertPanelState, "validateDraft")
      .mockReturnValue(alertPanelState.draft);
    armDrawingAlertSpy.mockReturnValueOnce({
      ok: false,
      reason: "price-on-the-line",
    } as never);
    const toast = vi.spyOn(uiState, "showToast");
    const before = alertState.rulesVersion;

    clickArm();

    expect(toast).toHaveBeenCalledWith(
      en.chartView.drawings.alertOnTheLine,
      "error",
    );
    expect(alertState.rulesVersion).toBe(before);
    validate.mockRestore();
    toast.mockRestore();
  });

  it("keeps the engine-failed banner visible across a tab switch", async () => {
    alertState.engineStatus = "failed";
    const el = render();
    const warning = en.dashboard.alerts.engineUnavailableHint;
    expect(el.textContent).toContain(warning);

    (el.querySelector("#alert-tab-price") as HTMLButtonElement).click();
    await settleTab();

    // BUG-0382: a banner that only lived on the Manage tab would let a trader
    // build an alarm in the Price tab with no sign that nothing evaluates it.
    expect(el.textContent).toContain(warning);
  });

  it("writes the draft rule out as a sentence and updates it when the rule changes", async () => {
    const el = render();
    const sentenceOf = () => el.querySelector(".sentence-text")?.textContent ?? "";

    expect(sentenceOf()).toContain("(no condition yet)");

    alertPanelState.draft.conditions = {
      kind: "compare",
      left: { kind: "indicator", indicator: { id: "rsi", params: { length: 14 } } },
      op: "lt",
      right: { kind: "constant", value: "30" },
      timeframe: "1h",
    };
    flushSync();

    expect(sentenceOf()).toContain("RSI(14) is below 30");
    expect(sentenceOf()).not.toContain("(no condition yet)");
  });

  it("anchors a refusal against the field it names instead of one generic message", () => {
    const el = render();
    alertPanelState.refusals = [
      {
        code: "symbol_empty",
        field: "symbol",
        i18n_key: "rules.refusal.unknownField",
        detail: "symbol must not be empty",
      },
    ];
    flushSync();

    const anchored = el.querySelector("#alert-refusal-symbol");
    expect(anchored?.textContent?.trim()).not.toBe("");

    const symbolInput = el.querySelector('input[type="text"]') as HTMLInputElement;
    expect(symbolInput.getAttribute("aria-invalid")).toBe("true");
    expect(symbolInput.getAttribute("aria-describedby")).toBe("alert-refusal-symbol");

    // Claimed by a rendered control, so it must not *also* appear in the
    // catch-all block -- a refusal shown twice reads as two problems.
    expect(el.textContent).not.toContain(en.dashboard.alerts.panel.otherRefusals);
  });

  it("still shows a refusal against a field no control claims", () => {
    const el = render();
    alertPanelState.refusals = [
      {
        code: "conditions_empty",
        field: "conditions.of.0.left",
        i18n_key: "rules.refusal.unknownField",
        detail: "condition has no left operand",
      },
    ];
    flushSync();

    expect(el.textContent).toContain(en.dashboard.alerts.panel.otherRefusals);
    expect(el.textContent).toContain("conditions.of.0.left");
  });

  it("refuses to arm a rule that has no condition yet", () => {
    const el = render();
    const arm = el.querySelector(".arm-btn") as HTMLButtonElement;
    expect(arm.disabled).toBe(true);
  });

  it("moves the selection with the arrow keys, as its tablist role promises", async () => {
    const el = render();
    const strip = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const firstIndex = strip.findIndex((t) => t.id === "alert-tab-templates");
    expect(firstIndex).toBeGreaterThan(-1);
    // The promise is "the next tab", not a particular pair. Reading the id out
    // of the strip keeps this test pinned to the tablist contract, so adding a
    // tab changes the strip test above and leaves this one alone.
    const nextId = strip[firstIndex + 1].id;
    const first = strip[firstIndex];
    first.click();
    await settleTab();
    expect(first.getAttribute("aria-selected")).toBe("true");

    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settleTab();

    expect(el.querySelector(`#${nextId}`)?.getAttribute("aria-selected")).toBe("true");
    expect(first.getAttribute("aria-selected")).toBe("false");
  });

  it("gives Manage the height: no builder footer there, but the banners stay", () => {
    alertPanelState.activeTab = "price";
    const el = render();
    expect(el.querySelector(".arm-btn")).not.toBeNull();
    expect(el.querySelector(".footer-heading")).not.toBeNull();

    alertPanelState.activeTab = "manage";
    flushSync();
    expect(el.querySelector(".panel-footer")?.classList.contains("panel-footer--hidden")).toBe(true);

    alertPanelState.coreUnavailable = true;
    flushSync();

    expect(el.querySelector(".panel-footer")?.classList.contains("panel-footer--hidden")).toBe(false);
    expect(el.querySelector(".arm-btn")).toBeNull();
    expect(el.querySelector(".footer-heading")).toBeNull();
    expect(el.querySelector(".sentence")).toBeNull();
    // A missing core must not vanish because the trader went to their list.
    expect(el.textContent).toContain(en.dashboard.alerts.panel.coreUnavailable);
    // reset() leaves the tab alone, so the next case must not inherit Manage.
    alertPanelState.coreUnavailable = false;
    alertPanelState.activeTab = "price";
  });

  it("keeps an unfinished veto mounted and arm-blocking across Manage", () => {
    alertPanelState.activeTab = "price";
    const el = render();
    const add = el.querySelector<HTMLButtonElement>('[data-testid="veto-add"]');
    expect(add, "no veto add button").not.toBeNull();
    add!.click();
    flushSync();
    const kind = el.querySelector<HTMLSelectElement>('[data-testid="combo-leaf"] select');
    expect(kind, "no veto leaf kind").not.toBeNull();
    kind!.value = "feed";
    kind!.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(alertPanelState.incompleteVeto).toBe(true);

    alertPanelState.activeTab = "manage";
    flushSync();
    expect(alertPanelState.incompleteVeto, "Manage cleared the arming guard").toBe(true);
    const incomplete = el.querySelector('[data-testid="veto-incomplete"]');
    expect(incomplete, "the veto editor was unmounted").not.toBeNull();
    expect(incomplete!.closest("[hidden]"), "the veto editor stayed visible on Manage").not.toBeNull();

    alertPanelState.activeTab = "price";
    flushSync();
    const returnedKind = el.querySelector<HTMLSelectElement>('[data-testid="combo-leaf"] select');
    expect(returnedKind?.value).toBe("feed");
    expect(alertPanelState.incompleteVeto).toBe(true);
  });

  it("shows veto refusals in the Manage banner while the veto editor is hidden", () => {
    alertPanelState.activeTab = "price";
    const el = render();
    alertPanelState.refusals = [
      {
        code: "veto_left_missing",
        field: "veto.of.0.left",
        i18n_key: "rules.refusal.unknownField",
        detail: "veto has no left operand",
      },
    ];
    alertPanelState.activeTab = "manage";
    flushSync();

    const banner = [...el.querySelectorAll(".panel-footer .banner--warning")].find((node) =>
      node.textContent?.includes(en.dashboard.alerts.panel.otherRefusals),
    );
    expect(banner, "the hidden veto's refusal disappeared with its editor").toBeDefined();
    expect(banner!.textContent).toContain("veto.of.0.left");
    alertPanelState.refusals = [];
    alertPanelState.activeTab = "price";
  });

  it("FEAT-0543: labels the footer as the new alert, not the selected row", () => {
    const el = render();

    expect(el.querySelector(".footer-heading")?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.newAlert,
    );
  });

  it("FEAT-0542: loads a stored rule into the builders and the footer", async () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "edit-rule",
          name: "BTC breakout",
          symbol: "ETHUSDT",
          trigger_timeframe: "4h",
          evaluation_mode: "intrabar",
          conditions: {
            kind: "cross",
            left: { kind: "price", field: "close", source: "mark" },
            direction: "above",
            right: { kind: "constant", value: "4200" },
            timeframe: "4h",
          },
          action: { consequence_level: "notify" },
          enabled: true,
          provenance: { source: "human", created_at_ms: 1 },
          frequency: "every_time",
          valid_until_ms: Date.parse("2030-01-01T12:00:00Z"),
          trigger_methods: ["sound"],
          note: "watch it",
        },
      ]),
    );

    expect(alertPanelState.loadForEdit("edit-rule")).toBe("loaded");

    const el = render();
    // The tab is loaded through a dynamic import; wait for the chunk instead
    // of assuming a fixed number of microtasks is enough on a slow runner.
    await vi.waitFor(
      () => expect(el.querySelector(".price-tab")).not.toBeNull(),
      { timeout: 10_000 },
    );
    flushSync();

    const symbol = el.querySelector<HTMLInputElement>('header input[type="text"]');
    expect(symbol?.value).toBe("ETHUSDT");

    const selects = [...el.querySelectorAll<HTMLSelectElement>("header select")];
    expect(selects[0]?.value).toBe("close");
    expect(selects[1]?.value).toBe("4h");
    expect(selects[2]?.value).toBe("intrabar");

    const threshold = el.querySelector<HTMLInputElement>(
      '.price-tab input[inputmode="decimal"]',
    );
    expect(threshold?.value).toBe("4200");
    // The mark/last series lives in the builder, and it has to come back too.
    expect(el.querySelector<HTMLSelectElement>(".price-tab select")?.value).toBe("mark");

    const footer = el.querySelector(".panel-footer") as HTMLElement;
    expect(el.querySelector(".footer-heading")?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.editingAlert,
    );
    expect(footer.querySelector<HTMLSelectElement>("select")?.value).toBe("every_time");
    const validUntil = footer.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]',
    );
    expect(validUntil).not.toBeNull();
    expect(validUntil!.value).not.toBe("");
    expect(footer.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("watch it");

    // The label must go back when the trader starts a fresh draft, not only
    // flip to Editing once.
    alertPanelState.reset("BTCUSDT");
    flushSync();
    expect(el.querySelector(".footer-heading")?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.newAlert,
    );
  });

  /** A price condition on the draft, so the arm button is enabled. */
  function draftWithCondition(): void {
    alertPanelState.setSingleCondition({
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value: "60000" },
      timeframe: "1h",
    });
  }

  /** Snapshots the current draft at the moment of the press, without validating it. */
  function acceptDraftAsIs() {
    return vi
      .spyOn(alertPanelState, "validateDraft")
      .mockImplementation(() => JSON.parse(JSON.stringify(alertPanelState.draft)));
  }

  it("arms a second new alert beside the first instead of overwriting it", () => {
    draftWithCondition();
    const validate = acceptDraftAsIs();
    const el = render();
    const armButton = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    armButton.click();
    flushSync();
    // The trader moves the level for the next rung of a ladder and arms again.
    alertPanelState.draft.name = "second rung";
    armButton.click();
    flushSync();

    expect(armRuleSpy).toHaveBeenCalledTimes(2);
    const [first] = armRuleSpy.mock.calls[0] as [{ id: string }];
    const [second] = armRuleSpy.mock.calls[1] as [{ id: string }];
    expect(second.id).not.toBe(first.id);
    // The footer still says what the next press does: create a new alert.
    expect(el.querySelector(".footer-heading")?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.newAlert,
    );
    validate.mockRestore();
  });

  it("keeps updating the same rule when the draft is an edit", () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "edited",
          name: "edited alert",
          symbol: "BTCUSDT",
          trigger_timeframe: "1h",
          conditions: {
            kind: "cross",
            left: { kind: "price", field: "close" },
            direction: "above",
            right: { kind: "constant", value: "70000" },
            timeframe: "1h",
          },
          action: { consequence_level: "notify" },
          enabled: true,
          provenance: { source: "human", created_at_ms: 1 },
          frequency: "once",
        },
      ]),
    );
    expect(alertPanelState.loadForEdit("edited")).toBe("loaded");
    const validate = acceptDraftAsIs();
    const el = render();
    const armButton = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    armButton.click();
    flushSync();
    armButton.click();
    flushSync();

    const ids = armRuleSpy.mock.calls.map(([doc]) => (doc as { id: string }).id);
    expect(ids).toEqual(["edited", "edited"]);
    validate.mockRestore();
  });

  it("arms a second drawing alert under its own id — FEAT-0752", () => {
    seedDrawing("RUNGUSDT");
    quote("RUNGUSDT", "65000");
    const validate = acceptDraftAsIs();

    clickArm();
    flushSync();
    (target.querySelector(".arm-btn") as HTMLButtonElement).click();
    flushSync();

    expect(armDrawingAlertSpy).toHaveBeenCalledTimes(2);
    const ids = armDrawingAlertSpy.mock.calls.map(
      (call) => ((call as unknown[])[0] as { id: string }).id,
    );
    expect(ids[1]).not.toBe(ids[0]);
    validate.mockRestore();
  });

  it("FEAT-0542: re-arming a fired one-shot rule clears its fire state", () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "spent",
          name: "spent alert",
          symbol: "BTCUSDT",
          trigger_timeframe: "1h",
          conditions: {
            kind: "cross",
            left: { kind: "price", field: "close" },
            direction: "above",
            right: { kind: "constant", value: "70000" },
            timeframe: "1h",
          },
          action: { consequence_level: "notify" },
          enabled: false,
          provenance: { source: "human", created_at_ms: 1 },
          frequency: "once",
        },
      ]),
    );
    localStorage.setItem(
      RULE_STATE_STORAGE_KEY,
      JSON.stringify({ spent: { fired_count: 1 } }),
    );

    expect(alertPanelState.loadForEdit("spent")).toBe("loaded");
    expect(alertPanelState.rearmedFromDisarmed).toBe(true);

    const validate = vi
      .spyOn(alertPanelState, "validateDraft")
      .mockReturnValue(alertPanelState.draft);
    const el = render();
    (el.querySelector(".arm-btn") as HTMLButtonElement).click();

    // A stored enabled=true is not enough: the core refuses a `once` rule
    // while its fired count is set, so the write must also forget that count.
    expect(armRuleSpy).toHaveBeenCalledTimes(1);
    expect(readRuleStates()["spent"]).toBeUndefined();
    validate.mockRestore();
  });
});

/**
 * FEAT-0389 -- the two acceptance criteria the shell can only prove through
 * the keyboard: focus stays inside the panel while Tab cycles it, and Escape
 * is a way out that arms nothing.
 *
 * Escape itself is WindowManager's (see WindowManager.test.ts); what belongs
 * here is the other half of that sentence -- that the panel does not treat a
 * dismissal as a confirmation. The trap is the panel's own, because
 * WindowFrame has no shared one yet.
 */
describe("FEAT-0389: AlertPanelView keyboard containment", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    alertState.engineStatus = "idle";
    armRuleSpy.mockClear();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  async function render() {
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    // Let the active tab's dynamic import resolve, so the trap sees the
    // controls inside the tab body and not just the shell's own.
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
    return target;
  }

  /**
   * The same set the panel's own handler walks. Duplicated deliberately: a
   * test that asked the component which elements it considers focusable
   * would agree with it by construction.
   */
  function focusables(el: HTMLElement): HTMLElement[] {
    return Array.from(
      el.querySelectorAll<HTMLElement>(
        "button:not([disabled]), summary, input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ),
    );
  }

  function pressTab(on: HTMLElement, shiftKey = false) {
    on.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true }));
    flushSync();
  }

  it("has more than one stop to cycle between", async () => {
    const el = await render();
    expect(focusables(el).length).toBeGreaterThan(1);
  });

  it("wraps from the last control back to the first instead of leaving the panel", async () => {
    const el = await render();
    const stops = focusables(el);
    const last = stops[stops.length - 1];

    last.focus();
    pressTab(last);

    expect(document.activeElement).toBe(stops[0]);
  });

  it("wraps backwards from the first control to the last", async () => {
    const el = await render();
    const stops = focusables(el);

    stops[0].focus();
    pressTab(stops[0], true);

    expect(document.activeElement).toBe(stops[stops.length - 1]);
  });

  it("leaves focus alone in the middle of the cycle, so Tab still moves", async () => {
    const el = await render();
    const stops = focusables(el);
    const middle = stops[1];

    middle.focus();
    pressTab(middle);

    // The handler must not preventDefault here -- the browser's own Tab has
    // to do the moving, or the panel becomes a one-element trap.
    expect(document.activeElement).toBe(middle);
  });

  it("announces itself as a labelled region, so the trap has something to trap in", async () => {
    const el = await render();
    const panel = el.querySelector(".alert-panel");

    // The keydown handler below hangs off this element. A container that
    // handles keys without a role is unreachable for assistive tech and the
    // Svelte compiler says so; `region` rather than `dialog` because
    // WindowFrame owns the window role and this panel is not modal.
    expect(panel?.getAttribute("role")).toBe("region");
    expect(panel?.getAttribute("aria-label")).toBe(en.dashboard.alerts.panel.title);
  });

  it("arms nothing when Escape is pressed", async () => {
    const el = await render();

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();

    expect(armRuleSpy).not.toHaveBeenCalled();
  });
});

/**
 * FEAT-0477 -- the header control that says when the trigger candle is read.
 *
 * That it lives in the header and not in the lifecycle footer is asserted below
 * rather than left to a comment: the mode is inside the document's content
 * hash, and every field `RuleLifecycleFields` owns is deliberately outside it.
 * A control that drifted into the footer would sit among fields that change
 * without changing the rule's identity.
 */
describe("FEAT-0477: choosing when the trigger candle is read", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    alertState.engineStatus = "idle";
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  function render() {
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    return target;
  }

  /**
   * Found by its label rather than by position: a `select:nth-of-type` would
   * follow whichever control someone adds to the header next.
   */
  function modeField(el: HTMLElement): HTMLElement {
    const field = [...el.querySelectorAll<HTMLElement>("label.field")].find(
      (label) =>
        label.querySelector(".field-label")?.textContent?.trim() ===
        en.dashboard.alerts.panel.evaluationMode,
    );
    if (!field) throw new Error("no evaluation-mode field in the header");
    return field;
  }

  function choose(el: HTMLElement, value: string) {
    const select = modeField(el).querySelector("select") as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  }

  it("offers both instants and starts on the closed candle", () => {
    const el = render();
    const select = modeField(el).querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual([
      en.dashboard.alerts.panel.evaluationModeOption.close,
      en.dashboard.alerts.panel.evaluationModeOption.intrabar,
    ]);

    // A fresh draft carries no mode at all, and the control still has to show
    // the instant that document will actually be evaluated at.
    expect(alertPanelState.draft.evaluation_mode).toBeUndefined();
    expect(select.value).toBe("close");
  });

  it("stores the closed candle as an absent field, not as the string", () => {
    const el = render();
    choose(el, "intrabar");
    expect(alertPanelState.draft.evaluation_mode).toBe("intrabar");

    choose(el, "close");
    // The core omits `close` from the canonical form, so writing it here would
    // start persisting a default that was never persisted before -- a stored
    // document would stop being byte-identical to the one armed yesterday.
    expect(alertPanelState.draft.evaluation_mode).toBeUndefined();
  });

  it("warns about the repaint only once the intra-candle mode is chosen", () => {
    const el = render();
    expect(modeField(el).querySelector(".field-hint")).toBeNull();

    choose(el, "intrabar");
    expect(modeField(el).querySelector(".field-hint")?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.evaluationModeHint,
    );

    // Attaching it to the closed-candle default as well would train the eye to
    // skip it, which is how a warning stops being one.
    choose(el, "close");
    expect(modeField(el).querySelector(".field-hint")).toBeNull();
  });

  it("sits in the header, beside the other fields inside the content hash", () => {
    const el = render();
    expect(el.querySelector("header.panel-header")?.contains(modeField(el))).toBe(true);
    expect(el.querySelector(".panel-footer")?.contains(modeField(el))).toBe(false);
  });

  it("anchors a refusal against the evaluation mode instead of the catch-all", () => {
    const el = render();
    alertPanelState.refusals = [
      {
        code: "evaluation_mode_invalid",
        field: "evaluation_mode",
        i18n_key: "rules.refusal.unknownField",
        detail: "evaluation mode must be close or intrabar",
      },
    ];
    flushSync();

    const anchored = modeField(el).querySelector("#alert-refusal-evaluation-mode");
    expect(anchored?.textContent?.trim()).not.toBe("");

    const select = modeField(el).querySelector("select") as HTMLSelectElement;
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.getAttribute("aria-describedby")).toBe("alert-refusal-evaluation-mode");

    // Claimed by a rendered control, so it must not *also* appear in the
    // catch-all block -- a refusal shown twice reads as two problems.
    expect(el.textContent).not.toContain(en.dashboard.alerts.panel.otherRefusals);
  });

  it("moves the sentence to the forming candle, so the two cannot drift apart", () => {
    const el = render();
    alertPanelState.draft.conditions = {
      kind: "compare",
      left: { kind: "indicator", indicator: { id: "rsi", params: { length: 14 } } },
      op: "lt",
      right: { kind: "constant", value: "30" },
      timeframe: alertPanelState.draft.trigger_timeframe,
    };
    flushSync();

    const anchor = alertPanelState.draft.trigger_timeframe;
    const sentenceOf = () => el.querySelector(".sentence-text")?.textContent ?? "";
    expect(sentenceOf()).toContain(`on the ${anchor} close`);

    choose(el, "intrabar");

    // Two rules differing only in the mode have different content hashes, so a
    // sentence that did not move would describe both of them identically.
    expect(sentenceOf()).toContain(`inside the forming ${anchor} candle`);
    expect(sentenceOf()).not.toContain(`on the ${anchor} close`);
  });
});

/**
 * The header's refusal anchors as an invariant, rather than one field at a time.
 *
 * Every registered field is already asserted individually above, and that is
 * precisely the gap: a field added tomorrow gets no such test by default, and
 * each way of getting it wrong is silent. An `aria-describedby` pointing at an
 * id nothing renders is not a type error, not a console warning and not visible
 * on screen -- the association a screen reader follows is simply absent. FEAT-0477
 * shipped the other half of the same class: a control with no anchor at all, so
 * its refusal landed in the catch-all and the select never went `aria-invalid`.
 *
 * Enumerating the DOM covers the fields nobody thought to name here, which is
 * the only kind of coverage a registry can be held to.
 */
describe("every header control anchors its refusals where it says it does", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  /**
   * The registration this suite pins: the document field, and the id its
   * messages live at. Deliberately not imported from the component -- the point
   * is that adding an entry to `SHELL_REFUSAL_IDS` without a line here fails the
   * first test below, which is the moment someone has to think about the anchor.
   */
  const ANCHORS = [
    { field: "symbol", id: "alert-refusal-symbol" },
    { field: "trigger_timeframe", id: "alert-refusal-timeframe" },
    { field: "evaluation_mode", id: "alert-refusal-evaluation-mode" },
  ] as const;

  function refuseEveryAnchoredField() {
    alertPanelState.refusals = ANCHORS.map(({ field }) => ({
      code: `${field}_invalid`,
      field,
      i18n_key: "rules.refusal.unknownField",
      detail: `${field} is not acceptable`,
    }));
    flushSync();
  }

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    alertState.engineStatus = "idle";
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  function render() {
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    return target;
  }

  /** The header controls that claim their messages live somewhere else. */
  function describedControls(el: HTMLElement): HTMLElement[] {
    const header = el.querySelector("header.panel-header") as HTMLElement;
    return [...header.querySelectorAll<HTMLElement>("[aria-describedby]")];
  }

  it("claims exactly the fields the shell keeps out of the catch-all", () => {
    const el = render();
    const claimed = describedControls(el).map((c) => c.getAttribute("aria-describedby"));

    // An equality and not a length check: this fails when a control is added,
    // removed, or re-pointed at a different id -- and it is what stops the
    // loops below from passing vacuously on an empty match.
    expect(claimed).toEqual(ANCHORS.map((a) => a.id));
  });

  it("points every aria-describedby at an element that actually renders", () => {
    const el = render();
    for (const control of describedControls(el)) {
      const id = control.getAttribute("aria-describedby") as string;
      expect(el.querySelector(`#${id}`), `nothing renders #${id}`).not.toBeNull();
    }
  });

  it("shows each refused field at its own anchor and nowhere else", () => {
    const el = render();
    refuseEveryAnchoredField();

    for (const { field, id } of ANCHORS) {
      expect(
        el.querySelector(`#${id}`)?.textContent?.trim(),
        `#${id} stayed empty while ${field} was refused`,
      ).not.toBe("");
    }

    // Every refusal was claimed by a control, so the catch-all must stay away
    // entirely. A refusal in both places reads as two problems; a refusal only
    // there, with the control looking fine, is the FEAT-0477 shape.
    expect(el.textContent).not.toContain(en.dashboard.alerts.panel.otherRefusals);
  });

  it("marks a claiming control invalid only while it is refused", () => {
    const el = render();

    // `not.toBe("true")` rather than `toBe("false")`: whether an unset
    // `aria-invalid` renders as the string or is dropped is Svelte's business,
    // and pinning that would make this test about the compiler.
    for (const control of describedControls(el)) {
      expect(control.getAttribute("aria-invalid")).not.toBe("true");
    }

    refuseEveryAnchoredField();

    for (const control of describedControls(el)) {
      expect(control.getAttribute("aria-invalid")).toBe("true");
    }
  });
});
