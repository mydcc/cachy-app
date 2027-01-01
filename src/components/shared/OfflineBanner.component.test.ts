// @vitest-environment happy-dom
/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compile } from "tailwindcss";
import {
  parseBlocks,
  readThemesCss,
  resolveToken,
  themeScopes,
} from "../../tests/helpers/themeCss";
import { contrastRatio, parseColorToRgb } from "../../lib/themeColors";
import en from "../../locales/locales/en.json";
import OfflineBanner from "./OfflineBanner.svelte";
import { marketState } from "../../stores/market.svelte";
import { settingsState } from "../../stores/settings.svelte";
import { confirmationPolicyStore } from "../../stores/confirmationPolicy.svelte";
import { uiState } from "../../stores/ui.svelte";
import { connectionManager } from "../../services/connectionManager";
import { toastService } from "../../services/toastService.svelte";

vi.mock("../../services/logger", () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const dictionary = en as Record<string, unknown>;
function getNestedTranslation(
  path: string,
  options?: { values?: Record<string, unknown> },
): string {
  const parts = path.split(".");
  let current: unknown = dictionary;
  for (const part of parts) {
    if (!current || typeof current !== "object") return path;
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current === "string") {
    if (options?.values) {
      let result = current;
      for (const [k, v] of Object.entries(options.values)) {
        result = result.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
      }
      return result;
    }
    return current;
  }
  return path;
}

vi.mock("../../locales/i18n", () => {
  const translate = (
    key: string,
    options?: { values?: Record<string, unknown> },
  ) => getNestedTranslation(key, options);
  return {
    _: {
      subscribe: (fn: (val: typeof translate) => void) => {
        fn(translate);
        return () => {};
      },
    },
    locale: {
      subscribe: (fn: (val: string) => void) => {
        fn("en");
        return () => {};
      },
    },
  };
});

/** Tailwind's default theme plus the `@theme` blocks of `app.css`. */
function utilityCompiler() {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf-8");
  const app = read("src/app.css").match(/@theme(?: static)? \{[^}]*\}/g) ?? [];
  return compile(
    [read("node_modules/tailwindcss/theme.css"), ...app, "@tailwind utilities;"].join("\n"),
  );
}

/** The class names that a piece of CSS selects, unescaped. */
function classesIn(css: string): string[] {
  return [...css.matchAll(/\.((?:\\.|[\w-])+)/g)].map((m) => m[1].replace(/\\/g, ""));
}

