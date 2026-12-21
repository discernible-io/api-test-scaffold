"use strict";

const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.SUPPRESS_NO_CONFIG_WARNING = process.env.SUPPRESS_NO_CONFIG_WARNING || "true";
process.env.LOG_LEVEL = process.env.LOG_LEVEL || "error";

const { RoditClient } = require("..");

const OWN = "https://own.example.test";
const GATE = "https://gate.example.test";

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, token) => {
      if (token) data.set(key, token);
      else data.delete(key);
    },
  };
}

function makeClient(store) {
  const client = new RoditClient({ testMode: true, tokenStore: store });
  client.initialized = true;
  client.roditMetadata = {};
  client.apiendpoint = OWN;
  return client;
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("RoditClient.request session handling", () => {
  let prevFetch;
  let calls;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
    calls = [];
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
  });

  it("adopts New-Token and persists it per base URL", async () => {
    const store = memoryStore({ [GATE]: "old.jwt" });
    const client = makeClient(store);
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, auth: opts.headers.Authorization });
      return jsonResponse(200, { ok: true }, calls.length === 1 ? { "New-Token": "new.jwt" } : {});
    };

    await client.request("GET", "/v1/tip", null, { baseUrl: `${GATE}/` });
    await client.request("GET", "/v1/tip", null, { baseUrl: GATE });

    assert.equal(calls[0].url, `${GATE}/v1/tip`);
    assert.equal(calls[0].auth, "Bearer old.jwt");
    assert.equal(calls[1].auth, "Bearer new.jwt");
    assert.equal(store.data.get(GATE), "new.jwt");
  });

  it("reads a session persisted by another process", async () => {
    const store = memoryStore({ [GATE]: "shared.jwt" });
    const client = makeClient(store);
    globalThis.fetch = async (_url, opts) => {
      calls.push(opts.headers.Authorization);
      return jsonResponse(200, {});
    };
    await client.request("GET", "/v1/tip", null, { baseUrl: GATE });
    assert.deepEqual(calls, ["Bearer shared.jwt"]);
  });

  it("presents a newer token written to the shared store on the next call", async () => {
    const store = memoryStore({ [GATE]: "old.jwt" });
    const client = makeClient(store);
    assert.equal(await client._loadToken(GATE), "old.jwt");
    store.data.set(GATE, "other-process.jwt");
    globalThis.fetch = async (_url, opts) => {
      calls.push(opts.headers.Authorization);
      return jsonResponse(200, { ok: true });
    };
    await client.request("GET", "/v1/tip", null, { baseUrl: GATE });
    assert.deepEqual(calls, ["Bearer other-process.jwt"]);
  });

  it("keeps Authorization when callers pass headers and strips SDK options from fetch", async () => {
    const client = makeClient(memoryStore({ [GATE]: "tok.jwt" }));
    let seen;
    globalThis.fetch = async (_url, opts) => {
      seen = opts;
      return jsonResponse(200, {});
    };
    await client.request("POST", "/v1/x", { a: 1 }, {
      baseUrl: GATE,
      autoRefresh: false,
      headers: { "X-Extra": "1" },
    });
    assert.equal(seen.headers.Authorization, "Bearer tok.jwt");
    assert.equal(seen.headers["X-Extra"], "1");
    assert.equal(seen.method, "POST");
    assert.equal(seen.baseUrl, undefined);
    assert.equal(seen.autoRefresh, undefined);
    assert.equal(seen._storeReread, undefined);
  });

  it("on 401 re-logs into the requested gate (not the own endpoint) and retries once", async () => {
    const store = memoryStore({ [GATE]: "dead.jwt" });
    const client = makeClient(store);
    const logins = [];
    client.login_server = async (opts = {}) => {
      logins.push(opts.apiEndpoint);
      await client._saveToken(opts.apiEndpoint, "fresh.jwt");
      return { success: true, jwt_token: "fresh.jwt" };
    };
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, auth: opts.headers.Authorization });
      if (url.endsWith("/api/refresh")) return jsonResponse(401, {});
      if (opts.headers.Authorization === "Bearer dead.jwt") return jsonResponse(401, {});
      return jsonResponse(200, { ok: true });
    };

    const out = await client.request("GET", "/v1/tip", null, { baseUrl: GATE });

    assert.deepEqual(out, { ok: true });
    assert.deepEqual(logins, [GATE]);
    assert.equal(calls.at(-1).auth, "Bearer fresh.jwt");
    assert.equal(store.data.get(GATE), "fresh.jwt");
  });

  it("on 401 with autoRefresh off surfaces the API error code", async () => {
    const store = memoryStore({ [GATE]: "dead.jwt" });
    const client = makeClient(store);
    let logins = 0;
    client.login_server = async () => {
      logins += 1;
      return { success: true, jwt_token: "fresh.jwt" };
    };
    globalThis.fetch = async () =>
      jsonResponse(401, { error: { code: "INVALIDATED_TOKEN", message: "Token has been invalidated" } });

    await assert.rejects(
      () => client.request("GET", "/v1/tip", null, { baseUrl: GATE, autoRefresh: false }),
      (err) =>
        err.statusCode === 401 &&
        err.code === "INVALIDATED_TOKEN" &&
        /invalidated/i.test(err.message)
    );
    assert.equal(logins, 0);
  });
});

