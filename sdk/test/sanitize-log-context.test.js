"use strict";

process.env.LOG_LEVEL = process.env.LOG_LEVEL || "error";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const utils = require("../services/utils");
const logger = require("../services/logger");

describe("log sanitization lives in services/utils", () => {
  it("redacts sensitive keys, nested secrets, and binary key material", () => {
    const sanitized = utils.sanitizeLogContext({
      roditid: "abc",
      private_key: "ed25519:SECRET",
      nested: { bytes_private: [1, 2, 3], ok: true },
      keyBytes: new Uint8Array([9, 9, 9]),
    });
    assert.equal(sanitized.roditid, "abc");
    assert.equal(sanitized.private_key, "[redacted]");
    assert.equal(sanitized.nested.bytes_private, "[redacted]");
    assert.equal(sanitized.nested.ok, true);
    assert.equal(sanitized.keyBytes, "[redacted]");
  });

  it("logger.sanitizeLogContext delegates to the utils helper", () => {
    const input = { password: "nope", user: "alice" };
    assert.deepEqual(logger.sanitizeLogContext(input), utils.sanitizeLogContext(input));
    assert.equal(logger.sanitizeLogContext(input).password, "[redacted]");
  });

  it("sanitizeWinstonInfo redacts record fields and leaves message", () => {
    const info = {
      level: "info",
      message: "login",
      privateKey: "secret",
      context: { credential: "x", path: "/api/login" },
    };
    utils.sanitizeWinstonInfo(info);
    assert.equal(info.level, "info");
    assert.equal(info.message, "login");
    assert.equal(info.privateKey, "[redacted]");
    assert.equal(info.context.credential, "[redacted]");
    assert.equal(info.context.path, "/api/login");
  });
});
