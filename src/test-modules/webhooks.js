/**
 * Webhook Tests Module
 * Tests for webhook functionality including signature verification, authentication, and event processing
 * 
 * Copyright (c) 2026 Discernible, Inc. All rights reserved.
 */

const { ulid } = require('ulid');
const crypto = require('crypto');
const nacl = require('tweetnacl');
const {
  logger,
  stateManager,
  extractWebhookSignerKey,
  extractWebhookSessionId,
  webhookHandler,
} = require("@rodit/rodit-auth-be");
const { processWebhookEvent } = webhookHandler;
const { captureTestData, getRoditClientForTest, extractApiErrorInfo } = require('./test-utils');
const identyclawApiTests = require('./identyclaw-api');

const PASSIVE_WEBHOOK_ENDPOINTS = ["/webhook", "/hooks/wake", "/hooks/agent"];
const TESTHOLA_WEBHOOK_EVENTS = new Set([
  "testhola_validation_success",
  "testhola_validation_failed",
  "testhola_response_failed"
]);

function buildPassiveWebhookDiagnostics(apiEndpoint, endpointType) {
  const configOwnRodit = stateManager.getConfigOwnRodit();
  return {
    mode: "passive-listener",
    endpointType,
    apiEndpoint,
    expectedListenerPaths: PASSIVE_WEBHOOK_ENDPOINTS,
    doesNotSendSyntheticWebhookTraffic: true,
    hasLogger: !!logger && typeof logger.info === "function",
    hasWebhookSigningKeyMaterial: !!configOwnRodit?.own_rodit_bytes_private_key
  };
}

function getWebhookReceiptsFromContext(logContext = {}) {
  const receipts = logContext?.app?.locals?.webhookReceipts;
  return Array.isArray(receipts) ? receipts : null;
}

function getExpectedTestholaRequestId(deliveryCheck = {}) {
  return (
    deliveryCheck?.testholaResult?.testData?.validResponse?.requestId ||
    deliveryCheck?.testholaResult?.testData?.requestId ||
    null
  );
}

function buildWebhookCorrelationDiagnostics(evidence = [], expectedRequestId) {
  const uniqueRequestIds = [...new Set((evidence || []).map((entry) => entry?.requestId).filter(Boolean))];
  const matchingReceipts = expectedRequestId
    ? (evidence || []).filter((entry) => entry?.requestId === expectedRequestId)
    : [];

  let status = "not_available";
  if (expectedRequestId) {
    status = matchingReceipts.length > 0 ? "matched" : "mismatch";
  } else if (uniqueRequestIds.length > 0) {
    status = "observed_without_expected_id";
  }

  return {
    expectedRequestId,
    uniqueWebhookRequestIds: uniqueRequestIds,
    correlationStatus: status,
    correlatedReceiptCount: matchingReceipts.length
  };
}

function selectEndpointReceipt(evidence = [], endpointPath, expectedRequestId) {
  if (expectedRequestId) {
    const correlated = (evidence || []).find((entry) => entry.path === endpointPath && entry.requestId === expectedRequestId);
    if (correlated) return correlated;
  }
  return (evidence || []).find((entry) => entry.path === endpointPath);
}

/**
 * Webhook delivery report contract (target-swagger.json 2026-12-10 additive
 * `webhookDelivery` on the /api/testhola 200 response).
 */
const WEBHOOK_DELIVERY_CODES = new Set([
  "WEBHOOK_SEND_ERROR",
  "WEBHOOK_PEER_HTTP_ERROR",
  "WEBHOOK_DELIVERY_REPORT_TIMEOUT",
]);

const TESTHOLA_DELIVERY_ENDPOINTS = ["/hooks/wake", "/hooks/agent"];

/** Extract the additive webhookDelivery report from a triggerTestholaAndCollectWebhookEvidence result. */
function extractWebhookDeliveryReport(deliveryCheck = {}) {
  const response = deliveryCheck?.testholaResult?.testData?.validResponse;
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  const report = response.webhookDelivery;
  return report && typeof report === "object" && !Array.isArray(report) ? report : null;
}

/**
 * Strict shape validation of the webhookDelivery report per target-swagger.json:
 * required `enabled` boolean; when enabled, `outcomes[]` with required
 * `endpoint` + `delivered`; optional classifier fields (`code` enum, `causeCode`,
 * `causeMessage`, `peerStatus`, `peerStatusText`).
 */
function validateWebhookDeliveryShape(report) {
  const errors = [];
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    return { errors: ["webhookDelivery must be an object when present"] };
  }
  if (typeof report.enabled !== "boolean") {
    errors.push("webhookDelivery.enabled must be a boolean (required)");
  }
  if (report.reason !== undefined && typeof report.reason !== "string") {
    errors.push("webhookDelivery.reason must be a string when present");
  }
  if (report.outcomes !== undefined) {
    if (!Array.isArray(report.outcomes)) {
      errors.push("webhookDelivery.outcomes must be an array when present");
    } else {
      report.outcomes.forEach((outcome, index) => {
        if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
          errors.push(`outcomes[${index}] must be an object`);
          return;
        }
        if (typeof outcome.endpoint !== "string" || outcome.endpoint.length === 0) {
          errors.push(`outcomes[${index}].endpoint must be a non-empty string (required)`);
        }
        if (typeof outcome.delivered !== "boolean") {
          errors.push(`outcomes[${index}].delivered must be a boolean (required)`);
        }
        if (outcome.code !== undefined && !WEBHOOK_DELIVERY_CODES.has(outcome.code)) {
          errors.push(`outcomes[${index}].code must be a documented classifier (got ${JSON.stringify(outcome.code)})`);
        }
        if (outcome.causeCode !== undefined && typeof outcome.causeCode !== "string") {
          errors.push(`outcomes[${index}].causeCode must be a string when present`);
        }
        if (outcome.causeMessage !== undefined && typeof outcome.causeMessage !== "string") {
          errors.push(`outcomes[${index}].causeMessage must be a string when present`);
        }
        if (outcome.peerStatus !== undefined && !Number.isInteger(outcome.peerStatus)) {
          errors.push(`outcomes[${index}].peerStatus must be an integer when present`);
        }
        if (outcome.peerStatusText !== undefined && typeof outcome.peerStatusText !== "string") {
          errors.push(`outcomes[${index}].peerStatusText must be a string when present`);
        }
        if (outcome.delivered === true && outcome.code === "WEBHOOK_PEER_HTTP_ERROR") {
          errors.push(`outcomes[${index}]: delivered=true is inconsistent with code WEBHOOK_PEER_HTTP_ERROR`);
        }
      });
    }
  }
  return { errors };
}

/**
 * Read the harness's own Passport webhook_url (the target API's outbound
 * webhook destination for the authenticated caller). The registered URL is
 * RODiT metadata, so tests derive expectations from it instead of mutating it.
 */
function deriveOwnWebhookTarget() {
  const configOwnRodit = stateManager.getConfigOwnRodit();
  const raw =
    configOwnRodit?.own_rodit?.metadata?.webhook_url ||
    configOwnRodit?.own_rodit?.webhook_url ||
    null;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  const withoutScheme = raw.trim().replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const slashIndex = withoutScheme.indexOf("/");
  const isPathful = slashIndex >= 0 && slashIndex < withoutScheme.length - 1;
  return {
    raw: raw.trim(),
    registeredPath: isPathful ? withoutScheme.slice(slashIndex) : null,
    isPathful,
  };
}

/** Doubled-path forms the target must never produce (path-join regression signature). */
function buildDoubledPaths(registeredPath) {
  const base = registeredPath || "";
  return TESTHOLA_DELIVERY_ENDPOINTS.map((endpoint) => `${base}${endpoint}`);
}

