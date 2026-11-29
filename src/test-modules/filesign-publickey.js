/**
 * File-sign + publickey surface from api-docs/target-swagger.json.
 * Positive/negative coverage for:
 *   GET  /api/filesign/api-pubkey
 *   POST /api/filesign/check-hmac
 *   GET  /api/publickey/rodit_token
 *   GET  /api/publickey/rodit_key_timeline
 *   GET  /api/publickey/status
 * Leverages @rodit/sign-file, @rodit/verify-signature, @rodit/hola-client,
 * and @rodit/rodit-auth-be api_fetchpublickeybytes.
 */

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { ulid } = require("ulid");
const { logger, api_fetchpublickeybytes } = require("@rodit/rodit-auth-be");
const { createHola, buildAndSign, nearPrivateKeyToSigningSecretKey } = require("@rodit/hola-client");
const { signFile } = require("@rodit/sign-file");
const {
  fetchApiPubkey,
  checkHmacIssuance,
  verifyFile,
  verifyPackage,
} = require("@rodit/verify-signature");
const {
  captureTestData,
  getRoditClientForTest,
  fetchDirect,
  fetchDirectWithRateLimitRetry,
} = require("./test-utils");
const {
  loadPrimaryNearCredentials,
  primaryCredentialsAvailable,
} = require("../test-utils/near-test-credentials");
const { readResponseBodySafe, hasStructuredErrorPayload } = require("./openapi-contract-helpers");

const MODULE = "filesignPublickey";
const TOKEN_ID_RE = /^[a-z]{12}$/;

async function resolveOwnTokenId(client) {
  const identity = await client.request("GET", "/api/me/identity");
  const tokenId = String(identity?.tokenId || "").toLowerCase();
  if (!TOKEN_ID_RE.test(tokenId)) {
    throw new Error(`Unable to resolve own Passport tokenId (got ${tokenId || "empty"})`);
  }
  return tokenId;
}

/**
 * Positive: GET /api/filesign/api-pubkey (public) returns tokenId + publicKey.
 * Also exercises @rodit/verify-signature fetchApiPubkey helper.
 */
