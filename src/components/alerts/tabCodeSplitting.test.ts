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

/**
 * FEAT-0389 -- "Tabs are code-split; opening the panel does not load every
 * builder."
 *
 * This guards the shape of the loader map, not the emitted bundle. The
 * distinction matters, so it is written down rather than implied: whether
 * Vite actually emits eight chunks is a build-time fact this suite does not
 * measure. What it does measure is the one property that decides it — every
 * tab reached through its own literal `import()` specifier.
 *
 * The failure this prevents is specific and quiet. Rewriting the map as
 * `import(`./tabs/${tab}.svelte`)` is shorter, keeps every test passing, and
 * keeps the panel working — while Vite, unable to resolve the specifier
 * statically, bundles all eight builders into one chunk that the panel then
 * downloads on open. Nothing observable breaks; the acceptance criterion
 * just quietly stops being true.
 */

import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALERT_PANEL_MODES } from "../../stores/alertPanel.svelte";

/**
 * FEAT-0843 — the builders are sections of the inspector now and render
 * eagerly; only the two starters (template library, AI draft) still load
 * on demand, and they are what this guard keeps splittable.
 */
const STARTERS = ALERT_PANEL_MODES.filter((mode) => mode !== "build");

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, "AlertPanelView.svelte"), "utf8");

/** `templates` -> `TemplatesTab`, the shell's own naming for its tab modules. */
function moduleNameFor(tab: string): string {
  return `${tab.charAt(0).toUpperCase()}${tab.slice(1)}Tab`;
}

describe("FEAT-0389: the panel's starter loaders stay splittable", () => {
  it("covers every starter", () => {
    // Guards the guard: a third starter added to ALERT_PANEL_MODES without a
    // loader would otherwise sail past the assertions below.
    expect(STARTERS).toEqual(["templates", "authoring"]);
  });

  it.each([...STARTERS])("reaches %s through its own literal import", (tab) => {
    const specifier = `import("./tabs/${moduleNameFor(tab)}.svelte")`;
    expect(source).toContain(specifier);
  });

  it.each([...STARTERS])("has a real module behind %s", (tab) => {
    expect(existsSync(resolve(here, "tabs", `${moduleNameFor(tab)}.svelte`))).toBe(true);
  });

  it("imports no tab through a computed specifier", () => {
    // A template literal anywhere inside an import() is the failure mode
    // described above; a static string is the only form Vite can split.
    expect(source).not.toMatch(/import\(\s*`/);
  });

  it.each([...STARTERS])("never imports %s statically, which would defeat the split entirely", (starter) => {
    // A static `import X from "./tabs/XTab.svelte"` pulls the starter into
    // the shell's own chunk no matter how clean the dynamic map looks.
    // Scoped to the starters: the drawing summary is part of the Signal
    // section since FEAT-0843 and is imported statically on purpose.
    const staticImport = new RegExp(
      `^\\s*import\\s+.*from\\s+["']\\./tabs/${moduleNameFor(starter)}\\.svelte["']`,
      "m",
    );
    expect(source).not.toMatch(staticImport);
  });
});
