# Changelog

All notable changes to `@rodit/rodit-auth-be` are documented here.

## [13.0.0] — 2026-12-21

- **BREAKING — removed unused leftover methods.**
  `RoditClient.login_client_withaccountid` is gone; account login is
  `login_client` (`accountid` or `roditid`).
  `RoditClient.verifyWebhookSignature` is gone; webhook verification is
  `authenticate_webhook`.
  `RoditClient.loginClientWithNEP413` is gone; NEP-413 login is
  `login_client_withnep413(req, res, config_own_rodit)`.
- **Kept live host interfaces.** `login_client_withnep413` remains the
  barrel export used by SignSanctum, atelier, and Last Cradle for
  `@rodit/rodit-auth-fe` wallet login. `RoditClient.send_webhook` remains
  because Last Cradle and the federated scaffold call it.
- **Logs no longer include private-key bytes or the full own-RODiT config.**
  `services/utils.js` `sanitizeLogContext` / `sanitizeWinstonInfo` redact
  secret field names and binary key material; the backend logger calls them.
- **Types match the runtime login surface.** Barrel `login_client` /
  `login_server` / `login_client_withnep413` signatures follow the
  implementation, and `RoditClient` declares the Express and webhook
  methods integrators actually call.
- **Same-version connect pairs.** `logout_server` now POSTs `/api/logout`
  (the host mount for `logout_client`) instead of `/api/sessions/logout`,
  and `RoditClient.logout_server` targets the API that issued the current
  session, including a federated `login_server({ apiEndpoint })`.
  `login_portal` fetches `GET /api/login/timestamp` from the portal when
  the caller omits the challenge, matching `login_server` → `login_client`.
- **NEAR views stay on the Passport ABI.** Public-key fetch metrics now
  label the real view `rodit_tokens_for_owner` instead of `rodit_lookup`.
  Unused `get_nonce` / `verify_signature` RPC wrappers are removed; those
  names are not on `api-docs/abi-contract.json`. An allowlist test fails
  when a `method_name` drifts from that ABI.

## [12.1.2] — 2026-12-21

- **Live owner lookup reads `rodit_token.owner_id`.** A null `rodit_token`
  still means the RODiT is gone. View/RPC failures throw `NearRpcError`
  (bearer path: 503 `NEAR_RPC_UNAVAILABLE`).

## [12.1.1] — 2026-12-21

- **Fix — live owner check no longer treats a missing `rodit_token_owner`
  view as a missing RODiT.** Contracts that do not export that method
  answer `MethodNotFound`; 12.0/12.1 turned that into `null` and the
  metadata-cache overlay then replaced a live token with an empty RODiT.
  Owner lookup now falls back to `rodit_token.owner_id`. Other view/RPC
  failures throw `NearRpcError` (bearer path: 503 `NEAR_RPC_UNAVAILABLE`).

## [12.1.0] — 2026-12-21

Restore SDK-owned 401 re-login. Routine renewal stays server `New-Token`.

- **`request()` re-logins on 401 again (default `autoRefresh: true`).**
  On 401 the client re-reads `tokenStore` and retries if a sibling process
  already wrote a newer JWT. If the stored token is unchanged, it calls
  `refreshToken({ baseUrl })` (optional `POST /api/refresh`, else
  `login_server` for that gate) and retries once. `autoRefresh: false`
  returns the 401 to the caller. Callers that added a 12.0 remint loop
  must remove it or they will login twice.
- **Thrown 401 includes the API `error.code`** (`INVALIDATED_TOKEN`, …)
  instead of only `AUTHENTICATION_FAILED` / `Authentication failed`.
- **Bearer validation preserves NEAR RPC failures.** `validate_jwt_token_be`
  rethrows `NearRpcError` (and RPC 429/5xx/timeout) with `name` / `code` /
  `status` intact. `authenticate_apicall` maps those to
  **503 `NEAR_RPC_UNAVAILABLE`**, not **403 `INVALID_TOKEN`**.

## [12.0.0] — 2026-12-19

Single session path: login, authenticated calls, adopt `New-Token`.

