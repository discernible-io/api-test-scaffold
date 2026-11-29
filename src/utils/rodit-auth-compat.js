/**
 * Compat helpers for symbols that exist inside `@rodit/rodit-auth-be@10.1.0`
 * but are not yet on the public package barrel (`exports: { ".": ... }` only).
 *
 * Prefer public APIs when available:
 *   - webhook factories → `require("@rodit/rodit-auth-be").webhookHandler.*`
 * Remove this module once upstream re-exports these symbols.
 */

"use strict";

const { createRequire } = require("module");

const packageRequire = createRequire(require.resolve("@rodit/rodit-auth-be"));
const authentication = packageRequire("./lib/auth/authentication");
const tokenservice = packageRequire("./lib/auth/tokenservice");

module.exports = {
  authenticate_webhook: authentication.authenticate_webhook,
  parseRoditJwtDurationSeconds: tokenservice.parseRoditJwtDurationSeconds,
  resolveSessionExpirationUnix: tokenservice.resolveSessionExpirationUnix,
  resolveCredentialExpirationUnix: tokenservice.resolveCredentialExpirationUnix,
};
