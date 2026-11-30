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
import en from "../../locales/locales/en.json";
import {
    COMBO_LEAF_KINDS,
    MAX_COMBO_CONDITIONS,
    VETO_LEAF_KINDS,
    buildComboDraft,
    emptyComboForm,
    leafCount,
} from "./comboConditionForm";
import { addPick, conditionMenuSections, filterConditionMenu, leafFromPick } from "./conditionMenu";
import { INDICATOR_CATALOGUE } from "./indicatorCatalogue";
import { ALL_PATTERNS } from "./patternCatalogue";

/** The English text of a key, or the key itself, so a missing key shows up. */
function translate(key: string): string {
    let node: unknown = en;
    for (const part of key.split(".")) {
        if (node === null || typeof node !== "object") return key;
        node = (node as Record<string, unknown>)[part];
    }
    return typeof node === "string" ? node : key;
}

describe("FEAT-0843: the add-condition menu", () => {
    it("offers every catalogue indicator and every pattern exactly once", () => {
        const items = conditionMenuSections(COMBO_LEAF_KINDS).flatMap((section) => section.items);
        const indicators = items.flatMap((item) => (item.pick.kind === "indicator" ? [item.pick.id] : []));
        const patterns = items.flatMap((item) => (item.pick.kind === "pattern" ? [item.pick.pattern] : []));

        expect([...indicators].sort()).toEqual(INDICATOR_CATALOGUE.map((entry) => entry.id).sort());
        expect([...patterns].sort()).toEqual([...ALL_PATTERNS].sort());
        expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    });

    it("resolves every label, hint and section title in the locale", () => {
        for (const kinds of [COMBO_LEAF_KINDS, VETO_LEAF_KINDS]) {
            for (const section of conditionMenuSections(kinds)) {
                expect(translate(section.titleKey)).not.toBe(section.titleKey);
                for (const item of section.items) {
                    expect(translate(item.labelKey), item.labelKey).not.toBe(item.labelKey);
                    if (item.hintKey) expect(translate(item.hintKey), item.hintKey).not.toBe(item.hintKey);
                }
            }
        }
    });

    it("offers the external feed only where the editor allows it", () => {
        const kindsIn = (sections: ReturnType<typeof conditionMenuSections>) =>
            sections.flatMap((section) => section.items.map((item) => item.pick.kind));

        expect(kindsIn(conditionMenuSections(COMBO_LEAF_KINDS))).not.toContain("feed");
        expect(kindsIn(conditionMenuSections(VETO_LEAF_KINDS))).toContain("feed");
    });

    it("narrows to matching items, and to a whole section when its title matches", () => {
        const sections = conditionMenuSections(COMBO_LEAF_KINDS);

        const rsi = filterConditionMenu(sections, "rsi", translate);
        expect(rsi.flatMap((section) => section.items.map((item) => item.id))).toContain("indicator-rsi");
        expect(rsi.flatMap((section) => section.items).every((item) => item.pick.kind === "indicator")).toBe(true);

        const oneCandle = filterConditionMenu(sections, "one candle", translate);
        expect(oneCandle).toHaveLength(1);
        expect(oneCandle[0].items).toHaveLength(sections.find((s) => s.id === "pattern-single")!.items.length);

        expect(filterConditionMenu(sections, "zzz-no-such-thing", translate)).toEqual([]);
        expect(filterConditionMenu(sections, "   ", translate)).toHaveLength(sections.length);
    });

    it("builds a leaf already set to the picked indicator or pattern", () => {
        const macd = leafFromPick({ kind: "indicator", id: "macd" });
        expect(macd.kind === "indicator" && macd.form.subject.id).toBe("macd");

        const star = leafFromPick({ kind: "pattern", pattern: "morning_star" });
        expect(star.kind === "pattern" && star.pattern).toBe("morning_star");

        // A price leaf starts without a threshold: no level the trader did not choose.
        const price = leafFromPick({ kind: "price" });
        expect(price.kind === "price" && price.reading.form.threshold).toBe("");
    });

    it("adds to the root, to a group, or as a new group", () => {
        let form = addPick(emptyComboForm(), { kind: "pattern", pattern: "hammer" });
        form = addPick(form, { kind: "indicator", id: "rsi" }, { asGroup: true });
        const group = form.rows[1];
        if (group.kind !== "group") throw new Error("expected a group");
        form = addPick(form, { kind: "session" }, { groupId: group.id });

        expect(form.rows).toHaveLength(2);
        const after = form.rows[1];
        expect(after.kind === "group" && after.members.map((leaf) => leaf.kind)).toEqual(["indicator", "session"]);
        expect(buildComboDraft(form, "1h").incomplete).toBe(false);
    });

    it("adds nothing past the condition limit", () => {
        let form = emptyComboForm();
        for (let i = 0; i < MAX_COMBO_CONDITIONS + 2; i += 1) {
            form = addPick(form, { kind: "pattern", pattern: "hammer" });
        }
        expect(leafCount(form)).toBe(MAX_COMBO_CONDITIONS);
        expect(addPick(form, { kind: "regime" }, { asGroup: true })).toBe(form);
    });
});
