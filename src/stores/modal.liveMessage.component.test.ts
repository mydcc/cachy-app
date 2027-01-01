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

/* BUG-1023 — a dialog given a function keeps restating it until answered. */

import { describe, it, expect, vi } from "vitest";
import { flushSync } from "svelte";
import { modalState } from "./modal.svelte";
import { windowManager } from "../lib/windows/WindowManager.svelte";
import type { DialogWindow } from "../lib/windows/implementations/DialogWindow.svelte";
import { bookSize } from "../tests/helpers/reactiveBookSize.svelte";

vi.mock("$app/env", () => ({ browser: true, dev: false, building: false, version: "test" }));

describe("modalState.show with a live message", () => {
    it("restates the message while open and stops once answered", async () => {
        bookSize.count = 2;
        const read = vi.fn(() => `open: ${bookSize.count}`);
        const answered = modalState.show("title", read, "confirm");
        flushSync();
        const win = windowManager.windows.find((w) => w.windowType === "dialog") as DialogWindow;
        expect(win.message).toBe("open: 2");

        bookSize.count = 1;
        flushSync();
        expect(win.message).toBe("open: 1");

        win.closeWith(true);
        await expect(answered).resolves.toBe(true);
        read.mockClear();
        bookSize.count = 0;
        flushSync();
        expect(read).not.toHaveBeenCalled();
    });
});
