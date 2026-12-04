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
 *
 * Some violations need a chain of six to eight specific steps that random
 * simulation practically never draws. Those mutations name a `scenario`: a
 * `run …Test` in the spec that drives that chain and asserts nothing but the
 * targeted invariant. The scenario must pass on the real spec (verify:quint
 * runs it) and must fail on the mutated one.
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
const GRID = join(ROOT, "docs", "verification", "quint", "grid_ownership.qnt");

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
  {
    name: "a grid starts beside another grid on the same slot",
    spec: GRID,
    invariant: "invSingleOwner",
    from: "    GRIDS.exists(h => h != g and status.get(h) != SDeleted and occupying(status.get(h))),\n    manualPos.contains(Paper),",
    to: "    false,\n    manualPos.contains(Paper),",
  },
  {
    name: "a grid starts over a manual position",
    spec: GRID,
    invariant: "invSingleOwner",
    from: "    manualPos.contains(Paper),\n    GRIDS.exists(h => h != g and filled",
    to: "    false,\n    GRIDS.exists(h => h != g and filled",
  },
  {
    name: "the paper exchange books a manual order on a grid's slot",
    spec: GRID,
    invariant: "invSingleOwner",
    from: "acct == Paper implies not(reservedByGridOtherThan(MANUAL)),",
    to: "true,",
  },
  {
    name: "the paper exchange books a grid's late order beside a manual position (BUG-0862)",
    spec: GRID,
    invariant: "invSingleOwner",
    scenario: "lateOrderAfterBookResetKeepsOneOwnerTest",
    from: "entry._2 == KOpen implies (status.get(g) == SActive and not(manualHoldsPaper)),",
    to: "true,",
  },
  {
    name: "the paper exchange books the late order of a deleted grid (BUG-0862)",
    spec: GRID,
    invariant: "invNoOwnerlessOrphan",
    scenario: "lateOrderOfDeletedGridLeavesNoOrphanTest",
    from: "entry._2 == KOpen implies (status.get(g) == SActive and not(manualHoldsPaper)),",
    to: "entry._2 == KOpen implies not(manualHoldsPaper),",
  },
  {
    name: "the gate routes a bot order to the live account",
    spec: GRID,
    invariant: "invGridActsOnOwnAccountOnly",
    from: "      gateOk,\n      paperOn,\n",
    to: "      gateOk,\n",
  },
  {
    name: "a stop cancels every order on the symbol, not only its own",
    spec: GRID,
    invariant: "invGridActsOnOwnAccountOnly",
    from: "pure def cancels(g: int, l: Leg): bool = l.owner == g and l.acct == Paper",
    to: "pure def cancels(g: int, l: Leg): bool = true",
  },
  {
    name: "a grid holding orders can be deleted",
    spec: GRID,
    invariant: "invNoOwnerlessOrphan",
    scenario: "leftoverOrderBlocksDeletionTest",
    from: "(status.get(g) == SArmed or status.get(g) == SClosed) and not(gridHolds(g))",
    to: "(status.get(g) == SArmed or status.get(g) == SClosed)",
  },
  {
    name: "the placement plan ignores orders already resting (restart duplicates)",
    spec: GRID,
    invariant: "invNoDuplicateLeg",
    scenario: "restartReconcileKeepsOneOrderPerLevelTest",
    from: ".filter(s => not(legs.exists(l => l.owner == g and l.slot == s and l.acct == Paper)))",
    to: ".filter(s => true)",
  },
  {
    name: "the placement plan re-opens a filled level",
    spec: GRID,
    invariant: "invNoDuplicateLeg",
    from: ".map(s => if (filled.get(g).contains(s)) (s, KClose) else (s, KOpen))",
    to: ".map(s => (s, KOpen))",
  },
  {
    name: "two reconciles of one grid run without its lock",
    spec: GRID,
    invariant: "invNoDuplicateLeg",
    scenario: "concurrentReconcileHeldByLockTest",
    from: "def lockFree(g: int): bool = ops.get(g) == Set()",
    to: "def lockFree(g: int): bool = true",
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

    const typecheck = spawnSync(QUINT_BIN, ["typecheck", mutated], {
      cwd: ROOT, encoding: "utf8", env: process.env, timeout: STEP_TIMEOUT_MS,
    });
    if (typecheck.status !== 0) {
      console.log(`FAIL ${mutation.invariant} <- ${mutation.name} (mutated spec does not typecheck)`);
      process.stdout.write(`${typecheck.stdout ?? ""}${typecheck.stderr ?? ""}`);
      failures += 1;
      continue;
    }
    const args = mutation.scenario
      ? ["test", "--backend=typescript", `--match=^${mutation.scenario}$`, "--verbosity=2", mutated]
      : [
          "run",
          "--backend=typescript",
          `--invariant=${mutation.invariant}`,
          `--seed=${SEED}`,
          `--max-samples=${SAMPLES}`,
          `--max-steps=${STEPS}`,
          "--verbosity=1",
          mutated,
        ];
    const result = spawnSync(QUINT_BIN, args, {
      cwd: ROOT, encoding: "utf8", env: process.env, timeout: STEP_TIMEOUT_MS,
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    // Only a reported violation counts. For a scenario that is QNT508 on an
    // `expect`: a step that merely became disabled (QNT511) proves nothing
    // about the invariant.
    const violated = mutation.scenario
      ? result.status !== 0 &&
        output.includes("QNT508") &&
        new RegExp(`\\.expect\\(${mutation.invariant}\\)`).test(output)
      : result.status !== 0 && /\[violation\]|invariant violated/i.test(output);
    const via = mutation.scenario ? ` [${mutation.scenario}]` : "";
    console.log(`${violated ? "ok  " : "FAIL"} ${mutation.invariant} <- ${mutation.name}${via}`);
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
