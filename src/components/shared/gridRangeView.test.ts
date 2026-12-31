import { describe, it, expect } from "vitest";
import { gridRangeView } from "./gridRangeView";
import type { GridDocument } from "../../services/alertEngine/types";

describe("gridRangeView (BUG-1074)", () => {
  it("writes the range prices with thousands separators", () => {
    const grid = { lower_price: "40000.5", upper_price: "65000" } as GridDocument;

    expect(gridRangeView(grid, undefined)).toEqual({ kind: "prices", lower: "40,000.5", upper: "65,000" });
  });
});
