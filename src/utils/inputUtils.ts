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

import { Decimal } from "decimal.js";
import { NUMBER_INPUT } from "../config/numberInput";

export type NumberInputOptions = {
  decimalPlaces?: number;
  maxDecimalPlaces?: number;
  isPercentage?: boolean;
  noDecimals?: boolean;
  maxValue?: number;
  minValue?: number;
  /** The bound value, so the mark follows a value set by the app. */
  shown?: string;
};

/**
 * BUG-1028 — the one rule for typed numbers. A single comma or point is the
 * decimal separator; `.5` reads as `0.5`. Returns "" for an empty field and
 * null for anything else, so that no caller ever guesses what a second
 * separator or a stray character meant.
 */
export function readNumberText(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return "";
  if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(text)) return null;
  const pointed = text.replace(",", ".").replace(/\.$/, "");
  return pointed.startsWith(".") ? `0${pointed}` : pointed;
}

/** A number still being typed, such as "" or "." — not yet worth marking. */
const PARTIAL_NUMBER = /^\d*[.,]?\d*$/;

/** Marks a field whose text cannot be read, and leaves the text as it is. */
function markUnreadable(node: HTMLInputElement, unreadable: boolean) {
  if (unreadable) {
    node.dataset.unreadable = "true";
    node.setAttribute("aria-invalid", "true");
  } else if (node.dataset.unreadable) {
    delete node.dataset.unreadable;
    node.removeAttribute("aria-invalid");
  }
}

/** Every field that takes a number; `data-number` is set by the actions below. */
const NUMBER_FIELDS =
  'input[inputmode="decimal"], input[inputmode="numeric"], input[type="number"], input[data-number]';

/** Whether this insertion is text from elsewhere rather than a key being typed. */
function isForeignText(inputType: string, text: string): boolean {
  if (/^insertFrom|^insertReplacementText$/.test(inputType)) return true;
  // A keyboard's clipboard chip arrives as one `insertText` of several characters.
  return inputType === "insertText" && text.length > 1;
}

/**
 * BUG-1028 — one input rule for every number field, set in `config/numberInput`.
 * A typed comma is the decimal sign: an English browser would otherwise turn
 * "1,5" into 15 in a number field. A pasted one may just as well separate
 * thousands ("1,000"), so such a text never reaches the field.
 */
export function guardNumberFields(root: Document, refused: () => void): () => void {
  const onBeforeInput = (event: Event) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.matches(NUMBER_FIELDS)) return;
    const { data, dataTransfer, inputType } = event as InputEvent;
    const text = data ?? dataTransfer?.getData("text/plain") ?? "";
    if (isForeignText(inputType, text)) {
      if (!text.includes(",")) return;
      event.preventDefault();
      refused();
      return;
    }
    if (inputType !== "insertText" || text === "" || !event.cancelable) return;
    const signed = field.dataset.signed !== undefined && NUMBER_INPUT.signKeys.test(text);
    if (!signed && !NUMBER_INPUT.typedKeys.test(text)) {
      event.preventDefault();
      return;
    }
    // A whole-number field has no decimal sign; its own check refuses the comma.
    if (text !== "," || field.getAttribute("inputmode") === "numeric") return;
    event.preventDefault();
    if (field.type === "number") {
      // A number field has no selection API.
      root.execCommand("insertText", false, NUMBER_INPUT.typedCommaBecomes);
      return;
    }
    const end = field.value.length;
    field.setRangeText(
      NUMBER_INPUT.typedCommaBecomes,
      field.selectionStart ?? end,
      field.selectionEnd ?? end,
      "end",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // `.5` becomes `0.5` in every number field, not only in those that attach an
  // action. Nothing else is touched: a field keeps its own validation.
  // "0." shows as the point is typed, after the app has taken the ".": the zero
  // is for the eye, so a stored limit never turns into a 0 nobody typed. A
  // number field is left out: it would report that zero.
  const zeroShown = new WeakSet<HTMLInputElement>();
  const onTyped = (event: Event) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.matches(NUMBER_FIELDS)) return;
    zeroShown.delete(field);
    if (field.type === "number") return;
    const typed = field.value;
    const [sign, digits] = splitSign(field, typed);
    if (digits !== ".") return;
    // After the app's own update of the field, which runs first.
    queueMicrotask(() => {
      if (field.value !== typed) return;
      field.value = sign + "0.";
      zeroShown.add(field);
    });
  };
  const onLeave = (event: Event) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.matches(NUMBER_FIELDS)) return;
    if (zeroShown.delete(field)) {
      // No digit followed: back to what the app was given.
      field.value = field.value.replace("0.", ".");
      return;
    }
    if (HALF_WRITTEN.test(splitSign(field, field.value)[1])) completeNumber(field);
  };
  root.addEventListener("beforeinput", onBeforeInput, true);
  // Capture phase: before the field's own blur handler reads and commits it.
  root.addEventListener("blur", onLeave, true);
  root.addEventListener("input", onTyped);
  return () => {
    root.removeEventListener("input", onTyped);
    root.removeEventListener("beforeinput", onBeforeInput, true);
    root.removeEventListener("blur", onLeave, true);
  };
}

