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
  /* The price fields bound to the real store, as in routes/+page.svelte. */
  import TradeSetupInputs from "../TradeSetupInputs.svelte";
  import { tradeState } from "../../../stores/trade.svelte";
</script>

<TradeSetupInputs
  bind:symbol={tradeState.symbol}
  bind:entryPrice={tradeState.entryPrice}
  bind:useAtrSl={tradeState.useAtrSl}
  bind:atrValue={tradeState.atrValue}
  bind:atrMultiplier={tradeState.atrMultiplier}
  bind:stopLossPrice={tradeState.stopLossPrice}
  bind:atrMode={tradeState.atrMode}
  bind:atrTimeframe={tradeState.atrTimeframe}
  atrFormulaDisplay=""
  showAtrFormulaDisplay={false}
  isPriceFetching={false}
  isAtrFetching={false}
  symbolSuggestions={[]}
  showSymbolSuggestions={false}
/>
