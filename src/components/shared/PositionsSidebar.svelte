<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { Decimal } from "decimal.js";
  import { settingsState } from "../../stores/settings.svelte";
  import { activeAccountLabel } from "../../stores/settings/activeAccount";
  import { keysForActiveAccount } from "../../stores/settings/accounts";
  import { accountEpoch, type AccountSession } from "../../services/accountEpoch.svelte";
  import { accountReadOrder, pendingOrdersReadOrder, positionsReadOrder } from "../../services/accountReadOrder";
  import {
    accountFetchKey,
    runAccountFetchOnce,
    type AccountFetchTrigger,
  } from "../../services/accountFetchSingleflight";
  import ActiveAccountChip from "./ActiveAccountChip.svelte";
  import { accountState } from "../../stores/account.svelte";
  import { liveBalanceSync } from "../../stores/liveBalanceSync.svelte";
  import { marketState } from "../../stores/market.svelte";
  import { marketWatcher } from "../../services/marketWatcher";
  import { normalizeSymbol } from "../../utils/symbolUtils";
  import { uiState } from "../../stores/ui.svelte";
  import { _ } from "../../locales/i18n";
  import { activeExchange } from "../../services/exchange";
  import { paperAccountFeed } from "../../services/paperAccountFeed";
  import { paperState } from "../../stores/paperTrading.svelte";
  import { containsSensitiveErrorToken, getDisplayMessage } from "../../utils/errorUtils";
  import { logger } from "../../services/logger";
  import { unwrapApiEnvelope } from "../../utils/utils";
  import {
    accountVerification,
    credentialFingerprint,
    hasCompleteCredentials,
    isVenueRefusal,
    subjectFor,
  } from "../../stores/accountVerification.svelte";
  import { appFetch } from "../../lib/appAuth";
  import { exchangeSignedFetch } from "../../utils/exchange/browserSigning";
  import {
    buildAccountQueryParams,
    buildOrdersHistoryQueryParams,
    buildPendingOrdersQueryParams,
    buildPositionsQueryParams,
  } from "../../utils/exchange/venueQueries";
  import { readAllPendingOrders } from "../../services/alertEngine/liveGridVenueReads";
  import type { OMSPosition } from "../../services/omsTypes";
  import { calculateLiveUnrealizedPnl } from "../../services/mappers";
  import { resolvePricedMark, totalPricedUnrealizedPnl } from "../../services/priceResolution";
  import type { NormalizedOrder, NormalizedPosition } from "../../types/exchange";
  import type { TranslationKey } from "../../locales/schema";

  // Sub-components
  import PositionsList from "./PositionsList.svelte";
  import { tpSlState } from "../../stores/tpsl.svelte";
  import AccountSummary from "./AccountSummary.svelte";
  import OpenOrdersList from "./OpenOrdersList.svelte";
  import OrderHistoryList from "./OrderHistoryList.svelte";
  import PositionHistoryList from "./PositionHistoryList.svelte";
  import { isKnownUnfilled } from "../../lib/orderOutcome";
  import TpSlList from "./TpSlList.svelte";
  import ClosePositionModal from "./ClosePositionModal.svelte";
  import ConfirmActionModal from "./ConfirmActionModal.svelte";
  import { confirmationPolicyStore } from "../../stores/confirmationPolicy.svelte";
  import { formatDecimalDynamic } from "../../lib/i18n/formatDecimal";
  import AdjustMarginModal from "./AdjustMarginModal.svelte";
  import AddToPositionModal from "./AddToPositionModal.svelte";
  import TpSlCreateModal from "./TpSlCreateModal.svelte";
  import { confirmAndCloseAllPositions } from "../../stores/closeAllFlow";
  import BotsList from "./BotsList.svelte";
  import { botsState } from "../../stores/botsState.svelte";
  import { readBots } from "../../services/alertEngine/botStore";
  import { readGrids } from "../../services/alertEngine/gridStore";
  import { alertState } from "../../stores/alerts.svelte";
  import { positionNotional } from "../../services/positionFleet";

  let { fetchEnabled = true }: { fetchEnabled?: boolean } = $props();

  let isOpen = $state(true);

  // Data State
  // Using store subscription for positions to react to WebSocket updates
  // For orders/history, we still fetch, but accountStore also has openOrders

  interface AccountInfo {
    available: number | string;
    margin: number | string;
    totalUnrealizedPnL: number | string;
    marginCoin: string;
    frozen: number | string;
    transfer: number | string;
    bonus: number | string;
    positionMode: string;
    crossUnrealizedPNL: number | string;
    isolationUnrealizedPNL: number | string;
  }

  // Pending orders live in accountState (read over REST below like the
  // positions, and updated by the WS order channel via
  // accountState.updateOrderFromWs) — mapped back to the NormalizedOrder
  // shape OpenOrdersList already renders, so a new order/fill/cancel shows
  // up immediately instead of only after the next manual tab switch.
  let openOrders: NormalizedOrder[] = $derived(
    accountState.openOrders.map((o) => ({
      id: o.orderId,
      orderId: o.orderId,
      clientId: o.clientId,
      symbol: o.symbol,
      type: o.type,
      side: o.side.toUpperCase(),
      price: o.price.toString(),
      amount: o.amount.toString(),
      filled: o.filled.toString(),
      status: o.status,
      time: o.timestamp,
      reduceOnly: o.reduceOnly,
      // Pending orders haven't been filled yet, so both are always zero —
      // OpenOrdersList doesn't render either, this only satisfies the
      // shared NormalizedOrder shape.
      fee: "0",
      realizedPNL: "0",
      mtime: o.mtime,
      leverage: o.leverage,
      marginMode: o.marginMode,
      positionMode: o.positionMode,
      tpPrice: o.tpPrice,
      tpStopType: o.tpStopType,
      tpOrderType: o.tpOrderType,
      slPrice: o.slPrice,
      slStopType: o.slStopType,
      slOrderType: o.slOrderType,
    })),
  );
  let historyOrders: NormalizedOrder[] = $state([]);
  let accountInfo: AccountInfo = $state({
    available: 0,
    margin: 0,
    totalUnrealizedPnL: 0,
    marginCoin: "USDT",
    frozen: 0,
    transfer: 0,
    bonus: 0,
    positionMode: "",
    crossUnrealizedPNL: 0,
    isolationUnrealizedPNL: 0,
  });

  // BUG-0960 — a stamp, not a boolean: two effects used to write the flag in
  // an order Svelte does not define. A read is only good for the epoch it
  // belongs to; a rotation makes the old stamp stale without a second write.
  let accountReadSeq = $state(-1);
  const accountRead = $derived(accountReadSeq === accountEpoch.seq);

  // BUG-1020 — names the account, never the key.
  const accountNotice = $derived(
    liveBalanceSync.problem === null
      ? ""
      : $_(
          liveBalanceSync.problem === "rejected"
            ? "dashboard.account.keyRejected"
            : "dashboard.account.unconfirmed",
          { values: { account: activeAccountLabel() } },
        ),
  );

  // Loading State
  let loadingPositions = $state(false);
  let loadingOrders = $state(false);
  let loadingHistory = $state(false);
  let loadingMoreHistory = $state(false);
  let historyHasMore = $state(false);
  let historyStartTime: number | undefined = $state(undefined);
  let historyEndTime: number | undefined = $state(undefined);

  // Error State
  let errorPositions = $state("");
  let errorOrders = $state("");
  let errorHistory = $state("");
  let errorAccount = $state("");

  // Tab State
  type Tab = "positions" | "orders" | "bots" | "tpsl" | "history";
  let activeTab: Tab = $state("positions");

  // BUG-1046 — closed positions are read from Bitunix only; the paper book has none.
  let historyView: "orders" | "positions" = $state("orders");
  const hasPositionHistory = $derived(
    (settingsState.apiProvider || "bitunix") === "bitunix" && !paperState.enabled,
  );

  // FEAT-0808 — the Positions row a "view position" link resolves to. Set by
  // the Bots tab's link, consumed by PositionsList as the row to highlight
  // and scroll to. Never cleared on a timer: the highlight stays until the
  // trader follows another link, which is the only moment it changes
  // meaning.
  let highlightPositionId = $state<string | null>(null);

  /**
   * FEAT-0808 — bot ownership of the rows the Positions tab lists, for the
   * badge that names the opener and links back to the Bots tab.
   *
   * The book's own stamp (FEAT-0806) is the fact; the name join needs the
   * rule documents, re-read in step with `botsState.states` — the projection
   * is what re-reads the rule store on every `rulesVersion` bump. A bot that
   * was deleted keeps its badge with a null name: the position is still
   * bot-opened, and the Bots tab's lingering row says the rest.
   *
   * Keyed by positionId, so a live venue row can never match a `paper-pos-*`
   * id — the badge cannot attach to a position the book does not own.
   */
  let gridNamesById = $derived.by(() => {
    void alertState.gridsVersion;
    try {
      return new Map<string, string | null>(
        readGrids().map((grid) => [grid.id, grid.name]),
      );
    } catch {
      return new Map<string, string | null>();
    }
  });

  let gridOrderOwners = $derived.by(() => {
    const owners = new Map<string, { gridId: string; name: string | null }>();
    if (!paperState.enabled) return owners;
    for (const order of paperState.orders) {
      if (order.origin !== "bot" || typeof order.botId !== "string") continue;
      if (!gridNamesById.has(order.botId) && !order.clientOrderId?.startsWith("grid:")) {
        continue;
      }
      owners.set(order.orderId, {
        gridId: order.botId,
        name: gridNamesById.get(order.botId) ?? null,
      });
    }
    return owners;
  });

  let botOwners = $derived.by(() => {
    void botsState.states;
    let names = new Map<string, string>();
    if (!botsState.degraded.rules) {
      try {
        names = new Map(readBots().map((bot) => [bot.id, bot.name]));
      } catch {
        names = new Map();
      }
    }
    for (const [gridId, gridName] of gridNamesById) {
      if (typeof gridName === "string") names.set(gridId, gridName);
    }
    const owners = new Map<string, { botId: string; name: string | null }>();
    for (const position of paperState.positions) {
      if (position.origin !== "bot" || position.botId === undefined) continue;
      owners.set(position.positionId, {
        botId: position.botId,
        name: names.get(position.botId) ?? null,
      });
    }
    return owners;
  });

  /** FEAT-0808 — a bot row's link lands here: show the position it owns. */
  function showBotPosition(positionId: string): void {
    highlightPositionId = positionId;
    activeTab = "positions";
  }

  /** FEAT-0808 — a position badge lands here: show the bot that opened it. */
  function showBotsTab(): void {
    activeTab = "bots";
  }

  // Context Menu State
  let showContextMenu = $state(false);
  let contextMenuX = $state(0);
  let contextMenuY = $state(0);

  function translateError(data: { code?: string | number; error?: string }): string {
    if (data.code && typeof $_ === "function") {
      const key = `bitunixErrors.${data.code}`;
      // Runtime-checked dynamic key — see syncService.ts's identical pattern.
      const translation = $_(key as TranslationKey);
      // Basic check if translation exists (usually if it returns same key, it's missing)
      if (translation && translation !== key) return translation;
    }
    return safeVenueText(data.error);
  }

  /** Venue text for a banner, without an echoed key or token (BUG-1092). */
  function safeVenueText(text: string | undefined): string {
    return !text || containsSensitiveErrorToken(text) ? $_("apiErrors.generic") : text;
  }

  // Map AccountState Position to OMSPosition
  // Available/margin/frozen come from the store's snapshot (live WS pushes
  // or the paper account, whichever mode is active — BUG-0565); PnL is
  // always derived live from open positions (also WS-fed). Both fall back
  // to the last REST snapshot (accountInfo) before that, rather than
  // showing 0 until the first push.
  let activeAsset = $derived(accountState.assets.find((a) => a.currency === "USDT"));

  // Mark price for a position: Bitunix's REST/WS position endpoints never
  // return one (see BUG-0055) — the only real source is marketState, fed by
  // the public WS `price` channel (`mp` field), the REST gap-bridge (which
  // carries the venue's mark price since BUG-0512) or, for exchanges that do
  // return it on the position itself (e.g. Bitget), the account store's
  // snapshot. Ranked by age, not by presence (BUG-0512): a stale mark is
  // still a positive number, so presence alone keeps pricing money off a
  // frozen value while a fresher price sits unread beside it. `.gt(0)`
  // treats accountState's structural `Decimal(0)` default (Bitunix: always;
  // Bitget: only before its first snapshot) as "no data" rather than a real
  // zero price.
  function resolveMarkPrice(p: (typeof accountState.positions)[number]) {
    const symbolData = marketState.data[normalizeSymbol(p.symbol, "bitunix")];
    return resolvePricedMark(
      {
        markPrice: symbolData?.markPrice,
        markPriceUpdatedAt: symbolData?.markPriceUpdatedAt,
        lastPrice: symbolData?.lastPrice,
        lastUpdated: symbolData?.lastUpdated,
        fallbackMarkPrice: p.markPrice,
      },
      Date.now(),
      settingsState.showStalePriceBadge,
    );
  }

  // unrealizedPnl on accountState.positions only updates when Bitunix's WS
  // position channel pushes — order create/fill/cancel events, NOT every
  // price tick (08_websocket.md's Position Channel) — so it goes stale
  // between those even while markPrice keeps updating live via the public
  // price channel. Recompute it from the live mark price whenever one is
  // available and the position has a real entry price (a brand-new WS-only
  // position can still be at the placeholder 0 — see updatePositionFromWs —
  // in which case fall back to the account-channel value rather than
  // produce a nonsense PnL).
  // FEAT-0824 — open time for the age sort. Only the paper book records one;
  // a venue row has none and sorts last.
  let openedAtById = $derived(
    new Map(paperState.positions.map((p) => [p.positionId, p.openedAt])),
  );

  let mappedPositions = $derived(
    accountState.positions.map((p): OMSPosition => {
      const resolved = resolveMarkPrice(p);
      const markPrice = resolved.price;
      // BUG-0512: stale display off and nothing fresh — the row shows
      // unpriced rather than any number. The placeholder below never
      // renders (PositionsList checks `unpriced` first); it only keeps the
      // required Decimal shape so totals keep typechecking.
      const unpriced = markPrice === undefined && !settingsState.showStalePriceBadge;
      const liveUnrealizedPnl =
        markPrice && p.entryPrice.gt(0)
          ? calculateLiveUnrealizedPnl(p.side, p.entryPrice, markPrice, p.size)
          : undefined;
      return {
        // BUG-0347/BUG-0062: the modals identify the position they were opened
        // for by this id (and Bitunix's close/TP-SL calls require it), so it
        // must survive the mapping — dropping it left `position.positionId`
        // undefined in every modal fed from this list.
        positionId: p.positionId,
        openedAt: openedAtById.get(p.positionId),
        symbol: p.symbol,
        side: p.side,
        amount: p.size, // Map size to amount
        entryPrice: p.entryPrice,
        unrealizedPnl: liveUnrealizedPnl ?? p.unrealizedPnl,
        unpriced,
        leverage: p.leverage,
        marginMode: p.marginMode as "cross" | "isolated",
        marginModeKnown: p.marginModeKnown,
        liquidationPrice: p.liquidationPrice,
        margin: p.margin,
        markPrice,
        // BUG-0512: every modal fed from this list (partial close preview,
        // add preview, liquidation distance) shares this resolved price, so
        // the flag travels with it — the row badge is the visible marker,
        // the flag is the machine-readable one.
        priceStale: resolved.stale,
        size: p.size,
        // REST-only, never sent over WS — 0 means "not hydrated yet", not a
        // real margin rate, so treat it as absent rather than show "0%".
        marginRate: p.marginRate.gt(0) ? p.marginRate : undefined,
        realizedPnl: p.realizedPnl,
        funding: p.funding,
      };
    })
  );

  // Total notional value of every open position — client-computed (Σ size ×
  // mark/entry price), matching how Bitunix's own Assets panel derives it;
  // there is no API field for it.
  let totalPositionSize = $derived(
    mappedPositions.reduce((sum, p) => sum.plus(positionNotional(p)), new Decimal(0)),
  );

  // Sum of the live-recomputed per-position PnL above, NOT
  // accountState.totalUnrealizedPnl — that getter sums the stale
  // account-channel unrealizedPnl directly, so the account summary's
  // "Total PnL" would go stale between order events too. Unpriced legs are
  // excluded by the helper: the row refuses to price them ("–"), so the
  // total must not quietly absorb the exchange snapshot for a leg the row
  // shows no number for. Stale-priced legs stay included — they carry the
  // STALE badge, and the total badge below discloses the mix.
  let totalUnrealizedPnl = $derived(totalPricedUnrealizedPnl(mappedPositions));

  // BUG-0512: the total mixes priced and stale-priced legs, and excludes
  // unpriced ones — a bare sum would look exact while hiding unknowns.
  // Badge it whenever any leg is not freshly priced; the badge (not
  // silence) carries that fact, and its hint names the exclusion.
  let totalPnlStale = $derived(mappedPositions.some((p) => p.priceStale || p.unpriced));

  // Subscribe to live price updates for every symbol with an open position —
  // otherwise mark price only ever arrives for whichever symbol happens to
  // be the active chart/favorite, not for positions the user isn't actively
  // viewing. Depends on a stable, order-independent key (not the positions
  // array itself) so this doesn't re-subscribe on every PnL tick.
  let positionSymbolsKey = $derived(
    Array.from(
      new Set(accountState.positions.map((p) => normalizeSymbol(p.symbol, "bitunix"))),
    )
      .sort()
      .join(","),
  );

  $effect(() => {
    const symbols = positionSymbolsKey ? positionSymbolsKey.split(",") : [];
    for (const sym of symbols) marketWatcher.register(sym, "price", "stateless");
    return () => {
      for (const sym of symbols) marketWatcher.unregister(sym, "price", "stateless");
    };
  });

  // BUG-0954: the private stream is the fast path, not the only one. A
  // position opened outside Cachy must appear even when no push arrives.
  const POSITIONS_POLL_MS = 5_000;
  // A hung read must not stop reconciliation for the rest of the session.
  const READ_TIMEOUT_MS = 8_000;
  let positionsReadStartedAt = 0;
  // The read asked for while one was in flight; run once that one ends. A
  // foreground request (account switch, positionId lookup) must not be lost.
  let positionsReadQueued: { quiet: boolean } | null = null;
  const positionMembership = () =>
    accountState.positions.map((p) => p.positionId).sort().join(",");

  /** `quiet` is the background reconciliation: no spinner, list kept on failure. */
  async function fetchPositions({ quiet = false } = {}) {
    // BUG-0421: taken before the first await, so the ticket records when this
    // read *started*. `loadingPositions` below only serialises one instance;
    // the panel mounts twice and each instance keeps its own flag.
    const ticket = positionsReadOrder.begin();

    // FEAT-0327 — the read seam. In paper mode the simulated book answers, in
    // the same shape, and nothing below runs: a request to the venue here is
    // what made a simulated position invisible in this panel.
    const paper = paperAccountFeed();
    if (paper) {
      if (!positionsReadOrder.mayApply(ticket)) return;
      errorPositions = "";
      accountState.hydratePositions(paper.positions(), "paper");
      return;
    }

    const provider = settingsState.apiProvider || "bitunix";
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);

    if (!keys?.key || !keys?.secret) return;
    // The sync callback (registered below) can fire once per malformed/
    // REST-incomplete WS position push — several arriving in a burst (e.g.
    // multiple positions opening near-simultaneously) must not fan out into
    // that many concurrent REST calls.
    if (positionsReadStartedAt && Date.now() - positionsReadStartedAt < READ_TIMEOUT_MS) { // audit: safe — epoch-ms age
      if (!quiet) {
        positionsReadQueued = { quiet: false };
        loadingPositions = true;
      }
      return;
    }

    const startedAt = Date.now(); // audit: safe — epoch-ms timestamp
    positionsReadStartedAt = startedAt;
    const membershipAtStart = quiet ? positionMembership() : "";
    if (!quiet) {
      loadingPositions = true;
      errorPositions = "";
    }
    // An error replaces the list and its close buttons, so a background
    // failure may only surface where there is no list to hide.
    const fail = (message: string) => {
      if (!quiet || accountState.positions.length === 0) errorPositions = message;
    };
    // What the socket says while this is under way is newer than the answer.
    const read = accountState.beginPositionsRead();
    try {
      // FEAT-0405 A4 — /api/positions is signed in the browser, so the secret
      // never reaches this side. The venue query comes from the same
      // `buildPositionsQueryParams` the route rebuilds its envelope
      // comparison from; a second serialiser here is the drift this avoids.
      const response = await exchangeSignedFetch({
        cachyPath: "/api/positions",
        keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
        venue: provider,
        payload: { exchange: provider },
        queryParams: buildPositionsQueryParams(provider),
        headers: { "X-Provider": provider },
        fetchFn: appFetch,
      });
      const json = await response.json();
      // /api/positions responds via jsonSuccess/jsonError
      // (src/utils/apiResponse.ts): { success: true, data: { positions } }
      // or { success: false, error: { code, message } } — NOT the flat
      // { positions } / { error } shape the rest of this file's fetchers
      // use (those hit /api/orders, which still returns the old flat
      // format). Reading `data.positions`/`data.error` directly here used
      // to always miss — no error ever surfaced, and hydratePositions() was
      // never called, so the tab silently stayed empty no matter what the
      // exchange actually returned (BUG-0060).
      const { data, code, message } = unwrapApiEnvelope<{ positions: NormalizedPosition[] }>(json);
      if (data === null) {
        if (!positionsReadOrder.mayApply(ticket)) return;
        fail(translateError({ code, error: message }));
      } else if (data.positions) {
        // Claimed here rather than before the parse, so a read that produced
        // nothing to apply leaves the slot to whoever did.
        if (!positionsReadOrder.mayApply(ticket)) return;
        // A push opened or closed a position while this background read was
        // in flight: the snapshot is older than the list. Next tick re-reads.
        if (quiet && positionMembership() !== membershipAtStart) {
          positionsReadQueued ??= { quiet: true };
          return;
        }
        errorPositions = "";
        // hydratePositions parses through the same safe Decimal path as WS
        // updates and fills in positionId — a raw `accountState.positions =
        // data.positions` assignment used to silently violate the Position
        // type (string fields, no positionId), which both risked a render
        // crash and broke matching against subsequent WS position pushes.
        accountState.hydratePositions(data.positions, "live", read);
      }
    } catch {
      // A stale failure must not clear a fresher snapshot's state either.
      if (positionsReadOrder.mayApply(ticket)) {
        fail($_("apiErrors.failedToLoadPositions"));
      }
    } finally {
      accountState.endPositionsRead(read);
      // A read that outlived the timeout must not release its successor's slot.
      if (positionsReadStartedAt === startedAt) {
        positionsReadStartedAt = 0;
        loadingPositions = false;
        const queued = positionsReadQueued;
        positionsReadQueued = null;
        if (queued) void fetchPositions(queued);
      }
    }
  }

  // BUG-1036: every sent order asks for a read, so stopping a grid asks once
  // per cancel. One read at a time, with a pause after it, leaves the venue's
  // request limit to the grid. A read asked for meanwhile runs after the pause.
  const ORDERS_READ_PAUSE_MS = 250;
  let ordersRead: { startedAt: number; session: AccountSession } | null = null;
  let ordersReadQueued: { quiet: boolean } | null = null;
  let ordersReadPause: ReturnType<typeof setTimeout> | undefined;

  /** `quiet` as in `fetchPositions`. */
  async function fetchPendingOrders({ quiet = false } = {}) {
    // BUG-0587: taken before the first await, like fetchPositions above. This
    // read hydrates the same store and used to take no ticket at all, so a
    // response landing after an account switch was written into the new
    // session's open-orders list.
    const ticket = pendingOrdersReadOrder.begin();

    const paper = paperAccountFeed();
    if (paper) {
      if (!pendingOrdersReadOrder.mayApply(ticket)) return;
      errorOrders = "";
      accountState.hydrateOpenOrders(paper.pendingOrders(), "paper");
      return;
    }

    const provider = settingsState.apiProvider || "bitunix";
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
    if (!keys?.key || !keys?.secret) return;

    // Another account's read answers nothing here, so it is not waited for.
    if (
      ordersRead &&
      accountEpoch.isCurrent(ordersRead.session) &&
      Date.now() - ordersRead.startedAt < READ_TIMEOUT_MS // audit: safe — epoch-ms age
    ) {
      ordersReadQueued = { quiet: quiet && (ordersReadQueued?.quiet ?? true) };
      if (!quiet) loadingOrders = true;
      return;
    }

    const own = { startedAt: Date.now(), session: accountEpoch.current() }; // audit: safe — epoch-ms timestamp
    ordersRead = own;
    if (!quiet) {
      loadingOrders = true;
      errorOrders = "";
    }
    let refusal = "";
    const readPage = async (skip: number): Promise<NormalizedOrder[]> => {
      // FEAT-0405 A5 — /api/orders is signed in the browser now, so the secret
      // never reaches this side. `action` is required: it is the `?action=` the
      // route resolves the signature *shape* from, and without it this read
      // would be signed as a body-signed write.
      const response = await exchangeSignedFetch({
        cachyPath: "/api/orders",
        keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
        venue: provider,
        action: "pending",
        payload: { exchange: provider, type: "pending", ...(skip > 0 ? { skip } : {}) },
        // Built through the same function the route rebuilds them from; a
        // second serialiser here is the drift this avoids.
        queryParams: buildPendingOrdersQueryParams(provider, { skip }),
        headers: { "X-Provider": provider },
        fetchFn: appFetch,
      });
      const data = await response.json();
      if (data.error) refusal = translateError(data);
      // An answer without a list is not an empty list.
      if (data.error || !Array.isArray(data.orders)) throw new Error("open-orders-unread");
      return data.orders;
    };
    const read = accountState.beginOrdersRead();
    try {
      // Only Bitunix takes `skip`; any other venue would answer the first page again.
      const orders = provider === "bitunix" ? await readAllPendingOrders(readPage) : await readPage(0);
      // Claimed immediately before the write, not before the parse: a read
      // that produced nothing to apply leaves the slot to whoever did.
      if (!pendingOrdersReadOrder.mayApply(ticket)) return;
      errorOrders = "";
      // Same reasoning as fetchPositions: hydrate through accountState so
      // WS order-channel pushes go on updating this list.
      accountState.hydrateOpenOrders(orders, "live", read);
    } catch {
      // A stale failure must not clear a fresher snapshot's state either. The
      // text replaces the list and its cancel buttons, as in fetchPositions.
      if (pendingOrdersReadOrder.mayApply(ticket) && (!quiet || accountState.openOrders.length === 0)) {
        errorOrders = refusal || $_("apiErrors.failedToLoadOrders");
      }
    } finally {
      accountState.endOrdersRead(read);
      if (ordersRead === own) {
        loadingOrders = ordersReadQueued?.quiet === false;
        ordersReadPause = setTimeout(() => {
          if (ordersRead !== own) return;
          ordersRead = null;
          const queued = ordersReadQueued;
          ordersReadQueued = null;
          // The queued read sets it again, unless it cannot run any more.
          loadingOrders = false;
          if (queued) void fetchPendingOrders(queued);
        }, ORDERS_READ_PAUSE_MS);
      }
    }
  }

  onDestroy(() => {
    clearTimeout(ordersReadPause);
    ordersRead = null;
  });

  async function fetchHistoryOrders(options?: {
    startTime?: number;
    endTime?: number;
    append?: boolean;
    limit?: number;
  }) {
    const isAppend = options?.append ?? false;

    const paper = paperAccountFeed();
    if (paper) {
      const limit = options?.limit ?? 50;
      const fills = paper.historyOrders({
        startTime: options?.startTime !== undefined ? options.startTime : historyStartTime,
        endTime: options?.endTime !== undefined ? options.endTime : historyEndTime,
        limit,
      });
      // Merged the same way the venue's two-call history is, so "load more"
      // and the range picker behave identically in both modes.
      const merged = isAppend
        ? new Map<string, NormalizedOrder>(historyOrders.map((o) => [o.id || o.orderId, o]))
        : new Map<string, NormalizedOrder>();
      for (const order of fills) merged.set(order.id || order.orderId, order);
      historyOrders = Array.from(merged.values()).sort(
        (a, b) => (b.time || 0) - (a.time || 0),
      );
      historyHasMore = fills.length >= limit;
      errorHistory = "";
      return;
    }

    const provider = settingsState.apiProvider || "bitunix";
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
    if (!keys?.key || !keys?.secret) return;

    if (isAppend) {
      loadingMoreHistory = true;
    } else {
      loadingHistory = true;
    }
    errorHistory = "";

    const startTime = options?.startTime !== undefined ? options.startTime : historyStartTime;
    const endTime = options?.endTime !== undefined ? options.endTime : historyEndTime;
    const limit = options?.limit ?? 50;

    try {
      // Bitunix's get_history_orders splits FILLED/EXPIRED (queryCanceled
      // omitted) from CANCELED (queryCanceled: true) — one call never
      // returns both, so both are fetched and merged. Only relevant for
      // Bitunix; Bitget's history endpoint has no such split.
      //
      // Bitget's own default of "the last seven days" is resolved *here* now
      // instead of on the server: the venue signature covers the query, so a
      // default dated from the server's clock could never equal the one this
      // side signed.
      const requests =
        provider === "bitunix"
          ? [
              { queryCanceled: false, startTime, endTime, limit },
              { queryCanceled: true, startTime, endTime, limit },
            ]
          : [
              {
                startTime: startTime ?? Date.now() - 7 * 24 * 3600 * 1000,
                endTime,
                limit,
              },
            ];

      // FEAT-0405 A5 — same envelope transport as the pending read above.
      const responses = await Promise.all(
        requests.map((extra) =>
          exchangeSignedFetch({
            cachyPath: "/api/orders",
            keys: { apiKey: keys.key, apiSecret: keys.secret, passphrase: keys.passphrase },
            venue: provider,
            action: "history",
            payload: { exchange: provider, type: "history", ...extra },
            queryParams: buildOrdersHistoryQueryParams(provider, extra),
            headers: { "X-Provider": provider },
            fetchFn: appFetch,
          }).then((r) => r.json()),
        ),
      );

      const firstError = responses.find((data) => data.error);
      if (firstError) {
        errorHistory = translateError(firstError);
        return;
      }

      const merged = isAppend
        ? new Map<string, NormalizedOrder>(historyOrders.map((o) => [o.id || o.orderId, o]))
        : new Map<string, NormalizedOrder>();

      for (const data of responses) {
        for (const order of (data.orders || []) as NormalizedOrder[]) {
          merged.set(order.id || order.orderId, order);
        }
      }
      historyOrders = Array.from(merged.values()).sort(
        (a, b) => (b.time || 0) - (a.time || 0),
      );

      historyHasMore = responses.some(
        (r) => Array.isArray(r.orders) && r.orders.length >= limit,
      );
    } catch {
      errorHistory = $_("apiErrors.failedToLoadOrders");
    } finally {
      loadingHistory = false;
      loadingMoreHistory = false;
    }
  }

  function handleLoadMoreHistory() {
    if (loadingHistory || loadingMoreHistory || historyOrders.length === 0) return;
    const oldestTime = historyOrders.reduce(
      (min, o) => (!o.time ? min : Math.min(min, o.time)),
      Infinity,
    );
    if (oldestTime === Infinity || oldestTime <= 0) return;

    fetchHistoryOrders({
      startTime: historyStartTime,
      endTime: oldestTime - 1,
      append: true,
    });
  }

  function handleHistoryRangeChange(range: { startTime?: number; endTime?: number }) {
    historyStartTime = range.startTime;
    historyEndTime = range.endTime;
    fetchHistoryOrders({
      startTime: range.startTime,
      endTime: range.endTime,
      append: false,
    });
  }

  async function fetchAccount(trigger: AccountFetchTrigger) {
    // BUG-0423: the CSS-hidden instance (desktop on mobile widths and vice
    // versa — +page.svelte passes fetchEnabled from the xl breakpoint) never
    // fetches of its own.
    if (!fetchEnabled) return;
    const paper = paperAccountFeed();
    if (paper) {
      // Synchronous, so it can never be overtaken — but taking the ticket
      // anyway claims the slot, which is what drops a live REST read that
      // was already in flight when the trader switched to the paper book
      // (BUG-0412).
      if (!accountReadOrder.mayApply(accountReadOrder.begin())) return;
      errorAccount = "";
      const info = paper.accountInfo();
      accountInfo = info;
      accountReadSeq = accountEpoch.seq;
      accountState.hydrateBalance(
        {
          available: info.available,
          margin: info.margin,
          frozen: info.frozen,
        },
        "paper",
      );
      accountState.setPositionMode(info.positionMode);
      return;
    }

    const provider = settingsState.apiProvider || "bitunix";
    // One resolver, both sides. `subjectFor` goes through `activeAccountFor`,
    // which falls back to the venue's first account when `activeAccountId`
    // names an account on a different venue — and those two can disagree,
    // being one fact under two names. Building the subject from the raw id
    // instead would file this read's verdict under an id that does not own
    // these keys: nothing looking the account up would find it again, and the
    // panel would read `unconfigured` while a live balance sat on screen.
    const subject = subjectFor(provider);
    if (!subject) return;
    // The transports' own requirement, in one place: a Bitget set without a
    // passphrase cannot sign, so asking anyway spends a request to be told
    // nothing about a key we never sent.
    if (!hasCompleteCredentials(subject.keys, subject.exchange)) return;

    // BUG-0560: this read is the app's best evidence about whether the
    // credentials work, so it also records the verdict where the settings card
    // and the order panel can see it. The claim only tells the store that a
    // verdict is coming, so `verifyAccount` does not spend a second request on
    // the same answer; whether *this* caller records it is settled below, by
    // whoever actually performs the read.
    // One snapshot for the whole read. Taken above the single-flight call and
    // used both for the claim below and for the signed request inside the
    // callback, so `markVerifying` / `isCoolingDown` and the request can never be
    // talking about two different credential sets. `subject.keys` is a live
    // `$state` proxy and this callback can wait on a flight that was already
    // running, so reading it again further down would be reading a later value.
    const apiKey = subject.keys.key;
    const apiSecret = subject.keys.secret;
    const passphrase = subject.keys.passphrase;
    const fingerprint = credentialFingerprint({ key: apiKey, secret: apiSecret, passphrase });

    const { seq, release: releaseClaim } = accountVerification.readIssued(
        subject,
        fingerprint,
    );

    const key = accountFetchKey(trigger, provider, settingsState.activeAccountId ?? "");
    // BUG-0423: the same trigger firing on both mounted instances shares one
    // network round trip. Only the owner takes the ordering ticket (inside
    // the callback); joiners await the shared flight and write nothing, so
    // BUG-0412 sequencing between *different* triggers is untouched.
    try {
      await runAccountFetchOnce(key, async () => {
        // FEAT-0026. `hydrateBalance` below deliberately *merges*, preserving
        // the margin fields only the WS wallet channel supplies. That merge is
        // correct within one account and is cross-account blending across two,
        // so a response that outlived its session must not reach it.
        //
        // BUG-0412 folds the ordering guard into the same ticket: this
        // component is mounted twice (desktop + mobile) and reads on mount
        // *and* on a credentials change, so two of its own responses overlap
        // routinely and the older one used to land last and win.
        const ticket = accountReadOrder.begin();
        // A wallet push that arrives from here on is newer than the answer.
        const balanceWsAt = accountState.balanceWsAt;

        try {
          // FEAT-0405 A4 — same cutover as /api/positions above: the browser
          // signs, the server rebuilds its envelope comparison from
          // `buildAccountQueryParams`, and the secret stays on this side.
          const response = await exchangeSignedFetch({
            cachyPath: "/api/account",
            keys: {
              apiKey,
              apiSecret,
              passphrase,
            },
            venue: provider,
            payload: { exchange: provider },
            queryParams: buildAccountQueryParams(provider),
            headers: { "X-Provider": provider },
            fetchFn: appFetch,
          });
          const json = await response.json();
          // /api/account responds via jsonSuccess/jsonError
          // (src/utils/apiResponse.ts): { success: true, data: {...account
          // fields} } or { success: false, error: { code, message } } — not
          // the flat shape read here before this fix. `data.error` was always
          // undefined and `data` itself (rather than `data.data`) was assigned
          // to accountInfo, so every field silently stuck at its all-zero
          // initial state — indistinguishable from a genuinely empty account,
          // and never surfaced as an error either (BUG-0060).
          // Asked once, after the last `await` and before anything is
          // written, so an error result orders against a success result too: a
          // stale failure must not clear a fresher snapshot's numbers either.
          if (!accountReadOrder.mayApply(ticket)) return;

          const { data, code, message } = unwrapApiEnvelope<AccountInfo>(json);
          if (data === null) {
            errorAccount = translateError({ code, error: message });
            // BUG-0560: a venue that answered and refused is the one failure
            // that is really about the credentials. A `success: true` envelope
            // with no payload is not a refusal — it is a response this client
            // cannot read, and calling it `rejected` would blame the key for our
            // own parsing problem.
            accountVerification.recordFailure(
              subject,
              isVenueRefusal(json) ? "rejected" : "unreachable",
              { fingerprint, seq, errorCode: code },
            );
          } else {
            errorAccount = "";
            accountInfo = data;
            accountReadSeq = accountEpoch.seq;
            // available/margin/frozen also flow into accountState so
            // AccountSummary can prefer the WS-live balance channel over this
            // snapshot once it starts pushing (see activeAsset below); the
            // remaining fields here (bonus/transfer/positionMode/per-mode PnL)
            // have no WS equivalent and stay REST-only.
            if (accountState.balanceWsAt === balanceWsAt) {
              accountState.hydrateBalance(
                {
                  available: String(data.available),
                  margin: String(data.margin),
                  frozen: String(data.frozen),
                },
                "live",
              );
            }
            // FEAT-0068: the trade panel offers this as an editable control,
            // and this snapshot is the only place it arrives. Shared through
            // the store rather than re-fetched there.
            accountState.setPositionMode(data.positionMode);
            accountVerification.recordSuccess(subject, { fingerprint, seq });
          }
        } catch (error) {
          // The ticket is usually still unclaimed here — `appFetch` and
          // `response.json()` both run before `mayApply` above. But anything
          // thrown after a claim takes the same exit, so this asks whether
          // this read is still the newest instead of assuming it: silent only
          // when a newer read already landed. Keep fallible work out of the
          // window between the claim and this catch.
          if (!accountReadOrder.mayApply(ticket)) return;
          errorAccount = $_("apiErrors.generic");
          // The venue never answered, which is not the same as having refused
          // the key (BUG-0560) — the record keeps the two apart so the message
          // can name whose problem it is. The reason itself goes to the log: it
          // is our own transport's text, not something the venue said, and
          // nothing renders it.
          logger.debug(
            "api",
            `PositionsSidebar: ${provider} account read failed`,
            error instanceof Error ? error : undefined,
          );
          accountVerification.recordFailure(subject, "unreachable", { fingerprint, seq });
        }
      });
    } finally {
      // Every path out of the read above returns without recording — a
      // superseded session, an outranked ticket, a coalesced flight. The claim
      // is released regardless, or this account would never verify again.
      releaseClaim();
    }
  }

  onMount(() => {
    // Initial fetch to get the current state before WS takes over.
    // Paper mode needs no credentials — the book is local, and gating the
    // first read on API keys is why a paper account with none started empty.
    const provider = settingsState.apiProvider || "bitunix";
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
    const paper = paperAccountFeed();
    if (paper || (keys?.key && keys?.secret)) {
      fetchAccount("mount");
      fetchPositions();
      // The key effect below reads the venue's orders.
      if (paper) fetchPendingOrders();
    }
  });

  /*
   * FEAT-0327: the simulated history has no push channel either, and no WS
   * order-close event ever fires for it. The fill count is the signal — it
   * only ever moves when the simulator actually executed something, so this
   * refreshes on a fill rather than on every price tick.
   */
  $effect(() => {
    const fillCount = paperState.enabled ? paperState.fills.length : 0;
    if (fillCount === 0 || activeTab !== "history") return;
    untrack(() => fetchHistoryOrders());
  });

  // Order history has no WS push channel of its own — eagerly refresh it
  // when a WS order-close event lands while the user is looking at the tab,
  // instead of only picking up the fill on the next manual tab switch.
  $effect(() => {
    // BUG-0423: only the visible instance owns the single sync-callback slot.
    // A hidden instance registering here would overwrite the visible one's
    // callback with one that early-returns, silently dropping sync triggers.
    if (!fetchEnabled) return;
    accountState.registerOrderCloseCallback(() => {
      if (activeTab === "history") fetchHistoryOrders();
    });
    return () => accountState.registerOrderCloseCallback(null);
  });

  // A position that reaches the WS position channel before this component's
  // one-time onMount REST fetch (e.g. opened directly on the exchange while
  // Cachy was already running) gets created with entryPrice/liquidationPrice/
  // marginRate hard-defaulted to 0 — the WS channel never carries them. This
  // is accountState's signal to go get the real values from REST.
  $effect(() => {
    // BUG-0423: same single-owner reasoning as the order-close callback above.
    if (!fetchEnabled) return;
    accountState.registerSyncCallback((scope) => {
      if (scope !== "orders") {
        fetchAccount("sync");
        fetchPositions();
      }
      fetchPendingOrders({ quiet: true });
    });
    return () => accountState.registerSyncCallback(null);
  });

  // Load orders once per tab-activation, not on every openOrders reference
  // change — hydrateOpenOrders() always assigns a fresh array (even when
  // empty), so gating on `openOrders.length === 0` re-fires this effect
  // forever while the account genuinely has no open orders (the loader never
  // settles). `hasFetchedOrdersOnce` is reset whenever the tab is left, so
  // returning to it still refreshes exactly once.
  let hasFetchedOrdersOnce = $state(false);
  $effect(() => {
    if (activeTab === "orders") {
      if (!hasFetchedOrdersOnce) {
        hasFetchedOrdersOnce = true;
        untrack(() => fetchPendingOrders());
      }
    } else {
      hasFetchedOrdersOnce = false;
    }
  });

  let hasFetchedHistoryOnce = $state(false);
  $effect(() => {
    // History should only load once per tab-activation or via manual refresh
    if (activeTab === "history") {
      if (!hasFetchedHistoryOnce) {
        hasFetchedHistoryOnce = true;
        untrack(() => fetchHistoryOrders());
      }
    } else {
      hasFetchedHistoryOnce = false;
    }
  });

  // Watch for API key changes to re-trigger initial fetch
  $effect(() => {
    const provider = settingsState.apiProvider || "bitunix";
    const keys = keysForActiveAccount(settingsState.accounts, settingsState.activeAccountId, provider);
    // Only the *fetching* half is gated on credentials — you cannot fetch
    // without keys. The invalidation half moved to the session effect below,
    // because this guard meant a switch to an account with no credentials
    // never invalidated anything, and the previous account's data stayed on
    // screen under the new account's name.
    // `hasCompleteCredentials` and not a hand-rolled "key and secret" test:
    // this condition is also this effect's dependency list, so it has to read
    // every field a verdict depends on. Reading only two of them left a
    // passphrase-only edit on a Bitget account marking the verdict stale while
    // re-triggering nothing — the panel then reported a check in progress with
    // none running, and live entry stayed blocked until an unrelated keystroke.
    // The helper reads the passphrase exactly when the venue needs one, so a
    // passphrase edit on a Bitunix account still costs nothing.
    if (keys && hasCompleteCredentials(keys, provider)) {
      untrack(() => {
        fetchAccount("keys");
        fetchPositions();
        // One read for both instances: the list is in the shared store.
        if (fetchEnabled) fetchPendingOrders();
        if (activeTab === "history") fetchHistoryOrders();
      });
    }
  });

  /*
   * BUG-0423: the instance that becomes visible after a breakpoint flip
   * (hidden → shown) would otherwise stay empty — the keys-change effect
   * above does not refire on a prop change. Hydrate exactly once on the
   * false → true transition; the initial run is a no-op, so mounting never
   * double-fetches.
   */
  // Plain let, not $state: only `fetchEnabled` drives this effect; the
  // previous value needs no reactivity. Initialized to true so the initial
  // run is a no-op whether mounted visible or hidden (a hidden mount
  // corrects it to false without fetching).
  let wasFetchEnabled = true;
  $effect(() => {
    const now = fetchEnabled;
    const was = wasFetchEnabled;
    wasFetchEnabled = now;
    if (now && !was) {
      untrack(() => {
        fetchAccount("sync");
        fetchPositions();
        fetchPendingOrders();
      });
    }
  });

  // BUG-0954, BUG-1036: only the visible instance polls (BUG-0423), and only
  // while the page is in front; returning to it reads at once.
  $effect(() => {
    if (!fetchEnabled) return;
    const reconcile = () => {
      if (document.visibilityState === "hidden" || paperAccountFeed()) return;
      fetchPositions({ quiet: true });
      fetchPendingOrders({ quiet: true });
    };
    const timer = setInterval(reconcile, POSITIONS_POLL_MS);
    document.addEventListener("visibilitychange", reconcile);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reconcile);
    };
  });

  // Filter History
  let filteredHistoryOrders = $derived(
    settingsState.hideUnfilledOrders
      ? historyOrders.filter((o) => !isKnownUnfilled(o))
      : historyOrders,
  );

  function toggle() {
    isOpen = !isOpen;
  }

  function handleKeydown(event: KeyboardEvent, callback: () => void) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      callback();
    }
  }

  // FEAT-0057: the position cards show each position's active TP/SL, so the
  // plans have to be loaded when the cards are on screen — but only then, and
  // only when there is a position to annotate. `ensureFresh` is a no-op
  // inside its cache window and de-dupes concurrent callers, so this staying
  // reactive costs one request per window at most.
  $effect(() => {
    const shouldLoad = activeTab === "positions" && mappedPositions.length > 0;
    if (!shouldLoad) return;
    untrack(() => {
      tpSlState.ensureFresh();
    });
  });

  // Context Menu Handling
  function handleContextMenu(event: MouseEvent) {
    if (activeTab !== "positions") return;
    event.preventDefault();
    contextMenuX = event.clientX;
    contextMenuY = event.clientY;
    showContextMenu = true;
  }

  function setViewMode(mode: "detailed" | "focus") {
    settingsState.positionViewMode = mode;
    showContextMenu = false;
  }

  function closeContextMenu() {
    showContextMenu = false;
  }

  // Actions

  /*
   * FEAT-0256: opens the close dialog rather than closing outright. The order
   * itself is now placed by `ClosePositionModal`, which owns the quantity —
   * placing it here as well would mean two paths to the same order, and the
   * one here could only ever send the full size.
   *
   * Error reporting moved with it: the modal shows the exchange's own
   * rejection reason inline, which is what BUG-0062 needed and what a toast
   * fired from here would have replaced with a generic message.
   */
  function handleClosePosition(pos: OMSPosition) {
    closingPositionId = pos.positionId ?? null;
  }

  /*
   * FEAT-0330. The policy decides whether a human is asked; the gate decides
   * whether the order goes. Both run — this only chooses which of the two
   * paths reaches `runFlashClose`.
   *
   * When the confirmation is switched off there is no dialog and no
   * `confirmedAt`, which is correct: the gate only refuses an unconfirmed
   * action the policy actually wanted confirmed.
   */
  function handleFlashClose(pos: OMSPosition) {
    if (confirmationPolicyStore.requires("flash-close-position")) {
      flashClosingPositionId = pos.positionId ?? null;
      return;
    }
    // No dialog, so no later re-read: resolve the live row at execution time.
    // An id-less row is matched by symbol and side — both immutable for an
    // open position, and the fields flash close actually reads. The clicked
    // snapshot is never used: a row that is gone from the store has nothing
    // to close, so it is skipped rather than closed on a stale object.
    const live =
      livePosition(pos.positionId ?? null) ??
      mappedPositions.find((p) => p.symbol === pos.symbol && p.side === pos.side) ??
      null;
    if (live) void runFlashClose(live);
  }

  /**
   * The facts the dialog shows — the numbers a trader needs to recognise the
   * position they are about to close, and what closing it books.
   *
   * Read from the same `OMSPosition` the close will use, not re-derived: a
   * second derivation is a second chance to disagree with the screen.
   */
  const flashCloseFacts = $derived.by(() => {
    const pos = flashClosingPosition;
    if (!pos) return [];

    const pnl = pos.unrealizedPnl ?? new Decimal(0);
    return [
      // FEAT-0378: the account first — flash close is reachable from a chart
      // window where the sidebar chip is not in view.
      { label: $_("orderGate.fields.account"), value: activeAccountLabel() },
      { label: $_("positionsList.symbol"), value: pos.symbol },
      { label: $_("positionsList.side"), value: pos.side.toUpperCase() },
      { label: $_("positionsList.size"), value: formatDecimalDynamic(pos.amount, 4) },
      {
        label: $_("positionsList.markPrice"),
        value: pos.markPrice ? formatDecimalDynamic(pos.markPrice, 4) : "—",
      },
      {
        label: $_("positionsList.unrealizedPnl"),
        value: `${pnl.gt(0) ? "+" : ""}${formatDecimalDynamic(pnl, 4)}`,
        tone: pnl.isNegative() ? ("danger" as const) : ("success" as const),
      },
    ];
  });

  async function runFlashClose(pos: OMSPosition, confirmedAt?: number) {
    flashClosingPositionId = null;

    const side = pos.side.toLowerCase() === "short" ? "short" : "long";
    /*
     * Through the adapter, not `tradeService` directly: FEAT-0016 keeps
     * components off exchange-specific services, and
     * `exchange_boundary.test.ts` fails the build otherwise. The gate is
     * reached either way — the adapter adds no path around it.
     */
    const result = (await activeExchange().trading.flashClosePosition(
      pos.symbol,
      side,
      confirmedAt,
    )) as { success: boolean };

    if (result.success) {
      uiState.showToast($_("dashboard.alerts.closePositionSuccess"), "success");
      // Same reasoning as a full close: the exchange drops a closed
      // position's plans, and a cached stop on a position that no longer
      // exists is worse than no stop at all.
      tpSlState.invalidate();
    }
    // A failure has already been reported by `flashClosePosition`, which owns
    // the optimistic-order rollback and shows the gate's own refusal text.
  }

  function handleCloseSuccess() {
    closingPositionId = null;
    uiState.showToast($_("dashboard.alerts.closePositionSuccess"), "success");
    // The exchange cancels a closed position's plans; leaving them cached
    // would show a stop on a position that no longer exists. Still correct
    // for a partial close, which reduces the plans' scope.
    tpSlState.invalidate();
  }

  /*
   * BUG-0513 — the reachable end of `tradeService.closeAllPositions`.
   *
   * The confirmation (count, total notional) and the run live in the shared
   * flow; this only disables the button while it works. Deliberately
   * reachable while the kill switch is engaged — the gate permits bulk
   * closes in that state because blocking an exit mid-panic is worse than
   * allowing one, and a panic button that disappears in a panic is not one.
   */
  let closingAll = $state(false);
  let closeAllController: AbortController | null = null;

  $effect(() => {
    return () => {
      closeAllController?.abort("component-unmounted");
      closeAllController = null;
    };
  });

  async function handleCloseAll() {
    if (closingAll) return;
    closingAll = true;
    const controller = new AbortController();
    closeAllController = controller;
    try {
      await confirmAndCloseAllPositions(undefined, { signal: controller.signal });
    } finally {
      if (closeAllController === controller) closeAllController = null;
      closingAll = false;
    }
  }

  async function handleCancelOrder(orderId: string, symbol: string) {
    try {
        const res = (await activeExchange().trading.cancelOrder(symbol, orderId)) as { error?: string } | undefined;
        if (res && res.error) {
            const error = safeVenueText(res.error);
            uiState.showError($_("dashboard.alerts.cancelOrderError", { values: { error } }) || `Cancel failed: ${error}`);
        } else {
             uiState.showToast($_("dashboard.alerts.cancelOrderSuccess") || "Order cancelled", "success");
             fetchPendingOrders();
        }
    } catch (e: unknown) {
        // Prefer rawMessage on BitunixApiError — `e.message` carries the i18n
        // key "apiErrors.generic" and would render as a literal string otherwise.
        const msg = getDisplayMessage(e, $_);
        uiState.showError(msg || $_("dashboard.alerts.cancelOrderError"));
    }
  }

  /** FEAT-0070: opens the create-or-edit TP/SL dialog for a position. */
  function handleTpSl(pos: OMSPosition) {
    tpSlCreatePositionId = pos.positionId ?? null;
  }

  function handleTpSlCreateSuccess() {
    tpSlCreatePositionId = null;
    uiState.showToast($_("dashboard.alerts.tpslCreated"), "success");
  }

  /*
   * BUG-0347: the dialogs below must never hold a stale `OMSPosition`. A
   * snapshot captured at click time froze its mark price and PnL at that
   * instant — exactly the numbers a trader reads to decide whether to close,
   * so a position that moved while the dialog was open showed the wrong
   * picture. Only the identity is stored; the object is re-read from
   * `mappedPositions` on every price tick, so the modal re-renders with the
   * live values and closes itself if the position disappears (a full close
   * from here or the venue).
   */
  function livePosition(id: string | null): OMSPosition | null {
    // A WS push that omits `positionId` makes the store write the literal
    // string "undefined" (see `updatePositionFromWs`). That is not an
    // identity — matching on it would let a dialog latch onto the wrong
    // position — so it is rejected here rather than trusted.
    if (!id || id === "undefined" || id === "null") return null;
    return mappedPositions.find((p) => p.positionId === id) ?? null;
  }

  /** The position whose close dialog is open, or null (FEAT-0256). */
  let closingPositionId = $state<string | null>(null);
  let closingPosition = $derived(livePosition(closingPositionId));
  /** FEAT-0330 — set while the flash-close confirmation is open. */
  let flashClosingPositionId = $state<string | null>(null);
  let flashClosingPosition = $derived(livePosition(flashClosingPositionId));

  /*
   * FEAT-0026: clear what this component caches for itself.
   *
   * `historyOrders` and `accountInfo` are component `$state`, so
   * `accountState.reset()` cannot reach them — a switch would leave the
   * previous account's fills and account summary rendered under the new
   * account's name. Keyed on the session rather than on the credentials,
   * because switching *to* an account with no keys is exactly the case the
   * old credential guard skipped.
   *
   * `flashClosingPosition` goes too: it holds a position from the account
   * being left, and its dialog is open. The gate would refuse the resulting
   * order — correctly — but a refusal the trader cannot interpret is a worse
   * outcome than the dialog closing when the ground moves under it.
   *
   * Registers no listener, so there is nothing to return.
   */
  /**
   * A tab the venue does not have cannot stay active. The content chain has no
   * `{:else}` and now also tests the capability itself, so without this guard
   * the tab strip would highlight nothing while the panel rendered empty — the
   * state this effect removes. It is reachable at runtime because the sidebar
   * is not remounted when the account or venue changes. Written as a guard
   * rather than a reset inside the account-switch effect, so it holds however
   * the capability is lost.
   */
  $effect(() => {
    if (activeTab === "tpsl" && !canPlaceStandaloneTpSl) activeTab = "positions";
  });

  $effect(() => {
    void accountEpoch.seq;
    untrack(() => {
      historyOrders = [];
      accountInfo = {
        available: 0,
        margin: 0,
        totalUnrealizedPnL: 0,
        marginCoin: "USDT",
        frozen: 0,
        transfer: 0,
        bonus: 0,
        positionMode: "",
        crossUnrealizedPNL: 0,
        isolationUnrealizedPNL: 0,
      };
      errorAccount = "";
      errorPositions = "";
      // Tab-gated fetches re-run on the next visit instead of showing the
      // previous account's rows.
      hasFetchedOrdersOnce = false;
      hasFetchedHistoryOnce = false;
      // Close every dialog. The deriveds already hide them while no position
      // matches, but a stale id would re-open its dialog on returning to the
      // same account, so all five are cleared, not just the one that happens
      // to be handled here.
      closingPositionId = null;
      flashClosingPositionId = null;
      tpSlCreatePositionId = null;
      adjustMarginPositionId = null;
      addingPositionId = null;
    });
  });

  /** The position whose TP/SL create dialog is open, or null (FEAT-0070). */
  let tpSlCreatePositionId = $state<string | null>(null);
  let tpSlCreatePosition = $derived(livePosition(tpSlCreatePositionId));

  /** The position whose margin dialog is open, or null (FEAT-0068). */
  let adjustMarginPositionId = $state<string | null>(null);
  let adjustMarginPosition = $derived(livePosition(adjustMarginPositionId));

  /** FEAT-0068: opens the add/withdraw-margin dialog for a position. */
  function handleAdjustMargin(pos: OMSPosition) {
    adjustMarginPositionId = pos.positionId ?? null;
  }

  /** The position whose scale-in dialog is open, or null (FEAT-0334). */
  let addingPositionId = $state<string | null>(null);
  let addingPosition = $derived(livePosition(addingPositionId));

  /**
   * Whether the active venue accepts scaling into an open position
   * (FEAT-0017). Read here, once, and handed down as the presence or absence
   * of the list's `onadd` prop — so the control is not merely disabled on a
   * venue that cannot take it, it is not there.
   */
  const canAddToPosition = $derived(activeExchange().capabilities.addToPosition);

  /**
   * FEAT-0017: whether a stop and target can be placed as a standalone request
   * after the entry. Bitget answers false, and every TP/SL verb on that adapter
   * is refused on `supports.tpSl: false` — so the row must not offer the
   * control at all (FEAT-0023), the same call already made for `addToPosition`
   * below.
   *
   * One fact, two controls: the row button that places a plan and the tab that
   * lists them. A venue that cannot be given a stop has none to list, so the
   * two go together — and the list read is deliberately non-throwing on an
   * unsupported venue (`fetchTpSlOrders` returns `[]` there, on purpose, so it
   * cannot raise a dialog), which means a tab kept on such a venue would sit
   * permanently empty and never once say why.
   *
   * `$derived`, not a snapshot: this has to follow an account or venue switch
   * at runtime, and the sidebar is not remounted when that happens.
   */
  const canPlaceStandaloneTpSl = $derived(activeExchange().capabilities.tpSlStandalone);

  /** FEAT-0334: opens the scale-in dialog for a position. */
  function handleAdd(pos: OMSPosition) {
    addingPositionId = pos.positionId ?? null;
  }

  /*
   * The new size and average entry are not written here. The dialog's preview
   * was Cachy's arithmetic on an estimated fill; the private position channel
   * pushes the exchange's own figures, and those win. Keeping the computed
   * average on screen after the order went out would leave a believed number
   * competing with the venue's — the failure FEAT-0334 names explicitly.
   */
  function handleAddSuccess() {
    addingPositionId = null;
    uiState.showToast($_("positionsList.addSubmitted"), "success");
  }

  /*
   * The new margin is not written here. `adjustPositionMargin` asks for a
   * resync and the private position channel pushes the exchange's own
   * number; a value computed in the dialog would be a second, competing
   * source for the same field.
   */
  function handleAdjustMarginSuccess() {
    adjustMarginPositionId = null;
    uiState.showToast($_("exchange.accountSettings.marginAdjusted"), "success");
  }
