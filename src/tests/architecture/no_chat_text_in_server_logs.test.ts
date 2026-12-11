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
 * module runs only inside SpacetimeDB, so this test parses its source instead
 * of calling it.
 *
 * Two rules, both on the syntax tree:
 *  1. `console` is only ever the receiver of a direct call, `console.x(...)`.
 *     Any other use — a destructured `log`, `console["log"]`, an optional
 *     call, `.call`/`.apply`, a tagged template — could hide what is logged,
 *     so it is refused outright.
 *  2. No argument of such a call refers to message content: a content name,
 *     or a variable assigned from an expression that refers to one.
 *
 * What it cannot see: content that reaches a log through a function's return
 * value under an unrelated name, or across files. Those need a reviewer.
 */

import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MODULE_DIR = path.join(REPO_ROOT, "server", "spacetimedb", "src");

/**
 * Names under which the module holds message content: the reducer argument,
 * its sanitised form, and the row or message objects that carry it. Matched
 * as variable references only, so `err.message` or a `{ message: … }` key is
 * not content, while `row.text` and a shorthand `{ text }` are.
 */
const CONTENT_NAMES: ReadonlySet<string> = new Set(["text", "sanitized", "row", "message", "msg"]);

/** Every JS/TS source under the module, at any depth. */
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return SOURCE_FILE.test(entry.name) && !entry.name.includes(".test.") ? [full] : [];
    });
}

/** An identifier used as a value, not as a property name or an object key. */
function isReference(id: ts.Identifier): boolean {
    const parent = id.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
    if (ts.isPropertyAssignment(parent) && parent.name === id) return false;
    if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
    return true;
}

function references(node: ts.Node, names: ReadonlySet<string>): boolean {
    if (ts.isIdentifier(node) && isReference(node) && names.has(node.text)) return true;
    return ts.forEachChild(node, (child) => references(child, names) || undefined) ?? false;
}

function bindingNames(name: ts.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap((el) => (ts.isOmittedExpression(el) ? [] : bindingNames(el.name)));
}

/** Content names plus every variable assigned from an expression that uses one. */
function taintedNames(file: ts.SourceFile): Set<string> {
    const tainted = new Set(CONTENT_NAMES);
    const flows: { targets: string[]; from: ts.Node }[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && node.initializer) {
            flows.push({ targets: bindingNames(node.name), from: node.initializer });
        } else if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isIdentifier(node.left)
        ) {
            flows.push({ targets: [node.left.text], from: node.right });
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    for (let grew = true; grew; ) {
        grew = false;
        for (const { targets, from } of flows) {
            if (targets.every((t) => tainted.has(t)) || !references(from, tainted)) continue;
            for (const t of targets) tainted.add(t);
            grew = true;
        }
    }
    return tainted;
}

interface Scan {
    calls: number;
    offending: string[];
}

/** Applies both rules to one file's source. */
function scan(name: string, source: string): Scan {
    const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
    const tainted = taintedNames(file);
    const result: Scan = { calls: 0, offending: [] };
    const where = (node: ts.Node): string =>
        `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.parent.getText()}`;
    const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === "console") {
            const access = node.parent;
            const call = access.parent;
            const direct =
                ts.isPropertyAccessExpression(access) &&
                access.expression === node &&
                !access.questionDotToken &&
                ts.isIdentifier(access.name) &&
                call !== undefined &&
                ts.isCallExpression(call) &&
                call.expression === access &&
                !call.questionDotToken;
            if (!direct) {
                result.offending.push(`indirect console use at ${where(node)}`);
            } else {
                result.calls++;
                if (call.arguments.some((arg) => references(arg, tainted))) {
                    result.offending.push(`content logged at ${where(access)}`);
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return result;
}

const files = sourceFiles(MODULE_DIR).map((full) => ({
    name: path.relative(MODULE_DIR, full),
    source: readFileSync(full, "utf8"),
}));

describe("BUG-0372: no chat message content in the SpacetimeDB module's logs", () => {
    it("scans the whole module, nested directories included", () => {
        const names = files.map((f) => f.name);
        expect(names).toEqual(expect.arrayContaining(["index.ts", "rateLimit.ts"]));
        expect(files.reduce((n, f) => n + scan(f.name, f.source).calls, 0)).toBeGreaterThan(0);
    });

    it("passes no message text, row or message object to a log call", () => {
        expect(files.flatMap((f) => scan(f.name, f.source).offending)).toEqual([]);
    });

    describe("the scanner itself", () => {
        const verdict = (source: string): string[] => scan("probe.ts", source).offending;

        it.each([
            ["the original BUG-0372 line", "console.info(`Message from ${senderId}: ${text}`);"],
            ["a parenthesis inside a string", 'console.log("failed)", text);'],
            ["a field of a row", "console.log(row.text);"],
            ["a shorthand property", "console.log({ text });"],
            ["an alias", "const t = text; console.log(t);"],
            ["an alias of an alias", "let a; a = sanitized.trim(); const b = `${a}!`; console.warn(b);"],
            ["a destructured field", "const { text: body } = row; console.log(body);"],
            ["an alias assigned before its source is", "let b; let a; b = a; a = text; console.log(b);"],
        ])("refuses content logged as %s", (_label, source) => {
            expect(verdict(source)).not.toEqual([]);
        });

        // Harmless arguments: these are refused for the shape of the call alone.
        it.each([
            ["a destructured console", "const { log } = console; log(senderId);"],
            ["bracket access", 'console["log"](senderId);'],
            ["an optional call", "console.log?.(senderId);"],
            ["an optional receiver", "console?.log(senderId);"],
            ["call/apply", "console.log.call(console, senderId);"],
            ["a tagged template", "console.log`${senderId}`;"],
            ["console passed along", "const sink = console; sink.log(senderId);"],
        ])("refuses %s, whatever it logs", (_label, source) => {
            const found = verdict(source);
            expect(found).not.toEqual([]);
            expect(found.filter((f) => !f.startsWith("indirect console use"))).toEqual([]);
        });

        it("finds a source file in a nested directory", () => {
            const root = mkdtempSync(path.join(tmpdir(), "bug0372-"));
            try {
                mkdirSync(path.join(root, "reducers"));
                writeFileSync(path.join(root, "reducers", "chat.ts"), "");
                writeFileSync(path.join(root, "notes.md"), "");
                expect(sourceFiles(root)).toEqual([path.join(root, "reducers", "chat.ts")]);
            } finally {
                rmSync(root, { recursive: true, force: true });
            }
        });

        it.each([
            ["fixed wording that says message", "console.info(`Erasure: deleted ${deletedMessages} message(s)`);"],
            ["an error's message field", 'console.error("send failed", err.message);'],
            ["a key named message", 'console.error({ message: "rate limited" });'],
            ["the sender", "console.info(`Client connected: ${ctx.sender}`);"],
            ["comments and strings naming content", '// console.log(text)\nconsole.info("text row msg");'],
        ])("allows %s", (_label, source) => {
            expect(verdict(source)).toEqual([]);
        });
    });
});
