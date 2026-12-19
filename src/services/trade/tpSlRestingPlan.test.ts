/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, it, expect } from "vitest";
import de from "../../locales/locales/de.json";
import en from "../../locales/locales/en.json";
import { formatVenueActionError } from "../../utils/errorUtils";
import { TPSL_MODIFY_REFUSALS, TpSlModifyRefusedError } from "./tpSlRestingPlan";

/*
 * The refusals reach the trader through the formatter the chart toast and the
 * edit modal share. Its fallback for an unknown error is "modify failed", which
 * would hide the one thing the trader has to know: nothing was sent, and why.
 */
describe("TpSlModifyRefusedError (BUG-1003)", () => {
    const lookup = (locale: object) => (key: string) =>
        key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], locale) as string;

    it.each(
        Object.values(TPSL_MODIFY_REFUSALS).flatMap((key) => [
            [key, "de", de] as const,
            [key, "en", en] as const,
        ]),
    )("shows %s in %s rather than a generic failure", (key, _name, locale) => {
        const t = lookup(locale);
        const shown = formatVenueActionError(new TpSlModifyRefusedError(key), {
            t: t as never,
            maxLength: 200,
            useCodeFallback: true,
            translateGenericKeys: ["apiErrors.generic", "apiErrors.invalidResponse"],
            fallbackKey: "errors.modifyFailed",
        });
        // Whole, not cut at the toast's 200 characters.
        expect(shown).toBe(t(key));
    });
});
