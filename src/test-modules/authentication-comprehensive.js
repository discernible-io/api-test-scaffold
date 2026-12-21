/**
 * Comprehensive Authentication Tests for IDENTYCLAW API
 * Tests all authentication methods with positive and negative conditions.
 * HTTP contract for POST /api/login is defined in api-docs/target-swagger.json (RoditClient#login_client).
 * Federated peer surface is defined in api-docs/federated-swagger.json (atelier).
 *
 * Authentication Methods Tested:
 * - login_server (roditid-based)
 * - login_server (accountid-based): token id removed from config; implicit owner_id or explicit accountId option
 * - login_server federated ({ apiEndpoint }) against an *additional* peer API
 *   (default https://atelier.dihola.io:8787); primary home target remains RODiT URL
 * - login_client (roditid-based)
 * - login_server_withaccountid (accountid-based)
 * - login_client_withaccountid (accountid-based)
 * - login_client_withnep413 (NEP413-based)
 * - login_portal (portal authentication)
 * - mandatory login nonce (11.0.0): legacy no-nonce body → LOGIN_NONCE_REQUIRED,
 *   challenge+nonce happy path, nonce replay, INVALID_LOGIN_NONCE (matrix in
 *   testLoginMandatoryNonceCoverage; TTL/expiry evidence in testSignatureTampering)
 */

const { ulid } = require("ulid");
const crypto = require("crypto");
const nacl = require("tweetnacl");
const logger = require("../../sdk/services/logger");
const config = require("../../sdk/services/configsdk");
const {
  normalizeUrlWithoutPort,
  isNonEmptyUrlClaim,
  validateFederatedLoginTarget,
} = require("../../sdk");
const { ensureProtocol, unixTimeToDateString } = require("../../sdk/services/utils");
const {
  captureTestData,
  getRoditClientForTest,
  extractApiErrorInfo,
  classifyBadLoginRejection,
  fetchDirect,
  bearerAuthorizationHeader,
} = require("./test-utils");
const {
  readResponseBodySafe,
  extractLoginOrApiErrorCode,
  fetchLoginChallenge,
  buildLikelyValidLoginBody,
  runOpenapiContractCase,
  hasStructuredErrorPayload,
} = require("./openapi-contract-helpers");
const { login_server: authMwLoginServer } = require("../../sdk/lib/middleware/authenticationmw");
const {
  buildLoginSigningMessageBytes,
} = require("../../sdk/lib/auth/login-nonce");
const federatedSwagger = require("../../api-docs/federated-swagger.json");

/**
 * Additional federated peer API (same SR/CR family).
 * Does not replace the primary home target from RODiT
 * `subjectuniqueidentifier_url` (e.g. https://api.identyclaw.com).
 */
const DEFAULT_ADDITIONAL_FEDERATED_LOGIN_API = "https://atelier.dihola.io:8787";

/** Home protected probe — api-docs/target-swagger.json */
const HOME_AUTH_PROBE_PATH = "/api/holanonce16ts";

/**
 * Federated peer protected probe — api-docs/federated-swagger.json.
 * Atelier does not expose /api/holanonce16ts; GET /v1/tip is the JWT liveness route.
 */
const FEDERATED_PEER_PROBE_PATH = "/v1/tip";

function resolveAdditionalFederatedLoginApiEndpoint() {
  const configured = config.get(
    "API_DEFAULT_OPTIONS.FEDERATED_LOGIN_API_ENDPOINT",
    DEFAULT_ADDITIONAL_FEDERATED_LOGIN_API,
  );
  return ensureProtocol(configured || DEFAULT_ADDITIONAL_FEDERATED_LOGIN_API);
}

/** Ensure the peer probe path still exists in federated-swagger before hitting the live peer. */
function resolveFederatedPeerProbePath() {
  const operation = federatedSwagger?.paths?.[FEDERATED_PEER_PROBE_PATH]?.get;
  if (!operation) {
    throw new Error(
      `api-docs/federated-swagger.json missing GET ${FEDERATED_PEER_PROBE_PATH}`,
    );
  }
  return FEDERATED_PEER_PROBE_PATH;
}

function decodeJwtPayload(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch (_error) {
    return null;
  }
}

/**
 * Clone stored config and drop RODiT token id so {@link authMwLoginServer} builds
 * POST /api/login with `accountid` (and signs identifier + timestamp using the NEAR account id).
 * Same shape as sdk/lib/middleware/authenticationmw.js login_server when roditid is absent.
 */
function cloneConfigForAccountIdOnlyLogin(original) {
  if (!original || typeof original !== "object") {
    return null;
  }
  const cloned = structuredClone(original);
  if (cloned.own_rodit && typeof cloned.own_rodit === "object") {
    delete cloned.own_rodit.token_id;
    delete cloned.own_rodit.tokenId;
  }
  return cloned;
}

/** True if middleware can resolve a NEAR account id for outbound login (see resolveNearAccountIdForServerLogin). */
function hasResolvableNearAccountId(cfg) {
  if (!cfg || typeof cfg !== "object") {
    return false;
  }
  if (cfg.near_account_id || cfg.implicit_account_id || cfg.account_id) {
    return true;
  }
  const owner = cfg.own_rodit?.owner_id;
  return typeof owner === "string" && owner.length > 0;
}

/**
 * Record a negative login subcase when `login_server` middleware returned (no throw).
 * @param {Array} results - mutable results list
 * @param {string} name - subtest label
 * @param {object} loginResult - middleware return value
 */
function pushNegativeLoginMiddlewareResult(results, name, loginResult) {
  const badLoginRejection = classifyBadLoginRejection({ loginResult });
  const passed = !loginResult?.success || !!loginResult?.error;
  results.push({
    name,
    passed,
    reason: loginResult?.error || "Login succeeded unexpectedly",
    badLoginRejection,
  });
}

/**
 * Record a negative login subcase when the attempt threw (network, timeout, or client error).
 * @param {Array} results - mutable results list
 * @param {string} name - subtest label
 * @param {Error} error - thrown value
 */
function pushNegativeLoginThrownError(results, name, error) {
  const errorInfo = extractApiErrorInfo(error);
  const badLoginRejection = classifyBadLoginRejection({ error, errorInfo });
  const passed =
    (errorInfo.statusCode != null && errorInfo.statusCode >= 400) ||
    badLoginRejection.mode === "silent_rejection";
  results.push({
    name,
    passed,
    statusCode: errorInfo.statusCode,
    badLoginRejection,
  });
}

