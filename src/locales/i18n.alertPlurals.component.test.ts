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
 * FEAT-0991 — counts in the alert and automation texts name their noun in the
 * right number: "Paused 1 signal bots" and "Cancel 1 resting order(s)" are now
 * ICU plurals. The component tests translate with a regex that leaves ICU
 * unresolved, so this pins both categories through the real dictionary, the way
 * `i18n.plural.component.test.ts` does for the CSV import.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { locale as svelteLocale } from "svelte-i18n";

import en from "./locales/en.json";
import de from "./locales/de.json";
import { _, i18nReady, setLocale, updateEffectiveLocale } from "./i18n";

async function useLocale(value: "en" | "de"): Promise<void> {
    setLocale(value);
    await updateEffectiveLocale(false);
    await vi.waitFor(() => expect(get(svelteLocale)).toBe(value), { timeout: 3_000 });
}

beforeEach(async () => {
    await i18nReady;
    await useLocale("en");
});

afterEach(async () => {
    await useLocale("en");
});

type Values = Record<string, string | number>;
/** key, values, then the sentence for one and for several. */
type Row = [string, Values, string, string];

const ROWS: Record<"en" | "de", Row[]> = {
    en: [
        [
            "dashboard.alerts.panel.authoring.exitsStaged",
            { count: 0 },
            "1 exit proposed",
            "2 exits proposed",
        ],
        [
            "dashboard.alerts.combo.warmup",
            { max: 50 },
            "This rule needs 1 closed candle of history before it can judge (at most 50).",
            "This rule needs 2 closed candles of history before it can judge (at most 50).",
        ],
        ["botsList.fired", { when: "now" }, "Fired once, last now", "Fired 2 times, last now"],
        [
            "settings.automation.stopAllDone",
            {},
            "Paused 1 signal bot: no new entries until you resume one. Grids are unaffected.",
            "Paused 2 signal bots: no new entries until you resume one. Grids are unaffected.",
        ],
        [
            "botsList.grid.stopConfirmOrdersOnly",
            { symbol: "BTCUSDT" },
            "Cancel 1 resting order on BTCUSDT? No open position to close.",
            "Cancel 2 resting orders on BTCUSDT? No open position to close.",
        ],
        [
            "botsList.grid.leaveCancelFailed",
            {},
            "1 resting live-grid order could not be withdrawn before the switch and may still rest at the venue. Check the account.",
            "2 resting live-grid orders could not be withdrawn before the switch and may still rest at the venue. Check the account.",
        ],
        ["settings.automation.guardHistory", {}, "Guard history (1 entry)", "Guard history (2 entries)"],
        [
            "botsList.grid.stopConfirmWithPosition",
            { side: "LONG", amount: "0.02", symbol: "BTCUSDT" },
            "Cancel 1 resting order and close the grid’s LONG share (0.02 BTCUSDT)? Any manual add stays open.",
            "Cancel 2 resting orders and close the grid’s LONG share (0.02 BTCUSDT)? Any manual add stays open.",
        ],
        [
            "botsList.grid.stopConfirmWithPositionLive",
            { side: "LONG", amount: "0.02", symbol: "BTCUSDT" },
            "Cancel 1 resting order and close the whole LONG position on the exchange (0.02 BTCUSDT), including anything you added by hand?",
            "Cancel 2 resting orders and close the whole LONG position on the exchange (0.02 BTCUSDT), including anything you added by hand?",
        ],
        ["dashboard.controlCenter.logUnreadCount", {}, "1 unread entry", "2 unread entries"],
        [
            "settings.automation.grid.backtestTrail",
            {},
            "Trailing moved the range once.",
            "Trailing moved the range 2 times.",
        ],
        [
            "settings.automation.grid.trailingReach",
            { lower: 10, upper: 20 },
            "At most 1 step; the range then spans about 10 – 20.",
            "At most 2 steps; the range then spans about 10 – 20.",
        ],
    ],
    de: [
        [
            "dashboard.alerts.panel.authoring.exitsStaged",
            { count: 0 },
            "1 Ausstieg vorgeschlagen",
            "2 Ausstiege vorgeschlagen",
        ],
        [
            "dashboard.alerts.combo.warmup",
            { max: 50 },
            "Diese Regel braucht 1 geschlossene Kerze Vorlauf, bevor sie urteilen kann (höchstens 50).",
            "Diese Regel braucht 2 geschlossene Kerzen Vorlauf, bevor sie urteilen kann (höchstens 50).",
        ],
        [
            "settings.automation.stopAllDone",
            {},
            "1 Signal-Bot pausiert: keine neuen Entries, bis du einen fortsetzt. Grids bleiben unverändert.",
            "2 Signal-Bots pausiert: keine neuen Entries, bis du einen fortsetzt. Grids bleiben unverändert.",
        ],
        [
            "botsList.grid.stopConfirmOrdersOnly",
            { symbol: "BTCUSDT" },
            "1 ruhende Order auf BTCUSDT stornieren? Keine offene Position zu schließen.",
            "2 ruhende Orders auf BTCUSDT stornieren? Keine offene Position zu schließen.",
        ],
        [
            "botsList.grid.leaveCancelFailed",
            {},
            "1 ruhende Live-Grid-Order konnte vor dem Wechsel nicht zurückgezogen werden und liegt womöglich noch bei der Börse. Prüfe das Konto.",
            "2 ruhende Live-Grid-Orders konnten vor dem Wechsel nicht zurückgezogen werden und liegen womöglich noch bei der Börse. Prüfe das Konto.",
        ],
        ["settings.automation.guardHistory", {}, "Guard-Verlauf (1 Eintrag)", "Guard-Verlauf (2 Einträge)"],
        [
            "botsList.grid.stopConfirmWithPosition",
            { side: "LONG", amount: "0.02", symbol: "BTCUSDT" },
            "1 ruhende Order stornieren und den LONG-Anteil des Grids (0.02 BTCUSDT) schließen? Manuelle Zukäufe bleiben offen.",
            "2 ruhende Orders stornieren und den LONG-Anteil des Grids (0.02 BTCUSDT) schließen? Manuelle Zukäufe bleiben offen.",
        ],
        [
            "botsList.grid.stopConfirmWithPositionLive",
            { side: "LONG", amount: "0.02", symbol: "BTCUSDT" },
            "1 ruhende Order stornieren und die gesamte LONG-Position auf der Börse (0.02 BTCUSDT) schließen, auch manuell Zugekauftes?",
            "2 ruhende Orders stornieren und die gesamte LONG-Position auf der Börse (0.02 BTCUSDT) schließen, auch manuell Zugekauftes?",
        ],
        ["dashboard.controlCenter.logUnreadCount", {}, "1 ungelesener Eintrag", "2 ungelesene Einträge"],
        [
            "settings.automation.grid.trailingReach",
            { lower: 10, upper: 20 },
            "Höchstens 1 Schritt; die Spanne reicht dann etwa von 10 bis 20.",
            "Höchstens 2 Schritte; die Spanne reicht dann etwa von 10 bis 20.",
        ],
    ],
};

