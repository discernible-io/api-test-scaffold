/**
 * Live atelier federated-peer tests (reads + reject-only negatives).
 * Contract: api-docs/federated-swagger.json. Does not create workshop pieces.
 */

"use strict";

const config = require("../../sdk/services/configsdk");
const { ensureProtocol } = require("../../sdk/services/utils");
const {
  captureTestData,
  getRoditClientForTest,
  extractApiErrorInfo,
  fetchDirect,
  bearerAuthorizationHeader,
} = require("./test-utils");
const { readResponseBodySafe } = require("./openapi-contract-helpers");
const federatedSwagger = require("../../api-docs/federated-swagger.json");

const MODULE_NAME = "atelierApi";
const DEFAULT_ATELIER_PEER = "https://atelier.dihola.io:8787";
const MISSING_PIECE_ID = "atelier-probe-missing-id";

function resolveAtelierEndpoint() {
  const configured = config.get(
    "API_DEFAULT_OPTIONS.FEDERATED_LOGIN_API_ENDPOINT",
    DEFAULT_ATELIER_PEER,
  );
  return ensureProtocol(configured || DEFAULT_ATELIER_PEER);
}

function errorCode(body) {
  if (!body || typeof body !== "object") return null;
  if (typeof body.error === "string") return body.error;
  return body.error?.code || body.code || null;
}

async function readJson(response) {
  return readResponseBodySafe(response);
}

function substitutePath(routePath) {
  return routePath
    .replace("{id}", MISSING_PIECE_ID)
    .replace("{type}", "complete");
}

async function loginAtelier() {
  const atelier = resolveAtelierEndpoint();
  const client = await getRoditClientForTest();
  const loginResult = await client.login_server({ apiEndpoint: atelier });
  if (!loginResult?.success || !loginResult.jwt_token) {
    throw new Error(
      loginResult?.error ||
        loginResult?.failureReason ||
        "federated login_server to atelier not-passed",
    );
  }
  return { client, atelier, jwt: loginResult.jwt_token, loginResult };
}

async function atelierRequest(client, atelier, method, path, data) {
  return client.request(method, path, data ?? null, {
    baseUrl: atelier,
    fullResponse: true,
    autoRefresh: false,
  });
}

async function fetchTipSha(client, atelier) {
  const tip = await atelierRequest(client, atelier, "GET", "/v1/tip");
  if (tip.status !== 200 || typeof tip.body?.sha !== "string") {
    throw new Error(`GET /v1/tip failed: HTTP ${tip.status}`);
  }
  return tip.body.sha;
}

function pass(testName, message, details, testData) {
  return captureTestData(
    testName,
    MODULE_NAME,
    { passed: true, message, details },
    testData,
  );
}

function fail(testName, error, testData) {
  const errorInfo = extractApiErrorInfo(error);
  return captureTestData(
    testName,
    MODULE_NAME,
    { passed: false, error: error.message, errorInfo },
    testData,
  );
}