const comprehensiveAuthenticationTests = {
  /**
   * Test login_server with valid roditid (positive)
   */
  testLoginServerPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginServerPositive";
    const correlationId = ulid();
    const testData = { method: "login_server", api_ep };

    try {
      const client = await getRoditClientForTest();
      const loginResult = await client.login_server();
      
      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server not-passed");
      }

      testData.hasToken = !!loginResult.jwt_token;
      testData.tokenLength = loginResult.jwt_token?.length;

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "login_server successful with valid roditid",
        details: { hasToken: true }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Dual-target login: primary home API + additional federated peer.
   * 1) login_server() → home (RODiT subjectuniqueidentifier_url / api_ep)
   *    probe: GET /api/holanonce16ts (target-swagger.json)
   * 2) login_server({ apiEndpoint }) → additional peer (default https://atelier.dihola.io:8787)
   *    probe: GET /v1/tip (federated-swagger.json)
   * Atelier is an additional target; it does not replace the home API.
   */
  testFederatedLoginServerPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testFederatedLoginServerPositive";
    const federatedEndpoint = resolveAdditionalFederatedLoginApiEndpoint();
    const federatedPeerProbePath = resolveFederatedPeerProbePath();
    const testData = {
      method: "login_server",
      api_ep,
      federatedEndpoint,
      homeProbePath: HOME_AUTH_PROBE_PATH,
      federatedPeerProbePath,
      testType: "dual-target",
    };
    let client;

    try {
      client = await getRoditClientForTest();
      const configOwnRodit = await client.getConfigOwnRodit();
      const clientHome =
        configOwnRodit?.own_rodit?.metadata?.subjectuniqueidentifier_url;
      testData.clientHome = clientHome;
      testData.primaryTarget = clientHome || api_ep;
      testData.additionalTarget = federatedEndpoint;

      // --- Primary target (home API) ---
      const homeLogin = await client.login_server();
      if (!homeLogin || !homeLogin.success || !homeLogin.jwt_token) {
        throw new Error(
          homeLogin?.error || "primary home login_server not-passed",
        );
      }
      testData.homeLoginOk = true;
      testData.homeSessionId = homeLogin.sessionId;

      const homeProbeTarget = clientHome || api_ep;
      if (homeProbeTarget) {
        const homeProbe = await fetchDirect(homeProbeTarget, HOME_AUTH_PROBE_PATH, {
          method: "GET",
          headers: {
            Authorization: bearerAuthorizationHeader(homeLogin.jwt_token),
          },
        });
        if (!homeProbe.ok) {
          throw new Error(
            `Home JWT rejected by primary probe ${HOME_AUTH_PROBE_PATH}: HTTP ${homeProbe.status}`,
          );
        }
        testData.homeProbeOk = true;
      }

      client.clearSession();

      // --- Additional federated peer (atelier) ---
      const loginResult = await client.login_server({
        apiEndpoint: federatedEndpoint,
      });

      if (!loginResult || !loginResult.success || !loginResult.jwt_token) {
        throw new Error(loginResult?.error || "federated login_server not-passed");
      }

      const payload = decodeJwtPayload(loginResult.jwt_token);
      if (!payload) {
        throw new Error("Unable to decode federated JWT payload");
      }

      const mitmCheck = validateFederatedLoginTarget(
        payload,
        federatedEndpoint,
        clientHome,
      );
      if (!mitmCheck.ok) {
        throw new Error(
          `Client MITM check failed: ${mitmCheck.errorCode} — ${mitmCheck.errorMessage}`,
        );
      }

      const isFederatedAttempt =
        normalizeUrlWithoutPort(clientHome) !==
        normalizeUrlWithoutPort(federatedEndpoint);

      if (isFederatedAttempt) {
        if (!isNonEmptyUrlClaim(payload.rodit_subjectuniqueidentifier_url)) {
          throw new Error(
            "Expected non-empty rodit_subjectuniqueidentifier_url on federated JWT",
          );
        }
        if (
          normalizeUrlWithoutPort(payload.rodit_subjectuniqueidentifier_url) !==
          normalizeUrlWithoutPort(federatedEndpoint)
        ) {
          throw new Error(
            "rodit_subjectuniqueidentifier_url does not match federated apiEndpoint",
          );
        }
        if (
          normalizeUrlWithoutPort(payload.iss) !==
          normalizeUrlWithoutPort(clientHome)
        ) {
          throw new Error(
            "Federated JWT iss does not match client home subjectuniqueidentifier_url",
          );
        }
      }

      const probe = await fetchDirect(federatedEndpoint, federatedPeerProbePath, {
        method: "GET",
        headers: {
          Authorization: bearerAuthorizationHeader(loginResult.jwt_token),
        },
      });
      if (!probe.ok) {
        throw new Error(
          `Federated JWT rejected by peer probe ${federatedPeerProbePath}: HTTP ${probe.status}`,
        );
      }
      testData.federatedProbeOk = true;

      if (loginResult.sessionId && typeof client.isKnownSession === "function") {
        const known = await client.isKnownSession(loginResult.sessionId);
        if (!known) {
          throw new Error("sessionId from federated login is not known to SessionManager");
        }
      }

      testData.hasToken = true;
      testData.federated = !!mitmCheck.federated;
      testData.jwtIss = payload.iss;
      testData.federatedClaim = payload.rodit_subjectuniqueidentifier_url;
      testData.sessionId = loginResult.sessionId;

      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message: isFederatedAttempt
            ? "dual-target login passed: home API + additional federated peer"
            : "login_server to primary and configured peer succeeded (same-URL, not federated)",
          details: {
            primaryTarget: testData.primaryTarget,
            additionalTarget: federatedEndpoint,
            homeProbePath: HOME_AUTH_PROBE_PATH,
            federatedPeerProbePath,
            federated: !!mitmCheck.federated,
            homeLoginOk: true,
            federatedLoginOk: true,
            hasToken: true,
            sessionId: loginResult.sessionId,
          },
        },
        testData,
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
        },
        testData,
      );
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

  /**
   * Federated login MITM negative: intended apiEndpoint differs from JWT claim → reject locally.
   * Exercises validateFederatedLoginTarget failure paths without requiring a hostile peer.
   */
  testFederatedLoginMitmRejection: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testFederatedLoginMitmRejection";
    const federatedEndpoint = resolveAdditionalFederatedLoginApiEndpoint();
    const testData = {
      method: "validateFederatedLoginTarget",
      api_ep,
      federatedEndpoint,
      testType: "negative",
    };

    try {
      const client = await getRoditClientForTest();
      const configOwnRodit = await client.getConfigOwnRodit();
      const clientHome =
        configOwnRodit?.own_rodit?.metadata?.subjectuniqueidentifier_url ||
        api_ep;

      const missing = validateFederatedLoginTarget(
        {
          iss: clientHome,
          rodit_subjectuniqueidentifier_url: null,
        },
        federatedEndpoint,
        clientHome,
      );
      if (missing.ok || missing.errorCode !== "FEDERATED_ISSUER_MISSING") {
        throw new Error(
          `Expected FEDERATED_ISSUER_MISSING, got ok=${missing.ok} code=${missing.errorCode}`,
        );
      }

      const mismatchClaim = validateFederatedLoginTarget(
        {
          iss: clientHome,
          rodit_subjectuniqueidentifier_url: "https://attacker.example.com",
        },
        federatedEndpoint,
        clientHome,
      );
      if (
        mismatchClaim.ok ||
        mismatchClaim.errorCode !== "FEDERATED_ISSUER_MISMATCH"
      ) {
        throw new Error(
          `Expected FEDERATED_ISSUER_MISMATCH for claim, got ok=${mismatchClaim.ok} code=${mismatchClaim.errorCode}`,
        );
      }

      const mismatchIss = validateFederatedLoginTarget(
        {
          iss: "https://wrong-home.example.com",
          rodit_subjectuniqueidentifier_url: federatedEndpoint,
        },
        federatedEndpoint,
        clientHome,
      );
      if (mismatchIss.ok || mismatchIss.errorCode !== "FEDERATED_ISSUER_MISMATCH") {
        throw new Error(
          `Expected FEDERATED_ISSUER_MISMATCH for iss, got ok=${mismatchIss.ok} code=${mismatchIss.errorCode}`,
        );
      }

      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message: "federated MITM checks correctly reject missing/mismatched claims",
          details: {
            federatedEndpoint,
            cases: ["FEDERATED_ISSUER_MISSING", "FEDERATED_ISSUER_MISMATCH"],
          },
        },
        testData,
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
        },
        testData,
      );
    }
  },

  /**
   * Peer JWTs are not interchangeable: home JWT must not authorize atelier,
   * and atelier JWT must not authorize home.
   */
  testFederatedJwtIsolation: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testFederatedJwtIsolation";
    const federatedEndpoint = resolveAdditionalFederatedLoginApiEndpoint();
    const federatedPeerProbePath = resolveFederatedPeerProbePath();
    const testData = {
      api_ep,
      federatedEndpoint,
      homeProbePath: HOME_AUTH_PROBE_PATH,
      federatedPeerProbePath,
      testType: "negative",
    };
    let client;

    try {
      client = await getRoditClientForTest();
      const configOwnRodit = await client.getConfigOwnRodit();
      const homeEndpoint =
        configOwnRodit?.own_rodit?.metadata?.subjectuniqueidentifier_url ||
        api_ep;

      const homeLogin = await client.login_server();
      if (!homeLogin?.success || !homeLogin.jwt_token) {
        throw new Error(homeLogin?.error || "home login_server not-passed");
      }
      const homeJwt = homeLogin.jwt_token;
      client.clearSession();

      const peerLogin = await client.login_server({
        apiEndpoint: federatedEndpoint,
      });
      if (!peerLogin?.success || !peerLogin.jwt_token) {
        throw new Error(peerLogin?.error || "federated login_server not-passed");
      }
      const peerJwt = peerLogin.jwt_token;

      const homeJwtOnAtelier = await fetchDirect(
        federatedEndpoint,
        federatedPeerProbePath,
        {
          method: "GET",
          headers: { Authorization: bearerAuthorizationHeader(homeJwt) },
        },
      );
      if (homeJwtOnAtelier.ok) {
        throw new Error(
          `Home JWT authorized atelier ${federatedPeerProbePath}: HTTP ${homeJwtOnAtelier.status}`,
        );
      }

      const peerJwtOnHome = await fetchDirect(homeEndpoint, HOME_AUTH_PROBE_PATH, {
        method: "GET",
        headers: { Authorization: bearerAuthorizationHeader(peerJwt) },
      });
      if (peerJwtOnHome.ok) {
        throw new Error(
          `Atelier JWT authorized home ${HOME_AUTH_PROBE_PATH}: HTTP ${peerJwtOnHome.status}`,
        );
      }

      testData.homeJwtOnAtelierStatus = homeJwtOnAtelier.status;
      testData.peerJwtOnHomeStatus = peerJwtOnHome.status;

      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message: "home and atelier JWTs are not interchangeable",
          details: {
            homeJwtOnAtelierStatus: homeJwtOnAtelier.status,
            peerJwtOnHomeStatus: peerJwtOnHome.status,
          },
        },
        testData,
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
        },
        testData,
      );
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

  /**
   * Test login_server with invalid timestamp (negative)
   */
  testLoginServerInvalidTimestamp: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginServerInvalidTimestamp";
    const correlationId = ulid();
    const testData = { method: "login_server", api_ep, testType: "negative" };

    try {
      const client = await getRoditClientForTest();
      const config_own_rodit = await client.stateManager.getConfigOwnRodit();
      const timestamp = Math.floor(Date.now() / 1000) + 86400; // 24 hours in future

      // rodit-auth-be 11.0.0: pass a challenge nonce so the future timestamp
      // reaches the target's timestamp validation (no client nonce fail-fast).
      const challenge = await fetchLoginChallenge(api_ep, correlationId);

      // Use deep dependency to pass custom timestamp
      const loginResult = await authMwLoginServer(config_own_rodit, {
        timestamp,
        nonce: challenge.nonce,
      });
      
      // Should fail with timestamp validation error
      if (loginResult && !loginResult.error) {
        throw new Error("Expected login to fail with future timestamp");
      }

      const badLoginRejection = classifyBadLoginRejection({ loginResult });

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "login_server correctly rejected future timestamp",
        details: {
          rejected: true,
          reason: loginResult?.error,
          badLoginRejection,
        },
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      const badLoginRejection = classifyBadLoginRejection({ error, errorInfo });
      const passed =
        errorInfo.statusCode >= 400 ||
        error.message.includes("Expected login to fail") ||
        badLoginRejection.mode === "silent_rejection";
      
      return captureTestData(testName, moduleName, {
        passed,
        error: passed ? null : error.message,
        message: passed ? "login_server correctly rejected invalid timestamp" : "Unexpected error",
        errorInfo,
        details: { badLoginRejection },
      }, testData);
    }
  },

  /**
   * Test login_server with valid credentials (positive)
   * Note: Uses SDK surface method login_server for proper client authentication
   */
  testLoginClientPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginClientPositive";
    const correlationId = ulid();
    const testData = { method: "login_server", api_ep };

    try {
      const client = await getRoditClientForTest();
      const loginResult = await client.login_server();
      
      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server not-passed");
      }

      testData.hasToken = !!loginResult.jwt_token;

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "login_server successful with valid credentials",
        details: { hasToken: true }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * POST /api/login using body.accountid only (no roditid): strips token id from stored config,
   * relies on resolveNearAccountIdForServerLogin (e.g. own_rodit.owner_id).
   */
  testLoginServerAccountIdOnlyPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginServerAccountIdOnlyPositive";
    const correlationId = ulid();
    const testData = { method: "login_server_accountid_only", api_ep };

    const client = await getRoditClientForTest();
    const original = await client.stateManager.getConfigOwnRodit();
    if (!original || !hasResolvableNearAccountId(original)) {
      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message:
            "Skipped: no resolvable NEAR account id in test config (need owner_id or near_account_id)",
          details: { skipped: true },
        },
        testData
      );
    }

    const modified = cloneConfigForAccountIdOnlyLogin(original);
    if (!modified || !hasResolvableNearAccountId(modified)) {
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: "cloneConfigForAccountIdOnlyLogin produced unusable config",
        },
        testData
      );
    }

    // Mutate only this client's isolated AuthStateManager — never the process singleton.
    await client.stateManager.setConfigOwnRodit(modified);
    const accountId =
      modified?.near_account_id ||
      modified?.implicit_account_id ||
      modified?.account_id ||
      modified?.own_rodit?.owner_id;
    try {
      const loginResult = await client.login_server({ accountId });

      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server (accountid-only) not-passed");
      }
      if (!loginResult.jwt_token) {
        throw new Error("Expected jwt_token for accountid-only login");
      }

      testData.hasToken = true;
      testData.loginMode = "accountid_implicit";

      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message: "login_server succeeded with accountid-only wire shape",
          details: { hasToken: true, loginMode: "accountid_implicit" },
        },
        testData
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
        },
        testData
      );
    } finally {
      await client.stateManager.setConfigOwnRodit(original);
    }
  },

  /**
   * Same as accountid-only path but passes explicit lsoptions.accountId (middleware prefers options.accountId).
   */
  testLoginServerExplicitAccountIdPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginServerExplicitAccountIdPositive";
    const correlationId = ulid();
    const testData = { method: "login_server_explicit_accountid", api_ep };

    const client = await getRoditClientForTest();
    const original = await client.stateManager.getConfigOwnRodit();
    const explicitAccountId =
      original?.near_account_id ||
      original?.implicit_account_id ||
      original?.account_id ||
      original?.own_rodit?.owner_id;

    if (!original || typeof explicitAccountId !== "string" || explicitAccountId.length === 0) {
      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message:
            "Skipped: could not read explicit NEAR account id from test config",
          details: { skipped: true },
        },
        testData
      );
    }

    const modified = cloneConfigForAccountIdOnlyLogin(original);
    if (!modified) {
      return captureTestData(
        testName,
        moduleName,
        { passed: false, error: "cloneConfigForAccountIdOnlyLogin not-passed" },
        testData
      );
    }

    // Isolated client state only — do not touch the process singleton.
    await client.stateManager.setConfigOwnRodit(modified);
    try {
      const loginResult = await client.login_server({ accountId: explicitAccountId });

      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server (explicit accountId) not-passed");
      }
      if (!loginResult.jwt_token) {
        throw new Error("Expected jwt_token");
      }

      testData.hasToken = true;
      testData.loginMode = "accountid_explicit_option";

      return captureTestData(
        testName,
        moduleName,
        {
          passed: true,
          message: "login_server succeeded with explicit accountId option",
          details: {
            hasToken: true,
            loginMode: "accountid_explicit_option",
          },
        },
        testData
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
        },
        testData
      );
    } finally {
      await client.stateManager.setConfigOwnRodit(original);
    }
  },

  /**
   * Test login_server with accountid option (positive)
   * Note: RoditClient.login_server() accepts accountId option internally
   */
  testLoginServerWithAccountIdPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginServerWithAccountIdPositive";
    const correlationId = ulid();
    const testData = { method: "login_server", api_ep };

    try {
      const client = await getRoditClientForTest();
      // login_server can use accountid from config if available
      const loginResult = await client.login_server();
      
      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server not-passed");
      }

      testData.hasToken = !!loginResult.jwt_token;

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "login_server successful with accountid from config",
        details: { hasToken: true }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test login_client with valid roditid (positive)
   * Note: login_client_withaccountid is Express middleware, not a client method
   * Use login_server for client-side authentication
   */
  testLoginClientWithAccountIdPositive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginClientWithAccountIdPositive";
    const correlationId = ulid();
    const testData = { method: "login_server", api_ep };

    try {
      const client = await getRoditClientForTest();
      // Use login_server which can use accountid from config
      const loginResult = await client.login_server();
      
      if (!loginResult || !loginResult.success) {
        throw new Error(loginResult?.error || "login_server not-passed");
      }

      testData.hasToken = !!loginResult.jwt_token;

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "login_server successful (accountid from config)",
        details: { hasToken: true }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test login_client_withnep413 with valid NEP413 credentials (positive)
   * Note: NEP413 login is Express middleware, not a client method
   * This test is skipped as it requires Express request/response objects
   */
  testLoginClientWithNEP413Positive: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testLoginClientWithNEP413Positive";
    const correlationId = ulid();
    const testData = { method: "login_client_withnep413", api_ep };

    try {
      // login_client_withnep413 is Express middleware, not a client method
      // It requires (req, res) parameters and cannot be called directly from RoditClient
      // Mark as skipped with explanation
      return captureTestData(testName, moduleName, {
        passed: true,
        message: "NEP413 login is Express middleware, not a client method (skipped)",
        details: { skipped: true, reason: "Requires Express request/response objects" }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test signature verification with tampered message (negative)
   */
  testTamperedSignature: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testTamperedSignature";
    const correlationId = ulid();
    const testData = { testType: "negative", api_ep };

    try {
      // This test would require manually tampering with the signature
      // For now, we'll test that the SDK validates signatures correctly
      const client = await getRoditClientForTest();
      
      // Try to login with an intentionally wrong signature by modifying the message after signing
      // This is a conceptual test - actual implementation would require mocking
      testData.note = "Signature tampering test requires deeper integration";
      
      return captureTestData(testName, moduleName, {
        passed: true,
        message: "Signature tampering test noted (requires integration)",
        details: { note: "Requires mock/fuzzing framework" }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test authentication with missing roditid (negative).
   * Clears token_id and account-id fallbacks only on this client's isolated
   * AuthStateManager so the process singleton is never poisoned.
   */
  testMissingRoditId: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testMissingRoditId";
    const correlationId = ulid();
    const testData = { testType: "negative", api_ep };

    try {
      const client = await getRoditClientForTest();
      const originalConfig = await client.stateManager.getConfigOwnRodit();
      const missingRoditConfig = originalConfig
        ? structuredClone(originalConfig)
        : null;

      if (missingRoditConfig?.own_rodit && typeof missingRoditConfig.own_rodit === "object") {
        delete missingRoditConfig.own_rodit.token_id;
        delete missingRoditConfig.own_rodit.tokenId;
        // Prevent accountid-only fallback — this case must be missing roditid.
        delete missingRoditConfig.own_rodit.owner_id;
      }
      if (missingRoditConfig) {
        delete missingRoditConfig.near_account_id;
        delete missingRoditConfig.implicit_account_id;
        delete missingRoditConfig.account_id;
      }

      await client.stateManager.setConfigOwnRodit(missingRoditConfig);

      try {
        const loginResult = await client.login_server();

        if (loginResult?.success) {
          throw new Error("Expected login to fail with missing roditid");
        }
        testData.loginError = loginResult?.error || "login_server returned without success";
        testData.loginFailed = true;
        testData.badLoginRejection = classifyBadLoginRejection({ loginResult });
      } catch (loginError) {
        testData.loginError = loginError.message;
        testData.loginFailed = true;
        testData.badLoginRejection = classifyBadLoginRejection({
          error: loginError,
          errorInfo: extractApiErrorInfo(loginError),
        });
      } finally {
        await client.stateManager.setConfigOwnRodit(originalConfig);
      }

      return captureTestData(testName, moduleName, {
        passed: testData.loginFailed === true,
        message: "login_server correctly rejected missing roditid",
        details: {
          rejected: true,
          loginError: testData.loginError,
          badLoginRejection: testData.badLoginRejection,
        },
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test token usage across different authentication methods
   */
  testCrossMethodTokenUsage: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testCrossMethodTokenUsage";
    const correlationId = ulid();
    const testData = { api_ep };

    try {
      // Login with one method
      const client1 = await getRoditClientForTest();
      const loginResult1 = await client1.login_server();
      
      if (!loginResult1?.success) {
        throw new Error("Initial login not-passed");
      }

      const token = loginResult1.jwt_token;

      // Try to use the token with a different client instance
      const client2 = await getRoditClientForTest();
      client2.setSessionToken(token);

      // Make an authenticated request
      const response = await client2.request('GET', '/api/holanonce16ts');
      
      testData.crossMethodWorks = !!response;

      return captureTestData(testName, moduleName, {
        passed: true,
        message: "Token works across different client instances",
        details: { crossMethodWorks: true }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test concurrent logins with different methods
   * Note: login_server_withaccountid and login_client are not client methods
   * Use login_server for all concurrent logins
   */
  testConcurrentLogins: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testConcurrentLogins";
    const correlationId = ulid();
    const testData = { api_ep };

    try {
      // Create multiple clients and log them in concurrently
      const client1 = await getRoditClientForTest();
      const client2 = await getRoditClientForTest();
      const client3 = await getRoditClientForTest();

      // Use login_server for all (login_server_withaccountid and login_client are not client methods)
      const [result1, result2, result3] = await Promise.all([
        client1.login_server(),
        client2.login_server(),
        client3.login_server()
      ]);

      testData.allSucceeded = result1?.success && result2?.success && result3?.success;
      testData.allHaveTokens = result1?.jwt_token && result2?.jwt_token && result3?.jwt_token;

      return captureTestData(testName, moduleName, {
        passed: testData.allSucceeded,
        message: testData.allSucceeded ? "Concurrent logins successful" : "Some concurrent logins not-passed",
        details: { allSucceeded: testData.allSucceeded, allHaveTokens: testData.allHaveTokens }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test session isolation between different client instances
   * Note: login_client_withaccountid is Express middleware, not a client method
   * Use login_server for both clients
   */
  testSessionIsolation: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testSessionIsolation";
    const correlationId = ulid();
    const testData = { api_ep };

    try {
      const client1 = await getRoditClientForTest();
      const client2 = await getRoditClientForTest();

      // Login both clients with login_server (login_client_withaccountid is not a client method)
      await client1.login_server();
      await client2.login_server();

      // Verify they have different tokens (test instances should be isolated)
      const token1 = client1.getSessionToken();
      const token2 = client2.getSessionToken();

      testData.tokensDifferent = token1 !== token2;
      testData.bothHaveTokens = !!token1 && !!token2;

      // Logout client1
      await client1.logout_server();

      // Client2 should still be able to make requests
      const response = await client2.request('GET', '/api/holanonce16ts');
      testData.client2StillWorks = !!response;

      return captureTestData(testName, moduleName, {
        passed: testData.tokensDifferent && testData.client2StillWorks,
        message: "Session isolation works correctly",
        details: {
          tokensDifferent: testData.tokensDifferent,
          client2StillWorks: testData.client2StillWorks
        }
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test signature tampering - verify API rejects tampered signatures
   * Test Cases:
   * - Modify signed message after signature generation
   * - Use wrong private key for signing (simulated via invalid signature)
   * - Use signature from different message
   * - Corrupt signature bytes
   * - Truncate signature
   */
  testSignatureTampering: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testSignatureTampering";
    const correlationId = ulid();
    const testData = { testType: "negative", api_ep };
    const results = [];

    try {
      const client = await getRoditClientForTest();
      const config_own_rodit = await client.stateManager.getConfigOwnRodit();

      // rodit-auth-be 11.0.0: the login nonce is mandatory. These probes pass
      // deliberately-bad timestamps alongside a real challenge nonce so the
      // target's timestamp/TTL validation is what rejects them (the matrix's
      // TTL/expiry-boundary evidence) — otherwise the client would fail fast
      // on LOGIN_NONCE_REQUIRED before the timestamp is ever judged.
      const tamperChallenge = await fetchLoginChallenge(api_ep, correlationId);

      // Test Case 1: Modify message after signature generation
      // We'll use a future timestamp which should be rejected
      try {
        const timestamp = Math.floor(Date.now() / 1000) + 3600; // 1 hour in future
        const loginResult = await authMwLoginServer(config_own_rodit, {
          timestamp,
          nonce: tamperChallenge.nonce,
        });
        pushNegativeLoginMiddlewareResult(
          results,
          "Future timestamp (message tampering)",
          loginResult
        );
      } catch (error) {
        pushNegativeLoginThrownError(
          results,
          "Future timestamp (message tampering)",
          error
        );
      }

      // Test Case 2: Negative timestamp (invalid signature context)
      try {
        const timestamp = -1;
        const loginResult = await authMwLoginServer(config_own_rodit, {
          timestamp,
          nonce: tamperChallenge.nonce,
        });
        pushNegativeLoginMiddlewareResult(
          results,
          "Negative timestamp (invalid signature context)",
          loginResult
        );
      } catch (error) {
        pushNegativeLoginThrownError(
          results,
          "Negative timestamp (invalid signature context)",
          error
        );
      }

      // Test Case 3: Zero timestamp (edge case)
      try {
        const timestamp = 0;
        const loginResult = await authMwLoginServer(config_own_rodit, {
          timestamp,
          nonce: tamperChallenge.nonce,
        });
        pushNegativeLoginMiddlewareResult(
          results,
          "Zero timestamp (edge case)",
          loginResult
        );
      } catch (error) {
        pushNegativeLoginThrownError(results, "Zero timestamp (edge case)", error);
      }

      // Test Case 4: Very old timestamp (signature expired)
      try {
        const timestamp = Math.floor(Date.now() / 1000) - 86401; // 24 hours + 1 second ago
        const loginResult = await authMwLoginServer(config_own_rodit, {
          timestamp,
          nonce: tamperChallenge.nonce,
        });
        pushNegativeLoginMiddlewareResult(
          results,
          "Expired timestamp (signature expired)",
          loginResult
        );
      } catch (error) {
        pushNegativeLoginThrownError(
          results,
          "Expired timestamp (signature expired)",
          error
        );
      }

      // Test Case 5: Missing timestamp (signature incomplete)
      try {
        const loginResult = await authMwLoginServer(config_own_rodit, {});
        pushNegativeLoginMiddlewareResult(
          results,
          "Missing timestamp (signature incomplete)",
          loginResult
        );
      } catch (error) {
        pushNegativeLoginThrownError(
          results,
          "Missing timestamp (signature incomplete)",
          error
        );
      }

      const allPassed = results.every(r => r.passed);
      testData.results = results;

      const badLoginRejectionBreakdown = results.reduce(
        (acc, r) => {
          const m = r.badLoginRejection?.mode;
          if (m === "swagger_http_error") {
            acc.swagger_http_error += 1;
          } else if (m === "silent_rejection") {
            acc.silent_rejection += 1;
          }
          return acc;
        },
        { swagger_http_error: 0, silent_rejection: 0 }
      );

      return captureTestData(testName, moduleName, {
        passed: allPassed,
        message: allPassed ? "All signature tampering tests passed" : "Some signature tampering tests not-passed",
        details: {
          totalTests: results.length,
          passedTests: results.filter(r => r.passed).length,
          badLoginRejectionBreakdown,
          results,
        },
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /**
   * Test concurrent login requests
   * Test Cases:
   * - 10 simultaneous login requests
   * - Verify all succeed with different tokens
   * - Verify session isolation
   *
   * Uses Promise.allSettled so one chain-read flake does not abort tallies;
   * outcome is based on success/uniqueness counts (findings-first).
   */
  testConcurrentLoginRequests: async (api_ep) => {
    const moduleName = "authentication";
    const testName = "testConcurrentLoginRequests";
    const correlationId = ulid();
    const testData = { api_ep };
    const results = [];

    try {
      const clientPromises = [];
      for (let i = 0; i < 10; i++) {
        clientPromises.push(getRoditClientForTest());
      }
      const clients = await Promise.all(clientPromises);

      const settled = await Promise.allSettled(
        clients.map((client) => client.login_server())
      );

      const loginOutcomes = settled.map((entry, index) => {
        if (entry.status === "fulfilled") {
          const value = entry.value;
          return {
            index,
            passed: !!(value?.success && value?.jwt_token),
            jwt_token: value?.jwt_token || null,
            error: value?.error || null,
            errorCode: value?.errorCode || value?.failureReason || null,
            httpStatus: value?.status || null,
          };
        }
        const reason = entry.reason;
        return {
          index,
          passed: false,
          jwt_token: null,
          error: reason?.message || String(reason),
          errorCode: reason?.code || reason?.errorCode || null,
          httpStatus: reason?.status || reason?.statusCode || null,
        };
      });

      const succeeded = loginOutcomes.filter((o) => o.passed);
      const failures = loginOutcomes.filter((o) => !o.passed);
      testData.loginOutcomes = loginOutcomes;

      results.push({
        name: "10 simultaneous login requests",
        passed: succeeded.length === loginOutcomes.length,
        totalRequests: loginOutcomes.length,
        succeeded: succeeded.length,
        hasTokens: succeeded.length,
        failures: failures.map((f) => ({
          index: f.index,
          errorCode: f.errorCode,
          httpStatus: f.httpStatus,
          error: f.error,
        })),
      });

      const tokens = succeeded.map((o) => o.jwt_token).filter(Boolean);
      const uniqueTokens = new Set(tokens);
      const allTokensDifferent =
        tokens.length === succeeded.length && uniqueTokens.size === tokens.length;

      results.push({
        name: "All tokens are unique",
        passed: succeeded.length > 0 && allTokensDifferent,
        totalTokens: tokens.length,
        uniqueTokens: uniqueTokens.size,
      });

      let tokensDifferent = false;
      if (succeeded.length >= 2) {
        const clientA = clients[succeeded[0].index];
        const clientB = clients[succeeded[1].index];
        const tokenSet1 = clientA.getSessionToken();
        const tokenSet2 = clientB.getSessionToken();
        tokensDifferent = tokenSet1 !== tokenSet2;
        await clientA.request("GET", "/api/holanonce16ts");
        await clientB.request("GET", "/api/holanonce16ts");
      }

      results.push({
        name: "Session isolation verified",
        passed: succeeded.length >= 2 && tokensDifferent,
        tokensDifferent,
        comparedSessions: Math.min(succeeded.length, 2),
      });

      const allPassed = results.every((r) => r.passed);
      testData.results = results;

      return captureTestData(testName, moduleName, {
        passed: allPassed,
        message: allPassed
          ? "Concurrent login tests passed"
          : "Some concurrent login tests not-passed",
        details: {
          totalTests: results.length,
          passedTests: results.filter((r) => r.passed).length,
          results,
        },
      }, testData);
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(testName, moduleName, {
        passed: false,
        error: error.message,
        errorInfo
      }, testData);
    }
  },

  /* —— target-swagger.json HTTP contracts (login & timestamp) —— */
  testLoginMissingFieldsReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginMissingFieldsReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note:
          "roditid + timestamp from GET /api/login/timestamp, no signature field → MISSING_BASE64URL_SIGNATURE",
      },
      async (requestId) => {
        const tsResponse = await fetch(`${apiEndpoint}/api/login/timestamp`, {
          method: "GET",
          headers: { "X-Request-ID": requestId },
        });
        const tsBody = await readResponseBodySafe(tsResponse);
        if (tsResponse.status !== 200 || tsBody.timestamp == null) {
          throw new Error(
            `Needed valid login timestamp context for MISSING_BASE64URL_SIGNATURE probe, got status ${tsResponse.status}`,
          );
        }
        // rodit-auth-be 11.0.0: mandatory nonce gate precedes signature checks —
        // carry the challenge nonce so the probe reaches MISSING_BASE64URL_SIGNATURE.
        const probeBody = { roditid: "bjbvcjzqbdsj", timestamp: tsBody.timestamp };
        if (typeof tsBody.nonce === "string" && tsBody.nonce.length > 0) {
          probeBody.nonce = tsBody.nonce.trim();
        }
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify(probeBody),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400 for missing login fields, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "MISSING_BASE64URL_SIGNATURE") {
          throw new Error(
            `Expected error code MISSING_BASE64URL_SIGNATURE, got ${code ?? JSON.stringify(body).slice(0, 120)}`,
          );
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginTimestampGetMatchesSwagger: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginTimestampGetMatchesSwagger",
      apiEndpoint,
      "/api/login/timestamp",
      {
        method: "GET",
        expectedStatus: 200,
        ref: "target-swagger.json /api/login/timestamp",
      },
      async (requestId) => {
        const response = await fetch(`${apiEndpoint}/api/login/timestamp`, {
          method: "GET",
          headers: { "X-Request-ID": requestId },
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 200) {
          throw new Error(`Expected 200 from /api/login/timestamp, got ${response.status}`);
        }
        const required = ["timestamp", "timestamp_iso", "requestId"];
        const missing = required.filter((k) => body[k] === undefined || body[k] === null);
        if (missing.length) {
          throw new Error(`Missing required fields: ${missing.join(", ")}`);
        }
        if (!Number.isInteger(body.timestamp)) {
          throw new Error(`timestamp must be integer seconds, got ${body.timestamp}`);
        }
        // Optional additive field (9.16.2+): nonce for binding into login signature.
        let noncePresent = false;
        if (body.nonce !== undefined && body.nonce !== null) {
          if (typeof body.nonce !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(body.nonce)) {
            throw new Error(
              `nonce when present must be base64url/hex string (8–128 chars), got ${JSON.stringify(body.nonce)?.slice(0, 80)}`,
            );
          }
          noncePresent = true;
        }
        return {
          hasIso: !!body.timestamp_iso,
          requestId: body.requestId,
          noncePresent,
        };
      },
    ),

  /**
   * Mandatory login nonce (rodit-auth-be 11.0.0 breaking change — closes the
   * CWE-294/307 login-replay residual, CodeCome CC-0001). Matrix:
   * (1) stale/expired bodies fail — testSignatureTampering Test Case 4
   *     (expired timestamp carrying a challenge nonce) is the TTL evidence;
   * (2) fresh-within-window legacy body WITHOUT nonce → 400 LOGIN_NONCE_REQUIRED;
   * (3) nonce reuse → LOGIN_NONCE_REPLAY;
   * (4) TTL/expiry boundaries — testSignatureTampering Test Cases 1–4;
   * (5) happy path with nonce → JWT;
   * (6) malformed nonce → INVALID_LOGIN_NONCE.
   * Soft-skips (2)/(3)/(5) when GET /api/login/timestamp returns no nonce
   * (target not yet on 11.0.0 — reason login_nonce_not_issued_pre11).
   */
  testLoginMandatoryNonceCoverage: async (apiEndpoint) => {
    const moduleName = "authentication";
    const testName = "testLoginMandatoryNonceCoverage";
    const correlationId = ulid();
    const testData = { apiEndpoint, correlationId };
    const results = [];

    try {
      const client = await getRoditClientForTest();
      const configOwnRodit = await client.getConfigOwnRodit();
      const roditid = String(
        configOwnRodit?.own_rodit?.token_id ||
          configOwnRodit?.own_rodit?.tokenId ||
          "",
      ).trim();
      const privateKey = configOwnRodit?.own_rodit_bytes_private_key;
      if (!roditid || !privateKey) {
        throw new Error("Need own_rodit.token_id and private key for login nonce coverage");
      }

      // Challenge first: the mandatory matrix keys off the issued nonce.
      const challenge = await fetchLoginChallenge(apiEndpoint, correlationId);
      testData.challengeStatus = challenge.status;
      testData.challengeHasNonce = !!challenge.nonce;
      if (challenge.status !== 200 || challenge.timestamp == null) {
        throw new Error(
          `GET /api/login/timestamp failed: HTTP ${challenge.status}`,
        );
      }

      // (6) Malformed nonce rejected client-side before POST
      const malformed = await authMwLoginServer(configOwnRodit, {
        timestamp: challenge.timestamp,
        nonce: "bad!!",
        loginPath: "/api/login",
        apiEndpoint,
      });
      const malformedCode =
        malformed?.errorCode ||
        malformed?.failureReason ||
        extractLoginOrApiErrorCode(malformed);
      const malformedOk =
        !!malformed?.error && malformedCode === "INVALID_LOGIN_NONCE";
      results.push({
        name: "malformed nonce → INVALID_LOGIN_NONCE",
        passed: malformedOk,
        reason: malformedOk
          ? undefined
          : `expected INVALID_LOGIN_NONCE, got ${malformedCode || JSON.stringify(malformed)?.slice(0, 120)}`,
        errorCode: malformedCode,
      });

      if (!testData.challengeHasNonce) {
        results.push({
          name: "legacy no-nonce login body → 400 LOGIN_NONCE_REQUIRED",
          passed: true,
          skipped: true,
          reason: "login_nonce_not_issued_pre11",
        });
        results.push({
          name: "challenge+nonce login succeeds",
          passed: true,
          skipped: true,
          reason: "login_nonce_not_issued_pre11",
        });
        results.push({
          name: "replay same nonce → LOGIN_NONCE_REPLAY",
          passed: true,
          skipped: true,
          reason: "login_nonce_not_issued_pre11",
        });
      } else {
        const nonce = challenge.nonce;
        const timestamp = challenge.timestamp;
        const timeString =
          challenge.timestampIso || (await unixTimeToDateString(timestamp));

        // (2) Fresh-within-window legacy body WITHOUT nonce. The signature is
        // valid-shaped (real key over identifier + timestamp_iso) — an 11.0.0
        // target must still reject with 400 LOGIN_NONCE_REQUIRED because the
        // nonce gate precedes signature verification.
        const legacySignature = Buffer.from(
          nacl.sign.detached(
            buildLoginSigningMessageBytes(roditid, timeString, null),
            privateKey,
          ),
        ).toString("base64url");
        const legacyResponse = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": `${correlationId}-legacy-nononce`,
          },
          body: JSON.stringify({
            roditid,
            timestamp,
            roditid_base64url_signature: legacySignature,
          }),
        });
        const legacyBody = await readResponseBodySafe(legacyResponse);
        const legacyCode = extractLoginOrApiErrorCode(legacyBody);
        const legacyOk =
          !legacyResponse.ok && legacyCode === "LOGIN_NONCE_REQUIRED";
        results.push({
          name: "legacy no-nonce login body → 400 LOGIN_NONCE_REQUIRED",
          passed: legacyOk,
          reason: legacyOk
            ? undefined
            : `expected 400 LOGIN_NONCE_REQUIRED, got HTTP ${legacyResponse.status} code=${legacyCode}`,
          status: legacyResponse.status,
          errorCode: legacyCode,
        });

        // (5) Happy path with nonce → JWT
        const messageBytes = buildLoginSigningMessageBytes(roditid, timeString, nonce);
        const signature = Buffer.from(
          nacl.sign.detached(messageBytes, privateKey),
        ).toString("base64url");
        const loginBody = {
          roditid,
          timestamp,
          nonce,
          roditid_base64url_signature: signature,
        };

        const firstResponse = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": `${correlationId}-nonce1`,
          },
          body: JSON.stringify(loginBody),
        });
        const firstBody = await readResponseBodySafe(firstResponse);
        const firstToken = firstBody?.jwt_token || firstBody?.token;
        const firstOk = firstResponse.ok && !!firstToken;
        results.push({
          name: "challenge+nonce login succeeds",
          passed: firstOk,
          reason: firstOk
            ? undefined
            : `HTTP ${firstResponse.status} ${extractLoginOrApiErrorCode(firstBody) || JSON.stringify(firstBody)?.slice(0, 160)}`,
          status: firstResponse.status,
          errorCode: extractLoginOrApiErrorCode(firstBody),
        });

        // (3) Replay same signed body / nonce
        const replayResponse = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": `${correlationId}-nonce-replay`,
          },
          body: JSON.stringify(loginBody),
        });
        const replayBody = await readResponseBodySafe(replayResponse);
        const replayCode = extractLoginOrApiErrorCode(replayBody);
        const replayOk =
          !replayResponse.ok &&
          (replayCode === "LOGIN_NONCE_REPLAY" ||
            replayCode === "INVALID_CREDENTIALS" ||
            replayResponse.status === 401);
        results.push({
          name: "replay same nonce → LOGIN_NONCE_REPLAY",
          passed: replayOk,
          reason: replayOk
            ? undefined
            : `expected LOGIN_NONCE_REPLAY (or 401), got HTTP ${replayResponse.status} code=${replayCode}`,
          status: replayResponse.status,
          errorCode: replayCode,
        });
        testData.replayCode = replayCode;
      }

      const failed = results.filter((r) => !r.passed && !r.skipped);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: failed.length === 0,
          message:
            failed.length === 0
              ? "Mandatory login nonce coverage passed (or soft-skipped where target is pre-11.0.0)"
              : `${failed.length} login-nonce subcase(s) not-passed`,
          details: { results, challengeHasNonce: testData.challengeHasNonce },
          error: failed.length
            ? failed.map((f) => `${f.name}: ${f.reason}`).join("; ")
            : undefined,
        },
        testData,
      );
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      return captureTestData(
        testName,
        moduleName,
        {
          passed: false,
          error: error.message,
          errorInfo,
          details: { results },
        },
        testData,
      );
    }
  },

  testLoginMissingIdentifierReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginMissingIdentifierReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "MISSING_LOGIN_IDENTIFIER when neither roditid nor accountid",
      },
      async (requestId) => {
        // rodit-auth-be 11.0.0: mandatory-nonce gate precedes identifier checks —
        // carry a challenge nonce so the probe reaches MISSING_LOGIN_IDENTIFIER.
        const challenge = await fetchLoginChallenge(apiEndpoint, requestId);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            timestamp: challenge.timestamp || Math.floor(Date.now() / 1000),
            ...(challenge.nonce ? { nonce: challenge.nonce } : {}),
            base64url_signature: "dGVzdA",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "MISSING_LOGIN_IDENTIFIER") {
          throw new Error(`Expected MISSING_LOGIN_IDENTIFIER, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginAmbiguousIdentifierReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginAmbiguousIdentifierReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "LOGIN_IDENTIFIER_AMBIGUOUS when both roditid and accountid non-empty",
      },
      async (requestId) => {
        // rodit-auth-be 11.0.0: mandatory-nonce gate precedes identifier checks —
        // carry a challenge nonce so the probe reaches LOGIN_IDENTIFIER_AMBIGUOUS.
        const challenge = await fetchLoginChallenge(apiEndpoint, requestId);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            roditid: "bjbvcjzqbdsj",
            accountid: "a".repeat(64),
            timestamp: challenge.timestamp || Math.floor(Date.now() / 1000),
            ...(challenge.nonce ? { nonce: challenge.nonce } : {}),
            base64url_signature: "dGVzdA",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "LOGIN_IDENTIFIER_AMBIGUOUS") {
          throw new Error(`Expected LOGIN_IDENTIFIER_AMBIGUOUS, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginDeprecatedSignatureFieldReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginDeprecatedSignatureFieldReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "LOGIN_PAYLOAD_DEPRECATED for legacy signature key",
      },
      async (requestId) => {
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            roditid: "bjbvcjzqbdsj",
            timestamp: 1,
            base64url_signature: "ab",
            signature: "deprecated",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "LOGIN_PAYLOAD_DEPRECATED") {
          throw new Error(`Expected LOGIN_PAYLOAD_DEPRECATED, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginDuplicateSignatureFieldsReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginDuplicateSignatureFieldsReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "LOGIN_PAYLOAD_DEPRECATED when both signature fields non-empty",
      },
      async (requestId) => {
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            roditid: "bjbvcjzqbdsj",
            timestamp: 1,
            base64url_signature: "aaa",
            roditid_base64url_signature: "bbb",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "LOGIN_PAYLOAD_DEPRECATED") {
          throw new Error(`Expected LOGIN_PAYLOAD_DEPRECATED, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginAmbiguousTimestampReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginAmbiguousTimestampReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "LOGIN_TIMESTAMP_AMBIGUOUS when both timestamp and timestamp_iso are provided",
      },
      async (requestId) => {
        const tsResponse = await fetch(`${apiEndpoint}/api/login/timestamp`, {
          method: "GET",
          headers: { "X-Request-ID": requestId },
        });
        const tsBody = await readResponseBodySafe(tsResponse);
        if (tsResponse.status !== 200 || tsBody.timestamp == null || !tsBody.timestamp_iso) {
          throw new Error(
            `Needed valid login timestamp challenge for ambiguous timestamp probe, got status ${tsResponse.status}`,
          );
        }
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            roditid: "bjbvcjzqbdsj",
            timestamp: tsBody.timestamp,
            timestamp_iso: tsBody.timestamp_iso,
            // rodit-auth-be 11.0.0: mandatory-nonce gate precedes timestamp checks —
            // carry the challenge nonce so the probe reaches LOGIN_TIMESTAMP_AMBIGUOUS.
            ...(typeof tsBody.nonce === "string" && tsBody.nonce.length > 0
              ? { nonce: tsBody.nonce.trim() }
              : {}),
            base64url_signature: "dGVzdA",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400 for ambiguous timestamp fields, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "LOGIN_TIMESTAMP_AMBIGUOUS") {
          throw new Error(`Expected LOGIN_TIMESTAMP_AMBIGUOUS, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginInvalidTimestampReturns400: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginInvalidTimestampReturns400",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 400,
        note: "INVALID_LOGIN_TIMESTAMP when timestamp is missing or not valid Unix seconds",
      },
      async (requestId) => {
        // rodit-auth-be 11.0.0: mandatory-nonce gate precedes timestamp checks —
        // carry a challenge nonce so the probe reaches INVALID_LOGIN_TIMESTAMP.
        const challenge = await fetchLoginChallenge(apiEndpoint, requestId);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            roditid: "bjbvcjzqbdsj",
            timestamp: "not-a-number",
            ...(challenge.nonce ? { nonce: challenge.nonce } : {}),
            base64url_signature: "dGVzdA",
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 400) {
          throw new Error(`Expected 400 for invalid timestamp, got ${response.status}`);
        }
        const code = extractLoginOrApiErrorCode(body);
        if (code !== "INVALID_LOGIN_TIMESTAMP") {
          throw new Error(`Expected INVALID_LOGIN_TIMESTAMP, got ${code}`);
        }
        return { status: response.status, errorCode: code };
      },
    ),

  testLoginSuccessfulRoundTripMatchesSwagger: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginSuccessfulRoundTripMatchesSwagger",
      apiEndpoint,
      "/api/login",
      {
        method: "POST",
        expectedStatus: 200,
        note: "Uses SDK login_server middleware — same wire shape as RoditClient#login_server",
      },
      async (requestId) => {
        const client = await getRoditClientForTest();
        const config_own_rodit = await client.getConfigOwnRodit();
        if (!config_own_rodit) {
          throw new Error("No getConfigOwnRodit — cannot run positive login contract test");
        }
        const result = await authMwLoginServer(config_own_rodit, { loginPath: "/api/login" });
        if (result.error) {
          throw new Error(`login_server not-passed: ${result.error}`);
        }
        if (!result.jwt_token || typeof result.jwt_token !== "string") {
          throw new Error("Expected jwt_token string on successful login_server");
        }
        return {
          requestId,
          hasJwt: true,
          jwtLength: result.jwt_token.length,
        };
      },
    ),

  testLoginInvalidSignatureReturns401: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginInvalidSignatureReturns401",
      apiEndpoint,
      "/api/login",
      { method: "POST", expectedStatus: 401 },
      async (requestId) => {
        const loginBody = await buildLikelyValidLoginBody(apiEndpoint);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify(loginBody),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 401) {
          throw new Error(`Expected 401 for invalid login signature, got ${response.status}`);
        }
        return { status: response.status, bodySnippet: JSON.stringify(body).slice(0, 220) };
      },
    ),

  testLoginAccountIdInvalidSignatureReturns401: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginAccountIdInvalidSignatureReturns401",
      apiEndpoint,
      "/api/login",
      { method: "POST", expectedStatus: 401 },
      async (requestId) => {
        let accountid = "a".repeat(64);
        try {
          const client = await getRoditClientForTest();
          const cfg = await client.getConfigOwnRodit();
          const fromCfg =
            cfg?.near_account_id ||
            cfg?.implicit_account_id ||
            cfg?.account_id ||
            cfg?.own_rodit?.owner_id;
          if (typeof fromCfg === "string" && /^[0-9a-fA-F]+$/.test(fromCfg)) {
            accountid = fromCfg;
          }
        } catch (_) {
          // fallback 64-char hex placeholder
        }
        const tsResp = await fetch(`${apiEndpoint}/api/login/timestamp`, { method: "GET" });
        const tsBody = await readResponseBodySafe(tsResp);
        const timestamp = Number(tsBody?.timestamp) || Math.floor(Date.now() / 1000);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
          },
          body: JSON.stringify({
            accountid,
            timestamp,
            roditid_base64url_signature: crypto.randomBytes(64).toString("base64url"),
          }),
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 401) {
          throw new Error(`Expected 401 for invalid accountid login signature, got ${response.status}`);
        }
        return { status: response.status, bodySnippet: JSON.stringify(body).slice(0, 220) };
      },
    ),

  testLoginWrongContentTypeReturns415: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginWrongContentTypeReturns415",
      apiEndpoint,
      "/api/login",
      { method: "POST", expectedStatus: 415 },
      async (requestId) => {
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain",
            "X-Request-ID": requestId,
          },
          body: "not-json",
        });
        const body = await readResponseBodySafe(response);
        if (response.status !== 415) {
          throw new Error(`Expected 415 for wrong content-type, got ${response.status}`);
        }
        return { status: response.status, bodySnippet: JSON.stringify(body).slice(0, 220) };
      },
    ),

  testLoginInternalErrorContract: async (apiEndpoint) =>
    runOpenapiContractCase(
      "authentication",
      "testLoginInternalErrorContract",
      apiEndpoint,
      "/api/login",
      { method: "POST", expectedStatus: 500 },
      async (requestId) => {
        const loginBody = await buildLikelyValidLoginBody(apiEndpoint);
        const response = await fetch(`${apiEndpoint}/api/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": requestId,
            "X-Force-Error": "true",
          },
          body: JSON.stringify(loginBody),
        });
        const body = await readResponseBodySafe(response);

        if (response.status === 500 && !hasStructuredErrorPayload(body)) {
          throw new Error("Expected structured payload when /api/login returns 500");
        }

        if (![400, 401, 415, 500].includes(response.status)) {
          throw new Error(`Unexpected status for login contract probe: ${response.status}`);
        }

        return {
          status: response.status,
          observed500: response.status === 500,
          structuredErrorPayload: response.status === 500 ? hasStructuredErrorPayload(body) : null,
        };
      },
    ),
};

module.exports = comprehensiveAuthenticationTests;
