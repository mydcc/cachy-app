#!/usr/bin/env node
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * Proves that each Quint invariant is load-bearing: a deliberate mutation of
 * the guard it depends on must make the model checker report a violation.
 * A green `verify:quint` only says the model agrees with itself; this says the
 * invariants would notice if it stopped agreeing with production.
 *
 * Each mutation replaces exactly one snippet (the run fails if the snippet is
 * missing or ambiguous, so a refactor of the spec cannot silently retire a
 * mutation) and checks the one invariant it targets, under a fixed seed.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const QUINT_BIN = join(ROOT, "node_modules", ".bin", "quint");
const STEP_TIMEOUT_MS = 300_000;
const SEED = "0x2026";
const SAMPLES = "2000";
const STEPS = "30";

const PLACEMENT = join(ROOT, "docs", "verification", "quint", "order_placement_attach.qnt");

const MUTATIONS = [
  {
    name: "a pre-existing stop counts as this request's (BUG-0502 identity)",
    spec: PLACEMENT,
    invariant: "invProtectedClaimHasOwnStop",
    from: "pure def matchesIntent(c: Cand): bool = c.isNew and c.priceSideOk",
    to: "pure def matchesIntent(c: Cand): bool = c.priceSideOk",
  },
  {
    name: "a stop at the wrong price or side counts (BUG-0502 price/side)",
    spec: PLACEMENT,
    invariant: "invProtectedClaimHasOwnStop",
    from: "pure def matchesIntent(c: Cand): bool = c.isNew and c.priceSideOk",
    to: "pure def matchesIntent(c: Cand): bool = c.isNew",
  },
  {
    name: "a stop on another known position counts (BUG-0524)",
    spec: PLACEMENT,
    invariant: "invProtectedClaimHasOwnStop",
    from: "c.pos == PosNone or res != PosKnown or c.pos == PosOwn",
    to: "true",
  },
  {
    name: "a missing stop is not reported as unprotected",
    spec: PLACEMENT,
    invariant: "invOpenEntryNeverSilent",
    from: "resUnprotected' = (wantsStop and not(stopFound)),",
    to: "resUnprotected' = false,",
  },
  {
    name: "a timed-out entry is reported as plainly rejected",
    spec: PLACEMENT,
    invariant: "invOpenEntryNeverSilent",
    from: "resStatusUnknown' = (outcome == EntryUnknownLanded or outcome == EntryUnknownLost),",
    to: "resStatusUnknown' = false,",
  },
  {
    name: "stop retries are unbounded",
    spec: PLACEMENT,
    invariant: "invEntryOnceNeverClosedRetriesBounded",
    from: "not(stopSettled) and attempt < STOP_RETRY_ATTEMPTS and replacePossible",
    to: "not(stopSettled) and replacePossible",
  },
  {
    name: "a venue without a standalone path is retried anyway (BUG-0503)",
    spec: PLACEMENT,
    invariant: "invEntryOnceNeverClosedRetriesBounded",
    from: "not(stopSettled) and attempt < STOP_RETRY_ATTEMPTS and replacePossible",
    to: "not(stopSettled) and attempt < STOP_RETRY_ATTEMPTS",
  },
  {
    name: "the stop retry re-sends the entry",
    spec: PLACEMENT,
    invariant: "invEntryOnceNeverClosedRetriesBounded",
    from: "    replaceCalls' = replaceCalls + 1,\n",
    to: "    replaceCalls' = replaceCalls + 1,\n    entrySends' = entrySends + 1,\n",
    dropAfter: "    entrySends' = entrySends,\n    autoCloses' = autoCloses,\n    claimByOwn' = claimByOwn,",
    dropTo: "    autoCloses' = autoCloses,\n    claimByOwn' = claimByOwn,",
  },
  {
    name: "an unprotected entry is closed automatically",
    spec: PLACEMENT,
    invariant: "invEntryOnceNeverClosedRetriesBounded",
    from: "      entrySends' = entrySends,\n      autoCloses' = autoCloses,\n      replaceCalls' = replaceCalls,\n      unchangedConfig,\n      unchangedVenue,",
    to: "      entrySends' = entrySends,\n      autoCloses' = if (not(stopSettled) and not(retry)) autoCloses + 1 else autoCloses,\n      replaceCalls' = replaceCalls,\n      unchangedConfig,\n      unchangedVenue,",
  },
  {
    name: "a take-profit is reported attached without a resting target",
    spec: PLACEMENT,
    invariant: "invTargetClaimHasRestingOwnTarget",
    from: "val targetFound = wantsTarget and ownTarget == PlanResting",
    to: "val targetFound = wantsTarget",
  },
  {
    name: "a rejected entry is reported as placed",
    spec: PLACEMENT,
    invariant: "invEntryClaimHasEntry",
    from: "resEntryPlaced' = (accepted and not(wantsStop) and not(wantsTarget)),",
    to: "resEntryPlaced' = true,",
  },
  {
    name: "a rejected entry opens a position",
    spec: PLACEMENT,
    invariant: "invRejectedEntryLeavesNothing",
    from: "val opened = accepted or outcome == EntryUnknownLanded",
    to: "val opened = outcome != EntryUnknownLost",
  },
];

function replaceOnce(source, from, to, label) {
  const count = source.split(from).length - 1;
  if (count !== 1) {
    console.error(`Mutation "${label}": expected exactly one match, found ${count}:\n${from}`);
    process.exit(1);
  }
  return source.replace(from, to);
}

const workDir = mkdtempSync(join(tmpdir(), "quint-mutations-"));
let failures = 0;

try {
  for (const mutation of MUTATIONS) {
    let source = readFileSync(mutation.spec, "utf8");
    source = replaceOnce(source, mutation.from, mutation.to, mutation.name);
    if (mutation.dropAfter) {
      source = replaceOnce(source, mutation.dropAfter, mutation.dropTo, mutation.name);
    }
    const mutated = join(workDir, basename(mutation.spec));
    writeFileSync(mutated, source);

    const result = spawnSync(
      QUINT_BIN,
      [
        "run",
        "--backend=typescript",
        `--invariant=${mutation.invariant}`,
        `--seed=${SEED}`,
        `--max-samples=${SAMPLES}`,
        `--max-steps=${STEPS}`,
        "--verbosity=1",
        mutated,
      ],
      { cwd: ROOT, encoding: "utf8", env: process.env, timeout: STEP_TIMEOUT_MS },
    );
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    // Only a reported violation counts: a typecheck error also exits non-zero.
    const violated = result.status !== 0 && /\[violation\]|invariant violated/i.test(output);
    console.log(`${violated ? "ok  " : "FAIL"} ${mutation.invariant} <- ${mutation.name}`);
    if (!violated) {
      failures += 1;
      process.stdout.write(output);
    }
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} mutation(s) survived: the invariant they target does not guard what it claims to.`);
  process.exit(1);
}
console.log(`\nAll ${MUTATIONS.length} mutations were caught.`);
