# Bug-to-Property Traceability Matrix

> Generated mechanically by `node scripts/generate-bug-matrix.mjs` from `docs/backlog/bugs/*.md` (`status: done`). Do not edit counts by hand.

## Summary

| Category | Count | Share |
| :--- | ---: | ---: |
| Total `status: done` bugs | 416 | 100.0% |
| Covered by Property / Formal / AST Suites (Waves 1–2c) | 211 | 50.7% |
| Non-PBT (UI / Layout / Wiring / Docs / CI / Deps / i18n) | 205 | 49.3% |

## Coverage by Area

| Area | Done Bugs | PBT/Formal Covered | Non-PBT | Primary Target Suite(s) |
| :--- | ---: | ---: | ---: | :--- |
| `ui` | 70 | 0 | 70 | Component / E2E / CI checks |
| `execution` | 64 | 62 | 2 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| `security` | 51 | 48 | 3 | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| `alerts` | 35 | 33 | 2 | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| `trade-panel` | 30 | 0 | 30 | Component / E2E / CI checks |
| `exchange` | 28 | 28 | 0 | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| `repo` | 14 | 0 | 14 | Component / E2E / CI checks |
| `ai` | 13 | 0 | 13 | Component / E2E / CI checks |
| `persistence` | 12 | 11 | 1 | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| `indicators` | 11 | 10 | 1 | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| `calculation` | 10 | 10 | 0 | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| `docs` | 7 | 0 | 7 | Component / E2E / CI checks |
| `ci` | 7 | 0 | 7 | Component / E2E / CI checks |
| `deps` | 6 | 0 | 6 | Component / E2E / CI checks |
| `i18n` | 5 | 0 | 5 | Component / E2E / CI checks |
| `api` | 5 | 0 | 5 | Component / E2E / CI checks |
| `market` | 5 | 0 | 5 | Component / E2E / CI checks |
| `chart` | 5 | 0 | 5 | Component / E2E / CI checks |
| `journal` | 5 | 0 | 5 | Component / E2E / CI checks |
| `core` | 4 | 0 | 4 | Component / E2E / CI checks |
| `market-data` | 4 | 0 | 4 | Component / E2E / CI checks |
| `chat` | 4 | 4 | 0 | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| `backend` | 4 | 0 | 4 | Component / E2E / CI checks |
| `tooling` | 4 | 0 | 4 | Component / E2E / CI checks |
| `pwa` | 3 | 0 | 3 | Component / E2E / CI checks |
| `calculator` | 3 | 3 | 0 | `src/lib/calculators/calculator.prop.test.ts` (Wave 1) |
| `services` | 2 | 0 | 2 | Component / E2E / CI checks |
| `settings` | 2 | 0 | 2 | Component / E2E / CI checks |
| `build` | 1 | 0 | 1 | Component / E2E / CI checks |
| `technicals` | 1 | 1 | 0 | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| `cloud` | 1 | 1 | 0 | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |

## Full Bug Index (`status: done`)

