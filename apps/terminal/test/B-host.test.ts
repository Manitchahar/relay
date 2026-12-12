// B acceptance tests for src/host.ts. Everything runs under fresh temp
// directories: fake homes, a fake t3 executable script, and in-process
// loopback HTTP servers. The real user home and real T3 server are never used.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { get as httpGet, createServer as httpCreateServer, type Server } from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  defaultRelayHome,
  HOME_MARKER,
  HostError,
  openHost,
  resolveCopilotCommand,
  type OpenHostOptions,
} from "../src/host.ts";

const SECRET = "super-secret-value-1234567890";

// Fake t3 CLI. Auth mode prints a fixed token; serve mode runs a tiny loopback
// server and writes server-runtime.json into --base-dir, like the real t3.exe.
// It keeps an environment id per home, like T3, and logs `project add`.
// Modes via RELAY_FAKE_MODE: server (default) | hang | exit | token-fail.
// RELAY_FAKE_DELAY postpones readiness (ms) to widen start races.
const FAKE_SCRIPT = [
  'import http from "node:http";',
  'import fs from "node:fs";',
  'import path from "node:path";',
  "const args = process.argv.slice(2);",
  'const logFile = process.env.RELAY_FAKE_LOG || "";',
  'function log(line) { if (logFile) { try { fs.appendFileSync(logFile, line + "\\n"); } catch {} } }',
  'const mode = process.env.RELAY_FAKE_MODE || "server";',
  'if (args[0] === "auth") {',
  '  log("auth " + args.join(" "));',
  '  if (mode === "token-fail") {',
  "    const secret = process.env.RELAY_FAKE_SECRET || \"fake-secret\";",
  '    process.stdout.write(secret + "\\n");',
  '    process.stderr.write("Bearer " + secret + " issuing failed\\n");',
  "    process.exit(3);",
  "  }",
  '  process.stdout.write("fake-token-token\\n");',
  '} else if (args[0] === "project") {',
  '  log("project " + args.slice(1).join(" "));',
  "} else {",
  '  const baseIdx = args.indexOf("--base-dir");',
  '  const base = baseIdx >= 0 ? args[baseIdx + 1] : "";',
  '  const portIdx = args.indexOf("--port");',
  "  const wantPort = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;",
  '  log(JSON.stringify({ event: "serve", args: args, base: base, port: wantPort, pid: process.pid, doNotTrack: process.env.DO_NOT_TRACK || "", telemetry: process.env.T3CODE_TELEMETRY_ENABLED || "", hasSeededSettings: fs.existsSync(path.join(base, "userdata", "settings.json")) }));',
  '  process.on("SIGTERM", function () { log("term " + process.pid); process.exit(0); });',
  '  process.on("SIGINT", function () { log("int " + process.pid); process.exit(0); });',
  '  if (mode === "hang") { setInterval(function () {}, 1000); }',
  '  else if (mode === "exit") { process.stderr.write("Bearer " + (process.env.RELAY_FAKE_SECRET || "fake-secret") + " boom\\n"); process.exit(7); }',
  "  else {",
  "    let ticketNo = 0;",
  '    const idFile = path.join(base, "userdata", "environment-id");',
  "    fs.mkdirSync(path.dirname(idFile), { recursive: true });",
  '    if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, "11111111-2222-3333-4444-555555555555");',
  '    const descriptor = { environmentId: "11111111-2222-3333-4444-555555555555", label: "Fake", platform: { os: "windows", arch: "x64" }, serverVersion: "0.1.15", orchestrationProtocolVersion: 2, databaseMigration: 1, alwaysOn: false, capabilities: {} };',
  "    const server = http.createServer(function (req, res) {",
  '      log("http " + req.method + " " + req.url);',
  '      if (req.method === "GET" && req.url === "/.well-known/t3/environment") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(descriptor)); return; }',
  '      if (req.method === "POST" && req.url.indexOf("/api/auth/websocket-ticket") === 0) {',
  '        if ((req.headers.authorization || "") !== "Bearer fake-token-token") { res.writeHead(401); res.end("{}"); return; }',
  '        ticketNo += 1; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-" + ticketNo })); return;',
  "      }",
  '      res.writeHead(404); res.end("{}");',
  "    });",
  '    setTimeout(function () { server.listen(wantPort, "127.0.0.1", function () {',
  "      const actual = server.address().port;",
  '      const runtime = { version: 1, pid: process.pid, host: "127.0.0.1", port: actual, origin: "http://127.0.0.1:" + actual, serverVersion: "0.1.15" };',
  '      const dir = path.join(base, "userdata");',
  "      fs.mkdirSync(dir, { recursive: true });",
  '      fs.writeFileSync(path.join(dir, "server-runtime.json"), JSON.stringify(runtime));',
  '      log("ready " + actual);',
  '    }); }, Number(process.env.RELAY_FAKE_DELAY || "0"));',
  "  }",
  "}",
  "",
].join("\n");

function fakeDescriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environmentId: "11111111-2222-3333-4444-555555555555",
    label: "Fake",
    platform: { os: "windows", arch: "x64" },
    serverVersion: "0.1.15",
    orchestrationProtocolVersion: 2,
    databaseMigration: 1,
    alwaysOn: false,
    capabilities: {},
    ...overrides,
  };
}

function layout(t: { after: (fn: () => void) => void }): { root: string; project: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-b-"));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  });
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  return { root, project };
}

function fakeEnv(
  root: string,
  extra: NodeJS.ProcessEnv = {},
): { env: NodeJS.ProcessEnv; userHome: string; log: string } {
  const userHome = path.join(root, "user-home");
  fs.mkdirSync(userHome, { recursive: true });
  const log = path.join(root, "fake.log");
  const env: NodeJS.ProcessEnv = {
    ...(process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
    USERPROFILE: userHome,
    HOME: userHome,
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
  // Like the real Unix binary, an extensionless t3 is started directly.
  if (path.extname(name) === "") fs.writeFileSync(file, `#!${process.execPath}\n${content}`, { mode: 0o755 });
  else fs.writeFileSync(file, content);
  return file;
}

function readLines(log: string): string[] {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
}

function authLines(log: string): string[] {
  return readLines(log).filter((l) => l.startsWith("auth "));
}

function writeRuntime(home: string, data: unknown): void {
  const dir = path.join(home, "userdata");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "server-runtime.json"),
    typeof data === "string" ? data : JSON.stringify(data),
  );
}

interface AttachServerOptions {
  listenHost?: string;
  descriptor?: Record<string, unknown>;
  descriptorStatus?: number;
  descriptorHeaders?: Record<string, string>;
  rpcStatus?: number;
  ticketStatus?: number;
  ticketHeaders?: Record<string, string>;
  ticketBody?: unknown;
}

