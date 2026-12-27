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

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GridDocument } from "../../lib/rules/types";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("../logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../lib/rules/ruleSchema", () => ({
  isRuleRefusedError: (e: unknown) => typeof e === "object" && e !== null && "translationKey" in e,
  ruleSchema: {
    validateGrid: (doc: unknown) => doc,
    gridContentHash: (doc: GridDocument) => `hash-${doc.id}`,
  },
}));

import { CONSTANTS } from "../../lib/constants";
import { ruleSchema } from "../../lib/rules/ruleSchema";
import { patchGridState, readGridState, readGrids, saveGrid } from "./gridStore";
import type { GridStartOptions } from "./gridRuntime";
import { runGridLive } from "./runGridLive";

const paper = {
  kind: "grid",
  schema_version: 1,
  id: "grid-paper",
  name: "BTC range",
  symbol: "BTCUSDT",
  side: "long",
  evaluation_timeframe: "1h",
  lower_price: "40000",
  upper_price: "44000",
  level_count: 4,
  spacing: "arithmetic",
  sizing: { basis: "quote_budget", amount: "4000" },
  leverage: "10",
  stop_out: [],
  consequence_level: "simulate",
  enabled: true,
  provenance: { source: "human", created_at_ms: 1 },
} as unknown as GridDocument;

const ports = { newId: () => "grid-live", now: () => 5 };

/** Stores the copy as the runtime does once its checks passed. */
const store = (options?: GridStartOptions) => saveGrid(options!.unsavedGrid!);

