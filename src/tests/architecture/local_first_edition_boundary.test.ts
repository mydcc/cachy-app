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

// @vitest-environment node

/*
 * Wave 2b — Static TypeScript AST Architecture Proofs (ADR-0001 & ADR-0003)
 *
 * Mechanises the two core data & edition boundaries via the TypeScript
 * compiler AST (`ts.createSourceFile`), including `<script>` blocks extracted
 * from `.svelte` files:
 *
 *   1. ADR-0003 (Edition Boundary):
 *      Core code (Calculator, Risk Engine, Journal, Presets, Notes, Settings,
 *      Exchange integrations, Indicators, OMS, Alerts, Grid, UI) MUST NEVER
 *      import `src/lib/spacetimedb/` or `src/services/cloudService.ts` — not
 *      even as a type import or dynamic `import()`. Only the explicit Global
 *      Chat server module files may touch them.
 *
 *   2. ADR-0001 (Local-First Class-A Isolation):
 *      Server-backed modules (`src/services/cloudService.ts`,
 *      `src/lib/spacetimedb/**`, `server/spacetimedb/**`) MUST NEVER import
 *      Class-A credential, journal, preset, note, or execution modules
 *      (`cryptoService`, `secretsLoader`, `journal`, `accounts`, `presets`,
 *      `notes`, `tradeService`, `omsService`, `orderGate`, `paperTrading`).
 *
 * Both AST scanners are self-tested against synthetic violating and compliant
 * sources in the same run so a silent matcher regression fails immediately.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC_ROOT = path.join(REPO_ROOT, "src");
const SERVER_SPACETIMEDB_ROOT = path.join(REPO_ROOT, "server", "spacetimedb", "src");

interface ImportSite {
    specifier: string;
    line: number;
    kind: "import" | "export" | "dynamic-import" | "require";
}

/**
 * Extract all `<script>...</script>` blocks from a Svelte file while keeping
 * line numbers aligned for accurate breach diagnostics.
 */
function extractSvelteScripts(source: string): string {
    const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    const chunks: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = scriptRegex.exec(source))) {
        const prefixLines = source.slice(0, match.index).split("\n").length - 1;
        chunks.push("\n".repeat(prefixLines) + match[1]);
    }
    return chunks.join("\n");
}

/**
 * Parse a TS/JS/Svelte source with the TypeScript compiler AST and return
 * every module specifier reached via `import`, `export ... from`, dynamic
 * `import("...")`, or `require("...")`.
 */
export function extractAstImports(source: string, filePath: string): ImportSite[] {
    const code = filePath.endsWith(".svelte") ? extractSvelteScripts(source) : source;
    if (!code.trim()) return [];

    const sf = ts.createSourceFile(
        filePath,
        code,
        ts.ScriptTarget.Latest,
        true,
        filePath.endsWith(".js") || filePath.endsWith(".mjs")
            ? ts.ScriptKind.JS
            : ts.ScriptKind.TS,
    );

    const found: ImportSite[] = [];

    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.moduleSpecifier.text,
                line: line + 1,
                kind: "import",
            });
        } else if (
            ts.isExportDeclaration(node) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
        ) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.moduleSpecifier.text,
                line: line + 1,
                kind: "export",
            });
        } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
            const firstArg = node.arguments[0];
            if (ts.isStringLiteralLike(firstArg)) {
                if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    found.push({
                        specifier: firstArg.text,
                        line: line + 1,
                        kind: "dynamic-import",
                    });
                } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    found.push({
                        specifier: firstArg.text,
                        line: line + 1,
                        kind: "require",
                    });
                }
            }
        }
        ts.forEachChild(node, visit);
    };

    visit(sf);
    return found;
}

function walkSourceFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === "__fixtures__") continue;
            results.push(...walkSourceFiles(full));
        } else if (/\.(ts|js|mjs|svelte)$/.test(entry.name)) {
            if (/\.(test|spec)\.(ts|js|mjs)$/.test(entry.name)) continue;
            results.push(full);
        }
    }
    return results;
}

/**
 * Resolve a relative or `$lib`/`#lib` specifier to a normalized repo-relative
 * path (without extension), or return the bare package specifier as-is.
 */
