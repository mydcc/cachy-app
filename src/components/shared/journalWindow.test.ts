// @vitest-environment happy-dom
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmptyStub from "../../tests/helpers/EmptyStub.svelte";

vi.mock("./JournalContent.svelte", () => ({
  default: EmptyStub,
}));

vi.mock("../../locales/i18n", () => {
  const translate = (key: string) => key;
  return {
    _: {
      subscribe: (fn: (val: typeof translate) => void) => {
        fn(translate);
        return () => {};
      },
    },
  };
});

import { openJournalWindow } from "./journalWindow";
import { registerJournalWindowOpener, uiState } from "../../stores/ui.svelte";
import { windowManager } from "../../lib/windows/WindowManager.svelte";
import { logger } from "../../services/logger";

describe("journalWindow & uiState.toggleJournalModal", () => {
  beforeEach(() => {
    windowManager.close("journal");
    registerJournalWindowOpener(null);
  });

  afterEach(() => {
    windowManager.close("journal");
    registerJournalWindowOpener(null);
    vi.restoreAllMocks();
  });

  it("logs an error without throwing when toggleJournalModal(true) runs before an opener is registered", async () => {
    const logError = vi.spyOn(logger, "error").mockImplementation(() => {});

    await uiState.toggleJournalModal(true);

    expect(logError).toHaveBeenCalledWith(
      "ui",
      "journal window opener is not registered",
    );
    expect(windowManager.isOpen("journal")).toBe(false);
  });

  it("delegates toggleJournalModal(true) to the registered opener and closes on false", async () => {
    registerJournalWindowOpener(openJournalWindow);

    await uiState.toggleJournalModal(true);
    expect(windowManager.isOpen("journal")).toBe(true);

    await uiState.toggleJournalModal(false);
    expect(windowManager.isOpen("journal")).toBe(false);
  });

  it("clamps the journal window dimensions to the current viewport and toggles closed on repeat call", async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 900, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 650, configurable: true });

    try {
      await openJournalWindow();
      const win = windowManager.windows.find((w) => w.id === "journal");
      expect(win).toBeDefined();
      expect(win?.title).toBe("journal.windowTitle");
      expect(win?.width).toBe(900);
      expect(win?.height).toBe(650);
      expect(win?.windowType).toBe("journal");
      expect(win?.allowFontSize).toBe(false);
      expect(win?.allowMinimize).toBe(true);
      expect(win?.allowMaximize).toBe(true);

      await openJournalWindow();
      expect(windowManager.isOpen("journal")).toBe(false);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    }
  });

  it("caps the journal window dimensions at 1200x800 on larger viewports", async () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true });

    try {
      await openJournalWindow();
      const win = windowManager.windows.find((w) => w.id === "journal");
      expect(win).toBeDefined();
      expect(win?.width).toBe(1200);
      expect(win?.height).toBe(800);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    }
  });
});
