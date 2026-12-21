"use strict";

const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.SUPPRESS_NO_CONFIG_WARNING = process.env.SUPPRESS_NO_CONFIG_WARNING || "true";
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "error";
process.env.NEAR_RPC_429_MAX_RETRIES = "0";

function b64url(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function dummyJwt(payload) {
  return `${b64url({ alg: "EdDSA", typ: "JWT" })}.${b64url(payload)}.${"a".repeat(86)}`;
}

function rpc429Response() {
  return {
    ok: false,
    status: 429,
    headers: { get: () => null },
    text: async () => "rate limited",
    json: async () => ({ error: "rate limited" }),
  };
}

describe("NEAR RPC unavailability is not INVALID_TOKEN", () => {
  let blockchain;
  let validate_jwt_token_be;
  let authenticate_apicall;
  let stateManager;
  let sessionManager;
  let originalFetch;
  let originalGetConfig;

  before(() => {
    blockchain = require("../lib/blockchain/blockchainservice");
    ({ validate_jwt_token_be } = require("../lib/auth/tokenservice"));
    ({ authenticate_apicall } = require("../lib/middleware/authenticationmw"));
    stateManager = require("../lib/blockchain/statemanager");
    ({ sessionManager } = require("../lib/auth/sessionmanager"));
    originalFetch = global.fetch;
    originalGetConfig = stateManager.getConfigOwnRodit.bind(stateManager);
  });

  after(() => {
    global.fetch = originalFetch;
    stateManager.getConfigOwnRodit = originalGetConfig;
    delete process.env.NEAR_RPC_429_MAX_RETRIES;
  });

  beforeEach(() => {
    global.fetch = async () => rpc429Response();
    stateManager.getConfigOwnRodit = async () => ({
      own_rodit: {
        token_id: "serverpassport",
        owner_id: "server.near",
        metadata: { subjectuniqueidentifier_url: "https://api.example.test" },
      },
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("detects NearRpcError and HTTP 429 as RPC unavailability", () => {
    const err = new blockchain.NearRpcError("NEAR RPC call failed (HTTP 429)", {
      status: 429,
    });
    assert.equal(blockchain.isNearRpcUnavailable(err), true);
    assert.equal(err.code, "NEAR_RPC_UNAVAILABLE");
    assert.equal(blockchain.isNearRpcUnavailable(new Error("Invalid audience")), false);
  });

  it("validate_jwt_token_be rethrows NearRpcError instead of wrapping it", async () => {
    const token = dummyJwt({
      rodit_id: "peerpassport",
      sub: "peer.near;sub=peerpassport",
    });
    await assert.rejects(
      () =>
        validate_jwt_token_be(token, {
          token_id: "serverpassport",
          owner_id: "server.near",
          metadata: {},
        }),
      (err) =>
        err.name === "NearRpcError" &&
        err.code === "NEAR_RPC_UNAVAILABLE" &&
        !/^JWT token validation failed:/.test(err.message)
    );
  });

  it("authenticate_apicall maps RPC 429 to 503 NEAR_RPC_UNAVAILABLE", async () => {
    const session = await sessionManager.createSession({
      roditId: "peerpassport",
      ownerId: "peer.near",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const token = dummyJwt({
      rodit_id: "peerpassport",
      sub: "peer.near;sub=peerpassport",
      session_id: session.id,
    });
    let statusCode = null;
    let payload = null;
    const req = {
      path: "/v1/tip",
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
      setHeader() {},
    };
    let nextCalled = false;
    await authenticate_apicall(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(statusCode, 503);
    assert.equal(payload.error.code, "NEAR_RPC_UNAVAILABLE");
    assert.notEqual(payload.error.code, "INVALID_TOKEN");
  });
});
