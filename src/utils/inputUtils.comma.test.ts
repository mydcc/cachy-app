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
import { decimalText, guardNumberFields, numberInput, readNumberText } from "./inputUtils";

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

    // BUG-1072 — "1,000" typed stays "1.000", as in the Bitunix form.
    it.each([
        ["1,000", "1.000"],
        ["1.000", "1.000"],
        ["10,50", "10.50"],
        [",50", "0.50"],
        ["007", "7"],
    ])("keeps the typed decimals of %j on leaving", (raw, kept) => {
        const { node, type, leave } = field(attach);
        type(raw);
        leave();
        expect(node.value).toBe(kept);
    });

    it("never writes an exponent", () => {
        const { node, type, leave } = field(attach);
        type("0,00000001");
        leave();
        expect(node.value).toBe("0.00000001");
    });

    it("reports nothing for a field that was only tidied", () => {
        const { node, leave, seen } = field(attach);
        node.value = "007";
        leave();
        expect(node.value).toBe("7");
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

    // BUG-1072 — typed zeros past the limit must not make the step finer.
    it("keeps the step within the decimal limit after typed zeros", () => {
        const { node, type } = field((n) => numberInput(n, { maxDecimalPlaces: 1 }));
        type("65000.000");
        node.selectionStart = node.selectionEnd = node.value.length;
        node.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
        expect(node.value).toBe("65000.1");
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

describe("BUG-1028 — the comma rule for every number field", () => {
    const insert = (attributes: Record<string, string>, inputType: string, data: string) => {
        const node = document.body.appendChild(document.createElement("input"));
        for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
        const refused = vi.fn();
        const stop = guardNumberFields(document, refused);
        const event = new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true });
        node.dispatchEvent(event);
        stop();
        node.remove();
        return { taken: !event.defaultPrevented, refused: refused.mock.calls.length, value: node.value };
    };

    it.each([
        ["insertFromPaste", "1,000"],
        ["insertFromPaste", "48,163.2"],
        ["insertFromDrop", "1,5"],
        ["insertReplacementText", "1,5"],
        ["insertText", "1,000"],
    ])("refuses %s of %j and says so", (inputType, data) => {
        for (const attributes of [{ inputmode: "decimal" }, { type: "number" }, { "data-number": "" }]) {
            expect(insert(attributes, inputType, data)).toEqual({ taken: false, refused: 1, value: "" });
        }
    });

    it("writes a point for a typed comma", () => {
        expect(insert({ inputmode: "decimal" }, "insertText", ",")).toEqual({
            taken: false,
            refused: 0,
            value: ".",
        });
    });

    it.each([
        [{ inputmode: "decimal" }, "insertFromPaste", "1000.5"],
        [{ inputmode: "numeric" }, "insertText", ","],
        [{ type: "text" }, "insertFromPaste", "a,b"],
    ])("leaves %j alone on %s of %j", (attributes, inputType, data) => {
        expect(insert(attributes, inputType, data)).toEqual({ taken: true, refused: 0, value: "" });
    });
});

describe("BUG-1028 — typed keys follow the Bitunix form", () => {
    const type = (attributes: Record<string, string>, key: string) => {
        const node = document.body.appendChild(document.createElement("input"));
        for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
        const stop = guardNumberFields(document, vi.fn());
        const event = new InputEvent("beforeinput", {
            inputType: "insertText",
            data: key,
            bubbles: true,
            cancelable: true,
        });
        node.dispatchEvent(event);
        stop();
        node.remove();
        return event.defaultPrevented ? "ignored" : "taken";
    };

    it.each(["-", "+", "e", " ", "a"])("ignores %j in an unsigned field", (key) => {
        expect(type({ inputmode: "decimal" }, key)).toBe("ignored");
    });

    it("takes a minus only where the field is signed", () => {
        expect(type({ inputmode: "decimal", "data-signed": "" }, "-")).toBe("taken");
        expect(type({ inputmode: "decimal", "data-signed": "" }, "e")).toBe("ignored");
    });
});

describe("BUG-1028 — a signed field reads a negative number", () => {
    const leave = (typed: string) => {
        const node = document.body.appendChild(document.createElement("input"));
        node.setAttribute("data-signed", "");
        const action = decimalText(node);
        node.value = typed;
        node.dispatchEvent(new Event("input"));
        const whileTyping = node.dataset.unreadable;
        node.dispatchEvent(new Event("blur"));
        action.destroy();
        node.remove();
        return { whileTyping, value: node.value, unreadable: node.dataset.unreadable };
    };

    it.each([
        ["-0.0001", "-0.0001"],
        ["-.5", "-0.5"],
        ["\u221210", "-10"],
    ])("takes %s", (typed, read) => {
        expect(leave(typed)).toEqual({ whileTyping: undefined, value: read, unreadable: undefined });
    });

    it.each(["-", "--5", "5-"])("marks %j on leaving", (typed) => {
        expect(leave(typed)).toMatchObject({ value: typed, unreadable: "true" });
    });
});

// BUG-1072 — a field that attaches no action of its own gets the rule too.
describe("guardNumberFields on leaving a field", () => {
    function left(value: string, attributes: Record<string, string> = { inputmode: "decimal" }) {
        const node = document.createElement("input");
        Object.entries(attributes).forEach(([name, set]) => node.setAttribute(name, set));
        node.value = value;
        document.body.appendChild(node);
        const events: string[] = [];
        node.addEventListener("input", () => events.push(`input ${node.value}`));
        node.addEventListener("change", () => events.push(`change ${node.value}`));
        const remove = guardNumberFields(document, () => {});
        node.dispatchEvent(new FocusEvent("blur"));
        remove();
        node.remove();
        return { value: node.value, events };
    }

    it.each([
        [".5", "0.5"],
        [",5", "0.5"],
        ["5.", "5"],
    ])("completes %j to %j and reports it", (raw, complete) => {
        expect(left(raw)).toEqual({
            value: complete,
            events: [`input ${complete}`, `change ${complete}`],
        });
    });

    it("keeps the minus of a signed field", () => {
        expect(left("-.5", { inputmode: "decimal", "data-signed": "" }).value).toBe("-0.5");
    });

    it.each(["", ".", "0.50", "1e-7", "-20", "abc."])("leaves %j alone", (raw) => {
        expect(left(raw)).toEqual({ value: raw, events: [] });
    });

    it("leaves a field that takes no number alone", () => {
        expect(left(".5", { type: "text" })).toEqual({ value: ".5", events: [] });
    });
});

// BUG-1072 — the price precision must not swallow typed zeros: "1,000" is "1.000".
describe("numberInput with a decimal limit", () => {
    function press(value: string, caret: number, key: string) {
        const node = document.createElement("input");
        numberInput(node, { maxDecimalPlaces: 1 });
        node.value = value;
        node.setSelectionRange(caret, caret);
        const event = new KeyboardEvent("keydown", { key, cancelable: true });
        node.dispatchEvent(event);
        return !event.defaultPrevented;
    }

    it.each(["1.0", "1.00", "65000.5"])("takes a further zero at the end of %j", (value) => {
        expect(press(value, value.length, "0")).toBe(true);
    });

    it("still refuses a further digit that changes the value", () => {
        expect(press("1.0", 3, "5")).toBe(false);
        expect(press("1.00", 4, "5")).toBe(false);
    });

    it("still refuses a zero that moves a digit past the limit", () => {
        expect(press("1.5", 2, "0")).toBe(false);
    });
});

// BUG-1072 — a field that commits on blur must read the completed text, and
// completing afterwards would bring its cleared draft back.
describe("completion order against a field's own blur handler", () => {
    it("completes before the field commits", () => {
        const node = document.createElement("input");
        node.setAttribute("inputmode", "decimal");
        document.body.appendChild(node);
        let draft: string | null = null;
        const committed: (string | null)[] = [];
        node.addEventListener("input", () => (draft = node.value));
        node.addEventListener("blur", () => {
            committed.push(draft);
            draft = null;
        });
        const remove = guardNumberFields(document, () => {});

        node.focus();
        node.value = ".5";
        node.dispatchEvent(new Event("input", { bubbles: true }));
        node.blur();

        expect(committed).toEqual(["0.5"]);
        expect(draft).toBeNull();
        remove();
        node.remove();
    });
});

// BUG-1072 — "0." shows as the point is typed. The zero is for the eye only: a
// field that stores on every keystroke must not take a 0 nobody typed, or a
// risk limit of 500 becomes "block everything".
describe("the zero shown for a point typed first", () => {
    async function typedPoint(value: string, attributes: Record<string, string> = { inputmode: "decimal" }) {
        const node = document.body.appendChild(document.createElement("input"));
        for (const [name, set] of Object.entries(attributes)) node.setAttribute(name, set);
        const stop = guardNumberFields(document, () => {});
        const seen: string[] = [];
        node.addEventListener("input", () => seen.push(node.value));
        node.focus();
        node.value = value;
        node.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        const close = () => {
            stop();
            node.remove();
        };
        return { node, seen, close };
    }

    it.each([
        [".", "0."],
        ["-.", "-0."],
    ])("shows %j as %j and reports only what was typed", async (value, shown) => {
        const { node, seen, close } = await typedPoint(value, { inputmode: "decimal", "data-signed": "" });
        expect(node.value).toBe(shown);
        expect(seen).toEqual([value]);
        close();
    });

    it("takes the zero back on leaving if no digit followed", async () => {
        const { node, seen, close } = await typedPoint(".");
        node.blur();
        expect(node.value).toBe(".");
        expect(seen).toEqual(["."]);
        close();
    });

    it("keeps it once a digit followed", async () => {
        const { node, seen, close } = await typedPoint(".");
        node.value += "5";
        node.dispatchEvent(new Event("input", { bubbles: true }));
        node.blur();
        expect(node.value).toBe("0.5");
        expect(seen).toEqual([".", "0.5"]);
        close();
    });

    it("keeps a zero the trader typed", async () => {
        const { node, close } = await typedPoint("0.");
        node.blur();
        expect(node.value).toBe("0");
        close();
    });
});
