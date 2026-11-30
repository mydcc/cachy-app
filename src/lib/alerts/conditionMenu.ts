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
 * FEAT-0843 — what the inspector's "Add condition" menu offers.
 *
 * One menu for every condition kind replaces the Price, Indicators and
 * Candlesticks tabs, which wrote into one hidden AND group. The trader picks
 * *what* to watch — a price, RSI, a hammer — and gets a row already set to it,
 * instead of adding an empty row and choosing a type inside it.
 *
 * Pure data, so the catalogue, the search and the leaf a pick produces are
 * testable without a DOM. Labels are translation keys; the component
 * translates them and matches the search against the translated text.
 */

import {
    addGroup,
    addLeaf,
    newComboLeaf,
    type ComboForm,
    type ComboLeaf,
    type ComboLeafKind,
} from "./comboConditionForm";
import { defaultForm } from "./indicatorConditionForm";
import {
    INDICATOR_GROUP_ORDER,
    catalogueEntry,
    groupKey,
    indicatorsInGroup,
    nameKey,
} from "./indicatorCatalogue";
import { PATTERN_GROUPS, PATTERN_GROUP_ORDER } from "./patternCatalogue";
import type { CandlePatternName } from "../rules/types";

/** What a menu item adds. */
export type ConditionPick =
    | { kind: "price" }
    | { kind: "indicator"; id: string }
    | { kind: "pattern"; pattern: CandlePatternName }
    | { kind: "regime" }
    | { kind: "session" }
    | { kind: "feed" };

export interface ConditionMenuItem {
    /** Stable across renders and unique in the menu; also the test hook. */
    id: string;
    pick: ConditionPick;
    labelKey: string;
    /** One line under the label, or none. */
    hintKey?: string;
}

export interface ConditionMenuSection {
    id: string;
    titleKey: string;
    items: readonly ConditionMenuItem[];
}

const patternNameKey = (pattern: CandlePatternName): string => `candlestickPatterns.${pattern}.name`;

/**
 * The menu for an editor that offers `kinds` (the trigger offers five, the
 * veto adds the external feed). A kind the editor does not offer has no
 * section, rather than a section of disabled items.
 */
export function conditionMenuSections(kinds: readonly ComboLeafKind[]): ConditionMenuSection[] {
    const sections: ConditionMenuSection[] = [];
    if (kinds.includes("price")) {
        sections.push({
            id: "price",
            titleKey: "dashboard.alerts.combo.leafKind.price",
            items: [
                {
                    id: "price",
                    pick: { kind: "price" },
                    labelKey: "dashboard.alerts.inspector.menu.priceItem",
                    hintKey: "dashboard.alerts.inspector.menu.priceHint",
                },
            ],
        });
    }
    if (kinds.includes("indicator")) {
        for (const group of INDICATOR_GROUP_ORDER) {
            const entries = indicatorsInGroup(group);
            if (entries.length === 0) continue;
            sections.push({
                id: `indicator-${group}`,
                titleKey: groupKey(group),
                items: entries.map((entry) => ({
                    id: `indicator-${entry.id}`,
                    pick: { kind: "indicator", id: entry.id },
                    labelKey: nameKey(entry.id),
                })),
            });
        }
    }
    if (kinds.includes("pattern")) {
        for (const group of PATTERN_GROUP_ORDER) {
            sections.push({
                id: `pattern-${group}`,
                titleKey: `dashboard.alerts.inspector.menu.patternGroup.${group}`,
                items: PATTERN_GROUPS[group].map((pattern) => ({
                    id: `pattern-${pattern}`,
                    pick: { kind: "pattern", pattern },
                    labelKey: patternNameKey(pattern),
                    hintKey: `dashboard.alerts.candlesticks.meaning.${pattern}`,
                })),
            });
        }
    }
    const market: ConditionMenuItem[] = [];
    if (kinds.includes("regime")) {
        market.push({
            id: "regime",
            pick: { kind: "regime" },
            labelKey: "dashboard.alerts.combo.leafKind.regime",
            hintKey: "dashboard.alerts.inspector.menu.regimeHint",
        });
    }
    if (kinds.includes("session")) {
        market.push({
            id: "session",
            pick: { kind: "session" },
            labelKey: "dashboard.alerts.combo.leafKind.session",
            hintKey: "dashboard.alerts.inspector.menu.sessionHint",
        });
    }
    if (kinds.includes("feed")) {
        market.push({
            id: "feed",
            pick: { kind: "feed" },
            labelKey: "dashboard.alerts.combo.leafKind.feed",
            hintKey: "dashboard.alerts.inspector.menu.feedHint",
        });
    }
    if (market.length > 0) {
        sections.push({ id: "market", titleKey: "dashboard.alerts.inspector.menu.market", items: market });
    }
    return sections;
}

/**
 * The sections whose items match `query`, each cut down to those items.
 *
 * Matched against the translated label and section title, case- and
 * accent-insensitively, so "rsi" finds RSI and "kerze" finds every pattern
 * section in German. An empty query returns everything.
 */
export function filterConditionMenu(
    sections: readonly ConditionMenuSection[],
    query: string,
    translate: (key: string) => string,
): ConditionMenuSection[] {
    const needle = fold(query);
    if (needle === "") return [...sections];
    const out: ConditionMenuSection[] = [];
    for (const section of sections) {
        const titleHit = fold(translate(section.titleKey)).includes(needle);
        const items = titleHit
            ? section.items
            : section.items.filter((item) => fold(translate(item.labelKey)).includes(needle));
        if (items.length > 0) out.push({ ...section, items });
    }
    return out;
}

function fold(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .trim();
}

/**
 * The leaf a pick stands for: a fresh leaf of its kind, set to the chosen
 * indicator or pattern. An indicator id the catalogue does not know falls
 * back to the catalogue default rather than building a row nobody can edit.
 */
export function leafFromPick(pick: ConditionPick): ComboLeaf {
    if (pick.kind === "indicator") {
        const leaf = newComboLeaf("indicator");
        const entry = catalogueEntry(pick.id);
        return entry && leaf.kind === "indicator" ? { ...leaf, form: defaultForm(entry) } : leaf;
    }
    if (pick.kind === "pattern") {
        const leaf = newComboLeaf("pattern");
        return leaf.kind === "pattern" ? { ...leaf, pattern: pick.pattern } : leaf;
    }
    return newComboLeaf(pick.kind);
}

/** Add the picked condition to the root, to a group, or as a new group. */
export function addPick(
    form: ComboForm,
    pick: ConditionPick,
    target: { groupId?: string; asGroup?: boolean } = {},
): ComboForm {
    const leaf = leafFromPick(pick);
    if (target.asGroup) return addGroup(form, leaf);
    return addLeaf(form, leaf, target.groupId);
}
