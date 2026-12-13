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
import { searchSettings, SETTINGS_INDEX, type SettingsIndexEntry } from "./settingsIndex";
import type { TranslationKey } from "../../locales/schema";
import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";
import { EXTERNAL_CHANNEL_IDS } from "../notifications/externalChannels";

// Fixture keys are not real dictionary keys; the cast is the test's own business.
const k = (key: string) => key as TranslationKey;

const ENTRIES: SettingsIndexEntry[] = [
    { id: "risk.maxLoss", tab: "trading", subTab: "risk", labelKey: k("k.maxLoss") },
    { id: "chart.grid", tab: "chart", labelKey: k("k.grid") },
    { id: "ui.theme", tab: "visuals", subTab: "appearance", labelKey: k("k.theme") },
    { id: "ui.density", tab: "visuals", subTab: "layout", labelKey: k("k.density") },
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

    it("ranks a prefix match above a word-start match above a mid-word match", () => {
        // Index order is deliberately the reverse of the expected ranking, so a
        // missing sort cannot pass by accident.
        const entries: SettingsIndexEntry[] = [
            { id: "mid", tab: "chart", labelKey: k("k.mid") },
            { id: "word", tab: "chart", labelKey: k("k.word") },
            { id: "prefix", tab: "chart", labelKey: k("k.prefix") },
        ];
        const labels: Record<string, string> = {
            "k.mid": "Untergitternetz",
            "k.word": "Fadenkreuz am Gitternetz",
            "k.prefix": "Gitternetz anzeigen",
        };
        const ids = searchSettings("gitter", entries, (k) => labels[k], () => "").map((r) => r.entry.id);
        expect(ids).toEqual(["prefix", "word", "mid"]);
    });

    it("keeps index order between equally ranked matches", () => {
        const entries: SettingsIndexEntry[] = [
            { id: "second-in-alphabet", tab: "chart", labelKey: k("k.b") },
            { id: "first-in-alphabet", tab: "chart", labelKey: k("k.a") },
        ];
        const labels: Record<string, string> = { "k.a": "Gitter A", "k.b": "Gitter B" };
        const ids = searchSettings("gitter", entries, (k) => labels[k], () => "").map((r) => r.entry.id);
        expect(ids).toEqual(["second-in-alphabet", "first-in-alphabet"]);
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

    it("finds an entry by its keywords when the label does not name it", () => {
        const entries: SettingsIndexEntry[] = [
            {
                id: "system.telemetry",
                tab: "system",
                subTab: "performance",
                labelKey: k("k.usage"),
                keywordsKey: k("k.usageKeywords"),
            },
        ];
        const texts: Record<string, string> = {
            "k.usage": "Nutzungsstatistiken",
            "k.usageKeywords": "Telemetrie, Tracking, Datenschutz",
        };
        const find = (query: string) =>
            searchSettings(query, entries, (key) => texts[key] ?? "", () => "").map((r) => r.entry.id);
        expect(find("telemetrie")).toEqual(["system.telemetry"]);
        expect(find("tracking datenschutz")).toEqual(["system.telemetry"]);
    });

    it("ranks a label hit above a keyword-only hit", () => {
        const entries: SettingsIndexEntry[] = [
            { id: "by-keyword", tab: "system", labelKey: k("k.sentence"), keywordsKey: k("k.words") },
            { id: "by-label", tab: "system", labelKey: k("k.named") },
        ];
        // Index order puts the keyword hit first, so the penalty is what decides.
        const texts: Record<string, string> = {
            "k.sentence": "Anzahl der letzten Trades",
            "k.words": "Limit",
            "k.named": "Limit",
        };
        const ids = searchSettings("limit", entries, (key) => texts[key], () => "").map((r) => r.entry.id);
        expect(ids).toEqual(["by-label", "by-keyword"]);
    });
});

/** Resolve a dotted key in a dictionary; undefined when it does not exist. */
function lookup(dict: unknown, key: string): string | undefined {
    const value = key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], dict);
    return typeof value === "string" ? value : undefined;
}

/**
 * The real index against the real dictionaries: the review found words a
 * trader would type that returned nothing, because the label is a sentence,
 * a provider name or a euphemism. The keyword lists exist for those; this
 * pins the words, so a later copy edit cannot silently lose them again.
 */
