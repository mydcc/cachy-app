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
 * FEAT-0749 — the bots tab, moved out of the settings Automation tab.
 *
 * These cases came over with the code: each one pins a refusal or an edit
 * path that a move could plausibly break, which is why they run against the
 * new home rather than being retyped against a copy.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import en from "../../../locales/locales/en.json";
import de from "../../../locales/locales/de.json";
import type { RuleDocument } from "../../../lib/rules/types";

const mocks = vi.hoisted(() => ({
  armRule: vi.fn(),
  promoteAlertToBot: vi.fn(),
  createBotDraft: vi.fn(),
  readRuleStore: vi.fn(),
  validate: vi.fn(),
  validateGrid: vi.fn((doc: unknown) => doc),
  showAlertInDesk: vi.fn(),
  showGridInDesk: vi.fn(),
  // FEAT-0847 — a stand-in for the core's content hash: one per id.
  contentHash: vi.fn((rule: RuleDocument) => `hash-${rule.id}`),
}));

vi.mock("../../../lib/alerts/openAlertPanel", () => ({
  showAlertInDesk: mocks.showAlertInDesk,
  showGridInDesk: mocks.showGridInDesk,
}));

vi.mock("../../../services/alertEngine/armRule", () => ({
  armRule: mocks.armRule,
  readRuleStore: mocks.readRuleStore,
  RuleConflictError: class RuleConflictError extends Error {
    readonly translationKey = "settings.automation.botChanged";
  },
}));

vi.mock("../../../services/alertEngine/promoteAlert", () => ({
  promoteAlertToBot: mocks.promoteAlertToBot,
  // FEAT-0811 — the create path goes through the same module (the
  // mass-neutral home for the creation service); the editor imports it,
  // so every case in this file needs it servable even when untouched.
  createBotDraft: mocks.createBotDraft,
}));

vi.mock("../../../services/alertEngine/botStore", () => ({
  deleteBot: vi.fn(),
  isBot: (rule: RuleDocument) => rule.action?.consequence_level === "simulate",
  setBotEnabled: vi.fn(),
  // The real stopAllBots iterates the store; this harness already owns what
  // the store would read (storedRules), so the mock serves the same rows —
  // a `vi.fn` so one case can also answer the way an unreadable store does.
  readBots: vi.fn(() => storedRules.filter((rule) => rule.action?.consequence_level === "simulate")),
}));

vi.mock("../../../lib/rules/ruleSchema", () => ({
  isRuleRefusedError: (error: unknown) => error instanceof Error && error.name === "RuleRefusedError",
  RuleCoreUnavailableError: class RuleCoreUnavailableError extends Error {},
  ruleSchema: {
    validate: mocks.validate,
    validateGrid: mocks.validateGrid,
    contentHash: mocks.contentHash,
    // FEAT-0848: the store now loads with this file (BotsTab imports it), and
    // `blankDraft` asks the core for its schema version on construction.
    isReady: () => false,
    schemaVersion: () => 2,
  },
}));

vi.mock("../../../services/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));

vi.mock("../../../locales/i18n", async () => {
  const { readable } = await import("svelte/store");
  const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
    let value: unknown = en;
    for (const part of key.split(".")) {
      value = (value as Record<string, unknown>)?.[part];
    }
    if (typeof value !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
      (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
      value,
    );
  };
  return { _: readable(translate), locale: readable("en") };
});

import BotsTabTestHost, { botsTabHost } from "./BotsTabTestHost.svelte";
import { deleteBot, readBots, setBotEnabled } from "../../../services/alertEngine/botStore";
import { recordBotGuard } from "../../../services/alertEngine/botGuardStore";
import { alertState } from "../../../stores/alerts.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { settingsState } from "../../../stores/settings.svelte";
import { paperState } from "../../../stores/paperTrading.svelte";
import { readGrids, saveGrid, writeGridState } from "../../../services/alertEngine/gridStore";
import type { GridDocument } from "../../../lib/rules/types";

const alert: RuleDocument = {
  schema_version: 2,
  id: "alert-1",
  name: "Breakout alert",
  symbol: "BTCUSDT",
  trigger_timeframe: "1h",
  conditions: {
    kind: "compare",
    left: { kind: "price", field: "close" },
    op: "gte",
    right: { kind: "constant", value: "50000" },
    timeframe: "1h",
  },
  action: { consequence_level: "notify" },
  enabled: true,
  provenance: { source: "human", created_at_ms: 0 },
};

function bot(stop?: { basis: "percent_of_entry"; distance: string }): RuleDocument {
  return {
    ...alert,
    id: "bot-1",
    name: "Breakout bot",
    action: {
      consequence_level: "simulate",
      order: {
        side: "buy",
        size_basis: "percent_of_equity",
        size: "1",
        ...(stop ? { stop } : {}),
      },
    },
    enabled: false,
    provenance: { source: "human", created_at_ms: 1, derived_from_hash: "a".repeat(64) },
  };
}

function grid(id: string, overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id,
    name: `Grid ${id}`,
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
    ...overrides,
  };
}

function translation(bundle: Record<string, unknown>, key: string): string {
  return key
    .split(".")
    .reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], bundle) as string;
}

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
let storedRules: RuleDocument[] = [];
let previousManualAdds = false;

function render(
  onactive?: (counts: { active: number; available: boolean; signals: number; grids: number }) => void,
) {
  component = mount(BotsTabTestHost, { target: host, props: { onactive } });
  flushSync();
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
  if (!match) throw new Error(`button not found: ${label}`);
  return match as HTMLButtonElement;
}

function rowButton(testId: string, label: string): HTMLButtonElement {
  const row = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  expect(row, `${testId} is missing`).not.toBeNull();
  const match = [...row!.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!match) throw new Error(`button not found in ${testId}: ${label}`);
  return match as HTMLButtonElement;
}

/** Answers the question a bot or grid delete asks, with the delete button. */
function confirmDelete(kind: "bot" | "grid", id: string): void {
  const confirm = host.querySelector<HTMLElement>(`[data-testid="${kind}-delete-confirm-${id}"]`);
  expect(confirm, `${kind} ${id} deleted without asking`).not.toBeNull();
  const execute = [...confirm!.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === translation(en, "common.delete"),
  );
  expect(execute, "the confirmation has no delete button").toBeDefined();
  execute!.click();
  flushSync();
}

function visible(element: HTMLElement | null, message: string): HTMLElement {
  expect(element, message).not.toBeNull();
  expect(element!.closest('[hidden], [aria-hidden="true"]'), message).toBeNull();
  const style = getComputedStyle(element!);
  expect(style.display, message).not.toBe("none");
  expect(style.visibility, message).not.toBe("hidden");
  return element!;
}

/** The keyboard path: focus the marker and read what it reveals. */
function revealedHelp(testId: string): string {
  const line = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  expect(line, testId).not.toBeNull();
  expect(line!.querySelector('[role="tooltip"]'), `${testId} starts with an open tooltip`).toBeNull();
  const trigger = line!.querySelector<HTMLElement>(".tooltip-container");
  expect(trigger, `${testId} has no focusable help trigger`).not.toBeNull();
  expect(trigger!.tabIndex, `${testId} marker is not in the tab order`).toBe(0);
  trigger!.focus();
  flushSync();
  expect(document.activeElement, `${testId} marker did not receive focus`).toBe(trigger);
  const tooltip = visible(
    line!.querySelector<HTMLElement>('[role="tooltip"]'),
    `${testId} revealed nothing on focus`,
  );
  expect(tooltip.id, `${testId} tooltip has no id`).not.toBe("");
  expect(trigger!.getAttribute("aria-describedby"), `${testId} marker is not linked to its tooltip`).toBe(
    tooltip.id,
  );
  return (tooltip.textContent ?? "").trim();
}

