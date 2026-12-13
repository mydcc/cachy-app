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

import type { SettingsIndexEntry } from "./settingsIndex";

/** The slice of `uiState` that decides which settings panel is showing. */
export interface SettingsNavState {
    settingsTab: string;
    settingsTradingSubTab: string;
    /** The indicator panel's category pills inside the Chart tab. */
    settingsIndicatorCategory: string;
    settingsVisualsSubTab: string;
    settingsAiSubTab: string;
    settingsConnectionsSubTab: string;
    settingsSystemSubTab: string;
}

/** Rail tab id -> the `uiState` key that remembers its sub-tab. */
const SUB_TAB_KEY = {
    trading: "settingsTradingSubTab",
    chart: "settingsIndicatorCategory",
    visuals: "settingsVisualsSubTab",
    ai: "settingsAiSubTab",
    connections: "settingsConnectionsSubTab",
    system: "settingsSystemSubTab",
} as const satisfies Record<string, keyof SettingsNavState>;

/** Open the tab (and sub-tab) an index entry lives on. */
export function selectSettingsEntry(
    state: SettingsNavState,
    entry: SettingsIndexEntry,
): void {
    state.settingsTab = entry.tab;
    const key = SUB_TAB_KEY[entry.tab as keyof typeof SUB_TAB_KEY];
    if (key && entry.subTab) state[key] = entry.subTab;
}
