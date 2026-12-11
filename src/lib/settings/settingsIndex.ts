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
 * The settings search index (FEAT-0022).
 *
 * A static list instead of a DOM scan: a scan would have to mount every tab at
 * once (Connections loads data on mount) and would walk over fields that hold
 * API keys. Search runs over translated labels only, never over entered values.
 */

export interface SettingsIndexEntry {
    /** Stable id; the UI element carries the same value in `data-setting-id`. */
    id: string;
    /** Rail tab id (see `src/lib/navigation/entry-points.ts`). */
    tab: string;
    /** Sub-tab inside the rail tab, when the tab has them. */
    subTab?: string;
    /** i18n key of the visible label. */
    labelKey: string;
}

export interface SettingsSearchHit {
    entry: SettingsIndexEntry;
    /** The label in the active language, for display. */
    label: string;
}

/** Filled tab by tab; each tab adds its entries together with `data-setting-id`. */
export const SETTINGS_INDEX: readonly SettingsIndexEntry[] = [];

/** Lower-case, strip diacritics, so "Oberflache" finds "Oberfläche". */
function normalize(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase();
}

function tokenize(query: string): string[] {
    return normalize(query).split(/\s+/).filter(Boolean);
}

/** Lower is better; undefined means the label does not match. */
function rank(haystack: string, tokens: string[]): number | undefined {
    let score = 0;
    for (const token of tokens) {
        const at = haystack.indexOf(token);
        if (at === -1) return undefined;
        if (at === 0) score += 0;
        else if (haystack[at - 1] === " ") score += 1;
        else score += 2;
    }
    return score;
}

/**
 * Entries whose label matches every word of the query, best first.
 *
 * Both the active-language and the fallback (English) label are searched, so a
 * trader on the German UI can still type the English term. The query is only
 * ever compared as plain text; it is never compiled into a pattern.
 */
export function searchSettings(
    query: string,
    entries: readonly SettingsIndexEntry[],
    t: (key: string) => string,
    tFallback: (key: string) => string,
): SettingsSearchHit[] {
    const tokens = tokenize(query);
    if (tokens.length === 0) return [];

    const hits: { hit: SettingsSearchHit; score: number; order: number }[] = [];
    entries.forEach((entry, order) => {
        const label = t(entry.labelKey);
        const scores = [label, tFallback(entry.labelKey)]
            .map((text) => rank(normalize(text), tokens))
            .filter((s): s is number => s !== undefined);
        if (scores.length === 0) return;
        hits.push({ hit: { entry, label }, score: Math.min(...scores), order });
    });

    return hits
        .sort((a, b) => a.score - b.score || a.order - b.order)
        .map(({ hit }) => hit);
}
