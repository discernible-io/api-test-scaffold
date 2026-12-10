# Security and Compliance Improvement Backlog

> **Before editing:** Review [`documentation-standard.md`](../docs/docs/documentation-standard.md).

**Created:** 2026-05-24

This backlog lists the **next** security and compliance improvements for this repository, ranked from **lowest effort / lowest rollout risk** to **highest effort / highest risk**. It is derived from a static review against the standards in [`../docs/`](../docs/) (markdown files under [`../docs/docs/`](../docs/docs/))

Items already implemented in prior passes (README index, `_DEVELOPMENT` SSH secrets, main `LOG_LEVEL`, bootstrap logging via shared logger, `validateConfig`, expanded env mappings, `sendError()` in `src/app.js`, CI gates, dependency audit cleanup, `npm ci` in `api.Dockerfile`, `.dockerignore`, credential loader `config.get`-only precedence, Node base image digest pin, `tini` SHA-256 verify, expanded `.dockerignore` for scripts/stress/sdk-test/nginx/docs) are omitted here.

**Note on item 13:** `src/test-modules/`, `src/test-system.js`, and `api-docs/` remain in the API image because this service embeds the test runner at runtime (`src/app.js` → webhook-driven suites). Excluded instead: `scripts/`, `stress/`, `test/`, `nginx/`, Dockerfiles, markdown, lint/SSH tooling

## Reference standards

| Standard | Path (from this repo) |
| --- | --- |
| Configuration | [`../docs/docs/configuration-standard.md`](../docs/docs/configuration-standard.md) |
| Logging | [`../docs/docs/logging-standard.md`](../docs/docs/logging-standard.md) |
| Error handling | [`../docs/docs/error-handling-standard.md`](../docs/docs/error-handling-standard.md) |
| CI/CD deployment | [`../docs/docs/cicd-deployment-standard.md`](../docs/docs/cicd-deployment-standard.md) |
| Allowed fallbacks | [`../docs/docs/allowed-fallback-standard.md`](../docs/docs/allowed-fallback-standard.md) |
| Test constitution (shared) | [`../docs/docs/test-constitution.md`](../docs/docs/test-constitution.md) |
| Test RODiT constitution (local) | [`test-rodit-constitution.md`](test-rodit-constitution.md) |
| Vocabulary | [`../docs/docs/vocabulary-standard.md`](../docs/docs/vocabulary-standard.md) |
| Documentation | [`../docs/docs/documentation-standard.md`](../docs/docs/documentation-standard.md) |

## Prioritized improvements

