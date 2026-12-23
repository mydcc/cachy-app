// @vitest-environment node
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
 * Wave 2b — Security & Class-A Data Protection Property Suite
 *
 * Verifies cryptographic confidentiality/integrity invariants of `cryptoService`
 * against real Node Web Crypto (`node:crypto` `webcrypto` — no dummy stubs) and
 * zero-leakage invariants across all credential redaction surfaces:
 *   - `cryptoService` (`encrypt` / `decrypt` / `unlockSession` / `lockSession` / `isValidLegacyHexKey`)
 *   - `redactDeep` / `redactString` / `isSensitiveKey` (`src/utils/redact.ts`)
 *   - `redactAccounts` (`src/stores/settings/accounts.ts`, BUG-0280 / FEAT-0333)
 *   - `redactUserProviders` (`src/stores/settings/aiProviders.ts`, ADR-0019)
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { webcrypto } from "node:crypto";
import * as fc from "fast-check";
import { Decimal } from "decimal.js";
import {
    cryptoService,
    isValidLegacyHexKey,
    type EncryptedBlob,
} from "./cryptoService";
import {
    REDACTED,
    isSensitiveKey,
    redactDeep,
    redactString,
} from "../utils/redact";
import {
    redactAccounts,
    type ExchangeAccount,
    type ExchangeProvider,
} from "../stores/settings/accounts";
import {
    AI_API_FLAVORS,
    redactUserProviders,
    type ProviderConfig,
} from "../stores/settings/aiProviders";

vi.mock("$app/env", () => ({
    browser: true,
}));

// Wire real Node SubtleCrypto onto globalThis.window so cryptoService executes
// genuine AES-GCM / PBKDF2 operations instead of dummy mocks.
let aesKeyA: CryptoKey;
let aesKeyB: CryptoKey;
let hadWindowDescriptor: PropertyDescriptor | undefined;

beforeAll(async () => {
    const globalRef = globalThis as unknown as { window?: { crypto: Crypto } };
    hadWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    if (!globalRef.window) {
        globalRef.window = { crypto: webcrypto as unknown as Crypto };
    } else {
        globalRef.window.crypto = webcrypto as unknown as Crypto;
    }

    aesKeyA = await webcrypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
    aesKeyB = await webcrypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
});

afterAll(() => {
    if (hadWindowDescriptor) {
        Object.defineProperty(globalThis, "window", hadWindowDescriptor);
    } else {
        delete (globalThis as unknown as { window?: unknown }).window;
    }
});

afterEach(() => {
    cryptoService.lockSession();
});

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Arbitrary high-entropy secret value that cannot accidentally appear in keys/REDACTED. */
const secretValueArb = fc
    .stringMatching(/^[A-Za-z0-9_.-]{12,48}$/)
    .map((s) => `SEC_${s}_END`);

/** Arbitrary case-permuted sensitive key names covering all SENSITIVE_PATTERNS. */
const sensitiveKeyArb = fc.constantFrom(
    "password",
    "PASSWORD",
    "passwd",
    "passphrase",
    "apiSecret",
    "API_SECRET",
    "secret",
    "apiKey",
    "api_key",
    "api-key",
    "API_KEY",
    "signature",
    "authorization",
    "Authorization",
    "bearer",
    "accessToken",
    "refresh_token",
    "privateKey",
    "private_key",
    "sign",
    "x-api-sign",
    "ACCESS-SIGN",
    "api-sign",
);

/** Non-sensitive trading/audit keys that must remain readable after redaction. */
const safeKeyArb = fc.constantFrom(
    "symbol",
    "qty",
    "price",
    "orderId",
    "positionId",
    "max_tokens",
    "total_tokens",
    "completion_tokens",
    "prompt_tokens",
    "token_type",
    "expires_in",
    "created_at",
    "updated_at",
    "author",
    "authority",
    "accountFingerprint",
    "fingerprint",
    "signal",
    "assigned",
    "designation",
);

/** Arbitrary UTF-8 plaintext covering empty strings, ASCII, multibyte Unicode graphemes, and JSON. */
const plaintextArb = fc.oneof(
    fc.constant(""),
    fc.string({ minLength: 1, maxLength: 256 }),
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 128 }),
    fc.string({ unit: "binary-ascii", minLength: 1, maxLength: 128 }),
    fc.record({
        apiKey: secretValueArb,
        apiSecret: secretValueArb,
        note: fc.string({ maxLength: 64 }),
    }).map((obj) => JSON.stringify(obj)),
);

