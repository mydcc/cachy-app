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
 * FEAT-0848 — the one inspector has two hosts, and the store owns which one.
 *
 * The invariant the desk's acceptance criteria rest on is small enough to be
 * checked here rather than through a mounted window: `host` is a single value,
 * so there can never be two mounted inspectors writing one draft, and closing
 * the desk's pane leaves no loaded rule behind for a later press to write.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

import { alertPanelState } from "./alertPanel.svelte";

const STORED_GRID = {
  kind: "grid",
  schema_version: 1,
  id: "grid-9",
  name: "stored",
  symbol: "SOLUSDT",
  side: "long",
  evaluation_timeframe: "1h",
  lower_price: "100",
  upper_price: "120",
  level_count: 4,
  spacing: "arithmetic",
  sizing: { basis: "quote_budget", amount: "400" },
  stop_out: [
    {
      kind: "compare",
      left: { kind: "price", field: "close" },
      op: "lt",
      right: { kind: "constant", value: "90" },
      timeframe: "1h",
    },
  ],
  consequence_level: "simulate",
  enabled: true,
  provenance: { source: "human", created_at_ms: 1 },
  leverage: "5",
};

const stored = {
  schema_version: 1,
  id: "rule-7",
  name: "Breakout",
  symbol: "BTCUSDT",
  trigger_timeframe: "1h",
  conditions: { kind: "group", op: "all", of: [] },
  action: { consequence_level: "notify" },
  enabled: true,
};

beforeEach(() => {
  localStorage.clear();
  alertPanelState.closePanel();
  alertPanelState.reset("BTCUSDT");
  alertPanelState.takeComposerHost();
  alertPanelState.isEditing = false;
});

afterEach(() => {
  alertPanelState.takeComposerHost();
});

describe("the inspector's host (FEAT-0848)", () => {
  it("starts in the composer", () => {
    expect(alertPanelState.host).toBe("composer");
  });

  it("hands over to the desk and back without losing the draft", () => {
    alertPanelState.draft.name = "keep me";

    alertPanelState.takeDeskHost();

    expect(alertPanelState.host).toBe("desk");
    expect(alertPanelState.draft.name).toBe("keep me");

    alertPanelState.takeComposerHost();

    expect(alertPanelState.host).toBe("composer");
    expect(alertPanelState.draft.name).toBe("keep me");
  });

  it("reports the open rule so the desk can mark its row", () => {
    expect(alertPanelState.openId).toBeNull();

    alertPanelState.draft.id = "rule-7";
    alertPanelState.isEditing = true;

    expect(alertPanelState.openId).toBe("rule-7");
  });

  it("reports a stored grid by its own id, not the draft's", () => {
    alertPanelState.startGrid();
    alertPanelState.gridSnapshot = { id: "grid-3" } as never;

    expect(alertPanelState.openId).toBe("grid-3");
  });

  it("does not carry a rule loaded for the desk into the next composer open", () => {
    localStorage.setItem("cachy_rules_v1", JSON.stringify([stored]));

    expect(alertPanelState.loadForEdit("rule-7")).toBe("loaded");
    expect(alertPanelState.openId).toBe("rule-7");
    expect(alertPanelState.hasUnsavedDraft).toBe(false);

    alertPanelState.takeDeskHost();
    alertPanelState.takeComposerHost();
    alertPanelState.openFor("BTCUSDT");

    expect(alertPanelState.openId).toBeNull();
  });

  it("does not carry a grid saved in the desk into the next composer open — FEAT-0853", () => {
    localStorage.setItem("cachy_grids_v1", JSON.stringify([STORED_GRID]));

    alertPanelState.takeDeskHost();
    // The desk's save reopens what it wrote while the desk still hosts the pane.
    expect(alertPanelState.loadGridForEdit("grid-9")).toBe("loaded");
    alertPanelState.takeComposerHost();
    alertPanelState.openFor("BTCUSDT");

    expect(alertPanelState.gridMode).toBe(false);
    expect(alertPanelState.openId).toBeNull();
  });

  it("does not carry a rule reopened in the desk into the next composer open — BUG-0878", () => {
    localStorage.setItem("cachy_rules_v1", JSON.stringify([stored]));

    alertPanelState.takeDeskHost();
    // The desk's save reopens what it wrote while the desk still hosts the pane.
    expect(alertPanelState.loadForEdit("rule-7")).toBe("loaded");
    alertPanelState.takeComposerHost();
    alertPanelState.openFor("BTCUSDT");

    expect(alertPanelState.openId).toBeNull();
    expect(alertPanelState.draft.name).not.toBe("Breakout");
  });

  it("knows when the draft holds input that was not saved", () => {
    expect(alertPanelState.hasUnsavedDraft).toBe(false);

    alertPanelState.draft.name = "typed";
    expect(alertPanelState.hasUnsavedDraft).toBe(true);

    alertPanelState.continueAfterArm();
    expect(alertPanelState.hasUnsavedDraft).toBe(false);
  });

  it("closing the desk's pane drops the loaded rule and returns to the composer", () => {
    alertPanelState.draft.id = "rule-7";
    alertPanelState.isEditing = true;
    alertPanelState.takeDeskHost();

    alertPanelState.closeDeskHost();

    expect(alertPanelState.host).toBe("composer");
    expect(alertPanelState.isEditing).toBe(false);
    expect(alertPanelState.openId).toBeNull();
    // A fresh draft, not the closed one: the next open loads the rule again.
    expect(alertPanelState.draft.id).not.toBe("rule-7");
  });
});

describe("a new signal draft (FEAT-0842)", () => {
  it("starts blank on the given symbol, in build mode, with no stored rule open", () => {
    alertPanelState.draft.id = "rule-7";
    alertPanelState.isEditing = true;
    alertPanelState.startGrid();
    alertPanelState.mode = "templates";

    alertPanelState.startSignal("ETHUSDT");

    expect(alertPanelState.draft.symbol).toBe("ETHUSDT");
    expect(alertPanelState.mode).toBe("build");
    expect(alertPanelState.gridMode).toBe(false);
    expect(alertPanelState.isEditing).toBe(false);
    expect(alertPanelState.openId).toBeNull();
    expect(alertPanelState.hasUnsavedDraft).toBe(false);
  });
});
