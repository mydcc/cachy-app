# TODO

_As of December 2026 (1.6.0-beta.730). ✅ = resolved (decision, code change, or live verification)._

Open items that need a decision or an action from a person, as opposed to work
that is planned and specified. Planned work lives in
[`backlog/`](backlog/README.md) and is scheduled in [`ROADMAP.md`](ROADMAP.md);
this is the shorter list of things waiting on **you**.

Add entries as they come up. Keep the "why it is here" line — an entry nobody
can act on without re-deriving the context is how the roadmap got long.

**How this relates to the backlog.** An entry here is a choice, not a task: no
one can pick it up until it is decided. Once you decide, it becomes a backlog
item — which **links back to the entry here** for the reasoning rather than
copying it. Several entries below are already referenced that way, and the
analysis stays here as the single source:

| This entry | Tracked as |
| --- | --- |
| 2 — numbers stored where strings are declared | Resolved: [`BUG-0002`](backlog/bugs/BUG-0002-numeric-zero-target-price.md) |
| 3 — Bitget WS field names | [`BUG-0001`](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md) |
| 4 — GPU Choppiness field | [`BUG-0005`](backlog/bugs/BUG-0005-gpu-chop-field-mismatch.md) |
| 7 — sentiment validation | [`BUG-0006`](backlog/bugs/BUG-0006-sentiment-response-unvalidated.md) |
| 10 — SymbolPicker `null` | [`BUG-0009`](backlog/bugs/BUG-0009-symbolpicker-null-resolution.md) |
| 12 — legacy AES-CBC blobs | Resolved: [`BUG-0004`](backlog/bugs/BUG-0004-legacy-aes-cbc-blobs.md) |
| 14 — order-map eviction | Resolved: [`BUG-0003`](backlog/bugs/BUG-0003-oms-preserve-latest-unenforced.md) |
| 15 — `extraClasses` ignored | [`BUG-0010`](backlog/bugs/BUG-0010-modal-extraclasses-ignored.md) |
| 18 — broader SpacetimeDB use | Decided: [ADR-0004](adr/0004-spacetimedb-data-scope.md) |
| 21, 22 — whitepaper phases 2 and 3 | Answered by [`MILESTONES.md`](MILESTONES.md); see the note on each |

References below to "Roadmap item N" mean the engineering log, now at
[`archive/engineering-log-2026-h1.md`](archive/engineering-log-2026-h1.md).

---

## 1. ✅ Rotate the imgbb API key — and decide whether it stays

**Roadmap item 24e.** **RESOLVED** (2026-08-02).

**Decision:** Hybrid approach — users must provide their own imgbb key.

**What was done:**
- Old key rotated at imgbb (invalidated)
- The shipped fallback key was later removed entirely (BUG-0720):
  `defaultSettings.imgbbApiKey` is `""`
- Settings UI enforces imgbb key as **required** (no screenshot upload without it)
- Users can rotate the key at any time via Settings → Integrations
- Link to https://api.imgbb.com/ provided in UI for easy access

**Result:** Screenshot upload requires the user's own key; nothing shipped is
known or shared. No silent feature breakage.

---

## 2. ✅ Numbers are stored where the trade state declares strings

