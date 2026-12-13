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

import { settingsState } from "../stores/settings.svelte";
import { tradeState } from "../stores/trade.svelte";
import { favoritesState } from "../stores/favorites.svelte";
import { uiState } from "../stores/ui.svelte";
import { app } from "./app";
import { windowManager } from "../lib/windows/WindowManager.svelte";
import { getWindowSwitcherEntries } from "../lib/windows/windowSwitcher";
import { windowSwitcherState } from "../stores/windowSwitcher.svelte";
import { SymbolPickerWindow } from "../lib/windows/implementations/SymbolPickerWindow.svelte";
import { CONSTANTS } from "../lib/constants";
import type { TranslationKey } from "../locales/schema";

// --- Types & Constants ---

export type HotkeyCategory =
  | "Favorites"
  | "Trade Setup"
  | "UI & Navigation"
  | "Market Data"
  | "System";

export const HOTKEY_CATEGORY_KEYS: Record<HotkeyCategory, TranslationKey> = {
  Favorites: "settings.hotkeys.category.favorites",
  "Trade Setup": "settings.hotkeys.category.tradeSetup",
  "UI & Navigation": "settings.hotkeys.category.uiNavigation",
  "Market Data": "settings.hotkeys.category.marketData",
  System: "settings.hotkeys.category.system",
};

export interface HotkeyAction {
  id: string;
  labelKey: TranslationKey;
  category: HotkeyCategory;
  defaultKey: string; // Used as default for Custom mode
  /** Ignore auto-repeat while the key is held (e.g. a toggle overlay). */
  ignoreRepeat?: boolean;
  action: () => void;
}

// Define IDs for elements we need to focus
const IDs = {
  ENTRY_PRICE: "entry-price-input",
  STOP_LOSS: "stop-loss-price-input",
  SYMBOL: "symbol-input",
  TP_PRICE_PREFIX: "tp-price-",
  TP_ADD_BTN: "add-tp-btn",
};

// --- Helper Functions ---

/**
 * True while the keystroke belongs to a field, so typing never acts.
 *
 * Both halves are needed and neither may be ANDed away: a form field is not
 * `contenteditable` (browsers report `false` there), and a rich-text host is
 * not an `input`. The old conjunction asked for both at once, which was never
 * true in a browser, so every direct-mode binding fired while the trader typed.
 */
function isInputActive(): boolean {
  const activeElement = document.activeElement as HTMLElement | null;
  if (!activeElement) return false;
  const tagName = activeElement.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea" || tagName === "select") return true;
  return activeElement.isContentEditable === true;
}

function focusElement(id: string) {
  const el = document.getElementById(id);
  if (el) {
    el.focus();
    if (el instanceof HTMLInputElement) {
      el.select();
    }
  }
}

function loadFavorite(index: number) {
  // 1-based index
  const favorites = favoritesState.items;
  if (favorites.length >= index) {
    const symbol = favorites[index - 1];
    if (symbol) {
      app.selectSymbolSuggestion(symbol);
    }
  }
}

function cycleTakeProfitFocus(reverse: boolean = false) {
  const state = tradeState;
  const targets = state.targets;
  const count = targets.length;

  if (count === 0) return;

  const activeElement = document.activeElement;
  let currentIndex = -1;

  if (activeElement && activeElement.id.startsWith(IDs.TP_PRICE_PREFIX)) {
    currentIndex = parseInt(
      activeElement.id.replace(IDs.TP_PRICE_PREFIX, ""),
      10,
    );
  }

  let nextIndex;
  if (currentIndex === -1) {
    nextIndex = reverse ? count - 1 : 0;
  } else {
    if (reverse) {
      nextIndex = currentIndex - 1;
      if (nextIndex < 0) nextIndex = count - 1;
    } else {
      nextIndex = currentIndex + 1;
      if (nextIndex >= count) nextIndex = 0;
    }
  }
  focusElement(`${IDs.TP_PRICE_PREFIX}${nextIndex}`);
}

