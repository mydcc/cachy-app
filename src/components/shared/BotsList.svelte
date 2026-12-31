<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as
  published by the Free Software Foundation, either version 3 of the
  License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<!--
  FEAT-0808 — the bots half of the positions sidebar, Phase A.

  A bot that is armed and waiting is none of the sidebar's other tabs, so the
  first thing a trader used to learn about it was the position it opened. This
  tab answers the question one step earlier: one row per bot rule, with the
  state FEAT-0807's projection derives, the sentence the trader armed from,
  and — when the bot owns a position — the way back to that position's row.

  A projection, not a source: everything here reads `botsState` and the
  simulated book and writes exactly one field, `enabled` (pause/resume).
  Editing and deletion stay in the control center until FEAT-0811; Phase B
  (waiting bots among the open orders as conditional entries) is deferred with
  FEAT-0810/FEAT-0805.

  The bot row shows no PnL of its own while a position is open. The position
  book is the single source for money; this row links to it, so two rendering
  surfaces can never disagree about what a position is worth.
-->

<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { _, locale } from "../../locales/i18n";
  import type { TranslationKey } from "../../locales/schema";
  import { intlTagFor } from "../../lib/i18n/intlTag";
  import {
    renderConditionClause,
    renderOrderSentence,
    type SentenceTranslator,
  } from "../../lib/rules/ruleSentence";
  import type { GridDocument, GridSide, RuleDocument } from "../../lib/rules/types";
  import LiveGridConfirm from "../alerts/bots/LiveGridConfirm.svelte";
  import RowConfirm from "./RowConfirm.svelte";
  import { logger } from "../../services/logger";
  import type {
    GridActionResult,
    GridStartOptions,
    SeenGridStores,
    StopNotice,
    StoplessPosition,
  } from "../../services/alertEngine/gridRuntime";
  import { riskState } from "../../stores/riskLimits.svelte";
  import type { BotLifeState } from "../../services/alertEngine/botState";
  import type { GridLifeState, GridLifeStatus } from "../../services/alertEngine/gridState";
  import { readBots, setBotEnabled } from "../../services/alertEngine/botStore";
  import { readGrids, readGridStates } from "../../services/alertEngine/gridStore";
  import { readRuleStates } from "../../services/alertEngine/ruleStateStore";
  import {
    alertState,
    closeBotOwnedPositions,
    pauseGridBot,
    resumeGridBot,
    startGridBot,
    disarmGridBot,
    stopGridBot,
  } from "../../stores/alerts.svelte";
  import { readBotGuards, BOT_GUARD_REASON_KEYS } from "../../services/alertEngine/botGuardStore";
  import { gridPlacementHints, gridRefusalKey, gridRefusalText, gridTrendHintKey, gridRiskOffer, type GridRiskOffer } from "./gridRefusalKey";
  import { gridRangeView, type GridRangeView } from "./gridRangeView";
  import { gridFilledInWindow } from "../../lib/calculators/gridLadder";
  import { gridOwnedAmount, gridUnrealizedPnl } from "../../lib/gridPositionShare";
  import { gridRunPnl, type GridRunPnl } from "../../lib/calculators/gridRunPnl";
  import { gridRunFunding, type GridRunFunding } from "../../lib/calculators/gridRunFunding";
  import { botsState } from "../../stores/botsState.svelte";
  import { activeAccount } from "../../stores/settings/activeAccount";
  import {
    PAPER_ACCOUNT,
    isBotAccountExecuting,
    isLiveGrid,
  } from "../../services/alertEngine/botAccount";
  import { gridConfirmationRevision, gridRuntime } from "../../services/alertEngine/gridRuntime";
  import { deriveGridState, type GridBook } from "../../services/alertEngine/gridState";
  import { paperState, type PaperPosition } from "../../stores/paperTrading.svelte";
  import { paperAccountFeed } from "../../services/paperAccountFeed";
  import type { OMSPosition } from "../../services/omsTypes";
  import { parseDecimal } from "../../utils/utils";
  import { formatDecimalDynamic, groupThousands } from "../../lib/i18n/formatDecimal";
  import { Decimal } from "decimal.js";

  interface Props {
    /**
     * FEAT-0808 — switches the sidebar to the Positions tab and highlights
     * the row this bot owns.
     */
    onshowposition?: (positionId: string) => void;
    /**
     * FEAT-0820 — the Positions tab's live priced rows so grid rows display
     * PnL from the single money source without duplicating PnL math.
     */
    pricedPositions?: readonly OMSPosition[];
  }

  let { onshowposition, pricedPositions }: Props = $props();

  /**
   * The projection's clock tick. The sidebar owns it while this tab is
   * mounted — the pattern accountVerification.svelte.ts uses for its own
   * expiries — because `botsState.now` is `$state` the consumer ticks:
   * unticked, `expired` never turns and holding times never advance. One
   * interval per mounted tab, always cleaned up.
   */
  const BOT_CLOCK_TICK_MS = 30_000;

  $effect(() => {
    // The projection answers "as of the last tick", and mount is exactly the
    // moment that answer goes stale — so the first tick lands now, not a
    // full period later; an `expired` that already passed turns on mount.
    botsState.now = Date.now();
    const handle = setInterval(() => {
      botsState.now = Date.now();
    }, BOT_CLOCK_TICK_MS);
    return () => clearInterval(handle);
  });

  /**
   * BUG-0910 — the venue book is not reactive, so live grid rows are read
   * again on a clock, as the bot tab does. Only rows with a live grid listen.
   */
  const LIVE_ROW_TICK_MS = 2_000;
  let liveTick = $state(0);

  let hasLiveGrid = $derived.by(() => {
    void alertState.gridsVersion;
    try {
      return readGrids().some(isLiveGrid);
    } catch {
      return false;
    }
  });

  $effect(() => {
    if (!hasLiveGrid) return;
    const handle = setInterval(() => (liveTick += 1), LIVE_ROW_TICK_MS);
    return () => clearInterval(handle);
  });

  /** One live bot's row. Strings are prebuilt — the template only lays them out. */
  interface BotRow {
    kind: "bot";
    id: string;
    name: string;
    symbol: string;
    life: BotLifeState;
    condition: string;
    order: string;
    timeframe: string;
    createdAtMs: number;
    firedCount: number;
    lastFiredMs: number | null;
    /** The paper position this bot owns, when it owns one. */
    position: PaperPosition | null;
    paused: boolean;
    /**
     * FEAT-0822 — the newest guard event, when one exists: the reason the
     * bot last did nothing, with how often it repeated. The ledger counts
     * repeats per reason, so one row answers "why is it not firing?".
     */
    guard: { reason: string; count: number } | null;
  }

  /**
   * A position whose bot no longer exists. The slot's owner index names a
   * botId the states map has no entry for — the rule was deleted, but the
   * position it opened is still on the book and still needs an owner link.
   * Rendered as what it is, never hidden as an edge case.
   */
  interface LingeringRow {
    kind: "lingering";
    botId: string;
    position: PaperPosition;
  }

  interface GridRow {
    kind: "grid";
    id: string;
    name: string;
    symbol: string;
    side: GridSide;
    /** FEAT-0851 — prices of the run, or a relative grid's percentages before it starts. */
    range: GridRangeView;
    /** FEAT-0872 — steps the run has trailed, of the most it may; null without trailing. */
    trail: { shifts: number; max: number } | null;
    /** FEAT-1052 — positions the venue holds without a stop. */
    stopless: StoplessPosition[];
    /** BUG-1039 — stops the grid changed, or opens nothing new beside. */
    stopNotices: StopNotice[];
    hasStartTrigger: boolean;
    /** FEAT-0876 — a grid stored before every grid had to state its leverage. */
    leverageMissing: boolean;
    /** FEAT-0851 — the sentence for a refused triggered start, while the grid is closed on it. */
    startRefusedReason: string | null;
    /** The trend filter holds back new entries; nothing else on the row says so. */
    trendHint: TranslationKey | null;
    /** BUG-1034 — why the grid places no order. */
    placementHints: string[];
    spacing: "arithmetic" | "geometric";
    levelCount: number;
    filledCount: number;
    restingOrderCount: number;
    life: GridLifeState;
    /** FEAT-0871 — the grid's open positions: one, or a long and a short on a neutral grid. */
    positions: { position: PaperPosition; pnl: Decimal | null }[];
    /** BUG-1037 — a live position's entry price is still to be read. */
    entryDue: boolean;
    /** Unrealised PnL over all of them; null while any is unpriced or none is open. */
    pnl: Decimal | null;
    /** FEAT-0868 — completed cycles and realised result of the current run. */
    runPnl: GridRunPnl | null;
    /** FEAT-0904 — a live run's funding, apart from its PnL. */
    funding: GridRunFunding | null;
    /** No controls: listed only so its funding can be read. */
    readOnly: boolean;
    live: boolean;
  }

  type Row = BotRow | GridRow | LingeringRow;

  const GRID_STATE_RANK: Record<GridLifeStatus, number> = {
    active: 0,
    stopping: 2,
    waiting: 3,
    armed: 3,
    paused: 4,
    account_unavailable: 5,
    closed: 9,
  };

  /**
   * Sort order by state (spec proposal): in position first, then the
   * transient in-flight states, then the rest. A never-fired bot is listed
   * after an active one, and within a state by symbol so the order is stable
   * across renders.
   */
  const STATE_RANK: Record<BotLifeState["state"], number> = {
    in_position: 0,
    submitting: 1,
    closing: 2,
    armed: 3,
    paused: 4,
    // FEAT-0825 — beside `blocked`: both are a bot that cannot act. The list
    // filters these out while a live account is active, so the rank only
    // matters for a row whose account goes away under an open tab.
    account_unavailable: 5,
    blocked: 6,
    limit_reached: 7,
    // FEAT-0823 — a held signal ranks between the limits and a done bot:
    // it is the newest thing an armed bot is doing, and sorting it above
    // `closed` keeps a waiting bot from sinking under its own history.
    awaiting_confirmation: 8,
    closed: 9,
    expired: 10,
  };

  /**
   * The rows, derived over the projection. `botsState.states` is the reactive
   * anchor: the projection re-reads the rule store and the fire ledger on
   * every version bump and rebuilds its Map, so this derived re-reads the
   * documents in step. Reading `botsState.now` here is what makes both
   * `expired` and the holding time move with the tick above, and
   * `guardsVersion` is what keeps the newest guard event (FEAT-0822) from
   * going stale: the ledger it reads is localStorage, not a rune.
   */
  let baseRows = $derived.by<Row[]>(() => {
    const states = botsState.states;
    const degraded = botsState.degraded;
    const positions = paperState.positions;
    void alertState.guardsVersion;

    // The rule store is the input that could not be read (FEAT-0542's
    // refusal): nothing can be listed, and the notice below says so. The
    // unreadable-store path is the store's own answer, checked before the
    // documents are read; the catch guards only the race where another tab
    // corrupts the store between the two reads.
    if (degraded.rules) return [];

    // FEAT-0825 / ADR-0028 — only the executing account's bots are listed,
    // decided per bot through the binding (a future `send` bot on an
    // exchange account sorts itself correctly). While a live account is
    // active no bot account executes, so the paper bots and the paper
    // positions they own stay off this list: simulated money beside a live
    // account is the mixing the item forbids. The notice below says how many
    // are hidden and how to see them.
    const executing = botsState.executingAccount;
    let bots: RuleDocument[];
    try {
      bots = readBots();
    } catch {
      return [];
    }

    const fired = readRuleStates();

    const botRows: BotRow[] = [];
    for (const bot of bots) {
      // A document without a string id would key a phantom row; the
      // projection skips it and so does the surface that renders it.
      if (typeof bot.id !== "string") continue;
      if (!isBotAccountExecuting(bot, executing)) continue;
      const life = states.get(bot.id);
      if (!life) continue;

      // The same ownership join the projection uses for `hasPosition`:
      // the book's own stamp (FEAT-0806), never the slot arithmetic — so
      // the chip and the position facts on one row cannot disagree. A
      // second bot on the same (symbol, side) finds no row of its own and
      // stays armed with no link: the index names the opener, and that is
      // the truth this row renders.
      const position =
        positions.find((p) => p.origin === "bot" && p.botId === bot.id) ?? null;

      botRows.push({
        kind: "bot",
        id: bot.id,
        name: bot.name,
        symbol: bot.symbol,
        life,
        condition: conditionOf(bot),
        order: orderOf(bot),
        timeframe: bot.trigger_timeframe,
        createdAtMs: bot.provenance.created_at_ms,
        firedCount: fired[bot.id]?.fired_count ?? 0,
        lastFiredMs: fired[bot.id]?.last_fired_anchor_ms ?? null,
        position,
        paused: bot.enabled === false,
        // FEAT-0822 — newest first is the ledger's own order; one row per
        // reason, counted while it repeats. The version counter below is
        // what makes this read fresh: the ledger itself is localStorage.
        guard: readBotGuards(bot.id)[0] ?? null,
      });
    }

    // The lingering rows: positions the book stamps as bot-owned whose bot
    // the states map has no entry for. The states map above was keyed off
    // the same rule read, so "no entry" is settled, not racy.
    let storedGrids: GridDocument[] = [];
    if (!botsState.gridDegraded.grids) {
      try {
        storedGrids = readGrids();
      } catch {
        storedGrids = [];
      }
    }

    const ownedIds = new Set([
      ...botRows.map((row) => row.id),
      ...storedGrids.map((g) => g.id),
    ]);
    const lingering: LingeringRow[] = [];
    // The lingering rows live on the paper book, so they follow the paper
    // account: listed only while it executes.
    const paperExecuting = executing === PAPER_ACCOUNT;
    for (const position of paperExecuting ? positions : []) {
      if (position.origin !== "bot" || position.botId === undefined) continue;
      if (ownedIds.has(position.botId)) continue;
      lingering.push({ kind: "lingering", botId: position.botId, position });
    }

    botRows.sort((a, b) => {
      const rank = STATE_RANK[a.life.state] - STATE_RANK[b.life.state];
      if (rank !== 0) return rank;
      const symbol = a.symbol.localeCompare(b.symbol);
      if (symbol !== 0) return symbol;
      return a.name.localeCompare(b.name);
    });
    lingering.sort((a, b) => a.position.symbol.localeCompare(b.position.symbol));

    return [...botRows, ...lingering];
  });

  /**
   * The grid rows, apart from the rest: only they are read again on the live
   * beat.
   */
  let gridRowList = $derived.by<GridRow[]>(() => {
    const positions = paperState.positions;
    if (botsState.degraded.rules) return [];
    const executing = botsState.executingAccount;
    const gridStates = botsState.gridStates;
    let storedGrids: GridDocument[] = [];
    let runtimeRecords: ReturnType<typeof readGridStates> = {};
    let seenStores: SeenGridStores | undefined;
    if (!botsState.gridDegraded.grids) {
      try {
        storedGrids = readGrids();
        runtimeRecords = readGridStates();
        seenStores = { grids: storedGrids, states: runtimeRecords };
      } catch {
        storedGrids = [];
      }
    }

    // BUG-0910: a live grid is the venue's, never the paper book's.
    if (hasLiveGrid) void liveTick;
    const venueBook = hasLiveGrid ? gridRuntime.liveBook(seenStores) : null;
    const noVenueBook: GridBook = { executingAccount: null, positions: [], orders: [], bookUnreadable: false };

    const gridRows: GridRow[] = [];
    for (const grid of storedGrids) {
      if (typeof grid.id !== "string") continue;
      const live = isLiveGrid(grid);
      const seen = { grid, record: runtimeRecords[grid.id] };
      const venue = live ? (venueBook ?? noVenueBook) : null;
      const life = venue ? deriveGridState(grid, runtimeRecords[grid.id], venue) : gridStates.get(grid.id);
      if (!life) continue;
      // FEAT-0871: a neutral grid can hold a long and a short position at once.
      const ownedPositions = (venue?.positions ?? positions).filter(
        (p) => p.origin === "bot" && p.botId === grid.id && parseDecimal(p.amount).gt(0),
      );
      const restingOrderCount = (venue?.orders ?? paperState.orders).filter(
        (o) => o.origin === "bot" && o.botId === grid.id && o.planGroupId === undefined,
      ).length;
      // When paper trading is off, closed grids stay out of the unavailable view;
      // non-closed grids render their `account_unavailable` row per FEAT-0819 AC 17.
      // FEAT-0904: an ended live run of the active account with funding stays,
      // to read its figure.
      // A live one the venue still shows exposure for keeps its stop.
      const readOnly =
        executing !== PAPER_ACCOUNT &&
        life.status === "closed" &&
        !(live && (ownedPositions.length > 0 || restingOrderCount > 0));
      if (
        readOnly &&
        !(
          live &&
          runtimeRecords[grid.id]?.liveAccountId === activeAccount()?.id &&
          Object.keys(runtimeRecords[grid.id]?.funding ?? {}).length > 0
        )
      ) {
        continue;
      }
      const openSlotsCount = runtimeRecords[grid.id]?.openSlots?.length ?? 0;
      const trailShifts = runtimeRecords[grid.id]?.trailShifts ?? 0;
      // FEAT-0872: once trailed, the closes of levels left behind are not the
      // window's, so only the window's open slots count.
      const filledCount = Math.min(
        grid.level_count,
        trailShifts > 0
          ? gridFilledInWindow(
              grid.side,
              grid.level_count,
              trailShifts,
              runtimeRecords[grid.id]?.openSlots ?? [],
            )
          : Math.max(openSlotsCount, life.counterOrderCount),
      );
      const trendHint = gridTrendHintKey(grid.trend_filter !== undefined, runtimeRecords[grid.id], life.status);
      gridRows.push({
        kind: "grid",
        id: grid.id,
        name: grid.name,
        symbol: grid.symbol,
        side: grid.side,
        range: gridRangeView(
          grid,
          runtimeRecords[grid.id]?.rangeAnchor,
          runtimeRecords[grid.id]?.trailShifts,
        ),
        trail: grid.trailing
          ? { shifts: runtimeRecords[grid.id]?.trailShifts ?? 0, max: grid.trailing.max_shifts }
          : null,
        hasStartTrigger: grid.start_trigger !== undefined,
        leverageMissing: grid.leverage === undefined,
        startRefusedReason:
          life.status === "closed" && runtimeRecords[grid.id]?.stopReason === "start_refused"
            ? gridRefusalText(
                $_,
                {
                  reason: runtimeRecords[grid.id]?.startRefusedReason ?? "",
                  refusal: runtimeRecords[grid.id]?.placementRefused,
                },
                live,
              )
            : null,
        trendHint,
        placementHints: gridPlacementHints($_, {
          status: life.status,
          live,
          record: runtimeRecords[grid.id],
          resting: restingOrderCount,
          killSwitch: riskState.isKillSwitchEngaged,
          held: trendHint !== null || grid.leverage === undefined,
          pending: pendingGridIds.has(grid.id),
        }),
        spacing: grid.spacing,
        levelCount: grid.level_count,
        filledCount,
        restingOrderCount,
        life,
        positions: ownedPositions.map((position) => ({ position, pnl: null })),
        entryDue: live && venueBook?.owed === true,
        stopless: live ? gridRuntime.stoplessPositions(grid.id, seen) : [],
        stopNotices: live ? gridRuntime.stopNotices(grid.id, seen) : [],
        pnl: null,
        runPnl: runPnlOf(grid, runtimeRecords[grid.id]),
        // A frozen row is not sampled either: its figure stands still.
        funding: gridRunFunding(
          runtimeRecords[grid.id]?.funding,
          life.status === "closed" ? "ended" : life.status === "account_unavailable" ? "frozen" : "running",
        ),
        readOnly,
        live,
      });
    }

    gridRows.sort((a, b) => {
      const rank = GRID_STATE_RANK[a.life.status] - GRID_STATE_RANK[b.life.status];
      if (rank !== 0) return rank;
      const symbol = a.symbol.localeCompare(b.symbol);
      if (symbol !== 0) return symbol;
      return a.name.localeCompare(b.name);
    });
    return gridRows;
  });

  /**
   * Price ticks only overlay grid PnL. The static rows above keep their store
   * reads and guard-ledger parsing off this hot path.
   */
  /**
   * FEAT-0868 — null until the run has a fill, so an idle grid shows no
   * zeroes it never earned. Fills change on fills, not on ticks.
   */
  function runPnlOf(
    grid: GridDocument,
    record: ReturnType<typeof readGridStates>[string] | undefined,
  ): GridRunPnl | null {
    if (record?.startedAt === undefined && record?.startedAfterFillId === undefined) return null;
    const pnl = gridRunPnl(grid.id, paperState.fills, {
      startedAt: record.startedAt,
      startedAfterFillId: record.startedAfterFillId,
    });
    return pnl.cycles === 0 && pnl.realized.isZero() ? null : pnl;
  }

  let rows = $derived.by<Row[]>(() => {
    const allRows: Row[] = [...gridRowList, ...baseRows];
    if (botsState.executingAccount !== PAPER_ACCOUNT) return allRows;
    const pricedById = new Map(
      (pricedPositions ?? []).map((position) => [position.positionId, position]),
    );
    const feedById = new Map(
      (pricedPositions === undefined ? (paperAccountFeed()?.positions() ?? []) : []).map(
        (position) => [position.positionId, position],
      ),
    );
    return allRows.map((row) => {
      if (row.kind !== "grid" || row.positions.length === 0) return row;
      const priced = row.positions.map(({ position }) => {
        const omsMatch = pricedById.get(position.positionId);
        const pnl = omsMatch
          ? omsMatch.unpriced
            ? null
            : gridUnrealizedPnl(position, omsMatch.markPrice)
          : gridUnrealizedPnl(position, parseDecimal(feedById.get(position.positionId)?.markPrice));
        return { position, pnl };
      });
      const pnl = priced.every((entry) => entry.pnl !== null)
        ? priced.reduce((sum, entry) => sum.plus(entry.pnl!), new Decimal(0))
        : null;
      return { ...row, positions: priced, pnl };
    });
  });

  /** Nothing can be listed while the rule store refuses to be read. */
  let rulesRefused = $derived(botsState.degraded.rules);
  /** Every bot reads blocked while the book cannot be read (FEAT-0807). */
  let bookUnreadable = $derived(botsState.degraded.book);

  /**
   * FEAT-0825 / ADR-0028 — how many bots this list hides because their
   * account is not the executing one, counted through the same per-bot
   * binding the rows use, so the notice and the list can never disagree.
   */
  let hiddenBotCount = $derived.by(() => {
    const states = botsState.states;
    if (botsState.degraded.rules) return 0;
    const executing = botsState.executingAccount;
    try {
      return readBots().filter(
        (bot) =>
          typeof bot.id === "string" &&
          states.has(bot.id) &&
          !isBotAccountExecuting(bot, executing),
      ).length;
    } catch {
      return 0;
    }
  });

  /**
   * FEAT-0825 review — the open positions of deleted bots this list hides
   * too. They are not bots, so the count above misses them; without this a
   * fleet of zero bots with one orphaned paper position read "No bots yet"
   * and the position vanished without a word. Same join as the lingering
   * rows: bot-stamped, owner not in the projection.
   */
  let hiddenLingeringCount = $derived.by(() => {
    if (botsState.executingAccount === PAPER_ACCOUNT) return 0;
    const states = botsState.states;
    const gridStates = botsState.gridStates;
    return paperState.positions.filter(
      (p) =>
        p.origin === "bot" &&
        p.botId !== undefined &&
        !states.has(p.botId) &&
        !gridStates.has(p.botId),
    ).length;
  });

  /** Locale-aware timestamps: `Intl` follows the app language, not the OS. */
  function formatAt(ms: number): string {
    void $locale;
    return new Date(ms).toLocaleString(intlTagFor($locale));
  }

  /** Holding time at minute granularity — display math, not money (ADR-0021). */
  function holdingTime(openedAt: number): string {
    void botsState.now;
    const minutes = Math.max(0, Math.floor((botsState.now - openedAt) / 60_000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    return `${minutes}m`;
  }

  function conditionOf(bot: RuleDocument): string {
    void $locale;
    return renderConditionClause(bot, translator());
  }

  function orderOf(bot: RuleDocument): string {
    void $locale;
    return renderOrderSentence(bot, translator());
  }

  function translator(): SentenceTranslator {
    // Cast at the boundary the way the control center's BotsTab does: the
    // renderer composes its keys from fragments, so they are strings by
    // construction, and `schema.d.ts` can only check a literal.
    return (key, values) => $_(key as TranslationKey, { values: values || {} });
  }

  /**
   * Pause/resume — the only write this surface makes. `enabled` is outside
   * the content hash, so nothing a journal entry recorded moves, and the
   * bump is what makes this row and the control center re-read the store.
   */
  function togglePaused(row: BotRow): void {
    setBotEnabled(row.id, row.paused ? true : false);
    alertState.rulesVersion += 1;
  }

  const STATE_KEY: Record<BotLifeState["state"], TranslationKey> = {
    armed: "botsList.state.armed",
    submitting: "botsList.state.submitting",
    in_position: "botsList.state.in_position",
    closing: "botsList.state.closing",
    closed: "botsList.state.closed",
    paused: "botsList.state.paused",
    account_unavailable: "botsList.state.account_unavailable",
    blocked: "botsList.state.blocked",
    expired: "botsList.state.expired",
    limit_reached: "botsList.state.limit_reached",
    awaiting_confirmation: "botsList.state.awaiting_confirmation",
  };

  /**
   * FEAT-0822 — the guard reasons, in this row's register. The toast keys
   * say who fired and what it refused to place; a row already names the bot,
   * so these say only the bound itself. Shared from the ledger's own module
   * so every surface renders one vocabulary.
   */
  const GUARD_REASON_KEYS = BOT_GUARD_REASON_KEYS;

  function stateLabel(state: BotLifeState["state"]): string {
    return $_(STATE_KEY[state]);
  }

  function guardLabel(reason: string): string {
    const key = GUARD_REASON_KEYS[reason];
    return key === undefined ? reason : $_(key);
  }

  /**
   * FEAT-0822 — the kill switch's confirmation state: the bot whose owned
   * positions the trader was asked about, or null when nobody is asked.
   */
  let killArmedId = $state<string | null>(null);

  /**
   * The kill switch, per row. Entries stop the moment it is clicked — the
   * same one-field write the pause makes, so there is one mechanism and no
   * second truth to drift — and the owned positions are the part that asks
   * first: one confirmation names what will close, and cancelling keeps
   * them open without re-arming the bot. A bot that owns nothing is simply
   * stopped, which is the honest whole of what was asked.
   */
  function killBot(row: BotRow): void {
    setBotEnabled(row.id, false);
    alertState.rulesVersion += 1;
    killArmedId = row.life.hasPosition ? row.id : null;
  }

  async function confirmKill(row: BotRow): Promise<void> {
    killArmedId = null;
    // Only the rows this bot owns, through the same close lane its exits
    // take — the gate, `reduceOnly` and attribution are the lane's, and a
    // refusal on one row costs that row alone, not the rest.
    await closeBotOwnedPositions(row.id);
  }

  function cancelKill(): void {
    killArmedId = null;
  }

  const GRID_STATE_KEY: Record<GridLifeStatus, TranslationKey> = {
    armed: "botsList.state.armed",
    waiting: "botsList.state.waiting",
    active: "botsList.state.active",
    paused: "botsList.state.paused",
    stopping: "botsList.state.stopping",
    closed: "botsList.state.closed",
    account_unavailable: "botsList.state.account_unavailable",
  };

  function gridStateLabel(status: GridLifeStatus): string {
    return $_(GRID_STATE_KEY[status]);
  }

  let stopConfirmGridId = $state<string | null>(null);
  let stopTrigger: HTMLButtonElement | null = null;
  let gridErrorById = $state<Record<string, string>>({});
  const pendingGridIds = new SvelteSet<string>();

  /** FEAT-0874/0876 — the risks a refused start or resume named, which the trader may accept. */
  let gridRiskOfferById = $state<Record<string, GridRiskOffer<GridLifeStatus>>>({});

  async function handleStartGrid(row: GridRow, offer?: GridRiskOffer): Promise<void> {
    if (pendingGridIds.has(row.id)) return;
    pendingGridIds.add(row.id);
    delete gridErrorById[row.id];
    delete gridRiskOfferById[row.id];
    try {
      const res = offer
        ? await startGridBot(row.id, { confirmLiquidationRisk: true, acceptedRisks: offer.risks })
        : await startGridBot(row.id);
      if (!res.ok) {
        gridErrorById[row.id] = gridRefusalText($_, res, row.live);
        const next = gridRiskOffer(res.reason, "start", row.life.status);
        if (next !== null) gridRiskOfferById[row.id] = next;
      }
    } finally {
      pendingGridIds.delete(row.id);
    }
  }

  async function handleDisarmGrid(row: GridRow): Promise<void> {
    if (pendingGridIds.has(row.id)) return;
    pendingGridIds.add(row.id);
    delete gridErrorById[row.id];
    try {
      const res = await disarmGridBot(row.id);
      if (!res.ok) {
        gridErrorById[row.id] = gridRefusalText($_, res, row.live);
      }
    } finally {
      pendingGridIds.delete(row.id);
    }
  }

  async function handleTogglePauseGrid(row: GridRow, offer?: GridRiskOffer): Promise<void> {
    if (pendingGridIds.has(row.id)) return;
    pendingGridIds.add(row.id);
    delete gridErrorById[row.id];
    delete gridRiskOfferById[row.id];
    const resuming = row.life.status === "paused";
    try {
      // FEAT-0876: a resume passes the liquidation gate of a start.
      const res = !resuming
        ? await pauseGridBot(row.id)
        : offer
          ? await resumeGridBot(row.id, { confirmLiquidationRisk: true, acceptedRisks: offer.risks })
          : await resumeGridBot(row.id);
      alertState.gridsVersion += 1;
      if (!res.ok) {
        gridErrorById[row.id] = gridRefusalText($_, res, row.live);
        const next = resuming ? gridRiskOffer(res.reason, "resume", row.life.status) : null;
        if (next !== null) gridRiskOfferById[row.id] = next;
      }
    } finally {
      pendingGridIds.delete(row.id);
    }
  }

  // A confirmation asked on a readable row is not offered again later.
  $effect(() => {
    const asked = gridRowList.find((row) => row.id === stopConfirmGridId);
    if (asked?.life.status === "account_unavailable") stopConfirmGridId = null;
  });

  /**
   * BUG-0975 — a live resume waiting for its answer, for the one account it
   * names. A start stays with the desk.
   */
  let liveResume = $state<{
    grid: GridDocument;
    accountId: string;
    accountName: string;
    /** The grid as asked about; an edit withdraws the question. */
    revision: string;
    answered: boolean;
    /** FEAT-0876 — risks the row already offered, accepted before this question. */
    offer: GridRiskOffer<GridLifeStatus> | null;
    trigger: HTMLButtonElement;
  } | null>(null);
  let runningResumeId = $state<string | null>(null);

  type LiveAccount = NonNullable<ReturnType<typeof activeAccount>>;

  function currentLiveAccount(): LiveAccount | null {
    if (paperState.enabled || !riskState.liveGridsEnabled) return null;
    const account = activeAccount();
    return account?.exchange === "bitunix" ? account : null;
  }

  function readBoundAccount(
    gridId: string,
  ): { ok: true; account: LiveAccount | null } | { ok: false } {
    const base = currentLiveAccount();
    if (!base) return { ok: true, account: null };
    let bound: string | undefined;
    try {
      bound = readGridStates()[gridId]?.liveAccountId;
    } catch {
      return { ok: false };
    }
    return { ok: true, account: bound === undefined || bound === base.id ? base : null };
  }

  function readStoredGrid(
    gridId: string,
  ): { ok: true; grid: GridDocument | undefined } | { ok: false } {
    try {
      return { ok: true, grid: readGrids().find((grid) => grid.id === gridId) };
    } catch {
      return { ok: false };
    }
  }

  function revisionOf(grid: GridDocument): string {
    return gridConfirmationRevision(grid);
  }

  function askResume(
    row: GridRow,
    trigger: HTMLButtonElement,
    offer?: GridRiskOffer<GridLifeStatus>,
  ): void {
    if (runningResumeId !== null) return;
    delete gridErrorById[row.id];
    delete gridRiskOfferById[row.id];
    stopConfirmGridId = null;
    liveResume = null;
    const storedRead = readStoredGrid(row.id);
    const boundRead = readBoundAccount(row.id);
    if (!storedRead.ok || !boundRead.ok) {
      gridErrorById[row.id] = $_(gridRefusalKey("state-unreadable", true));
      return;
    }
    const grid = storedRead.grid;
    const account = boundRead.account;
    if (!grid || !account) {
      const reason = riskState.liveGridsEnabled ? "account_unavailable" : "live-not-ready:live-grids-off";
      gridErrorById[row.id] = $_(gridRefusalKey(reason, true));
      return;
    }
    let revision: string;
    try {
      revision = revisionOf(grid);
    } catch {
      gridErrorById[row.id] = $_(gridRefusalKey("state-unreadable", true));
      return;
    }
    liveResume = {
      grid,
      accountId: account.id,
      accountName: account.name,
      revision,
      answered: false,
      offer: offer ?? null,
      trigger,
    };
  }

  async function runResumeAsked(options?: GridStartOptions): Promise<GridActionResult> {
    const asked = liveResume;
    if (!asked) return { ok: false, reason: "account_unavailable" };
    const id = asked.grid.id;
    const bound = readBoundAccount(id);
    if (!bound.ok) return { ok: false, reason: "state-unreadable" };
    if (bound.account?.id !== asked.accountId) {
      return { ok: false, reason: "account_unavailable" };
    }
    const storedRead = readStoredGrid(id);
    if (!storedRead.ok) return { ok: false, reason: "state-unreadable" };
    let current: string | null = null;
    if (storedRead.grid !== undefined) {
      try {
        current = revisionOf(storedRead.grid);
      } catch {
        current = null;
      }
    }
    if (current === null || current !== asked.revision) {
      return { ok: false, reason: "grid-changed" };
    }
    asked.answered = true;
    runningResumeId = id;
    pendingGridIds.add(id);
    try {
      // FEAT-0876: an offer accepted on the row carries into the first confirm.
      const accepted =
        options ??
        (asked.offer
          ? { confirmLiquidationRisk: true, acceptedRisks: asked.offer.risks }
          : undefined);
      // BUG-0976: the runtime holds the run to the account and grid named here.
      const res = await resumeGridBot(id, {
        ...accepted,
        expectedAccountId: asked.accountId,
        expectedGridRevision: asked.revision,
      });
      // The question was withdrawn, or the grid changed while it ran: the row says what happened.
      let changed = true;
      const after = readStoredGrid(id);
      if (after.ok && after.grid !== undefined) {
        try {
          changed = revisionOf(after.grid) !== asked.revision;
        } catch {
          changed = true;
        }
      }
      if (!res.ok && (liveResume !== asked || changed)) {
        gridErrorById[id] = gridRefusalText($_, res, true);
        const next = gridRiskOffer<GridLifeStatus>(res.reason, "resume", "paused");
        if (next !== null) gridRiskOfferById[id] = next;
      }
      return res;
    } finally {
      runningResumeId = null;
      pendingGridIds.delete(id);
      alertState.gridsVersion += 1;
    }
  }

  function closeResume(): void {
    const asked = liveResume;
    liveResume = null;
    if (stopConfirmGridId !== null) return;
    if (asked?.trigger.isConnected) asked.trigger.focus();
  }

  let executingId = $derived(
    paperState.enabled || !riskState.liveGridsEnabled ? null : (activeAccount()?.id ?? null),
  );
  $effect(() => {
    void executingId;
    liveResume = null;
  });

  $effect(() => {
    const asked = liveResume;
    if (!asked || runningResumeId === asked.grid.id) return;
    void alertState.gridsVersion;
    const storedRead = readStoredGrid(asked.grid.id);
    if (!storedRead.ok) {
      if (!asked.answered) {
        liveResume = null;
        gridErrorById[asked.grid.id] = $_(gridRefusalKey("state-unreadable", true));
      }
      return;
    }
    let edited = storedRead.grid === undefined;
    if (storedRead.grid !== undefined) {
      try {
        edited = revisionOf(storedRead.grid) !== asked.revision;
      } catch {
        edited = true;
      }
    }
    // An edit changes what the button would do: an unanswered question closes,
    // a pressed one stays to show its answer.
    if (edited) {
      if (!asked.answered) liveResume = null;
      return;
    }
    if (!asked.answered) {
      const status = gridRowList.find((row) => row.id === asked.grid.id)?.life.status;
      if (status !== "paused") liveResume = null;
    }
  });

  function requestStopGrid(row: GridRow, trigger: HTMLButtonElement): void {
    stopTrigger = trigger;
    delete gridErrorById[row.id];
    if (runningResumeId === null) liveResume = null;
    stopConfirmGridId = row.id;
  }

  async function confirmStopGrid(row: GridRow): Promise<void> {
    if (pendingGridIds.has(row.id)) return;
    pendingGridIds.add(row.id);
    stopConfirmGridId = null;
    try {
      const res = await stopGridBot(row.id);
      alertState.gridsVersion += 1;
      if (!res.ok) {
        gridErrorById[row.id] = gridRefusalText($_, res, row.live);
      }
    } finally {
      pendingGridIds.delete(row.id);
    }
  }

  /** FEAT-1052 — the position "Close now" is being asked about. */
  let closeAsked: {
    gridId: string;
    side: "long" | "short";
    positionId: string;
    /** As named when asked: the question must not change under the trader. */
    accountName: string;
  } | null = $state(null);
  let closeTrigger: HTMLButtonElement | null = null;

  function askClose(gridId: string, side: "long" | "short", positionId: string, trigger: HTMLButtonElement): void {
    if (pendingGridIds.has(gridId)) return;
    closeTrigger = trigger;
    delete gridErrorById[gridId];
    closeAsked = { gridId, side, positionId, accountName: activeAccount()?.name ?? "" };
  }

  // The question stands only while its position is still shown as unprotected.
  $effect(() => {
    const asked = closeAsked;
    if (asked === null) return;
    const open = gridRowList.find((row) => row.id === asked.gridId)?.stopless;
    if (!open?.some((entry) => entry.side === asked.side && entry.positionId === asked.positionId)) {
      closeAsked = null;
    }
  });

  function cancelClose(): void {
    closeAsked = null;
    closeTrigger?.focus();
  }

  /**
   * Only a close that may not have gone out sends the trader to the exchange:
   * after "a stop rests now" that would close a protected position. One that
   * went out and still settles says so itself (`position-remaining`).
   */
  const CLOSE_BY_HAND = new Set([
    "stopless-close:unread",
    "cancel-failed",
    "close-refused",
    "book-unreadable",
    "internal-error",
  ]);
  /** BUG-1039 — why the grid holds back beside a stop; a changed one has its own text. */
  const STOP_NOTICE_KEYS = {
    "kept-last": "botsList.grid.stopKeptLast",
    unjudged: "botsList.grid.stopUnjudged",
    passed: "botsList.grid.stopPassed",
    unread: "botsList.grid.stopUnread",
    "take-profit-lost": "botsList.grid.stopTakeProfitLost",
  } as const satisfies Record<Exclude<StopNotice["kind"], "changed">, TranslationKey>;
  function stopNoticeText(notice: StopNotice, symbol: string): string {
    const values = { side: notice.side.toUpperCase(), symbol };
    if (notice.kind !== "changed") return $_(STOP_NOTICE_KEYS[notice.kind], { values });
    const to = formatDecimalDynamic(notice.to, 4);
    if (notice.from === null) return $_("botsList.grid.stopRestored", { values: { ...values, to } });
    return $_("botsList.grid.stopChanged", { values: { ...values, from: formatDecimalDynamic(notice.from, 4), to } });
  }

  function showCloseFailure(gridId: string, reason: string): void {
    const said = $_(gridRefusalKey(reason, true));
    gridErrorById[gridId] = CLOSE_BY_HAND.has(reason) ? `${said} ${$_("botsList.grid.closeByHand")}` : said;
  }

  async function confirmClose(): Promise<void> {
    const asked = closeAsked;
    closeAsked = null;
    if (asked === null || pendingGridIds.has(asked.gridId)) return;
    pendingGridIds.add(asked.gridId);
    try {
      const res = await gridRuntime.closeStopless(asked.gridId, asked.side, asked.positionId);
      alertState.gridsVersion += 1;
      if (!res.ok) showCloseFailure(asked.gridId, res.reason);
    } catch (e) {
      logger.error("alerts", `[BotsList] Close of grid ${asked.gridId} failed`, e);
      showCloseFailure(asked.gridId, "internal-error");
    } finally {
      pendingGridIds.delete(asked.gridId);
    }
  }

  function cancelStopGrid(): void {
    stopConfirmGridId = null;
    stopTrigger?.focus();
  }
</script>

<!-- FEAT-0982: where focus goes when a confirmed question takes its row along. -->
<div
  class="relative p-2 overflow-y-auto max-h-[500px] scrollbar-thin"
  data-testid="bots-list"
  data-focus-home
>
  {#if rulesRefused}
    <!-- The rule store refused to parse (FEAT-0542): a refusal, not a crash —
         the same duty the control center's Manage tab holds. -->
    <p
      class="text-xs text-[var(--danger-ink)] p-2 text-center"
      role="alert"
      data-testid="bots-rules-refusal"
    >
      {$_("botsList.rulesUnreadable")}
    </p>
  {:else if (hiddenBotCount > 0 || hiddenLingeringCount > 0) && rows.length === 0}
    {#if bookUnreadable}
      <!-- An unreadable book leaves paper trading off by its safe default
           (`paperState.load`), so this branch is where that case lands. The
           book is the cause; it is named first. -->
      <p
        class="text-xs text-[var(--warning-ink)] p-2 text-center"
        role="status"
        data-testid="bots-book-degraded"
      >
        {$_("botsList.bookUnreadable")}
      </p>
    {/if}
    <!-- FEAT-0825 — the account switch made visible, never a filter to
         discover: the bots exist, they are not trading, and this says where
         they are. -->
    <p
      class="text-xs text-[var(--warning-ink)] p-2 text-center"
      role="status"
      data-testid="bots-account-inactive"
    >
      {$_("botsList.accountInactive", { values: { count: hiddenBotCount } })}
      {#if hiddenLingeringCount > 0}
        {$_("botsList.accountInactiveLingering", { values: { count: hiddenLingeringCount } })}
      {/if}
    </p>
  {:else if rows.length === 0}
    <div
      class="text-xs text-[var(--text-secondary)] text-center p-4"
      data-testid="bots-empty"
    >
      {$_("botsList.empty")}
    </div>
  {:else}
    {#if bookUnreadable}
      <!-- The book is one of the projection's two inputs. "Armed" over a
           book the app cannot see would promise a trader their bot is
           waiting on positions that may exist; the notice names the input
           that failed (FEAT-0807's degradation), in this surface's words. -->
      <p
        class="text-xs text-[var(--warning-ink)] p-2 text-center"
        role="status"
        data-testid="bots-book-degraded"
      >
        {$_("botsList.bookUnreadable")}
      </p>
    {/if}
    {#if hiddenBotCount > 0 || hiddenLingeringCount > 0}
      <p
        class="text-xs text-[var(--warning-ink)] p-2 text-center"
        role="status"
        data-testid="bots-account-inactive"
      >
        {$_("botsList.accountInactive", { values: { count: hiddenBotCount } })}
        {#if hiddenLingeringCount > 0}
          {$_("botsList.accountInactiveLingering", { values: { count: hiddenLingeringCount } })}
        {/if}
      </p>
    {/if}
    <ul class="flex flex-col gap-2">
      {#each rows as row (row.kind === "bot" ? row.id : row.kind === "grid" ? `grid:${row.id}` : `lingering:${row.position.positionId}`)}
        {#if row.kind === "grid"}
          <li
            class="bg-[var(--bg-primary)] rounded-lg border border-[var(--border-color)] p-2 flex flex-col gap-1"
            data-testid="grid-row-{row.id}"
            data-grid-id={row.id}
          >
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="px-1 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-accent-paired">
                  {$_("botsList.grid.badge")}
                </span>
                <span class="font-bold text-sm text-[var(--text-primary)] truncate">
                  {row.name}
                </span>
                <span
                  class="text-[9px] px-1 py-0.5 rounded font-bold uppercase tracking-wider border"
                  class:border-[var(--warning-color)]={row.live}
                  class:border-[var(--border-color)]={!row.live}
                  data-testid="grid-mode-{row.id}"
                >
                  {$_(row.live ? "botsList.grid.mode.live" : "botsList.grid.mode.paper")}
                </span>
                <span class="text-xs text-[var(--text-secondary)]">
                  {row.symbol}
                  {row.side === "long" ? $_("botsList.grid.sideLong") : row.side === "short" ? $_("botsList.grid.sideShort") : $_("botsList.grid.sideNeutral")}
                </span>
                <span
                  class="text-[9px] px-1 py-0.5 rounded font-bold uppercase tracking-wider border border-[var(--border-color)]"
                  class:bg-success-paired={row.life.status === "active"}
                  class:bg-warning-paired={row.life.status === "stopping"}
                  class:bg-accent-paired={row.life.status === "armed" || row.life.status === "waiting"}
                  class:bg-danger-paired={row.life.status === "account_unavailable"}
                  class:bg-[var(--bg-secondary)]={row.life.status === "paused" || row.life.status === "closed"}
                  data-testid="bot-state-chip"
                >
                  {gridStateLabel(row.life.status)}
                </span>
              </div>

              {#if row.life.status !== "account_unavailable" && !row.readOnly}
                <div class="flex items-center gap-1">
                  {#if !row.live && (row.life.status === "armed" || row.life.status === "closed")}
                    <!-- A live start needs the control centre's confirmation. -->
                    <button
                      type="button"
                      class="py-1 px-2 text-[10px] bg-accent-paired hover-bg-accent-paired rounded transition-colors"
                      data-testid="grid-start"
                      aria-label={row.hasStartTrigger
                        ? $_("botsList.grid.armNamed", { values: { name: row.name } })
                        : $_("botsList.grid.startNamed", { values: { name: row.name } })}
                      onclick={() => void handleStartGrid(row)}
                      disabled={pendingGridIds.has(row.id)}
                    >
                      {row.hasStartTrigger ? $_("botsList.grid.arm") : $_("botsList.grid.start")}
                    </button>
                  {/if}
                  {#if row.life.status === "waiting"}
                    <button
                      type="button"
                      class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                      data-testid="grid-disarm"
                      aria-label={$_("botsList.grid.disarmNamed", { values: { name: row.name } })}
                      onclick={() => void handleDisarmGrid(row)}
                      disabled={pendingGridIds.has(row.id)}
                    >
                      {$_("botsList.grid.disarm")}
                    </button>
                  {/if}
                  {#if row.life.status === "active" || row.life.status === "paused"}
                    <button
                      type="button"
                      class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                      data-testid="grid-pause-toggle"
                      aria-label={row.life.status === "paused"
                        ? $_("botsList.resumeNamed", { values: { name: row.name } })
                        : $_("botsList.pauseNamed", { values: { name: row.name } })}
                      onclick={(event) =>
                        row.live && row.life.status === "paused"
                          ? askResume(row, event.currentTarget)
                          : void handleTogglePauseGrid(row)}
                      disabled={pendingGridIds.has(row.id)}
                    >
                      {row.life.status === "paused" ? $_("botsList.resume") : $_("botsList.pause")}
                    </button>
                  {/if}
                  {#if row.life.status === "active" || row.life.status === "paused" || row.restingOrderCount > 0 || row.positions.length > 0}
                    <button
                      type="button"
                      class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                      data-testid="grid-stop"
                      aria-label={$_("botsList.stopNamed", { values: { name: row.name } })}
                      onclick={(event) => requestStopGrid(row, event.currentTarget)}
                      disabled={pendingGridIds.has(row.id)}
                    >
                      {$_("botsList.stop")}
                    </button>
                  {/if}
                </div>
              {/if}
            </div>

            {#key liveResume}
              {#if liveResume?.grid.id === row.id}
                <LiveGridConfirm
                  mode="resume"
                  grid={liveResume.grid}
                  accountName={liveResume.accountName}
                  limits={riskState.liveGridLimits()}
                  initialOffer={liveResume.offer}
                  onrun={runResumeAsked}
                  onclose={closeResume}
                />
              {/if}
            {/key}

            {#if stopConfirmGridId === row.id && !row.readOnly && row.life.status !== "account_unavailable"}
              <RowConfirm
                oncancel={cancelStopGrid}
                testid="grid-stop-confirm"
                cancelLabel={$_("botsList.grid.stopConfirmCancel")}
                cancelTestid="grid-stop-confirm-cancel"
                actionLabel={$_("botsList.grid.stopConfirmExecute")}
                actionTestid="grid-stop-confirm-execute"
                onaction={() => void confirmStopGrid(row)}
                actionDisabled={pendingGridIds.has(row.id)}
              >
                {#if row.positions.length > 0}
                  {$_(row.live ? "botsList.grid.stopConfirmWithPositionLive" : "botsList.grid.stopConfirmWithPosition", {
                    values: {
                      orders: row.restingOrderCount,
                      side: row.positions.map(({ position }) => position.side.toUpperCase()).join(" + "),
                      amount: row.positions
                        .map(({ position }) => formatDecimalDynamic(gridOwnedAmount(position).toString(), 4))
                        .join(" + "),
                      symbol: row.symbol,
                    },
                  })}
                {:else}
                  {$_("botsList.grid.stopConfirmOrdersOnly", {
                    values: {
                      orders: row.restingOrderCount,
                      symbol: row.symbol,
                    },
                  })}
                {/if}
              </RowConfirm>
            {/if}

            <div class="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] flex-wrap">
              <span>
                {#if row.range.kind === "prices"}
                  {$_("botsList.grid.range", {
                    values: {
                      lower: row.range.lower,
                      upper: row.range.upper,
                      spacing:
                        row.spacing === "geometric"
                          ? $_("botsList.grid.spacingGeometric")
                          : $_("botsList.grid.spacingArithmetic"),
                    },
                  })}
                {:else}
                  {$_("botsList.grid.relativeRange", {
                    values: {
                      below: row.range.below,
                      above: row.range.above,
                      spacing:
                        row.spacing === "geometric"
                          ? $_("botsList.grid.spacingGeometric")
                          : $_("botsList.grid.spacingArithmetic"),
                    },
                  })}
                {/if}
                {#if row.trail}
                  <span data-testid="grid-trail-shifts">
                    · {$_("botsList.grid.trailShifts", {
                      values: { shifts: groupThousands(String(row.trail.shifts)), max: groupThousands(String(row.trail.max)) },
                    })}
                  </span>
                {/if}
              </span>
              <span class="font-mono text-[var(--text-primary)]" data-testid="grid-level-progress">
                {$_("botsList.grid.progress", {
                  values: { filled: row.filledCount, total: row.levelCount },
                })}
              </span>
            </div>

            {#if row.life.status === "account_unavailable"}
              <p
                class="text-xs text-[var(--warning-ink)]"
                role="status"
                data-testid="grid-account-unavailable"
              >
                {$_(row.live ? "botsList.grid.liveUnavailable" : "botsList.grid.accountUnavailable")}
              </p>
            {/if}

            {#if row.stopless.length > 0}
              <div class="flex flex-col gap-1" role="alert" data-testid="grid-stopless">
                {#each row.stopless as open (open.side)}
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <p class="text-xs text-[var(--danger-ink)]">
                      {$_("botsList.grid.stoplessWarning", {
                        values: { side: open.side.toUpperCase(), symbol: row.symbol },
                      })}
                      {#if open.positionId === null}
                        {$_("botsList.grid.stoplessUnlisted")}
                      {/if}
                    </p>
                    {#if open.positionId !== null}
                      <button
                        type="button"
                        class="py-1 px-2 text-xs rounded border border-[var(--border-color)] bg-danger-paired"
                        data-testid="grid-close-now"
                        aria-label={`${$_("botsList.grid.closeNow")}: ${open.side.toUpperCase()} ${row.symbol}`}
                        disabled={pendingGridIds.has(row.id)}
                        onclick={(event) => askClose(row.id, open.side, open.positionId!, event.currentTarget)}
                      >
                        {$_("botsList.grid.closeNow")}
                      </button>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}

            {#if row.stopNotices.length > 0}
              <div class="flex flex-col gap-1" role="status" data-testid="grid-stop-notices">
                {#each row.stopNotices as notice (notice.side + notice.kind)}
                  <p class="text-xs text-[var(--warning-ink)]">{stopNoticeText(notice, row.symbol)}</p>
                {/each}
              </div>
            {/if}

            {#if closeAsked?.gridId === row.id}
              <RowConfirm
                oncancel={cancelClose}
                testid="grid-close-confirm"
                cancelLabel={$_("botsList.grid.stopConfirmCancel")}
                cancelTestid="grid-close-confirm-cancel"
                actionLabel={$_("botsList.grid.closeNowExecute")}
                actionTestid="grid-close-confirm-execute"
                onaction={() => void confirmClose()}
                actionDisabled={pendingGridIds.has(row.id)}
              >
                <!-- Every position listed: the grid ends, as after a stop at the venue. -->
                {$_("botsList.grid.closeNowConfirm", {
                  values: {
                    positions: row.positions
                      .map(
                        ({ position }) =>
                          `${position.side.toUpperCase()} ${formatDecimalDynamic(gridOwnedAmount(position).toString(), 4)}`,
                      )
                      .join(" + "),
                    symbol: row.symbol,
                    account: closeAsked.accountName,
                  },
                })}
              </RowConfirm>
            {/if}

            {#if row.trendHint}
              <p class="text-xs text-[var(--warning-ink)]" role="status" data-testid="grid-trend-blocked">
                {$_(row.trendHint)}
              </p>
            {/if}

            {#if row.placementHints.length > 0}
              <div class="flex flex-col gap-1" role="status" data-testid="grid-placement">
                {#each row.placementHints as hint (hint)}
                  <p class="text-xs text-[var(--warning-ink)]">{hint}</p>
                {/each}
              </div>
            {/if}

            {#if row.leverageMissing}
              <p class="text-xs text-[var(--warning-ink)]" role="status" data-testid="grid-leverage-missing">
                {$_("botsList.grid.leverageMissing")}
              </p>
            {/if}

            {#if gridErrorById[row.id]}
              <p class="text-xs text-[var(--danger-ink)]" role="alert">
                {gridErrorById[row.id]}
              </p>
              {@const offer = gridRiskOfferById[row.id]}
              <!-- FEAT-0876: an offer stands only in the state it was refused in. -->
              {#if offer && offer.status === row.life.status && !row.readOnly}
                <ul class="list-disc pl-4 text-xs text-[var(--warning-ink)]">
                  {#each offer.keys as key (key)}
                    <li>{$_(key)}</li>
                  {/each}
                </ul>
                <button
                  type="button"
                  class="self-start rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 py-0.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                  data-testid="grid-start-anyway-{row.id}"
                  onclick={(event) =>
                    row.live && offer.action === "resume"
                      ? askResume(row, event.currentTarget, offer)
                      : offer.action === "resume"
                        ? handleTogglePauseGrid(row, offer)
                        : handleStartGrid(row, offer)}
                >
                  {offer.action === "resume"
                    ? $_("botsList.grid.resumeAnyway")
                    : $_("botsList.grid.startAnyway")}
                </button>
              {/if}
            {:else if row.startRefusedReason !== null}
              <p class="text-xs text-[var(--warning-ink)]" role="status" data-testid="grid-start-refused">
                {$_("botsList.grid.startRefused", {
                  values: { reason: row.startRefusedReason },
                })}
              </p>
            {/if}

            {#if row.runPnl}
              {@const total = row.pnl !== null ? row.runPnl.realized.plus(row.pnl) : null}
              <p class="text-xs text-[var(--text-secondary)]" data-testid="grid-run-pnl">
                {$_("botsList.grid.gridProfit", { values: { cycles: row.runPnl.cycles, shown: groupThousands(String(row.runPnl.cycles)) } })}
                <span
                  class="font-mono"
                  class:text-[var(--success-ink)]={row.runPnl.gridProfit.gt(0)}
                  class:text-[var(--danger-ink)]={row.runPnl.gridProfit.isNegative()}
                  data-testid="grid-run-profit"
                >
                  {row.runPnl.gridProfit.gt(0) ? "+" : ""}{formatDecimalDynamic(row.runPnl.gridProfit, 4)}
                </span>
                · {$_("botsList.grid.realized")}
                <span
                  class="font-mono"
                  class:text-[var(--success-ink)]={row.runPnl.realized.gt(0)}
                  class:text-[var(--danger-ink)]={row.runPnl.realized.isNegative()}
                  data-testid="grid-run-realized"
                >
                  {row.runPnl.realized.gt(0) ? "+" : ""}{formatDecimalDynamic(row.runPnl.realized, 4)}
                </span>
                {#if total !== null}
                  · {$_("botsList.grid.total")}
                  <span
                    class="font-mono"
                    class:text-[var(--success-ink)]={total.gt(0)}
                    class:text-[var(--danger-ink)]={total.isNegative()}
                    data-testid="grid-run-total"
                  >
                    {total.gt(0) ? "+" : ""}{formatDecimalDynamic(total, 4)}
                  </span>
                {/if}
              </p>
            {/if}

            {#if row.funding}
              <p
                class="text-xs text-[var(--text-secondary)]"
                title={$_("botsList.grid.fundingHint")}
                data-testid="grid-run-funding"
              >
                {$_("botsList.grid.funding")}
                <!-- Uncoloured: the venue does not document which sign is paid. -->
                <span class="font-mono text-[var(--text-primary)]">
                  {row.funding.total === null ? "—" : formatDecimalDynamic(row.funding.total, 4)}
                </span>
                {#if row.funding.incomplete}
                  {$_("botsList.grid.fundingIncomplete")}
                {/if}
              </p>
            {/if}

            {#each row.positions as entry (entry.position.positionId)}
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <p class="text-xs text-[var(--text-secondary)]" data-testid="grid-position-facts">
                  {$_("botsList.entry")}
                  <span class="font-mono text-[var(--text-primary)]">
                    {row.entryDue || !parseDecimal(entry.position.entryPrice).gt(0)
                      ? $_("botsList.grid.entryDue")
                      : formatDecimalDynamic(entry.position.entryPrice, 4)}
                  </span>
                  ·
                  <span class="font-mono text-[var(--text-primary)]">
                    {formatDecimalDynamic(gridOwnedAmount(entry.position).toString(), 4)}
                  </span>
                  {#if entry.pnl !== null}
                    · {$_("botsList.grid.pnl")}
                    <span
                      class="font-mono"
                      class:text-[var(--success-ink)]={entry.pnl.gt(0)}
                      class:text-[var(--danger-ink)]={entry.pnl.isNegative()}
                      class:text-[var(--text-primary)]={entry.pnl.isZero()}
                      data-testid="grid-position-pnl"
                    >
                      {entry.pnl.gt(0) ? "+" : ""}{formatDecimalDynamic(entry.pnl, 4)}
                    </span>
                  {/if}
                </p>
                {#if onshowposition}
                  <button
                    type="button"
                    class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                    data-testid="bot-view-position"
                    aria-label={$_("botsList.viewPositionNamed", { values: { name: row.name } })}
                    title={$_("botsList.viewPositionHint")}
                    onclick={() => onshowposition?.(entry.position.positionId)}
                  >
                    {$_("botsList.viewPosition")}
                  </button>
                {/if}
              </div>
            {/each}
          </li>
        {:else if row.kind === "bot"}
          <li
            class="bg-[var(--bg-primary)] rounded-lg border border-[var(--border-color)] p-2 flex flex-col gap-1"
            data-testid="bot-row-{row.id}"
            data-bot-id={row.id}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="font-bold text-sm text-[var(--text-primary)] truncate">
                  {row.name}
                </span>
                <span class="text-xs text-[var(--text-secondary)]">{row.symbol}</span>
                <span
                  class="text-[9px] px-1 py-0.5 rounded font-bold uppercase tracking-wider border border-[var(--border-color)]"
                  class:bg-success-paired={row.life.state === "in_position"}
                  class:bg-warning-paired={row.life.state === "submitting" ||
                    row.life.state === "closing" || row.life.state === "limit_reached" ||
                    row.life.state === "awaiting_confirmation"}
                  class:bg-accent-paired={row.life.state === "armed"}
                  class:bg-danger-paired={row.life.state === "blocked" ||
                    row.life.state === "account_unavailable"}
                  class:bg-[var(--bg-secondary)]={row.life.state === "paused" ||
                    row.life.state === "closed" || row.life.state === "expired"}
                  data-testid="bot-state-chip"
                >
                  {stateLabel(row.life.state)}
                </span>
              </div>
              <div class="flex items-center gap-1">
                <!-- The accessible name says which bot the control acts on: the
                     visible label reads in row context, a screen reader reads
                     the label alone. -->
                <button
                  type="button"
                  class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                  data-testid="bot-pause-toggle"
                  aria-label={row.paused
                    ? $_("botsList.resumeNamed", { values: { name: row.name } })
                    : $_("botsList.pauseNamed", { values: { name: row.name } })}
                  onclick={() => togglePaused(row)}
                >
                  {row.paused ? $_("botsList.resume") : $_("botsList.pause")}
                </button>
                <!-- FEAT-0822 — the kill switch: entries stop on the click,
                     the owned positions ask first, and a bot that owns
                     nothing is simply stopped. Same accessible-name
                     contract as the pause beside it. -->
                <button
                  type="button"
                  class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                  data-testid="bot-kill"
                  aria-label={$_("botsList.stopNamed", { values: { name: row.name } })}
                  onclick={() => killBot(row)}
                >
                  {$_("botsList.stop")}
                </button>
              </div>
            </div>

            {#if killArmedId === row.id}
              <!-- One confirmation, naming what will close (FEAT-0822 AC 6):
                   the entries are already stopped — cancelling keeps the
                   positions open without re-arming the bot. -->
              <p
                class="text-xs text-[var(--warning-ink)] flex items-center gap-2 flex-wrap"
                data-testid="bot-kill-confirm"
                role="alert"
              >
                {$_("botsList.killAsk", { values: { symbol: row.symbol } })}
                <button
                  type="button"
                  class="py-0.5 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)]"
                  data-testid="bot-kill-confirm-keep"
                  onclick={cancelKill}
                >
                  {$_("botsList.killKeep")}
                </button>
                <button
                  type="button"
                  class="py-0.5 px-2 text-[10px] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-text)] hover:bg-[var(--btn-danger-hover-bg)] rounded border border-[var(--border-color)]"
                  data-testid="bot-kill-confirm-close"
                  onclick={() => confirmKill(row)}
                >
                  {$_("botsList.killClose")}
                </button>
              </p>
            {/if}

            <!-- The trigger timeframe qualifies the condition, not the order —
                 with a visible label, because a bare `1h` at the end of a
                 sentence reads as that sentence's timeframe. -->
            <p class="text-xs text-[var(--text-secondary)]" data-testid="bot-condition">
              {row.condition}
              <span
                class="text-[9px] px-1 py-0.5 rounded font-bold border border-[var(--border-color)] text-[var(--text-secondary)]"
                data-testid="bot-timeframe"
              >
                {$_("botsList.timeframe")} {row.timeframe}
              </span>
            </p>
            <p class="text-xs text-[var(--text-secondary)]" data-testid="bot-order">
              {row.order}
            </p>

            <!-- Lifecycle with timestamps: created, fired, and — when the
                 state itself cannot say why — one localized sentence. -->
            <p class="text-[10px] text-[var(--text-secondary)]">
              {$_("botsList.created", { values: { when: formatAt(row.createdAtMs) } })}
              ·
              {#if row.firedCount === 0}
                {$_("botsList.firedNever")}
              {:else}
                {$_("botsList.fired", {
                  values: {
                    count: row.firedCount,
                    shown: groupThousands(String(row.firedCount)),
                    when: row.lastFiredMs !== null ? formatAt(row.lastFiredMs) : "—",
                  },
                })}
              {/if}
            </p>

            {#if row.life.state === "paused" && row.life.hasPosition}
              <!-- One state, one flag (FEAT-0807): a paused bot can still hold
                   the position it cannot manage, and the row says both rather
                   than pretending to be flat. -->
              <p
                class="text-xs text-[var(--warning-ink)]"
                data-testid="bot-paused-with-position"
              >
                {$_("botsList.pausedWithPosition")}
              </p>
            {/if}

            {#if row.life.state === "blocked"}
              <!-- One localized sentence, never the loop's raw reason: the
                   reasons are developer-facing English, some parameterized
                   (`${indicator.id} has no output '${output}'`), and they
                   belong to the loop's log. The state chip names the fact;
                   this line says what it means for the trader. -->
              <p class="text-xs text-[var(--danger-ink)]" data-testid="bot-blocked-reason">
                {$_("botsList.blockedReason")}
              </p>
            {/if}

            {#if row.guard}
              <!-- FEAT-0822 — the newest guard event, counted while it
                   repeated: the answer to "why did my bot not act?". The
                   ledger holds it durable and reload-safe; this row names
                   the bound in the trader's words, never the lane's
                   vocabulary. -->
              <p class="text-[10px] text-[var(--warning-ink)]" data-testid="bot-guard-line">
                {$_("botsList.guardLatest", {
                  values: { reason: guardLabel(row.guard.reason), count: groupThousands(String(row.guard.count)) },
                })}
              </p>
            {/if}

            {#if row.position}
              <!-- The owning position's facts — entry and holding time, read
                   from the book. No PnL here: the position row is the single
                   source for money, and the link below resolves to it. -->
              <div class="flex items-center justify-between gap-2">
                <p class="text-xs text-[var(--text-secondary)]" data-testid="bot-position-facts">
                  {$_("botsList.entry")}
                  <span class="font-mono text-[var(--text-primary)]">{row.position.entryPrice}</span>
                  ·
                  {$_("botsList.holding", { values: { duration: holdingTime(row.position.openedAt) } })}
                </p>
                {#if onshowposition}
                  <button
                    type="button"
                    class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                    data-testid="bot-view-position"
                    aria-label={$_("botsList.viewPositionNamed", { values: { name: row.name } })}
                    title={$_("botsList.viewPositionHint")}
                    onclick={() => onshowposition?.(row.position!.positionId)}
                  >
                    {$_("botsList.viewPosition")}
                  </button>
                {/if}
              </div>
            {/if}
          </li>
        {:else}
          <li
            class="bg-[var(--bg-primary)] rounded-lg border border-[var(--border-color)] p-2 flex flex-col gap-1"
            data-testid="bot-row-lingering-{row.position.positionId}"
            data-position-id={row.position.positionId}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="font-bold text-sm text-[var(--text-primary)] truncate">
                  {$_("botsList.lingeringTitle")}
                </span>
                <span class="text-xs text-[var(--text-secondary)]">
                  {row.position.symbol}
                  {row.position.side === "long"
                    ? $_("rules.sentence.orderSide.buy")
                    : $_("rules.sentence.orderSide.sell")}
                </span>
              </div>
              {#if onshowposition}
                <button
                  type="button"
                  class="py-1 px-2 text-[10px] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded border border-[var(--border-color)] transition-colors"
                  data-testid="bot-view-position"
                  aria-label={$_("botsList.viewPositionSymbol", {
                    values: { symbol: row.position.symbol },
                  })}
                  title={$_("botsList.viewPositionHint")}
                  onclick={() => onshowposition?.(row.position.positionId)}
                >
                  {$_("botsList.viewPosition")}
                </button>
              {/if}
            </div>
            <p class="text-xs text-[var(--text-secondary)]">
              {$_("botsList.entry")}
              <span class="font-mono text-[var(--text-primary)]">{row.position.entryPrice}</span>
              ·
              {$_("botsList.holding", { values: { duration: holdingTime(row.position.openedAt) } })}
            </p>
            <p class="text-[10px] text-[var(--text-secondary)]">
              {$_("botsList.lingeringHint")}
            </p>
          </li>
        {/if}
      {/each}
    </ul>
  {/if}
</div>