async function startAttachServer(
  t: { after: (fn: () => void | Promise<void>) => void },
  opts: AttachServerOptions = {},
): Promise<{ port: number; authorizations: string[]; descriptorHits: number; close: () => Promise<void> }> {
  const state = { authorizations: [] as string[], descriptorHits: 0, ticketNo: 0 };
  const server: Server = httpCreateServer((req, res) => {
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
      state.descriptorHits += 1;
      const status = opts.descriptorStatus ?? 200;
      res.writeHead(status, { "content-type": "application/json", ...(opts.descriptorHeaders ?? {}) });
      res.end(JSON.stringify(opts.descriptor ?? fakeDescriptor()));
      return;
    }
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      state.authorizations.push(String(req.headers.authorization ?? ""));
      if (opts.rpcStatus !== undefined) {
        res.writeHead(opts.rpcStatus, opts.ticketHeaders ?? {});
        res.end(JSON.stringify(opts.ticketBody ?? {}));
        return;
      }
    }
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      const status = opts.ticketStatus ?? 200;
      res.writeHead(status, { "content-type": "application/json", ...(opts.ticketHeaders ?? {}) });
      res.end(
        opts.ticketBody !== undefined
          ? JSON.stringify(opts.ticketBody)
          : JSON.stringify({ ticket: `ticket-${++state.ticketNo}` }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket") {
      state.authorizations.push(String(req.headers.authorization ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ticket: "fallback-1" }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, opts.listenHost ?? "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  t.after(close);
  return {
    port: address.port,
    authorizations: state.authorizations,
    get descriptorHits() {
      return state.descriptorHits;
    },
    close,
  };
}

async function attachFixture(
  t: { after: (fn: () => void | Promise<void>) => void },
  opts: {
    server?: AttachServerOptions;
    runtime?: Record<string, unknown>;
    runtimeRaw?: string;
    envExtra?: NodeJS.ProcessEnv;
    withBin?: boolean;
  } = {},
) {
  const { root, project } = layout(t);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const { env, userHome, log } = fakeEnv(root, opts.envExtra);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const server = await startAttachServer(t, opts.server);
  const runtimePath = path.join(home, "userdata", "server-runtime.json");
  if (opts.runtimeRaw !== undefined) {
    writeRuntime(home, opts.runtimeRaw);
  } else {
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      origin: `http://127.0.0.1:${server.port}`,
      serverVersion: "0.1.15",
      ...(opts.runtime ?? {}),
    });
  }
  const openOpts = (): OpenHostOptions => ({
    cwd: project,
    home,
    env,
    ...(opts.withBin === false ? {} : { bin }),
  });
  return { root, project, home, env, userHome, log, bin, server, runtimePath, openOpts };
}

async function expectHostError(promise: Promise<unknown>, pattern: RegExp): Promise<HostError> {
  let caught: unknown;
  try {
    const opened = await promise;
    // It should have failed. Close what it started, or the test run never ends.
    await (opened as { close?: () => Promise<void> } | undefined)?.close?.().catch(() => undefined);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof HostError, `expected HostError, got: ${String(caught)}`);
  assert.match(caught.message, pattern);
  return caught;
}

function httpGetStatus(port: number, pathName: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: "127.0.0.1", port, path: pathName, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.setTimeout(3_000, () => req.destroy(new Error("timeout")));
  });
}

function tcpRefused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve(true);
    });
  });
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid;
  assert.ok(pid && pid > 0);
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return pid;
}

test("attach: prepare returns descriptor/http/socket, scoped token, close leaves server running", async (t) => {
  const fx = await attachFixture(t);
  const host = await openHost(fx.openOpts());
  try {
    assert.equal(host.owned, false);
    const first = await host.prepare();
    assert.equal(first.descriptor.environmentId, "11111111-2222-3333-4444-555555555555");
    assert.equal(first.httpBaseUrl, `http://127.0.0.1:${fx.server.port}`);
    assert.match(first.socketUrl, new RegExp(`^ws://127\\.0\\.0\\.1:${fx.server.port}/ws\\?`));
    assert.ok(first.socketUrl.includes("orchestrationProtocol=2&wsTicket=ticket-1"), first.socketUrl);

    assert.equal(fx.server.authorizations.length, 1);
    assert.equal(fx.server.authorizations[0], "Bearer fake-token-token");
    const auth = authLines(fx.log);
    assert.equal(auth.length, 1, "exactly one token issue for one prepare");
    const authLine = auth[0];
    assert.ok(authLine);
    assert.match(authLine, /auth session issue/);
    assert.ok(authLine.includes("--scope orchestration:read"), authLine);
    assert.ok(authLine.includes("--scope orchestration:operate"), authLine);
    assert.match(authLine, /--label relay/);
    for (const broad of ["settings:write", "providers:manage", "environment:maintain", "terminal:operate", "filesystem:write"]) {
      assert.ok(!authLine.includes(broad), `token must not request ${broad}: ${authLine}`);
    }
  } finally {
    await host.close();
  }
  await host.close(); // idempotent
  await expectHostError(host.prepare(), /closed/i);
  assert.ok(fs.existsSync(fx.runtimePath), "attach close must not remove the server runtime file");
  assert.equal(await httpGetStatus(fx.server.port, "/.well-known/t3/environment"), 200, "attached server still running after close");
});

test("attach: each prepare issues a fresh scoped token and a distinct single-use ticket", async (t) => {
  const fx = await attachFixture(t);
  const host = await openHost(fx.openOpts());
  try {
    const a = await host.prepare();
    const b = await host.prepare();
    assert.ok(a.socketUrl.includes("wsTicket=ticket-1"), a.socketUrl);
    assert.ok(b.socketUrl.includes("wsTicket=ticket-2"), b.socketUrl);
    assert.notEqual(a.socketUrl, b.socketUrl);
    assert.equal(authLines(fx.log).length, 2, "one CLI token issue per prepare");
    assert.equal(fx.server.authorizations.length, 2);
  } finally {
    await host.close();
  }
});

test("attach: prepare refreshes a restarted server endpoint from the runtime file", async (t) => {
  const fx = await attachFixture(t);
  const host = await openHost(fx.openOpts());
  try {
    const first = await host.prepare();
    assert.equal(first.httpBaseUrl, `http://127.0.0.1:${fx.server.port}`);
    await fx.server.close();
    const second = await startAttachServer(t);
    writeRuntime(fx.home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: second.port,
      origin: `http://127.0.0.1:${second.port}`,
      serverVersion: "0.1.15",
    });
    const refreshed = await host.prepare();
    assert.equal(refreshed.httpBaseUrl, `http://127.0.0.1:${second.port}`);
    assert.ok(refreshed.socketUrl.includes("wsTicket=ticket-1"), refreshed.socketUrl);
  } finally {
    await host.close();
  }
});

test("attach: wildcard runtime host is normalized to loopback", async (t) => {
  const fx = await attachFixture(t, { runtime: { host: "0.0.0.0" } });
  writeRuntime(fx.home, {
    version: 1,
    pid: process.pid,
    host: "0.0.0.0",
    port: fx.server.port,
    origin: `http://127.0.0.1:${fx.server.port}`,
    serverVersion: "0.1.15",
  });
  const host = await openHost(fx.openOpts());
  try {
    const prepared = await host.prepare();
    assert.equal(prepared.httpBaseUrl, `http://127.0.0.1:${fx.server.port}`);
  } finally {
    await host.close();
  }
});

