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

/**
 * The codes with which a venue refuses the API key itself (BUG-1020): missing or
 * unknown key, wrong secret or passphrase, missing permission, IP not allowed.
 * From docs/bitunix-api/09_error_codes.md and docs/bitget-api/08_error_codes.md.
 *
 * Bitunix answers an unknown key with 10003 "Token invalid" (observed
 * 2026-12-27), though its table words that code as a missing key. Rate limits,
 * clock skew and outages are left out: they say nothing about the key.
 */
const API_KEY_REFUSALS: Readonly<Record<string, ReadonlySet<string>>> = {
    bitunix: new Set(["403", "10003", "10004", "10007"]),
    bitget: new Set([
        "22010", "40001", "40006", "40009", "40011", "40012", "40014",
        "40018", "40025", "40036", "40037", "40038", "40040", "40041",
    ]),
};

/** The venue's own code in an error envelope of our API, or `undefined`. */
export function venueCodeOf(json: unknown): string | undefined {
    const code = (json as { error?: { details?: { venueCode?: unknown } } } | null)?.error?.details?.venueCode;
    return typeof code === "string" ? code : undefined;
}

export function refusesApiKey(venue: string, venueCode: string | undefined): boolean {
    return venueCode !== undefined && API_KEY_REFUSALS[venue]?.has(venueCode) === true;
}
