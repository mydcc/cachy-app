# Bug-to-Property Traceability Matrix

Generated from `docs/backlog/bugs/*.md` (`status: done`) for the 4-pillar verification initiative (Waves 1–2c).

## Summary

| Category | Count | Share |
| :--- | ---: | ---: |
| Total `status: done` bugs | 395 | 100.0% |
| Covered by Property / Formal / AST Suites (Waves 1–2c) | 218 | 55.2% |
| Non-PBT (UI / Layout / Docs / CI / Deps / i18n) | 177 | 44.8% |

## Coverage by Area

| Area | Done Bugs | Verification Strategy | Target Suite(s) |
| :--- | ---: | :--- | :--- |
| `ui` | 69 | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| `execution` | 55 | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| `security` | 52 | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| `trade-panel` | 30 | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| `exchange` | 28 | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| `alerts` | 27 | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| `repo` | 14 | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| `ai` | 13 | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| `indicators` | 11 | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| `persistence` | 11 | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| `calculation` | 10 | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| `docs` | 7 | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| `ci` | 7 | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| `deps` | 6 | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| `i18n` | 5 | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| `api` | 5 | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| `market` | 5 | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| `chart` | 5 | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| `core` | 4 | Property + Static AST | `src/lib/calculators/calculator.prop.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| `market-data` | 4 | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/indicators.parity.prop.test.ts` |
| `chat` | 4 | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| `backend` | 4 | Non-PBT | Non-PBT (Server/SpacetimeDB module wiring; edition boundary in Wave 2b) |
| `tooling` | 4 | Non-PBT | Non-PBT (CLI/build/dev scripts) |
| `pwa` | 3 | Non-PBT | Non-PBT (Service Worker / manifest lifecycle) |
| `calculator` | 3 | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| `services` | 2 | Property + State Machine | `src/services/omsService.model.test.ts`, `src/services/security.prop.test.ts` |
| `settings` | 2 | Non-PBT | Non-PBT (UI/storage wiring; secret redaction & Class A boundary in Wave 2b) |
| `journal` | 2 | Non-PBT | Non-PBT (Journal UI/analytics; Class A boundary in Wave 2b) |
| `build` | 1 | Non-PBT | Non-PBT (Vite/WASM build pipeline) |
| `technicals` | 1 | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| `cloud` | 1 | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |

## Full Bug Index (`status: done`)

