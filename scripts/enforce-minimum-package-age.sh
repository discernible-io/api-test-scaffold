#!/usr/bin/env node
/**
 * Enforce minimum package age (venue-gear-filth item 22).
 *
 * Evaluates LOCKFILE-RESOLVED versions (package-lock.json / sdk/package-lock.json),
 * not registry range heads: `npm view name@range` resolves to the newest release
 * matching a range, which falsely blocks installs whenever any range-resolvable
 * release is younger than the minimum age even though the locked install predates it.
 *
 * --self-test runs fixture-based checks of the resolution logic (no network).
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const MINIMUM_AGE_DAYS = 3;
const MINIMUM_AGE_EXCEPTIONS = new Set(["@rodit/rodit-auth-be"]);
const PACKAGE_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"];
const LOCKFILE_PAIRS = [
  { packageJsonPath: "package.json", lockfilePath: "package-lock.json" },
  { packageJsonPath: "sdk/package.json", lockfilePath: "sdk/package-lock.json" },
];

function npmView(spec, field) {
  try {
    const output = execFileSync("npm", ["view", spec, field, "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

    return output ? JSON.parse(output) : null;
  } catch (error) {
    const stderr = error.stderr ? String(error.stderr).trim() : error.message;
    throw new Error(`npm view failed: ${stderr}`);
  }
}

function getPublishTime(name, version) {
  const value = npmView(`${name}@${version}`, "time");

  if (!value || !value[version]) {
    throw new Error(`publish time not found for ${name}@${version}`);
  }

  return new Date(value[version]);
}

/**
 * Build a name -> resolved-version map from a lockfile.
 * v3: walk `packages` entries (key "node_modules/<name>"); prefer the shallowest
 * install (fewest node_modules segments) since that is what resolves at the root.
 * v1: walk the nested `dependencies` tree.
 */
