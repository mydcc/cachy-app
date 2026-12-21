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

// @vitest-environment node

/*
 * W0 audit (2026-12-21) fixtures for scripts/audit-filter.mjs.
 *
 * The counts below are the measured raw lists, not invented shapes: 20 hotspot
 * rows, the 5 health worst rows, and all 16 cycles, each classified back to
 * source that day. A classification change here must name the new evidence —
 * silently shrinking review_required is exactly the failure this filter exists
 * to prevent.
 *
 * Survivors are still only candidates for a source read. The filter decides
 * reading order, never defect or no-defect.
 */

import { describe, it, expect } from "vitest";

import {
  classifyCycle,
  classifyCycles,
  classifyRow,
  classifyRows,
  isGenericName,
  isTestPath,
  parseGcx1,
  summarise,
  symbolName,
} from "../../../scripts/audit-filter.mjs";

const HOTSPOTS = [
  ["toString", "src/services/accountReadOrder.formal.test.ts"],
  ["push", "src/components/shared/backgrounds/engines/volumeScale.ts"],
  ["now", "src/services/accountSync/accountShadow.test.ts"],
  ["find", "src/lib/settings/settingsIndex.test.ts"],
  ["get", "src/services/dbService.ts"],
  ["length", "src/services/backupService.test.ts"],
  ["setItem", "src/utils/storageWrapper.ts"],
  ["click", "src/components/alerts/bots/LiveGridConfirm.component.test.ts"],
  ["verify", "src/services/orderGate.ts"],
  ["add", "src/services/toastService.svelte.ts"],
  ["gt", "src/services/alertEngine/indicatorConditions.integration.test.ts"],
  ["new", "technicals-wasm/src/alert_engine.rs"],
  ["clear", "src/lib/server/cache.ts"],
  ["has", "src/stores/favorites.svelte.ts"],
  ["delete", "src/services/dbService.ts"],
  ["set", "src/stores/journal.svelte.ts"],
  ["push", "src/services/omsService.test.ts"],
  ["push", "src/services/alertEngine/liveGridOmsBook.test.ts"],
  ["saveGrid", "src/services/alertEngine/gridStore.ts"],
  ["click", "src/components/shared/BotsList.component.test.ts"],
].map(([name, path]) => ({ name, path }));

const HEALTH_WORST = [
  ["toString", "src/services/accountReadOrder.formal.test.ts"],
  ["push", "src/components/shared/backgrounds/engines/volumeScale.ts"],
  ["now", "src/services/accountSync/accountShadow.test.ts"],
  ["find", "src/lib/settings/settingsIndex.test.ts"],
  ["get", "src/services/dbService.ts"],
].map(([name, path]) => ({ name, path }));

function cycle(...nodes) {
  return { nodes };
}

const CYCLES = [
  cycle("technicals-wasm/src/rule/timeframe.rs::Timeframe.parse_at", "technicals-wasm/src/rule/timeframe.rs::Timeframe.parse"),
  cycle("technicals-wasm/src/rule/evaluate.rs::eval_group", "technicals-wasm/src/rule/evaluate.rs::eval"),
  cycle("src/services/paperExchange.ts::PaperExchange.tpSlRows", "src/services/paperAccountFeed.test.ts::open"),
  cycle("src/services/alertEngine/correctedCandle.integration.test.ts::sma", "src/lib/rules/indicatorSeries.ts::computeIndicatorSeries"),
  cycle("src/services/api/rateLimiter.ts::RateLimiter.processQueue", "src/services/api/rateLimiter.ts::RateLimiter.scheduleRefill"),
  cycle("src/services/alertEngine/gridRuntime.ts::GridRuntime.reconcileGrid", "src/services/alertEngine/gridRuntime.ts::GridRuntime.reconcileGridUnlocked"),
  cycle("src/routes/api/ai/ollama/models/+server.ts::GET", "src/routes/api/ai/ollama/models/server.test.ts::get"),
  cycle("src/services/cryptoService.ts::CryptoServiceImpl.decrypt", "src/services/cryptoService.ts::CryptoServiceImpl.attemptDecrypt"),
  cycle("technicals-wasm/src/rule/grid.rs::GridDocument.validate_conditions", "technicals-wasm/src/rule/grid.rs::GridDocument.validate"),
  cycle("src/services/bitgetWs.ts::BitgetWebSocketService.connect", "src/services/bitgetWs.ts::BitgetWebSocketService.scheduleReconnect"),
  cycle("src/services/bitunixWs.ts::BitunixWebSocketService.connectPrivate", "src/services/bitunixWs.ts::BitunixWebSocketService.scheduleReconnect"),
  cycle("src/lib/rules/ruleSentence.ts::formatGroup", "src/lib/rules/ruleSentence.ts::formatCondition"),
  cycle("src/components/shared/backgrounds/engines/BlockEngine.ts::BlockEngine.dispose", "src/components/shared/backgrounds/engines/BlockEngine.ts::BlockEngine.cleanupResources"),
  cycle("src/routes/api/funding-rate/+server.ts::GET", "src/routes/api/funding-rate/funding-rate.test.ts::get"),
  cycle("src/services/marketAnalyst.ts::MarketAnalystService.scheduleNext", "src/services/marketAnalyst.ts::MarketAnalystService.processNext"),
  cycle("src/lib/windows/implementations/AssistantWindow.svelte.ts::AssistantWindow._doClear", "src/lib/windows/implementations/AssistantWindow.svelte.ts::AssistantWindow.clearHistory"),
];