- **BREAKING — `request()` no longer refreshes or re-logs in on 401.**
  A 401 is returned to the caller. Routine renewal is the server
  `New-Token` header, which `request()` still stores per API base.
  `refreshToken()`, `autoRefresh`, and the 401 `tokenStore` reread are
  removed. Shared stores are read on every call so sibling processes
  present the JWT last written by login or `New-Token`.
- **BREAKING — `CLIENT-INITIATED` no longer skips piggyback renewal.**
  Authenticate always renews when eligible and returns `New-Token`.
- **RODiT cache split:** `NEAR_RODIT_CACHE_TTL` (default 5 minutes) now
  covers stable `rodit_token` metadata only. `owner_id`, token existence,
  tokens-by-account, and owner-derived public keys use
  `NEAR_RPC_CACHE_TTL` (default 5 seconds) on the same lookup path.

## [11.3.1] — 2026-12-19

Additive; default `request()` behavior unchanged.

- **`request(..., { fullResponse: true })`:** resolves `{ ok, status,
  headers, body }` for every HTTP status instead of throwing on non-2xx.
  `body` is parsed JSON, raw text for non-JSON (e.g. `text/markdown`), or
  `null` when empty. The default mode still returns only the parsed JSON
  body, so 201 vs 200 and text bodies were not visible to integrators that
  proxy API calls.
- **401 re-reads the `tokenStore` before logging in:** when another process
  sharing the store already holds a newer session, `request()` retries with
  it instead of minting a new one. A login rotates the session for every
  holder of the old token, so processes sharing a store (a long-lived
  sidecar plus short-lived CLIs) no longer invalidate each other in turn.
- **Fix — federated JWT could be sent to the own endpoint (11.3.0):**
  `login_server({ apiEndpoint })` still writes the legacy single session
  slot (`getSessionToken()` unchanged), and `request()` fell back to that
  slot for the own endpoint when no per-gate token existed — sending the
  federated gate's JWT (and the follow-up `/api/refresh`) to the home API.
  The fallback now applies only when the slot holds the own endpoint's token.

## [11.3.0] — 2026-12-19

Client-side session management, so integrators stop hand-rolling JWT caches
and renewal (atelier relic-quota-evict). Additive; existing callers keep
working.

- **`RoditClient.request()` adopts `New-Token`:** a renewed JWT returned on
  any response is stored and used on the next call. Previously the header
  was ignored, so clients kept presenting the expired token and the gate
  re-ran renewal on every request.
- **Per-gate sessions:** `request(method, path, data, { baseUrl })` targets
  any API base (default: own `subjectuniqueidentifier_url`). Tokens are kept
  per base URL. On 401 the client refreshes / re-logs into **that** base
  (`login_server({ apiEndpoint })`) and retries once — it no longer re-logs
  into the own endpoint for a federated call.
- **Pluggable `tokenStore`:** `new RoditClient({ tokenStore })` or
  `client.setTokenStore(store)`, with `get(baseUrl)` / `set(baseUrl, token |
  null)` (sync or async). Lets short-lived processes share one persisted
  session. `login_server`, renewals, refresh and logout write through it.
- **Fix — `refreshToken()` never used `/api/refresh`:** it read
  `this.apiEndpoint` while `init()` sets `this.apiendpoint`, so it always
  fell back to a full login. Now resolves the base correctly and accepts
  `options.baseUrl`.
- **Fix — caller headers dropped Authorization:** `request()` spread the
  raw options after the merged headers, so passing `options.headers`
  replaced `Authorization`, `X-Request-ID` and version headers. SDK-only
  options (`baseUrl`, `autoRefresh`) are no longer passed to `fetch`.
- Types: `RoditTokenStore`, `RoditRequestOptions`, `RoditRefreshOptions`,
  `setTokenStore()`, `refreshToken()`.

Note: 11.2.0 (`NEAR_RODIT_CACHE_TTL`) shipped without a changelog entry.

## [11.1.0] — 2026-12-18

