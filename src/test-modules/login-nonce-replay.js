/**
 * Login-challenge replay matrix — @rodit/rodit-auth-be 12.1.0 mandatory nonce.
 * Test home for the breaking change tracked in atelier piece venue-gear-filth
 * (closes CodeCome CC-0001 with run evidence; coordination: vegan-cramp-boots).
 *
 * Cases (per the piece):
 *   1. stale replay body → fail
 *   2. fresh-within-window legacy body WITHOUT nonce → fail 400 LOGIN_NONCE_REQUIRED
 *   3. nonce reuse → fail LOGIN_NONCE_REPLAY (single-use consumption)
 *   4. TTL/expiry boundaries → expired nonce entries are purged and usable again
 *   5. happy path with nonce → JWT
 *
 * Run standalone against any ^11 deployment (server challenge route returning nonce):
 *   node src/test-modules/login-nonce-replay.js [base-url]
 *   (default: ATELIER_BASE or https://atelier.dihola.io:8787)
 *
 * Case 5 needs NEAR_CREDENTIALS_JSON_B64 (+ NEAR_RPC_URL) in the environment —
 * e.g. node --env-file=$HOME/api-test-scaffold-app/secrets/secrets.env … — and is
 * reported as skipped when credentials are absent or the peer does not recognise
 * the client RODiT (a registration concern, not a nonce defect).
 */

"use strict";

const { execFile } = require("child_process");
const path = require("path");
const { ulid } = require("ulid");
const { logger } = require("../../sdk");
const {
  generateLoginNonce,
  tryConsumeLoginNonce,
} = require("../../sdk/lib/auth/login-nonce");
const config = require("../../sdk/services/configsdk");
const { ensureProtocol } = require("../../sdk/services/utils");
const { captureTestData } = require("./test-utils");

const DEFAULT_ATELIER_PEER = "https://atelier.dihola.io:8787";

function resolveFederatedPeerBaseUrl() {
  const configured = config.get(
    "API_DEFAULT_OPTIONS.FEDERATED_LOGIN_API_ENDPOINT",
    DEFAULT_ATELIER_PEER,
  );
  return ensureProtocol(configured || DEFAULT_ATELIER_PEER);
}

function wrapLiveNonceCase(testName, runner) {
  return async () => {
    const baseUrl = resolveFederatedPeerBaseUrl();
    const result = await runner(baseUrl);
    if (result?.skipped) {
      return null;
    }
    return captureTestData(
      testName,
      MODULE_NAME,
      {
        passed: !!result?.passed,
        error: result?.error || result?.reason || null,
        details: result,
      },
      { endpoint: baseUrl, ...result },
    );
  };
}

function wrapLocalNonceCase(testName, runner) {
  return async () => {
    const result = await runner();
    return captureTestData(
      testName,
      MODULE_NAME,
      {
        passed: !!result?.passed,
        error: result?.error || null,
        details: result,
      },
      result || {},
    );
  };
}

const MODULE_NAME = "login-nonce-replay";
const STALE_OFFSET_SECONDS = 3600; // 1h stale — well past the 300s default max-age

function randomSignature() {
  return Buffer.from(cryptoRandomBytes(64)).toString("base64url");
}

function cryptoRandomBytes(length) {
  // crypto is required lazily so the module import stays side-effect free
  // for in-process consumers that never hit the live cases.
  return (require("crypto").randomBytes)(length);
}

async function fetchChallenge(baseUrl) {
  const response = await fetch(`${baseUrl}/api/login/timestamp`, {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": "RODiT-SDK" },
  });
  if (!response.ok) {
    throw new Error(`GET /api/login/timestamp failed: HTTP ${response.status}`);
  }
  const data = await response.json();
  if (typeof data?.timestamp !== "number" || !data?.timestamp_iso || !data?.nonce) {
    throw new Error("Login challenge response is missing timestamp/timestamp_iso/nonce");
  }
  return data;
}

/**
 * Case 1 — stale replay body (timestamp beyond max-age, nonce attached) must fail.
 */