describe("symbolName", () => {
  it("strips scope, receiver and @line suffix", () => {
    expect(symbolName("cachy-app/src/services/dbService.ts::DBService.get")).toBe("get");
    expect(symbolName("cachy-app/src/tests/performance/news_slice.bench.ts::_.subscribe@21")).toBe("subscribe");
    expect(symbolName("now@58")).toBe("now");
    expect(symbolName("GET")).toBe("GET");
  });
});

describe("generic names are exact, never substrings", () => {
  it("flags the observed collision names", () => {
    for (const name of ["get", "set", "push", "add", "decrypt", "dispose", "validate", "clearHistory", "parse", "toString"]) {
      expect(isGenericName(name)).toBe(true);
    }
  });

  it("leaves specific names alone", () => {
    for (const name of ["getOrFetch", "setItem", "saveGrid", "verify", "attemptDecrypt", "processQueue"]) {
      expect(isGenericName(name)).toBe(false);
    }
  });
});

describe("isTestPath", () => {
  it("covers the test path shapes in this tree", () => {
    expect(isTestPath("src/tests/performance/news_slice.bench.ts")).toBe(true);
    expect(isTestPath("src/services/x.integration.test.ts")).toBe(true);
    expect(isTestPath("src/services/tpslNormalize.typecheck.ts")).toBe(true);
    expect(isTestPath("src/services/orderGate.ts")).toBe(false);
    expect(isTestPath("technicals-wasm/src/alert_engine.rs")).toBe(false);
  });
});

describe("hotspots: exactly the three specific production rows survive", () => {
  it("keeps setItem, verify and saveGrid for a source read", () => {
    const buckets = classifyRows(HOTSPOTS);
    expect(buckets.review_required.map((entry) => entry.name)).toEqual(["setItem", "verify", "saveGrid"]);
    expect(buckets.pre_filtered).toHaveLength(17);
    const summary = summarise(buckets);
    expect(summary.review_required).toBe(3);
    expect(summary.pre_filtered).toBe(17);
    expect(summary.reasons.test_path).toBe(9);
  });
});

describe("health worst list: no survivors", () => {
  it("pre-filters all five W0 worst rows", () => {
    const buckets = classifyRows(HEALTH_WORST);
    expect(buckets.review_required).toEqual([]);
    expect(buckets.pre_filtered).toHaveLength(5);
  });
});

describe("cycles: seven survivors, nine artefact patterns", () => {
  it("keeps only cycles without test nodes or generic node names", () => {
    const buckets = classifyCycles(CYCLES);
    expect(buckets.review_required.map((entry) => entry.nodeNames[0])).toEqual([
      "eval_group",
      "processQueue",
      "reconcileGrid",
      "connect",
      "connectPrivate",
      "formatGroup",
      "scheduleNext",
    ]);
    expect(buckets.pre_filtered).toHaveLength(9);
  });

  it("marks a cycle with one test node as contaminated even if the rest is specific", () => {
    const entry = classifyCycle(
      cycle("src/services/paperExchange.ts::PaperExchange.tpSlRows", "src/services/paperAccountFeed.test.ts::open"),
    );
    expect(entry.bucket).toBe("pre_filtered");
    expect(entry.reasons).toContain("test_node");
  });
});

describe("rows use the hotspot fields, cycles use nodes", () => {
  it("flags a generic production row without a test path", () => {
    const entry = classifyRow({ name: "add", path: "src/services/toastService.svelte.ts" });
    expect(entry.bucket).toBe("pre_filtered");
    expect(entry.reasons).toEqual(["generic_name"]);
  });

  it("keeps a specific production row", () => {
    const entry = classifyRow({ name: "verify", path: "src/services/orderGate.ts" });
    expect(entry.bucket).toBe("review_required");
    expect(entry.reasons).toEqual([]);
  });
});

describe("parseGcx1", () => {
  it("reads the analyze TSV shape the CLI consumes", () => {
    const text = [
      "GCX1 tool=analyze.hotspots fields=id,name,path,line,score count=3",
      ["x.ts::A.setItem", "setItem", "src/utils/storageWrapper.ts", "70", "42.67"].join("\t"),
      ["y.ts::B.get", "get", "src/services/dbService.ts", "89", "44.41"].join("\t"),
      ["z.ts::C.toString", "toString", "src/services/a.formal.test.ts", "303", "100"].join("\t"),
    ].join("\n");
    const rows = parseGcx1(text);
    expect(rows).toHaveLength(3);
    const buckets = classifyRows(rows);
    expect(buckets.review_required.map((entry) => entry.name)).toEqual(["setItem"]);
  });
});
