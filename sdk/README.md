# @rodit/rodit-auth-be

Node.js / Express SDK for RODiT-based mutual authentication, authorization, session management, and webhooks.

**npm:** [https://www.npmjs.com/package/@rodit/rodit-auth-be](https://www.npmjs.com/package/@rodit/rodit-auth-be)  
**Monorepo:** [discernible-io/rodit-sdk](https://github.com/discernible-io/rodit-sdk) (this directory)  
**Version:** 13.0.0 · **License:** AGPL-3.0-only · **Author:** Discernible IO · **Node:** >=20

```bash
npm install @rodit/rodit-auth-be
```

## What is RODiT?

**RODiT** (Rich Online Digital Token) is a NEAR on-chain credential format. Each token carries metadata — API URL, permissioned routes, rate limits, webhook targets, JWT lifetime, geographic and CIDR constraints — signed by a service provider. APIs built on this SDK use that metadata to authenticate peers, mint JWTs, enforce permissions, and send signed webhooks.

Typical stack:

- **Server** — this package: Express middleware, `POST /api/login`, session manager, outbound webhooks.
- **Browser / wallet client** — [`@rodit/rodit-auth-fe`](https://www.npmjs.com/package/@rodit/rodit-auth-fe): NEP-413 wallet login, JWT refresh, authenticated `fetch`.
- **Agents & integrations** — OpenClaw / Hermes plugins, [`@rodit/hola-client`](https://www.npmjs.com/package/@rodit/hola-client), [`@rodit/verify-hola`](https://www.npmjs.com/package/@rodit/verify-hola), MCP discovery on live APIs.

To build a new RODiT-powered API: `npm install @rodit/rodit-auth-be`, wire `RoditClient.create('server')`, expose `/api/login`, and protect routes with `authenticate` + `authorize`. Contest-oriented native/federated try-it path: monorepo [README](../README.md#try-it--nft-login-native--federated).

## Production deployments

This package is the server runtime behind RODiT-powered APIs, including:

| Deployment | Role |
|------------|------|
| [api.identyclaw.com](https://api.identyclaw.com) | IdentyClaw platform API ([source: api-idc](https://github.com/discernible-io/api-idc)) · [MCP](https://api.identyclaw.com/.well-known/mcp) |
| [api.lastcradle.io](https://api.lastcradle.io) | Last Cradle family API |
| Custom / federated APIs | Same SDK; sibling APIs in one token family support [federated login](#federated-login-same-family-different-api-url) · template [api-scaffold-federated-rodit-auth](https://github.com/discernible-io/api-scaffold-federated-rodit-auth) |

Browser and wallet clients for these APIs use the companion package [`@rodit/rodit-auth-fe`](https://www.npmjs.com/package/@rodit/rodit-auth-fe).

### Related IdentyClaw stack

| Layer | Repo / URL |
|-------|------------|
| This SDK monorepo | [rodit-sdk](https://github.com/discernible-io/rodit-sdk) |
| Deploy template | [identyclaw-agents](https://github.com/discernible-io/identyclaw-agents) |
| OpenClaw plugins | [tools](https://github.com/discernible-io/openclaw-identyclaw-plugin), [A2A](https://github.com/discernible-io/openclaw-identyclaw-a2a-plugin), [webhooks](https://github.com/discernible-io/openclaw-identyclaw-webhooks-plugin) |
| NEAR account CLI | [gennearaccount](https://github.com/discernible-io/gennearaccount) |
| Product / mint | [discernible.io](https://www.discernible.io) · [purchase.identyclaw.com](https://purchase.identyclaw.com) |

**Login `POST /api/login`:** Use **`accountid`** or **`roditid`** (exactly one non-empty), exactly one of **`timestamp`** or **`timestamp_iso`**, a **`nonce`** (mandatory since **11.0.0**), and **`base64url_signature`**. Sign UTF-8 bytes of `identifier + timestamp_iso + nonce`. Reject deprecated keys such as **`signature`** and **`account_id`**. Challenges older than `API_DEFAULT_OPTIONS.TIMESTAMP_MAX_AGE` (default **300** seconds) are rejected; nonces are single-use and **required** — bodies without one are rejected `400 LOGIN_NONCE_REQUIRED`. See [CHANGELOG.md](./CHANGELOG.md) and [TODO-vegan-cramp-boots.md](./TODO-vegan-cramp-boots.md) (CC-0001 residual closed on the SDK side; hosts must wire the nonce into `GET /api/login/timestamp`).

**Current release (13.x):** See [CHANGELOG.md](./CHANGELOG.md) for **13.0.0** (**BREAKING** — removed leftover `login_client_withaccountid`, `verifyWebhookSignature`, and `loginClientWithNEP413`; account login is `login_client`; NEP-413 login is `login_client_withnep413`; webhook verify is `authenticate_webhook`; `send_webhook` stays for host APIs; `logout_server` POSTs `/api/logout`; secret log redaction), **12.1.2** (live owner lookup reads `rodit_token.owner_id` only), **12.1.1** (live owner lookup falls back to `rodit_token.owner_id` when the contract has no `rodit_token_owner` view), **12.1.0** (`request()` adopts `New-Token`; on 401 it re-reads `tokenStore`, else refresh/re-login once and retries; bearer RPC failures map to 503 `NEAR_RPC_UNAVAILABLE`), **12.0.0** (authenticate always renews server-side; RODiT metadata uses `NEAR_RODIT_CACHE_TTL` while owner and existence stay on `NEAR_RPC_CACHE_TTL`), **11.3.1** (`request(..., { fullResponse: true })` returns status/headers/body incl. text bodies without throwing on non-2xx; on 401 a newer session in the shared `tokenStore` is adopted before re-login), **11.3.0** (client sessions: `RoditClient.request()` adopts `New-Token`, re-logs into the requested gate on 401, takes a per-call `baseUrl`; optional `tokenStore` persists sessions across short-lived processes; `refreshToken()` endpoint fix), **11.1.0** (own-RODiT presence is now an explicit, detectable state: a missing own RODiT is logged at **error** with an `own_rodit_not_found_total` metric and the stored config is marked `configLevel: "partial"`; new `RoditClient.hasOwnRodit()` lets hosts decide at startup whether that is fatal or acceptable for signroot-only operation), **11.0.0** (**BREAKING** — mandatory login nonce: `POST /api/login` rejects no-nonce bodies `400 LOGIN_NONCE_REQUIRED`; hosts wire `createLoginTimestampChallenge()` into the challenge route), **10.1.4** (docs: distinguishable webhook send failure outcomes), **10.1.3** (distinguishable webhook send failures — `causeCode` / `causeMessage` from the undici cause and `peerStatus` via `WEBHOOK_PEER_HTTP_ERROR` when the peer answered non-2xx), **10.1.2** (NEAR RPC same-URL 429 backoff before alternate), **10.1.1** (restored public barrel exports for webhook auth + JWT session/credential duration helpers; webhook factory helpers dual-exported at top level), **10.1.0** (`api_fetchpublickeybytes` historic Passport lookup), **10.0.5** (TypeScript entry types + package metadata), **10.0.4** (anchored permission globs in `isOperationPermitted`), **10.0.3** (AGPL-3.0-only), **10.0.2** (NEAR RPC deadlines + one logged alternate), **10.0.1** (dead-code scrub), **10.0.0** (JWT peer re-verification no longer re-applies login challenge max-age to `iat`).

**Earlier:** Federated `login_server({ apiEndpoint })` (same SR/CR family), webhook SSRF controls, `enforceRateLimitFromClaims()` — also in [CHANGELOG.md](./CHANGELOG.md).

## Table of Contents

- [Quick Start](#quick-start)
- [Core Concepts](#core-concepts)
- [Installation & Setup](#installation--setup)
- [Authentication](#authentication)
  - [Login Mode Control](#login-mode-control)
  - [Federated login](#federated-login-same-family-different-api-url)
- [Authorization & Permissions](#authorization--permissions)
- [Session Management](#session-management)
  - [Session lifetime and TTL](#session-lifetime-and-ttl)
- [Configuration](#configuration)
  - [Environment Variables](#environment-variables)
  - [Dynamic Rate Limiting](#dynamic-rate-limiting)
  - [Session Storage Configuration](#session-storage-configuration)
  - [Configuration Priority](#configuration-priority)
- [Logging & Monitoring](#logging--monitoring)
- [Performance Tracking](#performance-tracking)
- [Webhooks](#webhooks)
- [Advanced Usage](#advanced-usage)
  - [Portal Authentication](#portal-authentication-server-to-server)
  - [SignPortal URL Configuration](#signportal-url-configuration)
  - [CRUDA Operations Example](#cruda-operations-example)
- [API Reference](#api-reference)
- [Best Practices](#best-practices)
- [Troubleshooting](#troubleshooting)

## Quick Start

### Installation

```bash
npm install @rodit/rodit-auth-be
```

### Basic Server Setup

```javascript
const express = require('express');
const { RoditClient } = require('@rodit/rodit-auth-be');
const { setExpressSessionStore } = require('@rodit/rodit-auth-be');
const { ulid } = require('ulid');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);

const app = express();

// Configure session storage BEFORE initializing RoditClient
const sessionStore = new SQLiteStore({
  db: 'sessions.db',
  dir: './data',
  table: 'sessions',
});
setExpressSessionStore(sessionStore);

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use((req, res, next) => {
  req.requestId = req.headers['x-request-id'] || ulid();
  req.startTime = Date.now();
  next();
});

async function startServer() {
  try {
    const roditClient = await RoditClient.create('server');
    app.locals.roditClient = roditClient;

    const logger = roditClient.getLogger();
    app.use(roditClient.getLoggingMiddleware());

    const authenticate = (req, res, next) => roditClient.authenticate(req, res, next);
    const authenticateLogout = (req, res, next) =>
      roditClient.authenticateForLogout(req, res, next);
    const authorize = (req, res, next) => roditClient.authorize(req, res, next);

    const { createLoginTimestampChallenge } = require('@rodit/rodit-auth-be');
    app.get('/api/login/timestamp', async (req, res) => {
      // Returns { timestamp, timestamp_iso, nonce }. MANDATORY since 11.0.0:
      // the nonce MUST be returned (createLoginTimestampChallenge issues it);
      // POST /api/login rejects bodies without it (400 LOGIN_NONCE_REQUIRED).
      const challenge = await createLoginTimestampChallenge();
      res.json({ ...challenge, requestId: req.requestId || ulid() });
    });
    app.post('/api/login', (req, res) => {
      req.logAction = 'login-attempt';
      roditClient.login_client(req, res);
    });
    app.post('/api/logout', authenticateLogout, (req, res) => {
      req.logAction = 'logout-attempt';
      roditClient.logout_client(req, res);
    });
    app.get('/api/protected', authenticate, (req, res) => {
      res.json({ message: 'Protected data', user: req.user });
    });
    app.use('/api/admin', authenticate, authorize, adminRoutes);

    const port = 3000;
    app.listen(port, () => {
      logger.info(`RODiT Authentication Server running on port ${port}`);
    });
  } catch (error) {
    console.error('Server initialization failed:', error);
    process.exit(1);
  }
}

startServer();
```

## Core Concepts

### The RoditClient Pattern

The SDK centers around the `RoditClient` class, which provides a unified interface for all RODiT operations:

- **Single Initialization**: Create once with `RoditClient.create(role)` where role is `'server'`, `'client'`, or `'portal'`
- **Shared Instance**: Store in `app.locals` for access across routes and middleware
- **Self-Configuring**: Automatically loads configuration from Vault, files, or environment variables
- **Encapsulated**: All SDK functionality accessed through the client instance
- **Session Management**: Built-in session tracking with pluggable storage backends
- **Performance Monitoring**: Integrated request tracking and metrics collection

### App.locals Pattern

Store the initialized client in `app.locals` for consistent access across your application:

```javascript
// In main app.js
const roditClient = await RoditClient.create('server')
app.locals.roditClient = roditClient
// In route modules
const router = express.Router()
router.get('/data', (req, res) => {
  const client = req.app.locals.roditClient
  const logger = client.getLogger()
  logger.info('Processing request', {
    component: 'DataRoute',
    userId: req.user?.id
  })
res.json({ data: 'example' })
})
```

### Authentication Middleware Pattern

Create middleware functions that delegate to the RoditClient:

```javascript
// Create reusable middleware
const authenticate = (req, res, next) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
client.authenticate(req, res, next)
}
const authorize = (req, res, next) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authorization service unavailable' })
  }
client.authorize(req, res, next)
}
// Use in routes
app.get('/api/protected', authenticate, handler)
app.post('/api/admin', authenticate, authorize, adminHandler)
```

## Installation & Setup

### Dependencies

**Required:**
```bash
npm install @rodit/rodit-auth-be express config winston
```

**Recommended for main:**
```bash
npm install express-session connect-sqlite3
```

**Optional:**
```bash
npm install node-vault  # For Vault-based credentials
npm install winston-loki  # For Grafana Loki logging
```

### Environment Variables

**Vault Configuration (main):**
```bash
export RODIT_NEAR_CREDENTIALS_SOURCE=vault
export VAULT_ENDPOINT=https://vault.example.com
export VAULT_ROLE_ID=your-role-id
export VAULT_SECRET_ID=your-secret-id
export VAULT_RODIT_KEYVALUE_PATH=secret/rodit
export SERVICE_NAME=your-service-name
export NEAR_CONTRACT_ID=discernible-io.near
```

**Application Configuration:**
```bash
export NODE_ENV=main  # Environment: main, development, test
export LOG_LEVEL=info       # Logging: error, warn, info, debug
# Optional host-only: API_DEFAULT_OPTIONS_DB_PATH (not an SDK FALLBACK_DEFAULTS key)
```

**Session Configuration** (SDK `FALLBACK_DEFAULTS` shown):
```bash
export SESSION_STORAGE_TYPE=express-session  # Storage: memory, express, express-session
export SESSION_CLEANUP_INTERVAL=500000       # milliseconds (SDK default)
export SESSION_TOKEN_RETENTION_PERIOD=5000000
export SESSION_VALIDATION_CACHE_TTL=5000     # Cache TTL in milliseconds
```

**Logging Configuration:**
```bash
export LOKI_URL=https://loki.example.com:3100
export LOKI_BASIC_AUTH=username:password
```

### Configuration Files

Create `config/default.json`:

```json
{
  "NEAR_CONTRACT_ID": "discernible-io.near",
  "SERVICE_NAME": "your-service",
  "API_DEFAULT_OPTIONS": {
    "TIMESTAMP_MAX_AGE": 300
  },
  "SECURITY_OPTIONS": {
    "SILENT_LOGIN_FAILURES": false,
    "SESSION_TTL_SECONDS": 5200,
    "FALLBACK_JWT_DURATION": 3600
  }
}
```

## Authentication

### RODiT-Based Authentication

RODiT provides cryptographic mutual authentication using blockchain-verified identities.

#### Client Login Request

For API login documentation, use **`accountid`** or **`roditid`** with HTTP `POST /api/login`. Send **exactly one** of `timestamp` or `timestamp_iso` (both or neither → `LOGIN_TIMESTAMP_AMBIGUOUS` / `INVALID_LOGIN_TIMESTAMP`). The signed payload is **`identifier + timestamp_iso + nonce`** (no separators) — the `nonce` is **mandatory since 11.0.0** and must come from the same `GET /api/login/timestamp` challenge.

| Field | Description |
|-------|-------------|
| `timestamp` **or** `timestamp_iso` | Exactly one; from the same `GET /api/login/timestamp` challenge |
| `base64url_signature` | Ed25519 detached signature (base64url) over the signing bytes above |
| `accountid` or `roditid` | Exactly one non-empty login identifier |
| `nonce` | **Required (11.0.0).** Bound into the signature; single-use in-process; missing → `400 LOGIN_NONCE_REQUIRED` |

```json
{
  "accountid": "<64-char-hex>",
  "timestamp": 1640995200,
  "base64url_signature": "base64url-encoded-signature"
}
```

Use **`base64url_signature`** in login payloads for API login examples.

Rejected keys (HTTP 400, `LOGIN_PAYLOAD_DEPRECATED`): **`signature`** and **`account_id`**.

Login challenges older than `API_DEFAULT_OPTIONS.TIMESTAMP_MAX_AGE` (default **300** s) fail with `LOGIN_CHALLENGE_TIMESTAMP_INVALID`. Bearer JWT re-verification does **not** re-apply that max-age to JWT `iat` (see CHANGELOG 10.0.0).

#### Server Response

```json
{
  "jwt_token": "<jwt-token>",
  "requestId": "01HQXYZ123ABC",
  "roditid": "<verified-peer-token-id>"
}
```

#### Authentication Flow

1. **Client sends RODiT credentials** - RODiT ID or account ID, timestamp, and cryptographic signature
2. **SDK verifies signature** - Validates against blockchain records (NEAR Protocol)
3. **Session created** - New session stored in session manager
4. **JWT token issued** - Token contains session ID, user claims, and always
   `rodit_subjectuniqueidentifier_url` (`null` same-API; federated API URL when
   peer home ≠ issuing server). See [Federated login](#federated-login-same-family-different-api-url).
5. **Subsequent requests** - Client sends JWT in `Authorization: Bearer <token>` header
6. **Token validation** - SDK validates JWT (issuer rules differ for federated vs
   same-API) and checks session status

Security hardening in current implementation:
- Login challenge max-age: `validateTimestamp` enforces `API_DEFAULT_OPTIONS.TIMESTAMP_MAX_AGE` (default 300 s).
- **Mandatory login `nonce` (11.0.0):** bound into the signature and consumed once (`tryConsumeLoginNonce`). Bodies without a server-issued nonce are rejected `400 LOGIN_NONCE_REQUIRED` — hosts must wire `createLoginTimestampChallenge()` into `GET /api/login/timestamp`. Replay-matrix tests live in the [api-test-scaffold](https://github.com/discernible-io/api-test-scaffold) — see [TODO-vegan-cramp-boots.md](./TODO-vegan-cramp-boots.md).
- JWT compact parts must be canonical base64url (non-canonical encodings are rejected).
- Session registration is enforced during JWT validation (unknown/inactive/expired sessions are rejected).
- Server session length defaults to `SECURITY_OPTIONS.SESSION_TTL_SECONDS` (5200 s); see [Session lifetime and TTL](#session-lifetime-and-ttl).
- Token renewal uses `sessionManager` for session checks and updates (no `stateManager` session mutations).
- Federated `login_server({ apiEndpoint })` rejects MITM when the signed
  `rodit_subjectuniqueidentifier_url` does not match the intended endpoint.

### Login Implementation

```javascript
// routes/login.js
const express = require('express')
const router = express.Router()
router.post('/login', async (req, res) => {
  req.logAction = 'login-attempt'
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
// Delegate to SDK's login_client method
await client.login_client(req, res)
})
module.exports = router
```

### Logout Implementation

```javascript
// Logout invalidates the JWT token and closes the session
// Use logout-specific auth so signature-valid expired tokens can still logout.
router.post('/logout', authenticateLogout, async (req, res) => {
  req.logAction = 'logout-attempt'
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
// Delegate to SDK's logout_client method
await client.logout_client(req, res)
})
```

### Protected Routes

```javascript
// Require authentication for access
app.get('/api/data', authenticate, (req, res) => {
  // req.user contains authenticated user information
  const logger = req.app.locals.roditClient.getLogger()
  logger.info('Protected route accessed', {
    component: 'API',
    userId: req.user.id,
    roditId: req.user.roditId,
    requestId: req.requestId
  })
res.json({
  message: 'Authenticated data',
  user: req.user,
  requestId: req.requestId
})
})
```

### Authentication Middleware

The `authenticate` middleware validates JWT tokens and populates `req.user`:

```javascript
const authenticate = (req, res, next) => {
  const client = req.app.locals.roditClient
  client.authenticate(req, res, next)
}
// After successful authentication, req.user contains:
// {
  // id: 'user-unique-id',
  // roditId: '01K4G3D95QF6NR0RSJK9WEK6KA',
  // aud: 'audience',
  // iss: 'issuer',
  // exp: 1640999999,
  // iat: 1640995200,
  // session_id: '01HQXYZ123ABC'
  // }
```

### Login Mode Control

The SDK provides configurable access control for RODiT authentication, allowing you to restrict which types of logins are accepted by your server.

#### Login Types

**Partner Login (Client-Server)**
- **Definition**: Authentication where the peer's service provider ID is **different** from the server's service provider ID
- **Use Case**: Traditional client-server authentication where a client authenticates to a service provider
- **Example**: A mobile app (client) authenticating to your API server

**Peer Login (Peer-to-Peer)**
- **Definition**: Authentication where the peer's service provider ID is **the same** as the server's service provider ID
- **Use Case**: Peer-to-peer authentication between entities with the same service provider
- **Example**: Two servers in the same organization authenticating to each other

#### Configuration Options

| Mode | Partner Logins | Peer Logins | Description |
|------|---------------|-------------|-------------|
| `partner` | ✅ Accepted | ❌ Rejected | **Default** - Only accept client-server authentication |
| `promiscuous` | ✅ Accepted | ✅ Accepted | Accept all valid logins regardless of type |
| `p2p` | ❌ Rejected | ✅ Accepted | Only accept peer-to-peer authentication |

#### Usage Examples

**Default (Partner Only):**
```bash
// No configuration needed - this is the default
// Only client-server authentication is accepted
```

**Accept All Logins:**
```bash
export SECURITY_OPTIONS_LOGIN_MODE=promiscuous
// Both Partner and Peer logins are accepted
```

**Peer-to-Peer Only:**
```bash
export SECURITY_OPTIONS_LOGIN_MODE=p2p
// Only peer-to-peer authentication is accepted
```

**Docker/Podman:**
```bash
podman run -e SECURITY_OPTIONS_LOGIN_MODE=partner ...
```

**GitHub Actions:**
Add repository variable:
- **Name**: `SECURITY_OPTIONS_LOGIN_MODE`
- **Value**: `partner` | `promiscuous` | `p2p`

#### Federated login (same family, different API URL)

Enable a client RODiT issued for API A (`subjectuniqueidentifier_url`) to log
into API B in the **same SR/CR family**. Federation is **login → remint a local
JWT** on B; foreign JWTs are not accepted without re-login. Mutual auth remains
optional (no reverse `login_server` required).

##### Client call

```js
const { RoditClient } = require('@rodit/rodit-auth-be');

const client = await RoditClient.create('client');
await client.login_server({
  apiEndpoint: 'https://api-b.example.com', // federated API; omit for home API
});
```

When `apiEndpoint` is omitted, login targets the client's own
`subjectuniqueidentifier_url` (same-API path).

##### JWT claim contract

Unset fields are **always present as `null`** (same rule as `config_*` in 9.12).
Do not omit `rodit_subjectuniqueidentifier_url` on same-API tokens.

| Claim | Always present? | Same-API login | Federated login |
|-------|-----------------|----------------|-----------------|
| `iss` | yes | peer home URL (= server URL in practice) | **client home** `subjectuniqueidentifier_url` |
| `aud` | yes | server `owner_id` | server `owner_id` (federated API) |
| `rodit_subjectuniqueidentifier_url` | **yes** | **`null`** | **federated API** `subjectuniqueidentifier_url` |
| `config_iso639` / `config_iso3166` / `config_iso15924` / `config_timeoptions` | yes | `null` | `null` |

A JWT is treated as federated when:

```js
rodit_subjectuniqueidentifier_url != null
  && String(rodit_subjectuniqueidentifier_url).trim() !== ""
```

(Helper: `isNonEmptyUrlClaim`.)

##### Server validation

After signature verification:

- **Federated JWT** — `rodit_subjectuniqueidentifier_url` must equal this
  server's URL; `iss` must equal the login client's home URL (resolved from
  `sub` via on-chain RODiT).
- **Same-API / 9.12 tokens** — claim null/absent → `iss` must equal this
  server's URL (unchanged 9.12 issuer rule).
- **`aud`**, family match, and `LOGIN_MODE` are unchanged.

##### Client MITM check

After crypto validation of the received JWT, `login_server` checks that a
federated attempt (`apiEndpoint` ≠ client home) has:

1. Non-empty `rodit_subjectuniqueidentifier_url`
2. That claim equal to the intended `apiEndpoint`
3. `iss` equal to the client home URL

| Failure | `errorCode` |
|---------|-------------|
| Null/empty federated claim | `FEDERATED_ISSUER_MISSING` |
| Claim or `iss` mismatch | `FEDERATED_ISSUER_MISMATCH` |

##### Renewal

- Federated JWT renewals preserve the non-null claim string.
- Tokens minted by 9.12 (no claim) renew into `rodit_subjectuniqueidentifier_url: null`.

##### Client sessions across gates and processes

`client.request()` manages the session per API base URL:

- adopts the `New-Token` header on every response (server-initiated renewal);
- `baseUrl` selects the gate per call (default: own `subjectuniqueidentifier_url`);
- on 401, re-reads `tokenStore` and retries if a sibling wrote a newer JWT;
  otherwise `refreshToken({ baseUrl })` / `login_server` for that gate and
  retries once. Pass `autoRefresh: false` to receive the 401.

Short-lived processes (CLIs, per-call workers) share one session through a
`tokenStore` — any object with `get(baseUrl)` / `set(baseUrl, token | null)`,
sync or async. Each call reads the store so every process presents the JWT
last written by login or `New-Token`:

```js
const client = await RoditClient.create({ role: 'client', tokenStore });
await client.request('GET', '/v1/tip', null, { baseUrl: 'https://api-b.example.com' });
```

Pass `fullResponse: true` to get `{ ok, status, headers, body }` for every
status — `body` is parsed JSON or raw text — instead of a thrown error on
non-2xx.

##### Operational prerequisites (outside SDK)

- Federated server RODiT shares the same `bc=;sc=;id=SR;id=CR` family.
- Federated domain has DNS trust TXT (keyed off **own**
  `subjectuniqueidentifier_url`).
- Client calls `login_server({ apiEndpoint: '<federated URL>' })`.
- Client→server federation needs `LOGIN_MODE=partner` (or `promiscuous`); a
  server RODiT logging into a federated API under `partner` is still rejected
  by existing role-separation policy.

##### Helpers (package root)

```js
const {
  normalizeUrlWithoutPort,
  isNonEmptyUrlClaim,
  isFederatedRoditLogin,
  validateFederatedLoginTarget,
} = require('@rodit/rodit-auth-be');
```

#### Logging and Monitoring

**Successful Login:**
```json
{
  "level": "info",
  "message": "PARTNER login verified successfully",
  "verificationType": "PARTNER",
  "loginMode": "partner",
  "duration": 1234
}
```

**Rejected Login:**
```json
{
  "level": "warn",
  "message": "PEER login rejected by LOGIN_MODE policy",
  "verificationType": "PEER",
  "loginMode": "partner",
  "policyReason": "LOGIN_MODE=partner does not accept PEER logins"
}
```

**Metrics:**
- `rodit_match_verification` with `result: "success"` - Successful authentication
- `rodit_match_verification` with `result: "policy_rejected"` - Rejected by policy

#### Security Considerations

1. **Default is Secure**: The default `partner` mode provides the most restrictive access control
2. **Promiscuous Mode**: Use only when you need to accept both types of authentication
3. **P2P Mode**: Use when building peer-to-peer systems where only same-provider authentication is needed
4. **Policy Enforcement**: Rejections are logged with clear reasons for audit trails
5. **Federated MITM**: Always pass the real peer URL as `apiEndpoint`; the client
   verifies the signed federated issuer claim against that URL after login

#### Troubleshooting

**Login Rejected with "policy_rejected":**
- If you see "PEER login rejected" and need to accept peer logins, set mode to `promiscuous` or `p2p`
- If you see "PARTNER login rejected" and need to accept partner logins, set mode to `promiscuous` or `partner`

**Federated login failures:**
- `FEDERATED_ISSUER_MISSING` — JWT has null/empty `rodit_subjectuniqueidentifier_url` but `apiEndpoint` differs from client home (peer may be pre-9.13, or claim omitted incorrectly)
- `FEDERATED_ISSUER_MISMATCH` — claim or `iss` does not match intended `apiEndpoint` / client home (wrong URL or MITM)
- `Error 005: Invalid federated issuer` on the server — JWT federated claim is not this server's `subjectuniqueidentifier_url`

**Check Current Mode:**
Look for the log message during authentication:
```
"Starting RODiT match verification" with "loginMode": "partner"
```

## Authorization & Permissions

### Route-Based Permissions

Permissions are configured in your RODiT token metadata using the `permissioned_routes` field:

```json
{
  "permissioned_routes": {
    "entities": {
      "/": {
        "methods": "+0"
      },
      "/api/echo": {
        "methods": "+0"
      },
      "/api/cruda/create": {
        "methods": "+0"
      },
      "/api/cruda/list": {
        "methods": "+0"
      },
      "/api/admin": {
        "methods": "+0"
      }
    }
  }
}
```

**Permission Format:**

Values are strings: optional scope prefix (`+` / `-`) plus a numeric rate:

| Value | Meaning |
|-------|---------|
| `"+0"` | Allowed (entity + properties scope); **unlimited** rate |
| `"+60"` | Allowed; **60 requests** per window (default window 60s) |
| `"-0"` | Allowed (properties-only scope); unlimited |
| (absent / no match) | Denied (`403`) |

`validatepermissions` / `authorize` checks allow/deny and sets `req.rateLimit` from the numeric part. That metadata is inert until you mount `enforceRateLimitFromClaims()` (see [Dynamic Rate Limiting](#dynamic-rate-limiting)).

`authenticate` and `authorize` are separate. `authenticate` verifies the JWT (signature, session, expiry). `authorize` reads the verified caller's `permissioned_routes` and decides the route. Mount them in that order. `authorize` does not repeat signature verification.

### Permission Validation Middleware

The `authorize` middleware validates that the authenticated user has permission to access the requested route:

```javascript
// After RoditClient.create('server') and app.locals.roditClient = roditClient
const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
const authorize = (req, res, next) => roditClient.authorize(req, res, next)
const enforceClaimLimits = roditClient.getClaimRateLimitMiddleware()

// Auth + permission allow/deny
app.use('/api/admin', authenticate, authorize, adminRoutes)

// Auth + permissions + per-route claim quotas from permissioned_routes
app.use('/api/cruda', authenticate, authorize, enforceClaimLimits(), crudaRoutes)
```

### Permission Enforcement

```javascript
// Example: CRUDA routes with permission checking
const router = express.Router()
// All routes require authentication + authorization
router.post('/create', async (req, res) => {
  // User must have permission for POST /api/cruda/create
  const { comment, author } = req.body
  // Create record in database
  const result = await db.run(
  'INSERT INTO comments (comment, author) VALUES (?, ?)',
  [comment, author || req.user.roditId]
  )
  res.json({ id: result.lastID, requestId: req.requestId })
})
router.post('/list', async (req, res) => {
  // User must have permission for POST /api/cruda/list
  const records = await db.all('SELECT * FROM comments ORDER BY created_at DESC')
  res.json({ records, requestId: req.requestId })
})
module.exports = router
```

### Dynamic Permission Checking

`RoditClient.isOperationPermitted(method, path)` is the local filter used before `request()` sends a bearer token. It returns `false` only when the loaded matrix has an explicit match whose value does not start with `+`. A missing matrix, an unlisted path, or a matcher error returns `true` so the call proceeds. The peer API still runs `authenticate` and `authorize`.

A key that contains `*` is a full-path glob: every `*` matches any sequence, and every other character is literal. The match is anchored to the whole path.

```javascript
// Client-side pre-check against this RoditClient's own permission matrix.
// Incoming route protection is authenticate, then authorize — not this helper.
const client = req.app.locals.roditClient
const hasPermission = client.isOperationPermitted('POST', '/api/admin/users')
if (!hasPermission) {
  res.status(403).json({
    error: 'Forbidden',
    message: 'You do not have permission to access this resource',
    requestId: req.requestId
  })
}
```

### Permission Validation in Client Token Minting

When minting client tokens via `/api/signclient`, the server validates that requested permissions are a subset of the server's own permissions:

```javascript
// Client requests these permissions:
const requestedPermissions = {
  "/": "+0",
  "/api/echo": "+0",
  "/api/cruda/create": "+0"
}
// Server validates against its own permissioned_routes
// If any requested route is not in server's config, request is rejected with HTTP 400
```

## Session Management

### Overview

The SDK includes a comprehensive session management system that:
- Tracks active user sessions
- Validates JWT tokens against session state
- Supports pluggable storage backends
- Automatically cleans up expired sessions
- Integrates with performance metrics

### Session lifetime and TTL

Server sessions and JWT access credentials use **different** clocks:

| Concept | Controlled by | Stored / carried as |
|---------|----------------|---------------------|
| **Server session** | `SECURITY_OPTIONS.SESSION_TTL_SECONDS` (host config) | `sessionManager` record `expiresAt`; JWT claim `session_exp` |
| **Access credential (JWT `exp`)** | Passport `jwt_duration` on peer/own RODiT metadata (+ renewal) | JWT `exp`; renewed until `session_exp` |

You do **not** need to change on-chain `jwt_duration` on the server RODiT token to control how long a **session** lasts. Set session length in application config instead.

#### `SECURITY_OPTIONS.SESSION_TTL_SECONDS`

| Property | Value |
|----------|--------|
| **SDK default** | `5200` (~87 minutes) |
| **Valid range** | `60` – `31536000` (365 days), or `0` to disable |
| **Config path** | `SECURITY_OPTIONS.SESSION_TTL_SECONDS` |
| **Env example** | `SECURITY_OPTIONS_SESSION_TTL_SECONDS=2592000` (30 days, with node-config style mapping) |

At login the SDK computes:

```text
session_expiresAt = login_time + SESSION_TTL_SECONDS
```

Then applies **passport caps**: if either peer or own RODiT has a bounded `not_after`, the session cannot end later than the **earlier** of those dates.

Set **`SESSION_TTL_SECONDS` to `0`** to fall back to passport-derived session end (bounded `not_after` when present, otherwise `max(peer, own) jwt_duration`).

#### Examples

**Default (5200 seconds):**

```javascript
// config/default.json — omit SESSION_TTL_SECONDS to use SDK default 5200
{
  "SECURITY_OPTIONS": {
    "FALLBACK_JWT_DURATION": 3600
  }
}
```

**30-day sessions:**

```javascript
{
  "SECURITY_OPTIONS": {
    "SESSION_TTL_SECONDS": 2592000
  }
}
```

**Passport-derived session length (legacy):**

```javascript
{
  "SECURITY_OPTIONS": {
    "SESSION_TTL_SECONDS": 0
  }
}
```

#### Enforcement on each API request

For normal API authentication (`authenticate_apicall`), the SDK:

1. Checks stored session: exists, `status === 'active'`, `expiresAt` not in the past.
2. Validates JWT signature and `exp` (with renewal when eligible).
3. Requires JWT `session_exp` to match stored `expiresAt` when session registration is enforced.

Portal/outbound login token validation can skip session registration when `SECURITY_OPTIONS.RELAXED_SESSION_VALIDATION` is `true` (default).

#### Related options

| Option | Purpose |
|--------|---------|
| `FALLBACK_JWT_DURATION` | Access-token lifetime when passport `jwt_duration` is missing or invalid (default `3600`; max 7 days in validator) |
| `JWT_MAX_DURATION_SECONDS_RODIT_UNBOUNDED` | Cap on JWT `exp` when peer `not_after` is unbounded |
| `RELAXED_SESSION_VALIDATION` | Portal/outbound flows may skip server session lookup |
| `SESSION_VALIDATION_CACHE_TTL` | Cache TTL for session invalidation checks after logout |

### Session Storage Backends

#### 1. In-Memory Storage (Default)

No configuration needed - works out of the box:

```javascript
const client = await RoditClient.create('server')
// Uses InMemorySessionStorage by default
```

**Pros:** Fast, zero configuration  
**Cons:** Sessions lost on server restart, not suitable for multi-server deployments

#### 2. SQLite Storage (Recommended for main)

Persistent storage using SQLite database:

```javascript
const express = require('express')
const session = require('express-session')
const SQLiteStore = require('connect-sqlite3')(session)
const { RoditClient } = require('@rodit/rodit-auth-be')
const { setExpressSessionStore } = require('@rodit/rodit-auth-be')
// Configure BEFORE initializing RoditClient
const sessionStore = new SQLiteStore({
  db: 'sessions.db',
  dir: './data',
  table: 'sessions'
})
setExpressSessionStore(sessionStore)
// Now initialize client
const client = await RoditClient.create('server')
```

**Pros:** Persistent across restarts, simple setup, uses existing database infrastructure  
**Cons:** Not suitable for multi-server deployments

#### 3. Redis Storage (For Multi-Server)

```bash
npm install express-session connect-redis redis
```

```javascript
const session = require('express-session')
const RedisStore = require('connect-redis').default
const { createClient } = require('redis')
const { setExpressSessionStore } = require('@rodit/rodit-auth-be')
// Create Redis client
const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://127.0.0.1:6379'
})
await redisClient.connect()
// Create Redis store
const redisStore = new RedisStore({
  client: redisClient,
  prefix: 'rodit:sess:',
  ttl: 86400 // 24 hours
})
setExpressSessionStore(redisStore)
const client = await RoditClient.create('server')
```

**Pros:** Shared sessions across multiple servers, high performance  
**Cons:** Requires Redis infrastructure

### Session Storage Configuration

The SDK supports configurable session storage via the `SESSION_STORAGE_TYPE` environment variable.

#### Storage Type Options

**1. `"memory"` (Default)**
- Uses SDK's standalone `InMemorySessionStorage`
- No external dependencies required
- Sessions stored in JavaScript `Map`
- Sessions lost on server restart
- Suitable for development or single-instance deployments

```bash
export SESSION_STORAGE_TYPE=memory
```

**2. `"express"` or `"express-session"`**
- Uses `express-session` compatible stores
- Requires `express-session` to be installed
- Defaults to `express-session` MemoryStore
- Can be overridden with `setExpressSessionStore()` for Redis, SQLite, etc.
- Suitable for main with persistent storage

```bash
export SESSION_STORAGE_TYPE=express-session
```

#### Configuring Persistent Storage

**SQLite Example:**
```javascript
const session = require('express-session')
const SQLiteStore = require('connect-sqlite3')(session)
const { setExpressSessionStore } = require('@rodit/rodit-auth-be')
// Configure BEFORE initializing RoditClient
const sessionStore = new SQLiteStore({
  db: 'sessions.db',
  dir: './data',
  table: 'sessions'
})
setExpressSessionStore(sessionStore)
// Now initialize client
const client = await RoditClient.create('server')
```

**Redis Example:**
```javascript
const session = require('express-session')
const RedisStore = require('connect-redis').default
const { createClient } = require('redis')
const { setExpressSessionStore } = require('@rodit/rodit-auth-be')
const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://127.0.0.1:6379'
})
await redisClient.connect()
const redisStore = new RedisStore({
  client: redisClient,
  prefix: 'rodit:sess:',
  ttl: 86400
})
setExpressSessionStore(redisStore)
```

#### Session Configuration Variables

```bash
// Storage backend type
export SESSION_STORAGE_TYPE=express-session
// Cleanup interval (milliseconds) - how often to remove expired sessions
export SESSION_CLEANUP_INTERVAL=3600000  # 1 hour
// Token retention period (seconds) - how long to keep closed sessions
export SESSION_TOKEN_RETENTION_PERIOD=604800  # 7 days
// Validation cache TTL (milliseconds) - trades security for performance
// Lower = more secure but more storage lookups
// Higher = faster but longer window after logout where token may still work
// Set to 0 to disable caching (always check session state)
export SESSION_VALIDATION_CACHE_TTL=5000  # 5 seconds
```

**Session Validation Cache:**

The SDK caches token validation results to reduce storage lookups:

- **Enabled by default** with 5-second TTL
- **Trade-off**: Performance vs. security
- **After logout**: Cache is immediately invalidated for that session
- **Recommendation**: Keep default (5s) for most use cases
- **High security**: Set to `0` to disable caching

```javascript
// Get cache statistics
const sessionManager = roditClient.getSessionManager()
const cacheStats = sessionManager.getValidationCacheStats()
console.log('Cache stats:', cacheStats)
// Output: { totalEntries: 10, validEntries: 8, expiredEntries: 2, cacheTTL: 5000, cacheEnabled: true }
```

### Session Operations

```javascript
// Get session manager
const sessionManager = roditClient.getSessionManager()
// Get active session count
const activeCount = await sessionManager.getActiveSessionCount()
// Get storage information
const storageInfo = await sessionManager.getStorageInfo()
console.log('Storage type:', storageInfo.type)
console.log('Session count:', storageInfo.sessionCount)
// Enumerate sessions via storage
const allSessions = await sessionManager.storage.getAll()
// Or fallback using keys() + get()
const sessionIds = await sessionManager.storage.keys()
const sessions = []
REPEAT: for (const id of sessionIds) {
  const session = await sessionManager.storage.get(id)
  if (session) sessions.push(session)
}
// Check if token is invalidated
const isInvalidated = await sessionManager.isTokenInvalidated(jwtToken)
// Get detailed invalidation info
const invalidationInfo = await sessionManager.getTokenInvalidationInfo(jwtToken)
if (invalidationInfo) {
  console.log('Invalidation reason:', invalidationInfo.reason)
  console.log('Invalidated at:', invalidationInfo.invalidatedAt)
}
// Manually close a session
await sessionManager.closeSession(sessionId, 'admin_action')
// Run manual cleanup (removes expired sessions)
const cleanup = await sessionManager.runManualCleanup()
console.log(`Removed ${cleanup.removedSessionsCount} expired sessions`)
// Get validation cache statistics
const cacheStats = sessionManager.getValidationCacheStats()
console.log('Cache entries:', cacheStats.totalEntries)
console.log('Cache TTL:', cacheStats.cacheTTL)
```

### Session Lifecycle

1. **Login** - Session created, JWT token issued with session ID
2. **Active** - Token validated on each request, session last_accessed updated
3. **Logout** - Session closed, token invalidated, termination token issued
4. **Expiration** - Sessions expire when stored `expiresAt` is reached (`SESSION_TTL_SECONDS` from login, capped by passport `not_after`)
5. **Cleanup** - Expired sessions removed by automatic cleanup process

### Token Invalidation

The SDK validates tokens by checking session state:

```javascript
// Authentication middleware checks:
// 1. JWT signature validity
// 2. JWT expiration
// 3. Session exists and is active
// 4. Session not expired
// After logout, tokens are invalidated because:
// - Session status set to 'closed'
// - Subsequent requests fail authentication
```

## Configuration

### Configuration Priority

The SDK automatically configures itself from multiple sources with a clear priority hierarchy:

1. **Environment Variables** (Highest priority) - Direct `process.env` access
2. **Host Application Config** - Values from `config` package (with env mappings)
3. **SDK Fallback Defaults** - Built-in defaults from `configsdk.js`
4. **Provided Default Value** - Optional parameter to `config.get()`

**Example:**
```javascript
const config = roditClient.getConfig()
// Priority 1: Checks process.env.SESSION_STORAGE_TYPE
// Priority 2: Checks host config.get('SESSION_STORAGE_TYPE')
// Priority 3: Uses SDK default 'memory'
// Priority 4: Falls back to 'memory' if provided
const storageType = config.get('SESSION_STORAGE_TYPE', 'memory')
```

This ensures that:
- CI/CD environment variables always take precedence
- Host applications can override SDK defaults
- SDK provides sensible defaults for all settings
- Configuration is predictable and debuggable

### Automatic Configuration Loading

The SDK loads configuration from multiple sources:

1. **Environment Variables** - Direct environment access
2. **Configuration Files** - config/default.json, config/main.json, config/development.json
3. **Vault Credentials** - Main credential storage
4. **SDK Defaults** - Fallback values

### Environment Configuration: NODE_ENV and LOG_LEVEL

The SDK uses **two separate environment variables** for configuration, following Node.js ecosystem standards:

#### NODE_ENV - Environment Type & Security Behavior

Controls environment-specific behavior and security settings:

**Values:**
- `main` - Main branch deploy (strict security, no error details)
- `development` - Development branch deploy (relaxed security, detailed errors)
- `test` - Testing environment (webhook verification is relaxed so tests can run without a live signer session)

**Default:** `development`

**Controls:**
- ✅ Error detail exposure in API responses
- ✅ Peer public key requirement enforcement
- ✅ Webhook verification bypass when `NODE_ENV=test`, so webhook handlers can be exercised without a live signer session. `NODE_ENV=main` still requires the session.
- ✅ Security-critical behavior

#### LOG_LEVEL - Logging Verbosity

Controls Winston logger verbosity independently from environment:

**Values:**
- `error` - Only errors
- `warn` - Warnings and errors
- `info` - Informational messages, warnings, and errors (recommended for main)
- `debug` - Detailed debugging information

(`trace` is not a valid `LOG_LEVEL` in the SDK validator.)

**Default:** `info`

**Controls:**
- ✅ Winston logger output level
- ✅ Debug payload logging
- ✅ Log verbosity only (not security)

#### Separation of Concerns

```javascript
// Environment detection (security)
const isMain = process.env.NODE_ENV === 'main'
const isDevelopment = process.env.NODE_ENV === 'development'
const isTest = process.env.NODE_ENV === 'test'
// Logging verbosity (independent)
const config = roditClient.getConfig()
const logLevel = config.get('LOG_LEVEL', 'info')
```

#### Configuration Examples

**Main (normal):**
```bash
export NODE_ENV=main
export LOG_LEVEL=info
// Results in:
// - Strict security enforcement
// - No error details in responses
// - Minimal logging output
```

**Main (troubleshooting):**
```bash
export NODE_ENV=main
export LOG_LEVEL=debug
// Results in:
// - Strict security enforcement (still main)
// - No error details in responses (still secure)
// - Verbose logging for debugging
```

**Development:**
```bash
export NODE_ENV=development
export LOG_LEVEL=debug
// Results in:
// - Relaxed security for development
// - Detailed error messages in responses
// - Verbose logging
```

**Testing:**
```bash
export NODE_ENV=test
export LOG_LEVEL=error
// Results in:
// - Test mode (allows bypasses)
// - Detailed error messages
// - Only errors logged (cleaner test output)
```

#### Behavior Matrix

| Scenario | NODE_ENV | LOG_LEVEL | Security | Error Details | Logging |
|----------|----------|-----------|----------|---------------|---------|
| Main | `main` | `info` | ✅ Strict | ❌ Hidden | Minimal |
| Main Debug | `main` | `debug` | ✅ Strict | ❌ Hidden | Verbose |
| Development | `development` | `debug` | ⚠️ Relaxed | ✅ Shown | Verbose |
| Testing | `test` | `error` | ⚠️ Bypass OK | ✅ Shown | Errors only |

### Vault-Based Configuration (main)

For main deployments, credentials are loaded from HashiCorp Vault:

```bash
// Environment variables for vault
export RODIT_NEAR_CREDENTIALS_SOURCE=vault
export VAULT_ENDPOINT=https://vault.example.com
export VAULT_ROLE_ID=your-role-id
export VAULT_SECRET_ID=your-secret-id
export VAULT_RODIT_KEYVALUE_PATH=secret/rodit
export SERVICE_NAME=your-service-name
export NEAR_CONTRACT_ID=discernible-io.near
```

### File-Based Configuration (Development)

For development, credentials can be loaded from files:

```bash
export RODIT_NEAR_CREDENTIALS_SOURCE=file
export NEAR_CREDENTIALS_FILE_PATH=./credentials/rodit-credentials.json
```

### Accessing Configuration

```javascript
// Get complete RODiT configuration
const configObject = await roditClient.getConfigOwnRodit()
const metadata = configObject.own_rodit.metadata
// Access RODiT token metadata
const jwtDuration = metadata.jwt_duration;  // JWT expiration time
const maxRequests = metadata.max_requests;  // Rate limit
const maxRqWindow = metadata.maxrq_window;  // Rate limit window
const apiEndpoint = metadata.subjectuniqueidentifier_url;  // API URL
const webhookUrl = metadata.webhook_url;  // Webhook host[:port] (optional path)
// Parse permissioned routes
const permissionedRoutes = JSON.parse(metadata.permissioned_routes || '{}')
// Use SDK config for application settings
const config = roditClient.getConfig()
const logLevel = config.get('LOG_LEVEL', 'info')
const dbPath = config.get('API_DEFAULT_OPTIONS.DB_PATH')
```

### Dynamic Rate Limiting

Two complementary limiters:

1. **Global** (`getRateLimitMiddleware` / `ratelimitmw`) — from own RODiT `max_requests` / `maxrq_window` (or fixed numbers). Applies across routes.
2. **Per-route claim** (`getClaimRateLimitMiddleware` / `enforceRateLimitFromClaims`) — consumes `req.rateLimit` set by `validatepermissions` from each peer’s `permissioned_routes` value (e.g. `"+60"` → 60 req / 60s for that path). Returns `429 RATE_LIMIT_EXCEEDED` when exceeded. In-memory, per process.

```javascript
// 1) Global limiter from own RODiT metadata
const configObject = await roditClient.getConfigOwnRodit()
const metadata = configObject.own_rodit.metadata
if (metadata.max_requests && metadata.maxrq_window) {
  const maxRequests = parseInt(metadata.max_requests, 10)
  const windowSeconds = parseInt(metadata.maxrq_window, 10)
  const rateLimiter = roditClient.getRateLimitMiddleware()
  // Note: factory args are (maxRequests, windowMinutes)
  app.use(rateLimiter(maxRequests, Math.ceil(windowSeconds / 60) || 1))
}

// 2) Per-route claim enforcement (after authenticate + validatepermissions)
const { authenticate_apicall, validatepermissions, enforceRateLimitFromClaims } =
  require('@rodit/rodit-auth-be')
// Or: roditClient.getClaimRateLimitMiddleware()
app.use(
  '/api',
  (req, res, next) => roditClient.authenticate(req, res, next),
  validatepermissions,
  enforceRateLimitFromClaims()
)
```

### Environment Variables

Complete list of SDK environment variables:

#### Core Configuration
```bash
// Service identification
export SERVICE_NAME=your-service-name
export API_VERSION=1.0.0
// Environment and logging
export NODE_ENV=main               # main, development, test
export LOG_LEVEL=info                # error, warn, info, debug
```

#### Credentials and Authentication
```bash
// Credential source
export RODIT_NEAR_CREDENTIALS_SOURCE=vault  # vault, file, env
// Vault configuration (main)
export VAULT_ENDPOINT=https://vault.example.com
export VAULT_ROLE_ID=your-role-id
export VAULT_SECRET_ID=your-secret-id
export VAULT_RODIT_KEYVALUE_PATH=secret/rodit
// File-based credentials (development) — read by filecredentialstoremw
export NEAR_CREDENTIALS_FILE_PATH=./credentials/rodit.json
// Env-based credentials when RODIT_NEAR_CREDENTIALS_SOURCE=env
export NEAR_CREDENTIALS_JSON_B64=<base64-of-credentials-json>
// NEAR blockchain
export NEAR_CONTRACT_ID=discernible-io.near
export NEAR_RPC_URL=https://rpc.mainnet.fastnear.com
export NEAR_RPC_TIMEOUT=5000         # milliseconds (1000–60000); AbortController deadline per RPC POST
export NEAR_RPC_429_MAX_RETRIES=2    # same-URL retries after HTTP 429 before the one alternate
export NEAR_RPC_CACHE_TTL=5000       # milliseconds; live facts including RODiT owner_id and existence
export NEAR_RODIT_CACHE_TTL=300000   # milliseconds; stable rodit_token metadata
```

#### NEAR RPC deadlines and fallback

Every outbound NEAR RPC POST uses `NEAR_RPC_TIMEOUT` (default **5000** ms from `FALLBACK_DEFAULTS`). On **HTTP 429**, the same URL is retried up to `NEAR_RPC_429_MAX_RETRIES` times (default **2**) with `Retry-After` or exponential backoff before any alternate. On timeout, network failure, exhausted 429 retries, or HTTP ≥500, the SDK tries **at most one** alternate URL: `FALLBACK_DEFAULTS.NEAR_RPC_URL` (`https://rpc.mainnet.fastnear.com`) when it differs from the configured primary. The switch is logged with cause fields (`operation`, `sourceId`, `result: source_error`, `resultText`).

**Tip / historic block reads:** public FastNear is pruned (~1 day). Prefer an archival primary (e.g. `https://archival-rpc.mainnet.near.org`) when looking up older `blockHash` values; `@rodit/verify-signature --rpc` defaults tip checks to archival and disables pruned fallback for `get-block`. For IdentyClaw Passport state, set `NEAR_CONTRACT_ID=genaaaa-identyclaw-com.near`.

Helpers (also on `blockchainService`): `fetchNearRpc`, `fetchWithDeadline`, `healthCheckRPC`, `resolveHealthyNearRpcUrl`. Exported name `fetchWithRetry` is a compatibility wrapper over the same primary → 429 backoff → one alternate path.

#### Session Management
```bash
# Session storage configuration (SDK FALLBACK_DEFAULTS shown; override as needed)
export SESSION_STORAGE_TYPE=express-session     # memory, express, express-session
export SESSION_CLEANUP_INTERVAL=500000          # milliseconds (SDK default)
export SESSION_TOKEN_RETENTION_PERIOD=5000000   # SDK default (configsdk units)
export SESSION_VALIDATION_CACHE_TTL=5000        # milliseconds
```

#### Logging and Monitoring
```bash
// Loki logging
export LOKI_URL=https://loki.example.com:3100
export LOKI_BASIC_AUTH=username:password
export LOKI_TLS_SKIP_VERIFY=false    # true to skip TLS verification
```

#### Security Options
```bash
// Webhook TLS (public destinations only; private/metadata URLs are always blocked)
export SECURITY_OPTIONS_WEBHOOK_TLS_SKIP_VERIFY=false  # true for self-signed public webhook hosts
// Login mode control (see Login Mode section below)
export SECURITY_OPTIONS_LOGIN_MODE=partner  # partner, promiscuous, or p2p
// Security thresholds
export SECURITY_OPTIONS_LAPSED_LIFETIME_PROPORTION_4RENEWAL_ELIGIBILITY=0.80
export SECURITY_OPTIONS_THRESHOLD_VALIDATION_TYPE=0.10
export SECURITY_OPTIONS_DURATIONRAMP=0.85
export SECURITY_OPTIONS_SILENT_LOGIN_FAILURES=false
// Server session lifetime (seconds from login; SDK default 5200)
export SECURITY_OPTIONS_SESSION_TTL_SECONDS=5200
// Access-token fallback when passport jwt_duration is invalid
export SECURITY_OPTIONS_FALLBACK_JWT_DURATION=3600
```

#### Database Configuration (host app)

`API_DEFAULT_OPTIONS.DB_PATH` / `API_DEFAULT_OPTIONS_DB_PATH` is **not** an SDK default. Hosts that use SQLite (or similar) for their own app data may set it via `node-config` / env; the SDK does not ship or require it.

## Logging & Monitoring

### Structured Logging

The SDK provides comprehensive structured logging:

```javascript
const { logger } = require('@rodit/rodit-auth-be')
// Prefer *WithContext on new call sites. createLogContext sets operation + sourceId.
const ctx = logger.createLogContext('UserService', 'createUser', {
  requestId: req.requestId,
  userId: '123'
})
logger.infoWithContext('Operation completed', { ...ctx, duration: 150, result: 'success' })
logger.infoWithContext('Request processed', {
  component: 'API',
  operation: 'http.request',
  sourceId: 'API',
  method: 'POST',
  path: '/api/users',
  requestId: req.requestId,
  duration: Date.now() - req.startTime
})
// warn/error should include operation, sourceId, result, and resultText or error.message
logger.errorWithContext('Operation failed', {
  component: 'UserService',
  operation: 'createUser',
  sourceId: 'UserService.createUser',
  requestId: req.requestId,
  result: 'error',
  resultText: error.message
}, error)
```

### Loki with the SDK (canonical)

Use this as the authoritative guide for configuring logging with the SDK.

#### Environment variables

```bash
export LOKI_URL=https://<your-loki-host>:3100
export LOKI_BASIC_AUTH="username:password"   # store in secrets
export LOKI_TLS_SKIP_VERIFY=true              # only for self-signed/test
export LOG_LEVEL=info
export SERVICE_NAME=clienttest-idc
```

Env vars map through the SDK `config` service (`services/configsdk.js`: dotted path → `UPPER_SNAKE`). Host apps may also mirror the same names in their own `node-config` `custom-environment-variables.json`; that file is **not** shipped with this package.

#### How the SDK selects/configures the logger

- Default: JSON to stdout only (no Loki). Honors `LOG_LEVEL`, adds `service_name`.
- Main: Create a Winston logger with a `winston-loki` transport and inject it once: `logger.setLogger(customLogger)`.
- Access: `const { logger } = require('@rodit/rodit-auth-be')` or `roditClient.getLogger()` both delegate to the same facade.

#### Direct-to-Loki via winston-loki (recommended)

```javascript
const { logger } = require('@rodit/rodit-auth-be')
const winston = require('winston')
const LokiTransport = require('winston-loki')
const transports = [new winston.transports.Console({ format: winston.format.json() })]
if (process.env.LOKI_URL) {
  const lokiOptions = {
    host: process.env.LOKI_URL,
    basicAuth: process.env.LOKI_BASIC_AUTH, // Basic Auth for Loki
    labels: { app: process.env.SERVICE_NAME || 'clienttest-idc', component: 'rodit-sdk' },
    json: true,
    batching: true
  }
if ((process.env.LOKI_TLS_SKIP_VERIFY || '').toLowerCase() === 'true') {
  lokiOptions.ssl = { rejectUnauthorized: false }
}
transports.push(new LokiTransport(lokiOptions))
}
const customLogger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.json(),
  transports
})
logger.setLogger(customLogger)
```

#### CI/CD notes

- `.github/workflows/deploy.yml` passes `LOKI_URL`, `LOKI_TLS_SKIP_VERIFY`, `LOKI_BASIC_AUTH` into the container; `src/app.js` config injects the transport at startup.
- Store `LOKI_BASIC_AUTH` in CI/CD secrets; never commit credentials.

#### Quick verification

 1) Start the app with `LOKI_URL` and `LOKI_BASIC_AUTH` set.
 2) Emit a test log: `logger.info('Loki test', { component: 'SmokeTest' })`.
 3) In Grafana Explore, query with `{app="clienttest-idc"}` and confirm logs.

## Performance Tracking

The SDK includes comprehensive performance tracking and metrics collection.

### Performance Service

```javascript
const performanceService = roditClient.getPerformanceService()
// Record incoming request
performanceService.recordRequest(req)
// Record custom metrics with labels
performanceService.recordMetric('operation_duration', 150, {
  operation: 'db_query',
  table: 'users',
  status: 'success'
})
// Record errors
performanceService.recordMetric('error_count', 1, {
  method: req.method,
  path: req.path,
  status: res.statusCode
})
// Get aggregated metrics
const metrics = performanceService.getMetrics()
console.log('Total requests:', metrics.totalRequests)
console.log('Error count:', metrics.errorCount)
console.log('Average response time:', metrics.avgResponseTime)
```

### Automatic Request Tracking

Integrate performance tracking into your middleware:

```javascript
// Performance monitoring middleware
app.use((req, res, next) => {
  req.startTime = Date.now()
  const performanceService = roditClient.getPerformanceService()
  if (performanceService) {
    performanceService.recordRequest(req)
  }
res.on('finish', () => {
  const duration = Date.now() - req.startTime
  if (performanceService) {
    // Record request duration
    performanceService.recordMetric('request_duration_ms', duration, {
      method: req.method,
      path: req.path,
      status: res.statusCode
    })
  // Record errors
  if (res.statusCode >= 400) {
    performanceService.recordMetric('error_count', 1, {
      method: req.method,
      path: req.path,
      status: res.statusCode
    })
}
}
})
next()
})
```

### Session Performance Metrics

Track session-related performance:

```javascript
const sessionManager = roditClient.getSessionManager()
// Get validation cache statistics
const cacheStats = sessionManager.getValidationCacheStats()
logger.info('Session cache performance', {
  component: 'SessionManager',
  totalEntries: cacheStats.totalEntries,
  validEntries: cacheStats.validEntries,
  expiredEntries: cacheStats.expiredEntries,
  cacheTTL: cacheStats.cacheTTL,
  cacheEnabled: cacheStats.cacheEnabled
})
// Get storage information
const storageInfo = await sessionManager.getStorageInfo()
logger.info('Session storage status', {
  component: 'SessionManager',
  storageType: storageInfo.type,
  sessionCount: storageInfo.sessionCount,
  timestamp: storageInfo.timestamp
})
```

### Custom Metrics

Record application-specific metrics:

```javascript
const performanceService = roditClient.getPerformanceService()
// Database operation timing
const dbStart = Date.now()
const result = await db.query('SELECT * FROM users')
const dbDuration = Date.now() - dbStart
performanceService.recordMetric('db_query_duration', dbDuration, {
  operation: 'select',
  table: 'users',
  rowCount: result.length
})
// External API call timing
const apiStart = Date.now()
const apiResponse = await fetch('https://api.example.com/data')
const apiDuration = Date.now() - apiStart
performanceService.recordMetric('external_api_duration', apiDuration, {
  endpoint: 'api.example.com',
  status: apiResponse.status,
  success: apiResponse.ok
})
// Business metrics
performanceService.recordMetric('user_action', 1, {
  action: 'comment_created',
  userId: req.user.id,
  timestamp: new Date().toISOString()
})
```

## Webhooks

### Overview

The SDK supports sending webhooks to multiple endpoints for important events. Webhook URLs come from the **peer JWT** claim `rodit_webhookurl` (from that peer’s RODiT `webhook_url` metadata).

**Key Features:**
- **Custom Endpoints** - Send webhooks to any endpoint path (e.g., `/hooks/wake`, `/hooks/agent`, `/webhook`)
- **Ed25519 signed** - Payload + timestamp signed; receivers verify via `X-Signature` / signer identity headers
- **Outbound SSRF controls (9.15+)** - Before `fetch`, reject userinfo and private / loopback / link-local / ULA / CGNAT / cloud-metadata hostnames and resolved A/AAAA; enforce peer `rodit_webhookcidr` when set; resolve-once and pin DNS for the request
- **Self-signed TLS (public only)** - `SECURITY_OPTIONS.WEBHOOK_TLS_SKIP_VERIFY=true` still allowed for **public** destinations

Peer RODiT metadata:

```json
{
  "webhook_url": "hooks.example.com:7443",
  "webhook_cidr": "0.0.0.0/0"
}
```

- `webhook_url` — `host` or `host:port` (scheme optional), optionally with a path. If **no path** is present, the SDK appends `endpoint` (e.g. `https://hooks.example.com:7443/hooks/wake`). If a path is already present (e.g. `…:7443/hooks/agent`), that path is used as-is and nothing is appended.
- `webhook_cidr` — allowlist for the **resolved** destination IP (`0.0.0.0/0` / empty = any public IP still subject to the SSRF blocklist)

Outbound rejection codes (returned as `{ isValid: false, error: { code, message, requestId } }`):

| Code | Meaning |
|------|---------|
| `WEBHOOK_URL_MISSING` | No `rodit_webhookurl` on `req.user` |
| `WEBHOOK_URL_INVALID` | Bad URL / userinfo / scheme |
| `WEBHOOK_URL_BLOCKED` | Private, loopback, or metadata target |
| `WEBHOOK_URL_UNRESOLVABLE` | DNS lookup failed |
| `WEBHOOK_CIDR_DENIED` | Resolved IP outside peer `webhook_cidr` |

### Sending Webhooks to Default Endpoint

Send webhooks to the default `/webhook` endpoint:

```javascript
// Get webhook handler from client
const roditClient = req.app.locals.roditClient
// Send webhook for an event
const webhookPayload = {
  event: 'comment_created',
  data: {
    id: comment.id,
    author: comment.author,
    timestamp: new Date().toISOString()
  },
isError: false
}
try {
  const result = await roditClient.sendWebhook(webhookPayload, req)
  if (result.success) {
    logger.info('Webhook sent successfully', {
      component: 'CRUDA',
      event: webhookPayload.event,
      requestId: req.requestId
    })
}
} catch (error) {
// Webhook failures don't crash the application
logger.warn('Webhook delivery failed', {
  component: 'CRUDA',
  event: webhookPayload.event,
  error: error.message,
  requestId: req.requestId
})
}
```

### Sending Webhooks to Custom Endpoints

Send webhooks to specific endpoints like `/hooks/wake` or `/hooks/agent`:

```javascript
const roditClient = req.app.locals.roditClient
const webhookPayload = {
  event: 'heartbeat_request',
  data: {
    timestamp: new Date().toISOString(),
    source: '/api/testhola'
  }
}
// Send to /hooks/wake endpoint (trigger immediate heartbeat)
await roditClient.sendWebhookToEndpoint(webhookPayload, '/hooks/wake', req)
// Send to /hooks/agent endpoint (run isolated agent task)
await roditClient.sendWebhookToEndpoint(webhookPayload, '/hooks/agent', req)
// Send to custom endpoint
await roditClient.sendWebhookToEndpoint(webhookPayload, '/hooks/custom', req)
```

### Convenience Methods for Common Endpoints

```javascript
const roditClient = req.app.locals.roditClient
const payload = {
  event: 'test_event',
  data: { timestamp: new Date().toISOString() }
}
// Send to /hooks/wake (heartbeat confirmation)
await roditClient.sendWakeHook(payload, req)
// Send to /hooks/agent (agent task confirmation)
await roditClient.sendAgentHook(payload, req)
```

### Webhook Endpoint Purposes

| Endpoint | Purpose | Use Case |
|----------|---------|----------|
| `/webhook` | Default webhook endpoint | General event notifications |
| `/hooks/wake` | Trigger immediate heartbeat | Enqueue system event for main session |
| `/hooks/agent` | Run isolated agent task | Execute background tasks with optional reply to messaging channels |

### Webhook Send Failure Outcomes (10.1.3+)

A failed send returns `{ isValid: false, error: { ... } }` whose fields tell you
**which side broke** — no more parsing `"fetch failed"` strings:

| Peer state | Result |
|---|---|
| Peer unreachable (DNS, refused, timeout, TLS) | `code: "WEBHOOK_SEND_ERROR"` + `causeCode` / `causeMessage` from the undici cause (`ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, `ERR_TLS_*`, …) |
| Peer reachable, answered non-2xx | `code: "WEBHOOK_PEER_HTTP_ERROR"` + `peerStatus` / `peerStatusText` (the peer's real HTTP status) |
| Delivered and accepted | `isValid: true` |

```javascript
const result = await roditClient.sendWakeHook(payload, req)
if (!result.isValid) {
  if (result.error.peerStatus) {
    // Peer answered — e.g. 401 signature rejected, 404 wrong path
    console.error(`peer responded ${result.error.peerStatus}`)
  } else if (result.error.causeCode) {
    // No connection — e.g. 'ENETUNREACH' means this host has no route out
    console.error(`transport failed: ${result.error.causeCode}`)
  }
}
```

### Webhook Error Handling

```javascript
// Graceful webhook handling in CRUDA operations
const logAndSendWebhook = async (payload, req = null) => {
  try {
    const roditClient = req?.app?.locals?.roditClient
    if (!roditClient) {
      logger.warn('RoditClient not available, skipping webhook', {
        component: 'CRUDA',
        event: payload?.event
      })
    { success: false, error: 'RoditClient not available' }
  }
await roditClient.sendWebhook(payload, req)
} catch (error) {
// Log but don't throw - webhook failures shouldn't crash the app
logger.error('Webhook delivery failed', {
  component: 'CRUDA',
  event: payload?.event,
  error: error.message
})
{ success: false, error: error.message }
}
}
```

### Development/Testing Webhooks

The `/api/testhola` endpoint sends test webhooks in development mode (`NODE_ENV === 'development'`):

```json
{
  "event": "testhola_validation_success",
  "data": {
    "peerTokenId": "bcdfhjkmnpqr",
    "serverTokenId": "bcdfhjkmnpqr",
    "recipient": "MUNDO",
    "timestamp": "2026-04-24T14:30:00.000Z",
    "endpoint": "/api/testhola"
  }
}
```

**Use Case:** Test webhook delivery and signature validation during development without needing a main deployment.

## Advanced Usage

### Route Module Pattern

Create reusable route modules that access the shared RoditClient:

```javascript
// routes/protected.js
const express = require('express')
const { logger } = require('@rodit/rodit-auth-be')
const router = express.Router()
// Middleware that uses the shared client
const authenticate = (req, res, next) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
client.authenticate(req, res, next)
}
const authorize = (req, res, next) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
client.authorize(req, res, next)
}
// Protected route with full authentication and authorization
router.get('/data', authenticate, authorize, async (req, res) => {
  const startTime = Date.now()
  try {
    // Your business logic here
    const data = await processUserData(req.user.id)
    logger.infoWithContext('Data retrieved successfully', {
      component: 'ProtectedRoutes',
      method: 'getData',
      userId: req.user.id,
      requestId: req.requestId,
      duration: Date.now() - startTime
    })
  res.json({ data, requestId: req.requestId })
} catch (error) {
logger.errorWithContext('Failed to retrieve data', {
  component: 'ProtectedRoutes',
  method: 'getData',
  userId: req.user.id,
  requestId: req.requestId,
  duration: Date.now() - startTime,
  error: error.message
}, error)
res.status(500).json({
  error: 'Internal server error',
  requestId: req.requestId
})
}
})
module.exports = router
```

### Portal Authentication (Server-to-Server)

For server-to-server authentication (e.g., minting client tokens):

```javascript
// routes/signclient.js
const router = express.Router()
router.post('/signclient', authenticate, authorize, async (req, res) => {
  const { tobesignedValues, mintingfee, mintingfeeaccount } = req.body
  const client = req.app.locals.roditClient
  const logger = client.getLogger()
  try {
    // Validate requested permissions against server's permissions
    const configObject = await client.getConfigOwnRodit()
    const serverPermissions = JSON.parse(
    configObject.own_rodit.metadata.permissioned_routes || '{}'
    )
    const requestedPermissions = JSON.parse(
    tobesignedValues.permissioned_routes || '{}'
    )
    // Validate that all requested routes exist in server config
    // (Implementation details in actual code)
    // Authenticate to portal and mint client token
    const port = configObject.port || 8443
    const result = await client.login_portal(configObject, port)
    if (result.error) {
      res.status(500).json({
        error: 'Portal authentication failed',
        details: result.message,
        requestId: req.requestId
      })
  }
// Sign the client token via portal
const signedToken = await signPortalRodit(
port,
tobesignedValues,
mintingfee,
mintingfeeaccount,
client
)
res.json({
  signedToken,
  requestId: req.requestId
})
} catch (error) {
logger.errorWithContext('Client token minting failed', {
  component: 'SignClient',
  requestId: req.requestId,
  error: error.message
}, error)
res.status(500).json({
  error: 'Token minting failed',
  requestId: req.requestId
})
}
})
module.exports = router
```

### SignPortal URL Configuration

#### Overview

When performing server-to-server authentication with SignPortal (e.g., minting client tokens), the SDK automatically constructs the SignPortal URL from the `serviceprovider_id` field in your RODiT token metadata.

#### Smart Contract Name Format

The SignPortal URL is derived from the smart contract component (`sc=`) in your `serviceprovider_id`. The SDK supports two formats:

**Standard Format (3+ components):**
```
sc=<number>-<domain>-<tld>.near
```

Example:
```
serviceprovider_id: "bc=near.org;sc=10975-discernible-org.near;id=..."
```

Parsing:
- Split by `.`: `["10975-discernible-org", "near"]`
- Take first part: `10975-discernible-org`
- Split by `-`: `["10975", "discernible", "org"]`
- Extract domain: `discernible` (index 1)
- Extract TLD: `org` (index 2)
- **Result**: `https://signportal.discernible.org:8443`

**Alternative Format (2 components):**
```
sc=<domain>-<tld>.near
```

Example:
```
serviceprovider_id: "bc=near.org;sc=roditcorp-com.near;id=..."
```

Parsing:
- Split by `.`: `["roditcorp-com", "near"]`
- Take first part: `roditcorp-com`
- Split by `-`: `["roditcorp", "com"]`
- Extract domain: `roditcorp` (index 0)
- Extract TLD: `com` (index 1)
- **Result**: `https://signportal.roditcorp.com:8443`

#### serviceprovider_id Structure

The complete `serviceprovider_id` format:
```
bc=<blockchain>;sc=<smart-contract>;id=<identifier>[;id=<additional-id>]
```

Components:
- `bc=` - Blockchain identifier (e.g., `near.org`)
- `sc=` - Smart contract name (used to construct SignPortal URL)
- `id=` - One or more identifier components

Example:
```json
{
  "serviceprovider_id": "bc=near.org;sc=roditcorp-com.near;id=01K8QECHMKFVNWQ54PJ2W2GMA7;id=01K8QECHMM1214VMDHSH7JM6H8"
}
```

#### URL Construction Method

The SDK uses `roditClient.getPortalUrl(serviceProviderId, port)` to construct the SignPortal URL:

```javascript
const client = req.app.locals.roditClient
const configObject = await client.getConfigOwnRodit()
const serviceProviderId = configObject.own_rodit.metadata.serviceprovider_id
const portalPort = 8443
// Automatically constructs: https://signportal.<domain>.<tld>:8443
const portalUrl = client.getPortalUrl(serviceProviderId, portalPort)
```

#### Troubleshooting

**Error: "Failed to parse URL from " (empty string)**
- **Cause**: `serviceprovider_id` is empty or undefined in your RODiT configuration
- **Solution**: Verify your RODiT token has a valid `serviceprovider_id` field
- **Check**: Run `./infra/roditwallet.sh <private-key> <token-id>` to view token metadata

**Error: "Invalid serviceprovider_id format: missing sc= component"**
- **Cause**: The `serviceprovider_id` doesn't contain an `sc=` component
- **Solution**: Ensure your token includes the smart contract identifier
- **Format**: `bc=near.org;sc=<contract-name>.near;id=...`

**Error: "Invalid domain format in smart contract"**
- **Cause**: Smart contract name has fewer than 2 components when split by `-`
- **Solution**: Use format `<domain>-<tld>` or `<number>-<domain>-<tld>`
- **Valid**: `roditcorp-com.near`, `10975-discernible-org.near`
- **Invalid**: `roditcorp.near`, `mycontract.near`

#### Configuration Verification

To verify your SignPortal URL configuration:

```javascript
const client = req.app.locals.roditClient
const logger = client.getLogger()
try {
  const configObject = await client.getConfigOwnRodit()
  const serviceProviderId = configObject.own_rodit.metadata.serviceprovider_id
  logger.info('RODiT Configuration', {
    component: 'SignPortal',
    serviceProviderId,
    hasServiceProviderId: !!serviceProviderId
  })
if (serviceProviderId) {
  const portalUrl = client.getPortalUrl(serviceProviderId, 8443)
  logger.info('SignPortal URL constructed', {
    component: 'SignPortal',
    portalUrl
  })
}
} catch (error) {
logger.error('SignPortal URL construction failed', {
  component: 'SignPortal',
  error: error.message
})
}
```

### CRUDA Operations Example

Complete CRUD implementation with authentication, authorization, webhooks, and performance tracking:

```javascript
// protected/cruda.js
const express = require('express')
const router = express.Router()
const { RoditClient } = require('@rodit/rodit-auth-be')
const sqlite3 = require('sqlite3')
const { open } = require('sqlite')
const { ulid } = require('ulid')
const sdkClient = new RoditClient()
const logger = sdkClient.getLogger()
let db
// Initialize database
const initializeDatabase = async () => {
  const db = await open({
    filename: '/app/data/database.sqlite',
    driver: sqlite3.Database
  })
await db.run(`CREATE TABLE IF NOT EXISTS comments (
id INTEGER PRIMARY KEY AUTOINCREMENT,
comment TEXT NOT NULL,
author TEXT,
created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`)
}
// Webhook helper
const logAndSendWebhook = async (payload, req) => {
  try {
    const roditClient = req?.app?.locals?.roditClient
    if (!roditClient) return { success: false }
    await roditClient.send_webhook(payload, req)
  } catch (error) {
  logger.error('Webhook failed', { error: error.message })
  { success: false, error: error.message }
}
}
// CREATE
router.post('/create', async (req, res) => {
  const { comment, author } = req.body
  const requestId = req.requestId || ulid()
  try {
    const result = await db.run(
    'INSERT INTO comments (comment, author) VALUES (?, ?)',
    [comment, author || req.user.roditId]
    )
    // Send webhook
    await logAndSendWebhook({
      event: 'comment_created',
      data: { id: result.lastID, comment, author },
      isError: false
    }, req)
  res.json({ id: result.lastID, requestId })
} catch (error) {
logger.errorWithContext('Create failed', {
  component: 'CRUDA',
  error: error.message,
  requestId
}, error)
res.status(500).json({ error: 'Create failed', requestId })
}
})
// LIST
router.post('/list', async (req, res) => {
  try {
    const records = await db.all(
    'SELECT * FROM comments ORDER BY created_at DESC'
    )
    res.json({ records, requestId: req.requestId })
  } catch (error) {
  res.status(500).json({ error: 'List failed', requestId: req.requestId })
}
})
// READ
router.post('/read', async (req, res) => {
  const { id } = req.body
  try {
    const record = await db.get('SELECT * FROM comments WHERE id = ?', [id])
    if (!record) {
      res.status(404).json({ error: 'Not found', requestId: req.requestId })
    }
  res.json({ record, requestId: req.requestId })
} catch (error) {
res.status(500).json({ error: 'Read failed', requestId: req.requestId })
}
})
// UPDATE
router.post('/update', async (req, res) => {
  const { id, comment } = req.body
  try {
    await db.run(
    'UPDATE comments SET comment = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [comment, id]
    )
    await logAndSendWebhook({
      event: 'comment_updated',
      data: { id, comment },
      isError: false
    }, req)
  res.json({ success: true, requestId: req.requestId })
} catch (error) {
res.status(500).json({ error: 'Update failed', requestId: req.requestId })
}
})
// DELETE
router.post('/destroy', async (req, res) => {
  const { id } = req.body
  try {
    await db.run('DELETE FROM comments WHERE id = ?', [id])
    await logAndSendWebhook({
      event: 'comment_deleted',
      data: { id },
      isError: false
    }, req)
  res.json({ success: true, requestId: req.requestId })
} catch (error) {
res.status(500).json({ error: 'Delete failed', requestId: req.requestId })
}
})
// Export initialization function
module.exports = router
module.exports.initializeDatabase = initializeDatabase
```

## API Reference

### RoditClient Class

The main client class for all RODiT operations.

#### Static Methods

##### RoditClient.create(role)

Create and initialize a RODiT client in one step.

```javascript
const client = await RoditClient.create('server');  // For server applications
const client = await RoditClient.create('client');  // For client applications
const client = await RoditClient.create('portal');  // For portal authentication
```

**Parameters:**
- `role` (string): Client role - `'server'`, `'client'`, or `'portal'`

**Returns:** `Promise<RoditClient>` - Fully initialized client instance

**Throws:** Error if initialization fails (e.g., missing credentials, Vault connection failure)

> **11.1.0 — missing own RODiT is no longer fatal at creation:** when no RODiT token is found on-chain for the implicit account, `create()` still succeeds with a minimal/partial configuration (signroot works without an initial RODiT). The condition is logged at **error** level (`No RODiT instances found for implicit account`) with an `own_rodit_not_found_total` metric, and the stored config is marked `configLevel: "partial"`. Check `hasOwnRodit()` at startup to decide whether that is fatal for your deployment.

#### Instance Methods

##### authenticate(req, res, next)

Express middleware for authenticating API requests. Validates JWT tokens and populates `req.user`.

```javascript
const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
app.use('/api/protected', authenticate, handler)
```

**Validates:**
- JWT signature
- JWT expiration
- Session exists and is active
- Token not invalidated
- Canonical JWT base64url encoding (header/payload/signature)

**Populates:** `req.user` with decoded JWT claims

##### authenticateForLogout(req, res, next)

Express middleware for logout routes. It validates signature and claims like normal auth, but allows
signature-valid expired JWT tokens so sessions can still be closed safely.

```javascript
const authenticateLogout = (req, res, next) => roditClient.authenticateForLogout(req, res, next)
app.post('/api/logout', authenticateLogout, (req, res) => roditClient.logout_client(req, res))
```

**Use case:** clean logout when token is expired but cryptographically valid.

##### authorize(req, res, next)

Express middleware for validating route permissions. Must be used after `authenticate`.

```javascript
const authorize = (req, res, next) => roditClient.authorize(req, res, next)
app.use('/api/admin', authenticate, authorize, handler)
```

**Validates:** User has permission for the requested route and HTTP method

##### login_client(req, res)

Handle Express login requests from clients. Validates RODiT credentials and issues JWT token.

```javascript
app.post('/api/login', (req, res) => roditClient.login_client(req, res))
```

**Request Body:** `accountid` or `roditid` (exactly one non-empty), exactly one of `timestamp` or `timestamp_iso`, `base64url_signature` (or `roditid_base64url_signature`), and the **mandatory** `nonce` from the same challenge (missing → `400 LOGIN_NONCE_REQUIRED` since 11.0.0).

**On success:**
- Sets `req.authenticatedRoditId` to the **verified** peer token id (`peer_rodit.token_id`) — do not use `req.body.roditid` for app hooks
- JSON body includes the same value as `roditid` (in addition to `jwt_token` / `requestId`)
- Creates a server session keyed by that peer id; issues JWT (`New-Token` header + body)

**Response:**
```javascript
{
  jwt_token: '<jwt-token>',
  requestId: '01HQXYZ...',
  roditid: '<verified-peer-token-id>'
}
```

`login_client` accepts `accountid` or `roditid`. `login_client_withnep413` returns the same success shape (`jwt_token`, `requestId`, `roditid`) and also sets `req.authenticatedRoditId`.

Programmatic webhook verification: `authenticate_webhook(payload, signatureHex, timestamp, senderPublicKeyBase64url)`. It uses Ed25519 over `payload + timestamp`.

##### logout_client(req, res)

Handle Express logout requests. Closes session and invalidates JWT token.

```javascript
const authenticateLogout = (req, res, next) => roditClient.authenticateForLogout(req, res, next)
app.post('/api/logout', authenticateLogout, (req, res) => {
  roditClient.logout_client(req, res)
})
```

**Response:**
```javascript
{
  message: 'Logout successful',
  sessionClosed: true,
  sessionStatus: '<status>',
  jwt_tokenInvalidated: true,
  requestId: '01HQXYZ...'
}
```

##### login_portal(configObject, port)

Authenticate to a RODiT portal. Same login body as `login_server` / `login_client`. When `timestamp` and `nonce` are omitted, the client fetches the portal `GET /api/login/timestamp` challenge (`createLoginTimestampChallenge`).

```javascript
const configObject = await roditClient.getConfigOwnRodit()
const result = await roditClient.login_portal(configObject, 8443)
```

**Returns:** `Promise<Object>` - Portal authentication result

##### login_server(options)

Authenticate to a peer API (home or federated). Signs **`roditid`** or **`accountid`** + canonical `timestamp_iso` and POSTs the login body expected by the peer's `login_client`.

**Options:**

| Option | Description |
|--------|-------------|
| `apiEndpoint` | Federated (or override) API base URL. Defaults to own `subjectuniqueidentifier_url`. MITM-checked via JWT `rodit_subjectuniqueidentifier_url` when it differs from client home. |
| `loginPath` | HTTP path (default `/api/login`) |
| `timestamp` | Unix seconds; if omitted, fetched from peer `GET /api/login/timestamp` |
| `accountId` | NEAR account when signing without `own_rodit.token_id` |
| `timestampPath` | Timestamp path (default `/api/login/timestamp`) |

```javascript
// Same-API (home)
const home = await roditClient.login_server();

// Federated login into a sibling API in the same family
const fed = await roditClient.login_server({
  apiEndpoint: 'https://api-b.example.com',
  loginPath: '/api/login', // optional
});
```

**Returns:** `Promise<Object>` — on success via `RoditClient.login_server`: `{ success: true, jwt_token, sessionId }`. On MITM / federated failure: `{ error, errorCode, failureReason, requestId }` (`FEDERATED_ISSUER_MISSING` / `FEDERATED_ISSUER_MISMATCH`).

##### logout_server()

Logout from the server-to-server session. POSTs `Authorization: Bearer` to the peer `POST /api/logout` handled by `logout_client`. After a federated `login_server({ apiEndpoint })`, logout targets that same API.

```javascript
const result = await roditClient.logout_server()
```

**Returns:** `Promise<Object>` - Logout result with session closure status

##### getConfigOwnRodit()

Get the complete RODiT configuration including token metadata.

```javascript
const configObject = await roditClient.getConfigOwnRodit()
const metadata = configObject.own_rodit.metadata
const tokenId = configObject.own_rodit.token_id
```

**Returns:** `Promise<Object>` - Complete RODiT configuration

**Structure:**
```javascript
{
  own_rodit: {
    token_id: string,
    metadata: {
      jwt_duration: number,
      max_requests: string,
      maxrq_window: string,
      permissioned_routes: string,  // JSON string
      subjectuniqueidentifier_url: string,
      webhook_url: string,
      // ... other metadata fields
    }
},
port: number
}
```

##### isOperationPermitted(method, path)

Local pre-check against this client's permission matrix, used by `request()` before the outbound call. Returns `false` only for an explicit match whose value does not start with `+`. A missing matrix or an unlisted path returns `true`. Incoming HTTP authorization is `authenticate` then `authorize`.

Keys containing `*` are full-path globs. Each `*` matches any sequence; other characters are literal.

```javascript
const hasPermission = roditClient.isOperationPermitted('POST', '/api/admin/users')
if (!hasPermission) {
  res.status(403).json({ error: 'Forbidden' })
}
```

**Parameters:**
- `method` (string): HTTP method
- `path` (string): API path

**Returns:** `boolean`

##### getStateManager()

Get the authentication state manager.

```javascript
const stateManager = roditClient.getStateManager()
```

**Returns:** `AuthStateManager` instance

##### getRoditManager()

Get the RODiT manager for credential operations.

```javascript
const roditManager = roditClient.getRoditManager()
const credentials = await roditManager.getCredentials('server')
```

**Returns:** `RoditManager` instance

##### hasOwnRodit()

**Since 11.1.0.** Check whether a real own RODiT token was found on-chain for the implicit account.

Returns `false` when initialization fell back to the minimal/partial configuration (no RODiT found, or the config is not loaded at all). Host APIs call this at startup to decide whether a missing RODiT is fatal for their deployment (log the error and exit) or acceptable (signroot-only operation).

```javascript
const client = await RoditClient.create('server')
if (!(await client.hasOwnRodit())) {
  logger.error('No own RODiT found for implicit account — exiting')
  process.exit(1)
}
```

**Returns:** `Promise<boolean>` — `true` only when `own_rodit.token_id` is a non-empty string

##### getSessionManager()

Get the session manager.

```javascript
const sessionManager = roditClient.getSessionManager()
const activeCount = await sessionManager.getActiveSessionCount()
```

**Returns:** `SessionManager` instance

##### getLogger()

Get the logger instance.

```javascript
const logger = roditClient.getLogger()
logger.info('Message', { component: 'MyComponent' })
```

**Returns:** `Logger` instance

##### getLoggingMiddleware()

Get the logging middleware.

```javascript
const loggingmw = roditClient.getLoggingMiddleware()
app.use(loggingmw)
```

**Returns:** Express middleware function

##### getRateLimitMiddleware()

Get the rate limiting middleware factory.

```javascript
const ratelimitmw = roditClient.getRateLimitMiddleware()
const limiter = ratelimitmw(100, 900);  // 100 requests per 15 minutes
app.use(limiter)
```

**Parameters:**
- `maxRequests` (number): Maximum requests allowed
- `windowSeconds` (number): Time window in seconds

**Returns:** Express middleware function

##### getClaimRateLimitMiddleware()

Get the middleware factory that enforces per-route limits from
`req.rateLimit` (populated by `validatepermissions` / `authorize`).

Place **after** authentication and permission validation. Skips when
`req.rateLimit` is missing or `unlimited: true`. Default window is
`req.rateLimit.timeWindow` seconds (60). Optional `{ store }` Map-like
override for multi-instance deployments.

```javascript
const enforceRateLimitFromClaims = roditClient.getClaimRateLimitMiddleware()
app.use('/api', authenticate, authorize, enforceRateLimitFromClaims())
```

**Returns:** Middleware factory `(options?) => Express middleware`

##### getPerformanceService()

Get the performance tracking service.

```javascript
const performanceService = roditClient.getPerformanceService()
performanceService.recordRequest(req)
performanceService.recordMetric('operation_duration', 150, { operation: 'db_query' })
```

**Returns:** `PerformanceService` instance

##### getConfig()

Get the configuration service.

```javascript
const config = roditClient.getConfig()
const dbPath = config.get('API_DEFAULT_OPTIONS.DB_PATH')
```

**Returns:** `Config` instance

##### getWebhookHandler()

Get the webhook handler.

```javascript
const webhookHandler = roditClient.getWebhookHandler()
```

**Returns:** `WebhookHandler` instance

##### send_webhook(payload, req)

Send a webhook notification to the peer URL in `req.user.rodit_webhookurl`.

`rodit_webhookurl` is typically a base (`host` or `host:port`). When it has
no path, the SDK appends `options.endpoint` (default `/webhook`). When a path
is already present, that path is used as-is (endpoint is not appended).

Outbound delivery rejects private / loopback / metadata destinations (and
resolved addresses), enforces peer JWT `rodit_webhookcidr` when set, and pins
DNS for the request. `SECURITY_OPTIONS.WEBHOOK_TLS_SKIP_VERIFY` still applies
to **public** self-signed endpoints only.

```javascript
const result = await roditClient.send_webhook({
  event: 'user_action',
  data: { userId: '123', action: 'login' },
  isError: false
}, req)

if (!result.isValid) {
  // e.g. WEBHOOK_URL_BLOCKED, WEBHOOK_CIDR_DENIED, WEBHOOK_SEND_ERROR
  logger.warn('Webhook not delivered', result.error)
}
```

Aliases: `sendWebhook(payload, req)`, `sendWebhookToEndpoint(payload, endpoint, req)`.

**Parameters:**
- `payload` (Object): Webhook payload
  - `event` (string): Event name
  - `data` (Object): Event data
  - `isError` (boolean): Whether this is an error event
- `req` (Object): Express request with authenticated `req.user` (peer JWT claims)

**Returns:** `Promise<Object>` — success `{ isValid: true, message, requestId, duration }` or `{ isValid: false, error: { code, message, requestId } }`

### Exported Components

The SDK exports these components for direct use:

```javascript
const {
  RoditClient,           // Main client class
  logger,                // Logger instance (createLogContext, *WithContext)
  stateManager,          // Authentication state manager
  roditManager,          // RODiT credential manager
  sessionManager,        // Session manager instance
  blockchainService,     // Blockchain operations (includes fetchNearRpc)
  utils,                 // Utility functions
  config,                // Configuration service (FALLBACK_DEFAULTS, get, validate)
  performanceService,    // Performance tracking
  authenticate_apicall,  // Authentication middleware
  authenticate_logout,   // Logout authentication middleware (expired-token tolerant)
  login_client,          // Login handler
  logout_client,         // Logout handler
  refresh_client,        // Host-mounted POST /api/refresh; SDK clients use New-Token
  login_client_withnep413, // NEP-413 login
  login_portal,          // Portal authentication
  login_server,          // Outbound peer login
  logout_server,         // Server logout
  createLoginTimestampChallenge, // { timestamp, timestamp_iso, nonce } for GET /api/login/timestamp
  validate_jwt_token_be, // JWT validation
  generate_jwt_token,    // JWT generation
  parseRoditJwtDurationSeconds, // Parse metadata.jwt_duration with SDK fallback
  resolveSessionExpirationUnix, // Session expiration policy (ttl/not_after/jwt_duration)
  resolveCredentialExpirationUnix, // Access credential exp capped by session end
  normalizeUrlWithoutPort,     // URL compare helper (strip port)
  isNonEmptyUrlClaim,          // federated claim present & non-empty
  isFederatedRoditLogin,       // peer vs own subject URL differs
  validateFederatedLoginTarget, // client MITM check after JWT crypto
  validatepermissions,   // Permission middleware
  webhookHandler,        // Webhook handler
  authenticate_webhook,  // Programmatic webhook signature/timestamp verification
  createWebhookHandler,  // Top-level alias of webhookHandler.createWebhookHandler
  processWebhookEvent,   // Top-level alias of webhookHandler.processWebhookEvent
  WebhookEventHandlerFactory, // Top-level alias of webhookHandler.WebhookEventHandlerFactory
  versioningMiddleware,  // API versioning
  loggingmw,             // Logging middleware
  ratelimitmw,           // Rate limiting middleware
  enforceRateLimitFromClaims, // Consumes req.rateLimit from validatepermissions
  versionManager,        // Version manager
  VersionManager,        // Version manager class
  NearRpcError,          // NEAR RPC failure (HTTP / credits)
  nearorg_rpc_timestamp, // Blockchain RPC timestamp
  api_fetchpublickeybytes, // Historic Passport key via GET /api/publickey/rodit_token
  healthCheckRPC,        // Probe one RPC URL with deadline
  resolveHealthyNearRpcUrl, // Primary then one alternate health probe
  fetchWithRetry,        // Compat: deadline + one alternate (not multi-retry)
  setExpressSessionStore,      // Inject express-session Store before RoditClient.create
  configureStorageFromConfig,  // Apply SESSION_STORAGE_TYPE from config
  sendError,
  buildErrorResponse,
  errorResponse,
  validateConfig,        // alias of config.validate
  extractWebhookSignerKey,
  extractWebhookSessionId,
  services               // { logger, sendError, buildErrorResponse, errorResponse, utils, config, performanceService }
} = require('@rodit/rodit-auth-be')
```

### RODiT Token Metadata Fields

When you call `roditClient.getConfigOwnRodit()`, you get access to these metadata fields:

| Field | Type | Description |
|-------|------|-------------|
| `token_id` | string | Unique RODiT token identifier |
| `allowed_cidr` | string | Permitted IP address ranges (CIDR format) |
| `allowed_iso3166list` | string | Geographic restrictions (JSON string) |
| `jwt_duration` | number | Access JWT credential lifetime in seconds (renewed until `session_exp`; does not set server session length when `SESSION_TTL_SECONDS` is configured) |
| `max_requests` | string | Rate limit - maximum requests per window |
| `maxrq_window` | string | Rate limit - time window in seconds |
| `not_before` | string | Token validity start date (ISO format) |
| `not_after` | string | Token validity end date (ISO format) |
| `openapijson_url` | string | OpenAPI specification URL |
| `permissioned_routes` | string | Allowed API routes and methods (JSON string) |
| `serviceprovider_id` | string | Blockchain contract and service provider info |
| `serviceprovider_signature` | string | Cryptographic signature for verification |
| `subjectuniqueidentifier_url` | string | Primary API service endpoint |
| `userselected_dn` | string | User-selected display name |
| `webhook_cidr` | string | Allowlist CIDR(s) for outbound webhook resolved IPs (`0.0.0.0/0` = any public IP; private ranges are still blocked by SSRF controls) |
| `webhook_url` | string | Peer webhook host (`host` or `host:port`, optional path). Used as `rodit_webhookurl` in issued JWTs; the SDK appends the endpoint only when no path is present |

## Best Practices

### 1. Single Client Initialization

Always initialize the RoditClient once in your main application file:

```javascript
// ✅ Good - Single initialization
async function startServer() {
  const roditClient = await RoditClient.create('server')
  app.locals.roditClient = roditClient
  // Mount protected routes AFTER client initialization
  const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
  const authorize = (req, res, next) => roditClient.authorize(req, res, next)
  app.use('/api/echo', authenticate, echoRoutes)
  app.use('/api/cruda', authenticate, authorize, crudaRoutes)
  // ... rest of server setup
}
// ❌ Bad - Multiple initializations
app.get('/route1', async (req, res) => {
  const client = await RoditClient.create('server'); // Don't do this
})
```

### 2. Use App.locals for Shared Access

Store the client in `app.locals` for access across all routes:

```javascript
// ✅ Good - Shared instance via app.locals
const router = express.Router()
router.get('/data', (req, res) => {
  const client = req.app.locals.roditClient
  const logger = client.getLogger()
  logger.info('Processing request', {
    component: 'DataRoute',
    userId: req.user?.id,
    requestId: req.requestId
  })
res.json({ data: 'example' })
})
// ❌ Bad - Creating new instances in routes
const { RoditClient } = require('@rodit/rodit-auth-be')
const client = new RoditClient(); // Don't do this in routes
```

### 3. Proper Error Handling

Always wrap SDK operations in try-catch blocks and include request context:

```javascript
// ✅ Good - Comprehensive error handling
app.get('/api/data', authenticate, async (req, res) => {
  const startTime = Date.now()
  const client = req.app.locals.roditClient
  const logger = client.getLogger()
  try {
    const data = await processData(req.user.id)
    logger.infoWithContext('Request successful', {
      component: 'API',
      method: 'getData',
      userId: req.user.id,
      requestId: req.requestId,
      duration: Date.now() - startTime
    })
  res.json({ data, requestId: req.requestId })
} catch (error) {
logger.errorWithContext('Request failed', {
  component: 'API',
  method: 'getData',
  userId: req.user.id,
  requestId: req.requestId,
  duration: Date.now() - startTime,
  error: error.message
}, error)
res.status(500).json({
  error: 'Internal server error',
  requestId: req.requestId
})
}
})
```

### 4. Structured Logging

Use consistent logging patterns with context:

```javascript
// ✅ Good - Structured logging with context
const logger = req.app.locals.roditClient.getLogger()
logger.infoWithContext('User action completed', {
  component: 'UserService',
  action: 'updateProfile',
  userId: user.id,
  requestId: req.requestId,
  duration: Date.now() - startTime,
  changes: Object.keys(updates)
})
// For errors, pass the error object
logger.errorWithContext('Operation failed', {
  component: 'UserService',
  action: 'updateProfile',
  userId: user.id,
  requestId: req.requestId,
  error: error.message
}, error)
// ❌ Bad - Unstructured logging
console.log('User updated profile'); // Don't do this
```

### 5. Environment-Specific Configuration

Use environment variables for sensitive and environment-specific values:

```javascript
// ✅ Good - Environment-aware configuration
const config = roditClient.getConfig()
const logLevel = config.get('LOG_LEVEL', 'info')
const isMainDeploy = ['info', 'warn', 'error'].includes(logLevel)
// Main should use vault credentials
if (isMainDeploy && process.env.RODIT_NEAR_CREDENTIALS_SOURCE !== 'vault') {
  logger.warn('Main environment should use vault credentials', {
    component: 'Configuration',
    environment: 'main',
    credentialsSource: process.env.RODIT_NEAR_CREDENTIALS_SOURCE || 'not-set'
  })
}
// Configure session storage before initializing client
if (isMainDeploy) {
  const SQLiteStore = require('connect-sqlite3')(require('express-session'))
  const sessionStore = new SQLiteStore({
    db: 'sessions.db',
    dir: config.get('API_DEFAULT_OPTIONS.DB_PATH', './data')
  })
setExpressSessionStore(sessionStore)
}
```

### 6. Graceful Shutdown

Implement proper shutdown handling:

```javascript
// ✅ Good - Graceful shutdown
const shutdown = async (signal) => {
  const logger = roditClient.getLogger()
  logger.info('Shutting down gracefully', {
    component: 'AppLifecycle',
    signal: signal || 'unknown',
    time: new Date().toISOString()
  })
if (server) {
  server.close(async () => {
    logger.info('HTTP server closed')
    // Close database connections
    if (db && typeof db.close === 'function') {
      await db.close()
      logger.info('Database connections closed')
    }
  // Close session store
  if (sessionStore && typeof sessionStore.close === 'function') {
    await new Promise((resolve) => sessionStore.close(resolve))
    logger.info('Session store closed')
  }
process.exit(0)
})
// Force shutdown after timeout
setTimeout(() => {
  logger.error('Forced shutdown after timeout')
  process.exit(1)
}, 10000)
}
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
```

### 7. Request Context and Performance Tracking

Always include request context and track performance:

```javascript
// ✅ Good - Request context and performance tracking
app.use((req, res, next) => {
  req.requestId = req.headers['x-request-id'] || ulid()
  req.startTime = Date.now()
  next()
})
// Performance monitoring
app.use((req, res, next) => {
  const performanceService = roditClient.getPerformanceService()
  if (performanceService) {
    performanceService.recordRequest(req)
  }
res.on('finish', () => {
  const duration = Date.now() - req.startTime
  if (performanceService) {
    performanceService.recordMetric('request_duration_ms', duration, {
      method: req.method,
      path: req.path,
      status: res.statusCode
    })
  if (res.statusCode >= 400) {
    performanceService.recordMetric('error_count', 1, {
      method: req.method,
      path: req.path,
      status: res.statusCode
    })
}
}
})
next()
})
```

### 8. Login Endpoint Protection

**CRITICAL:** Never protect the login endpoint with authentication middleware:

```javascript
// ✅ Good - Login endpoint without authentication
app.post('/api/login', (req, res) => {
  req.logAction = 'login-attempt'
  roditClient.login_client(req, res)
})
// ❌ Bad - Login endpoint with authentication (creates circular dependency)
app.post('/api/login', authenticate, (req, res) => {  // DON'T DO THIS
  roditClient.login_client(req, res)
})
// ✅ Better - Logout endpoint with logout-specific authentication
const authenticateLogout = (req, res, next) => roditClient.authenticateForLogout(req, res, next)
app.post('/api/logout', authenticateLogout, (req, res) => {
  req.logAction = 'logout-attempt'
  roditClient.logout_client(req, res)
})
```

### 9. Route Mounting Order

Mount protected routes AFTER client initialization:

```javascript
// ✅ Good - Correct order
async function startServer() {
  // 1. Configure session storage
  setExpressSessionStore(sessionStore)
  // 2. Initialize client
  const roditClient = await RoditClient.create('server')
  app.locals.roditClient = roditClient
  // 3. Create middleware
  const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
  const authenticateLogout = (req, res, next) => roditClient.authenticateForLogout(req, res, next)
  const authorize = (req, res, next) => roditClient.authorize(req, res, next)
  // 4. Mount public routes
  app.post('/api/login', loginRoute)
  // 5. Mount protected routes
  app.use('/api/echo', authenticate, echoRoutes)
  app.use('/api/cruda', authenticate, authorize, crudaRoutes)
  app.post('/api/logout', authenticateLogout, logoutRoute)
  // 6. Start server
  app.listen(port)
}
// ❌ Bad - Routes mounted before client initialization
app.use('/api/echo', authenticate, echoRoutes);  // authenticate is undefined!
const roditClient = await RoditClient.create('server')
```

## Troubleshooting

### Common Issues

#### 1. Authentication Middleware Errors

**Problem:** `roditClient.authenticate is not a function` or `Cannot read properties of undefined`

**Solution:** Ensure client is initialized and stored in app.locals:
```javascript
// ✅ Correct - Check client availability
const authenticate = (req, res, next) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ error: 'Authentication service unavailable' })
  }
client.authenticate(req, res, next)
}
// ❌ Wrong - Direct access without checking
const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
// This fails if roditClient is not initialized yet
```

#### 2. Configuration Not Found

**Problem:** `Failed to initialize RODiT configuration`

**Solutions:**
```bash
// Check environment variables
echo $RODIT_NEAR_CREDENTIALS_SOURCE  # Should be 'vault' or 'file'
echo $VAULT_ENDPOINT
echo $NEAR_CONTRACT_ID
echo $SERVICE_NAME
// For vault-based credentials
export RODIT_NEAR_CREDENTIALS_SOURCE=vault
export VAULT_ENDPOINT=https://vault.example.com
export VAULT_ROLE_ID=your-role-id
export VAULT_SECRET_ID=your-secret-id
// For file-based credentials (development)
export RODIT_NEAR_CREDENTIALS_SOURCE=file
export NEAR_CREDENTIALS_FILE_PATH=./credentials/rodit-credentials.json
```

**Verify configuration:**
```javascript
const config = roditClient.getConfig()
console.log('NEAR_CONTRACT_ID:', config.get('NEAR_CONTRACT_ID'))
console.log('SERVICE_NAME:', config.get('SERVICE_NAME'))
```

#### 3. Missing App.locals Client

**Problem:** `RoditClient not available in app.locals` or `Cannot read properties of undefined (reading 'roditClient')`

**Solution:** Ensure client is stored during initialization:
```javascript
async function startServer() {
  try {
    // Initialize client
    const roditClient = await RoditClient.create('server')
    // Store in app.locals BEFORE mounting routes
    app.locals.roditClient = roditClient
    // Verify it's stored
    if (!app.locals.roditClient) {
      throw new Error('Failed to store roditClient in app.locals')
    }
  // Now mount routes
  const authenticate = (req, res, next) => roditClient.authenticate(req, res, next)
  app.use('/api/protected', authenticate, protectedRoutes)
  app.listen(port)
} catch (error) {
console.error('Server initialization failed:', error)
process.exit(1)
}
}
```

#### 4. Permission Denied Errors

**Problem:** Routes return 403 Forbidden

**Debug steps:**
```javascript
// Check token permissions
const configObject = await roditClient.getConfigOwnRodit()
const permissionedRoutes = JSON.parse(
configObject.own_rodit.metadata.permissioned_routes || '{}'
)
console.log('Configured permissions:', permissionedRoutes)
// Check specific operation
const hasPermission = roditClient.isOperationPermitted('POST', '/api/cruda/create')
console.log('Has permission:', hasPermission)
// Verify route path matches exactly
console.log('Requested path:', req.path);  // Must match permission key exactly
```

**Common issues:**
- Route path doesn't match permission key exactly (e.g., `/api/cruda/create` vs `/cruda/create`)
- HTTP method not allowed in permission configuration
- Permission format incorrect (should be `"+0"` for all methods)
- Client token has different permissions than server token

#### 5. Session Not Found Errors

**Problem:** `401 Unauthorized - session_not_found`

**Cause:** JWT token contains session ID that doesn't exist in session storage

**Solutions:**
```javascript
// Verify session storage is configured
const sessionManager = roditClient.getSessionManager()
const storageInfo = await sessionManager.getStorageInfo()
console.log('Storage type:', storageInfo.storageType)
console.log('Active sessions:', storageInfo.sessionCount)
// Check if token is invalidated
const isInvalidated = await sessionManager.isTokenInvalidated(jwtToken)
console.log('Token invalidated:', isInvalidated)
// Enumerate sessions via storage for debugging
const allSessions = await sessionManager.storage.getAll()
console.log('Active sessions:', allSessions.filter(s => s.status === 'active').length)
```

**Common causes:**
- Server restarted with in-memory storage (sessions lost)
- Session expired
- Token was invalidated by logout
- Session storage not configured properly

**Solution:** Use persistent storage (SQLite or Redis) for main

#### 6. Logging Issues

**Problem:** Logs not appearing in Loki or console

**Solutions:**
```bash
// Check logging configuration
export LOG_LEVEL=debug  # Enable debug logging
export LOKI_URL=https://loki.example.com:3100
export LOKI_BASIC_AUTH=username:password
```

```javascript
// Test logger directly
const logger = roditClient.getLogger()
logger.info('Test message', { component: 'Test' })
logger.error('Test error', { component: 'Test' })
// Check if Loki transport is configured
const transports = logger.transports
console.log('Logger transports:', transports.map(t => t.name))
```

### Debug Mode

Enable debug logging for troubleshooting:

```bash
export LOG_LEVEL=debug  # Use 'debug' for development troubleshooting
```

This will provide detailed information about:
- Authentication flows and token validation
- Configuration loading from Vault/files
- Permission checks and route matching
- Session creation and validation
- Network requests to portal/blockchain
- Internal SDK operations
- Request/response details

**Example debug output:**
```javascript
const logger = roditClient.getLogger()
// Enable debug logging programmatically
logger.level = 'debug'
// Debug authentication
logger.debug('Authenticating request', {
  component: 'Authentication',
  hasAuthHeader: !!req.headers.authorization,
  path: req.path,
  method: req.method
})
```

### Health Checks

Implement comprehensive health check endpoints:

```javascript
app.get('/health', async (req, res) => {
  try {
    const client = req.app.locals.roditClient
    if (!client) {
      res.status(503).json({
        status: 'error',
        message: 'RoditClient not available'
      })
  }
const configObject = await client.getConfigOwnRodit()
const sessionManager = client.getSessionManager()
const performanceService = client.getPerformanceService()
const health = {
  status: 'healthy',
  timestamp: new Date().toISOString(),
  logLevel: config.get('LOG_LEVEL', 'info'),
  components: {
    roditClient: !!client,
    configuration: !!(configObject && configObject.own_rodit),
    sessionManager: !!sessionManager,
    performanceService: !!performanceService
  },
metrics: {
  activeSessions: await sessionManager.getActiveSessionCount(),
  totalRequests: performanceService.getRequestCount(),
  errorCount: performanceService.getErrorCount()
},
roditToken: {
  tokenId: configObject?.own_rodit?.token_id,
  apiUrl: configObject?.own_rodit?.metadata?.subjectuniqueidentifier_url,
  jwtDuration: configObject?.own_rodit?.metadata?.jwt_duration
}
}
res.json(health)
} catch (error) {
res.status(503).json({
  status: 'error',
  message: error.message,
  timestamp: new Date().toISOString()
})
}
})
// Readiness check (for Kubernetes)
app.get('/ready', async (req, res) => {
  const client = req.app.locals.roditClient
  if (!client) {
    res.status(503).json({ ready: false })
  }
try {
  const configObject = await client.getConfigOwnRodit()
  const ready = !!(configObject && configObject.own_rodit)
  res.status(ready ? 200 : 503).json({ ready })
} catch (error) {
res.status(503).json({ ready: false, error: error.message })
}
})
// Liveness check (for Kubernetes)
app.get('/live', (req, res) => {
  res.json({ alive: true })
})
```

### Support

For additional support:
1. Check the debug logs with `LOG_LEVEL=debug`
2. Verify your RODiT token configuration
3. Test with the health check endpoint
4. Review the authentication flow in the logs
5. Ensure all required environment variables are set

---

## License

Copyright (c) 2026 Discernible IO. All rights reserved.
