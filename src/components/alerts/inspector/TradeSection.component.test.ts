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
 * FEAT-0844 / FEAT-0845 — section ③, through the DOM.
 *
 * Two presses, chosen by what the draft is. Promotion reads the store, so it
 * is offered only while the draft is the stored alert; anything else — a new
 * draft, a stored alert edited on screen — is created from the rule on screen
 * instead, and says so. A drawing alert gets neither.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import TradeSection from "./TradeSection.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { alertState } from "../../../stores/alerts.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { draftFingerprint } from "../../../lib/alerts/draftFingerprint";
import { RuleRefusedError } from "../../../lib/rules/ruleSchema";
import { AlertNotFoundError } from "../../../services/alertEngine/promoteAlert";
import { RuleConflictError } from "../../../services/alertEngine/armRule";
import { BotNotFoundError } from "../../../services/alertEngine/editBot";
import type { Condition, RuleDocument } from "../../../lib/rules/types";

const promoteSpy = vi.hoisted(() => vi.fn());
const createSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../services/alertEngine/promoteAlert", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/alertEngine/promoteAlert")>();
  return {
    ...actual,
    promoteAlertToBot: (...args: unknown[]) => promoteSpy(...args),
    createBotDraft: (...args: unknown[]) => createSpy(...args),
  };
});

const saveSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../services/alertEngine/editBot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/alertEngine/editBot")>();
  return { ...actual, saveBotEdit: (...args: unknown[]) => saveSpy(...args) };
});

const exposureSpy = vi.hoisted(() => vi.fn(() => new Set<string>()));
vi.mock("../../../services/alertEngine/botExposure", () => ({ botExposureIds: exposureSpy }));

const openDeskSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../stores/alerts/openAutomationDesk", () => ({ openAutomationDesk: openDeskSpy }));

vi.mock("../../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const dictionary = en as Record<string, unknown>;

function lookup(path: string, values?: Record<string, unknown>): string {
  let current: unknown = dictionary;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current !== "string") return path;
  return Object.entries(values ?? {}).reduce(
    (text, [k, v]) => text.replace(`{${k}}`, String(v)),
    current,
  );
}

vi.mock("../../../locales/i18n", async () => {
  const { writable } = await import("svelte/store");
  return {
    _: writable((key: string, options?: { values?: Record<string, unknown> }) =>
      lookup(key, options?.values),
    ),
    locale: writable("en"),
  };
});

const trade = en.dashboard.alerts.inspector.trade;

const ENTRY: Condition = {
  kind: "group",
  op: "all",
  of: [
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gt",
      right: { kind: "constant", value: "100" },
    },
    {
      kind: "compare",
      left: { kind: "price", field: "high" },
      op: "lt",
      right: { kind: "constant", value: "120" },
    },
  ],
};
const VETO: Condition = {
  kind: "compare",
  left: { kind: "price", field: "low" },
  op: "lt",
  right: { kind: "constant", value: "90" },
};

