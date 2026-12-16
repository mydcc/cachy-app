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
  import {
    registerJournalWindowOpener,
    registerSettingsWindowOpener,
    uiState,
  } from "../stores/ui.svelte";
  import { settingsState } from "../stores/settings.svelte";
  import { openSettingsWindow } from "../components/settings/settingsWindow";
  import { openJournalWindow } from "../components/shared/journalWindow";
  import { registerStorageErrorHandler } from "../utils/storageWrapper";
  import { registerWindowStorePort } from "../lib/windows/storePort";
  import { windowStorePort } from "../stores/windowStorePort";
  import type MarketDashboardModal from "../components/shared/MarketDashboardModal.svelte";
  import type AlertPanel from "../components/alerts/AlertPanel.svelte";
  import type AutoBackupRestoreModal from "../components/shared/AutoBackupRestoreModal.svelte";
  import type OrderDetailsTooltip from "../components/shared/OrderDetailsTooltip.svelte";

  import DisclaimerModal from "../components/shared/DisclaimerModal.svelte";
  import OfflineBanner from "../components/shared/OfflineBanner.svelte";
  import { onMount, type Component } from "svelte";
  import { initAutoBackup, autoBackupState } from "../services/autoBackupService.svelte";
  import { initFileTargets } from "../services/fileTargetBackupService.svelte";
  import { serializeJsonLd } from "../utils/jsonLd";
  import { initAlertEngine } from "../stores/alerts.svelte";
import { afterNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { trackPageView } from "../services/trackingService";
  import { initZoomPlugin } from "../lib/chartSetup";
  import { registerResetCoordinator } from "../services/appReset";
  import { applyDensityAttribute } from "../lib/ui/density";
  import BackgroundRenderer from "../components/shared/BackgroundRenderer.svelte";

  import ToastContainer from "../components/shared/ToastContainer.svelte";

  // FEAT-0257 follow-up: FireOverlay / AmbientTopline / FXOverlay are NOT
  // statically imported here — each pulls the ~0.5 MB three-vendor chunk.
  // Each component is loaded via dynamic import only when its effect is
  // enabled/triggered. A failed import goes through handleLazyLoadFailure:
  // a stale chunk triggers at most one guarded reload per tab (later stale
  // deployments in that tab are not recovered), while anything else is logged
  // and retried only when the trigger fires again.
  import { _ } from "../locales/i18n";
  import { effectsState } from "../stores/effects.svelte";

  import WindowContainer from "../components/shared/windows/WindowContainer.svelte";
  import WindowSwitcherHost from "../components/shared/windows/WindowSwitcherHost.svelte";
  import GlobalTracker from "../components/shared/GlobalTracker.svelte";
  import LocaleSync from "../components/shared/LocaleSync.svelte";

  import "../app.css";

  // FEAT-0848 — the settings and journal windows belong to the layout, not to
  // the store that asks for them (see `components/settings/settingsWindow.ts`
  // and `components/shared/journalWindow.ts`). Storage quota errors cross the
  // same composition root so `utils/storageWrapper.ts` stays a pure leaf.
  registerSettingsWindowOpener(openSettingsWindow);
  registerJournalWindowOpener(openJournalWindow);
  registerStorageErrorHandler((message) => uiState.showError(message));
  // The window controllers (`ChartWindow`, `AssistantWindow`) read the trader's
  // state through a port, not by importing the stores themselves: that would be
  // a `lib -> stores` value import (see `src/lib/windows/storePort.ts`).
  registerWindowStorePort(windowStorePort);


  import { browser } from "$app/env";
  import { themeBackground } from "../lib/themeBackgrounds";
  import { handleLazyLoadFailure } from "../lib/staleDeploymentRecovery";
  import { setOfflineNotifier } from "../lib/offlineAvailability";
  import { showNotAvailableOfflineNotice } from "../services/offlineAvailability";

  // FEAT-0265: the domain layer reports "not loaded while online yet" through
  // this port; the toast is a UI concern and lives in services.
  setOfflineNotifier(showNotAvailableOfflineNotice);

  interface Props {
    children?: import("svelte").Snippet;
  }

  let { children }: Props = $props();

  let AmbientToplineComponent: Component | null = $state(null);
  let FireOverlayComponent: Component | null = $state(null);
  let FXOverlayComponent: Component | null = $state(null);

  // Lazy-loaded modals
  let MarketDashboardModalComponent: typeof MarketDashboardModal | null = $state(null);
  let AlertPanelComponent: typeof AlertPanel | null = $state(null);
  let AutoBackupRestoreModalComponent: typeof AutoBackupRestoreModal | null = $state(null);
  let OrderDetailsTooltipComponent: typeof OrderDetailsTooltip | null = $state(null);

  $effect(() => {
    if (uiState.showMarketDashboardModal && !MarketDashboardModalComponent) {
      import("../components/shared/MarketDashboardModal.svelte")
        .then((m) => (MarketDashboardModalComponent = m.default))
        .catch((err) => handleLazyLoadFailure("MarketDashboardModal", err));
    }
  });

  $effect(() => {
    // FEAT-0389: the alert modal is now a side panel. The flag keeps its
    // name so the persisted UI state from before this change still opens it.
    if (uiState.showAlertsModal && !AlertPanelComponent) {
      import("../components/alerts/AlertPanel.svelte")
        .then((m) => (AlertPanelComponent = m.default))
        .catch((err) => handleLazyLoadFailure("AlertPanel", err));
    }
  });

  $effect(() => {
    if (autoBackupState.pendingRestore && !AutoBackupRestoreModalComponent) {
      import("../components/shared/AutoBackupRestoreModal.svelte")
        .then((m) => (AutoBackupRestoreModalComponent = m.default))
        .catch((err) => handleLazyLoadFailure("AutoBackupRestoreModal", err));
    }
  });

  $effect(() => {
    if (uiState.tooltip.visible && uiState.tooltip.type === "order" && !OrderDetailsTooltipComponent) {
      import("../components/shared/OrderDetailsTooltip.svelte")
        .then((m) => (OrderDetailsTooltipComponent = m.default))
        .catch((err) => handleLazyLoadFailure("OrderDetailsTooltip", err));
    }
  });

  // FEAT-0265: three.js is cached on first use. An effect switched on while
  // offline fails to load and is reported (handleLazyLoadFailure); bumping
  // this on reconnect re-runs the effects below, so it loads without the user
  // having to toggle it off and on again.
  let reconnectCount = $state(0);
  $effect(() => {
    const onOnline = () => reconnectCount++;
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  });

  $effect(() => {
    void reconnectCount;
    if (settingsState.enableAmbientTopline && !AmbientToplineComponent) {
      import("../components/shared/AmbientTopline.svelte")
        .then((m) => (AmbientToplineComponent = m.default))
        .catch((err) => handleLazyLoadFailure("AmbientTopline", err));
    }
  });

  $effect(() => {
    void reconnectCount;
    if (settingsState.enableBurningBorders && !FireOverlayComponent) {
      import("../components/shared/FireOverlay.svelte")
        .then((m) => (FireOverlayComponent = m.default))
        .catch((err) => handleLazyLoadFailure("FireOverlay", err));
    }
  });

  // FEAT-0257 follow-up: FXOverlay has no settings toggle — it is event-driven
  // (projectile/smash/duck). Events queue in effectsState until FXOverlay
  // consumes them, so nothing is lost while the chunk loads; a non-stale
  // failure is retried on the next event, a stale chunk takes the reload path
  // above.
  $effect(() => {
    void reconnectCount;
    const hasDuckEvents =
      settingsState.showDuck && effectsState.duckEvents.length > 0;
    const hasEvents =
      effectsState.projectileEvents.length > 0 ||
      effectsState.smashEvents.length > 0 ||
      hasDuckEvents;
    if (!hasEvents || FXOverlayComponent) return;
    import("../components/shared/FXOverlay.svelte")
      .then((m) => (FXOverlayComponent = m.default))
      .catch((err) => handleLazyLoadFailure("FXOverlay", err));
  });

  // A disabled duck never needs the 3D overlay. Drain its queue here so it
  // cannot grow while no overlay exists to consume it.
  $effect(() => {
    if (settingsState.showDuck) return;
    if (effectsState.duckEvents.length === 0) return;
    effectsState.clearDuckEvents();
  });

  // --- Automated OPFS Local Backup (FEAT-0212 Phase 1) ---
  $effect(() => {
    if (!browser) return;
    const cleanup = initAutoBackup();
    return cleanup;
  });

  // --- Periodic Local File Write-Through (FEAT-0212 Phase 2) ---
  $effect(() => {
    if (!browser) return;
    const cleanup = initFileTargets();
    return cleanup;
  });

  // --- Multi-tab Factory Reset Coordination (BUG-0294) ---
  // Every tab listens for reset pings so a factory reset in another tab can
  // delete the IndexedDB databases this tab keeps open.
  $effect(() => {
    if (!browser) return;
    return registerResetCoordinator();
  });

  // --- CachyLog Integration (Developer & Manual Opt-in) ---
  // Connect to Server-Sent Events stream for real-time server logs
  $effect(() => {
    if (!browser) return;

    let abortController: AbortController | null = null;

    const isDevDomain =
      window.location.hostname.includes("localhost") ||
      window.location.hostname.includes("dev.");

    const shouldEnable =
      settingsState.enableNetworkLogs || import.meta.env.DEV || isDevDomain;

    // No admin token, no stream: the server denies every request without one
    // (LOG_STREAM_KEY is unset by default, ADR-0002 fails closed), and nothing
    // in this app ever writes "cachy_admin_token" to localStorage — it is set
    // manually via devtools when an operator wants to watch logs. Without it,
    // connecting is a guaranteed 401/403 on every page load.
    const adminToken = localStorage.getItem("cachy_admin_token") || "";

    if (shouldEnable && adminToken) {
      abortController = new AbortController();

      const connectStream = async () => {
        let retryDelay = 1000; // Start with 1s, mimics EventSource default
        const maxRetryDelay = 30000;

        while (!abortController?.signal.aborted) {
          try {
            const response = await fetch("/api/stream-logs", {
              headers: {
                "Authorization": `Bearer ${adminToken}` // i18n-ignore
              },
              signal: abortController?.signal
            });

            if (!response.ok || !response.body) {
              // Auth failures (401/403) won't resolve by retrying
              return;
            }

            // Connection succeeded — reset backoff
            retryDelay = 1000;

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });

              const lines = buffer.split("\n\n");
              buffer = lines.pop() || ""; // Keep the last incomplete chunk in the buffer

              for (const line of lines) {
                if (line.startsWith("data: ")) {
                  const data = line.slice(6);
                  if (!data) continue;

                  try {
                    const logEntry = JSON.parse(data);
                    const now = new Date();
                    const timeStr =
                      now.toLocaleTimeString([], {
                        hour12: false,
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      }) +
                      "." +
                      now.getMilliseconds().toString().padStart(3, "0");

                    // Styling for console
                    const clStyle =
                      "background: #1a1a1a; color: #00ff9d; padding: 2px 5px; border-radius: 3px 0 0 3px; font-weight: bold; border: 1px solid #333;";
                    const timeStyle =
                      "background: #333; color: #aaa; padding: 2px 5px; border-radius: 0 3px 3px 0; font-family: monospace; border: 1px solid #333; border-left: none;";
                    const levelStyle =
                      logEntry.level === "error"
                        ? "color: #ff4444; font-weight: bold;"
                        : logEntry.level === "warn"
                          ? "color: #ffbb33; font-weight: bold;"
                          : "color: #88ccff;";

                    // "CL | 22:10:24.572 [LEVEL] Message"
                    console.log(
                      `%cCL%c${timeStr}%c [${logEntry.level.toUpperCase()}] ${logEntry.message}`,
                      clStyle,
                      timeStyle,
                      levelStyle,
                      logEntry.data ? logEntry.data : "",
                    );
                  } catch {
                    console.log(
                      "%cCL:%c [RAW]",
                      "background: #333; color: #00ff9d;",
                      "",
                      data,
                    );
                  }
                }
              }
            }

            // Stream ended (server closed connection) — fall through to retry
          } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return; // Cleanup requested, stop entirely
            if (import.meta.env.DEV) {
              console.error("CL: Failed to consume log stream", e);
            }
          }

          // Reconnect after delay (exponential backoff, capped at 30s)
          await new Promise((r) => setTimeout(r, retryDelay));
          retryDelay = Math.min(retryDelay * 2, maxRetryDelay);
        }
      };

      connectStream();
    }

    return () => {
      if (abortController) {
        abortController.abort();
      }
    };
  });

  afterNavigate(() => {
    trackPageView(page.url.href, document.title);
  });

  onMount(() => {
    // Preload heavy modals when idle to ensure fast opening
    if (typeof window !== "undefined") {
      const preloadHeavyModals = () => {
        import("../components/shared/MarketDashboardModal.svelte");
        import("../components/alerts/AlertPanel.svelte");
        import("../components/shared/AutoBackupRestoreModal.svelte");
        import("../components/shared/OrderDetailsTooltip.svelte");
      };

      if ("requestIdleCallback" in window) {
        requestIdleCallback(preloadHeavyModals, { timeout: 2000 });
      } else {
        setTimeout(preloadHeavyModals, 1000);
      }
    }

    // Initialize Zoom Plugin (Client-side only)
    initZoomPlugin();

    // BUG-0382: bring the alert engine up and re-register alerts rehydrated
    // from localStorage. Without this the engine's WASM instance stays null,
    // every call on it early-returns, and no alert ever fires.
    //
    // A failure is already logged, toasted and recorded as
    // `alertState.engineStatus = "failed"` inside initAlertEngine(), and the
    // alerts modal shows it for as long as it lasts. Swallowing the rejection
    // here only keeps it from reaching the global unhandledrejection handler,
    // which would stack a blocking error modal on top of a report the user has
    // already seen — and alerts are not required for the calculator, journal
    // or risk management to work.
    initAlertEngine().catch(() => {});

    // Global Error Handling
    const handleGlobalError = (event: ErrorEvent) => {
      if (import.meta.env.DEV) {
        console.error("Caught global error:", {
          message: event.message,
          error: event.error,
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno,
        });
      }

      // Don't show modal for harmless or empty errors
      if (!event.message && !event.error) return;

      // Ignore harmless ResizeObserver loop error
      if (
        event.message.includes(
          "ResizeObserver loop completed with undelivered notifications",
        ) ||
        event.message.includes("ResizeObserver loop limit exceeded")
      ) {
        return;
      }

      uiState.showError(event.message || "An unexpected error occurred.");
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (import.meta.env.DEV) {
        console.error("Caught unhandled rejection:", event.reason);
      }

      // Stop if reason is null/undefined to avoid showing empty error modals
      if (event.reason === null || event.reason === undefined) return;

      // Filter out common harmless network or cancellation errors (AbortError)
      if (event.reason.name === "AbortError" || event.reason.code === 20) {
        return;
      }

      const message =
        event.reason instanceof Error
          ? event.reason.message
          : String(event.reason);

      uiState.showError(message);
    };

    window.addEventListener("error", handleGlobalError);
    window.addEventListener("unhandledrejection", handleUnhandledRejection);

    // Theme is already initialized in uiStore, no need to set it here

    return () => {
      window.removeEventListener("error", handleGlobalError);
      window.removeEventListener(
        "unhandledrejection", // Event name
        handleUnhandledRejection,
      );
    };
  });

  function updateThemeColor() {
    // Re-create the tag instead of only flipping the attribute: the desktop
    // PWA title bar samples theme-color at load/navigation in some Chrome
    // builds and ignores later attribute mutations (mobile status bar
    // follows those fine). A fresh element forces re-evaluation on both.
    // NOTE: an installed PWA additionally uses theme_color/background_color
    // from static/manifest.json, which cannot change at runtime — the meta
    // tag governs the browser case and the desktop title bar.
    const tag = document.createElement("meta");
    tag.name = "theme-color";
    tag.content = themeBackground(uiState.currentTheme);
    const existing = document.querySelector('meta[name="theme-color"]');
    if (existing) existing.replaceWith(tag);
    else document.head.prepend(tag);
  }
  // Dynamic theme color for PWA/Android status bar
  $effect(() => {
    if (!browser) return;
    // Track the theme so the meta tag follows every switch (incl. mount).
    void uiState.currentTheme;
    updateThemeColor();
  });

  // FEAT-0614: density is a root attribute; every token override hangs off it,
  // so no component learns the mode by name.
  $effect(() => {
    if (!browser) return;
    applyDensityAttribute(document.documentElement, settingsState.density);
  });

  // Window Controls Overlay (desktop PWA title bar as web content).
  // Local visual test only: when the installed PWA runs with
  // display_override window-controls-overlay, the OS title bar is replaced
  // by a small window-controls block and this bar paints the theme color.
  // Falls back to invisible everywhere else (browser tab, Android, Firefox).
  interface WindowControlsOverlayApi extends EventTarget {
    visible: boolean;
  }
  let wcoVisible = $state(false);
  const wcoBarColor = $derived(themeBackground(uiState.currentTheme));
  $effect(() => {
    if (!browser) return;
    const wco = (
      navigator as Navigator & {
        windowControlsOverlay?: WindowControlsOverlayApi;
      }
    ).windowControlsOverlay;
    if (!wco) return;
    const sync = () => {
      wcoVisible = wco.visible;
      document.documentElement.classList.toggle("wco-enabled", wco.visible);
    };
    sync();
    wco.addEventListener("geometrychange", sync);
    return () => {
      wco.removeEventListener("geometrychange", sync);
      document.documentElement.classList.remove("wco-enabled");
    };
  });

  // Update Font Family
  $effect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.style.setProperty(
        "--app-font-family",
        settingsState.fontFamily,
      );
    }
  });

  // Dynamic Glassmorphism & Background Contrast
  $effect(() => {
    if (typeof document !== "undefined") {
      const html = document.documentElement;

      // 1. Enable/Disable Glassmorphism class
      if (settingsState.enableGlassmorphism) {
        html.classList.add("glass-enabled");
      } else {
        html.classList.remove("glass-enabled");
      }

      // 2. Apply Custom Glass Settings
      html.style.setProperty("--glass-blur", `${settingsState.glassBlur}px`);
      html.style.setProperty(
        "--glass-saturate",
        `${settingsState.glassSaturate}%`,
      );
      html.style.setProperty(
        "--glass-opacity",
        settingsState.glassOpacity.toString(),
      );
    }
  });

  // Watch for changes to cache settings
  $effect(() => {
    if (!browser) return;
    const cacheSize = settingsState.technicalsCacheSize;
    const cacheTTL = settingsState.technicalsCacheTTL;

    // Import dynamically but register the effect correctly at top-level
    import("../services/technicalsService").then(({ updateCacheSettings }) => {
      updateCacheSettings(cacheSize, cacheTTL);
    });
  });

  // Start Market Analyst

  onMount(() => {
    import("../services/marketAnalyst").then(({ marketAnalyst }) => {
      marketAnalyst.start();
    });
    return () => {
      import("../services/marketAnalyst").then(({ marketAnalyst }) => {
        marketAnalyst.stop();
      });
    };
  });

  // --- PWA Action Handling ---
  // Processes query parameters like ?action=journal to open modals automatically
  $effect(() => {
    if (!browser) return;
    
    const action = page.url.searchParams.get("action");
    if (action === "journal") {
      uiState.toggleJournalModal(true);
      // Clean up URL to avoid re-triggering on reload
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete("action");
      window.history.replaceState({}, "", newUrl.toString());
    } else if (action === "settings") {
      uiState.toggleSettingsModal(true);
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete("action");
      window.history.replaceState({}, "", newUrl.toString());
    } else if (action === "market") {
      uiState.toggleMarketDashboardModal(true);
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete("action");
      window.history.replaceState({}, "", newUrl.toString());
    }
  });
  // Reactivity for Settings Changes
  $effect(() => {
    if (!browser) return;
    // Watch chartHistoryLimit and refresh history if it changes
    // This allows immediate response to setting changes without reload
    void settingsState.chartHistoryLimit;
    import("../services/marketWatcher").then(({ marketWatcher }) => {
      marketWatcher.refreshActiveHistory();
    });
  });

  // JSON-LD structured data for search engines.
  //
  // The tag delimiters are concatenated rather than written literally. A
  // verbatim closing script tag would terminate this very script block, and a
  // verbatim opening one inside a template literal in the markup cannot be
  // parsed by svelte-eslint-parser.
  const JSON_LD_OPEN = "<" + 'script type="application/ld+json">';
  const JSON_LD_CLOSE = "<" + "/" + "script>";

  const jsonLdTag = $derived(
    JSON_LD_OPEN +
      serializeJsonLd({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "Cachy",
        applicationCategory: "FinanceApplication",
        operatingSystem: "Web",
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
        },
        image: "https://cachy.app/og-image.jpg",
        description: $_("seo.description"),
      }) +
      JSON_LD_CLOSE,
  );
