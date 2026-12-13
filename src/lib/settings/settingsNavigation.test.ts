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

import { describe, expect, it } from "vitest";
import { selectSettingsEntry, type SettingsNavState } from "./settingsNavigation";

function state(): SettingsNavState {
    return {
        settingsTab: "chart",
        settingsTradingSubTab: "market",
        settingsVisualsSubTab: "appearance",
        settingsAiSubTab: "intelligence",
        settingsConnectionsSubTab: "exchanges",
        settingsSystemSubTab: "performance",
        settingsIndicatorCategory: "general",
    };
}

describe("selectSettingsEntry", () => {
    it("sets the tab and the sub-tab that belongs to it", () => {
        const s = state();
        selectSettingsEntry(s, { id: "x", tab: "trading", subTab: "chart", labelKey: "k" });
        expect(s.settingsTab).toBe("trading");
        expect(s.settingsTradingSubTab).toBe("chart");
    });

    it("leaves every other tab's remembered sub-tab alone", () => {
        const s = state();
        selectSettingsEntry(s, { id: "x", tab: "visuals", subTab: "layout", labelKey: "k" });
        expect(s.settingsVisualsSubTab).toBe("layout");
        expect(s.settingsTradingSubTab).toBe("market");
        expect(s.settingsSystemSubTab).toBe("performance");
    });

    it("sets only the tab for an entry without a sub-tab", () => {
        const s = state();
        selectSettingsEntry(s, { id: "x", tab: "ai", labelKey: "k" });
        expect(s.settingsTab).toBe("ai");
        expect(s.settingsAiSubTab).toBe("intelligence");
    });

    it("ignores a sub-tab on a tab that has none, instead of inventing a state key", () => {
        const s = state();
        selectSettingsEntry(s, { id: "x", tab: "cloud", subTab: "whatever", labelKey: "k" });
        expect(s.settingsTab).toBe("cloud");
        expect(Object.keys(s)).not.toContain("settingsCloudSubTab");
    });

    it("opens the indicator category of an indicator entry", () => {
        const s = state();
        selectSettingsEntry(s, { id: "indicator.macd", tab: "chart", subTab: "trend", labelKey: "settings.technicals.macd.title" });
        expect(s.settingsTab).toBe("chart");
        expect(s.settingsIndicatorCategory).toBe("trend");
    });
});