function readLockfileVersions(lockfilePath) {
  const lock = JSON.parse(fs.readFileSync(lockfilePath, "utf8"));
  const versions = new Map();
  const depths = new Map();

  const consider = (name, version, depth) => {
    if (typeof version !== "string" || !version) return;
    const known = depths.get(name);
    if (known === undefined || depth < known) {
      versions.set(name, version);
      depths.set(name, depth);
    }
  };

  if (Array.isArray(lock.packages) || typeof lock.packages === "object") {
    for (const [key, entry] of Object.entries(lock.packages || {})) {
      if (!key.startsWith("node_modules/")) continue;
      const name = key.split("node_modules/").filter(Boolean).pop();
      const depth = (key.match(/node_modules\//g) || []).length;
      consider(name, entry && entry.version, depth);
    }
    return versions;
  }

  if (lock.dependencies && typeof lock.dependencies === "object") {
    const walk = (deps, depth) => {
      for (const [name, entry] of Object.entries(deps || {})) {
        consider(name, entry && entry.version, depth);
        if (entry && entry.dependencies) walk(entry.dependencies, depth + 1);
      }
    };
    walk(lock.dependencies, 1);
  }

  return versions;
}

function collectDependencies(packageJson, packageJsonPath) {
  return PACKAGE_SECTIONS.flatMap((section) => {
    const dependencies = packageJson[section] || {};

    return Object.entries(dependencies).map(([name, range]) => ({
      name,
      range,
      section,
      packageJsonPath,
    }));
  });
}

/**
 * Resolve each dependency to its lockfile version.
 * @returns {{ resolved: Array<{name, range, section, packageJsonPath, version}>, missing: Array<{name, range, section, packageJsonPath}> }}
 */
function resolveFromLockfiles(dependencies, lockfiles) {
  const resolved = [];
  const missing = [];

  for (const dependency of dependencies) {
    const lockVersions = lockfiles.get(dependency.packageJsonPath);
    const version = lockVersions && lockVersions.get(dependency.name);

    if (version) {
      resolved.push({ ...dependency, version });
    } else {
      missing.push(dependency);
    }
  }

  return { resolved, missing };
}

function main() {
  if (process.argv.includes("--self-test")) {
    selfTest();
    return;
  }

  const lockfiles = new Map();
  const dependencies = [];

  for (const { packageJsonPath, lockfilePath } of LOCKFILE_PAIRS) {
    const absolutePackageJson = path.join(process.cwd(), packageJsonPath);
    const absoluteLockfile = path.join(process.cwd(), lockfilePath);
    const packageJson = JSON.parse(fs.readFileSync(absolutePackageJson, "utf8"));

    if (!fs.existsSync(absoluteLockfile)) {
      console.error(
        `[minimum-package-age] Lockfile missing for ${packageJsonPath}: ${lockfilePath} (run npm install to sync)`,
      );
      process.exit(1);
    }

    lockfiles.set(packageJsonPath, readLockfileVersions(absoluteLockfile));
    dependencies.push(...collectDependencies(packageJson, packageJsonPath));
  }

  const { resolved, missing } = resolveFromLockfiles(dependencies, lockfiles);

  if (missing.length > 0) {
    console.error(
      "[minimum-package-age] Lockfile out of sync with package.json (run npm install):",
    );
    for (const dependency of missing) {
      console.error(
        `  - ${dependency.packageJsonPath}: ${dependency.name}@${dependency.range} (${dependency.section}) not in lockfile`,
      );
    }
    process.exit(1);
  }

  const now = Date.now();
  const minimumAgeMs = MINIMUM_AGE_DAYS * 24 * 60 * 60 * 1000;
  const tooNew = [];

  for (const dependency of resolved) {
    if (MINIMUM_AGE_EXCEPTIONS.has(dependency.name)) {
      continue;
    }

    try {
      const publishedAt = getPublishTime(dependency.name, dependency.version);
      const ageMs = now - publishedAt.getTime();

      if (ageMs < minimumAgeMs) {
        tooNew.push({
          ...dependency,
          publishedAt,
          ageHours: ageMs / (60 * 60 * 1000),
        });
      }
    } catch (error) {
      console.error(
        `[minimum-package-age] Failed to evaluate ${dependency.name}@${dependency.version} in ${dependency.packageJsonPath}: ${error.message}`,
      );
      process.exit(1);
    }
  }

  if (tooNew.length > 0) {
    console.error(
      `[minimum-package-age] Install blocked. Dependencies must be at least ${MINIMUM_AGE_DAYS} days old.`,
    );

    for (const dependency of tooNew) {
      console.error(
        `  - ${dependency.packageJsonPath}: ${dependency.name}@${dependency.version} (${dependency.section}) published ${dependency.publishedAt.toISOString()} (${dependency.ageHours.toFixed(1)}h old)`,
      );
    }

    process.exit(1);
  }

  console.log(
    `[minimum-package-age] OK. All lockfile-resolved dependencies in ${LOCKFILE_PAIRS.map((p) => p.lockfilePath).join(", ")} are at least ${MINIMUM_AGE_DAYS} days old.`,
  );
}

function selfTest() {
  const assert = require("assert");

  // v3 fixture: hoisted pkg, scoped pkg, nested duplicate (deeper must lose to hoisted root).
  const v3 = {
    lockfileVersion: 3,
    packages: {
      "": { name: "fixture", version: "1.0.0" },
      "node_modules/hoisted": { version: "2.0.0" },
      "node_modules/@scope/pkg": { version: "1.2.3" },
      "node_modules/parent/node_modules/hoisted": { version: "9.9.9" },
      "node_modules/react": { resolved: "x", version: "19.0.0" },
    },
  };
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "mpa-selftest-"));
  const lockPath = path.join(tmp, "package-lock.json");
  fs.writeFileSync(lockPath, JSON.stringify(v3));

  const versions = readLockfileVersions(lockPath);
  assert.strictEqual(versions.get("hoisted"), "2.0.0", "shallowest install must win");
  assert.strictEqual(versions.get("@scope/pkg"), "1.2.3", "scoped names must resolve");
  assert.strictEqual(versions.get("react"), "19.0.0", "entries without version are skipped");

  // v1 fixture: nested dependencies tree.
  const v1Path = path.join(tmp, "v1-lock.json");
  fs.writeFileSync(
    v1Path,
    JSON.stringify({
      lockfileVersion: 1,
      dependencies: {
        alpha: { version: "1.0.0" },
        beta: { version: "2.0.0", dependencies: { alpha: { version: "0.9.0" } } },
      },
    }),
  );
  const v1Versions = readLockfileVersions(v1Path);
  assert.strictEqual(v1Versions.get("alpha"), "1.0.0", "v1 shallowest wins");
  assert.strictEqual(v1Versions.get("beta"), "2.0.0", "v1 top-level resolves");

  // Dependency resolution: locked dep resolves, unlocked dep is reported missing.
  const deps = collectDependencies(
    { dependencies: { alpha: "^1.0.0", ghost: "^1.0.0" } },
    "package.json",
  );
  const { resolved, missing } = resolveFromLockfiles(deps, new Map([["package.json", v1Versions]]));
  assert.strictEqual(resolved.length, 1, "only locked deps resolve");
  assert.strictEqual(resolved[0].version, "1.0.0");
  assert.strictEqual(missing.length, 1, "unlocked dep is missing");
  assert.strictEqual(missing[0].name, "ghost");

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("[minimum-package-age] Self-test passed (lockfile resolution, v1+v3, missing-dep detection)");
}

main();
