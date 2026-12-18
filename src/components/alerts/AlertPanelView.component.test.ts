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
 * survives opening a starter, a sentence that tracks the document, and a
 * refusal that lands against its field instead of in one generic message.
 * FEAT-0843 rebuilt the shell as the rule inspector — a header, three layered
 * sections and a footer — so the builders' own forms are covered by their
 * component tests and this suite drives the document directly.
 */

import { readFileSync } from "node:fs";
import { resolvePlurals } from "../../tests/helpers/i18nMessages";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setPaperLeverageFeed } from "../../services/paperExchange";
import { flushSync, mount, unmount } from "svelte";
import en from "../../locales/locales/en.json";
import AlertPanelView from "./AlertPanelView.svelte";
import { alertPanelState } from "../../stores/alertPanel.svelte";
import { alertState } from "../../stores/alerts.svelte";
import { drawingStore } from "../../stores/drawings.svelte";
import { marketState } from "../../stores/market.svelte";
import { uiState } from "../../stores/ui.svelte";
import { paperState } from "../../stores/paperTrading.svelte";
import { readRuleStates, RULE_STATE_STORAGE_KEY } from "../../services/alertEngine/ruleStateStore";
import { RULES_STORAGE_KEY } from "../../services/alertEngine/migrateAlertsToRules";
import { Decimal } from "decimal.js";
import type { Condition } from "../../lib/rules/types";
import { ruleSchema } from "../../lib/rules/ruleSchema";
import { readGrids } from "../../services/alertEngine/gridStore";

const STORED_GRID = {
  kind: "grid",
  schema_version: 1,
  id: "grid-9",
  name: "stored",
  symbol: "SOLUSDT",
  side: "long",
  evaluation_timeframe: "1h",
  lower_price: "100",
  upper_price: "120",
  level_count: 4,
  spacing: "arithmetic",
  sizing: { basis: "quote_budget", amount: "400" },
  stop_out: [
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "lt",
      right: { kind: "constant", value: "90" },
      timeframe: "1h",
    },
  ],
  consequence_level: "simulate",
  enabled: true,
  provenance: { source: "human", created_at_ms: 1 },
  leverage: "5",
};

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