describe("RoditClient.request fullResponse + shared store", () => {
  let prevFetch;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
  });

  it("returns status, headers and raw text bodies", async () => {
    const client = makeClient(memoryStore({ [GATE]: "t.jwt" }));
    globalThis.fetch = async () =>
      new Response("# skill\n", { status: 201, headers: { "content-type": "text/markdown", "X-A": "1" } });
    const out = await client.request("GET", "/skill.md", null, { baseUrl: GATE, fullResponse: true });
    assert.equal(out.ok, true);
    assert.equal(out.status, 201);
    assert.equal(out.body, "# skill\n");
    assert.equal(out.headers["x-a"], "1");
  });

  it("resolves (does not throw) non-2xx with the parsed body", async () => {
    const client = makeClient(memoryStore({ [GATE]: "t.jwt" }));
    globalThis.fetch = async () => jsonResponse(409, { error: { code: "CAS_CONFLICT" } });
    const out = await client.request("PATCH", "/v1/x", { a: 1 }, { baseUrl: GATE, fullResponse: true });
    assert.equal(out.ok, false);
    assert.equal(out.status, 409);
    assert.equal(out.body.error.code, "CAS_CONFLICT");
  });

  it("returns the final 401 envelope when autoRefresh is off", async () => {
    const client = makeClient(memoryStore({ [GATE]: "t.jwt" }));
    globalThis.fetch = async () => jsonResponse(401, { error: { code: "UNAUTHORIZED" } });
    const out = await client.request("GET", "/v1/tip", null, {
      baseUrl: GATE,
      fullResponse: true,
      autoRefresh: false,
    });
    assert.equal(out.status, 401);
  });

  it("on 401 adopts a newer token from the store before logging in", async () => {
    const store = memoryStore({ [GATE]: "old.jwt" });
    const client = makeClient(store);
    let logins = 0;
    client.login_server = async () => {
      logins += 1;
      return { jwt_token: "x" };
    };
    const seen = [];
    globalThis.fetch = async (_url, opts) => {
      seen.push(opts.headers.Authorization);
      if (opts.headers.Authorization === "Bearer old.jwt") {
        // Sibling process rotated the shared session after this call started.
        store.data.set(GATE, "other-process.jwt");
        return jsonResponse(401, { error: { code: "INVALIDATED_TOKEN" } });
      }
      return opts.headers.Authorization === "Bearer other-process.jwt"
        ? jsonResponse(200, { ok: true })
        : jsonResponse(401, {});
    };
    const out = await client.request("GET", "/v1/tip", null, { baseUrl: GATE, fullResponse: true });
    assert.equal(out.status, 200);
    assert.equal(logins, 0);
    assert.deepEqual(seen, ["Bearer old.jwt", "Bearer other-process.jwt"]);
  });
});

describe("RoditClient federated token isolation", () => {
  const authMw = require("../lib/middleware/authenticationmw");
  let prevFetch;
  let prevLogin;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
    prevLogin = authMw.login_server;
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    authMw.login_server = prevLogin;
  });

  it("never sends a federated gate's JWT to the own endpoint", async () => {
    const client = makeClient(memoryStore());
    client.stateManager.getConfigOwnRodit = async () => ({
      own_rodit: { token_id: "me", metadata: { subjectuniqueidentifier_url: OWN } },
    });
    authMw.login_server = async (_cfg, opts) => ({
      jwt_token: opts.apiEndpoint === GATE ? "gate.jwt" : "own.jwt",
    });

    await client.login_server({ apiEndpoint: GATE });
    assert.equal(await client.getSessionToken(), "gate.jwt"); // legacy slot unchanged

    const sent = [];
    globalThis.fetch = async (url, opts) => {
      sent.push({ url, auth: opts.headers.Authorization || null });
      if (String(url).includes("/api/refresh")) {
        return jsonResponse(401, {});
      }
      if (url.startsWith(OWN) && opts.headers.Authorization !== "Bearer own.jwt") {
        return jsonResponse(401, {});
      }
      return jsonResponse(200, { ok: true });
    };
    await client.request("GET", "/v1/me", null);

    for (const s of sent.filter((x) => String(x.url).startsWith(OWN))) {
      assert.notEqual(s.auth, "Bearer gate.jwt", `leaked to ${s.url}`);
    }
    assert.equal(sent.at(-1).auth, "Bearer own.jwt");
  });
});

describe("RoditClient.refreshToken", () => {
  let prevFetch;

  beforeEach(() => {
    prevFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
  });

  it("uses the configured own endpoint for /api/refresh (no login)", async () => {
    const store = memoryStore({ [OWN]: "cur.jwt" });
    const client = makeClient(store);
    let loggedIn = false;
    client.login_server = async () => {
      loggedIn = true;
      return { jwt_token: "x" };
    };
    let refreshUrl;
    globalThis.fetch = async (url) => {
      refreshUrl = url;
      return jsonResponse(200, { token: "refreshed.jwt" });
    };

    const token = await client.refreshToken();

    assert.equal(refreshUrl, `${OWN}/api/refresh`);
    assert.equal(token, "refreshed.jwt");
    assert.equal(loggedIn, false);
    assert.equal(store.data.get(OWN), "refreshed.jwt");
    assert.equal(await client.getSessionToken(), "refreshed.jwt");
  });
});

describe("RoditClient.setTokenStore", () => {
  it("rejects stores without get/set", () => {
    const client = new RoditClient({ testMode: true });
    assert.throws(() => client.setTokenStore({ get() {} }), TypeError);
    client.setTokenStore(null);
    assert.equal(client.tokenStore, null);
  });
});
