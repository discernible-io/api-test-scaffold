"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "../..");
const ABI_PATH = path.join(REPO_ROOT, "api-docs", "abi-contract.json");
const METHOD_NAME_RE = /method_name\s*:\s*["']([A-Za-z0-9_]+)["']/g;

const SCAN_ROOTS = [
  path.join(REPO_ROOT, "sdk"),
];

function loadAbiMethodNames() {
  const abi = JSON.parse(fs.readFileSync(ABI_PATH, "utf8"));
  const functions = abi?.body?.functions;
  assert.ok(Array.isArray(functions), "abi-contract.json body.functions must be an array");
  return new Set(functions.map((fn) => fn.name).filter(Boolean));
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "test") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function collectMethodNames() {
  const found = [];
  for (const root of SCAN_ROOTS) {
    for (const file of walkJsFiles(root)) {
      const text = fs.readFileSync(file, "utf8");
      METHOD_NAME_RE.lastIndex = 0;
      let match;
      while ((match = METHOD_NAME_RE.exec(text))) {
        found.push({
          method: match[1],
          file: path.relative(REPO_ROOT, file),
        });
      }
    }
  }
  return found;
}

describe("NEAR method_name allowlist against api-docs/abi-contract.json", () => {
  it("every rodit-auth method_name exists on the Passport contract ABI", () => {
    const allowed = loadAbiMethodNames();
    const calls = collectMethodNames();
    assert.ok(calls.length > 0, "expected at least one method_name in rodit-auth sources");

    const unknown = calls.filter((call) => !allowed.has(call.method));
    assert.deepEqual(
      unknown,
      [],
      unknown
        .map((call) => `${call.method} in ${call.file} is not in api-docs/abi-contract.json`)
        .join("\n")
    );
  });

  it("does not treat a leftover metric label as a contract method_name", () => {
    const calls = collectMethodNames();
    assert.equal(
      calls.some((call) => call.method === "rodit_lookup"),
      false
    );
  });
});