function normalizeSpecifier(fromFile: string, specifier: string): string {
    const clean = specifier.split(/[?#]/, 1)[0];
    if (clean.startsWith("$lib/")) {
        return `src/lib/${clean.slice(5)}`.replace(/\.(ts|js|mjs|svelte)$/, "");
    }
    if (clean.startsWith("#lib/")) {
        return `src/lib/${clean.slice(5)}`.replace(/\.(ts|js|mjs|svelte)$/, "");
    }
    if (clean.startsWith(".")) {
        const resolved = path.resolve(path.dirname(fromFile), clean);
        return path
            .relative(REPO_ROOT, resolved)
            .split(path.sep)
            .join("/")
            .replace(/\.(ts|js|mjs|svelte)$/, "");
    }
    return clean;
}

function isServerModuleTarget(normalized: string): boolean {
    return (
        normalized === "spacetimedb" ||
        normalized.startsWith("spacetimedb/") ||
        normalized === "src/lib/spacetimedb" ||
        normalized.startsWith("src/lib/spacetimedb/") ||
        normalized === "src/services/cloudService" ||
        normalized.startsWith("src/services/cloudService/")
    );
}

/**
 * Class-A modules (ADR-0001) that hold or process secrets, journal entries,
 * exchange accounts, presets, notes, or live order execution.
 */
const CLASS_A_MODULES = [
    "src/services/cryptoService",
    "src/services/secretsLoader",
    "src/services/tradeService",
    "src/services/omsService",
    "src/services/orderGate",
    "src/services/orderPlacementService",
    "src/services/paperTradingService",
    "src/services/paperJournalService",
    "src/stores/journal",
    "src/stores/journal.svelte",
    "src/stores/presets",
    "src/stores/presets.svelte",
    "src/stores/notes",
    "src/stores/notes.svelte",
    "src/stores/paperTrading.svelte",
    "src/stores/settings/accounts",
    "src/stores/settings/aiProviders",
];

function isClassATarget(normalized: string): boolean {
    return CLASS_A_MODULES.some(
        (mod) => normalized === mod || normalized.startsWith(`${mod}/`),
    );
}

/**
 * Explicit allowlist of Global Chat (Class B) UI/service module files allowed
 * to import `cloudService` or `src/lib/spacetimedb`. Every entry is verified
 * by the anti-staleness check below.
 */
const SERVER_MODULE_ALLOWLIST = new Set([
    "src/services/cloudService.ts",
    "src/stores/chat.svelte.ts",
    "src/components/settings/tabs/CloudTab.svelte",
]);

function isInSpacetimeBindings(relPath: string): boolean {
    return relPath.startsWith("src/lib/spacetimedb/");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AST scanner self-tests (anti-vacuity)", () => {
    it("detects static, re-export, dynamic, require, and Svelte script imports", () => {
        const tsViolations = [
            `import { cloudService } from "../services/cloudService";`,
            `import type { DbConnection } from "../lib/spacetimedb";`,
            `export { cloudService } from "../services/cloudService";`,
            `const mod = await import("../services/cloudService");`,
            `const st = require("spacetimedb");`,
        ];

        for (const snippet of tsViolations) {
            const sites = extractAstImports(snippet, path.join(SRC_ROOT, "stores", "fake.ts"));
            expect(sites.length).toBeGreaterThan(0);
            expect(
                sites.some((s) => isServerModuleTarget(normalizeSpecifier(path.join(SRC_ROOT, "stores", "fake.ts"), s.specifier))),
            ).toBe(true);
        }

        const svelteViolation = `<script lang="ts">\n  import { cloudService } from "../../services/cloudService";\n</script>\n<p>Hi</p>`;
        const svelteSites = extractAstImports(
            svelteViolation,
            path.join(SRC_ROOT, "components", "shared", "Fake.svelte"),
        );
        expect(
            svelteSites.some((s) =>
                isServerModuleTarget(
                    normalizeSpecifier(path.join(SRC_ROOT, "components", "shared", "Fake.svelte"), s.specifier),
                ),
            ),
        ).toBe(true);
    });

    it("ignores comments and plain strings that merely mention cloudService or spacetimedb", () => {
        const cleanSource = `
            // Never import ../services/cloudService or spacetimedb here.
            const doc = "src/lib/spacetimedb and cloudService are forbidden in core";
            export const label = doc;
        `;
        const sites = extractAstImports(cleanSource, path.join(SRC_ROOT, "lib", "clean.ts"));
        expect(sites).toHaveLength(0);
    });
});

describe("ADR-0003 Edition Boundary (core never imports SpacetimeDB or cloudService)", () => {
    const allSrcFiles = walkSourceFiles(SRC_ROOT);

    it("scans a non-trivial number of core source files", () => {
        expect(allSrcFiles.length).toBeGreaterThan(100);
    });

    it("forbids any core file outside the Global Chat module from importing cloudService or spacetimedb", () => {
        const breaches: string[] = [];

        for (const absPath of allSrcFiles) {
            const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
            if (isInSpacetimeBindings(relPath) || SERVER_MODULE_ALLOWLIST.has(relPath)) {
                continue;
            }

            const source = readFileSync(absPath, "utf-8");
            const sites = extractAstImports(source, absPath);
            for (const site of sites) {
                const normalized = normalizeSpecifier(absPath, site.specifier);
                if (isServerModuleTarget(normalized)) {
                    breaches.push(`${relPath}:${site.line} (${site.kind}) -> ${site.specifier}`);
                }
            }
        }

        expect(breaches).toEqual([]);
    });

    it("keeps SERVER_MODULE_ALLOWLIST honest (every entry exists and still imports a server target)", () => {
        for (const relPath of SERVER_MODULE_ALLOWLIST) {
            const absPath = path.join(REPO_ROOT, relPath);
            expect(existsSync(absPath)).toBe(true);

            const source = readFileSync(absPath, "utf-8");
            const sites = extractAstImports(source, absPath);
            const stillImports = sites.some((s) =>
                isServerModuleTarget(normalizeSpecifier(absPath, s.specifier)),
            );
            expect(stillImports).toBe(true);
        }
    });
});

describe("ADR-0001 Local-First Class-A Isolation (server/cloud modules never import Class-A stores)", () => {
    it("forbids cloudService, src/lib/spacetimedb, and server/spacetimedb from importing Class-A modules", () => {
        const serverFiles = [
            path.join(SRC_ROOT, "services", "cloudService.ts"),
            path.join(SRC_ROOT, "stores", "chat.svelte.ts"),
            ...walkSourceFiles(path.join(SRC_ROOT, "lib", "spacetimedb")),
            ...walkSourceFiles(SERVER_SPACETIMEDB_ROOT),
        ].filter((p) => existsSync(p));

        expect(serverFiles.length).toBeGreaterThan(0);

        const breaches: string[] = [];
        for (const absPath of serverFiles) {
            const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join("/");
            const source = readFileSync(absPath, "utf-8");
            const sites = extractAstImports(source, absPath);

            for (const site of sites) {
                const normalized = normalizeSpecifier(absPath, site.specifier);
                if (isClassATarget(normalized)) {
                    breaches.push(`${relPath}:${site.line} (${site.kind}) -> ${site.specifier}`);
                }
            }
        }

        expect(breaches).toEqual([]);
    });
});