test("attach: bracketed IPv6 loopback runtime host/origin are accepted and normalized", async (t) => {
  let fx: Awaited<ReturnType<typeof attachFixture>>;
  try {
    fx = await attachFixture(t, { server: { listenHost: "::1" } });
  } catch {
    t.skip("IPv6 loopback is unavailable on this host");
    return;
  }
  writeRuntime(fx.home, {
    version: 1,
    pid: process.pid,
    host: "[::1]",
    port: fx.server.port,
    origin: `http://[::1]:${fx.server.port}`,
    serverVersion: "0.1.15",
  });
  const host = await openHost(fx.openOpts());
  try {
    const prepared = await host.prepare();
    assert.equal(prepared.httpBaseUrl, `http://[::1]:${fx.server.port}`);
    assert.ok(prepared.socketUrl.startsWith(`ws://[::1]:${fx.server.port}/ws?`), prepared.socketUrl);
  } finally {
    await host.close();
  }
});

test("attach: malformed runtime JSON is rejected before any token is issued", async (t) => {
  const fx = await attachFixture(t, { runtimeRaw: "{not json" });
  await expectHostError(openHost(fx.openOpts()), /malformed/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: runtime file with missing pid/port is rejected before any token", async (t) => {
  const fx = await attachFixture(t, { runtimeRaw: JSON.stringify({ version: 1 }) });
  await expectHostError(openHost(fx.openOpts()), /invalid pid/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: remote runtime host is refused (no token, loopback only)", async (t) => {
  const fx = await attachFixture(t, { runtime: { host: "192.0.2.10" } });
  await expectHostError(openHost(fx.openOpts()), /non-loopback/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: stale runtime pid is rejected (no token)", async (t) => {
  const fx = await attachFixture(t, { runtime: { pid: await deadPid() } });
  await expectHostError(openHost(fx.openOpts()), /stale/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: runtime origin/port mismatch and wrong runtime version are rejected", async (t) => {
  const fx = await attachFixture(t);
  writeRuntime(fx.home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: fx.server.port,
    origin: `http://127.0.0.1:${fx.server.port + 1}`,
    serverVersion: "0.1.15",
  });
  await expectHostError(openHost(fx.openOpts()), /origin does not match/i);
  writeRuntime(fx.home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: fx.server.port,
    origin: `http://127.0.0.1:${fx.server.port}`,
    serverVersion: "0.1.14",
  });
  await expectHostError(openHost(fx.openOpts()), /unsupported T3 server version/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: descriptor with wrong protocol or version is rejected before token issue", async (t) => {
  const protocolFx = await attachFixture(t, {
    server: { descriptor: fakeDescriptor({ orchestrationProtocolVersion: 1 }) },
  });
  await expectHostError(openHost(protocolFx.openOpts()), /protocol/i);
  assert.equal(authLines(protocolFx.log).length, 0);

  const versionFx = await attachFixture(t, {
    server: { descriptor: fakeDescriptor({ serverVersion: "0.1.16" }) },
  });
  await expectHostError(openHost(versionFx.openOpts()), /version/i);
  assert.equal(authLines(versionFx.log).length, 0);
});

test("attach: descriptor redirect is refused, not followed", async (t) => {
  const fx = await attachFixture(t, {
    server: { descriptorStatus: 302, descriptorHeaders: { location: "http://127.0.0.1:9/evil" } },
  });
  await expectHostError(openHost(fx.openOpts()), /302|redirect/i);
  assert.equal(authLines(fx.log).length, 0);
});

test("attach: ticket endpoint 404 falls back to the plain ticket endpoint", async (t) => {
  const fx = await attachFixture(t, { server: { rpcStatus: 404 } });
  const host = await openHost(fx.openOpts());
  try {
    const prepared = await host.prepare();
    assert.ok(prepared.socketUrl.includes("wsTicket=fallback-1"), prepared.socketUrl);
  } finally {
    await host.close();
  }
});

test("attach: ticket refusal and redirect errors never leak the response body", async (t) => {
  const refuseFx = await attachFixture(t, {
    server: { ticketStatus: 500, ticketBody: { ticket: SECRET } },
  });
  const refuseHost = await openHost(refuseFx.openOpts());
  try {
    const err = await expectHostError(refuseHost.prepare(), /HTTP 500/);
    assert.ok(!err.message.includes(SECRET), err.message);
  } finally {
    await refuseHost.close();
  }

  const redirectFx = await attachFixture(t, {
    server: { ticketStatus: 302, ticketHeaders: { location: "http://127.0.0.1:9/evil" } },
  });
  const redirectHost = await openHost(redirectFx.openOpts());
  try {
    await expectHostError(redirectHost.prepare(), /302|redirect/i);
  } finally {
    await redirectHost.close();
  }
});

test("attach: token CLI failure is redacted (secret stdout/stderr never surfaces)", async (t) => {
  const fx = await attachFixture(t, {
    envExtra: { RELAY_FAKE_MODE: "token-fail", RELAY_FAKE_SECRET: SECRET },
  });
  const host = await openHost(fx.openOpts());
  try {
    const err = await expectHostError(host.prepare(), /could not issue an access token/);
    assert.ok(!err.message.includes(SECRET), err.message);
    assert.ok(!err.message.includes("Bearer fake"), err.message);
  } finally {
    await host.close();
  }
});

test("resolution: missing binary fails with an actionable message", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  await expectHostError(openHost(fx.openOpts()), /T3 CLI not found.*npx t3@0\.1\.15 --version.*github\.com\/pingdotgg\/t3code\/releases\/tag\/v0\.1\.15.*--t3-bin/i);
});

test("resolution: explicit missing bin does not silently fall back to the cached runtime", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  // Plant a usable cached executable; explicit misconfiguration must still fail.
  writeFakeT3(
    path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"),
    process.platform === "win32" ? "t3.mjs" : "t3",
  );
  markComplete(path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"));
  const missing = path.join(fx.root, "does-not-exist.exe");
  await expectHostError(openHost({ ...fx.openOpts(), bin: missing }), /does not exist/i);
});

test("resolution: batch shims are refused instead of being run through a shell", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  const marker = path.join(fx.root, "marker.txt");
  const cmd = path.join(fx.root, "t3.cmd");
  fs.writeFileSync(cmd, `@echo x > "${marker}"\r\n`);
  await expectHostError(openHost({ ...fx.openOpts(), bin: cmd }), /shim|shell/i);
  assert.ok(!fs.existsSync(marker), "cmd shim must never execute");
});

test("resolution: trusted absolute PATH entry is used when no explicit bin is given", async (t) => {
  const { root, project } = layout(t);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const fakeBinDir = path.join(root, "pathbin");
  writeFakeT3(fakeBinDir);
  const { env, log } = fakeEnv(root, { PATH: fakeBinDir });
  const server = await startAttachServer(t);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    origin: `http://127.0.0.1:${server.port}`,
    serverVersion: "0.1.15",
  });
  const host = await openHost({ cwd: project, home, env });
  try {
    const prepared = await host.prepare();
    assert.ok(prepared.socketUrl.includes("wsTicket=ticket-1"), prepared.socketUrl);
    assert.equal(authLines(log).length, 1);
  } finally {
    await host.close();
  }
});