| Order | Improvement | Evidence in repo | Standards alignment | Effort / risk |
| --- | --- | --- | --- | --- |
| 6 | ~~Set `LOKI_TLS_SKIP_VERIFY` to `"false"` in `config/main.json` once the main Loki endpoint has a trusted certificate.~~ **Done 2026-10-22** (`config/main.json` → `"false"`; development may still skip). | Was `"true"` on both tiers. | Configuration and logging standards: avoid routine TLS verification bypass on main. | Low effort, low-to-medium risk if Loki TLS is not yet valid on main. |
| 8 | Stop returning raw exception strings from webhook validation paths. | `handleIncomingWebhook` 500 responses use `sendError()` with a fixed message, but `processWebhookEvent` still returns `{ error: error.message }` and `resolveWebhookEventError` can expose unmapped strings as `WEBHOOK_PAYLOAD_ERROR` message text. | Error-handling standard: controlled `error.code` / `error.message`; details belong in logs. | Medium effort, medium risk for webhook tests expecting legacy strings. |
| 9 | ~~Add an explicit maximum raw-body size in `createRawBodyParser()`.~~ **Done 2026-10-22** (default 1 MiB; override with `WEBHOOK_RAW_BODY_MAX_BYTES`). | Previously unbounded concatenation before `JSON.parse`. | API hardening; supports test-constitution negative cases for oversized payloads. | Medium effort, low-to-medium risk if limits are documented and generous. |
| 10 | Gate or remove `/api/test/logging` on main. | `src/app.js` registers a public diagnostic route that emits all log levels and a synthetic `Error`; 500 responses still return `message: error.message` in a legacy shape. | Logging minimization and reduced main attack surface; vocabulary tier **main** vs **development**. | Medium effort, medium risk if operators use the endpoint for Loki verification. |
| 11 | Mount SDK rate-limit middleware on routes that swagger marks as rate-limited. | `@rodit/rodit-auth-be` exports `ratelimitmw`; `src/app.js` does not mount it. Tests in `rate-limiting` and `security` suites probe behavior that may be absent at runtime. | Security controls and alignment with `target-swagger.json` `rateLimitKey` metadata. | Medium effort, medium risk (tuning for webhook burst traffic). |
| 14 | ~~Align deployment directory naming with `api-test-scaffold`.~~ **Done 2026-11-12** (`APP_DIR=~/api-test-scaffold-app`, pod/container/image names `api-test-scaffold-*`; nginx `proxy_pass` updated). | Was legacy `clienttest-*` / `dedalo43`. | Vocabulary and CI/CD standards; reduces operator mistakes during host bootstrap. | Medium effort, low operational risk (docs/comments only unless renaming host dirs). |
| 15 | Emit findings-first test outcome logs per the test constitution. | Runner logs still use mixed vocabulary (`passed` tallies are correct, but some modules/logs use `success`, `failure`, or `expect*` phrasing in published sub-results). | Test constitution (2026-05-21): logs must report what happened vs what the spec requires, not expectation jargon. | Medium-to-high effort, medium risk (log consumers and dashboards may need updates). |
| 16 | Replace hardcoded `https://api.identyclaw.com` API endpoint fallbacks with a single config-driven default and **info**-level allowed-fallback logs. | `src/test-system.js` `resolveApiEndpointFromApp` and `TestRunner.getApiEndpoint` stack metadata → stateManager → hardcoded mainnet URL; overlap is only partially logged at `warn`/`debug`. | Allowed-fallback standard: bounded, logged, mutually exclusive execution paths. | High effort, medium risk (wrong endpoint breaks large parts of the suite). |
| 17 | Move main NEAR credentials to Vault-backed storage (`RODIT_NEAR_CREDENTIALS_SOURCE: "vault"`). | `config/main.json` uses `"env"`; SDK supports Vault via `VAULT_*` keys and middleware. | Configuration and CI/CD standards: secrets on host/env for dev; vault for main where available. | High effort, medium-to-high risk (Vault rollout, token renewal, deploy validation). |
| 18 | ~~Decide vendored `sdk/` vs package `@rodit/rodit-auth-be` and align imports, Docker context, and standards references.~~ **Done 2026-11-29** — runtime uses `@rodit/rodit-auth-be@10.1.0`; vendored `sdk/` removed. ~~Remaining gap helpers live in `src/utils/rodit-auth-compat.js` until upstream re-exports them.~~ **Fully done 2026-12-10** — upstream re-exported the four helpers on the public barrel in `@rodit/rodit-auth-be@10.1.4`; `src/utils/rodit-auth-compat.js` deleted, imports moved to the package barrel. | Was vendored `sdk/` at 10.0.2. | Consistent configuration, logging, and error-handling patterns across services. | High effort, medium risk (import paths, image layout, version pinning). |
| 19 | Publish a route visibility and authentication matrix, then enforce it in code. | Public routes include `/health`, `/api/test/logging`, `/webhook`, `/hooks/wake`, `/hooks/agent`; policy is not centralized. | Logging standard aspirations for `routeVisibility`; error-handling reviewability. | High effort, medium-to-high risk (may require behavior changes). |
| 20 | Harden Podman deployments with least-privilege container flags. | API container runs as non-root `nodeuser`; deploy does not set read-only rootfs, dropped capabilities, `no-new-privileges`, or resource limits. | CI/CD container safeguards section. | High effort, high risk (writable paths under rootless Podman must be validated). |
| 21 | Resolve the `npm audit --omit=dev` gate failures (4 findings: 1 low, 3 moderate). | 2026-12-10: `glob` (GHSA-c6wh-w8c3-cv3g via `swagger-jsdoc`), `node-forge` (GHSA-w73w-hhm4-q25p, no fixed release — ≤1.4.3 is latest), `protobufjs` (GHSA-vr58-973w-rrx8 / GHSA-85hq-9rm8-3w8q, override pins ≥7.6.5). Plain `npm audit --omit=dev` exits nonzero, so `deploy.yml` "Audit production dependencies" and `scripts/deploy-local-podman.sh` ci_validate both fail; the 2026-12-10 local deploy ran `--skip-ci`. Advisories postdate the last green pipeline run; not introduced by the rodit-auth-be 10.1.4 bump. | CI/CD pipeline gates; deploy.yml and the local script must agree. | Medium effort, medium risk (protobufjs override bump is safe; glob needs swagger-jsdoc major decision; node-forge needs upstream fix or accepted-risk exception). |
| 22 | Make `scripts/enforce-minimum-package-age.sh` evaluate the lockfile-resolved versions, not registry range heads. | 2026-12-10: the gate blocked a deploy on `@rodit/verify-hola@0.1.9` / `express-rate-limit@8.7.6` (published <3 days, resolvable by the semver ranges) while `npm ci` installs locked `0.1.7` / `8.7.5` (months old). Any new upstream release inside a 3-day window fails the pipeline regardless of what is installed. `resolveVersion()` should read `package-lock.json` (or `npm view <name>@<locked-version>`), keeping the 3-day rule for what actually ships. Affects `deploy.yml` "Enforce minimum package age" identically. | CI/CD pipeline gates; supply-chain rule should gate the installed set. | Low effort, low risk (script-only change). |

