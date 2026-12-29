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

// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SummaryResults from "./SummaryResults.svelte";

describe("SummaryResults figures (BUG-1074)", () => {
  let app: ReturnType<typeof mount> | undefined;

  afterEach(() => {
    if (app) unmount(app);
    app = undefined;
    document.body.innerHTML = "";
  });

  it("shows comma thousands and copies the plain figure", () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    app = mount(SummaryResults, {
      target: document.body,
      props: {
        isPositionSizeLocked: false,
        showCopyFeedback: false,
        positionSize: "12345.6789",
        netLoss: "-1500",
        requiredMargin: "65000.5",
        entryFee: "1234.1234",
        liquidationPrice: "-",
        breakEvenPrice: "65000.123456",
      },
    });
    flushSync();
    const text = (id: string) => document.getElementById(id)?.textContent?.trim();
    expect(text("positionSize")).toBe("12,345.6789");
    expect(text("netLoss")).toBe("-1,500");
    expect(text("requiredMargin")).toBe("65,000.5");
    expect(text("entryFee")).toBe("1,234.1234");
    expect(text("liquidationPrice")).toBe("-");
    expect(text("breakEvenPrice")).toBe("65,000.123456");

    document.getElementById("copy-btn")!.click();
    expect(writeText).toHaveBeenCalledWith("12345.6789");
  });
});
