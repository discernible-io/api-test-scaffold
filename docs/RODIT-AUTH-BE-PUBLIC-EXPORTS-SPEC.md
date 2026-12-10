# Spec: Restore public barrel exports in `@rodit/rodit-auth-be`

**Audience:** `@rodit/rodit-auth-be` / rodit-auth-sdk maintainers  
**Requester:** api-test-scaffold (IdentyClaw home test harness)  
**Against:** `@rodit/rodit-auth-be@10.1.0`  
**Date:** 2026-11-29  
**Priority:** P1 for Must; P2 for Should; P3 for Nice-to-have  

> **✅ RESOLVED 2026-12-10** — all Must and P2 items below landed in `@rodit/rodit-auth-be@10.1.4`. Downstream follow-through complete in api-test-scaffold: `src/utils/rodit-auth-compat.js` deleted and consumers import the helpers from the public barrel directly. Retained as historical reference for SDK maintainers.

---

## 1. Summary

Several symbols that hosts and test harnesses need are **implemented and exported from internal modules**, but are **not on the package public barrel** (`module.exports` in `index.js` / `index.d.ts`). Package `"exports"` only expose `"."`, so consumers cannot legally `require("@rodit/rodit-auth-be/lib/...")`.

Integrators currently work around this with `module.createRequire(require.resolve("@rodit/rodit-auth-be"))` deep loads. That is fragile and should not be the supported API.

**Ask:** Re-export the Must list from the public entry (JS + TypeScript types) in the next minor release (e.g. **10.1.1** or **10.2.0**). No behavior change — export surface only.

---

## 2. Problem

| Constraint | Effect |
| --- | --- |
| `"exports": { ".": "./index.js" }` only | Deep paths throw `ERR_PACKAGE_PATH_NOT_EXPORTED` |
| Symbols exist in `lib/auth/authentication.js` and `lib/auth/tokenservice.js` | Usable only via unsupported `createRequire` |
| Older harnesses imported them at top level from a vendored SDK copy | Migration to npm package regressed the public contract |

**Consumer workaround today** (api-test-scaffold):  
`src/utils/rodit-auth-compat.js` — will be deleted once this lands.

---

## 3. Must export (P1)

Restore these four as **top-level** named exports on `@rodit/rodit-auth-be` (same style as `extractWebhookSignerKey`, `generate_jwt_token`, `api_fetchpublickeybytes`).

### 3.1 `authenticate_webhook`

| | |
| --- | --- |
| **Source** | `lib/auth/authentication.js` → `authenticate_webhook` |
| **Why** | Programmatic verify of signed webhook payloads (payload + hex signature + timestamp + signer pubkey). Required by hosts that unit-test or re-use verify outside Express middleware. |
| **Consumer** | api-test-scaffold `webhooks` suite |

**Suggested signature (document in `index.d.ts`):**

```ts
export declare function authenticate_webhook(
  payload: string,
  signatureHexOfPayload: string,
  timestamp: number | string,
  serverPublicKeyBase64url: string
): Promise<{
  isValid: boolean;
  duration?: number;
  error?: { message?: string; code?: string; [key: string]: unknown };
  [key: string]: unknown;
}>;
```

**Existing call shape (must remain valid):**

```js
const { authenticate_webhook } = require("@rodit/rodit-auth-be");
const result = await authenticate_webhook(
  payloadString,
  signatureHex,
  timestampMs,
  publicKeyBase64url
);
// result.isValid === true | false
```

### 3.2 `parseRoditJwtDurationSeconds`

| | |
| --- | --- |
| **Source** | `lib/auth/tokenservice.js` |
| **Why** | Parse Passport `metadata.jwt_duration` with the same fallback as token mint (`config.getDefaultJwtDurationSeconds()`). Hosts/tests need the **same** parser the issuer uses. |

```ts
export declare function parseRoditJwtDurationSeconds(
  metadata: { jwt_duration?: string | number } | null | undefined
): number;
```

### 3.3 `resolveSessionExpirationUnix`

| | |
| --- | --- |
| **Source** | `lib/auth/tokenservice.js` |
| **Why** | Compute expected `session_exp` (unix seconds) from peer/own RODiT + `SESSION_TTL_SECONDS` / `not_after` caps. Required for session-lifetime and renewal correctness checks. |

```ts
export declare function resolveSessionExpirationUnix(
  peer_rodit: unknown,
  own_rodit: unknown,
  nowUnixSeconds: number
): Promise<number>;
```

### 3.4 `resolveCredentialExpirationUnix`

| | |
| --- | --- |
| **Source** | `lib/auth/tokenservice.js` |
| **Why** | Compute expected JWT credential `exp` capped by session end (renewal clock). Pair with 3.3. |

```ts
export declare function resolveCredentialExpirationUnix(
  nowUnixSeconds: number,
  sessionExpirationUnix: number,
  own_rodit: unknown
): number;
```

---

## 4. Should export (P2) — convenience re-exports

These are already available under `webhookHandler.*`. Re-exporting at top level restores the pre-10.x integrator habit and matches how `extractWebhookSignerKey` / `extractWebhookSessionId` are already dual-exported.

| Symbol | Already on | Top-level ask |
| --- | --- | --- |
| `createWebhookHandler` | `webhookHandler.createWebhookHandler` | Yes |
| `processWebhookEvent` | `webhookHandler.processWebhookEvent` | Yes |
| `WebhookEventHandlerFactory` | `webhookHandler.WebhookEventHandlerFactory` | Yes |

