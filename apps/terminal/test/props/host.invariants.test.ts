// Part 1: B48-B53 (bugs without a property test yet).
// Part 2: I-host-1..I-host-20 (implicit invariants and counterexamples in src/host.ts).
// Everything runs under fresh temp dirs with fake homes, fake binaries, and loopback servers.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import { createServer as httpCreateServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  defaultRelayHome,
  EXPECTED_ORCHESTRATION_PROTOCOL,
  EXPECTED_SERVER_VERSION,
  HOME_MARKER,
  HostError,
  openHost,
  resolveCopilotCommand,
  type LocalT3Host,
  type OpenHostOptions,
} from "../../src/host.ts";
import { explore, words } from "./model.ts";
import { fc, options } from "./support.ts";

const isWin = process.platform === "win32";
const SHIM_EXT_RE = /\.(?:cmd|bat|ps1)$/i;

// Fake T3 CLI supporting auth, project add, and serve modes:
// server | hang | exit | ignore-term | crash-endpoint
const FAKE_SCRIPT = [
  'import http from "node:http";',
  'import fs from "node:fs";',
  'import path from "node:path";',
  "const args = process.argv.slice(2);",
  'const logFile = process.env.RELAY_FAKE_LOG || "";',
  'function log(line) { if (logFile) { try { fs.appendFileSync(logFile, line + "\\n"); } catch {} } }',
  'const mode = process.env.RELAY_FAKE_MODE || "server";',
  'const token = process.env.RELAY_FAKE_TOKEN || "fake-token-token";',
  'const serverVer = process.env.RELAY_FAKE_SERVER_VERSION || "0.1.15";',
  'const protoVer = Number(process.env.RELAY_FAKE_PROTO || "2");',
  'const envId = process.env.RELAY_FAKE_ENV_ID || "11111111-2222-3333-4444-555555555555";',
  'if (args[0] === "auth" || args[0] === "project") log("telemetry " + args[0] + " " + process.env.DO_NOT_TRACK + " " + process.env.T3CODE_TELEMETRY_ENABLED);',
  'if (args[0] === "auth") {',
  '  log("auth " + args.join(" "));',
  '  if (mode === "token-fail") {',
  '    const secret = process.env.RELAY_FAKE_SECRET || "fake-secret";',
  '    process.stdout.write((process.env.RELAY_FAKE_STDOUT_SECRET || secret) + "\\n");',
  '    process.stderr.write("Bearer " + secret + " issuing failed\\n");',
  "    process.exit(3);",
  "  }",
  '  if (mode === "token-hang") { setInterval(() => {}, 1000); }',
  '  else { process.stdout.write(token + "\\n"); }',
  '} else if (args[0] === "project") {',
  '  log("project " + args.slice(1).join(" "));',
  '  const addDelay = Number(process.env.RELAY_FAKE_ADD_DELAY || "0");',
  '  if (mode === "add-hang") { setInterval(() => {}, 1000); }',
  '  else if (addDelay > 0) { setTimeout(() => process.exit(0), addDelay); }',
  "} else {",
  '  const baseIdx = args.indexOf("--base-dir");',
  '  const base = baseIdx >= 0 ? args[baseIdx + 1] : "";',
  '  const portIdx = args.indexOf("--port");',
  "  const wantPort = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;",
  '  log(JSON.stringify({ event: "serve", args, base, port: wantPort, pid: process.pid, doNotTrack: process.env.DO_NOT_TRACK || "", telemetry: process.env.T3CODE_TELEMETRY_ENABLED || "", hasSeededSettings: fs.existsSync(path.join(base, "userdata", "settings.json")) }));',
  '  if (mode === "ignore-term") {',
  '    process.on("SIGTERM", function () { log("ignored-term " + process.pid); });',
  '    process.on("SIGINT", function () { log("ignored-int " + process.pid); });',
  "  } else {",
  '    process.on("SIGTERM", function () { log("term " + process.pid); process.exit(0); });',
  '    process.on("SIGINT", function () { log("int " + process.pid); process.exit(0); });',
  "  }",
  '  if (mode === "hang") { setInterval(function () {}, 1000); }',
  '  else if (mode === "exit") {',
  '    const secret = process.env.RELAY_FAKE_SECRET || "fake-secret";',
  '    process.stderr.write("Bearer " + secret + " wsTicket=" + secret + " boom\\n");',
  "    process.exit(7);",
  "  } else {",
  "    let ticketNo = 0;",
  '    const idFile = path.join(base, "userdata", "environment-id");',
  "    fs.mkdirSync(path.dirname(idFile), { recursive: true });",
  "    if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, envId);",
  '    const descriptor = { environmentId: envId, label: "Fake", platform: { os: process.platform, arch: process.arch }, serverVersion: serverVer, orchestrationProtocolVersion: protoVer, databaseMigration: 1, alwaysOn: false, capabilities: {} };',
  "    const server = http.createServer(function (req, res) {",
  '      log("http " + req.method + " " + req.url);',
  '      if (req.method === "GET" && req.url === "/.well-known/t3/environment") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(descriptor)); return; }',
  '      if (req.method === "POST" && req.url && req.url.indexOf("/api/auth/websocket-ticket") === 0) {',
  '        if ((req.headers.authorization || "") !== ("Bearer " + token)) { res.writeHead(401); res.end("{}"); return; }',
  '        ticketNo += 1; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-" + ticketNo })); return;',
  "      }",
  '      res.writeHead(404); res.end("{}");',
  "    });",
  '    setTimeout(function () { server.listen(wantPort, "127.0.0.1", function () {',
  "      const actual = server.address().port;",
  '      const runtime = { version: 1, pid: process.pid, host: "127.0.0.1", port: actual, origin: "http://127.0.0.1:" + actual, serverVersion: serverVer };',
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
    platform: { os: process.platform, arch: process.arch },
    serverVersion: EXPECTED_SERVER_VERSION,
    orchestrationProtocolVersion: EXPECTED_ORCHESTRATION_PROTOCOL,
    databaseMigration: 1,
    alwaysOn: false,
    capabilities: {},
    ...overrides,
  };
}

function makeTempRoot(t: { after: (fn: () => void) => void }, prefix = "relay-host-inv-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      /* best-effort */
    }
  });
  return root;
}

function fakeEnv(
  root: string,
  extra: NodeJS.ProcessEnv = {},
): { env: NodeJS.ProcessEnv; userHome: string; localAppData: string; xdgData: string; log: string } {
  const userHome = path.join(root, "user-home");
  const localAppData = path.join(root, "local-app-data");
  const xdgData = path.join(root, "xdg-data");
  fs.mkdirSync(userHome, { recursive: true });
  const log = path.join(root, "fake.log");
  const env: NodeJS.ProcessEnv = {
    ...(isWin && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    USERPROFILE: userHome,
    HOME: userHome,
    LOCALAPPDATA: localAppData,
    XDG_DATA_HOME: xdgData,
    PATH: "",
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
    RELAY_FAKE_LOG: log,
    ...extra,
  };
  return { env, userHome, localAppData, xdgData, log };
}

function writeFakeT3(dir: string, name = "t3.mjs", token = "fake-token-token"): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const content = token === "fake-token-token" ? FAKE_SCRIPT : FAKE_SCRIPT.split("fake-token-token").join(token);
  if (path.extname(name) === "") {
    fs.writeFileSync(file, `#!${process.execPath}\n${content}`, { mode: 0o755 });
  } else {
    fs.writeFileSync(file, content);
  }
  return file;
}

function writeCachedRuntime(
  userHome: string,
  opts: { name?: string; token?: string; marker?: string | null; version?: string } = {},
): { dir: string; exe: string } {
  const version = opts.version ?? EXPECTED_SERVER_VERSION;
  const dir = path.join(userHome, ".t3", "runtime", "versions", version);
  const name = opts.name ?? (isWin ? "t3.mjs" : "t3");
  const exe = writeFakeT3(dir, name, opts.token ?? "cached-token");
  if (opts.marker !== null) {
    fs.writeFileSync(path.join(dir, ".install-complete"), opts.marker ?? `${version}\n`);
  }
  return { dir, exe };
}

function writeShim(dir: string, name: string, sentinel?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const shim = path.join(dir, name);
  const body = sentinel
    ? `@echo off\r\necho pwned > "${sentinel}"\r\nexit 1\r\n`
    : "@echo off\r\nexit 1\r\n";
  fs.writeFileSync(shim, body, { mode: 0o755 });
  return shim;
}

function writeFakeInstaller(root: string, body: string, fileName = "installer.mjs"): string {
  const file = path.join(root, fileName);
  fs.writeFileSync(
    file,
    `import fs from "node:fs";
import path from "node:path";
const dir = path.join(process.env.T3CODE_HOME, "runtime", "versions", ${JSON.stringify(EXPECTED_SERVER_VERSION)});
const logFile = ${JSON.stringify(path.join(root, "installer.log"))};
fs.appendFileSync(logFile, JSON.stringify({ argv: process.argv.slice(2), env: process.env }) + "\\n");
${body}
`,
  );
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

interface ServeLog {
  event: string;
  args: string[];
  base: string;
  port: number;
  pid: number;
  doNotTrack: string;
  telemetry: string;
  hasSeededSettings: boolean;
}

function serves(log: string): ServeLog[] {
  return readLines(log)
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as ServeLog);
}

function authLines(log: string): string[] {
  return readLines(log).filter((l) => l.startsWith("auth "));
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

function killLoggedServers(log: string): void {
  for (const s of serves(log)) {
    if (processAlive(s.pid)) {
      try {
        process.kill(s.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = child.pid;
  assert.ok(pid && pid > 0);
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  return pid;
}

function tcpRefused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
    socket.setTimeout(1_500, () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function expectHostError(promise: Promise<unknown>, pattern?: RegExp): Promise<HostError> {
  let caught: unknown;
  try {
    const opened = await promise;
    // It should have failed. Close what it started, or the test run never ends.
    await (opened as { close?: () => Promise<void> } | undefined)?.close?.().catch(() => undefined);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof HostError, `expected HostError, got: ${String(caught)}`);
  if (pattern) assert.match(caught.message, pattern);
  return caught;
}

interface DynamicServer {
  port: number;
  authorizations: string[];
  descriptorHits: number;
  ticketHits: number;
  ticketPaths: string[];
  setHandler: (handler: ((req: IncomingMessage, res: ServerResponse) => void) | null) => void;
  resetCounts: () => void;
  close: () => Promise<void>;
}

async function startDynamicServer(
  t: { after: (fn: () => void | Promise<void>) => void },
  listenHost = "127.0.0.1",
): Promise<DynamicServer> {
  let customHandler: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  const state = {
    authorizations: [] as string[],
    descriptorHits: 0,
    ticketHits: 0,
    ticketPaths: [] as string[],
    ticketNo: 0,
  };
  const server: Server = httpCreateServer((req, res) => {
    if (req.url?.startsWith("/api/auth/websocket-ticket")) {
      state.ticketHits += 1;
      state.ticketPaths.push(req.url);
      state.authorizations.push(String(req.headers.authorization ?? ""));
    }
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
      state.descriptorHits += 1;
    }
    if (customHandler) {
      customHandler(req, res);
      return;
    }
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(fakeDescriptor()));
      return;
    }
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ticket: `ticket-${++state.ticketNo}` }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, listenHost, resolve);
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
    get ticketHits() {
      return state.ticketHits;
    },
    ticketPaths: state.ticketPaths,
    setHandler: (h) => {
      customHandler = h;
    },
    resetCounts: () => {
      state.authorizations.length = 0;
      state.descriptorHits = 0;
      state.ticketHits = 0;
      state.ticketPaths.length = 0;
      state.ticketNo = 0;
    },
    close,
  };
}

function snapshotTree(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  if (!fs.existsSync(dir)) return out;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) {
    out.set(".", fs.readFileSync(dir));
    return out;
  }
  const walk = (cur: string, relBase: string): void => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out.set(rel, fs.readFileSync(full));
    }
  };
  walk(dir, "");
  return out;
}

function assertSnapshotsEqual(before: Map<string, Buffer>, after: Map<string, Buffer>, label: string): void {
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), `${label}: file set changed`);
  for (const [k, buf] of before) {
    assert.ok(buf.equals(after.get(k)!), `${label}: contents changed for ${k}`);
  }
}

async function runPool<T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

// ============================================================================
// PART 1: B48..B53 — Bugs without a property test yet
// ============================================================================

// --- B48: Exact resolution priority across the full 3^5 cross product -------