async function staleReplayBodyFails(baseUrl) {
  const testName = "staleReplayBodyFails";
  const testData = { baseUrl };
  try {
    const challenge = await fetchChallenge(baseUrl);
    const response = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timestamp: Math.floor(Date.now() / 1000) - STALE_OFFSET_SECONDS,
        roditid: "login-nonce-matrix-stale",
        roditid_base64url_signature: randomSignature(),
        nonce: challenge.nonce,
      }),
    });
    testData.status = response.status;
    testData.body = await response.json().catch(() => null);
    testData.passed = !response.ok;
    if (response.ok) {
      testData.error = `Stale body was accepted (HTTP ${response.status})`;
    }
  } catch (error) {
    testData.passed = false;
    testData.error = error.message;
  }
  return testData;
}

/**
 * Case 2 — fresh legacy body WITHOUT nonce → 400 LOGIN_NONCE_REQUIRED.
 */
async function freshNoNonceBodyRejected(baseUrl) {
  const testName = "freshNoNonceBodyRejected";
  const testData = { baseUrl };
  try {
    const challenge = await fetchChallenge(baseUrl);
    const response = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timestamp: challenge.timestamp,
        roditid: "login-nonce-matrix-legacy",
        roditid_base64url_signature: randomSignature(),
      }),
    });
    testData.status = response.status;
    testData.body = await response.json().catch(() => null);
    testData.code = testData.body?.error?.code || null;
    testData.passed = response.status === 400 && testData.code === "LOGIN_NONCE_REQUIRED";
    if (!testData.passed) {
      testData.error = `Expected 400 LOGIN_NONCE_REQUIRED, got HTTP ${response.status} ${testData.code || "(no code)"}`;
    }
  } catch (error) {
    testData.passed = false;
    testData.error = error.message;
  }
  return testData;
}

/**
 * Case 3 — nonce reuse → LOGIN_NONCE_REPLAY (in-process single-use consumption).
 */
async function nonceReuseRejectedInProcess() {
  const testData = { mode: "in-process" };
  const nonce = generateLoginNonce();
  const firstConsume = tryConsumeLoginNonce("login-nonce-matrix", nonce);
  const replayConsume = tryConsumeLoginNonce("login-nonce-matrix", nonce);
  testData.firstConsume = firstConsume;
  testData.replayConsume = replayConsume;
  testData.passed = firstConsume === true && replayConsume === false;
  if (!testData.passed) {
    testData.error = "Expected first consume true and replay consume false (LOGIN_NONCE_REPLAY)";
  }
  return testData;
}

/**
 * Case 4 — TTL/expiry boundary (subprocess: TTL comes from env at config load).
 * With API_DEFAULT_OPTIONS_TIMESTAMP_MAX_AGE=1 a nonce is single-use within the
 * window and usable again once the entry expires and is purged.
 */
async function ttlExpiryBoundary() {
  const testData = { mode: "subprocess", ttlSeconds: 1 };
  const sdkRoot = path.join(__dirname, "..", "..", "sdk");
  const childScript = `
    const ln = require(${JSON.stringify(path.join(sdkRoot, "lib", "auth", "login-nonce"))});
    (async () => {
      const nonce = ln.generateLoginNonce();
      const first = ln.tryConsumeLoginNonce("ttl-case", nonce);
      const immediateSecond = ln.tryConsumeLoginNonce("ttl-case", nonce);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const afterTtl = ln.tryConsumeLoginNonce("ttl-case", nonce);
      console.log(JSON.stringify({ first, immediateSecond, afterTtl }));
    })();
  `;
  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        ["-e", childScript],
        {
          env: { ...process.env, API_DEFAULT_OPTIONS_TIMESTAMP_MAX_AGE: "1" },
          timeout: 15000,
        },
        (error, stdout, stderr) => {
          if (error && !stdout) {
            reject(new Error(stderr || error.message));
            return;
          }
          resolve(stdout);
        },
      );
    });
    const result = JSON.parse(stdout.trim().split("\n").pop());
    testData.first = result.first;
    testData.immediateSecond = result.immediateSecond;
    testData.afterTtl = result.afterTtl;
    testData.passed =
      result.first === true &&
      result.immediateSecond === false &&
      result.afterTtl === true;
    if (!testData.passed) {
      testData.error = "Expected single-use within TTL and re-usability after expiry";
    }
  } catch (error) {
    testData.passed = false;
    testData.error = error.message;
  }
  return testData;
}

