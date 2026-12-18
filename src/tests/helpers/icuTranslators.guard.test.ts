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
 * FEAT-0995 — a component test that stands in for the dictionary with a
 * translator that only substitutes `{name}` renders ICU copy as raw text. This
 * lists the component tests whose sibling `.svelte` file renders an ICU message
 * and fails when one of them still has such a translator.
 *
 * The sibling rule (`Foo.something.component.test.ts` → `Foo.svelte`) is a
 * floor, not a proof: a parent that mounts a child with ICU copy is not seen.
 */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";
import { resolvePlurals, translate } from "./i18nMessages";

const SRC = join(__dirname, "..", "..");

function icuKeys(dictionary: Record<string, unknown>): string[] {
    const keys: string[] = [];
    const walk = (node: Record<string, unknown>, prefix: string): void => {
        for (const [name, value] of Object.entries(node)) {
            const key = prefix ? `${prefix}.${name}` : name;
            if (typeof value === "string") {
                if (/\{\w+, (plural|select),/.test(value)) keys.push(key);
            } else if (value && typeof value === "object") {
                walk(value as Record<string, unknown>, key);
            }
        }
    };
    walk(dictionary, "");
    return keys;
}

function componentTests(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== "node_modules" && entry.name !== "locales") componentTests(path, out);
        } else if (/\.component\.test\.ts$/.test(entry.name)) {
            out.push(path);
        }
    }
    return out;
}

/**
 * A translator that replaces `{name}` and nothing else, in the shapes this
 * tree actually uses: `replaceAll(\`{${…}\`)`, `.replace(\`{${…}\`)`,
 * `.replace(/\{…/g`, `new RegExp(\`\\{…\`)`, `.split(\`{…\`)` and the
 * `\{([A-Za-z0-9_]+)\}` regex-literal form.
 */
const SUBSTITUTES_PLACEHOLDERS =
    /replaceAll\(`\{\$\{|replace\(\/\\\{|new RegExp\(`\\{1,2}\{|\.replace\(`\{\$\{|\.split\(`\{|\{\(\[A-Za-z0-9_\]\+\)\}/;
/**
 * One that can resolve a plural: a resolving helper actually used for
 * translation — `resolvePlurals` itself, the shared `translateFrom` /
 * `translate` (via `i18nModule` or a direct import), not a bare mention of
 * the helpers module (its `message`/`messageFrom` do not resolve plurals).
 */
const RESOLVES_PLURALS =
    /resolvePlurals|translateFrom|i18nModule|import\s*\{[^}]*\btranslate\b[^}]*\}\s*from\s*["'][^"']*i18nMessages["']/;

/** The component names the key itself, not a longer key it merely prefixes. */
function rendersKey(component: string, key: string): boolean {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${escaped}(?![A-Za-z0-9_])`).test(component);
}

describe("test translators resolve ICU plurals (FEAT-0995)", () => {
    it("resolves a plural through the shared translator", () => {
        expect(translate("settings.automation.stopAllDone", { count: 1 })).toContain("1 signal bot:");
        expect(translate("settings.automation.stopAllDone", { count: 2 })).toContain("2 signal bots:");
        expect(translate("settings.automation.stopAllDone", { count: 2 })).not.toContain("plural");
    });

    it("finds the ICU messages it guards, in both locales", () => {
        // Floors at the FEAT-0995 review counts (22 en / 19 de): new ICU copy
        // raises them, losing a locale's ICU set trips the guard.
        expect(icuKeys(en).length).toBeGreaterThanOrEqual(22);
        expect(icuKeys(de).length).toBeGreaterThanOrEqual(19);
    });

    it("throws instead of rendering undefined when the plural value is missing", () => {
        expect(() => translate("settings.automation.stopAllDone")).toThrow(/no value/);
        expect(() => resolvePlurals("{count, plural, one {# bot} other {# bots}}")).toThrow(
            /no value/,
        );
    });

    it("throws on ICU shapes it does not resolve instead of leaving them raw", () => {
        expect(() => resolvePlurals("{kind, select, a {A} other {B}}", { kind: "a" })).toThrow(
            /unsupported ICU/,
        );
        expect(() =>
            resolvePlurals("{count, plural, =0 {none} one {one} other {other}}", { count: 0 }),
        ).toThrow(/unsupported ICU/);
    });

    it("leaves no component test rendering ICU copy through a translator that cannot resolve it", () => {
        const keys = Array.from(new Set([...icuKeys(en), ...icuKeys(de)]));
        const offenders: string[] = [];
        for (const test of componentTests(SRC)) {
            const source = readFileSync(test, "utf8");
            if (!SUBSTITUTES_PLACEHOLDERS.test(source) || RESOLVES_PLURALS.test(source)) continue;
            const sibling = join(dirname(test), `${basename(test).replace(/\..*$/, "")}.svelte`);
            if (!existsSync(sibling)) continue;
            const component = readFileSync(sibling, "utf8");
            const hit = keys.filter((key) => rendersKey(component, key));
            if (hit.length > 0) offenders.push(`${test.slice(SRC.length + 1)} renders ${hit.join(", ")}`);
        }
        expect(offenders).toEqual([]);
    });
});
