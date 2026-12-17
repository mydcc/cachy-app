/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/*
 * Compile-time type boundary assertions for FEAT-0987 (`VenueOrderId`).
 *
 * `tsconfig.json` excludes `*.test.ts`, so `@ts-expect-error` guards inside
 * Vitest files are never checked by `npm run check` (`svelte-check`). Keeping
 * these assertions in a non-test `.ts` module ensures `svelte-check` / `tsc`
 * fail with TS2578 if `VenueOrderId`, `ModifyTpSlParams.orderId`, or
 * `TradingPort.modifyTpSlOrder` ever widens back to `string`.
 *
 * Nothing imports this module and it contains only type imports, so it emits
 * zero runtime code into production bundles.
 */

import type {
    ResolveTpSlDragOrderIdOptions,
    ResolveTpSlOrderIdOptions,
    TpSlOrderIdResolution,
    VenueOrderId,
    resolveTpSlDragOrderId,
    resolveTpSlOrderId,
} from "./tpslNormalize";
import type { ModifyTpSlParams } from "./trade/tpSlService";
import type { TradingPort } from "./exchange/types";

type TradingModifyTpSlParams = Parameters<TradingPort["modifyTpSlOrder"]>[0];

function _verifyVenueOrderIdBoundary(
    branded: VenueOrderId,
    resolution: TpSlOrderIdResolution,
    primaryResolver: typeof resolveTpSlOrderId,
    aliasResolver: typeof resolveTpSlDragOrderId,
    primaryOpts: ResolveTpSlOrderIdOptions,
    aliasOpts: ResolveTpSlDragOrderIdOptions,
): void {
    // Branded id stays assignable to string for wire serialization.
    const _asString: string = branded;

    // Raw unbranded strings must be rejected across the TP/SL modify boundary.
    // @ts-expect-error — FEAT-0987: raw strings must not satisfy branded VenueOrderId
    const _rejectedBrand: VenueOrderId = "9001-sl";

    // @ts-expect-error — FEAT-0987: ModifyTpSlParams.orderId must reject raw strings
    const _rejectedModifyOrderId: ModifyTpSlParams["orderId"] = "1-sl";
    const _acceptedModifyOrderId: ModifyTpSlParams["orderId"] = branded;

    // @ts-expect-error — FEAT-0987: TradingPort.modifyTpSlOrder must reject raw strings
    const _rejectedPortOrderId: TradingModifyTpSlParams["orderId"] = "1-sl";
    const _acceptedPortOrderId: TradingModifyTpSlParams["orderId"] = branded;

    // Resolved ok-branch produces a branded VenueOrderId.
    if (resolution.ok) {
        const _resolvedOrderId: VenueOrderId = resolution.orderId;
        void _resolvedOrderId;
    }

    // Backwards-compatible function and options aliases stay mutually assignable.
    const _aliasFromPrimaryFn: typeof resolveTpSlDragOrderId = primaryResolver;
    const _primaryFromAliasFn: typeof resolveTpSlOrderId = aliasResolver;
    const _aliasFromPrimaryOpts: ResolveTpSlDragOrderIdOptions = primaryOpts;
    const _primaryFromAliasOpts: ResolveTpSlOrderIdOptions = aliasOpts;

    void [
        _asString,
        _rejectedBrand,
        _rejectedModifyOrderId,
        _acceptedModifyOrderId,
        _rejectedPortOrderId,
        _acceptedPortOrderId,
        _aliasFromPrimaryFn,
        _primaryFromAliasFn,
        _aliasFromPrimaryOpts,
        _primaryFromAliasOpts,
    ];
}

void _verifyVenueOrderIdBoundary;
