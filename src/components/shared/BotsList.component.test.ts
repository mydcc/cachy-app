// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
 * FEAT-0808 — the bots tab of the positions sidebar.
 *
 * Against the real projection (botsState) and the real simulated book, the
 * way `botsState.reactivityContract.component.test.ts` drives them: a
 * surface that mounts over a projection is only honest under the same
 * subscription the app runs it under, and every case below is an
 * acceptance case from the item — including the lingering row, which is
 * behaviour, not an edge to hide.
 *
 * `setBotEnabled` is the one mock: it is the only write, its real
 * implementation needs the WASM core, and what it must preserve (only
 * `enabled` moves, the store keeps the row) is pinned against the real
 * core in `botStore.integration.test.ts`. Here the mock writes the same
 * field to the same storage key, so the re-render and the reload claim are
 * still exercised end to end.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

vi.mock("$app/env", () => ({ browser: true, dev: false }));

import { Decimal } from "decimal.js";

import type { RuleDocument } from "../../lib/rules/types";
import { CONSTANTS } from "../../lib/constants";
import { RULES_STORAGE_KEY } from "../../services/alertEngine/migrateAlertsToRules";
import { paperExchange, setPaperPriceFeed } from "../../services/paperExchange";
import { recordBotEntry, RULE_STATE_STORAGE_KEY } from "../../services/alertEngine/ruleStateStore";
import { recordBotGuard } from "../../services/alertEngine/botGuardStore";

const closeBotOwnedPositionsMock = vi.hoisted(() =>
    vi.fn().mockResolvedValue({ closed: 0, refused: [] as string[] }),
);
const startGridBotMock = vi.hoisted(() =>
    vi.fn().mockResolvedValue({ ok: true }),
);
const pauseGridBotMock = vi.hoisted(() =>
    vi.fn().mockResolvedValue({ ok: true }),
);
const resumeGridBotMock = vi.hoisted(() =>
    vi.fn().mockResolvedValue({ ok: true }),
);
const stopGridBotMock = vi.hoisted(() =>
    vi.fn().mockResolvedValue({ ok: true }),
);
vi.mock("../../stores/alerts.svelte", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("../../stores/alerts.svelte")>();
    return {
        ...actual,
        closeBotOwnedPositions: closeBotOwnedPositionsMock,
        startGridBot: startGridBotMock,
        pauseGridBot: pauseGridBotMock,
        resumeGridBot: resumeGridBotMock,
        stopGridBot: stopGridBotMock,
    };
});

const setBotEnabledMock = vi.hoisted(() => vi.fn());
vi.mock("../../services/alertEngine/botStore", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../services/alertEngine/botStore")>();
    return {
        ...actual,
        // The same write the real one makes, without the core: flip `enabled`
        // on the stored document and persist, so the re-render after the
        // version bump reads back what the trader will read after a reload.
        setBotEnabled: setBotEnabledMock.mockImplementation(
            (botId: string, enabled: boolean) => {
                const stored = JSON.parse(
                    localStorage.getItem(RULES_STORAGE_KEY) ?? "[]",
                ) as RuleDocument[];
                const updated = stored.map((rule) =>
                    rule.id === botId ? { ...rule, enabled } : rule,
                );
                localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(updated));
                return updated.find((rule) => rule.id === botId);
            },
        ),
    };
});

import en from "../../locales/locales/en.json";
import de from "../../locales/locales/de.json";

function lookup(bundle: Record<string, unknown>, key: string): string {
    return key
        .split(".")
        .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], bundle) as string;
}

vi.mock("../../locales/i18n", async () => {
    const { readable } = await import("svelte/store");
    const { resolvePlurals } = await import("../../tests/helpers/i18nMessages");
    const translate = (key: string, options?: { values?: Record<string, unknown> }) => {
        const template = resolvePlurals(lookup(en, key) ?? key, options?.values);
        return Object.entries(options?.values ?? {}).reduce(
            (text, [name, replacement]) => text.replaceAll(`{${name}}`, String(replacement)),
            template,
        );
    };
    return { _: readable(translate), locale: readable("en"), setLocale: vi.fn() };
});

import BotsList from "./BotsList.svelte";
import { accountState } from "../../stores/account.svelte";
import { alertState } from "../../stores/alerts.svelte";
import { botsState } from "../../stores/botsState.svelte";
import { paperState } from "../../stores/paperTrading.svelte";
import { riskState } from "../../stores/riskLimits.svelte";
import { settingsState } from "../../stores/settings.svelte";
import { gridRuntime } from "../../services/alertEngine/gridRuntime";
import { liveBotAccount } from "../../services/alertEngine/botAccount";
import type { GridBook } from "../../services/alertEngine/gridState";

const HASH = "ab".repeat(32);

function botDocument(id: string, overrides: Partial<RuleDocument> = {}): RuleDocument {
    return {
        schema_version: 2,
        id,
        name: `bot ${id}`,
        symbol: "BTCUSDT",
        trigger_timeframe: "1h",
        conditions: {
            kind: "compare",
            left: { kind: "price", field: "close" },
            op: "gte",
            right: { kind: "constant", value: "50000" },
            timeframe: "1h",
        },
        action: { consequence_level: "simulate", order: { side: "buy", size_basis: "percent_of_equity", size: "1" } },
        enabled: true,
        provenance: { source: "human", created_at_ms: 1_700_000_000_000 },
        ...overrides,
    };
}

function seedBots(...documents: RuleDocument[]): void {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(documents));
    alertState.rulesVersion += 1;
}

/** A bot-stamped market entry into the simulated book (FEAT-0806's stamp). */
async function openAs(botId: string): Promise<void> {
    await paperExchange.handle("/api/orders", {
        type: "place-order",
        symbol: "BTCUSDT",
        side: "BUY",
        orderType: "MARKET",
        qty: "0.02",
        origin: "bot",
        botId,
        ruleId: botId,
        strategyHash: HASH,
    });
}

let host: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function render(props: { onshowposition?: (positionId: string) => void } = {}) {
    component = mount(BotsList, { target: host, props: props });
    flushSync();
    return component;
}

function rowOf(botId: string): HTMLElement | null {
    return host.querySelector<HTMLElement>(`[data-testid="bot-row-${botId}"]`);
}

function chipOf(row: HTMLElement | null): string {
    return row?.querySelector<HTMLElement>('[data-testid="bot-state-chip"]')?.textContent?.trim() ?? "";
}

/** The list preserves row order, so first-child position is the sort answer. */
function botRowOrder(): string[] {
    return [...host.querySelectorAll("li[data-bot-id]")].map((li) => li.getAttribute("data-bot-id") ?? "");
}

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    paperState.reloadFromStorage();
    paperState.resetBook();
    paperState.setConfig("failureMode", "none");
    paperState.setConfig("slippageBps", "0");
    paperState.setConfig("takerFeeBps", "0");
    paperState.setConfig("startingBalance", "10000");
    paperState.resetBook();
    paperState.setEnabled(true);
    setPaperPriceFeed(() => new Decimal(50000));

    alertState.unevaluableReport = [];
    // FEAT-0823 — same reset for the awaiting report: it is $state on the
    // singleton, and a leftover wait would shadow every later case's chip.
    alertState.awaitingReport = [];
    botsState.setSubmitting(new Set());
    botsState.now = Date.now();

    host = document.createElement("div");
    document.body.appendChild(host);
});

afterEach(() => {
    if (component) unmount(component);
    component = null;
    host.remove();
});