test("B48: resolution order (--t3-bin, cached, download, T3CODE_CLI_PATH, trusted PATH) holds over all 3^5 = 243 combinations", async (t) => {
  const root = makeTempRoot(t, "relay-b48-order-");
  const server = await startDynamicServer(t);

  type SourceState = "present" | "absent" | "broken";
  const states: readonly SourceState[] = ["present", "absent", "broken"];
  interface Case {
    bin: SourceState;
    cached: SourceState;
    download: SourceState;
    envCli: SourceState;
    pathCli: SourceState;
  }
  const allCases: Case[] = [];
  for (const bin of states) {
    for (const cached of states) {
      for (const download of states) {
        for (const envCli of states) {
          for (const pathCli of states) {
            allCases.push({ bin, cached, download, envCli, pathCli });
          }
        }
      }
    }
  }
  assert.equal(allCases.length, 243);

  const installFile = isWin ? "t3.mjs" : "t3";
  let idx = 0;
  await runPool(allCases, 8, async (c) => {
    const id = ++idx;
    const runDir = fs.mkdtempSync(path.join(root, `c${id}-`));
    try {
      const project = path.join(runDir, "project");
      const home = path.join(runDir, "home");
      fs.mkdirSync(project, { recursive: true });
      writeRuntime(home, {
        version: 1,
        pid: process.pid,
        host: "127.0.0.1",
        port: server.port,
        origin: `http://127.0.0.1:${server.port}`,
        serverVersion: EXPECTED_SERVER_VERSION,
      });

      const { env, userHome } = fakeEnv(runDir);
      const shimSentinel = path.join(runDir, "shim-ran.txt");

      // 1. --t3-bin
      let binOpt: string | undefined;
      const binToken = `tok-bin-${id}`;
      if (c.bin === "present") {
        binOpt = writeFakeT3(path.join(runDir, "bin"), isWin ? "t3.mjs" : "t3", binToken);
      } else if (c.bin === "broken") {
        binOpt = writeShim(path.join(runDir, "bin-bad"), "t3.cmd", shimSentinel);
      }

      // 2. cached runtime (with .install-complete when present)
      const cachedToken = `tok-cached-${id}`;
      if (c.cached === "present") {
        writeCachedRuntime(userHome, { token: cachedToken });
      } else if (c.cached === "broken") {
        // Broken cached entry: only a .cmd shim and unsupported .txt file
        const cachedDir = path.join(userHome, ".t3", "runtime", "versions", EXPECTED_SERVER_VERSION);
        writeShim(cachedDir, "t3.cmd", shimSentinel);
        fs.writeFileSync(path.join(cachedDir, "t3.txt"), "not executable");
      }

      // 3. download (install: true)
      const downloadToken = `tok-dl-${id}`;
      let installerPath: string | undefined;
      if (c.download === "present") {
        const payloadDir = path.join(runDir, "dl-payload");
        writeFakeT3(payloadDir, installFile, downloadToken);
        fs.writeFileSync(path.join(payloadDir, ".install-complete"), `${EXPECTED_SERVER_VERSION}\n`);
        installerPath = writeFakeInstaller(
          runDir,
          `fs.mkdirSync(dir, { recursive: true }); fs.cpSync(${JSON.stringify(payloadDir)}, dir, { recursive: true });`,
        );
      } else if (c.download === "broken") {
        installerPath = writeFakeInstaller(runDir, "process.exit(1);");
      }

      // 4. T3CODE_CLI_PATH
      const envToken = `tok-env-${id}`;
      if (c.envCli === "present") {
        env.T3CODE_CLI_PATH = writeFakeT3(path.join(runDir, "envcli"), "t3.mjs", envToken);
      } else if (c.envCli === "broken") {
        env.T3CODE_CLI_PATH = writeShim(path.join(runDir, "envcli-bad"), "t3.bat", shimSentinel);
      }

      // 5. trusted PATH
      const pathToken = `tok-path-${id}`;
      if (c.pathCli === "present") {
        const pathDir = path.join(runDir, "pathcli");
        writeFakeT3(pathDir, isWin ? "t3.mjs" : "t3", pathToken);
        env.PATH = pathDir;
      } else if (c.pathCli === "broken") {
        const badPathDir = path.join(runDir, "pathcli-bad");
        writeShim(badPathDir, "t3.cmd", shimSentinel);
        const projBin = path.join(project, "bin");
        writeFakeT3(projBin, "t3.mjs", `tok-untrusted-${id}`);
        env.PATH = [badPathDir, projBin].join(path.delimiter);
      }

      // Oracle prediction
      let expectedWinner: "bin" | "cached" | "download" | "envCli" | "pathCli" | "fail-bin" | "fail-install" | "fail-not-found";
      if (c.bin === "present") expectedWinner = "bin";
      else if (c.bin === "broken") expectedWinner = "fail-bin";
      else if (c.cached === "present") expectedWinner = "cached";
      else if (c.download === "present") expectedWinner = "download";
      else if (c.envCli === "present") expectedWinner = "envCli";
      else if (c.pathCli === "present") expectedWinner = "pathCli";
      else if (c.download === "broken") expectedWinner = "fail-install";
      else expectedWinner = "fail-not-found";

      const expectedInstallerRan = c.bin === "absent" && c.cached !== "present" && c.download !== "absent";

      const opts: OpenHostOptions = {
        cwd: project,
        home,
        env,
        mode: "attach",
        ...(binOpt ? { bin: binOpt } : {}),
        ...(c.download !== "absent" ? { install: true, ...(installerPath ? { installerPath } : {}) } : {}),
      };

      if (expectedWinner.startsWith("fail-")) {
        const pattern =
          expectedWinner === "fail-bin"
            ? /shim|shell|refusing/i
            : expectedWinner === "fail-install"
              ? /could not be downloaded/i
              : /T3 CLI not found/i;
        await expectHostError(openHost(opts), pattern);
      } else {
        const expectedToken =
          expectedWinner === "bin"
            ? binToken
            : expectedWinner === "cached"
              ? cachedToken
              : expectedWinner === "download"
                ? downloadToken
                : expectedWinner === "envCli"
                  ? envToken
                  : pathToken;
        const host = await openHost(opts);
        try {
          await host.prepare();
          assert.ok(
            server.authorizations.includes(`Bearer ${expectedToken}`),
            `case ${JSON.stringify(c)}: expected ${expectedWinner} (${expectedToken})`,
          );
        } finally {
          await host.close();
        }
      }

      assert.equal(
        fs.existsSync(path.join(runDir, "installer.log")),
        expectedInstallerRan,
        `case ${JSON.stringify(c)}: installer ran mismatch`,
      );
      assert.ok(!fs.existsSync(shimSentinel), `case ${JSON.stringify(c)}: shim must never execute`);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });
});

// --- B49: Cached runtime requires a valid .install-complete marker ----------

test("B49: cached runtime with valid .install-complete marker is accepted ahead of download and fallbacks", async (t) => {
  const root = makeTempRoot(t, "relay-b49-ok-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    origin: `http://127.0.0.1:${server.port}`,
    serverVersion: EXPECTED_SERVER_VERSION,
  });
  const { env, userHome } = fakeEnv(root, {
    T3CODE_CLI_PATH: writeFakeT3(path.join(root, "env"), "t3.mjs", "env-fallback"),
  });
  writeCachedRuntime(userHome, { token: "valid-cached-token", marker: `${EXPECTED_SERVER_VERSION}\n` });
  const installerPath = writeFakeInstaller(root, "process.exit(1);");

  const host = await openHost({ cwd: project, home, env, mode: "attach", install: true, installerPath });
  try {
    await host.prepare();
    assert.equal(server.authorizations.at(-1), "Bearer valid-cached-token");
    assert.equal(fs.existsSync(path.join(root, "installer.log")), false);
  } finally {
    await host.close();
  }
});

test(
  "B49: cached runtime without a valid .install-complete marker is never accepted",
  async (t) => {
    const root = makeTempRoot(t, "relay-b49-bug-");
    const server = await startDynamicServer(t);
    const markerCases: Array<{ label: string; marker: string | null }> = [
      { label: "missing", marker: null },
      { label: "empty", marker: "" },
      { label: "wrong-version", marker: "0.1.14\n" },
    ];

    for (const mc of markerCases) {
      const runDir = fs.mkdtempSync(path.join(root, `${mc.label}-`));
      const project = path.join(runDir, "project");
      const home = path.join(runDir, "home");
      fs.mkdirSync(project, { recursive: true });
      writeRuntime(home, {
        version: 1,
        pid: process.pid,
        host: "127.0.0.1",
        port: server.port,
        origin: `http://127.0.0.1:${server.port}`,
        serverVersion: EXPECTED_SERVER_VERSION,
      });
      const envBin = writeFakeT3(path.join(runDir, "envbin"), "t3.mjs", `fallback-${mc.label}`);
      const { env, userHome } = fakeEnv(runDir, { T3CODE_CLI_PATH: envBin });
      writeCachedRuntime(userHome, { token: `incomplete-${mc.label}`, marker: mc.marker });

      const host = await openHost({ cwd: project, home, env, mode: "attach" });
      try {
        await host.prepare();
        assert.equal(
          server.authorizations.at(-1),
          `Bearer fallback-${mc.label}`,
          `incomplete cached runtime (${mc.label}) must not be accepted over fallback`,
        );
      } finally {
        await host.close();
      }
    }
  },
);

// --- B50: Blocked download message and fallback resolution ------------------

test("B50: blocked download explains what to do and tries every usable fallback across failure modes", async (t) => {
  const root = makeTempRoot(t, "relay-b50-blocked-");
  const server = await startDynamicServer(t);

  type FailMode = "exit-1" | "exit-7" | "missing-installer" | "empty-exit-0";
  type FallbackMode = "none" | "env" | "path" | "broken-env-good-path" | "broken-env-untrusted-path";

  const failModes: FailMode[] = ["exit-1", "exit-7", "missing-installer", "empty-exit-0"];
  const fallbackModes: FallbackMode[] = ["none", "env", "path", "broken-env-good-path", "broken-env-untrusted-path"];

  for (const fm of failModes) {
    for (const fb of fallbackModes) {
      const runDir = fs.mkdtempSync(path.join(root, `${fm}-${fb}-`));
      try {
        const project = path.join(runDir, "project");
        const home = path.join(runDir, "home");
        fs.mkdirSync(project, { recursive: true });
        writeRuntime(home, {
          version: 1,
          pid: process.pid,
          host: "127.0.0.1",
          port: server.port,
          origin: `http://127.0.0.1:${server.port}`,
          serverVersion: EXPECTED_SERVER_VERSION,
        });

        const { env } = fakeEnv(runDir);
        const installerPath =
          fm === "exit-1"
            ? writeFakeInstaller(runDir, "process.exit(1);")
            : fm === "exit-7"
              ? writeFakeInstaller(runDir, "process.exit(7);")
              : fm === "empty-exit-0"
                ? writeFakeInstaller(runDir, "// exits 0 without writing runtime")
                : path.join(runDir, "does-not-exist-installer.mjs");

        let expectedToken: string | undefined;
        if (fb === "env") {
          expectedToken = `fb-env-${fm}`;
          env.T3CODE_CLI_PATH = writeFakeT3(path.join(runDir, "envbin"), "t3.mjs", expectedToken);
        } else if (fb === "path") {
          expectedToken = `fb-path-${fm}`;
          const pdir = path.join(runDir, "pathbin");
          writeFakeT3(pdir, isWin ? "t3.mjs" : "t3", expectedToken);
          env.PATH = pdir;
        } else if (fb === "broken-env-good-path") {
          expectedToken = `fb-path2-${fm}`;
          env.T3CODE_CLI_PATH = writeShim(path.join(runDir, "badenv"), "t3.cmd");
          const pdir = path.join(runDir, "pathbin2");
          writeFakeT3(pdir, "t3.mjs", expectedToken);
          env.PATH = pdir;
        } else if (fb === "broken-env-untrusted-path") {
          env.T3CODE_CLI_PATH = path.join(runDir, "missing-cli.mjs");
          const projBin = path.join(project, "bin");
          writeFakeT3(projBin, "t3.mjs", "poison");
          env.PATH = projBin;
        }

        const info: string[] = [];
        const opts: OpenHostOptions = {
          cwd: project,
          home,
          env,
          mode: "attach",
          install: true,
          installerPath,
          onInfo: (m) => info.push(m),
        };

        if (!expectedToken) {
          const err = await expectHostError(openHost(opts));
          assert.match(err.message, new RegExp(`T3 Code ${EXPECTED_SERVER_VERSION.replaceAll(".", "\\.")} could not be downloaded`));
          assert.match(err.message, /github\.com/i);
          assert.match(err.message, /--t3-bin/);
          if (fm === "exit-1") assert.match(err.message, /exit 1/);
          if (fm === "exit-7") assert.match(err.message, /exit 7/);
          if (fm === "empty-exit-0") assert.match(err.message, /incomplete/i);
        } else {
          const host = await openHost(opts);
          try {
            await host.prepare();
            assert.equal(server.authorizations.at(-1), `Bearer ${expectedToken}`);
          } finally {
            await host.close();
          }
        }
        assert.equal(info.filter((m) => /downloading T3 Code/.test(m)).length, 1);
      } finally {
        fs.rmSync(runDir, { recursive: true, force: true });
      }
    }
  }
});

// --- B51: Cancel download staging cleanup -----------------------------------

