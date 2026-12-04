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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("$app/env", () => ({ browser: true, dev: true }));

import { riskState } from "./riskLimits.svelte";
import { CONSTANTS } from "../lib/constants";

function writeLegacy(blob: Record<string, unknown>): void {
    localStorage.setItem(CONSTANTS.LOCAL_STORAGE_RISK_KEY, JSON.stringify(blob));
}

beforeEach(() => {
    localStorage.clear();
    riskState.reloadFromStorage();
    riskState.resetLimits();
    riskState.setKillSwitchOption("blockAdds", true);
    riskState.setKillSwitchOption("blockNonTpSlModifies", true);
    riskState.setKillSwitchOption("confirmEngage", true);
    riskState.setKillSwitchOption("autoEngageDailyLossUsdt", null);
});

afterEach(() => {
    localStorage.clear();
    riskState.reloadFromStorage();
    riskState.resetLimits();
});

describe("FEAT-0526 — kill-switch config persistence", () => {
    it("reads defaults from a blob written before the config existed", () => {
        writeLegacy({ limits: {}, killSwitchEngagedAt: null, lastHistorySyncAt: null });
        riskState.reloadFromStorage();

        expect(riskState.killSwitchConfig).toEqual({
            blockAdds: true,
            blockNonTpSlModifies: true,
            confirmEngage: true,
            autoEngageDailyLossUsdt: null,
        });
    });

    it("keeps a stored false after a reload", () => {
        riskState.setKillSwitchOption("blockAdds", false);
        riskState.reloadFromStorage();

        expect(riskState.killSwitchConfig.blockAdds).toBe(false);
        expect(riskState.killSwitchConfig.blockNonTpSlModifies).toBe(true);
    });

    it("fills only the missing keys of a partial blob", () => {
        writeLegacy({
            limits: {},
            killSwitchEngagedAt: null,
            lastHistorySyncAt: null,
            killSwitch: { blockNonTpSlModifies: false },
        });
        riskState.reloadFromStorage();

        expect(riskState.killSwitchConfig.blockAdds).toBe(true);
        expect(riskState.killSwitchConfig.blockNonTpSlModifies).toBe(false);
        expect(riskState.killSwitchConfig.confirmEngage).toBe(true);
    });

    it("accepts a positive threshold and persists it", () => {
        expect(riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "250")).toBe(true);
        expect(riskState.killSwitchAutoEngageLimit()?.toString()).toBe("250");

        riskState.reloadFromStorage();
        expect(riskState.killSwitchConfig.autoEngageDailyLossUsdt).toBe("250");
    });

    it("rejects zero, negatives and non-numbers", () => {
        for (const value of ["0", "-5", "abc"]) {
            expect(riskState.setKillSwitchOption("autoEngageDailyLossUsdt", value)).toBe(false);
        }
        expect(riskState.killSwitchConfig.autoEngageDailyLossUsdt).toBeNull();
    });

    it("clears the threshold with an empty string", () => {
        riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "100");
        expect(riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "")).toBe(true);
        expect(riskState.killSwitchAutoEngageLimit()).toBeNull();
    });

    it("keeps an uninterpretable stored threshold visible and flags it", () => {
        // A hand-edited blob must not read as "off": that would silently
        // disable the protection and leave the field looking empty.
        writeLegacy({
            limits: {},
            killSwitchEngagedAt: null,
            lastHistorySyncAt: null,
            killSwitch: { autoEngageDailyLossUsdt: "-5" },
        });
        riskState.reloadFromStorage();

        expect(riskState.killSwitchConfig.autoEngageDailyLossUsdt).toBe("-5");
        expect(riskState.killSwitchAutoEngageLimit()).toBeNull();
        expect(riskState.hasInvalidAutoEngageThreshold).toBe(true);
    });

    it("does not flag a threshold that is simply unset", () => {
        expect(riskState.hasInvalidAutoEngageThreshold).toBe(false);
    });

    it("clears the invalid flag once a valid threshold is saved", () => {
        writeLegacy({
            limits: {},
            killSwitchEngagedAt: null,
            lastHistorySyncAt: null,
            killSwitch: { autoEngageDailyLossUsdt: "abc" },
        });
        riskState.reloadFromStorage();
        expect(riskState.hasInvalidAutoEngageThreshold).toBe(true);

        riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "100");

        expect(riskState.hasInvalidAutoEngageThreshold).toBe(false);
    });

    it("resetLimits does not weaken the switch configuration", () => {
        riskState.setKillSwitchOption("blockAdds", false);
        riskState.setKillSwitchOption("autoEngageDailyLossUsdt", "100");

        riskState.resetLimits();

        expect(riskState.killSwitchConfig.blockAdds).toBe(false);
        expect(riskState.killSwitchConfig.autoEngageDailyLossUsdt).toBe("100");
    });

    it("records the UTC day of a manual release and survives a reload", () => {
        const now = Date.UTC(2026, 9, 28, 22, 0, 0);
        riskState.engageKillSwitch(now);
        riskState.releaseKillSwitch({ confirmed: true }, now);

        expect(riskState.killSwitchAutoEngageSuppressedFor).toBe(Date.UTC(2026, 9, 28));

        riskState.reloadFromStorage();
        expect(riskState.killSwitchAutoEngageSuppressedFor).toBe(Date.UTC(2026, 9, 28));
    });
});

