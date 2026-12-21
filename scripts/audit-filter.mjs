#!/usr/bin/env node
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
 * or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public
 * License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * audit-filter.mjs — pre-filter for Gortex `analyze` output (health, hotspots,
 * cycles).
 *
 * WHY THIS EXISTS
 *
 * The W0 audit (2026-12-21) read every raw signal back to source and found the
 * metrics are dominated by two artefacts:
 *
 *   - Test rows: 9 of 20 hotspot rows live in `*.test.*` files; the
 *     health worst list was 3 test symbols out of 5.
 *   - Generic-name collisions: 8 of 16 cycles were false edges, created when
 *     a member call such as `window.crypto.subtle.decrypt(...)`,
 *     `url.searchParams.get(...)`, THREE's `geometry.dispose()` or a port's
 *     `clearHistory()` resolves to a same-named method elsewhere.
 *
 * Acting on the raw lists would spend money-path review effort on artefacts.
 * This filter pre-sorts rows so a human/agent only source-reads the survivors.
 *
 * WHAT IT DOES NOT DO
 *
 * It never decides "defect" or "no defect". `review_required` means "read the
 * source now"; `pre_filtered` means "an artefact pattern was detected — still
 * counted in the summary, skipped only as a reading candidate". Receiver
 * mismatches (subtle.decrypt) cannot be proven from names alone, so survivors
 * always need a source read. Generic-name production symbols (e.g. a heavily
 * used `set`) stay visible in the counts for exactly that reason.
 *
 * Exact-match only: `getOrFetch` and `setItem` are not generic, `get` and
 * `set` are. Substring matching would silently drop real offenders.
 *
 * CLI
 *
 *   node scripts/audit-filter.mjs <gcx1-or-json-file>
 *
 * Input: a saved `analyze` GCX1 TSV block (header line `fields=...` plus
 * tab-separated rows) or a JSON array of row objects. Cycles are detected by a
 * `nodes` field. The report is informational; exit code is always 0 — this
 * is a sorting aid, not a gate.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/**
 * Names observed to collide across receivers in the W0 audit, plus the
 * generic verbs that dominate the hotspot/health worst lists. Membership is
 * exact (after `@line` stripping), never substring.
 */
export const GENERIC_NAMES = Object.freeze([
  "add",
  "clear",
  "clearHistory",
  "click",
  "decrypt",
  "delete",
  "dispose",
  "find",
  "get",
  "gt",
  "has",
  "length",
  "new",
  "now",
  "parse",
  "push",
  "set",
  "toString",
  "validate",
]);

const GENERIC = new Set(GENERIC_NAMES);

const TEST_PATH_PATTERNS = Object.freeze([
  /(?:^|\/)tests?\//,
  /\.test\.[a-z]+$/,
  /\.spec\.[a-z]+$/,
  /\.bench\.[a-z]+$/,
  /\.typecheck\.ts$/,
]);