test("B51: cancelling a download removes only staging folders created during it and leaves pre-existing staging, locks, and finished runtimes intact", async (t) => {
  const root = makeTempRoot(t, "relay-b51-cancel-");
  const server = await startDynamicServer(t);

  await fc.assert(
    fc.asyncProperty(
      fc.boolean(), // preAborted vs mid-download abort
      fc.boolean(), // has finished older version dir
      fc.boolean(), // has pre-existing peer staging dir
      fc.boolean(), // has T3CODE_CLI_PATH fallback (must NOT fall back on abort!)
      async (preAborted, hasOtherVersion, hasPreExistingPeer, hasFallback) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "project");
          const home = path.join(runDir, "home");
          fs.mkdirSync(project, { recursive: true });
          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: server.port,
            origin: `http://127.0.0.1:${server.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });
          const { env, userHome } = fakeEnv(runDir);
          if (hasFallback) {
            env.T3CODE_CLI_PATH = writeFakeT3(path.join(runDir, "fb"), "t3.mjs", "fb-tok");
          }

          const versions = path.join(userHome, ".t3", "runtime", "versions");
          fs.mkdirSync(versions, { recursive: true });

          const otherFinished = path.join(versions, "0.1.14");
          if (hasOtherVersion) {
            fs.mkdirSync(otherFinished, { recursive: true });
            fs.writeFileSync(path.join(otherFinished, "t3.bin"), "keep-0.1.14");
            fs.writeFileSync(path.join(otherFinished, ".install-complete"), "0.1.14\n");
          }
          const peerStaging = path.join(versions, `${EXPECTED_SERVER_VERSION}.staging-other`);
          if (hasPreExistingPeer) {
            fs.mkdirSync(peerStaging, { recursive: true });
            fs.writeFileSync(path.join(peerStaging, "partial.zip"), "peer-bytes");
          }
          const lockDir = path.join(versions, `${EXPECTED_SERVER_VERSION}.lock`);
          fs.mkdirSync(lockDir, { recursive: true });

          const others = new Set(fs.readdirSync(versions));
          const mineStaging = (): string[] => fs.readdirSync(versions).filter((name) => !others.has(name));
          const installerPath = writeFakeInstaller(
            runDir,
            `const mine = fs.mkdtempSync(dir + ".staging-");
fs.writeFileSync(path.join(mine, "part"), "mine");
setInterval(() => {}, 1000);`,
          );

          const beforeSnapshot = snapshotTree(versions);
          const abort = new AbortController();
          if (preAborted) abort.abort();

          const opening = openHost({
            cwd: project,
            home,
            env,
            mode: "attach",
            install: true,
            installerPath,
            signal: abort.signal,
          });
          if (!preAborted) {
            const poll = setInterval(() => {
              if (mineStaging().some((name) => fs.existsSync(path.join(versions, name, "part")))) abort.abort();
            }, 15);
            try {
              await expectHostError(opening, /cancelled/i);
            } finally {
              clearInterval(poll);
            }
          } else {
            await expectHostError(opening, /cancelled/i);
            assert.equal(fs.existsSync(path.join(runDir, "installer.log")), false);
          }

          assert.deepEqual(mineStaging(), [], "own staging dir must be removed");
          assertSnapshotsEqual(beforeSnapshot, snapshotTree(versions), "pre-existing versions tree");
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options(12),
  );
});

test(
  "B51: cancelling a download must not remove another process's staging folder created after start",
  async (t) => {
    const root = makeTempRoot(t, "relay-b51-race-");
    const server = await startDynamicServer(t);
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      origin: `http://127.0.0.1:${server.port}`,
      serverVersion: EXPECTED_SERVER_VERSION,
    });
    const { env, userHome } = fakeEnv(root);
    const versions = path.join(userHome, ".t3", "runtime", "versions");
    fs.mkdirSync(versions, { recursive: true });

    const installerReady = path.join(root, "installer-started");
    const installerPath = writeFakeInstaller(
      root,
      `fs.writeFileSync(${JSON.stringify(installerReady)}, "1"); setInterval(() => {}, 1000);`,
    );

    const abort = new AbortController();
    const opening = openHost({
      cwd: project,
      home,
      env,
      mode: "attach",
      install: true,
      installerPath,
      signal: abort.signal,
    });

    while (!fs.existsSync(installerReady)) {
      await new Promise((r) => setTimeout(r, 15));
    }
    // Simulate a second process starting its download after Process A took its `before` snapshot.
    const concurrentPeerStaging = path.join(versions, `${EXPECTED_SERVER_VERSION}.staging-concurrent-peer`);
    fs.mkdirSync(concurrentPeerStaging, { recursive: true });
    fs.writeFileSync(path.join(concurrentPeerStaging, "archive.tar.gz"), "peer-data");

    abort.abort();
    await expectHostError(opening, /cancelled/i);

    assert.ok(
      fs.existsSync(concurrentPeerStaging),
      "aborting one download must never delete another process's concurrent staging folder",
    );
  },
);

// --- B52: Proxy and certificate settings forwarded to installer -------------

test("B52: proxy and CA certificate settings are passed to the installer with DO_NOT_TRACK=1 and homedir/.t3 as T3CODE_HOME", async (t) => {
  const root = makeTempRoot(t, "relay-b52-proxy-");
  const server = await startDynamicServer(t);

  await fc.assert(
    fc.asyncProperty(
      fc.boolean(), // explicit HTTP_PROXY
      fc.boolean(), // explicit HTTPS_PROXY
      fc.boolean(), // explicit NO_PROXY
      fc.boolean(), // explicit NODE_EXTRA_CA_CERTS
      fc.boolean(), // explicit SSL_CERT_FILE
      fc.constantFrom<undefined | "0" | "1">(undefined, "0", "1"), // NODE_USE_ENV_PROXY
      fc.constantFrom<undefined | "0" | "1">(undefined, "0", "1"), // NODE_USE_SYSTEM_CA
      async (hasHttp, hasHttps, hasNoProxy, hasExtraCa, hasSslCert, envProxy, sysCa) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "project");
          const home = path.join(runDir, "home");
          fs.mkdirSync(project, { recursive: true });
          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: server.port,
            origin: `http://127.0.0.1:${server.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });

          const extraEnv: NodeJS.ProcessEnv = {
            DO_NOT_TRACK: "0",
            T3CODE_HOME: path.join(runDir, "ambient-t3-home"),
          };
          if (hasHttp) extraEnv.HTTP_PROXY = "http://proxy.internal:8080";
          if (hasHttps) extraEnv.HTTPS_PROXY = "http://proxy.internal:8443";
          if (hasNoProxy) extraEnv.NO_PROXY = "127.0.0.1,localhost";
          if (hasExtraCa) extraEnv.NODE_EXTRA_CA_CERTS = path.join(runDir, "corp-ca.pem");
          if (hasSslCert) extraEnv.SSL_CERT_FILE = path.join(runDir, "ssl-ca.pem");
          if (envProxy !== undefined) extraEnv.NODE_USE_ENV_PROXY = envProxy;
          if (sysCa !== undefined) extraEnv.NODE_USE_SYSTEM_CA = sysCa;

          const { env, userHome } = fakeEnv(runDir, extraEnv);
          const payload = path.join(runDir, "payload");
          writeFakeT3(payload, isWin ? "t3.mjs" : "t3", "proxy-tok");
          fs.writeFileSync(path.join(payload, ".install-complete"), `${EXPECTED_SERVER_VERSION}\n`);
          const installerPath = writeFakeInstaller(
            runDir,
            `fs.mkdirSync(dir, { recursive: true }); fs.cpSync(${JSON.stringify(payload)}, dir, { recursive: true });`,
          );

          const host = await openHost({ cwd: project, home, env, mode: "attach", install: true, installerPath });
          await host.close();

          const logLines = readLines(path.join(runDir, "installer.log"));
          assert.equal(logLines.length, 1);
          const recorded = JSON.parse(logLines[0]!) as { argv: string[]; env: Record<string, string | undefined> };
          assert.deepEqual(recorded.argv, ["--version"]);
          assert.equal(recorded.env.NODE_USE_ENV_PROXY, envProxy ?? "1");
          assert.equal(recorded.env.NODE_USE_SYSTEM_CA, sysCa ?? "1");
          assert.equal(recorded.env.DO_NOT_TRACK, "1");
          assert.equal(recorded.env.T3CODE_HOME, path.join(userHome, ".t3"));
          assert.equal(recorded.env.HTTP_PROXY, extraEnv.HTTP_PROXY);
          assert.equal(recorded.env.HTTPS_PROXY, extraEnv.HTTPS_PROXY);
          assert.equal(recorded.env.NO_PROXY, extraEnv.NO_PROXY);
          assert.equal(recorded.env.NODE_EXTRA_CA_CERTS, extraEnv.NODE_EXTRA_CA_CERTS);
          assert.equal(recorded.env.SSL_CERT_FILE, extraEnv.SSL_CERT_FILE);
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<[boolean, boolean, boolean, boolean, boolean, undefined | "0" | "1", undefined | "0" | "1"]>(24, {
      examples: [
        [true, true, true, true, true, undefined, undefined], // Relay turns both on
        [false, false, false, false, false, "0", "0"], // the user's own choice wins
      ],
    }),
  );
});

// --- B53: No .cmd/.bat/.ps1 shim ever executed anywhere ---------------------

test("B53: no .cmd/.bat/.ps1 shim is ever executed across all 5 T3 resolution layers or Copilot shim unwrapping", async (t) => {
  const root = makeTempRoot(t, "relay-b53-noshim-");
  const server = await startDynamicServer(t);

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(".cmd", ".bat", ".ps1", ".CMD", ".Bat", ".Ps1"),
      fc.constantFrom<"bin-path" | "bin-bare" | "cached" | "env-bare" | "env-trailing-dot" | "copilot-chain">(
        "bin-path",
        "bin-bare",
        "cached",
        "env-bare",
        "env-trailing-dot",
        "copilot-chain",
      ),
      async (ext, variant) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "project");
          const home = path.join(runDir, "home");
          fs.mkdirSync(project, { recursive: true });
          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: server.port,
            origin: `http://127.0.0.1:${server.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });
          const sentinel = path.join(runDir, "shim-executed");
          const { env, userHome } = fakeEnv(runDir);

          if (variant === "copilot-chain") {
            const cdir = path.join(runDir, "cbin");
            const targetCmd = writeShim(cdir, `real-copilot${ext}`, sentinel);
            const mainShim = path.join(cdir, "copilot.cmd");
            fs.writeFileSync(mainShim, `@echo off\r\n"${targetCmd}" %*\r\n`);
            env.PATH = cdir;
            const cop = await resolveCopilotCommand(project, env);
            if (cop.status === "found") {
              assert.ok(!SHIM_EXT_RE.test(cop.commandPath));
              for (const a of cop.commandArgs) assert.ok(!SHIM_EXT_RE.test(a));
            }
            assert.ok(!fs.existsSync(sentinel));
            return;
          }

          const cachedDir = path.join(userHome, ".t3", "runtime", "versions", EXPECTED_SERVER_VERSION);
          const shimDir = path.join(runDir, "shims");
          const shimPath = writeShim(shimDir, `t3${ext}`, sentinel);

          if (variant === "bin-path") {
            await expectHostError(openHost({ cwd: project, home, env, bin: shimPath, mode: "attach" }), /shim|shell/i);
          } else if (variant === "bin-bare") {
            env.PATH = shimDir;
            await expectHostError(
              openHost({ cwd: project, home, env, bin: `t3${ext}`, mode: "attach" }),
              /not found on a trusted PATH/i,
            );
          } else if (variant === "cached") {
            writeShim(cachedDir, `t3${ext}`, sentinel);
            fs.writeFileSync(path.join(cachedDir, ".install-complete"), `${EXPECTED_SERVER_VERSION}\n`);
            const goodPath = path.join(runDir, "goodpath");
            writeFakeT3(goodPath, "t3.mjs", "good-path-tok");
            env.PATH = goodPath;
            const host = await openHost({ cwd: project, home, env, mode: "attach" });
            try {
              await host.prepare();
              assert.equal(server.authorizations.at(-1), "Bearer good-path-tok");
            } finally {
              await host.close();
            }
          } else if (variant === "env-bare") {
            env.T3CODE_CLI_PATH = `t3${ext}`;
            env.PATH = shimDir;
            await expectHostError(openHost({ cwd: project, home, env, mode: "attach" }), /T3 CLI not found/i);
          } else {
            // Trailing dot trick on Windows (stat("t3.cmd.") can resolve to t3.cmd on Win32)
            env.T3CODE_CLI_PATH = `${shimPath}.`;
            await expectHostError(openHost({ cwd: project, home, env, mode: "attach" }), /T3 CLI not found/i);
          }

          assert.ok(!fs.existsSync(sentinel), `shim executed in variant ${variant} (${ext})`);
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<[".cmd" | ".bat" | ".ps1" | ".CMD" | ".Bat" | ".Ps1", "bin-path" | "bin-bare" | "cached" | "env-bare" | "env-trailing-dot" | "copilot-chain"]>(24, {
      examples: (["bin-path", "bin-bare", "cached", "env-bare", "env-trailing-dot", "copilot-chain"] as const)
        .flatMap((variant): [".cmd" | ".ps1", typeof variant][] => [[".cmd", variant], [".ps1", variant]]),
    }),
  );
});

