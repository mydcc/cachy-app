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

/*
 * BUG-0931 removed the WebGPU engine. A device that stored `gpu` must land on
 * `ts`, whose rows are the ones that engine showed.
 */

import { describe, it, expect, vi } from "vitest";
import { indicatorState } from "./indicator.svelte";
import { safeLocalStorage } from "../utils/storageWrapper";
import type { IndicatorSettings } from "../types/indicators";

function choose(engine: string): string {
  indicatorState.update((s) => ({ ...s, preferredEngine: engine as IndicatorSettings["preferredEngine"] }));
  return indicatorState.preferredEngine;
}

describe("preferredEngine after the WebGPU removal (BUG-0931)", () => {
  it.each([
    ["gpu", "ts"],
    ["ts", "ts"],
    ["wasm", "wasm"],
    ["auto", "auto"],
    ["quantum", "auto"],
  ])("takes %s as %s", (stored, expected) => {
    expect(choose(stored)).toBe(expected);
  });

  it("loads a stored gpu choice as ts", () => {
    const read = vi.spyOn(safeLocalStorage, "getItem").mockReturnValue(JSON.stringify({ preferredEngine: "gpu" }));
    (indicatorState as unknown as { load(): void }).load();
    read.mockRestore();
    expect(indicatorState.preferredEngine).toBe("ts");
  });
});
