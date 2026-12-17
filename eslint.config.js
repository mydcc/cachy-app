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

import js from "@eslint/js";
import svelte from "eslint-plugin-svelte";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import svelteParser from "svelte-eslint-parser";
import globals from "globals";
import { servicesToStoresAllowlist } from "./eslint.architecture.boundaries.js";

// Svelte 5 runes are compiler-provided globals. They are resolved by
// svelte-eslint-parser inside .svelte files, but plain `.svelte.ts` modules need
// them declared explicitly.
const svelteRuneGlobals = {
  $state: "readonly",
  $derived: "readonly",
  $effect: "readonly",
  $props: "readonly",
  $bindable: "readonly",
  $inspect: "readonly",
  $host: "readonly",
};

export default [
  // Global ignores
  {
    ignores: [
      "build/",
      "dist/",
      ".svelte-kit/",
      "node_modules/",
      // Third-party and generated bundles that are vendored into the repo.
      // Linting them produces thousands of meaningless errors (e.g. the
      // Emscripten-generated Ammo.js build and the minified New Relic agent).
      "static/ammo/",
      "static/js/",
      "static/wasm/",
      // Agent-adapter output written by `gortex init`. Generated tooling, not
      // project source — the Pi extension is TypeScript the linter rejects.
      ".pi/",
      // Saved reference pages with vendored assets, not project source.
      "info/",
      // Test and build output.
      "playwright-report/",
      "test-results/",
      "coverage/",
      "technicals-wasm/target/",
      "technicals-wasm/pkg/",
    ],
  },

  // Base JS + TS config for all .js, .ts files
  {
    files: ["**/*.{js,ts}"],
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2021,
      },
      globals: {
        ...globals.browser, // For things like localStorage, fetch
        ...globals.node, // For things like process, __dirname
        ...svelteRuneGlobals,
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs.recommended.rules,
      // TypeScript resolves identifiers itself and `npm run check` is the gate
      // for that. ESLint's no-undef cannot see ambient/DOM type names such as
      // `EventListener` or `NodeJS` and reports them as undefined.
      // Turning it off for TS is the documented typescript-eslint guidance.
      "no-undef": "off",
      // Both the base rule and its TS variant flag the const-object-as-enum
      // pattern in src/types/orderTypes.ts, where `export const OrderSide` and
      // `export type OrderSide` occupy separate declaration spaces. That is
      // valid TypeScript — `npm run check` passes with zero errors — so tsc is
      // the authority here, not ESLint.
      "no-redeclare": "off",
      "@typescript-eslint/no-redeclare": "off",
      // Roadmap item 21's backlog reached zero — both rules are gates now.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_", "caughtErrorsIgnorePattern": "^_" }],
    },
  },

  // Architecture boundaries.
  //
  // Target layering: components -> stores -> services -> lib -> utils.
  // Gates are added only for leaf layers that are already clean, so the rule
  // cannot regress: `utils` is the bottom layer and must not reach up into
  // stores or services. Type-only imports stay allowed — they are erased at
  // compile time and carry no runtime coupling.
  //
  // The `lib -> services` gate lands with the PR that introduces ports for its
  // four remaining call sites; the `services -> stores` gate is the Phase 2
  // burn-down.
  {
    files: ["src/utils/**/*.ts"],
    ignores: ["**/*.test.ts", "**/*.spec.ts", "**/tests/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/stores/**",
                "**/stores/*",
                "**/services/**",
                "**/services/*",
                "**/lib/**",
                "**/lib/*",
                "$lib/**",
                "$lib/*",
                "**/components/**",
                "**/components/*",
              ],
              allowTypeImports: true,
              message:
                "Architecture: utils is a leaf layer and must not import from stores, services, lib, or components. Pass a callback/port instead.",
            },
          ],
        },
      ],
    },
  },

  // `lib` is the domain layer: it may be used by services, stores and
  // components, and must not reach up into any of them. All three directions
  // are gated here now that the last `lib -> stores` reads went through ports
  // (`src/lib/windows/storePort.ts`, the injected `IndicatorLayerSettings`).
  // Type-only imports stay allowed: a port declared in `lib` may be typed
  // against the store shape it will be handed, and `import type` is erased.
  {
    files: ["src/lib/**/*.ts", "src/lib/**/*.svelte"],
    ignores: ["**/*.test.ts", "**/*.spec.ts", "**/tests/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/stores/**",
                "**/stores/*",
                "**/services/**",
                "**/services/*",
                "**/components/**",
                "**/components/*",
              ],
              allowTypeImports: true,
              message:
                "Architecture: lib is a domain layer and must not import from stores, services or components. Introduce a port (interface/callback) and let the caller supply the implementation.",
            },
          ],
        },
      ],
    },
  },

  // Phase 2 burn-down: services must not import stores. State belongs to the
  // store layer; a service reads what it needs from a parameter or an injected
  // port. Existing violators are grandfathered in
  // eslint.architecture.boundaries.js — that list is burn-down only.
  {
    files: ["src/services/**/*.ts"],
    ignores: [
      "**/*.test.ts",
      "**/*.spec.ts",
      "**/tests/**",
      "src/services/__fixtures__/**",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/stores/**", "**/stores/*"],
              allowTypeImports: true,
              message:
                "Architecture: services must not import stores. Read the value from a parameter or an injected port; the store layer owns state.",
            },
          ],
        },
      ],
    },
  },
  {
    files: servicesToStoresAllowlist,
    rules: {
      // Grandfathered: see eslint.architecture.boundaries.js.
      "@typescript-eslint/no-restricted-imports": "off",
    },
  },

  // Svelte specific config
  {
    files: ["**/*.svelte"],
    plugins: {
      svelte: svelte,
      "@typescript-eslint": tsPlugin,
    },
    languageOptions: {
      parser: svelteParser,
      parserOptions: {
        parser: tsParser,
      },
      globals: {
        ...globals.browser,
        ...globals.node, // SvelteKit runs in both envs
        ...svelteRuneGlobals,
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs.recommended.rules,
      ...svelte.configs.recommended.rules,
      // Allow function declarations inside Svelte script blocks
      "no-inner-declarations": "off",
      // See the .{js,ts} block above — TypeScript owns identifier resolution.
      "no-undef": "off",
      "no-redeclare": "off",
      "@typescript-eslint/no-redeclare": "off",
      // Same gate as the .{js,ts} block above.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_", "caughtErrorsIgnorePattern": "^_" }],
    },
  },

  // FEAT-0987: UI components must obtain a branded `VenueOrderId` via
  // `resolveTpSlOrderId` rather than bypassing the boundary with
  // `asVenueOrderId`. Tests (`*.test.ts`) remain allowed to construct fixtures.
  {
    files: ["src/components/**/*.svelte", "src/components/**/*.ts"],
    ignores: ["**/*.test.ts", "**/*.spec.ts"],
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/tpslNormalize",
                "**/tpslNormalize.ts",
                "**/tpslNormalize.js",
              ],
              importNames: ["asVenueOrderId"],
              message:
                "FEAT-0987: UI components must not import `asVenueOrderId`. Resolve a branded `VenueOrderId` via `resolveTpSlOrderId`.",
            },
          ],
        },
      ],
    },
  },

  // Test, benchmark and spec files.
  //
  // Test code legitimately does things production code must not: replacing
  // module exports to inject mocks, requiring modules dynamically to control
  // import order, and wrapping assertions in scaffolding. These rules are
  // relaxed here only — they stay errors everywhere else. Note that tsconfig.json
  // excludes these paths, so `npm run check` does not cover them either.
  {
    files: [
      "**/*.test.ts",
      "**/*.spec.ts",
      "**/*.bench.ts",
      "tests/**/*.ts",
      "src/tests/**/*.ts",
      "src/benchmarks/**/*.ts",
    ],
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    languageOptions: {
      globals: {
        ...globals.vitest,
        ...globals.node,
      },
    },
    rules: {
      // `require()` is used to control module load order around vi.mock().
      "@typescript-eslint/no-require-imports": "off",
      // Assigning to an imported binding is how module state is stubbed.
      "no-import-assign": "off",
      // Try/catch scaffolding around assertions is acceptable in tests.
      "no-useless-catch": "off",
    },
  },
];