- **Own-RODiT presence is now an explicit, detectable state:** when no RODiT
  token is found on-chain for the implicit account, `initializeRoditConfig`
  still proceeds with the minimal/partial configuration (signroot works
  without an initial RODiT), but the condition is now:
  - logged at **error** level (`No RODiT instances found for implicit
    account`) with an `own_rodit_not_found_total` metric instead of a warn,
  - marked on the stored config as `configLevel: "partial"`.
- **New `RoditClient.prototype.hasOwnRodit()`:** resolves `true` only when a
  real own RODiT (`own_rodit.token_id`) was found for the implicit account;
  `false` for the partial configuration. Host APIs call this at startup to
  decide whether a missing RODiT is fatal for their deployment (log the error
  and exit) or acceptable (signroot-only operation).

## [11.0.0] — 2026-12-15

### Reconciled from the registry (10.1.5 was published off-main on 12-11)

- **Node 26 webhook send (`UND_ERR_INVALID_ARG`):** outbound webhook delivery
  calls `undici.fetch` from the same package that builds the DNS-pinning
  `Agent`, not Node's global `fetch` (Node 26 bundles undici 8 and rejects an
  npm undici-6 dispatcher before any network I/O — live peers looked dead).
  Backported from the 12-11 afar-elder-acorn deployment fix; was on npm
  (10.1.5) but missing from main.
- **Peer HTTP error classification refined:** peer non-2xx answers return
  `error.code: "WEBHOOK_PEER_HTTP_ERROR"` top-level (transport failures keep
  `WEBHOOK_SEND_ERROR` + `causeCode`) — `causeCode` is no longer double-stuffed.

### Breaking

- **Mandatory login nonce (CWE-294 / CWE-307 — CC-0001 residual closed):**
  `POST /api/login` rejects bodies without a server-issued nonce
  (`400 LOGIN_NONCE_REQUIRED`). The legacy no-nonce lane — replayable inside
  the challenge max-age window — is removed. Sign
  `identifier + timestamp_iso + nonce` from the same
  `GET /api/login/timestamp` challenge. `login_portal` requires
  `options.nonce`; the SDK's outbound `login_server` fails loudly
  `LOGIN_NONCE_REQUIRED` when the target host's challenge route does not
  issue one (host misconfiguration, distinct from a peer 401).
- **Hosts:** wire `createLoginTimestampChallenge()` into
  `GET /api/login/timestamp` and return `nonce` beside
  `timestamp` / `timestamp_iso` before upgrading to ^11.
- **NEP-413 logins unchanged:** `login_client_withnep413`'s `nonce` field is
  the NEP-413 protocol field, not the login-challenge nonce.
- **Known limitation (documented, unchanged):** the nonce replay cache is
  process-local (`loginNonceReplayCache`); horizontally scaled instances need
  a shared store (future work — see vegan-cramp-boots).

## [10.1.4] — 2026-12-10

### Docs

- README: document distinguishable webhook send failure outcomes
  (`causeCode` / `causeMessage` / `peerStatus`, `WEBHOOK_PEER_HTTP_ERROR`) and
  lead the release list with 10.1.3. Docs-only release — code identical to
  10.1.3.

## [10.1.3] — 2026-12-10

### Added

- **Distinguishable webhook send failures:** failed webhook sends now carry
  `causeCode` / `causeMessage` (undici `err.cause` — `ENOTFOUND`, `ECONNREFUSED`,
  `ETIMEDOUT`, TLS errors) and, when the peer gateway answered with a non-2xx
  status, `peerStatus` / `peerStatusText` (`WEBHOOK_PEER_HTTP_ERROR`). Callers can
  finally tell "no connection" apart from "peer answered 4xx/5xx" without parsing
  message strings.

## [10.1.2] — 2026-11-29

### Fixed

- **NEAR RPC 429 backoff:** `fetchNearRpc` retries the same URL up to
  `NEAR_RPC_429_MAX_RETRIES` (default **2**) with `Retry-After` or exponential
  backoff before switching to the one alternate. Avoids immediate archival →
  pruned FastNear fallthrough that produced false tip misses (`UNKNOWN_BLOCK`).

## [10.1.1] — 2026-11-29

### Added