const atelierApiTests = {
  testAtelierPublicSurface: async () => {
    const testName = "testAtelierPublicSurface";
    const atelier = resolveAtelierEndpoint();
    const testData = { endpoint: atelier };
    try {
      const health = await fetchDirect(atelier, "/health");
      const healthBody = await readJson(health);
      if (health.status !== 200 || healthBody?.status !== "healthy") {
        throw new Error(`GET /health expected healthy 200, got ${health.status}`);
      }

      for (const path of ["/v1/openapi.json", "/api-docs/swagger.json"]) {
        const response = await fetchDirect(atelier, path);
        const body = await readJson(response);
        if (response.status !== 200 || body?.info?.title !== "atelier") {
          throw new Error(`GET ${path} did not return atelier OpenAPI`);
        }
        if (body.info.version !== federatedSwagger.info.version) {
          throw new Error(
            `Live OpenAPI version ${body.info.version} != pinned ${federatedSwagger.info.version}`,
          );
        }
        const livePaths = Object.keys(body.paths || {}).sort().join(",");
        const pinnedPaths = Object.keys(federatedSwagger.paths || {}).sort().join(",");
        if (livePaths !== pinnedPaths) {
          throw new Error(`Live OpenAPI paths drifted from pinned federated swagger`);
        }
      }

      const skill = await fetchDirect(atelier, "/skill.md");
      const skillText = await skill.text();
      const skillAlias = await fetchDirect(atelier, "/api/skill.md");
      const skillAliasText = await skillAlias.text();
      if (skill.status !== 200 || !/text\/markdown/.test(skill.headers.get("content-type") || "")) {
        throw new Error(`GET /skill.md expected markdown 200, got ${skill.status}`);
      }
      if (skillAlias.status !== 200 || skillAliasText !== skillText) {
        throw new Error("GET /api/skill.md alias mismatch");
      }

      const changelog = await fetchDirect(atelier, "/v1/skill/changelog");
      const changelogBody = await readJson(changelog);
      const etag = changelog.headers.get("etag");
      if (changelog.status !== 200 || !changelogBody?.version) {
        throw new Error(`GET /v1/skill/changelog expected 200 with version`);
      }
      if (etag) {
        const notModified = await fetchDirect(atelier, "/v1/skill/changelog", {
          headers: { "If-None-Match": etag },
        });
        if (notModified.status !== 304) {
          throw new Error(`changelog If-None-Match expected 304, got ${notModified.status}`);
        }
      }

      const challenge = await fetchDirect(atelier, "/api/login/timestamp");
      const challengeBody = await readJson(challenge);
      if (
        challenge.status !== 200 ||
        typeof challengeBody?.timestamp !== "number" ||
        !challengeBody?.timestamp_iso ||
        !challengeBody?.nonce
      ) {
        throw new Error("GET /api/login/timestamp missing timestamp/timestamp_iso/nonce");
      }

      return pass(
        testName,
        "atelier public surface matches the pinned contract",
        { version: changelogBody.version },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    }
  },

  testAtelierUnauthenticatedRejected: async () => {
    const testName = "testAtelierUnauthenticatedRejected";
    const atelier = resolveAtelierEndpoint();
    const testData = { endpoint: atelier, checked: [] };
    try {
      for (const [routePath, methods] of Object.entries(federatedSwagger.paths || {})) {
        for (const [method, operation] of Object.entries(methods)) {
          if (!operation || typeof operation !== "object") continue;
          if (operation["x-access-level"] !== "authenticated") continue;
          const urlPath = substitutePath(routePath);
          const init = { method: method.toUpperCase() };
          if (method !== "get") {
            init.headers = { "Content-Type": "application/json" };
            init.body = "{}";
          }
          const response = await fetchDirect(atelier, urlPath, init);
          testData.checked.push(`${method.toUpperCase()} ${urlPath} -> ${response.status}`);
          if (response.status !== 401) {
            throw new Error(
              `${method.toUpperCase()} ${urlPath} expected 401 without Bearer, got ${response.status}`,
            );
          }
        }
      }

      const mcp = await fetchDirect(atelier, "/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "api-test-scaffold", version: "0" },
          },
        }),
      });
      if (mcp.status !== 401) {
        throw new Error(`POST /mcp expected 401 without Bearer, got ${mcp.status}`);
      }

      return pass(
        testName,
        "unauthenticated atelier routes return 401",
        { checked: testData.checked.length },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    }
  },

  testAtelierFederatedSession: async () => {
    const testName = "testAtelierFederatedSession";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      testData.endpoint = session.atelier;

      const tip = await atelierRequest(client, session.atelier, "GET", "/v1/tip");
      if (tip.status !== 200 || typeof tip.body?.sha !== "string") {
        throw new Error(`Authenticated GET /v1/tip expected sha, got HTTP ${tip.status}`);
      }

      const logout = await fetchDirect(session.atelier, "/api/logout", {
        method: "POST",
        headers: { Authorization: bearerAuthorizationHeader(session.jwt) },
      });
      if (logout.status !== 200) {
        throw new Error(`POST /api/logout expected 200, got ${logout.status}`);
      }

      const afterLogout = await fetchDirect(session.atelier, "/v1/tip", {
        method: "GET",
        headers: { Authorization: bearerAuthorizationHeader(session.jwt) },
      });
      if (afterLogout.status !== 401) {
        throw new Error(
          `GET /v1/tip after logout expected 401, got ${afterLogout.status}`,
        );
      }

      return pass(
        testName,
        "atelier federated login, tip probe, and logout succeeded",
        { tip: tip.body.sha },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },

  testAtelierAuthenticatedReads: async () => {
    const testName = "testAtelierAuthenticatedReads";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      const { atelier } = session;

      const tipSha = await fetchTipSha(client, atelier);
      testData.tip = tipSha;

      const list = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/pieces?kind=work&status=Open&limit=5&offset=0",
      );
      if (list.status !== 200 || !Array.isArray(list.body?.pieces)) {
        throw new Error(`GET /v1/pieces expected pieces[], got HTTP ${list.status}`);
      }
      const slim = list.body.pieces[0];
      if (slim && (slim.notes !== undefined || slim.events !== undefined)) {
        throw new Error("Default list rows must omit notes and events");
      }

      const fat = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/pieces?kind=work&include=notes,events&limit=1",
      );
      if (fat.status !== 200) {
        throw new Error(`GET /v1/pieces include=notes,events failed: HTTP ${fat.status}`);
      }

      const search = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/pieces?q=atelier&limit=5",
      );
      if (search.status !== 200) {
        throw new Error(`GET /v1/pieces?q= failed: HTTP ${search.status}`);
      }

      for (const id of ["atelier", "WORKFLOW"]) {
        const piece = await atelierRequest(
          client,
          atelier,
          "GET",
          `/v1/pieces/${id}`,
        );
        if (piece.status !== 200 || piece.body?.piece?.id !== id) {
          throw new Error(`GET /v1/pieces/${id} expected piece, got HTTP ${piece.status}`);
        }
      }

      const workId = list.body.pieces[0]?.id || "atelier";
      const history = await atelierRequest(
        client,
        atelier,
        "GET",
        `/v1/pieces/${workId}/history`,
      );
      if (history.status !== 200 || !Array.isArray(history.body?.commits)) {
        throw new Error(`GET /v1/pieces/${workId}/history failed: HTTP ${history.status}`);
      }

      const historyById = await atelierRequest(
        client,
        atelier,
        "GET",
        `/v1/history?id=${encodeURIComponent(workId)}`,
      );
      if (historyById.status !== 200) {
        throw new Error(`GET /v1/history?id= failed: HTTP ${historyById.status}`);
      }

      const commits = history.body.commits || [];
      if (commits.length >= 1 && commits[0]?.sha) {
        const historical = await atelierRequest(
          client,
          atelier,
          "GET",
          `/v1/pieces/${encodeURIComponent(workId)}?at=${encodeURIComponent(commits[0].sha)}`,
        );
        if (historical.status !== 200 && historical.status !== 404) {
          throw new Error(`historical read unexpected HTTP ${historical.status}`);
        }
      }
      if (commits.length >= 2 && commits[0]?.sha && commits[1]?.sha) {
        const diff = await atelierRequest(
          client,
          atelier,
          "GET",
          `/v1/pieces/${encodeURIComponent(workId)}/diff?from=${encodeURIComponent(commits[1].sha)}&to=${encodeURIComponent(commits[0].sha)}`,
        );
        if (diff.status !== 200 && diff.status !== 404) {
          throw new Error(`diff unexpected HTTP ${diff.status}`);
        }
      }

      const attestations = await atelierRequest(
        client,
        atelier,
        "GET",
        `/v1/pieces/${encodeURIComponent(workId)}/attestations`,
      );
      if (attestations.status !== 200) {
        throw new Error(`attestations failed: HTTP ${attestations.status}`);
      }

      const drift = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/workflow/drift",
      );
      if (drift.status !== 200) {
        throw new Error(`workflow drift failed: HTTP ${drift.status}`);
      }
      const findings = Array.isArray(drift.body?.findings) ? drift.body.findings : [];
      const errors = findings.filter((finding) => finding?.severity === "error");
      if (errors.length > 0) {
        throw new Error(`workflow drift reported ${errors.length} error finding(s)`);
      }

      const feed = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/feed?limit=5",
      );
      if (feed.status !== 200 || !Array.isArray(feed.body?.events)) {
        throw new Error(`GET /v1/feed failed: HTTP ${feed.status}`);
      }

      const feedHealth = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/feed/health",
      );
      if (feedHealth.status !== 200 || typeof feedHealth.body?.healthy !== "boolean") {
        throw new Error(`GET /v1/feed/health failed: HTTP ${feedHealth.status}`);
      }

      const watches = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/feed/watches",
      );
      if (watches.status !== 200) {
        throw new Error(`GET /v1/feed/watches failed: HTTP ${watches.status}`);
      }

      const proposals = await atelierRequest(
        client,
        atelier,
        "GET",
        "/v1/proposals",
      );
      if (proposals.status !== 200 || !Array.isArray(proposals.body?.refs)) {
        throw new Error(`GET /v1/proposals failed: HTTP ${proposals.status}`);
      }

      return pass(
        testName,
        "atelier authenticated reads matched the contract",
        { workId, tip: tipSha },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },

  testAtelierReadNegatives: async () => {
    const testName = "testAtelierReadNegatives";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      const { atelier, jwt } = session;

      const unknownKey = await fetchDirect(atelier, "/v1/pieces?inspired_by=x", {
        headers: { Authorization: bearerAuthorizationHeader(jwt) },
      });
      const unknownKeyBody = await readJson(unknownKey);
      if (unknownKey.status !== 400 || errorCode(unknownKeyBody) !== "INVALID_FIELD") {
        throw new Error(
          `unknown query key expected 400 INVALID_FIELD, got ${unknownKey.status} ${errorCode(unknownKeyBody)}`,
        );
      }

      const badSort = await fetchDirect(atelier, "/v1/pieces?sort=priority", {
        headers: { Authorization: bearerAuthorizationHeader(jwt) },
      });
      if (badSort.status !== 400) {
        throw new Error(`bad sort expected 400, got ${badSort.status}`);
      }

      const badLimit = await fetchDirect(atelier, "/v1/pieces?limit=0", {
        headers: { Authorization: bearerAuthorizationHeader(jwt) },
      });
      if (badLimit.status !== 400) {
        throw new Error(`limit=0 expected 400, got ${badLimit.status}`);
      }

      const missing = await fetchDirect(atelier, `/v1/pieces/${MISSING_PIECE_ID}`, {
        headers: { Authorization: bearerAuthorizationHeader(jwt) },
      });
      if (missing.status !== 404) {
        throw new Error(`missing piece expected 404, got ${missing.status}`);
      }

      const crossActor = await fetchDirect(atelier, "/v1/proposals?actor=not-the-caller", {
        headers: { Authorization: bearerAuthorizationHeader(jwt) },
      });
      if (crossActor.status !== 403) {
        throw new Error(`cross-actor proposals expected 403, got ${crossActor.status}`);
      }

      return pass(
        testName,
        "atelier read negatives matched the contract",
        {},
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },

  testAtelierFilesignDryRun: async () => {
    const testName = "testAtelierFilesignDryRun";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      const { atelier, jwt } = session;
      const tip = await fetchTipSha(client, atelier);

      const unsigned = await fetchDirect(atelier, "/v1/filesign/verify", {
        method: "POST",
        headers: {
          Authorization: bearerAuthorizationHeader(jwt),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          op: "create_work",
          beneficiary: "probe",
          summary: "filesign dry-run",
          success_criteria: "no commit",
          base_sha: tip,
        }),
      });
      const unsignedBody = await readJson(unsigned);
      if (unsigned.status !== 200) {
        throw new Error(`unsigned filesign dry-run expected 200, got ${unsigned.status}`);
      }
      if (!unsignedBody?.canonical_request || !unsignedBody?.hash) {
        throw new Error("unsigned filesign dry-run missing canonical_request/hash");
      }
      if (unsignedBody?.report?.verified !== false) {
        throw new Error("unsigned filesign dry-run expected report.verified false");
      }

      const malformed = await fetchDirect(atelier, "/v1/filesign/verify", {
        method: "POST",
        headers: {
          Authorization: bearerAuthorizationHeader(jwt),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          op: "create_work",
          beneficiary: "probe",
          summary: "filesign dry-run",
          success_criteria: "no commit",
          base_sha: tip,
          filesign: { envelope: null, agentSig: "x", publicKey: "y" },
        }),
      });
      const malformedBody = await readJson(malformed);
      if (malformed.status === 500) {
        throw new Error("malformed filesign must not return 500");
      }
      if (malformed.status !== 400 || errorCode(malformedBody) !== "INVALID_SIGNATURE") {
        throw new Error(
          `malformed filesign expected 400 INVALID_SIGNATURE, got ${malformed.status} ${errorCode(malformedBody)}`,
        );
      }

      const tipAfter = await fetchTipSha(client, atelier);
      if (tipAfter !== tip) {
        throw new Error("filesign dry-run moved atelier tip");
      }

      return pass(
        testName,
        "filesign dry-run verified without committing",
        { tip },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },

  testAtelierMutationRejectsDoNotCommit: async () => {
    const testName = "testAtelierMutationRejectsDoNotCommit";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      const { atelier, jwt } = session;
      const tip = await fetchTipSha(client, atelier);

      const unauth = await fetchDirect(atelier, "/v1/work", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (unauth.status !== 401) {
        throw new Error(`unauthenticated POST /v1/work expected 401, got ${unauth.status}`);
      }

      const missingCas = await fetchDirect(atelier, "/v1/work", {
        method: "POST",
        headers: {
          Authorization: bearerAuthorizationHeader(jwt),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      if (missingCas.status < 400) {
        throw new Error(`POST /v1/work without fields expected 4xx, got ${missingCas.status}`);
      }

      const invalidBody = await fetchDirect(atelier, "/v1/work", {
        method: "POST",
        headers: {
          Authorization: bearerAuthorizationHeader(jwt),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ base_sha: tip }),
      });
      if (invalidBody.status < 400) {
        throw new Error(
          `POST /v1/work missing required fields expected 4xx, got ${invalidBody.status}`,
        );
      }

      const missingEvent = await fetchDirect(
        atelier,
        `/v1/work/${MISSING_PIECE_ID}/events/complete`,
        {
          method: "POST",
          headers: {
            Authorization: bearerAuthorizationHeader(jwt),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ base_sha: tip }),
        },
      );
      if (missingEvent.status < 400) {
        throw new Error(
          `event on missing piece expected 4xx, got ${missingEvent.status}`,
        );
      }

      const tipAfter = await fetchTipSha(client, atelier);
      if (tipAfter !== tip) {
        throw new Error(
          `reject-only mutation probes moved tip from ${tip} to ${tipAfter}`,
        );
      }

      return pass(
        testName,
        "rejected atelier mutations left tip unchanged",
        { tip },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },

  testAtelierMcpReadOnly: async () => {
    const testName = "testAtelierMcpReadOnly";
    const testData = { endpoint: resolveAtelierEndpoint() };
    let client;
    try {
      const session = await loginAtelier();
      client = session.client;
      const { atelier, jwt } = session;

      const initialize = await fetchDirect(atelier, "/mcp", {
        method: "POST",
        headers: {
          Authorization: bearerAuthorizationHeader(jwt),
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "api-test-scaffold", version: "0" },
          },
        }),
      });
      const initializeText = await initialize.text();
      if (initialize.status !== 200) {
        throw new Error(`MCP initialize expected 200, got ${initialize.status}`);
      }
      const sessionId = initialize.headers.get("mcp-session-id");

      const listHeaders = {
        Authorization: bearerAuthorizationHeader(jwt),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (sessionId) listHeaders["mcp-session-id"] = sessionId;

      const toolsList = await fetchDirect(atelier, "/mcp", {
        method: "POST",
        headers: listHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      });
      const toolsText = await toolsList.text();
      if (toolsList.status !== 200) {
        throw new Error(`MCP tools/list expected 200, got ${toolsList.status}`);
      }

      const expectedTools = (federatedSwagger.info["x-mcpTools"] || []).map(
        (tool) => tool.name,
      );
      const haystack = `${initializeText}\n${toolsText}`;
      const missing = expectedTools.filter((name) => !haystack.includes(`"${name}"`) && !haystack.includes(name));
      if (missing.length > 0) {
        throw new Error(`MCP tools/list missing: ${missing.join(", ")}`);
      }

      return pass(
        testName,
        "atelier MCP initialize and tools/list succeeded",
        { tools: expectedTools.length, session: !!sessionId },
        testData,
      );
    } catch (error) {
      return fail(testName, error, testData);
    } finally {
      if (client) {
        try {
          client.clearSession();
        } catch (_cleanupError) {
          /* best-effort */
        }
      }
    }
  },
};

module.exports = atelierApiTests;
