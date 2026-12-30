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
import { setPaperLeverageFeed } from "../../../services/paperExchange";
import { Decimal } from "decimal.js";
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
  startNewInDesk: vi.fn(),
  startGridInDesk: vi.fn(),
  showGridInDesk: vi.fn(),
  // FEAT-0847 — a stand-in for the core's content hash: one per id.
  contentHash: vi.fn((rule: RuleDocument) => `hash-${rule.id}`),
}));

vi.mock("../../../stores/alerts/openAlertPanel", () => ({
  showAlertInDesk: mocks.showAlertInDesk,
  showGridInDesk: mocks.showGridInDesk,
  startNewInDesk: mocks.startNewInDesk,
  startGridInDesk: mocks.startGridInDesk,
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
    gridContentHash: (doc: { id: string }) => `hash-${doc.id}`,
    // BUG-0838: no rule here has a legacy hash of its own.
    legacyContentHash: mocks.contentHash,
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
  const { resolvePlurals } = await import("../../../tests/helpers/i18nMessages");
  const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
    let value: unknown = en;
    for (const part of key.split(".")) {
      value = (value as Record<string, unknown>)?.[part];
    }
    if (typeof value !== "string") return key;
    return Object.entries(options?.values ?? {}).reduce(
      (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
      resolvePlurals(value, options?.values),
    );
  };
  return { _: readable(translate), locale: readable("en") };
});

import BotsTabTestHost, { botsTabHost } from "./BotsTabTestHost.svelte";
import { setGridJournalPort } from "../../../services/alertEngine/gridBookBus";
import { journalState } from "../../../stores/journal.svelte";
import { journalStorageService } from "../../../services/journalStorageService";
import { CONSTANTS } from "../../../lib/constants";
import { deleteBot, readBots, setBotEnabled } from "../../../services/alertEngine/botStore";
import { recordBotGuard } from "../../../services/alertEngine/botGuardStore";
import { alertState } from "../../../stores/alerts.svelte";
import { uiState } from "../../../stores/ui.svelte";
import { tradeState } from "../../../stores/trade.svelte";
import { alertPanelState } from "../../../stores/alertPanel.svelte";
import { settingsState } from "../../../stores/settings.svelte";
import { paperState } from "../../../stores/paperTrading.svelte";
import { riskState } from "../../../stores/riskLimits.svelte";
import { activeAccount } from "../../../stores/settings/activeAccount";
import { gridRuntime } from "../../../services/alertEngine/gridRuntime";
import { patchGridState,
  readGrids,
  readGridState,
  saveGrid,
  writeGridState,
} from "../../../services/alertEngine/gridStore";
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
    // FEAT-0876: every grid states its own leverage.
    leverage: "10",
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

// FEAT-0876: the grid editor prefills a grid's own leverage from the account's;
// the app always has one, so the tests feed one too.
beforeEach(() => setPaperLeverageFeed(() => new Decimal(10)));
afterEach(() => setPaperLeverageFeed(() => null));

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

describe("FEAT-0879 — Run live from the grid list", () => {
  const label = () => translation(en as Record<string, unknown>, "botsList.grid.runLive.action");
  const offered = () =>
    [...host.querySelectorAll('[data-testid="control-grid-row-grid-a"] button')].some(
      (element) => element.textContent?.trim() === label(),
    );

  function listPaperGrid(options: { paper: boolean; liveGrids: boolean }) {
    paperState.setEnabled(options.paper);
    riskState.setLiveGridsEnabled(options.liveGrids);
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    riskState.setLiveGridsEnabled(false);
    vi.restoreAllMocks();
  });

  it.each([
    ["paper trading is on", { paper: true, liveGrids: true }],
    ["live grids are switched off", { paper: false, liveGrids: false }],
  ])("is not offered while %s", (_case, options) => {
    listPaperGrid(options);

    expect(offered()).toBe(false);
  });

  it("does not bring the confirmation back once the executing account was left", () => {
    listPaperGrid({ paper: false, liveGrids: true });
    rowButton("control-grid-row-grid-a", label()).click();
    flushSync();

    paperState.setEnabled(true);
    flushSync();
    paperState.setEnabled(false);
    flushSync();

    expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
  });

  it("hands the live copy to the start only after the confirmation, and stores none itself", async () => {
    const start = vi.spyOn(gridRuntime, "startGrid").mockResolvedValue({ ok: true });
    listPaperGrid({ paper: false, liveGrids: true });

    rowButton("control-grid-row-grid-a", label()).click();
    flushSync();

    expect(host.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();
    expect(start).not.toHaveBeenCalled();
    expect(readGrids().map((g) => g.id)).toEqual(["grid-a"]);

    host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull());

    const [id, options] = start.mock.calls[0];
    expect(options?.unsavedGrid).toMatchObject({ id, consequence_level: "send" });
    expect(options).toEqual({
      expectedAccountId: activeAccount()!.id,
      expectedGridRevision: JSON.stringify(options?.unsavedGrid),
      unsavedGrid: options?.unsavedGrid,
    });
    // BUG-1033: the runtime stores it once its checks passed; here it is mocked.
    expect(readGrids().map((g) => g.id)).toEqual(["grid-a"]);
  });

  it("asks no second time while a live copy is still starting", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const start = vi
      .spyOn(gridRuntime, "startGrid")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    saveGrid(grid("grid-b"));
    listPaperGrid({ paper: false, liveGrids: true });
    rowButton("control-grid-row-grid-a", label()).click();
    flushSync();
    host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
    flushSync();

    rowButton("control-grid-row-grid-b", label()).click();
    flushSync();

    // BUG-1033: the copy is not listed while its start is undecided.
    expect(host.querySelectorAll('[data-testid^="control-grid-row-"]')).toHaveLength(2);
    // The running question stays with its own grid.
    const questionRow = host.querySelector('[data-testid="live-grid-confirm"]')?.closest("tr");
    expect(questionRow?.previousElementSibling?.getAttribute("data-testid")).toBe(
      "control-grid-row-grid-a",
    );
    expect(start).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await vi.waitFor(() => expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull());
  });

  it("withdraws the Run live question once another account trades", () => {
    listPaperGrid({ paper: false, liveGrids: true });
    rowButton("control-grid-row-grid-a", label()).click();
    flushSync();
    const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
    try {
      expect(host.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();
      settingsState.activeAccountId = settingsState.addAccount("bitunix").id;
      flushSync();

      expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
    } finally {
      settingsState.activeAccountId = before.id;
      settingsState.accounts = before.accounts;
      flushSync();
    }
  });

  it("withdraws the Run live question once the paper grid is edited", () => {
    listPaperGrid({ paper: false, liveGrids: true });
    rowButton("control-grid-row-grid-a", label()).click();
    flushSync();
    expect(host.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();

    saveGrid({ ...grid("grid-a"), name: "Edited paper grid" });
    alertState.gridsVersion += 1;
    flushSync();

    expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
  });
});

describe("FEAT-0879 — a live grid is listed under its own account (ADR-0028)", () => {
  const row = () => host.querySelector('[data-testid="control-grid-row-grid-live"]');
  const hidden = () => host.querySelector('[data-testid="grids-live-hidden"]');

  function listLiveGrid(options: { paper: boolean; boundTo?: string }) {
    paperState.setEnabled(options.paper);
    saveGrid(grid("grid-live", { consequence_level: "send" }));
    writeGridState("grid-live", {
      status: "active",
      openSlots: [],
      liveAccountId: options.boundTo ?? activeAccount()!.id,
    });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("never calls an unreadable live grid a frozen paper grid — BUG-0915", () => {
    listLiveGrid({ paper: false });

    expect(row()).not.toBeNull();
    expect(host.querySelector('[data-testid="grids-account-unavailable"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="control-grid-live-unavailable-grid-live"]')?.textContent?.trim(),
    ).toBe(translation(en as Record<string, unknown>, "botsList.grid.liveUnavailable"));
  });

  it("is not listed while paper trading is on, and the list says one is elsewhere", () => {
    listLiveGrid({ paper: true });

    expect(row()).toBeNull();
    expect(hidden()?.textContent?.trim()).toBe(
      translation(en as Record<string, unknown>, "botsList.grid.liveHiddenPaper").replace("{count}", "1"),
    );
  });

  it("FEAT-0982: refuses a second end of an orphaned grid while the first one runs", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const endGrid = vi
      .spyOn(gridRuntime, "endOrphanedGrid")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const label = translation(en as Record<string, unknown>, "botsList.grid.endOrphan.action");
    const question = () => host.querySelector('[data-testid="grid-end-orphan-confirm-grid-live"]');
    listLiveGrid({ paper: false, boundTo: "gone" });
    const offer = rowButton("control-grid-row-grid-live", label);
    offer.click();
    flushSync();

    const execute = translation(en as Record<string, unknown>, "botsList.grid.endOrphan.execute");
    [...question()!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === execute)!
      .click();
    flushSync();

    expect(offer.getAttribute("aria-disabled")).toBe("true");
    expect(offer.getAttribute("aria-busy")).toBe("true");
    offer.click();
    flushSync();
    expect(question()).toBeNull();
    expect(endGrid).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await vi.waitFor(() => expect(offer.hasAttribute("aria-disabled")).toBe(false));
  });

  it("FEAT-0991: asks cancel before the action in a confirmation", () => {
    listLiveGrid({ paper: false, boundTo: "gone" });
    rowButton("control-grid-row-grid-live", translation(en as Record<string, unknown>, "botsList.grid.endOrphan.action")).click();
    flushSync();

    const labels = [
      ...host.querySelectorAll('[data-testid="grid-end-orphan-confirm-grid-live"] button'),
    ].map((button) => button.textContent?.trim());
    expect(labels).toEqual([
      translation(en as Record<string, unknown>, "botsList.grid.stopConfirmCancel"),
      translation(en as Record<string, unknown>, "botsList.grid.endOrphan.execute"),
    ]);
  });

  it.each([true, false])(
    "lists a grid whose account is gone and ends it on this device only (paper %s)",
    async (paper) => {
      const end = () => translation(en as Record<string, unknown>, "botsList.grid.endOrphan.action");
      listLiveGrid({ paper, boundTo: "gone" });

      rowButton("control-grid-row-grid-live", end()).click();
      flushSync();
      expect(readGridState("grid-live")?.status).toBe("active");

      const execute = translation(en as Record<string, unknown>, "botsList.grid.endOrphan.execute");
      [...host.querySelectorAll<HTMLButtonElement>('[data-testid="grid-end-orphan-confirm-grid-live"] button')]
        .find((button) => button.textContent?.trim() === execute)!
        .click();
      await vi.waitFor(() => expect(readGridState("grid-live")?.status).toBe("closed"));
      flushSync();
      // FEAT-0982 — answering "yes" leaves focus in the table, not on the page.
      expect(document.activeElement?.classList.contains("control-table-wrap")).toBe(true);

      const labels = [...row()!.querySelectorAll("button")].map((b) => b.textContent?.trim());
      expect(labels).toContain(translation(en as Record<string, unknown>, "settings.automation.delete"));
      expect(labels).not.toContain(translation(en as Record<string, unknown>, "botsList.grid.start"));
      expect(labels).not.toContain(end());
    },
  );

  it("BUG-1034: gives the live grid's answer, and none while held or a press is in flight", () => {
    vi.spyOn(gridRuntime, "liveBook").mockImplementation(() => ({
      executingAccount: `live:${activeAccount()!.id}`,
      positions: [],
      orders: [],
    }));
    vi.spyOn(gridRuntime, "pauseGrid").mockImplementation(() => new Promise(() => {}));
    listLiveGrid({ paper: false });
    const setLeverage = (leverage: string | undefined) => {
      saveGrid(grid("grid-live", { consequence_level: "send", leverage }));
      alertState.gridsVersion += 1;
      flushSync();
    };
    const hint = () => host.querySelector('[data-testid="control-grid-placement-grid-live"]')?.textContent;

    setLeverage("2");
    expect(hint()).toContain(translation(en as Record<string, unknown>, "botsList.grid.noOrdersUnexplained"));
    setLeverage(undefined);
    expect(hint()).toBeUndefined();
    setLeverage("2");

    rowButton("control-grid-row-grid-live", translation(en as Record<string, unknown>, "botsList.pause")).click();
    flushSync();
    expect(hint()).toBeUndefined();
  });

  it("is not listed under another account", () => {
    const other = settingsState.addAccount("bitunix");
    listLiveGrid({ paper: false, boundTo: other.id });

    expect(row()).toBeNull();
    expect(hidden()).not.toBeNull();
  });

  it("is listed under its account with the venue book's state", () => {
    vi.spyOn(gridRuntime, "liveBook").mockImplementation(() => ({
      executingAccount: `live:${activeAccount()!.id}`,
      positions: [],
      orders: [],
    }));

    listLiveGrid({ paper: false });

    expect(hidden()).toBeNull();
    expect(host.querySelector('[data-testid="control-grid-state-grid-live"]')?.textContent?.trim()).toBe(
      translation(en as Record<string, unknown>, "botsList.state.active"),
    );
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

  it("ties a size refusal from the core to the size input (FEAT-0981)", () => {
    mocks.promoteAlertToBot.mockImplementation(() => {
      const error = Object.assign(new Error("refused"), {
        name: "RuleRefusedError",
        translationKey: "rules.refused",
        refusals: [
          {
            code: "invalid_decimal",
            field: "action.order.size",
            i18n_key: "rules.refusal.invalidDecimal",
            detail: "size is not a decimal",
          },
        ],
      });
      throw error;
    });
    render();
    openPopover("promote-popover");
    setInput(host.querySelector("#promote-stop-distance") as HTMLInputElement, "2");
    button(translation(en as Record<string, unknown>, "settings.automation.promote")).click();
    flushSync();

    const size = host.querySelector("#promote-size") as HTMLInputElement;
    const stop = host.querySelector("#promote-stop-distance") as HTMLInputElement;
    expect(size.getAttribute("aria-invalid")).toBe("true");
    expect(stop.getAttribute("aria-invalid")).toBe("false");
    const message = host.querySelector(`#${size.getAttribute("aria-describedby")}`);
    expect(message?.textContent?.trim()).toBe(
      translation(en as Record<string, unknown>, "rules.refusal.invalidDecimal").replace(
        "{field}",
        translation(en as Record<string, unknown>, "settings.automation.size"),
      ),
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

  it("keeps a bot side and missing stop visible in the narrow layout", () => {
    storedRules = [bot()];
    render();

    const row = host.querySelector<HTMLElement>('[data-testid="bot-row-bot-1"]');
    expect(row).not.toBeNull();
    const badge = host.querySelector('[id="bot-no-stop-bot-1"]');
    expect(badge).not.toBeNull();
    expect(badge!.closest("td")?.classList.contains("col-wide")).toBe(false);
    const sideLabel = translation(en as Record<string, unknown>, "rules.sentence.orderSide.buy");
    const sideCell = [...row!.querySelectorAll("td")].find((td) => td.textContent?.trim() === sideLabel);
    expect(sideCell).toBeDefined();
    expect(sideCell!.classList.contains("col-wide")).toBe(false);
  });

  it("lets a bot's full condition wrap and keeps its symbol on one line", () => {
    storedRules = [bot()];
    render();

    const condition = host.querySelector('[data-testid="bot-condition-bot-1"]');
    expect(condition).not.toBeNull();
    // `.sentence` is the stylesheet's exception to the 11rem cap on the cell.
    expect(condition!.classList.contains("sentence")).toBe(true);
    const symbolCell = host.querySelector('[data-testid="bot-row-bot-1"] td');
    expect(symbolCell!.classList.contains("control-table-nowrap")).toBe(true);
  });

  const twoBots = () => [
    bot(),
    { ...bot(), id: "bot-2", name: "Pullback bot" },
  ];

  it("searches the signal bots and counts what it hides — FEAT-0977", () => {
    storedRules = twoBots();
    render();

    botsTabHost.query = "breakout";
    flushSync();
    try {
      expect(host.querySelector('[data-testid="bots-shown"]')?.textContent?.trim()).toBe("1 of 2");
      expect(host.querySelector('[data-testid="bot-row-bot-1"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="bot-row-bot-2"]')).toBeNull();
    } finally {
      botsTabHost.query = "";
    }
  });

  it("keeps a bot's delete question while the search would hide it — FEAT-0977", () => {
    storedRules = twoBots();
    render();
    rowButton("bot-row-bot-2", translation(en as Record<string, unknown>, "settings.automation.delete")).click();
    flushSync();

    botsTabHost.query = "breakout";
    flushSync();
    try {
      expect(host.querySelector('[data-testid="bot-delete-confirm-bot-2"]')).not.toBeNull();
    } finally {
      botsTabHost.query = "";
    }
  });

  it("opens the bot's signal in the inspector — FEAT-0846", () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.showAlertInDesk.mockReturnValue("loaded");
    render();

    host.querySelector<HTMLButtonElement>('[data-testid="bot-select-bot-1"]')!.click();
    flushSync();

    expect(mocks.showAlertInDesk).toHaveBeenCalledWith("bot-1");
  });

  it("says why the inspector did not open — FEAT-0846", async () => {
    storedRules = [bot({ basis: "percent_of_entry", distance: "2" })];
    mocks.showAlertInDesk.mockReturnValue("missing");
    const toast = vi.spyOn(uiState, "showToast");
    render();

    host.querySelector<HTMLButtonElement>('[data-testid="bot-select-bot-1"]')!.click();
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

    rowButton("bot-row-bot-1", translation(en as Record<string, unknown>, "settings.automation.delete")).click();
    flushSync();

    // The row's handler bowed out: Delete asks its question, no inspector opened.
    expect(host.querySelector('[data-testid="bot-delete-confirm-bot-1"]'), "the delete question is missing").not.toBeNull();
    expect(mocks.showAlertInDesk).not.toHaveBeenCalled();
  });

  it("opens a grid in the inspector — FEAT-0850", () => {
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    mocks.showGridInDesk.mockReturnValue("loaded");
    const toast = vi.spyOn(uiState, "showToast");
    render();
    showBotView("grids");

    host.querySelector<HTMLButtonElement>('[data-testid="grid-select-grid-a"]')!.click();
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

  it("offers the way out on a closed grid that still holds a position — FEAT-0850", () => {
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
      expect(labels).toContain(text("botsList.stop"));
    } finally {
      paperState.setPositions(previousPositions);
    }
  });

  it("offers disarm, not start, on a grid waiting for its trigger — FEAT-0851", () => {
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
  });

  it("shows how many steps a trailing grid has moved — FEAT-0872", () => {
    saveGrid({ ...grid("grid-a"), trailing: { max_shifts: 4, limit_price: "999999" } });
    writeGridState("grid-a", { status: "active", trailShifts: 1 });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const trail = host.querySelector('[data-testid="control-grid-trail-grid-a"]');
    expect(trail, "the shift count is not shown").not.toBeNull();
    expect(trail!.textContent).toContain("trailed 1/4");
  });

  it("names a grid that states no leverage, and only that one — FEAT-0876", () => {
    const { leverage: _omitted, ...withoutLeverage } = grid("grid-a");
    saveGrid(withoutLeverage);
    saveGrid(grid("grid-b"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const note = host.querySelector('[data-testid="control-grid-leverage-missing-grid-a"]');
    expect(note, "the missing leverage is not named").not.toBeNull();
    expect(note!.textContent).toContain(
      translation(en as Record<string, unknown>, "botsList.grid.leverageMissing"),
    );
    expect(host.querySelector('[data-testid="control-grid-leverage-missing-grid-b"]')).toBeNull();
  });

  it("says when the trend filter holds back entries, and only then", () => {
    const trend_filter = {
      kind: "compare" as const,
      left: { kind: "price" as const, field: "close" as const },
      op: "gt" as const,
      right: { kind: "constant" as const, value: "1" },
      timeframe: "1h",
    };
    saveGrid({ ...grid("grid-a"), trend_filter });
    saveGrid({ ...grid("grid-b"), trend_filter });
    writeGridState("grid-a", { status: "active", lastTrendFilter: false });
    writeGridState("grid-b", { status: "active", lastTrendFilter: true });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    expect(host.querySelector('[data-testid="control-grid-trend-blocked-grid-a"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="control-grid-trend-blocked-grid-b"]')).toBeNull();
  });

  it("BUG-1034: says why an active grid places no order", () => {
    const text = (key: string) => translation(en as Record<string, unknown>, `botsList.grid.${key}`);
    for (const id of ["grid-a", "grid-b", "grid-c"]) saveGrid({ ...grid(id), leverage: "2" });
    writeGridState("grid-a", { status: "active", placementRefused: { reason: "venue-stop-missing" } });
    writeGridState("grid-b", { status: "active", openingsWait: "price" });
    writeGridState("grid-c", {
      status: "closed",
      stopReason: "start_refused",
      startRefusedReason: "Order refused: killSwitch (killSwitch)",
      placementRefused: { reason: "orderGate.killSwitch", field: "killSwitch", values: {} },
    });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    const hint = (id: string) => host.querySelector(`[data-testid="control-grid-placement-${id}"]`)?.textContent;

    expect(hint("grid-a")).toContain(text("refusal.venueStopMissing"));
    expect(hint("grid-b")).toContain(text("waitsForPrice"));
    expect(hint("grid-c")).toBeUndefined();
    expect(host.querySelector('[data-testid="control-grid-start-refused-grid-c"]')?.textContent).toContain(
      translation(en as Record<string, unknown>, "orderGate.killSwitch"),
    );

    riskState.engageKillSwitch();
    try {
      flushSync();
      expect(hint("grid-b")).toContain(text("killSwitchOn"));
      expect(hint("grid-b")).not.toContain(text("waitsForPrice"));
    } finally {
      riskState.releaseKillSwitch({ confirmed: true });
    }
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

    host.querySelector<HTMLButtonElement>('[data-testid="grid-select-grid-a"]')!.click();
    flushSync();

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        translation(en as Record<string, unknown>, "settings.automation.grid.changedElsewhere"),
        "error",
      ),
    );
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

  it("keeps promotion semantics in the popover help", () => {
    render();
    openPopover("promote-popover");

    expect(revealedHelp("promote-popover")).toContain(text("settings.automation.promoteHint"));
  });

  it("edits a grid in the inspector, not in a form of its own — FEAT-0853", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    host.querySelector<HTMLButtonElement>('[data-testid="grid-select-grid-a"]')!.click();
    flushSync();

    expect(mocks.showGridInDesk).toHaveBeenCalledExactlyOnceWith("grid-a");
    expect(host.querySelector('[data-testid="grid-bot-editor"]')).toBeNull();
  });

  it("closes the desk's inspector when the grid open there is deleted — FEAT-0853", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    expect(alertPanelState.loadGridForEdit("grid-a")).toBe("loaded");
    alertPanelState.takeDeskHost();

    rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
    flushSync();
    expect(alertPanelState.gridMode, "left before the answer").toBe(true);
    confirmDelete("grid", "grid-a");

    expect(alertPanelState.host).toBe("composer");
    expect(alertPanelState.gridMode).toBe(false);
    expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(false);
  });

  it("leaves a composer's grid draft alone when its grid is deleted — FEAT-0853", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    alertPanelState.takeComposerHost();
    expect(alertPanelState.loadGridForEdit("grid-a")).toBe("loaded");
    alertPanelState.gridTouched = true;

    rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
    flushSync();
    confirmDelete("grid", "grid-a");

    // Its save is refused (`saveGridEdit`); the trader's input is not dropped unasked.
    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.hasUnsavedDraft).toBe(true);
  });

  describe("a fill the journal lacks — BUG-0887", () => {
    const storeWaitingFill = () =>
      localStorage.setItem(
        CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
        JSON.stringify({
          "o-1": {
            cum: "1",
            notional: "40000",
            fee: "0",
            feeThrough: "0",
            queued: [{ gridId: "grid-a", slotIndex: 0, leg: "open", qty: "1", cumulative: "1", price: "40000", at: 1 }],
          },
        }),
      );
    function askToDelete(): void {
      alertState.gridsVersion += 1;
      render();
      showBotView("grids");
      rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
      flushSync();
      confirmDelete("grid", "grid-a");
    }
    beforeEach(() => localStorage.clear());
    afterEach(() => setGridJournalPort(null));

    it.each([
      ["waits", storeWaitingFill, "not in the journal yet"],
      [
        "cannot be read",
        () => localStorage.setItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY, "{broken"),
        "cannot be read",
      ],
    ])("refuses the delete while a stored fill %s, with no live engine", (_, arrange, message) => {
      saveGrid(grid("grid-a"));
      arrange();
      const toast = vi.spyOn(uiState, "showToast");

      try {
        askToDelete();

        expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(true);
        expect(toast).toHaveBeenCalledWith(expect.stringContaining(message), "error");
      } finally {
        toast.mockRestore();
      }
    });

    it("BUG-0975 — a second delete question shows nothing of the first one's journal", async () => {
        const journal = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
        saveGrid(grid("grid-a"));
        saveGrid(grid("grid-b"));
        storeWaitingFill();
        localStorage.setItem(journal, "{broken");
        try {
          askToDelete();
          const offered = (id: string) => host.querySelector(`[data-testid="${id}"]`) !== null;
          expect(offered("grid-delete-journal-save-grid-a")).toBe(true);

          rowButton("control-grid-row-grid-b", translation(en as Record<string, unknown>, "settings.automation.delete")).click();
          flushSync();

          expect(offered("grid-delete-confirm-grid-b")).toBe(true);
          expect(offered("grid-delete-confirm-grid-a")).toBe(false);
          expect(offered("grid-delete-journal-save-grid-a")).toBe(false);
          expect(offered("grid-delete-journal-save-grid-b")).toBe(false);
        } finally {
          localStorage.removeItem(journal);
        }
    });

    it("keeps an orphaned grid and says why when its fill cannot be journalled", () => {
      saveGrid({ ...grid("grid-a"), consequence_level: "send" });
      patchGridState("grid-a", { status: "closed", liveAccountId: "gone" });
      storeWaitingFill();
      setGridJournalPort({
        queued: () => [],
        journalOrphaned: () => {
          throw new Error("core unavailable");
        },
      });
      const toast = vi.spyOn(uiState, "showToast");

      try {
        askToDelete();

        expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(true);
        expect(toast).toHaveBeenCalledWith(expect.stringContaining("not in the journal yet"), "error");
      } finally {
        toast.mockRestore();
      }
    });

    it("discards unreadable fills only on the named button, and deletes only when asked again — BUG-0889", () => {
      const key = CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY;
      saveGrid(grid("grid-a"));
      localStorage.setItem(key, "{broken");
      const discard = () => host.querySelector<HTMLButtonElement>('[data-testid="grid-delete-discard-grid-a"] button');

      askToDelete();

      expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(true);
      expect(localStorage.getItem(key)).toBe("{broken");
      expect(host.querySelector('[data-testid="grid-delete-unreadable-grid-a"]')?.textContent).toContain("{broken");
      expect(discard(), "no discard offered").not.toBeNull();

      discard()!.click();
      flushSync();

      expect(localStorage.getItem(key)).toBeNull();
      expect(discard(), "stale offer").toBeNull();
      expect(readGrids().some((entry) => entry.id === "grid-a"), "deleted along with the discard").toBe(true);

      confirmDelete("grid", "grid-a");

      expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(false);
    });

    it("replaces an unreadable journal only after the text was saved and a second confirmation, then asks for each fill — ADR-0032", async () => {
      const journal = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
      saveGrid(grid("grid-a"));
      storeWaitingFill();
      localStorage.setItem(journal, "{broken");
      const created = vi.fn(() => "blob:journal");
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
      const press = (id: string) => {
        const button = host.querySelector<HTMLButtonElement>(`[data-testid="${id}"] button`);
        expect(button, `${id} offered`).not.toBeNull();
        button!.click();
        flushSync();
      };
      const offered = (id: string) => host.querySelector(`[data-testid="${id}"]`) !== null;

      try {
        askToDelete();

        expect(offered("grid-delete-journal-ask-grid-a"), "reset offered before the text was saved").toBe(false);
        expect(offered("grid-delete-journal-reset-grid-a")).toBe(false);

        press("grid-delete-journal-save-grid-a");

        expect(created).toHaveBeenCalledOnce();
        expect(click).toHaveBeenCalledOnce();
        expect(offered("grid-delete-journal-reset-grid-a"), "reset offered on the first click").toBe(false);
        expect(localStorage.getItem(journal)).toBe("{broken");

        press("grid-delete-journal-ask-grid-a");

        expect(localStorage.getItem(journal), "replaced before the second confirmation").toBe("{broken");

        press("grid-delete-journal-reset-grid-a");
        await vi.waitFor(() => {
          expect(localStorage.getItem(journal)).toBe("[]");
          expect(host.querySelector<HTMLElement>('[data-testid^="grid-delete-held-grid-a-"]')).not.toBeNull();
        });
        const held = host.querySelector<HTMLElement>('[data-testid^="grid-delete-held-grid-a-"]');
        expect(held, "no fill asked for").not.toBeNull();
        confirmDelete("grid", "grid-a");
        expect(readGrids().some((entry) => entry.id === "grid-a"), "deleted with a fill unanswered").toBe(true);

        const discard = host.querySelector<HTMLButtonElement>('[data-testid^="grid-delete-held-discard-"] button');
        discard!.click();
        flushSync();
        confirmDelete("grid", "grid-a");

        expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(false);
      } finally {
        click.mockRestore();
      }
    });

    it("keeps the entry of a held fill out of the new journal, and keeps the rest — ADR-0032 review", async () => {
      const journal = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
      saveGrid(grid("grid-a"));
      storeWaitingFill();
      localStorage.setItem(journal, "{broken");
      Object.assign(URL, { createObjectURL: () => "blob:journal", revokeObjectURL: vi.fn() });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
      await journalState.reload({ discardPending: true });
      const before = journalState.entries;
      journalState.addEntry({ id: "live:grid-a:0:open:1:1" } as never);
      journalState.addEntry({ id: "manual" } as never);
      const press = (id: string) => {
        host.querySelector<HTMLButtonElement>(`[data-testid="${id}"] button`)!.click();
        flushSync();
      };

      try {
        askToDelete();
        press("grid-delete-journal-save-grid-a");
        press("grid-delete-journal-ask-grid-a");
        press("grid-delete-journal-reset-grid-a");

        await vi.waitFor(() => {
          expect(localStorage.getItem(journal)).toBe("[]");
          expect(journalState.entries.map((entry) => entry.id)).toEqual(["manual"]);
        });
        expect(journalState.entries.map((entry) => entry.id), "the held fill's entry stayed").toEqual(["manual"]);
      } finally {
        await journalState.reload({ discardPending: true });
        journalState.entries = before;
        click.mockRestore();
      }
    });

    it("does not reset the journal while a restore runs (BUG-1083)", async () => {
      const journal = CONSTANTS.LOCAL_STORAGE_JOURNAL_KEY;
      saveGrid(grid("grid-a"));
      storeWaitingFill();
      localStorage.setItem(journal, "{broken");
      Object.assign(URL, { createObjectURL: () => "blob:journal", revokeObjectURL: vi.fn() });
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
      await journalState.reload({ discardPending: true });
      const press = (id: string) => {
        host.querySelector<HTMLButtonElement>(`[data-testid="${id}"] button`)!.click();
        flushSync();
      };

      try {
        askToDelete();
        press("grid-delete-journal-save-grid-a");
        press("grid-delete-journal-ask-grid-a");
        journalStorageService.beginRestore();
        press("grid-delete-journal-reset-grid-a");
        expect(localStorage.getItem(journal)).toBe("{broken");
      } finally {
        await journalStorageService.endRestore();
        localStorage.removeItem(journal);
        await journalState.reload({ discardPending: true });
        click.mockRestore();
      }
    });

    it("journals an orphaned grid's waiting fill first, then deletes it", () => {
      saveGrid({ ...grid("grid-a"), consequence_level: "send" });
      patchGridState("grid-a", { status: "closed", liveAccountId: "gone" });
      storeWaitingFill();
      const journalOrphaned = vi.fn(() =>
        localStorage.removeItem(CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY),
      );
      setGridJournalPort({ queued: () => [], journalOrphaned });

      askToDelete();

      expect(journalOrphaned).toHaveBeenCalledExactlyOnceWith("grid-a", "gone");
      expect(readGrids().some((entry) => entry.id === "grid-a")).toBe(false);
    });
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

  it("FEAT-0991: asks cancel before delete in a grid's delete question", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
    flushSync();

    const labels = [
      ...host.querySelectorAll('[data-testid="grid-delete-confirm-grid-a"] button'),
    ].map((button) => button.textContent?.trim());
    expect(labels).toEqual([translation(en, "common.cancel"), translation(en, "common.delete")]);
  });

  it("returns focus to the grid delete button when its question is cancelled", () => {
    localStorage.clear();
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="control-grid-row-grid-a"] .row-menu-trigger');
    rowButton("control-grid-row-grid-a", text("settings.automation.delete")).click();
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

  it("keeps row actions scoped to the bot whose button was pressed", async () => {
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
    vi.mocked(deleteBot).mockReturnValueOnce(true);
    confirmDelete("bot", "bot-a");
    expect(deleteBot).toHaveBeenCalledWith("bot-a");
    expect(deleteBot).not.toHaveBeenCalledWith("bot-b");
    // FEAT-0982 — the question is gone; focus is on the table around it.
    expect(host.querySelector('[data-testid="bot-delete-confirm-bot-a"]')).toBeNull();
    await Promise.resolve();
    expect(document.activeElement?.classList.contains("control-table-wrap")).toBe(true);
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
    expect(document.activeElement).toBe(host.querySelector('[data-testid="bot-row-bot-a"] .row-menu-trigger'));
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

  it("starts a new grid in the inspector, on the desk's market, with no form of its own — FEAT-0853", () => {
    localStorage.clear();
    tradeState.symbol = "ETHUSDT";
    render();
    showBotView("grids");

    button(text("settings.automation.grid.createButton")).click();
    flushSync();

    expect(mocks.startGridInDesk).toHaveBeenCalledExactlyOnceWith("ETHUSDT");
    expect(host.querySelector('[data-testid="grid-bot-editor"]')).toBeNull();
  });

  it("offers the grid start once on an empty grid list, in the section header — FEAT-0853, FEAT-1000", () => {
    localStorage.clear();
    tradeState.symbol = "BTCUSDT";
    render();
    showBotView("grids");

    const createLabel = text("settings.automation.grid.createButton");
    const creates = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (element) => element.textContent?.trim() === createLabel,
    );
    expect(creates).toHaveLength(1);
    expect(host.querySelectorAll(".empty-row button")).toHaveLength(0);
    creates[0].click();
    flushSync();

    expect(mocks.startGridInDesk).toHaveBeenCalledExactlyOnceWith("BTCUSDT");
    expect(host.querySelector('[data-testid="grid-bot-editor"]')).toBeNull();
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
    expect(details!.textContent).toContain("Guard history (2 entries)");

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

  it("groups a repeat count from 1,000 up (BUG-1074)", () => {
    localStorage.clear();
    storedRules = [storedBot("bot-1")];
    render();

    for (let i = 0; i < 1001; i++) recordBotGuard("bot-1", "slot-reserved", i * 60_000);
    alertState.guardsVersion += 1;
    flushSync();

    expect(host.querySelector('[data-testid="bot-guard-history-bot-1"] li')?.textContent).toContain("×1,001");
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

  it("names both positions of a neutral grid in the stop confirmation — FEAT-0871", async () => {
    localStorage.clear();
    paperState.reloadFromStorage();
    paperState.setEnabled(true);
    const stopAt = (op: "lt" | "gt", value: string) => ({
      kind: "compare" as const,
      left: { kind: "price" as const, field: "close" as const },
      op,
      right: { kind: "constant" as const, value },
      timeframe: "1h" as const,
    });
    saveGrid({
      ...grid("grid-a"),
      side: "neutral",
      stop_out: [stopAt("lt", "38000"), stopAt("gt", "46000")],
    });
    const position = (side: "long" | "short", positionId: string, amount: string) => ({
      positionId,
      symbol: "BTCUSDT",
      side,
      amount,
      entryPrice: "42000",
      leverage: "10",
      marginMode: "cross" as const,
      realizedPnl: "0",
      openedAt: Date.now(),
      origin: "bot" as const,
      botId: "grid-a",
      ruleId: "grid-a",
      strategyHash: "hash-1",
    });
    paperState.setPositions([position("long", "pos-long", "0.02"), position("short", "pos-short", "0.03")]);
    writeGridState("grid-a", { status: "active", startPrice: "42000" });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    const row = host.querySelector<HTMLElement>('[data-testid="control-grid-row-grid-a"]');
    expect(row, "the grid row is missing").not.toBeNull();
    const stop = [...row!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Stop",
    );
    stop!.click();
    flushSync();
    const dialog = host.querySelector<HTMLElement>('[data-testid="control-grid-stop-confirm-grid-a"]');
    expect(dialog!.textContent).toContain("LONG + SHORT");
    expect(dialog!.textContent).toContain("0.02 + 0.03 BTCUSDT");

    // FEAT-0991 — cancel comes before the action.
    expect([...dialog!.querySelectorAll("button")].map((button) => button.textContent?.trim())).toEqual([
      translation(en, "botsList.grid.stopConfirmCancel"),
      translation(en, "botsList.grid.stopConfirmExecute"),
    ]);

    // FEAT-0982 — answering "yes" removes the question; focus stays in the table.
    const execute = [...dialog!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === translation(en, "botsList.grid.stopConfirmExecute"),
    )!;
    execute.focus();
    execute.click();
    flushSync();
    await Promise.resolve();
    expect(document.activeElement?.classList.contains("control-table-wrap")).toBe(true);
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

describe("FEAT-0842 — a new bot starts in the inspector", () => {
  const createLabel = () =>
    translation(en as Record<string, unknown>, "settings.automation.editor.createButton");

  it("opens a blank draft on the traded market instead of a desk form", () => {
    tradeState.symbol = "ETHUSDT";
    render();

    button(createLabel()).click();
    flushSync();

    // The inspector owns creation now: the desk mounts no form of its own and
    // writes nothing — the bot is made on the draft's trade layer.
    expect(mocks.startNewInDesk).toHaveBeenCalledExactlyOnceWith("ETHUSDT");
    expect(mocks.createBotDraft).not.toHaveBeenCalled();
  });

  it("offers the bot start once on an empty list, in the section header — FEAT-1000", () => {
    tradeState.symbol = "BTCUSDT";
    render();

    const empty = host.querySelector(".empty-row");
    expect(empty, "the empty-list row is missing").not.toBeNull();
    expect(empty!.querySelectorAll("button")).toHaveLength(0);
    const creates = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (element) => element.textContent?.trim() === createLabel(),
    );
    expect(creates).toHaveLength(1);
    creates[0].click();
    flushSync();

    expect(mocks.startNewInDesk).toHaveBeenCalledExactlyOnceWith("BTCUSDT");
  });

  it("shows a stored grid's mark-to-market summary, and renders account_unavailable when paper is off", () => {
    localStorage.clear();
    paperState.setEnabled(true);
    saveGrid(grid("grid-eth", { name: "ETH Ladder", symbol: "ETHUSDT" }));
    render();
    showBotView("grids");

    const id = "grid-eth";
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

    expect(lineageOf("bot-1")).toBe(`from alert “${alert.name}”`);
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

describe("BUG-0975 — a live grid asks before it places orders", () => {
  const t = (key: string) => translation(en as Record<string, unknown>, key);
  const dialog = () => host.querySelector<HTMLElement>('[data-testid="live-grid-confirm"]');
  const run = () => host.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!;
  const press = (label: string) => {
    rowButton("control-grid-row-grid-live", label).click();
    flushSync();
  };

  function listLiveGrid(status: "armed" | "paused", overrides: Partial<GridDocument> = {}) {
    paperState.setEnabled(false);
    riskState.setLiveGridsEnabled(true);
    vi.spyOn(gridRuntime, "liveBook").mockImplementation(() => ({
      executingAccount: `live:${activeAccount()!.id}`,
      positions: [],
      orders: [],
      bookUnreadable: false,
    }));
    saveGrid(grid("grid-live", { consequence_level: "send", ...overrides }));
    writeGridState("grid-live", { status, openSlots: [], liveAccountId: activeAccount()!.id });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    riskState.setLiveGridsEnabled(false);
    vi.restoreAllMocks();
  });

  it("starts only after the confirmation, which names the account", async () => {
    const start = vi.spyOn(gridRuntime, "startGrid").mockResolvedValue({ ok: true });
    listLiveGrid("armed");

    press(t("botsList.grid.start"));

    expect(start).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="live-fact-account"]')?.textContent).toBe(activeAccount()!.name);
    expect(host.querySelector('[data-testid="live-fact-market"]')?.textContent).toBe("BTCUSDT");
    expect(run().textContent?.trim()).toBe(t("botsList.grid.liveAction.start.confirm"));
    run().click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("grid-live", {
      expectedAccountId: activeAccount()!.id,
      expectedGridRevision: JSON.stringify(readGrids().find((g) => g.id === "grid-live")),
    });
  });

  const armedByTrigger = {
    start_trigger: {
      kind: "compare" as const,
      left: { kind: "price" as const, field: "close" as const },
      op: "gt" as const,
      right: { kind: "constant" as const, value: "1" },
      timeframe: "1h",
    },
  };

  it("asks in the words of arming for a grid with a start trigger", async () => {
    const start = vi.spyOn(gridRuntime, "startGrid").mockResolvedValue({ ok: true });
    listLiveGrid("armed", armedByTrigger);

    press(t("botsList.grid.arm"));

    expect(run().textContent?.trim()).toBe(t("botsList.grid.liveAction.arm.confirm"));
    expect(host.querySelector('[data-testid="live-fact-market"]')?.textContent).toBe("BTCUSDT");
    run().click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith("grid-live", {
      expectedAccountId: activeAccount()!.id,
      expectedGridRevision: JSON.stringify(readGrids().find((g) => g.id === "grid-live")),
    });
  });

  it("FEAT-0991: names the grid and the live account on its start button", () => {
    listLiveGrid("armed");

    const start = rowButton("control-grid-row-grid-live", t("botsList.grid.start"));
    const label = start.getAttribute("aria-label") ?? "";
    const name = host.querySelector('[data-testid="grid-select-grid-live"]')!.textContent!.trim();
    expect(label).toContain(t("botsList.grid.start"));
    expect(label).toContain(name);
    expect(label).toContain(en.dashboard.controlCenter.liveBadge);
    expect(label).not.toContain(en.dashboard.controlCenter.paperBadge);
  });

  it("FEAT-0991: names an armed live grid with its own verb", () => {
    listLiveGrid("armed", armedByTrigger);

    const arm = rowButton("control-grid-row-grid-live", t("botsList.grid.arm"));
    const name = host.querySelector('[data-testid="grid-select-grid-live"]')!.textContent!.trim();
    expect(arm.getAttribute("aria-label")).toBe(
      t("botsList.grid.armNamedMode").replace("{name}", name).replace("{mode}", en.dashboard.controlCenter.liveBadge),
    );
  });

  it("FEAT-0991: names a paper grid with the paper badge, not the live one", () => {
    paperState.setEnabled(true);
    try {
      saveGrid(grid("grid-paper"));
      writeGridState("grid-paper", { status: "armed", openSlots: [] });
      alertState.gridsVersion += 1;
      render();
      showBotView("grids");

      const label =
        rowButton("control-grid-row-grid-paper", t("botsList.grid.start")).getAttribute("aria-label") ?? "";
      expect(label).toContain(en.dashboard.controlCenter.paperBadge);
      expect(label).not.toContain(en.dashboard.controlCenter.liveBadge);
    } finally {
      paperState.setEnabled(false);
    }
  });

  it("runs once however often the answer is pressed", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const start = vi
      .spyOn(gridRuntime, "startGrid")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    press(t("botsList.grid.start"));

    run().click();
    run().click();
    flushSync();
    run().click();

    expect(start).toHaveBeenCalledTimes(1);
    // FEAT-0982 — the row says it is busy and stays reachable by keyboard.
    const row = rowButton("control-grid-row-grid-live", t("botsList.grid.start"));
    expect(row.disabled).toBe(false);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("aria-busy")).toBe("true");
    // The ⋯ menu's entries say the same, and stay reachable.
    const remove = host.querySelector<HTMLButtonElement>('[data-testid="grid-delete-grid-live"]')!;
    expect(remove.disabled).toBe(false);
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(remove.getAttribute("aria-busy")).toBe("true");
    // As a real start does: the grid runs, so its Start button is gone.
    writeGridState("grid-live", { status: "active", openSlots: [], liveAccountId: activeAccount()!.id });
    alertState.gridsVersion += 1;
    finish({ ok: true });
    await vi.waitFor(() => expect(dialog()).toBeNull());
    // FEAT-0982 — focus lands on the grid's row, not on the page.
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(host.querySelector('[data-testid="grid-select-grid-live"]')),
    );
    expect(row.isConnected).toBe(false);
  });

  it("shows on the row a refusal that arrives after the account was left", async () => {
    let finish: (result: { ok: false; reason: string }) => void = () => {};
    vi.spyOn(gridRuntime, "startGrid").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    run().click();
    paperState.setEnabled(true);
    flushSync();
    paperState.setEnabled(false);
    flushSync();
    expect(dialog()).toBeNull();

    finish({ ok: false, reason: "liquidation-unconfirmed:no-price-stop" });

    await vi.waitFor(() =>
      expect(host.textContent).toContain(t("botsList.grid.refusal.liquidationUnconfirmed")),
    );
    // The named risk and its way on survive the withdrawn dialog.
    expect(host.querySelector('[data-testid="control-grid-start-anyway-grid-live"]')).not.toBeNull();
  });

  it("resumes only after the confirmation", async () => {
    const resume = vi.spyOn(gridRuntime, "resumeGrid").mockResolvedValue({ ok: true });
    listLiveGrid("paused");

    press(t("botsList.resume"));

    expect(resume).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="live-fact-market"]')?.textContent).toBe("BTCUSDT");
    run().click();
    await vi.waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume).toHaveBeenCalledWith("grid-live", {
      expectedAccountId: activeAccount()!.id,
      expectedGridRevision: JSON.stringify(readGrids().find((g) => g.id === "grid-live")),
    });
  });

  it("closes on Escape without starting and returns the focus", async () => {
    const start = vi.spyOn(gridRuntime, "startGrid").mockResolvedValue({ ok: true });
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    (document.activeElement as HTMLElement).dispatchEvent(escape);

    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(escape.defaultPrevented).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent?.trim()).toBe(t("botsList.grid.start"));
  });

  it("withdraws the question once the executing account is left", () => {
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    expect(dialog()).not.toBeNull();

    paperState.setEnabled(true);
    flushSync();
    paperState.setEnabled(false);
    flushSync();

    expect(dialog()).toBeNull();
  });

  it("keeps a refusal on screen when the run left the grid running", async () => {
    vi.spyOn(gridRuntime, "resumeGrid").mockImplementation(async () => {
      writeGridState("grid-live", { status: "active", openSlots: [], liveAccountId: activeAccount()!.id });
      return { ok: false, reason: "start-failed" };
    });
    listLiveGrid("paused");
    press(t("botsList.resume"));

    run().click();

    await vi.waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(`Attempt 1: ${t("botsList.grid.refusal.internal")}`),
    );
  });

  it("withdraws the question once the grid is edited", () => {
    const start = vi.spyOn(gridRuntime, "startGrid").mockResolvedValue({ ok: true });
    listLiveGrid("armed");
    press(t("botsList.grid.start"));

    saveGrid(grid("grid-live", { consequence_level: "send", name: "Edited" }));
    alertState.gridsVersion += 1;
    flushSync();

    expect(dialog()).toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("never lets the search hide an open question", () => {
    paperState.setEnabled(false);
    riskState.setLiveGridsEnabled(true);
    vi.spyOn(gridRuntime, "liveBook").mockImplementation(() => ({
      executingAccount: `live:${activeAccount()!.id}`,
      positions: [],
      orders: [],
      bookUnreadable: false,
    }));
    saveGrid(grid("grid-live", { consequence_level: "send" }));
    writeGridState("grid-live", { status: "armed", openSlots: [], liveAccountId: activeAccount()!.id });
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");
    press(t("botsList.grid.start"));

    botsTabHost.query = "nothing matches this";
    flushSync();
    try {
      expect(dialog()).not.toBeNull();
    } finally {
      botsTabHost.query = "";
    }
  });

  it("counts what the search hides", () => {
    saveGrid(grid("grid-a", { name: "Alpha" }));
    saveGrid(grid("grid-b", { name: "Beta" }));
    alertState.gridsVersion += 1;
    render();
    showBotView("grids");

    botsTabHost.query = "beta";
    flushSync();
    try {
      expect(host.querySelector('[data-testid="grids-shown"]')?.textContent?.trim()).toBe("1 of 2");
      expect(host.querySelector('[data-testid="control-grid-row-grid-a"]')).toBeNull();
    } finally {
      botsTabHost.query = "";
    }
  });

  it("says on the row whether a grid is live or paper", () => {
    saveGrid(grid("grid-a"));
    listLiveGrid("armed");

    const mode = (id: string) => host.querySelector(`[data-testid="control-grid-mode-${id}"]`)?.textContent?.trim();
    expect(mode("grid-live")).toBe(t("botsList.grid.mode.live"));
    expect(mode("grid-a")).toBe(t("botsList.grid.mode.paper"));
  });

  it("names the grid direction in the narrow-layout line under the name", () => {
    saveGrid(grid("grid-a"));
    render();
    showBotView("grids");

    const row = host.querySelector<HTMLElement>('[data-testid="control-grid-row-grid-a"]');
    expect(row).not.toBeNull();
    const narrow = row!.querySelector(".col-narrow.grid-spacing-label");
    expect(narrow).not.toBeNull();
    expect(narrow!.textContent).toContain(t("settings.automation.grid.sideLong"));
  });

  it("withdraws an open question when live grids are switched off or the account changes", () => {
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    expect(dialog()).not.toBeNull();
    riskState.setLiveGridsEnabled(false);
    flushSync();
    expect(dialog()).toBeNull();

    riskState.setLiveGridsEnabled(true);
    flushSync();
    press(t("botsList.grid.start"));
    expect(dialog()).not.toBeNull();
    const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
    try {
      const other = settingsState.addAccount("bitunix");
      settingsState.activeAccountId = other.id;
      alertState.gridsVersion += 1;
      flushSync();
      expect(dialog()).toBeNull();
    } finally {
      settingsState.accounts = before.accounts;
      settingsState.activeAccountId = before.id;
      alertState.gridsVersion += 1;
      flushSync();
    }
  });

  it("carries a risk offer accepted on the row into the first live confirmation", async () => {
    let finish: (result: { ok: false; reason: string }) => void = () => {};
    const start = vi
      .spyOn(gridRuntime, "startGrid")
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    run().click();
    paperState.setEnabled(true);
    flushSync();
    paperState.setEnabled(false);
    flushSync();
    expect(dialog()).toBeNull();
    finish({ ok: false, reason: "liquidation-unconfirmed:no-price-stop" });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="control-grid-start-anyway-grid-live"]')).not.toBeNull(),
    );

    start.mockResolvedValueOnce({ ok: true });
    host.querySelector<HTMLButtonElement>('[data-testid="control-grid-start-anyway-grid-live"]')!.click();
    flushSync();
    expect(dialog()).not.toBeNull();
    expect(dialog()!.querySelector('[data-testid="live-grid-risks"]')).not.toBeNull();
    run().click();

    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(
      "grid-live",
      expect.objectContaining({
        confirmLiquidationRisk: true,
        acceptedRisks: expect.any(Array),
        expectedAccountId: activeAccount()!.id,
      }),
    );
  });

  it("keeps a late refusal when the grid is edited while the live start runs", async () => {
    let finish: (result: { ok: false; reason: string }) => void = () => {};
    vi.spyOn(gridRuntime, "startGrid").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    press(t("botsList.grid.start"));
    run().click();
    flushSync();
    saveGrid(grid("grid-live", { consequence_level: "send", name: "Edited while running" }));
    alertState.gridsVersion += 1;
    flushSync();

    finish({ ok: false, reason: "grid-changed" });

    await vi.waitFor(() =>
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(`Attempt 1: ${t("botsList.grid.refusal.changed")}`),
    );
    expect(dialog()).not.toBeNull();
    host.querySelector<HTMLButtonElement>('button[id^="live-grid-cancel-"]')!.click();
    flushSync();
    expect(dialog()).toBeNull();
    expect(host.textContent).toContain(t("botsList.grid.refusal.changed"));
  });

  it("opens no Run live question while a live start is running", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const start = vi
      .spyOn(gridRuntime, "startGrid")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    flushSync();
    press(t("botsList.grid.start"));
    run().click();
    flushSync();
    expect(start).toHaveBeenCalledTimes(1);

    rowButton("control-grid-row-grid-a", t("botsList.grid.runLive.action")).click();
    flushSync();

    expect(host.querySelectorAll('[data-testid="live-grid-confirm"]')).toHaveLength(1);
    expect(
      host.querySelector('[data-testid="live-grid-confirm"]')?.closest("tr")?.previousElementSibling?.getAttribute("data-testid"),
    ).toBe("control-grid-row-grid-live");
    finish({ ok: true });
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("BUG-1034: a starting Run live copy silences its own hint only, until it is done", async () => {
    let finish: () => void = () => {};
    vi.spyOn(gridRuntime, "startGrid").mockImplementation((_id, options) => {
      const copy = options!.unsavedGrid!;
      saveGrid(copy);
      writeGridState(copy.id, { status: "active", openSlots: [], liveAccountId: activeAccount()!.id });
      return new Promise((resolve) => (finish = () => resolve({ ok: true })));
    });
    listLiveGrid("armed", { leverage: "2" });
    writeGridState("grid-live", { status: "active", openSlots: [], liveAccountId: activeAccount()!.id });
    saveGrid(grid("grid-a", { leverage: "2" }));
    alertState.gridsVersion += 1;
    flushSync();
    const hint = (id: string) => host.querySelector(`[data-testid="control-grid-placement-${id}"]`);

    rowButton("control-grid-row-grid-a", t("botsList.grid.runLive.action")).click();
    flushSync();
    run().click();
    flushSync();
    const copyId = readGrids().find((entry) => !["grid-a", "grid-live"].includes(entry.id))!.id;
    alertState.gridsVersion += 1;
    flushSync();

    expect(host.querySelector(`[data-testid="control-grid-row-${copyId}"]`)).not.toBeNull();
    expect(hint(copyId)).toBeNull();
    expect(hint("grid-live")).not.toBeNull();

    finish();
    await vi.waitFor(() => expect(hint(copyId)).not.toBeNull());
  });

  it("opens no second live question while a Run live copy is starting", async () => {
    let finish: (result: { ok: true }) => void = () => {};
    const start = vi
      .spyOn(gridRuntime, "startGrid")
      .mockReturnValue(new Promise((resolve) => (finish = resolve)));
    listLiveGrid("armed");
    saveGrid(grid("grid-a"));
    alertState.gridsVersion += 1;
    flushSync();

    rowButton("control-grid-row-grid-a", t("botsList.grid.runLive.action")).click();
    flushSync();
    run().click();
    flushSync();
    expect(start).toHaveBeenCalledTimes(1);

    rowButton("control-grid-row-grid-live", t("botsList.grid.start")).click();
    flushSync();

    expect(host.querySelectorAll('[data-testid="live-grid-confirm"]')).toHaveLength(1);
    expect(
      host.querySelector('[data-testid="live-grid-confirm"]')?.closest("tr")?.previousElementSibling?.getAttribute("data-testid"),
    ).toBe("control-grid-row-grid-a");
    finish({ ok: true });
    await vi.waitFor(() => expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull());
  });
});

describe("BUG-1031 — a grid that never ran, with paper trading off", () => {
  const stateRow = () => host.querySelector('[data-testid="control-grid-state-grid-idle"]')?.textContent?.trim();
  const remove = () => host.querySelector<HTMLButtonElement>('[data-testid="grid-delete-grid-idle"]');

  function list(status?: "active") {
    localStorage.clear();
    paperState.setEnabled(false);
    saveGrid(grid("grid-idle", { name: "Idle Ladder" }));
    if (status) writeGridState("grid-idle", { status });
    render();
    showBotView("grids");
  }

  it("can be deleted, and offers no start", () => {
    list();
    expect(stateRow()).toBe(en.botsList.state.account_unavailable);
    const row = host.querySelector('[data-testid="control-grid-row-grid-idle"]')!;
    expect(row.textContent).not.toContain(en.botsList.grid.start);

    remove()!.click();
    flushSync();
    const confirm = host.querySelectorAll<HTMLButtonElement>('[data-testid="grid-delete-confirm-grid-idle"] button');
    confirm[1].click();
    flushSync();

    expect(readGrids()).toEqual([]);
  });

  it("offers no delete once it was started", () => {
    list("active");

    expect(remove()).toBeNull();
  });
});
