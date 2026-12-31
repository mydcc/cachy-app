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

<!--
  FEAT-0021 — placing the position the calculator just sized.

  Everything here reads from `tradeState.currentTradeData`, the calculator's
  own output, so the numbers submitted are the numbers displayed. The
  FEAT-0011 gate re-derives them anyway and refuses a mismatch; this panel
  does not get to be the only thing standing between a typo and an order.

  Order types and time-in-force come from `exchangeCapabilities`, which serves
  each venue's own declaration (FEAT-0017). An unsupported option is shown
  disabled with a reason rather than omitted, because a missing control looks
  like a missing feature. The gate reads the same declarations, so a control
  this panel gets wrong is still refused before transport.
-->

<script lang="ts">
  import { Decimal } from "decimal.js";
  import { untrack } from "svelte";
  import Button from "../shared/Button.svelte";
  import { _ } from "../../locales/i18n";
  import { accountState } from "../../stores/account.svelte";
  import {
    accountVerification,
    credentialPresence,
    ensureCurrent,
    subjectFor,
    VERIFICATION_INPUT_DEBOUNCE_MS,
  } from "../../stores/accountVerification.svelte";
  import { tradeState } from "../../stores/trade.svelte";
  import { resultsState } from "../../stores/results.svelte";
  import { settingsState } from "../../stores/settings.svelte";
  import { activeAccountLabel } from "../../stores/settings/activeAccount";
  import { paperState } from "../../stores/paperTrading.svelte";
  import { modalState } from "../../stores/modal.svelte";
  import { uiState } from "../../stores/ui.svelte";
  import { toastService } from "../../services/toastService.svelte";
  import {
    capabilitiesOf,
    supportsOrderType,
    unsupportedReasonKey,
    unsupportedTimeInForceReasonKey,
    type OrderEntryType,
    type TimeInForce,
  } from "../../services/exchangeCapabilities";
  import { stopLossPlacement } from "../../services/exchange/stopLossPlacement";
  import {
    orderPlacementService,
    narrowTradeType,
    type PlacementResult,
  } from "../../services/orderPlacementService";
  import { activeExchange } from "../../services/exchange";
  import { OrderStatusUnknownError, TradeError } from "../../services/trade/tradeErrors";
  import { logger } from "../../services/logger";
  import { extractEntryErrorDetail, formatVenueActionError } from "../../utils/errorUtils";
  import { BitunixApiError, venueCodeText } from "../../services/trade/tradeErrors";
  import ActiveAccountChip from "../shared/ActiveAccountChip.svelte";
  import { translateRefusal, isAccountStateCurrent } from "../../services/orderGate";
  import { marketState, META_FETCH_RETRY_MS } from "../../stores/market.svelte";
  import { normalizeSymbol } from "../../utils/symbolUtils";
  import { isSameSymbol } from "../../lib/symbolInputs";
  import { normalizeMarginMode } from "../../utils/marginMode";
  import { parseDecimal } from "../../utils/utils";
  import { formatDecimalDynamic, groupThousands } from "../../lib/i18n/formatDecimal";
  import { describeStaleness } from "../../lib/tradeStaleness";
  import { tradeCalculator } from "../../services/tradeCalculator.svelte";
  import type { TranslationKey } from "../../locales/schema";

  const exchange = $derived(settingsState.apiProvider);
  const caps = $derived(capabilitiesOf(exchange));
  // BUG-0649 — the note has to agree with the gate. `attached` means nothing to
  // warn about, so no branch renders for it.
  const stopPlacement = $derived(
    // BUG-0649, paper half: a paper order never reaches the venue, so the
    // venue's ability to carry a stop is not its question. The gate exempts
    // paper for the same reason (`orderGate.verify`), and a warning the gate
    // would not act on is the shape of this defect all over again.
    paperState.enabled ? "attached" : stopLossPlacement(caps),
  );
  /**
   * BUG-0649 — the note has to answer a second question too: is there a stop to
   * talk about at all? The gate asks exactly this (`orderGate.ts:977` — a
   * positive Decimal, with zero and missing alike meaning none).
   *
   * Gating on capability alone put "clear the stop to send the order
   * deliberately unprotected" on every Bitget entry, including the many that
   * carry no stop — an instruction that cannot be carried out, on the same
   * screen, for the same trader this defect was observed on. The gate would not
   * have refused either. That is this bug's own shape, reintroduced by its own
   * fix: the panel saying something the gate will not act on. (The instruction
   * itself is gone since BUG-0648: sizing needs a stop, so no venue promises
   * a cleared stop as a path anymore.)
   *
   * `$derived.by` because `data` is declared further down; the closure runs at
   * read time, once every binding is initialised.
   */
  const stopRequested = $derived.by(
    () => data?.stopLossPrice instanceof Decimal && data.stopLossPrice.gt(0),
  );
  const tifSupported = $derived(caps.timeInForce.length > 0);

  /**
   * BUG-0648 — `data` is the last calculation that *succeeded*, and nothing
   * nulls it when a later one is refused: `clearResults()` resets
   * `resultsState`, never `tradeState`. So clearing the stop can leave `data`
   * still carrying it, and the summary still showing a size derived from it.
   *
   * `submit()` builds the order from `data`, and the gate compares the payload
   * against the intent that same `data` produced — so it cannot see the
   * disagreement. `orderGate.ts:1872` does the same for leverage: it compares
   * `payload.leverage` with `displayed.leverage`, and both arrive from `data`.
   * Everywhere else the gate is the right place; this is the exception, and the
   * reason is structural rather than a matter of taste.
   *
   * The comparison itself lives in `lib/tradeStaleness.ts`, shared with the
   * journal path (`app.addTrade`), so the two can never disagree on what
   * counts as stale. It covers every field the calculation *consumes*, not
   * the ones that happened to come to mind. `positionSize` and
   * `requiredMargin` are functions of account size, risk percentage, entry
   * price, stop, leverage and fees (`calculatorService.ts:478-492`), so
   * guarding four of those six left the same defect one field over.
   */
  const staleness = $derived.by(() => describeStaleness(data, tradeState));
  const staleInputs = $derived(staleness.stale);
  /**
   * A queued microtask recalculation explains a transient mismatch between
   * the form and `currentTradeData`. `staleInputs` still blocks a submit with
   * those figures — only the note is held back, so the trader is not shown
   * "not current" on every keystroke for a discrepancy the calculator is
   * about to resolve on its own.
   */
  const calcPending = $derived(tradeCalculator.pending);
  /**
   * One key for the summary note and the submit refusal reason, read in both
   * spots, so what the panel shows and what the click refusal says cannot
   * desync. Specific only when the cleared stop is the *sole* disagreement —
   * any other moved field falls back to the generic mismatch.
   */
  const staleReasonKey = $derived(
    (staleness.stopCleared
      ? "orderEntry.notes.staleStopCleared"
      : "orderEntry.notes.staleCalculation") as TranslationKey,
  );

  let entryType = $state<OrderEntryType>("market");
  let timeInForce = $state<TimeInForce>("GTC");
  let submitting = $state(false);
  const tifVisible = $derived(entryType === "limit");
  let result = $state<PlacementResult | null>(null);

  /*
   * The time-in-force as it applies to the venue that is actually active.
   *
   * `apiProvider` changes at runtime and the raw selection outlives the
   * switch: picking POST_ONLY on Bitunix and moving to Bitget left a
   * maker-only instruction sitting on a venue that declares no time-in-force
   * at all. "Maker only" quietly becoming "whatever fills" is a different
   * order — different fill, different fee.
   *
   * Derived rather than reset through an `$effect`, so the submitted value
   * cannot lag the venue by an effect tick. `timeInForce` stays the user's
   * raw choice; this is what the order is built from, and it is always
   * consistent with `caps` by construction.
   *
   * The fallback is always GTC, never the venue's first declared value.
   * Reaching for `caps.timeInForce[0]` would look tidier and is a trap: a
   * venue declaring `["IOC", …]` would hand an unasked-for IOC to a trader who
   * selected nothing, and IOC cancels whatever does not fill immediately. GTC
   * is the only value that is neutral — it is what an order does anyway with
   * no constraint attached, and the one `orderPlacementService` may drop
   * without changing how the order executes. A venue that cannot take even
   * that gets refused by the gate, loudly, which beats inventing a value
   * nobody chose.
   */
  const effectiveTimeInForce = $derived<TimeInForce>(
    caps.timeInForce.includes(timeInForce) ? timeInForce : "GTC",
  );

  // Trigger is omitted since Bitunix does not support trigger orders via API
  const ALL_TYPES: OrderEntryType[] = ["market", "limit"];

  /*
   * FEAT-0253 — the calculator has to know the entry order type, because a
   * market entry is a taker fill and a limit entry a maker fill, and the entry
   * fee follows that.
   *
   * Published to the store rather than read back from it: this panel stays the
   * only writer and keeps rendering from its own local state, so it does not
   * depend on the store to show which button is active. The same one-way
   * mirror the leverage and fee fields use.
   */
  $effect(() => {
    tradeState.entryOrderType = entryType;
  });

  function selectOrderType(t: OrderEntryType) {
    entryType = t;
    if (t === "market") {
      settingsState.autoUpdatePriceInput = true;
      const currentSym = tradeState.symbol;
      if (currentSym) {
        const norm = normalizeSymbol(currentSym, exchange === "bitget" ? "bitget" : "bitunix");
        const livePrice = marketState.data[norm]?.lastPrice;
        if (livePrice) {
          tradeState.entryPrice = new Decimal(livePrice).toString();
        }
      }
    }
  }

  const data = $derived(tradeState.currentTradeData);

  const levDecimal = $derived(parseDecimal(tradeState.leverage));
  const marginCost = $derived(
    data && data.positionSize instanceof Decimal && data.entryPrice instanceof Decimal && levDecimal.gt(0)
      ? data.positionSize.mul(data.entryPrice).div(levDecimal)
      : null
  );

  const meta = $derived(
    data?.symbol ? marketState.symbolMeta[normalizeSymbol(data.symbol, exchange || "bitunix")] : undefined,
  );

  const hasMeta = $derived(
    exchange !== "bitunix" || meta !== undefined,
  );

  const tradingAvailable = $derived(
    !meta || (meta.symbolStatus === "OPEN" && meta.isApiSupported !== false),
  );

  const isBelowMinVolume = $derived(
    meta?.minTradeVolume && data?.positionSize instanceof Decimal
      ? data.positionSize.lt(new Decimal(meta.minTradeVolume))
      : false,
  );

  const isAboveMaxVolume = $derived.by(() => {
    if (!meta || !(data?.positionSize instanceof Decimal)) return false;
    const max = entryType === "market" ? meta.maxMarketOrderVolume : meta.maxLimitOrderVolume;
    return max ? data.positionSize.gt(new Decimal(max)) : false;
  });

  const volumeValid = $derived(!isBelowMinVolume && !isAboveMaxVolume);

  // The calculator's margin-exceeded flag (required margin above the
  // displayed account balance). The warning is already shown next to the
  // results; offering the order anyway would ask the gate to refuse what
  // the panel can see (BUG-0549).
  const marginFunded = $derived(!resultsState.isMarginExceeded);

  // The same check against the balance for the active mode — required
  // margin above the free USDT the gate will measure. This is the state
  // AC3 names: the calculator flag above compares against the typed account
  // size, which can differ from the wallet in either direction. Unknown —
  // balance not loaded, wrong mode's snapshot on hand (BUG-0565), or the
  // calculator produced no margin figure — never disables: the panel is
  // only a hint, the gate stays the authority and refuses what it measures.
  //
  // Best-effort hint, intentionally unpaired: this pairs the trade store
  // with the account store across time boundaries, so it may disagree with
  // the gate's recomputation for a moment. It must never become
  // enforcement — only the gate's own measurement refuses.
  const liveAvailable = $derived(
    accountState.readUsdtBalance(paperState.enabled ? "paper" : "live")
      ?.available,
  );
  const liveMarginFunded = $derived.by(() => {
    if (
      data?.requiredMargin instanceof Decimal &&
      liveAvailable instanceof Decimal
    ) {
      // A non-finite reading measures nothing — same rule as the gate:
      // don't disable, the unmeasured hint below says why.
      if (!liveAvailable.isFinite()) return true;
      return data.requiredMargin.lte(liveAvailable);
    }
    return true;
  });
  // No live reading to compare against: the gate records an
  // `availableMarginUnmeasured` skip and the venue decides (IDEA-0563).
  const balanceUnmeasured = $derived(
    data?.requiredMargin instanceof Decimal &&
      (liveAvailable === undefined ||
        (liveAvailable instanceof Decimal && !liveAvailable.isFinite())),
  );
  // Live-only shortfall: the typed balance covers the margin but the wallet
  // does not — the state where the calculator flag stays green while the
  // control stays disabled.
  const liveMarginShortfall = $derived(
    data?.requiredMargin instanceof Decimal &&
      liveAvailable instanceof Decimal &&
      data.requiredMargin.gt(liveAvailable),
  );

  /*
   * BUG-0560: the panel used to be ready whenever the calculator had a size and
   * the wallet could cover it, so live order entry was offered on credentials
   * nobody had ever presented to the exchange. Now it needs a verdict from a
   * read that came back — and, per the panel's own contract, it says why.
   *
   * Two deliberate exclusions, because the gate remains the authority:
   * paper mode consults nothing (the simulated book needs no credentials, and
   * AC5 requires that it not start asking), and a *rejected* credential is not
   * this panel's business either — the gate refuses an order the venue will not
   * accept, with a far more specific message than "unverified" could be. What
   * the panel adds is the case the gate cannot see: an account whose state is
   * simply unknown, where the old panel said nothing at all.
   */
  const verificationSubject = $derived(
    subjectFor(exchange === "bitget" ? "bitget" : "bitunix"),
  );
  const accountVerificationStatus = $derived(
    accountVerification.statusFor(verificationSubject),
  );
  // Everything that is not a verdict blocks. That is `unconfigured` too, which
  // this used to wave through on the argument that "no credential" cannot
  // coexist with a live balance — it can. `accountState` keeps its balance
  // hydrated after the key fields are cleared, and the sidebar is what
  // hydrates it, so the panel would have gone live on a funded account with no
  // credential behind it. The gate refuses such an order at submit, so this is
  // defence in depth rather than the last line — but AC4 says "unknown or
  // stale", and an account nobody has read is exactly that.
  //
  // `rejected` is the one state left open, on purpose: the gate has something
  // better to say about it than this panel could — the venue's own refusal,
  // which names the actual problem. That reasoning is about `failure:
  // "rejected"`, where the venue named a reason; for `failure: "unreachable"`
  // there is nothing to pass on, and this panel stays silent anyway rather than
  // duplicating the card's wording. If it ever does word that state, the
  // exemption needs revisiting rather than inheriting this sentence.
  const accountUnverified = $derived(
    !paperState.enabled &&
      accountVerificationStatus !== "verified" &&
      accountVerificationStatus !== "rejected",
  );

  // Why live entry is blocked, when the reason is the credentials themselves.
  // Three situations, three sentences, because they are three different problems
  // and this panel used to fold them into one. A Bitget account with a key and a
  // secret and no passphrase is missing the one field its venue needs, and
  // telling it "no API credentials configured" invites a trader to delete the two
  // fields that were fine.
  const credentialsPresence = $derived(
    credentialPresence(verificationSubject),
  );
  const credentialIssue = $derived.by(() => {
    if (credentialsPresence === "none") return "none";
    if (credentialsPresence !== "incomplete") return null;
    // The passphrase only exists on the Bitunix form's absence; a Bitget
    // trader has never seen one and would not know what to type.
    return exchange === "bitget" ? "passphrase" : "incomplete";
  });

  // Make sure a verdict exists whenever the panel is on screen, so the state
  // above resolves to something instead of staying unknown until the trader
  // presses a disabled button. Cheap when a verdict is current; one signed read
  // when it is missing, expired or about edited credentials.
  //
  // All three credential fields are read, not just the key, because this effect
  // is the only thing that re-asks. The fingerprint hashes all three, so editing
  // the passphrase on its own does make the verdict stale — and with the key as
  // the only dependency, nothing re-ran: the panel reported a check in progress
  // while none was running, and live entry stayed blocked until an unrelated
  // keystroke or an account switch.
  //
  // Debounced, because these reads are signed and the fields being watched are
  // text inputs. Every character typed into a field that already has content
  // changes the fingerprint, so every character is a different credential set as
  // far as the store is concerned, and it would spend one request per keystroke.
  // Waiting for the typing to settle asks the same question once. The store's
  // own retry floor cannot do this: it has no way to tell a rotated key from a
  // key mid-keystroke, because a read is never issued for a half-empty set at all.
  $effect(() => {
    if (paperState.enabled) return;
    void verificationSubject?.id;
    void verificationSubject?.keys.key;
    void verificationSubject?.keys.secret;
    void verificationSubject?.keys.passphrase;
    void accountVerificationStatus;
    const provider = exchange === "bitget" ? "bitget" : "bitunix";
    const handle = setTimeout(
        () => untrack(() => void ensureCurrent(provider)),
        VERIFICATION_INPUT_DEBOUNCE_MS,
    );
    return () => clearTimeout(handle);
  });

  // Owns the store's clock. This panel is mounted unconditionally by the app
  // shell, which makes it the one place that can hold the tick for as long as
  // the app is open; without a live clock the derived freshness comparison has
  // no reactive input, so an expired verdict would keep reading `verified` for
  // as long as the tab stayed open. The tick moves one number — no request, no
  // venue, no verdict — and the effect above re-runs when the window closes.
  $effect(() => accountVerification.startClock());

  // The calculator produces a size only when the inputs make one derivable.
  // AC 1: Trading-pair metadata is available in a store before submit action is enabled.
  // AC 3: Below minTradeVolume or above max order volume disables submit action.
  // AC 4: symbolStatus != OPEN or isApiSupported == false shows trading as unavailable.
  const ready = $derived(
    data !== null &&
      data.positionSize instanceof Decimal &&
      data.positionSize.gt(0) &&
      hasMeta &&
      tradingAvailable &&
      volumeValid &&
      !resultsState.refused &&
      marginFunded &&
      liveMarginFunded &&
      !accountUnverified,
  );

  // BUG-1021 — `submit()` refuses stale figures and says why, so the button
  // stays clickable for that, but it does not look ready.
  const blockedByStale = $derived(ready && staleInputs && !calcPending);

  // An unreadable trade direction is not a long: the control stays
  // disabled, the summary falls back to notReady, and submit returns
  // early — three independent walls before entrySideOf's contract throw.
  const tradeDirectionKnown = $derived(
    data !== null && narrowTradeType(data.tradeType) !== null,
  );

  // BUG-0628 — the refetch must key off the trade input, not the calculator
  // output. The calculator refuses without metadata (no orderable size), so
  // `data` is null exactly when a refetch is most needed; gating on
  // `data?.symbol` deadlocks after a silently failed fetch (no further
  // trading-pairs request, panel stuck on notReady + noSymbolMeta).
  // `metaRetryTick` re-arms one attempt per store cooldown, because nothing
  // else re-fires once the calculator has refused. `fetchKeyedMeta`
  // deduplicates concurrent callers, so this cannot become a fetch storm.
  let metaRetryTick = $state(0);
  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- bare read registers the retry driver as an effect dependency
    metaRetryTick;
    const venue = exchange === "bitget" ? "bitget" : "bitunix";
    const needed = tradeState.symbol || data?.symbol;
    if (!needed) return;
    // Ask the store for the wait, not for a boolean (BUG-0961). A failed
    // attempt writes its state, which re-runs this effect after the cleanup
    // cleared the timer; `metaRetryDelay` then answers with the remaining
    // cooldown, so the retry is re-armed instead of ending in a cooldown with
    // no timer. `null` means the cached entry belongs to the active venue and
    // there is nothing left to do.
    const key = normalizeSymbol(needed, venue);
    const wait = marketState.metaRetryDelay(key, venue);
    if (wait === null) return;
    if (wait === 0) void activeExchange().account.fetchTradingPairInfo(needed);
    const timer = setTimeout(() => {
      metaRetryTick += 1;
    }, wait > 0 ? wait : META_FETCH_RETRY_MS);
    return () => clearTimeout(timer);
  });

  const typeLabel = (t: OrderEntryType) =>
    $_(`orderEntry.type.${t}` as TranslationKey);

  /**
   * How an outcome reads to the trader.
   *
   * A gate refusal has to go through `translateRefusal`: its messages name the
   * field and the numbers that disagreed, so translating the bare key leaves
   * literal `{field}` and `{age}` on screen.
   */
  function errorText(r: PlacementResult): string {
    if (r.refusal) {
      return translateRefusal(r.refusal, (key, options) =>
        $_(key as TranslationKey, options),
      );
    }
    return $_((r.errorKey ?? "orderEntry.errors.entryRejected") as TranslationKey);
  }

  /**
   * The exchange's own text, when there is any (BUG-0953 / FEAT-0985).
   *
   * Delegates to `formatVenueActionError` with the order-entry panel policy:
   * no length cap, masks sensitive tokens (`SIGNING_*`, `Bearer`, >=32-char
   * hex, bare JWT, base64/key-value secrets) to `apiErrors.generic`,
   * translates dotted i18n keys (falling back to `apiErrors.generic` when
   * unknown, throwing, or containing unresolved `{identifier}` placeholders),
   * and preserves raw venue prose without truncation (single-line whitespace
   * normalized, keeping any ICU-like `{...}` braces untouched).
   */
  function detailText(detail: string | null | undefined): string {
    return formatVenueActionError(detail, {
      t: (key, vars) => $_(key, vars),
      maxLength: null,
      fallbackKey: null,
      translateDottedKeys: true,
      suppressPlaceholders: "translated",
      placeholderFallback: "generic",
    });
  }

  /** The venue's detail, led by the translation of its code when one exists. */
  function venueDetail(r: PlacementResult): string {
    const detail = detailText(r.errorDetail);
    if (!detail) return detail;
    return (
      venueCodeText(r.errorDetailKey, detail, (key) => $_(key as TranslationKey)) ??
      detail
    );
  }

  function rejectionToastText(r: PlacementResult): string {
    const base = errorText(r);
    if (
      r.refusal ||
      !r.errorDetail ||
      (r.errorKey && r.errorKey !== "orderEntry.errors.entryRejected")
    ) {
      return base;
    }
    const detail = venueDetail(r);
    if (!detail || detail === base) {
      return base;
    }
    return $_("orderEntry.errors.entryRejectedWithReason", {
      values: { reason: detail },
    });
  }

  function isAccountStateStale(): boolean {
    return !isAccountStateCurrent(tradeState.remoteAccountStateAt);
  }

  async function submit() {
    if (!ready || !data || submitting || !tradeDirectionKnown) return;

    /*
     * BUG-0648 — refuse before anything is built. The gate cannot catch this:
     * it compares the payload against the intent, and both come from `data`.
     */
    if (staleInputs) {
      // Composed, not restated: the clause naming the disagreement lives once,
      // in `staleReasonKey`, which the persistent note below reads too. Two
      // keys in two languages saying the same thing is four strings to keep
      // in sync, and the note and the click refusal would eventually disagree
      // on screen.
      uiState.showError(
        $_("orderEntry.errors.staleCalculation", {
          values: { reason: $_(staleReasonKey) },
        }),
      );
      return;
    }

    // BUG-0507: the guard belongs where it is checked. Set before the
    // confirmation dialog — the await below lasts as long as the trader
    // takes to answer, and for that whole window the flag used to stay
    // false with the button enabled. The existing finally clears it on
    // every exit path, including cancel.
    submitting = true;
    try {
      const isPaper = paperState.enabled;
      // BUG-0555 — one normalized fact set feeds BOTH the confirmation
      // text below and the EntryPlan further down, so the trader confirms
      // exactly what is sent. Derived here, before the modal call — never
      // re-read from inputs afterwards.
      //
      // Absence rules (same as the service's): a stop counts as present
      // only when it is a positive Decimal — empty AND zero both render
      // the explicit no-stop-loss key, never a numeric zero. A TP leg
      // counts only when its price is a positive Decimal; zero legs render
      // the explicit no-take-profit state, not silence. The plan carries
      // prices only (EntryPlan.takeProfits is Decimal[] — portions are
      // not part of the payload), so the payload stays prices-only while
      // the confirmation shows each leg with its configured portion from
      // the same normalized targets.
      const legs = (data.targets ?? []).filter(
        (t) => t.price instanceof Decimal && t.price.gt(0),
      );
      const takeProfits = legs.map((t) => t.price);
      // Portion of the position closed at this leg, as configured in the
      // calculator targets (50 → "50%"). A missing/unreadable portion
      // renders explicitly, never as a silent zero.
      const formatLegPercent = (value: unknown): string =>
        value instanceof Decimal && value.isFinite()
          ? `${value.toString()}%`
          : "—";
      const quotePrecision = meta?.quotePrecision ?? 2;
      const stopLossPrice = data.stopLossPrice;
      const stopPresent =
        stopLossPrice instanceof Decimal && stopLossPrice.gt(0);
      const leverage = data.leverage;
      const leveragePresent =
        leverage instanceof Decimal && leverage.gt(0);
      const marginMode = tradeState.remoteMarginMode;
      const venueLeverage = tradeState.remoteLeverage;
      const { accountSize, riskPercentage } = data;
      const facts = {
        symbol: data.symbol,
        tradeType: data.tradeType,
        qty: data.positionSize,
        entryPrice: data.entryPrice,
        stopLossPrice,
        leverage,
        marginMode,
        takeProfits,
        side: $_(
          (data.tradeType === "short"
            ? "orderEntry.side.short"
            : "orderEntry.side.long") as TranslationKey,
        ),
        entryTypeLabel: typeLabel(entryType),
        takeProfitText:
          legs.length > 0
            ? legs
                .map((t, i) =>
                  $_("orderEntry.confirm.takeProfitLeg", {
                    values: {
                      index: String(i + 1),
                      price: formatDecimalDynamic(t.price, quotePrecision),
                      percent: formatLegPercent(t.percent),
                    },
                  }),
                )
                .join(", ")
            : $_("orderEntry.confirm.noTakeProfit"),
        stopText: stopPresent
          ? formatDecimalDynamic(stopLossPrice, quotePrecision)
          : $_("orderEntry.confirm.noStopLoss"),
        leverageText: leveragePresent
          ? marginMode
            ? $_("orderEntry.confirm.leverageLine", {
                values: {
                  leverage: leverage.toString(),
                  marginMode,
                },
              })
            : $_("orderEntry.confirm.leverageLineNoMode", {
                values: { leverage: leverage.toString() },
              })
          : $_("orderEntry.confirm.leverageUnknown"),
      };
      const confirmed = await modalState.show(
        isPaper
          ? $_("orderEntry.confirm.titlePaper")
          : $_("orderEntry.confirm.titleLive"),
        $_("orderEntry.confirm.message", {
          values: {
            account: isPaper
              ? $_("header.paperMode.badge")
              : activeAccountLabel(),
            side: facts.side,
            qty: facts.qty.toString(),
            symbol: facts.symbol,
            type: facts.entryTypeLabel,
            takeProfit: facts.takeProfitText,
            stop: facts.stopText,
            leverage: facts.leverageText,
          },
        }),
        "confirm",
      );
      if (confirmed !== true) return;

      // Cleared on confirm only: a cancelled dialog leaves the previous
      // result banner exactly as it was.
      result = null;
      // The gate refuses an entry whose leverage/margin-mode read is older
      // than its limit, and nothing refreshes that read except a symbol
      // change — so a panel left open for a minute refuses every order and
      // tells the trader to refresh something they have no control over.
      // Re-read it here instead. A failed read leaves the old timestamp to
      // age out, so the gate still refuses rather than being talked round.
      if (!isPaper && isAccountStateStale()) {
        await activeExchange().account.fetchLeverageMarginMode(facts.symbol);
      }

      // BUG-1016: the trader confirmed these figures for this symbol. If the
      // form has moved on, nothing is sent. Nor is it when the venue names a
      // margin mode the dialog did not, or a leverage that is neither the
      // form's nor the one it had already named when the dialog opened.
      const readLeverage = tradeState.remoteLeverage;
      const leverageMoved =
        readLeverage !== undefined &&
        !(venueLeverage !== undefined && readLeverage.eq(venueLeverage)) &&
        !(leveragePresent && readLeverage.eq(leverage));
      const marginModeMoved =
        tradeState.remoteMarginMode !== undefined &&
        normalizeMarginMode(tradeState.remoteMarginMode) !== normalizeMarginMode(marginMode);
      if (
        !isSameSymbol(tradeState.symbol, facts.symbol) ||
        (!isPaper && (leverageMoved || marginModeMoved))
      ) {
        uiState.showError(
          $_("orderEntry.errors.staleCalculation", {
            values: { reason: $_("orderEntry.notes.staleCalculation") },
          }),
        );
        return;
      }

      result = await orderPlacementService.placeEntryGroup({
        exchange,
        symbol: facts.symbol,
        // BUG-0494 — a clicked order is manual provenance. Required on the
        // plan so no call site can omit it and silently take the live path.
        origin: "manual",
        // BUG-0550 — EntryPlan.tradeType is "long" | "short" while the
        // calculator's tradeType stays a free string. An unreadable spelling
        // is not a long: tradeDirectionKnown already disabled the control
        // and guarded submit, so this fallback below is unreachable — it
        // exists only because the union demands a direction.
        tradeType: narrowTradeType(facts.tradeType) ?? "long",
        entryType,
        qty: facts.qty,
        entryPrice: facts.entryPrice,
        stopLossPrice: facts.stopLossPrice,
        takeProfits: facts.takeProfits,
        accountSize,
        riskPercentage,
        leverage: facts.leverage,
        marginMode: facts.marginMode,
        accountStateAt: tradeState.remoteAccountStateAt,
        timeInForce: entryType === "limit" ? effectiveTimeInForce : undefined,
      });

      if (result.unprotected || result.protectionKnown === false) {
        // The one outcome this whole flow exists to make impossible to miss.
        // A toast is not enough on its own, so the banner below stays until
        // the next submission.
        toastService.error(errorText(result));
      } else if (!result.entryPlaced) {
        toastService.error(rejectionToastText(result));
      } else {
        toastService.success($_("orderEntry.placed"));
      }
    } catch (e) {
      /*
       * BUG-0651. The outcome banner below renders the same string —
       * `errorText` falls back to `orderEntry.errors.entryRejected` when there
       * is no `errorKey`, and this branch sets none.
       *
       * It is not enough on its own, so this call stays. The banner lives
       * inside `{#if result}`, and `result` is null until the moment this
       * block assigns it — so on the first submission the alert node is
       * inserted into the accessibility tree together with its text. That is
       * the construct live-region guidance calls unreliable: some readers stay
       * silent when the node and its content arrive at once. The shared error
       * surface is the opposite case — permanently in the DOM, text only
       * changes — which is why it is the one that can be relied on here.
       *
       * If both ever do speak, the trader hears the rejection twice: once
       * polite and queued, once assertive. That is the trade, taken knowingly
       * against a refusal that otherwise can go unheard on the money path.
       */
      // PA-01: a timed-out (or half-open) request may have reached the
      // venue. Do not present it as a plain rejection — the status is
      // unknown, and the reconciliation above re-reads what is actually
      // there. The trader must not be told the order failed and retry it.
      logger.error("market", "[PlaceOrderPanel] submit failed", e);
      const isStatusUnknown = (e instanceof OrderStatusUnknownError || (e instanceof TradeError && e.code === "ORDER_STATUS_UNKNOWN"));
      uiState.showError(
        $_(isStatusUnknown ? "orderEntry.errors.statusUnknown" : "orderEntry.errors.entryRejected"),
      );
      result = {
        entryPlaced: false,
        stopLoss: "none",
        takeProfit: "none",
        unprotected: false,
        errorKey: isStatusUnknown ? "orderEntry.errors.statusUnknown" : "orderEntry.errors.entryRejected",
        errorDetail: isStatusUnknown ? undefined : extractEntryErrorDetail(e),
        errorDetailKey: e instanceof BitunixApiError ? e.messageKey : undefined,
      };
    } finally {
      submitting = false;
    }
  }
