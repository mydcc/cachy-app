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

import { migrateAccounts } from "../stores/settings/accounts";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as HotkeyModule from "./hotkeyService"; // Import as module to access exported function
import { settingsState, type Settings } from "../stores/settings.svelte";
import { tradeState } from "../stores/trade.svelte";
import { uiState } from "../stores/ui.svelte";
import { WindowBase } from "../lib/windows/WindowBase.svelte";
import { windowManager } from "../lib/windows/WindowManager.svelte";
import { windowSwitcherState } from "../stores/windowSwitcher.svelte";
import EmptyStub from "../tests/helpers/EmptyStub.svelte";

// Mock dependencies
vi.mock("../stores/settings.svelte", () => ({
  settingsState: {
    hotkeyMode: "mode1",
    customHotkeys: {},
    update: vi.fn((fn: (s: Settings) => Partial<Settings>) => Object.assign(settingsState, fn(settingsState as Settings))),
  },
}));

vi.mock("../stores/trade.svelte", () => ({
  tradeState: {
    targets: [],
    // Mock other needed props
    update: vi.fn(),
    set: vi.fn(),
  },
}));

vi.mock("../stores/ui.svelte", () => {
  return {
    uiState: {
      showSettingsModal: false,
      settingsTab: "general",
      toggleJournalModal: vi.fn(),
      toggleSettingsModal: vi.fn(),
      toggleChangelogModal: vi.fn(),
      // Add other methods used in hotkeyService
    },
  };
});

// Mock document for focus management
const mockElement = {
  focus: vi.fn(),
  select: vi.fn(),
  click: vi.fn(),
  tagName: "DIV",
  getAttribute: vi.fn(),
};

global.document.getElementById = vi.fn().mockReturnValue(mockElement);
// @ts-expect-error - activeElement is readonly in TS lib but writable in JSDOM/Tests usually
Object.defineProperty(global.document, "activeElement", {
  value: document.body,
  writable: true,
});

