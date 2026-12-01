// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/*
 * BUG-0852 — the ATR repair the journal starts on load is not awaited by
 * anyone, so a failure inside it must be caught where it is started. Before the
 * fix a throwing scan left an unhandled rejection behind.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("./ui.svelte", () => ({ uiState: { showError: vi.fn(), showFeedback: vi.fn() } }));
vi.mock("./settings.svelte", () => ({ settingsState: { journalPaperTrades: true } }));

const repair = vi.hoisted(() => ({
  scanForMissingAtr: vi.fn((): number => 0),
  repairMissingAtr: vi.fn(async () => {}),
}));
vi.mock("../services/dataRepairService", () => ({ dataRepairService: repair }));

import { JournalManager, journalState } from "./journal.svelte";

/** Lets the dynamic import and the rejection chain settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("JournalManager — background ATR repair (BUG-0852)", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(async () => {
    journalState.destroy();
    await settle();
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    localStorage.clear();
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
  });

  it("reports a failing scan instead of leaving an unhandled rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    repair.scanForMissingAtr.mockImplementation(() => {
      throw new Error("scan failed");
    });

    const manager = new JournalManager();
    await settle();
    manager.destroy();

    expect(repair.scanForMissingAtr).toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[Journal] ATR auto-calculation failed:",
      expect.objectContaining({ message: "scan failed" }),
    );
  });
});
