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

/* BUG-1028 — one rule for typed numbers. */

import { describe, it, expect, vi } from "vitest";
import { PASTED_COMMA_REFUSED, decimalText, numberInput, readNumberText } from "./inputUtils";

describe("readNumberText", () => {
    it.each([
        ["", ""],
        [".5", "0.5"],
        [",5", "0.5"],
        ["25,5", "25.5"],
        ["5.", "5"],
        [" 7 ", "7"],
        ["1.50", "1.50"],
    ])("reads %j as %j", (raw, read) => {
        expect(readNumberText(raw)).toBe(read);
    });

    it.each([".", ",", "1.000,5", "1,000.5", "1..5", "-1", "1e5", "5 USDT", "abc"])(
        "does not guess %j",
        (raw) => {
            expect(readNumberText(raw)).toBeNull();
        },
    );
});

function field(attach: (node: HTMLInputElement) => unknown) {
    const node = document.createElement("input");
    const seen = vi.fn();
    attach(node);
    node.addEventListener("input", () => seen(node.value));
    const type = (value: string) => {
        node.value = value;
        node.dispatchEvent(new Event("input"));
    };
    const leave = () => node.dispatchEvent(new Event("blur"));
    return { node, type, leave, seen };
}

describe.each([
    ["decimalText", (node: HTMLInputElement) => decimalText(node)],
    ["numberInput", (node: HTMLInputElement) => numberInput(node, {})],
])("%s", (_name, attach) => {
    it.each([".5", ",5"])("completes %j on leaving and reports it", (raw) => {
        const { node, type, leave, seen } = field(attach);
        type(raw);
        leave();
        expect(node.value).toBe("0.5");
        expect(seen).toHaveBeenLastCalledWith("0.5");
        expect(node.hasAttribute("data-unreadable")).toBe(false);
    });

    it("keeps unreadable text and marks it", () => {
        const { node, type, leave } = field(attach);
        type("1.000,5");
        expect(node.value).toBe("1.000,5");
        leave();
        expect(node.value).toBe("1.000,5");
        expect(node.dataset.unreadable).toBe("true");
        expect(node.getAttribute("aria-invalid")).toBe("true");
        type("1000,5");
        expect(node.hasAttribute("data-unreadable")).toBe(false);
    });

    it("never writes an exponent", () => {
        const { node, type, leave } = field(attach);
        type("0,00000001");
        leave();
        expect(node.value).toBe("0.00000001");
    });

    it("reports nothing for a field that was only tidied", () => {
        const { node, leave, seen } = field(attach);
        node.value = "1.50";
        leave();
        expect(node.value).toBe("1.5");
        expect(seen).not.toHaveBeenCalled();
    });
});

describe("numberInput stepping", () => {
    it("steps a tiny value without an exponent", () => {
        const { node, type } = field((n) => numberInput(n, {}));
        type("0.00000001");
        node.selectionStart = node.selectionEnd = node.value.length;
        node.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
        expect(node.value).toBe("0.00000002");
    });
});

describe("BUG-1028 — a field that takes its value on change", () => {
    it.each([
        [",5", "0.5"],
        ["7,8", "7.8"],
    ])("hands %s over as %s on leaving", (typed, read) => {
        const node = document.createElement("input");
        const taken: string[] = [];
        node.addEventListener("change", () => taken.push(node.value));
        const action = decimalText(node);
        node.value = typed;
        node.dispatchEvent(new Event("change"));
        node.dispatchEvent(new Event("blur"));
        action.destroy();

        expect(taken.at(-1)).toBe(read);
    });
});

describe("BUG-1028 — arrow keys keep unreadable text", () => {
    it.each(["ArrowUp", "ArrowDown"])("%s leaves 1.000,5 as typed", (key) => {
        const node = document.createElement("input");
        const action = numberInput(node, {});
        node.value = "1.000,5";

        node.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
        action.destroy();

        expect(node.value).toBe("1.000,5");
    });
});

describe.each([
    ["decimalText", (node: HTMLInputElement) => decimalText(node)],
    ["numberInput", (node: HTMLInputElement) => numberInput(node, {})],
])("BUG-1028 — a pasted comma, %s", (_name, attach) => {
    const insert = (inputType: string, data: string) => {
        const node = document.createElement("input");
        const action = attach(node);
        const said = vi.fn();
        node.addEventListener(PASTED_COMMA_REFUSED, said);
        const event = new InputEvent("beforeinput", { inputType, data, cancelable: true });
        node.dispatchEvent(event);
        action.destroy();
        return { refused: event.defaultPrevented, said: said.mock.calls.length };
    };

    it.each([
        ["insertFromPaste", "1,000"],
        ["insertFromPaste", "48,163.2"],
        ["insertFromDrop", "1,5"],
        ["insertReplacementText", "1,5"],
        ["insertText", "1,000"],
    ])("refuses %s of %j and says so", (inputType, data) => {
        expect(insert(inputType, data)).toEqual({ refused: true, said: 1 });
    });

    it.each([
        ["insertText", ","],
        ["insertFromPaste", "1000.5"],
        ["insertCompositionText", "12,5"],
    ])("leaves %s of %j alone", (inputType, data) => {
        expect(insert(inputType, data)).toEqual({ refused: false, said: 0 });
    });
});