describe("FEAT-0879 — Run live (ADR-0031 decision 2)", () => {
  beforeEach(() => {
    localStorage.clear();
    saveGrid(paper);
  });

  it("stores a send copy naming the paper grid's hash and starts it, leaving the paper grid", async () => {
    const start = vi.fn(async (_id: string, options?: GridStartOptions) => {
      // BUG-1033: nothing is listed before the start has passed its checks.
      expect(readGrids()).toEqual([paper]);
      store(options);
      return { ok: true as const };
    });

    expect(await runGridLive("grid-paper", { ...ports, start })).toEqual({ ok: true });

    expect(readGrids()).toEqual([
      paper,
      expect.objectContaining({
        id: "grid-live",
        consequence_level: "send",
        provenance: { source: "human", created_at_ms: 5, derived_from_hash: "hash-grid-paper" },
      }),
    ]);
    // BUG-0976: the start checks the exact copy the confirmation described.
    expect(start).toHaveBeenCalledWith("grid-live", {
      expectedGridRevision: JSON.stringify(readGrids()[1]),
      unsavedGrid: readGrids()[1],
    });
  });

  it("refuses a Run live whose paper grid changed since the confirmation — BUG-0976", async () => {
    const start = vi.fn(async () => ({ ok: true as const }));
    const options = { expectedPaperRevision: JSON.stringify(paper) };
    saveGrid({ ...paper, name: "Edited after the question" });

    expect(await runGridLive("grid-paper", { ...ports, start }, options)).toEqual({
      ok: false,
      reason: "grid-changed",
    });
    expect(start).not.toHaveBeenCalled();
    expect(readGrids().map((grid) => grid.id)).toEqual(["grid-paper"]);
  });

  it("leaves no copy behind when the start is refused before anything was recorded", async () => {
    const start = vi.fn(async () => ({ ok: false as const, reason: "account_unavailable" }));

    expect(await runGridLive("grid-paper", { ...ports, start })).toEqual({
      ok: false,
      reason: "account_unavailable",
    });

    expect(readGrids()).toEqual([paper]);
  });

  it("removes a stored copy whose start recorded and tried nothing", async () => {
    const start = vi.fn(async (_id: string, options?: GridStartOptions) => {
      store(options);
      return { ok: false as const, reason: "interrupted" };
    });

    await runGridLive("grid-paper", { ...ports, start });

    expect(readGrids()).toEqual([paper]);
  });

  it("reports the refusal and keeps the copy when its state cannot be read", async () => {
    const refusal = { ok: false as const, reason: "start-failed" };
    const start = vi.fn(async (_id: string, options?: GridStartOptions) => {
      store(options);
      localStorage.setItem("cachy_grid_state_v1", "{broken");
      return refusal;
    });

    expect(await runGridLive("grid-paper", { ...ports, start })).toEqual(refusal);

    expect(readGrids().map((grid) => grid.id)).toEqual(["grid-paper", "grid-live"]);
  });

  it("keeps the copy of a start that failed after the run was recorded: it may hold orders", async () => {
    const start = vi.fn(async (id: string, options?: GridStartOptions) => {
      store(options);
      patchGridState(id, { status: "stopping", openSlots: [] });
      return { ok: false as const, reason: "start-failed" };
    });

    await runGridLive("grid-paper", { ...ports, start });

    expect(readGrids().map((grid) => grid.id)).toEqual(["grid-paper", "grid-live"]);
  });

  it("keeps the copy of a refused start that had sent orders, bound to their account — BUG-0887", async () => {
    const start = vi.fn(async (_id: string, options?: GridStartOptions) => {
      store(options);
      return { ok: false as const, reason: "venue refused", ordersSentOn: "acc-1" };
    });

    await runGridLive("grid-paper", { ...ports, start });

    expect(readGrids().map((grid) => grid.id)).toEqual(["grid-paper", "grid-live"]);
    expect(readGridState("grid-live")).toMatchObject({ status: "closed", liveAccountId: "acc-1" });
  });

  it("keeps the copy while a fill of it waits for the journal — BUG-0887", async () => {
    const start = vi.fn(async (_id: string, options?: GridStartOptions) => {
      store(options);
      localStorage.setItem(
        CONSTANTS.LOCAL_STORAGE_LIVE_GRID_FILL_MARKS_KEY,
        JSON.stringify({
          "o-1": { queued: [{ gridId: "grid-live", slotIndex: 0, leg: "open", qty: "1", price: "40000", at: 1 }] },
        }),
      );
      return { ok: false as const, reason: "start-failed" };
    });

    await runGridLive("grid-paper", { ...ports, start });

    expect(readGrids().map((grid) => grid.id)).toEqual(["grid-paper", "grid-live"]);
  });

  it("says which field of the copy a rule refuses (BUG-1034)", async () => {
    const reason = "rules.refusal.invalidDecimal";
    const hash = vi.spyOn(ruleSchema, "gridContentHash").mockImplementation(() => {
      throw { translationKey: reason, refusals: [{ field: "range.upper" }] };
    });
    const start = vi.fn(async () => ({ ok: true as const }));

    expect(await runGridLive("grid-paper", { ...ports, start })).toEqual({
      ok: false,
      reason,
      refusal: { reason, values: { field: "range.upper" } },
    });
    expect(start).not.toHaveBeenCalled();
    hash.mockRestore();
  });

  it("passes the accepted liquidation risks to the start", async () => {
    const start = vi.fn(async () => ({ ok: true as const }));
    const options = { confirmLiquidationRisk: true };

    await runGridLive("grid-paper", { ...ports, start }, options);

    expect(start).toHaveBeenCalledWith("grid-live", expect.objectContaining(options));
  });

  it("refuses a grid that is gone, or is itself live, and writes nothing", async () => {
    const start = vi.fn(async () => ({ ok: true as const }));
    saveGrid({ ...paper, id: "already-live", consequence_level: "send" });

    expect(await runGridLive("missing", { ...ports, start })).toEqual({ ok: false, reason: "grid-not-found" });
    expect(await runGridLive("already-live", { ...ports, start })).toEqual({ ok: false, reason: "grid-not-found" });

    expect(start).not.toHaveBeenCalled();
    expect(readGrids()).toHaveLength(2);
  });
});