describe("the real index and dictionaries", () => {
    const find = (query: string, dict: unknown) => {
        const translate = (key: string) => lookup(dict, key) ?? "";
        const translateEn = (key: string) => lookup(en, key) ?? "";
        return searchSettings(query, SETTINGS_INDEX, translate, translateEn).map((r) => r.entry.id);
    };

    /** Same, but only the given language: no English fallback to hide a gap. */
    const findOnly = (query: string, dict: unknown) => {
        const translate = (key: string) => lookup(dict, key) ?? "";
        return searchSettings(query, SETTINGS_INDEX, translate, translate).map((r) => r.entry.id);
    };

    it.each([
        ["API Key", "connections.data.cmc", en],
        ["API-Schlüssel", "connections.data.cmc", de],
        ["Schlüssel", "connections.data.cryptopanic", de],
        ["telemetry", "system.performance.telemetry", en],
        ["Telemetrie", "system.performance.telemetry", de],
        ["privacy", "system.performance.telemetry", en],
        ["history", "ai.behavior.historyLimit", en],
        ["Verlauf", "ai.behavior.historyLimit", de],
        ["ATR-Fallback-Timeframe", "system.data.repairTimeframe", de],
        ["ATR Fallback Timeframe", "system.data.repairTimeframe", en],
        ["risk", "trading.risk.limits", en],
        ["Risiko", "trading.risk.limits", de],
        ["paper", "trading.paper.mode", en],
        ["Paper Trading", "trading.paper.mode", de],
    ])("searching %s finds %s", (query, id, dict) => {
        expect(find(query, dict)).toContain(id);
    });

    // The rows above may match through the English fallback; these words must
    // exist in the German dictionary itself, or the German UI goes back to
    // English for them.
    it.each([
        ["API-Schlüssel", "connections.data.cmc"],
        ["Schlüssel", "connections.data.cryptopanic"],
        ["Telemetrie", "system.performance.telemetry"],
        ["Verlauf", "ai.behavior.historyLimit"],
        ["ATR-Fallback-Timeframe", "system.data.repairTimeframe"],
        ["Risiko", "trading.risk.limits"],
        ["Paper Trading", "trading.paper.mode"],
        ["Modus wechseln", "trading.paper.mode"],
    ])("the German dictionary alone finds %s", (query, id) => {
        expect(findOnly(query, de)).toContain(id);
    });

    // "Risk" is the sub-tab's name, not a word in any of its section titles.
    it("the risk keyword opens the area, not just one section", () => {
        for (const dict of [en, de]) {
            const ids = findOnly(dict === en ? "risk" : "Risiko", dict);
            for (const id of [
                "trading.risk.killSwitch",
                "trading.risk.limits",
                "trading.risk.liveGrids",
                "trading.risk.confirmations",
                "trading.risk.notifications",
                "trading.risk.externalChannels",
            ]) {
                expect(ids).toContain(id);
            }
        }
    });

    // The three channel cards are literal JSX-style calls, not generated from
    // the id list: a fourth channel would silently have no card and no entry.
    it("every external channel has a card entry", () => {
        const indexed = SETTINGS_INDEX.filter((entry) =>
            entry.id.startsWith("trading.risk.externalChannels."),
        ).map((entry) => entry.id.slice("trading.risk.externalChannels.".length));
        expect(indexed.sort()).toEqual([...EXTERNAL_CHANNEL_IDS].sort());
    });

    it("every entry is findable by its own label in its own language", () => {
        for (const entry of SETTINGS_INDEX) {
            const labelEn = lookup(en, entry.labelKey);
            const labelDe = lookup(de, entry.labelKey);
            expect(labelEn, `en ${entry.id}`).toBeTruthy();
            expect(labelDe, `de ${entry.id}`).toBeTruthy();
            expect(findOnly(labelEn!, en), `en ${entry.id}`).toContain(entry.id);
            expect(findOnly(labelDe!, de), `de ${entry.id}`).toContain(entry.id);
        }
    });

    it("keyword hits never outrank a label hit with the same word", () => {
        // "Token" is a keyword on the provider cards and part of the
        // access-token card's own label; that card must come first.
        const ids = find("Token", en);
        expect(ids.indexOf("connections.exchanges.appAccessToken")).toBeLessThan(
            ids.indexOf("connections.data.cmc"),
        );
    });
});