## Suggested first pass

Done in this pass: **5**, **7**, **12**, **13** (credential loader precedence; Node digest pin; `tini` checksum; slimmer `.dockerignore` keeping embedded test runtime paths).

Done 2026-10-22: **6**, **9**, **14** (main Loki TLS verify; raw-body max size; deploy naming comments).

Next track (**8**, **10–11**): webhook error leakage, diagnostic endpoint policy, rate limits.

Defer **16–20** until endpoint fallback behavior, Vault credentials, SDK packaging, route policy, and container flags can be tested on both **development** and **main** hosts. Host dir rename under **14** remains operator-side.

## Item 36 — Performance test classification (gate vs metric)

Phase B complete. Performance tests use two tags on the same runs:

| Tag | Blocks deploy? | Purpose |
| --- | --- | --- |
| `@perf-gate` | **Yes** | Correctness + architectural invariants |
| `@perf-metric` | **No** | Latency reporting vs `SPEC_PERF_*` targets |

**`@perf-gate` must pass:** steady poll all-200 + renewal; holanonce burst all-200 / no 429/5xx / 0 NEAR RPC; chain read ratio ≤ 0.10; login error budget; session lifetime poll.

**`@perf-metric` report only:** p50/p95/max vs targets (`pass` / `warn` / `fail`). Steady poll emits `s2_non_renewal_p95`, `s2_renewal_p95`, `s2_all_polls_p95`. `fetch failed` / HTTP 502 → **infra abort**, not perf regression.

Implementation: `src/test-modules/performance-slo.js`, `src/test-modules/perf-slo-utils.js`, `test-rodit-constitution.md` § Performance SLOs. Suite summary logs `gateFailures` (block deploy) vs `metricWarnings` (log only).

## Review notes

- Static review only (no runtime penetration test or host permission audit).
- `npm audit --omit=dev` currently reports **0 vulnerabilities** (2026-05-21).
- `.near-credentials/` is gitignored and not present in the workspace; keep verifying no credential JSON is committed.
- Health checks in deploy remain **non-blocking** per CI/CD standard; test suite outcomes must not fail the workflow.


## Standards conformance gaps (host audit 2026-10-27)

Additional gaps vs [`../docs/docs/`](../docs/docs/) not fully covered by the numbered table above. Keep `TODO.md` identical on `main` / `development`.

| Item | Standard | Gap |
| --- | --- | --- |
| **21** | cicd **PI 16** / pin actions | **Done 2026-10-27** — `deploy.yml` actions SHA-pinned |
| **22** | configuration **PI 13** | No redacted `Resolved configuration at startup` snapshot signals in `src/` |
| **23** | cicd image hygiene | No Trivy (or equivalent) image scan; no `npm audit` gate in deploy workflow |
| **24** | logging **PI 14** / no `console.*` | Residual `console.*` and non-cause-field `logger.warn`/`error` in `src/app.js` test/logging paths |