/** True for test/bench/typecheck-only paths that must not seed findings. */
export function isTestPath(filePath) {
  if (!filePath) return false;
  // Accept symbol ids ("src/x.test.ts::open"): the path ends at "::".
  const pathOnly = String(filePath).split("::")[0];
  const normalized = pathOnly.split(path.sep).join("/");
  return TEST_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * The bare symbol name of an `analyze` id or plain name:
 * `pkg/src/x.ts::Class.method@12` -> `method`, `_.subscribe@21` -> `subscribe`.
 */
export function symbolName(value) {
  if (!value) return "";
  let name = String(value);
  const scope = name.lastIndexOf("::");
  if (scope >= 0) name = name.slice(scope + 2);
  name = name.split("@")[0];
  const dot = name.lastIndexOf(".");
  if (dot >= 0) name = name.slice(dot + 1);
  return name;
}

/** Exact membership in GENERIC_NAMES (after @line stripping). */
export function isGenericName(value) {
  return GENERIC.has(symbolName(value));
}

function rowName(row) {
  return symbolName(row?.name ?? row?.symbol ?? row?.id ?? "");
}

function rowPath(row) {
  return String(row?.path ?? row?.file ?? row?.file_path ?? "");
}

/**
 * Classify one health/hotspot row.
 * Bucket `pre_filtered` carries `test_path` and/or `generic_name` reasons.
 */
export function classifyRow(row) {
  const name = rowName(row);
  const filePath = rowPath(row);
  const reasons = [];
  if (isTestPath(filePath)) reasons.push("test_path");
  if (GENERIC.has(name)) reasons.push("generic_name");
  return {
    bucket: reasons.length > 0 ? "pre_filtered" : "review_required",
    reasons,
    name,
    path: filePath,
    id: row?.id ?? null,
  };
}

/**
 * Classify one cycle. `nodes` are `analyze` symbol ids (or plain names).
 * A single test node contaminates the whole cycle; a single generic node name
 * is already enough to suspect a receiver collision and deprioritise it.
 */
export function classifyCycle(cycle) {
  const nodes = cycle?.nodes ?? cycle?.symbols ?? cycle?.ids ?? [];
  const nodeNames = nodes.map((node) => symbolName(node));
  const reasons = [];
  if (nodes.some((node) => isTestPath(String(node)))) reasons.push("test_node");
  if (nodeNames.some((name) => GENERIC.has(name))) reasons.push("generic_name");
  return {
    bucket: reasons.length > 0 ? "pre_filtered" : "review_required",
    reasons,
    nodeNames,
    nodes,
  };
}

function splitIntoBuckets(classified) {
  const buckets = { review_required: [], pre_filtered: [] };
  for (const entry of classified) buckets[entry.bucket].push(entry);
  return buckets;
}

/** Classify health/hotspot rows into review_required / pre_filtered. */
export function classifyRows(rows) {
  return splitIntoBuckets((rows ?? []).map(classifyRow));
}

/** Classify cycles into review_required / pre_filtered. */
export function classifyCycles(cycles) {
  return splitIntoBuckets((cycles ?? []).map(classifyCycle));
}

/** Bucket counts plus one reason tally, for the report header. */
export function summarise(buckets) {
  const reasons = {};
  for (const bucket of ["review_required", "pre_filtered"]) {
    for (const entry of buckets[bucket] ?? []) {
      for (const reason of entry.reasons) reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
  }
  return {
    review_required: buckets.review_required?.length ?? 0,
    pre_filtered: buckets.pre_filtered?.length ?? 0,
    reasons,
  };
}

/**
 * Parse a GCX1 TSV block (the `analyze` text format) into row objects.
 * The header line carries `fields=a,b,c`; every following non-empty line is
 * split on tabs. Lines before the header (prose) are ignored.
 */
export function parseGcx1(text) {
  const lines = String(text).split("\n");
  const headerAt = lines.findIndex((line) => line.includes("fields="));
  if (headerAt < 0) return [];
  const match = lines[headerAt].match(/fields=([^\s]+)/);
  if (!match) return [];
  const fields = match[1].split(",");
  return lines
    .slice(headerAt + 1)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const values = line.split("\t");
      const row = {};
      fields.forEach((field, i) => {
        row[field] = values[i] ?? "";
      });
      row.nodes = row.nodes ? row.nodes.split(",").filter(Boolean) : row.nodes;
      return row;
    });
}

/** Detect and classify saved analyze output (GCX1 text or JSON array). */
export function classifyText(text) {
  const trimmed = String(text).trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const data = JSON.parse(trimmed);
    const rows = Array.isArray(data) ? data : data.rows ?? data.items ?? [];
    const isCycleShape = rows.some((row) => Array.isArray(row?.nodes));
    return isCycleShape ? classifyCycles(rows) : classifyRows(rows);
  }
  const rows = parseGcx1(trimmed);
  const isCycleShape = rows.some((row) => Array.isArray(row?.nodes));
  return isCycleShape ? classifyCycles(rows) : classifyRows(rows);
}

function printReport(buckets, kind) {
  const summary = summarise(buckets);
  console.log(
    `audit-filter (${kind}): review_required=${summary.review_required} pre_filtered=${summary.pre_filtered}`,
  );
  for (const [reason, count] of Object.entries(summary.reasons).sort()) {
    console.log(`  reason ${reason}: ${count}`);
  }
  console.log("\nreview_required (source-read these):");
  for (const entry of buckets.review_required) {
    console.log(`  - ${entry.id ?? entry.nodeNames?.join(" <-> ") ?? entry.name}  ${entry.path ?? ""}`);
  }
  console.log("\npre_filtered (artefact pattern, counted not read):");
  for (const entry of buckets.pre_filtered) {
    console.log(
      `  - ${entry.id ?? entry.nodeNames?.join(" <-> ") ?? entry.name}  [${entry.reasons.join(",")}]`,
    );
  }
}

function main(argv) {
  const file = argv.find((arg) => !arg.startsWith("--"));
  if (!file) {
    console.error("usage: node scripts/audit-filter.mjs <gcx1-or-json-file>");
    process.exit(2);
  }
  const text = readFileSync(file, "utf8");
  const buckets = classifyText(text);
  const kind = buckets.review_required.some((e) => e.nodeNames) ? "cycles" : "rows";
  printReport(buckets, kind);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