describe("FEAT-0808 — the bots tab", () => {
    it("lists a bot that has never fired, with its state and symbol", () => {
        seedBots(botDocument("bot-1"));
        render();

        const row = rowOf("bot-1");
        expect(row, "the waiting bot has no row").not.toBeNull();
        expect(row!.textContent).toContain("bot bot-1");
        expect(row!.textContent).toContain("BTCUSDT");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.armed"));
        // The condition sentence is the one the trader armed from.
        expect(row!.textContent).toContain("50000");
        expect(row!.textContent).toContain(lookup(en, "botsList.firedNever"));
        expect(row!.textContent).toContain(lookup(en, "botsList.created").split(" {")[0]);
    });

    it("renders an in-position bot with the position's facts and no PnL of its own", async () => {
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        const onshowposition = vi.fn();
        render({ onshowposition });

        const row = rowOf("bot-1");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.in_position"));
        // Facts from the book, not from the Positions tab: the entry and the
        // holding time. The money stays on the position row.
        const facts = row!.querySelector<HTMLElement>('[data-testid="bot-position-facts"]');
        expect(facts).not.toBeNull();
        expect(facts!.textContent).toContain("50000");
        expect(facts!.textContent).toContain(lookup(en, "botsList.holding").split(" {")[0]);
        expect(row!.textContent).not.toMatch(/PnL/i);

        const link = row!.querySelector<HTMLButtonElement>('[data-testid="bot-view-position"]');
        expect(link).not.toBeNull();
        link!.click();
        flushSync();
        const positionId = paperState.positions[0]?.positionId;
        expect(onshowposition).toHaveBeenCalledWith(positionId);
    });

    it("keeps the position's facts when no Positions tab links back (paper mode off)", async () => {
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        render();

        const row = rowOf("bot-1");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.in_position"));
        expect(row!.querySelector('[data-testid="bot-position-facts"]')).not.toBeNull();
        // A dead link is how a surface learns to be ignored; the callback's
        // absence must remove the button, not break the row.
        expect(row!.querySelector('[data-testid="bot-view-position"]')).toBeNull();
    });

    it("shows a paused bot with an open position as paused, not flat", async () => {
        seedBots(botDocument("bot-1", { enabled: false }));
        await openAs("bot-1");
        render();

        const row = rowOf("bot-1");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.paused"));
        expect(
            row!.querySelector('[data-testid="bot-paused-with-position"]')?.textContent?.trim(),
        ).toBe(lookup(en, "botsList.pausedWithPosition"));
    });

    it("renders a localized blocked line, never the loop's raw reason", () => {
        seedBots(botDocument("bot-1"));
        render();

        alertState.unevaluableReport = [
            {
                ruleId: "bot-1",
                name: "bot bot-1",
                symbol: "BTCUSDT",
                reason: "the rule core refuses this rule: action.order.size must be positive",
            },
        ];
        flushSync();

        const row = rowOf("bot-1");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.blocked"));
        const line = row!.querySelector<HTMLElement>('[data-testid="bot-blocked-reason"]');
        expect(line).not.toBeNull();
        // The loop's reasons are developer-facing English, some of them
        // parameterized (`${indicator.id} has no output '${output}'`), so the
        // row renders one localized sentence; the raw string belongs to the
        // loop's log, not to a surface in any locale.
        expect(line!.textContent?.trim()).toBe(lookup(en, "botsList.blockedReason"));
        expect(line!.textContent).not.toContain("refuses");
        expect(line!.textContent).not.toContain("size");
    });

    it("turns a past-deadline, never-fired bot to expired", () => {
        seedBots(botDocument("bot-1", { valid_until_ms: 1 }));
        render();

        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.expired"));
    });

    it("shows the empty state when no bot exists", () => {
        render();

        expect(host.querySelector('[data-testid="bots-empty"]')?.textContent?.trim()).toBe(
            lookup(en, "botsList.empty"),
        );
        expect(host.querySelectorAll("li")).toHaveLength(0);
    });

    it("renders a refusal, and nothing else, while the rule store cannot be read", () => {
        localStorage.setItem(RULES_STORAGE_KEY, "{not json");
        alertState.rulesVersion += 1;
        render();

        expect(host.querySelector('[data-testid="bots-rules-refusal"]')?.textContent?.trim()).toBe(
            lookup(en, "botsList.rulesUnreadable"),
        );
        expect(host.querySelectorAll("li")).toHaveLength(0);
    });

    it("names the unreadable book first and lists nothing while it cannot be read", async () => {
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");

        // An unreadable book leaves paper trading off (the safe default in
        // `paperState.load`), so FEAT-0825's account filter hides the bot —
        // and the book notice still names the cause before the account one.
        localStorage.setItem(CONSTANTS.LOCAL_STORAGE_PAPER_KEY, "{not json");
        paperState.reloadFromStorage();
        render();

        expect(paperState.enabled).toBe(false);
        expect(host.querySelector('[data-testid="bots-book-degraded"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="bots-account-inactive"]')).not.toBeNull();
        expect(rowOf("bot-1")).toBeNull();
    });

    // FEAT-0825 / ADR-0028 — only the executing account's bots are listed.
    it("hides paper bots and their positions while a live account is active, and says how many", async () => {
        seedBots(botDocument("bot-1"), botDocument("bot-2", { symbol: "ETHUSDT" }));
        await openAs("bot-1");
        expect(paperState.positions).toHaveLength(1);

        paperState.setEnabled(false);
        render();

        expect(rowOf("bot-1")).toBeNull();
        expect(rowOf("bot-2")).toBeNull();
        // No position facts of the paper book beside a live account.
        expect(host.querySelector('[data-testid="bot-position-facts"]')).toBeNull();
        expect(host.querySelector('[data-testid="bots-empty"]')).toBeNull();
        const notice = host.querySelector<HTMLElement>('[data-testid="bots-account-inactive"]');
        expect(notice, "the hidden bots were not announced").not.toBeNull();
        expect(notice!.textContent).toContain("2");
    });

    it("announces a deleted bot's hidden paper position instead of reading empty", async () => {
        // Review finding: zero bots left, one orphaned paper position — the
        // bot count was 0, so the list fell through to "No bots yet".
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        seedBots();
        paperState.setEnabled(false);
        render();

        expect(host.querySelector('[data-testid="bots-empty"]')).toBeNull();
        const notice = host.querySelector<HTMLElement>('[data-testid="bots-account-inactive"]');
        expect(notice, "the hidden position was not announced").not.toBeNull();
        expect(notice!.textContent).toContain(
            lookup(en, "botsList.accountInactiveLingering").split(":")[0],
        );
        expect(host.querySelector('[data-testid^="bot-row-lingering-"]')).toBeNull();
    });

    it("lists the bots again the moment paper trading is back on", async () => {
        seedBots(botDocument("bot-1"));
        paperState.setEnabled(false);
        render();
        expect(rowOf("bot-1")).toBeNull();

        paperState.setEnabled(true);
        flushSync();

        expect(rowOf("bot-1")).not.toBeNull();
        expect(host.querySelector('[data-testid="bots-account-inactive"]')).toBeNull();
    });

    it("renders the row of a position whose bot was deleted", async () => {
        const onshowposition = vi.fn();
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        render({ onshowposition });
        expect(rowOf("bot-1")).not.toBeNull();

        // The rule goes; the position and its slot stay (FEAT-0807).
        seedBots();
        flushSync();

        expect(rowOf("bot-1")).toBeNull();
        const positionId = paperState.positions[0]?.positionId;
        const lingering = host.querySelector<HTMLElement>(
            `[data-testid="bot-row-lingering-${positionId}"]`,
        );
        expect(lingering, "the lingering position lost its row").not.toBeNull();
        expect(lingering!.textContent).toContain(lookup(en, "botsList.lingeringTitle"));
        expect(lingering!.textContent).toContain("BTCUSDT");

        const link = lingering!.querySelector<HTMLButtonElement>('[data-testid="bot-view-position"]');
        expect(link).not.toBeNull();
        link!.click();
        flushSync();
        expect(onshowposition).toHaveBeenCalledWith(positionId);
    });

    it("pins the opener's ownership join: the second bot on the slot stays armed", async () => {
        // Not a collision yet — the second bot never fires here. The true
        // collision (a second bot refused the taken slot) is FEAT-0810's to
        // build; this case pins the join that refusal will read: the index
        // names the opener (FEAT-0806/0807), so the opener renders linked and
        // the second bot renders armed with no link — exactly that truth.
        seedBots(botDocument("bot-1"), botDocument("bot-2"));
        await openAs("bot-1");
        render({ onshowposition: vi.fn() });

        const owner = rowOf("bot-1");
        const second = rowOf("bot-2");
        expect(chipOf(owner)).toBe(lookup(en, "botsList.state.in_position"));
        expect(owner!.querySelector('[data-testid="bot-view-position"]')).not.toBeNull();
        expect(chipOf(second)).toBe(lookup(en, "botsList.state.armed"));
        expect(second!.querySelector('[data-testid="bot-view-position"]')).toBeNull();
    });

    it("keeps veto and intrabar bots distinguishable in the condition clause", () => {
        // Veto and evaluation mode are both inside the content hash: two
        // bots differing only in either are two different strategies, and
        // byte-identical condition lines would say they are the same one.
        const plain = botDocument("bot-plain");
        const vetoed = botDocument("bot-veto", {
            veto: { kind: "position", side: "long", open: true },
        });
        const intrabar = botDocument("bot-intrabar", { evaluation_mode: "intrabar" });
        seedBots(plain, vetoed, intrabar);
        render();

        const clause = (id: string) =>
            rowOf(id)!.querySelector('[data-testid="bot-condition"]')?.textContent?.trim() ?? "";
        expect(clause("bot-veto")).not.toBe(clause("bot-plain"));
        expect(clause("bot-veto")).toContain("unless");
        expect(clause("bot-intrabar")).not.toBe(clause("bot-plain"));
        expect(clause("bot-intrabar")).toContain("forming");
    });

    it("sorts by state first, then by symbol", async () => {
        seedBots(botDocument("alpha-armed"), botDocument("zeta-owns"));
        await openAs("zeta-owns");
        render();

        // "alpha" sorts first by name; the state order puts the active bot
        // above the waiting one, which is the spec's proposal, pinned.
        expect(botRowOrder()).toEqual(["zeta-owns", "alpha-armed"]);
    });

    it("pauses and resumes through the store's only write", async () => {
        seedBots(botDocument("bot-1"));
        render();

        const stored = () =>
            JSON.parse(localStorage.getItem(RULES_STORAGE_KEY) ?? "[]") as RuleDocument[];

        const toggle = rowOf("bot-1")!.querySelector<HTMLButtonElement>(
            '[data-testid="bot-pause-toggle"]',
        );
        expect(toggle!.textContent?.trim()).toBe(lookup(en, "botsList.pause"));

        const before = stored()[0];
        toggle!.click();
        flushSync();

        expect(setBotEnabledMock).toHaveBeenCalledWith("bot-1", false);
        // The write persists in the store a reload reads — and nothing but
        // `enabled` moved, which is the item's "writes only enabled".
        expect(stored()[0].enabled).toBe(false);
        expect({ ...stored()[0], enabled: undefined }).toEqual({ ...before, enabled: undefined });
        expect(rowOf("bot-1")!.textContent).toContain(lookup(en, "botsList.state.paused"));

        const resume = rowOf("bot-1")!.querySelector<HTMLButtonElement>(
            '[data-testid="bot-pause-toggle"]',
        );
        expect(resume!.textContent?.trim()).toBe(lookup(en, "botsList.resume"));
        resume!.click();
        flushSync();
        expect(stored()[0].enabled).toBe(true);
        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.armed"));
    });

    it("names the bot in every row control's accessible name", async () => {
        seedBots(botDocument("bot-1"), botDocument("bot-2"));
        await openAs("bot-1");
        render({ onshowposition: vi.fn() });

        // Identical visible labels are fine for a sighted trader scanning
        // rows; a screen reader reads the label alone, so the accessible name
        // must say which bot the control acts on.
        const first = rowOf("bot-1")!;
        const second = rowOf("bot-2")!;
        expect(
            first.querySelector('[data-testid="bot-pause-toggle"]')?.getAttribute("aria-label"),
        ).toBe(lookup(en, "botsList.pauseNamed").replace("{name}", "bot bot-1"));
        expect(
            second.querySelector('[data-testid="bot-pause-toggle"]')?.getAttribute("aria-label"),
        ).toBe(lookup(en, "botsList.pauseNamed").replace("{name}", "bot bot-2"));
        expect(
            first.querySelector('[data-testid="bot-view-position"]')?.getAttribute("aria-label"),
        ).toBe(lookup(en, "botsList.viewPositionNamed").replace("{name}", "bot bot-1"));
    });

    it("labels the trigger timeframe on the condition line, not the order", () => {
        seedBots(botDocument("bot-1"));
        render();

        // `1h` sitting unlabeled at the end of the order sentence reads as
        // the order's timeframe; it qualifies the condition, so it moves to
        // the condition line and gains a visible label — a title alone stays
        // invisible to a screen reader and to a scan.
        const conditionLine = rowOf("bot-1")!.querySelector<HTMLElement>(
            '[data-testid="bot-condition"]',
        )!;
        const chip = conditionLine.querySelector<HTMLElement>('[data-testid="bot-timeframe"]');
        expect(chip).not.toBeNull();
        expect(chip!.textContent?.trim()).toBe(`${lookup(en, "botsList.timeframe")} 1h`);
        const orderLine = rowOf("bot-1")!.querySelector<HTMLElement>('[data-testid="bot-order"]');
        expect(orderLine).not.toBeNull();
        expect(orderLine!.querySelector('[data-testid="bot-timeframe"]')).toBeNull();
    });

    it("keeps every control a named, native button", () => {
        seedBots(botDocument("bot-1"));
        render();

        const buttons = [...host.querySelectorAll("button")];
        expect(buttons.length).toBeGreaterThan(0);
        for (const button of buttons) {
            // Native buttons are keyboard-reachable by construction; the
            // accessible name is the text content. Both are load-bearing for
            // the tab's a11y criterion, so both are asserted, not assumed.
            expect(button.tagName).toBe("BUTTON");
            expect((button.textContent ?? "").trim()).not.toBe("");
        }
    });

    it("keeps the new strings available in German", () => {
        // Exact literals, not a non-empty check: `.not.toBe("")` passes for
        // undefined, which is exactly the drift this case exists to catch.
        expect(lookup(de, "dashboard.bots")).toBe("Bots");
        expect(lookup(de, "botsList.state.armed")).toBe("Scharf");
        expect(lookup(de, "botsList.state.submitting")).toBe("Wird gesendet");
        expect(lookup(de, "botsList.state.in_position")).toBe("Position offen");
        expect(lookup(de, "botsList.state.closing")).toBe("Schließt");
        expect(lookup(de, "botsList.state.closed")).toBe("Abgeschlossen");
        expect(lookup(de, "botsList.state.paused")).toBe("Pausiert");
        expect(lookup(de, "botsList.state.blocked")).toBe("Blockiert");
        expect(lookup(de, "botsList.state.expired")).toBe("Abgelaufen");
        expect(lookup(de, "botsList.lingeringTitle")).toBe("Position eines gelöschten Bots");
        expect(lookup(de, "botsList.pausedWithPosition")).toBe("Pausiert, Position offen");
        expect(lookup(de, "botsList.blockedReason")).toBe(
            "Lässt sich gerade nicht auswerten und löst daher nicht aus.",
        );
        expect(lookup(de, "positionsList.botOwnerHintName")).toBe(
            "Diese Position wurde vom Bot „{name}“ eröffnet. Der Klick wechselt zum Tab „Bots“.",
        );
        // The aria-label templates the row controls render from, with the
        // same placeholder in both locales.
        for (const key of ["botsList.pauseNamed", "botsList.resumeNamed", "botsList.viewPositionNamed"] as const) {
            const enTemplate = lookup(en, key);
            const deTemplate = lookup(de, key);
            expect(typeof deTemplate).toBe("string");
            expect(deTemplate).toContain("{name}");
            expect(enTemplate).toContain("{name}");
        }
    });
});

