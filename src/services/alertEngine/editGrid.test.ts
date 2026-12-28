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
 * FEAT-0850 — saving an edited grid, against the real core and the real
 * store. Every refusal is checked by what it leaves in storage: nothing.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
const journalHold = vi.hoisted(() => vi.fn((_gridId: string): string | null => null));
vi.mock("./liveGridFillHold", () => ({ gridJournalHold: journalHold }));
vi.mock("../logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), log: vi.fn(), warn: vi.fn() },
}));

import { ruleSchema } from "../../lib/rules/ruleSchema";
import type { GridDocument } from "../../lib/rules/types";
import type { PaperOrder, PaperPosition } from "../../stores/paperTrading.svelte";
import { liveBotAccount, PAPER_ACCOUNT } from "./botAccount";
import {
  GridConflictError,
  GridPaperOffError,
  GridPaperUnreadError,
  GridRunningError,
  isGridEditable,
  saveGridEdit,
} from "./editGrid";
import { GRIDS_STORAGE_KEY, readGrids, saveGrid, writeGridState } from "./gridStore";
import type { GridBook } from "./gridState";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

function makeGrid(overrides: Partial<GridDocument> = {}): GridDocument {
  return {
    kind: "grid",
    schema_version: 1,
    id: "grid-1",
    name: "BTC Long Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "50000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "1000" },
    stop_out: [
      {
        kind: "compare",
        left: { kind: "price", field: "close" },
        op: "lt",
        right: { kind: "constant", value: "38000" },
        timeframe: "1h",
      },
    ],
    consequence_level: "simulate",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1700000000000 },
    ...overrides,
  };
}

const EMPTY_BOOK: GridBook = { executingAccount: PAPER_ACCOUNT, positions: [], orders: [] };

/** Store a grid and return it as a reader sees it — the snapshot a form opens. */
function stored(grid: GridDocument = makeGrid()): GridDocument {
  saveGrid(grid);
  return readGrids().find((g) => g.id === grid.id)!;
}

const raw = () => localStorage.getItem(GRIDS_STORAGE_KEY);

beforeAll(async () => {
  const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
    default: (binary: BufferSource) => Promise<unknown>;
  };
  await mod.default(readFileSync(WASM_BINARY));
  ruleSchema.setLoader(async () => mod as never);
  await ruleSchema.load();
});

beforeEach(() => {
  localStorage.clear();
  journalHold.mockReturnValue(null);
});

describe("saving a grid edit (FEAT-0850)", () => {
  it("writes a new grid", () => {
    const written = saveGridEdit({ snapshot: null, edited: makeGrid({ id: "grid-new" }) }, EMPTY_BOOK);

    expect(written.id).toBe("grid-new");
    expect(readGrids().map((g) => g.id)).toEqual(["grid-new"]);
  });

  it("rewrites an armed grid that is still the one that was opened", () => {
    const snapshot = stored();

    const written = saveGridEdit(
      { snapshot, edited: { ...snapshot, upper_price: "52000" } },
      EMPTY_BOOK,
    );

    expect(written.upper_price).toBe("52000");
    expect(readGrids()[0].upper_price).toBe("52000");
  });

  it("does not count key order as a change", () => {
    const snapshot = stored();
    const reordered = Object.fromEntries(Object.entries(snapshot).reverse()) as GridDocument;

    expect(() =>
      saveGridEdit({ snapshot: reordered, edited: { ...snapshot, name: "renamed" } }, EMPTY_BOOK),
    ).not.toThrow();
  });

  it("refuses when another tab changed the grid, and writes nothing", () => {
    const snapshot = stored();
    saveGrid({ ...snapshot, level_count: 6 });
    const before = raw();

    let refused: unknown;
    try {
      saveGridEdit({ snapshot, edited: { ...snapshot, upper_price: "52000" } }, EMPTY_BOOK);
    } catch (e) {
      refused = e;
    }

    expect(refused).toBeInstanceOf(GridConflictError);
    expect((refused as GridConflictError).translationKey).toBe("settings.automation.grid.changedElsewhere");
    expect(raw()).toBe(before);
  });

  it("refuses when the grid was deleted since it was opened", () => {
    const snapshot = stored();
    localStorage.setItem(GRIDS_STORAGE_KEY, "[]");

    expect(() => saveGridEdit({ snapshot, edited: snapshot }, EMPTY_BOOK)).toThrow(GridConflictError);
    expect(raw()).toBe("[]");
  });

  it("refuses an edit that would write under another id", () => {
    const snapshot = stored();
    const before = raw();

    expect(() =>
      saveGridEdit({ snapshot, edited: { ...snapshot, id: "grid-2" } }, EMPTY_BOOK),
    ).toThrow(GridConflictError);
    expect(raw()).toBe(before);
  });

  it("refuses a grid that was started since it was opened, and writes nothing", () => {
    const snapshot = stored();
    writeGridState(snapshot.id, { status: "active" });
    const before = raw();

    let refused: unknown;
    try {
      saveGridEdit({ snapshot, edited: { ...snapshot, upper_price: "52000" } }, EMPTY_BOOK);
    } catch (e) {
      refused = e;
    }

    expect(refused).toBeInstanceOf(GridRunningError);
    expect((refused as GridRunningError).translationKey).toBe("settings.automation.grid.editWhileRunning");
    expect(raw()).toBe(before);
  });

  it("refuses a grid on a book that cannot be read", () => {
    const snapshot = stored();

    // Not "holds an order": what it holds is unknown.
    expect(() =>
      saveGridEdit({ snapshot, edited: snapshot }, { ...EMPTY_BOOK, bookUnreadable: true }),
    ).toThrow(GridPaperUnreadError);
  });

  it("refuses an armed grid that still holds a resting order", () => {
    const snapshot = stored();
    const order = { origin: "bot", botId: snapshot.id, tradeSide: "OPEN", reduceOnly: false } as PaperOrder;

    expect(() =>
      saveGridEdit({ snapshot, edited: snapshot }, { ...EMPTY_BOOK, orders: [order] }),
    ).toThrow(GridRunningError);
  });

  it("lets a closed grid be edited once it holds nothing", () => {
    const snapshot = stored();
    writeGridState(snapshot.id, { status: "closed" });

    expect(isGridEditable(snapshot, EMPTY_BOOK)).toBe(true);
    const position = { origin: "bot", botId: snapshot.id } as PaperPosition;
    expect(isGridEditable(snapshot, { ...EMPTY_BOOK, positions: [position] })).toBe(false);
  });

  it("writes nothing when the core refuses the edited grid", () => {
    const snapshot = stored();
    const before = raw();

    expect(() =>
      saveGridEdit({ snapshot, edited: { ...snapshot, level_count: 0 } }, EMPTY_BOOK),
    ).toThrow();
    expect(raw()).toBe(before);
  });
});

