/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

/**
 * The daily loss limit starts anew at 00:00 UTC, whatever zone the trader is in.
 * CI runs in UTC, where a local day start looks right too. `.timezone.test.ts`
 * selects the Vitest project whose pool lets `process.env.TZ` take effect.
 */

import { afterEach, describe, expect, it } from "vitest";
import { utcDayStart } from "./utcDay";

const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("utcDayStart", () => {
  it.each(["UTC", "Europe/Berlin", "America/New_York", "Pacific/Kiritimati"])("starts the day at 00:00 UTC in %s", (zone) => {
    process.env.TZ = zone;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone, `TZ=${zone} did not take effect`).toBe(zone);

    const midnight = Date.UTC(2026, 7, 16);
    expect(utcDayStart(midnight - 1)).toBe(Date.UTC(2026, 7, 15));
    expect(utcDayStart(midnight)).toBe(midnight);
    expect(utcDayStart(midnight + 12 * 3_600_000)).toBe(midnight);
  });
});
