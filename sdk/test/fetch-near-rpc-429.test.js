"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

describe("fetchNearRpc 429 same-URL backoff", () => {
  let fetchNearRpc;
  let originalFetch;

  before(() => {
    process.env.NEAR_RPC_429_MAX_RETRIES = "2";
    // Fresh require so config picks up env if read at call time.
    delete require.cache[
      require.resolve("../lib/blockchain/blockchainservice.js")
    ];
    ({ fetchNearRpc } = require("../lib/blockchain/blockchainservice"));
    originalFetch = global.fetch;
  });

  after(() => {
    global.fetch = originalFetch;
    delete process.env.NEAR_RPC_429_MAX_RETRIES;
  });

  it("retries the same URL on 429 before returning success", async () => {
    const urls = [];
    let attempt = 0;
    const primary = "https://archival-rpc.mainnet.near.org";

    global.fetch = async (url) => {
      urls.push(String(url));
      attempt += 1;
      if (attempt <= 2) {
        return {
          status: 429,
          ok: false,
          headers: {
            get(name) {
              return String(name).toLowerCase() === "retry-after" ? "0" : null;
            }
          }
        };
      }
      return {
        status: 200,
        ok: true,
        headers: { get: () => null }
      };
    };

    const response = await fetchNearRpc(
      { jsonrpc: "2.0", id: "t", method: "status", params: [] },
      {
        operation: "test.429.retry",
        primaryRpcUrl: primary,
        fallbackRpcUrl: "https://rpc.mainnet.fastnear.com",
        max429Retries: 2
      }
    );

    assert.equal(response.status, 200);
    assert.equal(urls.length, 3);
    assert.ok(urls.every((u) => u === primary));
  });

  it("falls back to alternate only after 429 retries are exhausted", async () => {
    const urls = [];
    let attempt = 0;
    const primary = "https://archival-rpc.mainnet.near.org";
    const alternate = "https://rpc.mainnet.fastnear.com";

    global.fetch = async (url) => {
      urls.push(String(url));
      attempt += 1;
      if (String(url) === primary) {
        return {
          status: 429,
          ok: false,
          headers: {
            get(name) {
              return String(name).toLowerCase() === "retry-after" ? "0" : null;
            }
          }
        };
      }
      return {
        status: 200,
        ok: true,
        headers: { get: () => null }
      };
    };

    const response = await fetchNearRpc(
      { jsonrpc: "2.0", id: "t", method: "status", params: [] },
      {
        operation: "test.429.fallback",
        primaryRpcUrl: primary,
        fallbackRpcUrl: alternate,
        max429Retries: 2
      }
    );

    assert.equal(response.status, 200);
    // initial + 2 retries on primary, then alternate
    assert.equal(urls.length, 4);
    assert.deepEqual(urls.slice(0, 3), [primary, primary, primary]);
    assert.equal(urls[3], alternate);
    assert.equal(attempt, 4);
  });
});
