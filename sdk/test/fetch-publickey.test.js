"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

describe("api_fetchpublickeybytes helpers", () => {
  let blockchainService;
  let originalFetch;
  let originalApiBase;

  before(() => {
    blockchainService = require("../lib/blockchain/blockchainservice");
    originalFetch = globalThis.fetch;
    originalApiBase = process.env.IDENTYCLAW_API_BASE;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    if (originalApiBase === undefined) {
      delete process.env.IDENTYCLAW_API_BASE;
    } else {
      process.env.IDENTYCLAW_API_BASE = originalApiBase;
    }
  });

  it("publicKeyBytesFromPublickeyBody accepts base64url publicKey", () => {
    const bytes = new Uint8Array(32).fill(7);
    const publicKey = Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const out = blockchainService.publicKeyBytesFromPublickeyBody({ publicKey });
    assert.ok(out);
    assert.equal(out.length, 32);
    assert.equal(out[0], 7);
  });

  it("publicKeyBytesFromPublickeyBody accepts hex owner_id", () => {
    const hex = "ab".repeat(32);
    const out = blockchainService.publicKeyBytesFromPublickeyBody({
      owner_id: hex
    });
    assert.ok(out);
    assert.equal(out.length, 32);
    assert.equal(Buffer.from(out).toString("hex"), hex);
  });

  it("getIdentyclawApiBase uses config/env and strips trailing slash", () => {
    process.env.IDENTYCLAW_API_BASE = "https://api.example.test/";
    assert.equal(
      blockchainService.getIdentyclawApiBase(),
      "https://api.example.test"
    );
  });

  it("api_fetchpublickeybytes builds query with block_id and normalizes body", async () => {
    process.env.IDENTYCLAW_API_BASE = "https://api.example.test";
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            token_id: "abcdefghijkl",
            publicKey: Buffer.from(new Uint8Array(32).fill(9))
              .toString("base64")
              .replace(/\+/g, "-")
              .replace(/\//g, "_")
              .replace(/=+$/g, ""),
            source: "identyclaw-sqlite",
            txHash: "tx123",
            blockHeight: 42
          };
        }
      };
    };

    const result = await blockchainService.api_fetchpublickeybytes({
      token_id: "ABCDEFGHIJKL",
      block_id: 42
    });

    assert.equal(seen.length, 1);
    assert.match(
      seen[0],
      /^https:\/\/api\.example\.test\/api\/publickey\/rodit_token\?/
    );
    assert.match(seen[0], /token_id=abcdefghijkl/);
    assert.match(seen[0], /block_id=42/);
    assert.equal(result.source, "identyclaw-sqlite");
    assert.equal(result.txHash, "tx123");
    assert.equal(result.blockHeight, 42);
    assert.ok(result.publicKeyBytes);
    assert.equal(result.publicKeyBytes[0], 9);
  });

  it("api_fetchpublickeybytes omits block_id when absent", async () => {
    process.env.IDENTYCLAW_API_BASE = "https://api.example.test";
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      return {
        ok: true,
        status: 200,
        async json() {
          return { token_id: "abcdefghijkl", owner_id: "cd".repeat(32) };
        }
      };
    };

    await blockchainService.api_fetchpublickeybytes({
      token_id: "abcdefghijkl"
    });
    assert.equal(seen.length, 1);
    assert.doesNotMatch(seen[0], /block_id=/);
  });
});
