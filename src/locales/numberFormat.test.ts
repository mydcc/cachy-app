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

function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    strings(child, path ? `${path}.${key}` : key),
  );
}

// A comma between two digits, except inside a LaTeX list such as `i=2,3`.
const DECIMAL_COMMA = /(?<![\d.,=]|_\{|_)\d+,(?!\d{3}(?!\d))\d+(?!\d|,\d)/;
// ICU writes these with the app's language, `1.000` in German.
const LOCALE_NUMBER = /\{\w+, number|plural,[^]*#/;

describe("German number texts", () => {
  const all = strings(de);

  it("writes no decimal comma", () => {
    expect(all.filter(([, text]) => DECIMAL_COMMA.test(text)).map(([path]) => path)).toEqual([]);
  });

  it("lets ICU format no number with the German locale", () => {
    expect(all.filter(([, text]) => LOCALE_NUMBER.test(text)).map(([path]) => path)).toEqual([]);
  });
});
