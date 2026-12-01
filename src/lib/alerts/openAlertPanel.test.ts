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

const mocks = vi.hoisted(() => ({
  loadForEdit: vi.fn(),
  loadGridForEdit: vi.fn(),
  takeComposerHost: vi.fn(),
  takeDeskHost: vi.fn(),
  seed: vi.fn(),
  toggleAlertsModal: vi.fn(),
  close: vi.fn(),
  openEntry: vi.fn(),
  windows: [] as Array<{ id: string; windowType: string }>,
}));

vi.mock("../../stores/alertPanel.svelte", () => ({
  alertPanelState: {
    loadForEdit: mocks.loadForEdit,
    loadGridForEdit: mocks.loadGridForEdit,
    takeComposerHost: mocks.takeComposerHost,
    takeDeskHost: mocks.takeDeskHost,
    seed: mocks.seed,
  },
}));
vi.mock("../../stores/ui.svelte", () => ({
  uiState: { toggleAlertsModal: mocks.toggleAlertsModal },
}));
vi.mock("../windows/WindowManager.svelte", () => ({
  windowManager: { windows: mocks.windows, close: mocks.close },
}));
vi.mock("../navigation/entry-points", () => ({ ENTRY_POINTS: [{ id: "alerts" }] }));
vi.mock("../navigation/open-entry", () => ({ openEntry: mocks.openEntry }));

import { openAlertPanelWith, showAlertInDesk, showGridInDesk } from "./openAlertPanel";
import { openAutomationDesk } from "./openAutomationDesk";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.windows.length = 0;
  mocks.loadForEdit.mockReturnValue("loaded");
  mocks.loadGridForEdit.mockReturnValue("loaded");
});

describe("openAlertPanelWith", () => {
  it("seeds the draft, takes the composer host and opens the window", () => {
    openAlertPanelWith({ symbol: "BTCUSDT", condition: null });

    expect(mocks.seed).toHaveBeenCalledWith({ symbol: "BTCUSDT", condition: null });
    expect(mocks.takeComposerHost).toHaveBeenCalledTimes(1);
    expect(mocks.toggleAlertsModal).toHaveBeenCalledWith(true);
  });
});

describe("the desk's detail pane — FEAT-0848", () => {
  it("loads the rule, hands the host to the desk and opens no composer", () => {
    expect(showAlertInDesk("rule-1")).toBe("loaded");

    expect(mocks.loadForEdit).toHaveBeenCalledWith("rule-1");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.toggleAlertsModal).not.toHaveBeenCalled();
  });

  it("closes a composer that was already open on another draft", () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    showAlertInDesk("rule-1");

    expect(mocks.close).toHaveBeenCalledWith("composer");
  });

  it("leaves the pane alone when the rule did not load", () => {
    mocks.loadForEdit.mockReturnValue("bot");

    expect(showAlertInDesk("rule-1")).toBe("bot");

    expect(mocks.takeDeskHost).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("hands a grid to the desk the same way", () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    expect(showGridInDesk("grid-1")).toBe("loaded");

    expect(mocks.loadGridForEdit).toHaveBeenCalledWith("grid-1");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledWith("composer");
  });
});

describe("the Automation desk entry", () => {
  it("opens the desk through its registered entry", () => {
    openAutomationDesk();

    expect(mocks.openEntry).toHaveBeenCalledWith({ id: "alerts" });
  });
});