test("resolution: relative and project-local PATH entries are not trusted", async (t) => {
  const { root, project } = layout(t);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const server = await startAttachServer(t);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    origin: `http://127.0.0.1:${server.port}`,
    serverVersion: "0.1.15",
  });
  writeFakeT3(project); // would be "./t3.mjs" via a cwd-relative PATH entry
  const relativeFx = fakeEnv(path.join(root, "rel"), { PATH: "." });
  await expectHostError(
    openHost({ cwd: project, home, env: relativeFx.env }),
    /T3 CLI not found/i,
  );
  const localBin = path.join(project, "bin");
  writeFakeT3(localBin);
  const localFx = fakeEnv(path.join(root, "loc"), { PATH: localBin });
  await expectHostError(
    openHost({ cwd: project, home, env: localFx.env }),
    /T3 CLI not found/i,
  );
});

test("resolution: cached runtime under the (fake) user home is used as fallback", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  writeFakeT3(
    path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"),
    process.platform === "win32" ? "t3.mjs" : "t3",
  );
  markComplete(path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"));
  const host = await openHost(fx.openOpts());
  try {
    const prepared = await host.prepare();
    assert.ok(prepared.socketUrl.includes("wsTicket=ticket-1"), prepared.socketUrl);
  } finally {
    await host.close();
  }
});

test("resolution: a .cmd T3CODE_CLI_PATH shim is skipped in favour of the cached pinned runtime", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  writeFakeT3(
    path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"),
    process.platform === "win32" ? "t3.mjs" : "t3",
    "cached-token",
  );
  markComplete(path.join(fx.userHome, ".t3", "runtime", "versions", "0.1.15"));
  const shim = path.join(fx.root, "t3.cmd");
  fs.writeFileSync(shim, "@echo off\r\n");
  const { env } = fakeEnv(fx.root, { T3CODE_CLI_PATH: shim });
  const host = await openHost({ ...fx.openOpts(), env });
  try {
    await host.prepare();
    assert.equal(fx.server.authorizations.at(-1), "Bearer cached-token");
  } finally {
    await host.close();
  }
});

test("resolution: usable T3CODE_CLI_PATH is honored only when no cached runtime exists", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  const envExe = writeFakeT3(path.join(fx.root, "envbin"), "t3.mjs", "env-token");
  const { env } = fakeEnv(fx.root, { T3CODE_CLI_PATH: envExe });
  const host = await openHost({ ...fx.openOpts(), env });
  try {
    await host.prepare();
    assert.equal(fx.server.authorizations.at(-1), "Bearer env-token");
  } finally {
    await host.close();
  }
});

/** T3 writes this marker last, so it is what makes a cached runtime usable. */
function markComplete(dir: string): void {
  fs.writeFileSync(path.join(dir, ".install-complete"), "0.1.15\n");
}

/** Stands in for T3's npm launcher: "installs" by writing a fake t3 into T3CODE_HOME. */
function writeFakeInstaller(root: string, body: string): string {
  const file = path.join(root, "installer.mjs");
  fs.writeFileSync(file, `import fs from "node:fs"; import path from "node:path";
const dir = path.join(process.env.T3CODE_HOME, "runtime", "versions", "0.1.15");
fs.writeFileSync(${JSON.stringify(path.join(root, "installer-ran"))}, process.argv.slice(2).join(" "));
${body}
`);
  return file;
}
const installedName = process.platform === "win32" ? "t3.mjs" : "t3";

test("install: a missing runtime is downloaded into the shared cache, ahead of T3 on PATH", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  const source = writeFakeT3(path.join(fx.root, "payload"), installedName, "installed-token");
  markComplete(path.dirname(source));
  const other = writeFakeT3(path.join(fx.root, "other"), "t3.mjs", "other-version-token");
  const { env } = fakeEnv(fx.root, { T3CODE_CLI_PATH: other, T3CODE_HOME: path.join(fx.root, "elsewhere") });
  const installerPath = writeFakeInstaller(fx.root, `fs.mkdirSync(dir, { recursive: true }); fs.cpSync(${JSON.stringify(path.dirname(source))}, dir, { recursive: true });`);
  const info: string[] = [];
  const opts = { ...fx.openOpts(), env, install: true, installerPath, onInfo: (m: string) => void info.push(m) };
  const host = await openHost(opts);
  await host.prepare();
  assert.equal(fx.server.authorizations.at(-1), "Bearer installed-token");
  await host.close();
  assert.equal(fs.readFileSync(path.join(fx.root, "installer-ran"), "utf8"), "--version");
  assert.match(info[0]!, /downloading T3 Code 0\.1\.15/);
  assert.ok(!fs.existsSync(path.join(fx.root, "elsewhere")), "T3CODE_HOME must not redirect the cache Relay reads");

  // Cached now: the second run does not install again.
  fs.rmSync(path.join(fx.root, "installer-ran"));
  await (await openHost(opts)).close();
  assert.ok(!fs.existsSync(path.join(fx.root, "installer-ran")));
});

test("install: a blocked download explains itself, and falls back to another T3 when there is one", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  const installerPath = writeFakeInstaller(fx.root, "process.exit(1);");
  const opts = { ...fx.openOpts(), install: true, installerPath };
  await expectHostError(openHost(opts), /could not be downloaded.*exit 1.*github\.com.*--t3-bin/i);
  const other = writeFakeT3(path.join(fx.root, "other"), "t3.mjs", "fallback-token");
  const host = await openHost({ ...opts, env: fakeEnv(fx.root, { T3CODE_CLI_PATH: other }).env });
  await host.prepare();
  assert.equal(fx.server.authorizations.at(-1), "Bearer fallback-token");
  await host.close();
});

test("install: cancelling stops the download and removes only its own partial files", async (t) => {
  const fx = await attachFixture(t, { withBin: false });
  const versions = path.join(fx.userHome, ".t3", "runtime", "versions");
  const someoneElses = path.join(versions, "0.1.15.staging-other");
  fs.mkdirSync(someoneElses, { recursive: true });
  const installerPath = writeFakeInstaller(fx.root, "fs.writeFileSync(path.join(fs.mkdtempSync(`${dir}.staging-`), \"part\"), \"x\"); setInterval(() => {}, 1000);");
  const abort = new AbortController();
  const opening = openHost({ ...fx.openOpts(), install: true, installerPath, signal: abort.signal });
  const poll = setInterval(() => { if (fs.readdirSync(versions).some((name) => fs.existsSync(path.join(versions, name, "part")))) abort.abort(); }, 20);
  try { await expectHostError(opening, /cancelled/i); } finally { clearInterval(poll); }
  assert.deepEqual(fs.readdirSync(versions), ["0.1.15.staging-other"]);
});

test("validation: nonexistent cwd is rejected", async (t) => {
  const fx = await attachFixture(t);
  await expectHostError(
    openHost({ ...fx.openOpts(), cwd: path.join(fx.root, "no-such-dir") }),
    /working directory does not exist/i,
  );
});

