// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * BUG-0838 — the journal's legacy-hash aliases follow the core and the rule
 * store. The journal loads before the core, so an alias set read once at
 * mount would stay empty and keep a strategy split into two records.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

vi.mock("../services/toastService.svelte", () => ({
    toastService: { error: vi.fn(), success: vi.fn(), add: vi.fn() },
}));

vi.mock("../services/tradeService", () => ({
    tradeService: { closePosition: vi.fn() },
}));

const readBotsMock = vi.hoisted(() => vi.fn());
vi.mock("../services/alertEngine/botStore", () => ({
    readBots: readBotsMock,
    setBotEnabled: vi.fn(),
    deleteBot: vi.fn(),
    isBot: (rule: { action?: { consequence_level?: string } }) =>
        rule.action?.consequence_level === "simulate",
}));

import { alertState } from "./alerts.svelte";
import HashAliasProbe from "./alertHashAliases.probe.svelte";
import { ruleSchema } from "../lib/rules/ruleSchema";
import type { RuleDocument } from "../lib/rules/types";

const WASM_JS = pathToFileURL(resolve(process.cwd(), "static/wasm/technicals_wasm.js")).href;
const WASM_BINARY = resolve(process.cwd(), "static/wasm/technicals_wasm_bg.wasm");

/** Measured with the core before BUG-0838 (`ruleHashScale.integration.test.ts`). */
const HASH = {
    canonical: "376e83b0491797113b53729e9efbbbe17cde4fbd830484af24ad61cee327b9fd",
    padded: "6fb4b1a60c58212c430b176eaac908971f2ad84e96ebd4403f2f13bdd019b1a6",
};

function alertAt(value: string): RuleDocument {
    return {
        schema_version: 2,
        id: "pinned-1",
        name: "pinned",
        symbol: "BTCUSDT",
        trigger_timeframe: "1h",
        conditions: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: { kind: "constant", value },
            timeframe: "1h",
        },
        action: { consequence_level: "notify" },
        enabled: true,
        provenance: { source: "human", created_at_ms: 0 },
    } as RuleDocument;
}

async function loadCore(): Promise<void> {
    const mod = (await import(/* @vite-ignore */ WASM_JS)) as {
        default: (binary: BufferSource) => Promise<unknown>;
    };
    await mod.default(readFileSync(WASM_BINARY));
    ruleSchema.setLoader(async () => mod as never);
    await ruleSchema.load();
}

describe("BUG-0838 — the journal's hash aliases", () => {
    let target: HTMLElement;
    let probe: ReturnType<typeof mount> | null = null;
    const rows = () =>
        [...target.querySelectorAll("[data-testid='hash-alias-probe'] li")].map((li) => li.textContent);

    beforeEach(() => {
        readBotsMock.mockReset();
        readBotsMock.mockReturnValue([alertAt("50000.00")]);
        target = document.createElement("div");
        document.body.appendChild(target);
        probe = mount(HashAliasProbe, { target });
        flushSync();
    });

    afterEach(() => {
        if (probe) unmount(probe);
        probe = null;
        target.remove();
    });

    it("fill in once the core comes up after the journal read them", async () => {
        alertState.engineStatus = "idle";
        flushSync();
        expect(ruleSchema.isReady()).toBe(false);
        expect(rows()).toEqual([]);

        await loadCore();
        alertState.engineStatus = "ready";
        flushSync();

        expect(rows()).toEqual([`${HASH.padded}>${HASH.canonical}`]);
    });

    it("follow a rule store write", () => {
        expect(rows()).toHaveLength(1);

        readBotsMock.mockReturnValue([alertAt("50000")]);
        alertState.rulesVersion += 1;
        flushSync();

        expect(rows()).toEqual([]);
    });
});