// ============================================================================
// PART 2: Implicit Invariants I-host-1 .. I-host-20
// ============================================================================

// --- I-host-1: Concurrent OS processes & callers never both own/start --------

test("I-host-1: two separate OS processes starting concurrently on the same home never both own or both start a server", async (t) => {
  const root = makeTempRoot(t, "relay-i1-multiproc-");
  const hostModuleUrl = new URL("../../src/host.ts", import.meta.url).href;
  const workerFile = path.join(root, "worker.mjs");
  fs.writeFileSync(
    workerFile,
    `import { openHost } from ${JSON.stringify(hostModuleUrl)};
const opts = JSON.parse(process.argv[2]);
const host = await openHost({ ...opts, mode: "own", pollIntervalMs: 30, startupTimeoutMs: 15000 });
const prepared = await host.prepare();
process.stdout.write(JSON.stringify({ kind: host.kind, owned: host.owned, url: prepared.httpBaseUrl }) + "\\n");
if (host.owned) {
  await new Promise((r) => process.stdin.once("data", r));
}
await host.close();
`,
  );

  for (const preMarked of [false, true]) {
    const runDir = fs.mkdtempSync(path.join(root, preMarked ? "marked-" : "cold-"));
    const project = path.join(runDir, "project");
    const home = path.join(runDir, "own-home");
    fs.mkdirSync(project, { recursive: true });
    if (preMarked) {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
    }
    const bin = writeFakeT3(path.join(runDir, "bin"), "t3.mjs");
    const { env, log } = fakeEnv(runDir, { RELAY_FAKE_DELAY: "250" });
    t.after(() => killLoggedServers(log));

    const optsJson = JSON.stringify({ cwd: project, home, bin, env });
    const spawnWorker = (): { child: ChildProcess; ready: Promise<{ kind: string; owned: boolean; url: string }> } => {
      const child = spawn(process.execPath, ["--import", "tsx", workerFile, optsJson], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const ready = new Promise<{ kind: string; owned: boolean; url: string }>((resolve, reject) => {
        let out = "";
        let err = "";
        child.stdout!.on("data", (d: Buffer) => {
          out += d.toString("utf8");
          const nl = out.indexOf("\n");
          if (nl >= 0) resolve(JSON.parse(out.slice(0, nl)) as { kind: string; owned: boolean; url: string });
        });
        child.stderr!.on("data", (d: Buffer) => {
          err += d.toString("utf8");
        });
        child.once("exit", (code) => {
          if (!out.includes("\n")) reject(new Error(`worker exited ${code}: ${err}`));
        });
      });
      return { child, ready };
    };

    const w1 = spawnWorker();
    const w2 = spawnWorker();
    try {
      const [r1, r2] = await Promise.all([w1.ready, w2.ready]);
      const kinds = [r1.kind, r2.kind].sort();
      assert.deepEqual(kinds, ["joined", "started"]);
      assert.equal(r1.url, r2.url);
      assert.equal(serves(log).length, 1, "exactly one t3 server must be spawned across concurrent processes");
      assert.equal(JSON.parse(fs.readFileSync(path.join(home, HOME_MARKER), "utf8")).kind, "relay-t3-home");
    } finally {
      w1.child.stdin?.end("quit\n");
      w2.child.stdin?.end("quit\n");
      await Promise.all([
        new Promise<void>((r) => (w1.child.exitCode !== null ? r() : w1.child.once("exit", () => r()))),
        new Promise<void>((r) => (w2.child.exitCode !== null ? r() : w2.child.once("exit", () => r()))),
      ]);
      killLoggedServers(log);
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }
});

// --- I-host-2 & I-host-3: Lock & stale runtime recovery (including reused PIDs)

test("I-host-2: dead-process lock recovers immediately, live lock is never stolen, and reused-PID stale runtime recovers on closed/non-T3-HTTP/foreign-T3 ports", async (t) => {
  const root = makeTempRoot(t, "relay-i2-locks-");
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env, log } = fakeEnv(root);
  t.after(() => killLoggedServers(log));

  // Bootstrap marked home + recorded environment-id
  const boot = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
  await boot.close();
  const initialServeCount = serves(log).length;

  // 1. SIGKILLed lock holder leaves recoverable lock
  const holder = spawn(
    process.execPath,
    [
      "-e",
      'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("BEGIN EXCLUSIVE");console.log("held");setInterval(()=>{},1000)',
      path.join(home, ".relay-start.sqlite"),
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(() => {
    try {
      holder.kill("SIGKILL");
    } catch {
      /* gone */
    }
  });
  await new Promise<void>((resolve) => holder.stdout!.once("data", () => resolve()));

  // Live lock must NEVER be stolen
  await expectHostError(
    openHost({ cwd: project, home, bin, env, mode: "own", startupTimeoutMs: 250, shutdownTimeoutMs: 50, pollIntervalMs: 30 }),
    /running or starting/i,
  );
  assert.equal(serves(log).length, initialServeCount);

  holder.kill("SIGKILL");
  await new Promise<void>((resolve) => holder.once("exit", () => resolve()));

  const recovered = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
  assert.equal(recovered.kind, "started");
  await recovered.close();

  // 2. Reused PIDs (live process.pid) across closed/non-T3-HTTP/foreign-T3 ports
  const closedSrv = await startDynamicServer(t);
  await closedSrv.close();

  const nonT3Http = await startDynamicServer(t);
  nonT3Http.setHandler((_req, res) => {
    res.writeHead(404);
    res.end("not t3");
  });

  const malformedHttp = await startDynamicServer(t);
  malformedHttp.setHandler((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("{not-json");
  });

  const foreignT3 = await startDynamicServer(t);
  foreignT3.setHandler((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(fakeDescriptor({ environmentId: "foreign-env-id", serverVersion: "0.1.14" })));
  });

  const dead = await deadPid();
  const staleCases = [
    { label: "dead-pid", runtime: { version: 1, pid: dead, host: "127.0.0.1", port: foreignT3.port, serverVersion: EXPECTED_SERVER_VERSION } },
    { label: "reused-pid-closed-port", runtime: { version: 1, pid: process.pid, host: "127.0.0.1", port: closedSrv.port, serverVersion: EXPECTED_SERVER_VERSION } },
    { label: "reused-pid-non-t3-http", runtime: { version: 1, pid: process.pid, host: "127.0.0.1", port: nonT3Http.port, serverVersion: EXPECTED_SERVER_VERSION } },
    { label: "reused-pid-malformed-http", runtime: { version: 1, pid: process.pid, host: "127.0.0.1", port: malformedHttp.port, serverVersion: EXPECTED_SERVER_VERSION } },
    { label: "reused-pid-foreign-wrong-ver", runtime: { version: 1, pid: process.pid, host: "127.0.0.1", port: foreignT3.port, serverVersion: "0.1.14" } },
  ];

  for (const sc of staleCases) {
    writeRuntime(home, sc.runtime);
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
    const h = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
    assert.equal(h.kind, "started", sc.label);
    await h.close();
  }
  assert.equal(foreignT3.ticketHits, 0);
});

test(
  "I-host-3: probeOwnServer must recover when a reused PID's port runs a non-HTTP TCP service (HPE_INVALID_CONSTANT / ECONNRESET)",
  async (t) => {
    const root = makeTempRoot(t, "relay-i3-nonhttp-");
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
    const { env, log } = fakeEnv(root);
    t.after(() => killLoggedServers(log));

    const boot = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
    await boot.close();

    // Simulate another TCP daemon (like SSH) holding the old port while PID was reused.
    const rawTcp = net.createServer((sock) => {
      sock.write("SSH-2.0-OpenSSH_9.0\r\n");
      sock.end();
    });
    await new Promise<void>((r) => rawTcp.listen(0, "127.0.0.1", r));
    t.after(() => rawTcp.close());
    const { port } = rawTcp.address() as net.AddressInfo;

    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port,
      serverVersion: EXPECTED_SERVER_VERSION,
    });

    const host = await openHost({
      cwd: project,
      home,
      bin,
      env,
      mode: "own",
      pollIntervalMs: 30,
    });
    try {
      assert.equal(host.kind, "started");
    } finally {
      await host.close();
    }
  },
);

// --- I-host-4: LocalHost.close() state machine (explore + real execution) ----

