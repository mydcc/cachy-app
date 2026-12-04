/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option) any
 * later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * FEAT-0879 stage 3 — the live grid's ports (ADR-0031 decisions 3, 6, 7, 11).
 *
 * The runtime asks the ports; the store answers. Everything here fails
 * closed: no account, an unreadable setting or an unknown confirmation state
 * refuses the start rather than guessing.
 */

import { describe, expect, it, vi } from "vitest";
import { Decimal } from "decimal.js";

import type { LiveGridLimits } from "./liveGridReadiness";
import { createLiveGridPorts } from "./liveGridPorts";

function limits(): LiveGridLimits {
    return {
        enabled: true,
        maxLeverage: new Decimal(10),
        maxDailyLossUsdt: new Decimal(100),
        autoEngageDailyLossUsdt: new Decimal(50),
        maxLiveGridBudgetUsdt: new Decimal(1000),
        maxLiveGridsTotalBudgetUsdt: new Decimal(5000),
    };
}

function deps(over: Record<string, unknown> = {}) {
    return {
        limits,
        paperEnabled: () => false,
        activeAccount: () => ({ id: "acc-1", exchange: "bitunix" }),
        requires: () => false,
        readVenueSettings: vi.fn(async () => ({
            marginMode: "ISOLATION" as const,
            leverage: new Decimal(5),
            positionMode: "ONE_WAY" as const,
        })),
        ...over,
    };
}

describe("ADR-0031 decision 3 — the account that executes", () => {
    it("names the active exchange account while paper is off", () => {
        const ports = createLiveGridPorts(deps());

        expect(ports.executingAccount()).toEqual({ id: "acc-1", venue: "bitunix" });
    });

    it("names no account while paper executes, whatever is active", () => {
        const ports = createLiveGridPorts(deps({ paperEnabled: () => true }));

        expect(ports.executingAccount()).toBeNull();
    });

    it("names no account when none is set up", () => {
        const ports = createLiveGridPorts(deps({ activeAccount: () => undefined }));

        expect(ports.executingAccount()).toBeNull();
    });
});

describe("ADR-0031 decision 11 — the confirmations a run needs", () => {
    it("reads the two actions a run performs", () => {
        const asked: string[] = [];
        const ports = createLiveGridPorts(
            deps({
                requires: (action: string) => {
                    asked.push(action);
                    return action === "cancel-order";
                },
            }),
        );

        expect(ports.confirmations()).toEqual({ "place-order": false, "cancel-order": true });
        expect(asked).toEqual(["place-order", "cancel-order"]);
    });
});

describe("ADR-0031 decision 7 — the venue's settings, per symbol", () => {
    it("passes the account's settings for the symbol it was asked about", async () => {
        const read = vi.fn(async () => ({
            marginMode: "ISOLATION" as const,
            leverage: new Decimal(5),
            positionMode: "HEDGE" as const,
        }));
        const ports = createLiveGridPorts(deps({ readVenueSettings: read }));

        await expect(ports.venueSettings("BTCUSDT", "acc-1")).resolves.toEqual({
            marginMode: "ISOLATION",
            leverage: new Decimal(5),
            positionMode: "HEDGE",
        });
        expect(read).toHaveBeenCalledWith("BTCUSDT", "acc-1");
    });

    it("reports nothing when they cannot be read, instead of throwing", async () => {
        const ports = createLiveGridPorts(
            deps({
                readVenueSettings: async () => {
                    throw new Error("network");
                },
            }),
        );

        await expect(ports.venueSettings("BTCUSDT", "acc-1")).resolves.toBeNull();
    });
});

describe("the trader's limits", () => {
    it("hands over exactly what the settings hold, with no default", () => {
        const held = limits();
        const ports = createLiveGridPorts(deps({ limits: () => held }));

        expect(ports.limits()).toBe(held);
        expect(ports.limits().maxLiveGridBudgetUsdt?.toString()).toBe("1000");
    });
});
