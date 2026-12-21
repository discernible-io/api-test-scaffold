"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.SUPPRESS_NO_CONFIG_WARNING = process.env.SUPPRESS_NO_CONFIG_WARNING || "true";
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "error";
process.env.NEAR_RPC_CACHE_TTL = "30";
process.env.NEAR_RODIT_CACHE_TTL = "60000";

function rpcBytes(value) {
  return Array.from(Buffer.from(JSON.stringify(value), "utf8"));
}

function rpcBase64(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

function rpcResponse(payload) {
  const body = JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => body,
    json: async () => payload,
  };
}

function methodName(body) {
  const parsed = typeof body === "string" ? JSON.parse(body) : body;
  return parsed?.params?.method_name || parsed?.method;
}

describe("RODiT identity cache split", () => {
  let blockchain;
  let originalFetch;
  let calls;

  before(() => {
    delete require.cache[require.resolve("../lib/blockchain/blockchainservice.js")];
    delete require.cache[require.resolve("../services/configsdk.js")];
    blockchain = require("../lib/blockchain/blockchainservice");
    originalFetch = global.fetch;
  });

  after(() => {
    global.fetch = originalFetch;
    delete process.env.NEAR_RPC_CACHE_TTL;
    delete process.env.NEAR_RODIT_CACHE_TTL;
  });

  it("reuses metadata while refreshing owner_id on the short TTL", async () => {
    calls = [];
    let owner = "alice.near";
    global.fetch = async (_url, opts) => {
      const method = methodName(opts.body);
      calls.push(method);
      if (method === "rodit_token") {
        return rpcResponse({
          result: {
            result: rpcBytes({
              token_id: "passportpassport",
              owner_id: owner,
              metadata: { jwt_duration: "3600", serviceprovider_id: "bc=;sc=" },
            }),
          },
        });
      }
      if (method === "rodit_token_owner") {
        return rpcResponse({
          result: { result: rpcBase64(owner) },
        });
      }
      throw new Error(`unexpected RPC ${method}`);
    };

    const first = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(first.owner_id, "alice.near");
    assert.equal(calls.filter((m) => m === "rodit_token").length, 1);

    const cached = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(cached.metadata.jwt_duration, "3600");
    assert.equal(calls.filter((m) => m === "rodit_token").length, 1);

    owner = "bob.near";
    await new Promise((resolve) => setTimeout(resolve, 40));

    const transferred = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(transferred.owner_id, "bob.near");
    assert.equal(transferred.metadata.jwt_duration, "3600");
    assert.equal(calls.filter((m) => m === "rodit_token").length, 1);
    assert.ok(calls.filter((m) => m === "rodit_token_owner").length >= 1);
  });
});
