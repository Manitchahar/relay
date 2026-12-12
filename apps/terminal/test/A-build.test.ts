// Assignment A acceptance: pinned source, links, real session import, ignored cache, bundle.
// Run: node --import tsx --test test/A-build.test.ts
// Set RELAY_A_CLEAN=1 to also run two clean bootstraps from the local Git source (slow, needs
// T3_SOURCE_GIT pointing at a repository that contains the pinned commit).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
const node = (args: string[], cwd = app) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: 240_000 });

test("manifest pins the verified T3 release and exact dependency versions", () => {
  assert.equal(manifest.t3.commit, "4a68c84103da3859d8b363a009216590b1b795ed");
  assert.equal(manifest.t3.tag, "v0.1.15");
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, version] of Object.entries(deps as Record<string, string>)) {
      assert.match(version, /^\d+\.\d+\.\d+(-[\w.]+)?$/, `${name} must be pinned exactly, got ${version}`);
    }
  }
  assert.equal(manifest.dependencies["@noble/hashes"], "1.8.0", "a 2.x hashes breaks @noble/hashes/sha2");
  assert.equal(manifest.dependencies.effect, "4.2.0");
  assert.equal(`v${manifest.dependencies.t3}`, manifest.t3.tag, "the installer fetches its own version");
  const lock = JSON.parse(readFileSync(join(app, "package-lock.json"), "utf8"));
  assert.equal(lock.packages["node_modules/@noble/hashes"].version, "1.8.0");
  assert.equal(readFileSync(join(app, ".npmrc"), "utf8").includes("ignore-scripts=true"), true);
});

test("source cache matches the pin and holds unmodified upstream notices", () => {
  const pin = JSON.parse(readFileSync(join(app, ".t3src", ".pin.json"), "utf8"));
  assert.equal(pin.commit, manifest.t3.commit);
  assert.match(readFileSync(join(app, ".t3src", "LICENSE"), "utf8"), /MIT License/);
  assert.ok(existsSync(join(app, ".t3src", "TRADEMARK.md")));
  assert.ok(existsSync(join(app, ".t3src", "packages", "client-runtime", "src", "rpc", "session.ts")));
});

test("every @t3tools package is a link into the cache, outside node_modules", () => {
  const scope = join(app, "node_modules", "@t3tools");
  const names = readdirSync(scope);
  for (const required of ["contracts", "client-runtime", "shared"]) assert.ok(names.includes(required), required);
  const cache = realpathSync(join(app, ".t3src", "packages"));
  for (const name of names) {
    const link = join(scope, name);
    assert.ok(lstatSync(link).isSymbolicLink(), `${name} must be a link`);
    assert.ok(realpathSync(link).startsWith(cache), `${name} must resolve into .t3src/packages`);
  }
});

test("link script is idempotent", () => {
  const run = node(["scripts/link.mjs"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /0 created/);
});

test("cache, links and build output are ignored by Git", () => {
  const ignored = execFileSync("git", ["check-ignore", "--no-index", ".t3src/LICENSE", "node_modules/@t3tools/contracts", "dist/relay.mjs"], { cwd: app, encoding: "utf8" });
  assert.equal(ignored.trim().split(/\r?\n/).length, 3);
  const tracked = execFileSync("git", ["ls-files", "--", ".t3src", "node_modules", "dist"], { cwd: app, encoding: "utf8" });
  assert.equal(tracked.trim(), "");
});

test("real session factory imports and builds under tsx", () => {
  const run = node(["--import", "tsx", "test/A-fixture-entry.tsx"]);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1)!);
  assert.deepEqual(out, { make: "function", connect: "function", target: "function", reducer: "function", initial: true, ui: "relay-ok" });
});

test("bundle runs outside the source tree with only npm externals and ships notices", () => {
  const work = mkdtempSync(join(tmpdir(), "relay-a-build-"));
  try {
    const out = join(work, "build");
    const build = node(["scripts/build.mjs", "--entry", "test/A-fixture-entry.tsx", "--outdir", out]);
    assert.equal(build.status, 0, build.stderr);

    // Copy to a fresh directory: no .t3src, and node_modules exposes only the externals.
    const ship = join(work, "ship");
    cpSync(out, ship, { recursive: true });
    const dist = JSON.parse(readFileSync(join(ship, "package.json"), "utf8"));
    assert.deepEqual(Object.keys(dist.dependencies).sort(), ["ink", "react", "string-width", "t3", "wrap-ansi"]);
    assert.equal(dist.t3.commit, manifest.t3.commit);
    const modules = join(ship, "node_modules");
    cpSync(join(app, "node_modules"), modules, { recursive: true, filter: (src) => !src.includes(`${join("node_modules", "@t3tools")}`) && !/node_modules[\\/](effect|@noble|gt-i18n|@generaltranslation|typescript|@typescript|esbuild|@esbuild|tsx)([\\/]|$)/.test(src) });
    assert.ok(!existsSync(join(modules, "effect")) && !existsSync(join(modules, "@t3tools")));

    const bundle = readFileSync(join(ship, "relay.mjs"), "utf8");
    assert.ok(bundle.startsWith("#!/usr/bin/env node"));
    assert.doesNotMatch(bundle, /(?:from|import\(|require\()\s*["'](?:@t3tools\/|effect|[^"']*\.t3src)/);
    const run = node(["relay.mjs"], ship);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /"ui":"relay-ok"/);

    const notices = readFileSync(join(ship, "THIRD_PARTY_NOTICES.md"), "utf8");
    assert.match(notices, /T3 Tools Inc\./);
    assert.match(notices, /@t3tools\/client-runtime/);
    assert.match(notices, /### effect@4\.2\.0 \(MIT\)/);
    assert.match(notices, new RegExp(manifest.t3.commit));
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("typecheck script scopes failures to the frontend", () => {
  const run = node(["scripts/typecheck.mjs"]);
  assert.match(run.stdout, /typecheck (passed|failed)/);
  for (const line of run.stdout.split(/\r?\n/)) {
    if (line.startsWith("Frontend errors")) continue;
    if (/^\S+\(\d+,\d+\): error/.test(line)) assert.match(line, /^(src|test)[\\/]/, line);
  }
  assert.doesNotMatch(run.stdout, /^test[\\/]A-/m, "A tests must typecheck cleanly");
});

test("clean bootstrap from local Git twice", { skip: process.env.RELAY_A_CLEAN !== "1" || !process.env.T3_SOURCE_GIT }, () => {
  const work = mkdtempSync(join(tmpdir(), "relay-a-clean-"));
  try {
    for (const file of ["package.json", "package-lock.json", ".npmrc", ".gitignore", "tsconfig.json"]) cpSync(join(app, file), join(work, file));
    cpSync(join(app, "scripts"), join(work, "scripts"), { recursive: true });
    const [npm, prefix] = process.platform === "win32" ? [process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "npm.cmd"]] : ["npm", []];
    for (let round = 0; round < 2; round++) {
      const ci = spawnSync(npm, [...prefix, "ci", "--offline"], { cwd: work, encoding: "utf8", timeout: 300_000 });
      assert.equal(ci.status, 0, ci.stderr);
      const boot = node(["scripts/bootstrap.mjs", "--force"], work);
      assert.equal(boot.status, 0, boot.stderr);
      const probe = node(["--input-type=module", "-e", "const s=await import('./.t3src/packages/client-runtime/src/rpc/session.ts');const c=await import('@t3tools/contracts');console.log(typeof s.make, Object.keys(c).length>1000)"], work);
      assert.equal(probe.stdout.trim(), "function true", probe.stderr);
    }
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
});