test("ephemeral: isolated owned server on loopback, telemetry opt-out in child env, temp home removed on close", async (t) => {
  const { root, project } = layout(t);
  const { env, log } = fakeEnv(root);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const host = await openHost({ cwd: project, bin, env, mode: "ephemeral" });
  let ownedHome = "";
  let ownedPort = 0;
  let ownedPid = 0;
  try {
    assert.equal(host.owned, true);
    const serveLine = readLines(log).find((l) => l.startsWith("{"));
    assert.ok(serveLine, "fake server start was logged");
    const serve = JSON.parse(serveLine) as {
      args: string[];
      base: string;
      port: number;
      pid: number;
      doNotTrack: string;
      telemetry: string;
    };
    ownedHome = serve.base;
    ownedPort = serve.port;
    ownedPid = serve.pid;
    const joined = serve.args.join(" ");
    assert.match(joined, /--host 127\.0\.0\.1/);
    assert.match(joined, /--no-browser/);
    assert.match(joined, /--auto-bootstrap-project-from-cwd/);
    assert.match(joined, /--base-dir /);
    assert.ok(ownedHome.startsWith(path.join(os.tmpdir(), "relay-t3-")), ownedHome);
    assert.equal(serve.doNotTrack, "1");
    assert.equal(serve.telemetry, "false");

    const prepared = await host.prepare();
    assert.equal(prepared.descriptor.environmentId, "11111111-2222-3333-4444-555555555555");
    assert.equal(prepared.httpBaseUrl, `http://127.0.0.1:${ownedPort}`);
    assert.ok(prepared.socketUrl.includes("wsTicket=ticket-1"), prepared.socketUrl);
    assert.ok(fs.existsSync(path.join(ownedHome, "userdata", "server-runtime.json")));
  } finally {
    await host.close();
  }
  await host.close(); // idempotent
  assert.ok(ownedPid > 0 && !processAlive(ownedPid), "owned child process is gone after close");
  // On POSIX the fake also logs its SIGTERM handler; Windows kill() is TerminateProcess.
  if (process.platform !== "win32") {
    assert.ok(readLines(log).some((l) => l.startsWith("term ")), "owned child received SIGTERM on close");
  }
  assert.ok(!fs.existsSync(ownedHome), "temp owned home created by mkdtemp is removed on close");
  assert.ok(await tcpRefused(ownedPort), "owned server port is closed after close");
  await expectHostError(host.prepare(), /closed/i);
});

test("start: explicit empty home is kept (with its data) after close; only the child is stopped", async (t) => {
  const { root, project } = layout(t);
  const { env, log } = fakeEnv(root);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const home = path.join(root, "explicit-home"); // does not exist yet
  const host = await openHost({ cwd: project, home, bin, env, start: true });
  try {
    const prepared = await host.prepare();
    assert.ok(prepared.socketUrl.includes("wsTicket=ticket-1"), prepared.socketUrl);
  } finally {
    await host.close();
  }
  assert.ok(
    fs.existsSync(path.join(home, "userdata", "server-runtime.json")),
    "explicit home data must not be deleted on close",
  );
  const serveLine = readLines(log).find((l) => l.startsWith("{"));
  assert.ok(serveLine);
  const serve = JSON.parse(serveLine) as { pid: number; port: number };
  assert.ok(!processAlive(serve.pid), "owned child was stopped");
  assert.ok(await tcpRefused(serve.port), "explicit-home server port is closed after close");
});

test("start: refuses a non-empty explicit home and a home with a live server, leaving data intact", async (t) => {
  const { root, project } = layout(t);
  const { env, log } = fakeEnv(root);
  const bin = writeFakeT3(path.join(root, "fakebin"));

  const occupied = path.join(root, "occupied");
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, "keep.txt"), "precious");
  await expectHostError(
    openHost({ cwd: project, home: occupied, bin, env, start: true }),
    /non-empty/i,
  );
  assert.equal(fs.readFileSync(path.join(occupied, "keep.txt"), "utf8"), "precious");

  const liveHome = path.join(root, "live-home");
  fs.mkdirSync(liveHome, { recursive: true });
  writeRuntime(liveHome, { version: 1, pid: process.pid, host: "127.0.0.1", port: 3773, serverVersion: "0.1.15" });
  await expectHostError(
    openHost({ cwd: project, home: liveHome, bin, env, start: true }),
    /already running/i,
  );
  assert.ok(!readLines(log).some((l) => l.startsWith("{")), "no server process was spawned");
});

test("ephemeral: readiness timeout kills the child and removes the temp home", async (t) => {
  const { root, project } = layout(t);
  const { env, log } = fakeEnv(root, { RELAY_FAKE_MODE: "hang" });
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const err = await expectHostError(
    openHost({ cwd: project, bin, env, mode: "ephemeral", startupTimeoutMs: 4_000, pollIntervalMs: 100, shutdownTimeoutMs: 1_000 }),
    /timed out/i,
  );
  assert.ok(!err.message.includes(SECRET));
  const serveLine = readLines(log).find((l) => l.startsWith("{"));
  assert.ok(serveLine, "hanging fake server was spawned");
  const serve = JSON.parse(serveLine) as { base: string; port: number; pid: number };
  assert.ok(!processAlive(serve.pid), "hung child process is gone after startup cleanup");
  if (process.platform !== "win32") {
    assert.ok(readLines(log).some((l) => l.startsWith("term ")), "hung child received SIGTERM during cleanup");
  }
  assert.ok(!fs.existsSync(serve.base), "temp home removed after startup timeout");
  assert.ok(await tcpRefused(serve.port), "nothing is left listening after cleanup");
});

test("ephemeral: child exiting early fails fast with a redacted diagnostic and no temp home left", async (t) => {
  const { root, project } = layout(t);
  const { env, log } = fakeEnv(root, { RELAY_FAKE_MODE: "exit", RELAY_FAKE_SECRET: SECRET });
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const started = Date.now();
  const err = await expectHostError(
    openHost({ cwd: project, bin, env, mode: "ephemeral", startupTimeoutMs: 10_000, pollIntervalMs: 100 }),
    /exited before becoming ready/i,
  );
  assert.ok(Date.now() - started < 8_000, "startup failed fast instead of waiting for the deadline");
  assert.ok(!err.message.includes(SECRET), err.message);
  const serveLine = readLines(log).find((l) => l.startsWith("{"));
  assert.ok(serveLine);
  const serve = JSON.parse(serveLine) as { base: string };
  assert.ok(!fs.existsSync(serve.base), "temp home removed after early exit");
});