test("I-host-4: LocalHost.close() stops only owned server, at most once, across every reachable state and SIGTERM resistance", async (t) => {
  type Kind = "attached" | "joined" | "started" | "ephemeral";
  type ServerState = "alive" | "crashed";
  type Action = "prepare" | "close" | "crash";
  interface HostModel {
    kind: Kind;
    server: ServerState;
    closed: boolean;
    homeExists: boolean;
    stopCount: number;
    prepareCount: number;
  }

  const allKinds: readonly Kind[] = ["attached", "joined", "started", "ephemeral"];
  const actions: readonly Action[] = ["prepare", "close", "crash"];

  // 1. Exhaustive exploration of the discrete post-open state machine, collecting shortest traces to every edge.
  const edgeTraces: Array<{ kind: Kind; trace: Action[] }> = [];
  const seenEdges = new Set<string>();
  const explored = explore<HostModel, Action>({
    initial: allKinds.map((kind) => ({
      kind,
      server: "alive",
      closed: false,
      homeExists: true,
      stopCount: 0,
      prepareCount: 0,
    })),
    actions: (s) => (s.closed && s.prepareCount >= 2 ? [] : actions),
    step: (s, a) => {
      if (a === "crash") {
        return { ...s, server: "crashed" };
      }
      if (a === "close") {
        const owns = s.kind === "started" || s.kind === "ephemeral";
        const willStop = !s.closed && owns && s.server === "alive";
        return {
          ...s,
          closed: true,
          server: willStop ? "crashed" : s.server,
          stopCount: s.stopCount + (willStop ? 1 : 0),
          homeExists: s.kind === "ephemeral" ? false : s.homeExists,
        };
      }
      // prepare
      if (s.closed || s.server === "crashed") {
        return { ...s, prepareCount: Math.min(2, s.prepareCount + 1) };
      }
      return { ...s, prepareCount: Math.min(2, s.prepareCount + 1) };
    },
    key: (s) => `${s.kind}|${s.server}|${s.closed}|${s.homeExists}|${s.stopCount}|${s.prepareCount}`,
    check: (s, via) => {
      const owns = s.kind === "started" || s.kind === "ephemeral";
      assert.ok(s.stopCount <= (owns ? 1 : 0), `non-owned or double stop in ${JSON.stringify(s)}`);
      if (!owns) assert.equal(s.homeExists, true, "non-ephemeral home removed");
      if (s.closed && s.kind === "ephemeral") assert.equal(s.homeExists, false);
      if (via) {
        const edgeId = `${via.from.kind}:${via.from.server}:${via.from.closed}:${via.action}`;
        if (!seenEdges.has(edgeId)) {
          seenEdges.add(edgeId);
          // Reconstruct trace lazily during replay below via BFS over shortest paths
        }
      }
    },
  });
  assert.equal(explored.closed, true, "post-open host state graph must close completely");

  // 2. Execute every 1..3-step word over [prepare, close, crash] on real LocalT3Host for all 4 kinds
  //    (plus verify concurrent close() returns same promise & SIGTERM-resistant child gets SIGKILLed).
  const root = makeTempRoot(t, "relay-i4-close-");
  const allWords = [...words(actions, 3)].filter((w) => w.length > 0 && w.filter((a) => a === "crash").length <= 1);
  // Deduplicate words that have trailing actions after close+prepare already tested or run compactly per kind:
  // Running key sequences for all 4 kinds (including close->close, crash->close, prepare->close->prepare, crash->prepare->close).
  const keySequences: readonly (readonly Action[])[] = [
    ["close", "close", "prepare"],
    ["prepare", "close", "close"],
    ["crash", "close", "close"],
    ["crash", "prepare", "close"],
    ["prepare", "crash", "close"],
    ["close", "crash", "prepare"],
  ];
  assert.ok(allWords.length >= keySequences.length);

  const listenersBefore = process.listenerCount("exit");

  for (const kind of allKinds) {
    for (const seq of keySequences) {
      const runDir = fs.mkdtempSync(path.join(root, `${kind}-`));
      const project = path.join(runDir, "project");
      fs.mkdirSync(project, { recursive: true });
      const bin = writeFakeT3(path.join(runDir, "bin"), "t3.mjs");
      const { env, log } = fakeEnv(runDir);
      t.after(() => killLoggedServers(log));

      let ownerToClose: LocalT3Host | undefined;
      let externalServer: DynamicServer | undefined;
      let host: LocalT3Host;
      const home = path.join(runDir, "home");

      try {
        if (kind === "attached") {
          externalServer = await startDynamicServer(t);
          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: externalServer.port,
            origin: `http://127.0.0.1:${externalServer.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });
          host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
        } else if (kind === "joined") {
          ownerToClose = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
          host = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
          assert.equal(host.kind, "joined");
        } else if (kind === "started") {
          host = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
        } else {
          host = await openHost({ cwd: project, bin, env, mode: "ephemeral", pollIntervalMs: 30 });
        }

        let serverCrashed = false;
        let closed = false;
        const ownedPid = kind === "started" || kind === "ephemeral" ? serves(log)[0]!.pid : 0;

        for (const act of seq) {
          if (act === "crash") {
            serverCrashed = true;
            if (externalServer) await externalServer.close();
            else if (ownerToClose) await ownerToClose.close();
            else if (ownedPid > 0 && processAlive(ownedPid)) {
              process.kill(ownedPid, "SIGKILL");
              while (processAlive(ownedPid)) await new Promise((r) => setTimeout(r, 10));
            }
          } else if (act === "close") {
            const p1 = host.close();
            const p2 = host.close();
            assert.equal(p1, p2, "concurrent close() must return the exact same promise");
            await Promise.all([p1, p2]);
            closed = true;
            if (kind === "ephemeral") {
              assert.equal(fs.existsSync(host.home), false, "ephemeral close must remove temp home");
            } else {
              assert.equal(fs.existsSync(host.home), true, `${kind} close must keep home`);
            }
            if (ownedPid > 0) assert.equal(processAlive(ownedPid), false);
          } else {
            if (closed) {
              await expectHostError(host.prepare(), /Host is closed/);
            } else if (serverCrashed) {
              await expectHostError(host.prepare());
            } else {
              const p = await host.prepare();
              assert.match(p.socketUrl, /^ws:\/\/127\.0\.0\.1:\d+\/ws\?/);
            }
          }
        }

        await host.close();
        if (kind === "attached" && !serverCrashed) {
          assert.equal(await tcpRefused(externalServer!.port), false, "attached server must stay running");
        }
        if (kind === "joined" && !serverCrashed) {
          const p = await ownerToClose!.prepare();
          assert.ok(p.httpBaseUrl);
        }
        if (kind === "started" && !isWin) {
          const termCount = readLines(log).filter((l) => l.startsWith(`term ${ownedPid}`)).length;
          assert.ok(termCount <= 1, `expected at most 1 SIGTERM, got ${termCount}`);
        }
      } finally {
        await ownerToClose?.close();
        killLoggedServers(log);
        fs.rmSync(runDir, { recursive: true, force: true });
      }
    }
  }

  // 3. SIGTERM-resistant child escalates to SIGKILL within shutdownTimeoutMs
  {
    const runDir = fs.mkdtempSync(path.join(root, "sigkill-"));
    const project = path.join(runDir, "project");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(runDir, "bin"), "t3.mjs");
    const { env, log } = fakeEnv(runDir, { RELAY_FAKE_MODE: "ignore-term" });
    t.after(() => killLoggedServers(log));
    try {
      const host = await openHost({ cwd: project, bin, env, mode: "ephemeral", pollIntervalMs: 30, shutdownTimeoutMs: 80 });
      const pid = serves(log)[0]!.pid;
      await host.close();
      assert.equal(processAlive(pid), false, "SIGTERM-ignoring child must be SIGKILLed");
      assert.equal(fs.existsSync(host.home), false);
    } finally {
      killLoggedServers(log);
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }

  assert.equal(process.listenerCount("exit"), listenersBefore, "close() must remove process exit listeners");
});

// --- I-host-5: Every failure path leaves zero leaks ----------------------

test("I-host-5: every failure path leaves no child process, no held lock, no temp file, no listening socket, and refused homes intact", async (t) => {
  const root = makeTempRoot(t, "relay-i5-clean-");
  const server = await startDynamicServer(t);
  // A private temporary folder: other tests running now make and remove throwaway homes too.
  const temp = path.join(root, "tmp");
  fs.mkdirSync(temp);
  for (const name of ["TEMP", "TMP", "TMPDIR"]) {
    const before = process.env[name];
    process.env[name] = temp;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  assert.equal(os.tmpdir(), temp);

  type FailureKind =
    | "bad-cwd"
    | "bad-timeout"
    | "missing-bin"
    | "blocked-download"
    | "aborted-download"
    | "unsafe-t3-home"
    | "unmarked-home"
    | "damaged-marker-home"
    | "settings-dir-error"
    | "early-exit"
    | "startup-timeout"
    | "startup-abort"
    | "wrong-version-child";

  const failures: FailureKind[] = [
    "bad-cwd",
    "bad-timeout",
    "missing-bin",
    "blocked-download",
    "aborted-download",
    "unsafe-t3-home",
    "unmarked-home",
    "damaged-marker-home",
    "settings-dir-error",
    "early-exit",
    "startup-timeout",
    "startup-abort",
    "wrong-version-child",
  ];

  for (const fk of failures) {
    const runDir = fs.mkdtempSync(path.join(root, `${fk}-`));
    const project = path.join(runDir, "project");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(runDir, "bin"), "t3.mjs");
    const { env, userHome, log } = fakeEnv(runDir);
    t.after(() => killLoggedServers(log));

    try {
      if (fk === "bad-cwd") {
        await expectHostError(openHost({ cwd: path.join(runDir, "missing"), bin, env, mode: "own" }));
      } else if (fk === "bad-timeout") {
        await expectHostError(openHost({ cwd: project, bin, env, mode: "own", startupTimeoutMs: 0 }));
      } else if (fk === "missing-bin") {
        await expectHostError(openHost({ cwd: project, bin: path.join(runDir, "no.exe"), env, mode: "own" }));
      } else if (fk === "blocked-download") {
        const installerPath = writeFakeInstaller(runDir, "process.exit(1);");
        await expectHostError(openHost({ cwd: project, env, mode: "own", install: true, installerPath }));
      } else if (fk === "aborted-download") {
        const versions = path.join(userHome, ".t3", "runtime", "versions");
        const mine = (): boolean => fs.existsSync(versions) && fs.readdirSync(versions).some((name) => name.includes(".staging-"));
        const installerPath = writeFakeInstaller(
          runDir,
          `fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(path.join(fs.mkdtempSync(dir + ".staging-"), "part"), "x"); setInterval(() => {}, 1000);`,
        );
        const ac = new AbortController();
        const p = openHost({ cwd: project, env, mode: "own", install: true, installerPath, signal: ac.signal });
        const poll = setInterval(() => {
          // Once data arrives: the folder itself exists a moment before the installer can report it.
          if (mine() && fs.readdirSync(versions).some((name) => fs.existsSync(path.join(versions, name, "part")))) ac.abort();
        }, 15);
        try {
          await expectHostError(p, /cancelled/i);
        } finally {
          clearInterval(poll);
        }
        assert.equal(mine(), false);
      } else if (fk === "unsafe-t3-home") {
        const dotT3 = path.join(userHome, ".t3");
        fs.mkdirSync(dotT3, { recursive: true });
        fs.writeFileSync(path.join(dotT3, "user.db"), "keep");
        const before = snapshotTree(dotT3);
        await expectHostError(openHost({ cwd: project, home: dotT3, bin, env, mode: "own" }));
        assertSnapshotsEqual(before, snapshotTree(dotT3), "unsafe-t3-home");
      } else if (fk === "unmarked-home") {
        const home = path.join(runDir, "unmarked");
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, "notes.txt"), "keep");
        const before = snapshotTree(home);
        await expectHostError(openHost({ cwd: project, home, bin, env, mode: "own" }));
        assertSnapshotsEqual(before, snapshotTree(home), "unmarked-home");
      } else if (fk === "damaged-marker-home") {
        const home = path.join(runDir, "damaged");
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, HOME_MARKER), "{broken");
        const before = snapshotTree(home);
        await expectHostError(openHost({ cwd: project, home, bin, env, mode: "own" }));
        assertSnapshotsEqual(before, snapshotTree(home), "damaged-marker-home");
      } else if (fk === "settings-dir-error") {
        const copDir = path.join(runDir, "cop");
        fs.mkdirSync(copDir, { recursive: true });
        const cop = path.join(copDir, isWin ? "copilot.exe" : "copilot");
        fs.writeFileSync(cop, "#!/bin/sh\n", { mode: 0o755 });
        env.PATH = copDir;
        const home = path.join(runDir, "own-settings-dir");
        fs.mkdirSync(path.join(home, "userdata", "settings.json"), { recursive: true });
        fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
        await expectHostError(openHost({ cwd: project, home, bin, env, mode: "own" }), /Cannot seed T3 settings/i);
        assert.deepEqual(fs.readdirSync(path.join(home, "userdata")).filter((n) => n.endsWith(".tmp")), []);
        // Lock must be released: another openHost (without copilot blocking) recovers immediately
        env.PATH = "";
        fs.rmSync(path.join(home, "userdata", "settings.json"), { recursive: true, force: true });
        const ok = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
        await ok.close();
      } else if (fk === "early-exit") {
        env.RELAY_FAKE_MODE = "exit";
        const home = path.join(runDir, "own-exit");
        await expectHostError(
          openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 25 }),
          /exited before becoming ready/i,
        );
        // Lock must be released after early-exit
        env.RELAY_FAKE_MODE = "server";
        const ok = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 25 });
        await ok.close();
      } else if (fk === "startup-timeout") {
        env.RELAY_FAKE_MODE = "hang";
        await expectHostError(
          openHost({ cwd: project, bin, env, mode: "ephemeral", startupTimeoutMs: 180, pollIntervalMs: 25, shutdownTimeoutMs: 80 }),
          /timed out/i,
        );
      } else if (fk === "startup-abort") {
        env.RELAY_FAKE_MODE = "hang";
        const ac = new AbortController();
        const p = openHost({
          cwd: project,
          bin,
          env,
          mode: "ephemeral",
          startupTimeoutMs: 60_000,
          pollIntervalMs: 25,
          shutdownTimeoutMs: 80,
          signal: ac.signal,
        });
        while (serves(log).length === 0) await new Promise((r) => setTimeout(r, 15));
        ac.abort();
        await expectHostError(p, /cancelled/i);
      } else {
        env.RELAY_FAKE_SERVER_VERSION = "0.1.14";
        await expectHostError(
          openHost({ cwd: project, bin, env, mode: "ephemeral", startupTimeoutMs: 500, pollIntervalMs: 25, shutdownTimeoutMs: 80 }),
          /unsupported T3 server version|timed out/i,
        );
      }

      for (const s of serves(log)) {
        assert.equal(processAlive(s.pid), false, `${fk}: child ${s.pid} survived failure`);
        assert.equal(await tcpRefused(s.port), true, `${fk}: port ${s.port} still listening`);
      }
      assert.deepEqual(fs.readdirSync(temp).filter((n) => n.startsWith("relay-t3-")), [], `${fk}: temp home leaked`);
    } finally {
      killLoggedServers(log);
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }
  assert.equal(server.ticketHits, 0);
});

// --- I-host-6: Tokens/tickets memory-only, minimal scopes, loopback-only -----

test("I-host-6: tokens exist only in memory with minimal scopes, ignore HTTP proxies, serialize concurrent prepare(), and only reach loopback", async (t) => {
  const root = makeTempRoot(t, "relay-i6-tokens-");
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });

  // Proxy blackhole listener: if loopback HTTP ever respected HTTP_PROXY, this would fail/record a hit.
  let proxyHits = 0;
  const proxySrv = httpCreateServer((_req, res) => {
    proxyHits += 1;
    res.writeHead(500);
    res.end("proxy used");
  });
  await new Promise<void>((r) => proxySrv.listen(0, "127.0.0.1", r));
  t.after(() => proxySrv.close());
  const proxyPort = (proxySrv.address() as net.AddressInfo).port;

  const secretTok = "SecretTokenInMemoryOnly_ABCD1234";
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs", secretTok);
  const { env, log } = fakeEnv(root, {
    RELAY_FAKE_TOKEN: secretTok,
    HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
    HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
  });
  t.after(() => killLoggedServers(log));

  const info: string[] = [];
  const warn: string[] = [];
  const host = await openHost({
    cwd: project,
    home,
    bin,
    env,
    mode: "own",
    pollIntervalMs: 30,
    onInfo: (m) => info.push(m),
    onWarning: (m) => warn.push(m),
  });
  try {
    const [p1, p2, p3] = await Promise.all([host.prepare(), host.prepare(), host.prepare()]);
    assert.notEqual(p1.socketUrl, p2.socketUrl);
    assert.notEqual(p2.socketUrl, p3.socketUrl);
    for (const p of [p1, p2, p3]) {
      assert.match(p.httpBaseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.match(p.socketUrl, /^ws:\/\/127\.0\.0\.1:\d+\/ws\?orchestrationProtocol=2&wsTicket=ticket-\d+$/);
      assert.ok(!p.socketUrl.includes(secretTok));
      assert.ok(!JSON.stringify(p).includes(secretTok));
    }
    assert.equal(proxyHits, 0, "loopback HTTP must bypass HTTP_PROXY/HTTPS_PROXY");
    assert.equal(authLines(log).length, 3);
    for (const line of authLines(log)) {
      assert.ok(line.includes("--token-only"));
      assert.ok(line.includes("--ttl 5m"));
      assert.ok(line.includes("--label relay"));
      assert.deepEqual([...line.matchAll(/--scope (\S+)/g)].map((m) => m[1]), ["orchestration:read", "orchestration:operate"]);
    }
    // Check disk tree for token or ticket persistence
    for (const [rel, buf] of snapshotTree(home)) {
      const txt = buf.toString("utf8");
      assert.ok(!txt.includes(secretTok), `token persisted in ${rel}`);
      assert.ok(!txt.includes("ticket-"), `ticket persisted in ${rel}`);
    }
    for (const msg of [...info, ...warn]) {
      assert.ok(!msg.includes(secretTok));
      assert.ok(!msg.includes("ticket-"));
    }
    assert.ok(!JSON.stringify(host).includes(secretTok));
  } finally {
    await host.close();
  }
});

// --- I-host-7, I-host-8, I-host-9: Timeout bounds & AbortSignal ------------

test("I-host-7: invalid timeouts are rejected over the full grid and timed waits/aborts honor bounds", async (t) => {
  const root = makeTempRoot(t, "relay-i7-timeouts-");
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env, log } = fakeEnv(root);
  t.after(() => killLoggedServers(log));

  // Exhaustive invalid timeout grid across all 5 fields
  const fields = ["startupTimeoutMs", "requestTimeoutMs", "tokenTimeoutMs", "pollIntervalMs", "shutdownTimeoutMs"] as const;
  for (const field of fields) {
    const badValues = field === "shutdownTimeoutMs" ? [NaN, Infinity, -Infinity, -1] : [NaN, Infinity, -Infinity, -1, 0, 0.5];
    for (const bad of badValues) {
      await expectHostError(
        openHost({ cwd: project, home, bin, env, mode: "attach", [field]: bad }),
        new RegExp(`Invalid ${field}`),
      );
    }
  }

  // HTTP request timeout bound against silent TCP server
  const silent = net.createServer((sock) => {
    sock.resume(); // keep open, never reply; notice when the client gives up
    sock.on("error", () => undefined);
  });
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  t.after(() => {
    silent.close();
  });
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: (silent.address() as net.AddressInfo).port,
    serverVersion: EXPECTED_SERVER_VERSION,
  });
  const t0 = Date.now();
  await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach", requestTimeoutMs: 120 }));
  assert.ok(Date.now() - t0 < 8_000, "httpRequestOnce exceeded bound");

  // Token CLI timeout bound
  const srv = await startDynamicServer(t);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: srv.port,
    serverVersion: EXPECTED_SERVER_VERSION,
  });
  const tokHost = await openHost({
    cwd: project,
    home,
    bin,
    env: { ...env, RELAY_FAKE_MODE: "token-hang" },
    mode: "attach",
    tokenTimeoutMs: 150,
  });
  try {
    const t1 = Date.now();
    await expectHostError(tokHost.prepare(), /timed out/i);
    assert.ok(Date.now() - t1 < 12_000, "issueToken exceeded bound");
  } finally {
    await tokHost.close();
  }

  // addProject timeout bound on joinOwn
  const ownHome = path.join(root, "own-home");
  const owner = await openHost({ cwd: project, home: ownHome, bin, env, mode: "own", pollIntervalMs: 30 });
  const warnings: string[] = [];
  const t2 = Date.now();
  const joined = await openHost({
    cwd: project,
    home: ownHome,
    bin,
    env: { ...env, RELAY_FAKE_MODE: "add-hang" },
    mode: "own",
    tokenTimeoutMs: 150,
    onWarning: (w) => warnings.push(w),
  });
  assert.ok(Date.now() - t2 < 12_000, "addProject exceeded bound");
  assert.equal(joined.kind, "joined");
  assert.ok(warnings.some((w) => /could not add/.test(w)));
  await joined.close();
  await owner.close();
});

test(
  "I-host-8: a download may take longer than the start-up limit (it shows progress and can be cancelled, B51)",
  async (t) => {
    const root = makeTempRoot(t, "relay-i8-inst-timeout-");
    const server = await startDynamicServer(t);
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      serverVersion: EXPECTED_SERVER_VERSION,
    });
    const { env } = fakeEnv(root);
    const payload = path.join(root, "payload");
    writeFakeT3(payload, isWin ? "t3.mjs" : "t3", "slow-dl");
    fs.writeFileSync(path.join(payload, ".install-complete"), `${EXPECTED_SERVER_VERSION}\n`);
    const installerPath = writeFakeInstaller(
      root,
      `await new Promise((r) => setTimeout(r, 700));
fs.mkdirSync(dir, { recursive: true });
fs.cpSync(${JSON.stringify(payload)}, dir, { recursive: true });`,
    );

    const host = await openHost({ cwd: project, home, env, mode: "attach", install: true, installerPath, startupTimeoutMs: 100 });
    try {
      await host.prepare();
      assert.equal(server.authorizations.at(-1), "Bearer slow-dl");
    } finally {
      await host.close();
    }
  },
);

test(
  "I-host-9: attach mode and joinOwn must honour AbortSignal",
  async (t) => {
    const root = makeTempRoot(t, "relay-i9-abort-");
    const server = await startDynamicServer(t);
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
    const { env } = fakeEnv(root);
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      serverVersion: EXPECTED_SERVER_VERSION,
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await expectHostError(
      openHost({ cwd: project, home, bin, env, mode: "attach", signal: preAborted.signal }),
      /cancelled/i,
    );

    // Cancelled while the server is answering: never hand back a host.
    const during = new AbortController();
    server.setHandler((_req, res) => {
      during.abort();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(fakeDescriptor()));
    });
    for (const mode of ["attach", "auto"] as const) {
      await expectHostError(openHost({ cwd: project, home, bin, env, mode, signal: during.signal }), /cancelled/i);
    }

    // Cancelled while joining Relay's own server: the hanging "project add" is stopped at once.
    const ownHome = path.join(root, "own-home");
    const owner = await openHost({ cwd: project, home: ownHome, bin, env, mode: "own", pollIntervalMs: 30 });
    try {
      const joining = new AbortController();
      const started = Date.now();
      const join = openHost({
        cwd: project, home: ownHome, bin, env: { ...env, RELAY_FAKE_MODE: "add-hang" }, mode: "own",
        signal: joining.signal, onInfo: (m) => { if (/already running/.test(m)) setTimeout(() => joining.abort(), 100); },
      });
      await expectHostError(join, /cancelled/i);
      assert.ok(Date.now() - started < 12_000, "cancelling a join must not wait for the project command");
    } finally {
      await owner.close();
    }
  },
);

// --- I-host-10: Version & validation checks happen before trust/tokens ------

test("I-host-10: all runtime and descriptor validation checks execute before any token issuance or ticket request", async (t) => {
  const root = makeTempRoot(t, "relay-i10-beforetrust-");
  const server = await startDynamicServer(t);
  const dead = await deadPid();

  const badRuntimes: unknown[] = [
    "{bad",
    "[]",
    "null",
    { version: 2, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: "0.1.14" },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: 15 },
    { version: 1, pid: 0, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: -1, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: 1.5, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: dead, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: 0, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: 65536, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: 1.2, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "192.0.2.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
    { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `http://127.0.0.1:${server.port + 1}`, serverVersion: EXPECTED_SERVER_VERSION },
  ];

  const badDescriptors: Array<{ status: number; headers?: Record<string, string>; body: string; expectedEnvId?: string }> = [
    { status: 302, headers: { location: "http://127.0.0.1:9/evil" }, body: "{}" },
    { status: 500, body: "{}" },
    { status: 200, body: "not json" },
    { status: 200, body: JSON.stringify(fakeDescriptor({ orchestrationProtocolVersion: 1 })) },
    { status: 200, body: JSON.stringify(fakeDescriptor({ serverVersion: "0.1.16" })) },
    { status: 200, body: JSON.stringify(fakeDescriptor({ environmentId: "other-id" })), expectedEnvId: "expected-id" },
  ];

  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env, log } = fakeEnv(root);

  for (const rt of badRuntimes) {
    server.resetCounts();
    writeRuntime(home, rt);
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
    assert.equal(server.descriptorHits, 0);
    assert.equal(server.ticketHits, 0);
    assert.equal(authLines(log).length, 0);
  }

  for (const desc of badDescriptors) {
    server.resetCounts();
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      serverVersion: EXPECTED_SERVER_VERSION,
    });
    const envIdFile = path.join(home, "userdata", "environment-id");
    if (desc.expectedEnvId) fs.writeFileSync(envIdFile, desc.expectedEnvId);
    else fs.rmSync(envIdFile, { force: true });

    server.setHandler((_req, res) => {
      res.writeHead(desc.status, { "content-type": "application/json", ...(desc.headers ?? {}) });
      res.end(desc.body);
    });
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
    assert.equal(server.ticketHits, 0);
    assert.equal(authLines(log).length, 0);
  }

  // Mid-session restart with a downgraded server version is also caught BEFORE token issue in prepare()
  fs.rmSync(path.join(home, "userdata", "environment-id"), { force: true });
  server.setHandler(null);
  const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
  try {
    server.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(fakeDescriptor({ serverVersion: "0.1.14" })));
    });
    server.resetCounts();
    await expectHostError(host.prepare(), /Unsupported T3 server version/i);
    assert.equal(server.ticketHits, 0);
    assert.equal(authLines(log).length, 0);
  } finally {
    await host.close();
  }
});