/** The desk's filter, switched on the mounted instance (FEAT-0847). */
function showBotView(view: "signals" | "grids" | "all"): void {
  botsTabHost.view = view;
  flushSync();
}

function popoverIsOpen(popover: HTMLElement): boolean {
  try {
    return popover.matches(":popover-open");
  } catch {
    return popover.hasAttribute("open");
  }
}

function openPopover(testId: string): HTMLElement {
  const popover = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  expect(popover, `${testId} is missing`).not.toBeNull();
  const invoker = host.querySelector<HTMLButtonElement>(`[popovertarget="${popover!.id}"]`);
  invoker?.click();
  flushSync();
  if (!popoverIsOpen(popover!) && typeof popover!.showPopover === "function") {
    popover!.showPopover();
  } else if (!popoverIsOpen(popover!)) {
    popover!.setAttribute("open", "");
  }
  const opened = new Event("toggle");
  Object.defineProperty(opened, "newState", { value: "open" });
  popover!.dispatchEvent(opened);
  flushSync();
  return popover!;
}

beforeEach(() => {
  vi.clearAllMocks();
  botsTabHost.view = "signals";
  previousManualAdds = paperState.config.allowManualAddsToGridPositions;
  storedRules = [alert];
  mocks.readRuleStore.mockImplementation(() => storedRules);
  mocks.validate.mockImplementation((document: RuleDocument) => document);
  mocks.promoteAlertToBot.mockReturnValue({ bot: { ...bot(), name: "Breakout bot" }, rules: [] });
  mocks.armRule.mockImplementation((document: RuleDocument) => {
    storedRules = storedRules.map((rule) => (rule.id === document.id ? document : rule));
    return storedRules;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  // FEAT-0825 / ADR-0028 — the desk lists bots only while their account
  // (paper) executes; every case here is about a listed bot unless it says
  // otherwise.
  paperState.setEnabled(true);
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  host.remove();
  paperState.setConfig("allowManualAddsToGridPositions", previousManualAdds);
  paperState.setEnabled(false);
});

describe("FEAT-0825 — the desk shows only the executing account's bots", () => {
  it("hides paper bots while a live account is active and says how many", () => {
    storedRules = [alert, bot({ basis: "percent_of_entry", distance: "2" })];
    paperState.setEnabled(false);
    render();

    expect(host.textContent).not.toContain("Breakout bot");
    const notice = host.querySelector<HTMLElement>('[data-testid="bots-account-inactive"]');
    expect(notice, "the hidden bots were not announced").not.toBeNull();
    expect(notice!.textContent).toContain("1");
    // Not the empty-state line: the bots exist, they are elsewhere.
    expect(host.textContent).not.toContain(translation(en, "settings.automation.noBots"));
  });

  it("lists the same bot while the paper account executes", () => {
    storedRules = [alert, bot({ basis: "percent_of_entry", distance: "2" })];
    render();

    expect(host.textContent).toContain("Breakout bot");
    expect(host.querySelector('[data-testid="bots-account-inactive"]')).toBeNull();
  });
});

describe("BotsTab order intent", () => {
  it("refuses promotion without a stop before writing a bot", () => {
    render();
    openPopover("promote-popover");
    const stop = host.querySelector("#promote-stop-distance") as HTMLInputElement;
    setInput(stop, "");
    button(translation(en as Record<string, unknown>, "settings.automation.promote")).click();
    flushSync();

    expect(mocks.promoteAlertToBot).not.toHaveBeenCalled();
    expect(stop.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain(
      translation(en as Record<string, unknown>, "settings.automation.stopRequired"),
    );
  });

  it("passes a stop distance with the promoted order", () => {
    render();
    openPopover("promote-popover");
    setInput(host.querySelector("#promote-stop-distance") as HTMLInputElement, "2");
    button(translation(en as Record<string, unknown>, "settings.automation.promote")).click();

    expect(mocks.promoteAlertToBot).toHaveBeenCalledWith("alert-1", {
      side: "buy",
      size_basis: "percent_of_equity",
      size: "1",
      stop: { basis: "percent_of_entry", distance: "2" },
    });
  });

  it("closes the form and says the bot is paused once it is promoted", () => {
    mocks.promoteAlertToBot.mockReturnValue({ bot: { ...bot(), name: "Breakout bot" }, rules: [] });
    const toast = vi.spyOn(uiState, "showToast");
    render();
    const popover = openPopover("promote-popover");
    setInput(host.querySelector("#promote-stop-distance") as HTMLInputElement, "2");
    button(translation(en as Record<string, unknown>, "settings.automation.promote")).click();
    flushSync();

    expect(toast).toHaveBeenCalledWith(
      translation(en, "settings.automation.promoted").replace("{name}", "Breakout bot"),
      "success",
    );
    // Open and silent, the form invites a second press and a second bot.
    expect(popoverIsOpen(popover)).toBe(false);
    toast.mockRestore();
  });

  it("keeps a successful promotion successful when closing the popover fails", () => {
    mocks.promoteAlertToBot.mockReturnValue({ bot: { ...bot(), name: "Breakout bot" }, rules: [] });
    const toast = vi.spyOn(uiState, "showToast");
    render();
    const popover = openPopover("promote-popover");
    Object.defineProperty(popover, "hidePopover", {
      configurable: true,
      value: () => {
        throw new Error("popover close failed");
      },
    });
    setInput(host.querySelector("#promote-stop-distance") as HTMLInputElement, "2");
    const promoteButton = button(translation(en as Record<string, unknown>, "settings.automation.promote"));
    promoteButton.click();
    flushSync();

    expect(mocks.promoteAlertToBot).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(
      translation(en, "settings.automation.promoted").replace("{name}", "Breakout bot"),
      "success",
    );
    expect(toast).not.toHaveBeenCalledWith(translation(en, "settings.automation.promoteFailed"), "error");
    // The form may still be visible after a DOM failure; another press must
    // not write a second bot.
    expect(promoteButton.disabled).toBe(true);
    promoteButton.click();
    expect(mocks.promoteAlertToBot).toHaveBeenCalledTimes(1);
    toast.mockRestore();
  });

  it("shows the source alert condition in the promote dropdown", () => {
    render();
    openPopover("promote-popover");
    const option = host.querySelector('option[value="alert-1"]') as HTMLOptionElement;
    expect(option.textContent).toContain("50000");
  });

  it("marks a stored bot without a stop as non-submittable", () => {
    storedRules = [bot()];
    render();
    expect(host.textContent).toContain(
      translation(en as Record<string, unknown>, "settings.automation.noStop"),
    );
  });

  it("does not open an editor for a reduce-only bot", () => {
    const base = bot({ basis: "percent_of_entry", distance: "2" });
    storedRules = [{
      ...base,
      action: {
        ...base.action,
        order: { ...base.action.order!, reduce_only: true },
      },
    }];
    render();

    expect(
      [...host.querySelectorAll("button")].some(
        (element) => element.textContent?.trim() === translation(en as Record<string, unknown>, "settings.automation.edit"),
      ),
    ).toBe(false);
  });

  it("opens the bot's signal in the inspector — FEAT-0846", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.showAlertInDesk.mockReturnValue("loaded");
    render();

    host.querySelector<HTMLButtonElement>("#bot-edit-signal-bot-1")!.click();
    flushSync();

    expect(mocks.showAlertInDesk).toHaveBeenCalledWith("bot-1");
  });

  it("says why the inspector did not open — FEAT-0846", async () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.showAlertInDesk.mockReturnValue("missing");
    const toast = vi.spyOn(uiState, "showToast");
    render();

    host.querySelector<HTMLButtonElement>("#bot-edit-signal-bot-1")!.click();
    flushSync();

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        translation(en as Record<string, unknown>, "dashboard.alerts.editMissing"),
        "error",
      ),
    );
  });

  it("selects a bot by its name and opens it in the inspector — FEAT-0848", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.showAlertInDesk.mockReturnValue("loaded");
    render();

    host.querySelector<HTMLButtonElement>('[data-testid="bot-select-bot-1"]')!.click();
    flushSync();

    expect(mocks.showAlertInDesk).toHaveBeenCalledWith("bot-1");
  });

  it("keeps a row action's own press instead of selecting the row — FEAT-0848", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    render();

    const inlineEdit = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="bot-row-bot-1"] button')].find(
      (element) => element.textContent?.trim() === translation(en as Record<string, unknown>, "settings.automation.edit"),
    );
    expect(inlineEdit, "the inline edit button is missing").toBeDefined();
    inlineEdit!.click();
    flushSync();

    // The row's handler bowed out: no inspector, the inline editor opened.
    expect(mocks.showAlertInDesk).not.toHaveBeenCalled();
  });

  it("opens a grid in the inspector — FEAT-0850", () => {
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    mocks.showGridInDesk.mockReturnValue("loaded");
    const toast = vi.spyOn(uiState, "showToast");
    render();
    showBotView("grids");

    rowButton(
      "control-grid-row-grid-a",
      translation(en as Record<string, unknown>, "settings.automation.grid.editInInspector"),
    ).click();
    flushSync();

    expect(mocks.showGridInDesk).toHaveBeenCalledWith("grid-a");
    expect(toast).not.toHaveBeenCalled();
  });

  it("selects a grid by its name — FEAT-0848", () => {
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    mocks.showGridInDesk.mockReturnValue("loaded");
    render();
    showBotView("grids");

    host.querySelector<HTMLButtonElement>('[data-testid="grid-select-grid-a"]')!.click();
    flushSync();

    expect(mocks.showGridInDesk).toHaveBeenCalledWith("grid-a");
  });

  it("offers no edit on a closed grid that still holds a position — FEAT-0850", () => {
    saveGrid(grid("grid-a"));
    writeGridState("grid-a", { status: "closed" });
    alertState.gridsVersion += 1;
    const previousPositions = paperState.positions.map((position) => ({ ...position }));
    paperState.setPositions([
      {
        positionId: "paper-pos-grid-a",
        symbol: "BTCUSDT",
        side: "long",
        amount: "1",
        entryPrice: "50000",
        leverage: "10",
        marginMode: "cross",
        realizedPnl: "0",
        openedAt: Date.now(),
        origin: "bot",
        botId: "grid-a",
        ruleId: "grid-a",
        strategyHash: "hash-1",
        gridOwnedAmount: "1",
        gridEntryPrice: "50000",
      },
    ]);
    try {
      render();
      showBotView("grids");

      const row = host.querySelector<HTMLElement>('[data-testid="control-grid-row-grid-a"]');
      expect(row, "the grid row is missing").not.toBeNull();
      const labels = [...row!.querySelectorAll("button")].map((element) => element.textContent?.trim());
      const text = (key: string) => translation(en as Record<string, unknown>, key);
      // The way out is offered; the ways the save would refuse are not.
      expect(labels).toContain(text("botsList.stop"));
      expect(labels).not.toContain(text("settings.automation.edit"));
      expect(labels).not.toContain(text("settings.automation.grid.editInInspector"));
    } finally {
      paperState.setPositions(previousPositions);
    }
  });

  it("offers disarm, not start or edit, on a grid waiting for its trigger — FEAT-0851", () => {
    saveGrid(grid("grid-a"));
    writeGridState("grid-a", { status: "waiting", armedAt: 1 });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const row = host.querySelector<HTMLElement>('[data-testid="control-grid-row-grid-a"]');
    expect(row, "the grid row is missing").not.toBeNull();
    const text = (key: string) => translation(en as Record<string, unknown>, key);
    expect(row!.querySelector('[data-testid="control-grid-state-grid-a"]')?.textContent?.trim()).toBe(
      text("botsList.state.waiting"),
    );
    const labels = [...row!.querySelectorAll("button")].map((element) => element.textContent?.trim());
    expect(labels).toContain(text("botsList.grid.disarm"));
    expect(labels).not.toContain(text("botsList.grid.start"));
    expect(labels).not.toContain(text("settings.automation.edit"));
  });

  it("says why a triggered start was refused — FEAT-0851", () => {
    saveGrid(grid("grid-a"));
    writeGridState("grid-a", {
      status: "closed",
      stopReason: "start_refused",
      startRefusedReason: "insufficient-balance",
    });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const note = host.querySelector('[data-testid="control-grid-start-refused-grid-a"]');
    expect(note, "the refused start is not shown").not.toBeNull();
    expect(note!.textContent).toContain(
      translation(en as Record<string, unknown>, "botsList.grid.refusal.balance"),
    );
  });

  it("says why a grid did not open in the inspector — FEAT-0850", async () => {
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    mocks.showGridInDesk.mockReturnValue("missing");
    const toast = vi.spyOn(uiState, "showToast");
    render();
    showBotView("grids");

    rowButton(
      "control-grid-row-grid-a",
      translation(en as Record<string, unknown>, "settings.automation.grid.editInInspector"),
    ).click();
    flushSync();

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        translation(en as Record<string, unknown>, "settings.automation.grid.changedElsewhere"),
        "error",
      ),
    );
  });

  it("does not recreate a bot deleted in another tab", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    render();
    button(translation(en as Record<string, unknown>, "settings.automation.edit")).click();
    flushSync();
    expect(host.querySelector("#bot-edit-size-bot-1")).not.toBeNull();
    storedRules = [];
    button(translation(en as Record<string, unknown>, "settings.automation.save")).click();
    flushSync();

    expect(mocks.armRule).not.toHaveBeenCalled();
  });

  it("anchors a size refusal to the size field", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.validate.mockImplementationOnce(() => {
      const error = Object.assign(new Error("refused"), {
        name: "RuleRefusedError",
        refusals: [{ field: "action.order.size", i18n_key: "rules.refusal.sizeMustBePositive" }],
        translationKey: "rules.refusal.sizeMustBePositive",
      });
      throw error;
    });
    render();
    button(translation(en as Record<string, unknown>, "settings.automation.edit")).click();
    flushSync();
    button(translation(en as Record<string, unknown>, "settings.automation.save")).click();
    flushSync();

    const size = host.querySelector("#bot-edit-size-bot-1") as HTMLInputElement;
    const stop = host.querySelector("#bot-edit-stop-distance-bot-1") as HTMLInputElement;
    expect(size.getAttribute("aria-invalid")).toBe("true");
    expect(size.getAttribute("aria-describedby")).toBe("bot-edit-refusal-size");
    expect(stop.getAttribute("aria-invalid")).toBe("false");
    expect(host.querySelector("#bot-edit-refusal-size")).not.toBeNull();
  });

  it("edits and revalidates a bot under the same id", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    render();
    button(translation(en as Record<string, unknown>, "settings.automation.edit")).click();
    flushSync();

    setInput(host.querySelector("#bot-edit-size-bot-1") as HTMLInputElement, "2");
    setInput(host.querySelector("#bot-edit-stop-distance-bot-1") as HTMLInputElement, "3");
    button(translation(en as Record<string, unknown>, "settings.automation.save")).click();
    flushSync();

    expect(mocks.validate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "bot-1",
        action: expect.objectContaining({
          order: expect.objectContaining({ size: "2", stop: { basis: "percent_of_entry", distance: "3" } }),
        }),
      }),
    );
    expect(mocks.armRule).toHaveBeenCalledWith(
      expect.objectContaining({ id: "bot-1", action: expect.objectContaining({ order: expect.objectContaining({ size: "2" }) }) }),
      expect.objectContaining({ id: "bot-1", action: expect.objectContaining({ order: expect.objectContaining({ size: "1" }) }) }),
    );
    expect(host.textContent).toContain("with a stop 3% from the entry");
  });

  it("picks up a bot promoted while the tab is open", () => {
    render();
    expect(host.textContent).toContain(
      translation(en as Record<string, unknown>, "settings.automation.noBots"),
    );

    // The desk stays open while the Super-Alert panel promotes an alert; the
    // bump is what the writer does, and this is the read that has to follow.
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    alertState.rulesVersion += 1;
    flushSync();

    expect(host.textContent).toContain("Breakout bot");
  });

  it("keeps the new automation strings available in German", () => {
    for (const key of [
      "settings.automation.stopRequired",
      "settings.automation.noStop",
      "settings.automation.noAlerts",
    ]) {
      const value = translation(de as Record<string, unknown>, key);
      expect(typeof value, `${key} is missing`).toBe("string");
      expect(value.trim(), `${key} is empty`).not.toBe("");
    }
  });
});