describe("the projection's clock", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("ticks once immediately on mount, not a full period later", () => {
        vi.useFakeTimers();
        seedBots(botDocument("bot-1"));
        // Stale from whatever surface ticked it last — mount is exactly the
        // moment that answer goes stale.
        botsState.now = 1_000;
        render();

        // No timer advance happens here: the tick the surface owns is the
        // first action of mounting it, so `expired` can turn on mount rather
        // than a period afterwards.
        expect(botsState.now).toBe(Date.now());
    });

    it("keeps ticking on the interval while mounted", () => {
        vi.useFakeTimers();
        seedBots(botDocument("bot-1"));
        render();
        const atMount = botsState.now;

        vi.advanceTimersByTime(30_000);

        // The interval is the point of the effect: without it every case in
        // the file above stays green while `expired` never turns and holding
        // times never advance.
        expect(botsState.now).toBe(atMount + 30_000);
        expect(botsState.now).toBe(Date.now());
    });
});

describe("FEAT-0822 — firing limits and the kill switch", () => {
    it("reads limit_reached for a multi bot whose day cap is spent", () => {
        seedBots(
            botDocument("bot-1", { firing_policy: "multi", max_entries_per_day: 1 }),
        );

        // The counter is the projection's input, not a rule rewrite: nothing
        // but a version bump tells it to re-read the entry ledger.
        recordBotEntry("bot-1");
        alertState.firingsVersion += 1;
        render();

        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.limit_reached"));
    });

    it("a bot with budget left by other limits still reads by its state", () => {
        // The complement of the row above: the same spent ledger under a bot
        // with no caps set stays a plain state — limit_reached is a property
        // of the document's own limits, never of global activity.
        seedBots(botDocument("bot-1"));
        recordBotEntry("bot-1");
        alertState.firingsVersion += 1;
        render();

        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.armed"));
    });

    it("stop asks before closing an owned position, and closes it on confirm", async () => {
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        render();

        const row = rowOf("bot-1");
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.in_position"));

        row!.querySelector<HTMLElement>('[data-testid="bot-kill"]')!.click();
        flushSync();

        // Entries stop the moment Stop is pressed, before any close is
        // asked for — the two halves of the kill are deliberately separate.
        expect(setBotEnabledMock).toHaveBeenLastCalledWith("bot-1", false);
        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.paused"));

        const confirm = host.querySelector<HTMLElement>('[data-testid="bot-kill-confirm"]');
        expect(confirm).not.toBeNull();
        // The ask names the market the owned position is on, so the trader
        // confirms the exact close, not a category of closes.
        expect(confirm?.textContent).toContain("BTCUSDT");
        // FEAT-0991 — keeping the positions open is asked before closing them.
        expect(
            [...confirm!.querySelectorAll("button")].map((button) => button.getAttribute("data-testid")),
        ).toEqual(["bot-kill-confirm-keep", "bot-kill-confirm-close"]);

        host.querySelector<HTMLElement>('[data-testid="bot-kill-confirm-close"]')!.click();
        await vi.waitFor(() => expect(closeBotOwnedPositionsMock).toHaveBeenCalledWith("bot-1"));
        flushSync();
        expect(host.querySelector('[data-testid="bot-kill-confirm"]')).toBeNull();
    });

    it("keep-it-open cancels the close and leaves the position owned", async () => {
        seedBots(botDocument("bot-1"));
        await openAs("bot-1");
        render();

        rowOf("bot-1")!.querySelector<HTMLElement>('[data-testid="bot-kill"]')!.click();
        flushSync();

        host.querySelector<HTMLElement>('[data-testid="bot-kill-confirm-keep"]')!.click();
        flushSync();

        expect(closeBotOwnedPositionsMock).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="bot-kill-confirm"]')).toBeNull();
        // Entries stay stopped (the trader pressed Stop), the book keeps the
        // row they chose to keep.
        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.paused"));
        expect(paperState.positions).toHaveLength(1);
    });

    it("a bot that owns nothing stops without asking", () => {
        seedBots(botDocument("bot-1"));
        render();

        rowOf("bot-1")!.querySelector<HTMLElement>('[data-testid="bot-kill"]')!.click();
        flushSync();

        expect(setBotEnabledMock).toHaveBeenLastCalledWith("bot-1", false);
        // No position, no confirm block: stopping entries is the whole act.
        expect(host.querySelector('[data-testid="bot-kill-confirm"]')).toBeNull();
        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.paused"));
    });

    it("shows the latest guard with its repeat count", () => {
        seedBots(botDocument("bot-1"));
        render();
        expect(host.querySelector('[data-testid="bot-guard-line"]')).toBeNull();

        // Two refusals of the same reason land as one row that counts them.
        recordBotGuard("bot-1", "slot-reserved", 0);
        recordBotGuard("bot-1", "slot-reserved", 60_000);
        alertState.guardsVersion += 1;
        flushSync();

        const line = host.querySelector<HTMLElement>('[data-testid="bot-guard-line"]');
        expect(line?.textContent?.trim()).toBe(
            `Last guard: ${lookup(en, "botsList.guard.slotReserved")} ×2`,
        );
    });

    it("groups firing and guard counts from 1,000 up (BUG-1074)", () => {
        seedBots(botDocument("bot-1"));
        localStorage.setItem(RULE_STATE_STORAGE_KEY, JSON.stringify({ "bot-1": { fired_count: 1234, last_fired_ms: 1 } }));
        for (let i = 0; i < 1001; i++) recordBotGuard("bot-1", "slot-reserved", i * 60_000);
        alertState.guardsVersion += 1;
        render();

        const row = rowOf("bot-1")!;
        expect(row.textContent).toContain("Fired 1,234 times");
        expect(row.querySelector('[data-testid="bot-guard-line"]')?.textContent).toContain("×1,001");
    });

    it("shows awaiting confirmation while a signal waits for its candle", () => {
        seedBots(botDocument("bot-1", { entry_trigger: "confirmation" }));

        // The loop's per-close report is the whole input: the chip follows
        // it without any ledger version bump.
        alertState.awaitingReport = [{ ruleId: "bot-1", signalAnchorMs: 60_000 }];
        flushSync();

        render();
        expect(chipOf(rowOf("bot-1"))).toBe(lookup(en, "botsList.state.awaiting_confirmation"));
    });

    it("renders the confirmation discards in the row's guard line", () => {
        seedBots(botDocument("bot-1", { entry_trigger: "confirmation" }));
        render();

        // A signal the market refused: the guard line says it in the
        // trader's words, counted while it repeats.
        recordBotGuard("bot-1", "confirmation-against-direction", 60_000);
        alertState.guardsVersion += 1;
        flushSync();

        const line = host.querySelector<HTMLElement>('[data-testid="bot-guard-line"]');
        expect(line?.textContent?.trim()).toBe(
            `Last guard: ${lookup(en, "botsList.guard.confirmationAgainstDirection")} ×1`,
        );
    });
});