function removeLastTakeProfit() {
  const state = tradeState;
  if (state.targets.length > 0) {
    const newTargets = state.targets.slice(0, -1);
    tradeState.update((s) => ({ ...s, targets: newTargets }));
    app.adjustTpPercentages(null);
  }
}

// --- Action Definitions ---

export const HOTKEY_ACTIONS: HotkeyAction[] = [
  // --- Favorites ---
  {
    id: "FAV_1",
    labelKey: "settings.hotkeys.action.fav1",
    category: "Favorites",
    defaultKey: "Alt+1",
    action: () => loadFavorite(1),
  },
  {
    id: "FAV_2",
    labelKey: "settings.hotkeys.action.fav2",
    category: "Favorites",
    defaultKey: "Alt+2",
    action: () => loadFavorite(2),
  },
  {
    id: "FAV_3",
    labelKey: "settings.hotkeys.action.fav3",
    category: "Favorites",
    defaultKey: "Alt+3",
    action: () => loadFavorite(3),
  },
  {
    id: "FAV_4",
    labelKey: "settings.hotkeys.action.fav4",
    category: "Favorites",
    defaultKey: "Alt+4",
    action: () => loadFavorite(4),
  },

  // --- Trade Setup ---
  {
    id: "FOCUS_ENTRY",
    labelKey: "settings.hotkeys.action.focusEntry",
    category: "Trade Setup",
    defaultKey: "Alt+E",
    action: () => focusElement(IDs.ENTRY_PRICE),
  },
  {
    id: "FOCUS_SL",
    labelKey: "settings.hotkeys.action.focusSl",
    category: "Trade Setup",
    defaultKey: "Alt+O",
    action: () => focusElement(IDs.STOP_LOSS),
  },
  {
    id: "FOCUS_TP_NEXT",
    labelKey: "settings.hotkeys.action.focusNextTp",
    category: "Trade Setup",
    defaultKey: "Alt+T",
    action: () => cycleTakeProfitFocus(false),
  },
  {
    id: "FOCUS_TP_PREV",
    labelKey: "settings.hotkeys.action.focusPrevTp",
    category: "Trade Setup",
    defaultKey: "Alt+Shift+T",
    action: () => cycleTakeProfitFocus(true),
  },
  {
    id: "ADD_TP",
    labelKey: "settings.hotkeys.action.addTp",
    category: "Trade Setup",
    defaultKey: "Alt+Plus",
    action: () => app.addTakeProfitRow(),
  },
  {
    id: "REMOVE_TP",
    labelKey: "settings.hotkeys.action.removeTp",
    category: "Trade Setup",
    defaultKey: "Alt+Minus",
    action: () => removeLastTakeProfit(),
  },
  {
    id: "SET_LONG",
    labelKey: "settings.hotkeys.action.setLong",
    category: "Trade Setup",
    defaultKey: "Alt+L",
    action: () =>
      tradeState.update((s) => ({
        ...s,
        tradeType: CONSTANTS.TRADE_TYPE_LONG,
      })),
  },
  {
    id: "SET_SHORT",
    labelKey: "settings.hotkeys.action.setShort",
    category: "Trade Setup",
    defaultKey: "Alt+S",
    action: () =>
      tradeState.update((s) => ({
        ...s,
        tradeType: CONSTANTS.TRADE_TYPE_SHORT,
      })),
  },
  {
    id: "RESET_INPUTS",
    labelKey: "settings.hotkeys.action.resetInputs",
    category: "Trade Setup",
    defaultKey: "Alt+R",
    action: () => tradeState.resetInputs(true),
  },

  // --- UI & Navigation ---
  {
    id: "OPEN_JOURNAL",
    labelKey: "settings.hotkeys.action.toggleJournal",
    category: "UI & Navigation",
    defaultKey: "Alt+J",
    action: () => uiState.toggleJournalModal(true),
  },
  {
    id: "TOGGLE_SETTINGS",
    labelKey: "settings.hotkeys.action.openSettings",
    category: "UI & Navigation",
    defaultKey: "Alt+,",
    action: () => uiState.toggleSettingsModal(true),
  },
  {
    id: "TOGGLE_SIDEBAR",
    labelKey: "settings.hotkeys.action.toggleSidebars",
    category: "UI & Navigation",
    defaultKey: "Alt+B",
    action: () => {
      settingsState.showSidebars = !settingsState.showSidebars;
    },
  },
  {
    id: "TOGGLE_TECHNICALS",
    labelKey: "settings.hotkeys.action.toggleTechnicals",
    category: "UI & Navigation",
    defaultKey: "Alt+K",
    action: () => {
      settingsState.showTechnicals = !settingsState.showTechnicals;
    },
  },

  // --- Market Data ---
  {
    id: "FETCH_PRICE",
    labelKey: "settings.hotkeys.action.fetchPrice",
    category: "Market Data",
    defaultKey: "Alt+P",
    action: () => app.handleFetchPrice(),
  },
  {
    id: "TOGGLE_SYMBOL_PICKER",
    labelKey: "settings.hotkeys.action.openSymbolPicker",
    category: "UI & Navigation",
    defaultKey: "Alt+F",
    action: () => windowManager.open(new SymbolPickerWindow()),
  },
  {
    id: "TOGGLE_ASSISTANT",
    labelKey: "settings.hotkeys.action.toggleAssistant",
    category: "UI & Navigation",
    defaultKey: "Alt+A",
    action: () => uiState.toggleAssistant(true),
  },
  {
    id: "WINDOW_SWITCHER",
    labelKey: "settings.hotkeys.action.windowSwitcher",
    category: "UI & Navigation",
    defaultKey: "Alt+W",
    ignoreRepeat: true,
    action: () => {
      // Do not open an empty overlay when every open window is a blocking
      // modal/dialog. `getWindowSwitcherEntries` is the same filter the
      // overlay uses, so the two cannot disagree. A blocking window also
      // means switching behind it would look like a no-op, so the hotkey
      // stays closed until the task is dismissed.
      const windows = windowManager.windows;
      const hasBlockingWindow = windows.some(
        (win) => win.windowType === "modal" || win.windowType === "dialog",
      );
      if (
        !hasBlockingWindow &&
        getWindowSwitcherEntries(windows).length > 0
      ) {
        windowSwitcherState.open();
      }
    },
  },
];