</script>

<svelte:head>
  <title>{$_("seo.pageTitle")}</title>
  <meta name="description" content={$_("seo.description")} />

  <!-- eslint-disable-next-line svelte/no-at-html-tags -- static structured data assembled in the script block, no user input -->
  {@html jsonLdTag}
</svelte:head>

<div class="app-container">
  {#if wcoVisible}
    <div id="wco-titlebar" style="background-color: {wcoBarColor}"></div>
  {/if}
  <OfflineBanner />
  <BackgroundRenderer />
  <LocaleSync />
  <!-- Rendering Layers for Visual Effects -->
  {#if settingsState.enableAmbientTopline && AmbientToplineComponent}
    <AmbientToplineComponent />
  {/if}
  {#if settingsState.enableBurningBorders && FireOverlayComponent}
    <FireOverlayComponent layer="tiles" zIndex={10} />
    <FireOverlayComponent layer="windows" zIndex={200} />
    <FireOverlayComponent layer="modals" zIndex={20000} />
  {/if}
  {@render children?.()}

  <!-- Global Modals -->
  {#if uiState.showAlertsModal && AlertPanelComponent}
    <AlertPanelComponent onClose={() => (uiState.showAlertsModal = false)} />
  {/if}
  {#if MarketDashboardModalComponent}
    <MarketDashboardModalComponent />
  {/if}
  <!-- ToastManager Removed as not found -->
  <!-- LoadingSpinner Removed as not found -->

</div>

{#if !settingsState.disclaimerAccepted}
  <DisclaimerModal />
{/if}

{#if AutoBackupRestoreModalComponent}
  <AutoBackupRestoreModalComponent />
{/if}

<svelte:boundary>
  {#snippet failed(_error, reset)}
    <div class="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-[var(--overlay-color)] p-4" role="alert">
      <div class="max-w-md rounded-lg bg-[var(--bg-primary)] p-6 text-center shadow-xl">
        <h2 class="text-lg font-semibold">{$_("errorBoundary.title")}</h2>
        <p class="mt-2 text-sm text-[var(--text-secondary)]">{$_("errorBoundary.message")}</p>
        <button
          type="button"
          class="mt-4 rounded-md border px-4 py-2 text-sm font-medium"
          onclick={() => (typeof window !== "undefined" ? window.location.reload() : reset())}
        >
          {$_("errorBoundary.reload")}
        </button>
      </div>
    </div>
  {/snippet}
  <WindowContainer />
</svelte:boundary>
<WindowSwitcherHost />
<ToastContainer />
<GlobalTracker />
{#if FXOverlayComponent}
  <FXOverlayComponent />
{/if}

{#if uiState.tooltip.visible}
  <!-- Legacy hover-only consumers still share this portal. BUG-0562's
       pending-order disclosure renders its own ordered dialog next to the
       trigger instead of joining this tooltip container. -->
  <div
    class="fixed z-[10000] pointer-events-auto"
    style="top: {uiState.tooltip.y}px; left: {uiState.tooltip.x}px;"
    onmouseenter={() => {}}
    onmouseleave={() => uiState.hideTooltip()}
    role="tooltip"
  >
    {#if uiState.tooltip.type === "order" && OrderDetailsTooltipComponent}
      <OrderDetailsTooltipComponent order={uiState.tooltip.data} />
    {/if}
  </div>
{/if}

<style>
  @media (max-width: 768px) {
    :global(.app-container) {
      padding: 0 !important;
    }
  }

  /* Window Controls Overlay: bar occupies the former OS title bar area.
     Color comes from the theme map via inline style (no hardcoded color).
     Only rendered while the overlay is visible, so browser/Android/Firefox
     layouts are untouched. */
  :global(#wco-titlebar) {
    position: fixed;
    top: env(titlebar-area-y, 0);
    left: env(titlebar-area-x, 0);
    width: env(titlebar-area-width, 100%);
    height: env(titlebar-area-height, 33px);
    app-region: drag;
    -webkit-app-region: drag;
    z-index: 9999;
  }
</style>
