/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

// @vitest-environment node

/*
 * BUG-0372: the `send_message` reducer logged every chat message's text.
 * SpacetimeDB keeps reducer logs with no retention, so the 90-day deletion
 * promise in docs/GLOBAL-CHAT.md held for the table but not for the log. The
 * module runs only inside SpacetimeDB, so this test reads its source instead
 * of calling it.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MODULE_DIR = path.join(REPO_ROOT, "server", "spacetimedb", "src");

/**
 * Names under which the module holds message content: the reducer argument,
 * its sanitised form, and the row or message objects that carry it.
 */
const CONTENT_NAMES = /\b(text|sanitized|row|message|msg)\b/;

/** Each `console.<method>(...)` call in `source`, balanced on parentheses. */
function consoleCalls(source: string): string[] {
    const calls: string[] = [];
    const start = /console\s*\.\s*\w+\s*\(/g;
    for (let match = start.exec(source); match; match = start.exec(source)) {
        let depth = 1;
        let i = start.lastIndex;
        for (; i < source.length && depth > 0; i++) {
            if (source[i] === "(") depth++;
            else if (source[i] === ")") depth--;
        }
        calls.push(source.slice(match.index, i));
    }
    return calls;
}

/**
 * The parts of a call that are code: `${...}` substitutions and everything
 * outside string literals. A log line may say "message(s)" in its fixed
 * wording; it may not pass a value under one of the content names.
 */
function codeOf(call: string): string {
    const substitutions = [...call.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]);
    const outsideLiterals = call.replace(/`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, " ");
    return [outsideLiterals, ...substitutions].join(" ");
}

const files = readdirSync(MODULE_DIR)
    .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
    .map((name) => ({ name, source: readFileSync(path.join(MODULE_DIR, name), "utf8") }));

describe("BUG-0372: no chat message content in the SpacetimeDB module's logs", () => {
    it("scans the module's log calls", () => {
        // Without this the assertion below would pass over a renamed
        // directory or an unmatched call shape.
        expect(files.some((f) => f.name === "index.ts")).toBe(true);
        expect(files.flatMap((f) => consoleCalls(f.source)).length).toBeGreaterThan(0);
    });

    it("passes no message text, row or message object to a log call", () => {
        const offending = files.flatMap(({ name, source }) =>
            consoleCalls(source)
                .filter((call) => CONTENT_NAMES.test(codeOf(call)))
                .map((call) => `${name}: ${call}`),
        );
        expect(offending).toEqual([]);
    });
});