describe("FEAT-0879 — live grid limits and opt-in", () => {
    it("starts with live grids off and both budgets unset", () => {
        writeLegacy({ limits: {}, killSwitchEngagedAt: null, lastHistorySyncAt: null });
        riskState.reloadFromStorage();

        expect(riskState.liveGridsEnabled).toBe(false);
        expect(riskState.limit("maxLiveGridBudgetUsdt")).toBeNull();
        expect(riskState.limit("maxLiveGridsTotalBudgetUsdt")).toBeNull();
    });

    it("keeps both budgets and the opt-in across a reload", () => {
        expect(riskState.setLimit("maxLiveGridBudgetUsdt", "1000")).toBe(true);
        expect(riskState.setLimit("maxLiveGridsTotalBudgetUsdt", "2500")).toBe(true);
        riskState.setLiveGridsEnabled(true);

        riskState.reloadFromStorage();

        expect(riskState.limit("maxLiveGridBudgetUsdt")?.toString()).toBe("1000");
        expect(riskState.limit("maxLiveGridsTotalBudgetUsdt")?.toString()).toBe("2500");
        expect(riskState.liveGridsEnabled).toBe(true);
    });

    it("refuses a budget that is not a number instead of storing it", () => {
        expect(riskState.setLimit("maxLiveGridBudgetUsdt", "abc")).toBe(false);
        expect(riskState.limit("maxLiveGridBudgetUsdt")).toBeNull();
    });

    it("clears the budgets with the other limits but leaves the opt-in", () => {
        riskState.setLimit("maxLiveGridBudgetUsdt", "1000");
        riskState.setLiveGridsEnabled(true);

        riskState.resetLimits();

        expect(riskState.limit("maxLiveGridBudgetUsdt")).toBeNull();
        expect(riskState.liveGridsEnabled).toBe(true);
        riskState.setLiveGridsEnabled(false);
    });

    it("hands the readiness check every live limit, an invalid threshold as unset", () => {
        riskState.setLimit("maxLeverage", "10");
        riskState.setLimit("maxDailyLossUsdt", "200");
        riskState.setLimit("maxLiveGridBudgetUsdt", "1000");
        writeLegacy({
            limits: { maxLeverage: "10", maxDailyLossUsdt: "200", maxLiveGridBudgetUsdt: "1000" },
            killSwitch: { autoEngageDailyLossUsdt: "-5" },
            liveGrids: { enabled: true },
        });
        riskState.reloadFromStorage();

        const limits = riskState.liveGridLimits();
        expect(limits.enabled).toBe(true);
        expect(limits.maxLeverage?.toString()).toBe("10");
        expect(limits.maxDailyLossUsdt?.toString()).toBe("200");
        expect(limits.autoEngageDailyLossUsdt).toBeNull();
        expect(limits.maxLiveGridBudgetUsdt?.toString()).toBe("1000");
        expect(limits.maxLiveGridsTotalBudgetUsdt).toBeNull();
        riskState.setLiveGridsEnabled(false);
    });

    it.each([["junk"], [{ enabled: "true" }], [null], [{ enabled: 1 }]])(
        "reads a corrupt stored opt-in %j as off",
        (liveGrids) => {
            writeLegacy({ limits: {}, liveGrids });
            riskState.reloadFromStorage();
            expect(riskState.liveGridsEnabled).toBe(false);
        },
    );

    it("reads a corrupt stored budget as unset, which refuses a live grid", () => {
        writeLegacy({
            limits: { maxLiveGridBudgetUsdt: "abc", maxLiveGridsTotalBudgetUsdt: "-5" },
            liveGrids: { enabled: true },
        });
        riskState.reloadFromStorage();

        expect(riskState.limit("maxLiveGridBudgetUsdt")).toBeNull();
        expect(riskState.limit("maxLiveGridsTotalBudgetUsdt")).toBeNull();
        riskState.setLiveGridsEnabled(false);
    });
});
