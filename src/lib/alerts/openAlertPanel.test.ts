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

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadForEdit: vi.fn(),
  toggleAlertsModal: vi.fn(),
  bringToFront: vi.fn(),
  openEntry: vi.fn(),
  windows: [] as Array<{ id: string; windowType: string; isMinimized: boolean; restore: () => void }>,
}));

vi.mock("../../stores/alertPanel.svelte", () => ({
  alertPanelState: { loadForEdit: mocks.loadForEdit, seed: vi.fn() },
}));
vi.mock("../../stores/ui.svelte", () => ({
  uiState: { toggleAlertsModal: mocks.toggleAlertsModal },
}));
vi.mock("../windows/WindowManager.svelte", () => ({
  windowManager: { windows: mocks.windows, bringToFront: mocks.bringToFront },
}));
vi.mock("../navigation/entry-points", () => ({ ENTRY_POINTS: [{ id: "alerts" }] }));
vi.mock("../navigation/open-entry", () => ({ openEntry: mocks.openEntry }));

import { openAlertPanelForEdit } from "./openAlertPanel";
import { openAutomationDesk } from "./openAutomationDesk";

describe("openAlertPanelForEdit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.windows.length = 0;
    mocks.loadForEdit.mockReturnValue("loaded");
  });

  it("restores, raises and focuses a composer that is open but minimized", async () => {
    const focus = vi.fn();
    vi.stubGlobal("document", { getElementById: () => ({ focus }) });
    const restore = vi.fn();
    mocks.windows.push({ id: "composer", windowType: "alertpanel", isMinimized: true, restore });

    expect(openAlertPanelForEdit("rule-1")).toBe("loaded");

    expect(restore).toHaveBeenCalledTimes(1);
    expect(mocks.bringToFront).toHaveBeenCalledWith("composer");
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
  });

  it("opens the composer when none is open yet", () => {
    openAlertPanelForEdit("rule-1");

    expect(mocks.toggleAlertsModal).toHaveBeenCalledWith(true);
    expect(mocks.bringToFront).not.toHaveBeenCalled();
  });

  it("opens nothing when the rule did not load", () => {
    mocks.loadForEdit.mockReturnValue("missing");

    expect(openAlertPanelForEdit("rule-1")).toBe("missing");

    expect(mocks.toggleAlertsModal).not.toHaveBeenCalled();
  });

  it("opens the Automation desk through its registered entry", () => {
    openAutomationDesk();

    expect(mocks.openEntry).toHaveBeenCalledWith({ id: "alerts" });
  });
});