async function testFilesignApiPubkeyPositive(apiEndpoint) {
  const testName = "testFilesignApiPubkeyPositive";
  const testData = { apiEndpoint, probes: [] };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  try {
    const response = await fetchDirectWithRateLimitRetry(apiEndpoint, "/api/filesign/api-pubkey", {
      method: "GET",
      headers: { Accept: "application/json", "X-Request-ID": ulid() },
    });
    const body = await readResponseBodySafe(response);
    testData.status = response.status;
    testData.body = body;

    if (response.status === 503) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: true,
          skipped: true,
          message: "API Passport signing material unavailable (503) — accepted per swagger",
          details: {
            whatHappened: "GET /api/filesign/api-pubkey returned 503",
            specRequires: "503 when API Passport signing material unavailable",
          },
        },
        testData,
      );
    }

    if (response.status !== 200 || !body || typeof body !== "object") {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `Expected 200 api-pubkey JSON, got ${response.status}`,
          details: {
            whatHappened: `HTTP ${response.status}`,
            specRequires: "200 with tokenId, publicKey, requestId",
          },
        },
        testData,
      );
    }

    const missing = ["tokenId", "publicKey", "requestId"].filter(
      (field) => body[field] === undefined || body[field] === null || body[field] === "",
    );
    if (missing.length > 0) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `Missing required fields: ${missing.join(", ")}`,
        },
        testData,
      );
    }

    const helperKey = await fetchApiPubkey(apiEndpoint);
    testData.helperKey = helperKey ? `${String(helperKey).slice(0, 12)}…` : null;
    if (!helperKey || helperKey !== body.publicKey) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: "fetchApiPubkey helper did not return the same publicKey as the HTTP response",
        },
        testData,
      );
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "filesign api-pubkey returns Passport key; verify-signature helper matches",
        details: {
          whatHappened: "200 with tokenId/publicKey/requestId; fetchApiPubkey matched",
          specRequires: "GET /api/filesign/api-pubkey public 200 schema",
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

/**
 * Negative: POST /api/filesign/check-hmac with missing/invalid body → 400 (or 503 if unset).
 */
async function testFilesignCheckHmacNegative(apiEndpoint) {
  const testName = "testFilesignCheckHmacNegative";
  const testData = { apiEndpoint, probes: [] };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  try {
    const cases = [
      {
        name: "empty_object",
        body: {},
        accept: (status) => status === 400 || status === 503,
      },
      {
        name: "missing_noncetsHex",
        body: {
          blockHash: "a".repeat(44),
          timestamp: new Date().toISOString(),
        },
        accept: (status) => status === 400 || status === 503,
      },
      {
        name: "wrong_content_type",
        body: "not-json",
        contentType: "text/plain",
        accept: (status) => status === 400 || status === 415 || status === 503,
      },
    ];

    for (const probe of cases) {
      const response = await fetchDirect(apiEndpoint, "/api/filesign/check-hmac", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": probe.contentType || "application/json",
          "X-Request-ID": ulid(),
        },
        body: typeof probe.body === "string" ? probe.body : JSON.stringify(probe.body),
      });
      const body = await readResponseBodySafe(response);
      const ok = probe.accept(response.status);
      testData.probes.push({
        name: probe.name,
        status: response.status,
        code: body?.error?.code || null,
        passed: ok,
      });
      if (!ok) {
        return captureTestData(
          testName,
          MODULE,
          {
            passed: false,
            error: `${probe.name}: expected 400/415/503, got ${response.status}`,
            details: testData.probes,
          },
          testData,
        );
      }
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "check-hmac rejects invalid input (or 503 when watermark unset)",
        details: {
          whatHappened: "Invalid HMAC check bodies rejected",
          specRequires: "400 invalid input / 503 watermark secret unset",
          probes: testData.probes,
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

/**
 * Positive: holanonce → check-hmac when blockHash present; otherwise skip with note.
 * Uses @rodit/verify-signature checkHmacIssuance.
 */
async function testFilesignCheckHmacPositive(apiEndpoint) {
  const testName = "testFilesignCheckHmacPositive";
  const testData = { apiEndpoint };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  try {
    const client = await getRoditClientForTest();
    await client.login_server();
    const nonce = await client.request("GET", "/api/holanonce16ts");
    testData.nonce = {
      hasBlockHash: Boolean(nonce?.blockHash),
      hasApiChallenge: Boolean(nonce?.apiChallenge),
      noncetsHex: nonce?.noncetsHex ? String(nonce.noncetsHex).slice(0, 8) + "…" : null,
    };

    if (!nonce?.blockHash || !nonce?.noncetsHex || !nonce?.timestamp) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: true,
          skipped: true,
          message: "holanonce lacked blockHash — HMAC issuance path not available on this host",
          details: {
            whatHappened: "GET /api/holanonce16ts returned no blockHash watermark tip",
            specRequires: "check-hmac needs blockHash + timestamp + noncetsHex",
          },
        },
        testData,
      );
    }

    const hmac = await checkHmacIssuance({
      baseUrl: apiEndpoint,
      blockHash: nonce.blockHash,
      timestamp: nonce.timestamp,
      noncetsHex: nonce.noncetsHex,
    });
    testData.hmac = hmac;

    if (hmac.unavailable) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: true,
          skipped: true,
          message: "HMAC watermark secret unset (503) — accepted per swagger",
          details: {
            whatHappened: "check-hmac returned unavailable",
            specRequires: "503 when watermark secret unset",
          },
        },
        testData,
      );
    }

    if (!hmac.checked) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `HMAC check did not complete: ${hmac.reason || "unknown"}`,
        },
        testData,
      );
    }

    // Fresh nonce from this API should match when secret is configured.
    if (!hmac.ok) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: "Fresh holanonce failed HMAC re-derive (ok=false)",
        },
        testData,
      );
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "check-hmac confirms holanonce watermark issuance",
        details: {
          whatHappened: "POST /api/filesign/check-hmac ok=true for live holanonce",
          specRequires: "200 HMAC comparison result with ok/checked",
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

/**
 * Positive + negative: GET /api/publickey/rodit_token
 * Positive via HTTP and api_fetchpublickeybytes; negatives for missing/invalid token_id.
 */
async function testPublickeyRoditTokenPositiveNegative(apiEndpoint) {
  const testName = "testPublickeyRoditTokenPositiveNegative";
  const testData = { apiEndpoint, probes: [] };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  try {
    const client = await getRoditClientForTest();
    await client.login_server();
    const tokenId = await resolveOwnTokenId(client);
    testData.tokenId = tokenId;

    const previousBase = process.env.IDENTYCLAW_API_BASE;
    process.env.IDENTYCLAW_API_BASE = apiEndpoint;
    let sdkLookup;
    try {
      sdkLookup = await api_fetchpublickeybytes({ token_id: tokenId });
    } finally {
      if (previousBase === undefined) {
        delete process.env.IDENTYCLAW_API_BASE;
      } else {
        process.env.IDENTYCLAW_API_BASE = previousBase;
      }
    }
    testData.sdkLookup = {
      token_id: sdkLookup?.token_id,
      hasPublicKey: Boolean(sdkLookup?.publicKey),
      hasOwner: Boolean(sdkLookup?.owner_id),
      source: sdkLookup?.source || null,
    };
    if (!sdkLookup?.owner_id || !sdkLookup?.token_id) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: "api_fetchpublickeybytes did not return token_id/owner_id",
        },
        testData,
      );
    }

    const positive = await fetchDirectWithRateLimitRetry(
      apiEndpoint,
      `/api/publickey/rodit_token?token_id=${encodeURIComponent(tokenId)}`,
      { method: "GET", headers: { Accept: "application/json", "X-Request-ID": ulid() } },
    );
    const positiveBody = await readResponseBodySafe(positive);
    testData.probes.push({
      name: "own_token",
      status: positive.status,
      passed:
        positive.status === 200 &&
        positiveBody?.token_id === tokenId &&
        Boolean(positiveBody?.owner_id) &&
        Boolean(positiveBody?.requestId),
    });
    if (!testData.probes[0].passed) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `Own token publickey lookup failed: HTTP ${positive.status}`,
          details: { body: positiveBody, probes: testData.probes },
        },
        testData,
      );
    }

    const negatives = [
      {
        name: "missing_token_id",
        path: "/api/publickey/rodit_token",
        expect: (status) => status === 400,
      },
      {
        name: "invalid_token_id",
        path: "/api/publickey/rodit_token?token_id=NOTVALID",
        expect: (status) => status === 400,
      },
      {
        name: "unknown_token_id",
        path: "/api/publickey/rodit_token?token_id=zzzzzzzzzzzz",
        expect: (status) => status === 404 || status === 400 || status === 502,
      },
    ];

    for (const probe of negatives) {
      const response = await fetchDirect(apiEndpoint, probe.path, {
        method: "GET",
        headers: { Accept: "application/json", "X-Request-ID": ulid() },
      });
      const body = await readResponseBodySafe(response);
      const passed = probe.expect(response.status);
      testData.probes.push({
        name: probe.name,
        status: response.status,
        code: body?.error?.code || null,
        structured: hasStructuredErrorPayload(body),
        passed,
      });
      if (!passed) {
        return captureTestData(
          testName,
          MODULE,
          {
            passed: false,
            error: `${probe.name}: unexpected HTTP ${response.status}`,
            details: testData.probes,
          },
          testData,
        );
      }
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "publickey/rodit_token positive + negatives; api_fetchpublickeybytes works",
        details: {
          whatHappened: "Own token 200; missing/invalid/unknown rejected",
          specRequires: "GET /api/publickey/rodit_token public lookup contract",
          probes: testData.probes,
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

/**
 * Positive + negative: GET /api/publickey/rodit_key_timeline and /status.
 */
async function testPublickeyTimelineAndStatus(apiEndpoint) {
  const testName = "testPublickeyTimelineAndStatus";
  const testData = { apiEndpoint, probes: [] };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  try {
    const client = await getRoditClientForTest();
    await client.login_server();
    const tokenId = await resolveOwnTokenId(client);

    const timeline = await fetchDirectWithRateLimitRetry(
      apiEndpoint,
      `/api/publickey/rodit_key_timeline?token_id=${encodeURIComponent(tokenId)}&limit=10`,
      { method: "GET", headers: { Accept: "application/json", "X-Request-ID": ulid() } },
    );
    const timelineBody = await readResponseBodySafe(timeline);
    const timelineOk =
      timeline.status === 200 &&
      timelineBody &&
      typeof timelineBody === "object" &&
      Array.isArray(timelineBody.events) &&
      Boolean(timelineBody.requestId);
    testData.probes.push({
      name: "timeline_own",
      status: timeline.status,
      events: Array.isArray(timelineBody?.events) ? timelineBody.events.length : null,
      passed: timelineOk,
    });
    if (!timelineOk) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `timeline expected 200 with events[], got ${timeline.status}`,
          details: testData.probes,
        },
        testData,
      );
    }

    const badTimeline = await fetchDirect(
      apiEndpoint,
      "/api/publickey/rodit_key_timeline?token_id=BAD",
      { method: "GET", headers: { Accept: "application/json", "X-Request-ID": ulid() } },
    );
    testData.probes.push({
      name: "timeline_invalid_token",
      status: badTimeline.status,
      passed: badTimeline.status === 400,
    });
    if (badTimeline.status !== 400) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `invalid timeline token_id expected 400, got ${badTimeline.status}`,
          details: testData.probes,
        },
        testData,
      );
    }

    const statusRes = await fetchDirectWithRateLimitRetry(apiEndpoint, "/api/publickey/status", {
      method: "GET",
      headers: { Accept: "application/json", "X-Request-ID": ulid() },
    });
    const statusBody = await readResponseBodySafe(statusRes);
    const statusOk =
      statusRes.status === 200 &&
      statusBody &&
      typeof statusBody === "object" &&
      Boolean(statusBody.requestId);
    testData.probes.push({
      name: "status",
      status: statusRes.status,
      hasIngest: statusBody?.ingest != null,
      hasRefresh: statusBody?.refresh != null,
      passed: statusOk,
    });
    if (!statusOk) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `publickey/status expected 200, got ${statusRes.status}`,
          details: testData.probes,
        },
        testData,
      );
    }

    // Negative: unsupported method on publickey status
    const postStatus = await fetchDirect(apiEndpoint, "/api/publickey/status", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-ID": ulid() },
      body: JSON.stringify({ probe: true }),
    });
    testData.probes.push({
      name: "status_post_rejected",
      status: postStatus.status,
      passed: postStatus.status === 404 || postStatus.status === 405 || postStatus.status === 501,
    });
    if (!testData.probes[testData.probes.length - 1].passed) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `POST /api/publickey/status should be rejected, got ${postStatus.status}`,
          details: testData.probes,
        },
        testData,
      );
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "publickey timeline + status positives; invalid/method negatives",
        details: {
          whatHappened: "Timeline/status 200; bad token_id 400; POST status rejected",
          specRequires: "GET /api/publickey/rodit_key_timeline and /status contracts",
          probes: testData.probes,
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

/**
 * Positive: @rodit/sign-file + @rodit/verify-signature round-trip (local crypto).
 * Negative: tampered package fails verifyPackage.
 * Also builds a HOLA via @rodit/hola-client as a package-smoke probe.
 */
async function testSignFileVerifyRoundTrip(apiEndpoint) {
  const testName = "testSignFileVerifyRoundTrip";
  const testData = { apiEndpoint };

  logger.info(`Starting test: ${testName}`, {
    component: "TestRunner",
    moduleName: MODULE,
    testName,
  });

  if (!primaryCredentialsAvailable()) {
    return captureTestData(
      testName,
      MODULE,
      {
        passed: false,
        error: "NEAR_CREDENTIALS_JSON_B64 required for sign-file round-trip",
      },
      testData,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "filesign-"));
  const samplePath = path.join(tmpDir, "sample.txt");

  try {
    fs.writeFileSync(samplePath, `identyclaw-filesign-probe-${ulid()}\n`, "utf8");

    const client = await getRoditClientForTest();
    const login = await client.login_server();
    const jwt = login?.jwt_token || (await client.getSessionToken());
    if (!jwt) {
      throw new Error("login_server did not yield jwt_token");
    }
    const tokenId = await resolveOwnTokenId(client);
    const credentials = loadPrimaryNearCredentials();
    const nearPrivateKey = credentials.private_key;

    // Smoke: hola-client can mint a line against this API.
    const holaResult = await createHola({
      nearPrivateKey,
      jwt,
      tokenId,
      baseUrl: apiEndpoint,
      recipient: "MUNDO",
    });
    testData.holaPrefix = String(holaResult.hola || "").slice(0, 40);
    if (!holaResult?.hola || !String(holaResult.hola).startsWith("HOLA/")) {
      return captureTestData(
        testName,
        MODULE,
        { passed: false, error: "createHola did not return a HOLA line" },
        testData,
      );
    }

    // Also exercise buildAndSign with the same nonce material.
    const secretKey = nearPrivateKeyToSigningSecretKey(nearPrivateKey);
    const rebuilt = buildAndSign({
      recipient: "MUNDO",
      tokenId,
      timestamp: holaResult.timestamp,
      noncetsHex: holaResult.noncetsHex,
      privateKey: secretKey,
    });
    testData.holaRebuildMatches = rebuilt.hola === holaResult.hola;

    const signed = await signFile({
      path: samplePath,
      addressee: "MUNDO",
      nearPrivateKey,
      roditId: tokenId,
      jwt,
      baseUrl: apiEndpoint,
      allowLegacy: true,
      filename: "sample.txt",
      mediaType: "text/plain",
    });
    testData.signOk = Boolean(signed?.ok);
    testData.watermark = signed?.watermark || null;

    if (!signed?.ok || !signed?.package) {
      return captureTestData(
        testName,
        MODULE,
        { passed: false, error: "signFile did not return ok package" },
        testData,
      );
    }

    const report = await verifyFile({
      path: samplePath,
      sig: signed.package,
      baseUrl: apiEndpoint,
      skipHmacApi: true,
      expectedAddressee: "MUNDO",
    });
    testData.verify = {
      ok: report.ok,
      verified: report.verified,
      challengePath: report.challengePath || null,
      reasons: (report.reasons || []).slice(0, 5),
    };

    if (!report.ok || !report.verified) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: `verifyFile failed: ${(report.reasons || []).join("; ") || "unknown"}`,
          details: testData.verify,
        },
        testData,
      );
    }

    // Negative: tamper agentSig → verifyPackage fails.
    const tampered = JSON.parse(JSON.stringify(signed.package));
    const sig = String(tampered.agentSig || "");
    tampered.agentSig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    const bad = verifyPackage({
      package: tampered,
      path: samplePath,
      expectedAddressee: "MUNDO",
    });
    testData.tamperRejected = bad.ok === false || bad.verified === false;
    if (!testData.tamperRejected) {
      return captureTestData(
        testName,
        MODULE,
        {
          passed: false,
          error: "Tampered agentSig unexpectedly verified",
          details: { bad },
        },
        testData,
      );
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "sign-file + verify-signature round-trip; tamper rejected; hola-client ok",
        details: {
          whatHappened: "Detached package verified; tampered sig failed; createHola succeeded",
          specRequires: "Client-side filesign.v1 using holanonce + local Ed25519",
          holaRebuildMatches: testData.holaRebuildMatches,
          watermark: testData.watermark,
        },
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

/**
 * Negative: GET /api/filesign/api-pubkey rejects unsupported methods.
 */
async function testFilesignUnsupportedMethods(apiEndpoint) {
  const testName = "testFilesignUnsupportedMethods";
  const testData = { apiEndpoint, probes: [] };

  try {
    for (const pathName of ["/api/filesign/api-pubkey", "/api/publickey/status"]) {
      const response = await fetchDirect(apiEndpoint, pathName, {
        method: "DELETE",
        headers: { "X-Request-ID": ulid() },
      });
      const passed =
        response.status === 404 || response.status === 405 || response.status === 501;
      testData.probes.push({ path: pathName, status: response.status, passed });
      if (!passed) {
        return captureTestData(
          testName,
          MODULE,
          {
            passed: false,
            error: `DELETE ${pathName} accepted with HTTP ${response.status}`,
            details: testData.probes,
          },
          testData,
        );
      }
    }

    return captureTestData(
      testName,
      MODULE,
      {
        passed: true,
        message: "filesign/publickey GET-only routes reject DELETE",
        details: testData.probes,
      },
      testData,
    );
  } catch (error) {
    return captureTestData(
      testName,
      MODULE,
      { passed: false, error: error.message, stack: error.stack },
      testData,
    );
  }
}

module.exports = {
  testFilesignApiPubkeyPositive,
  testFilesignCheckHmacNegative,
  testFilesignCheckHmacPositive,
  testPublickeyRoditTokenPositiveNegative,
  testPublickeyTimelineAndStatus,
  testSignFileVerifyRoundTrip,
  testFilesignUnsupportedMethods,
};
