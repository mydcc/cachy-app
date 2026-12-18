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
  The reference a price threshold is typed against (moved here from the Price
  tab by FEAT-0843, so every price condition in the list carries it).

  Without it the trader types a level blind, and a fixed example is a typo by
  orders of magnitude on any coin that is not Bitcoin. The ticker, because it
  is the one price every surface shares; a quote that is not provably fresh
  is left out rather than shown as the market.
-->

<script lang="ts">
    import type { Decimal } from "decimal.js";
    import { _, locale } from "../../../locales/i18n";
    import { intlTagFor } from "../../../lib/i18n/intlTag";
    import { formatDecimalFixed } from "../../../lib/i18n/formatDecimal";
    import { parsePriceThreshold } from "../../../lib/alerts/priceFormLeaf";
    import { resolveMarketQuote } from "../../../services/priceResolution";
    import { marketState } from "../../../stores/market.svelte";
    import { settingsState } from "../../../stores/settings.svelte";
    import { normalizeSymbol } from "../../../utils/symbolUtils";
    import { formatApiNum } from "../../../utils/utils";

    let {
        symbol,
        threshold,
        id,
        onshown,
    }: {
        symbol: string;
        /** The threshold as typed; the distance shows once it parses. */
        threshold: string;
        /** For the input's `aria-describedby`. */
        id?: string;
        /** Told whether the hint is on screen, so nothing points at an absent id. */
        onshown?: (shown: boolean) => void;
    } = $props();

    /** A quiet market writes no ticker, so freshness is re-read on a clock. */
    const QUOTE_REFRESH_MS = 1_000;

    let lastPrice = $state<Decimal | null>(null);
    $effect(() => {
        const refresh = () => {
            const key = normalizeSymbol(symbol, settingsState.apiProvider || "bitunix");
            const data = marketState.data[key];
            const quote = resolveMarketQuote(
                {
                    lastPrice: data?.lastPrice,
                    lastPriceUpdatedAt: data?.lastPriceUpdatedAt,
                    lastPriceSource: data?.lastPriceSource,
                },
                Date.now(),
            );
            lastPrice = quote.price && !quote.stale ? quote.price : null;
            onshown?.(lastPrice !== null);
        };
        refresh();
        const timer = setInterval(refresh, QUOTE_REFRESH_MS);
        return () => clearInterval(timer);
    });

    /** How far the typed level sits from the last price, signed, in percent. */
    let distance = $derived.by(() => {
        const level = parsePriceThreshold(threshold);
        if (!lastPrice || !level || !level.gt(0) || lastPrice.isZero()) return null;
        const percent = level.minus(lastPrice).div(lastPrice).times(100);
        return formatDecimalFixed(percent, 2, intlTagFor($locale), { signed: true });
    });
</script>

{#if lastPrice}
    <span class="hint" {id} data-testid="last-price-hint">
        {distance === null
            ? $_("dashboard.alerts.price.lastPriceHint", { values: { price: formatApiNum(lastPrice) } })
            : $_("dashboard.alerts.price.lastPriceDistance", {
                  values: { price: formatApiNum(lastPrice), distance },
              })}
    </span>
{/if}

<style>
    .hint {
        color: var(--text-secondary);
        font-size: var(--text-xs);
        font-variant-numeric: tabular-nums;
    }
</style>
