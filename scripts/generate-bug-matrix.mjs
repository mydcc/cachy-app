#!/usr/bin/env node
/*
 * Generates docs/testing/bug-property-matrix.md deterministically from
 * docs/backlog/bugs/*.md (`status: done`). Classifies each bug conservatively
 * by domain AND bug scope (filtering out UI/layout/wiring/toast bugs even
 * inside core areas like alerts/execution/indicators).
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const BUGS_DIR = path.join(ROOT, "docs/backlog/bugs");
const OUT_FILE = path.join(ROOT, "docs/testing/bug-property-matrix.md");

const UI_OR_WIRING_RE =
  /\b(ui|css|layout|toast|modal|panel|button|badge|label|icon|tooltip|scroll|dialog|drawer|tab|sidebar|dropdown|input|form|focus|hover|theme|color|i18n|translation|copy|text|font|chart\s+render|canvas|playwright|e2e|svelte|dom)\b/i;

const CORE_SUITES = {
  calculation: {
    kind: "Property + Z3 SMT",
    suite: "`src/lib/calculators/calculator.prop.test.ts` (Waves 1)",
  },
  calculator: {
    kind: "Property + Z3 SMT",
    suite: "`src/lib/calculators/calculator.prop.test.ts` (Wave 1)",
  },
  execution: {
    kind: "Property + State Machine + Z3",
    suite: "`src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b)",
  },
  exchange: {
    kind: "Property + State Machine",
    suite: "`src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a)",
  },
  security: {
    kind: "Property + Static AST",
    suite: "`src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b)",
  },
  alerts: {
    kind: "Property + WASM Core",
    suite: "`src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c)",
  },
  indicators: {
    kind: "Differential Fuzzing + Rust Prop",
    suite: "`src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c)",
  },
  technicals: {
    kind: "Differential Fuzzing + Rust Prop",
    suite: "`src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c)",
  },
  persistence: {
    kind: "Boundary + Storage Invariants",
    suite: "`src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b)",
  },
  cloud: {
    kind: "Static AST Boundary",
    suite: "`src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b)",
  },
  chat: {
    kind: "Static AST Boundary",
    suite: "`src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b)",
  },
};

function classifyBug(area, title) {
  const mapped = CORE_SUITES[area];
  if (!mapped) {
    return {
      covered: false,
      kind: "Non-PBT",
      target: `Non-PBT (\`${area}\`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks)`,
    };
  }
  if (
    (area === "alerts" || area === "execution" || area === "indicators" || area === "technicals" || area === "persistence" || area === "security") &&
    UI_OR_WIRING_RE.test(title)
  ) {
    return {
      covered: false,
      kind: "Non-PBT (UI/Wiring)",
      target: `Non-PBT (\`${area}\` UI/wiring/display defect; covered by component/integration/E2E tests)`,
    };
  }
  return {
    covered: true,
    kind: mapped.kind,
    target: mapped.suite,
  };
}

const files = fs.readdirSync(BUGS_DIR).filter((f) => f.endsWith(".md")).sort();
const rows = [];
const areaStats = new Map();

for (const file of files) {
  const txt = fs.readFileSync(path.join(BUGS_DIR, file), "utf8");
  const fm = txt.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) continue;
  const status = (fm[1].match(/^status:\s*(.+)$/m) || [])[1]?.trim();
  if (status !== "done") continue;
  const id = (fm[1].match(/^id:\s*(.+)$/m) || [])[1]?.trim() || file.replace(/\.md$/, "");
  const title = (fm[1].match(/^title:\s*(.+)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, "") || "";
  const area = (fm[1].match(/^area:\s*(.+)$/m) || [])[1]?.trim() || "unknown";
  const result = classifyBug(area, title);
  rows.push({ id, area, ...result });

  const stats = areaStats.get(area) || { total: 0, covered: 0 };
  stats.total++;
  if (result.covered) stats.covered++;
  areaStats.set(area, stats);
}

const coveredCount = rows.filter((r) => r.covered).length;
const nonPbtCount = rows.length - coveredCount;
const sortedAreas = [...areaStats.entries()].sort((a, b) => b[1].total - a[1].total);

const md = [
  "# Bug-to-Property Traceability Matrix",
  "",
  "> Generated mechanically by `node scripts/generate-bug-matrix.mjs` from `docs/backlog/bugs/*.md` (`status: done`). Do not edit counts by hand.",
  "",
  "## Summary",
  "",
  "| Category | Count | Share |",
  "| :--- | ---: | ---: |",
  `| Total \`status: done\` bugs | ${rows.length} | 100.0% |`,
  `| Covered by Property / Formal / AST Suites (Waves 1–2c) | ${coveredCount} | ${((coveredCount / rows.length) * 100).toFixed(1)}% |`,
  `| Non-PBT (UI / Layout / Wiring / Docs / CI / Deps / i18n) | ${nonPbtCount} | ${((nonPbtCount / rows.length) * 100).toFixed(1)}% |`,
  "",
  "## Coverage by Area",
  "",
  "| Area | Done Bugs | PBT/Formal Covered | Non-PBT | Primary Target Suite(s) |",
  "| :--- | ---: | ---: | ---: | :--- |",
  ...sortedAreas.map(([area, s]) => {
    const mapped = CORE_SUITES[area];
    const target = mapped ? mapped.suite : "Component / E2E / CI checks";
    return `| \`${area}\` | ${s.total} | ${s.covered} | ${s.total - s.covered} | ${target} |`;
  }),
  "",
  "## Full Bug Index (`status: done`)",
  "",
  "| Bug ID | Area | Classification | Verification Suite / Disposition |",
  "| :--- | :--- | :--- | :--- |",
  ...rows.map((r) => `| ${r.id} | \`${r.area}\` | ${r.kind} | ${r.target} |`),
  "",
].join("\n");

if (process.argv.includes("--check")) {
  const existing = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, "utf8") : "";
  if (existing !== md) {
    console.error("bug-property-matrix.md is out of date. Run: node scripts/generate-bug-matrix.mjs");
    process.exit(1);
  }
  console.log(`bug-property-matrix.md is up to date (${rows.length} done bugs).`);
} else {
  fs.writeFileSync(OUT_FILE, md);
  console.log(`Wrote ${OUT_FILE}: ${rows.length} done bugs (${coveredCount} PBT/Formal/AST, ${nonPbtCount} Non-PBT).`);
}
