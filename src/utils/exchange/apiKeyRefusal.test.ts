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

import { describe, expect, it } from "vitest";
import { refusesApiKey, venueCodeOf } from "./apiKeyRefusal";

describe("refusesApiKey (BUG-1020)", () => {
    it.each([
        "22010", "40001", "40006", "40009", "40011", "40012", "40014",
        "40018", "40025", "40036", "40037", "40038", "40040", "40041",
    ])("Bitget %s concerns the key", (code) => {
        expect(refusesApiKey("bitget", code)).toBe(true);
    });

    it.each(["40005", "40008", "40010", "40015", "429"])("Bitget %s does not", (code) => {
        expect(refusesApiKey("bitget", code)).toBe(false);
    });

    it("keeps the venues' codes apart and knows no other venue", () => {
        expect(refusesApiKey("bitunix", "40006")).toBe(false);
        expect(refusesApiKey("bitget", "10003")).toBe(false);
        expect(refusesApiKey("kraken", "10003")).toBe(false);
        expect(refusesApiKey("bitunix", undefined)).toBe(false);
    });
});

describe("venueCodeOf", () => {
    it("reads the venue's code, not ours", () => {
        const json = { success: false, error: { code: "UPSTREAM_REJECTED", details: { venueCode: "10003" } } };
        expect(venueCodeOf(json)).toBe("10003");
    });

    it.each([null, undefined, "text", {}, { error: null }, { error: { code: "10003" } }])("answers undefined for %j", (json) => {
        expect(venueCodeOf(json)).toBeUndefined();
    });
});