/**
 * Case 5 — happy path with nonce → JWT (live, signed with the host client RODiT).
 * Skipped (not failed) when credentials are absent or the peer rejects the RODiT
 * for non-nonce reasons (registration scope, not a nonce defect).
 */
async function happyPathWithNonceMintsJwt(baseUrl) {
  const testData = { baseUrl };
  if (!process.env.NEAR_CREDENTIALS_JSON_B64) {
    testData.skipped = true;
    testData.passed = true;
    testData.reason = "NEAR_CREDENTIALS_JSON_B64 not set — provide host client RODiT credentials";
    return testData;
  }
  try {
    const { RoditClient } = require("../../sdk");
    const client = await RoditClient.create("client");
    const loginResult = await client.login_server({ apiEndpoint: baseUrl });
    testData.jwtMinted = Boolean(loginResult?.jwt_token);
    testData.failureReason = loginResult?.failureReason || loginResult?.error || null;
    if (testData.jwtMinted) {
      testData.passed = true;
    } else {
      const reason = String(testData.failureReason || "");
      const nonceRelated = /NONCE/.test(reason);
      if (!nonceRelated) {
        testData.passed = false;
        testData.error = `Peer did not recognise this client RODiT (${reason || "no reason"})`;
      } else {
        testData.passed = false;
        testData.error = `Happy path with nonce failed: ${reason}`;
      }
    }
  } catch (error) {
    testData.passed = false;
    testData.error = error.message;
  }
  return testData;
}

const loginNonceReplayMatrix = {
  testStaleReplayBodyFails: wrapLiveNonceCase(
    "testStaleReplayBodyFails",
    staleReplayBodyFails,
  ),
  testFreshNoNonceBodyRejected: wrapLiveNonceCase(
    "testFreshNoNonceBodyRejected",
    freshNoNonceBodyRejected,
  ),
  testNonceReuseRejectedInProcess: wrapLocalNonceCase(
    "testNonceReuseRejectedInProcess",
    nonceReuseRejectedInProcess,
  ),
  testTtlExpiryBoundary: wrapLocalNonceCase(
    "testTtlExpiryBoundary",
    ttlExpiryBoundary,
  ),
  testHappyPathWithNonceMintsJwt: wrapLiveNonceCase(
    "testHappyPathWithNonceMintsJwt",
    happyPathWithNonceMintsJwt,
  ),
};

module.exports = loginNonceReplayMatrix;

if (require.main === module) {
  const baseUrl = process.argv[2] || process.env.ATELIER_BASE || "https://atelier.dihola.io:8787";
  const live = baseUrl.startsWith("http");
  const cases = [
    ["1 stale replay body fails", () => staleReplayBodyFails(baseUrl)],
    ["2 fresh no-nonce body rejected", () => freshNoNonceBodyRejected(baseUrl)],
    ["3 nonce reuse rejected", () => nonceReuseRejectedInProcess()],
    ["4 TTL expiry boundary", () => ttlExpiryBoundary()],
    ["5 happy path with nonce mints JWT", () => happyPathWithNonceMintsJwt(baseUrl)],
  ];

  (async () => {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const [name, run] of cases) {
      const result = await run();
      if (result.skipped) {
        skipped += 1;
        console.log(`skipped ${name}: ${result.reason || result.error || ""}`);
      } else if (result.passed) {
        passed += 1;
        console.log(`ok ${name}`);
      } else {
        failed += 1;
        console.error(`not-passed ${name}: ${result.error || "no detail"}`);
      }
    }
    console.log(`login-nonce-replay-matrix vs ${baseUrl}: ${passed} passed, ${skipped} skipped, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  })();
}