- **Public exports:** restore `authenticate_webhook` and JWT session/credential
  duration helpers (`parseRoditJwtDurationSeconds`, `resolveSessionExpirationUnix`,
  `resolveCredentialExpirationUnix`) on the package root. Re-export webhook
  factory helpers (`createWebhookHandler`, `processWebhookEvent`,
  `WebhookEventHandlerFactory`) at top level for parity with `extractWebhook*`.
  No behavior change — export surface only.

## [10.1.0] — 2026-11-29

### Added

- **`api_fetchpublickeybytes({ token_id, block_id? })`:** IdentyClaw HTTP twin of
  `nearorg_rpc_fetchpublickeybytes` for `GET /api/publickey/rodit_token` (historic
  when `block_id` is set). API base from config/env `IDENTYCLAW_API_BASE` (default
  `https://api.identyclaw.com`), same pattern as `NEAR_RPC_URL`. Returns normalized
  `publicKey` / `owner_id` / `source` / proof pointers plus `publicKeyBytes`.
  Current-key login still uses NEAR RPC `nearorg_rpc_tokenfromroditid` unchanged.

## [10.0.5] — 2026-11-15

### Added

- **TypeScript entry types:** ships `index.d.ts` for login, authorize, and webhook middleware surfaces.

### Changed

- **Package metadata:** NEAR / agent-focused description and keywords; `engines.node` is `>=20`.

## [10.0.4] — 2026-11-15

### Fixed

- **Client permission wildcards:** `RoditClient.isOperationPermitted` matches `*` keys as anchored globs. Regex metacharacters in the key are literal, and every `*` is expanded. This removes substring matches and polynomial backtracking from permission keys.

## [10.0.3] — 2026-11-14

### Changed

- **License:** package is now **AGPL-3.0-only** (was `UNLICENSED`). See root /
  package [`LICENSE`](LICENSE).

## [10.0.2] — 2026-11-12

### Changed

- **NEAR RPC deadlines and fallback:** All blockchain RPC POSTs go through
  `fetchNearRpc` with `NEAR_RPC_TIMEOUT` (default 5000ms in `FALLBACK_DEFAULTS`).
  On timeout / network / 429 / 5xx, at most one alternate endpoint is used
  (`FALLBACK_DEFAULTS.NEAR_RPC_URL` = `https://rpc.mainnet.fastnear.com` when
  different from primary). The switch is logged; silent multi-retry loops removed
  from `fetchWithRetry`.
- **Logging cause fields:** `createLogContext` sets `operation` and `sourceId`;
  RPC warn/error paths include `result` / `resultText` per logging-standard.

## [10.0.1] — 2026-11-11

### Removed

- Dead / unreachable code with no in-repo or named consumer callers: root `utils.js`,
  performance middleware example modules, unused env helpers, unused `services/utils`
  helpers, and `nearorg_rpc_listpublicagents`.
- Kept `config.getAllMerged` (startup snapshots in idclawserver / lastcradle / slc).

## [10.0.0] — 2026-11-11

### Fixed

- **Bearer JWT peer re-verification vs login challenge max-age:**
  `validate_jwt_token_be` no longer re-applies `API_DEFAULT_OPTIONS.TIMESTAMP_MAX_AGE`
  (default 300s) to JWT `iat` when calling `verify_peer_rodit`. Login challenges still
  enforce that window; bearer freshness remains JWT `exp`/`nbf` plus session
  `session_exp` / status. Ownership proof via `iat` + `rodit_idsignature` is unchanged.
  New option: `verify_peer_rodit(..., peerNonce, { enforceLoginChallengeTimestamp })`
  (default `true`; JWT validation passes `false`).

## [9.17.4] — 2026-10-21

### Changed

- **`login_client` / `POST /api/login` timestamp body:** accepts exactly one of
  Unix-seconds `timestamp` or canonical `timestamp_iso` from the same
  `GET /api/login/timestamp` challenge (rejects both / neither / non-canonical
  ISO). Hosts no longer need an app-level rewrite before `login_client`.
  Error codes: `LOGIN_TIMESTAMP_AMBIGUOUS`, `INVALID_LOGIN_TIMESTAMP`.

## [9.17.3] — 2026-10-21

