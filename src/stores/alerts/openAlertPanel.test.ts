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
  startSignal: vi.fn(),
  startGrid: vi.fn(),
  requestDeskFocus: vi.fn(),
  toggleAlertsModal: vi.fn(),
  close: vi.fn(),
  openEntry: vi.fn(),
  confirm: vi.fn(),
  state: { host: "composer", openId: null as string | null, hasUnsavedDraft: false },
  windows: [] as Array<{ id: string; windowType: string }>,
}));

vi.mock("../alertPanel.svelte", () => ({
  alertPanelState: {
    confirmDiscard: mocks.confirm,
    get host() {
      return mocks.state.host;
    },
    get openId() {
      return mocks.state.openId;
    },
    get hasUnsavedDraft() {
      return mocks.state.hasUnsavedDraft;
    },
    loadForEdit: mocks.loadForEdit,
    loadGridForEdit: mocks.loadGridForEdit,
    takeComposerHost: mocks.takeComposerHost,
    takeDeskHost: mocks.takeDeskHost,
    seed: mocks.seed,
    startSignal: mocks.startSignal,
    startGrid: mocks.startGrid,
    requestDeskFocus: mocks.requestDeskFocus,
  },
}));
vi.mock("../ui.svelte", () => ({
  uiState: { toggleAlertsModal: mocks.toggleAlertsModal },
}));
vi.mock("../../lib/windows/WindowManager.svelte", () => ({
  windowManager: { windows: mocks.windows, close: mocks.close },
}));
vi.mock("../../lib/navigation/entry-points", () => ({ ENTRY_POINTS: [{ id: "alerts" }] }));
vi.mock("../navigation/open-entry", () => ({ openEntry: mocks.openEntry }));

import {
  openAlertPanelWith,
  showAlertInDesk,
  showGridInDesk,
  startGridInDesk,
  startNewInComposer,
  startNewInDesk,
} from "./openAlertPanel";
import { openAutomationDesk } from "./openAutomationDesk";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.windows.length = 0;
  Object.assign(mocks.state, { host: "composer", openId: null, hasUnsavedDraft: false });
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

describe("a seed built on demand — BUG-0936", () => {
  it("is built after the discard question, not at the press", async () => {
    Object.assign(mocks.state, { host: "desk", hasUnsavedDraft: true });
    let answer: (value: boolean) => void = () => {};
    mocks.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    let price = 1;
    const build = vi.fn(() => ({ symbol: `P${price}`, condition: null }));

    const outcome = startNewInComposer(build);
    expect(build).not.toHaveBeenCalled();
    price = 2;
    answer(true);

    await expect(outcome).resolves.toBe("started");
    expect(mocks.seed).toHaveBeenCalledWith({ symbol: "P2", condition: null });
  });
});

describe("the desk's detail pane — FEAT-0848", () => {
  it("loads the rule, hands the host to the desk and opens no composer", async () => {
    await expect(showAlertInDesk("rule-1")).resolves.toBe("loaded");

    expect(mocks.loadForEdit).toHaveBeenCalledWith("rule-1");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.toggleAlertsModal).not.toHaveBeenCalled();
  });

  it("closes a composer that was already open on another draft", async () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    await showAlertInDesk("rule-1");

    expect(mocks.close).toHaveBeenCalledWith("composer");
  });

  it("leaves the pane alone when the rule did not load", async () => {
    mocks.loadForEdit.mockReturnValue("bot");

    await expect(showAlertInDesk("rule-1")).resolves.toBe("bot");

    expect(mocks.takeDeskHost).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("hands a grid to the desk the same way", async () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    await expect(showGridInDesk("grid-1")).resolves.toBe("loaded");

    expect(mocks.loadGridForEdit).toHaveBeenCalledWith("grid-1");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledWith("composer");
  });
});

describe("a new draft in the desk — FEAT-0842", () => {
  it("starts a blank signal on the symbol, hands it to the desk and closes the composer", async () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    await expect(startNewInDesk("ETHUSDT")).resolves.toBe("started");

    expect(mocks.startSignal).toHaveBeenCalledWith("ETHUSDT");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledWith("composer");
    expect(mocks.toggleAlertsModal).not.toHaveBeenCalled();
  });
});

describe("a new grid in the desk — FEAT-0853", () => {
  it("starts an empty grid on the symbol, hands it to the desk and closes the composer", async () => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });

    await expect(startGridInDesk("ETHUSDT")).resolves.toBe("started");

    expect(mocks.startGrid).toHaveBeenCalledWith("ETHUSDT");
    expect(mocks.takeDeskHost).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledWith("composer");
    expect(mocks.toggleAlertsModal).not.toHaveBeenCalled();
  });
});

describe("an unsaved draft", () => {
  beforeEach(() => {
    mocks.windows.push({ id: "composer", windowType: "alertpanel" });
    mocks.state.hasUnsavedDraft = true;
  });

  it("survives when the trader keeps it", async () => {
    mocks.confirm.mockResolvedValue(false);

    await expect(showAlertInDesk("rule-1")).resolves.toBe("kept");
    await expect(showGridInDesk("grid-1")).resolves.toBe("kept");
    await expect(startNewInDesk("BTCUSDT")).resolves.toBe("kept");
    await expect(startGridInDesk("BTCUSDT")).resolves.toBe("kept");

    expect(mocks.loadForEdit).not.toHaveBeenCalled();
    expect(mocks.startSignal).not.toHaveBeenCalled();
    expect(mocks.startGrid).not.toHaveBeenCalled();
    expect(mocks.loadGridForEdit).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it("is replaced once the trader confirms", async () => {
    mocks.confirm.mockResolvedValue(true);

    await expect(showAlertInDesk("rule-1")).resolves.toBe("loaded");

    expect(mocks.close).toHaveBeenCalledWith("composer");
  });

  it("is not reloaded when its own row is pressed again", async () => {
    Object.assign(mocks.state, { host: "desk", openId: "rule-1" });

    await showAlertInDesk("rule-1");

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.loadForEdit).not.toHaveBeenCalled();
  });
});

describe("the Automation desk entry", () => {
  it("opens the desk through its registered entry", () => {
    openAutomationDesk();

    expect(mocks.openEntry).toHaveBeenCalledWith({ id: "alerts" });
  });
});