</script>

<svelte:window onclick={closeContextMenu} />

<div
  class="bg-[var(--bg-secondary)] rounded-xl shadow-lg border border-[var(--border-color)] flex flex-col transition-all duration-300 relative z-20 w-full"
  class:h-auto={isOpen}
  class:h-12={!isOpen}
>
  <!-- Header / Toggle -->
  <div
    class="p-3 flex justify-between items-center bg-[var(--bg-tertiary)] cursor-pointer select-none border-b border-[var(--border-color)] rounded-t-xl"
    class:rounded-b-xl={!isOpen}
    onclick={toggle}
    onkeydown={(e) => handleKeydown(e, toggle)}
    role="button"
    tabindex="0"
    aria-expanded={isOpen}
  >
    <div class="flex items-center gap-2 min-w-0">
      <h3 class="font-bold text-sm text-[var(--text-primary)]">
        {$_("dashboard.marketActivity")}
      </h3>
      <!-- FEAT-0026: flash close, cancel order and the TP/SL controls all
           live under this header, and none of them named an account. The
           header stays visible when the panel is collapsed. -->
      <ActiveAccountChip compact />
    </div>
    <div
      class="text-[var(--text-secondary)] transform transition-transform duration-200"
      class:rotate-180={!isOpen}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        class="h-4 w-4"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          d="M19 9l-7 7-7-7"
        />
      </svg>
    </div>
  </div>

  {#if isOpen}
    <!-- Account Summary -->
    <AccountSummary
      available={activeAsset ? activeAsset.available : accountRead ? accountInfo.available : null}
      margin={activeAsset ? activeAsset.margin : accountRead ? accountInfo.margin : null}
      pnl={totalUnrealizedPnl}
      pnlStale={totalPnlStale}
      currency={accountInfo.marginCoin}
      frozen={activeAsset ? activeAsset.frozen : accountRead ? accountInfo.frozen : null}
      transfer={accountInfo.transfer}
      bonus={accountInfo.bonus}
      positionMode={accountInfo.positionMode}
      crossUnrealizedPNL={accountInfo.crossUnrealizedPNL}
      isolationUnrealizedPNL={accountInfo.isolationUnrealizedPNL}
      isolationFrozen={activeAsset?.isolationFrozen}
      crossFrozen={activeAsset?.crossFrozen}
      expMoney={activeAsset?.expMoney}
      totalPositionSize={totalPositionSize}
      error={accountNotice ? "" : errorAccount}
      notice={accountNotice}
      noticeUrgent={liveBalanceSync.problem === "rejected"}
    />

    <!-- Tabs -->
    <div
      class="flex border-b border-[var(--border-color)] bg-[var(--bg-primary)]"
    >
      <button
        class="flex-1 py-2 text-xs font-bold transition-colors border-b-2"
        class:text-[var(--accent-ink)]={activeTab === "positions"}
        class:border-[var(--accent-ink)]={activeTab === "positions"}
        class:text-[var(--text-secondary)]={activeTab !== "positions"}
        class:border-transparent={activeTab !== "positions"}
        data-testid="tab-positions"
        data-active={activeTab === "positions"}
        onclick={() => (activeTab = "positions")}
        oncontextmenu={handleContextMenu}
      >
        {$_("dashboard.positions")} ({accountState.positions.length})
      </button>
      <button
        class="flex-1 py-2 text-xs font-bold transition-colors border-b-2"
        class:text-[var(--accent-ink)]={activeTab === "orders"}
        class:border-[var(--accent-ink)]={activeTab === "orders"}
        class:text-[var(--text-secondary)]={activeTab !== "orders"}
        class:border-transparent={activeTab !== "orders"}
        data-testid="tab-orders"
        data-active={activeTab === "orders"}
        onclick={() => (activeTab = "orders")}
      >
        {$_("dashboard.orders")} ({openOrders.length})
      </button>
      <!-- FEAT-0808 — a bot that is armed and waiting is none of the other
           tabs, so it gets its own before the record tabs. No count in the
           label: the tab is a projection over the store, and the rows say
           more than a number would. -->
      <button
        class="flex-1 py-2 text-xs font-bold transition-colors border-b-2"
        class:text-[var(--accent-ink)]={activeTab === "bots"}
        class:border-[var(--accent-ink)]={activeTab === "bots"}
        class:text-[var(--text-secondary)]={activeTab !== "bots"}
        class:border-transparent={activeTab !== "bots"}
        data-testid="tab-bots"
        data-active={activeTab === "bots"}
        onclick={() => (activeTab = "bots")}
      >
        {$_("dashboard.bots")}
      </button>
      {#if canPlaceStandaloneTpSl}
        <button
          class="flex-1 py-2 text-xs font-bold transition-colors border-b-2"
          class:text-[var(--accent-ink)]={activeTab === "tpsl"}
          class:border-[var(--accent-ink)]={activeTab === "tpsl"}
          class:text-[var(--text-secondary)]={activeTab !== "tpsl"}
          class:border-transparent={activeTab !== "tpsl"}
          data-testid="tab-tpsl"
          data-active={activeTab === "tpsl"}
          onclick={() => (activeTab = "tpsl")}
        >
          {$_("dashboard.tpsl")}
        </button>
      {/if}
      <button
        class="flex-1 py-2 text-xs font-bold transition-colors border-b-2"
        class:text-[var(--accent-ink)]={activeTab === "history"}
        class:border-[var(--accent-ink)]={activeTab === "history"}
        class:text-[var(--text-secondary)]={activeTab !== "history"}
        class:border-transparent={activeTab !== "history"}
        data-testid="tab-history"
        data-active={activeTab === "history"}
        onclick={() => (activeTab = "history")}
      >
        {$_("dashboard.history")}
      </button>
    </div>

    <!-- Content Area -->
    <div class="bg-[var(--bg-secondary)] rounded-b-xl">
      {#if accountNotice && (activeTab === "positions" || activeTab === "orders" || activeTab === "tpsl")}
        <p
          class="px-3 pt-2 text-xs text-[var(--warning-ink)]"
          data-testid="account-lists-outdated"
        >
          {$_("dashboard.account.listsOutdated")}
        </p>
      {/if}
      {#if activeTab === "positions"}
        <PositionsList
          positions={mappedPositions}
          loading={loadingPositions}
          error={errorPositions}
          onclose={handleClosePosition}
          onflashClose={handleFlashClose}
          oncloseAll={closingAll ? undefined : handleCloseAll}
          ontpSl={canPlaceStandaloneTpSl ? handleTpSl : undefined}
          onadjustMargin={handleAdjustMargin}
          onadd={canAddToPosition ? handleAdd : undefined}
          botOwners={botOwners}
          onshowbot={showBotsTab}
          highlightPositionId={highlightPositionId}
        />
      {:else if activeTab === "bots"}
        <BotsList
          onshowposition={paperState.enabled ? showBotPosition : undefined}
          pricedPositions={mappedPositions}
        />
      {:else if activeTab === "orders"}
        <OpenOrdersList
          oncancel={handleCancelOrder}
          orders={openOrders}
          loading={loadingOrders}
          error={errorOrders}
          gridNames={gridNamesById}
          gridOrderOwners={gridOrderOwners}
        />
      {:else if activeTab === "tpsl" && canPlaceStandaloneTpSl}
        <TpSlList isActive={activeTab === "tpsl"} />
      {:else if activeTab === "history"}
        {#if hasPositionHistory}
          <div class="flex gap-1 px-2 pt-2">
            {#each [["orders", $_("dashboard.positionHistory.viewOrders")], ["positions", $_("dashboard.positionHistory.viewPositions")]] as const as [view, label] (view)}
              <button
                type="button"
                class={[
                  "min-h-6 px-2 py-0.5 text-11px font-medium rounded",
                  historyView === view
                    ? "bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)]"
                    : "text-[var(--text-secondary)]",
                ]}
                aria-pressed={historyView === view}
                data-testid="history-view-{view}"
                onclick={() => (historyView = view)}
              >
                {label}
              </button>
            {/each}
          </div>
        {/if}
        {#if hasPositionHistory && historyView === "positions"}
          <PositionHistoryList />
        {:else}
        <OrderHistoryList
          orders={filteredHistoryOrders}
          loading={loadingHistory}
          loadingMore={loadingMoreHistory}
          hasMore={historyHasMore}
          error={errorHistory}
          onrefresh={() => fetchHistoryOrders({ append: false })}
          onloadmore={handleLoadMoreHistory}
          onrangechange={handleHistoryRangeChange}
        />
        {/if}
      {/if}
    </div>
  {/if}
</div>

{#if showContextMenu}
  <div
    class="fixed z-[var(--z-popover)] bg-[var(--bg-tertiary)] border border-[var(--border-color)] shadow-xl rounded py-1 w-40 text-xs"
    style="top: {contextMenuY}px; left: {contextMenuX}px;"
  >
    <div
      class="px-3 py-1 text-[var(--text-secondary)] font-bold border-b border-[var(--border-color)] mb-1"
    >
      {$_("dashboard.viewMode")}
    </div>
    <button
      class="w-full text-left px-3 py-1.5 hover:bg-[var(--bg-secondary)] text-[var(--text-primary)] flex justify-between"
      onclick={() => setViewMode("detailed")}
    >
      {$_("dashboard.detailed")}
      {#if settingsState.positionViewMode === "detailed"}✓{/if}
    </button>
    <button
      class="w-full text-left px-3 py-1.5 hover:bg-[var(--bg-secondary)] text-[var(--text-primary)] flex justify-between"
      onclick={() => setViewMode("focus")}
    >
      {$_("dashboard.focus")}
      {#if settingsState.positionViewMode === "focus"}✓{/if}
    </button>
  </div>
{/if}

{#if flashClosingPosition}
  <ConfirmActionModal
    isOpen={true}
    action="flash-close-position"
    facts={flashCloseFacts}
    irreversible={true}
    onconfirm={(confirmedAt) => {
      const pos = flashClosingPosition;
      if (pos) void runFlashClose(pos, confirmedAt);
    }}
    oncancel={() => (flashClosingPositionId = null)}
  />
{/if}

{#if closingPosition}
  <ClosePositionModal
    position={closingPosition}
    onclose={() => (closingPositionId = null)}
    onsuccess={handleCloseSuccess}
  />
{/if}

{#if tpSlCreatePosition}
  <TpSlCreateModal
    position={tpSlCreatePosition}
    onclose={() => (tpSlCreatePositionId = null)}
    onsuccess={handleTpSlCreateSuccess}
  />
{/if}

{#if addingPosition}
  <AddToPositionModal
    position={addingPosition}
    onclose={() => (addingPositionId = null)}
    onsuccess={handleAddSuccess}
  />
{/if}

{#if adjustMarginPosition}
  <AdjustMarginModal
    position={adjustMarginPosition}
    onclose={() => (adjustMarginPositionId = null)}
    onsuccess={handleAdjustMarginSuccess}
  />
{/if}
