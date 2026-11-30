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

/**
 * FEAT-0807 — the bot lifecycle projection as a pure function of its inputs.
 *
 * The `botsState` store and the Alerts & Bots desk both need the same answer.
 * The desk sits inside the frozen dependency cycle, so importing the store
 * there would pull the store into it (cycle_ratchet.test.ts). This module
 * imports no store and no storage reader: both callers hand their reads in,
 * so it stays a leaf.
 */

import type { RuleDocument } from "../../lib/rules/types";
import { Decimal } from "decimal.js";
import type { readRuleStates } from "./ruleStateStore";
import { localDayKey, openRiskOfRow, type OwnedRowLite } from "./botGuards";
import { deriveBotState, type BotBook, type BotLifeState } from "./botState";

export interface BotProjectionInput {
    bots: readonly RuleDocument[];
    /** The fire-state ledger, read by the caller: see the header. */
    ruleStates: ReturnType<typeof readRuleStates>;
    positions: BotBook["positions"];
    orders: Parameters<typeof openRiskOfRow>[1];
    executingAccount: BotBook["executingAccount"];
    submitting: BotBook["submitting"];
    closing: BotBook["closing"];
    unevaluable: BotBook["unevaluable"];
    awaiting: BotBook["awaiting"];
    bookUnreadable: boolean;
}

function buildBotBook(input: BotProjectionInput): BotBook {
    // One read of the fire-state ledger for every consumer it feeds:
    // `firedCounts`, and the per-bot entry counters below. Parsing the
    // whole blob once per bot per recompute — a projection that ticks
    // with the clock — was the accidental cost this map removes.
    const ruleStates = input.ruleStates;
    const firedCounts = new Map<string, number>();
    const activityByBot = new Map<string, { total: number; today: number }>();
    for (const [ruleId, state] of Object.entries(ruleStates)) {
        firedCounts.set(ruleId, state.fired_count ?? 0);
        const entries = state.bot_entries;
        if (entries === undefined) continue;
        // The same day-rollover `botEntryActivity` answers with: a
        // stored `today` from another day reads as zero here too, so
        // the chip and the lane can never disagree about the day.
        activityByBot.set(ruleId, {
            total: entries.total,
            today: entries.day === localDayKey() ? entries.today : 0,
        });
    }
    // FEAT-0822 — the standing limits' consumption, read per bot from the
    // same durable counter the enforcement lane refuses with and the
    // same resting-stop risk it prices budgets with. The single-truth
    // rule that made the guard decisions pure: both halves read one
    // function, so a chip that says `limit reached` and an engine that
    // refuses can never disagree about whether a limit binds.
    const entriesToday = new Map<string, number>();
    const budgetUsed = new Map<string, Decimal | null>();
    const orders = input.orders;
    for (const bot of input.bots) {
        if (typeof bot.id !== "string") continue;
        entriesToday.set(bot.id, activityByBot.get(bot.id)?.today ?? 0);
        const risks = input.positions
            .filter((p) => p.origin === "bot" && p.botId === bot.id)
            .map((row) => openRiskOfRow(row as OwnedRowLite, orders));
        // `null` (a row whose stop does not answer, or one on the wrong
        // side of its entry) makes the whole budget unmeasurable, never
        // zero: the standing chip treats it as reached, mirroring the
        // lane's fail-closed refusal — unknown risk is never free.
        budgetUsed.set(
            bot.id,
            risks.some((risk) => risk === null)
                ? null
                : risks.reduce<Decimal>(
                      (sum, risk) => sum.plus(risk ?? 0),
                      new Decimal(0),
                  ),
        );
    }
    return {
        executingAccount: input.executingAccount,
        positions: input.positions,
        submitting: input.submitting,
        closing: input.closing,
        unevaluable: input.unevaluable,
        awaiting: input.awaiting,
        firedCounts,
        entriesToday,
        budgetUsed,
    };
}

/** Every bot's state, keyed by bot id. */
export function projectBotStates(
    input: BotProjectionInput,
    now: number,
): Map<string, BotLifeState> {
    const states = new Map<string, BotLifeState>();

    if (input.bookUnreadable) {
        // The book is one of the two inputs, and it could not be read.
        // "Armed" over an unseen book would promise a trader their bot
        // is waiting on positions the app cannot see; "blocked" with a
        // degraded flag is the honest answer (FEAT-0807's degradation).
        for (const bot of input.bots) {
            if (typeof bot.id !== "string") continue;
            states.set(bot.id, { state: "blocked", hasPosition: false });
        }
        return states;
    }

    const book = buildBotBook(input);
    for (const bot of input.bots) {
        // A malformed document without a string id would key a phantom
        // row — and, worse, match a bot-stamped row that carries no
        // botId. The listing readers skip it, and so does the projection.
        if (typeof bot.id !== "string") continue;
        states.set(bot.id, deriveBotState(bot, book, now));
    }
    return states;
}