test("start: seeds Copilot settings in owned home before server starts when spawnable copilot exists", async (t) => {
  const { root, project } = layout(t);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const copilotDir = path.join(root, "copilot-bin");
  fs.mkdirSync(copilotDir, { recursive: true });
  const copilotExe = path.join(copilotDir, process.platform === "win32" ? "copilot.exe" : "copilot");
  fs.writeFileSync(copilotExe, "fake-copilot");
  if (process.platform !== "win32") fs.chmodSync(copilotExe, 0o755);

  const { env, log } = fakeEnv(root, { PATH: copilotDir });
  const home = path.join(root, "owned-copilot-home");
  const host = await openHost({ cwd: project, home, bin, env, start: true });
  try {
    const serveLine = readLines(log).find((l) => l.startsWith("{"));
    assert.ok(serveLine);
    const serve = JSON.parse(serveLine) as { hasSeededSettings: boolean };
    assert.equal(serve.hasSeededSettings, true, "settings.json must be seeded before t3 spawns");
  } finally {
    await host.close();
  }

  const settingsPath = path.join(home, "userdata", "settings.json");
  assert.ok(fs.existsSync(settingsPath));
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
    providerInstances: Record<string, {
      driver: string;
      displayName?: string;
      enabled?: boolean;
      config?: { source?: string; enabled?: boolean; commandPath?: string; commandArgs?: string[] };
    }>;
  };
  assert.deepEqual(settings, {
    providerInstances: {
      copilot: {
        driver: "acpRegistry",
        displayName: "Copilot",
        enabled: true,
        config: {
          source: "local",
          enabled: true,
          commandPath: copilotExe,
          commandArgs: ["--acp", "--model", "auto", "--reasoning-effort", "none"],
          customModels: [{ slug: "auto", name: "Auto" }],
        },
      },
    },
  });
});

test("start: resolves npm .cmd shim to native binary or node script without a shell, or warns on unresolvable shim", async (t) => {
  if (process.platform !== "win32") {
    t.skip(".cmd shim unwrapping is Windows-specific");
    return;
  }
  const { root, project } = layout(t);
  const bin = writeFakeT3(path.join(root, "fakebin"));

  // 1. npm shim pointing to @github/copilot/npm-loader.js with bundled platform copilot.exe
  const npmDir = path.join(root, "npm-native");
  const pkgDir = path.join(npmDir, "node_modules", "@github", "copilot");
  const nativeDir = path.join(pkgDir, "node_modules", "@github", `copilot-${process.platform}-${process.arch}`);
  fs.mkdirSync(nativeDir, { recursive: true });
  const loaderJs = path.join(pkgDir, "npm-loader.js");
  const nativeExe = path.join(nativeDir, "copilot.exe");
  fs.writeFileSync(loaderJs, "// loader\n");
  fs.writeFileSync(nativeExe, "fake-native-exe");
  const cmdMarker = path.join(root, "shim-ran.txt");
  fs.writeFileSync(
    path.join(npmDir, "copilot.cmd"),
    `@ECHO off\r\n@echo bad > "${cmdMarker}"\r\n"%_prog%" "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n`,
  );

  const nativeEnv = fakeEnv(path.join(root, "e1"), { PATH: npmDir }).env;
  const nativeHome = path.join(root, "home-native");
  const host1 = await openHost({ cwd: project, home: nativeHome, bin, env: nativeEnv, start: true });
  await host1.close();
  assert.ok(!fs.existsSync(cmdMarker), "copilot.cmd must never be executed");
  const seeded1 = JSON.parse(fs.readFileSync(path.join(nativeHome, "userdata", "settings.json"), "utf8"));
  assert.equal(seeded1.providerInstances.copilot.config.commandPath, nativeExe);
  assert.equal(seeded1.providerInstances.copilot.config.commandArgs[0], "--acp");

  // 2. npm shim pointing to a .js entry without a bundled native exe -> node.exe + script
  const jsDir = path.join(root, "npm-js");
  const jsTarget = path.join(jsDir, "node_modules", "@github", "copilot", "npm-loader.js");
  fs.mkdirSync(path.dirname(jsTarget), { recursive: true });
  fs.writeFileSync(jsTarget, "// js entry\n");
  fs.writeFileSync(
    path.join(jsDir, "copilot.cmd"),
    `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n`,
  );
  const resJs = await resolveCopilotCommand(project, fakeEnv(path.join(root, "e2"), { PATH: jsDir }).env);
  assert.equal(resJs.status, "found");
  if (resJs.status === "found") {
    assert.equal(resJs.commandPath, process.execPath);
    assert.deepEqual(resJs.commandArgs, [jsTarget, "--acp"]);
  }

  // 3. Unresolvable .cmd shim reports clearly and never writes copilot.cmd to settings
  const badDir = path.join(root, "npm-bad");
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, "copilot.cmd"), "@ECHO off\r\ncopilot-missing.exe %*\r\n");
  const warnings: string[] = [];
  const badHome = path.join(root, "home-bad");
  const host3 = await openHost({
    cwd: project,
    home: badHome,
    bin,
    env: fakeEnv(path.join(root, "e3"), { PATH: badDir }).env,
    start: true,
    onWarning: (msg) => warnings.push(msg),
  });
  await host3.close();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /Copilot could not be enabled/i);
  assert.ok(!fs.existsSync(path.join(badHome, "userdata", "settings.json")));
});

test("attach: never creates or modifies userdata/settings.json even when copilot is on PATH", async (t) => {
  const fx = await attachFixture(t);
  const copilotDir = path.join(fx.root, "copilot-attach");
  fs.mkdirSync(copilotDir, { recursive: true });
  const copilotExe = path.join(copilotDir, process.platform === "win32" ? "copilot.exe" : "copilot");
  fs.writeFileSync(copilotExe, "fake-copilot");
  if (process.platform !== "win32") fs.chmodSync(copilotExe, 0o755);

  const settingsPath = path.join(fx.home, "userdata", "settings.json");
  const host = await openHost({ ...fx.openOpts(), env: { ...fx.env, PATH: copilotDir } });
  try {
    await host.prepare();
  } finally {
    await host.close();
  }
  assert.ok(!fs.existsSync(settingsPath), "attached home settings must never be created or modified");
});

test("start: project-local copilot on PATH is not trusted", async (t) => {
  const { root, project } = layout(t);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const localDir = path.join(project, "bin");
  fs.mkdirSync(localDir, { recursive: true });
  const localCopilot = path.join(localDir, process.platform === "win32" ? "copilot.exe" : "copilot");
  fs.writeFileSync(localCopilot, "fake");
  if (process.platform !== "win32") fs.chmodSync(localCopilot, 0o755);

  const { env } = fakeEnv(root, { PATH: localDir });
  const home = path.join(root, "owned-untrusted");
  const host = await openHost({ cwd: project, home, bin, env, start: true });
  await host.close();
  assert.ok(!fs.existsSync(path.join(home, "userdata", "settings.json")));
});

// --- Relay's own persistent home --------------------------------------------

interface ServeLog { base: string; port: number; pid: number; args: string[] }
const serves = (log: string): ServeLog[] =>
  readLines(log).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as ServeLog);

/** Fake user machine: no T3 Code running, Relay's default home inside the temp user folder. */
function ownFixture(t: { after: (fn: () => void) => void }, extra: NodeJS.ProcessEnv = {}) {
  const { root, project } = layout(t);
  const { env, userHome, log } = fakeEnv(root, extra);
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const info: string[] = [];
  const warnings: string[] = [];
  const opts: OpenHostOptions = {
    cwd: project, bin, env, pollIntervalMs: 50,
    onInfo: (m) => info.push(m), onWarning: (m) => warnings.push(m),
  };
  // Backstop: a failing assertion must not leave a fake server behind.
  t.after(() => {
    for (const s of serves(log)) if (processAlive(s.pid)) try { process.kill(s.pid, "SIGKILL"); } catch { /* gone */ }
  });
  return { root, project, env, userHome, log, bin, info, warnings, opts, home: defaultRelayHome(env) };
}

