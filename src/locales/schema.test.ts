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
 * The generated `TranslationKey` union against the dictionary it comes from.
 *
 * `schema.d.ts` is committed and marked auto-generated, but nothing regenerates
 * it: `scripts/generate-i18n-types.js` is wired into no npm script and no CI
 * step. By the time the first code to consume the lesson keys landed it had
 * drifted by exactly the 92 `academy.indicators.*` keys added in #4051/#4053,
 * so those keys were absent from the union -- and each one resolved at the call
 * site through a `string` to `TranslationKey` cast, which is always legal and
 * checks nothing.
 *
 * This makes the next drift a failure instead of a cast. It reads the file on
 * disk rather than regenerating it, so a stale union fails without the test
 * writing to the tree; run `npm run i18n:types` to fix it, which the failure
 * message names too.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { flattenKeys } from "../../scripts/lib/i18nKeys.mjs";
import de from "./locales/de.json";
import en from "./locales/en.json";

const SCHEMA_PATH = resolve(process.cwd(), "src/locales/schema.d.ts");

/** Resolve a dotted translation key against a dictionary. */
function pick(dict: unknown, key: string): unknown {
    return key.split(".").reduce<unknown>((current, part) => {
        if (!current || typeof current !== "object") return undefined;
        return (current as Record<string, unknown>)[part];
    }, dict);
}

/** Runnable command that repairs a failure here. */
const GENERATE_COMMAND = "npm run i18n:types";

/** The declaration the union members are read from. */
const UNION_DECLARATION = "export type TranslationKey =";

/**
 * Every member of the generated `TranslationKey` union, in file order.
 *
 * Scoped to the one `export type TranslationKey =` declaration rather than to
 * the whole file: `schema.d.ts` holds only that union today, but a helper type
 * with `| "…"` arms of its own would otherwise be read as phantom members.
 */
function unionMembers(source: string): string[] {
    const lines = source.split("\n");
    const start = lines.findIndex((line) => line.startsWith(UNION_DECLARATION));
    if (start === -1) return [];

    const members: string[] = [];
    for (const line of lines.slice(start)) {
        const member = /^\s*\| "(.*?)";?$/.exec(line)?.[1];
        if (member !== undefined) members.push(member);
        if (line.trimEnd().endsWith(";")) break;
    }
    return members;
}

describe("generated TranslationKey union", () => {
    it("lists every key of the English dictionary, and nothing else", () => {
        const dictionary = flattenKeys(en as Record<string, unknown>) as string[];
        expect(dictionary.length).toBeGreaterThan(0);

        const members = unionMembers(readFileSync(SCHEMA_PATH, "utf8"));
        expect(members.length).toBeGreaterThan(0);

        expect(
            members.slice().sort(),
            `the committed union is stale — run \`${GENERATE_COMMAND}\``,
        ).toEqual(dictionary.slice().sort());
    });
});