| Bug ID | Area | Classification | Verification Suite / Disposition |
| :--- | :--- | :--- | :--- |
| BUG-0001 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0002 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0003 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0004 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0005 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0006 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0007 | `i18n` | Non-PBT | Non-PBT (`i18n`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0008 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0009 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0010 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0038 | `pwa` | Non-PBT | Non-PBT (`pwa`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0042 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0043 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0047 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0048 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0049 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0051 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0052 | `api` | Non-PBT | Non-PBT (`api`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0053 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0054 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0055 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0056 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0058 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0059 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0060 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0061 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0062 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0063 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0064 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0065 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0066 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0076 | `i18n` | Non-PBT | Non-PBT (`i18n`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0078 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0079 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0182 | `core` | Non-PBT | Non-PBT (`core`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0183 | `services` | Non-PBT | Non-PBT (`services`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0184 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0185 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0192 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0206 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0207 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0208 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0209 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0210 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0211 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0213 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0215 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0216 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0217 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0218 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0219 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0220 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0221 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0225 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0226 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0230 | `market-data` | Non-PBT | Non-PBT (`market-data`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0231 | `market-data` | Non-PBT | Non-PBT (`market-data`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0232 | `settings` | Non-PBT | Non-PBT (`settings`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0234 | `market-data` | Non-PBT | Non-PBT (`market-data`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0235 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0236 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0237 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0238 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0241 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0243 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0244 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0246 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0248 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0249 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0250 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0252 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1) |
| BUG-0266 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0267 | `api` | Non-PBT | Non-PBT (`api`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0268 | `api` | Non-PBT | Non-PBT (`api`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0270 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0271 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0272 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0273 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0280 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0281 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0282 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0283 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0284 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0286 | `core` | Non-PBT | Non-PBT (`core`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0287 | `api` | Non-PBT | Non-PBT (`api`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0288 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0289 | `services` | Non-PBT | Non-PBT (`services`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0290 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0291 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0292 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0293 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0294 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0295 | `api` | Non-PBT | Non-PBT (`api`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0296 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0297 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0298 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0307 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0308 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0309 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0310 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0311 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0312 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0313 | `build` | Non-PBT | Non-PBT (`build`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0314 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0315 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0317 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0324 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0329 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1) |
| BUG-0331 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0347 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0354 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0355 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0356 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0357 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0358 | `market` | Non-PBT | Non-PBT (`market`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0360 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0361 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0362 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0363 | `market` | Non-PBT | Non-PBT (`market`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0372 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0373 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0379 | `calculator` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Wave 1) |
| BUG-0380 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0381 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0382 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0383 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0384 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0385 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0386 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0402 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0404 | `chart` | Non-PBT | Non-PBT (`chart`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0409 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0410 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0411 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0412 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0414 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0418 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0419 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0421 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0422 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0423 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0424 | `backend` | Non-PBT | Non-PBT (`backend`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0425 | `backend` | Non-PBT | Non-PBT (`backend`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0426 | `technicals` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0427 | `tooling` | Non-PBT | Non-PBT (`tooling`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0428 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0429 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0430 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0431 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0433 | `backend` | Non-PBT | Non-PBT (`backend`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0434 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0435 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0437 | `backend` | Non-PBT | Non-PBT (`backend`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0441 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0442 | `journal` | Non-PBT | Non-PBT (`journal`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0443 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0444 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0445 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0447 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0448 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0449 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0450 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0451 | `alerts` | Non-PBT (UI/Wiring) | Non-PBT (`alerts` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0452 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0453 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0455 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0456 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0457 | `chart` | Non-PBT | Non-PBT (`chart`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0458 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0459 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0460 | `chart` | Non-PBT | Non-PBT (`chart`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0462 | `indicators` | Non-PBT (UI/Wiring) | Non-PBT (`indicators` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0463 | `indicators` | Differential Fuzzing + Rust Prop | `src/services/indicators.parity.prop.test.ts`, `technicals-wasm/src/prop_tests.rs` (Wave 2c) |
| BUG-0464 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0465 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0466 | `cloud` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0468 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0469 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0470 | `tooling` | Non-PBT | Non-PBT (`tooling`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0472 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0473 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0474 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0475 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0476 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0478 | `alerts` | Non-PBT (UI/Wiring) | Non-PBT (`alerts` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0479 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0481 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0482 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0483 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0484 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0485 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0486 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0487 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0489 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0490 | `docs` | Non-PBT | Non-PBT (`docs`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0491 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0493 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0494 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0495 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0496 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0497 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0498 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0499 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0500 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0501 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0502 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0503 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0504 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0505 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0506 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0507 | `execution` | Non-PBT (UI/Wiring) | Non-PBT (`execution` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0508 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0509 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0510 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0511 | `execution` | Non-PBT (UI/Wiring) | Non-PBT (`execution` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0512 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0513 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0514 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0515 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0516 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0517 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0518 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0519 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0520 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0521 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0523 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0524 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0527 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0528 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0534 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0541 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0547 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0548 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0549 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0550 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0551 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0552 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0553 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0554 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0555 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0556 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0557 | `settings` | Non-PBT | Non-PBT (`settings`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0558 | `market-data` | Non-PBT | Non-PBT (`market-data`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0559 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0560 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0561 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0562 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0565 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0567 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0568 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0569 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0570 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0571 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0572 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0575 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0580 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0581 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0582 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0583 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0584 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0585 | `journal` | Non-PBT | Non-PBT (`journal`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0586 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0587 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0588 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0591 | `tooling` | Non-PBT | Non-PBT (`tooling`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0592 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0593 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0594 | `core` | Non-PBT | Non-PBT (`core`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0595 | `core` | Non-PBT | Non-PBT (`core`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0596 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0599 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0601 | `i18n` | Non-PBT | Non-PBT (`i18n`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0602 | `i18n` | Non-PBT | Non-PBT (`i18n`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0603 | `i18n` | Non-PBT | Non-PBT (`i18n`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0604 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0619 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0621 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0622 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0628 | `calculation` | Property + Z3 SMT | `src/lib/calculators/calculator.prop.test.ts` (Waves 1) |
| BUG-0631 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0632 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0633 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0636 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0637 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0638 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0639 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0645 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0647 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0648 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0649 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0650 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0651 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0652 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0653 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0654 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0655 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0656 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0657 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0658 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0659 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0660 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0661 | `chart` | Non-PBT | Non-PBT (`chart`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0662 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0663 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0664 | `chart` | Non-PBT | Non-PBT (`chart`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0665 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0666 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0667 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0668 | `trade-panel` | Non-PBT | Non-PBT (`trade-panel`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0669 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0670 | `security` | Non-PBT (UI/Wiring) | Non-PBT (`security` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0671 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0682 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0683 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0687 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0688 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0689 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0690 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0691 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0694 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0695 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0696 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0697 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0698 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0699 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0700 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0701 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0702 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0703 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0704 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0705 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0707 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0708 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0709 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0710 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0711 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0712 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0713 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0714 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0715 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0716 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0717 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0718 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0719 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0720 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0721 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0722 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0723 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0724 | `ai` | Non-PBT | Non-PBT (`ai`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0725 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0726 | `security` | Non-PBT (UI/Wiring) | Non-PBT (`security` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0727 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0728 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0729 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0730 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0741 | `exchange` | Property + State Machine | `src/services/exchange/exchangeCodecs.prop.test.ts`, `src/services/omsService.model.test.ts` (Wave 2a) |
| BUG-0750 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0753 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0754 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0755 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0757 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0759 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0761 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0762 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0768 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0776 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0777 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0778 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0779 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0780 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0781 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0782 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0783 | `pwa` | Non-PBT | Non-PBT (`pwa`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0784 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0785 | `market` | Non-PBT | Non-PBT (`market`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0786 | `persistence` | Non-PBT (UI/Wiring) | Non-PBT (`persistence` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0787 | `chat` | Static AST Boundary | `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0788 | `market` | Non-PBT | Non-PBT (`market`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0789 | `market` | Non-PBT | Non-PBT (`market`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0790 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0791 | `security` | Non-PBT (UI/Wiring) | Non-PBT (`security` UI/wiring/display defect; covered by component/integration/E2E tests) |
| BUG-0792 | `deps` | Non-PBT | Non-PBT (`deps`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0793 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0794 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0795 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0796 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0797 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0798 | `ci` | Non-PBT | Non-PBT (`ci`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0799 | `repo` | Non-PBT | Non-PBT (`repo`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0832 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0834 | `tooling` | Non-PBT | Non-PBT (`tooling`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0835 | `security` | Property + Static AST | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0836 | `pwa` | Non-PBT | Non-PBT (`pwa`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0838 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0839 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0849 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0852 | `persistence` | Boundary + Storage Invariants | `src/services/security.prop.test.ts`, `src/tests/architecture/local_first_edition_boundary.test.ts` (Wave 2b) |
| BUG-0854 | `ui` | Non-PBT | Non-PBT (`ui`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0858 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0859 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0861 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0862 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0864 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0865 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0866 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0875 | `alerts` | Property + WASM Core | `src/services/alertEngine/ruleEvaluation.prop.test.ts` (Wave 2c) |
| BUG-0882 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0883 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0884 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0885 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0887 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0888 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0889 | `execution` | Property + State Machine + Z3 | `src/services/orderGate.prop.test.ts`, `src/services/omsService.model.test.ts`, `src/services/accountReadOrder.formal.test.ts` (Waves 1, 2a, 2b) |
| BUG-0891 | `journal` | Non-PBT | Non-PBT (`journal`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0892 | `journal` | Non-PBT | Non-PBT (`journal`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
| BUG-0893 | `journal` | Non-PBT | Non-PBT (`journal`: UI / layout / docs / CI / wiring covered by component, E2E, or lint checks) |