describe("FEAT-0844 / FEAT-0845: the Trade section makes a bot from the open rule", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    alertPanelState.incompleteConditions = false;
    alertPanelState.incompleteVeto = false;
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
  });

  function render(): HTMLElement {
    component = mount(TradeSection, { target, props: { onOpenDesk: openDeskSpy } });
    flushSync();
    return target;
  }

  /** The draft as the alert just stored under `id`, as a load or an arm leaves it. */
  function storeDraftAs(id: string): void {
    alertPanelState.draft.id = id;
    alertPanelState.storedAs = {
      id,
      fingerprint: draftFingerprint(JSON.parse(JSON.stringify(alertPanelState.draft)) as RuleDocument),
    };
  }

  /** The signal the core accepts for a create press — the draft, as validated. */
  function acceptSignal(): RuleDocument {
    const signal: RuleDocument = {
      ...(JSON.parse(JSON.stringify(alertPanelState.draft)) as RuleDocument),
      name: "  Range break  ",
      evaluation_mode: "intrabar",
      conditions: ENTRY,
      veto: VETO,
      frequency: "once",
      trigger_methods: ["browser"],
      valid_until_ms: 1_900_000_000_000,
      note: "range high",
    };
    vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(signal);
    return signal;
  }

  function byTestId<T extends HTMLElement = HTMLElement>(el: HTMLElement, id: string): T {
    const found = el.querySelector<T>(`[data-testid="${id}"]`);
    if (!found) throw new Error(`no [data-testid="${id}"]`);
    return found;
  }

  function input(el: HTMLElement, id: string): HTMLInputElement {
    const found = el.querySelector<HTMLInputElement>(`#${id}`);
    if (!found) throw new Error(`no #${id}`);
    return found;
  }

  function type(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }

  function choose(el: HTMLElement, id: string, value: string): void {
    const select = el.querySelector<HTMLSelectElement>(`#${id}`);
    if (!select) throw new Error(`no #${id}`);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
  }

  function press(el: HTMLElement): void {
    byTestId(el, "trade-make").click();
    flushSync();
  }

  describe("which press the draft gets", () => {
    it("creates from a draft that was never stored, and says no alert is armed", () => {
      const el = render();

      expect(byTestId(el, "trade-path").dataset.path).toBe("create-new");
      expect(byTestId(el, "trade-path").textContent?.trim()).toBe(trade.createNoteNew);
      expect(byTestId(el, "trade-make").textContent?.trim()).toBe(trade.create);
    });

    it("promotes a stored, unchanged alert", () => {
      storeDraftAs("alert-1");
      const el = render();

      expect(byTestId(el, "trade-make").dataset.path).toBe("promote");
      expect(byTestId(el, "trade-make").textContent?.trim()).toBe(trade.promote);
      expect(el.querySelector('[data-testid="trade-path"]')).toBeNull();
    });

    it("creates from an alert edited on screen, which promotion would take as last armed", () => {
      storeDraftAs("alert-1");
      const el = render();

      alertPanelState.draft.name = "changed on screen";
      flushSync();

      expect(byTestId(el, "trade-make").dataset.path).toBe("create-edited");
      expect(byTestId(el, "trade-path").textContent?.trim()).toBe(trade.createNoteEdited);
    });

    it("keeps promoting across a changed id and provenance, which an arm press moves on", () => {
      storeDraftAs("alert-1");
      alertPanelState.draft.provenance = { source: "human", created_at_ms: 99 };
      const el = render();

      expect(byTestId(el, "trade-make").dataset.path).toBe("promote");
    });

    it("offers nothing on a drawing alert, whose line a bot would lose", () => {
      storeDraftAs("alert-1");
      alertPanelState.drawingDraft = { id: "drawing-1", symbol: "BTCUSDT" };
      const el = render();

      expect(byTestId(el, "trade-blocked").dataset.block).toBe("drawing");
      expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();
    });
  });

  describe("what the form refuses before anything is written", () => {
    it("requires a stop", () => {
      storeDraftAs("alert-1");
      const el = render();

      press(el);

      expect(promoteSpy).not.toHaveBeenCalled();
      expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(
        en.settings.automation.stopRequired,
      );
      expect(input(el, "trade-stop").getAttribute("aria-invalid")).toBe("true");
    });

    it("refuses a size the core could not parse, anchored to the size field", () => {
      const el = render();
      type(input(el, "trade-size"), "1,5");
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(createSpy).not.toHaveBeenCalled();
      expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(
        en.settings.automation.editor.sizeDecimal,
      );
      expect(input(el, "trade-size").getAttribute("aria-invalid")).toBe("true");
      expect(input(el, "trade-size").getAttribute("aria-describedby")).toBe("trade-refusal");
    });

    it("takes the shorthands the core's parser normalises, such as `.5`", () => {
      acceptSignal();
      createSpy.mockReturnValue({ bot: { name: "x", symbol: "BTCUSDT" }, rules: [] });
      const el = render();
      type(input(el, "trade-size"), ".5");
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(el.querySelector('[data-testid="trade-refusal"]')).toBeNull();
      expect(createSpy.mock.calls[0][0].order).toEqual({
        side: "buy",
        size_basis: "percent_of_equity",
        size: ".5",
        stop: { basis: "percent_of_entry", distance: "2" },
      });
    });

    it("refuses a limit that is not a whole number, anchored to the limit", () => {
      const el = render();
      type(input(el, "trade-stop"), "2");
      type(input(el, "trade-maxPositions"), "1.5");

      press(el);

      expect(createSpy).not.toHaveBeenCalled();
      expect(input(el, "trade-maxPositions").getAttribute("aria-invalid")).toBe("true");
    });

    it("does not make a bot from an unfinished signal", () => {
      alertPanelState.incompleteConditions = true;
      const validate = vi.spyOn(alertPanelState, "validateDraft");
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(validate).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(trade.signalFirst);
    });

    it("does not make a bot from a signal the core refused", () => {
      vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(null);
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(createSpy).not.toHaveBeenCalled();
      expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(trade.signalFirst);
    });
  });

  describe("promoting a stored alert", () => {
    it("writes the order on screen and no trade layer nobody typed, then says it is done", () => {
      storeDraftAs("alert-1");
      promoteSpy.mockReturnValue({ bot: { name: "Breakout", symbol: "BTCUSDT" }, rules: [] });
      const toast = vi.spyOn(uiState, "showToast");
      const version = alertState.rulesVersion;
      const el = render();

      byTestId(el, "trade-side").querySelector<HTMLButtonElement>('[data-value="sell"]')!.click();
      choose(el, "trade-size-basis", "percent_risk");
      type(input(el, "trade-size"), " 0.5 ");
      type(input(el, "trade-stop"), "2");
      press(el);

      expect(promoteSpy).toHaveBeenCalledTimes(1);
      const [id, order, , layer] = promoteSpy.mock.calls[0];
      expect(id).toBe("alert-1");
      expect(order).toEqual({
        side: "sell",
        size_basis: "percent_risk",
        size: "0.5",
        stop: { basis: "percent_of_entry", distance: "2" },
      });
      // Only the alert's own gate comes back; nothing the trader left empty.
      expect(layer).toEqual({ frequency: "once" });
      expect(alertState.rulesVersion).toBe(version + 1);
      expect(toast).toHaveBeenCalledWith(
        lookup("settings.automation.promoted", { name: "Breakout" }),
        "success",
      );
      // A second press would write a second bot.
      expect(byTestId(el, "trade-done").textContent?.trim()).toBe(trade.madeBody);
      expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();
    });

    it("carries the target, the firing policy and the limits, and opens the gate for `multi`", () => {
      storeDraftAs("alert-1");
      promoteSpy.mockReturnValue({ bot: { name: "", symbol: "BTCUSDT" }, rules: [] });
      const el = render();

      type(input(el, "trade-stop"), "2");
      type(input(el, "trade-take-profit"), "5");
      choose(el, "trade-firing-policy", "multi");
      type(input(el, "trade-maxPositions"), "2");
      type(input(el, "trade-budgetCap"), "500");
      press(el);

      expect(promoteSpy.mock.calls[0][3]).toEqual({
        take_profit: { basis: "percent_of_entry", distance: "5" },
        firing_policy: "multi",
        frequency: "once_per_candle_close",
        max_positions: 2,
        budget_cap: "500",
      });
    });

    it("names the field the core refused", () => {
      storeDraftAs("alert-1");
      promoteSpy.mockImplementation(() => {
        throw new RuleRefusedError([
          {
            code: "size_out_of_range",
            field: "action.order.size",
            i18n_key: "rules.refusal.unknownField",
            detail: "size too large",
          },
        ]);
      });
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(byTestId(el, "trade-refusal").textContent).toContain("action.order.size");
      expect(input(el, "trade-size").getAttribute("aria-invalid")).toBe("true");
      expect(el.querySelector('[data-testid="trade-done"]')).toBeNull();
    });

    it("says the alert is gone when it was deleted in the meantime", () => {
      storeDraftAs("alert-1");
      promoteSpy.mockImplementation(() => {
        throw new AlertNotFoundError("alert-1");
      });
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(byTestId(el, "trade-refusal").textContent?.trim()).toBe(
        en.dashboard.alerts.panel.alertNotFound,
      );
    });
  });

  describe("creating from the rule on screen", () => {
    it("carries the whole signal — tree, veto, instant, notify settings — and the trade layer", () => {
      const signal = acceptSignal();
      createSpy.mockReturnValue({ bot: { name: "Range break", symbol: "BTCUSDT" }, rules: [] });
      const version = alertState.rulesVersion;
      const el = render();

      type(input(el, "trade-stop"), "1.5");
      type(input(el, "trade-take-profit"), "4");
      press(el);

      expect(promoteSpy).not.toHaveBeenCalled();
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(createSpy.mock.calls[0][0]).toEqual({
        name: "Range break",
        symbol: signal.symbol,
        trigger_timeframe: signal.trigger_timeframe,
        evaluation_mode: "intrabar",
        conditions: ENTRY,
        veto: VETO,
        order: {
          side: "buy",
          size_basis: "percent_of_equity",
          size: "1",
          stop: { basis: "percent_of_entry", distance: "1.5" },
        },
        trigger_methods: ["browser"],
        valid_until_ms: 1_900_000_000_000,
        note: "range high",
        take_profit: { basis: "percent_of_entry", distance: "4" },
        frequency: "once",
      });
      expect(alertState.rulesVersion).toBe(version + 1);
      expect(byTestId(el, "trade-done").textContent?.trim()).toBe(trade.madeBody);
    });

    it("stores the market the way the evaluation loop matches it, though the field shows it uppercase", () => {
      acceptSignal().symbol = " btcusdt ";
      createSpy.mockReturnValue({ bot: { name: "x", symbol: "BTCUSDT" }, rules: [] });
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(createSpy.mock.calls[0][0].symbol).toBe("BTCUSDT");
    });

    it("stays done when the rule is armed, which stores it without changing the signal", () => {
      acceptSignal();
      createSpy.mockReturnValue({ bot: { name: "x", symbol: "BTCUSDT" }, rules: [] });
      const el = render();
      type(input(el, "trade-stop"), "2");
      press(el);
      expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();

      // Arming records the draft under its id and moves the draft on; the
      // signal on screen is the same one a bot was just made from.
      alertPanelState.continueAfterArm();
      flushSync();

      expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();
      expect(el.querySelector('[data-testid="trade-done"]')).not.toBeNull();
    });

    it("leaves an unnamed bot to the service, which names it after the market", () => {
      acceptSignal().name = "   ";
      createSpy.mockReturnValue({ bot: { name: "BTCUSDT", symbol: "BTCUSDT" }, rules: [] });
      const el = render();
      type(input(el, "trade-stop"), "2");

      press(el);

      expect(createSpy.mock.calls[0][0]).not.toHaveProperty("name");
    });

    it("offers the press again once the rule on screen changes", () => {
      acceptSignal();
      createSpy.mockReturnValue({ bot: { name: "x", symbol: "BTCUSDT" }, rules: [] });
      const el = render();
      type(input(el, "trade-stop"), "2");
      press(el);
      expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();

      alertPanelState.draft.name = "another rule";
      flushSync();

      expect(el.querySelector('[data-testid="trade-make"]')).not.toBeNull();
    });
  });

  it("still leads to the Automation desk in every state", () => {
    const el = render();

    byTestId(el, "open-desk").click();

    expect(openDeskSpy).toHaveBeenCalledTimes(1);
  });
});