describe("windows.aria DE/EN parity (FEAT-0742)", () => {
    it("carries the same window aria keys in both languages", () => {
        const prefix = "windows.aria.";
        const enKeys = (
            flattenKeys(en as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        const deKeys = (
            flattenKeys(de as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        expect(enKeys.length).toBeGreaterThan(0);
        expect(deKeys).toEqual(enKeys);
    });

    it("keeps the {limit} placeholder in the four chrome limit reasons", () => {
        // BUG-0712 — the reason names the bound through the placeholder. A
        // translation that renames or drops it renders the sentence without the
        // number, and key-set parity alone cannot see that.
        const keys = [
            "zoomOutLimit",
            "zoomInLimit",
            "decreaseFontLimit",
            "increaseFontLimit",
        ];
        for (const key of keys) {
            const path = `windows.aria.${key}`;
            expect(pick(en, path), `en ${path}`).toContain("{limit}");
            expect(pick(de, path), `de ${path}`).toContain("{limit}");
        }
    });
});

describe("academy.structure DE/EN parity (FEAT-0679 AC5)", () => {
    it("carries the same structure keys in both languages", () => {
        const prefix = "academy.structure.";
        const enKeys = (
            flattenKeys(en as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        const deKeys = (
            flattenKeys(de as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        expect(enKeys.length).toBeGreaterThan(0);
        expect(deKeys).toEqual(enKeys);
    });
});

describe("dashboard.alerts edit DE/EN parity (FEAT-0542)", () => {
    it("carries the same edit keys in both languages", () => {
        const prefix = "dashboard.alerts.edit";
        const enKeys = (
            flattenKeys(en as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        const deKeys = (
            flattenKeys(de as Record<string, unknown>) as string[]
        )
            .filter((key) => key.startsWith(prefix))
            .sort();
        expect(enKeys.length).toBeGreaterThanOrEqual(3);
        expect(deKeys).toEqual(enKeys);
    });
});

describe("dashboard.alerts row detail DE/EN parity (FEAT-0543)", () => {
    it("carries non-empty configuration and footer labels in both languages", () => {
        const keys = [
            "dashboard.alerts.configuration",
            "dashboard.alerts.panel.newAlert",
            "dashboard.alerts.panel.editingAlert",
        ];

        for (const key of keys) {
            expect(typeof pick(en, key), `missing EN ${key}`).toBe("string");
            expect(typeof pick(de, key), `missing DE ${key}`).toBe("string");
            expect(pick(en, key), `empty EN ${key}`).not.toBe("");
            expect(pick(de, key), `empty DE ${key}`).not.toBe("");
        }
    });
});

describe("dashboard.alerts suspended labels (BUG-0755)", () => {
    it("carries non-empty text for every suspended reason in both languages", () => {
        const keys = [
            "dashboard.alerts.suspended",
            "dashboard.alerts.suspendedHint",
            "dashboard.alerts.suspendedDrawing",
            "dashboard.alerts.suspendedOrphan",
        ];

        for (const key of keys) {
            expect(typeof pick(en, key), `missing EN ${key}`).toBe("string");
            expect(typeof pick(de, key), `missing DE ${key}`).toBe("string");
            expect(pick(en, key), `empty EN ${key}`).not.toBe("");
            expect(pick(de, key), `empty DE ${key}`).not.toBe("");
        }
    });
});

describe("dashboard.alerts rule actions (FEAT-0746)", () => {
    it("carries every rule-action label in both languages", () => {
        const keys = [
            "dashboard.alerts.pauseAlert",
            "dashboard.alerts.resumeAlert",
            "dashboard.alerts.duplicateAlert",
            "dashboard.alerts.copyName",
            "dashboard.alerts.duplicated",
            "dashboard.alerts.duplicateAnchorFailed",
            "dashboard.alerts.duplicateInvalid",
            "dashboard.alerts.duplicateBot",
            "dashboard.alerts.duplicateUnreadable",
            "dashboard.alerts.duplicateUnavailable",
            "dashboard.alerts.ruleChanged",
        ];

        for (const key of keys) {
            expect(typeof pick(en, key), `missing EN ${key}`).toBe("string");
            expect(typeof pick(de, key), `missing DE ${key}`).toBe("string");
            expect(pick(en, key), `empty EN ${key}`).not.toBe("");
            expect(pick(de, key), `empty DE ${key}`).not.toBe("");
        }

        expect(pick(en, "dashboard.alerts.copyName")).toContain("{name}");
        expect(pick(de, "dashboard.alerts.copyName")).toContain("{name}");
    });
});

describe("trade.closeAllConfirm* DE/EN parity and placeholders (FEAT-0986)", () => {
    it("keeps {count} and {notional} placeholders in the counted confirmation keys in both languages", () => {
        const countedKeys = [
            "trade.closeAllConfirmMessage",
            "trade.closeAllConfirmAccountWideMessage",
        ];

        for (const key of countedKeys) {
            const enVal = pick(en, key);
            const deVal = pick(de, key);
            expect(typeof enVal, `missing EN ${key}`).toBe("string");
            expect(typeof deVal, `missing DE ${key}`).toBe("string");
            expect(enVal, `en ${key} {count}`).toContain("{count}");
            expect(enVal, `en ${key} {notional}`).toContain("{notional}");
            expect(deVal, `de ${key} {count}`).toContain("{count}");
            expect(deVal, `de ${key} {notional}`).toContain("{notional}");
        }
    });

    it("keeps trade.closeAllConfirmVerifyMessage non-empty and placeholder-free in both languages", () => {
        const key = "trade.closeAllConfirmVerifyMessage";
        const enVal = pick(en, key);
        const deVal = pick(de, key);
        expect(typeof enVal, `missing EN ${key}`).toBe("string");
        expect(typeof deVal, `missing DE ${key}`).toBe("string");
        expect(enVal, `empty EN ${key}`).not.toBe("");
        expect(deVal, `empty DE ${key}`).not.toBe("");
        expect(enVal, `en ${key} placeholders`).not.toMatch(/\{[^}]+\}/);
        expect(deVal, `de ${key} placeholders`).not.toMatch(/\{[^}]+\}/);
    });
});

describe("full DE/EN key parity", () => {
    it("carries the same key set in both languages", () => {
        // The per-prefix tests above cover the areas that broke historically.
        // This holds the whole dictionary to the same rule, so a key added to
        // one bundle and forgotten in the other fails here instead of
        // rendering its raw path in whichever language was missed.
        const enKeys = (flattenKeys(en as Record<string, unknown>) as string[]).sort();
        const deKeys = (flattenKeys(de as Record<string, unknown>) as string[]).sort();
        expect(enKeys.length).toBeGreaterThan(0);
        expect(deKeys).toEqual(enKeys);
    });
});