**Also extend `WebhookHandlerModule` in `index.d.ts`** to declare `WebhookEventHandlerFactory` explicitly (today it is only covered by `[key: string]: unknown`).

Example:

```js
const {
  createWebhookHandler,
  WebhookEventHandlerFactory,
} = require("@rodit/rodit-auth-be");
// equivalent to:
// const { webhookHandler } = require("@rodit/rodit-auth-be");
// const { createWebhookHandler, WebhookEventHandlerFactory } = webhookHandler;
```

---

## 5. Nice-to-have (P3)

Optional public surface for login-challenge helpers used by unit tests (or a documented subpath):

| Symbol | Source |
| --- | --- |
| `normalizeOptionalLoginNonce` | `lib/auth/login-nonce.js` |
| `buildLoginSigningMessageBytes` | `lib/auth/login-nonce.js` |
| `generateLoginNonce` | `lib/auth/login-nonce.js` |
| `tryConsumeLoginNonce` | `lib/auth/login-nonce.js` |
| `formatOutboundWebhookTargetUrl` | `lib/middleware/webhookhandlermw.js` (also on `webhookHandler`) |

**Acceptable alternative to top-level:** add package export subpaths, e.g.

```json
"exports": {
  ".": { "types": "./index.d.ts", "default": "./index.js" },
  "./login-nonce": "./lib/auth/login-nonce.js",
  "./webhook": "./lib/middleware/webhookhandlermw.js"
}
```

P1/P2 do **not** require new subpaths if top-level re-exports land.

---

## 6. Implementation notes (for the SDK PR)

1. **No logic changes** — only wire existing functions into `index.js` `module.exports` and `index.d.ts`.
2. **CHANGELOG** — under the release: “Public exports: restore `authenticate_webhook` and JWT session/credential duration helpers; re-export webhook factory helpers at top level.”
3. **Types** — keep signatures honest; prefer concrete return fields (`isValid`, etc.) over `unknown` where the JS already guarantees them.
4. **Backward compatible** — additive only; safe as a patch/minor.
5. **Do not** loosen `"exports"` to `./lib/*` broadly unless intentional; prefer named barrel exports for the Must list.

**Suggested `index.js` fragment:**

```js
const { authenticate_webhook } = require("./lib/auth/authentication");
const {
  parseRoditJwtDurationSeconds,
  resolveSessionExpirationUnix,
  resolveCredentialExpirationUnix,
} = require("./lib/auth/tokenservice");

module.exports = {
  // ...existing...
  authenticate_webhook,
  parseRoditJwtDurationSeconds,
  resolveSessionExpirationUnix,
  resolveCredentialExpirationUnix,
  createWebhookHandler: webhookHandler.createWebhookHandler,
  processWebhookEvent: webhookHandler.processWebhookEvent,
  WebhookEventHandlerFactory: webhookHandler.WebhookEventHandlerFactory,
};
```

---

## 7. Acceptance criteria

- [x] `require("@rodit/rodit-auth-be").authenticate_webhook` is a function (no `createRequire`). — verified in 10.1.4
- [x] `parseRoditJwtDurationSeconds`, `resolveSessionExpirationUnix`, `resolveCredentialExpirationUnix` are top-level functions. — verified in 10.1.4
- [x] Declared in `index.d.ts` with usable types. — verified in 10.1.4
- [ ] Existing unit tests in rodit-auth-be still pass; add a small smoke test that the four Must exports are `typeof === "function"`.
- [ ] CHANGELOG entry for the release.
- [x] (P2) Top-level `createWebhookHandler` / `processWebhookEvent` / `WebhookEventHandlerFactory` present or explicitly documented as `webhookHandler`-only with no plan to dual-export. — `createWebhookHandler` / `WebhookEventHandlerFactory` are top-level in 10.1.4

**Downstream success (api-test-scaffold):** delete `src/utils/rodit-auth-compat.js` and import the four helpers from `@rodit/rodit-auth-be` directly. **Done 2026-12-10.**

---

## 8. Out of scope

- Behavior changes to webhook crypto, timestamp window, or JWT duration rules  
- Replacing Express webhook middleware with a new API  
- Publishing deep `lib/**` as a general public filesystem API  
- `@rodit/rodit-auth-fe` (browser) — separate package  

---

## 9. References

| Item | Location |
| --- | --- |
| Current package | `@rodit/rodit-auth-be@10.1.4` (resolved 2026-12-10; was 10.1.0 at time of writing) |
| Internal implementations | `lib/auth/authentication.js`, `lib/auth/tokenservice.js` |
| Consumer workaround | ~~api-test-scaffold `src/utils/rodit-auth-compat.js`~~ removed 2026-12-10 |
| Consumer call sites | `src/test-modules/webhooks.js`, `src/test-modules/session-lifetime.js` |
| Precedent dual-export | `extractWebhookSignerKey`, `extractWebhookSessionId` already top-level + on `webhookHandler` |

---

## 10. One-line ask

**Please re-export `authenticate_webhook`, `parseRoditJwtDurationSeconds`, `resolveSessionExpirationUnix`, and `resolveCredentialExpirationUnix` from the `@rodit/rodit-auth-be` public entry (JS + d.ts); optionally dual-export the webhook factory trio at top level for parity with `extractWebhook*`.**
