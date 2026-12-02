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
 * Wave 2b — Static TypeScript & Svelte AST Architecture Proofs (ADR-0001 & ADR-0003)
 *
 * Mechanises the two core data & edition boundaries via `svelte/compiler`
 * (`parse`) and the TypeScript compiler AST (`ts.createSourceFile`):
 *
 *   1. ADR-0003 (Edition Boundary):
 *      Core code (Calculator, Risk Engine, Journal, Presets, Notes, Settings,
 *      Exchange integrations, Indicators, OMS, Alerts, Grid, UI) MUST NEVER
 *      import `src/lib/spacetimedb/` or `src/services/cloudService.ts` — not
 *      even as a type import, `import("...").T`, `import = require(...)`, or
 *      dynamic `import()`. Core & Class-A modules also may not transitively
 *      pull Global Chat (`chat.svelte.ts` / `CloudTab.svelte`) outside audited
 *      UI shell mount points.
 *
 *   2. ADR-0001 (Local-First Class-A Isolation):
 *      Server-backed modules (`src/services/cloudService.ts`,
 *      `src/services/cloudHost.ts`, `src/stores/chat.svelte.ts`,
 *      `src/components/settings/tabs/CloudTab.svelte`, `src/lib/spacetimedb/**`,
 *      `server/spacetimedb/**`) MUST NEVER import Class-A credential, journal,
 *      preset, note, watchlist, or execution modules.
 *
 * Both AST scanners and all allowlists/module lists carry anti-vacuity &
 * anti-staleness checks so silent regressions or stale paths fail immediately.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";
import { parse as parseSvelte } from "svelte/compiler";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC_ROOT = path.join(REPO_ROOT, "src");
const SERVER_SPACETIMEDB_ROOT = path.join(REPO_ROOT, "server", "spacetimedb", "src");

interface ImportSite {
    specifier: string;
    line: number;
    kind:
        | "import"
        | "import-type-query"
        | "import-equals"
        | "export"
        | "dynamic-import"
        | "require";
}

interface ScriptChunk {
    code: string;
    lineOffset: number;
}

/**
 * Extract `<script>` and `<script module>` blocks from a Svelte file using the
 * official `svelte/compiler` parser so attributes (e.g. `generics="...<...>"`),
 * string literals containing `</script>`, and `</script >` are handled accurately
 * with exact 1-based line offsets.
 */
function extractSvelteScripts(source: string, filePath: string): ScriptChunk[] {
    const ast = parseSvelte(source, { filename: filePath });
    const chunks: ScriptChunk[] = [];

    for (const block of [ast.module, ast.instance]) {
        if (!block?.content) continue;
        const { start, end } = block.content as { start: number; end: number };
        const code = source.slice(start, end);
        const lineOffset = source.slice(0, start).split("\n").length - 1;
        chunks.push({ code, lineOffset });
    }

    return chunks;
}

function scanTsChunk(
    code: string,
    lineOffset: number,
    filePath: string,
    found: ImportSite[],
): void {
    if (!code.trim()) return;

    const sf = ts.createSourceFile(
        filePath,
        code,
        ts.ScriptTarget.Latest,
        true,
        filePath.endsWith(".js") || filePath.endsWith(".mjs")
            ? ts.ScriptKind.JS
            : ts.ScriptKind.TS,
    );

    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.moduleSpecifier.text,
                line: lineOffset + line + 1,
                kind: "import",
            });
        } else if (
            ts.isImportTypeNode(node) &&
            ts.isLiteralTypeNode(node.argument) &&
            ts.isStringLiteral(node.argument.literal)
        ) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.argument.literal.text,
                line: lineOffset + line + 1,
                kind: "import-type-query",
            });
        } else if (
            ts.isImportEqualsDeclaration(node) &&
            ts.isExternalModuleReference(node.moduleReference) &&
            ts.isStringLiteral(node.moduleReference.expression)
        ) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.moduleReference.expression.text,
                line: lineOffset + line + 1,
                kind: "import-equals",
            });
        } else if (
            ts.isExportDeclaration(node) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
        ) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            found.push({
                specifier: node.moduleSpecifier.text,
                line: lineOffset + line + 1,
                kind: "export",
            });
        } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
            const firstArg = node.arguments[0];
            if (ts.isStringLiteralLike(firstArg)) {
                if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    found.push({
                        specifier: firstArg.text,
                        line: lineOffset + line + 1,
                        kind: "dynamic-import",
                    });
                } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    found.push({
                        specifier: firstArg.text,
                        line: lineOffset + line + 1,
                        kind: "require",
                    });
                }
            }
        }
        ts.forEachChild(node, visit);
    };

    visit(sf);
}