/** A number missing its leading zero or its decimals, such as `.5` or `5,`. */
const HALF_WRITTEN = /^([.,]\d+|\d+[.,])$/;

/** The minus of a `data-signed` field, apart from the number behind it. */
function splitSign(node: HTMLInputElement, raw: string): [sign: "" | "-", digits: string] {
  const text = raw.trim();
  const negative = node.dataset.signed !== undefined && NUMBER_INPUT.signKeys.test(text.charAt(0));
  return negative ? ["-", text.slice(1)] : ["", text];
}

/** On leaving a field: `.5` becomes `0.5`; unreadable text stays and is marked. */
function completeNumber(node: HTMLInputElement) {
  const raw = node.value;
  const [sign, digits] = splitSign(node, raw);
  const read = readNumberText(digits);
  // A minus with nothing behind it is not an empty field.
  markUnreadable(node, read === null || (sign !== "" && read === ""));
  if (!read) return;
  // Typed decimals stay ("1.000" is not rewritten to "1"); only leading zeros go.
  const complete = sign + read.replace(/^0+(?=\d)/, "");
  if (complete === raw) return;
  node.value = complete;
  // Only where the text was not yet a number: whoever holds the value has not
  // seen it. Tidying "1.50" must not count as the trader editing the field.
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    node.dispatchEvent(new Event("input", { bubbles: true }));
    // For a field that takes its value on `change`, which fired before this.
    node.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

/**
 * The rule of `readNumberText` for a text field that keeps its own string.
 * `shown` is the bound value, so the mark follows a value set by the app.
 */
export function decimalText(node: HTMLInputElement, _shown?: string) {
  const isPartial = (text: string) => PARTIAL_NUMBER.test(splitSign(node, text)[1]);
  const onInput = () => markUnreadable(node, !isPartial(node.value));
  const onBlur = () => completeNumber(node);
  node.dataset.number = "";
  node.addEventListener("input", onInput);
  node.addEventListener("blur", onBlur);
  return {
    update(shown?: string) {
      if (shown !== undefined && isPartial(shown)) markUnreadable(node, false);
    },
    destroy() {
      node.removeEventListener("input", onInput);
      node.removeEventListener("blur", onBlur);
    },
  };
}

export function numberInput(
  node: HTMLInputElement,
  options: NumberInputOptions,
) {
  let {
    decimalPlaces,
    maxDecimalPlaces,
    isPercentage = false,
    noDecimals = false,
    maxValue,
    minValue,
  } = options;
  let stickyDecimalPlaces: number | null = null;
  node.dataset.number = "";

  const getDecimalPlaces = (value: string): number => {
    if (value.includes(".")) {
      return value.split(".")[1].length;
    }
    return 0;
  };

  const updateStickyPrecision = (value: string) => {
    const cleanValue = value.replace(",", ".").trim();
    if (cleanValue === "") {
      stickyDecimalPlaces = null;
      return;
    }
    try {
      const d = new Decimal(cleanValue);
      if (!d.isFinite() || d.isNaN()) {
        stickyDecimalPlaces = null;
      } else {
        // BUG-1072 — zeros typed past the limit do not make the step finer.
        const places = getDecimalPlaces(cleanValue);
        const limit = maxDecimalPlaces ?? decimalPlaces ?? places;
        stickyDecimalPlaces = Math.max(
          getDecimalPlaces(cleanValue.replace(/0+$/, "")),
          Math.min(places, limit),
        );
      }
    } catch {
      stickyDecimalPlaces = null;
    }
  };

  updateStickyPrecision(node.value);

  function handleInput(event: Event) {
    const inputElement = event.target as HTMLInputElement;
    const originalValue = inputElement.value;
    const text = originalValue.trim();
    // Anything that is not a number in the making stays as typed or pasted.
    if (!PARTIAL_NUMBER.test(text)) {
      markUnreadable(inputElement, true);
      stickyDecimalPlaces = null;
      return;
    }
    markUnreadable(inputElement, false);
    const value = text.replace(",", ".");
    if (value !== originalValue) {
      const cursorPosition = inputElement.selectionStart;
      const diff = value.length - originalValue.length;
      inputElement.value = value;
      if (cursorPosition) {
        const newCursorPosition = Math.max(0, cursorPosition + diff);
        inputElement.setSelectionRange(newCursorPosition, newCursorPosition);
      }
    }

    updateStickyPrecision(inputElement.value);
  }

  function handleBlur(event: Event) {
    completeNumber(event.target as HTMLInputElement);
  }

  function handleKeyDown(event: KeyboardEvent) {
    const allowedKeys = [
      "Backspace",
      "Delete",
      "Tab",
      "Enter",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
    ];
    const isShortcut = event.ctrlKey || event.metaKey;
    const isAllowedKey = allowedKeys.includes(event.key);
    const isDecimalSeparator = event.key === "." || event.key === ",";
    const isDigit = /^[0-9]$/.test(event.key);

    if (noDecimals && isDecimalSeparator) {
      event.preventDefault();
      return;
    }

    // A selected separator is about to be replaced, so it does not count.
    const { value: held, selectionStart: from, selectionEnd: to } = node;
    const kept = from === null || to === null ? held : held.slice(0, from) + held.slice(to);
    if (isDecimalSeparator && kept.includes(".")) {
      event.preventDefault();
      return;
    }

    if (!isDigit && !isAllowedKey && !isShortcut && !isDecimalSeparator) {
      event.preventDefault();
      return;
    }

    if (isDigit) {
      const limit = maxDecimalPlaces ?? decimalPlaces;
      if (limit !== undefined) {
        const value = node.value;
        const selectionStart = node.selectionStart ?? 0;
        const selectionEnd = node.selectionEnd ?? 0;
        const decimalPointIndex = value.indexOf(".");

        if (decimalPointIndex !== -1 && selectionStart > decimalPointIndex) {
          // BUG-1072 — the limit counts digits that change the value, so a
          // typed "1.000" stays on a field with one decimal place.
          const next = value.slice(0, selectionStart) + event.key + value.slice(selectionEnd);
          if (
            getDecimalPlaces(next.replace(/0+$/, "")) > limit &&
            selectionStart === selectionEnd
          ) {
            event.preventDefault();
            return;
          }
        }
      }
    }

    const isArrowKey = event.key === "ArrowUp" || event.key === "ArrowDown";
    if (!isArrowKey) {
      return;
    }
    event.preventDefault();

    // BUG-1028 — a step must not replace text no number can be read from.
    if (readNumberText(node.value) === null && !PARTIAL_NUMBER.test(node.value.trim())) return;

    const operation = event.key === "ArrowUp" ? "add" : "sub";
    const rawValue = node.value.replace(",", ".");
    const cursorPosition = node.selectionStart ?? rawValue.length;

    if (rawValue.trim() === "") {
      handleEmptyInputArrow(operation);
      return;
    }

    try {
      const d = new Decimal(rawValue);
      if (!d.isFinite() || d.isNaN()) {
        handleEmptyInputArrow(operation);
        return;
      }
      performStep(rawValue, operation, cursorPosition);
    } catch {
      handleEmptyInputArrow(operation);
    }
  }

  function handleEmptyInputArrow(operation: "add" | "sub") {
    let startValue = 1;
    if (minValue !== undefined && startValue < minValue) {
      startValue = minValue;
    }
    let newValue =
      operation === "add"
        ? new Decimal(startValue)
        : new Decimal(minValue !== undefined ? minValue : 0);

    newValue = clampValue(newValue);

    const finalValueString = newValue.toFixed();
    updateNodeValue(finalValueString, finalValueString.length);
  }

  function performStep(
    rawValue: string,
    operation: "add" | "sub",
    cursorPosition: number,
  ) {
    let value = new Decimal(rawValue);

    const step = calculateStep(rawValue, cursorPosition);
    let newValue = value[operation](step);
    newValue = clampValue(newValue);

    const originalLength = node.value.length;
    const finalValueString = formatNewValue(newValue, operation);

    const lengthDifference = finalValueString.length - originalLength;
    const newCursorPosition = cursorPosition + lengthDifference;

    updateNodeValue(finalValueString, newCursorPosition);
  }

  function calculateStep(rawValue: string, cursorPosition: number): Decimal {
    // For strict mode, the original cursor-based logic is sufficient.
    if (decimalPlaces !== undefined) {
      const decimalPointIndex = rawValue.indexOf(".");
      let power;
      if (decimalPointIndex === -1) {
        power = rawValue.length - cursorPosition;
      } else {
        if (cursorPosition > decimalPointIndex) {
          power = decimalPointIndex + 1 - cursorPosition;
        } else {
          power = decimalPointIndex - cursorPosition;
        }
      }
      return new Decimal(10).pow(power);
    }

    // For dynamic mode, combine cursor position and sticky precision.
    // 1. Calculate step based on cursor position.
    const decimalPointIndex = rawValue.indexOf(".");
    let power;
    if (decimalPointIndex === -1) {
      power = rawValue.length - cursorPosition;
    } else {
      if (cursorPosition > decimalPointIndex) {
        power = decimalPointIndex + 1 - cursorPosition;
      } else {
        power = decimalPointIndex - cursorPosition;
      }
    }
    const cursorStep = new Decimal(10).pow(power);

    // 2. Calculate minimum step based on sticky precision.
    const minStep =
      stickyDecimalPlaces && stickyDecimalPlaces > 0
        ? new Decimal(10).pow(new Decimal(-stickyDecimalPlaces))
        : new Decimal(1);

    // 3. Return the larger of the two.
    return Decimal.max(cursorStep, minStep);
  }

  function clampValue(value: Decimal): Decimal {
    if (maxValue !== undefined && value.greaterThan(maxValue)) {
      return new Decimal(maxValue);
    }
    if (minValue !== undefined && value.lessThan(minValue)) {
      return new Decimal(minValue);
    }
    return value;
  }

  function formatNewValue(value: Decimal, operation: "add" | "sub"): string {
    if (noDecimals) {
      return value.toFixed(0);
    }

    if (decimalPlaces !== undefined) {
      return value.toFixed(decimalPlaces);
    }

    if (stickyDecimalPlaces !== null && operation === "add") {
      return value.toFixed(stickyDecimalPlaces);
    }

    // toFixed, not toString: "1e-7" is not a number a field can hold.
    return value.toFixed();
  }

  function updateNodeValue(
    finalValueString: string,
    newCursorPosition: number,
  ) {
    node.value = finalValueString;
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.setSelectionRange(newCursorPosition, newCursorPosition);
  }

  node.addEventListener("input", handleInput);
  node.addEventListener("keydown", handleKeyDown);
  node.addEventListener("blur", handleBlur);

  return {
    update(newOptions: NumberInputOptions) {
      options = { ...options, ...newOptions };
      decimalPlaces = newOptions.decimalPlaces;
      maxDecimalPlaces = newOptions.maxDecimalPlaces;
      isPercentage = newOptions.isPercentage ?? isPercentage;
      noDecimals = newOptions.noDecimals ?? noDecimals;
      maxValue = newOptions.maxValue;
      minValue = newOptions.minValue;
      if (newOptions.shown !== undefined && PARTIAL_NUMBER.test(newOptions.shown.trim())) {
        markUnreadable(node, false);
      }
      updateStickyPrecision(node.value);
    },
    destroy() {
      node.removeEventListener("input", handleInput);
      node.removeEventListener("keydown", handleKeyDown);
      node.removeEventListener("blur", handleBlur);
    },
  };
}