| Bug ID | Area | Classification | Verification Suite / Disposition |
| :--- | :--- | :--- | :--- |
| BUG-0001 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0002 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0003 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0004 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0005 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0006 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0007 | `i18n` | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| BUG-0008 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0009 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0010 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0038 | `pwa` | Non-PBT | Non-PBT (Service Worker / manifest lifecycle) |
| BUG-0042 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0043 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0047 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0048 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0049 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0051 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0052 | `api` | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| BUG-0053 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0054 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0055 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0056 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0058 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0059 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0060 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0061 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0062 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0063 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0064 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0065 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0066 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0076 | `i18n` | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| BUG-0078 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0079 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0182 | `core` | Property + Static AST | `src/lib/calculators/calculator.prop.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| BUG-0183 | `services` | Property + State Machine | `src/services/omsService.model.test.ts`, `src/services/security.prop.test.ts` |
| BUG-0184 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0185 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0192 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0206 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0207 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0208 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0209 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0210 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0211 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0213 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0215 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0216 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0217 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0218 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0219 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0220 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0221 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0225 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0226 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0230 | `market-data` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/indicators.parity.prop.test.ts` |
| BUG-0231 | `market-data` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/indicators.parity.prop.test.ts` |
| BUG-0232 | `settings` | Non-PBT | Non-PBT (UI/storage wiring; secret redaction & Class A boundary in Wave 2b) |
| BUG-0234 | `market-data` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/indicators.parity.prop.test.ts` |
| BUG-0235 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0236 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0237 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0238 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0241 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0243 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0244 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0246 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0248 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0249 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0250 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0252 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0266 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0267 | `api` | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| BUG-0268 | `api` | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| BUG-0270 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0271 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0272 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0273 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0280 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0281 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0282 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0283 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0284 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0286 | `core` | Property + Static AST | `src/lib/calculators/calculator.prop.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| BUG-0287 | `api` | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| BUG-0288 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0289 | `services` | Property + State Machine | `src/services/omsService.model.test.ts`, `src/services/security.prop.test.ts` |
| BUG-0290 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0291 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0292 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0293 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0294 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0295 | `api` | Non-PBT | Non-PBT (HTTP proxy/route wiring; codec & redaction invariants covered in Waves 2a/2b) |
| BUG-0296 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0297 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0298 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0302 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0307 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0308 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0309 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0310 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0311 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0312 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0313 | `build` | Non-PBT | Non-PBT (Vite/WASM build pipeline) |
| BUG-0314 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0315 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0317 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0324 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0329 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0331 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0347 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0354 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0355 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0356 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0357 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0358 | `market` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| BUG-0360 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0361 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0362 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0363 | `market` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| BUG-0372 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0373 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0379 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0380 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0381 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0382 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0383 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0384 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0385 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0386 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0402 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0404 | `chart` | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| BUG-0409 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0410 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0411 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0412 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0414 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0418 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0419 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0421 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0422 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0423 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0424 | `backend` | Non-PBT | Non-PBT (Server/SpacetimeDB module wiring; edition boundary in Wave 2b) |
| BUG-0425 | `backend` | Non-PBT | Non-PBT (Server/SpacetimeDB module wiring; edition boundary in Wave 2b) |
| BUG-0426 | `technicals` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0427 | `tooling` | Non-PBT | Non-PBT (CLI/build/dev scripts) |
| BUG-0428 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0429 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0430 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0431 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0433 | `backend` | Non-PBT | Non-PBT (Server/SpacetimeDB module wiring; edition boundary in Wave 2b) |
| BUG-0434 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0435 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0437 | `backend` | Non-PBT | Non-PBT (Server/SpacetimeDB module wiring; edition boundary in Wave 2b) |
| BUG-0441 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0442 | `journal` | Non-PBT | Non-PBT (Journal UI/analytics; Class A boundary in Wave 2b) |
| BUG-0443 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0444 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0445 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0447 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0448 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0449 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0450 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0451 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0452 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0453 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0455 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0456 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0457 | `chart` | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| BUG-0458 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0459 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0460 | `chart` | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| BUG-0462 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0463 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0464 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0465 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0466 | `cloud` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0468 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0469 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0470 | `tooling` | Non-PBT | Non-PBT (CLI/build/dev scripts) |
| BUG-0472 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0473 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0474 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0475 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0476 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0478 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0479 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0481 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0482 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0483 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0484 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0485 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0486 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0487 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0489 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0490 | `docs` | Non-PBT | Non-PBT (Documentation & links — covered by `npm run docs:links`) |
| BUG-0491 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0493 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0494 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0495 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0496 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0497 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0498 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0499 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0500 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0501 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0502 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0503 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0504 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0505 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0506 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0507 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0508 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0509 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0510 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0511 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0512 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0513 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0514 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0515 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0516 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0517 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0518 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0519 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0520 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0521 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0523 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0524 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0527 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0528 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0534 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0541 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0547 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0548 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0549 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0550 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0551 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0552 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0553 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0554 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0555 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0556 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0557 | `settings` | Non-PBT | Non-PBT (UI/storage wiring; secret redaction & Class A boundary in Wave 2b) |
| BUG-0558 | `market-data` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/indicators.parity.prop.test.ts` |
| BUG-0559 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0560 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0561 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0562 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0565 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0567 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0568 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0569 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0570 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0571 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0572 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0575 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0580 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0581 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0582 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0583 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0584 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0585 | `journal` | Non-PBT | Non-PBT (Journal UI/analytics; Class A boundary in Wave 2b) |
| BUG-0586 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0587 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0588 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0591 | `tooling` | Non-PBT | Non-PBT (CLI/build/dev scripts) |
| BUG-0592 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0593 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0594 | `core` | Property + Static AST | `src/lib/calculators/calculator.prop.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| BUG-0595 | `core` | Property + Static AST | `src/lib/calculators/calculator.prop.test.ts`, `src/services/accountReadOrder.formal.test.ts` |
| BUG-0596 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0599 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0601 | `i18n` | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| BUG-0602 | `i18n` | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| BUG-0603 | `i18n` | Non-PBT | Non-PBT (Locale strings — covered by `check-translations` & i18n CI) |
| BUG-0604 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0619 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0621 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0622 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0628 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1, PR #4640/#4641) |
| BUG-0631 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0632 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0633 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0636 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0637 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0638 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0639 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0645 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0647 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0648 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0649 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0650 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0651 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0652 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0653 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0654 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0655 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0656 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0657 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0658 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0659 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0660 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0661 | `chart` | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| BUG-0662 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0663 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0664 | `chart` | Non-PBT | Non-PBT (Canvas/LightweightCharts rendering — covered by component/visual tests) |
| BUG-0665 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0666 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0667 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0668 | `trade-panel` | Non-PBT | Non-PBT (UI form interaction — covered by component/E2E tests; underlying math in `calculator.prop.test.ts`) |
| BUG-0669 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0670 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0671 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0682 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0683 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0687 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0688 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0689 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0690 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0691 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0694 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0695 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0696 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0697 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0698 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0699 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0700 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0701 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0702 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0703 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0704 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0705 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0707 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0708 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0709 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0710 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0711 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0712 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0713 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0714 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0715 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0716 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0717 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0718 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0719 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0720 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0721 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0722 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0723 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0724 | `ai` | Non-PBT | Non-PBT (LLM prompt/UI wiring; key redaction covered in `security.prop.test.ts`) |
| BUG-0725 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0726 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0727 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0728 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0729 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0730 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0741 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a, PR #4645/#4650) |
| BUG-0750 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0753 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0754 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0755 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0757 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0759 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0761 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0762 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0768 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0776 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0777 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0778 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0779 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0780 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0781 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0782 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0783 | `pwa` | Non-PBT | Non-PBT (Service Worker / manifest lifecycle) |
| BUG-0784 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0785 | `market` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| BUG-0786 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0787 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0788 | `market` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| BUG-0789 | `market` | Differential + Loop Determinism | `src/services/alertEngine/ruleEvaluation.prop.test.ts`, `src/services/omsService.model.test.ts` |
| BUG-0790 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0791 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0792 | `deps` | Non-PBT | Non-PBT (Dependency updates & lockfile) |
| BUG-0793 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0794 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0795 | `ui` | Non-PBT | Non-PBT (UI/CSS/Layout — covered by `*.component.test.ts` & Playwright E2E) |
| BUG-0796 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0797 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0798 | `ci` | Non-PBT | Non-PBT (GitHub Actions / workflow config) |
| BUG-0799 | `repo` | Non-PBT | Non-PBT (Repository hygiene/scripts/hooks) |
| BUG-0832 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0834 | `tooling` | Non-PBT | Non-PBT (CLI/build/dev scripts) |
| BUG-0835 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b, PR #4653) |
| BUG-0836 | `pwa` | Non-PBT | Non-PBT (Service Worker / manifest lifecycle) |
| BUG-0839 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