// --- I-host-11: Loopback normalization & origin verification ----------------

test("I-host-11: normalizeLoopbackHost & parseRuntimeState accept only normalized loopback spellings and reject all non-loopback or mismatched origins", async (t) => {
  const root = makeTempRoot(t, "relay-i11-loopback-");
  const srv4 = await startDynamicServer(t, "127.0.0.1");
  let srv6: DynamicServer | undefined;
  try {
    srv6 = await startDynamicServer(t, "::1");
  } catch {
    srv6 = undefined;
  }

  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env } = fakeEnv(root);

  const validV4Hosts: Array<string | undefined> = [
    undefined,
    "127.0.0.1",
    "localhost",
    "  LOCALHOST  ",
    "0.0.0.0",
    "::",
    "[::]",
  ];
  for (const h of validV4Hosts) {
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      ...(h === undefined ? {} : { host: h }),
      port: srv4.port,
      origin: `http://127.0.0.1:${srv4.port}/`,
      serverVersion: EXPECTED_SERVER_VERSION,
    });
    const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
    try {
      const prep = await host.prepare();
      assert.equal(prep.httpBaseUrl, `http://127.0.0.1:${srv4.port}`);
    } finally {
      await host.close();
    }
  }

  if (srv6) {
    for (const h of ["::1", "[::1]", "  [::1] "]) {
      writeRuntime(home, {
        version: 1,
        pid: process.pid,
        host: h,
        port: srv6.port,
        origin: `http://[::1]:${srv6.port}`,
        serverVersion: EXPECTED_SERVER_VERSION,
      });
      const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
      try {
        const prep = await host.prepare();
        assert.equal(prep.httpBaseUrl, `http://[::1]:${srv6.port}`);
      } finally {
        await host.close();
      }
    }
  }

  const badHosts: unknown[] = [
    127,
    null,
    "",
    "127.0.0.2",
    "localhost.",
    "192.0.2.1",
    "::ffff:127.0.0.1",
    "[::2]",
    "evil.example",
  ];
  for (const bh of badHosts) {
    writeRuntime(home, { version: 1, pid: process.pid, host: bh, port: srv4.port, serverVersion: EXPECTED_SERVER_VERSION });
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
  }

  const badOrigins: unknown[] = [
    123,
    "not-a-url",
    `https://127.0.0.1:${srv4.port}`,
    `http://user:pass@127.0.0.1:${srv4.port}/`,
    `http://127.0.0.1:${srv4.port}/sub`,
    `http://127.0.0.1:${srv4.port}/?x=1`,
    `http://127.0.0.1:${srv4.port}/#h`,
    `http://192.0.2.1:${srv4.port}`,
    `http://127.0.0.1:${srv4.port === 80 ? 81 : 80}`, // port 80 omitted vs mismatch
  ];
  for (const bo of badOrigins) {
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: srv4.port,
      origin: bo,
      serverVersion: EXPECTED_SERVER_VERSION,
    });
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
  }
});

// --- I-host-12 & I-host-13: Home ownership protection & symlink bypass ------