function flipBase64Bit(b64: string, byteIndexSeed: number, bitIndex: number): string {
    const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
    const idx = Math.abs(byteIndexSeed) % bytes.length;
    bytes[idx] ^= 1 << (bitIndex % 8);
    return Buffer.from(bytes).toString("base64");
}

// ---------------------------------------------------------------------------
// 1. CryptoService AEAD & Session Properties (Real Web Crypto)
// ---------------------------------------------------------------------------

describe("CryptoService cryptographic properties (real Web Crypto)", () => {
    it("round-trips arbitrary UTF-8 plaintexts under AES-GCM CryptoKey without loss", async () => {
        await fc.assert(
            fc.asyncProperty(plaintextArb, async (plaintext) => {
                const blob = await cryptoService.encrypt(plaintext, aesKeyA);
                expect(blob.method).toBe("AES-GCM");
                expect(blob.kdfHash).toBe("SHA-512");
                expect(Buffer.from(blob.iv, "base64").length).toBe(12);
                expect(Buffer.from(blob.salt, "base64").length).toBe(16);

                const decrypted = await cryptoService.decrypt(blob, aesKeyA, { quiet: true });
                expect(decrypted).toBe(plaintext);
            }),
            { numRuns: 100 },
        );
    });

    it("produces distinct IVs and distinct ciphertexts for identical plaintexts (semantic security)", async () => {
        await fc.assert(
            fc.asyncProperty(plaintextArb, async (plaintext) => {
                const blob1 = await cryptoService.encrypt(plaintext, aesKeyA);
                const blob2 = await cryptoService.encrypt(plaintext, aesKeyA);

                expect(blob1.iv).not.toBe(blob2.iv);
                expect(blob1.ciphertext).not.toBe(blob2.ciphertext);
            }),
            { numRuns: 60 },
        );
    });

    it("rejects any single-bit tamper in ciphertext or IV (AEAD integrity)", async () => {
        await fc.assert(
            fc.asyncProperty(
                plaintextArb,
                fc.nat({ max: 1024 }),
                fc.integer({ min: 0, max: 7 }),
                fc.constantFrom("ciphertext", "iv", "truncate") as fc.Arbitrary<
                    "ciphertext" | "iv" | "truncate"
                >,
                async (plaintext, byteSeed, bitIdx, mode) => {
                    const blob = await cryptoService.encrypt(plaintext, aesKeyA);
                    const tampered: EncryptedBlob = { ...blob };

                    if (mode === "ciphertext") {
                        tampered.ciphertext = flipBase64Bit(blob.ciphertext, byteSeed, bitIdx);
                    } else if (mode === "iv") {
                        tampered.iv = flipBase64Bit(blob.iv, byteSeed, bitIdx);
                    } else {
                        const raw = Uint8Array.from(Buffer.from(blob.ciphertext, "base64"));
                        tampered.ciphertext = Buffer.from(raw.subarray(0, raw.length - 1)).toString("base64");
                    }

                    await expect(
                        cryptoService.decrypt(tampered, aesKeyA, { quiet: true }),
                    ).rejects.toThrow();
                },
            ),
            { numRuns: 80 },
        );
    });

    it("enforces key separation: ciphertext encrypted under key A always fails under key B", async () => {
        await fc.assert(
            fc.asyncProperty(plaintextArb, async (plaintext) => {
                const blob = await cryptoService.encrypt(plaintext, aesKeyA);
                await expect(
                    cryptoService.decrypt(blob, aesKeyB, { quiet: true }),
                ).rejects.toThrow();
            }),
            { numRuns: 60 },
        );
    });

    it("enforces PBKDF2 password round-trip, wrong-password rejection, and BUG-0721 session unlock gating", async () => {
        // PBKDF2 uses 600,000 SHA-512 iterations per derivation; keep numRuns=2
        // and share one verifier per run so CI stays fast under low-priority limits.
        await fc.assert(
            fc.asyncProperty(
                fc.string({ minLength: 6, maxLength: 24 }),
                fc.string({ minLength: 6, maxLength: 24 }),
                fc.string({ minLength: 1, maxLength: 64 }),
                async (pwRight, pwWrong, secret) => {
                    fc.pre(pwRight !== pwWrong);

                    const verifier = await cryptoService.encrypt(secret, pwRight);

                    // BUG-0721: wrong password against a verifier must NOT unlock the session.
                    const wrongUnlocked = await cryptoService.unlockSession(pwWrong, [verifier]);
                    expect(wrongUnlocked).toBe(false);
                    expect(cryptoService.isUnlocked()).toBe(false);

                    // Right password unlocks the session and enables passwordless session crypto.
                    const rightUnlocked = await cryptoService.unlockSession(pwRight, [verifier]);
                    expect(rightUnlocked).toBe(true);
                    expect(cryptoService.isUnlocked()).toBe(true);
                    expect(await cryptoService.decrypt(verifier, undefined, { quiet: true })).toBe(secret);

                    // Locking revokes session access immediately.
                    cryptoService.lockSession();
                    expect(cryptoService.isUnlocked()).toBe(false);
                    await expect(
                        cryptoService.decrypt(verifier, undefined, { quiet: true }),
                    ).rejects.toThrow();
                },
            ),
            { numRuns: 2 },
        );
    }, 30_000);

    it("round-trips PBKDF2 CryptoKey device-key derivation branch without loss", async () => {
        const pbkdf2Key = await webcrypto.subtle.importKey(
            "raw",
            new TextEncoder().encode("device-key-material-test"),
            "PBKDF2",
            false,
            ["deriveKey"],
        );
        await fc.assert(
            fc.asyncProperty(fc.string({ minLength: 1, maxLength: 64 }), async (plaintext) => {
                const blob = await cryptoService.encrypt(plaintext, pbkdf2Key);
                expect(blob.method).toBe("AES-GCM");
                expect(blob.kdfHash).toBe("SHA-512");
                const decrypted = await cryptoService.decrypt(blob, pbkdf2Key, { quiet: true });
                expect(decrypted).toBe(plaintext);
            }),
            { numRuns: 2 },
        );
    }, 30_000);

    it("isValidLegacyHexKey accepts iff exact 64 hex chars (BUG-0517)", () => {
        fc.assert(
            fc.property(fc.stringMatching(/^[0-9a-fA-F]{64}$/), (validHex) => {
                expect(isValidLegacyHexKey(validHex)).toBe(true);
            }),
            { numRuns: 100 },
        );

        fc.assert(
            fc.property(
                fc.string({ minLength: 0, maxLength: 128 }).filter((s) => !/^[0-9a-fA-F]{64}$/.test(s)),
                (invalid) => {
                    expect(isValidLegacyHexKey(invalid)).toBe(false);
                },
            ),
            { numRuns: 200 },
        );
    });
});