/**
 * Parse a TS/JS/Svelte source with `svelte/compiler` + TypeScript compiler AST
 * and return every module specifier reached via `import`, `import("...").T`,
 * `import x = require("...")`, `export ... from`, dynamic `import("...")`,
 * or `require("...")`.
 */
export function extractAstImports(source: string, filePath: string): ImportSite[] {
    const found: ImportSite[] = [];
    if (filePath.endsWith(".svelte")) {
        for (const chunk of extractSvelteScripts(source, filePath)) {
            scanTsChunk(chunk.code, chunk.lineOffset, `${filePath}.ts`, found);
        }
        return found;
    }

    scanTsChunk(source, 0, filePath, found);
    return found;
}

function walkSourceFiles(dir: string): string[] {
    if (!existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (
                entry.name === "node_modules" ||
                entry.name === "__fixtures__" ||
                full === path.join(SRC_ROOT, "tests")
            ) {
                continue;
            }
            results.push(...walkSourceFiles(full));
        } else if (/\.(ts|js|mjs|svelte)$/.test(entry.name)) {
            if (entry.name.endsWith(".d.ts")) continue;
            if (/\.(test|spec|bench)\.(ts|js|mjs)$/.test(entry.name)) continue;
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
    // Strip trailing query/hash (?raw, #fragment) without truncating a leading `#lib` alias.
    const suffixIdx = specifier.search(/[?#]/);
    const clean = suffixIdx > 0 ? specifier.slice(0, suffixIdx) : specifier;
    if (clean === "#lib" || clean === "$lib") {
        return "src/lib/index";
    }
    if (clean.startsWith("$lib/") || clean.startsWith("#lib/")) {
        return path.posix
            .normalize(`src/lib/${clean.slice(5)}`)
            .replace(/\.(ts|js|mjs|svelte)$/, "");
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

function isCloudWrapperTarget(normalized: string): boolean {
    return (
        normalized === "src/stores/chat" ||
        normalized === "src/stores/chat.svelte" ||
        normalized === "src/components/settings/tabs/CloudTab"
    );
}

/**
 * Class-A modules (ADR-0001) that hold or process secrets, journal entries,
 * exchange accounts, presets, notes, watchlists (ADR-0004), backups, or live/bot execution.
 */
const CLASS_A_MODULES = [
    "src/services/cryptoService",
    "src/stores/settings/secretsLoader",
    "src/stores/settings/accounts",
    "src/stores/settings/aiProviders",
    "src/lib/ai/aiProviders",
    "src/services/tradeService",
    "src/services/omsService",
    "src/services/orderGate",
    "src/services/orderPlacementService",
    "src/services/orderAuditService",
    "src/services/paperTradingService",
    "src/services/paperJournalService",
    "src/services/backupService",
    "src/services/autoBackupService.svelte",
    "src/services/fileTargetBackupService.svelte",
    "src/stores/journal.svelte",
    "src/stores/preset.svelte",
    "src/stores/notes.svelte",
    "src/stores/paperTrading.svelte",
    "src/stores/trade.svelte",
    "src/stores/riskLimits.svelte",
    "src/stores/drawings.svelte",
    "src/stores/favorites.svelte",
    "src/stores/externalChannels.svelte",
    "src/stores/externalDeliveryLog.svelte",
    "src/services/alertEngine/armRule",
    "src/services/alertEngine/botStore",
    "src/services/alertEngine/gridStore",
    "src/services/alertEngine/ruleStateStore",
    "src/services/alertEngine/shadowLedger",
    "src/services/alertEngine/botGuardStore",
    "src/services/alertEngine/botOrders",
    "src/services/alertEngine/botExits",
    "src/services/alertEngine/gridRuntime",
];

function classAModuleExists(prefix: string): boolean {
    const absBase = path.join(REPO_ROOT, prefix);
    if (existsSync(absBase) && statSync(absBase).isDirectory()) return true;
    return [".ts", ".js", ".mjs", ".svelte"].some((ext) => existsSync(`${absBase}${ext}`));
}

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

/**
 * Audited mount points that render the optional Global Chat (Class B) pane or
 * hand its transcript to the assistant window — gracefully no-oping when cloud
 * is disabled. No other core or Class-A file may import `chat.svelte` or
 * `CloudTab.svelte`. `AssistantWindow` no longer imports the chat store: it
 * asks `chatTranscriptPort()`, and `src/stores/chatTranscriptPort.ts` is the one
 * adapter that binds it — imported only by the lazily loaded chat mount.
 */
const UI_CLOUD_SHELL_MOUNTS = new Set([
    "src/components/settings/SettingsContent.svelte",
    "src/components/shared/windows/AssistantView.svelte",
    "src/stores/chatTranscriptPort.ts",
]);

function isInSpacetimeBindings(relPath: string): boolean {
    return relPath.startsWith("src/lib/spacetimedb/");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AST scanner self-tests (anti-vacuity)", () => {
    it("detects static, type-query, import-equals, re-export, dynamic, require, and alias-traversal imports", () => {
        const fakeTsFile = path.join(SRC_ROOT, "stores", "fake.ts");
        const tsViolations = [
            `import { cloudService } from "../services/cloudService";`,
            `import type { DbConnection } from "../lib/spacetimedb";`,
            `type S = import("../services/cloudService").CloudStatus;`,
            `import c = require("../services/cloudService");`,
            `export { cloudService } from "../services/cloudService";`,
            `const mod = await import("../services/cloudService");`,
            `const st = require("spacetimedb");`,
            `import { cloudService as cs } from "$lib/../services/cloudService";`,
            `import { cloudService as cs2 } from "#lib/../services/cloudService";`,
        ];

        for (const snippet of tsViolations) {
            const sites = extractAstImports(snippet, fakeTsFile);
            expect(sites.length).toBeGreaterThan(0);
            expect(
                sites.some((s) => isServerModuleTarget(normalizeSpecifier(fakeTsFile, s.specifier))),
                `Failed for snippet: ${snippet} (sites=${JSON.stringify(sites.map((s) => normalizeSpecifier(fakeTsFile, s.specifier)))})`,
            ).toBe(true);
        }
    });

    it("parses multi-script Svelte components, generics attributes, and </script > without line skew", () => {
        const fakeSvelte = path.join(SRC_ROOT, "components", "shared", "Fake.svelte");
        const svelteSource = [
            `<script module lang="ts">`,
            `  export const tag = "module-ok";`,
            `</script >`,
            `<script lang="ts" generics="T extends Record<string, unknown>">`,
            `  import { cloudService } from "../../services/cloudService";`,
            `</script>`,
            `<p>Hi</p>`,
        ].join("\n");

        const sites = extractAstImports(svelteSource, fakeSvelte);
        expect(sites).toHaveLength(1);
        expect(sites[0].line).toBe(5);
        expect(
            isServerModuleTarget(normalizeSpecifier(fakeSvelte, sites[0].specifier)),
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
            // Fast pre-filter: a file without any of these tokens cannot import a
            // server module or cloud wrapper; matching files are parsed via full AST.
            if (
                !source.includes("spacetimedb") &&
                !source.includes("cloudService") &&
                !source.includes("chat.svelte") &&
                !source.includes("CloudTab")
            ) {
                continue;
            }

            const sites = extractAstImports(source, absPath);
            for (const site of sites) {
                const normalized = normalizeSpecifier(absPath, site.specifier);
                if (isServerModuleTarget(normalized)) {
                    breaches.push(`${relPath}:${site.line} (${site.kind}) -> ${site.specifier}`);
                } else if (
                    isCloudWrapperTarget(normalized) &&
                    !UI_CLOUD_SHELL_MOUNTS.has(relPath)
                ) {
                    breaches.push(`${relPath}:${site.line} (transitive-cloud-wrapper) -> ${site.specifier}`);
                }
            }
        }

        expect(breaches).toEqual([]);
    });

    it("keeps SERVER_MODULE_ALLOWLIST and UI_CLOUD_SHELL_MOUNTS honest", () => {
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

        for (const relPath of UI_CLOUD_SHELL_MOUNTS) {
            const absPath = path.join(REPO_ROOT, relPath);
            expect(existsSync(absPath)).toBe(true);

            const source = readFileSync(absPath, "utf-8");
            const sites = extractAstImports(source, absPath);
            const stillMounts = sites.some((s) =>
                isCloudWrapperTarget(normalizeSpecifier(absPath, s.specifier)),
            );
            expect(stillMounts).toBe(true);
        }
    });
});

describe("ADR-0001 Local-First Class-A Isolation (server/cloud modules never import Class-A stores)", () => {
    it("verifies every CLASS_A_MODULES entry resolves to a real module (anti-staleness)", () => {
        const missing = CLASS_A_MODULES.filter((prefix) => !classAModuleExists(prefix));
        expect(missing).toEqual([]);
    });

    it("forbids cloudService, cloudHost, chat/CloudTab, src/lib/spacetimedb, and server/spacetimedb from importing Class-A modules", () => {
        const serverFiles = [
            ...[...SERVER_MODULE_ALLOWLIST].map((rel) => path.join(REPO_ROOT, rel)),
            path.join(SRC_ROOT, "services", "cloudHost.ts"),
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
