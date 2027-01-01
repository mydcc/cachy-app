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
  import { marketState } from "../../stores/market.svelte";
  import { settingsState } from "../../stores/settings.svelte";
  import { keysForActiveAccount } from "../../stores/settings/accounts";
  import { paperState } from "../../stores/paperTrading.svelte";
  import { _ } from "../../locales/i18n";

  // Paper trading uses nothing the private stream delivers, and without keys
  // there is no private stream to miss.
  let hasAccountStream = $derived.by(() => {
    if (paperState.enabled) return false;
    const keys = keysForActiveAccount(
      settingsState.accounts,
      settingsState.activeAccountId,
      settingsState.apiProvider,
    );
    return Boolean(keys?.key && keys?.secret);
  });

  // Market data decides the dot. With market data flowing, a private stream
  // that is not (positions and orders may be old) turns it orange.
  let wsStatus = $derived.by(() => {
    const market = marketState.connectionStatus;
    const account = marketState.accountStreamStatus;
    if (market !== "connected" || !hasAccountStream) return market;
    return account === null || account === "connected" ? market : "reconnecting";
  });

  // Map status to theme variables
  let statusColor = $derived(
    wsStatus === "connected"
      ? "var(--success-ink)"
      : wsStatus === "connecting" || wsStatus === "reconnecting"
        ? "var(--warning-ink)"
        : "var(--danger-ink)",
  );

  // Detailed status text for tooltip
  let statusText = $derived(
    wsStatus === "connected"
      ? $_("connection.connected")
      : wsStatus === "connecting"
        ? $_("connection.connecting")
        : wsStatus === "reconnecting"
          ? $_("connection.reconnecting")
          : $_("connection.disconnected"),
  );

  let isAnimated = $derived(wsStatus !== "connected");
</script>

<div
  class="absolute top-2 right-2 md:top-4 md:right-4 flex gap-1 items-center z-50"
>
  <div
    class="rounded-full transition-colors duration-300"
    class:animate-pulse={isAnimated}
    style="width: var(--indicator-size); height: var(--indicator-size); background-color: {statusColor};"
    title={$_("connection.webSocket", { values: { statusText } })}
  ></div>
</div>

<style>
</style>