// ---------------------------------------------------------------------------
// 2. Redaction Zero-Leakage Properties (redact.ts)
// ---------------------------------------------------------------------------

describe("Credential redaction zero-leakage properties", () => {
    it("isSensitiveKey partitions sensitive vs safe trading/audit keys cleanly", () => {
        fc.assert(
            fc.property(sensitiveKeyArb, (key) => {
                expect(isSensitiveKey(key)).toBe(true);
            }),
            { numRuns: 100 },
        );

        fc.assert(
            fc.property(safeKeyArb, (key) => {
                expect(isSensitiveKey(key)).toBe(false);
            }),
            { numRuns: 100 },
        );
    });

    it("redactDeep never leaks secrets at any nesting depth and never mutates input", () => {
        fc.assert(
            fc.property(
                sensitiveKeyArb,
                sensitiveKeyArb,
                safeKeyArb,
                secretValueArb,
                secretValueArb,
                fc.stringMatching(/^[A-Z0-9]{3,12}$/),
                fc.integer({ min: 1, max: 100_000 }),
                (secKey1, secKey2, safeKey, secret1, secret2, safeVal, qtyInt) => {
                    const input = {
                        [safeKey]: safeVal,
                        [secKey1]: secret1,
                        amountDecimal: new Decimal(qtyInt).div(100),
                        nested: {
                            items: [
                                { [secKey2]: secret2, ok: true },
                                { info: `${secKey1}=${secret1}` },
                            ],
                        },
                    };
                    const snapshotBefore = JSON.stringify(input);

                    const redacted = redactDeep(input) as Record<string, unknown>;
                    const serialized = JSON.stringify(redacted);

                    // Zero leakage of both secrets anywhere in the output.
                    expect(serialized).not.toContain(secret1);
                    expect(serialized).not.toContain(secret2);
                    expect(redacted[secKey1]).toBe(REDACTED);

                    // Safe values & Decimal stringification preserved.
                    expect(redacted[safeKey]).toBe(safeVal);
                    expect(redacted.amountDecimal).toBe(new Decimal(qtyInt).div(100).toString());

                    // Input was never mutated.
                    expect(JSON.stringify(input)).toBe(snapshotBefore);
                },
            ),
            { numRuns: 150 },
        );
    });

    it("redactDeep terminates safely on circular graphs and excessive nesting (>12)", () => {
        const cyclic: Record<string, unknown> = { apiSecret: "SEC_CYCLE_123456" };
        cyclic.self = cyclic;

        const out = redactDeep(cyclic) as Record<string, unknown>;
        expect(out.apiSecret).toBe(REDACTED);
        expect(out.self).toBe("[Circular]");

        // Build a 16-level deep object (> 12 depth cap).
        let deep: Record<string, unknown> = { leaf: "ok" };
        for (let i = 0; i < 16; i += 1) {
            deep = { child: deep };
        }
        const deepOut = redactDeep(deep);
        expect(JSON.stringify(deepOut)).toContain("[Depth limit]");
    });

    it("redactString scrubs secrets across query/header/JSON/URL/PEM shapes while preserving benign words and SAFE_KEYS", () => {
        const kvKeyArb = fc.constantFrom(
            "apiKey",
            "api_key",
            "API Key",
            "private_key",
            "privateKey",
            "apiSecret",
            "passphrase",
            "password",
            "signature",
            "authorization",
            "bearer",
            "token",
            "sign",
        );

        fc.assert(
            fc.property(
                kvKeyArb,
                secretValueArb,
                fc.constantFrom("=", ": ", ":"),
                fc.stringMatching(/^[a-z0-9]{4,12}$/),
                (key, secret, sep, benignVal) => {
                    // 1. Free-text / log line / query param shape
                    const logLine = `Exchange error: Invalid ${key}${sep}${secret}&symbol=BTCUSDT&max_tokens=4096`;
                    const redactedLog = redactString(logLine);
                    expect(redactedLog).not.toContain(secret);
                    expect(redactedLog).toContain(REDACTED);
                    expect(redactedLog).toContain("symbol=BTCUSDT");
                    expect(redactedLog).toContain("max_tokens=4096");

                    // 2. Unquoted key with quoted value (key="secret" / key: "secret")
                    const quotedValLine = `Config ${key}="${secret}" and ${key}: "${secret}"`;
                    const redactedQuotedVal = redactString(quotedValLine);
                    expect(redactedQuotedVal).not.toContain(secret);
                    expect(redactedQuotedVal).toContain(REDACTED);

                    // 3. Authorization: Bearer <token> header shape
                    const authHeader = `Request failed Authorization: Bearer ${secret} on /api/order`;
                    const redactedAuth = redactString(authHeader);
                    expect(redactedAuth).not.toContain(secret);
                    expect(redactedAuth).toContain(REDACTED);

                    // 4. Embedded JSON shape (including opposite quote inside value + SAFE_KEYS)
                    const jsonLine = `{"${key}": "${secret}'tail", "token_type": "Bearer", "signal": "${benignVal}", "assigned": "${benignVal}"}`;
                    const redactedJson = redactString(jsonLine);
                    expect(redactedJson).not.toContain(secret);
                    expect(redactedJson).toContain(REDACTED);
                    expect(redactedJson).toContain(`"token_type": "Bearer"`);
                    expect(redactedJson).toContain(`"signal": "${benignVal}"`);
                    expect(redactedJson).toContain(`"assigned": "${benignVal}"`);

                    // 5. URL authority credentials
                    const urlLine = `https://trader:${secret}@exchange.example.com/v1/order`;
                    const redactedUrl = redactString(urlLine);
                    expect(redactedUrl).not.toContain(secret);
                    expect(redactedUrl).toContain(`https://trader:${REDACTED}@exchange.example.com/v1/order`);

                    // 6. PEM private key block
                    const pem = `-----BEGIN EC PRIVATE KEY-----\n${secret}\n-----END EC PRIVATE KEY-----`;
                    const redactedPem = redactString(pem);
                    expect(redactedPem).not.toContain(secret);
                    expect(redactedPem).toContain(REDACTED);
                },
            ),
            { numRuns: 150 },
        );

        // Linear-time guard against polynomial ReDoS on hyphenated input
        const start = performance.now();
        redactString("a-".repeat(20_000));
        expect(performance.now() - start).toBeLessThan(250);
    });
});