describe("FEAT-0841 — compact automation desk", () => {
  const text = (key: string) => translation(en as Record<string, unknown>, key);

  it("does not spend the first screen on introductory paragraphs", () => {
    render();

    expect(host.querySelector('[data-testid="bots-intro"]')).toBeNull();
    expect(host.querySelector('[data-testid="bots-simulate-only"]')).toBeNull();
  });

  it("keeps editor drafts when switching between signal and grid bots", () => {
    render();
    button(text("settings.automation.editor.createButton")).click();
    flushSync();
    const name = host.querySelector<HTMLInputElement>("#bot-create-name");
    expect(name).not.toBeNull();
    setInput(name!, "Draft bot");
    setInput(host.querySelector<HTMLInputElement>("#bot-create-size")!, "2");
    setInput(host.querySelector<HTMLInputElement>("#bot-create-stop-distance")!, "3");

    showBotView("grids");
    showBotView("signals");

    expect(host.querySelector<HTMLInputElement>("#bot-create-name")?.value).toBe("Draft bot");
    expect(host.querySelector<HTMLInputElement>("#bot-create-size")?.value).toBe("2");
    expect(host.querySelector<HTMLInputElement>("#bot-create-stop-distance")?.value).toBe("3");
  });

  it("keeps promotion semantics in the popover help", () => {
    render();
    openPopover("promote-popover");

    expect(revealedHelp("promote-popover")).toContain(text("settings.automation.promoteHint"));
  });

  it("resets the signal editor when switching directly between two bots", () => {
    const first = { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", name: "Bot A" };
    const second = {
      ...bot({ basis: "percent_of_entry", distance: "4" }),
      id: "bot-b",
      name: "Bot B",
      action: {
        ...bot().action,
        order: { side: "buy" as const, size_basis: "percent_of_equity" as const, size: "2", stop: { basis: "percent_of_entry" as const, distance: "4" } },
      },
    };
    storedRules = [first, second];
    render();

    rowButton("bot-row-bot-a", text("settings.automation.edit")).click();
    flushSync();
    setInput(host.querySelector<HTMLInputElement>("#bot-edit-size-bot-a")!, "9");
    rowButton("bot-row-bot-b", text("settings.automation.edit")).click();
    flushSync();

    expect(host.querySelector<HTMLInputElement>("#bot-edit-size-bot-b")?.value).toBe("2");
    setInput(host.querySelector<HTMLInputElement>("#bot-edit-size-bot-b")!, "3");
    button(text("settings.automation.save")).click();
    flushSync();

    expect(mocks.armRule).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "bot-b",
        action: expect.objectContaining({ order: expect.objectContaining({ size: "3" }) }),
      }),
      expect.objectContaining({
        id: "bot-b",
        action: expect.objectContaining({ order: expect.objectContaining({ size: "2" }) }),
      }),
    );
  });

  it("never keeps signal create and edit editors open together", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    render();

    button(text("settings.automation.editor.createButton")).click();
    flushSync();
    expect(host.querySelector("#bot-create-name")).not.toBeNull();
    rowButton("bot-row-bot-1", text("settings.automation.edit")).click();
    flushSync();
    expect(host.querySelector("#bot-create-name")).toBeNull();
    expect(host.querySelector("#bot-edit-side-bot-1")).not.toBeNull();

    button(text("settings.automation.editor.createButton")).click();
    flushSync();
    expect(host.querySelector("#bot-edit-side-bot-1")).toBeNull();
    expect(host.querySelector("#bot-create-name")).not.toBeNull();
  });

  it("resets the grid editor when switching directly between two grids", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    saveGrid(grid("grid-b", { lower_price: "50000", upper_price: "54000" }));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    expect(host.querySelector('[data-testid="control-grid-row-grid-a"]')?.textContent).toContain(
      text("botsList.grid.spacingArithmetic"),
    );
    rowButton("control-grid-row-grid-a", text("settings.automation.edit")).click();
    flushSync();
    setInput(host.querySelector<HTMLInputElement>("#grid-edit-grid-a-lower")!, "41000");
    rowButton("control-grid-row-grid-b", text("settings.automation.edit")).click();
    flushSync();

    expect(host.querySelector<HTMLInputElement>("#grid-edit-grid-b-lower")?.value).toBe("50000");
    setInput(host.querySelector<HTMLInputElement>("#grid-edit-grid-b-lower")!, "51000");
    host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
    flushSync();

    expect(readGrids().find((entry) => entry.id === "grid-a")?.lower_price).toBe("40000");
    expect(readGrids().find((entry) => entry.id === "grid-b")?.lower_price).toBe("51000");
  });

  it("closes the grid editor when its grid is deleted", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    rowButton("control-grid-row-grid-a", text("settings.automation.edit")).click();
    flushSync();
    expect(host.querySelector('[data-testid="grid-bot-editor"]')).not.toBeNull();
    rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
    flushSync();
    expect(readGrids().some((entry) => entry.id === "grid-a"), "deleted before the answer").toBe(true);
    confirmDelete("grid", "grid-a");

    expect(host.querySelector('[data-testid="grid-bot-editor"]')).toBeNull();
    expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(false);
  });

  it("refuses a grid delete when exposure appears while the question is open", () => {
    localStorage.clear();
    const targetGrid = grid("grid-a");
    saveGrid(targetGrid);
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    const previousPositions = paperState.positions.map((position) => ({ ...position }));
    const toast = vi.spyOn(uiState, "showToast");

    try {
      rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
      flushSync();
      const confirm = host.querySelector<HTMLElement>(
        '[data-testid="grid-delete-confirm-grid-a"]',
      );
      expect(confirm).not.toBeNull();

      // The grid was safe when the question opened. Now it owns exposure.
      paperState.setPositions([
        {
          positionId: "paper-pos-grid-a",
          symbol: "BTCUSDT",
          side: "long",
          amount: "2",
          entryPrice: "55000",
          leverage: "10",
          marginMode: "cross",
          realizedPnl: "0",
          openedAt: Date.now(),
          origin: "bot",
          botId: targetGrid.id,
          ruleId: targetGrid.id,
          strategyHash: "hash-1",
          gridOwnedAmount: "1",
          gridEntryPrice: "50000",
        },
      ]);
      flushSync();
      confirmDelete("grid", "grid-a");

      expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(true);
      expect(
        host.querySelector('[data-testid="grid-delete-confirm-grid-a"]'),
        "the refused question disappeared",
      ).not.toBeNull();
      expect(toast).toHaveBeenCalledWith(expect.stringContaining("cannot be deleted now"), "error");
    } finally {
      paperState.setPositions(previousPositions);
      toast.mockRestore();
    }
  });

  it("returns focus to the grid delete button when its question is cancelled", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    const trigger = rowButton("control-grid-row-grid-a", text("settings.automation.delete"));
    trigger.click();
    flushSync();
    const confirm = host.querySelector<HTMLElement>('[data-testid="grid-delete-confirm-grid-a"]');
    expect(confirm).not.toBeNull();

    confirm!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flushSync();

    expect(host.querySelector('[data-testid="grid-delete-confirm-grid-a"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("explains why promotion is disabled when no alerts exist", () => {
    storedRules = [];
    render();

    const promote = [...host.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === text("settings.automation.promoteTitle"),
    );
    expect(promote?.disabled).toBe(true);
    expect(promote?.getAttribute("aria-describedby")).toBeTruthy();
    expect(host.textContent).toContain(text("settings.automation.noAlerts"));
  });

  it("exposes popover state and an accessible name", () => {
    render();
    const popover = openPopover("promote-popover");
    const invoker = host.querySelector<HTMLButtonElement>(`[popovertarget="${popover.id}"]`);

    expect(invoker?.getAttribute("aria-expanded")).toBe("true");
    expect(invoker?.getAttribute("aria-controls")).toBe(popover.id);
    const labelId = popover.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toBe(text("settings.automation.promoteTitle"));
  });

  it("keeps row actions scoped to the bot whose button was pressed", () => {
    const first = { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true };
    const second = { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-b", enabled: true };
    storedRules = [first, second];
    render();

    rowButton("bot-row-bot-a", text("botsList.pause")).click();
    expect(setBotEnabled).toHaveBeenCalledWith("bot-a", false);
    expect(setBotEnabled).not.toHaveBeenCalledWith("bot-b", false);

    rowButton("bot-row-bot-a", text("settings.automation.delete")).click();
    flushSync();
    expect(deleteBot).not.toHaveBeenCalled();
    confirmDelete("bot", "bot-a");
    expect(deleteBot).toHaveBeenCalledWith("bot-a");
    expect(deleteBot).not.toHaveBeenCalledWith("bot-b");
  });

  it("asks before deleting a bot, focuses the question and cancels on Escape", () => {
    storedRules = [{ ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true }];
    render();

    const trigger = rowButton("bot-row-bot-a", text("settings.automation.delete"));
    const propagated = vi.fn();
    window.addEventListener("keydown", propagated);
    trigger.click();
    flushSync();

    const confirm = host.querySelector<HTMLElement>('[data-testid="bot-delete-confirm-bot-a"]');
    expect(confirm).not.toBeNull();
    expect(confirm!.textContent).toContain("Breakout bot");
    expect(document.activeElement).toBe(confirm);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    confirm!.dispatchEvent(escape);
    flushSync();

    expect(escape.defaultPrevented).toBe(true);
    expect(propagated, "Escape also reached the window host").not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="bot-delete-confirm-bot-a"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(deleteBot).not.toHaveBeenCalled();
    window.removeEventListener("keydown", propagated);
  });

  it("blocks deleting a bot while it still owns a position", () => {
    const target = { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true };
    storedRules = [target];
    const previousPositions = paperState.positions.map((position) => ({ ...position }));
    try {
      paperState.setPositions([
        {
          positionId: "paper-pos-bot-a",
          symbol: "BTCUSDT",
          side: "long",
          amount: "2",
          entryPrice: "55000",
          leverage: "10",
          marginMode: "cross",
          realizedPnl: "0",
          openedAt: Date.now(),
          origin: "bot",
          botId: target.id,
          ruleId: target.id,
          strategyHash: "hash-1",
        },
      ]);
      render();
      rowButton("bot-row-bot-a", text("settings.automation.delete")).click();
      flushSync();

      const confirm = host.querySelector<HTMLElement>('[data-testid="bot-delete-confirm-bot-a"]');
      expect(confirm).not.toBeNull();
      expect(confirm!.querySelector('[data-testid="bot-delete-blocked"]')?.textContent).toContain(
        "cannot be deleted now",
      );
      const execute = [...confirm!.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === translation(en, "common.delete"),
      );
      expect(execute?.disabled).toBe(true);
      expect(deleteBot).not.toHaveBeenCalled();
    } finally {
      paperState.setPositions(previousPositions);
    }
  });

  it("still deletes the named bot when the executing account changes mid-question", () => {
    storedRules = [{ ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true }];
    render();
    rowButton("bot-row-bot-a", text("settings.automation.delete")).click();
    flushSync();

    // The row disappears from the executing-account view, but the bot still
    // exists and the question still names it.
    paperState.setEnabled(false);
    flushSync();
    confirmDelete("bot", "bot-a");

    expect(deleteBot).toHaveBeenCalledWith("bot-a");
  });

  it("keeps the question open and reports a failed bot delete", () => {
    storedRules = [{ ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true }];
    vi.mocked(deleteBot).mockReturnValueOnce(false);
    const toast = vi.spyOn(uiState, "showToast");
    render();
    rowButton("bot-row-bot-a", text("settings.automation.delete")).click();
    flushSync();
    confirmDelete("bot", "bot-a");

    expect(toast).toHaveBeenCalledWith(translation(en, "settings.automation.botChanged"), "error");
    expect(host.querySelector('[data-testid="bot-delete-confirm-bot-a"]')).not.toBeNull();
    toast.mockRestore();
  });

  it("keeps grid draft fields while switching bot panels", () => {
    localStorage.clear();
    render();
    showBotView("grids");
    button(text("settings.automation.grid.createButton")).click();
    flushSync();
    setInput(host.querySelector<HTMLInputElement>("#grid-create-name")!, "Draft grid");
    setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "41000");

    showBotView("signals");
    showBotView("grids");

    expect(host.querySelector<HTMLInputElement>("#grid-create-name")?.value).toBe("Draft grid");
    expect(host.querySelector<HTMLInputElement>("#grid-create-lower")?.value).toBe("41000");
  });

  it("calls a paused bot paused, the word its own button used", () => {
    storedRules = [{ ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: false }];
    alertState.rulesVersion += 1;
    render();

    const row = host.querySelector('[data-testid="bot-row-bot-a"]');
    expect(row?.querySelector(".status-badge")?.textContent?.trim()).toBe(
      translation(en, "botsList.state.paused"),
    );
  });

  it("shows an expired bot as expired instead of active", () => {
    storedRules = [
      { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-a", enabled: true, valid_until_ms: 1 },
    ];
    alertState.rulesVersion += 1;
    render();

    const row = host.querySelector('[data-testid="bot-row-bot-a"]');
    expect(row?.querySelector(".status-badge")?.textContent?.trim()).toBe(
      translation(en, "botsList.state.expired"),
    );
  });

  it("turns a bot expired when its deadline passes with nothing else changing", async () => {
    vi.useFakeTimers();
    try {
      storedRules = [
        {
          ...bot({ basis: "percent_of_entry", distance: "2" }),
          id: "bot-a",
          enabled: true,
          valid_until_ms: Date.now() + 10_000,
        },
      ];
      alertState.rulesVersion += 1;
      render();
      const badge = () =>
        host.querySelector('[data-testid="bot-row-bot-a"] .status-badge')?.textContent?.trim();
      expect(badge()).not.toBe(translation(en, "botsList.state.expired"));

      await vi.advanceTimersByTimeAsync(31_000);
      flushSync();

      expect(badge()).toBe(translation(en, "botsList.state.expired"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts only bots whose lifecycle can still act", () => {
    storedRules = [
      { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-active", enabled: true },
      { ...bot({ basis: "percent_of_entry", distance: "2" }), id: "bot-expired", enabled: true, valid_until_ms: 1 },
    ];
    alertState.rulesVersion += 1;
    const onactive = vi.fn();
    render(onactive);

    expect(onactive).toHaveBeenLastCalledWith(expect.objectContaining({ active: 1, available: true }));
  });

  it("reports bot counts unavailable when the rule store cannot be read", () => {
    mocks.readRuleStore.mockImplementation(() => {
      throw new Error("unreadable rule store");
    });
    const onactive = vi.fn();
    render(onactive);

    expect(onactive).toHaveBeenLastCalledWith(expect.objectContaining({ active: 0, available: false }));
  });

  it("keeps start guidance visible when tooltips are disabled", () => {
    const previousTooltips = settingsState.showTooltips;
    settingsState.showTooltips = false;
    paperState.setEnabled(true);
    localStorage.clear();
    try {
      render();
      showBotView("grids");
      button(text("settings.automation.grid.createButton")).click();
      flushSync();
      setInput(host.querySelector<HTMLInputElement>("#grid-create-lower")!, "40000");
      setInput(host.querySelector<HTMLInputElement>("#grid-create-upper")!, "44000");
      setInput(host.querySelector<HTMLInputElement>("#grid-create-levels")!, "4");
      setInput(host.querySelector<HTMLInputElement>("#grid-create-budget")!, "4000");
      setInput(host.querySelector<HTMLInputElement>("#grid-create-stopout-0-value")!, "38000");
      const dialog = host.querySelector<HTMLDialogElement>('[data-testid="grid-start-confirm"]');
      expect(dialog).not.toBeNull();
      if (typeof dialog!.showModal !== "function") {
        Object.defineProperty(dialog!, "showModal", {
          configurable: true,
          value: () => dialog!.setAttribute("open", ""),
        });
      }
      if (typeof dialog!.close !== "function") {
        Object.defineProperty(dialog!, "close", {
          configurable: true,
          value: () => dialog!.removeAttribute("open"),
        });
      }

      host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save-start"]')!.click();
      flushSync();

      expect(dialog!.open).toBe(true);
      expect(dialog!.textContent).toContain(text("settings.automation.grid.trendFilterHint"));
      expect(dialog!.textContent).toContain(text("settings.automation.grid.stopOutHint"));
      expect(dialog!.querySelector(".info-tip")).toBeNull();
    } finally {
      settingsState.showTooltips = previousTooltips;
      paperState.setEnabled(false);
    }
  });
});

describe("FEAT-0840 — grid control-panel help", () => {
  const text = (key: string) => translation(en as Record<string, unknown>, key);

  it("keeps grid mechanics out of the permanent panel copy", () => {
    render();
    showBotView("grids");

    expect(host.querySelector('[data-testid="bots-grid-help"]')).toBeNull();
    expect(host.querySelector('[data-testid="bots-grid-section"]')).not.toBeNull();
  });

  it.each([
    {
      tooltips: true,
      manualAdds: true,
      stateKey: "botsList.grid.allowManualAddsStateOn",
    },
    {
      tooltips: true,
      manualAdds: false,
      stateKey: "botsList.grid.allowManualAddsStateOff",
    },
    {
      tooltips: false,
      manualAdds: true,
      stateKey: "botsList.grid.allowManualAddsStateOn",
    },
    {
      tooltips: false,
      manualAdds: false,
      stateKey: "botsList.grid.allowManualAddsStateOff",
    },
  ])(
    "keeps the manual-add policy visible with tooltips=$tooltips and manualAdds=$manualAdds",
    ({ tooltips, manualAdds, stateKey }) => {
      const previousTooltips = settingsState.showTooltips;
      settingsState.showTooltips = tooltips;
      paperState.setConfig("allowManualAddsToGridPositions", manualAdds);
      try {
        render();
        showBotView("grids");
        openPopover("grid-settings-popover");

        const policy = visible(
          host.querySelector<HTMLElement>('[data-testid="grid-manual-adds-policy"]'),
          "the manual-add policy is gone",
        );
        const state = visible(
          policy.querySelector<HTMLElement>('[data-testid="grid-manual-adds-state"]'),
          "the manual-add state is gone",
        );
        expect(state.textContent).toContain(text(stateKey));
        expect(host.textContent).not.toContain(text("botsList.grid.allowManualAddsDesc"));

        if (tooltips) {
          expect(revealedHelp("grid-manual-adds-policy")).toContain(
            text("botsList.grid.allowManualAddsDesc"),
          );
        } else {
          expect(host.querySelector(".info-tip")).toBeNull();
        }
      } finally {
        settingsState.showTooltips = previousTooltips;
      }
    },
  );

  it("shows the section the desk filter picks, and both under All", () => {
    render();
    const signals = host.querySelector<HTMLElement>('[data-testid="bots-signal-section"]')!;
    const grids = host.querySelector<HTMLElement>('[data-testid="bots-grid-section"]')!;
    expect(signals.hasAttribute("hidden")).toBe(false);
    expect(grids.hasAttribute("hidden")).toBe(true);

    showBotView("grids");
    expect(signals.hasAttribute("hidden")).toBe(true);
    expect(grids.hasAttribute("hidden")).toBe(false);

    showBotView("all");
    expect(signals.hasAttribute("hidden")).toBe(false);
    expect(grids.hasAttribute("hidden")).toBe(false);
    // Each section names itself, so two tables on one screen stay apart.
    expect(signals.querySelector("h2")?.textContent).toContain(translation(en, "settings.automation.botView.signals"));
    expect(grids.querySelector("h2")?.textContent).toContain(translation(en, "settings.automation.botView.grids"));
    expect(host.querySelector('[role="tablist"]')).toBeNull();
  });
});

describe("FEAT-0822 — stop-all and the guard history", () => {
  function storedBot(id: string): RuleDocument {
    return { ...bot({ basis: "percent_of_entry", distance: "2" }), id, enabled: true };
  }

  it("stop all disables every enabled bot and bumps the version", () => {
    storedRules = [storedBot("bot-1"), storedBot("bot-2")];
    const versionBefore = alertState.rulesVersion;
    render();

    button(translation(en as Record<string, unknown>, "settings.automation.stopAll")).click();
    flushSync();

    // The real stopAllBots runs against the mocked store readers: one write
    // per enabled bot, and the rules version is what re-renders the rows.
    expect(vi.mocked(setBotEnabled)).toHaveBeenCalledWith("bot-1", false);
    expect(vi.mocked(setBotEnabled)).toHaveBeenCalledWith("bot-2", false);
    expect(alertState.rulesVersion).toBeGreaterThan(versionBefore);
  });

  it("offers stop-all only when bots exist", () => {
    storedRules = [alert];
    render();

    const stopAll = [...host.querySelectorAll("button")].find(
      (element) =>
        element.textContent?.trim() ===
        translation(en as Record<string, unknown>, "settings.automation.stopAll"),
    );
    expect(stopAll).toBeUndefined();
  });

  it("stop all survives an unreadable rule store and stops nothing", () => {
    storedRules = [storedBot("bot-1")];
    render();

    // The store's unreadable blob is a routine degradation — Stop-all must
    // answer 0 and report it, never surface as an unhandled rejection from
    // the click that triggered it.
    vi.mocked(readBots).mockImplementationOnce(() => {
      throw new Error("rule store is not readable");
    });

    expect(() =>
      button(translation(en as Record<string, unknown>, "settings.automation.stopAll")).click(),
    ).not.toThrow();
    flushSync();

    expect(vi.mocked(setBotEnabled)).not.toHaveBeenCalled();
  });

  it("renders the guard history newest first, one row per reason, counting repeats", () => {
    storedRules = [storedBot("bot-1")];
    render();
    expect(host.querySelector('[data-testid="bot-guard-history-bot-1"]')).toBeNull();

    recordBotGuard("bot-1", "slot-reserved", 0);
    recordBotGuard("bot-1", "limit-entries-day", 60_000);
    recordBotGuard("bot-1", "limit-entries-day", 120_000);
    alertState.guardsVersion += 1;
    flushSync();

    const details = host.querySelector<HTMLElement>('[data-testid="bot-guard-history-bot-1"]');
    expect(details).not.toBeNull();
    expect(details!.textContent).toContain("Guard history (2");

    const rows = [...details!.querySelectorAll("li")];
    expect(rows).toHaveLength(2);
    // Newest reason first, repeats counted on the row that owns them.
    expect(rows[0].textContent).toContain(
      translation(en as Record<string, unknown>, "botsList.guard.limitEntriesDay"),
    );
    expect(rows[0].textContent).toContain("×2");
    expect(rows[1].textContent).toContain(
      translation(en as Record<string, unknown>, "botsList.guard.slotReserved"),
    );
    expect(rows[1].textContent).toContain("×1");
  });
});

describe("FEAT-0822 review — the guard history renders every row", () => {
  it("an alternating history opens a second row per reason and still renders", () => {
    // This file's beforeEach clears mocks but not storage, and the guard
    // ledger survives between cases — start this one's history empty so
    // the row count is this case's alone.
    localStorage.clear();
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    render();

    // The ledger's deliberate shape: a reason that recurs after another
    // intervened opens a NEW row (pinned in botGuardStore.test) — two
    // `limit-entries-day` rows with different firsts. A key of the reason
    // alone would throw `each_key_duplicate` on exactly this history.
    recordBotGuard("bot-1", "limit-entries-day", 0);
    recordBotGuard("bot-1", "slot-reserved", 1);
    recordBotGuard("bot-1", "limit-entries-day", 2);
    alertState.guardsVersion += 1;
    flushSync();

    const details = host.querySelector<HTMLElement>('[data-testid="bot-guard-history-bot-1"]');
    expect(details).not.toBeNull();
    const rows = [...details!.querySelectorAll("li")];
    expect(rows).toHaveLength(3);
    expect(rows.filter((row) => row.textContent?.includes("×1"))).toHaveLength(3);
  });
});

describe("FEAT-0820 — grid position policy", () => {
  it("persists the manual-add toggle from the bots panel", () => {
    localStorage.clear();
    paperState.reloadFromStorage();
    paperState.setEnabled(true);
    paperState.setConfig("allowManualAddsToGridPositions", true);
    render();
    showBotView("grids");
    openPopover("grid-settings-popover");

    const toggle = host.querySelector<HTMLInputElement>("#grid-allow-manual-adds");
    expect(toggle).not.toBeNull();
    expect(toggle!.checked).toBe(true);

    toggle!.checked = false;
    toggle!.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(paperState.config.allowManualAddsToGridPositions).toBe(false);

    paperState.reloadFromStorage();
    expect(paperState.config.allowManualAddsToGridPositions).toBe(false);
  });

  it("names the grid share in the stop confirmation and cancels without stopping", async () => {
    localStorage.clear();
    paperState.reloadFromStorage();
    paperState.setEnabled(true);
    const grid: GridDocument = {
      kind: "grid",
      schema_version: 1,
      id: "grid-test",
      name: "Test Grid",
      symbol: "BTCUSDT",
      side: "long",
      evaluation_timeframe: "1h",
      lower_price: "40000",
      upper_price: "44000",
      level_count: 4,
      spacing: "arithmetic",
      sizing: { basis: "quote_budget", amount: "4000" },
      stop_out: [
        {
          kind: "compare",
          left: { kind: "price", field: "close" },
          op: "lt",
          right: { kind: "constant", value: "38000" },
          timeframe: "1h",
        },
      ],
      consequence_level: "simulate",
      enabled: true,
      provenance: { source: "human", created_at_ms: 1 },
    };
    saveGrid(grid);
    paperState.setPositions([
      {
        positionId: "paper-pos-grid",
        symbol: "BTCUSDT",
        side: "long",
        amount: "2",
        entryPrice: "55000",
        leverage: "10",
        marginMode: "cross",
        realizedPnl: "0",
        openedAt: Date.now(),
        origin: "bot",
        botId: grid.id,
        ruleId: grid.id,
        strategyHash: "hash-1",
        gridOwnedAmount: "1",
        gridEntryPrice: "50000",
      },
    ]);
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const row = host.querySelector<HTMLElement>('[data-testid="control-grid-row-grid-test"]');
    expect(row).not.toBeNull();
    const stop = [...row!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Stop",
    );
    expect(stop).toBeDefined();
    stop!.click();
    flushSync();

    const dialog = host.querySelector<HTMLElement>(
      '[data-testid="control-grid-stop-confirm-grid-test"]',
    );
    expect(dialog).not.toBeNull();
    // Focus lands on the confirmation itself, never on its first button: that
    // one stops a live grid, and Enter would take it without reading the sum.
    expect(dialog!.getAttribute("tabindex")).toBe("-1");
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(dialog!.textContent).toContain("1 BTCUSDT");
    expect(dialog!.textContent).not.toContain("2 BTCUSDT");
    expect(dialog!.textContent).toContain("Any manual add stays open");

    button("Keep running").click();
    flushSync();
    expect(
      host.querySelector('[data-testid="control-grid-stop-confirm-grid-test"]'),
    ).toBeNull();
  });
});

describe("FEAT-0811 — direct bot creation", () => {
  it("mounts the empty editor from the Create-a-bot button and closes it on save", () => {
    render();

    // The direct path (AC 1): a bot needs no alert to exist. The button sits
    // beside the promote title; promotion stays the pre-fill shortcut.
    button(translation(en as Record<string, unknown>, "settings.automation.editor.createButton")).click();
    flushSync();

    // The create editor: fresh fields, nothing pre-filled from any alert.
    const name = host.querySelector("#bot-create-name") as HTMLInputElement;
    expect(name).not.toBeNull();
    expect(name.value).toBe("");
    expect((host.querySelector("#bot-create-symbol") as HTMLInputElement).value).toBe("");

    // A minimal draft: name, symbol, an entry condition and the order's own
    // fields. The service owns the write — the editor only assembles.
    setInput(name, "RSI dip bot");
    setInput(host.querySelector("#bot-create-symbol") as HTMLInputElement, "BTCUSDT");
    setInput(host.querySelector("#bot-create-entry-value") as HTMLInputElement, "60000");
    setInput(host.querySelector("#bot-create-size") as HTMLInputElement, "2");
    setInput(host.querySelector("#bot-create-stop-distance") as HTMLInputElement, "2");

    const created = bot({ basis: "percent_of_entry", distance: "2" });
    mocks.createBotDraft.mockImplementationOnce(() => ({ bot: created, rules: [created] }));

    button(translation(en as Record<string, unknown>, "settings.automation.save")).click();
    flushSync();

    // The service was handed the assembled draft, and only the service: no
    // alert was read, no promote ran, the editor closed behind the save.
    expect(mocks.createBotDraft).toHaveBeenCalledTimes(1);
    const fields = mocks.createBotDraft.mock.calls[0][0] as Record<string, unknown>;
    expect(fields.symbol).toBe("BTCUSDT");
    expect(fields.name).toBe("RSI dip bot");
    expect(mocks.promoteAlertToBot).not.toHaveBeenCalled();
    expect(host.querySelector("#bot-create-name")).toBeNull();
  });

  it("creates a grid bot from the control panel, shows mark-to-market summary, and renders account_unavailable when paper is off", () => {
    localStorage.clear();
    paperState.setEnabled(true);
    render();
    showBotView("grids");

    button(translation(en as Record<string, unknown>, "settings.automation.grid.createButton")).click();
    flushSync();

    setInput(host.querySelector("#grid-create-name") as HTMLInputElement, "ETH Ladder");
    setInput(host.querySelector("#grid-create-symbol") as HTMLInputElement, "ETHUSDT");
    setInput(host.querySelector("#grid-create-lower") as HTMLInputElement, "2500");
    setInput(host.querySelector("#grid-create-upper") as HTMLInputElement, "3000");
    setInput(host.querySelector("#grid-create-levels") as HTMLInputElement, "5");
    setInput(host.querySelector("#grid-create-budget") as HTMLInputElement, "500");
    setInput(host.querySelector("#grid-create-stopout-0-value") as HTMLInputElement, "2300");

    host.querySelector<HTMLButtonElement>('[data-testid="grid-editor-save"]')!.click();
    flushSync();

    expect(mocks.validateGrid).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="grid-bot-editor"]')).toBeNull();
    const createdGrid = readGrids().find((entry) => entry.name === "ETH Ladder");
    expect(createdGrid).toBeDefined();
    const id = createdGrid!.id;
    expect(host.querySelector(`[data-testid="grid-realized-${id}"]`)?.textContent?.trim()).toBe("0.00");
    expect(host.querySelector(`[data-testid="grid-unrealized-${id}"]`)?.textContent?.trim()).toMatch(
      /^(—|-?\d+\.\d{2})$/,
    );
    expect(host.querySelector(`[data-testid="grid-mtm-${id}"]`)?.textContent?.trim()).toMatch(
      /^(—|-?\d+\.\d{2})$/,
    );

    // Turning paper trading off shows the frozen ladder + stop-out account_unavailable notice
    paperState.setEnabled(false);
    flushSync();
    const banner = host.querySelector<HTMLElement>('[data-testid="grids-account-unavailable"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("frozen with the paper book");
  });
});

describe("FEAT-0847 — a bot row names where it came from", () => {
  function derived(id: string, from: string, name = id): RuleDocument {
    return {
      ...bot({ basis: "percent_of_entry", distance: "2" }),
      id,
      name,
      provenance: { source: "human", created_at_ms: 1, derived_from_hash: from },
    };
  }

  const lineageOf = (id: string) =>
    host.querySelector(`[data-testid="bot-lineage-${id}"]`)?.textContent?.trim();

  it("names the alarm it was promoted from, on the row itself", () => {
    storedRules = [alert, derived("bot-1", "hash-alert-1")];
    render();

    expect(lineageOf("bot-1")).toBe(`from alarm “${alert.name}”`);
    // On the row, not only inside the collapsed configuration.
    expect(host.querySelector('[data-testid="bot-lineage-bot-1"]')?.closest("details")).toBeNull();
  });

  it("names the bot a version was derived from", () => {
    storedRules = [derived("bot-1", "hash-alert-1", "v1"), derived("bot-2", "hash-bot-1", "v2")];
    render();

    expect(lineageOf("bot-2")).toBe("version of “v1”");
  });

  it("keeps the short hash when the origin no longer matches", () => {
    storedRules = [derived("bot-1", "f".repeat(64))];
    render();

    expect(lineageOf("bot-1")).toBe(
      translation(en, "settings.automation.derivedFrom").replace("{hash}", "f".repeat(12)),
    );
  });

  it("falls back to the short hash when the core cannot hash", () => {
    mocks.contentHash.mockImplementation(() => {
      throw new Error("core unavailable");
    });
    try {
      storedRules = [alert, derived("bot-1", "c".repeat(64))];
      render();

      expect(lineageOf("bot-1")).toContain("cccccccccccc");
      expect(host.querySelector('[data-testid="bot-row-bot-1"]')).not.toBeNull();
    } finally {
      mocks.contentHash.mockImplementation((rule: RuleDocument) => `hash-${rule.id}`);
    }
  });

  it("says nothing for a bot that was not derived", () => {
    storedRules = [{ ...derived("bot-1", "x"), provenance: { source: "human", created_at_ms: 1 } }];
    render();

    expect(host.querySelector('[data-testid="bot-lineage-bot-1"]')).toBeNull();
  });
});
