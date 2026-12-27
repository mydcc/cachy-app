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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * The daily loss limit starts anew at 00:00 UTC, whatever zone the trader is in.
 *
 * `.timezone.test.ts` selects the `timezone` Vitest project (`pool: "forks"`),
 * the only one where `process.env.TZ` takes effect. CI runs in UTC, where a
 * local day start passes too, so the limit itself is asked here in other zones
 * and not only the helper that finds the day.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

vi.mock("$app/env", () => ({ browser: true, dev: true }));
vi.mock("./logger", () => ({
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./omsService", () => ({ omsService: { getPositions: () => [] } }));
const journal = vi.hoisted(() => ({ entries: [] as Array<Record<string, unknown>> }));
vi.mock("../stores/journal.svelte", () => ({
    journalState: { allStoredEntries: () => journal.entries },
}));

import { rmsService } from "./rmsService";
import { riskState } from "../stores/riskLimits.svelte";
import { settingsState } from "../stores/settings.svelte";

const HOUR = 3_600_000;
const ORIGINAL_TZ = process.env.TZ;
const iso = (at: number) => new Date(at).toISOString();

/** A trade opened the day before it closed, so only the close can place it. */
const closed = (pnl: string, at: number, over: Record<string, unknown> = {}) => ({
    id: `t-${at}`,
    status: "Lost",
    date: iso(at - 24 * HOUR),
    exitDate: iso(at),
    totalNetProfit: new Decimal(pnl),
    ...over,
});
const assess = (now: number) => {
    const { loss, complete, cause } = rmsService.assessDailyLoss(now);
    return { loss: loss.toString(), complete, cause };
};

beforeEach(() => {
    settingsState.apiProvider = "bitunix";
    settingsState.accounts = [{ id: "acc-1", name: "Main", exchange: "bitunix", keys: { key: "k", secret: "s" } }];
    settingsState.activeAccountId = "acc-1";
});

beforeEach(() => {
    localStorage.clear();
    riskState.reloadFromStorage();
    journal.entries = [];
});
afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
});

describe.each([
    ["UTC", "2026-08-16"],
    ["Europe/Berlin", "2026-08-16"],
    ["America/New_York", "2026-08-16"],
    ["Pacific/Kiritimati", "2026-08-16"],
    // The clocks change on these days.
    ["Europe/Berlin", "2026-03-29"],
    ["America/New_York", "2026-03-08"],
])("the daily loss limit's day in %s on %s", (zone, day) => {
    const midnight = Date.parse(`${day}T00:00:00.000Z`);
    const noon = midnight + 12 * HOUR;
    const lastMoment = midnight + 24 * HOUR - 1;

    beforeEach(() => {
        process.env.TZ = zone;
        expect(Intl.DateTimeFormat().resolvedOptions().timeZone, `TZ=${zone} did not take effect`).toBe(zone);
    });

    it("counts a loss from 00:00:00.000 UTC on, and none from a millisecond earlier", () => {
        journal.entries = [closed("-500", midnight - 1), closed("-40", midnight)];
        expect(assess(midnight - 1)).toEqual({ loss: "-500", complete: true, cause: null });
        for (const now of [midnight, noon, lastMoment]) {
            expect(assess(now)).toEqual({ loss: "-40", complete: true, cause: null });
        }
        expect(assess(lastMoment + 1)).toEqual({ loss: "0", complete: true, cause: null });
    });

    it.each([
        ["marked at midnight", 0, false, "unresolved-position"],
        ["marked a millisecond earlier", -1, true, null],
    ])("asks for the result of a position %s", (_case, offset, complete, cause) => {
        journal.entries = [{ id: "u", status: "Open", isManual: false, date: iso(midnight - HOUR), unresolvedSince: iso(midnight + offset) }];
        expect(assess(noon)).toEqual({ loss: "0", complete, cause });
    });

    it.each([
        ["at midnight", 0, true, null],
        ["a millisecond earlier", -1, false, "stale-sync"],
    ])("takes a sync from %s", (_case, offset, complete, cause) => {
        journal.entries = [closed("-40", noon - HOUR, { isManual: false })];
        riskState.recordHistorySync("acc-1", midnight + offset);
        expect(assess(noon)).toEqual({ loss: "-40", complete, cause });
    });

    it.each([
        ["at midnight", 0, false, "unknown-status"],
        ["a millisecond earlier", -1, true, null],
    ])("reads a broken entry closed %s", (_case, offset, complete, cause) => {
        journal.entries = [closed("-40", midnight + offset, { status: "???" })];
        expect(assess(noon)).toEqual({ loss: "0", complete, cause });
    });

    it("keeps a released kill switch from arming until 00:00 UTC", () => {
        riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "100");
        riskState.engageKillSwitch(noon);
        riskState.releaseKillSwitch({ confirmed: true }, noon);
        journal.entries = [closed("-150", noon), closed("-150", lastMoment + 1)];
        rmsService.maybeAutoEngageKillSwitch(lastMoment);
        expect(riskState.isKillSwitchEngaged).toBe(false);
        rmsService.maybeAutoEngageKillSwitch(lastMoment + 1);
        expect(riskState.isKillSwitchEngaged).toBe(true);
    });
});