### Note

- Version number reserved/staged on npm but not publicly released; use **9.17.4**.

## [9.17.2] — 2026-10-20

### Fixed

- **Login challenge max-age:** `validateTimestamp` again rejects challenges older
  than `API_DEFAULT_OPTIONS.TIMESTAMP_MAX_AGE` (default 300s). Stale captured
  `POST /api/login` bodies can no longer mint session JWTs indefinitely.
  `verify_peer_rodit` passes the configured max age into the check.

## [9.17.1] — 2026-10-20

### Note

- Version number reserved/staged on npm but not publicly released; use **9.17.2**.

## [9.17.0] — 2026-10-06

### Fixed

- **`nearorg_rpc_tokenfromroditid`:** a failed NEAR RPC call no longer looks like a
  missing token. An empty `RODiT` is returned only when the `rodit_token` view
  completes and decodes to JSON `null`. HTTP errors (including 402/403 credit
  exhaustion), JSON-RPC `error` objects, WASM errors, and undecodable results
  throw `NearRpcError` with the HTTP status and provider message. The function
  catch rethrows that error instead of returning `new RODiT()`.

## [9.16.2] — 2026-09-19

### Fixed

- **`send_webhook` URL join:** append `endpoint` (e.g. `/hooks/wake`) only when
  peer `webhook_url` / `rodit_webhookurl` has no path. A URL that already
  includes a path (e.g. `host:7443/hooks/agent`) is used as-is, so paths are
  no longer doubled.

## [9.16.1] — 2026-09-18

### Changed

- **Docs:** Clarify that peer `webhook_url` / `rodit_webhookurl` is a base
  (`host` or `host:port` only). The SDK appends the endpoint path; including
  `/hooks/wake` or `/hooks/agent` in the metadata doubles the path.

## [9.16.0] — 2026-09-14

### Removed

- **`verify_rodit_isactive`** — DNS TXT revocation check
  (`<token_id>.revoked.<domain>`). The function short-circuited with an
  unconditional `return true` while debugging, so its body was unreachable and
  no RODiT could be rejected as revoked. Removed along with its call sites in
  `verify_peer_rodit` and `thorough_validate_jwt_token_be`, and the
  `RODIT_REVOKED` / `SERVER_RODIT_REVOKED` failure codes they emitted.
  No behavior change; the SDK now has no revocation check.
  `verify_rodit_isactive_fe` in `@rodit/rodit-auth-fe` is unaffected.

## [9.15.0] — 2026-08-11

### Added

- **Outbound webhook SSRF controls** in `send_webhook` (CC-0001 residual):
  before `fetch`, reject userinfo and private / loopback / link-local / ULA /
  CGNAT / cloud-metadata hostnames and resolved A/AAAA addresses (same policy
  as SLC `url-join-identity.js`); enforce JWT/peer `rodit_webhookcidr` when
  present; resolve-once and pin the IP for the request via undici `lookup`.
  `SECURITY_OPTIONS.WEBHOOK_TLS_SKIP_VERIFY` is unchanged for **public**
  self-signed destinations.
- **`req.authenticatedRoditId` + login JSON `roditid`** after successful
  `login_client` / `login_client_withnep413` signature verification (server-
  derived peer token id only).
- **`enforceRateLimitFromClaims()`** middleware (and
  `RoditClient#getClaimRateLimitMiddleware`) that consumes `req.rateLimit`
  set by `validatepermissions`.

### Security

- Compromised or DNS-rebound JWT `rodit_webhookurl` values can no longer reach
  internal targets through the SDK outbound webhook path.

## [9.14.1] — 2026-08-07

### Changed

- Package version bumped to **9.14.1** (local `package.json` version restored).

## [9.14.0] — 2026-07-16

### Removed

- **`createExpressSessionMiddleware`** — unused cookie-session HMAC helper; JWT
  auth uses EdDSA only.
- **`SECURITY_OPTIONS.SESSION_SECRET`** config key and env mapping
  (`SECURITY_OPTIONS_SESSION_SECRET`). Not part of the RODiT/JWT auth path.

## [9.13.0] — 2026-07-15