function addCopilot(root: string): { dir: string; exe: string } {
  const dir = path.join(root, "copilot-own");
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, process.platform === "win32" ? "copilot.exe" : "copilot");
  fs.writeFileSync(exe, "fake");
  if (process.platform !== "win32") fs.chmodSync(exe, 0o755);
  return { dir, exe };
}

test("home: default location per platform, never ~/.t3 or T3CODE_HOME", () => {
  const win = { USERPROFILE: "C:\\Users\\u", T3CODE_HOME: "C:\\other" };
  assert.equal(defaultRelayHome({ ...win, LOCALAPPDATA: "D:\\Local" }, "win32"), "D:\\Local\\relay\\t3");
  assert.equal(defaultRelayHome(win, "win32"), "C:\\Users\\u\\AppData\\Local\\relay\\t3");
  assert.equal(defaultRelayHome({ HOME: "/home/u" }, "linux"), "/home/u/.local/share/relay/t3");
  assert.equal(defaultRelayHome({ HOME: "/home/u", XDG_DATA_HOME: "/data" }, "linux"), "/data/relay/t3");
  assert.equal(defaultRelayHome({ HOME: "/home/u", XDG_DATA_HOME: "relative" }, "linux"), "/home/u/.local/share/relay/t3");
  assert.equal(defaultRelayHome({ HOME: "/Users/u", XDG_DATA_HOME: "/data" }, "darwin"), "/Users/u/Library/Application Support/relay/t3");
});

test("own: default home is created, marked, kept on close and reused with its data", async (t) => {
  const fx = ownFixture(t);
  const first = await openHost({ ...fx.opts, start: true });
  assert.equal(first.kind, "started");
  assert.equal(first.owned, true);
  assert.equal(first.home, fx.home);
  await first.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.home, HOME_MARKER), "utf8")).kind, "relay-t3-home");
  const marker = fs.readFileSync(path.join(fx.home, HOME_MARKER), "utf8");
  fs.writeFileSync(path.join(fx.home, "userdata", "statev2.sqlite"), "chats");

  // The stopped server's runtime file (dead pid) is still there.
  const second = await openHost({ ...fx.opts, start: true });
  try {
    assert.equal(second.kind, "started");
    await second.prepare();
  } finally {
    await second.close();
  }
  assert.equal(fs.readFileSync(path.join(fx.home, "userdata", "statev2.sqlite"), "utf8"), "chats");
  assert.equal(fs.readFileSync(path.join(fx.home, HOME_MARKER), "utf8"), marker);
  assert.deepEqual(serves(fx.log).map((s) => s.base), [fx.home, fx.home]);
  assert.ok(serves(fx.log).every((s) => !processAlive(s.pid)));
  assert.match(fx.info[0]!, /starting Relay's own T3 server/);
  assert.ok(!fs.existsSync(path.join(fx.userHome, ".t3")), "the user's T3 home is never created");
});

test("own: explicit empty home is marked and reusable; unmarked, foreign-marked and ~/.t3 homes are refused", async (t) => {
  const fx = ownFixture(t);
  const home = path.join(fx.root, "mine");
  fs.mkdirSync(home);
  for (let i = 0; i < 2; i += 1) await (await openHost({ ...fx.opts, home, start: true })).close();
  assert.ok(fs.existsSync(path.join(home, HOME_MARKER)));

  const foreign = path.join(fx.root, "foreign");
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, HOME_MARKER), '{"kind":"something-else"}');
  await expectHostError(openHost({ ...fx.opts, home: foreign, start: true }), /marker is damaged/i);

  const started = serves(fx.log).length;
  for (const inside of [path.join(fx.userHome, ".t3"), path.join(fx.userHome, ".t3", "relay")]) {
    await expectHostError(openHost({ ...fx.opts, home: inside, start: true }), /belongs to T3 Code/i);
    assert.ok(!fs.existsSync(inside));
  }
  const unmarked = path.join(fx.root, "unmarked");
  writeRuntime(unmarked, { version: 1, pid: await deadPid(), port: 4000 });
  await expectHostError(openHost({ ...fx.opts, home: unmarked, mode: "auto" }), /non-empty home/i);
  assert.ok(!fs.existsSync(path.join(unmarked, HOME_MARKER)));
  assert.equal(serves(fx.log).length, started);
});

