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

describe("RODiT live owner from rodit_token", () => {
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

  it("refreshes owner_id from rodit_token on the short TTL", async () => {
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
      throw new Error(`unexpected RPC ${method}`);
    };

    const first = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(first.token_id, "passportpassport");
    assert.equal(first.owner_id, "alice.near");

    await new Promise((resolve) => setTimeout(resolve, 40));

    const live = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(live.token_id, "passportpassport");
    assert.equal(live.owner_id, "alice.near");
    assert.equal(live.metadata.jwt_duration, "3600");
    assert.ok(calls.every((m) => m === "rodit_token"));
    assert.ok(calls.length >= 2);

    owner = "bob.near";
    await new Promise((resolve) => setTimeout(resolve, 40));

    const transferred = await blockchain.nearorg_rpc_tokenfromroditid("passportpassport");
    assert.equal(transferred.token_id, "passportpassport");
    assert.equal(transferred.owner_id, "bob.near");
    assert.equal(transferred.metadata.jwt_duration, "3600");
  });

  it("treats a null rodit_token as an absent RODiT", async () => {
    let present = true;
    global.fetch = async (_url, opts) => {
      const method = methodName(opts.body);
      if (method === "rodit_token") {
        return rpcResponse({
          result: {
            result: present
              ? rpcBytes({
                  token_id: "vanishingpassport",
                  owner_id: "alice.near",
                  metadata: { jwt_duration: "3600", serviceprovider_id: "bc=;sc=" },
                })
              : rpcBytes(null),
          },
        });
      }
      throw new Error(`unexpected RPC ${method}`);
    };

    const first = await blockchain.nearorg_rpc_tokenfromroditid("vanishingpassport");
    assert.equal(first.token_id, "vanishingpassport");

    present = false;
    await new Promise((resolve) => setTimeout(resolve, 40));

    const missing = await blockchain.nearorg_rpc_tokenfromroditid("vanishingpassport");
    assert.equal(missing.token_id, "");
    assert.equal(missing.owner_id, "");
  });

  it("throws NearRpcError when a live rodit_token refresh fails", async () => {
    delete require.cache[require.resolve("../lib/blockchain/blockchainservice.js")];
    blockchain = require("../lib/blockchain/blockchainservice");

    let failLiveRead = false;
    global.fetch = async (_url, opts) => {
      const method = methodName(opts.body);
      if (method === "rodit_token") {
        if (failLiveRead) {
          return rpcResponse({
            result: {
              error: "wasm execution failed with error: FunctionCallError(HostError(GuestPanic { panic_msg: \"boom\" }))",
              logs: [],
            },
          });
        }
        return rpcResponse({
          result: {
            result: rpcBytes({
              token_id: "errorpassport",
              owner_id: "alice.near",
              metadata: { jwt_duration: "3600", serviceprovider_id: "bc=;sc=" },
            }),
          },
        });
      }
      throw new Error(`unexpected RPC ${method}`);
    };

    const first = await blockchain.nearorg_rpc_tokenfromroditid("errorpassport");
    assert.equal(first.token_id, "errorpassport");

    failLiveRead = true;
    await new Promise((resolve) => setTimeout(resolve, 40));

    await assert.rejects(
      () => blockchain.nearorg_rpc_tokenfromroditid("errorpassport"),
      (err) => err.name === "NearRpcError" && err.code === "NEAR_RPC_UNAVAILABLE"
    );
  });
});
