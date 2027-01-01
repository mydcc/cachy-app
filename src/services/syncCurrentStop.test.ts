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


import { afterEach, describe, expect, it, vi } from "vitest";
import { readRestingStops } from "./syncCurrentStop";

describe("BUG-1045 — the resting TP/SL list is read whole or not at all", () => {
  const keys = { apiKey: "test-key", apiSecret: "test-secret" };
  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `TS-${i}` }));
  const answering = (...pages: unknown[]) => {
    let call = 0;
    return vi.fn(async () => ({ ok: true, json: async () => pages[Math.min(call++, pages.length - 1)] }) as Response);
  };
  afterEach(() => vi.restoreAllMocks());

  it("reads on past a full page", async () => {
    const fetchFn = answering({ rows: rows(100) }, { rows: rows(3) });
    expect(await readRestingStops(keys, fetchFn)).toHaveLength(103);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["more pages than it reads", { rows: rows(100) }],
    ["an error answer", { error: "apiErrors.generic", rows: [] }],
    ["an answer without a list", { data: null }],
    ["a row that is no object", { rows: [null] }],
  ])("gives no list on %s", async (_case, answer) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await readRestingStops(keys, answering(answer))).toBeNull();
  });
});
