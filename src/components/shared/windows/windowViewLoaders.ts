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

/**
 * Lazy view registry for `WindowBase` subclasses that live in `src/lib/windows/`
 * (`AcademyWindow`, `AssistantWindow`, `ChannelWindow`, `ChartWindow`,
 * `ControlCenterWindow`, `DialogWindow`, `IframeWindow`, `MarkdownWindow`,
 * `SymbolPickerWindow`) whose Svelte content views live in `src/components/`.
 *
 * Keeping the `import(...)` edges here (in the `components` layer, consumed by
 * `WindowFrame.svelte`) removes all `lib -> components` and view-driven
 * `lib -> services`/`stores` uphill dependencies so component subtrees stay
 * outside the `lib`/`services`/`stores` import-graph dependency cycle
 * (`scripts/arch-cycles.mjs`), while preserving code-splitting and
 * `handleLazyLoadFailure` chunk recovery.
 */

import type { Component } from "svelte";
import type { WindowType } from "../../../lib/windows/types";
import { handleLazyLoadFailure } from "../../../lib/staleDeploymentRecovery";
import DialogView from "./DialogView.svelte";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WindowViewComponent = Component<any>;

export type WindowViewLoaderMap = Partial<
  Record<WindowType, () => Promise<{ default: WindowViewComponent }>>
>;

/**
 * Lightweight views that must render synchronously on the first frame (e.g.
 * confirmation dialogs opened from user actions, which must never flash an
 * empty frame while fetching a lazy chunk).
 */
const EAGER_VIEWS: Partial<Record<WindowType, WindowViewComponent>> = {
  dialog: DialogView,
};

const loadMarkdownView = () => import("./MarkdownView.svelte");

const DEFAULT_LOADERS: WindowViewLoaderMap = {
  academy: () => import("../AcademyContent.svelte"),
  assistant: () => import("./AssistantView.svelte"),
  channel: () => import("./ChannelView.svelte"),
  chart: () => import("./CandleChartView.svelte"),
  controlcenter: () =>
    import("../../alerts/controlcenter/ControlCenterView.svelte"),
  iframe: () => import("./IframeView.svelte"),
  symbolpicker: () => import("./SymbolPickerView.svelte"),
  guide: loadMarkdownView,
  changelog: loadMarkdownView,
  privacy: loadMarkdownView,
  whitepaper: loadMarkdownView,
};

let activeLoaders: WindowViewLoaderMap = DEFAULT_LOADERS;
const resolvedViews = new Map<WindowType, WindowViewComponent>(
  Object.entries(EAGER_VIEWS) as [WindowType, WindowViewComponent][],
);
const inflightLoads = new Map<WindowType, Promise<WindowViewComponent | null>>();

export function getCachedWindowView(
  windowType: WindowType,
): WindowViewComponent | null {
  return resolvedViews.get(windowType) ?? null;
}

export function loadWindowView(
  windowType: WindowType,
): Promise<WindowViewComponent | null> {
  const cached = resolvedViews.get(windowType);
  if (cached) return Promise.resolve(cached);

  const inflight = inflightLoads.get(windowType);
  if (inflight) return inflight;

  const loader = activeLoaders[windowType];
  if (!loader) return Promise.resolve(null);

  const promise = loader()
    .then((mod) => {
      resolvedViews.set(windowType, mod.default);
      return mod.default;
    })
    .catch((err) => {
      handleLazyLoadFailure(`WindowView:${windowType}`, err);
      return null;
    })
    .finally(() => {
      inflightLoads.delete(windowType);
    });

  inflightLoads.set(windowType, promise);
  return promise;
}

/** Test-only hook to reset cached views and optionally override the loader map. */
export function resetWindowViewLoadersForTests(
  overrides?: WindowViewLoaderMap,
): void {
  resolvedViews.clear();
  inflightLoads.clear();
  if (!overrides) {
    for (const [type, view] of Object.entries(EAGER_VIEWS) as [
      WindowType,
      WindowViewComponent,
    ][]) {
      resolvedViews.set(type, view);
    }
  }
  activeLoaders = overrides ?? DEFAULT_LOADERS;
}