// ---------------------------------------------------------------------------
// 3. Settings Account & AI Provider Redaction Properties
// ---------------------------------------------------------------------------

describe("Settings credential redaction properties (redactAccounts / redactUserProviders)", () => {
    it("redactAccounts strips every exchange secret while preserving non-secret metadata and immutability", () => {
        const exchangeArb = fc.constantFrom<ExchangeProvider>("bitunix", "bitget");
        const accountArb: fc.Arbitrary<ExchangeAccount> = fc.record({
            id: fc.uuid(),
            name: fc.string({ minLength: 1, maxLength: 24 }),
            exchange: exchangeArb,
            keys: fc.record({
                key: secretValueArb,
                secret: secretValueArb,
                passphrase: secretValueArb,
            }),
        });

        fc.assert(
            fc.property(fc.array(accountArb, { minLength: 1, maxLength: 6 }), (accounts) => {
                const before = JSON.stringify(accounts);
                const redacted = redactAccounts(accounts);
                const serialized = JSON.stringify(redacted);

                expect(redacted).toHaveLength(accounts.length);
                for (let i = 0; i < accounts.length; i += 1) {
                    const orig = accounts[i];
                    const clean = redacted[i];

                    // Metadata survives
                    expect(clean.id).toBe(orig.id);
                    expect(clean.name).toBe(orig.name);
                    expect(clean.exchange).toBe(orig.exchange);

                    // Zero credential leakage & venue-specific blank shape preserved
                    expect(clean.keys.key).toBe("");
                    expect(clean.keys.secret).toBe("");
                    if (orig.exchange === "bitget") {
                        expect(clean.keys.passphrase).toBe("");
                    } else {
                        expect(clean.keys.passphrase).toBeUndefined();
                    }
                    expect(serialized).not.toContain(orig.keys.key);
                    expect(serialized).not.toContain(orig.keys.secret);
                    if (orig.keys.passphrase) {
                        expect(serialized).not.toContain(orig.keys.passphrase);
                    }
                }

                // Input not mutated
                expect(JSON.stringify(accounts)).toBe(before);
            }),
            { numRuns: 100 },
        );
    });

    it("redactUserProviders strips every AI apiKey while preserving config metadata and immutability", () => {
        const providerArb: fc.Arbitrary<ProviderConfig> = fc.record({
            id: fc.uuid(),
            label: fc.string({ minLength: 1, maxLength: 24 }),
            flavor: fc.constantFrom(...AI_API_FLAVORS),
            baseUrl: fc.webUrl(),
            model: fc.stringMatching(/^[a-z0-9._-]{3,24}$/),
            apiKey: secretValueArb,
            allowServerRelay: fc.boolean(),
        });

        fc.assert(
            fc.property(fc.array(providerArb, { minLength: 1, maxLength: 6 }), (providers) => {
                const before = JSON.stringify(providers);
                const redacted = redactUserProviders(providers);
                const serialized = JSON.stringify(redacted);

                expect(redacted).toHaveLength(providers.length);
                for (let i = 0; i < providers.length; i += 1) {
                    const orig = providers[i];
                    const clean = redacted[i];

                    expect(clean.id).toBe(orig.id);
                    expect(clean.label).toBe(orig.label);
                    expect(clean.flavor).toBe(orig.flavor);
                    expect(clean.baseUrl).toBe(orig.baseUrl);
                    expect(clean.model).toBe(orig.model);
                    expect(clean.allowServerRelay).toBe(orig.allowServerRelay);

                    expect(clean.apiKey).toBe("");
                    expect(serialized).not.toContain(orig.apiKey);
                }

                expect(JSON.stringify(providers)).toBe(before);
            }),
            { numRuns: 100 },
        );
    });
});