### Added

- **Federated login across APIs in the same SR/CR family.** A client RODiT
  issued for API A can log into API B via
  `login_server({ apiEndpoint: '<federated URL>' })`. Mutual auth remains
  optional; federation is login → remint a local JWT (foreign JWTs are not
  accepted without re-login).
- **JWT claim `rodit_subjectuniqueidentifier_url` (always present).** Same
  unset-as-`null` rule as `config_*` in 9.12:
  - Same-API login: claim is `null`; `iss` = receiving server URL
  - Federated login: claim = federated API URL; `iss` = client home
    `subjectuniqueidentifier_url`
  - Server validation treats non-empty claim strings as federated JWTs
    (`isNonEmptyUrlClaim`); renewal always copies/normalizes to `null` or the
    URL (9.12 tokens without the claim renew into `null`)
- **Client MITM check.** After crypto validation, `login_server` verifies that
  a federated JWT's `rodit_subjectuniqueidentifier_url` matches the intended
  `apiEndpoint` and that `iss` matches the client home URL. Failures:
  `FEDERATED_ISSUER_MISSING`, `FEDERATED_ISSUER_MISMATCH`.
- **Exported helpers:** `normalizeUrlWithoutPort`, `isNonEmptyUrlClaim`,
  `isFederatedRoditLogin`, `validateFederatedLoginTarget`.

## [9.12.0] — 2026-07-02

### Fixed

- **Multi-peer inbound webhook verification.** Inbound webhook signatures were
  verified against `stateManager.getPeerBase64urlJwkPublicKey()`, a single
  mutable "current peer" slot. When an agent was connected to several peers the
  slot was clobbered by the most recent peer, so webhooks from other senders
  (including the central API) failed with a false `401`
  `WEBHOOK_SIGNATURE_INVALID` / `PEER_KEY_UNAVAILABLE`.

### Added

- **Self-identifying webhooks.** The signer's Ed25519 public key now travels
  with each webhook, so verification no longer depends on a shared "current
  peer" slot and is correct when connected to many peers at once:
  - `send_webhook` advertises the signer identity via `X-Rodit-Public-Key`,
    `X-Rodit-Implicit-Account` (hex of the signing key), and `X-Rodit-Token-Id`.
  - `webhookHandler.extractWebhookSignerKey(headers)` reads that key directly
    (implicit account is authoritative on its own; a raw advertised key must
    agree with it). Exported from the package root as `extractWebhookSignerKey`.
- **Signer ↔ session authorization gate.** A valid signature only proves the
  sender holds the advertised private key; it does not prove that identity is a
  peer we established a session with. `createWebhookAuthenticationMiddleware`
  now enforces, after the signature verifies, that the (signed) `session_id`
  maps to a live session whose `ownerId` equals the verified signer's implicit
  account. New rejections: `401 WEBHOOK_SESSION_REQUIRED`,
  `401 WEBHOOK_SESSION_INVALID`, `403 WEBHOOK_SIGNER_SESSION_MISMATCH`
  (bypassed only under `NODE_ENV=test` or
  `SECURITY_OPTIONS.BYPASS_WEBHOOK_VERIFICATION`). The validated binding is
  exposed as `req.webhook_session`, `req.webhook_session_id`, and
  `req.webhook_signer_implicit_account`.
- **Webhook ↔ session correlation.** `send_webhook` stamps the originating
  session id into the **signed** payload (`session_id`) so receivers can link an
  inbound webhook to the session opened at login:
  - `extractWebhookSessionId({ headers, rawPayload, parsedBody })` returns the
    session id (signed payload authoritative, `X-Rodit-Session-Id` header as
    fallback). Exported from the package root and from `webhookHandler`.
  - `createPublicKeyMiddleware` sets `req.webhook_session_id` for downstream
    handlers.
  - The session id is resolved without requiring a request context: it falls
    back to **session storage** (the SessionManager singleton, in-memory by
    default) via `findSessionsByRoditId(options.sessionRoditId)`, so a JWT issuer
    (`login_client`) can stamp the shared session id for out-of-band webhooks.
  - `RoditClient.sendWebhook` / `sendWebhookToEndpoint` / `sendWakeHook` /
    `sendAgentHook` accept an `options` argument (`sessionId`, `sessionRoditId`)
    and default `sessionId` to the client's own `this.sessionId` (set at
    `login_server`), so a peer that initiated the login stamps its session
    automatically.
