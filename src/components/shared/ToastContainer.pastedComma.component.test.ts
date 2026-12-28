// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/* BUG-1028 — a refused paste is said out loud. */

import { describe, it, expect } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ToastContainer from "./ToastContainer.svelte";
import { toastService } from "../../services/toastService.svelte";
import { decimalText } from "../../utils/inputUtils";

describe("ToastContainer and a refused paste", () => {
    it("says why nothing was inserted", () => {
        const host = document.body.appendChild(document.createElement("div"));
        const app = mount(ToastContainer, { target: host });
        flushSync();
        const field = document.body.appendChild(document.createElement("input"));
        const action = decimalText(field);

        field.dispatchEvent(
            new InputEvent("beforeinput", {
                inputType: "insertFromPaste",
                data: "1,000",
                bubbles: true,
                cancelable: true,
            }),
        );
        flushSync();

        expect(toastService.toasts.map((t) => t.type)).toEqual(["error"]);
        expect(host.textContent).toMatch(/comma|Komma|pastedCommaRefused/);

        action.destroy();
        field.remove();
        unmount(app);
        host.remove();
    });
});