/** What the keys' placeholders call the number: the first one the template names. */
const COUNT_NAME: Record<string, string> = {
    "botsList.grid.stopConfirmOrdersOnly": "orders",
    "botsList.grid.stopConfirmWithPosition": "orders",
    "botsList.grid.stopConfirmWithPositionLive": "orders",
    "settings.automation.grid.backtestTrail": "shifts",
    "settings.automation.grid.trailingReach": "shifts",
};
const countName = (key: string): string => COUNT_NAME[key] ?? "count";

describe.each(["en", "de"] as const)("FEAT-0991 counts in the alert texts (%s)", (language) => {
    it.each(ROWS[language])("%s", async (key, values, one, several) => {
        await useLocale(language);
        const t = get(_) as (key: string, options: { values: Values }) => string;
        const name = countName(key);

        expect(t(key, { values: { ...values, [name]: 1, shown: "1" } })).toBe(one);
        expect(t(key, { values: { ...values, [name]: 2, shown: "2" } })).toBe(several);
    });

    // BUG-1074: `#` would print 1.234 in German; the figure arrives grouped.
    it.each([
        "botsList.fired",
        "botsList.grid.gridProfit",
        "settings.automation.grid.backtestFundingPaid",
        "settings.automation.grid.backtestFundingReceived",
        "settings.automation.grid.backtestFundingNoCost",
        "dashboard.controlCenter.logUnreadCount",
        "settings.automation.guardHistory",
        "settings.automation.grid.backtestTrail",
        "settings.automation.grid.trailingReach",
    ])("%s prints the grouped figure", async (key) => {
        await useLocale(language);
        const t = get(_) as (key: string, options: { values: Values }) => string;

        const text = t(key, {
            values: { count: 1234, cycles: 1234, shifts: 1234, shown: "1,234", amount: "1", when: "now", lower: "1", upper: "2" },
        });

        expect(text).toContain("1,234");
        expect(text).not.toMatch(/1234|1\.234|\{/);
    });
});

describe("FEAT-0991 refusal texts", () => {
    it.each([
        ["en", en],
        ["de", de],
    ] as const)("name the field in quotes, not in Markdown backticks (%s)", (_language, dictionary) => {
        const withTicks = Object.entries(dictionary.rules.refusal)
            .filter(([, text]) => typeof text === "string" && text.includes("`"))
            .map(([key]) => key);

        // The text is shown as plain text, so a backtick reads as a stray mark.
        expect(withTicks).toEqual([]);
    });
});
