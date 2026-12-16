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

<!-- Test host: lets a test change the desk search after the list is mounted. -->
<script lang="ts">
    import { _ } from "../../../locales/i18n";
    import ManagePanel from "./ManagePanel.svelte";

    let query = $state("");
</script>

<input
    data-testid="host-query"
    bind:value={query}
    aria-label={$_("dashboard.alerts.manageList.searchLabel")}
/>
<ManagePanel view="alerts" {query} />
