# api-test-scaffold

Client test API service: webhook handling, deployment-time test orchestration, and RODiT SDK integration

## Branches and what they test

The three branches run the **same test harness** with a different `NODE_ENV`, config file (`config/${NODE_ENV}.json`), and nginx profile. Each run hits live API endpoints and checks behavior against a pinned OpenAPI contract and [`test-rodit-constitution.md`](test-rodit-constitution.md) gates. Suites execute **once** in a single SDK-mature phase (no native re-run). Lifetime/renewal timeout tests (`testAutomaticTokenRenewal`, session poll-until-expiry, perf steady/error-budget polls) start **in parallel up front** so their waits overlap the rest of the matrix; results join as `lifetimeTimeout` at the end.

### Runtime budget (getblock / NEAR RPC protection)

Boot is a **one-shot gate**, not a forever-on webhook worker:

- Wall-clock cap: `API_DEFAULT_OPTIONS.MAX_CONTAINER_LIFETIME_SECONDS` (default **7200** / 2h). When hit, remaining suites stop, the process logs `MAX_CONTAINER_LIFETIME_REACHED`, writes `/app/data/runtime-budget-exhausted.json`, and **`process.exit(0)`**.
- After the boot suite finishes (pass or fail), the process also exits **0** (`BOOT_SUITE_COMPLETED` / `BOOT_SUITE_NOT_PASSED`) so Podman does not restart-loop and re-burn RPC.
- API container restart policy is **`on-failure:3`** (nginx stays `unless-stopped`). Unexpected crashes may retry up to three times; test failure no longer exits `1`.
- A present budget marker on boot skips the suite (`BOOT_SUITE_SKIPPED_AFTER_EXHAUSTION`) and exits 0. **Each intentional deploy clears the marker** (`rm -f …/data/runtime-budget-exhausted.json` in deploy.yml / `deploy-local-podman.sh`).
- Override lifetime without rebuild: `API_DEFAULT_OPTIONS_MAX_CONTAINER_LIFETIME_SECONDS` (see `config/custom-environment-variables.json`).

In one line:

- **main** — production functional/security gate (home + federated + client fault resilience); excludes load/SLO only
- **development** — full home + federated matrix including stress, performance SLOs, and client fault resilience
- **slc** — Synthetics' Last Cradle **game** API, not IdentyClaw home

Keep this section identical on **main**, **development**, and **slc** so the branch map does not drift.

### Purpose of each branch

**main** is the always-on production functional/security gate. A push deploys to `webhook.discernible.io` and targets IdentyClaw **home** via the RODiT `subjectuniqueidentifier_url` (typically `https://api.identyclaw.com`) using `api-docs/target-swagger.json` and `genaaaa-identyclaw-com.near`. All home functionality and security suites run (auth, OpenAPI surface, HOLA, MCP, sessions, webhooks, `clientFaultResilience`, etc.). Only `stressTests` and `performanceSlo` stay in `EXCLUDED_TESTS` so load and long SLO polls cannot block a production deploy.