- **Client-side session recording (symmetric session store).** The
  `SessionManager` facility used by servers to track client sessions is now also
  used by clients to record the sessions they open:
  - `SessionManager.recordSession({ id, roditId, ... })` stores an
    externally-issued session under its own id (idempotent), tagged
    `origin: "client"`. `createSession` now tags issued sessions
    `origin: "server"`.
  - `SessionManager.hasSession(id)` quietly reports whether an id is a known,
    live session (no warn logs, no lastAccessedAt bump); `forgetSession(id)`
    removes one.
  - `RoditClient.login_server` records each opened session keyed by the server's
    roditId, so a client connected to many servers can cross-reference an inbound
    webhook's `session_id` to a live session (multi-peer safe, unlike the single
    `this.sessionId` slot). `clearSession` forgets it.
  - `RoditClient.isKnownSession(id)` cross-references a webhook's session id
    against the client's open sessions.
  - Issuer-side webhook session lookup only considers `origin !== "client"`
    sessions, so mutual peers don't cross-stamp.

### Changed

- **`createPublicKeyMiddleware`** extracts the verification key from the webhook
  itself (`extractWebhookSignerKey`) instead of the mutable
  `stateManager.getPeerBase64urlJwkPublicKey()` slot, and attaches
  `req.webhook_session_id`. Authentication (key from the webhook) and
  authorization (binding to a session) are now cleanly separated.

## [8.0.0] — 2026-05-02

### Breaking

- **`login_client` / `POST /api/login` body**
  - Signature field: prefer **`base64url_signature`**, or the same bytes under **`roditid_base64url_signature`** (for callers such as **`login_server`**). Sending **both** keys non-empty is **400** `LOGIN_PAYLOAD_DEPRECATED`.
  - Hard-deprecated keys (always **400** `LOGIN_PAYLOAD_DEPRECATED`): **`signature`**, **`account_id`**.
  - Identifiers: exactly **one** of **`roditid`** or **`accountid`** non-empty (both non-empty → **400** `LOGIN_IDENTIFIER_AMBIGUOUS`).
  - Error codes: **`MISSING_LOGIN_IDENTIFIER`**, **`MISSING_BASE64URL_SIGNATURE`** (400, flat `{ error, message, requestId }`).

- **Outbound login (`login_server`, `login_portal`)**  
  Request bodies keep **`roditid_base64url_signature`** on the wire (stable field name for peers). **`login_portal`**: `roditid`, `timestamp`, `roditid_base64url_signature`. **`login_server`**: `timestamp`, `roditid_base64url_signature`, plus **`roditid`** and/or **`accountid`** per signing mode.

- **Peer resolution vs verification**
  - **`resolve_peer_rodit_for_login(roditid, accountid)`** — fetch by rodit id first, then by account id (see implementation).
  - **`verify_peer_rodit(peer_rodit, peerroditid, timestamp, signature)`** — timestamp, ownership, match, live, active, trust (no chain fetch).
  - Removed **`verify_peerrodit_getrodit`** and **`verify_peeraccount_getrodit`** (call **`resolve_peer_rodit_for_login`** then **`verify_peer_rodit`**).

### Fixed

- Removed an invalid synchronous **`require('jose')`** in `tokenservice.js` (jose is ESM-only); signing paths already use dynamic `import('jose')`.

### Migration from 7.x

```javascript
// Before (7.x)
await fetch('/api/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    roditid,
    timestamp,
    roditid_base64url_signature: sig,
    // or account_id — removed
  }),
});

// After (8.x)
await fetch('/api/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    roditid,           // and/or accountid (hex)
    timestamp,
    base64url_signature: sig,
  }),
});
```

Rename fields only; signing payload remains **`identifier + timestamp_iso`** where identifier is the same string you send as `roditid` or `accountid` per the resolution rule above.
