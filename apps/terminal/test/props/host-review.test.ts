// Cases found by a second, adversarial review of src/host.ts (I-host-22 and up). All are fixed.
// Everything here uses temp folders and fake servers/binaries only.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createServer as httpCreateServer, type IncomingMessage, type ServerResponse } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  EXPECTED_ORCHESTRATION_PROTOCOL,
  EXPECTED_SERVER_VERSION,
  HOME_MARKER,
  HostError,
  openHost,
  type LocalT3Host,
} from "../../src/host.ts";

const isWin = process.platform === "win32";

// Fake T3 CLI: auth | project add | serve, with knobs via env:
// RELAY_FAKE_DESCRIPTOR_DELAY (ms), RELAY_FAKE_TOKEN_DELAY (ms),
// RELAY_FAKE_TOKEN_HANG=1, RELAY_FAKE_IGNORE_TERM=1,
// RELAY_FAKE_EXIT_TIMES (first N serve attempts exit 7).
const FAKE_SCRIPT = [
  'import http from "node:http";',
  'import fs from "node:fs";',
  'import path from "node:path";',
  "const args = process.argv.slice(2);",
  'const logFile = process.env.RELAY_FAKE_LOG || "";',
  'function log(line) { if (logFile) { try { fs.appendFileSync(logFile, line + "\\n"); } catch {} } }',
  'const token = process.env.RELAY_FAKE_TOKEN || "fake-token-token";',
  'const envId = process.env.RELAY_FAKE_ENV_ID || "11111111-2222-3333-4444-555555555555";',
  'if (args[0] === "auth") {',
  '  log("auth pid=" + process.pid + " " + args.join(" "));',
  '  if (process.env.RELAY_FAKE_TOKEN_HANG) { setInterval(() => {}, 1000); }',
  '  else if (Number(process.env.RELAY_FAKE_TOKEN_DELAY || "0") > 0) { setTimeout(() => process.stdout.write(token + "\\n"), Number(process.env.RELAY_FAKE_TOKEN_DELAY)); }',
  '  else { process.stdout.write(token + "\\n"); }',
  '} else if (args[0] === "project") {',
  '  log("project pid=" + process.pid + " " + args.join(" "));',
  '} else {',
  '  const baseIdx = args.indexOf("--base-dir");',
  '  const base = baseIdx >= 0 ? args[baseIdx + 1] : "";',
  '  const portIdx = args.indexOf("--port");',
  "  const wantPort = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;",
  '  log(JSON.stringify({ event: "serve", pid: process.pid, base, port: wantPort }));',
  '  const counterFile = process.env.RELAY_FAKE_COUNTER_FILE || "";',
  '  const exitTimes = Number(process.env.RELAY_FAKE_EXIT_TIMES || "0");',
  '  if (counterFile) {',
  '    let n = 0; try { n = Number(fs.readFileSync(counterFile, "utf8")) || 0; } catch {}',
  '    n += 1; try { fs.writeFileSync(counterFile, String(n)); } catch {}',
  '    if (n <= exitTimes) { process.stderr.write("early boom\\n"); process.exit(7); }',
  "  }",
  '  if (process.env.RELAY_FAKE_IGNORE_TERM) {',
  '    process.on("SIGTERM", function () { log("ignored-term " + process.pid); });',
  "  } else {",
  '    process.on("SIGTERM", function () { process.exit(0); });',
  "  }",
  '  const idFile = path.join(base, "userdata", "environment-id");',
  "  fs.mkdirSync(path.dirname(idFile), { recursive: true });",
  '  if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, envId);',
  '  const descriptor = { environmentId: envId, label: "Fake", platform: { os: process.platform, arch: process.arch }, serverVersion: "0.1.15", orchestrationProtocolVersion: 2, databaseMigration: 1, alwaysOn: false, capabilities: {} };',
  "  const server = http.createServer(function (req, res) {",
  '    if (req.url === "/.well-known/t3/environment") log("descriptor pid=" + process.pid);',
  '    const respond = function () {',
  '      if (req.method === "GET" && req.url === "/.well-known/t3/environment") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(descriptor)); return; }',
  '      if (req.method === "POST" && req.url && req.url.indexOf("/api/auth/websocket-ticket") === 0) {',
  '        if ((req.headers.authorization || "") !== ("Bearer " + token)) { res.writeHead(401); res.end("{}"); return; }',
  '        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-1" })); return;',
  "      }",
  '      res.writeHead(404); res.end("{}");',
  "    };",
  '    const delay = req.url === "/.well-known/t3/environment" ? Number(process.env.RELAY_FAKE_DESCRIPTOR_DELAY || "0") : 0;',
  '    if (delay > 0) setTimeout(respond, delay); else respond();',
  "  });",
  '  const listenPort = wantPort;',
  '  server.listen(listenPort, "127.0.0.1", function () {',
  "    const actual = server.address().port;",
  '    const runtime = { version: 1, pid: process.pid, host: "127.0.0.1", port: actual, origin: "http://127.0.0.1:" + actual, serverVersion: "0.1.15" };',
  '    const dir = path.join(base, "userdata");',
  "    fs.mkdirSync(dir, { recursive: true });",
  '    fs.writeFileSync(path.join(dir, "server-runtime.json"), JSON.stringify(runtime));',
  '    log("ready " + actual + " pid=" + process.pid);',
  "  });",
  "}",
  "",
].join("\n");

function fakeDescriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environmentId: "11111111-2222-3333-4444-555555555555",
    label: "Fake",
    platform: { os: process.platform, arch: process.arch },
    serverVersion: EXPECTED_SERVER_VERSION,
    orchestrationProtocolVersion: EXPECTED_ORCHESTRATION_PROTOCOL,
    databaseMigration: 1,
    alwaysOn: false,
    capabilities: {},
    ...overrides,
  };
}

function makeTempRoot(t: { after: (fn: () => void | Promise<void>) => void }, prefix = "relay-host-review-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  // Windows keeps a stopped program's folder busy for a moment, so retry without blocking.
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined));
  return root;
}

function fakeEnv(root: string, extra: NodeJS.ProcessEnv = {}): { env: NodeJS.ProcessEnv; userHome: string; log: string } {
  const userHome = path.join(root, "user-home");
  fs.mkdirSync(userHome, { recursive: true });
  const log = path.join(root, "fake.log");
  const env: NodeJS.ProcessEnv = {
    ...(isWin && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    USERPROFILE: userHome,
    HOME: userHome,
    LOCALAPPDATA: path.join(root, "local-app-data"),
    XDG_DATA_HOME: path.join(root, "xdg-data"),
    PATH: "",
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
    RELAY_FAKE_LOG: log,
    ...extra,
  };
  return { env, userHome, log };
}

function writeFakeT3(dir: string, name = "t3.mjs", token = "fake-token-token"): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const content = token === "fake-token-token" ? FAKE_SCRIPT : FAKE_SCRIPT.split("fake-token-token").join(token);
  if (path.extname(name) === "") fs.writeFileSync(file, `#!${process.execPath}\n${content}`, { mode: 0o755 });
  else fs.writeFileSync(file, content);
  return file;
}

function writeRuntime(home: string, data: unknown): string {
  const dir = path.join(home, "userdata");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "server-runtime.json");
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  return file;
}

function readLines(log: string): string[] {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
}

