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
 */

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const QUINT_DIR = join(ROOT, "docs", "verification", "quint");
const QUINT_BIN = join(ROOT, "node_modules", ".bin", "quint");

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

function runQuint(args) {
  const result = spawnSync(QUINT_BIN, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    console.error(`Failed to execute quint: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

for (const spec of specs) {
  console.log(`\n=== Quint verification: ${spec} (backend=${backend}) ===`);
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