test("own: a second window joins the running server, adds its folder and leaves the server alone", async (t) => {
  const fx = ownFixture(t);
  const owner = await openHost({ ...fx.opts, start: true });
  const otherProject = path.join(fx.root, "other project");
  fs.mkdirSync(otherProject);
  const guest = await openHost({ ...fx.opts, cwd: otherProject, mode: "auto" });
  try {
    assert.equal(guest.kind, "joined");
    assert.equal(guest.owned, false);
    assert.match(fx.info.at(-1)!, /already running/);
    assert.equal((await guest.prepare()).httpBaseUrl, (await owner.prepare()).httpBaseUrl);
    assert.ok(readLines(fx.log).some((l) => l.startsWith("project add ") && l.endsWith(otherProject)));
    await guest.close();
    await owner.prepare(); // still alive after the guest quit

    const stranded = await openHost({ ...fx.opts, start: true });
    await owner.close();
    await expectHostError(stranded.prepare(), /^Relay's server stopped; run relay again/);
    // A new window brings the server back, and the stranded one reconnects to it.
    const next = await openHost({ ...fx.opts, start: true });
    assert.equal(next.kind, "started");
    assert.equal((await stranded.prepare()).httpBaseUrl, (await next.prepare()).httpBaseUrl);
    await next.close();
    await stranded.close();
  } finally {
    await owner.close();
  }
  assert.deepEqual(fx.warnings, []);
});

test("own: windows started at the same time share one server", async (t) => {
  const fx = ownFixture(t, { RELAY_FAKE_DELAY: "400" });
  const hosts = await Promise.all([1, 2, 3].map(() => openHost({ ...fx.opts, mode: "auto" })));
  try {
    assert.deepEqual(hosts.map((h) => h.kind).sort(), ["joined", "joined", "started"]);
    assert.equal(serves(fx.log).length, 1);
  } finally {
    await Promise.all(hosts.map((h) => h.close()));
  }
});

test("own: separate processes cannot both hold the start lock, and a killed holder releases it", async (t) => {
  const fx = ownFixture(t);
  await (await openHost({ ...fx.opts, start: true })).close();
  const holder = spawn(process.execPath, ["-e",
    'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("BEGIN EXCLUSIVE");console.log("held");setInterval(()=>{},1000)',
    path.join(fx.home, ".relay-start.sqlite")], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => { holder.kill("SIGKILL"); });
  await new Promise<void>((resolve) => holder.stdout!.once("data", () => resolve()));
  await expectHostError(
    openHost({ ...fx.opts, start: true, startupTimeoutMs: 300, shutdownTimeoutMs: 100 }),
    /running or starting but does not answer/,
  );
  assert.equal(serves(fx.log).length, 1);
  const waiting = openHost({ ...fx.opts, start: true });
  holder.kill("SIGKILL");
  const host = await waiting;
  assert.equal(host.kind, "started");
  await host.close();
});

test("own: stale runtime files never block a start (reused pid, reused port, other version, garbage)", async (t) => {
  const fx = ownFixture(t);
  await (await openHost({ ...fx.opts, start: true })).close(); // records this home's environment id
  const free = await startAttachServer(t);
  await free.close();
  const other = await startAttachServer(t, { descriptor: fakeDescriptor({ environmentId: "another-home" }) });
  const notT3 = await startAttachServer(t, { descriptorStatus: 404 });
  const live = { version: 1, pid: process.pid, host: "127.0.0.1", serverVersion: "0.1.15" };
  const cases: unknown[] = [
    { ...live, port: free.port },
    { ...live, port: other.port },
    { ...live, port: notT3.port },
    { ...live, pid: await deadPid(), port: other.port, serverVersion: "0.1.14" },
    "{half",
  ];
  for (const runtime of cases) {
    writeRuntime(fx.home, runtime);
    const host = await openHost({ ...fx.opts, start: true });
    assert.equal(host.kind, "started", JSON.stringify(runtime));
    await host.close();
  }
  assert.deepEqual(other.authorizations, [], "no token is sent to an unrelated server");
});

test("own: a live server of an unsupported version is reported, not doubled", async (t) => {
  const fx = ownFixture(t);
  await (await openHost({ ...fx.opts, start: true })).close();
  const old = await startAttachServer(t, { descriptor: fakeDescriptor({ serverVersion: "0.1.14" }) });
  writeRuntime(fx.home, { version: 1, pid: process.pid, host: "127.0.0.1", port: old.port, serverVersion: "0.1.14" });
  await expectHostError(openHost({ ...fx.opts, start: true }), /unsupported T3 server version/i);
  assert.equal(serves(fx.log).length, 1);
});

test("own: cancelling a start stops the child and frees the home", async (t) => {
  const fx = ownFixture(t, { RELAY_FAKE_MODE: "hang" });
  const abort = new AbortController();
  const opening = openHost({ ...fx.opts, start: true, signal: abort.signal, shutdownTimeoutMs: 500 });
  while (serves(fx.log).length === 0) await new Promise((r) => setTimeout(r, 20));
  abort.abort();
  await expectHostError(opening, /cancelled/i);
  assert.ok(!processAlive(serves(fx.log)[0]!.pid));
  const host = await openHost({ ...fx.opts, start: true, env: { ...fx.env, RELAY_FAKE_MODE: "server" } });
  await host.close();
});

test("settings: Copilot is merged into existing settings, and a user's own Copilot is never changed", async (t) => {
  const fx = ownFixture(t);
  const copilot = addCopilot(fx.root);
  const opts = { ...fx.opts, start: true, env: { ...fx.env, PATH: copilot.dir } };
  const file = path.join(fx.home, "userdata", "settings.json");
  await (await openHost({ ...fx.opts, start: true })).close(); // no Copilot yet
  assert.ok(!fs.existsSync(file));

  fs.writeFileSync(file, "\uFEFF" + JSON.stringify({ theme: "x", providerInstances: { codex: { driver: "codex", enabled: false } } }));
  await (await openHost(opts)).close();
  const merged = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(merged.theme, "x");
  assert.deepEqual(merged.providerInstances.codex, { driver: "codex", enabled: false });
  assert.equal(merged.providerInstances.copilot.config.commandPath, copilot.exe);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith(".tmp")), []);

  const untouched = [
    JSON.stringify({ providerInstances: { copilot: { driver: "acpRegistry", enabled: false } } }),
    JSON.stringify({ providerInstances: { mine: { driver: "acpRegistry", config: { source: "registry", agentId: "github-copilot-cli" } } } }),
    JSON.stringify({ providerInstances: { mine: { driver: "acpRegistry", config: { source: "local", commandPath: "/opt/copilot" } } } }),
  ];
  for (const text of untouched) {
    fs.writeFileSync(file, text);
    await (await openHost(opts)).close();
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
  assert.deepEqual(fx.warnings, []);
  for (const text of ["{broken", "[]", '{"providerInstances":[]}']) {
    fs.writeFileSync(file, text);
    await (await openHost(opts)).close();
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.match(fx.warnings.pop()!, /left unchanged/);
  }
});

test("auto: attaches to a running T3 Code, and --start still forces Relay's own server", async (t) => {
  const fx = ownFixture(t);
  const userT3 = path.join(fx.userHome, ".t3");
  const server = await startAttachServer(t);
  writeRuntime(userT3, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: "0.1.15" });
  const before = fs.readdirSync(userT3, { recursive: true }).sort();

  const attached = await openHost({ ...fx.opts, mode: "auto" });
  assert.equal(attached.kind, "attached");
  assert.match(fx.info[0]!, /using your running T3 Code/);
  await attached.close();
  assert.ok(!fs.existsSync(fx.home), "attaching never creates Relay's home");

  const own = await openHost({ ...fx.opts, start: true });
  assert.equal(own.kind, "started");
  await own.close();
  assert.deepEqual(fs.readdirSync(userT3, { recursive: true }).sort(), before);
  assert.ok(!readLines(fx.log).some((l) => l.startsWith("project ")), "the user's projects are not changed");
});

test("auto: falls back to Relay's own server when T3 Code is absent, stale or unusable; attach stays strict", async (t) => {
  const fx = ownFixture(t);
  await expectHostError(openHost({ ...fx.opts, mode: "attach" }), /No T3 server runtime file/i);
  assert.equal(serves(fx.log).length, 0);
  assert.ok(!fs.existsSync(fx.home));

  const host = await openHost({ ...fx.opts, mode: "auto" });
  assert.equal(host.kind, "started");
  assert.equal(host.home, fx.home);
  await host.close();
  assert.equal(fx.info.length, 1);

  const userT3 = path.join(fx.userHome, ".t3");
  const old = await startAttachServer(t);
  writeRuntime(userT3, { version: 1, pid: process.pid, host: "127.0.0.1", port: old.port, serverVersion: "0.1.14" });
  const fallback = await openHost({ ...fx.opts, mode: "auto" });
  assert.equal(fallback.kind, "started");
  await fallback.close();
  assert.ok(fx.info.some((m) => /not using T3 Code .*unsupported T3 server version/i.test(m)), fx.info.join("\n"));
});

test("ephemeral: ignores Relay's home and refuses an explicit one", async (t) => {
  const fx = ownFixture(t);
  const host = await openHost({ ...fx.opts, mode: "ephemeral" });
  assert.equal(host.kind, "ephemeral");
  await host.close();
  assert.ok(!fs.existsSync(host.home));
  assert.ok(!fs.existsSync(fx.home));
  await expectHostError(openHost({ ...fx.opts, mode: "ephemeral", home: fx.root }), /explicit home/i);
});