describe("BUG-0250: OfflineBanner Component Tests", () => {
  let target: HTMLElement;
  let component: ReturnType<typeof mount> | null = null;

  beforeEach(() => {
    target = document.createElement("div");
    document.body.appendChild(target);
    vi.spyOn(connectionManager, "switchProvider").mockResolvedValue(undefined);
    vi.spyOn(toastService, "info").mockImplementation(() => "toast-id");
    vi.spyOn(toastService, "error").mockImplementation(() => "toast-id");
    vi.spyOn(uiState, "openSettings").mockImplementation(() => {});
  });

  afterEach(() => {
    if (component) {
      unmount(component);
      component = null;
    }
    if (target && target.parentNode) {
      target.parentNode.removeChild(target);
    }
    vi.restoreAllMocks();
  });

  it("renders when connectionStatus is disconnected", async () => {
    marketState.connectionStatus = "disconnected";
    component = mount(OfflineBanner, { target });
    flushSync();

    const banner = target.querySelector('[data-testid="offline-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Connection Lost");
  });

  it("renders when connectionStatus is error", async () => {
    marketState.connectionStatus = "error";
    component = mount(OfflineBanner, { target });
    flushSync();

    const banner = target.querySelector('[data-testid="offline-banner"]');
    expect(banner).not.toBeNull();
  });

  const mountOffline = () => {
    marketState.connectionStatus = "disconnected";
    component = mount(OfflineBanner, { target });
    flushSync();
    return target.querySelector('[data-testid="offline-banner"]') as HTMLElement;
  };

  // BUG-1099: colour classes that no token defines painted nothing at all.
  it("carries no class that compiles to nothing", async () => {
    const banner = mountOffline();
    const elements = [banner, ...banner.querySelectorAll("*")];
    const classes = [...new Set(elements.flatMap((el) => [...el.classList]))].filter(
      (name) => !name.startsWith("svelte-"),
    );
    const utilities = new Set(classesIn((await utilityCompiler()).build(classes)));
    // A theme rule counts only where one element carries all of its classes:
    // `.btn-accent` paints nothing without `.btn-base`.
    const themeRules = parseBlocks(readThemesCss())
      .flatMap((block) => block.selector.split(","))
      .map((selector) => selector.trim())
      .filter((selector) => /^(\.[\w-]+)+$/.test(selector))
      .map(classesIn);
    const paints = (el: Element, name: string) =>
      utilities.has(name) ||
      themeRules.some(
        (rule) => rule.includes(name) && rule.every((part) => el.classList.contains(part)),
      );
    const dead = classes.filter((name) =>
      elements.some((el) => el.classList.contains(name) && !paints(el, name)),
    );

    expect(classes.length).toBeGreaterThan(10);
    expect(dead).toEqual([]);
  });

  // A red panel is ruled out by design: the warning is a neutral surface with a
  // red edge and icon.
  it("is a neutral surface with a red accent and buttons that carry their own fill", () => {
    const banner = mountOffline();
    const panel = [...banner.classList];

    expect(panel).toEqual(
      expect.arrayContaining([
        "bg-bg-secondary",
        "text-text-primary",
        "border-b-4",
        "border-[var(--danger-ink)]",
      ]),
    );
    expect([...(banner.querySelector("svg")?.classList ?? [])]).toContain(
      "text-[var(--danger-ink)]",
    );
    expect([...(banner.querySelector("span")?.classList ?? [])]).toContain(
      "text-text-secondary",
    );
    expect(panel.filter((c) => /^bg-.*(danger|red)/.test(c))).toEqual([]);
    expect(
      [...banner.querySelectorAll("button")].map((button) =>
        [...button.classList].filter((c) => c.startsWith("btn-")),
      ),
    ).toEqual([
      ["btn-base", "btn-accent", "btn-sm"],
      ["btn-base", "btn-default", "btn-sm"],
      ["btn-base", "btn-default", "btn-sm"],
    ]);
  });

  it("stays opaque and readable in every theme", () => {
    const { root, themes } = themeScopes(parseBlocks(readThemesCss()));
    const scopes = [{ name: "dark", scope: root }, ...themes];
    const opaque = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
    const failures = scopes.flatMap(({ name, scope }) => {
      const value = (token: string) => resolveToken(`var(${token})`, scope) ?? "";
      const seeThrough = [
        "--bg-secondary",
        "--btn-accent-bg",
        "--btn-accent-hover-bg",
        "--btn-default-bg",
        "--btn-default-hover-bg",
      ]
        .filter((token) => !opaque.test(value(token)))
        .map((token) => `${name} ${token} ${value(token)}`);
      const surface = parseColorToRgb(value("--bg-secondary"));
      // Text needs 4.5:1; the edge and the icon are graphics and need 3:1.
      const faint = (
        [
          ["--text-primary", 4.5],
          ["--text-secondary", 4.5],
          ["--danger-ink", 3],
        ] as const
      ).flatMap(([token, minimum]) => {
        const colour = parseColorToRgb(value(token));
        const ratio = surface && colour ? contrastRatio(colour, surface) : 0;
        return ratio >= minimum ? [] : [`${name} ${token} ${ratio.toFixed(2)}`];
      });
      return [...seeThrough, ...faint];
    });

    expect(scopes.length).toBeGreaterThan(25);
    expect(failures).toEqual([]);
  });

  it("is hidden when connectionStatus is connected", async () => {
    marketState.connectionStatus = "connected";
    component = mount(OfflineBanner, { target });
    flushSync();

    const banner = target.querySelector('[data-testid="offline-banner"]');
    expect(banner).toBeNull();
  });

  it("triggers connectionManager.switchProvider on Reconnect click", async () => {
    marketState.connectionStatus = "disconnected";
    settingsState.apiProvider = "bitunix";

    component = mount(OfflineBanner, { target });
    flushSync();

    const buttons = target.querySelectorAll("button");
    const reconnectBtn = Array.from(buttons).find((b) =>
      b.textContent?.includes("Reconnect"),
    );
    expect(reconnectBtn).toBeDefined();

    reconnectBtn?.click();
    flushSync();

    expect(connectionManager.switchProvider).toHaveBeenCalledWith("bitunix", {
      force: true,
    });
  });

  it("shows error toast if Reconnect fails", async () => {
    marketState.connectionStatus = "disconnected";
    settingsState.apiProvider = "bitunix";
    vi.spyOn(connectionManager, "switchProvider").mockRejectedValue(new Error("Connection error"));

    component = mount(OfflineBanner, { target });
    flushSync();

    const buttons = target.querySelectorAll("button");
    const reconnectBtn = Array.from(buttons).find((b) =>
      b.textContent?.includes("Reconnect"),
    );
    expect(reconnectBtn).toBeDefined();

    reconnectBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();

    expect(toastService.error).toHaveBeenCalledWith("Reconnection failed");
  });

  /*
   * FEAT-0026 changed what this button does, and the change is the point.
   *
   * It used to assign `settingsState.apiProvider` directly — a silent change
   * to which credentials sign every subsequent order. It now goes through
   * `setActiveAccount`, which means it obeys the `account-switch`
   * confirmation policy like every other switch. That policy defaults to
   * asking, so the default path is now a dialog rather than an immediate
   * flip.
   */
  const clickSwitch = async () => {
    const switchBtn = Array.from(target.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Switch Provider"),
    );
    expect(switchBtn).toBeDefined();
    switchBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  };

  it("asks before switching, because the policy defaults to asking", async () => {
    marketState.connectionStatus = "disconnected";
    settingsState.apiProvider = "bitunix";
    confirmationPolicyStore.setRequired("account-switch", true);

    component = mount(OfflineBanner, { target });
    flushSync();
    await clickSwitch();

    // Nothing has moved yet: no venue change, no reconnect.
    expect(settingsState.apiProvider).toBe("bitunix");
    expect(connectionManager.switchProvider).not.toHaveBeenCalled();
  });

  it("toggles provider, reconnects and displays toast when the policy does not ask", async () => {
    marketState.connectionStatus = "disconnected";
    settingsState.apiProvider = "bitunix";
    confirmationPolicyStore.setRequired("account-switch", false);

    component = mount(OfflineBanner, { target });
    flushSync();
    await clickSwitch();

    expect(settingsState.apiProvider).toBe("bitget");
    expect(connectionManager.switchProvider).toHaveBeenCalledWith("bitget", {
      force: true,
    });
    expect(toastService.info).toHaveBeenCalledWith("Provider switched to Bitget");
  });

  it("shows error toast if Switch Provider fails", async () => {
    marketState.connectionStatus = "disconnected";
    settingsState.apiProvider = "bitunix";
    confirmationPolicyStore.setRequired("account-switch", false);
    vi.spyOn(connectionManager, "switchProvider").mockRejectedValue(new Error("Switch error"));

    component = mount(OfflineBanner, { target });
    flushSync();
    await clickSwitch();

    expect(toastService.error).toHaveBeenCalledWith("Failed to switch to Bitget");
  });

  it("opens settings modal on Check Settings click", async () => {
    marketState.connectionStatus = "disconnected";

    component = mount(OfflineBanner, { target });
    flushSync();

    const buttons = target.querySelectorAll("button");
    const settingsBtn = Array.from(buttons).find((b) =>
      b.textContent?.includes("Check Settings"),
    );
    expect(settingsBtn).toBeDefined();

    settingsBtn?.click();
    flushSync();

    expect(uiState.openSettings).toHaveBeenCalledWith("connections");
  });
});
