#!/usr/bin/env node
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * Runs Quint typecheck, deterministic scenario tests, and bounded randomized
 * invariant checking across every specification under docs/verification/quint/.
 *
 * Defaults to `--backend=typescript` so CI and offline environments never
 * download an external evaluator binary at runtime. Set QUINT_BACKEND=rust
 * (and optionally QUINT_SAMPLES=10000) for deeper local runs.
 *
 * Two guards keep the gate honest, mirroring `audit-account-state.mjs --selftest`:
 *   1. Every `run` in a spec must end in `Test`, because `quint test` silently
 *      selects nothing else (default `--match '.*Test'`) and a skipped scenario
 *      looks exactly like a passing one.
 *   2. A known-bad fixture must be rejected before the real specs are trusted,
 *      so an emptied invariant cannot turn the job into a permanent pass.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const QUINT_DIR = join(ROOT, "docs", "verification", "quint");
const SELFTEST_SPEC = join(QUINT_DIR, "fixtures", "known_bad.qnt");
const SELFTEST_INVARIANT = "invNeverReached";
const QUINT_BIN = join(ROOT, "node_modules", ".bin", "quint");
const STEP_TIMEOUT_MS = 300_000;

const backend = process.env.QUINT_BACKEND || "typescript";
const maxSamples = process.env.QUINT_SAMPLES || (backend === "rust" ? "10000" : "500");
const maxSteps = process.env.QUINT_STEPS || (backend === "rust" ? "40" : "30");
const invariant = process.env.QUINT_INVARIANT || "invAllSafety";

const specs = readdirSync(QUINT_DIR)
  .filter((name) => name.endsWith(".qnt"))
  .sort()
  .map((name) => join(QUINT_DIR, name));

if (specs.length === 0) {
  console.error(`No .qnt specifications found in ${QUINT_DIR}`);
  process.exit(1);
}

function spawnQuint(args) {
  return spawnSync(QUINT_BIN, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
    timeout: STEP_TIMEOUT_MS,
  });
}

function runQuint(args) {
  const result = spawnQuint(args);
  if (result.error) {
    console.error(`Failed to execute quint: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function runQuintExpectingViolation(args) {
  const result = spawnSync(QUINT_BIN, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
    timeout: STEP_TIMEOUT_MS,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) {
    console.error(`Failed to execute quint: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status === 0) {
    process.stdout.write(output);
    console.error(
      "Quint self-test failed: a deliberately violated invariant was reported as safe. " +
        "The invariant check proves nothing until this is fixed.",
    );
    process.exit(1);
  }
  // A missing fixture, a syntax error or a typo'd invariant also exits non-zero.
  // Only a real violation makes this a passing negative control.
  if (!/invariant violated|\[violation\]/i.test(output)) {
    process.stdout.write(output);
    console.error(
      "Quint self-test failed: quint exited non-zero without reporting a violation. " +
        "That is a tool or fixture error, not a passing control.",
    );
    process.exit(1);
  }
  process.stdout.write(output);
}

// `quint test` only runs scenarios whose name matches its default `--match '.*Test'`
// and reports nothing about the ones it skipped.
function assertScenarioNamesSelected(spec) {
  const source = readFileSync(spec, "utf8");
  const names = [...source.matchAll(/^\s*run\s+([A-Za-z0-9_]+)\s*=/gm)].map((match) => match[1]);
  const skipped = names.filter((name) => !name.endsWith("Test"));
  if (skipped.length > 0) {
    console.error(
      `${spec}: scenario(s) not selected by \`quint test\` (name must end in "Test"): ${skipped.join(", ")}`,
    );
    process.exit(1);
  }
}

// Negative control: the fixture's invariant is false one step after init, so a
// working evaluator must report a violation and exit non-zero.
console.log("\n=== Quint self-test: a violated invariant must be reported ===");
runQuintExpectingViolation([
  "run",
  `--backend=${backend}`,
  `--invariant=${SELFTEST_INVARIANT}`,
  "--max-samples=10",
  "--max-steps=5",
  "--verbosity=0",
  SELFTEST_SPEC,
]);

for (const spec of specs) {
  console.log(`\n=== Quint verification: ${spec} (backend=${backend}) ===`);
  assertScenarioNamesSelected(spec);
  runQuint(["typecheck", spec]);
  runQuint(["test", `--backend=${backend}`, spec]);
  runQuint([
    "run",
    `--backend=${backend}`,
    `--invariant=${invariant}`,
    `--max-samples=${maxSamples}`,
    `--max-steps=${maxSteps}`,
    "--verbosity=1",
    spec,
  ]);
}
