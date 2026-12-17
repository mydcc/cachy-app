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

/*
 * FEAT-0990 — the layout rules of the alert desk live in stylesheets that
 * happy-dom does not evaluate: no container query, no `:has()`, no sticky.
 * Measuring them needs a browser; this pins the rules themselves, so deleting
 * one cannot pass unnoticed. `windowTypeScale.test.ts` reads a stylesheet back
 * the same way.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(path, "utf8");

const TABLE = read("src/components/alerts/controlcenter/ControlTable.svelte");
const SEGMENTED = read("src/components/alerts/inspector/Segmented.svelte");
const FILTERS = read("src/components/alerts/manage/AlertFilters.svelte");
const FIRING_LOG = read("src/components/alerts/manage/FiringLog.svelte");

/** The declarations of the first rule whose selector list contains `selector`. */
function block(source: string, selector: string): string {
    const at = source.indexOf(selector);
    expect(at, `${selector} is styled`).toBeGreaterThanOrEqual(0);
    const open = source.indexOf("{", at);
    return source.slice(open + 1, source.indexOf("}", open));
}

describe("FEAT-0990 — desk layout rules", () => {
    it("starts the narrow layout at 960px of container width and swaps the details row in", () => {
        const at = TABLE.indexOf("@container (max-width: 960px)");
        expect(at, "the narrow breakpoint").toBeGreaterThanOrEqual(0);
        const narrow = TABLE.slice(at);

        expect(narrow).toMatch(/:global\(\.col-wide\)\s*\{\s*display:\s*none;/);
        expect(narrow).toMatch(/:global\(\.alert-details-row\)\s*\{\s*display:\s*table-row;/);
        expect(narrow).toMatch(/:global\(\.row-note\)\s*\{\s*display:\s*none;/);
        // Outside the container query the details row is hidden.
        expect(TABLE.slice(0, at)).toMatch(/:global\(\.alert-details-row\)\s*\{\s*display:\s*none;/);
    });

    it("lets the table shrink to its container instead of forcing a minimum width", () => {
        expect(TABLE).toMatch(/min-inline-size:\s*0;/);
        expect(block(TABLE, ".control-table-wrap :global(th),")).toMatch(/white-space:\s*normal;/);
    });

    it("keeps the actions column sticky so it stays reachable", () => {
        const rule = block(TABLE, ":global(td:has(> .control-table-actions))");
        expect(rule).toMatch(/position:\s*sticky;/);
        expect(rule).toMatch(/inset-inline-end:\s*0;/);
    });

    it("keeps only short facts on one line, and lets a rule's full condition wrap", () => {
        const nowrap = block(TABLE, ":global(td.control-table-nowrap)");
        expect(nowrap).toMatch(/white-space:\s*nowrap;/);
        // The old positional rule also hit the Log's time column (FEAT-0990 review).
        expect(TABLE).not.toContain("td:nth-child(2)");
        expect(FIRING_LOG).not.toContain("control-table-nowrap");

        const sentence = block(TABLE, ":global(.control-table-condition.sentence)");
        expect(sentence).toMatch(/white-space:\s*normal;/);
        expect(sentence).toMatch(/max-inline-size:\s*none;/);
        expect(block(TABLE, ":global(.control-table-condition) {")).toMatch(/max-inline-size:\s*11rem;/);
    });

    it("wraps the segmented controls and keeps each segment at least 24px tall", () => {
        expect(block(SEGMENTED, ".segmented")).toMatch(/flex-wrap:\s*wrap;/);
        expect(SEGMENTED).not.toMatch(/overflow-x:\s*auto;/);
        expect(block(SEGMENTED, ".segment {")).toMatch(/min-block-size:\s*1\.5rem;/);
    });

    it("reserves the filter bar's height so the list does not jump between tabs", () => {
        expect(block(FILTERS, ".manage-filters")).toMatch(/min-block-size:\s*2\.625rem;/);
    });
});
