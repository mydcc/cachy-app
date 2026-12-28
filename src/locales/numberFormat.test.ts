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

// ADR-0039: the German texts write numbers the way every other figure does.

import { describe, expect, it } from "vitest";
import de from "./locales/de.json";

const documents = import.meta.glob("../lib/assets/content/*.de.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, child]) => strings(child, path ? `${path}.${key}` : key),
  );
}

// LaTeX index lists such as `_{1,2,3}` and `i=2,3` separate items, not decimals.
const LATEX_LISTS = /_\{[1-9](?:,[1-9])+\}|\bi=[1-9](?:,[1-9])+/g;
// `0,015`, `2,41`, `,5`. `1,200` is the only shape read as thousands.
const DECIMAL_COMMA = /(?<![\d.,])0,\d|\d,(?!\d{3}(?!\d))\d|(?<=\s),\d/;
// ICU writes these with the app's language, `1.000` in German.
const LOCALE_NUMBER =
  /\{\s*\w+\s*,\s*number\b|\{\s*\w+\s*,\s*(?:plural|selectordinal)\s*,[^]*#/;

const writesDecimalComma = (text: string) =>
  DECIMAL_COMMA.test(text.replace(LATEX_LISTS, ""));

describe("German number texts", () => {
  const all = [...strings(de), ...Object.entries(documents)];
  const offenders = (violates: (text: string) => boolean) =>
    all.filter(([, text]) => violates(text)).map(([path]) => path);

  it.each([
    "2,41 Prozent",
    "Faktor=0,5",
    "_{0,5}",
    "Wert: 0,015",
    "Betrag ,5",
    "{0,5}",
    "1,25",
  ])("recognises the decimal comma in %s", (text) =>
    expect(writesDecimalComma(text)).toBe(true),
  );

  it.each([
    "1,200 USDT",
    "65,000.50",
    "i=2,3",
    "_{1,2}",
    "_{1,2,3}",
    "RSI 14, 30",
  ])("accepts %s", (text) => expect(writesDecimalComma(text)).toBe(false));

  it.each([
    "{n, number}",
    "{n,number,integer}",
    "{n, plural, one {#}}",
    "{n, selectordinal, one {#.}}",
  ])("recognises the ICU number in %s", (text) =>
    expect(LOCALE_NUMBER.test(text)).toBe(true),
  );

  it("reads the German documents too", () => {
    expect(Object.keys(documents).length).toBeGreaterThan(5);
  });

  it("writes no decimal comma", () => {
    expect(offenders(writesDecimalComma)).toEqual([]);
  });

  it("lets ICU format no number with the German locale", () => {
    expect(offenders((text) => LOCALE_NUMBER.test(text))).toEqual([]);
  });
});
