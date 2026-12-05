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

/*
 * FEAT-0879 / ADR-0031 decision 12 — rotating keys in place would let a
 * running live grid sign for another account without withdrawing anything.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { writeGridState, saveGrid } from "../../services/alertEngine/gridStore";
import type { GridDocument } from "../../lib/rules/types";
import type { ExchangeAccount } from "../../stores/settings/accounts";

vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    return { _: readable((key: string) => key), locale: readable("en"), setLocale: vi.fn() };
});

vi.mock("../../lib/rules/ruleSchema", () => ({
    isRuleRefusedError: () => false,
    RuleCoreUnavailableError: class extends Error {},
    ruleSchema: { validateGrid: (doc: unknown) => doc, gridContentHash: () => "hash", isReady: () => true },
}));

import AccountCard from "./AccountCard.svelte";

const account: ExchangeAccount = {
    id: "acct-1",
    name: "Main",
    exchange: "bitunix",
    keys: { key: "k", secret: "s" },
};

const liveGrid = {
    kind: "grid",
    schema_version: 1,
    id: "g-1",
    name: "Grid",
    symbol: "BTCUSDT",
    side: "long",
    evaluation_timeframe: "1h",
    lower_price: "40000",
    upper_price: "44000",
    level_count: 4,
    spacing: "arithmetic",
    sizing: { basis: "quote_budget", amount: "4000" },
    stop_out: [],
    consequence_level: "send",
    enabled: true,
    provenance: { source: "human", created_at_ms: 1 },
    leverage: "10",
} as unknown as GridDocument;

let host: HTMLElement;
let component: Record<string, unknown> | null = null;

function render() {
    component = mount(AccountCard, { target: host, props: { account } }) as never;
    flushSync();
}

const inputs = () => Array.from(host.querySelectorAll<HTMLInputElement>("input.api-input"));
const hint = () => host.querySelector('[data-testid="account-keys-locked"]');

beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    saveGrid(liveGrid);
});

afterEach(() => {
    if (component) unmount(component as never);
    component = null;
    host.remove();
});

describe("AccountCard — keys under a running live grid", () => {
    it.each(["active", "paused"] as const)("are read-only while the grid is %s", (status) => {
        writeGridState("g-1", { status, openSlots: [], liveAccountId: "acct-1" });
        render();

        expect(inputs().map((input) => input.readOnly)).toEqual([true, true]);
        expect(hint()).not.toBeNull();
    });

    it.each([
        ["the grid is stopping, so revoked keys can be replaced", "stopping", "acct-1"],
        ["the grid is closed", "closed", "acct-1"],
        ["the grid runs on another account", "active", "acct-2"],
    ] as const)("stay editable when %s", (_case, status, bound) => {
        writeGridState("g-1", { status, openSlots: [], liveAccountId: bound });
        render();

        expect(inputs().map((input) => input.readOnly)).toEqual([false, false]);
        expect(hint()).toBeNull();
    });

    it("lock and unlock as the grid changes", () => {
        render();
        expect(inputs()[0].readOnly).toBe(false);

        writeGridState("g-1", { status: "active", openSlots: [], liveAccountId: "acct-1" });
        flushSync();
        expect(inputs()[0].readOnly).toBe(true);
    });
});