describe("FEAT-0819 stage 5 + FEAT-0820 — grid bot rows, controls, stop confirmation, and account_unavailable", () => {
    function seedGrid(id = "grid-1", { withoutLeverage = false } = {}) {
        const grid = {
            kind: "grid" as const,
            schema_version: 1,
            id,
            name: "BTC Range Grid",
            symbol: "BTCUSDT",
            side: "long" as const,
            evaluation_timeframe: "1h" as const,
            lower_price: "90000",
            upper_price: "100000",
            level_count: 5,
            spacing: "arithmetic" as const,
            sizing: { basis: "quote_budget" as const, amount: "1000" },
            stop_out: [
                {
                    kind: "compare" as const,
                    left: { kind: "price" as const, field: "close" as const },
                    op: "lte" as const,
                    right: { kind: "constant" as const, value: "85000" },
                    timeframe: "1h" as const,
                },
            ],
            consequence_level: "simulate" as const,
            enabled: true,
            provenance: { source: "human" as const, created_at_ms: 1700000000000 },
            // FEAT-0876: every grid states its own leverage.
            ...(withoutLeverage ? {} : { leverage: "10" }),
        };
        localStorage.setItem("cachy_grids_v1", JSON.stringify([grid]));
        alertState.gridsVersion += 1;
        return grid;
    }

    function setGridState(id: string, status: string, openSlots: number[] = []) {
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({ [id]: { status, openSlots } }),
        );
        alertState.gridsVersion += 1;
    }

    it("FEAT-0871 — shows both positions of a neutral grid and names both before stopping", async () => {
        seedGrid("grid-1");
        setPaperPriceFeed(() => new Decimal(91000));
        await openAs("grid-1");
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "SELL",
            orderType: "MARKET",
            qty: "0.01",
            tradeSide: "OPEN",
            origin: "bot",
            botId: "grid-1",
            ruleId: "grid-1",
            strategyHash: HASH,
        });
        expect(paperState.positions.map((p) => p.side).sort()).toEqual(["long", "short"]);
        setGridState("grid-1", "active");
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        expect(row.querySelectorAll('[data-testid="grid-position-facts"]')).toHaveLength(2);
        row.querySelector<HTMLElement>('[data-testid="grid-stop"]')!.click();
        flushSync();
        const confirm = row.querySelector<HTMLElement>('[data-testid="grid-stop-confirm"]')!;
        expect(confirm.textContent).toMatch(/LONG \+ SHORT|SHORT \+ LONG/);
    });

    it("FEAT-0872 — shows the moved range and how many steps the grid has trailed", () => {
        const grid = seedGrid("grid-1");
        localStorage.setItem(
            "cachy_grids_v1",
            JSON.stringify([{ ...grid, trailing: { max_shifts: 5, limit_price: "110000" } }]),
        );
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({ "grid-1": { status: "active", openSlots: [], trailShifts: 2 } }),
        );
        alertState.gridsVersion += 1;
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        // 90000–100000 in five steps of 2000, moved up two.
        expect(row.textContent).toContain("94000 – 104000");
        expect(row.querySelector('[data-testid="grid-trail-shifts"]')!.textContent).toContain("trailed 2/5");
    });

    it("FEAT-0872 — counts filled levels inside the moved window only", () => {
        const grid = seedGrid("grid-1");
        localStorage.setItem(
            "cachy_grids_v1",
            JSON.stringify([{ ...grid, trailing: { max_shifts: 5, limit_price: "110000" } }]),
        );
        // Slot 0 is behind the window (2–6) and still holds; slots 2 and 3 are in it.
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({ "grid-1": { status: "active", openSlots: [0, 2, 3], trailShifts: 2 } }),
        );
        alertState.gridsVersion += 1;
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        expect(row.querySelector('[data-testid="grid-level-progress"]')!.textContent).toContain(
            "2 / 5 levels filled",
        );
    });

    it("FEAT-0876 — offers to resume anyway when the liquidation cannot be checked", async () => {
        seedGrid("grid-1");
        setGridState("grid-1", "paused");
        render();
        resumeGridBotMock.mockResolvedValueOnce({
            ok: false,
            reason: "liquidation-unconfirmed:tiers-unknown",
        });

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        row.querySelector<HTMLElement>('[data-testid="grid-pause-toggle"]')!.click();

        const anyway = await vi.waitFor(() => {
            const button = row.querySelector<HTMLButtonElement>('[data-testid="grid-start-anyway-grid-1"]');
            expect(button).not.toBeNull();
            return button!;
        });
        expect(anyway.textContent).toContain(lookup(en, "botsList.grid.resumeAnyway"));
        expect(row.textContent).toContain(lookup(en, "settings.automation.grid.liquidationRiskTiersUnknown"));

        anyway.click();
        await vi.waitFor(() =>
            expect(resumeGridBotMock).toHaveBeenLastCalledWith("grid-1", {
                confirmLiquidationRisk: true,
                acceptedRisks: ["tiers-unknown"],
            }),
        );
        expect(startGridBotMock).not.toHaveBeenCalled();
    });

    it("FEAT-0876 — drops the offer to confirm once the grid's state changed", async () => {
        seedGrid("grid-1");
        setGridState("grid-1", "paused");
        render();
        resumeGridBotMock.mockResolvedValueOnce({
            ok: false,
            reason: "liquidation-unconfirmed:tiers-unknown",
        });

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        row.querySelector<HTMLElement>('[data-testid="grid-pause-toggle"]')!.click();
        await vi.waitFor(() =>
            expect(row.querySelector('[data-testid="grid-start-anyway-grid-1"]')).not.toBeNull(),
        );

        // Stopped out meanwhile: the offer was for a resume, not for a start.
        setGridState("grid-1", "closed");
        flushSync();
        expect(row.querySelector('[data-testid="grid-start-anyway-grid-1"]')).toBeNull();
    });

    it("FEAT-0876 — names a grid that states no leverage, and the refusal of its start", async () => {
        seedGrid("grid-1", { withoutLeverage: true });
        render();
        startGridBotMock.mockResolvedValueOnce({ ok: false, reason: "leverage-required" });

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        row.querySelector<HTMLElement>('[data-testid="grid-start"]')!.click();
        await vi.waitFor(() => expect(startGridBotMock).toHaveBeenCalledWith("grid-1"));
        expect(row.querySelector('[data-testid="grid-leverage-missing"]')?.textContent).toContain(
            lookup(en, "botsList.grid.leverageMissing"),
        );
        await vi.waitFor(() =>
            expect(row.textContent).toContain(lookup(en, "botsList.grid.refusal.leverageRequired")),
        );
    });

    it("FEAT-0876 — says nothing about leverage for a grid that states one", () => {
        seedGrid("grid-1");
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        expect(row.querySelector('[data-testid="grid-leverage-missing"]')).toBeNull();
    });

    it("FEAT-0874 — offers to start anyway when the liquidation cannot be checked, naming why", async () => {
        seedGrid("grid-1");
        render();
        startGridBotMock.mockResolvedValueOnce({
            ok: false,
            reason: "liquidation-unconfirmed:no-price-stop,tiers-unknown",
        });

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        row.querySelector<HTMLElement>('[data-testid="grid-start"]')!.click();

        const anyway = await vi.waitFor(() => {
            const button = row.querySelector<HTMLButtonElement>('[data-testid="grid-start-anyway-grid-1"]');
            expect(button).not.toBeNull();
            return button!;
        });
        expect(row.textContent).toContain(lookup(en, "botsList.grid.refusal.liquidationUnconfirmed"));
        expect(row.textContent).toContain(lookup(en, "settings.automation.grid.liquidationRiskNoPriceStop"));
        expect(row.textContent).toContain(lookup(en, "settings.automation.grid.liquidationRiskTiersUnknown"));

        anyway.click();
        await vi.waitFor(() =>
            expect(startGridBotMock).toHaveBeenLastCalledWith("grid-1", {
                confirmLiquidationRisk: true,
                acceptedRisks: ["no-price-stop", "tiers-unknown"],
            }),
        );
    });

    it("starts, pauses, resumes, shows filled/total & single-source PnL, and asks before stopping with resting order count and owned position", async () => {
        seedGrid("grid-1");
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]');
        expect(row).not.toBeNull();
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.armed"));

        // Start grid
        row!.querySelector<HTMLElement>('[data-testid="grid-start"]')!.click();
        await vi.waitFor(() => expect(startGridBotMock).toHaveBeenCalledWith("grid-1"));

        // Simulate active grid with 2 filled levels, 2 resting orders, and an owned position via paperExchange
        setPaperPriceFeed(() => new Decimal(91000));
        await openAs("grid-1");
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "SELL",
            orderType: "LIMIT",
            qty: "0.01",
            price: "95000",
            reduceOnly: true,
            tradeSide: "CLOSE",
            clientId: "grid:grid-1:s0:close",
            origin: "bot",
            botId: "grid-1",
            ruleId: "grid-1",
            strategyHash: HASH,
        });
        await paperExchange.handle("/api/orders", {
            type: "place-order",
            symbol: "BTCUSDT",
            side: "BUY",
            orderType: "LIMIT",
            qty: "0.01",
            price: "89000",
            reduceOnly: false,
            tradeSide: "OPEN",
            clientId: "grid:grid-1:s2:open",
            origin: "bot",
            botId: "grid-1",
            ruleId: "grid-1",
            strategyHash: HASH,
        });
        setGridState("grid-1", "active", [0, 1]);
        const ownedPosId = paperState.positions[0]!.positionId;
        unmount(component!);
        component = mount(BotsList, {
            target: host,
            props: {
                pricedPositions: [
                    {
                        positionId: ownedPosId,
                        symbol: "BTCUSDT",
                        side: "long",
                        amount: new Decimal("0.02"),
                        size: new Decimal("0.02"),
                        entryPrice: new Decimal("91000"),
                        markPrice: new Decimal(93125),
                        unpriced: false,
                        unrealizedPnl: new Decimal("42.5"),
                        leverage: new Decimal(1),
                        marginMode: "cross",
                        liquidationPrice: new Decimal(0),
                        margin: new Decimal(1820),
                    },
                ],
            },
        });
        flushSync();

        const activeRow = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        expect(chipOf(activeRow)).toBe("Active");
        expect(
            activeRow.querySelector('[data-testid="grid-level-progress"]')!.textContent,
        ).toContain("2 / 5 levels filled");
        expect(
            activeRow.querySelector('[data-testid="grid-position-pnl"]')!.textContent,
        ).toContain("+42.5");

        // Pause -> Resume
        const pauseToggle = activeRow.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!;
        pauseToggle.click();
        await vi.waitFor(() => expect(pauseGridBotMock).toHaveBeenCalledWith("grid-1"));
        await vi.waitFor(() => expect(pauseToggle.disabled).toBe(false));

        setGridState("grid-1", "paused", [0, 1]);
        flushSync();
        expect(chipOf(activeRow)).toBe("Paused");
        pauseToggle.click();
        await vi.waitFor(() => expect(resumeGridBotMock).toHaveBeenCalledWith("grid-1"));
        await vi.waitFor(() => expect(pauseToggle.disabled).toBe(false));

        // Stop asks once naming resting order count (2) and owned position (LONG, 0.02 BTCUSDT)
        activeRow.querySelector<HTMLElement>('[data-testid="grid-stop"]')!.click();
        flushSync();
        expect(stopGridBotMock).not.toHaveBeenCalled();

        const confirmBanner = activeRow.querySelector<HTMLElement>('[data-testid="grid-stop-confirm"]');
        expect(confirmBanner).not.toBeNull();
        expect(confirmBanner!.textContent).toContain("2");
        expect(confirmBanner!.textContent).toContain("LONG");
        expect(confirmBanner!.textContent).toContain("0.02");
        expect(confirmBanner!.textContent).toContain("BTCUSDT");

        // FEAT-0991 — the count is an ICU plural and the buttons ask cancel first.
        expect(confirmBanner!.textContent).toContain("2 resting orders");
        expect(
            [...confirmBanner!.querySelectorAll("button")].map((button) => button.getAttribute("data-testid")),
        ).toEqual(["grid-stop-confirm-cancel", "grid-stop-confirm-execute"]);

        confirmBanner!
            .querySelector<HTMLElement>('[data-testid="grid-stop-confirm-execute"]')!
            .click();
        await vi.waitFor(() => expect(stopGridBotMock).toHaveBeenCalledWith("grid-1"));
    });

    it("splits the run's PnL into grid profit and realised result (FEAT-0868)", () => {
        seedGrid("grid-1");
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({ "grid-1": { status: "active", openSlots: [1], startedAt: 1 } }),
        );
        const bot = { origin: "bot" as const, botId: "grid-1", ruleId: "grid-1", strategyHash: HASH };
        const base = { symbol: "BTCUSDT", side: "BUY" as const, orderType: "LIMIT", qty: "0.01", positionId: "paper-pos-1" };
        paperState.addFill({ ...base, ...bot, fillId: "f1", orderId: "o1", clientOrderId: "grid:grid-1:s0:open", tradeSide: "OPEN", price: "90000", fee: "0.18", realizedPnl: "0", createdAt: 10 });
        paperState.addFill({ ...base, ...bot, fillId: "f2", orderId: "o2", clientOrderId: "grid:grid-1:s0:close", tradeSide: "CLOSE", price: "92500", fee: "0.185", realizedPnl: "24.815", createdAt: 20 });
        paperState.addFill({ ...base, ...bot, fillId: "f3", orderId: "o3", clientOrderId: "grid:grid-1:s1:open", tradeSide: "OPEN", price: "92500", fee: "0.185", realizedPnl: "0", createdAt: 30 });
        alertState.gridsVersion += 1;
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-1"]')!;
        const line = row.querySelector<HTMLElement>('[data-testid="grid-run-pnl"]');
        expect(line?.textContent).toContain("Grid profit (");
        // 25 − 0.18 − 0.185
        expect(row.querySelector('[data-testid="grid-run-profit"]')?.textContent?.trim()).toBe("+24.635");
        // 24.815 − both opening fees: the open level has already cost its fee
        expect(row.querySelector('[data-testid="grid-run-realized"]')?.textContent?.trim()).toBe("+24.45");
        // No priced position, so no total is claimed.
        expect(row.querySelector('[data-testid="grid-run-total"]')).toBeNull();
    });

    it("marks a frozen run's funding incomplete (FEAT-0904)", () => {
        seedGrid("grid-frozen");
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({
                "grid-frozen": {
                    status: "active",
                    openSlots: [0],
                    funding: { "pos-1": { side: "long", amount: "-8", verified: "-8" } },
                },
            }),
        );
        alertState.gridsVersion += 1;
        paperState.setEnabled(false);
        render();

        const line = host.querySelector<HTMLElement>(
            '[data-testid="grid-row-grid-frozen"] [data-testid="grid-run-funding"]',
        );
        expect(line?.textContent).toContain("-8");
        expect(line?.textContent).toContain(lookup(en, "botsList.grid.fundingIncomplete"));
    });

    it("keeps an ended live run's funding on a read-only row (FEAT-0904)", () => {
        seedGrid("grid-ended");
        const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
        grids[0].consequence_level = "send";
        localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
        localStorage.setItem(
            "cachy_grid_state_v1",
            JSON.stringify({
                "grid-ended": {
                    status: "closed",
                    liveAccountId: "acc-1",
                    funding: {
                        "pos-1": { side: "long", amount: "-8", verified: "-8", closed: true, final: true },
                    },
                },
            }),
        );
        alertState.gridsVersion += 1;
        paperState.setEnabled(false);
        const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
        const account = (id: string) => ({ ...before.accounts[0], id, exchange: settingsState.apiProvider });
        try {
            settingsState.accounts = [account("acc-1"), account("acc-2")];
            settingsState.activeAccountId = "acc-2";
            render();
            expect(host.querySelector('[data-testid="grid-row-grid-ended"]')).toBeNull();
            settingsState.activeAccountId = "acc-1";
            flushSync();

            const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-ended"]');
            const line = row?.querySelector<HTMLElement>('[data-testid="grid-run-funding"]');
            expect(line?.textContent).toContain("-8");
            expect(line?.textContent).not.toContain(lookup(en, "botsList.grid.fundingIncomplete"));
            expect(row?.querySelector('[data-testid="grid-start"]')).toBeNull();

            // A final figure whose trades are not checked yet: no number, and said so.
            const states = JSON.parse(localStorage.getItem("cachy_grid_state_v1")!);
            delete states["grid-ended"].funding["pos-1"].verified;
            localStorage.setItem("cachy_grid_state_v1", JSON.stringify(states));
            alertState.gridsVersion += 1;
            flushSync();
            const unchecked = host.querySelector('[data-testid="grid-row-grid-ended"] [data-testid="grid-run-funding"]');
            expect(unchecked?.textContent).toContain("—");
            expect(unchecked?.textContent).toContain(lookup(en, "botsList.grid.fundingIncomplete"));
        } finally {
            settingsState.accounts = before.accounts;
            settingsState.activeAccountId = before.id;
        }
    });

    describe("a live grid is read from the venue book (BUG-0910)", () => {
        const position = {
            positionId: "pos-1",
            symbol: "BTCUSDT",
            side: "long" as const,
            amount: "0.02",
            gridOwnedAmount: "0.02",
            entryPrice: "95000",
            origin: "bot" as const,
            botId: "grid-live",
        };
        const venueBook = (positions: object[] = [position]) =>
            ({
                executingAccount: liveBotAccount("acc-1"),
                positions,
                orders: [],
                bookUnreadable: false,
            }) as unknown as GridBook;
        function seedLive(status: string) {
            seedGrid("grid-live");
            const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
            grids[0].consequence_level = "send";
            localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
            localStorage.setItem(
                "cachy_grid_state_v1",
                JSON.stringify({ "grid-live": { status, liveAccountId: "acc-1", openSlots: [0] } }),
            );
            alertState.gridsVersion += 1;
            paperState.setEnabled(false);
        }
        const row = () => host.querySelector<HTMLElement>('[data-testid="grid-row-grid-live"]');
        const has = (id: string) => row()?.querySelector(`[data-testid="${id}"]`) != null;

        afterEach(() => {
            vi.restoreAllMocks();
            vi.useRealTimers();
        });

        it("offers pause and stop for a running live grid", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            render();

            expect(has("grid-account-unavailable")).toBe(false);
            expect(has("grid-pause-toggle")).toBe(true);
            expect(has("grid-stop")).toBe(true);
            expect(row()?.querySelector('[data-testid="grid-position-facts"]')?.textContent).toContain("0.02");
        });

        it.each([
            ["while a read is due", { owed: true }, "41000", true],
            ["while the venue has not named it", { owed: false }, "0", true],
            ["once it was read", { owed: false }, "41000", false],
        ])("BUG-1037: shows no entry price as current %s", (_case, book, entryPrice, due) => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue({
                ...venueBook([{ ...position, entryPrice }]),
                ...book,
            });
            seedLive("active");
            render();

            const facts = row()!.querySelector('[data-testid="grid-position-facts"]')!.textContent!;
            expect(facts.includes(lookup(en, "botsList.grid.entryDue"))).toBe(due);
            expect(/41.?000/.test(facts)).toBe(!due);
        });

        it("BUG-1039: names a stop the grid changed, and one it opens nothing beside", () => {
            const book = vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            const stopless = vi.spyOn(gridRuntime, "stoplessPositions").mockReturnValue([]);
            const notices = vi.spyOn(gridRuntime, "stopNotices").mockReturnValue([
                { kind: "changed", side: "long", from: new Decimal(37000), to: new Decimal(38000) },
                { kind: "kept-last", side: "short" },
            ]);
            seedLive("active");
            render();
            const said = () => row()!.querySelector('[data-testid="grid-stop-notices"]')?.textContent ?? "";

            expect(said()).toMatch(/LONG stop in BTCUSDT.*37.?000.*38.?000/);
            expect(said()).toContain("SHORT stop in BTCUSDT: The closer stop on the exchange triggers on the last price");
            // The list hands over what it has read, so a standing notice costs no second read.
            const grid = expect.objectContaining({ id: "grid-live" });
            const record = expect.objectContaining({ status: "active", liveAccountId: "acc-1" });
            expect(notices).toHaveBeenCalledWith("grid-live", { grid, record });
            expect(stopless).toHaveBeenCalledWith("grid-live", { grid, record });
            expect(book).toHaveBeenCalledWith({
                grids: expect.arrayContaining([grid]),
                states: expect.objectContaining({ "grid-live": record }),
            });

            notices.mockReturnValue([{ kind: "changed", side: "long", from: null, to: new Decimal(38000) }]);
            alertState.gridsVersion += 1;
            flushSync();
            expect(said()).toMatch(/was missing.*38.?000/);

            notices.mockReturnValue([]);
            alertState.gridsVersion += 1;
            flushSync();
            expect(has("grid-stop-notices")).toBe(false);
        });

        it.each([
            ["unjudged", "stopUnjudged"],
            ["passed", "stopPassed"],
            ["unread", "stopUnread"],
            ["take-profit-lost", "stopTakeProfitLost"],
        ] as const)("BUG-1039: says why for a stop that is %s", (kind, key) => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            vi.spyOn(gridRuntime, "stopNotices").mockReturnValue([{ kind, side: "long" }]);
            seedLive("active");
            render();

            const text = lookup(en, `botsList.grid.${key}`).replace("{side}", "LONG").replace("{symbol}", "BTCUSDT");
            expect(row()!.querySelector('[data-testid="grid-stop-notices"]')!.textContent).toContain(text);
        });

        describe("FEAT-1052 — a position without a stop at the venue", () => {
            const button = (id: string) => row()!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
            const unprotected = (positionId: string | null = "pos-1") => {
                vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
                vi.spyOn(gridRuntime, "stoplessPositions").mockReturnValue([{ side: "long", positionId }]);
                seedLive("active");
                render();
            };

            it("says nothing while every position has its stop", () => {
                vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
                vi.spyOn(gridRuntime, "stoplessPositions").mockReturnValue([]);
                seedLive("active");
                render();

                expect(has("grid-stopless")).toBe(false);
            });

            it("closes only after the question, which names what closes, and only once", () => {
                const close = vi
                    .spyOn(gridRuntime, "closeStopless")
                    .mockReturnValue(new Promise(() => undefined));
                unprotected();
                expect(row()!.querySelector('[data-testid="grid-stopless"]')!.textContent).toContain("BTCUSDT");

                button("grid-close-now").click();
                flushSync();
                expect(close).not.toHaveBeenCalled();
                const question = row()!.querySelector('[data-testid="grid-close-confirm"]')!.textContent!;
                const account = settingsState.accounts.find((a) => a.id === settingsState.activeAccountId)!.name;
                expect(account).not.toBe("");
                for (const part of ["LONG", "0.02", "BTCUSDT", account]) expect(question).toContain(part);

                const execute = button("grid-close-confirm-execute");
                execute.click();
                execute.click();
                flushSync();

                expect(close).toHaveBeenCalledTimes(1);
                expect(close).toHaveBeenCalledWith("grid-live", "long", "pos-1");
            });

            it("drops the question once the position it asks about is no longer unprotected", () => {
                const open = vi.fn(() => [{ side: "long" as const, positionId: "pos-1" as string | null }]);
                vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
                vi.spyOn(gridRuntime, "stoplessPositions").mockImplementation(open);
                seedLive("active");
                render();
                button("grid-close-now").click();
                flushSync();

                open.mockReturnValue([]);
                alertState.gridsVersion += 1;
                flushSync();

                expect(has("grid-close-confirm")).toBe(false);
            });

            it("says so when the close fails with an error", async () => {
                vi.spyOn(gridRuntime, "closeStopless").mockRejectedValue(new Error("storage"));
                unprotected();

                button("grid-close-now").click();
                flushSync();
                button("grid-close-confirm-execute").click();

                await vi.waitFor(() => {
                    flushSync();
                    expect(row()!.textContent).toContain(lookup(en, "botsList.grid.closeByHand"));
                });
            });

            it("does not send the trader to close by hand what a stop now protects", async () => {
                vi.spyOn(gridRuntime, "closeStopless").mockResolvedValue({
                    ok: false,
                    reason: "stopless-close:stop-rests",
                });
                unprotected();

                button("grid-close-now").click();
                flushSync();
                button("grid-close-confirm-execute").click();

                await vi.waitFor(() => {
                    flushSync();
                    expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.stoplessStopRests"));
                });
                expect(row()!.textContent).not.toContain(lookup(en, "botsList.grid.closeByHand"));
            });

            it("does not send the trader to close by hand while the close it sent settles", async () => {
                vi.spyOn(gridRuntime, "closeStopless").mockResolvedValue({ ok: false, reason: "position-remaining" });
                unprotected();

                button("grid-close-now").click();
                flushSync();
                button("grid-close-confirm-execute").click();

                await vi.waitFor(() => {
                    flushSync();
                    expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.liveCloseIncomplete"));
                });
                expect(row()!.textContent).not.toContain(lookup(en, "botsList.grid.closeByHand"));
            });

            it("offers no close for a position the venue does not list yet", () => {
                unprotected(null);

                expect(has("grid-stopless")).toBe(true);
                expect(has("grid-close-now")).toBe(false);
            });

            it("says why nothing was sent, and how to get out", async () => {
                vi.spyOn(gridRuntime, "closeStopless").mockResolvedValue({ ok: false, reason: "stopless-close:unread" });
                unprotected();

                button("grid-close-now").click();
                flushSync();
                button("grid-close-confirm-execute").click();
                await vi.waitFor(() => {
                    flushSync();
                    expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.stoplessUnread"));
                });
                expect(row()!.textContent).toContain(lookup(en, "botsList.grid.closeByHand"));
            });
        });

        it("FEAT-0982: keeps focus on the list after a confirmed stop removes the question", async () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            render();
            row()!.querySelector<HTMLButtonElement>('[data-testid="grid-stop"]')!.click();
            flushSync();
            const execute = row()!.querySelector<HTMLButtonElement>('[data-testid="grid-stop-confirm-execute"]')!;

            execute.focus();
            execute.click();
            flushSync();
            await Promise.resolve();

            expect(document.activeElement).toBe(host.querySelector('[data-testid="bots-list"]'));
        });

        it.each([
            [false, true],
            [true, false],
        ])("says when the trend filter holds back entries (filter %s)", (answer, shown) => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
            grids[0].trend_filter = {
                kind: "compare",
                left: { kind: "price", field: "close" },
                op: "gt",
                right: { kind: "constant", value: "1" },
                timeframe: "1h",
            };
            localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
            const states = JSON.parse(localStorage.getItem("cachy_grid_state_v1")!);
            states["grid-live"].lastTrendFilter = answer;
            localStorage.setItem("cachy_grid_state_v1", JSON.stringify(states));
            alertState.gridsVersion += 1;
            render();

            expect(row()).not.toBeNull();
            expect(has("grid-trend-blocked")).toBe(shown);
        });

        it("BUG-1034: says why an active grid places no order", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
            grids[0].leverage = "2";
            localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
            const states = JSON.parse(localStorage.getItem("cachy_grid_state_v1")!);
            states["grid-live"].placementRefused = { reason: "order-unconfirmed", detail: "Insufficient balance" };
            localStorage.setItem("cachy_grid_state_v1", JSON.stringify(states));
            alertState.gridsVersion += 1;
            render();
            const hint = () => row()!.querySelector('[data-testid="grid-placement"]')?.textContent;

            expect(hint()).toContain("Insufficient balance");
            expect(hint()).not.toContain(en.botsList.grid.killSwitchOn);

            riskState.engageKillSwitch();
            try {
                flushSync();
                expect(hint()).toContain(en.botsList.grid.killSwitchOn);
            } finally {
                riskState.releaseKillSwitch({ confirmed: true });
            }
        });

        it("BUG-1034: gives the live grid's answer, and none while held or a press is in flight", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            const setLeverage = (leverage: string | undefined) => {
                const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
                grids[0].leverage = leverage;
                localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
                alertState.gridsVersion += 1;
                flushSync();
            };
            const hint = () => row()!.querySelector('[data-testid="grid-placement"]')?.textContent;
            setLeverage("2");
            render();

            expect(hint()).toContain(en.botsList.grid.noOrdersUnexplained);

            // Without a leverage the row already says what holds the grid back.
            setLeverage(undefined);
            expect(hint()).toBeUndefined();
            setLeverage("2");

            pauseGridBotMock.mockImplementationOnce(() => new Promise(() => {}));
            row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!.click();
            flushSync();
            expect(hint()).toBeUndefined();
        });

        /** Opens the live resume question on the bound account. */
        function askToResume(): () => void {
            const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
            settingsState.accounts = [
                { ...before.accounts[0], id: "acc-1", exchange: "bitunix" as const },
            ];
            settingsState.activeAccountId = "acc-1";
            riskState.setLiveGridsEnabled(true);
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            resumeGridBotMock.mockClear();
            seedLive("paused");
            render();
            row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!.click();
            flushSync();
            expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();
            return () => {
                settingsState.accounts = before.accounts;
                riskState.setLiveGridsEnabled(false);
                settingsState.activeAccountId = before.id;
            };
        }

        it("BUG-1033 — warns of a one-way account in the resume question", () => {
            accountState.setPositionMode("ONE_WAY");
            const restore = askToResume();
            try {
                const question = row()!.querySelector('[data-testid="live-grid-confirm"]')!;
                expect(question.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
                    en.botsList.grid.refusal.liveHedgeModeRequired,
                );
            } finally {
                restore();
                accountState.reset();
            }
        });

        it("withdraws the resume question once the grid is edited", () => {
            const restore = askToResume();
            try {
                const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
                grids[0].name = "Edited";
                localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
                alertState.gridsVersion += 1;
                flushSync();

                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
                expect(resumeGridBotMock).not.toHaveBeenCalled();
            } finally {
                restore();
            }
        });

        it("answers no to the stop question on Escape and returns the focus", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            render();
            const stop = row()!.querySelector<HTMLButtonElement>('[data-testid="grid-stop"]')!;
            stop.click();
            flushSync();
            const question = row()!.querySelector<HTMLElement>('[data-testid="grid-stop-confirm"]')!;
            expect(document.activeElement).toBe(question);
            const escape = new KeyboardEvent("keydown", {
                key: "Escape",
                bubbles: true,
                cancelable: true,
            });

            question.dispatchEvent(escape);
            flushSync();

            expect(escape.defaultPrevented).toBe(true);
            expect(row()!.querySelector('[data-testid="grid-stop-confirm"]')).toBeNull();
            expect(document.activeElement).toBe(stop);
        });

        it.each([
            ["the bound account", "acc-1", true],
            ["another account", "acc-2", false],
        ])("BUG-0975 — resumes a live grid only after the confirmation, on %s", async (_case, active, allowed) => {
            const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
            const account = (id: string) => ({ ...before.accounts[0], id, exchange: "bitunix" as const });
            settingsState.accounts = [account("acc-1"), account("acc-2")];
            settingsState.activeAccountId = active;
        riskState.setLiveGridsEnabled(true);
            try {
                vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
                resumeGridBotMock.mockClear();
                seedLive("paused");
                render();
                const dialog = () => row()!.querySelector('[data-testid="live-grid-confirm"]');

                row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!.click();
                flushSync();

                expect(resumeGridBotMock).not.toHaveBeenCalled();
                expect(dialog() !== null).toBe(allowed);
                if (!allowed) return;
                const expectedRevision = JSON.stringify(
                    (JSON.parse(localStorage.getItem("cachy_grids_v1")!) as unknown[])[0],
                );
                row()!.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
                await vi.waitFor(() =>
                    expect(resumeGridBotMock).toHaveBeenCalledWith("grid-live", {
                        expectedAccountId: "acc-1",
                        expectedGridRevision: expectedRevision,
                    }),
                );
            } finally {
                settingsState.accounts = before.accounts;
                riskState.setLiveGridsEnabled(false);
        settingsState.activeAccountId = before.id;
            }
        });

        it("offers no start for a live grid, which needs its own confirmation", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook([]));
            seedLive("armed");
            render();

            expect(row()).not.toBeNull();
            expect(has("grid-account-unavailable")).toBe(false);
            expect(has("grid-start")).toBe(false);
        });

        const click = (id: string) => {
            host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();
            flushSync();
        };

        it("says the whole venue position closes, and drops the confirmation with the book", () => {
            vi.useFakeTimers();
            const book = vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            render();
            click("grid-stop");
            expect(row()?.querySelector('[data-testid="grid-stop-confirm"]')?.textContent).toContain(
                "whole LONG position",
            );

            book.mockReturnValue(null);
            vi.advanceTimersByTime(2_000);
            flushSync();
            expect(has("grid-stop-confirm")).toBe(false);

            book.mockReturnValue(venueBook());
            vi.advanceTimersByTime(2_000);
            flushSync();
            expect(has("grid-stop-confirm")).toBe(false);
        });

        it("keeps a stop on a closed live grid with an order left on the venue", () => {
            const order = { origin: "bot", botId: "grid-live", symbol: "BTCUSDT" };
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue({
                ...venueBook([]),
                orders: [order],
            } as unknown as GridBook);
            seedLive("closed");
            render();

            expect(has("grid-stop")).toBe(true);
            expect(has("grid-start")).toBe(false);
        });

        it("says the exchange account is not active, not that paper is off, without a venue book", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(null);
            seedLive("active");
            render();

            const notice = row()?.querySelector('[data-testid="grid-account-unavailable"]');
            expect(notice?.textContent?.trim()).toBe(lookup(en, "botsList.grid.liveUnavailable"));
        });

        it("follows the venue book as it changes", () => {
            vi.useFakeTimers();
            const book = vi.spyOn(gridRuntime, "liveBook").mockReturnValue(null);
            seedLive("active");
            render();
            expect(has("grid-pause-toggle")).toBe(false);

            book.mockReturnValue(venueBook());
            vi.advanceTimersByTime(2_000);
            flushSync();

            expect(has("grid-pause-toggle")).toBe(true);
        });

        it("says on the row that a live grid is live", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("active");
            render();

            expect(
                row()?.querySelector('[data-testid="grid-mode-grid-live"]')?.textContent?.trim(),
            ).toBe(lookup(en, "botsList.grid.mode.live"));
        });

        it("says on the row that a paper grid is paper", () => {
            seedGrid("grid-paper");
            setGridState("grid-paper", "armed");
            render();

            expect(
                host.querySelector('[data-testid="grid-mode-grid-paper"]')?.textContent?.trim(),
            ).toBe(lookup(en, "botsList.grid.mode.paper"));
        });

        it("closes the resume question on Escape and returns focus to Resume", () => {
            const restore = askToResume();
            try {
                const trigger = row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!;
                const question = row()!
                    .querySelector<HTMLElement>('[data-testid="live-grid-confirm"]')!
                    .closest<HTMLElement>(".row-confirm")!;
                expect(document.activeElement).toBe(question);
                const escape = new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                });

                question.dispatchEvent(escape);
                flushSync();

                expect(escape.defaultPrevented).toBe(true);
                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
                expect(document.activeElement).toBe(trigger);
                expect(resumeGridBotMock).not.toHaveBeenCalled();
            } finally {
                restore();
            }
        });

        it("withdraws the resume question when live grids are switched off", () => {
            const restore = askToResume();
            try {
                riskState.setLiveGridsEnabled(false);
                flushSync();

                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
            } finally {
                restore();
            }
        });

        it("withdraws the resume question when the active account changes", () => {
            const before = { id: settingsState.activeAccountId, accounts: settingsState.accounts };
            const account = (id: string) => ({ ...before.accounts[0], id, exchange: "bitunix" as const });
            settingsState.accounts = [account("acc-1"), account("acc-2")];
            settingsState.activeAccountId = "acc-1";
            riskState.setLiveGridsEnabled(true);
            try {
                vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
                seedLive("paused");
                render();
                row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!.click();
                flushSync();
                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();

                settingsState.activeAccountId = "acc-2";
                alertState.gridsVersion += 1;
                flushSync();

                expect(row()?.querySelector('[data-testid="live-grid-confirm"]') ?? null).toBeNull();
            } finally {
                settingsState.accounts = before.accounts;
                settingsState.activeAccountId = before.id;
                riskState.setLiveGridsEnabled(false);
            }
        });

        it("keeps a late refusal on the row when the grid is edited while resume runs", async () => {
            let finish: (result: { ok: false; reason: string }) => void = () => {};
            resumeGridBotMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
            const restore = askToResume();
            try {
                row()!.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
                flushSync();
                const grids = JSON.parse(localStorage.getItem("cachy_grids_v1")!);
                grids[0].name = "Edited while running";
                localStorage.setItem("cachy_grids_v1", JSON.stringify(grids));
                alertState.gridsVersion += 1;
                flushSync();
                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();

                finish({ ok: false, reason: "grid-changed" });

                await vi.waitFor(() =>
                    expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.changed")),
                );
                row()!.querySelector<HTMLButtonElement>('button[id^="live-grid-cancel-"]')?.click();
                flushSync();
                expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.changed"));
            } finally {
                restore();
            }
        });

        it("carries a risk offer accepted on the row into the first resume confirmation", async () => {
            let finish: (result: { ok: false; reason: string }) => void = () => {};
            resumeGridBotMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
            const restore = askToResume();
            try {
                row()!.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();
                riskState.setLiveGridsEnabled(false);
                flushSync();
                riskState.setLiveGridsEnabled(true);
                flushSync();
                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();

                finish({ ok: false, reason: "liquidation-unconfirmed:no-price-stop" });
                await vi.waitFor(() =>
                    expect(row()!.querySelector('[data-testid="grid-start-anyway-grid-live"]')).not.toBeNull(),
                );
                resumeGridBotMock.mockResolvedValueOnce({ ok: true });
                row()!.querySelector<HTMLButtonElement>('[data-testid="grid-start-anyway-grid-live"]')!.click();
                flushSync();
                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).not.toBeNull();
                expect(row()!.querySelector('[data-testid="live-grid-risks"]')).not.toBeNull();
                row()!.querySelector<HTMLButtonElement>('button[id^="live-grid-run-"]')!.click();

                await vi.waitFor(() => expect(resumeGridBotMock).toHaveBeenCalledTimes(2));
                expect(resumeGridBotMock).toHaveBeenLastCalledWith(
                    "grid-live",
                    expect.objectContaining({
                        confirmLiquidationRisk: true,
                        acceptedRisks: expect.any(Array),
                        expectedAccountId: "acc-1",
                    }),
                );
            } finally {
                restore();
            }
        });

        it("shows a refusal instead of throwing when the grid store becomes unreadable", () => {
            vi.spyOn(gridRuntime, "liveBook").mockReturnValue(venueBook());
            seedLive("paused");
            render();
            const original = localStorage.getItem("cachy_grids_v1")!;
            localStorage.setItem("cachy_grids_v1", "{ not json");
            try {
                row()!.querySelector<HTMLButtonElement>('[data-testid="grid-pause-toggle"]')!.click();
                flushSync();

                expect(row()!.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
                expect(row()!.textContent).toContain(lookup(en, "botsList.grid.refusal.internal"));
            } finally {
                localStorage.setItem("cachy_grids_v1", original);
            }
        });

        it("closes the resume question when the grid store becomes unreadable", () => {
            const restore = askToResume();
            const original = localStorage.getItem("cachy_grids_v1")!;
            try {
                localStorage.setItem("cachy_grids_v1", "{ not json");
                alertState.gridsVersion += 1;
                flushSync();

                expect(host.querySelector('[data-testid="live-grid-confirm"]')).toBeNull();
            } finally {
                localStorage.setItem("cachy_grids_v1", original);
                restore();
            }
        });
    });

    it("reads account_unavailable when paper trading is off and states both ladder and stop-out are frozen", () => {
        seedGrid("grid-frozen");
        setGridState("grid-frozen", "active", [0]);
        paperState.setEnabled(false);
        render();

        const row = host.querySelector<HTMLElement>('[data-testid="grid-row-grid-frozen"]');
        expect(row).not.toBeNull();
        expect(chipOf(row)).toBe(lookup(en, "botsList.state.account_unavailable"));
        const copy = row!.querySelector<HTMLElement>('[data-testid="grid-account-unavailable"]');
        expect(copy).not.toBeNull();
        expect(copy!.textContent).toContain("frozen with the paper book");
        expect(copy!.textContent).toContain("stop-out");
    });
});
