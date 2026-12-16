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
  Test-only host for `BotsTab` (FEAT-0847). The desk's filter drives `view`;
  a test changes it on the same mounted instance through `botsTabHost`, so a
  draft that must survive a filter switch is tested on one component, not
  on two mounts.
-->

<script module lang="ts">
    export const botsTabHost = $state<{ view: "signals" | "grids" | "all"; query: string }>({
        view: "all",
        query: "",
    });
</script>

<script lang="ts">
    import BotsTab from "./BotsTab.svelte";

    let {
        onactive,
    }: {
        onactive?: (counts: {
            active: number;
            available: boolean;
            signals: number;
            grids: number;
        }) => void;
    } = $props();
</script>

<BotsTab view={botsTabHost.view} query={botsTabHost.query} {onactive} />