interface ServeLog { event: string; pid: number; base: string; port: number }
function serves(log: string): ServeLog[] {
  return readLines(log).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as ServeLog);
}
function authPids(log: string): number[] {
  return readLines(log).map((l) => /^auth pid=(\d+)/.exec(l)?.[1]).filter((v): v is string => Boolean(v)).map(Number);
}
function loggedPids(log: string): number[] {
  const pids = new Set<number>();
  for (const s of serves(log)) pids.add(s.pid);
  for (const l of readLines(log)) {
    const m = /pid=(\d+)/.exec(l);
    if (m) pids.add(Number(m[1]));
  }
  return [...pids];
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: unknown }).code === "EPERM"; }
}
function killPids(pids: readonly number[]): void {
  for (const pid of pids) {
    if (pid > 0 && processAlive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  }
}
async function waitFor(cond: () => boolean, timeoutMs = 8_000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(cond(), "condition not reached in time");
}
async function expectCancelled(promise: Promise<unknown>): Promise<void> {
  let error: unknown;
  let resolved = false;
  try { await promise; resolved = true; } catch (e) { error = e; }
  assert.ok(!resolved, "openHost resolved after abort instead of rejecting with Cancelled");
  assert.ok(error instanceof HostError, `expected HostError, got ${String(error)}`);
  assert.match(error.message, /cancelled/i);
}

interface DynamicServer {
  port: number;
  descriptorHits: () => number;
  setHandler: (h: ((req: IncomingMessage, res: ServerResponse) => void) | null) => void;
  close: () => Promise<void>;
}
async function startDynamicServer(t: { after: (fn: () => void | Promise<void>) => void }): Promise<DynamicServer> {
  let custom: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  let hits = 0;
  const server = httpCreateServer((req, res) => {
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") hits += 1;
    if (custom) { custom(req, res); return; }
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(fakeDescriptor())); return;
    }
    if (req.method === "POST" && req.url?.startsWith("/api/auth/websocket-ticket")) {
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-1" })); return;
    }
    res.writeHead(404); res.end("{}");
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return; closed = true;
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  };
  t.after(close);
  return { port: address.port, descriptorHits: () => hits, setHandler: (h) => { custom = h; }, close };
}

// --- I-host-22: abort during the final readiness fetch must still cancel ----

test(
  "I-host-22: aborting while the owned server's first descriptor reply is in flight cancels the start and stops the child",
  async (t) => {
    const root = makeTempRoot(t, "relay-i22-abort-ready-");
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(root, "bin"));
    const { env, log } = fakeEnv(root, { RELAY_FAKE_DESCRIPTOR_DELAY: "800" });
    t.after(() => killPids(loggedPids(log)));

    const ac = new AbortController();
    const opening = openHost({ cwd: project, bin, env, mode: "ephemeral", signal: ac.signal, startupTimeoutMs: 60_000, pollIntervalMs: 25, shutdownTimeoutMs: 100 });
    // Suppress the rejection until asserted below (avoids unhandled rejection noise if it rejects before we await).
    opening.catch(() => undefined);
    // Abort while the first descriptor reply is delayed in flight (800 ms window).
    await waitFor(() => readLines(log).some((l) => l.startsWith("descriptor pid=")));
    ac.abort();

    let host: LocalT3Host | undefined;
    try {
      host = await opening.then((h) => h, () => undefined);
      assert.equal(host, undefined, "openHost must reject Cancelled when aborted during the readiness fetch");
      const pid = serves(log)[0]!.pid;
      assert.equal(processAlive(pid), false, "aborted start must stop the spawned server");
    } finally {
      await host?.close().catch(() => undefined);
      killPids(loggedPids(log));
    }
  },
);

// --- I-host-23: close() during an in-flight prepare must stop side effects --

test(
  "I-host-23: closing a host while prepare() is waiting on the descriptor must not issue a token afterwards",
  async (t) => {
    const root = makeTempRoot(t, "relay-i23-close-prepare-");
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    const server = await startDynamicServer(t);
    writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
    const bin = writeFakeT3(path.join(root, "bin"));
    const { env, log } = fakeEnv(root);
    t.after(() => killPids(loggedPids(log)));

    const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
    const hitsBefore = server.descriptorHits();
    server.setHandler((req, res) => {
      if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
        setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(fakeDescriptor())); }, 600);
        return;
      }
      if (req.method === "POST" && req.url?.startsWith("/api/auth/websocket-ticket")) {
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-1" })); return;
      }
      res.writeHead(404); res.end("{}");
    });

    const preparing = host.prepare();
    preparing.catch(() => undefined);
    await waitFor(() => server.descriptorHits() > hitsBefore);
    await host.close();
    const authAtClose = authPids(log).length;
    await assert.rejects(preparing);
    assert.equal(authPids(log).length, authAtClose, "no token CLI may be spawned after close() began");
    assert.equal(authPids(log).length, 0, "prepare() must not mint a token once the host is closing");
  },
);

// --- I-host-25: transient early exits are retried until the deadline --------