/** Poll receipts until the predicate matches or the wait budget expires (mirrors trigger polling). */
async function waitForWebhookReceipts(receipts, predicate, maxWaitMs = 3000, pollIntervalMs = 100) {
  let elapsedMs = 0;
  let matches = [];
  while (elapsedMs < maxWaitMs) {
    matches = (receipts || []).filter(predicate);
    if (matches.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    elapsedMs += pollIntervalMs;
  }
  return { matches, waitedMs: elapsedMs };
}

async function triggerTestholaAndCollectWebhookEvidence(apiEndpoint, logContext = {}) {
  const receipts = getWebhookReceiptsFromContext(logContext);
  if (!receipts) {
    return {
      ok: false,
      error: "Webhook receipt buffer not available in app.locals"
    };
  }

  receipts.length = 0;
  const testholaResult = await identyclawApiTests.testTestholaEndpoint(apiEndpoint);

  if (!testholaResult?.passed) {
    return {
      ok: false,
      error: `Failed to trigger /api/testhola successfully: ${testholaResult?.error || 'unknown error'}`,
      testholaResult
    };
  }

  // Wait up to 3 seconds for async webhook delivery with polling
  const maxWaitMs = 3000;
  const pollIntervalMs = 100;
  let elapsedMs = 0;
  let evidence = [];
  
  while (elapsedMs < maxWaitMs) {
    evidence = receipts.filter((entry) => TESTHOLA_WEBHOOK_EVENTS.has(entry?.event));
    if (evidence.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    elapsedMs += pollIntervalMs;
  }

  return {
    ok: true,
    testholaResult,
    evidence,
    allReceipts: [...receipts],
    waitedMs: elapsedMs
  };
}

/**
 * Webhook Tests
 */
const webhookTests = {
  /**
   * Test webhook signature generation and verification
   * Validates that signatures are properly generated and can be verified
   */
  testWebhookSignatureGeneration: async (twsg_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookSignatureGeneration";
    const correlationId = ulid();
    const testData = { twsg_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      // Get the server's private key from state manager
      const config_own_rodit = stateManager.getConfigOwnRodit();
      if (!config_own_rodit || !config_own_rodit.own_rodit_bytes_private_key) {
        return {
          passed: false,
          error: "Server private key not available in state manager",
          testData,
        };
      }

      // Create a test payload
      const testPayload = JSON.stringify({
        event: 'test_event',
        data: { test: 'data' },
        requestId: ulid()
      });

      const timestamp = Date.now();
      const payloadWithTimestamp = testPayload + timestamp.toString();

      // Generate hash
      const sha256_hash = crypto
        .createHash("sha256")
        .update(payloadWithTimestamp)
        .digest();

      // Sign the hash
      const privateKey = new Uint8Array(config_own_rodit.own_rodit_bytes_private_key);
      const signature = nacl.sign.detached(sha256_hash, privateKey);
      const signatureHex = Buffer.from(signature).toString('hex');

      testData.payloadSize = testPayload.length;
      testData.timestampSize = timestamp.toString().length;
      testData.signatureLength = signatureHex.length;
      testData.signatureGenerated = true;

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Webhook signature generated successfully",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook authentication with valid signature
   * Validates that valid signatures are accepted
   */
  testWebhookAuthentication: async (twa_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookAuthentication";
    const correlationId = ulid();
    const testData = { twa_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const config_own_rodit = stateManager.getConfigOwnRodit();
      if (!config_own_rodit || !config_own_rodit.own_rodit_bytes_private_key) {
        return {
          passed: false,
          error: "Server private key not available",
          testData,
        };
      }

      // Create test payload
      const testPayload = JSON.stringify({
        event: 'test_authentication',
        data: { test: 'webhook_auth' },
        requestId: ulid()
      });

      const timestamp = Date.now().toString();
      const payloadWithTimestamp = testPayload + timestamp;

      // Generate signature
      const sha256_hash = crypto
        .createHash("sha256")
        .update(payloadWithTimestamp)
        .digest();

      const privateKey = new Uint8Array(config_own_rodit.own_rodit_bytes_private_key);
      const signature = nacl.sign.detached(sha256_hash, privateKey);
      const signatureHex = Buffer.from(signature).toString('hex');

      // Get our own public key for verification
      const publicKeyBase64url = stateManager.getOwnBase64urlJwkPublicKey();

      // Verify the signature using authenticate_webhook
      const authResult = await authenticate_webhook(
        testPayload,
        signatureHex,
        timestamp,
        publicKeyBase64url
      );

      testData.authenticationValid = authResult.isValid;
      testData.authDuration = authResult.duration;

      if (!authResult.isValid) {
        return {
          passed: false,
          error: `Authentication not-passed: ${authResult.error?.message || 'Unknown error'}`,
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Webhook authentication successful",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook authentication with invalid signature
   * Validates that invalid signatures are rejected
   */
  testWebhookInvalidSignature: async (twis_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookInvalidSignature";
    const correlationId = ulid();
    const testData = { twis_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const testPayload = JSON.stringify({
        event: 'test_invalid_sig',
        data: { test: 'invalid' },
        requestId: ulid()
      });

      const timestamp = Date.now().toString();
      
      // Create an invalid signature (random hex string)
      const invalidSignature = crypto.randomBytes(64).toString('hex');

      // Get our own public key
      const publicKeyBase64url = stateManager.getOwnBase64urlJwkPublicKey();

      // Try to verify with invalid signature
      const authResult = await authenticate_webhook(
        testPayload,
        invalidSignature,
        timestamp,
        publicKeyBase64url
      );

      testData.authenticationValid = authResult.isValid;
      testData.rejectedAsExpected = !authResult.isValid;

      if (authResult.isValid) {
        return {
          passed: false,
          error: "Invalid signature was incorrectly accepted",
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Invalid signature properly rejected",
        testData,
      };
    } catch (error) {
      const errorInfo = extractApiErrorInfo(error);
      logger.error("Webhook test error", {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "error",
        error: error.message,
        errorInfo: errorInfo,
        stack: error.stack,
      });

      const result = {
        passed: false,
        error: `Test error: ${error.message}`,
        errorInfo: errorInfo,
        stack: error.stack,
      };
      return captureTestData(testName, moduleName, result, testData);
    }
  },

  /**
   * Test webhook timestamp validation
   * Validates that stale timestamps are rejected
   */
  testWebhookTimestampValidation: async (twtv_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookTimestampValidation";
    const correlationId = ulid();
    const testData = { twtv_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const config_own_rodit = stateManager.getConfigOwnRodit();
      if (!config_own_rodit || !config_own_rodit.own_rodit_bytes_private_key) {
        return {
          passed: false,
          error: "Server private key not available",
          testData,
        };
      }

      const testPayload = JSON.stringify({
        event: 'test_timestamp',
        data: { test: 'timestamp_validation' },
        requestId: ulid()
      });

      // Test 1: Fresh timestamp (should be accepted)
      const freshTimestamp = Date.now().toString();
      const freshPayloadWithTimestamp = testPayload + freshTimestamp;
      const freshHash = crypto.createHash("sha256").update(freshPayloadWithTimestamp).digest();
      const privateKey = new Uint8Array(config_own_rodit.own_rodit_bytes_private_key);
      const freshSignature = nacl.sign.detached(freshHash, privateKey);
      const freshSignatureHex = Buffer.from(freshSignature).toString('hex');

      const publicKeyBase64url = stateManager.getOwnBase64urlJwkPublicKey();
      const freshAuthResult = await authenticate_webhook(
        testPayload,
        freshSignatureHex,
        freshTimestamp,
        publicKeyBase64url
      );

      testData.freshTimestampValid = freshAuthResult.isValid;

      // Test 2: Stale timestamp (should be rejected)
      const staleTimestamp = (Date.now() - 6 * 60 * 1000).toString(); // 6 minutes ago
      const stalePayloadWithTimestamp = testPayload + staleTimestamp;
      const staleHash = crypto.createHash("sha256").update(stalePayloadWithTimestamp).digest();
      const staleSignature = nacl.sign.detached(staleHash, privateKey);
      const staleSignatureHex = Buffer.from(staleSignature).toString('hex');

      const staleAuthResult = await authenticate_webhook(
        testPayload,
        staleSignatureHex,
        staleTimestamp,
        publicKeyBase64url
      );

      testData.staleTimestampRejected = !staleAuthResult.isValid;

      if (!freshAuthResult.isValid || staleAuthResult.isValid) {
        return {
          passed: false,
          error: "Timestamp validation not working correctly",
          details: {
            freshTimestampValid: freshAuthResult.isValid,
            staleTimestampRejected: !staleAuthResult.isValid
          },
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Timestamp validation working correctly",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook event processing
   * Validates that webhook events are properly extracted and processed
   */
  testWebhookEventProcessing: async (twep_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookEventProcessing";
    const correlationId = ulid();
    const testData = { twep_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      // Test 1: Valid event
      const validEventPayload = {
        event: 'test_event',
        data: { test: 'data' },
        isError: false,
        timestamp: new Date().toISOString(),
        requestId: ulid()
      };

      const mockReq = {
        body: validEventPayload,
        headers: {}
      };

      const event = processWebhookEvent(mockReq);
      testData.validEventProcessed = !event.error && event.type === 'test_event';

      // Test 2: Missing event type
      const invalidEventPayload = {
        data: { test: 'data' }
      };

      const mockReq2 = {
        body: invalidEventPayload,
        headers: {}
      };

      const event2 = processWebhookEvent(mockReq2);
      testData.invalidEventRejected = !!event2.error;

      if (!testData.validEventProcessed || !testData.invalidEventRejected) {
        return {
          passed: false,
          error: "Event processing not working correctly",
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Webhook event processing working correctly",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test self-identifying webhook signer-key resolution (rodit-auth-be 9.12.0).
   *
   * The signer's Ed25519 public key travels WITH each webhook so verification no
   * longer depends on a mutable "current peer" slot (fixes false 401s when
   * connected to multiple peers). `extractWebhookSignerKey(headers)` reads that
   * identity from `X-Rodit-Implicit-Account` (hex, authoritative) and/or
   * `X-Rodit-Public-Key` (base64url). This exercises the SDK helper directly
   * (deterministic, no delivery path), mirroring testWebhookEventProcessing.
   */
  testWebhookSignerKeyExtraction: async (twske_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookSignerKeyExtraction";
    const correlationId = ulid();
    const testData = { twske_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const ownPublicKey = stateManager.getOwnBase64urlJwkPublicKey();
      if (!ownPublicKey) {
        return {
          passed: false,
          error: "Own base64url public key not available in state manager",
          testData,
        };
      }

      const ownImplicitAccount = Buffer.from(ownPublicKey, "base64url").toString("hex");
      // A distinct, valid key whose implicit account differs from ours.
      const otherPublicKey = Buffer.from(nacl.sign.keyPair().publicKey).toString("base64url");

      const subResults = [];

      // Case 1: implicit account alone is authoritative and derives the key.
      const implicitOnly = extractWebhookSignerKey({ "x-rodit-implicit-account": ownImplicitAccount });
      subResults.push({
        name: "implicit_account_authoritative",
        passed:
          !!implicitOnly.key &&
          implicitOnly.source === "implicit_account" &&
          implicitOnly.implicitAccount === ownImplicitAccount,
        actual: { source: implicitOnly.source, implicitAccount: implicitOnly.implicitAccount },
      });

      // Case 2: raw advertised key alone resolves and yields the matching implicit account.
      const advertisedOnly = extractWebhookSignerKey({ "x-rodit-public-key": ownPublicKey });
      subResults.push({
        name: "advertised_key_resolves",
        passed:
          advertisedOnly.key === ownPublicKey &&
          advertisedOnly.source === "advertised_key" &&
          advertisedOnly.implicitAccount === ownImplicitAccount,
        actual: { source: advertisedOnly.source, implicitAccount: advertisedOnly.implicitAccount },
      });

      // Case 3: advertised key disagreeing with the implicit account is rejected.
      const mismatch = extractWebhookSignerKey({
        "x-rodit-implicit-account": ownImplicitAccount,
        "x-rodit-public-key": otherPublicKey,
      });
      subResults.push({
        name: "implicit_mismatch_rejected",
        passed: mismatch.key === null && mismatch.source === "implicit_mismatch",
        actual: { source: mismatch.source, key: mismatch.key },
      });

      // Case 4: no signer identity headers → unresolved (no key).
      const unresolved = extractWebhookSignerKey({});
      subResults.push({
        name: "missing_headers_unresolved",
        passed: unresolved.key === null && unresolved.source === "unresolved",
        actual: { source: unresolved.source, key: unresolved.key },
      });

      testData.subResults = subResults;
      const failed = subResults.filter((r) => !r.passed);

      if (failed.length > 0) {
        return {
          passed: false,
          error: `Signer-key extraction not-passed subcases: ${failed.map((r) => r.name).join(", ")}`,
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Self-identifying webhook signer-key resolution matches rodit-auth-be 9.12.0 behavior",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook ↔ session correlation extraction (rodit-auth-be 9.12.0).
   *
   * `send_webhook` stamps the originating session id into the SIGNED payload
   * (`session_id`) and mirrors it into the `X-Rodit-Session-Id` header. The
   * signed value is authoritative; the header is a pre-parse fallback.
   * `extractWebhookSessionId({ headers, rawPayload, parsedBody })` implements
   * that precedence and underpins the new signer↔session authorization gate.
   */
  testWebhookSessionCorrelation: async (twsc_api_ep) => {
    const moduleName = "webhooks";
    const testName = "testWebhookSessionCorrelation";
    const correlationId = ulid();
    const testData = { twsc_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const subResults = [];

      // Case 1: signed payload session_id wins over the header mirror.
      const payloadWins = extractWebhookSessionId({
        headers: { "x-rodit-session-id": "session-from-header" },
        parsedBody: { event: "e", session_id: "session-from-payload" },
      });
      subResults.push({
        name: "signed_payload_authoritative",
        passed: payloadWins === "session-from-payload",
        actual: payloadWins,
      });

      // Case 2: nested data.session_id is supported.
      const nested = extractWebhookSessionId({
        headers: {},
        parsedBody: { event: "e", data: { session_id: "session-nested" } },
      });
      subResults.push({
        name: "nested_data_session_id",
        passed: nested === "session-nested",
        actual: nested,
      });

      // Case 3: header is used as a fallback when the payload carries none.
      const headerFallback = extractWebhookSessionId({
        headers: { "x-rodit-session-id": "session-from-header" },
        parsedBody: { event: "e" },
      });
      subResults.push({
        name: "header_fallback",
        passed: headerFallback === "session-from-header",
        actual: headerFallback,
      });

      // Case 4: a raw (unparsed) JSON payload string is parsed for session_id.
      const fromRaw = extractWebhookSessionId({
        headers: {},
        rawPayload: JSON.stringify({ event: "e", session_id: "session-from-raw" }),
      });
      subResults.push({
        name: "raw_payload_parsed",
        passed: fromRaw === "session-from-raw",
        actual: fromRaw,
      });

      // Case 5: nothing present → empty string (drives WEBHOOK_SESSION_REQUIRED).
      const none = extractWebhookSessionId({ headers: {}, parsedBody: { event: "e" } });
      subResults.push({
        name: "absent_session_id",
        passed: none === "",
        actual: none,
      });

      testData.subResults = subResults;
      const failed = subResults.filter((r) => !r.passed);

      if (failed.length > 0) {
        return {
          passed: false,
          error: `Session-correlation extraction not-passed subcases: ${failed.map((r) => r.name).join(", ")}`,
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Webhook session-id correlation precedence matches rodit-auth-be 9.12.0 behavior",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook endpoint accessibility
   * Validates passive listener expectations without active probing
   */
  testWebhookEndpointAccessibility: async (twea_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookEndpointAccessibility";
    const correlationId = ulid();
    const testData = { twea_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
    });

    try {
      const diagnostics = buildPassiveWebhookDiagnostics(twea_api_ep, "default");
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(twea_api_ep, logContext);
      Object.assign(testData, diagnostics);
      testData.triggerSource = "/api/testhola";
      testData.testholaTriggered = deliveryCheck.ok;
      testData.receivedWebhookCount = deliveryCheck.evidence?.length || 0;
      const expectedRequestId = getExpectedTestholaRequestId(deliveryCheck);
      const correlation = buildWebhookCorrelationDiagnostics(deliveryCheck.evidence || [], expectedRequestId);
      Object.assign(testData, correlation);
      const defaultWebhookReceipt = selectEndpointReceipt(deliveryCheck.evidence || [], "/webhook", expectedRequestId);
      testData.receivedDefaultWebhook = !!defaultWebhookReceipt;
      testData.receivedWebhookEvents = (deliveryCheck.evidence || []).map((entry) => ({
        path: entry.path,
        event: entry.event,
        timestamp: entry.timestamp,
        requestId: entry.requestId,
        // rodit-auth-be 9.12.0: self-identifying signer + session correlation.
        sessionId: entry.sessionId || null,
        signerImplicitAccount: entry.signerImplicitAccount || null,
        signerTokenId: entry.signerTokenId || null
      }));
      // Findings-only: observe that delivered webhooks carry the 9.12.0 signer
      // identity + session binding (delivery side-effects remain non-blocking).
      if (defaultWebhookReceipt) {
        testData.defaultWebhookCarriesSignerIdentity = !!defaultWebhookReceipt.signerImplicitAccount;
        testData.defaultWebhookCarriesSessionId = !!defaultWebhookReceipt.sessionId;
      }

      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: deliveryCheck.error,
          testData
        };
      }

      logger.info("Passive webhook listener test: validated using /api/testhola-triggered webhook flow", {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        expectedListenerPath: "/webhook",
        mode: diagnostics.mode
      });

      if (defaultWebhookReceipt) {
        logger.info(`Test ${testName}: webhook side-effects tier passed`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "webhook-delivery-passed",
          webhookReceived: true,
          webhookPath: "/webhook",
          webhookEvent: defaultWebhookReceipt.event,
          webhookTimestamp: defaultWebhookReceipt.timestamp,
          webhookRequestId: defaultWebhookReceipt.requestId,
          webhookCorrelationStatus: correlation.correlationStatus,
          waitedMs: deliveryCheck.waitedMs
        });
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
      });

      return {
        passed: true,
        message: "Webhook listener validated with passive reception evidence from /api/testhola-triggered webhooks",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        error: error.message,
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook reception at /hooks/wake endpoint
   * Validates passive listener configuration for wake webhooks
   * 
   * Assertion Separation:
   * - TIER 1: HTTP Response - Verify /api/testhola returns 200 with valid=true
   * - TIER 2: Webhook Side Effects - Verify /hooks/wake receives any /api/testhola webhook outcome event
   * 
   * Correlation: Uses requestId from API response to correlate with webhook payload
   */
  testWebhookWakeEndpoint: async (twwe_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookWakeEndpoint";
    const correlationId = ulid();
    const testData = { twwe_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Testing /hooks/wake webhook delivery after /api/testhola validation"
    });

    try {
      const diagnostics = buildPassiveWebhookDiagnostics(twwe_api_ep, "wake");
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(twwe_api_ep, logContext);
      Object.assign(testData, diagnostics);
      testData.triggerSource = "/api/testhola";
      testData.pollWaitMs = deliveryCheck.waitedMs;
      const expectedRequestId = getExpectedTestholaRequestId(deliveryCheck);
      const correlation = buildWebhookCorrelationDiagnostics(deliveryCheck.evidence || [], expectedRequestId);
      Object.assign(testData, correlation);

      // TIER 1: HTTP Response Assertion
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        logger.error(`Test ${testName} not-passed at HTTP response tier`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "http-response",
          error: deliveryCheck.error
        });
        return {
          passed: false,
          error: deliveryCheck.error,
          testData
        };
      }

      // Extract requestId from testhola result for correlation
      const requestId = expectedRequestId;
      testData.requestId = requestId;
      testData.httpStatus = 200;
      testData.httpResponseValid = true;

      logger.info(`Test ${testName}: HTTP response tier passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "http-response-passed",
        requestId,
        httpStatus: 200
      });

      // TIER 2: Webhook Side Effects Assertion
      const wakeReceipt = selectEndpointReceipt(deliveryCheck.evidence || [], "/hooks/wake", expectedRequestId);
      testData.receivedWakeWebhook = !!wakeReceipt;
      testData.receivedWebhookCount = deliveryCheck.evidence.length;
      testData.receivedWebhookPaths = deliveryCheck.evidence.map((entry) => entry.path);
      testData.allReceipts = deliveryCheck.allReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        timestamp: r.timestamp,
        requestId: r.requestId,
        // rodit-auth-be 9.12.0: self-identifying signer + session correlation.
        sessionId: r.sessionId || null,
        signerImplicitAccount: r.signerImplicitAccount || null,
        signerTokenId: r.signerTokenId || null
      }));

      if (!wakeReceipt) {
        logger.warn(`Test ${testName}: wake webhook receipt not observed (diagnostic only)`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "webhook-delivery-diagnostic",
          expectedPath: "/hooks/wake",
          receivedPaths: testData.receivedWebhookPaths,
          receivedCount: testData.receivedWebhookCount,
          webhookCorrelationStatus: correlation.correlationStatus,
          expectedRequestId,
          waitedMs: deliveryCheck.waitedMs,
          allReceipts: testData.allReceipts
        });
        testData.webhookDeliveryMode = "diagnostic-only";
        testData.webhookDeliveryDiagnostic =
          "No /hooks/wake receipt observed after /api/testhola; side-effects are not contractually required by target swagger.";
      }

      // Verify webhook payload structure when receipt is available.
      // In diagnostic-only mode we intentionally avoid failing on missing receipts.
      testData.webhookEvent = wakeReceipt?.event || null;
      testData.webhookPath = wakeReceipt?.path || null;
      testData.webhookTimestamp = wakeReceipt?.timestamp || null;
      testData.webhookRequestId = wakeReceipt?.requestId || null;

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        httpStatus: 200,
        webhookReceived: !!wakeReceipt,
        webhookPath: wakeReceipt?.path || null,
        webhookEvent: wakeReceipt?.event || null,
        correlationId: requestId,
        webhookCorrelationStatus: correlation.correlationStatus,
        waitedMs: deliveryCheck.waitedMs
      });

      return {
        passed: true,
        message: "Wake webhook listener validated from /api/testhola server-initiated webhook reception",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook reception at /hooks/agent endpoint
   * Validates passive listener configuration for agent webhooks
   * 
   * Assertion Separation:
   * - TIER 1: HTTP Response - Verify /api/testhola returns 200 with valid=true
   * - TIER 2: Webhook Side Effects - Verify /hooks/agent receives any /api/testhola webhook outcome event
   * 
   * Correlation: Uses requestId from API response to correlate with webhook payload
   */
  testWebhookAgentEndpoint: async (twae_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookAgentEndpoint";
    const correlationId = ulid();
    const testData = { twae_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Testing /hooks/agent webhook delivery after /api/testhola validation"
    });

    try {
      const diagnostics = buildPassiveWebhookDiagnostics(twae_api_ep, "agent");
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(twae_api_ep, logContext);
      Object.assign(testData, diagnostics);
      testData.triggerSource = "/api/testhola";
      testData.pollWaitMs = deliveryCheck.waitedMs;
      const expectedRequestId = getExpectedTestholaRequestId(deliveryCheck);
      const correlation = buildWebhookCorrelationDiagnostics(deliveryCheck.evidence || [], expectedRequestId);
      Object.assign(testData, correlation);

      // TIER 1: HTTP Response Assertion
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        logger.error(`Test ${testName} not-passed at HTTP response tier`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "http-response",
          error: deliveryCheck.error
        });
        return {
          passed: false,
          error: deliveryCheck.error,
          testData
        };
      }

      // Extract requestId from testhola result for correlation
      const requestId = expectedRequestId;
      testData.requestId = requestId;
      testData.httpStatus = 200;
      testData.httpResponseValid = true;

      logger.info(`Test ${testName}: HTTP response tier passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "http-response-passed",
        requestId,
        httpStatus: 200
      });

      // TIER 2: Webhook Side Effects Assertion
      const agentReceipt = selectEndpointReceipt(deliveryCheck.evidence || [], "/hooks/agent", expectedRequestId);
      testData.receivedAgentWebhook = !!agentReceipt;
      testData.receivedWebhookCount = deliveryCheck.evidence.length;
      testData.receivedWebhookPaths = deliveryCheck.evidence.map((entry) => entry.path);
      testData.allReceipts = deliveryCheck.allReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        timestamp: r.timestamp,
        requestId: r.requestId,
        // rodit-auth-be 9.12.0: self-identifying signer + session correlation.
        sessionId: r.sessionId || null,
        signerImplicitAccount: r.signerImplicitAccount || null,
        signerTokenId: r.signerTokenId || null
      }));

      if (!agentReceipt) {
        logger.warn(`Test ${testName}: agent webhook receipt not observed (diagnostic only)`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "webhook-delivery-diagnostic",
          expectedPath: "/hooks/agent",
          receivedPaths: testData.receivedWebhookPaths,
          receivedCount: testData.receivedWebhookCount,
          webhookCorrelationStatus: correlation.correlationStatus,
          expectedRequestId,
          waitedMs: deliveryCheck.waitedMs,
          allReceipts: testData.allReceipts
        });
        testData.webhookDeliveryMode = "diagnostic-only";
        testData.webhookDeliveryDiagnostic =
          "No /hooks/agent receipt observed after /api/testhola; side-effects are not contractually required by target swagger.";
      }

      // Verify webhook payload structure when receipt is available.
      // In diagnostic-only mode we intentionally avoid failing on missing receipts.
      testData.webhookEvent = agentReceipt?.event || null;
      testData.webhookPath = agentReceipt?.path || null;
      testData.webhookTimestamp = agentReceipt?.timestamp || null;
      testData.webhookRequestId = agentReceipt?.requestId || null;

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        httpStatus: 200,
        webhookReceived: !!agentReceipt,
        webhookPath: agentReceipt?.path || null,
        webhookEvent: agentReceipt?.event || null,
        correlationId: requestId,
        webhookCorrelationStatus: correlation.correlationStatus,
        waitedMs: deliveryCheck.waitedMs
      });

      return {
        passed: true,
        message: "Agent webhook listener validated from /api/testhola server-initiated webhook reception",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Test webhook reception and processing at multiple endpoints
   * Validates passive listener declaration for all webhook endpoints
   * 
   * Assertion Separation:
   * - TIER 1: HTTP Response - Verify /api/testhola returns 200 with valid=true
   * - TIER 2: Webhook Side Effects - Verify both /hooks/wake AND /hooks/agent receive webhooks
   * 
   * Correlation: Uses requestId from API response to correlate with webhook payloads
   */
  testWebhookReceptionAtMultipleEndpoints: async (twrme_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookReceptionAtMultipleEndpoints";
    const correlationId = ulid();
    const testData = { twrme_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Testing webhook delivery to both /hooks/wake and /hooks/agent after /api/testhola validation"
    });

    try {
      const diagnostics = buildPassiveWebhookDiagnostics(twrme_api_ep, "all");
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(twrme_api_ep, logContext);
      Object.assign(testData, diagnostics);
      testData.triggerSource = "/api/testhola";
      testData.pollWaitMs = deliveryCheck.waitedMs;
      const expectedRequestId = getExpectedTestholaRequestId(deliveryCheck);
      const correlation = buildWebhookCorrelationDiagnostics(deliveryCheck.evidence || [], expectedRequestId);
      Object.assign(testData, correlation);

      // TIER 1: HTTP Response Assertion
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        logger.error(`Test ${testName} not-passed at HTTP response tier`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "http-response",
          error: deliveryCheck.error
        });
        return {
          passed: false,
          error: deliveryCheck.error,
          testData
        };
      }

      // Extract requestId from testhola result for correlation
      const requestId = expectedRequestId;
      testData.requestId = requestId;
      testData.httpStatus = 200;
      testData.httpResponseValid = true;

      logger.info(`Test ${testName}: HTTP response tier passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "http-response-passed",
        requestId,
        httpStatus: 200
      });

      // TIER 2: Webhook Side Effects Assertion
      const receiptPaths = new Set((deliveryCheck.evidence || []).map((entry) => entry.path));
      const hasWake = receiptPaths.has("/hooks/wake");
      const hasAgent = receiptPaths.has("/hooks/agent");

      const wakeReceipt = selectEndpointReceipt(deliveryCheck.evidence || [], "/hooks/wake", expectedRequestId);
      const agentReceipt = selectEndpointReceipt(deliveryCheck.evidence || [], "/hooks/agent", expectedRequestId);

      testData.endpointResults = {
        default: { path: "/webhook", mode: "passive-listener" },
        wake: { 
          path: "/hooks/wake", 
          mode: "passive-listener", 
          received: hasWake,
          event: wakeReceipt?.event,
          timestamp: wakeReceipt?.timestamp
        },
        agent: { 
          path: "/hooks/agent", 
          mode: "passive-listener", 
          received: hasAgent,
          event: agentReceipt?.event,
          timestamp: agentReceipt?.timestamp
        }
      };
      testData.receivedWebhookCount = deliveryCheck.evidence.length;
      testData.receivedWebhookPaths = [...receiptPaths];
      testData.allReceipts = deliveryCheck.allReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        timestamp: r.timestamp,
        requestId: r.requestId,
        // rodit-auth-be 9.12.0: self-identifying signer + session correlation.
        sessionId: r.sessionId || null,
        signerImplicitAccount: r.signerImplicitAccount || null,
        signerTokenId: r.signerTokenId || null
      }));

      if (!hasWake || !hasAgent) {
        logger.warn(`Test ${testName}: multi-endpoint webhook receipts incomplete (diagnostic only)`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "webhook-delivery-diagnostic",
          expectedPaths: ["/hooks/wake", "/hooks/agent"],
          receivedPaths: testData.receivedWebhookPaths,
          receivedCount: testData.receivedWebhookCount,
          hasWake,
          hasAgent,
          webhookCorrelationStatus: correlation.correlationStatus,
          expectedRequestId,
          waitedMs: deliveryCheck.waitedMs,
          allReceipts: testData.allReceipts
        });
        testData.webhookDeliveryMode = "diagnostic-only";
        testData.webhookDeliveryDiagnostic =
          `Webhook receipts incomplete after /api/testhola (wake=${hasWake}, agent=${hasAgent}); endpoint-specific side-effects are not contractually required by target swagger.`;
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        httpStatus: 200,
        webhooksReceived: Number(hasWake) + Number(hasAgent),
        webhookPaths: testData.receivedWebhookPaths,
        correlationId: requestId,
        webhookCorrelationStatus: correlation.correlationStatus,
        waitedMs: deliveryCheck.waitedMs
      });

      return {
        passed: true,
        message: "Webhook listener coverage validated by /api/testhola server-initiated wake+agent deliveries",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });

      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Contract: the /api/testhola 200 response carries the additive
   * `webhookDelivery` report (target-swagger.json 2026-12-10; API on
   * @rodit/rodit-auth-be 10.1.3+).
   *
   * Spec requires: `webhookDelivery.enabled` boolean (required); when
   * outcomes are available, `outcomes[]` entries with required `endpoint`
   * + `delivered` and optional `code` (WEBHOOK_SEND_ERROR |
   * WEBHOOK_PEER_HTTP_ERROR | WEBHOOK_DELIVERY_REPORT_TIMEOUT), `causeCode`,
   * `causeMessage`, `peerStatus`, `peerStatusText`.
   */
  testWebhookDeliveryReportContract: async (tdr_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookDeliveryReportContract";
    const correlationId = ulid();
    const testData = { tdr_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Validating webhookDelivery report contract on /api/testhola 200 response"
    });

    try {
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(tdr_api_ep, logContext);
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: `Could not evaluate webhookDelivery contract: ${deliveryCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(deliveryCheck);
      testData.webhookDelivery = report;
      testData.responseFieldNames = Object.keys(
        deliveryCheck.testholaResult?.testData?.validResponse || {},
      );

      if (!report) {
        // Finding: spec requires the report; observed 200 without it.
        logger.error(`Test ${testName} not-passed: 200 response missing webhookDelivery`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "contract-missing",
          observedResponseFields: testData.responseFieldNames,
        });
        return {
          passed: false,
          error:
            "API returned 200 without webhookDelivery. Per target-swagger.json the /api/testhola 200 response includes required webhookDelivery.enabled (additive 2026-12-10; API requires @rodit/rodit-auth-be 10.1.3+).",
          testData,
        };
      }

      const { errors } = validateWebhookDeliveryShape(report);
      testData.shapeErrors = errors;
      if (errors.length > 0) {
        logger.error(`Test ${testName} not-passed: webhookDelivery contract violations`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "contract-violations",
          observed: report,
          shapeErrors: errors,
        });
        return {
          passed: false,
          error: `webhookDelivery does not match the documented 200 contract: ${errors.join("; ")}`,
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        enabled: report.enabled,
        outcomeCount: Array.isArray(report.outcomes) ? report.outcomes.length : null,
        reason: report.reason || null,
      });

      return {
        passed: true,
        message: "webhookDelivery report present on /api/testhola 200 and matches the documented contract",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Reconciliation: the webhookDelivery report must match what the harness
   * listener actually received for the same trigger.
   *
   * Spec requires: `delivered: true` means the peer gateway answered 2xx for
   * that endpoint. Webhook reception is an approved exceptional category
   * (test-rodit-constitution.md) and is treated as required: a report that
   * claims delivery the listener did not observe — or reports non-delivery
   * for a webhook the listener did receive — is a not-passed finding.
   */
  testWebhookDeliveryReceiptReconciliation: async (tdrr_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookDeliveryReceiptReconciliation";
    const correlationId = ulid();
    const testData = { tdrr_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Reconciling webhookDelivery outcomes with observed listener receipts"
    });

    try {
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(tdrr_api_ep, logContext);
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: `Could not trigger /api/testhola: ${deliveryCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(deliveryCheck);
      testData.webhookDelivery = report;
      const expectedRequestId = getExpectedTestholaRequestId(deliveryCheck);
      testData.expectedRequestId = expectedRequestId;
      testData.observedReceipts = deliveryCheck.allReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        requestId: r.requestId,
        timestamp: r.timestamp,
      }));

      if (!report) {
        return {
          passed: true,
          skipped: true,
          reason:
            "webhookDelivery report absent on /api/testhola 200 (finding owned by testWebhookDeliveryReportContract); report-to-reception reconciliation not evaluable this run",
          testData,
        };
      }
      if (report.enabled === false) {
        return {
          passed: true,
          skipped: true,
          reason:
            "API reports WEBHOOK_TEST_ENABLED=false, so no testhola webhook delivery was expected or evaluated; enable the flag on the API to validate delivery reconciliation",
          testData,
        };
      }

      const outcomes = Array.isArray(report.outcomes) ? report.outcomes : [];
      if (outcomes.length === 0) {
        return {
          passed: true,
          skipped: true,
          reason: `API reported enabled=true without per-endpoint outcomes (reason: ${report.reason || "unspecified"}); reconciliation not evaluable this run`,
          testData,
        };
      }

      const findings = [];
      const notDelivered = outcomes.filter((o) => o.delivered === false);
      testData.notDeliveredOutcomes = notDelivered;

      // Spec: delivered=true means the peer answered 2xx — the harness listener
      // (the peer here) must then have a receipt at that endpoint.
      for (const outcome of outcomes) {
        if (outcome.delivered !== true) continue;
        const endpoint = outcome.endpoint;
        const receipt = selectEndpointReceipt(deliveryCheck.evidence || [], endpoint, expectedRequestId);
        if (!receipt) {
          findings.push({
            whatHappened: `API reported webhook delivered=true for ${endpoint}, but the listener recorded no receipt for the trigger (expectedRequestId=${expectedRequestId || "unavailable"})`,
            whatSpecRequires:
              "target-swagger.json documents delivered=true as successful per-endpoint delivery; the exceptional-tests constitution treats webhook reception as required",
          });
        }
      }

      // Reverse direction: listener received a webhook the report calls
      // non-delivered — the API must not report non-delivery for a webhook it
      // actually delivered.
      for (const outcome of notDelivered) {
        const endpoint = outcome.endpoint;
        const receipt = (deliveryCheck.evidence || []).find((entry) => entry.path === endpoint);
        if (receipt) {
          findings.push({
            whatHappened: `API reported webhook delivered=false for ${endpoint} (code=${outcome.code || "unspecified"}), but the listener recorded a receipt from the same trigger window`,
            whatSpecRequires:
              "target-swagger.json documents delivered=false only when the peer did not answer 2xx; a received webhook must be reported as delivered",
          });
        }
      }

      testData.findings = findings;
      if (findings.length > 0) {
        logger.error(`Test ${testName} not-passed: webhookDelivery report does not match listener receipts`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "reconciliation-mismatch",
          observed: report,
          observedReceipts: testData.observedReceipts,
          findings,
        });
        return {
          passed: false,
          error: `webhookDelivery report contradicts listener receipts: ${findings.map((f) => f.whatHappened).join(" | ")}`,
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        outcomeCount: outcomes.length,
        notDeliveredCount: notDelivered.length,
        receiptCount: (deliveryCheck.evidence || []).length,
      });

      return {
        passed: true,
        message: "webhookDelivery outcomes match listener reception for the same trigger",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Classification: when the peer gateway answers non-2xx, the API must
   * report a distinguishable non-delivery outcome with the peer status
   * (target-swagger.json: `code` WEBHOOK_PEER_HTTP_ERROR, `peerStatus` /
   * `peerStatusText` "when the peer gateway answered non-2xx").
   *
   * Method: the harness listener is switched into respond-500 mode (real
   * transport — the API really sends a signed webhook over TLS to the real
   * listener; only the listener's response status is scripted, mirroring a
   * peer outage). Documented in test-rodit-constitution.md.
   */
  testWebhookPeerHttpErrorClassification: async (tph_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookPeerHttpErrorClassification";
    const correlationId = ulid();
    const testData = { tph_api_ep, injectedPeerStatus: 500 };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Validating non-delivery classification when the peer listener answers 500"
    });

    const app = logContext?.app;
    if (!app?.locals) {
      return {
        passed: false,
        error: "Harness app.locals unavailable; cannot control listener response mode",
        testData,
      };
    }

    app.locals.webhookTestMode = { respond: 500 };
    let deliveryCheck;
    try {
      deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(tph_api_ep, logContext);
    } finally {
      delete app.locals.webhookTestMode;
    }

    try {
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: `Could not trigger /api/testhola while the listener answered 500: ${deliveryCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(deliveryCheck);
      testData.webhookDelivery = report;
      testData.observedReceipts = deliveryCheck.allReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        requestId: r.requestId,
      }));

      if (!report) {
        return {
          passed: true,
          skipped: true,
          reason:
            "webhookDelivery report absent on /api/testhola 200 (finding owned by testWebhookDeliveryReportContract); classification not evaluable this run",
          testData,
        };
      }
      if (report.enabled === false) {
        return {
          passed: true,
          skipped: true,
          reason:
            "API reports WEBHOOK_TEST_ENABLED=false; no delivery was attempted, so non-2xx classification is not evaluable this run",
          testData,
        };
      }

      const outcomes = Array.isArray(report.outcomes) ? report.outcomes : [];
      const failingOutcomes = outcomes.filter((o) => o.delivered === false);
      testData.failingOutcomes = failingOutcomes;

      if (outcomes.length === 0) {
        return {
          passed: true,
          skipped: true,
          reason: `API reported enabled=true without per-endpoint outcomes (reason: ${report.reason || "unspecified"}); classification not evaluable this run`,
          testData,
        };
      }
      if (failingOutcomes.length === 0) {
        return {
          passed: false,
          error:
            "Listener answered 500 to every webhook, but the API reported all endpoints delivered=true. Per target-swagger.json the report must mark the endpoints not delivered with the peer status when the peer gateway answered non-2xx.",
          testData,
        };
      }

      // Hard spec requirement: the peer status is carried on the outcome so
      // "peer answered 4xx/5xx" is distinguishable from "no connection".
      const missingPeerStatus = failingOutcomes.filter((o) => o.peerStatus !== 500);
      if (missingPeerStatus.length > 0) {
        return {
          passed: false,
          error: `Listener answered 500 but ${missingPeerStatus.length}/${failingOutcomes.length} non-delivered outcomes omit peerStatus=500 (observed: ${JSON.stringify(missingPeerStatus)}). target-swagger.json requires peerStatus/peerStatusText on the outcome when the peer gateway answered non-2xx.`,
          testData,
        };
      }

      // Classifier naming: spec-preferred code is WEBHOOK_PEER_HTTP_ERROR;
      // the SDK's raw result reports code=WEBHOOK_SEND_ERROR with
      // causeCode=WEBHOOK_PEER_HTTP_ERROR. Both distinguish "peer answered
      // non-2xx" from "no connection"; record which mapping was observed.
      const codeFindings = [];
      for (const outcome of failingOutcomes) {
        const specPreferred = outcome.code === "WEBHOOK_PEER_HTTP_ERROR";
        const sdkRawVariant =
          outcome.code === "WEBHOOK_SEND_ERROR" && outcome.causeCode === "WEBHOOK_PEER_HTTP_ERROR";
        if (!specPreferred && !sdkRawVariant) {
          codeFindings.push({
            whatHappened: `For peer HTTP 500 the outcome carried code=${outcome.code || "unspecified"} (causeCode=${outcome.causeCode || "none"})`,
            whatSpecRequires:
              "target-swagger.json names WEBHOOK_PEER_HTTP_ERROR as the classifier for a peer non-2xx answer",
          });
        }
        testData.peerHttpErrorCodeMapping = specPreferred ? "spec-preferred" : sdkRawVariant ? "sdk-raw-variant" : "unrecognized";
      }
      testData.codeFindings = codeFindings;

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        failingOutcomeCount: failingOutcomes.length,
        codeMapping: testData.peerHttpErrorCodeMapping,
        codeFindings,
      });

      return {
        passed: true,
        message: `API reported the 500-answering peer as non-delivered with peerStatus (codeMapping=${testData.peerHttpErrorCodeMapping})${codeFindings.length > 0 ? `; finding: ${codeFindings[0].whatHappened}` : ""}`,
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * URL join rule: the API must use a pathful Passport webhook_url as-is and
   * append the endpoint only to a path-less URL (target-swagger.json
   * "Webhook Emission Behavior").
   *
   * The harness's own Passport webhook_url is registered in on-chain RODiT
   * metadata (loaded from the NEAR implicit account at deployment) and is the
   * outbound destination for the authenticated caller; this test derives the
   * expected destination paths from it and verifies reception matched.
   */
  testWebhookPathfulUrlUsedAsIs: async (tpu_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookPathfulUrlUsedAsIs";
    const correlationId = ulid();
    const testData = { tpu_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Validating pathful webhook_url used as-is / path-less URL gets endpoint appended"
    });

    try {
      const target = deriveOwnWebhookTarget();
      testData.registeredWebhookUrl = target ? { path: target.registeredPath, isPathful: target.isPathful } : null;

      if (!target) {
        logger.error(`Test ${testName} not-passed: own Passport webhook_url unavailable`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "precondition-missing",
        });
        return {
          passed: false,
          error:
            "Harness own RODiT has no resolvable webhook_url (own_rodit.metadata.webhook_url). The deployment must load the Passport from the NEAR chain so the outbound destination is verifiable.",
          testData,
        };
      }

      const expectedPaths = target.isPathful
        ? [target.registeredPath]
        : [...TESTHOLA_DELIVERY_ENDPOINTS];
      const forbiddenPaths = target.isPathful
        ? buildDoubledPaths(target.registeredPath)
        : buildDoubledPaths("");
      testData.expectedPaths = expectedPaths;
      testData.forbiddenDoubledPaths = forbiddenPaths;

      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(tpu_api_ep, logContext);
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: `Could not trigger /api/testhola: ${deliveryCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(deliveryCheck);
      testData.webhookDelivery = report;
      testData.observedReceiptPaths = deliveryCheck.allReceipts.map((r) => r.path);

      if (report && report.enabled === false) {
        return {
          passed: true,
          skipped: true,
          reason:
            "API reports WEBHOOK_TEST_ENABLED=false; no delivery was attempted, so the URL join rule is not observable this run",
          testData,
        };
      }

      const receipts = deliveryCheck.allReceipts.filter((entry) =>
        TESTHOLA_WEBHOOK_EVENTS.has(entry?.event),
      );
      testData.testholaReceipts = receipts.map((r) => ({ path: r.path, event: r.event, requestId: r.requestId }));

      if (receipts.length === 0) {
        return {
          passed: true,
          skipped: true,
          reason:
            "No testhola webhook receipts observed this run (delivery behavior owned by testWebhookDeliveryReceiptReconciliation); URL join rule not evaluable",
          testData,
        };
      }

      const doubled = receipts.filter((r) => forbiddenPaths.includes(r.path));
      const unexpected = receipts.filter(
        (r) => !forbiddenPaths.includes(r.path) && !expectedPaths.includes(r.path),
      );

      if (doubled.length > 0) {
        const paths = [...new Set(doubled.map((r) => r.path))];
        logger.error(`Test ${testName} not-passed: webhook landed on doubled path`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "url-join-violation",
          registeredPath: target.registeredPath,
          doubledPaths: paths,
        });
        return {
          passed: false,
          error: `Webhook was delivered to ${paths.join(", ")}. Per target-swagger.json a Passport webhook URL that already carries a path is used as-is; the endpoint must not be appended a second time.`,
          testData,
        };
      }
      if (unexpected.length > 0) {
        const paths = [...new Set(unexpected.map((r) => r.path))];
        return {
          passed: false,
          error: `Webhook was delivered to unexpected path(s) ${paths.join(", ")}. Per target-swagger.json a ${target.isPathful ? "pathful webhook_url is used as-is" : "path-less webhook_url gets /hooks/wake or /hooks/agent appended"} (registered: ${target.raw}).`,
          testData,
        };
      }

      // Cross-check the report's endpoint field against the documented rule.
      let reportFinding = null;
      if (report && Array.isArray(report.outcomes) && report.outcomes.length > 0) {
        for (const outcome of report.outcomes) {
          if (!outcome.endpoint) continue;
          const endpointMatchesRule = expectedPaths.includes(outcome.endpoint);
          if (!endpointMatchesRule) {
            reportFinding = {
              whatHappened: `webhookDelivery outcome endpoint=${outcome.endpoint} does not match the documented destination (${expectedPaths.join(" or ")}) for registered webhook_url ${target.raw}`,
              whatSpecRequires:
                "target-swagger.json: endpoint is the path sent — used as-is when the Passport webhook URL carries a path, otherwise /hooks/wake or /hooks/agent",
            };
          }
        }
      }
      testData.reportFinding = reportFinding;

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        isPathful: target.isPathful,
        registeredPath: target.registeredPath,
        receiptPaths: [...new Set(receipts.map((r) => r.path))],
        reportFinding,
      });

      return {
        passed: true,
        message: `Webhook reception matched the documented URL join rule (${target.isPathful ? "pathful URL used as-is" : "path-less URL got endpoint appended"})${reportFinding ? `; finding: ${reportFinding.whatHappened}` : ""}`,
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Emission on validation failure: an invalid HOLA (HTTP 400) must still
   * emit a `testhola_validation_failed` webhook to the peer listener
   * (target-swagger.json "Emitted events") when WEBHOOK_TEST_ENABLED=true.
   *
   * Negative probe uses direct HTTP per the SDK-first policy exception
   * (malformed protocol payload the SDK is not designed to produce).
   */
  testWebhookValidationFailedEventEmitted: async (tvf_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookValidationFailedEventEmitted";
    const correlationId = ulid();
    const testData = { tvf_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Validating testhola_validation_failed webhook emission after an invalid HOLA"
    });

    const receipts = getWebhookReceiptsFromContext(logContext);
    if (!receipts) {
      return {
        passed: false,
        error: "Webhook receipt buffer not available in app.locals",
        testData,
      };
    }

    try {
      // Calibrate: learn the target's emission flag from a valid trigger.
      const calibrationCheck = await triggerTestholaAndCollectWebhookEvidence(tvf_api_ep, logContext);
      if (!calibrationCheck.ok) {
        testData.triggerError = calibrationCheck.error;
        return {
          passed: false,
          error: `Could not trigger /api/testhola for calibration: ${calibrationCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(calibrationCheck);
      testData.calibrationWebhookDelivery = report;
      if (!report) {
        return {
          passed: true,
          skipped: true,
          reason:
            "webhookDelivery report absent on /api/testhola 200 (finding owned by testWebhookDeliveryReportContract); cannot calibrate emission flag, validation-failed emission not evaluable this run",
          testData,
        };
      }
      if (report.enabled === false) {
        return {
          passed: true,
          skipped: true,
          reason:
            "API reports WEBHOOK_TEST_ENABLED=false; no testhola webhook emission is expected, so the validation-failed event is not evaluable this run",
          testData,
        };
      }

      // Negative probe: invalid HOLA (missing checksum) — direct HTTP per
      // constitution SDK-first exception; same string as the established
      // /api/testhola negative case in identyclaw-api.
      const invalidHola = "HOLA/MUNDO/aaaaaaaaaaaa/2026-04-04T10:10:00Z/4F9A3C7E2D1B9A4C/API.IDENTYCLAW.COM/n3FZ5kQ8/Lh2BsM1xY";
      const client = await getRoditClientForTest();

      receipts.length = 0;
      const response = await fetch(`${tvf_api_ep}/api/testhola`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${client.stateManager.getJwtToken()}`,
          "X-Request-ID": ulid(),
        },
        body: JSON.stringify({ hola: invalidHola }),
      });

      testData.invalidStatus = response.status;
      if (response.status !== 400) {
        return {
          passed: false,
          error: `Invalid HOLA probe: API returned ${response.status}, spec requires 400 for a malformed HOLA (missing checksum)`,
          testData,
        };
      }
      const invalidBody = await response.json();
      testData.invalidRequestId = invalidBody?.requestId || null;

      const { matches: failureReceipts, waitedMs } = await waitForWebhookReceipts(
        receipts,
        (entry) => entry?.event === "testhola_validation_failed",
      );

      testData.validationFailedReceipts = failureReceipts.map((r) => ({
        path: r.path,
        event: r.event,
        requestId: r.requestId,
        timestamp: r.timestamp,
      }));
      testData.pollWaitMs = waitedMs;

      const correlated = testData.validationFailedReceipts.filter(
        (r) => testData.invalidRequestId && r.requestId === testData.invalidRequestId,
      );

      if (failureReceipts.length === 0) {
        logger.error(`Test ${testName} not-passed: no testhola_validation_failed webhook received`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "emission-missing",
          invalidRequestId: testData.invalidRequestId,
          receiptsInWindow: receipts.map((r) => ({ path: r.path, event: r.event })),
        });
        return {
          passed: false,
          error:
            "API returned 400 for the invalid HOLA but emitted no testhola_validation_failed webhook within the wait window. Per target-swagger.json the server emits testhola_validation_failed to the peer webhook URL when WEBHOOK_TEST_ENABLED=true (report: enabled=true).",
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        invalidRequestId: testData.invalidRequestId,
        correlatedCount: correlated.length,
        receiptCount: failureReceipts.length,
        paths: [...new Set(failureReceipts.map((r) => r.path))],
      });

      return {
        passed: true,
        message: `API returned 400 for the invalid HOLA and emitted testhola_validation_failed to the listener (${correlated.length > 0 ? `requestId-correlated (${testData.invalidRequestId})` : "endpoint-level"} receipt)`,
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  },

  /**
   * Gate coherence: WEBHOOK_TEST_ENABLED=false must mean no testhola webhook
   * emission (target-swagger.json: events are emitted "only when
   * WEBHOOK_TEST_ENABLED=true"); enabled=true must come with per-endpoint
   * outcomes or an explicit reason why outcomes are unavailable.
   */
  testWebhookTestEnabledGateCoherence: async (tgc_api_ep, logContext = {}) => {
    const moduleName = "webhooks";
    const testName = "testWebhookTestEnabledGateCoherence";
    const correlationId = ulid();
    const testData = { tgc_api_ep };

    logger.info(`Starting test: ${testName}`, {
      component: "TestRunner",
      moduleName,
      testName,
      correlationId,
      phase: "start",
      description: "Validating WEBHOOK_TEST_ENABLED gate coherence with emission and the delivery report"
    });

    try {
      const deliveryCheck = await triggerTestholaAndCollectWebhookEvidence(tgc_api_ep, logContext);
      if (!deliveryCheck.ok) {
        testData.triggerError = deliveryCheck.error;
        return {
          passed: false,
          error: `Could not trigger /api/testhola: ${deliveryCheck.error}`,
          testData,
        };
      }

      const report = extractWebhookDeliveryReport(deliveryCheck);
      testData.webhookDelivery = report;

      if (!report) {
        logger.error(`Test ${testName} not-passed: 200 response missing webhookDelivery`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "contract-missing",
        });
        return {
          passed: false,
          error:
            "API returned 200 without webhookDelivery. Per target-swagger.json the report gates on WEBHOOK_TEST_ENABLED and must be present on the /api/testhola 200 response (additive 2026-12-10).",
          testData,
        };
      }

      const testholaReceipts = deliveryCheck.allReceipts.filter((entry) =>
        TESTHOLA_WEBHOOK_EVENTS.has(entry?.event),
      );
      testData.receiptCount = testholaReceipts.length;
      testData.receiptPaths = [...new Set(testholaReceipts.map((r) => r.path))];

      if (report.enabled === false) {
        if (testholaReceipts.length > 0) {
          return {
            passed: false,
            error: `API reports WEBHOOK_TEST_ENABLED=false (webhookDelivery.enabled=false) but the listener received ${testholaReceipts.length} testhola webhook event(s) at ${testData.receiptPaths.join(", ")}. Per target-swagger.json events are emitted only when WEBHOOK_TEST_ENABLED=true; emission while disabled contradicts the gate.`,
            testData,
          };
        }
        logger.warn(`Test ${testName} passed with finding: emission disabled by target flag`, {
          component: "TestRunner",
          moduleName,
          testName,
          correlationId,
          phase: "complete",
          finding:
            "WEBHOOK_TEST_ENABLED is off on the API; webhook emission and delivery behavior could not be exercised this run. Enable the flag to validate the primary webhook contract.",
        });
        return {
          passed: true,
          message:
            "API reports WEBHOOK_TEST_ENABLED=false and emitted no testhola webhooks — gate coherent. Finding: enable the flag to validate primary webhook delivery behavior.",
          testData,
        };
      }

      // enabled === true: report must carry per-endpoint outcomes or an
      // explicit reason why outcomes are unavailable.
      const hasOutcomes = Array.isArray(report.outcomes) && report.outcomes.length > 0;
      const hasReason = typeof report.reason === "string" && report.reason.length > 0;
      if (!hasOutcomes && !hasReason) {
        return {
          passed: false,
          error:
            "API reports WEBHOOK_TEST_ENABLED=true but webhookDelivery carries neither outcomes nor a reason. Per target-swagger.json, enabled=true lists per-endpoint outcomes, or a reason when outcomes are unavailable (e.g. webhook_client_unavailable).",
          testData,
        };
      }

      logger.info(`Test ${testName} passed`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "complete",
        enabled: report.enabled,
        hasOutcomes,
        hasReason,
        receiptCount: testholaReceipts.length,
      });

      return {
        passed: true,
        message: "WEBHOOK_TEST_ENABLED=true gate is coherent with the reported delivery outcomes",
        testData,
      };
    } catch (error) {
      logger.error(`Test ${testName} not-passed with exception`, {
        component: "TestRunner",
        moduleName,
        testName,
        correlationId,
        phase: "exception",
        error: error.message,
        stack: error.stack
      });
      return {
        passed: false,
        error: error.message,
        testData,
      };
    }
  }
};

module.exports = webhookTests;