describe("BUG-0918 — a stopped live grid is edited against the venue, never the paper book", () => {
  const venue: GridBook = { executingAccount: liveBotAccount("acc-1"), positions: [], orders: [] };
  const closedLive = () => {
    const snapshot = stored(makeGrid({ consequence_level: "send" }));
    writeGridState(snapshot.id, { status: "closed", openSlots: [], liveAccountId: "acc-1" });
    return snapshot;
  };
  const edit = (snapshot: GridDocument, book: GridBook) =>
    saveGridEdit({ snapshot, edited: { ...snapshot, upper_price: "52000" } }, book);

  it("writes it when its own account's book is readable and nothing is owed", () => {
    expect(edit(closedLive(), venue).upper_price).toBe("52000");
  });

  it.each([
    { why: "the venue book is unreadable", book: { ...venue, bookUnreadable: true } },
    { why: "no live account is executing", book: { ...venue, executingAccount: null } },
    { why: "paper is executing", book: EMPTY_BOOK },
    { why: "another account is executing", book: { ...venue, executingAccount: liveBotAccount("acc-2") } },
  ])("refuses it when $why", ({ book }) => {
    const snapshot = closedLive();
    const before = raw();

    expect(() => edit(snapshot, book)).toThrow(expect.objectContaining({
      translationKey: "settings.automation.grid.editVenueUnread",
    }));
    expect(raw()).toBe(before);
  });

  it.each([
    { hold: "waiting", key: "editFillWaiting" },
    { hold: "unreadable", key: "editFillsUnreadable" },
    { hold: "journal-unreadable", key: "editJournalUnreadable" },
    { hold: "decision", key: "editFillDecision" },
  ])("refuses it while the journal holds it back ($hold) and says why", ({ hold, key }) => {
    const snapshot = closedLive();
    journalHold.mockReturnValue(hold);
    const before = raw();

    expect(() => edit(snapshot, venue)).toThrow(expect.objectContaining({
      translationKey: `settings.automation.grid.${key}`,
    }));
    expect(raw()).toBe(before);
  });
});

describe("BUG-1031 — paper trading is off", () => {
  const off: GridBook = { ...EMPTY_BOOK, executingAccount: null };
  const edit = (snapshot: GridDocument, book: GridBook = off) =>
    saveGridEdit({ snapshot, edited: { ...snapshot, upper_price: "52000" } }, book);

  it("rewrites a paper grid that never ran", () => {
    expect(edit(stored()).upper_price).toBe("52000");
  });

  it.each(["active", "paused", "stopping", "waiting"] as const)(
    "refuses a %s grid and names paper trading as what to switch on",
    (status) => {
      const snapshot = stored();
      writeGridState(snapshot.id, { status });
      const before = raw();

      expect(() => edit(snapshot)).toThrow(GridPaperOffError);
      expect(raw()).toBe(before);
    },
  );

  it.each([
    ["a position", { positions: [{ origin: "bot", botId: "grid-1" } as PaperPosition] }],
    ["an order", { orders: [{ origin: "bot", botId: "grid-1", tradeSide: "OPEN" } as PaperOrder] }],
  ])("refuses a never-started grid that holds %s", (_what, held) => {
    const snapshot = stored();

    expect(() => edit(snapshot, { ...off, ...held })).toThrow(GridPaperOffError);
  });

  it("refuses on an unreadable book", () => {
    expect(() => edit(stored(), { ...off, bookUnreadable: true })).toThrow(GridPaperUnreadError);
  });

  it("keeps a never-started live grid locked while its venue book cannot be read", () => {
    const snapshot = stored(makeGrid({ consequence_level: "send" }));

    expect(() => edit(snapshot, { ...off, bookUnreadable: true })).toThrow(
      expect.objectContaining({ translationKey: "settings.automation.grid.editVenueUnread" }),
    );
    expect(isGridEditable(snapshot, off)).toBe(false);
  });
});