describe("FEAT-0846: the Trade section edits a stored bot", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  const BOT: RuleDocument = {
    schema_version: 2,
    id: "bot-1",
    name: "breakout",
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: ENTRY,
    action: {
      consequence_level: "simulate",
      order: {
        side: "sell",
        size_basis: "percent_risk",
        size: "0.5",
        stop: { basis: "percent_of_entry", distance: "3" },
      },
    },
    take_profit: { basis: "percent_of_entry", distance: "6" },
    max_positions: 2,
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
  };

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    alertPanelState.reset("BTCUSDT");
    alertPanelState.incompleteConditions = false;
    alertPanelState.incompleteVeto = false;
    // What `loadForEdit` leaves behind for a bot.
    alertPanelState.draft = structuredClone(BOT);
    alertPanelState.isEditing = true;
    alertPanelState.botSnapshot = structuredClone(BOT);
    vi.clearAllMocks();
    vi.restoreAllMocks();
    exposureSpy.mockReturnValue(new Set());
  });

  afterEach(() => {
    if (component) unmount(component);
    component = null;
    target.remove();
    alertPanelState.reset("BTCUSDT");
  });

  function render(): HTMLElement {
    component = mount(TradeSection, { target, props: { onOpenDesk: openDeskSpy } });
    flushSync();
    return target;
  }

  function field(el: HTMLElement, id: string): HTMLInputElement {
    const found = el.querySelector<HTMLInputElement>(`#${id}`);
    if (!found) throw new Error(`no #${id}`);
    return found;
  }

  function type(input: HTMLInputElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }

  /** The draft as the core accepts it. */
  function acceptSignal(overrides: Partial<RuleDocument> = {}): RuleDocument {
    const signal = { ...structuredClone(BOT), ...overrides };
    vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(signal);
    return signal;
  }

  function save(): void {
    alertPanelState.saveBot?.();
    flushSync();
  }

  it("shows the bot's own order and layer, open, with no make press", () => {
    const el = render();

    expect(field(el, "trade-size").value).toBe("0.5");
    expect(field(el, "trade-stop").value).toBe("3");
    expect(field(el, "trade-size-basis").value).toBe("percent_risk");
    expect(field(el, "trade-take-profit").value).toBe("6");
    expect(el.querySelector('[data-testid="trade-make"]')).toBeNull();
    expect(el.querySelector('[data-testid="section-trade"]')?.hasAttribute("open")).toBe(true);
    expect(el.textContent).toContain(trade.botBody);
  });

  it("saves what is on screen and loads what was stored", () => {
    acceptSignal({ symbol: " ethusdt " });
    saveSpy.mockReturnValue({ bot: { ...BOT, id: "bot-1" }, derived: false, rules: [] });
    const load = vi.spyOn(alertPanelState, "loadForEdit").mockReturnValue("loaded");
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();
    type(field(el, "trade-size"), "2");

    save();

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const edit = saveSpy.mock.calls[0][0];
    expect(edit.snapshot).toEqual(BOT);
    expect(edit.edited.symbol).toBe("ETHUSDT");
    expect(edit.order).toEqual({
      side: "sell",
      size_basis: "percent_risk",
      size: "2",
      stop: { basis: "percent_of_entry", distance: "3" },
    });
    expect(edit.layer).toMatchObject({
      take_profit: { basis: "percent_of_entry", distance: "6" },
      max_positions: 2,
    });
    expect(edit.exposed).toBe(false);
    expect(load).toHaveBeenCalledWith("bot-1");
    expect(toast).toHaveBeenCalledWith(trade.botSaved.replace("{name}", "breakout"), "success");
  });

  it("says when a bot that holds something gets a new version, and opens that version", () => {
    exposureSpy.mockReturnValue(new Set(["bot-1"]));
    acceptSignal();
    saveSpy.mockReturnValue({ bot: { ...BOT, id: "bot-2" }, derived: true, rules: [] });
    const load = vi.spyOn(alertPanelState, "loadForEdit").mockReturnValue("loaded");
    const toast = vi.spyOn(uiState, "showToast");
    const el = render();

    expect(el.querySelector('[data-testid="trade-exposed"]')?.textContent?.trim()).toBe(trade.exposedNote);
    save();

    expect(saveSpy.mock.calls[0][0].exposed).toBe(true);
    expect(load).toHaveBeenCalledWith("bot-2");
    expect(toast).toHaveBeenCalledWith(trade.savedAsVersion.replace("{name}", "breakout"), "success");
  });

  it("refuses an unparseable size at the field and saves nothing", () => {
    acceptSignal();
    const el = render();
    type(field(el, "trade-size"), "1,5");

    save();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(field(el, "trade-size").getAttribute("aria-invalid")).toBe("true");
  });

  it("saves nothing while the signal is refused, and points at section ①", () => {
    vi.spyOn(alertPanelState, "validateDraft").mockReturnValue(null);
    const el = render();

    save();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="trade-refusal"]')?.textContent?.trim()).toBe(trade.signalFirst);
  });

  it("says so when the bot changed in another tab", () => {
    acceptSignal();
    saveSpy.mockImplementation(() => {
      throw new RuleConflictError();
    });
    const load = vi.spyOn(alertPanelState, "loadForEdit");
    const el = render();

    save();

    expect(el.querySelector('[data-testid="trade-refusal"]')?.textContent?.trim()).toBe(
      en.settings.automation.botChanged,
    );
    expect(load).not.toHaveBeenCalled();
  });

  it("says the bot is gone when it was deleted, not that it changed", () => {
    acceptSignal();
    saveSpy.mockImplementation(() => {
      throw new BotNotFoundError("bot-1");
    });
    const el = render();

    save();

    expect(el.querySelector('[data-testid="trade-refusal"]')?.textContent?.trim()).toBe(
      en.settings.automation.botGone,
    );
  });

  it("saves a stored bot that carries no stop without inventing one", () => {
    const stopless: RuleDocument = {
      ...structuredClone(BOT),
      action: {
        consequence_level: "simulate",
        order: { side: "sell", size_basis: "percent_of_equity", size: "0.5" },
      },
    };
    alertPanelState.draft = structuredClone(stopless);
    alertPanelState.botSnapshot = structuredClone(stopless);
    acceptSignal({ ...structuredClone(stopless) });
    saveSpy.mockReturnValue({ bot: stopless, derived: false, rules: [] });
    vi.spyOn(alertPanelState, "loadForEdit").mockReturnValue("loaded");
    const el = render();

    expect(field(el, "trade-stop").value).toBe("");
    save();

    expect(saveSpy).toHaveBeenCalledTimes(1);
    // No empty distance: the core would parse it and refuse.
    expect(saveSpy.mock.calls[0][0].order).not.toHaveProperty("stop");
  });

  it("still refuses a cleared stop on a bot that had one", () => {
    acceptSignal();
    const el = render();
    type(field(el, "trade-stop"), "");

    save();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(field(el, "trade-stop").getAttribute("aria-invalid")).toBe("true");
  });

  /**
   * BUG-0832: an exit the row cannot say — a mark-price source, a coarser
   * timeframe — is carried through an unrelated edit byte for byte. Rebuilt
   * from the row model it would silently read the last-traded price on the
   * trigger timeframe, and the bot would leave its position on a condition
   * the trader never authored.
   */
  describe("exits the editor cannot represent survive an edit untouched (BUG-0832)", () => {
    const markExit = {
      when: {
        kind: "compare",
        left: { kind: "price", field: "close", source: "mark" },
        op: "gte",
        right: { kind: "constant", value: "61000" },
        timeframe: "1h",
      },
      close: "all",
    } as NonNullable<RuleDocument["exits"]>[number];
    const coarserExit = {
      when: {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lte",
        right: { kind: "constant", value: "48000" },
        timeframe: "4h",
      },
      close: "all",
    } as NonNullable<RuleDocument["exits"]>[number];

    function withExits(exits: NonNullable<RuleDocument["exits"]>): void {
      const bot = { ...structuredClone(BOT), exits: structuredClone(exits) };
      alertPanelState.draft = structuredClone(bot);
      alertPanelState.botSnapshot = structuredClone(bot);
      acceptSignal({ exits: structuredClone(exits) });
      saveSpy.mockReturnValue({ bot, derived: false, rules: [] });
      vi.spyOn(alertPanelState, "loadForEdit").mockReturnValue("loaded");
    }

    function removers(el: HTMLElement): HTMLButtonElement[] {
      return [...el.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => b.textContent?.trim() === en.settings.automation.editor.exitRemove,
      );
    }

    function savedExits(): unknown {
      expect(saveSpy).toHaveBeenCalledTimes(1);
      return saveSpy.mock.calls[0][0].layer.exits;
    }

    it("keeps a mark-price exit and a coarser-timeframe exit while another row is added", () => {
      withExits([markExit, coarserExit]);
      const el = render();

      [...el.querySelectorAll<HTMLButtonElement>("button")]
        .find((b) => b.textContent?.trim() === en.settings.automation.editor.exitAdd)!
        .click();
      flushSync();
      type(field(el, "trade-exit-2-value"), "70000");
      save();

      const exits = savedExits() as { when: { right: { value: string } } }[];
      expect(exits).toHaveLength(3);
      // Byte-identical: the source and the timeframe are the point.
      expect(exits[0]).toEqual(markExit);
      expect(exits[1]).toEqual(coarserExit);
      expect(exits[2].when.right.value).toBe("70000");
    });

    it("shows such a row read-only, as a sentence, with its remove button", () => {
      withExits([markExit]);
      const el = render();

      expect(el.querySelector("#trade-exit-0-value")).toBeNull();
      expect(el.querySelector("#trade-exit-0-field")).toBeNull();
      const sentences = el.querySelectorAll('[data-testid="exit-row-sentence"]');
      expect(sentences).toHaveLength(1);
      expect(sentences[0].textContent?.trim()).not.toBe("");
      expect(removers(el)).toHaveLength(1);
    });

    it("lets the trader remove such a row, and only that row", () => {
      withExits([markExit, coarserExit]);
      const el = render();

      removers(el)[0].click();
      flushSync();
      save();

      expect(savedExits()).toEqual([coarserExit]);
    });
  });

  it("hands the footer its press only while mounted", () => {
    render();
    expect(alertPanelState.saveBot).not.toBeNull();

    unmount(component!);
    component = null;

    expect(alertPanelState.saveBot).toBeNull();
  });

  it("registers no save press for an alert", () => {
    alertPanelState.reset("BTCUSDT");
    render();

    expect(alertPanelState.saveBot).toBeNull();
  });
});
