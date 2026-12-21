/**
 * Keep harness POST /api/login traffic under the documented 30/60s per-IP cap.
 * Direct login contract probes and RoditClient.login_server share this gate.
 */

"use strict";

const { logger } = require("../../sdk");

const WINDOW_MS = 60_000;
const MAX_LOGINS_PER_WINDOW = 28;
const MAX_429_RETRIES = 4;

const loginTimestamps = [];
let slotChain = Promise.resolve();
let installed = false;
let originalFetch = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function prune(now) {
  while (loginTimestamps.length > 0 && now - loginTimestamps[0] >= WINDOW_MS) {
    loginTimestamps.shift();
  }
}

function requestUrl(input) {
  if (typeof input === "string") return input;
  if (input && typeof input.url === "string") return input.url;
  return "";
}

function requestMethod(input, init = {}) {
  if (init && init.method) return String(init.method).toUpperCase();
  if (input && typeof input === "object" && input.method) {
    return String(input.method).toUpperCase();
  }
  return "GET";
}

function isLoginPost(input, init) {
  if (requestMethod(input, init) !== "POST") return false;
  const raw = requestUrl(input);
  try {
    const pathname = new URL(raw, "http://local.invalid").pathname.replace(/\/$/, "");
    return pathname === "/api/login" || pathname.endsWith("/api/login");
  } catch {
    return /\/api\/login(?:\?|$)/.test(raw);
  }
}

async function waitForLoginSlot() {
  const run = slotChain.then(async () => {
    for (;;) {
      const now = Date.now();
      prune(now);
      if (loginTimestamps.length < MAX_LOGINS_PER_WINDOW) {
        loginTimestamps.push(now);
        return;
      }
      const waitMs = Math.max(50, WINDOW_MS - (now - loginTimestamps[0]) + 25);
      logger.info("Login budget wait before POST /api/login", {
        component: "LoginBudget",
        waitMs,
        inWindow: loginTimestamps.length,
        maxPerWindow: MAX_LOGINS_PER_WINDOW,
      });
      await sleep(waitMs);
    }
  });
  slotChain = run.catch(() => {});
  await run;
}

function retryAfterMs(response) {
  const header = response?.headers?.get?.("Retry-After");
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(seconds, 1) * 1000, 60_000);
  }
  return 5_000;
}

function installLoginBudget() {
  if (installed) return;
  if (typeof global.fetch !== "function") {
    throw new Error("global.fetch is required to install the login budget");
  }
  originalFetch = global.fetch.bind(global);
  global.fetch = async function loginBudgetFetch(input, init) {
    if (!isLoginPost(input, init || {})) {
      return originalFetch(input, init);
    }

    let lastResponse = null;
    for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
      await waitForLoginSlot();
      lastResponse = await originalFetch(input, init);
      if (lastResponse.status !== 429) {
        return lastResponse;
      }
      if (attempt === MAX_429_RETRIES) {
        return lastResponse;
      }
      const waitMs = retryAfterMs(lastResponse);
      logger.warn("POST /api/login returned 429; waiting Retry-After", {
        component: "LoginBudget",
        attempt: attempt + 1,
        waitMs,
      });
      await sleep(waitMs);
    }
    return lastResponse;
  };
  installed = true;
  logger.info("Installed POST /api/login budget (28/60s, Retry-After on 429)", {
    component: "LoginBudget",
  });
}

module.exports = {
  installLoginBudget,
  waitForLoginSlot,
  isLoginPost,
};