</script>

<div>
  <!-- FEAT-0026: the state that decides where the money goes, written on the
       surface that sends it. -->
  <div class="flex items-center justify-between gap-2 flex-wrap">
    <h2 class="section-header min-w-0 flex-1"><span>{$_("orderEntry.title")}</span><span class="shrink-0"><ActiveAccountChip /></span></h2>
  </div>

  <!-- Order type & TimeInForce row -->
  <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
    <div class="flex items-center gap-2">
      {#each ALL_TYPES as t (t)}
        {@const exchangeSupports = supportsOrderType(exchange, t)}
        <!-- FEAT-0612 escape: segmented control (class:active underline) — the primitive has no selected state -->
        <button
          class="type-btn"
          class:active={entryType === t}
          disabled={!exchangeSupports}
          title={!exchangeSupports ? $_(unsupportedReasonKey(exchange, t) as TranslationKey) : undefined}
          onclick={() => selectOrderType(t)}
        >
          {typeLabel(t)}
        </button>
      {/each}
    </div>

    <!--
      Shown disabled rather than omitted where the venue declares no
      time-in-force. A control that vanishes reads as a missing feature in
      Cachy; a disabled one with a reason says the venue does not take it.
      Same rule as the order-type buttons beside it.

      Always rendered, even for market entries: in market mode the wrapper
      is visibility-hidden, so it keeps its exact box and the rows below
      never jump when the order type switches. Hidden content stays out of
      the accessibility tree via aria-hidden.
    -->
      <div
        class="flex items-center gap-1.5 min-w-0 shrink-0"
        class:invisible={!tifVisible}
        aria-hidden={!tifVisible}
        title={!tifSupported
          ? $_(unsupportedTimeInForceReasonKey(exchange) as TranslationKey)
          : undefined}
      >
        <label for="order-tif" class="text-xs font-semibold text-[var(--text-secondary)] whitespace-nowrap shrink-0">
          {$_("orderEntry.timeInForce")}
        </label>
        <!--
          The reason is also on the control itself, not only as a hover on the
          wrapper: a disabled select is never focusable, so a title attribute
          reaches a mouse and nothing else. `aria-label` puts the same sentence
          in the accessibility tree, where a screen reader still announces it.
        -->
        <select
          id="order-tif"
          bind:value={timeInForce}
          disabled={!tifSupported}
          aria-label={!tifSupported
            ? $_(unsupportedTimeInForceReasonKey(exchange) as TranslationKey)
            : $_("orderEntry.timeInForce")}
          class="input-field text-xs py-1 px-2 min-w-0 input-field-xs"
        >
          {#each caps.timeInForce as tif (tif)}
            <option value={tif}>{tif}</option>
          {/each}
          {#if !tifSupported}
            <option value={timeInForce}>{$_("orderEntry.timeInForceNone")}</option>
          {/if}
        </select>
      </div>
  </div>

  <!-- What will be sent, from the calculator -->
  <!-- BUG-1021: a refused calculation names its reason in the app's error
       line. The figures of an earlier one, and a second note, stay away. -->
  {#if resultsState.refused}
    <!-- nothing -->
  {:else if data && data.positionSize instanceof Decimal && data.positionSize.gt(0) && tradeDirectionKnown}
    <dl class="summary">
      <div><dt>{$_("orderEntry.summary.size")}</dt><dd>{formatDecimalDynamic(data.positionSize, meta?.basePrecision ?? 4)}</dd></div>
      {#if marginCost}
        <div><dt>{$_("dashboard.margin")}</dt><dd>{formatDecimalDynamic(marginCost, 2)}</dd></div>
      {/if}
      <div><dt>{$_("orderEntry.summary.entry")}</dt><dd>{formatDecimalDynamic(data.entryPrice, meta?.quotePrecision ?? 2)}</dd></div>
      <div><dt>{$_("orderEntry.summary.stop")}</dt><dd>{formatDecimalDynamic(data.stopLossPrice, meta?.quotePrecision ?? 2)}</dd></div>
    </dl>

    <!--
      BUG-0648, second half. This is the same comparison `submit()` refuses on,
      so the figures on screen and the send decision can no longer disagree.

      The numbers stay. Blanking the summary would empty it on every keystroke
      while a recalculation is briefly incomplete — worse than showing them
      labelled, because a trader who can see that a figure is old can act on it,
      while a trader staring at an empty panel cannot tell that anything was
      calculated at all. Same reasoning as the BUG-0649 note below: state it
      here, where the numbers are, not only on the click that was refused.
    -->
    {#if staleInputs && !calcPending}
      <p class="note warn">{$_(staleReasonKey)}</p>
    {/if}

    <!--
      BUG-0649. Which note depends on both capability flags, and the gate reads
      the same pair (`orderGate.ts`, `unplaceableStop`). Asking only
      `!caps.tpSlAtEntry` is what put "the stop is placed as a second request" on
      a venue that cannot send a separate request — the gate refused it one click
      later, on the same screen. The decision lives in `stopLossPlacement` so the
      two call sites cannot answer different questions again.
    -->
    {#if stopRequested && stopPlacement === "separate"}
      <p class="note warn">{$_("orderEntry.notes.noAttachedProtection")}</p>
    {:else if stopRequested && stopPlacement === "unprotected"}
      <p class="note warn">{$_("orderEntry.notes.unprotectedEntry")}</p>
    {/if}

    {#if !hasMeta}
      <p class="note">{$_("orderEntry.errors.metadataLoading")}</p>
    {:else if meta && !tradingAvailable}
      <div class="outcome danger" role="alert" style="margin-bottom: var(--space-3);">
        <strong>{$_("orderEntry.errors.tradingUnavailable")}</strong>
        {#if meta.symbolStatus && meta.symbolStatus !== "OPEN"}
          <span class="detail">{$_("dashboard.symbolInfo.statusStop")}: {meta.symbolStatus}</span>
        {:else if meta.isApiSupported === false}
          <span class="detail">{$_("dashboard.symbolInfo.apiNotSupported")}</span>
        {/if}
      </div>
    {:else if accountUnverified}
      <p class="note warn" role="status">
        {#if credentialIssue === "passphrase"}
          {$_("orderEntry.errors.accountPassphraseMissing")}
        {:else if credentialIssue === "incomplete"}
          {$_("orderEntry.errors.accountCredentialsIncomplete")}
        {:else if credentialIssue === "none"}
          {$_("orderEntry.errors.accountCredentialsMissing")}
        {:else}
          {$_("orderEntry.errors.accountUnverified")}
        {/if}
      </p>
    {:else if balanceUnmeasured}
      <p class="note">{$_("orderEntry.notes.balanceUnmeasured")}</p>
    {:else if liveMarginShortfall && data?.requiredMargin instanceof Decimal && liveAvailable instanceof Decimal}
      <p class="note warn">
        {$_("orderEntry.notes.liveMarginShortfall", {
          values: {
            actual: groupThousands(data.requiredMargin.toString()),
            limit: groupThousands(liveAvailable.toString()),
          },
        })}
      </p>
    {:else if isBelowMinVolume}
      <p class="note warn">{$_("orderEntry.errors.belowMinTradeVolume", { values: { min: groupThousands(String(meta?.minTradeVolume ?? "")) } })}</p>
    {:else if isAboveMaxVolume}
      <p class="note warn">{$_("orderEntry.errors.exceedsMaxOrderVolume", { values: { max: groupThousands(String((entryType === "market" ? meta?.maxMarketOrderVolume : meta?.maxLimitOrderVolume) ?? "")) } })}</p>
    {/if}
  {:else}
    <p class="note">{$_("orderEntry.notReady")}</p>
  {/if}

  <!-- `submit-btn` has no rule any more; it stays as the anchor nine component
       suites query (`button.submit-btn`), so the migration does not rewrite
       money-path tests (FEAT-0612). -->
  <Button
    variant={paperState.enabled ? "success" : "accent"}
    size="lg"
    extraClasses={`submit-btn w-full uppercase tracking-[0.03em]${blockedByStale ? " opacity-50 cursor-not-allowed" : ""}`}
    refusesWithReason={blockedByStale}
    disabled={!ready || !tradeDirectionKnown || submitting}
    onClick={submit}
  >
    {#if submitting}
      {$_("orderEntry.submitting")}
    {:else if paperState.enabled}
      {$_("orderEntry.submitPaper")}
    {:else}
      {$_("orderEntry.submitLive")}
    {/if}
  </Button>

  <!-- Outcome -->
  {#if result}
    {#if result.unprotected || result.protectionKnown === false}
      <div class="outcome danger" role="alert">
        <strong
          >{$_(
            result.protectionKnown === false
              ? result.unprotected
                ? "orderEntry.errors.protectionUnknownTitle"
                : "orderEntry.errors.targetUnknownTitle"
              : "orderEntry.errors.unprotectedTitle",
          )}</strong
        >
        <p>{errorText(result)}</p>
      </div>
    {:else if result.entryPlaced}
      <div class="outcome ok">
        {$_("orderEntry.result.placed", {
          values: {
            stop: $_(`orderEntry.protection.${result.stopLoss}` as TranslationKey),
            target: $_(`orderEntry.protection.${result.takeProfit}` as TranslationKey),
          },
        })}
      </div>
    {:else}
      {@const detail =
        result.errorDetail &&
        !result.refusal &&
        result.errorKey !== "orderEntry.errors.statusUnknown"
          ? venueDetail(result)
          : ""}
      <div class="outcome danger" role="alert">
        {errorText(result)}
        {#if detail}
          <span class="detail">{detail}</span>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  /* This panel titles a live action, not a section: normal case. Scoped,
     so the global uppercase .section-header everywhere else is untouched. */
  .section-header {
    text-transform: none;
  }
  .type-btn {
    padding: 0.35rem 0.6rem;
    font-size: 0.8125rem;
    font-weight: var(--font-bold);
    border: none;
    border-bottom: 2px solid transparent;
    border-radius: 0;
    background: transparent;
    color: var(--text-secondary);
    transition: all 0.15s;
    cursor: pointer;
  }
  .type-btn:hover:not(:disabled) {
    color: var(--text-primary);
  }
  .type-btn.active {
    color: var(--accent-ink);
    border-bottom-color: var(--accent-ink);
  }
  .type-btn:disabled {
    opacity: 0.75;
    cursor: not-allowed;
  }
  .summary {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.35rem;
    margin-bottom: var(--space-3);
    background: var(--bg-tertiary);
    padding: var(--space-2) 0.6rem;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border-color);
  }
  .summary dt {
    font-size: 0.625rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
  }
  .summary dd {
    margin: 0;
    font-family: monospace;
    font-size: 0.8125rem;
    font-weight: var(--font-semibold);
    color: var(--text-primary);
    word-break: break-all;
  }
  .note {
    font-size: var(--type-2xs);
    color: var(--text-secondary);
    margin-bottom: var(--space-3);
  }
  .note.warn {
    color: var(--warning-ink);
  }
  .outcome {
    margin-top: var(--space-3);
    padding: 0.6rem;
    border-radius: var(--radius-lg);
    font-size: var(--text-xs);
    border: 1px solid;
  }
  .outcome.ok {
    border-color: var(--success-ink);
    color: var(--success-ink);
  }
  .outcome.danger {
    border-color: var(--danger-ink);
    color: var(--danger-ink);
    font-weight: var(--font-bold);
  }
  .outcome .detail {
    display: block;
    margin-top: var(--space-1);
    font-weight: 400;
    word-break: break-word;
  }
</style>
