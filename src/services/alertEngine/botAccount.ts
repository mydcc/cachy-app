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
 * FEAT-0825 / ADR-0028 — the account a bot executes against.
 *
 * The one place that answers "which account is this bot's?". A `simulate`
 * bot trades the paper account, which is an account of its own and not a mode
 * of an exchange account: there is one paper book, and switching exchange
 * accounts leaves it alone (`accountSession.svelte.ts`, "not cleared").
 *
 * The answer follows from the document's consequence level, never from what
 * is active on screen when the bot fires. That is the whole point of the
 * binding: a bot armed while the paper account was executing must not drift
 * onto whatever account the trader switches to next. A future `send` level
 * (FEAT-0035) adds an explicit, stored exchange account id here — written once
 * when the bot is armed, never re-resolved from `activeAccountId`.
 *
 * Nothing is stored for `simulate`, so the content hash does not move and a
 * template carries no account.
 */

import type { ConsequenceLevel, GridDocument, RuleDocument } from "../../lib/rules/types";

/**
 * The level that makes a rule a bot.
 *
 * Named rather than inlined at each call site because it is the definition of
 * what the bots surface manages, and three literals that happen to agree are
 * not a definition. `send` is deliberately not included: there is no `send`
 * path until FEAT-0035 builds one, gate, risk limits and confirmation
 * included.
 *
 * Moved here from `botStore.ts` (which re-exports it) by FEAT-0825: this
 * module is a leaf on purpose — no runtime import — so the projection and
 * both lanes can resolve a bot's account without joining the rule store's
 * import cycle.
 */
export const BOT_CONSEQUENCE_LEVEL: ConsequenceLevel = "simulate";

/** Whether a stored rule belongs on the bots surface. */
export function isBot(rule: RuleDocument): boolean {
    return rule.action?.consequence_level === BOT_CONSEQUENCE_LEVEL;
}

/** The paper account — the only account a bot can execute against today. */
export const PAPER_ACCOUNT = "paper" as const;

/**
 * ADR-0031 decision 3 — an exchange account a live grid is bound to, by the
 * account's stable id (FEAT-0333). Only a `send` grid ever carries one.
 */
export type LiveBotAccount = `live:${string}`;

/** The live account for an exchange account id. */
export function liveBotAccount(accountId: string): LiveBotAccount {
    return `live:${accountId}`;
}

/**
 * Every account a bot can be bound to: the paper account, or — for a live
 * grid only (ADR-0031) — one exchange account. A rule bot is always bound to
 * paper, so it never sees a live account as its own.
 */
export type BotAccount = typeof PAPER_ACCOUNT | LiveBotAccount;

/**
 * The account this bot executes against, or `null` for a rule that is not a
 * bot (a `notify` alert acts on no account at all).
 */
export function botAccountOf(rule: RuleDocument): BotAccount | null {
    return isBot(rule) ? PAPER_ACCOUNT : null;
}

/**
 * The account bots may execute against right now: the paper account while
 * paper trading is on; otherwise the active exchange account when the caller
 * names it (ADR-0031 — only the live grid runtime does), else none. A rule
 * bot is bound to paper, so a live account never makes it executing.
 */
export function executingBotAccount(
    paperEnabled: boolean,
    liveAccountId: string | null = null,
): BotAccount | null {
    if (paperEnabled) return PAPER_ACCOUNT;
    return liveAccountId ? liveBotAccount(liveAccountId) : null;
}

/**
 * Whether this bot's own account is the one executing. `false` for a
 * non-bot: an alert has no account to be available on.
 */
export function isBotAccountExecuting(
    rule: RuleDocument,
    executing: BotAccount | null,
): boolean {
    const account = botAccountOf(rule);
    return account !== null && account === executing;
}

function accountUnavailableFor(
    account: BotAccount | null,
    executing: BotAccount | null,
): boolean {
    if (executing === null) return true;
    return account !== null && account !== executing;
}

/**
 * The lanes' refusal test: `true` when no account executes at all, or when
 * this bot's own account is not the executing one.
 *
 * Narrower than `!isBotAccountExecuting` on purpose: a non-bot that reaches a
 * lane while an account executes is left to the lane's own
 * `level-not-supported`, the more specific cause. Calling it "paper off"
 * while paper is on would send whoever reads the log after a switch that is
 * not the problem.
 */
export function botAccountUnavailable(
    rule: RuleDocument,
    executing: BotAccount | null,
): boolean {
    return accountUnavailableFor(botAccountOf(rule), executing);
}

/** FEAT-0819 / ADR-0028 — whether a grid is bound to the paper account. */
export function isGridPaperOnly(grid: GridDocument): boolean {
    return grid.consequence_level === BOT_CONSEQUENCE_LEVEL;
}

/** ADR-0031 — whether a grid is a live grid (`send`). */
export function isLiveGrid(grid: GridDocument): boolean {
    return grid.consequence_level === "send";
}

/**
 * The account a grid executes against: paper for a paper grid; for a live
 * grid the exchange account stored beside it (`boundAccountId`, ADR-0031
 * decision 3), or `null` while it is unbound. Never the active account.
 */
export function gridAccountOf(
    grid: GridDocument,
    boundAccountId?: string,
): BotAccount | null {
    if (isGridPaperOnly(grid)) return PAPER_ACCOUNT;
    if (isLiveGrid(grid) && boundAccountId) return liveBotAccount(boundAccountId);
    return null;
}

/** Whether a grid bot's bound account is currently executing. */
export function isGridAccountExecuting(
    grid: GridDocument,
    executing: BotAccount | null,
    boundAccountId?: string,
): boolean {
    const account = gridAccountOf(grid, boundAccountId);
    return account !== null && account === executing;
}

/**
 * FEAT-0819 / ADR-0028 — `true` unless the grid's own account is the
 * executing one: no account executes (paper is off, so ladder and stop-out
 * are frozen with the paper book), the grid is an unbound live grid, or its
 * account disagrees with the executing one. Unlike a rule bot's lane check,
 * a grid without an account is never read as available.
 */
export function gridAccountUnavailable(
    grid: GridDocument,
    executing: BotAccount | null,
    boundAccountId?: string,
): boolean {
    return !isGridAccountExecuting(grid, executing, boundAccountId);
}