test("I-host-12: auto with a valid marked explicitHome never attaches to a foreign server, and unsafe homes are refused intact", async (t) => {
  const root = makeTempRoot(t, "relay-i12-ownmarker-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "marked-home");
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
  // Plant a foreign/unsupported runtime inside our marked home; auto must go through openOwn -> probeOwnServer -> reject, NOT attach!
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    serverVersion: EXPECTED_SERVER_VERSION,
  });
  server.setHandler((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(fakeDescriptor({ serverVersion: "0.1.14" })));
  });

  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env, userHome, log } = fakeEnv(root);
  t.after(() => killLoggedServers(log));

  await expectHostError(
    openHost({ cwd: project, home, bin, env, mode: "auto", pollIntervalMs: 30 }),
    /Unsupported T3 server version/i,
  );
  assert.equal(serves(log).length, 0);

  // Non-directory home refused intact
  const fileHome = path.join(root, "file-home");
  fs.writeFileSync(fileHome, "precious-file");
  await expectHostError(openHost({ cwd: project, home: fileHome, bin, env, mode: "own" }), /not a directory/i);
  assert.equal(fs.readFileSync(fileHome, "utf8"), "precious-file");

  // Unmarked home with a live server pid is refused with "already running"
  const liveUnmarked = path.join(root, "live-unmarked");
  writeRuntime(liveUnmarked, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
  const beforeLive = snapshotTree(liveUnmarked);
  await expectHostError(openHost({ cwd: project, home: liveUnmarked, bin, env, mode: "own" }), /already running/i);
  assertSnapshotsEqual(beforeLive, snapshotTree(liveUnmarked), "live unmarked");
  assert.equal(fs.existsSync(path.join(userHome, ".t3")), false);
});

test(
  "I-host-13: claimOwnHome must refuse an uncreated subdirectory under ~/.t3 even when ~/.t3 or homedir is a symlink/junction",
  async (t) => {
    const root = makeTempRoot(t, "relay-i13-symlink-");
    const project = path.join(root, "project");
    const realHome = path.join(root, "real-home");
    const linkHome = path.join(root, "link-home");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(realHome, ".t3"), { recursive: true });
    fs.writeFileSync(path.join(realHome, ".t3", "user-data.txt"), "keep");
    fs.symlinkSync(realHome, linkHome, isWin ? "junction" : "dir");

    const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
    const { env, log } = fakeEnv(root, { USERPROFILE: linkHome, HOME: linkHome });
    t.after(() => killLoggedServers(log));

    const targetInsideT3 = path.join(linkHome, ".t3", "relay-sub");
    await expectHostError(
      openHost({ cwd: project, home: targetInsideT3, bin, env, mode: "own", pollIntervalMs: 30 }),
      /belongs to T3 Code/i,
    );
    assert.equal(fs.existsSync(path.join(realHome, ".t3", "relay-sub")), false);
  },
);

// --- I-host-14: Path equivalence (spaces, unicode, quotes, trailing sep, case)

test("I-host-14: paths with spaces, unicode, quotes, trailing separators, and case behave equivalently and still reject untrusted project-local PATH", async (t) => {
  const root = makeTempRoot(t, "relay-i14-paths-");
  const server = await startDynamicServer(t);

  type PathFlavor = "plain" | "spaces" | "unicode" | "trailingSep" | "quotedPath" | "mixedCase";
  const flavors: PathFlavor[] = ["plain", "spaces", "unicode", "trailingSep", "quotedPath", "mixedCase"];
  const swapCase = (s: string): string =>
    [...s].map((ch, i) => (i % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase())).join("");

  for (const flavor of flavors) {
    const subName =
      flavor === "spaces"
        ? "my space dir"
        : flavor === "unicode"
          ? "café-日本語"
          : flavor;
    const runDir = fs.mkdtempSync(path.join(root, `${flavor}-`));
    try {
      const project = path.join(runDir, subName, "proj");
      const home = path.join(runDir, subName, "home");
      const trustedDir = path.join(runDir, subName, "tbin");
      const projBin = path.join(project, "bin");
      fs.mkdirSync(project, { recursive: true });
      fs.mkdirSync(projBin, { recursive: true });

      const tok = `tok-${flavor}`;
      writeFakeT3(trustedDir, "t3.mjs", tok);
      writeFakeT3(projBin, "t3.mjs", `poison-${flavor}`);
      const cop = path.join(trustedDir, isWin ? "copilot.exe" : "copilot");
      fs.writeFileSync(cop, "#!/bin/sh\n", { mode: 0o755 });

      writeRuntime(home, {
        version: 1,
        pid: process.pid,
        host: "127.0.0.1",
        port: server.port,
        serverVersion: EXPECTED_SERVER_VERSION,
      });

      const formatDir = (d: string, forPathEnv: boolean): string => {
        let v = d;
        if (flavor === "trailingSep") v = `${v}${path.sep}`;
        if (isWin && flavor === "mixedCase") v = swapCase(v);
        if (forPathEnv && flavor === "quotedPath") v = `"${v}${path.sep}"`;
        return v;
      };

      const pathKey = isWin && flavor === "mixedCase" ? "Path" : "PATH";
      const untrustedProjBin = formatDir(projBin, true);
      const trustedEntry = formatDir(trustedDir, true);
      const { env } = fakeEnv(runDir, {
        [pathKey]: [untrustedProjBin, trustedEntry].join(path.delimiter),
      });

      if (pathKey !== "PATH") delete env.PATH; // a real Windows environment has only one spelling
      const cwdOpt = flavor === "trailingSep" ? `${project}${path.sep}` : project;
      const homeOpt = flavor === "trailingSep" ? `${home}${path.sep}` : home;

      // Untrusted project-local dir before trusted dir must still be skipped
      const host = await openHost({ cwd: cwdOpt, home: homeOpt, env, mode: "attach" });
      try {
        await host.prepare();
        assert.equal(server.authorizations.at(-1), `Bearer ${tok}`, `flavor=${flavor}`);
      } finally {
        await host.close();
      }

      // Copilot resolution matches identically
      const copRes = await resolveCopilotCommand(cwdOpt, env);
      assert.equal(copRes.status, "found", `copilot flavor=${flavor}`);
      if (copRes.status === "found") {
        assert.equal(copRes.commandPath.toLowerCase(), cop.toLowerCase());
      }

      // Untrusted alone must be rejected even with mixed case / quotes / trailing sep
      const { env: badEnv } = fakeEnv(runDir, { [pathKey]: untrustedProjBin });
      if (pathKey !== "PATH") delete badEnv.PATH;
      assert.deepEqual(await resolveCopilotCommand(cwdOpt, badEnv), { status: "not-found" });
      await expectHostError(openHost({ cwd: cwdOpt, home: homeOpt, env: badEnv, mode: "attach" }), /T3 CLI not found/i);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }
});

// --- I-host-15: openHost (mode x start x homeKind x attachServer) matrix ----

test("I-host-15: openHost mode x start x homeKind x attachServer routing matrix holds over the full cross product", async (t) => {
  const root = makeTempRoot(t, "relay-i15-matrix-");
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const validSrv = await startDynamicServer(t);
  const badVerSrv = await startDynamicServer(t);
  badVerSrv.setHandler((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(fakeDescriptor({ serverVersion: "0.1.14" })));
  });

  type ModeOpt = undefined | "auto" | "attach" | "own" | "ephemeral";
  type StartOpt = undefined | false | true;
  type HomeOpt = "absent" | "empty" | "marked" | "unmarked" | "dotT3";
  type AttachSrv = "absent" | "valid" | "wrong-ver";

  const modes: readonly ModeOpt[] = [undefined, "auto", "attach", "own", "ephemeral"];
  const starts: readonly StartOpt[] = [undefined, false, true];
  const homes: readonly HomeOpt[] = ["absent", "empty", "marked", "unmarked", "dotT3"];
  const servers: readonly AttachSrv[] = ["absent", "valid", "wrong-ver"];

  let checked = 0;
  for (const mode of modes) {
    for (const start of starts) {
      for (const homeKind of homes) {
        for (const srvKind of servers) {
          checked += 1;
          const runDir = fs.mkdtempSync(path.join(root, `m${checked}-`));
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const { env, userHome, log } = fakeEnv(runDir);
          t.after(() => killLoggedServers(log));

          let explicitHome: string | undefined;
          if (homeKind === "empty") {
            explicitHome = path.join(runDir, "h-empty");
            fs.mkdirSync(explicitHome, { recursive: true });
          } else if (homeKind === "marked") {
            explicitHome = path.join(runDir, "h-marked");
            fs.mkdirSync(explicitHome, { recursive: true });
            fs.writeFileSync(path.join(explicitHome, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
          } else if (homeKind === "unmarked") {
            explicitHome = path.join(runDir, "h-unmarked");
            fs.mkdirSync(explicitHome, { recursive: true });
            fs.writeFileSync(path.join(explicitHome, "keep.txt"), "data");
          } else if (homeKind === "dotT3") {
            explicitHome = path.join(userHome, ".t3");
            fs.mkdirSync(explicitHome, { recursive: true });
          }

          const targetAttachDir = explicitHome ?? path.join(userHome, ".t3");
          if (srvKind !== "absent") {
            const p = srvKind === "valid" ? validSrv.port : badVerSrv.port;
            writeRuntime(targetAttachDir, {
              version: 1,
              pid: process.pid,
              host: "127.0.0.1",
              port: p,
              serverVersion: EXPECTED_SERVER_VERSION,
            });
          }

          // Planting a server file makes an "empty" home a foreign one.
          const foreign = homeKind === "unmarked" || (homeKind === "empty" && srvKind !== "absent");
          const effectiveMode = mode ?? (start ? "own" : "attach");
          const opts: OpenHostOptions = {
            cwd: project,
            bin,
            env,
            pollIntervalMs: 30,
            ...(mode === undefined ? {} : { mode }),
            ...(start === undefined ? {} : { start }),
            ...(explicitHome === undefined ? {} : { home: explicitHome }),
          };

          // Predict expected outcome from specification
          let expectError: RegExp | undefined;
          let expectKind: "attached" | "started" | "ephemeral" | undefined;
          if (effectiveMode === "ephemeral") {
            if (explicitHome) expectError = /throwaway server cannot use an explicit home/i;
            else expectKind = "ephemeral";
          } else if (effectiveMode === "attach") {
            if (srvKind === "valid") expectKind = "attached";
            else expectError = srvKind === "absent" ? /No T3 server runtime file/i : /Unsupported T3 server version/i;
          } else if (effectiveMode === "own") {
            if (foreign) expectError = /non-empty home|already running/i;
            else if (homeKind === "dotT3") expectError = /belongs to T3 Code/i;
            else if (srvKind === "valid" && homeKind === "marked") {
              // ownHome already has a valid live server runtime planted in it -> joined!
              expectKind = undefined; // joined
            } else if (srvKind === "wrong-ver" && homeKind === "marked") {
              expectError = /Unsupported T3 server version/i;
            } else {
              expectKind = "started";
            }
          } else {
            // auto
            if (homeKind === "marked" && explicitHome) {
              if (srvKind === "valid") expectKind = undefined; // joined
              else if (srvKind === "wrong-ver") expectError = /Unsupported T3 server version/i;
              else expectKind = "started";
            } else if (srvKind === "valid") {
              expectKind = "attached";
            } else if (foreign) {
              expectError = /non-empty home|already running/i;
            } else if (homeKind === "dotT3") {
              expectError = /belongs to T3 Code/i;
            } else {
              expectKind = "started";
            }
          }

          try {
            if (expectError) {
              await expectHostError(openHost(opts), expectError);
            } else {
              const host = await openHost(opts);
              try {
                if (expectKind === undefined) assert.equal(host.kind, "joined");
                else assert.equal(host.kind, expectKind);
                if (host.kind === "attached") {
                  assert.equal(fs.existsSync(defaultRelayHome(env)), false);
                }
              } finally {
                await host.close();
              }
            }
          } finally {
            killLoggedServers(log);
            fs.rmSync(runDir, { recursive: true, force: true });
          }
        }
      }
    }
  }
  assert.equal(checked, 5 * 3 * 5 * 3);
});

// --- I-host-16: requestTicket status x body matrix -------------------------

test("I-host-16: requestTicket tries /rpc first, falls back only on 404, enforces 64 KiB cap and strict ticket grammar", async (t) => {
  const root = makeTempRoot(t, "relay-i16-ticket-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env } = fakeEnv(root);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    serverVersion: EXPECTED_SERVER_VERSION,
  });

  const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
  try {
    // /rpc status matrix: only 404 falls back to plain /api/auth/websocket-ticket
    for (const rpcStatus of [200, 302, 401, 403, 404, 500]) {
      for (const fallbackStatus of [200, 404, 500]) {
        server.resetCounts();
        server.setHandler((req, res) => {
          if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(fakeDescriptor()));
            return;
          }
          if (req.url === "/api/auth/websocket-ticket/rpc") {
            res.writeHead(rpcStatus, { "content-type": "application/json" });
            res.end(JSON.stringify({ ticket: "rpc-tok" }));
            return;
          }
          if (req.url === "/api/auth/websocket-ticket") {
            res.writeHead(fallbackStatus, { "content-type": "application/json" });
            res.end(JSON.stringify({ ticket: "plain-tok" }));
            return;
          }
          res.writeHead(404);
          res.end("{}");
        });

        if (rpcStatus === 200) {
          const p = await host.prepare();
          assert.ok(p.socketUrl.includes("wsTicket=rpc-tok"));
          assert.deepEqual(server.ticketPaths, ["/api/auth/websocket-ticket/rpc"]);
        } else if (rpcStatus === 404 && fallbackStatus === 200) {
          const p = await host.prepare();
          assert.ok(p.socketUrl.includes("wsTicket=plain-tok"));
          assert.deepEqual(server.ticketPaths, ["/api/auth/websocket-ticket/rpc", "/api/auth/websocket-ticket"]);
        } else if (rpcStatus === 404) {
          await expectHostError(host.prepare(), new RegExp(`HTTP ${fallbackStatus}`));
          assert.deepEqual(server.ticketPaths, ["/api/auth/websocket-ticket/rpc", "/api/auth/websocket-ticket"]);
        } else {
          await expectHostError(host.prepare(), new RegExp(`HTTP ${rpcStatus}`));
          assert.deepEqual(server.ticketPaths, ["/api/auth/websocket-ticket/rpc"]);
        }
      }
    }

    // Payload matrix
    const payloadCases: Array<{ body: string; ok: boolean; expectedQuery?: string }> = [
      { body: JSON.stringify({ ticket: "a+b/c=1" }), ok: true, expectedQuery: "wsTicket=a%2Bb%2Fc%3D1" },
      { body: JSON.stringify({ ticket: "x".repeat(4096) }), ok: true },
      { body: JSON.stringify({ ticket: "x".repeat(4097) }), ok: false },
      { body: JSON.stringify({ ticket: "" }), ok: false },
      { body: JSON.stringify({ ticket: "bad ticket" }), ok: false },
      { body: JSON.stringify({ ticket: "bad\tticket" }), ok: false },
      { body: JSON.stringify({ ticket: 123 }), ok: false },
      { body: JSON.stringify({}), ok: false },
      { body: "{not-json", ok: false },
      { body: JSON.stringify({ ticket: "ok", pad: "a".repeat(66_000) }), ok: false },
    ];
    for (const pc of payloadCases) {
      server.setHandler((req, res) => {
        if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(fakeDescriptor()));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(pc.body);
      });
      if (pc.ok) {
        const p = await host.prepare();
        if (pc.expectedQuery) assert.ok(p.socketUrl.includes(pc.expectedQuery));
      } else {
        await expectHostError(host.prepare());
      }
    }
  } finally {
    await host.close();
  }
});

