"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

describe("public barrel Must/Should exports", () => {
  const pkg = require("..");

  it("exposes Must helpers as top-level functions", () => {
    assert.equal(typeof pkg.authenticate_webhook, "function");
    assert.equal(typeof pkg.parseRoditJwtDurationSeconds, "function");
    assert.equal(typeof pkg.resolveSessionExpirationUnix, "function");
    assert.equal(typeof pkg.resolveCredentialExpirationUnix, "function");
  });

  it("dual-exports webhook factory helpers at top level", () => {
    assert.equal(typeof pkg.createWebhookHandler, "function");
    assert.equal(typeof pkg.processWebhookEvent, "function");
    assert.equal(typeof pkg.WebhookEventHandlerFactory, "function");
    assert.equal(pkg.createWebhookHandler, pkg.webhookHandler.createWebhookHandler);
    assert.equal(pkg.processWebhookEvent, pkg.webhookHandler.processWebhookEvent);
    assert.equal(
      pkg.WebhookEventHandlerFactory,
      pkg.webhookHandler.WebhookEventHandlerFactory
    );
  });
});