const openDeskSpy = vi.hoisted(() => vi.fn());
vi.mock("../../stores/alerts/openAutomationDesk", () => ({
  openAutomationDesk: openDeskSpy,
}));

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
  const resolved = resolvePlurals(current, options?.values);
  if (!options?.values) return resolved;
  return Object.entries(options.values).reduce(
    (acc, [k, v]) => acc.replace(new RegExp(`\\{${k}\\}`, "g"), String(v)),
    resolved,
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

// FEAT-0876: the grid editor prefills a grid's own leverage from the account's;
// the app always has one, so the tests feed one too.
beforeEach(() => setPaperLeverageFeed(() => new Decimal(10)));
afterEach(() => setPaperLeverageFeed(() => null));

describe("FEAT-0389: AlertPanelView shell", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    localStorage.clear();
    alertPanelState.closePanel();
    alertPanelState.reset("BTCUSDT");
    // reset() leaves the mode alone, so a case that opened a starter must not
    // hand it to the next one.
    alertPanelState.mode = "build";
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
    component = mount(AlertPanelView, { target, props: { onOpenDesk: openDeskSpy } });
    flushSync();
    return target;
  }

  /** Waits for the open starter's dynamic import to resolve and paint. */
  async function settleStarter() {
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
  }

  it("lays the rule out in layers, with the starters beside it instead of builder tabs — FEAT-0843", () => {
    const el = render();
    // No builder tab strip any more: what a rule watches is one section.
    expect(el.querySelectorAll('[role="tab"]')).toHaveLength(0);

    const sections = [...el.querySelectorAll<HTMLElement>("details[data-scope]")].map((s) => [
      s.dataset.testid,
      s.dataset.scope,
    ]);
    expect(sections).toEqual([
      ["section-signal", "shared"],
      ["section-notify", "shared"],
      // A bot's half of the rule: shown on an alert, folded and muted, so the
      // trader can see what an alert does not do.
      ["section-trade", "bot"],
    ]);
    expect(el.querySelector('[data-testid="section-trade"]')?.hasAttribute("open")).toBe(false);
    expect(el.querySelector('[data-testid="rule-level"]')?.textContent?.trim()).toBe(
      en.dashboard.alerts.inspector.level.alert,
    );

    const starters = [...el.querySelectorAll('[data-testid^="starter-"]')].map((b) =>
      b.textContent?.trim(),
    );
    expect(starters).toEqual(["Templates", "AI draft"]);
  });

  it("shows the grid editor instead of a rule in grid mode — FEAT-0850", async () => {
    const el = render();
    el.querySelector<HTMLButtonElement>('[data-testid="start-grid"]')!.click();
    flushSync();

    // The editor is a lazy chunk: allow for a cold transform under parallel load.
    await vi.waitFor(() => expect(el.querySelector('[data-testid="grid-editor-save"]')).not.toBeNull(), {
      timeout: 10_000,
    });
    expect(el.querySelector('[data-testid="rule-level"]')?.getAttribute("data-level")).toBe("grid");
    // The rule's own parts are gone: no sections, no starters, no arm footer.
    expect(el.querySelectorAll("details[data-scope]")).toHaveLength(0);
    expect(el.querySelectorAll('[data-testid^="starter-"]')).toHaveLength(0);
    expect(el.querySelector(".inspector-foot")).toBeNull();
    expect(el.querySelector(".name-input")).toBeNull();

    // New alert leaves grid mode and brings the rule back.
    el.querySelector<HTMLButtonElement>('[data-testid="start-new"]')!.click();
    flushSync();
    expect(alertPanelState.gridMode).toBe(false);
    expect(el.querySelector('[data-testid="grid-body"]')).toBeNull();
    expect(el.querySelectorAll("details[data-scope]").length).toBeGreaterThan(0);
  });

  it.each([
    ["declined", false],
    ["confirmed", true],
  ])("asks before New grid replaces an edited draft, %s — BUG-0938", async (_name, answer) => {
    const confirm = vi.spyOn(alertPanelState, "confirmDiscard").mockResolvedValue(answer);
    try {
      const el = render();
      alertPanelState.draft.name = "Edited";
      flushSync();

      el.querySelector<HTMLButtonElement>('[data-testid="start-grid"]')!.click();
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(alertPanelState.gridMode).toBe(answer));
      expect(alertPanelState.draft.name === "Edited").toBe(!answer);
    } finally {
      confirm.mockRestore();
    }
  });

  it.each([
    ["declined", false],
    ["confirmed", true],
  ])("asks before New alert replaces an edited grid, %s — BUG-0938", async (_name, answer) => {
    const confirm = vi.spyOn(alertPanelState, "confirmDiscard").mockResolvedValue(answer);
    try {
      const el = render();
      el.querySelector<HTMLButtonElement>('[data-testid="start-grid"]')!.click();
      flushSync();
      expect(confirm).not.toHaveBeenCalled();
      alertPanelState.gridTouched = true;

      el.querySelector<HTMLButtonElement>('[data-testid="start-new"]')!.click();
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(alertPanelState.gridMode).toBe(!answer));
    } finally {
      confirm.mockRestore();
    }
  });

  it.each([
    ["an untouched grid", false],
    ["an edited grid", true],
  ])("Cancel in the grid editor asks only over input, %s — BUG-0938", async (_name, edit) => {
    const confirm = vi.spyOn(alertPanelState, "confirmDiscard").mockResolvedValue(false);
    try {
      const el = render();
      el.querySelector<HTMLButtonElement>('[data-testid="start-grid"]')!.click();
      await vi.waitFor(
        () => expect(el.querySelector('[data-testid="grid-editor-cancel"]')).not.toBeNull(),
        { timeout: 10_000 },
      );
      if (edit) {
        el.querySelector('[data-testid="grid-body"] input')!.dispatchEvent(
          new Event("input", { bubbles: true }),
        );
        flushSync();
      }

      el.querySelector<HTMLButtonElement>('[data-testid="grid-editor-cancel"]')!.click();
      flushSync();

      expect(confirm).toHaveBeenCalledTimes(edit ? 1 : 0);
      expect(alertPanelState.gridMode).toBe(edit);
    } finally {
      confirm.mockRestore();
    }
  });

  /** The segment a header control currently has checked. */
  function checked(el: HTMLElement, testid: string): string | null {
    return (
      el
        .querySelector(`[data-testid="${testid}"] [aria-checked="true"]`)
        ?.getAttribute("data-value") ?? null
    );
  }

  /** Seeds a drawing draft on a symbol of its own, so tests cannot share price state. */
  function seedDrawing(symbol: string) {
    const drawing = drawingStore.addHorizontal(symbol, "70000");
    alertPanelState.seed({
      symbol,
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

  it("shows the drawing in the Signal section, with the header fixed — FEAT-0752", () => {
    seedDrawing("TABUSDT");
    alertPanelState.setTimeframe("30m");

    const el = render();
    const signal = el.querySelector('[data-testid="section-signal"]') as HTMLElement;
    expect(signal.querySelector(".drawing-summary")).not.toBeNull();
    // The condition list is the drawing's line; offering a second editor
    // beside it would edit a snapshot the arm press throws away.
    expect(signal.querySelector('[data-testid="signal-add"]')).toBeNull();

    // The market is the line's; the evaluation mode is not read by a drawing
    // rule, so neither pretends to be editable. The timeframe is the anchor.
    expect(el.querySelector<HTMLInputElement>("#alert-symbol")?.disabled).toBe(true);
    expect(
      el.querySelector('[data-testid="timeframe"]')?.getAttribute("aria-disabled"),
    ).toBeNull();
    expect(
      el.querySelector('[data-testid="evaluation-mode"]')?.getAttribute("aria-disabled"),
    ).toBe("true");
    // A starter would replace the drawing's document with an unrelated one.
    for (const starter of el.querySelectorAll<HTMLButtonElement>('[data-testid^="starter-"]')) {
      expect(starter.disabled).toBe(true);
    }

    // A chart timeframe the panel does not list is still offered, and checked.
    expect(checked(el, "timeframe")).toBe("30m");

    // The footer is the editable half; the snapshot sentence is deliberately
    // hidden for a drawing draft.
    expect(el.querySelector(".arm-btn")).not.toBeNull();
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

  it("keeps the engine-failed banner visible while a starter is open", async () => {
    alertState.engineStatus = "failed";
    const el = render();
    const warning = en.dashboard.alerts.engineUnavailableHint;
    expect(el.textContent).toContain(warning);

    (el.querySelector('[data-testid="starter-templates"]') as HTMLButtonElement).click();
    await settleStarter();

    // BUG-0382: a banner that lived in one view only would let a trader pick
    // a template with no sign that nothing evaluates it.
    expect(el.querySelector('[data-testid="starter-body"]')).not.toBeNull();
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
    expect(anchored).not.toBeNull();
    expect(anchored!.textContent?.trim()).not.toBe("");

    const symbolInput = el.querySelector("#alert-symbol") as HTMLInputElement;
    expect(symbolInput.getAttribute("aria-invalid")).toBe("true");
    expect(symbolInput.getAttribute("aria-describedby")).toBe("alert-refusal-symbol");

    // Claimed by a rendered control, so it must not *also* appear in the
    // catch-all block -- a refusal shown twice reads as two problems.
    expect(el.textContent).not.toContain(en.dashboard.alerts.panel.otherRefusals);
  });

  it("FEAT-0982: puts focus on the first refused combo row after a refused arm", () => {
    alertPanelState.draft.conditions = {
      kind: "group",
      op: "all",
      of: [
        {
          kind: "compare",
          left: { kind: "indicator", indicator: { id: "rsi", params: { length: 14 } } },
          op: "lt",
          right: { kind: "constant", value: "30" },
          timeframe: "1h",
        },
      ],
    };
    alertPanelState.refusals = [
      {
        code: "operand_bad",
        field: "conditions.of[0].left",
        i18n_key: "rules.refusal.unknownField",
        detail: "left operand refused",
      },
    ];
    const el = render();
    flushSync();
    const row = el.querySelector<HTMLElement>('[data-testid="combo-leaf"]')!;
    expect(row.getAttribute("aria-describedby")).toBeTruthy();

    const validate = vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(null);
    const arm = el.querySelector<HTMLButtonElement>(".arm-btn")!;
    arm.focus();
    arm.click();
    flushSync();

    expect(document.activeElement, "focus did not move to the refused row").toBe(row);
    validate.mockRestore();

    alertPanelState.refusals = [];
    flushSync();
    expect(row.hasAttribute("tabindex"), "the borrowed tab stop was not given back").toBe(false);
  });

  it("FEAT-0982: a refused arm skips a mark a leaf set on its own input", () => {
    const price = {
      kind: "compare" as const,
      left: { kind: "price" as const, field: "close" as const },
      op: "gt" as const,
      right: { kind: "constant" as const, value: "100" },
      timeframe: "1h",
    };
    alertPanelState.draft.conditions = {
      ...price,
      left: { kind: "indicator", indicator: { id: "rsi", params: { length: 14 } } },
    };
    const crossing = {
      kind: "cross" as const,
      left: { kind: "price" as const, field: "close" as const },
      direction: "above" as const,
      right: { kind: "constant" as const, value: "150" },
      timeframe: "1h",
    };
    alertPanelState.draft.veto = { kind: "group", op: "all", of: [crossing] };
    const el = render();
    const period = el.querySelector<HTMLInputElement>('[data-testid="combo-leaf"] input[type="number"]')!;
    period.value = "1.5";
    period.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(period.getAttribute("aria-invalid"), "the leaf marked nothing").toBe("true");

    const validate = vi.spyOn(alertPanelState, "validateDraft").mockImplementation(() => {
      alertPanelState.refusals = [
        { code: "bad", field: "veto.of[0].left", i18n_key: "rules.refusal.unknownField", detail: "" },
      ];
      return null;
    });
    el.querySelector<HTMLButtonElement>(".arm-btn")!.click();
    flushSync();

    const row = el.querySelector('[data-testid="veto-section"] [data-testid="combo-leaf"]');
    expect(row, "the veto has no row to land on").not.toBeNull();
    expect(document.activeElement).toBe(row);
    validate.mockRestore();
  });

  it("FEAT-0982: lands on the refused header control's checked option", () => {
    alertPanelState.draft.conditions = {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "100" },
      timeframe: "1h",
    };
    const el = render();
    const validate = vi.spyOn(alertPanelState, "validateDraft").mockImplementation(() => {
      alertPanelState.refusals = [
        { code: "bad", field: "trigger_timeframe", i18n_key: "rules.refusal.unknownField", detail: "" },
      ];
      return null;
    });
    const arm = el.querySelector<HTMLButtonElement>(".arm-btn")!;
    arm.focus();
    arm.click();
    flushSync();

    const checked = el.querySelector('[data-testid="timeframe"] [role="radio"][aria-checked="true"]');
    expect(checked, "no checked timeframe").not.toBeNull();
    expect(document.activeElement).toBe(checked);
    validate.mockRestore();
  });

  function refuseTimeframe() {
    return vi.spyOn(alertPanelState, "validateDraft").mockImplementation(() => {
      alertPanelState.refusals = [
        { code: "bad", field: "trigger_timeframe", i18n_key: "rules.refusal.unknownField", detail: "" },
      ];
      return null;
    });
  }

  function makeBotWithStop(el: HTMLElement, distance: string): HTMLInputElement {
    const stop = el.querySelector<HTMLInputElement>("#trade-stop")!;
    stop.value = distance;
    stop.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    el.querySelector<HTMLButtonElement>('[data-testid="trade-make"]')!.click();
    flushSync();
    return stop;
  }

  it("FEAT-0982: a refused 'make bot' lands on the trade field it marked", () => {
    const el = render();

    const stop = makeBotWithStop(el, "");

    expect(document.activeElement).toBe(stop);
  });

  it("FEAT-0982: a 'make bot' the core refuses lands on the refused header control", () => {
    const el = render();
    const validate = refuseTimeframe();

    makeBotWithStop(el, "2");

    const checked = el.querySelector('[data-testid="timeframe"] [role="radio"][aria-checked="true"]');
    expect(document.activeElement).toBe(checked);
    validate.mockRestore();
  });

  it("FEAT-0982: a refused drawing arm lands on the refused header control too", () => {
    seedDrawing("ARMUSDT");
    const el = render();
    const validate = refuseTimeframe();

    el.querySelector<HTMLButtonElement>(".arm-btn")!.click();
    flushSync();

    const checked = el.querySelector('[data-testid="timeframe"] [role="radio"][aria-checked="true"]');
    expect(checked, "no checked timeframe").not.toBeNull();
    expect(document.activeElement).toBe(checked);
    expect(armDrawingAlertSpy).not.toHaveBeenCalled();
    validate.mockRestore();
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
    // FEAT-0981 — named as the form names it; the core's path stays as the tooltip.
    const field = el.querySelector(".refusal-field");
    expect(field?.textContent).toBe("Condition 1 · watched value");
    expect(field?.getAttribute("title")).toBe("conditions.of.0.left");
  });

  it("sends the Trade section to the Automation desk — FEAT-0843", () => {
    const el = render();
    const button = el.querySelector<HTMLButtonElement>('[data-testid="open-desk"]');
    expect(button).not.toBeNull();

    button!.click();

    expect(openDeskSpy).toHaveBeenCalledTimes(1);
  });

  it("refuses to arm a rule that has no condition yet", () => {
    const el = render();
    const arm = el.querySelector(".arm-btn") as HTMLButtonElement;
    expect(arm.disabled).toBe(true);
  });

  it("moves the timeframe with the arrow keys, as its radiogroup role promises", () => {
    const el = render();
    const group = el.querySelector('[data-testid="timeframe"]') as HTMLElement;
    expect(group.getAttribute("role")).toBe("radiogroup");
    const segments = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const start = segments.findIndex((s) => s.getAttribute("aria-checked") === "true");
    expect(start).toBeGreaterThan(-1);
    // The promise is "the next option", not a particular pair, so the expected
    // value is read out of the group rather than written down here.
    const next = segments[(start + 1) % segments.length].dataset.value;

    segments[start].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flushSync();

    expect(alertPanelState.draft.trigger_timeframe).toBe(next);
    expect(checked(el, "timeframe")).toBe(next);
  });

  it("gives a starter the body: no arm row there, but the banners stay", () => {
    const el = render();
    expect(el.querySelector(".arm-btn")).not.toBeNull();

    alertPanelState.mode = "templates";
    alertPanelState.coreUnavailable = true;
    flushSync();

    expect(el.querySelector('[data-testid="starter-body"]')).not.toBeNull();
    expect(el.querySelector(".arm-btn")).toBeNull();
    expect(el.querySelector(".sentence")).toBeNull();
    // A missing core must not vanish because the trader went to look at a
    // template.
    expect(el.textContent).toContain(en.dashboard.alerts.panel.coreUnavailable);

    alertPanelState.mode = "build";
    flushSync();
    expect(el.querySelector('[data-testid="starter-body"]')).toBeNull();
    expect(el.querySelector(".arm-btn")).not.toBeNull();
    alertPanelState.coreUnavailable = false;
  });

  it("keeps an unfinished veto mounted and arm-blocking while a starter is open", () => {
    const el = render();
    const add = el.querySelector<HTMLButtonElement>('[data-testid="veto-add"]');
    expect(add, "no veto add button").not.toBeNull();
    add!.click();
    flushSync();
    const feed = el.querySelector<HTMLButtonElement>('[data-testid="veto-add-menu"] [data-item="feed"]');
    expect(feed, "no feed entry in the veto menu").not.toBeNull();
    feed!.click();
    flushSync();
    expect(alertPanelState.incompleteVeto).toBe(true);

    alertPanelState.mode = "templates";
    flushSync();
    expect(alertPanelState.incompleteVeto, "the starter cleared the arming guard").toBe(true);
    const incomplete = el.querySelector('[data-testid="veto-incomplete"]');
    expect(incomplete, "the veto editor was unmounted").not.toBeNull();
    expect(incomplete!.closest("[hidden]"), "the veto editor stayed visible under the starter").not.toBeNull();

    alertPanelState.mode = "build";
    flushSync();
    expect(
      el.querySelector('[data-testid="combo-leaf"]')?.getAttribute("data-leaf-kind"),
    ).toBe("feed");
    expect(alertPanelState.incompleteVeto).toBe(true);
  });

  it("shows veto refusals in the footer banner while the veto editor is hidden", () => {
    const el = render();
    alertPanelState.refusals = [
      {
        code: "veto_left_missing",
        field: "veto.of.0.left",
        i18n_key: "rules.refusal.unknownField",
        detail: "veto has no left operand",
      },
    ];
    alertPanelState.mode = "templates";
    flushSync();

    const banner = [...el.querySelectorAll(".inspector-foot .banner--warning")].find((node) =>
      node.textContent?.includes(en.dashboard.alerts.panel.otherRefusals),
    );
    expect(banner, "the hidden veto's refusal disappeared with its editor").toBeDefined();
    expect(banner!.querySelector(".refusal-field")?.getAttribute("title")).toBe("veto.of.0.left");
    expect(banner!.textContent).toContain("Veto condition 1 · watched value");
    alertPanelState.refusals = [];
    alertPanelState.mode = "build";
  });

  it("FEAT-0543: labels the draft as the new alert, not the selected row", () => {
    const el = render();

    expect(el.querySelector('[data-testid="draft-state"]')?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.newAlert,
    );
    // Nothing to leave yet, so no way back to a fresh draft either.
    expect(el.querySelector('[data-testid="start-new"]')).toBeNull();
  });

  it("FEAT-0844: a rule loaded in place does not inherit the previous alert's order or refusal", () => {
    const stored = (id: string) => ({
      schema_version: 2,
      id,
      name: id,
      symbol: "BTCUSDT",
      trigger_timeframe: "1h",
      conditions: {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "gt",
        right: { kind: "constant", value: "100" },
      },
      action: { consequence_level: "notify" },
      enabled: true,
      provenance: { source: "human", created_at_ms: 1 },
    });
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify([stored("rule-a"), stored("rule-b")]));
    expect(alertPanelState.loadForEdit("rule-a")).toBe("loaded");
    const el = render();

    const trade = () => el.querySelector('[data-testid="section-trade"]') as HTMLElement;
    const size = () => trade().querySelector<HTMLInputElement>("#trade-size")!;
    size().value = "7";
    size().dispatchEvent(new Event("input", { bubbles: true }));
    // No stop: the press is refused in the form, which marks the stop field.
    trade().querySelector<HTMLButtonElement>('[data-testid="trade-make"]')!.click();
    flushSync();
    expect(trade().querySelector('[data-testid="trade-refusal"]')).not.toBeNull();

    // The desk's Edit loads B into the panel that is still open.
    expect(alertPanelState.loadForEdit("rule-b")).toBe("loaded");
    flushSync();

    expect(trade().querySelector('[data-testid="trade-refusal"]')).toBeNull();
    expect(trade().querySelector("#trade-stop")?.getAttribute("aria-invalid")).toBeNull();
    expect(size().value).toBe("1");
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
    flushSync();

    expect(el.querySelector<HTMLInputElement>("#alert-symbol")?.value).toBe("ETHUSDT");
    expect(checked(el, "timeframe")).toBe("4h");
    expect(checked(el, "evaluation-mode")).toBe("intrabar");

    // The condition comes back into the Signal section's list, its threshold
    // and its mark/last series with it.
    const leaf = el.querySelector('[data-testid="section-signal"] [data-testid="combo-leaf"]');
    expect(leaf, "the stored condition did not reach the condition list").not.toBeNull();
    expect(leaf!.querySelector<HTMLInputElement>('input[inputmode="decimal"]')?.value).toBe("4200");
    expect(leaf!.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("data-value")).toBe(
      "mark",
    );

    const notify = el.querySelector('[data-testid="section-notify"]') as HTMLElement;
    expect(el.querySelector('[data-testid="draft-state"]')?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.editingAlert,
    );
    expect(checked(notify, "frequency")).toBe("every_time");
    const validUntil = notify.querySelector<HTMLInputElement>('input[type="datetime-local"]');
    expect(validUntil).not.toBeNull();
    expect(validUntil!.value).not.toBe("");
    expect(notify.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("watch it");
    expect(el.querySelector('[data-testid="start-new"]')).not.toBeNull();

    // The label must go back when the trader starts a fresh draft, not only
    // flip to Editing once.
    alertPanelState.reset("BTCUSDT");
    flushSync();
    expect(el.querySelector('[data-testid="draft-state"]')?.textContent?.trim()).toBe(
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
    // The header still says what the next press does: create a new alert.
    expect(el.querySelector('[data-testid="draft-state"]')?.textContent?.trim()).toBe(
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

  it("FEAT-0991: a new alarm says arm and shows no unsaved marker until it differs", () => {
    const el = render();

    expect(el.querySelector(".arm-btn")!.textContent?.trim()).toBe(en.dashboard.alerts.panel.arm);
    expect(el.querySelector('[data-testid="unsaved-indicator"]')).toBeNull();

    alertPanelState.draft.name = "changed";
    flushSync();

    expect(el.querySelector('[data-testid="unsaved-indicator"]')?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.unsaved,
    );
  });

  it("FEAT-0991: saving an armed alarm says save changes and reports it as saved", () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "armed-1",
          name: "armed-1 alert",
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
    expect(alertPanelState.loadForEdit("armed-1")).toBe("loaded");
    const validate = acceptDraftAsIs();
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();
    const button = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    expect(button.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveChanges);
    button.click();
    flushSync();

    expect(toast).toHaveBeenCalledWith(en.dashboard.alerts.panel.saved, "success");
    validate.mockRestore();
    toast.mockRestore();
  });

  it("FEAT-0991: saving a paused alarm still says it arms, and reports it as armed", () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "paused-1",
          name: "paused-1 alert",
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
    expect(alertPanelState.loadForEdit("paused-1")).toBe("loaded");
    const validate = acceptDraftAsIs();
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();
    const button = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    // The press stores the alarm enabled, so the label must not read like a plain save.
    expect(button.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveAndArm);
    button.click();
    flushSync();

    expect(toast).toHaveBeenCalledWith(en.dashboard.alerts.panel.armed, "success");
    validate.mockRestore();
    toast.mockRestore();
  });

  it("FEAT-0991: saving an armed drawing alarm says save changes and reports it as saved", () => {
    seedDrawing("SAVEDLINEUSDT");
    quote("SAVEDLINEUSDT", "69000");
    alertPanelState.isEditing = true;
    const validate = vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(alertPanelState.draft);
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();
    const button = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    // The toast must agree with the button the trader pressed.
    expect(button.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveChanges);
    button.click();
    flushSync();

    expect(armDrawingAlertSpy).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(en.dashboard.alerts.panel.saved, "success");
    validate.mockRestore();
    toast.mockRestore();
  });

  it("FEAT-0991: saving a paused drawing alarm still says it arms, and reports it as armed", () => {
    seedDrawing("PAUSEDLINEUSDT");
    quote("PAUSEDLINEUSDT", "69000");
    alertPanelState.isEditing = true;
    alertPanelState.rearmedFromDisarmed = true;
    const validate = vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(alertPanelState.draft);
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();
    const button = el.querySelector<HTMLButtonElement>(".arm-btn")!;

    // The toast must agree with the button the trader pressed.
    expect(button.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveAndArm);
    button.click();
    flushSync();

    expect(armDrawingAlertSpy).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(en.dashboard.alerts.panel.armed, "success");
    validate.mockRestore();
    toast.mockRestore();
  });

  it("FEAT-0991: puts the new-alarm action first and groups the starters apart", () => {
    localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify([
        {
          schema_version: 2,
          id: "armed-2",
          name: "armed-2 alert",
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
    expect(alertPanelState.loadForEdit("armed-2")).toBe("loaded");
    const el = render();

    const start = el.querySelector('[data-testid="start-new"]');
    expect(start?.textContent?.trim()).toBe(en.dashboard.alerts.inspector.startNew);
    expect(start?.classList.contains("tool--primary")).toBe(true);
    const group = el.querySelector('[role="group"].tool-group');
    expect(group?.getAttribute("aria-label")).toBe(en.dashboard.alerts.panel.startersGroup);
    expect(group?.querySelector('[data-testid^="starter-"]')).not.toBeNull();
    expect(group?.contains(start as Node)).toBe(false);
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
describe("FEAT-0846: a stored bot in the inspector", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  const BOT = {
    schema_version: 2,
    id: "bot-1",
    name: "breakout",
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value: "100" },
      timeframe: "1h",
    },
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
    provenance: { source: "human", created_at_ms: 1 },
  };

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    localStorage.clear();
    alertPanelState.closePanel();
    alertPanelState.reset("BTCUSDT");
    alertPanelState.mode = "build";
    vi.clearAllMocks();
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify([BOT]));
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
    alertPanelState.reset("BTCUSDT");
  });

  function render() {
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    return target;
  }

  it("says it is a paper bot, in the badge and the header", () => {
    expect(alertPanelState.loadForEdit("bot-1")).toBe("loaded");
    const el = render();

    const level = el.querySelector<HTMLElement>('[data-testid="rule-level"]')!;
    expect(level.dataset.level).toBe("bot");
    expect(level.textContent?.trim()).toBe(en.dashboard.alerts.inspector.level.bot);
    expect(el.querySelector('[data-testid="draft-state"]')?.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.editingBot,
    );
  });

  it("saves through section ③ instead of arming the draft", () => {
    alertPanelState.loadForEdit("bot-1");
    const el = render();
    const save = vi.fn();
    alertPanelState.saveBot = save;

    const button = el.querySelector<HTMLButtonElement>('[data-testid="arm-btn"]')!;
    expect(button.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveBot);
    button.click();
    flushSync();

    expect(save).toHaveBeenCalledTimes(1);
    expect(armRuleSpy).not.toHaveBeenCalled();
  });

  it("FEAT-0982: a refused save lands on the marked field, not on the footer button", () => {
    alertPanelState.loadForEdit("bot-1");
    const el = render();
    const stop = el.querySelector<HTMLInputElement>("#trade-stop")!;
    stop.value = "";
    stop.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const save = el.querySelector<HTMLButtonElement>('[data-testid="arm-btn"]')!;
    save.focus();
    save.click();
    flushSync();

    expect(stop.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(stop);
  });

  it("FEAT-0982: a mark left by an earlier press does not take the focus of this one", () => {
    alertPanelState.loadForEdit("bot-1");
    const el = render();
    alertPanelState.refusals = [
      { code: "bad", field: "symbol", i18n_key: "rules.refusal.unknownField", detail: "" },
    ];
    const stop = el.querySelector<HTMLInputElement>("#trade-stop")!;
    stop.value = "";
    stop.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    el.querySelector<HTMLButtonElement>('[data-testid="arm-btn"]')!.click();
    flushSync();

    expect(document.activeElement).toBe(stop);
  });

  it("says it is ready to save, not ready to arm", () => {
    alertPanelState.loadForEdit("bot-1");
    const el = render();

    const status = el.querySelector<HTMLElement>('[data-testid="arm-status"]')!;
    expect(status.textContent?.trim()).toBe(en.dashboard.alerts.panel.saveBotReady);
  });

  it("keeps an edited stored rule when the discard is declined — BUG-0938", async () => {
    const confirm = vi.spyOn(alertPanelState, "confirmDiscard").mockResolvedValue(false);
    try {
      alertPanelState.loadForEdit("bot-1");
      const el = render();
      alertPanelState.draft.name = "Edited";
      flushSync();

      el.querySelector<HTMLButtonElement>('[data-testid="start-new"]')!.click();
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      flushSync();

      expect(alertPanelState.draft.name).toBe("Edited");
      expect(alertPanelState.openId).toBe("bot-1");
    } finally {
      confirm.mockRestore();
    }
  });

  it("goes back to an alert when a new draft starts", () => {
    alertPanelState.loadForEdit("bot-1");
    const el = render();

    el.querySelector<HTMLButtonElement>('[data-testid="start-new"]')!.click();
    flushSync();

    expect(el.querySelector<HTMLElement>('[data-testid="rule-level"]')!.dataset.level).toBe("alert");
    expect(el.querySelector<HTMLButtonElement>('[data-testid="arm-btn"]')!.textContent?.trim()).toBe(
      en.dashboard.alerts.panel.arm,
    );
  });
});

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
    // Let any pending import settle, so the trap sees the controls inside
    // the sections and not just the shell's own.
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
    ).filter((node) => {
      if (node.closest("[hidden], [inert]")) return false;
      const folded = node.closest("details:not([open])");
      return !folded || (node.tagName === "SUMMARY" && node.parentElement === folded);
    });
  }

  function pressTab(on: HTMLElement, shiftKey = false) {
    on.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true }));
    flushSync();
  }

  it("has more than one stop to cycle between", async () => {
    const el = await render();
    expect(focusables(el).length).toBeGreaterThan(1);
  });

  it("FEAT-0982: wraps at the last reachable control when the tail of the panel is hidden", async () => {
    const el = await render();
    const tail = document.createElement("div");
    tail.hidden = true;
    tail.appendChild(document.createElement("button"));
    (el.querySelector('[role="region"]') ?? el).appendChild(tail);
    const stops = focusables(el);

    stops[stops.length - 1].focus();
    pressTab(stops[stops.length - 1]);

    expect(document.activeElement).toBe(stops[0]);
  });

  it("FEAT-0982: does not count a control inside a folded <details> as the end of the cycle", async () => {
    const el = await render();
    const tail = document.createElement("details");
    tail.innerHTML = "<summary>Tail</summary><button>folded</button>";
    el.querySelector(".alert-panel")!.appendChild(tail);
    const summary = tail.querySelector("summary")!;

    summary.focus();
    pressTab(summary);

    // The summary is the last stop, so Tab wraps to the panel's first: the rule's name.
    expect(document.activeElement).toBe(el.querySelector(".name-input"));
  });

  it("FEAT-0982: titles the composer's sections with headings and does not announce the sentence on every edit", async () => {
    const el = await render();
    // role=heading rather than an <h3> element: inside <summary> a real
    // heading element is not exposed as one.
    const titles = [...el.querySelectorAll('summary [role="heading"][aria-level="3"]')];
    expect(titles.length).toBeGreaterThan(0);
    // The panel title is the h2 above them, so nothing is skipped from h1.
    expect(el.querySelector("h2")?.textContent?.trim()).toBe(en.dashboard.alerts.panel.title);
    expect(el.querySelector(".sentence[aria-live]")).toBeNull();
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
 * That it lives in the header and not in the Notify section is asserted below
 * rather than left to a comment: the mode is inside the document's content
 * hash, and every field `RuleLifecycleFields` owns is deliberately outside it.
 * A control that drifted into Notify would sit among fields that change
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
   * The mode's cell in the header grid: the segmented control, its refusal
   * anchor and its hint. Found by test id rather than by position, which
   * would follow whichever control someone adds to the header next.
   */
  function modeField(el: HTMLElement): HTMLElement {
    const field = el.querySelector('[data-testid="evaluation-mode"]')?.parentElement;
    if (!field) throw new Error("no evaluation-mode field in the header");
    return field;
  }

  function modeControl(el: HTMLElement): HTMLElement {
    return modeField(el).querySelector('[data-testid="evaluation-mode"]') as HTMLElement;
  }

  function choose(el: HTMLElement, value: string) {
    const segment = modeControl(el).querySelector<HTMLButtonElement>(`[data-value="${value}"]`);
    if (!segment) throw new Error(`no ${value} segment`);
    segment.click();
    flushSync();
  }

  it("offers both instants and starts on the closed candle", () => {
    const el = render();
    const segments = [...modeControl(el).querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(segments.map((o) => o.textContent?.trim())).toEqual([
      en.dashboard.alerts.inspector.evaluation.close,
      en.dashboard.alerts.inspector.evaluation.intrabar,
    ]);
    // The short label fits the grid; the full wording stays one hover away.
    expect(segments.map((o) => o.title)).toEqual([
      en.dashboard.alerts.panel.evaluationModeOption.close,
      en.dashboard.alerts.panel.evaluationModeOption.intrabar,
    ]);

    // A fresh draft carries no mode at all, and the control still has to show
    // the instant that document will actually be evaluated at.
    expect(alertPanelState.draft.evaluation_mode).toBeUndefined();
    expect(
      modeControl(el).querySelector('[aria-checked="true"]')?.getAttribute("data-value"),
    ).toBe("close");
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
    expect(el.querySelector("header.inspector-head")?.contains(modeField(el))).toBe(true);
    expect(el.querySelector('[data-testid="section-notify"]')?.contains(modeField(el))).toBe(false);
    expect(el.querySelector(".inspector-foot")?.contains(modeField(el))).toBe(false);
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

    const control = modeControl(el);
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(control.getAttribute("aria-describedby")).toBe("alert-refusal-evaluation-mode");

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
    const header = el.querySelector("header.inspector-head") as HTMLElement;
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

describe("a grid saved in the composer stays open there — FEAT-0850", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeAll(async () => {
    // The save runs through the real core, as the trader's would.
    const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
      default: (binary: BufferSource) => Promise<unknown>;
    };
    await mod.default(readFileSync(WASM_BINARY));
    ruleSchema.setLoader(async () => mod as never);
    await ruleSchema.load();
  });

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    localStorage.clear();
    alertPanelState.closePanel();
    alertPanelState.reset("BTCUSDT");
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
    alertPanelState.reset("BTCUSDT");
  });

  function setInput(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }

  async function mountOnGridEditor(): Promise<void> {
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    await vi.waitFor(() => expect(target.querySelector("[data-testid='grid-bot-editor']")).not.toBeNull());
  }

  const field = (id: string) => target.querySelector<HTMLInputElement>(`#${id}`);

  it("opens a new grid on the market it was started on — FEAT-0853", async () => {
    alertPanelState.startGrid("ETHUSDT");
    await mountOnGridEditor();

    expect(field("grid-create-symbol")?.value).toBe("ETHUSDT");
  });

  it("clears a new grid's form when another new grid replaces it — FEAT-0853", async () => {
    alertPanelState.startGrid("BTCUSDT");
    await mountOnGridEditor();
    setInput(field("grid-create-name")!, "typed and discarded");

    alertPanelState.startGrid("ETHUSDT");
    flushSync();
    await vi.waitFor(() => expect(field("grid-create-symbol")?.value).toBe("ETHUSDT"));
    expect(field("grid-create-name")?.value).toBe("");
  });

  it("does not call a live grid a paper grid — BUG-0915", async () => {
    localStorage.setItem("cachy_grids_v1", JSON.stringify([{ ...STORED_GRID, consequence_level: "send" }]));
    expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
    await mountOnGridEditor();

    const level = target.querySelector<HTMLElement>("[data-testid='rule-level']")!;
    expect(level.textContent?.trim()).toBe("Grid · Live");
    expect(level.title).not.toContain("never places a live order");
  });

  it("calls a stored paper grid a paper grid — BUG-0915", async () => {
    localStorage.setItem("cachy_grids_v1", JSON.stringify([STORED_GRID]));
    expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
    await mountOnGridEditor();

    const level = target.querySelector<HTMLElement>("[data-testid='rule-level']")!;
    expect(level.textContent?.trim()).toBe(en.dashboard.alerts.inspector.level.grid);
    expect(level.title).toBe(en.dashboard.alerts.inspector.level.gridHint);
  });

  it("does not offer Save & start for a stored grid it edits — FEAT-0853", async () => {
    localStorage.setItem("cachy_grids_v1", JSON.stringify([STORED_GRID]));
    // Save & start needs a paper account; without one the button is absent anyway.
    paperState.setEnabled(true);
    try {
      expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
      await mountOnGridEditor();

      expect(target.querySelector("[data-testid='grid-editor-save']")).not.toBeNull();
      expect(target.querySelector("[data-testid='grid-editor-save-start']")).toBeNull();
    } finally {
      paperState.setEnabled(false);
    }
  });

  it("counts an added stop-out row as an unsaved edit — FEAT-0853", async () => {
    alertPanelState.startGrid("BTCUSDT");
    await mountOnGridEditor();
    expect(alertPanelState.hasUnsavedDraft).toBe(false);

    target.querySelector<HTMLButtonElement>("[data-testid='grid-stopout-add']")!.click();
    flushSync();

    expect(alertPanelState.hasUnsavedDraft).toBe(true);
  });

  it("shows the second grid's values, none of the first's, when switching between grids — FEAT-0853", async () => {
    localStorage.setItem(
      "cachy_grids_v1",
      JSON.stringify([STORED_GRID, { ...STORED_GRID, id: "grid-10", name: "other", lower_price: "200", upper_price: "240" }]),
    );
    expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
    await mountOnGridEditor();
    setInput(field("grid-edit-grid-9-lower")!, "101");

    expect(alertPanelState.loadGridForEdit("grid-10")).toBe("loaded");
    flushSync();
    await vi.waitFor(() => expect(field("grid-edit-grid-10-lower")?.value).toBe("200"));
    expect(field("grid-edit-grid-9-lower")).toBeNull();

    expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
    flushSync();
    await vi.waitFor(() => expect(field("grid-edit-grid-9-lower")?.value).toBe("100"));
  });

  it("writes the new grid and reopens the composer on it", async () => {
    alertPanelState.startGrid();
    component = mount(AlertPanelView, { target, props: {} });
    flushSync();
    await vi.waitFor(() => expect(target.querySelector("#grid-create-lower")).not.toBeNull());

    setInput(target.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
    setInput(target.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
    setInput(target.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
    setInput(target.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
    setInput(target.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");
    target.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
    flushSync();

    const written = readGrids();
    expect(written).toHaveLength(1);
    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.isEditing).toBe(true);
    expect(alertPanelState.gridSnapshot?.id).toBe(written[0].id);
    await vi.waitFor(() =>
      expect(target.querySelector(`#grid-edit-${written[0].id}-lower`)).not.toBeNull(),
    );
    expect(target.querySelector('[data-testid="draft-state"]')?.textContent).toContain(
      en.dashboard.alerts.panel.editingGrid,
    );
  });
});
