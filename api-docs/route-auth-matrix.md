# Route visibility / auth matrix

Authoritative, enforced shape of the API surface. Source of truth: `src/app.js`
and `nginx/nginx.development.conf` / `nginx/nginx.main.conf` (the sidecar pair is
kept in sync). Update this matrix in the same change that touches a route
(venue-gear-filth item 19).

## Edge (nginx sidecar — both environments)

| Concern | Enforcement |
| --- | --- |
| TLS | Termination on `:7443` (`fullchain.pem`/`privkey.pem` mounted read-only), HTTP/2 |
| Host | `webhook.dihola.io` (development) / `webhook.discernible.io` (main) |
| CORS | Allow-origin/credentials headers on every response; `OPTIONS` preflight → `204` |
| Upstream errors | `proxy_intercept_errors on`; `502`/`504` → controlled `@handle_webhook_error` (`502`) |
| Information leak | `proxy_hide_header X-Powered-By` |
| Public target limits | Remain nginx's job for the public target surface (app-level limiter keys per client behind the sidecar) |

## App surface (Express behind the sidecar)

| Route | Method | Auth | Rate limit | Notes |
| --- | --- | --- | --- | --- |
| `/health` | GET | Public (no JWT) | — | Container/edge health probe |
| `/webhook` | POST | RODiT signature verification (`webhookHandler.authenticationMiddleware`) | Public per-IP limiter, 100 req/15 min | Centralized in `webhookEndpoints` |
| `/hooks/wake` | POST | RODiT signature verification | Public per-IP limiter, 100 req/15 min | Centralized in `webhookEndpoints` |
| `/hooks/agent` | POST | RODiT signature verification | Public per-IP limiter, 100 req/15 min | Centralized in `webhookEndpoints` |
| anything else | any | — | — | Express default `404` |

Cross-cutting: request-context middleware (`requestId`/`traceId`) on all routes;
single central error handler emits the controlled error shape.

## Removed surfaces (do not reintroduce)

| Route | Reason |
| --- | --- |
| `GET /api/test/logging` | Removed (venue-gear-filth item 10): emitted every log level plus a synthetic Error to unauthenticated callers; log-pipeline verification lives in the logging suites |
