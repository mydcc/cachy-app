// @vitest-environment jsdom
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

/**
 * FEAT-0850 — the composer's grid mode, in the store: entering it, loading a
 * stored grid, and every way out of it. A rule loaded or reset afterwards
 * must not leave the grid editor on screen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

import type { GridDocument } from "../lib/rules/types";
import { GRIDS_STORAGE_KEY } from "../services/alertEngine/gridStore";
import { alertPanelState } from "./alertPanel.svelte";

function grid(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "ETH ladder",
    symbol: "ETHUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "2000",
    upper_price: "2400",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "500" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "1900" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  alertPanelState.closePanel();
  alertPanelState.reset("BTCUSDT");
});

describe("the composer's grid mode (FEAT-0850)", () => {
  it("opens an empty grid on the composer's market", () => {
    alertPanelState.startGrid();

    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.gridSnapshot).toBeNull();
    expect(alertPanelState.isEditing).toBe(false);
    expect(alertPanelState.draft.symbol).toBe("BTCUSDT");
  });

  it("opens an empty grid on the market it is given — FEAT-0853", () => {
    alertPanelState.startGrid("ETHUSDT");

    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.gridSnapshot).toBeNull();
    expect(alertPanelState.draft.symbol).toBe("ETHUSDT");
  });

  it("loads a stored grid as a copy, editing it", () => {
    localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([grid()]));

    expect(alertPanelState.loadGridForEdit("grid-1")).toBe("loaded");

    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.isEditing).toBe(true);
    expect(alertPanelState.gridSnapshot).toEqual(grid());
    expect(alertPanelState.draft.symbol).toBe("ETHUSDT");
  });

  it("says a grid is missing and changes nothing", () => {
    localStorage.setItem(GRIDS_STORAGE_KEY, "[]");

    expect(alertPanelState.loadGridForEdit("grid-1")).toBe("missing");
    expect(alertPanelState.gridMode).toBe(false);
  });

  it("says an unreadable store is unreadable and changes nothing", () => {
    localStorage.setItem(GRIDS_STORAGE_KEY, "{not-json");

    expect(alertPanelState.loadGridForEdit("grid-1")).toBe("unreadable");
    expect(alertPanelState.gridMode).toBe(false);
  });

  it("keeps a grid loaded before the composer opens", () => {
    localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([grid()]));
    alertPanelState.loadGridForEdit("grid-1");

    // The desk loads first and opens second; the mount must not blank it.
    alertPanelState.openFor("BTCUSDT");

    expect(alertPanelState.gridMode).toBe(true);
    expect(alertPanelState.gridSnapshot?.id).toBe("grid-1");
  });

  it("leaves grid mode on a reset", () => {
    alertPanelState.startGrid();
    alertPanelState.reset("BTCUSDT");

    expect(alertPanelState.gridMode).toBe(false);
    expect(alertPanelState.gridSnapshot).toBeNull();
  });

  it("leaves grid mode when a model's draft is adopted", () => {
    alertPanelState.startGrid();
    alertPanelState.adoptModelDraft(JSON.parse(JSON.stringify(alertPanelState.draft)));

    expect(alertPanelState.gridMode).toBe(false);
  });

  it("leaves grid mode when a stored rule is loaded for editing", () => {
    localStorage.setItem(GRIDS_STORAGE_KEY, JSON.stringify([grid()]));
    alertPanelState.loadGridForEdit("grid-1");
    const rule = { ...JSON.parse(JSON.stringify(alertPanelState.draft)), id: "rule-1" };
    localStorage.setItem("cachy_rules_v1", JSON.stringify([rule]));

    const outcome = alertPanelState.loadForEdit("rule-1");

    expect(outcome).toBe("loaded");
    expect(alertPanelState.gridMode).toBe(false);
    expect(alertPanelState.gridSnapshot).toBeNull();
  });
});