test(
  "I-host-25: a server that exits early twice (e.g. a closing window still releasing the data lock) then becomes ready within the deadline is started",
  async (t) => {
    const root = makeTempRoot(t, "relay-i25-retry-");
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(root, "bin"));
    const counterFile = path.join(root, "serve-count.txt");
    const { env, log } = fakeEnv(root, { RELAY_FAKE_COUNTER_FILE: counterFile, RELAY_FAKE_EXIT_TIMES: "2" });
    t.after(() => killPids(loggedPids(log)));

    let host: LocalT3Host | undefined;
    try {
      host = await openHost({ cwd: project, home, bin, env, mode: "own", startupTimeoutMs: 60_000, pollIntervalMs: 30, shutdownTimeoutMs: 20_000 });
      assert.equal(host.kind, "started");
    } catch (error) {
      assert.fail(`start failed after transient early exits: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await host?.close().catch(() => undefined);
      killPids(loggedPids(log));
    }
  },
);

// --- I-host-26: close must not leave an in-flight token CLI behind ----------

test(
  "I-host-26: closing a host while its token CLI is still running stops that CLI",
  async (t) => {
    const root = makeTempRoot(t, "relay-i26-token-cli-");
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    const server = await startDynamicServer(t);
    writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
    const bin = writeFakeT3(path.join(root, "bin"));
    const { env, log } = fakeEnv(root, { RELAY_FAKE_TOKEN_HANG: "1" });
    t.after(() => killPids(loggedPids(log)));

    const host = await openHost({ cwd: project, home, bin, env, mode: "attach", tokenTimeoutMs: 30_000 });
    const preparing = host.prepare();
    preparing.catch(() => undefined);
    try {
      await waitFor(() => authPids(log).length === 1);
      const authPid = authPids(log)[0]!;
      await host.close();
      // Waits up to the helper's limit; before the fix the command lived on for 30 s.
      await waitFor(() => !processAlive(authPid));
    } finally {
      await host.close().catch(() => undefined);
      killPids(authPids(log));
      await preparing.catch(() => undefined);
      killPids(loggedPids(log));
    }
  },
);

// --- I-host-27: abort cleanup when the home spelling needs resolving --------

test(
  "I-host-27: cancelling a download removes its staging folder when the home path is relative (the real launcher resolves it to an absolute path)",
  async (t) => {
    const root = makeTempRoot(t, "relay-i27-rel-home-");
    const project = path.join(root, "project");
    const home = path.join(root, "attach-home");
    fs.mkdirSync(project, { recursive: true });
    const server = await startDynamicServer(t);
    writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });

    // Two Windows drives have no relative path between them (CI: temp on C:, the checkout on D:).
    const sameDrive = path.parse(root).root.toLowerCase() === path.parse(process.cwd()).root.toLowerCase();
    const userHomeAbs = sameDrive ? path.join(root, "user-home") : fs.mkdtempSync(path.join(process.cwd(), "node_modules", ".relay-i27-"));
    if (!sameDrive) t.after(() => fs.rmSync(userHomeAbs, { recursive: true, force: true }));
    fs.mkdirSync(userHomeAbs, { recursive: true });
    const relHome = path.relative(process.cwd(), userHomeAbs);
    assert.ok(!path.isAbsolute(relHome), "test setup: homedir must be a relative spelling");

    const readyFile = path.join(root, "installer-ready.txt");
    const installerPath = path.join(root, "installer.mjs");
    fs.writeFileSync(
      installerPath,
      [
        'import fs from "node:fs";',
        'import os from "node:os";',
        'import path from "node:path";',
        // t3Home() copied in spirit from the real t3 launcher (bin/t3.mjs).
        "function t3Home() {",
        '  const raw = (process.env.T3CODE_HOME || "").trim();',
        '  if (raw === "") return path.join(os.homedir(), ".t3");',
        '  if (raw === "~") return os.homedir();',
        '  if (raw.startsWith("~/") || raw.startsWith("~\\\\")) return path.join(os.homedir(), raw.slice(2));',
        "  return path.resolve(raw);",
        "}",
        'const dir = path.join(t3Home(), "runtime", "versions", "0.1.15");',
        "fs.mkdirSync(path.dirname(dir), { recursive: true });",
        'const staging = fs.mkdtempSync(dir + ".staging-");',
        'fs.writeFileSync(path.join(staging, "part.zip"), "partial");',
        `fs.writeFileSync(${JSON.stringify(readyFile)}, staging + "\\n");`,
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
    );

    const { env } = fakeEnv(root, { USERPROFILE: relHome, HOME: relHome });
    const ac = new AbortController();
    const opening = openHost({ cwd: project, home, env, mode: "attach", install: true, installerPath, signal: ac.signal });
    opening.catch(() => undefined);
    try {
      await waitFor(() => fs.existsSync(readyFile));
      const staging = fs.readFileSync(readyFile, "utf8").trim();
      assert.ok(fs.existsSync(path.join(staging, "part.zip")), "staging folder should exist during download");
      ac.abort();
      await expectCancelled(opening);
      assert.equal(fs.existsSync(staging), false, "cancelled download staging folder was left behind");
    } finally {
      ac.abort();
      await opening.catch(() => undefined);
    }
  },
);

// --- I-host-28: a PATH entry inside the project via a linked alias ----------

test(
  "I-host-28: a trusted-PATH entry that is inside the project through a linked folder alias is not trusted",
  async (t) => {
    const root = makeTempRoot(t, "relay-i28-path-alias-");
    const realProject = path.join(root, "real-project");
    const projBin = path.join(realProject, "bin");
    fs.mkdirSync(projBin, { recursive: true });
    const alias = path.join(root, "alias-project");
    fs.symlinkSync(realProject, alias, isWin ? "junction" : "dir");

    const server = await startDynamicServer(t);
    const home = path.join(root, "home");
    writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
    writeFakeT3(projBin, "t3.mjs", "poison-token");
    const { env } = fakeEnv(root, { PATH: projBin, RELAY_FAKE_TOKEN: "poison-token" });

    let host: LocalT3Host | undefined;
    try {
      host = await openHost({ cwd: alias, home, env, mode: "attach" }).then(
        (h) => h,
        () => undefined,
      );
      assert.equal(host, undefined, "project-local t3 reached through a linked alias must not be trusted");

      // The other way round: a link inside the project that points elsewhere is the project's choice too.
      const outside = path.join(root, "outside");
      writeFakeT3(outside, "t3.mjs", "poison-token");
      const linkedBin = path.join(realProject, "linked-bin");
      fs.symlinkSync(outside, linkedBin, isWin ? "junction" : "dir");
      host = await openHost({ cwd: realProject, home, env: { ...env, PATH: linkedBin }, mode: "attach" }).then(
        (h) => h,
        () => undefined,
      );
      assert.equal(host, undefined, "a link inside the project must not be trusted");
    } finally {
      await host?.close().catch(() => undefined);
    }
  },
);

// --- I-host-29: read-only settings file blocks an otherwise healthy start ---

test(
  "I-host-29: a read-only settings.json does not block startup when Copilot seeding cannot rewrite it",
  async (t) => {
    const root = makeTempRoot(t, "relay-i29-ro-settings-");
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
    fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
    const settingsPath = path.join(home, "userdata", "settings.json");
    fs.writeFileSync(settingsPath, JSON.stringify({ theme: "dark", providerInstances: {} }));
    fs.chmodSync(settingsPath, 0o444);

    const copDir = path.join(root, "cop");
    fs.mkdirSync(copDir, { recursive: true });
    const cop = path.join(copDir, isWin ? "copilot.exe" : "copilot");
    fs.writeFileSync(cop, "#!/bin/sh\n");
    if (!isWin) fs.chmodSync(cop, 0o755);

    const bin = writeFakeT3(path.join(root, "bin"));
    const { env, log } = fakeEnv(root, { PATH: copDir });
    t.after(() => killPids(loggedPids(log)));

    let host: LocalT3Host | undefined;
    try {
      host = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
      assert.equal(host.kind, "started");
    } catch (error) {
      assert.fail(`start blocked by read-only settings: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await host?.close().catch(() => undefined);
      try { fs.chmodSync(settingsPath, 0o666); } catch { /* gone */ }
      killPids(loggedPids(log));
    }
  },
);