describe("HotkeyService", () => {
  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks();

    // Reset stores to default state
    // Reset stores to default state
    Object.assign(settingsState, {
      hotkeyMode: "mode1", // Default to Direct Mode for testing
      apiProvider: "bitunix",
      autoUpdatePriceInput: true,
      showSidebars: true,
      showTechnicals: true,
      showIndicatorParams: false,
      useUtcDateParsing: false, // Added missing prop
      debugMode: false, // Added missing prop
      hideUnfilledOrders: false,
      positionViewMode: "detailed",
      pnlViewMode: "value",
      isPro: true,
      feePreference: "maker",
      favoriteTimeframes: [],
      favoriteSymbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
      syncRsiTimeframe: true,
      imgbbApiKey: "",
      imgbbExpiration: 0,
      ...migrateAccounts({ apiKeys: {
        bitunix: { key: "", secret: "" },
        bitget: { key: "", secret: "", passphrase: "" },
      } }),
      enableSidePanel: true,
      sidePanelMode: "chat",
      sidePanelLayout: "standard", // Fixed: Added missing property
      chatStyle: "minimal",
      customSystemPrompt: "",
      panelState: { width: 400, height: 600, x: 20, y: 20 },
      aiProvider: "gemini",
      openaiApiKey: "",
      openaiModel: "gpt-4o",
      geminiApiKey: "",
      geminiModel: "gemini-2.0-flash",
      anthropicApiKey: "",
      anthropicModel: "claude-3-5-sonnet-20240620",
      disclaimerAccepted: true,
      customHotkeys: {},
      showSpinButtons: "hover",
      syncFavorites: true,
      confirmTradeDeletion: true,
      confirmBulkDeletion: true,
      aiConfirmActions: true,
      aiTradeHistoryLimit: 50,
      forceEnglishTechnicalTerms: false,
      enableGlassmorphism: true,
      maxPrivateNotes: 50,
      aiConfirmClear: true,
      panelIsExpanded: false,
      isDeepDiveUnlocked: false,
      fontFamily: "Inter", // Added missing prop
    });

    Object.assign(tradeState, {
      // Minimal required mock properties for tradeState
      targets: [],
      riskPercentage: 1,
      leverage: 10,
      tradeType: "long",
      symbol: "BTCUSDT",
      accountSize: 1000,
      entryPrice: null,
      stopLossPrice: null,
      fees: 0.1,
      exitFees: 0.1,
      feeMode: "maker_taker",
      atrValue: null,
      atrMultiplier: "1.5",
      useAtrSl: true,
      atrMode: "auto",
      atrTimeframe: "1h",
      analysisTimeframe: "1h",
      tradeNotes: "",
      tags: [],
      isPositionSizeLocked: false,
      lockedPositionSize: null,
      isRiskAmountLocked: false,
      riskAmount: null,
      journalSearchQuery: "",
      journalFilterStatus: "all",
      currentTradeData: null,
      remoteLeverage: undefined,
      remoteMarginMode: undefined,
      remoteMakerFee: undefined,
      remoteTakerFee: undefined,
    });

    Object.assign(uiState, {
      showSettingsModal: false,
      currentTheme: "dark",
      showJournalModal: false,
      showChangelogModal: false,
      showGuideModal: false,
      showPrivacyModal: false,
      showWhitepaperModal: false,
      showCopyFeedback: false,
      showSaveFeedback: false,
      errorMessage: "",
      showErrorMessage: false,
      isPriceFetching: false,
      settingsTab: "general",
      symbolSuggestions: [],
      showSymbolSuggestions: false,
      isLoading: false,
      loadingMessage: "",
      syncProgress: null,
      isAtrFetching: false,
      tooltip: {
        visible: false,
        type: null,
        data: null,
        x: 0,
        y: 0,
      },
    });

    // hotkeyService doesn't have an init(), it's likely initialized in App or Layout
    // We test handleGlobalKeydown directly
  });

  it("should ignore hotkeys when a text field is focused", () => {
    // A real field, with `isContentEditable` as a browser reports it (`false`).
    // A hand-made object leaves it `undefined`, which made this test pass while
    // the guard ANDed the tag check away — see BUG-0955.
    const inputElement = document.createElement("input");
    Object.defineProperty(inputElement, "isContentEditable", { value: false });
    document.body.appendChild(inputElement);
    // @ts-expect-error -- document.activeElement is readonly; assigned directly to simulate focus
    global.document.activeElement = inputElement;

    const event = new KeyboardEvent("keydown", { key: "t" });
    const preventDefaultSpy = vi.spyOn(event, "preventDefault");

    HotkeyModule.handleGlobalKeydown(event);

    expect(preventDefaultSpy).not.toHaveBeenCalled();
    expect(document.getElementById).not.toHaveBeenCalled();
    inputElement.remove();
  });

  it("should ignore hotkeys inside a contenteditable host", () => {
    const host = document.createElement("div");
    Object.defineProperty(host, "isContentEditable", { value: true });
    document.body.appendChild(host);
    // @ts-expect-error -- document.activeElement is readonly; assigned directly to simulate focus
    global.document.activeElement = host;

    const event = new KeyboardEvent("keydown", { key: "t" });
    const preventDefaultSpy = vi.spyOn(event, "preventDefault");

    HotkeyModule.handleGlobalKeydown(event);

    expect(preventDefaultSpy).not.toHaveBeenCalled();
    host.remove();
  });

  it("should handle Direct Mode (Mode 1) hotkeys", () => {
    settingsState.hotkeyMode = "mode1";
    // @ts-expect-error -- document.activeElement is readonly; assigned directly to simulate focus
    global.document.activeElement = document.body;

    const event = new KeyboardEvent("keydown", { key: "e" });
    const preventDefaultSpy = vi.spyOn(event, "preventDefault");

    HotkeyModule.handleGlobalKeydown(event);

    expect(preventDefaultSpy).toHaveBeenCalled();
    expect(document.getElementById).toHaveBeenCalledWith("entry-price-input");
    expect(mockElement.focus).toHaveBeenCalled();
  });

  it("should handle Safety Mode (Mode 2) hotkeys", () => {
    settingsState.hotkeyMode = "mode2";
    // @ts-expect-error -- document.activeElement is readonly; assigned directly to simulate focus
    global.document.activeElement = document.body;

    // Press 'E' without Alt -> Should do nothing
    const event1 = new KeyboardEvent("keydown", { key: "e", altKey: false });
    HotkeyModule.handleGlobalKeydown(event1);
    expect(mockElement.focus).not.toHaveBeenCalled();

    // Press 'Alt + E' -> Should focus
    const event2 = new KeyboardEvent("keydown", { key: "e", altKey: true });
    const preventDefaultSpy = vi.spyOn(event2, "preventDefault");

    HotkeyModule.handleGlobalKeydown(event2);

    expect(preventDefaultSpy).toHaveBeenCalled();
    expect(document.getElementById).toHaveBeenCalledWith("entry-price-input");
    expect(mockElement.focus).toHaveBeenCalled();
  });
});