// --- Legacy Mode Maps ---

export const MODE1_MAP: Record<string, string> = {
  // Direct Mode
  FAV_1: "1",
  FAV_2: "2",
  FAV_3: "3",
  FAV_4: "4",
  FOCUS_TP_NEXT: "T",
  ADD_TP: "Plus",
  REMOVE_TP: "Minus",
  FOCUS_ENTRY: "E",
  FOCUS_SL: "O",
  SET_LONG: "L",
  SET_SHORT: "S",
  OPEN_JOURNAL: "J",
  FETCH_PRICE: "P",
  TOGGLE_SIDEBAR: "B",
  TOGGLE_TECHNICALS: "K",
  TOGGLE_SETTINGS: ",",
  RESET_INPUTS: "R",
  TOGGLE_SYMBOL_PICKER: "F",
  TOGGLE_ASSISTANT: "A",
};

export const MODE2_MAP: Record<string, string> = {
  // Safety Mode (Matches defaultKeys mostly)
  FAV_1: "Alt+1",
  FAV_2: "Alt+2",
  FAV_3: "Alt+3",
  FAV_4: "Alt+4",
  FOCUS_TP_NEXT: "Alt+T",
  FOCUS_TP_PREV: "Alt+Shift+T", // Safety mode usually used Shift logic manually, mapped here explicitly
  ADD_TP: "Alt+Plus",
  REMOVE_TP: "Alt+Minus",
  FOCUS_ENTRY: "Alt+E",
  FOCUS_SL: "Alt+O",
  SET_LONG: "Alt+L",
  SET_SHORT: "Alt+S",
  OPEN_JOURNAL: "Alt+J",
  RESET_INPUTS: "Alt+R",
  FETCH_PRICE: "Alt+P",
  TOGGLE_SIDEBAR: "Alt+B",
  TOGGLE_TECHNICALS: "Alt+K",
  TOGGLE_SETTINGS: "Alt+,",
  TOGGLE_SYMBOL_PICKER: "Alt+F",
  TOGGLE_ASSISTANT: "Alt+A",
  WINDOW_SWITCHER: "Alt+W",
};