**Roadmap item 21.** **RESOLVED** (commit `9df1928`, PR #1605). Tracked as
[`BUG-0002`](backlog/bugs/BUG-0002-numeric-zero-target-price.md), which has
the chosen rule and the tests that prove it.

Surfaced by typing `tradeState.update()` / `set()`, which
were `(curr: any) => any`. Giving them the real `TradeStateSnapshot` type made
the typechecker reject three call sites — so the signature was **left as `any`
with an explicit `eslint-disable` and a comment**, rather than casting the
disagreement away.

`TradeStateSnapshot` declares:

```ts
entryPrice: string | null;
targets: TradeTarget[];        // TradeTarget.price: string | null
```

Callers pass numbers:

| Site | What it passes |
| --- | --- |
| `src/services/app.ts:130` | `targets: [{ price: 120000, percent: 50 }]` |
| `src/components/shared/MarketOverview.svelte:356` | `newState.entryPrice = new Decimal(...).toNumber()` |

**Why it is not merely cosmetic.** `trade.svelte.ts` filters targets with:

```ts
(t) => t.price !== null && t.price !== "0"
```

`"0" !== "0"` is false, so a string zero is filtered out — as intended. But
`0 !== "0"` is **true**, so a *numeric* zero price passes a filter written to
remove zero-price targets. Demonstrated in isolation; **not** demonstrated to
occur in practice, because no path was traced that puts a numeric `0` there.
Treat that as the open question, not as a known bug.

**The decision:** either fix the callers to pass strings, or widen the declared
types to `string | number` and make every comparison go through `Decimal`. The
second is more honest about what the store actually holds; the first keeps the
comparisons simple. Both are better than the current state, where the type says
one thing and three callers do another.

## 3. ✅ Bitget WS order/position sync sends field names the account store never reads

**RESOLVED.** Tracked as
[`BUG-0001`](backlog/bugs/BUG-0001-bitget-ws-field-mismatch.md), fixed in
`1.0.0-beta.11` (PR #1607/#1609). **Decision:** `bitgetWs.ts` normalizes before
the store call — `normalizeOrderData()` / `normalizePositionData()` return the
shared `RawWsOrder` / `RawWsPosition` shape, so the Bitunix field names the
store reads are produced on the Bitget path too, and positions key on `symbol`
because Bitget's WS payload never sends a `positionId`. Covered by
`src/services/bitgetWs.test.ts`. The analysis below is kept as the record of
what the mismatch was.

**Roadmap item 21.** Found while typing the `any`-cast payloads in
`bitgetWs.ts`'s `handleMessage()`. It was deliberately *not* fixed inside that
lint pass — a live-trading correctness bug needs its own verified fix with a
test, which is what BUG-0001 became.

`accountState.updatePositionFromWs(data)` and `.updateOrderFromWs(data)`
(`src/stores/account.svelte.ts:68` and `:157`) are shared between the
Bitunix and Bitget WS handlers. Their field reads match **Bitunix's** raw
payload naming — `data.qty`, `data.positionId`, `data.orderStatus`,
`data.dealAmount`, `data.ctime`. `bitgetWs.ts`'s `handleMessage()`
(around line 489 for positions, line 471 for orders) builds a differently
-shaped object for Bitget:

| Function reads | Bitget's `handleMessage()` sends instead |
| --- | --- |
| `data.positionId` | *(not sent at all)* |
| `data.qty` | `size` |
| `data.orderStatus` | `status` |
| `data.dealAmount` | `filled` |
| `data.ctime` | *(not sent at all)* |

Two concrete consequences, both provable by reading the two call sites
side by side, not yet confirmed against a live Bitget account:

- `updatePositionFromWs`'s `isClose` check is
  `data.event === "CLOSE" || new Decimal(data.qty || 0).isZero()`. Since
  Bitget never sends `qty`, this evaluates to `true` on *every* position
  update, so the function only ever takes its splice-if-present branch —
  a newly opened Bitget position is never added to `accountState.positions`
  via WS.
- Every position that *is* somehow present is keyed by
  `String(data.positionId)`, which is `"undefined"` for every Bitget
  update (the field is never sent) — a second symbol's update would match
  and overwrite the first symbol's slot instead of creating its own.

**The decision:** either give `bitgetWs.ts` its own
`updatePositionFromWs`/`updateOrderFromWs`-equivalent that reads Bitget's
actual field names, or normalize Bitget's payload to the Bitunix field
names before calling the shared functions. Either way, this needs a test
that fails without the fix before being called done — the same discipline
that caught two overstated bug claims earlier in this item (see the
"Pass one" and "Pass nine" entries in `archive/engineering-log-2026-h1.md`'s item 21 log).

**A second, related finding in the same function, possibly why the first
one never surfaced in practice.** `handleMessage()` parses every incoming
message through `BitgetWSMessageSchema.safeParse(message)` before doing
anything else (`bitgetWs.ts:369`). That schema requires `action: z.string()`
and does not declare `event`/`code` fields and is not `.passthrough()`, so
a Bitget login acknowledgement shaped `{ event: "login", code: "00000" }`
either fails validation outright (if it has no `action` field, `safeParse`
returns `success: false` and the function returns before reaching the
login check) or, even if it somehow also carries an `action`, has `event`
and `code` stripped by zod before the login check ever sees them. The
code comment directly above the check already flags this uncertainty
("Assuming action is login for response? ... I might need to adjust
schema"). If this reads correctly, `isAuthenticated` never becomes `true`
via this path, `subscribePrivate()` never fires, and the private
order/position channels this file forwards to `accountState` never
actually get subscribed to over Bitget — which would make the field-name
mismatch above moot in practice, but leaves Bitget account sync silently
non-functional rather than merely wrong. Needs the same treatment: confirm
against a real Bitget login response, then fix the schema (or the check)
with a test.

## 4. ✅ GPU-accelerated CHOP (Choppiness) indicator writes to a field nobody reads

**OBSOLETE.** The WebGPU engine was removed with BUG-0931.

## 5. ✅ `src/utils/WasmTechnicalsCalculator.ts` appears to be unreachable

**RESOLVED** (2026-08-25). Tracked as
[`BUG-0313`](backlog/bugs/BUG-0313-wasm-build-ships-unloaded-artifact.md).
**Decision:** deleted (together with `src/utils/wasmTechnicals.ts`, item 9),
confirmed safe by the audit behind that item — no importer existed anywhere
in `src/`, and the live WASM path is `src/services/wasmCalculator.ts`.

**Roadmap item 21.** Found while typing this file's `any` casts — worth
recording before the typing work makes it look more alive than it is.

Nothing in `src/` imports or instantiates `WasmTechnicalsCalculator`. The
only other reference in the repository is
`tests/integration/wasm_parity.test.ts`, which mentions it in comments
only (never imports it) and whose one real test is `it.skip(...)`. The
class this project actually uses for WASM-accelerated technicals is a
different file, `src/services/wasmCalculator.ts` (wired into
`technicalsService.ts`, cleaned in the same pass as this one) — this looks
like an earlier implementation that was superseded and never removed.

**The decision:** either delete `src/utils/WasmTechnicalsCalculator.ts`
(and update or remove the comments in `wasm_parity.test.ts` that refer to
it), or, if it's kept intentionally for a reason not visible from the code
alone, say what that reason is so the next pass doesn't re-flag it. Left
in place and merely typed here per this repo's defensive-deletion rule:
code whose purpose isn't fully clear doesn't get deleted without a person
confirming it's safe to.

## 6. ✅ `forceRecalculateAtr()` in JournalContent.svelte has no trigger

**Roadmap item 21.** **RESOLVED** (2026-09-08). The decision landed on
"remove": the function no longer exists in the codebase — the automatic
silent repair (`journal.svelte.ts`'s `ensureBackgroundRepair()`, triggered on first Journal open and backed by
`dataRepairService.repairMissingAtr`) is the only ATR repair path, and the
DataMaintenance view exposes its maintenance actions. The prepared i18n
strings (`journal.confirmRecalculateAtr`, `journal.messages.atrRecalcStart`,
`journal.messages.atrRecalcError`) are dead and have been removed from
`en.json`/`de.json` together with their `schema.d.ts` entries. No manual
force-recalc-all button was built — the automatic repair covers the use
case, and a bulk rewrite button is not warranted by demand.

Found while typing/cleaning this file's unused-var
warnings. Small, low-risk gap — a maintenance action, not a correctness
bug — left in place rather than guessed at.

`JournalContent.svelte` defines a complete, working
`forceRecalculateAtr()`: it confirms with the user
(`journal.confirmRecalculateAtr`), shows loading/progress feedback
(`journal.messages.atrRecalcStart`), calls
`dataRepairService.repairMissingAtr(..., true)` — the `true` forces a
recalculation even for trades the scan doesn't flag as missing ATR — and
reports success or failure. Dedicated i18n strings exist for all of it.
But nothing in the file calls it: no button, no menu entry, no keyboard
shortcut.

For context, `journal.svelte.ts`'s `ensureBackgroundRepair()` already
runs a silent background repair on first Journal open for trades the scan
detects as missing ATR (`repairMissingAtr(callback)`, no force flag, no
UI feedback by design). `forceRecalculateAtr` reads like the manual
escape hatch for cases the automatic scan misses — useful, but only if a
person can actually reach it.

**The original decision point:** add a trigger (a button, likely near the other journal
maintenance/import actions) and decide the copy, or decide the automatic
repair is sufficient and remove this function. Left in place, not
removed, since a fully-built feature with prepared translations is not
"purpose unclear" — it's "purpose clear, UI incomplete," which needs a
placement decision, not deletion.

## 7. ✅ Sentiment cache and AI response are trusted without schema validation

**Roadmap item 21.** **RESOLVED** (2026-08-10). Tracked as
[`BUG-0006`](backlog/bugs/BUG-0006-sentiment-response-unvalidated.md), which
has the reinstated schemas and the tests proving the fallback now fires.

**Decision:** wired the two schemas back in exactly as decided below —
`safeParse()` on both the IDB read and the AI response, falling back to the
existing neutral-sentiment response on mismatch.

Found while removing two unused Zod schemas from
`newsService.ts` during a lint pass — worth recording before the removal
makes the gap invisible.

`newsService.ts` had `SentimentAnalysisSchema` and `SentimentCacheSchema`
defined but never referenced anywhere. `analyzeSentiment()` instead trusts
two values by direct cast, no validation:

- The IDB read: `dbService.get<{ data: SentimentAnalysis; timestamp: number;
  newsHash: string }>("sentiment", newsHash)` — a type parameter, not a
  runtime check.
- The AI provider's response: `const analysis: SentimentAnalysis =
  data.analysis;` — same thing, a type annotation on untrusted JSON from
  `/api/sentiment`.

This is inconsistent with the rest of the file: `fetchNews()` validates its
IDB cache read through `NewsCacheEntrySchema.safeParse()` a few lines above
(clearing and re-fetching on mismatch), and the CryptoPanic/NewsAPI
responses are validated server-side against `CryptoPanicResponseSchema` /
`NewsApiResponseSchema` before this file ever sees them. The sentiment path
is the one place that skips it.

**Consequence, not yet demonstrated:** a malformed or schema-drifted AI
response (or a stale/corrupted IDB entry) would flow straight into
`SentimentAnalysis`-typed state and out to the UI — `regime` outside the
four expected values, missing `score`, etc. — instead of being caught and
falling back to the existing neutral-sentiment error path this function
already has for every other failure mode.

**The decision:** wire the two schemas back in — `safeParse()` the IDB read
before trusting `cached.data`, and `safeParse()` `data.analysis` before
assigning it, falling back to the same `{score: 0, regime: "UNCERTAIN", ...}`
response the `catch` block already returns on any other failure. Left as a
lint-pass finding rather than fixed inline because it adds a new rejection
branch to a live external-AI call path, which needs its own test rather
than a drive-by change.

## 8. ✅ `src/lib/windows/implementations/ContentWindow.svelte.ts` appears to be unreachable

**RESOLVED.** Resolved: deleted.

**Roadmap item 21.** Found while typing this file's `any` casts during a
lint pass — the same shape of finding as item 5
(`WasmTechnicalsCalculator.ts`).

Nothing in `src/` imported or instantiated `ContentWindow` — a `grep -rl
"ContentWindow" src` turned up only its own file. It was a small, generic
"wrap any Svelte component in a window" class (`component`, `title`,
`options.props`), structurally identical to `ModalWindow` except for a fixed
`windowType: 'window'` and forwarding `options.props` into `componentProps`
(`ModalWindow` doesn't forward props at all). Since it had zero callers,
that difference was never exercised either.

**Resolved by [`FEAT-0045`](backlog/features/FEAT-0045-academy-as-window-type.md):**
deleted. `ModalWindow`/`IframeWindow` already cover every case it was meant
for — the props-forwarding gap only mattered if something needed it, and
nothing ever did, in the whole time it existed unreferenced.

## 9. ✅ `src/utils/wasmTechnicals.ts` appears to be unreachable

**RESOLVED** (2026-08-25). Tracked as
[`BUG-0313`](backlog/bugs/BUG-0313-wasm-build-ships-unloaded-artifact.md)
alongside item 5. **Decision:** deleted; the single remaining loader path is
`src/services/wasmCalculator.ts`, which now also consumes freshly generated
bindings instead of a hand-copied raw binary.

**Roadmap item 21.** Found while typing this file's `any` casts during a
lint pass — the same shape of finding as items 5 and 8
(`WasmTechnicalsCalculator.ts`, `ContentWindow.svelte.ts`).

Nothing in `src/` imports `loadWasm()`, `isWasmAvailable()`, or
`WASM_SUPPORTED_INDICATORS` from this file — a `grep -rln` for both
`from ".../wasmTechnicals"` and a bare `wasmTechnicals\b` (excluding the
file's own definition line) both come back empty. The project's actual
WASM-accelerated technicals path goes through `src/services/wasmCalculator.ts`
(see item 5's note that this is the file that's actually wired into
`technicalsService.ts`) — this file reads like an earlier or
alternative loader for the same `technicals_wasm.js`/`.wasm` static
assets, superseded and never removed.

**The decision:** either delete `src/utils/wasmTechnicals.ts`, or, if
it's kept intentionally (e.g. as a planned entry point for a future
loader consolidation), say what that reason is so the next pass doesn't
re-flag it. Left in place and merely typed here per this repo's
defensive-deletion rule: code whose purpose isn't fully clear doesn't
get deleted without a person confirming it's safe to.

## 10. ✅ `SymbolPickerWindow` can resolve its Promise with `null`, but the Promise's type says `boolean | string`

**Roadmap item 21.** **RESOLVED** (2026-08-10). Tracked as
[`BUG-0009`](backlog/bugs/BUG-0009-symbolpicker-null-resolution.md), which
has the caller audit and the fix.

**Decision:** `SymbolPickerWindow.destroy()` now resolves `false` instead
of `null`, matching `DialogWindow`'s existing cancel behavior — no caller
needed changes, since the audit found none in production code call
`showModal(..., 'symbolPicker')` today.

Found while typing this class's `any` casts during a
lint pass — recording before the typing makes the mismatch invisible
again.

`stores/modal.svelte.ts`'s `showModal()` constructs `new
Promise<boolean | string>((resolve) => { ... new SymbolPickerWindow(resolve)
... })` for the `'symbolPicker'` case. `SymbolPickerWindow` calls that
`resolve` two ways:

- `closeWith(value)` (called from `SymbolPickerView.svelte`'s
  `selectSymbol()`) — always a real symbol `string`.
- `destroy()` — calls `resolve(null)` unconditionally if the window is
  closed without a selection (e.g. the user clicks away or hits Escape),
  explicitly to signal "closed without selection."

`null` is not `boolean | string`. Any caller of `showModal(..., 'symbolPicker')`
that does `const result = await showModal(...)` and treats the result as
always a `string` (or always truthy/falsy in the `boolean` sense) will get
a real `null` on cancel instead — a shape the type signature says can't
happen.

**Consequence, not yet demonstrated:** whether this causes a visible bug
depends on how each caller of the symbol-picker modal handles the awaited
result — if a caller does e.g. `result.toUpperCase()` assuming `result` is
always a string, a cancel would throw.

**The decision:** either widen `showModal()`'s return type for the
`'symbolPicker'` case to `Promise<boolean | string | null>` (and update
every caller to handle `null`), or change `SymbolPickerWindow.destroy()`
to resolve with `false` instead of `null` to match the existing
`boolean | string` contract. Left as a lint-pass finding rather than
fixed inline because it changes a return type/call contract other code
depends on, not something safe to guess at without checking every caller.

## 11. ✅ `src/services/workerPool.ts` appears to be unreachable

**Roadmap item 21.** **RESOLVED.** Tracked as
[`FEAT-0262`](backlog/features/FEAT-0262-workerpool-wire-or-delete.md). The unused
`WorkerPool` service and its unit test were deleted after confirming zero callers in
production code.

## 12. ✅ Legacy AES-CBC blobs may no longer be decryptable — `LEGACY_ITERATIONS` was dropped in the Web Crypto rewrite

**Roadmap item 21.** **RESOLVED.** Tracked as
[`BUG-0004`](backlog/bugs/BUG-0004-legacy-aes-cbc-blobs.md), which has the
restored fallback chain, the fixture blob, and the tests that prove it.

Found while looking for a home for two newly-unused
constants (`LEGACY_ITERATIONS`, `IV_SIZE_CBC`) flagged by a lint pass —
`git log`/`git show` on the file traced the regression before deciding
whether the constants were safe to delete.

`src/services/cryptoService.ts` predates commit `560a15c7` ("feat:
Implementation of a new crypto service with Web Crypto API...") as a
CryptoJS-based implementation. That old version's decrypt path tried
**three** PBKDF2 configurations in order before giving up:

```ts
const attempts = [
  { iter: STRONG_ITERATIONS, hash: "SHA-256" },
  { iter: STRONG_ITERATIONS, hash: "SHA-1" },
  { iter: LEGACY_ITERATIONS, hash: "SHA-1" },  // for blobs older still
];
```

Commit `560a15c7` rewrote the file to use `window.crypto.subtle`
directly and kept the `AES-CBC` blob-format tag (`EncryptedBlob.method
=== "AES-CBC"`) as the marker for "this is a legacy blob," but dropped
the iteration-count fallback entirely. Today's `attemptDecrypt()`
(the `blob.method !== "AES-GCM"` branch) always derives the key with
`STRONG_ITERATIONS` (600000), regardless of the blob's age. The
`LEGACY_ITERATIONS` (10000) and `IV_SIZE_CBC` constants are what's left
of the old fallback — declared, never read by the new implementation.

**Consequence, not yet demonstrated against a real old blob.** `encrypt()`
only ever produces `method: "AES-GCM"` today, so this only affects
pre-rewrite `AES-CBC` blobs a user might still be carrying around (e.g.
in an old exported backup file, or migrated `localStorage` that was
never re-encrypted since). If such a blob was originally encrypted at
`LEGACY_ITERATIONS`, decrypting it now derives the wrong key at
`STRONG_ITERATIONS` — for AES-CBC specifically, which has no
authentication tag, a wrong key does not throw, it silently produces
garbage plaintext (the file's own comment on `decrypt()` already notes
this: *"AES-CBC lacks an authentication tag, so decrypting with the
wrong key can silently return garbage instead of throwing"*).

**The decision:** either restore a `LEGACY_ITERATIONS` retry inside the
`AES-CBC` branch of `attemptDecrypt()` (mirroring the old
`STRONG_ITERATIONS` → `LEGACY_ITERATIONS` fallback order, now via
`crypto.subtle.deriveKey` instead of CryptoJS), or confirm no
production blob still uses the pre-rewrite iteration count (e.g.
because every user has since re-saved their credentials, which
re-encrypts at `STRONG_ITERATIONS`/`AES-GCM`) and delete both constants
as confirmed-dead. Left as a lint-pass finding rather than fixed
inline because Klasse-A credential decryption needs a verified fix
with a test reproducing a real legacy blob, not a drive-by guess at
the missing fallback's exact shape.

## 13. ✅ `src/service-worker.ts` declares a runtime cache with a size bound that's never used

**Roadmap item 21.** **RESOLVED** (2026-09-08). The decision landed on
"remove": build-time-only caching is intentional and sufficient. The app
is Local-First — everything it needs offline is either a build asset or
in `static` (both cached at install), and no runtime-fetched asset has an
offline use case. `RUNTIME_CACHE`, `MAX_RUNTIME_CACHE_ENTRIES` and the
corresponding eslint-disable comment have been deleted;
`deleteOldCaches()` now only keeps `CACHE`. Runtime caching can be added
deliberately if a concrete offline use case appears.
That condition was met by FEAT-0265 (2026-11): `src/service-worker/runtimeCache.ts`
caches the lazily loaded three.js and physics files on first use.

Found while looking for a home for an unused
`MAX_RUNTIME_CACHE_ENTRIES` constant flagged by a lint pass.

The service worker declares two cache names: `CACHE` (build-time
assets) and `RUNTIME_CACHE` (for presumably dynamically-fetched,
non-build assets), plus `MAX_RUNTIME_CACHE_ENTRIES = 50` clearly meant
to bound the runtime cache's size (an LRU-style eviction policy is the
usual reason to track an entry-count cap). In the code as it stands:

- `RUNTIME_CACHE` is referenced exactly once — in `deleteOldCaches()`,
  to *exclude* it from deletion (`key !== CACHE && key !== RUNTIME_CACHE`).
  Nothing ever calls `caches.open(RUNTIME_CACHE)` or writes to it.
- `MAX_RUNTIME_CACHE_ENTRIES` is never read anywhere.
- The `fetch` handler's `respond()` function only ever opens `CACHE`,
  and only caches a response when `ASSETS.includes(url.pathname)` —
  i.e. only build-time assets get cached at all. Anything fetched at
  runtime that isn't in the build's static asset list (API responses
  aside, which are explicitly excluded) is never cached, runtime or
  otherwise.

**Consequence:** this reads like scaffolding for a runtime-caching
feature (cache dynamically-fetched assets too, bounded to the last N
entries) that was named and half-wired but never finished — not a bug
in the sense of wrong behavior, since nothing currently claims to
provide runtime caching, but a dead declaration next to an empty
implementation.

**The decision:** either implement the runtime cache (open
`RUNTIME_CACHE` in `respond()` for non-build-asset GET responses,
trim it to `MAX_RUNTIME_CACHE_ENTRIES` on write), or remove both
constants if build-time-only caching is intentional and sufficient.
**The original decision point:** implement or remove — the remove branch
was chosen (see the RESOLVED note above).
Left as a lint-pass finding rather than fixed inline: service-worker
caching behavior affects offline support and cache staleness across
every user's PWA install, which needs deliberate design and testing
(does eviction go by insertion order or last-access order? does a
100th write evict silently or reject?), not a guess made while
clearing an unused-variable warning.

## 14. ✅ `OrderManagementSystem.pruneOrders()`'s "protected buffer" for recent orders is never enforced

**Roadmap item 21.** **RESOLVED** (commit `4ad0348`, PR #1605). Tracked as
[`BUG-0003`](backlog/bugs/BUG-0003-oms-preserve-latest-unenforced.md), which
has the chosen rule and the tests that prove it.

Found while tracing an unused `PRESERVE_LATEST`
constant flagged by a lint pass.

`omsService.ts`'s `pruneOrders(forceOne = false)` has two steps once
`this.orders.size > this.MAX_ORDERS`:

1. **Safe Prune:** remove the oldest *finalized* orders (`filled`,
   `cancelled`, `rejected`, `expired`), iterating oldest-first.
2. **Force Prune** (only if step 1 wasn't enough): delete the
   single absolute-oldest order, active or not. Its own comment says
   *"unless we are inside the protected buffer"*.

`const PRESERVE_LATEST = 20;` is declared right above both steps with
the comment *"Protect recent orders from being pruned immediately (UI
needs to see them)"* — but neither step reads it. Step 2 deletes
`this.orders.keys().next().value` (the literal oldest) unconditionally
whenever the map is over `MAX_ORDERS`, with no check for how recently
it was inserted.

**Consequence, not yet demonstrated against a live session:** under
sustained order volume, Force Prune can evict an order inserted only
moments ago (well inside the last 20) once the map fills past
`MAX_ORDERS`, even though the code's own comments say that shouldn't
happen. Whether this is visible to a user depends on `MAX_ORDERS`'s
value relative to real trading volume and how quickly orders finalize
— not evaluated here.

**The decision:** the exact intended rule isn't fully spelled out by
the comments (skip Force-Prune entirely while `orders.size <=
PRESERVE_LATEST`? Or always keep the most-recently-inserted
`PRESERVE_LATEST` orders untouched regardless of map size, falling
back to some other eviction candidate when everything left is
"recent"?) — needs a person to pick the rule, then implement it with a
test that fills the ring buffer and asserts a just-inserted order
survives. Left as a lint-pass finding rather than guessed at inline:
this is live order-tracking state for a real-money trading engine: a
wrong guess about the eviction rule is worse than the current gap.

## 15. ✅ `modalState.show()`'s `extraClasses` parameter is accepted but never applied

**Roadmap item 21.** **RESOLVED** (2026-08-10). Tracked as
[`BUG-0010`](backlog/bugs/BUG-0010-modal-extraclasses-ignored.md), which has
the fix and a second, related bug it surfaced while verifying live.

**Decision:** wired as described below — `DialogWindow` now takes
`extraClasses` and applies it via `WindowBase.extraClasses` (the same
mechanism `ModalFrameWindow` already uses). Applying the class alone turned
out insufficient for the actual width, since `WindowFrame.svelte`'s inline
`style:width` always beats a class-based CSS rule — so `DialogWindow` also
sets `this.width`/`this.height` directly for known `extraClasses` presets,
the same way `WindowRegistry`'s `'academy'` entry already approximates the
same preset in JS instead of relying on the (inert, for this reason) CSS
class.

Found while typing/cleaning an unused-parameter
warning on `ModalManager.show()`.

`show(title, message, type, defaultValue, extraClasses)` in
`modal.svelte.ts` takes an `extraClasses` string but never reads it —
neither `DialogWindow`'s constructor call nor `SymbolPickerWindow`'s
gets it passed through. `uiManager.ts`'s `showReadme()` calls `show(
..., "modal-size-instructions")` with a comment explaining exactly why:
*"Pass the 'modal-size-instructions' class here to ensure it uses the
updated 80vw width."* That class is a real, working mechanism
elsewhere — `ModalFrame.svelte` has its own `extraClasses` prop
(`class="modal-content glass-panel {extraClasses}"`) that
`AcademyModal.svelte` uses directly. But `modalState.show()`'s dialogs
render through `DialogWindow` → `DialogView.svelte`, which doesn't use
`ModalFrame.svelte` and has no `extraClasses`/sizing mechanism of its
own to receive it.

**Consequence:** the instructions modal (dashboard/journal/changelog
readme, opened via `uiManager.showReadme()`) never gets the wider
80vw layout the comment says it should — it renders at whatever
`DialogView.svelte`'s own fixed/default width is instead.

**The decision:** wiring this through means picking where the class
should land — `DialogWindow` would need a new field (mirroring how it
already threads `title`/`message`/`type`/`defaultValue`), and
`DialogView.svelte` would need to actually apply it to its root
element the way `ModalFrame.svelte` does. Left as a lint-pass finding
rather than fixed inline: it touches the shared window-rendering path
every `modalState.show()` alert/confirm/prompt goes through, so a
rushed change risks affecting more than the one instructions-modal
call site it was written for. The parameter itself is kept (not
deleted) with a `docs/TODO.md` pointer, since `uiManager.ts` still
depends on its position in the call signature.

*(2026-11-04: `src/services/uiManager.ts` was removed in BUG-0790, so
`showReadme()` no longer exists in `src/` and the call site this section
describes is gone. ADR-0006's `modalState` row was corrected in the same
change. The `extraClasses` decision itself is unchanged — but the reason given
above for keeping the parameter no longer holds: no caller passes a fifth
argument at all.)*

## 16. ✅ Ichimoku's lagging span (Chikou Span) is accepted as a parameter but never computed

**RESOLVED** (2026-09-08). Implemented the lagging span and wired it into
the chart: `JSIndicators.ichimoku()` now takes `close` as its third
parameter and returns `lagging[i] = close[i + laggingSpan2]` (NaN beyond
the lookahead window), and `indicatorLayer.ts` draws it as a fifth
Ichimoku line on the price pane. The `laggingSpan2` parameter now also
drives the spanA/spanB forward displacement — it was previously hardcoded
to `basePeriod`, and `indicatorLayer.ts` was passing `0` instead of the
user's `ichimoku.displacement` setting; both call sites now pass the
setting, behavior-identical at the default 9/26/52 (displacement 26
== basePeriod). Covered by two new tests in `indicators.test.ts` (shift
direction and displacement effect). WASM Ichimoku remains four-output by
design; the Chikou is computed JS-side only.

**Roadmap item 21.** Found while typing/cleaning an unused-parameter
warning on `JSIndicators.ichimoku()`.

`ichimoku(high, low, conversionPeriod, basePeriod, spanBPeriod,
laggingSpan2)` in `src/utils/indicators.ts` takes a `laggingSpan2`
parameter — both call sites pass a real value (`technicalsCalculator.ts`
passes the user's configured `displacement` setting, `indicators.test.ts`
passes a literal `5`) — but the function body never references it.
Conversion, base, and both spans (A and B, each correctly shifted forward
by `displacement`) are all computed; the return object's `lagging` field
is unconditionally `new Float64Array(0)`, an empty array.

**Consequence:** none currently, because nothing reads `.lagging` —
`grep -rn "\.lagging\b"` across `src/` turns up only the assignment
itself. `technicalsCalculator.ts` only destructures `conversion`/`base`/
`spanA`/`spanB` from the result. So this is a documented-but-inert gap,
not a live bug: standard Ichimoku display includes the Chikou (lagging)
span, and this implementation silently omits it rather than computing it
wrong.

**The decision:** either implement the lagging span (the Chikou Span is
typically `close` shifted *backward* by `laggingSpan2` periods, which
needs `close` threaded into `ichimoku()` — it isn't currently a
parameter) and wire `.lagging` into whatever chart component ends up
displaying it, or drop the parameter and rename/document `lagging` as
"reserved, not implemented" if Chikou Span support isn't planned. Left
as a lint-pass finding rather than guessed at inline: adding a new
parameter (`close`) to a shared indicator function's signature affects
every caller, and picking the wrong shift direction or source series
would ship a wrong-but-plausible-looking chart line.

## 17. `effectsState.triggerSmash()` (the glass-shatter physics FX) has no production caller

**Roadmap item 21.** Found while typing `src/lib/physics/StressLogic.ts`'s
Ammo.js `any` casts — the last file in the warning backlog, deliberately
saved for last because it needed real usage-tracing before typing it.

`StressLogic` is a full Ammo.js/WASM physics wrapper (lazy-loads the
WASM module, builds a rigid-body world, fractures a DOM element into
tumbling glass shards) wired into `FXOverlay.svelte`, which reacts to
`effectsState.smashTarget` being set. The only caller of
`effectsState.triggerSmash()` that sets it is
`src/stores/effects.test.ts` — `grep -rn "triggerSmash" src` (excluding
that test file and the store's own definition) comes back empty. Unlike
`effectsState.triggerProjectile()` (called from `+page.svelte:672`) and
`.triggerFeed()` (called from `WindowFrame.svelte:561`), which both have
real UI triggers, nothing in the app currently invokes `triggerSmash()`.

**Consequence:** the entire glass-shatter feature — and this file's
physics code — is currently unreachable from the running app. This also
means the `any`-removal typing done here (a set of local interfaces for
the exact Ammo.js calls this file makes, derived from the file's own
existing working code, not the official Ammo.js API surface, which has
no TypeScript types at all) could only be verified via `npm run check`
and reading the Bullet Physics API the calls match — not by actually
triggering the effect in a browser and watching it run, since there is
currently no UI path that does.

**The decision:** either wire a real trigger into the UI (a mascot
"smash" interaction, a delete-with-flourish animation — whatever this
was originally built for), or, if the feature was abandoned, decide
whether to keep it (as dead-but-typed code, like items 5/8/9/11's
"appears unreachable" findings) or remove it. If kept and later wired
up, the person doing so should manually exercise it once in a real
browser before trusting the physics behavior, since this pass's typing
was never run.

## Add new items below

<!--
Template:

## N. Short title

**Where it came from.** One line, so the entry survives without you.

What has to happen, and what the options are.
-->

## 18. ✅ Broader SpacetimeDB use beyond chat needs its own ADR

**RESOLVED.**

**Roadmap item 25** (`## Later`). Not a bug or a gap — a standing
guardrail for the next time someone proposes a server-side feature.

Global Chat is currently the only Class B (server-may-hold) data, and
`docs/adr/0001-local-first-boundary.md` spells out the four conditions
any *new* Class B feature must satisfy: opt-in and off by default,
authenticated (no anonymous access), minimal (no Class A data, not even
as metadata), and non-essential (the calculator/journal/risk tooling
works fully without it). See also `AGENTS.md`'s Local-First section.

**The decision:** nothing to decide right now — no feature is proposed; this stays a standing guardrail. When one comes up (more SpacetimeDB tables, a new sync
feature, anything that would put user data on a Cachy server), it needs
its own ADR checked against those four conditions before being built,
not folded into this item.

> **Resolved, August 2026 — three features were proposed and are now
> decided in [ADR-0004](adr/0004-spacetimedb-data-scope.md).** Success-based
> chat filtering is **rejected** in its proposed form (journal-derived, so
> Class A metadata — the same mechanism that was already built and removed
> under engineering-log item 12a); peer-signal reputation is admissible
> instead. Copy trading is admissible as **price levels only** — sharing
> position size publishes the sharer's account balance by arithmetic.
> Pre-flight trade verification is **core and local**, explicitly not a
> SpacetimeDB feature.
>
> ADR-0004 also adds **Class C** (public market data, no user identity
> attached) and distinguishes a Cachy-operated instance from a
> user-operated one. This item stays open as the standing guardrail: a
> feature ADR-0004 does not cover still needs its own.

> **✅ RESOLVED, September 2026.** The guardrail lives in the ADRs now, not
> in this list: ADR-0004 (accepted 2026-08-25, status drift from
> `Proposed` fixed here) holds the standing rule — a feature it does not
> cover needs its own ADR — and `docs/adr/README.md` already requires an
> ADR whenever a change "alters where user data lives or what leaves the
> device" or "introduces or removes a server component". No open decision
> remains, so a TODO entry adds nothing the ADR set doesn't enforce.
> The item was closed as documentation-only: no code change.

## 19. ✅ Publish `/docs` to Confluence as a read-only mirror

**RESOLVED.** Dropped.

**Roadmap item 26** (`## Later`). Infrastructure/tooling work, not a
code change.

The repo's `/docs` (ADRs, ROADMAP, REPO-AUDIT, this file) would be
mirrored read-only to Confluence so non-engineering stakeholders can
read it without a GitHub account. The repo stays the source of truth;
Confluence would just be a synced copy.

> **Dropped, August 2026, together with item 20 below — same reasoning
> applies to both.** Nobody outside the repository needs to read these
> documents today: one developer, working with AI agents that read the
> repo directly. A synced copy is a second place for the same fact to go
> stale in, which is exactly the failure `REPO-AUDIT.md` documents.
>
> **Reopen this when it stops being true** — specifically, when a
> non-technical stakeholder needs to read planning docs without repo
> access. The natural trigger is [M5](MILESTONES.md#m5--community--whitelabel-edition)
> or [M6](MILESTONES.md#m6--extensions--pro-modules): a whitelabel customer or
> a plugin buyer who needs visibility without a GitHub account. Until
> then, `docs/` and `docs/backlog/` are the only copy.

## 20. ✅ Mirror this roadmap as Jira epics for tracking

**RESOLVED.** Dropped.

**Roadmap item 27** (`## Later`). Same shape as item 19 — project-
management tooling, not code.

**What Jira would offer that the backlog doesn't:** access for people
without repo access, sprint/velocity tracking, a portfolio view across
several projects, assignment workflows. **What it can't do that the
backlog can:** be read by an agent without an API round-trip, version
with the code so a commit or a test can cite an ID permanently, or be
validated in CI (`npm run backlog:check`).

> **Dropped, August 2026.** [`backlog/`](backlog/README.md) is now what
> item 20 originally wanted — sortable, ordered, machine-readable work
> items — and it is better suited to this project's actual shape (one
> developer, AI agents doing the work) than Jira would be. A second
> tracker here would only be a second place for the same fact to drift,
> which is the exact problem `REPO-AUDIT.md` already documented once.
>
> **Reopen together with item 19** when non-repo people need to interact
> with planned work — a whitelabel customer's support tickets ([M5](MILESTONES.md#m5--community--whitelabel-edition)),
> or a plugin vendor's issues ([M6](MILESTONES.md#m6--extensions--pro-modules)).
> When that day comes, GitHub Issues is the cheaper first step before
> Jira: already available, natively linked to PRs — used for bug reports
> from outside the repo, with `backlog/` staying the single source for
> planned work rather than issues duplicating it.

## 21. Mobile native adaptation — narrowed to background alerting, platform still open

**Roadmap item 28** (`## Later`). The whitepaper promises this to
readers; item 9's whitepaper audit (`docs/archive/engineering-log-2026-h1.md`, 🟢) found the
claim but explicitly left open whether it's a real commitment.

> **Narrowed, August 2026 — the reason to go native is now specific rather
> than aspirational, but the platform choice is still open.**
>
> A PWA cannot deliver background price/indicator alerts without breaking
> ADR-0004: a Service Worker is killed after ~30s idle, so holding an
> exchange WebSocket in the background is not possible, and the only
> PWA-native alternative — Web Push — requires a **server** to hold the
> alert definition and trigger the push. What symbols and levels a user
> watches is their strategy, Class A under ADR-0001, and a Cachy-operated
> server evaluating it is exactly what ADR-0004 forbids. Periodic
> Background Sync is not a real alternative either: Chromium-only, with an
> interval the browser decides (practically ≥12h with no guarantee),
> useless for a price alert.
>
> A native Android app with a foreground service can hold the exchange
> connection and evaluate alerts **on the device**, so the definition never
> leaves it — the only way to get background alerting that stays inside
> the Local-First boundary. Real costs, stated plainly: Android requires a
> persistent notification for a foreground service and the user must
> exempt the app from battery optimisation or Doze kills it; Play Store
> review is stricter for finance apps (sideloading avoids that, at the
> cost of legitimacy for a trading tool); **iOS gets none of this** —
> background WebSockets are blocked there regardless, leaving only the
> server-side path (and its ADR-0004 problem) or nothing.
>
> **Recommended scope: an alert-only companion, not a full port.** The
> calculator, journal and trading UI stay PWA — a WebView wrapper around
> them would inherit the PWA's limits anyway, so porting them natively buys
> nothing. Only the alert engine needs a native shell. Tracked as
> [`IDEA-0037`](backlog/ideas/IDEA-0037-android-alert-companion.md).
>
> **One decision is made regardless of the platform question, because it's
> cheap now and expensive later:** [`FEAT-0027`](backlog/features/FEAT-0027-alert-engine.md)'s
> evaluation core is **Rust compiled to WASM**, decided on the requirement
> that evaluation be the most robust and safest option available. It extends
> the existing `technicals-wasm/` toolchain rather than introducing a new one,
> and the same crate cross-compiles for Android via `cargo-ndk` — so a native
> companion reuses it instead of reimplementing alert logic in Kotlin. Two
> engines disagreeing about whether RSI crossed 30 is a correctness bug, and
> it is far cheaper to prevent in M4 than to fix after both exist. Alert CRUD,
> storage, settings and UI stay TypeScript/Svelte.
>
> **This costs nothing elsewhere in the app**, which was the other open
> question: the companion renders no UI, so the PWA is not wrapped or
> rebuilt and the 3D background, WebGPU path and Svelte reactivity are
> untouched. A Capacitor-style WebView wrapper *would* have put those at risk
> (WebGPU support in Android's WebView is limited) — avoiding that is
> precisely why the scope is alert-only. Full comparison in
> [`IDEA-0037`](backlog/ideas/IDEA-0037-android-alert-companion.md).
>
> **The decision still open:** whether to build the companion at all, and
> if so, on what timeline. Scheduled under M6 since the 1.6.0 docs pass
> (M4 is delivered) — see
> [`IDEA-0037`](backlog/ideas/IDEA-0037-android-alert-companion.md). Not
> urgent — nothing here blocks M0–M3.

## 22. ✅ Institutional features

**RESOLVED.** Resolved: self-hosted, not hosted.

**Roadmap item 29** (`## Later`). Same shape and same source as item 21
above — a whitepaper "Phase 3" promise that item 9's audit flagged but
did not resolve.

No feature list, no target customer definition, nothing scoped.

> **Resolved, August 2026.** An earlier version of this document (and a
> first pass at `VISION.md`) stated flatly that Cachy is "not for
> institutions" — that was an overreach on my part, drawn from the code
> being single-user and from the whitepaper's unscoped claim, not from
> anything the maintainer asked for. The maintainer's actual goal —
> indispensable for large investors, the way leading market tools are — is legitimate
> and is now the stated direction.
>
> The resolution distinguishes two different things "institutional" can
> mean. **Individuals at institutions using the product** — analysts,
> discretionary traders — were never excluded and need nothing new; that's
> how professional market tools actually relate to institutions and it's fully
> compatible with Local-First. **Cachy operating a multi-tenant service for
> an institution** is the part that's out of scope, because what regulated
> finance needs from that (centralised audit logging, retention under a
> compliance officer, tenant admin, SSO) requires the operator to control
> user data — the opposite of commitment 1.
>
> [ADR-0004](adr/0004-spacetimedb-data-scope.md)'s user-operated-instance
> distinction already resolves this: an institution reaches full
> capability, compliance included, by deploying the **Private edition on
> its own infrastructure**, where it is its own data controller.
> `VISION.md` now states this directly (see "Who it is for" and "How it
> pays for itself" — an enterprise licence for the self-hosted build,
> support and institution-specific plugins such as SSO or audit export, not
> seats in a Cachy-run cloud). The whitepaper's "Phase 3" section is
> rewritten to match, in the same pass as this resolution — the ambition is
> real, the path is self-hosted rather than hosted. Phase 2 (mobile) was
> rewritten alongside it: its "wrap in Capacitor.js" + "Push Notifications"
> plan had the same problem as item 21 above — it implied server-triggered
> push, which ADR-0004 forbids — and now matches
> [`IDEA-0037`](backlog/ideas/IDEA-0037-android-alert-companion.md).

## 23. ✅ Orphaned Render.com integration still auto-deploys and fails

**RESOLVED.**

**Roadmap item 24**'s scripts audit already flagged half of this
(`docs/archive/engineering-log-2026-h1.md`: *"`render_build.sh` targets Render.com, while the
project deploys to aaPanel through `deploy.sh`. Nothing references
it."*) — surfaced again because a live Render deployment attached to
this repo actually failed on `develop`/PR #1593.

Both files have been removed from the repository:

- `render.yaml` — deleted; no longer triggers Render auto-builds on push.
- `scripts/render_build.sh` — deleted; superseded by `scripts/build_wasm.sh`
  (used by `npm run dev`/`npm run build` locally and by the aaPanel deploy
  path via `deploy.sh`).

The Render service itself (on the Render dashboard) still needs to be
disconnected/deleted by whoever owns that account — that step is not
reachable from this repo or GitHub alone.

## 24. ✅ PWA manifest — splash screen and long-press shortcuts broken on Android

**RESOLVED.** Resolved: device-side ad blocker.

**Raised by the maintainer**, August 2026: the installed Android PWA lost its
splash-screen background, its install-dialog screenshots and its long-press
context menu.

**Root cause: an ad blocker on the test device was blocking Chrome's own
connection to Google's WebAPK infrastructure.** Nothing in this repo, this
server, or the manifest itself was ever the reason — five rounds of
server-side investigation (documented in
[`BUG-0038`](backlog/bugs/BUG-0038-android-manifest-regressions.md)) checked
reachability from *Google's* side (Lighthouse, Googlebot) and never could
have found a block on the *phone's* side of that connection. Worth
remembering for any future PWA-install symptom that resists every
server-side fix: check the installing device's own network stack (ad
blockers, private DNS, VPNs) before spending more effort on the server.

Real, independent fixes made along the way and kept regardless: the two
mislabelled JPEG screenshots (now correctly typed), a proper safe-zone-padded
`maskable` icon pair (fixes a genuine white-splash bug in browsers that don't
share Chrome's specific issue, e.g. Brave), and HTTP/2 correctly enabled on
`dev.cachy.app`. A follow-up bug found once shortcuts started rendering —
empty icon slots in the shortcut menu, traced to a `maskable`-only shortcut
icon Android's shortcut renderer doesn't handle — was fixed by reverting
those to a plain `purpose: "any"` icon.

Still open as deployment follow-ups, outside this item and no longer tracked
by it (`BUG-0038` is closed): `www.cachy.app` still serves the wrong TLS
certificate (a real, separate infra bug); `cachy.app` hasn't had the
`http2 on;` fix applied yet (only `dev.cachy.app` was).

## 25. ✅ `IframeWindow`/`WindowManager.openIframe()` appear to be unreachable

**FEAT-0050.** **RESOLVED** (2026-09-09) — obsolete: the premise no longer
holds. `openIframe()` has a live production caller:
`NewsSentimentPanel.svelte`'s `handleArticleClick()` opens news articles
in an `IframeWindow` whenever the user's `newsOpenBehavior` setting is not
"new_tab" (that path uses `window.open` instead). The panel itself is
mounted twice in `+page.svelte` (sidebar variant) and also hosted inside
`NewsFrameWindow`, so the caller is on a rendered page. (`NewsFrameWindow`
was removed later in BUG-0790; the `+page.svelte` sidebar mounts keep the
caller reachable and this conclusion unchanged.) A session can
therefore legitimately contain an `IframeWindow` (persisted news-article
window, `storageKey: "news_article"`), which makes `createFromData()`'s
`'iframe'` rehydration branch reachable too. The grep that originally
flagged this item predates the news article open-behavior setting that
introduced the caller. No code removed; `IframeWindow`, `IframeView`,
`openIframe()` and the registry entry all stay.

Found while writing the "every `WindowType` union member has a
registry config" test — `iframe` had none (`getConfig()` silently fell back
to `window`'s defaults), the same shape of gap `chatpanel` was before
FEAT-0045 removed it. Fixed the immediate gap by adding a registry entry
(`WindowRegistry.svelte.ts`), but that only makes the fallback correct, not
the type reachable.

`grep -rn "openIframe\|new IframeWindow" src` (excluding
`IframeWindow.svelte.ts`'s own definition) turns up only `WindowManager`'s
own `openIframe()` method and the `'iframe'` case in `createFromData()`
(session rehydration) — no UI ever calls `openIframe()`. The component that
looks like it should, `FloatingIframeButton.svelte`, opens `ChannelWindow`
instances instead, not `IframeWindow`. Since nothing ever constructs an
`IframeWindow`, no session could ever contain one to rehydrate either, so
`createFromData()`'s `'iframe'` branch is unreachable too.

**The original decision:** same shape as items 5/8/9/11/17 — either wire a real
caller to `openIframe()` (if generic externally-hosted iframe embedding,
distinct from `ChannelWindow`'s more specific use, is still wanted), or
remove `IframeWindow.svelte.ts`, `IframeView.svelte`, `openIframe()`, and the
`createFromData()` case if `ChannelWindow` already covers every case this was
meant for. Left in place per this repo's defensive-deletion rule.

## 26. ✅ Edition entitlement: what replaces the cheat code, and which payment rail issues it

**Raised by the maintainer, August 2026** — planning session on the edition
strategy. The runtime edition switch is currently a 5-character cheat code
(`PowerToggle.svelte`) flipping a boolean. That was the right pragmatic tool
and it does not carry to an audience: it is a shared secret, it cannot be
revoked, it cannot express module sets, and a future licence purchase has
nothing to hand the buyer.

The **mechanism** is specced as
[`FEAT-0187`](backlog/features/FEAT-0187-edition-entitlement-switch.md)
(offline-verified signed entitlement naming a module set; footer switch
stays; cheat code becomes a dev-only override). The **rail** that issues
entitlements is parked as
[`IDEA-0188`](backlog/ideas/IDEA-0188-payment-rails-licensing.md)
(BTCPayServer / Stripe / token-gated, external issuer, app never phones home).

> **Decided, 2026-08-13 (maintainer):**
>
> 1. **Token format: signed JSON.** A minimal own format — JSON naming the
>    enabled module set, Ed25519-signed, verified via Web Crypto against a
>    public key embedded in the build. No JWT library in the bundle, no
>    claims semantics that suggest online validation. The entitlement
>    store's interface hides the format, so a wallet-signature proof can be
>    added later as a second verifier without touching consumers.
> 2. **Grandfathering: auto-migration.** On first start after the update, an
>    install with `isProLicenseActive` already true generates a local
>    **dev-class** entitlement — initiated users lose nothing, and the
>    self-issued token stays distinguishable from a purchased licence.
> 3. **Rail direction: BTCPayServer first.** Self-hosted, Bitcoin, no
>    payment processor holding customer data. Stripe stays noted in
>    [`IDEA-0188`](backlog/ideas/IDEA-0188-payment-rails-licensing.md) as a
>    possible later fiat on-ramp; token-gating (NFT) remains a spike, not a
>    commitment. Build start remains M6. Revenue framing lives in
>    `VISION.md` ("How it pays for itself") and only there.
>
> FEAT-0187's open questions are resolved by 1 and 2; the item still waits
> on [`FEAT-0014`](backlog/features/FEAT-0014-edition-build-targets.md)
> before it can be `ready`.

## 27. ✅ Third-party reference material tracked in the public repository

**Raised in the same session.** **RESOLVED** (2026-08-23). Tracked as
[`BUG-0192`](backlog/bugs/BUG-0192-third-party-assets-in-repo.md), which has
the audit results and cleanup details.

**Decision & Actions:**
- **`bitunix_screenshot_of_ui_tpmp/` (32 screenshots):** Audited all 32 images.
  Confirmed zero personal/account balances or private credentials. Complete UI
  gap and visual inventory was documented in
  [`IDEA-0199`](backlog/ideas/IDEA-0199-bitunix-ui-analysis.md) (resolving
  [`IDEA-0191`](backlog/ideas/IDEA-0191-trade-panel-reference-audit.md)).
  Folder removed from the repository.
- **`info/` (saved third-party web pages):** Deleted.
- **`verification/` & `src/verify_settings_v2.py` (ad-hoc pre-e2e test artefacts):**
  Deleted; superseded by `tests/e2e/`.
- **`report.md`:** Confirmed already absent at root.
- **`.gitignore`:** Added ignore rules for temporary planning assets and scratch
  folders (`*_tpmp/`, `*_tmp/`, `verification/`, `info/`).

## 28. ✅ Dependabot alerts bundled inside npm's own CLI tarball — resolved by an npm upgrade

**Raised by Dependabot**, August 2026. **RESOLVED** (2026-09-27) — not by
action, but by an `npm` upgrade that landed in the tree on its own. Two
statements in the original entry are no longer true and are corrected below.

**Verified state as of 2026-09-27.** The GitHub API reports **0 open, 0
dismissed, 22 fixed** Dependabot alerts. Every advisory range is now outside
the installed version:

| Package | Advisory range | Installed |
| --- | --- | --- |
| `ip-address` (in npm's bundle) | `<= 10.3.0`, `<= 10.2.1`, `<= 10.2.0` | `10.5.0` |
| `undici` (in npm's bundle) | `< 6.28.0` | `6.28.0` |
| `undici` (`@semantic-release/github`, `jsdom`) | `>= 7.0.0, < 7.29.0` | `7.29.1` |
| `undici` (`@actions/http-client`) | `< 6.28.0` | `6.28.1` |
| `undici` (top level) | `>= 7.0.0, < 7.29.0` | `8.10.2` |

`node_modules/npm` is at **11.19.1**, and it is a `devDependency` — active
solely during the semantic-release publish step.

**Corrections to the original entry.**

- ~~"even the latest npm release (`npm@12.0.2`) still bundles
  `ip-address@10.2.0` and `undici@6.27.0` — there is currently no upstream npm
  release with these patched"~~ — **no longer true.** The bundled copies moved
  with the `npm` upgrade, and `npm@11.19.1` in the current lockfile ships
  `ip-address@10.5.0` and `undici@6.28.0`, both past every advisory range above.
  The conclusion drawn from the old fact — that no upstream fix existed — was
  drawn from a stale check and is retracted with it.
- ~~"`ip-address` … **Dismissed on GitHub, 2026-08-15**"~~ — **no longer
  accurate either.** The API reports **0 dismissed** alerts; they closed as
  `fixed`, not `dismissed`.

**What stays true, and was the useful part.** npm extracts bundled
dependencies as-is from the parent tarball, so a root-level `overrides` entry
has no effect on them — confirmed empirically at the time by installing with
`"ip-address": "^10.5.0"` and finding the resolved version unchanged. (Contrast
the `esbuild` alert, fixed the same day: that one came from a normal,
non-bundled transitive dependency of `svelte-i18n`, so a plain `overrides`
entry did work — see the `esbuild` override in `package.json`.) The escape from
that constraint was always a `package-lock.json` regeneration picking up a newer
`npm` tarball, which is what happened.

**The risk was never Cachy.** The path is `devDependency`-only, and both
packages are used internally by npm's own SOCKS-proxy/HTTP client — no
exposure to user data, no SSRF/CRLF/response-desync surface in Cachy's own
code, and the Local-First Klassen A/B/C boundary unaffected. Even at the worst
point the blast radius was a failed publish, not a misplaced order.

**Nothing to re-open** unless Dependabot flags these packages again. If it
does, check whether the nested path is still `inBundle` before assuming the
finding — and prefer fixing the version over dismissing the alert. A dismissal
records a claim about reachability that goes stale as the tree moves; the fix
does not.

---

## 29. ✅ Does a close percentage mean a share of the original position, or of what is left?

**Raised by [`FEAT-0256`](backlog/features/FEAT-0256-partial-close-position.md)**,
2026-08-23. Shipped with one behaviour chosen; recorded here because it should
be a decision rather than an accident. **DECIDED** (2026-09-27): the live
behaviour stays, and the UI states its basis. Tracked as
[`FEAT-0573`](backlog/features/FEAT-0573-say-what-the-close-percentage-is-measured-against.md).

The partial-close slider runs 0–100 % against the size the venue reports
**now**. So closing 50 % of a 2-contract position leaves 1 contract, and a
second 50 % closes 0.5 — half of the remainder, not half of the original.

The alternative is to anchor the percentage to the size the position had when
the dialog opened, so two 50 % closes would take 1 contract each and the
second one would close the position entirely.

**What speaks for the current behaviour (share of what is left):**
- It is what exchanges do, so a trader cross-checking against the venue's own
  panel sees the same thing.
- The slider is bound to a live position that can change underneath it — a
  fill, a liquidation, a close from another device. An anchored percentage
  would silently mean a different quantity than it did a second ago; a live
  one always means what it says.
- No hidden state. The handle position and the position size fully determine
  the quantity, which is what makes the displayed value provably the submitted
  one.

**What speaks against:**
- "Close 25 % three times" does not close 75 %. A trader scaling out in equal
  thirds has to think, or use the absolute-quantity field.
- Someone used to a fixed ladder (25/50/75/100 as *cumulative* marks) may read
  the second press as a no-op when it is not.

**What deciding differently would cost:** `quantityFromPercent` in
[`partialClose.ts`](../src/lib/calculators/partialClose.ts) takes the position
size from its context, so an anchored version needs the opening size threaded
through the component and held as state — reintroducing exactly the second copy
of a value that the current design avoids. Not large, but it changes the
component's shape, so it is worth deciding before more callers mount it
(FEAT-0070, FEAT-0247).

**Decision, 2026-09-27.** The behaviour stays, and the objection is answered by
labelling rather than by changing the arithmetic. The maths was already right;
what was missing was the statement of what the slider is a percentage *of*. A
third option was considered and rejected on its own terms — a toggle between
the two bases — for the reason [`FEAT-0526`](backlog/features/FEAT-0526-kill-switch-explained-and-configurable-in-settings.md)
resolved the kill switch: two semantics behind one control, and the one that
gets misread is the permissive one. The resolution itself is small; the reason
the entry existed was not.

---

## 30. ✅ How should the panel behave when the venue does not report a mark price?

**Raised by [`FEAT-0256`](backlog/features/FEAT-0256-partial-close-position.md)**,
2026-08-23. Same status: shipped with one behaviour, recorded because the
alternatives differ in what they tell a trader. **DECIDED** (2026-09-27):
recovery stays, and the dialog says when the figure is derived. Tracked as
[`FEAT-0574`](backlog/features/FEAT-0574-say-when-the-close-pnl-mark-is-derived-not-reported.md).

`OMSPosition.markPrice` is optional — Bitget does not always send it. The
partial-close dialog needs it to say what PnL a close would realise.

**What ships today:** the mark is *recovered* from the unrealised PnL the venue
does report, which is the same number seen from the other side — PnL is the
mark distance times the size, so the mark is entry plus PnL per unit
([`ClosePositionModal.svelte`](../src/components/shared/ClosePositionModal.svelte)).

**Why not default to the entry price:** that prints a realised PnL of
exactly zero, which reads as *"this close books nothing"* rather than *"the
mark is unknown"*. Same failure mode [`ADR-0010`](adr/0010-estimates-inform-but-never-determine-what-is-sent.md)
rejects for the net-of-fees line, where an absent rate hides the figure instead
of rendering it as zero.

**The open question is whether recovery is the right answer at all**, or
whether the honest move is to hide the PnL line when the venue is silent, the
way the net-of-fees line is hidden:

- **Recovery (current)** always shows a figure. It is arithmetically exact when
  `unrealizedPnl` and `amount` are both fresh, and quietly wrong when they are
  not — a stale PnL from before the last price move yields a stale mark, with
  nothing on screen to say so.
- **Hiding** never shows a wrong figure, and gives the trader less. It also
  makes the dialog inconsistent across venues for no reason the trader can see.

**Why it is not urgent:** nothing here reaches an exchange. The quantity is
what gets sent, and it never touches the mark price — the same discipline as
ADR-0010's gross-vs-net split. A wrong mark costs one misleading line, not a
misplaced order.

**Worth resolving before** the PnL figure is reused anywhere it *is* load-bearing
— a journal entry, a risk calculation, or a confirmation summary under
[`FEAT-0024`](backlog/features/FEAT-0024-confirmation-policy.md).

**Decision, 2026-09-27.** Recovery stays and hiding is rejected, because the
two options above were not the only ones: a figure can be shown *and* labelled
as derived. That gets the honesty hiding was after — the trader can see when
the number is the venue's and when it is arithmetic on a PnL that may be stale
— without taking away the one number they want during a panic close, and without
making the dialog inconsistent across venues.

This is what ADR-0010 actually asks of an estimate: it informs, and it says that
it is informing. Hiding is the strict reading; a visible qualifier is the
disciplined one, and the quantity that reaches the venue is identical either
way.

**Still open, deliberately:** the qualifier stops at this dialog. Reusing a
derived mark in a journal entry, a risk calculation or a
[`FEAT-0024`](backlog/features/FEAT-0024-confirmation-policy.md) confirmation
summary would make an estimate load-bearing, which is a different decision and
is listed under Out of scope in
[`FEAT-0574`](backlog/features/FEAT-0574-say-when-the-close-pnl-mark-is-derived-not-reported.md).

## 31. Widen RELEASE_TOKEN before the next stable release on `main`

**From:** [`BUG-0584`](backlog/bugs/BUG-0584-semantic-release-cannot-push.md) (AC4, closed 2026-10-02 with this carried over).

`@semantic-release/github` loads on `main` only, and it authenticates its GitHub
API calls with the same `GITHUB_TOKEN` the workflow sets from
`secrets.RELEASE_TOKEN` — the job-level `permissions:` block (which grants
`issues: write` and `pull-requests: write` to the workflow token) does not reach
those calls. The prerelease path on `develop` never loads the plugin, so
the gap is invisible there; the first stable release that tries to comment on
its released issues and pull requests would fail the same way this bug did.

**Action (human — no agent can mint or edit the secret):** add **Issues: Write**
and **Pull requests: Write** to the fine-grained PAT stored as `RELEASE_TOKEN`
(the current minimum is Contents: Read and write, Metadata: Read-only).
**Workflows: Write** only if a release commit ever touches
`.github/workflows/**`; unlikely, recorded for the confusion it would cause.

## 32. ✅ Take profit and exit semantics

**From:** [`FEAT-0809`](backlog/features/FEAT-0809-rule-exit-conditions-in-the-strategy-document.md),
[`FEAT-0810`](backlog/features/FEAT-0810-execute-bot-exits-through-the-order-gate.md),
[`FEAT-0811`](backlog/features/FEAT-0811-superbot-editor-for-exit-conditions.md).

A bot can only leave through its fixed stop today. The epic adds exits; three
choices shape them:

1. **Take profit**: a distance field mirroring `stop`, an exit condition on
   `unrealised_pnl_percent`, or both.
2. **Cadence**: exits only on candle close, or intrabar when the rule's
   `evaluation_mode` says so.
3. **Pause**: does a paused bot keep evaluating its exits?

**Proposal:** a distance field (no stale price, matches the stop); close first,
intrabar later; pause stops entries while exits keep protecting.

**Decision, 2026-11-18.** Take profit ships as **both**: the distance field
(`take_profit: StopDistance`, resolved against the actual entry like `stop`,
never a stored price) and PnL-shaped exit conditions. The latter needs no new
operand — `unrealised_pnl_percent` already ships as an account condition
(FEAT-0303), a percentage of the position's margin, legal in the trigger from
`simulate` up. What the decision adds: `exits` carry the same condition
language, this operand included — FEAT-0809's validation refuses only
`external_feed` inside exits, exactly as in the trigger. Inside `exits` the
operand is evaluated against the position the bot owns (ADR-0026, decisions 2
and 5 — an exit reacting to another position's PnL would break ownership); in
the trigger it keeps its shipped account-state meaning. The cadence and pause
proposals stand as written — exits on candle close first, intrabar later
behind the rule's `evaluation_mode`; a paused bot stops entering while its
exits keep protecting. FEAT-0810's adjacent question (the owning rule deleted
while its position is open) is decided in that item's spec: the position turns
unattributed, must be closed manually, and deleting a rule with an open
position requires an explicit warning.

## 33. ✅ AI-assisted rule authoring: scope and egress

**From:** [`FEAT-0817`](backlog/features/FEAT-0817-ai-assisted-rule-authoring.md).

A model that turns prose into a rule document is useful at build time and
forbidden at execution time (ADR-0012). The blocking choice is the transport: a
local model (no egress, heavier client) or a hosted model — in which case the
trader's strategy text and symbols leave the device as user-directed Class A
egress and need their own ADR. The second choice is whether the model may
propose exits and a stop, or conditions only.

**Proposal:** hosted behind explicit consent plus an ADR; conditions and exits,
with the stop still required before arming; a draft is never armed
automatically.

**Decision, 2026-11-21.** The proposal stands, and the ADR it asked for is
[`ADR-0030`](adr/0030-a-strategy-draft-goes-out-browser-direct-and-comes-back-unarmed.md).
Two facts found while writing it make the choice smaller than this entry
assumed. First, "hosted or local" is not a product fork: since
[`ADR-0019`](adr/0019-multi-provider-registry-and-credential-transit.md) the
providers are a registry whose default transport is browser-direct, so a hosted
draft request never passes through Cachy, and a trader who wants zero egress
points the feature at a loopback entry instead. The heavy local client this
entry priced against is already available as configuration. Second, the
provenance the feature needs exists: `AuthoringSource { Human, Model }` ships in
`technicals-wasm/src/rule/document.rs:63-80`, placed there by ADR-0012
decision 4.

What the ADR adds beyond the proposal: authoring gets its **own** consent
(`aiRuleAuthoringEgress`), separate from `aiShareTradeContext`, because the two
admit different payloads in different directions; the authoring prompt is a
closed, displayed list (prose, symbol, trigger timeframe, the condition
language's own description) and admits no journal, balance, position or hash;
and the ADR-0019 server relay is **refused** for authoring, failing closed with
a reason, because that hop exists to carry a credential and would otherwise make
Cachy a recipient of strategy text. Scope as proposed: conditions, veto and
exits, never the stop (ADR-0020 decision 6), and saving is not arming.

## 34. ✅ Grid bots: paper-first, netting and edition

**From:** [`ADR-0027`](adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md),
[`FEAT-0819`](backlog/features/FEAT-0819-grid-bot-runtime-on-the-paper-account.md).

Three decisions before the grid leaves `specced`:

1. **Paper-only first** — proposal: yes, live grids stay behind FEAT-0035.
2. **Netting** — one-way net against existing exposure, or hedge-style separate
   positions; and what a grid does when a manual position already exists.
3. **Edition** — community, pro or private. Proposal: community, because the
   grid is local and paper-only.

**Decided 2026-11-23:** paper only; community; hedge-style one-sided grids that
refuse a same-side manual position, a trend filter that withdraws resting
entries, and quote-budget sizing. Recorded in ADR-0027 (Accepted) points 8–10.

## 35. ✅ Condition builder: limit and nesting

**From:** [`FEAT-0813`](backlog/features/FEAT-0813-condition-builder-v2-more-conditions-and-nested-groups.md).

The UI stops at five flat conditions; the core allows eight levels of nesting
and any number of members. Choose the new UI cap (12, 16, or unlimited with a
warmup warning) and whether `none`/NOR is exposed.

**Proposal:** 16, with nested groups two levels deep in the UI (the core stays
deeper); NOR stays out until the sentence renderer can say it without
ambiguity.

**DECIDED (2026-11-20).** The proposal, as shipped in FEAT-0813: the UI caps a
rule at **16 conditions**, counted across groups; groups nest **two levels**
(root plus one level of group cards), while the core keeps its eight; NOR is
not offered. A stored rule beyond any of these limits opens read-only with the
reason named, never truncated. The warmup line beside the builder comes from
the core, so the 500-candle ceiling is visible before arming.

## 36. ✅ Public naming for the bot stages

**From:** [`FEAT-0805`](backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md),
[`FEAT-0808`](backlog/features/FEAT-0808-show-bots-in-the-positions-sidebar.md).

"Bot" and "Superbot" are working names. The same object appears in the sidebar,
the control center and the journal; one name must fit all three and both
locales.

**DECIDED (2026-11-18).** One concept, no stages: the UI says **"Bot"**, full
stop — what a bot can do follows from what the trader fills in (notify only,
trade with a stop, trade with exits, run a grid). The stage ladder and its
working names ("Superbot", "Strategy bot") stay internal model vocabulary —
the ownership model they describe is anchored in
[ADR-0026](adr/0026-a-bot-owns-the-position-it-opens.md) and
[ADR-0027](adr/0027-a-grid-bot-owns-an-order-set-and-its-position.md) — and
never appear in UI strings or public docs; de/en strings both use "Bot".
Tracked as [`FEAT-0805`](backlog/features/FEAT-0805-bot-system-v2-from-conditional-orders-to-strategies.md).
The workshop window carries the working title "Automatisierung" / "Automation"
until a naming pass says otherwise; that pass must also disambiguate the
existing Settings section title "Automatisierung & Erweitert".

## 37. ✅ Literature template library: scope and citations

**From:** [`FEAT-0818`](backlog/features/FEAT-0818-curated-literature-strategy-templates.md).

Choose the initial source list (one canonical book per pattern family), the
citation style (chapter, not page), and whether templates ship entries only or
entries plus exits.

**Proposal:** 8–12 templates, chapter citations, entries first, exits once
FEAT-0809 lands. No performance claims anywhere in the library.

**Decided 2026-11-23:** 8–12 templates with entries and the exit each source
describes (FEAT-0809 is done), chapter citations, proper names with localized
descriptions. Details in FEAT-0818.

## 38. ✅ Live Bitunix verification for BUG-0971 (close-position dialog + partial close)

**RESOLVED 2026-12-18.** Verified live on a one-way account and closed out
under [`BUG-1001`](backlog/bugs/BUG-1001-bitunix-one-way-close-adds-to-position.md)
(PR #5080): both a partial close and a 100 % close through the dialog were
accepted, using the mode-aware one-way shape (opposite side,
`reduceOnly: true`). Details in
[`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md)
`## Resolution`. The hedge-mode shape from the original action text below is
superseded for one-way accounts by BUG-1001.

**From:** [`BUG-0971`](backlog/bugs/BUG-0971-close-position-modal-bitunix-30019-same-side-reduce-only.md) (PR #5010) · Tracked in [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md).

**Why it is here:** Agents never place live orders, while PR #5010 flips `BUG-0971`
to `status: done` on merge (required by CI). The live account-holder check still
needs a tracked place until verified on Bitunix live.

**Action needed (account holder):**
- Open a small Bitunix live position and close it via the Positions tab's
  close-position dialog (both partial close and 100 % close) to confirm Bitunix
  accepts `side` (position side) + `tradeSide: "CLOSE"` + `positionId` +
  `reduceOnly: false` without error 30019 *(superseded for one-way accounts
  by BUG-1001: opposite side + `reduceOnly: true` — verified live 2026-12-18)*.
- Note any live resting-close `modifyOrder` margin refusals (if observed, derive
  reduce-only exemption from `tradeSide`/grid `clientId` in a follow-up).
- Once verified, mark this entry resolved (`✅`).

## 39. Live Bitunix verification for BUG-0970 (account-wide Close All without symbol) — close verified, readings open

**PARTIAL 2026-12-18:** in an earlier same-day run (build not recorded)
account-wide Close All closed the test position cleanly and the account
verified flat on Bitunix, no `10002`. The verbatim confirmation-dialog
text, the cache-hydration / `FEAT-0986` sub-check and the distinct-symbol
scenario were not recorded and remain `skipped` in
[`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md)
`## Resolution`. This entry stays open until those readings are taken.
The heading no longer carries `✅` on purpose.

**From:** [`BUG-0970`](backlog/bugs/BUG-0970-bitunix-close-all-without-symbol-fails.md) · Tracked in [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md).

**Why it is here:** Agents never open or close live positions, while the fix PR
flips `BUG-0970` to `status: done` on merge (required by CI). The live
account-holder check still needs a tracked place until verified on Bitunix live.

**Action needed (account holder):**
- Open one (or two across distinct symbols) small Bitunix live position(s) and
  trigger account-wide Close All (without symbol). Confirm all positions close
  cleanly and `verifyFlat` confirms flat without error 10002 or rate-limit
  errors.
- If a failure occurs, verify the toast surfaces the concrete venue/gate reason
  instead of only `"Close-All fehlgeschlagen für: all"`.
- Once verified, mark this entry resolved (`✅`).

## 40. ✅ Live Bitunix verification for BUG-0953 (bracket market order + rejection surfacing)

**RESOLVED 2026-12-18.** Bitunix accepted the small precision-2 bracket
market entry with attached TP/SL cleanly. Details in
[`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md)
`## Resolution`.

**From:** [`BUG-0953`](backlog/bugs/BUG-0953-bitunix-bracket-order-10002-502.md) · Tracked in [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md).

**Why it is here:** Agents never place live orders, while the fix PR flips
`BUG-0953` to `status: done` on merge (required by CI). The live account-holder
check for a precision-2 Bitunix bracket market order (and verbatim capture if
Bitunix still rejects any parameter after ADR-0035 rounding) still needs a
tracked place until verified on Bitunix live.

**Action needed (account holder):**
- Place a small live Bitunix MARKET bracket order on a precision-2 symbol
  (e.g. `SOLUSDT` with attached SL and TP) from the order panel.
- Confirm either that Bitunix accepts the rounded bracket order cleanly, or —
  if a rejection still occurs — capture the redacted `venueBody` + response
  following [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md)'s
  redaction rules (strip credentials, API keys, signatures, `userId`, `orderId`,
  `positionId`, `clientId`, balances, quantities/sizes, margin/PnL, and personal
  trade prices/timestamps; store any committed snippet only under
  `src/services/exchange/__fixtures__/bitunix/rest/` per `FEAT-0989`) and
  confirm the toast and alert banner display the concrete venue code/message
  rather than only `apiErrors.generic`.
- Once verified, mark this entry resolved (`✅`).

## 41. Live Bitunix verification for BUG-0969 (chart TP/SL drag modify + error surfacing)

**From:** [`BUG-0969`](backlog/bugs/BUG-0969-chart-tpsl-drag-modify-fails-with-generic-error.md) · Tracked in [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md).

**Why it is here:** Agents never place or modify live orders, while the fix PR
flips `BUG-0969` to `status: done` on merge (required by CI). The live
account-holder check still needs a tracked place until verified on Bitunix live.

**Update 2026-12-18:** re-tested on beta 723 — dragging the TP/SL lines in
the chart window still fails with an error toast, and the audit log records
the `modify` attempts as failed with the literal `apiErrors.generic` (toast
text and warn log not captured). In the earlier same-day session the account
holder also reported wrong `TpSlEditModal` prefill values (exact values/leg
not recorded). Tracked as
[`BUG-1003`](backlog/bugs/BUG-1003-chart-tpsl-drag-modify-still-fails-generic.md)
(chart drag) and
[`BUG-1002`](backlog/bugs/BUG-1002-tpsl-edit-modal-prefill-overwrites-both-legs.md)
(modal). This entry stays open until BOTH the drag and the modal update
cleanly live and the concrete venue error is shown on rejection.

**Update 2026-12-18 (BUG-1003 fix):** a modify now carries the quantity the
venue requires, uses the position endpoint for position-wide plans, and
repeats the untouched leg at its resting value. The steps below need a build
that contains it. Check the *other* leg on Bitunix as well: it must not move.

**Action needed (account holder):**
- Open a small Bitunix live position with an attached SL (or TP), drag the SL
  line in `CandleChartView`, and also execute one live TP/SL nudge + Save via
  `TpSlEditModal` (per [`BUG-0983`](backlog/bugs/BUG-0983-tpsl-edit-modal-synthetic-leg-id-and-code-only-error.md)
  and [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md) Step 2b).
- Confirm either that the drag updates cleanly on Bitunix, or — if the venue
  still rejects it — confirm the chart toast displays the concrete venue error
  reason (never literal `apiErrors.generic`) and the `TP/SL drag update failed`
  warn log carries `rawMessage`, `code`, and `orderIdSource`.
- Once verified, mark this entry resolved (`✅`).

## 42. Live check for BUG-1004 (1m chart gap after a pause)

**From:** [`BUG-1004`](backlog/bugs/BUG-1004-chart-1m-data-gap.md) · Observed in [`FEAT-0984`](backlog/features/FEAT-0984-bitunix-live-verification-exec-fixes.md).

**Why it is here:** Agents cannot reproduce a live pause, and the fix PR flips
`BUG-1004` to `status: done` on merge (required by CI). The live check still
needs a tracked place. That a pause caused the 2026-12-18 hole is an
inference; no series was captured.

**Action needed (account holder), on a deployed build:**
- Open the 1m chart of a Bitunix symbol, let the machine sleep (or cut the
  network) for more than 3.5 hours, wake it, and look at the chart: no empty
  stretch between the old candles and the current price.
- Check the 3m chart at the same moment: unchanged and whole.
- If a stretch stays empty, note symbol and time window; the venue may have
  sent no candles for it, which the chart then shows as it is.
- Once verified, mark this entry resolved (`✅`).
