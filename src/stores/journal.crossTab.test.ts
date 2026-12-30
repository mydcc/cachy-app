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
 * @vitest-environment happy-dom
 */

/** BUG-1081 — what the trader sees when another tab got there first. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { Decimal } from "decimal.js";
import { journalState } from "./journal.svelte";
import { journalStorageService, JournalStorageService } from "../services/journalStorageService";
import { uiState } from "./ui.svelte";
import type { JournalEntry } from "./types";

vi.mock("$app/env", () => ({ browser: true }));

function entry(id: string, extra: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id,
    symbol: "BTCUSDT",
    date: "2027-01-01T10:00:00.000Z",
    status: "Open",
    tradeType: "long",
    notes: "",
    tags: [],
    targets: [],
    totalNetProfit: new Decimal(0),
    ...extra,
  } as JournalEntry;
}

const otherTab = new JournalStorageService();

/** Another tab changes the stored entry `t1`. */
async function changeElsewhere(change: Partial<JournalEntry>) {
  const result = await otherTab.loadAll();
  if (result.status !== "ready") throw new Error(result.status);
  const current = result.entries.find((e) => e.id === "t1");
  await otherTab.commitChanges({ upserts: [{ ...(current as JournalEntry), ...change }] });
}

const current = () => journalState.entries.find((e) => e.id === "t1");

beforeEach(async () => {
  localStorage.clear();
  await journalStorageService.clearAll({ confirmed: true });
  await journalState.reload({ discardPending: true });
  journalState.set([entry("t1")]);
  expect(await journalState.flush()).toBe(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BUG-1081 — the store beside another tab", () => {
  it("says so, shows the saved version and does not report the change as stored", async () => {
    const showError = vi.spyOn(uiState, "showError").mockImplementation(() => {});
    await changeElsewhere({ notes: "theirs" });

    journalState.patchEntry("t1", { notes: "mine" });

    expect(await journalState.flush()).toBe(false);
    expect(showError).toHaveBeenCalledTimes(1);
    expect(current()?.notes).toBe("theirs");
    expect(await journalState.flush()).toBe(true);
  });

  it("combines different fields and shows both", async () => {
    const showError = vi.spyOn(uiState, "showError").mockImplementation(() => {});
    await changeElsewhere({ status: "Lost" });

    journalState.patchEntry("t1", { notes: "mine" });

    expect(await journalState.flush()).toBe(true);
    expect(showError).not.toHaveBeenCalled();
    expect(current()).toMatchObject({ status: "Lost", notes: "mine" });
  });

  it("does not overwrite another tab after reading again with a change pending", async () => {
    vi.spyOn(uiState, "showError").mockImplementation(() => {});
    await changeElsewhere({ notes: "theirs" });
    journalState.patchEntry("t1", { notes: "mine" });

    await journalState.reload();
    await journalState.flush();

    const stored = await otherTab.exportAllRecords();
    expect(stored).toMatchObject([{ notes: "theirs" }]);
  });

  it("keeps a trade added after a delete-all that is refused, and says nothing was deleted", async () => {
    const showError = vi.spyOn(uiState, "showError").mockImplementation(() => {});
    await otherTab.loadAll();
    await otherTab.commitChanges({ upserts: [entry("t2")] });

    journalState.clear();
    journalState.addEntry(entry("late"));
    // One flush: what was added goes out without waiting for a later change.
    await journalState.flush();

    const stored = await otherTab.exportAllRecords();
    expect(stored.map((r) => r.id).sort()).toEqual(["late", "t1", "t2"]);
    expect(showError).toHaveBeenCalledWith(expect.stringMatching(/journal\.clearRefused|Nothing was deleted/));
  });

  it("tells the trader when another tab's changes were combined with theirs", async () => {
    const showToast = vi.spyOn(uiState, "showToast").mockImplementation(() => {});
    await changeElsewhere({ status: "Lost" });

    journalState.patchEntry("t1", { notes: "mine" });
    await journalState.flush();

    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/journal\.mergedElsewhere|saved together/), "info");
  });

  it("reports which trades were kept out", async () => {
    vi.spyOn(uiState, "showError").mockImplementation(() => {});
    const keptOut = vi.fn();
    const stop = journalStorageService.onKeptOut(keptOut);
    await changeElsewhere({ notes: "theirs" });

    journalState.patchEntry("t1", { notes: "mine" });
    await journalState.flush();

    await vi.waitFor(() => expect(keptOut).toHaveBeenCalledWith(["t1"]));
    stop();
  });

  it("writes nothing while it is still reading another tab's change", async () => {
    vi.spyOn(uiState, "showError").mockImplementation(() => {});
    await changeElsewhere({ notes: "theirs" });
    const load = journalStorageService.loadAll.bind(journalStorageService);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const reading = vi.spyOn(journalStorageService, "loadAll").mockImplementationOnce(async (options) => {
      await held;
      return load(options);
    });
    const commit = vi.spyOn(journalStorageService, "commitChanges");

    journalState.patchEntry("t1", { notes: "mine" });
    const first = journalState.flush();
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    journalState.addEntry(entry("next"));
    const second = journalState.flush();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const writesWhileReading = commit.mock.calls.length;
    release();
    await Promise.all([first, second]);

    expect(writesWhileReading).toBe(1);
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("reports a change a closing tab could not apply", async () => {
    const showError = vi.spyOn(uiState, "showError").mockImplementation(() => {});
    const closing = new JournalStorageService();
    const read = await closing.loadAll();
    if (read.status !== "ready") throw new Error(read.status);
    await changeElsewhere({ notes: "theirs" });
    closing.appendWalOpsSync({ upserts: [{ ...read.entries[0], notes: "late" }] });

    await journalState.reload();

    expect(showError).toHaveBeenCalledWith(expect.stringMatching(/journal\.changedElsewhere|Another tab has changed/));
  });

  it("keeps a trade added after a replacement that is refused when the tab closes", async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await changeElsewhere({ notes: "theirs" });
    journalState.set([entry("t1", { notes: "replaced" })]);
    journalState.addEntry(entry("late"));
    expect(journalState.persistNow()).toBe(true);

    await otherTab.loadAll();

    const stored = await otherTab.exportAllRecords();
    expect(stored.map((r) => [r.id, r.notes]).sort()).toEqual([
      ["late", ""],
      ["t1", "theirs"],
    ]);
  });

  it("takes no sync result while the whole journal is still to be written", () => {
    journalState.set([entry("t1")]);

    expect(journalState.applySyncDiff({ upserts: [entry("synced")] })).toBe(false);
    expect(journalState.hasEntry("synced")).toBe(false);
  });
});
