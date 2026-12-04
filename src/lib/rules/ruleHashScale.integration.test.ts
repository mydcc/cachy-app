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

/**
 * BUG-0838 — the shipped core's hash of a rule does not depend on how a
 * decimal is spelled, and still names the identity a non-canonical spelling
 * was recorded under.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { ruleSchema } from "./ruleSchema";
import type { RuleDocument } from "./types";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

/**
 * Measured against the artefact before BUG-0838 (`git show
 * origin/develop:static/wasm/…`), not against the build under test.
 */
const HASH_BEFORE_FIX = {
  canonical: "376e83b0491797113b53729e9efbbbe17cde4fbd830484af24ad61cee327b9fd",
  padded: "6fb4b1a60c58212c430b176eaac908971f2ad84e96ebd4403f2f13bdd019b1a6",
};

function alertAt(value: string): RuleDocument {
  return {
    schema_version: 2,
    id: "pinned-1",
    name: "pinned",
    symbol: "BTCUSDT",
    trigger_timeframe: "1h",
    conditions: {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "gte",
      right: { kind: "constant", value },
      timeframe: "1h",
    },
    action: { consequence_level: "notify" },
    enabled: true,
    provenance: { source: "human", created_at_ms: 0 },
  };
}

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

describe("BUG-0838 — a rule's hash ignores a decimal's spelling", () => {
  it("hashes 50000.00 as the 50000 it always was", () => {
    expect(ruleSchema.contentHash(alertAt("50000"))).toBe(HASH_BEFORE_FIX.canonical);
    expect(ruleSchema.contentHash(alertAt("50000.00"))).toBe(HASH_BEFORE_FIX.canonical);
  });

  it("keeps the hash 50000.00 was recorded under as its legacy hash", () => {
    expect(ruleSchema.legacyContentHash(alertAt("50000.00"))).toBe(HASH_BEFORE_FIX.padded);
    expect(ruleSchema.legacyContentHash(alertAt("50000"))).toBe(HASH_BEFORE_FIX.canonical);
  });
});