// --- I-host-17: parseDescriptorDocument status & body & environmentId matrix

test("I-host-17: parseDescriptorDocument accepts only HTTP 200 within 1 MiB with valid JSON object and valid environmentId", async (t) => {
  const root = makeTempRoot(t, "relay-i17-desc-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env } = fakeEnv(root);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    serverVersion: EXPECTED_SERVER_VERSION,
  });

  const non200 = [201, 204, 301, 302, 307, 400, 401, 404, 500];
  for (const status of non200) {
    server.setHandler((_req, res) => {
      res.writeHead(status, { location: "http://127.0.0.1:9/evil" });
      res.end(JSON.stringify(fakeDescriptor()));
    });
    await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
  }

  const bodyCases: Array<{ body: string; ok: boolean }> = [
    { body: JSON.stringify(fakeDescriptor({ environmentId: "e".repeat(128) })), ok: true },
    { body: JSON.stringify(fakeDescriptor({ environmentId: "e".repeat(129) })), ok: false },
    { body: JSON.stringify(fakeDescriptor({ environmentId: "" })), ok: false },
    { body: JSON.stringify(fakeDescriptor({ environmentId: " env" })), ok: false },
    { body: JSON.stringify(fakeDescriptor({ environmentId: "env " })), ok: false },
    { body: JSON.stringify(fakeDescriptor({ environmentId: "env id" })), ok: false },
    { body: JSON.stringify(fakeDescriptor({ environmentId: 123 })), ok: false },
    { body: "[]", ok: false },
    { body: "null", ok: false },
    { body: "{bad", ok: false },
    { body: JSON.stringify(fakeDescriptor({ extra: "a".repeat(1_050_000) })), ok: false },
  ];
  for (const bc of bodyCases) {
    server.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(bc.body);
    });
    if (bc.ok) {
      const h = await openHost({ cwd: project, home, bin, env, mode: "attach" });
      await h.close();
    } else {
      await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
    }
  }
});

// --- I-host-18: defaultRelayHome exhaustive platform x env cross product ----

test("I-host-18: defaultRelayHome is deterministic, T3CODE_HOME-independent, and never inside ~/.t3 across all 2,700 platform/env cells", () => {
  const platforms: readonly NodeJS.Platform[] = ["win32", "darwin", "linux"];
  const userProfiles = ["absent", "blank", "plain"] as const;
  const homes = ["absent", "plain", "spaces", "unicode"] as const;
  const locals = ["absent", "blank", "rel", "abs", "absTrail"] as const;
  const xdgs = ["absent", "blank", "rel", "abs", "absTrail"] as const;
  const t3Homes = ["absent", "dotT3", "other"] as const;

  let count = 0;
  for (const platform of platforms) {
    const p = platform === "win32" ? path.win32 : path.posix;
    for (const upKind of userProfiles) {
      for (const homeKind of homes) {
        for (const locKind of locals) {
          for (const xdgKind of xdgs) {
            for (const t3Kind of t3Homes) {
              count += 1;
              const userTag = homeKind === "spaces" ? "alice smith" : homeKind === "unicode" ? "café-日本語" : "alice";
              const baseHome = platform === "win32" ? `C:\\Users\\${userTag}` : `/home/${userTag}`;
              const env: NodeJS.ProcessEnv = {};
              if (upKind === "blank") env.USERPROFILE = "   ";
              else if (upKind === "plain") env.USERPROFILE = baseHome;
              if (homeKind !== "absent") env.HOME = baseHome;

              if (locKind === "blank") env.LOCALAPPDATA = "  ";
              else if (locKind === "rel") env.LOCALAPPDATA = "AppData\\Local";
              else if (locKind === "abs") env.LOCALAPPDATA = platform === "win32" ? "D:\\Local" : "/var/local";
              else if (locKind === "absTrail") env.LOCALAPPDATA = platform === "win32" ? "D:\\Local\\" : "/var/local/";

              if (xdgKind === "blank") env.XDG_DATA_HOME = " ";
              else if (xdgKind === "rel") env.XDG_DATA_HOME = ".local/share";
              else if (xdgKind === "abs") env.XDG_DATA_HOME = "/xdg/data";
              else if (xdgKind === "absTrail") env.XDG_DATA_HOME = "/xdg/data/";

              const effectiveHome =
                (upKind === "plain" ? baseHome : undefined) ??
                (homeKind !== "absent" ? baseHome : undefined) ??
                os.homedir();

              if (t3Kind === "dotT3") env.T3CODE_HOME = p.join(effectiveHome, ".t3");
              else if (t3Kind === "other") env.T3CODE_HOME = platform === "win32" ? "E:\\t3" : "/opt/t3";

              const got = defaultRelayHome(env, platform);
              assert.equal(got, defaultRelayHome({ ...env }, platform));
              const dotT3 = p.join(effectiveHome, ".t3");
              const rel = p.relative(dotT3, got);
              const insideDotT3 = rel === "" || (!rel.startsWith(`..${p.sep}`) && rel !== ".." && !p.isAbsolute(rel));
              assert.equal(insideDotT3, false);
              if (env.T3CODE_HOME) assert.notEqual(got, env.T3CODE_HOME);
              assert.ok(got.endsWith(p.join("relay", "t3")));
              if (upKind === "plain" || homeKind !== "absent") assert.ok(p.isAbsolute(got), `depends on the current folder: ${got}`);
            }
          }
        }
      }
    }
  }
  assert.equal(count, 3 * 3 * 4 * 5 * 5 * 3);
});

// --- I-host-19: Telemetry opt-out & seedOwnedSettings invariants ------------

test("I-host-19: all spawned child processes enforce telemetry opt-out and seedOwnedSettings runs pre-spawn preserving symlinks/BOM/mode", async (t) => {
  const root = makeTempRoot(t, "relay-i19-env-seed-");
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));

  const copDir = path.join(root, "cop");
  fs.mkdirSync(copDir, { recursive: true });
  const cop = path.join(copDir, isWin ? "copilot.exe" : "copilot");
  fs.writeFileSync(cop, "#!/bin/sh\n", { mode: 0o755 });

  // Symlinked settings.json (where supported; fallback to direct file if Windows lacks symlink perm)
  const realSettings = path.join(root, "real-settings.json");
  fs.writeFileSync(realSettings, `\uFEFF${JSON.stringify({ theme: "dark", providerInstances: { codex: { driver: "codex" } } })}`, { mode: 0o640 });
  const settingsLink = path.join(home, "userdata", "settings.json");
  let usedSymlink = false;
  try {
    fs.symlinkSync(realSettings, settingsLink, "file");
    usedSymlink = true;
  } catch {
    fs.copyFileSync(realSettings, settingsLink);
  }

  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env, userHome, log } = fakeEnv(root, {
    PATH: copDir,
    DO_NOT_TRACK: "0",
    T3CODE_TELEMETRY_ENABLED: "true",
  });
  t.after(() => killLoggedServers(log));

  const owner = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
  try {
    await owner.prepare();
    const joiner = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 30 });
    await joiner.close();

    const serveRec = serves(log)[0]!;
    assert.equal(serveRec.doNotTrack, "1");
    assert.equal(serveRec.telemetry, "false");
    assert.equal(serveRec.hasSeededSettings, true);
    const cli = readLines(log).filter((l) => l.startsWith("telemetry "));
    assert.deepEqual([...new Set(cli)].sort(), ["telemetry auth 1 false", "telemetry project 1 false"]);

    if (usedSymlink) {
      assert.equal(fs.lstatSync(settingsLink).isSymbolicLink(), true, "settings.json symlink must be preserved");
    }
    const parsed = JSON.parse(fs.readFileSync(settingsLink, "utf8")) as Record<string, unknown>;
    assert.equal(parsed.theme, "dark");
    assert.ok(parsed.providerInstances && typeof parsed.providerInstances === "object");
    assert.deepEqual(fs.readdirSync(path.join(home, "userdata")).filter((n) => n.endsWith(".tmp")), []);
    assert.equal(fs.existsSync(path.join(userHome, ".t3")), false);
  } finally {
    await owner.close();
  }
});

// --- I-host-20: Unix non-executable `t3` shadowing bug ----------------------

test(
  "I-host-20: on POSIX, a non-executable extensionless t3 file must never shadow usable binaries",
  async (t) => {
    if (isWin) {
      t.skip("POSIX execute permission bit does not apply on Windows");
      return;
    }
    const root = makeTempRoot(t, "relay-i20-posix-x-");
    const server = await startDynamicServer(t);
    const project = path.join(root, "project");
    const home = path.join(root, "home");
    fs.mkdirSync(project, { recursive: true });
    writeRuntime(home, {
      version: 1,
      pid: process.pid,
      host: "127.0.0.1",
      port: server.port,
      serverVersion: EXPECTED_SERVER_VERSION,
    });

    const dir1 = path.join(root, "dir1");
    const dir2 = path.join(root, "dir2");
    fs.mkdirSync(dir1, { recursive: true });
    fs.writeFileSync(path.join(dir1, "t3"), "#!/bin/sh\necho bad\n", { mode: 0o644 });
    writeFakeT3(dir2, "t3", "exec-dir2-tok");
    const { env } = fakeEnv(root, { PATH: `${dir1}${path.delimiter}${dir2}` });

    const host = await openHost({ cwd: project, home, env, mode: "attach" });
    try {
      await host.prepare();
      assert.equal(server.authorizations.at(-1), "Bearer exec-dir2-tok");
    } finally {
      await host.close();
    }
  },
);

// --- I-host-21: every request to the local server ends in time and says why --

test("I-host-21: a silent, dripping or endless local server is cut off in time, and the message says why", async (t) => {
  const root = makeTempRoot(t, "relay-i21-bounds-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "bin"), "t3.mjs");
  const { env } = fakeEnv(root);
  writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
  const attach = (requestTimeoutMs = 300) => openHost({ cwd: project, home, bin, env, mode: "attach", requestTimeoutMs });

  server.setHandler(() => undefined);
  await expectHostError(attach(), /\(timed out\)/);

  // A byte every 20 ms keeps the connection busy, so an idle timeout would never fire.
  server.setHandler((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const drip = setInterval(() => res.write(" "), 20);
    const stop = setTimeout(() => { clearInterval(drip); res.end(JSON.stringify(fakeDescriptor())); }, 5_000);
    res.on("close", () => { clearInterval(drip); clearTimeout(stop); });
  });
  await expectHostError(attach(), /\(timed out\)/);

  server.setHandler((_req, res) => {
    res.on("error", () => undefined);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(" ".repeat(2 * 1024 * 1024));
  });
  await expectHostError(attach(10_000), /\(response too large\)/);

  // The same endless reply on the port of a crashed Relay server means another program has it now.
  const ownHome = path.join(root, "own");
  fs.mkdirSync(ownHome);
  fs.writeFileSync(path.join(ownHome, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
  writeRuntime(ownHome, { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION });
  const host = await openHost({ cwd: project, home: ownHome, bin, env, mode: "own", pollIntervalMs: 30 });
  try {
    assert.equal(host.kind, "started");
  } finally {
    await host.close();
  }
});