**development** is the wide pre-production suite against the **same home API**, not a different product. A push deploys to `webhook.dihola.io`. The API base URL is still taken from the RODiT `subjectuniqueidentifier_url` on `genaaaa-identyclaw-com.near`; logging is debug and webhook TLS verify is relaxed. Every home suite is enabled (including stress, SLOs, and `clientFaultResilience` against [FaultyData](https://faultydata.com/) specimens), aside from named `EXCLUDED_TESTS` entries such as federated peer cases.

**slc** is a **different product target**: `https://slcapi.discernible.io:9443` against `api-docs/slc-swagger.json`. It does not auto-deploy on push, because that would overwrite the main host (`webhook.discernible.io`); deploy with `TARGET=slc` locally or `workflow_dispatch` from this branch. Enabled suites are game flow (`slcApi`: lobby join/start/play, contests, CRUDA/home probes), basic `authentication`, and `sdkInfrastructure`. IdentyClaw-home-only suites (HOLA, policy docs, home rate-limit/security/webhook/SLO, federated dual-login) stay off. `EXCLUDED_TESTS` also names `testMeIdentityEndpoint` and `testAutomaticTokenRenewal`, which do not apply to this API.

**main** and **development** also hit a **federated peer** via `API_DEFAULT_OPTIONS.FEDERATED_LOGIN_API_ENDPOINT` (`https://slc.discernible.io:8443` by default). `authenticationComprehensive` logs into home first, then `login_server({ apiEndpoint })` against that peer and probes `GET /api/token/claims` per `api-docs/federated-swagger.json`. Peer JWTs are not interchangeable with home JWTs. **slc** does not configure that peer; it tests `slcapi` directly.

### Deploy targets and APIs

| Branch | Deploy target | Auto-deploy on push | Primary API under test | OpenAPI contract |
| --- | --- | --- | --- | --- |
| **main** | `webhook.discernible.io` | Yes | IdentyClaw **home** — from RODiT `subjectuniqueidentifier_url` | `api-docs/target-swagger.json` |
| **development** | `webhook.dihola.io` | Yes | Same home RODiT URL as **main** | `api-docs/target-swagger.json` |
| **slc** | `webhook.discernible.io` (manual / `workflow_dispatch` only) | No | SLC game API — `https://slcapi.discernible.io:9443` | `api-docs/slc-swagger.json` |

### Enabled test suites by branch

Suite names map to modules under `src/test-modules/` (see `src/test-system.js`). Checkmarks match `ENABLED_TEST_SUITES` in each branch config, not an aspirational full matrix.

| Suite | What it covers | **main** | **development** | **slc** |
| --- | --- | :---: | :---: | :---: |
| `authenticationComprehensive` | All login methods and dual-target federated login | ✓ | ✓ | — |
| `schemaDocumentation` | Live API vs pinned OpenAPI/schema docs | ✓ | ✓ | — |
| `openapiSurface` | OpenAPI 1.1.9+ discovery/docs/demo/funnel/concierge/public identity/HOLA drop+offer | ✓ | ✓ | — |
| `filesignPublickey` | File-sign helpers + publickey views (api-pubkey, check-hmac, rodit_token/timeline/status) via `@rodit/sign-file` / `verify-signature` / `hola-client` | ✓ | ✓ | — |
| `authentication` | Basic login and token probe | ✓ | ✓ | ✓ |
| `contentType` | Content-Type / media-type handling | ✓ | ✓ | — |
| `errorHandling` | Error response shape | ✓ | ✓ | — |
| `holaVerificationCoverage` | HOLA verify/testhola + proof-sheet C2–C4/N10–N11 (drop+offer) | ✓ | ✓ | — |
| `identyclawApi` | Core IdentyClaw home API | ✓ | ✓ | — |
| `integration` | DID-web resolution | ✓ | ✓ | — |
| `mcp` | MCP endpoints | ✓ | ✓ | — |
| `metrics` | Metrics endpoints | ✓ | ✓ | — |
| `policyDocuments` | Policy documents | ✓ | ✓ | — |
| `rateLimiting` | Rate-limit behavior | ✓ | ✓ | — |
| `sdkInfrastructure` | SDK internals used by the harness | ✓ | ✓ | ✓ |
| `security` | Security / negative protocol cases | ✓ | ✓ | — |
| `sessionManagement` | Session handling | ✓ | ✓ | — |
| `sessionLifetime` | Session expiry and renewal | ✓ | ✓ | — |
| `performanceSlo` | Performance SLO gates | — | ✓ | — |
| `clientFaultResilience` | FaultyData-style client timeouts / Retry-After floor / pathological HTTP | ✓ | ✓ | — |
| `subagentAuthorization` | Subagent authorization | ✓ | ✓ | — |
| `webhooks` | Webhook delivery and signatures | ✓ | ✓ | — |
| `stressTests` | Autocannon load (SDK phase only) | — | ✓ | — |
| `slcApi` | SLC game flow (join/start/play, contests, CRUDA) | — | — | ✓ |

### Branch-specific configuration

| Setting | **main** | **development** | **slc** |
| --- | --- | --- | --- |
| Config file | `config/main.json` | `config/development.json` | `config/slc.json` |
| NEAR contract | `genaaaa-identyclaw-com.near` | `genaaaa-identyclaw-com.near` | `genaaaa-identyclaw-com.near` |
| `API_ENDPOINT` | from RODiT `subjectuniqueidentifier_url` | from RODiT `subjectuniqueidentifier_url` | `https://slcapi.discernible.io:9443` |
| Federated peer | `https://slc.discernible.io:8443` | `https://slc.discernible.io:8443` | — |

Deploy wiring lives in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml). **slc** is omitted from push deploy so it does not overwrite the main host; use `TARGET=slc` locally or `workflow_dispatch` from the **slc** branch.

## Documentation in this repository.

| Document | Summary |
| --- | --- |
| [`TODO.md`](TODO.md) | Prioritized security and compliance backlog from static review against external standards |
| [`src/utils/rodit-auth-compat.js`](src/utils/rodit-auth-compat.js) | Temporary helpers for symbols not yet on the `@rodit/rodit-auth-be` public barrel |
| [`docs/RODIT-AUTH-BE-PUBLIC-EXPORTS-SPEC.md`](docs/RODIT-AUTH-BE-PUBLIC-EXPORTS-SPEC.md) | Spec for SDK maintainers: restore missing public barrel exports |
| [`api-docs/testhola-past-run-teaching-snapshot.md`](api-docs/testhola-past-run-teaching-snapshot.md) | Teaching snapshot from a past Hola test run |
| [`docs/TRANSFER-TEST-REPORT.md`](docs/TRANSFER-TEST-REPORT.md) | Dated C4 ownership-transfer run: explorer txs + old-login FAIL / new-login PASS pairing |
| [`docs/ONCHAIN.md`](docs/ONCHAIN.md) | On-chain mint / login / transfer explorer index for the contest run |
| [`examples/native-login.js`](examples/native-login.js) | Native API login probe used for the transfer report (no secrets printed) |

## External standards

Operational standards live in the sibling [`docs`](../docs/) tree (paths relative to this repository root).

| Document | Summary |
| --- | --- |
| [`../docs/README.md`](../docs/README.md) | Index of all standards and guides |
| [`../docs/documentation-standard.md`](../docs/documentation-standard.md) | How documentation is written, indexed, and cross-referenced |
| [`../docs/vocabulary-standard.md`](../docs/vocabulary-standard.md) | Deployment tier terms (**development** / **main**) and naming conventions |
| [`../docs/configuration-standard.md`](../docs/configuration-standard.md) | Config sources, priority order, secrets, and safe logging of settings |
| [`../docs/logging-standard.md`](../docs/logging-standard.md) | Winston/SDK logging patterns, `LOG_LEVEL`, structured context, and Loki |
| [`../docs/error-handling-standard.md`](../docs/error-handling-standard.md) | API error response shape and migration toward SDK `sendError` |
| [`../docs/allowed-fallback-standard.md`](../docs/allowed-fallback-standard.md) | Permitted config and RPC fallbacks; logging and mutual-exclusivity rules |
| [`../docs/cicd-deployment-standard.md`](../docs/cicd-deployment-standard.md) | GHCR builds, Podman deploy, host secrets/TLS, and multi-environment CI/CD |
| [`test-rodit-constitution.md`](test-rodit-constitution.md) | Local RODiT rules for the deployment-time API test suite (includes `SPEC_PERF_*` gates) |
| [`../docs/test-constitution.md`](../docs/test-constitution.md) | Sibling docs index entry for the shared test constitution |

<!-- discernible-io:product-links -->
---

[discernible.io](https://www.discernible.io/) · [Get a Passport](https://purchase.identyclaw.com) · [Verify HOLA](https://verify.identyclaw.com)
<!-- /discernible-io:product-links -->