describe("FEAT-0737 window switcher hotkey", () => {
  it("registers the action and maps it in the safety and hybrid modes", () => {
    const action = HotkeyModule.HOTKEY_ACTIONS.find(
      (candidate) => candidate.id === "WINDOW_SWITCHER",
    );

    expect(action).toBeDefined();
    expect(action?.defaultKey).toBe("Alt+W");
    expect(action?.category).toBe("UI & Navigation");
    expect(action?.labelKey).toBe(
      "settings.hotkeys.action.windowSwitcher",
    );

    expect(HotkeyModule.MODE2_MAP.WINDOW_SWITCHER).toBe("Alt+W");
    expect(HotkeyModule.MODE3_MAP.WINDOW_SWITCHER).toBe("Alt+W");
    expect(HotkeyModule.MODE1_MAP.WINDOW_SWITCHER).toBeUndefined();
  });
});

class SwitcherWindow extends WindowBase {
  constructor(id: string, windowType: "chart" | "modal") {
    super({ id, title: id, windowType });
  }

  get component() {
    return EmptyStub;
  }
}

function openSwitcherWindow(
  id: string,
  windowType: "chart" | "modal" = "chart",
): SwitcherWindow {
  const win = new SwitcherWindow(id, windowType);
  windowManager.open(win);
  return win;
}

function pressAlt(
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    altKey: true,
    ...init,
  });
  HotkeyModule.handleGlobalKeydown(event);
  return event;
}

describe("FEAT-0737 switcher hotkey behaviour", () => {
  beforeEach(() => {
    windowSwitcherState.close();
    localStorage.clear();
    // @ts-expect-error -- document.activeElement is readonly; the handler
    // only needs to see a non-input element.
    global.document.activeElement = document.body;
  });

  afterEach(() => {
    windowSwitcherState.close();
    settingsState.hotkeyMode = "mode2";
    settingsState.customHotkeys = {};
    for (const win of [...windowManager.windows]) {
      windowManager.close(win.id);
    }
    localStorage.clear();
  });

  it("opens on Alt+W in safety and hybrid modes", () => {
    openSwitcherWindow("hotkey-a");

    settingsState.hotkeyMode = "mode2";
    pressAlt("w");
    expect(windowSwitcherState.isOpen).toBe(true);

    windowSwitcherState.close();
    settingsState.hotkeyMode = "mode3";
    pressAlt("w");
    expect(windowSwitcherState.isOpen).toBe(true);
  });

  it("does not bind Alt+W in direct mode", () => {
    openSwitcherWindow("hotkey-a");
    settingsState.hotkeyMode = "mode1";

    pressAlt("w");

    expect(windowSwitcherState.isOpen).toBe(false);
  });

  it("honours a custom binding", () => {
    openSwitcherWindow("hotkey-a");
    settingsState.hotkeyMode = "custom";
    settingsState.customHotkeys = { WINDOW_SWITCHER: "Alt+Q" };

    pressAlt("w");
    expect(windowSwitcherState.isOpen).toBe(false);

    pressAlt("q");
    expect(windowSwitcherState.isOpen).toBe(true);
  });

  it("does not open while a modal window is present", () => {
    openSwitcherWindow("hotkey-a");
    openSwitcherWindow("hotkey-modal", "modal");
    settingsState.hotkeyMode = "mode2";

    pressAlt("w");

    expect(windowSwitcherState.isOpen).toBe(false);
  });

  it("does not open with no switchable windows", () => {
    settingsState.hotkeyMode = "mode2";

    pressAlt("w");

    expect(windowSwitcherState.isOpen).toBe(false);
  });

  it("ignores auto-repeat", () => {
    openSwitcherWindow("hotkey-a");
    settingsState.hotkeyMode = "mode2";

    pressAlt("w", { repeat: true });

    expect(windowSwitcherState.isOpen).toBe(false);
  });
});
