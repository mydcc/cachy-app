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
import { searchSettings, type SettingsIndexEntry } from "./settingsIndex";

const ENTRIES: SettingsIndexEntry[] = [
    { id: "risk.maxLoss", tab: "trading", subTab: "risk", labelKey: "k.maxLoss" },
    { id: "chart.grid", tab: "chart", labelKey: "k.grid" },
    { id: "ui.theme", tab: "visuals", subTab: "appearance", labelKey: "k.theme" },
    { id: "ui.density", tab: "visuals", subTab: "layout", labelKey: "k.density" },
];

const DE: Record<string, string> = {
    "k.maxLoss": "Maximaler Verlust pro Tag",
    "k.grid": "Gitternetz anzeigen",
    "k.theme": "Farbschema",
    "k.density": "Dichte der Oberfläche",
};
const EN: Record<string, string> = {
    "k.maxLoss": "Maximum daily loss",
    "k.grid": "Show grid",
    "k.theme": "Theme",
    "k.density": "Interface density",
};

const t = (key: string) => DE[key] ?? key;
const tFallback = (key: string) => EN[key] ?? key;

describe("searchSettings", () => {
    it("returns nothing for an empty or blank query", () => {
        expect(searchSettings("", ENTRIES, t, tFallback)).toEqual([]);
        expect(searchSettings("   ", ENTRIES, t, tFallback)).toEqual([]);
    });

    it("matches the visible label in the active language", () => {
        const ids = searchSettings("gitter", ENTRIES, t, tFallback).map((r) => r.entry.id);
        expect(ids).toEqual(["chart.grid"]);
    });

    it("matches the English label while the UI is German", () => {
        const ids = searchSettings("daily loss", ENTRIES, t, tFallback).map((r) => r.entry.id);
        expect(ids).toEqual(["risk.maxLoss"]);
    });

    it("ignores case and diacritics", () => {
        const ids = searchSettings("OBERFLACHE", ENTRIES, t, tFallback).map((r) => r.entry.id);
        expect(ids).toEqual(["ui.density"]);
    });

    it("requires every word to match, in any order", () => {
        expect(searchSettings("verlust maximaler", ENTRIES, t, tFallback)).toHaveLength(1);
        expect(searchSettings("verlust gitter", ENTRIES, t, tFallback)).toEqual([]);
    });

    it("ranks a label that starts with the query above one that merely contains it", () => {
        const ids = searchSettings("theme", ENTRIES, t, tFallback).map((r) => r.entry.id);
        expect(ids[0]).toBe("ui.theme");
    });

    it("does not treat regex characters in the query as a pattern", () => {
        expect(searchSettings(".*", ENTRIES, t, tFallback)).toEqual([]);
        expect(searchSettings("(", ENTRIES, t, tFallback)).toEqual([]);
    });

    it("reports the label that was matched, so the result can show it", () => {
        const [hit] = searchSettings("daily", ENTRIES, t, tFallback);
        expect(hit.entry.id).toBe("risk.maxLoss");
        expect(hit.label).toBe("Maximaler Verlust pro Tag");
    });
});