export const MODE3_MAP: Record<string, string> = {
  // Hybrid Mode
  FAV_1: "1",
  FAV_2: "2",
  FAV_3: "3",
  FAV_4: "4",
  FOCUS_TP_NEXT: "T",
  FOCUS_TP_PREV: "Shift+T",
  ADD_TP: "Plus",
  REMOVE_TP: "Minus",
  // Expanded keys for Hybrid (Active when !inputActive)
  FOCUS_ENTRY: "E",
  FOCUS_SL: "O",
  SET_LONG: "L",
  SET_SHORT: "S",
  OPEN_JOURNAL: "J",
  RESET_INPUTS: "R",
  FETCH_PRICE: "P",
  TOGGLE_SIDEBAR: "B",
  TOGGLE_TECHNICALS: "K",
  TOGGLE_SETTINGS: ",",
  TOGGLE_SYMBOL_PICKER: "F",
  TOGGLE_ASSISTANT: "A",
  WINDOW_SWITCHER: "Alt+W",
};

// --- Key Matching Logic ---

export function normalizeKeyCombo(event: KeyboardEvent): string {
  const parts = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");

  let key = event.key;
  if (key === " ") key = "Space";
  if (key === "+") key = "Plus";
  if (key === "-") key = "Minus";
  if (key === ",") key = ","; // Explicitly keep comma

  if (["Control", "Alt", "Shift", "Meta"].includes(key)) {
    return parts.join("+");
  }

  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

function isMatch(event: KeyboardEvent, combo: string): boolean {
  const eventCombo = normalizeKeyCombo(event);
  return eventCombo === combo;
}

// --- Main Handler ---

export function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") return;

  const settings = settingsState;
  const mode = settings.hotkeyMode;
  const inputActive = isInputActive();

  let map: Record<string, string> = {};

  switch (mode) {
    case "mode1":
      map = MODE1_MAP;
      break;
    case "mode2":
      map = MODE2_MAP;
      break;
    case "mode3":
      map = MODE3_MAP;
      break;
    case "custom":
      map = settings.customHotkeys || {};
      break;
  }

  for (const action of HOTKEY_ACTIONS) {
    const mappedKey =
      map[action.id] || (mode === "custom" ? action.defaultKey : null);

    if (mappedKey && isMatch(event, mappedKey)) {
      if (action.ignoreRepeat && event.repeat) continue;

      // --- Input Protection Logic ---
      const hasModifier = event.altKey || event.ctrlKey;
      const isFunctionKey = event.key.startsWith("F") && event.key.length > 1;

      if (mode === "mode1") {
        // Direct Mode: Strictly NO inputs allowed
        if (inputActive) continue;
      } else if (mode === "mode2") {
        // Safety Mode: Always allowed (relies on modifiers)
        // No extra check needed
      } else if (mode === "mode3") {
        // Hybrid Mode:
        // - If input is active: ONLY allow if Modifier or Function key
        // - If input NOT active: Allow everything
        if (inputActive && !hasModifier && !isFunctionKey) {
          // Special case for Hybrid: Original logic allowed +/- in some non-text inputs?
          // We simplify to standard protection. If user is typing in a field, 'Plus' should type '+'.
          continue;
        }
      } else if (mode === "custom") {
        if (inputActive && !hasModifier && !isFunctionKey) continue;
      }

      event.preventDefault();
      event.stopPropagation();
      action.action();
      return;
    }
  }
}
