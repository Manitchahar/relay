// Property tests for src/host.ts (B19-B24).
// All homes, PATHs, and environments are temporary fakes; real user data and downloads are never touched.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer as httpCreateServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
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
  type OpenHostOptions,
} from "../../src/host.ts";
import { fc, options } from "./support.ts";

const FAKE_SCRIPT = [
  'import http from "node:http";',
  'import fs from "node:fs";',
  'import path from "node:path";',
  "const args = process.argv.slice(2);",
  'const logFile = process.env.RELAY_FAKE_LOG || "";',
  'function log(line) { if (logFile) { try { fs.appendFileSync(logFile, line + "\\n"); } catch {} } }',
  'const mode = process.env.RELAY_FAKE_MODE || "server";',
  'const token = process.env.RELAY_FAKE_TOKEN || "fake-token-token";',
  'if (args[0] === "auth") {',
  '  log("auth " + args.join(" "));',
  '  if (mode === "token-fail") {',
  '    const secret = process.env.RELAY_FAKE_SECRET || "fake-secret";',
  '    const outSecret = process.env.RELAY_FAKE_STDOUT_SECRET || secret;',
  '    process.stdout.write(outSecret + "\\n");',
  '    process.stderr.write("Bearer " + secret + " issuing failed " + (process.env.RELAY_FAKE_EXTRA || "") + "\\n");',
  "    process.exit(3);",
  "  }",
  '  process.stdout.write(token + "\\n");',
  '} else if (args[0] === "project") {',
  '  log("project " + args.slice(1).join(" "));',
  "} else {",
  '  const baseIdx = args.indexOf("--base-dir");',
  '  const base = baseIdx >= 0 ? args[baseIdx + 1] : "";',
  '  const portIdx = args.indexOf("--port");',
  "  const wantPort = portIdx >= 0 ? Number(args[portIdx + 1]) : 0;",
  '  log(JSON.stringify({ event: "serve", args, base, port: wantPort, pid: process.pid, hasSeededSettings: fs.existsSync(path.join(base, "userdata", "settings.json")) }));',
  '  process.on("SIGTERM", function () { log("term " + process.pid); process.exit(0); });',
  '  process.on("SIGINT", function () { log("int " + process.pid); process.exit(0); });',
  '  if (mode === "exit") {',
  '    const secret = process.env.RELAY_FAKE_SECRET || "fake-secret";',
  '    process.stdout.write("stdout-secret:" + (process.env.RELAY_FAKE_STDOUT_SECRET || secret) + "\\n");',
  '    process.stderr.write("Bearer " + secret + " wsTicket=" + secret + " boom\\n");',
  "    process.exit(7);",
  "  } else {",
  "    let ticketNo = 0;",
  '    const idFile = path.join(base, "userdata", "environment-id");',
  "    fs.mkdirSync(path.dirname(idFile), { recursive: true });",
  '    if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, "11111111-2222-3333-4444-555555555555");',
  '    const descriptor = { environmentId: "11111111-2222-3333-4444-555555555555", label: "Fake", platform: { os: "windows", arch: "x64" }, serverVersion: "0.1.15", orchestrationProtocolVersion: 2, databaseMigration: 1, alwaysOn: false, capabilities: {} };',
  "    const server = http.createServer(function (req, res) {",
  '      if (req.method === "GET" && req.url === "/.well-known/t3/environment") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(descriptor)); return; }',
  '      if (req.method === "POST" && req.url && req.url.indexOf("/api/auth/websocket-ticket") === 0) {',
  '        if ((req.headers.authorization || "") !== ("Bearer " + token)) { res.writeHead(401); res.end("{}"); return; }',
  '        ticketNo += 1; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ticket: "ticket-" + ticketNo })); return;',
  "      }",
  '      res.writeHead(404); res.end("{}");',
  "    });",
  '    server.listen(wantPort, "127.0.0.1", function () {',
  "      const actual = server.address().port;",
  '      const runtime = { version: 1, pid: process.pid, host: "127.0.0.1", port: actual, origin: "http://127.0.0.1:" + actual, serverVersion: "0.1.15" };',
  '      const dir = path.join(base, "userdata");',
  "      fs.mkdirSync(dir, { recursive: true });",
  '      fs.writeFileSync(path.join(dir, "server-runtime.json"), JSON.stringify(runtime));',
  "    });",
  "  }",
  "}",
  "",
].join("\n");

function fakeDescriptor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environmentId: "11111111-2222-3333-4444-555555555555",
    label: "Fake",
    platform: { os: "windows", arch: "x64" },
    serverVersion: EXPECTED_SERVER_VERSION,
    orchestrationProtocolVersion: EXPECTED_ORCHESTRATION_PROTOCOL,
    databaseMigration: 1,
    alwaysOn: false,
    capabilities: {},
    ...overrides,
  };
}

function makeTempRoot(t: { after: (fn: () => void) => void }, prefix = "relay-host-prop-"): string {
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
): { env: NodeJS.ProcessEnv; userHome: string; log: string } {
  const userHome = path.join(root, "user-home");
  const localAppData = path.join(root, "local-app-data");
  const xdgData = path.join(root, "xdg-data");
  fs.mkdirSync(userHome, { recursive: true });
  const log = path.join(root, "fake.log");
  const env: NodeJS.ProcessEnv = {
    ...(process.platform === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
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
  return { env, userHome, log };
}

function writeFakeT3(dir: string, name = "t3.mjs", token = "fake-token-token"): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const content = token === "fake-token-token" ? FAKE_SCRIPT : FAKE_SCRIPT.split("fake-token-token").join(token);
  fs.writeFileSync(file, content);
  return file;
}

function writeRuntime(home: string, data: unknown): void {
  const dir = path.join(home, "userdata");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "server-runtime.json"),
    typeof data === "string" ? data : JSON.stringify(data),
  );
}

function readLines(log: string): string[] {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean);
}

interface ServeLog { base: string; port: number; pid: number; hasSeededSettings?: boolean }
function serves(log: string): ServeLog[] {
  return readLines(log)
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as ServeLog);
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
  setHandler: (
    handler: ((req: IncomingMessage, res: ServerResponse) => void) | null,
  ) => void;
  resetCounts: () => void;
  close: () => Promise<void>;
}

async function startDynamicServer(
  t: { after: (fn: () => void | Promise<void>) => void },
): Promise<DynamicServer> {
  let customHandler: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  const state = { authorizations: [] as string[], descriptorHits: 0, ticketNo: 0 };
  const server: Server = httpCreateServer((req, res) => {
    if (req.url?.startsWith("/api/auth/websocket-ticket")) {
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
    server.listen(0, "127.0.0.1", resolve);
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
    setHandler: (h) => {
      customHandler = h;
    },
    resetCounts: () => {
      state.authorizations.length = 0;
      state.descriptorHits = 0;
      state.ticketNo = 0;
    },
    close,
  };
}

function swapCase(input: string, mask: number): string {
  return [...input]
    .map((ch, i) => ((mask >> (i % 16)) & 1 ? ch.toUpperCase() : ch.toLowerCase()))
    .join("");
}

function snapshotTree(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  if (!fs.existsSync(dir)) return out;
  const st = fs.statSync(dir);
  if (!st.isDirectory()) {
    out.set(".", fs.readFileSync(dir));
    return out;
  }
  const walk = (cur: string, relBase: string): void => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else out.set(rel, fs.readFileSync(full));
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

const isWin = process.platform === "win32";
const SHIM_EXT_RE = /\.(?:cmd|bat|ps1)$/i;

// --- B19: Never spawn .cmd/.bat/.ps1 shims on Windows or POSIX ----------------

test("B19: resolveCopilotCommand never yields .cmd/.bat/.ps1 across PATH layouts, case, and shim targets", async (t) => {
  const root = makeTempRoot(t, "relay-b19-copilot-");
  const stats = {
    foundDirect: 0,
    foundShimScript: 0,
    foundShimNative: 0,
    unresolvableShim: 0,
    notFound: 0,
    mixedCaseWin: 0,
  };

  type DirMode =
    | "empty"
    | "direct-exe"
    | "direct-script"
    | "shim-js"
    | "shim-js-native"
    | "shim-exe"
    | "shim-unresolvable"
    | "mixed";

  const dirEntryArb = fc.record({
    mode: fc.constantFrom<DirMode>(
      "empty",
      "direct-exe",
      "direct-script",
      "shim-js",
      "shim-js-native",
      "shim-exe",
      "shim-unresolvable",
      "mixed",
    ),
    scriptExt: fc.constantFrom(".mjs", ".js", ".cjs"),
    shimExt: fc.constantFrom<".cmd" | ".bat">(".cmd", ".bat"),
    caseMask: fc.integer({ min: 0, max: 65535 }),
    quotePath: fc.boolean(),
    trailingSlash: fc.boolean(),
    dp0Style: fc.constantFrom("%dp0%", "%~dp0%", "%~dp0", "abs"),
    execBitOnBin: fc.boolean(),
  });
  type DirSpec = {
    mode: DirMode; scriptExt: ".mjs" | ".js" | ".cjs"; shimExt: ".cmd" | ".bat"; caseMask: number;
    quotePath: boolean; trailingSlash: boolean; dp0Style: "%dp0%" | "%~dp0%" | "%~dp0" | "abs"; execBitOnBin: boolean;
  };
  const dirSpec = (mode: DirMode): DirSpec => ({
    mode, scriptExt: ".js", shimExt: ".cmd", caseMask: 0,
    quotePath: false, trailingSlash: false, dp0Style: "%dp0%", execBitOnBin: true,
  });

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<"normal" | "empty" | "unresolvable" | "shim-js" | "shim-js-native">(
        "normal",
        "normal",
        "empty",
        "unresolvable",
        "shim-js",
        "shim-js-native",
      ),
      fc.array(dirEntryArb, { minLength: 1, maxLength: 3 }),
      fc.boolean(),
      async (runKind, dirSpecs, useLowerPathKey) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const pathEntries: string[] = [];

          // Independent oracle tracking what resolveCopilotCommand should select.
          let oracleStatus: "found" | "unresolvable-shim" | "not-found" | null = null;
          let oracleCommandPath = "";
          let oracleCommandArgs: string[] = [];
          let oracleSource = "";

          for (let i = 0; i < dirSpecs.length; i += 1) {
            const spec = dirSpecs[i]!;
            const dir = path.join(runDir, `bin-${i}`);
            fs.mkdirSync(dir, { recursive: true });
            let entry = spec.trailingSlash ? `${dir}${path.sep}` : dir;
            if (spec.quotePath) entry = `"${entry}"`;
            pathEntries.push(entry);
            if (runKind === "empty" || (runKind === "normal" && spec.mode === "empty")) {
              fs.writeFileSync(path.join(dir, "other-tool.exe"), "decoy");
              continue;
            }
            const effectiveMode: DirMode =
              runKind === "unresolvable"
                ? (isWin ? "shim-unresolvable" : "empty")
                : runKind === "shim-js" || runKind === "shim-js-native"
                  ? runKind
                  : spec.mode;

            const nameCase = (base: string, ext: string): string => {
              if (!isWin) return `${base}${ext}`;
              stats.mixedCaseWin += 1;
              return `${swapCase(base, spec.caseMask)}${swapCase(ext, spec.caseMask >> 4)}`;
            };

            const createShim = (
              ext: ".cmd" | ".bat",
              kind: "unresolvable-missing" | "unresolvable-empty" | "unresolvable-large" | "js" | "js-native" | "exe",
            ): { file: string; resolved?: { cmd: string; args: string[] } } => {
              const shimFile = path.join(dir, nameCase("copilot", ext));
              if (kind === "unresolvable-empty") {
                fs.writeFileSync(shimFile, "@echo off\r\n");
                return { file: shimFile };
              }
              if (kind === "unresolvable-large") {
                fs.writeFileSync(shimFile, "REM ".padEnd(66 * 1024, "x"));
                return { file: shimFile };
              }
              if (kind === "unresolvable-missing") {
                fs.writeFileSync(shimFile, `@ECHO off\r\n"%dp0%\\missing-${ext.slice(1)}.exe" %*\r\n`);
                return { file: shimFile };
              }
              if (kind === "exe") {
                const target = path.join(dir, "targets", `real-copilot-${ext.slice(1)}${isWin ? swapCase(".exe", spec.caseMask) : ".exe"}`);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, "exe");
                const ref = spec.dp0Style === "abs" ? target : `${spec.dp0Style}\\targets\\${path.basename(target)}`;
                fs.writeFileSync(shimFile, `@ECHO off\r\n"${ref}" %*\r\n`);
                return { file: shimFile, resolved: { cmd: target, args: ["--acp"] } };
              }
              const pkgDir = path.join(dir, `pkg-${ext.slice(1)}`, "node_modules", "@github", "copilot");
              fs.mkdirSync(pkgDir, { recursive: true });
              const loader = path.join(pkgDir, isWin ? swapCase("npm-loader.js", spec.caseMask) : "npm-loader.js");
              fs.writeFileSync(loader, "// loader\n");
              const ref =
                spec.dp0Style === "abs"
                  ? loader
                  : `${spec.dp0Style}\\pkg-${ext.slice(1)}\\node_modules\\@github\\copilot\\${path.basename(loader)}`;
              fs.writeFileSync(shimFile, `@ECHO off\r\n"%dp0%\\NODE.EXE" "${ref}" %*\r\n`);
              if (kind === "js-native") {
                const nativeBin = path.join(
                  pkgDir,
                  "node_modules",
                  "@github",
                  `copilot-${process.platform}-${process.arch}`,
                  isWin ? "copilot.exe" : "copilot",
                );
                fs.mkdirSync(path.dirname(nativeBin), { recursive: true });
                fs.writeFileSync(nativeBin, "native");
                return { file: shimFile, resolved: { cmd: nativeBin, args: ["--acp"] } };
              }
              return { file: shimFile, resolved: { cmd: process.execPath, args: [loader, "--acp"] } };
            };

            let winExeFile: string | undefined;
            if (isWin && (effectiveMode === "direct-exe" || effectiveMode === "mixed")) {
              winExeFile = path.join(dir, nameCase("copilot", ".exe"));
              fs.writeFileSync(winExeFile, "exe");
            }
            let posixBinFile: string | undefined;
            if (!isWin && (effectiveMode === "direct-exe" || effectiveMode === "mixed")) {
              posixBinFile = path.join(dir, "copilot");
              fs.writeFileSync(posixBinFile, "#!/bin/sh\n");
              fs.chmodSync(posixBinFile, spec.execBitOnBin ? 0o755 : 0o644);
            }
            const scripts: { ext: string; file: string }[] = [];
            if (effectiveMode === "direct-script" || (!isWin && (effectiveMode === "shim-js" || effectiveMode === "shim-js-native"))) {
              const f = path.join(dir, nameCase("copilot", spec.scriptExt));
              fs.writeFileSync(f, "// script\n");
              scripts.push({ ext: spec.scriptExt, file: f });
            }

            let cmdShim: { file: string; resolved?: { cmd: string; args: string[] } } | null = null;
            let batShim: { file: string; resolved?: { cmd: string; args: string[] } } | null = null;
            if (effectiveMode === "shim-js" || effectiveMode === "shim-js-native" || effectiveMode === "shim-exe" || effectiveMode === "shim-unresolvable" || effectiveMode === "mixed") {
              const shimKind =
                effectiveMode === "shim-js"
                  ? "js"
                  : effectiveMode === "shim-js-native"
                    ? "js-native"
                    : effectiveMode === "shim-exe"
                      ? "exe"
                      : effectiveMode === "shim-unresolvable"
                        ? (spec.caseMask % 3 === 0 ? "unresolvable-empty" : spec.caseMask % 3 === 1 ? "unresolvable-large" : "unresolvable-missing")
                        : "unresolvable-missing";
              if (spec.shimExt === ".cmd" || effectiveMode === "mixed") cmdShim = createShim(".cmd", shimKind);
              if (spec.shimExt === ".bat" || effectiveMode === "mixed") batShim = createShim(".bat", shimKind);
            }

            if (oracleStatus !== "found") {
              if (isWin) {
                if (winExeFile) {
                  oracleStatus = "found";
                  oracleCommandPath = path.join(dir, "copilot.exe");
                  oracleCommandArgs = ["--acp"];
                  oracleSource = oracleCommandPath;
                } else if (scripts.length > 0) {
                  const firstScript = scripts[0]!;
                  oracleStatus = "found";
                  oracleCommandPath = process.execPath;
                  oracleCommandArgs = [path.join(dir, `copilot${firstScript.ext}`), "--acp"];
                  oracleSource = path.join(dir, `copilot${firstScript.ext}`);
                } else {
                  for (const [ext, shim] of [
                    [".cmd", cmdShim],
                    [".bat", batShim],
                  ] as const) {
                    if (!shim) continue;
                    const expectedShim = path.join(dir, `copilot${ext}`);
                    if (shim.resolved) {
                      oracleStatus = "found";
                      oracleCommandPath = shim.resolved.cmd;
                      oracleCommandArgs = shim.resolved.args;
                      oracleSource = expectedShim;
                      break;
                    } else if (!oracleStatus) {
                      oracleStatus = "unresolvable-shim";
                      oracleSource = expectedShim;
                    }
                  }
                }
              } else {
                if (posixBinFile && spec.execBitOnBin) {
                  oracleStatus = "found";
                  oracleCommandPath = posixBinFile;
                  oracleCommandArgs = ["--acp"];
                  oracleSource = posixBinFile;
                } else if (scripts.length > 0) {
                  const firstScript = scripts[0]!;
                  oracleStatus = "found";
                  oracleCommandPath = process.execPath;
                  oracleCommandArgs = [firstScript.file, "--acp"];
                  oracleSource = firstScript.file;
                }
              }
            }
          }

          oracleStatus ??= "not-found";
          const pathVar = isWin && useLowerPathKey ? "Path" : "PATH";
          const env: NodeJS.ProcessEnv = { [pathVar]: pathEntries.join(path.delimiter) };
          const res = await resolveCopilotCommand(project, env);

          if (res.status === "found") {
            assert.ok(!SHIM_EXT_RE.test(res.commandPath), `must never yield shim commandPath: ${res.commandPath}`);
            for (const a of res.commandArgs) {
              assert.ok(!SHIM_EXT_RE.test(a), `must never yield shim arg: ${a}`);
            }
            if (SHIM_EXT_RE.test(res.source)) {
              if (res.commandPath === process.execPath) stats.foundShimScript += 1;
              else stats.foundShimNative += 1;
            } else {
              stats.foundDirect += 1;
            }
            assert.equal(oracleStatus, "found");
            assert.equal(res.commandPath.toLowerCase(), oracleCommandPath.toLowerCase());
            assert.deepEqual(
              res.commandArgs.map((a) => a.toLowerCase()),
              oracleCommandArgs.map((a) => a.toLowerCase()),
            );
            assert.equal(res.source.toLowerCase(), oracleSource.toLowerCase());
          } else if (res.status === "unresolvable-shim") {
            stats.unresolvableShim += 1;
            assert.equal(oracleStatus, "unresolvable-shim");
            assert.match(res.shimPath, /\.(?:cmd|bat)$/i);
            assert.ok(res.reason.length > 0);
          } else {
            stats.notFound += 1;
            assert.equal(oracleStatus, "not-found");
          }
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<["normal" | "empty" | "unresolvable" | "shim-js" | "shim-js-native", DirSpec[], boolean]>(50, {
      examples: [
        ["normal", [dirSpec("direct-exe")], false],
        ["empty", [dirSpec("empty")], false],
        ["shim-js", [dirSpec("shim-js")], false],
        ["shim-js-native", [dirSpec("shim-js-native")], false],
        ["unresolvable", [dirSpec("shim-unresolvable")], false],
      ],
    }),
  );

  assert.ok(stats.foundDirect > 0, "expected direct copilot hits");
  assert.ok(stats.notFound > 0, "expected not-found hits");
  if (isWin) {
    assert.ok(stats.foundShimScript > 0, "expected unwrapped .js shim hits on Windows");
    assert.ok(stats.foundShimNative > 0, "expected unwrapped native exe shim hits on Windows");
    assert.ok(stats.unresolvableShim > 0, "expected unresolvable shim hits on Windows");
    assert.ok(stats.mixedCaseWin > 0, "expected mixed-case filenames on Windows");
  }
});

test("B19: t3 resolution never spawns .cmd/.bat/.ps1 shims in bin, T3CODE_CLI_PATH, or PATH", async (t) => {
  const root = makeTempRoot(t, "relay-b19-t3-");
  const server = await startDynamicServer(t);
  const counts = { explicit: 0, envFallback: 0, pathSkip: 0 };

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<"explicit" | "envFallback" | "pathSkip">("explicit", "envFallback", "pathSkip"),
      fc.constantFrom(".cmd", ".bat", ".ps1", ".CMD", ".Bat", ".Ps1"),
      fc.integer({ min: 0, max: 3 }),
      async (scenario, ext, fallbackRoll) => {
        const hasFallback = fallbackRoll === 0; // ~25% spawn fallback token CLI, ~75% fail fast without spawn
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
          const sentinel = path.join(runDir, "shim-executed.txt");
          const shimDir = path.join(runDir, "shim-dir");
          fs.mkdirSync(shimDir, { recursive: true });
          const shimPath = path.join(shimDir, `t3${ext}`);
          fs.writeFileSync(shimPath, `@echo pwned > "${sentinel}"\r\nexit 1\r\n`);

          const fallbackDir = path.join(runDir, "good-dir");
          const token = `tok-${scenario}-${counts.explicit + counts.envFallback + counts.pathSkip}`;
          if (hasFallback) writeFakeT3(fallbackDir, "t3.mjs", token);

          const { env } = fakeEnv(runDir, { RELAY_FAKE_TOKEN: token });

          if (scenario === "explicit") {
            counts.explicit += 1;
            await expectHostError(
              openHost({ cwd: project, home, env, bin: shimPath, mode: "attach" }),
              /shim|shell/i,
            );
            assert.ok(!fs.existsSync(sentinel), "explicit shim must never execute");
            return;
          }

          if (scenario === "envFallback") {
            counts.envFallback += 1;
            env.T3CODE_CLI_PATH = shimPath;
            if (hasFallback) env.PATH = fallbackDir;
            if (!hasFallback) {
              await expectHostError(openHost({ cwd: project, home, env, mode: "attach" }), /T3 CLI not found/i);
              assert.ok(!fs.existsSync(sentinel), "T3CODE_CLI_PATH shim must never execute");
              return;
            }
            const host = await openHost({ cwd: project, home, env, mode: "attach" });
            try {
              await host.prepare();
              assert.equal(server.authorizations.at(-1), `Bearer ${token}`);
              assert.ok(!fs.existsSync(sentinel), "T3CODE_CLI_PATH shim must never execute");
            } finally {
              await host.close();
            }
            return;
          }

          counts.pathSkip += 1;
          env.PATH = hasFallback ? [shimDir, fallbackDir].join(path.delimiter) : shimDir;
          if (!hasFallback) {
            await expectHostError(openHost({ cwd: project, home, env, mode: "attach" }), /T3 CLI not found/i);
            assert.ok(!fs.existsSync(sentinel), "PATH shim must never execute");
            return;
          }
          const host = await openHost({ cwd: project, home, env, mode: "attach" });
          try {
            await host.prepare();
            assert.equal(server.authorizations.at(-1), `Bearer ${token}`);
            assert.ok(!fs.existsSync(sentinel), "PATH shim must never execute");
          } finally {
            await host.close();
          }
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<["explicit" | "envFallback" | "pathSkip", ".cmd" | ".bat" | ".ps1" | ".CMD" | ".Bat" | ".Ps1", number]>(21, {
      examples: [
        ["explicit", ".cmd", 1],
        ["envFallback", ".cmd", 1],
        ["pathSkip", ".cmd", 1],
      ],
    }),
  );

  assert.ok(counts.explicit > 0 && counts.envFallback > 0 && counts.pathSkip > 0);
});

// --- B20: Relative and project-local PATH entries are never trusted ----------

test("B20: resolveCopilotCommand ignores relative and project-local PATH entries in any order or spelling", async (t) => {
  const root = makeTempRoot(t, "relay-b20-copilot-");
  const stats = { withoutTrusted: 0, withTrusted: 0, relToProcessCwdTested: 0 };

  const plantCopilot = (dir: string): string => {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, isWin ? "copilot.exe" : "copilot");
    fs.writeFileSync(f, "fake");
    if (!isWin) fs.chmodSync(f, 0o755);
    return f;
  };

  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.integer({ min: 0, max: 65535 }),
      fc.shuffledSubarray(
        ["dot", "dotdot", "relsub", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"] as const,
        { minLength: 2, maxLength: 8 },
      ),
      fc.integer({ min: 0, max: 8 }),
      fc.boolean(),
      async (includeTrusted, caseMask, untrustedKinds, insertAt, lowerPathKey) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "My Project");
          const projectBin = path.join(project, "bin");
          const relExternalDir = path.join(runDir, "rel-external");
          plantCopilot(project);
          plantCopilot(projectBin);
          plantCopilot(relExternalDir);

          const entries: string[] = [];
          for (const k of untrustedKinds) {
            switch (k) {
              case "dot": entries.push("."); break;
              case "dotdot": entries.push("..\\x"); break;
              case "relsub": entries.push("bin"); break;
              case "relExternal": {
                const rel = path.relative(process.cwd(), relExternalDir);
                if (!path.isAbsolute(rel)) {
                  entries.push(rel);
                  stats.relToProcessCwdTested += 1;
                } else {
                  entries.push("./bin");
                }
                break;
              }
              case "cwdExact": entries.push(projectBin); break;
              case "cwdSlash": entries.push(`${projectBin}${path.sep}`); break;
              case "cwdMixed": entries.push(isWin ? swapCase(projectBin, caseMask) : `${projectBin}/`); break;
              case "cwdDotDot": entries.push(path.join(project, "sub", "..", "bin")); break;
              case "cwdQuoted": entries.push(`"${projectBin}${path.sep}"`); break;
              case "empty": entries.push(""); break;
            }
          }

          let trustedExe: string | undefined;
          if (includeTrusted) {
            const trustedDir = path.join(runDir, "trusted-bin");
            trustedExe = plantCopilot(trustedDir);
            const idx = Math.min(insertAt, entries.length);
            entries.splice(idx, 0, trustedDir);
          }

          const env: NodeJS.ProcessEnv = {
            [isWin && lowerPathKey ? "Path" : "PATH"]: entries.join(path.delimiter),
          };
          const res = await resolveCopilotCommand(project, env);
          if (!includeTrusted) {
            stats.withoutTrusted += 1;
            assert.deepEqual(res, { status: "not-found" });
          } else {
            stats.withTrusted += 1;
            assert.equal(res.status, "found");
            if (res.status === "found") {
              assert.equal(res.commandPath, trustedExe);
            }
          }
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<[boolean, number, ("dot" | "dotdot" | "relsub" | "relExternal" | "cwdExact" | "cwdSlash" | "cwdMixed" | "cwdDotDot" | "cwdQuoted" | "empty")[], number, boolean]>(50, {
      examples: [
        // Every untrusted spelling at once, with the trusted folder missing or last.
        [false, 21845, ["dot", "dotdot", "relsub", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"], 0, false],
        [true, 21845, ["dot", "dotdot", "relsub", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"], 10, false],
      ],
    }),
  );

  assert.ok(stats.withoutTrusted > 0 && stats.withTrusted > 0);
});

test("B20: openHost ignores relative and project-local PATH entries for t3", async (t) => {
  const root = makeTempRoot(t, "relay-b20-t3-");
  const server = await startDynamicServer(t);
  const stats = { refused: 0, trustedUsed: 0 };

  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 0, max: 65535 }),
      fc.shuffledSubarray(
        ["dot", "relWin", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"] as const,
        { minLength: 2, maxLength: 6 },
      ),
      async (trustedRoll, caseMask, untrustedKinds) => {
        const includeTrusted = trustedRoll === 0; // ~33% hit fast token CLI, ~67% fail fast without spawn
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        try {
          const project = path.join(runDir, "Proj Dir");
          const projectBin = path.join(project, "bin");
          const relExternalDir = path.join(runDir, "rel-ext");
          const home = path.join(runDir, "home");
          const sentinel = path.join(runDir, "untrusted-ran.txt");
          fs.mkdirSync(projectBin, { recursive: true });
          fs.mkdirSync(relExternalDir, { recursive: true });

          const poison = `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(sentinel)}, "pwned"); process.exit(1);\n`;
          fs.writeFileSync(path.join(project, "t3.mjs"), poison);
          fs.writeFileSync(path.join(projectBin, "t3.mjs"), poison);
          fs.writeFileSync(path.join(relExternalDir, "t3.mjs"), poison);

          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: server.port,
            origin: `http://127.0.0.1:${server.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });

          const entries: string[] = [];
          for (const k of untrustedKinds) {
            switch (k) {
              case "dot": entries.push("."); break;
              case "relWin": entries.push("..\\x"); break;
              case "relExternal": {
                const rel = path.relative(process.cwd(), relExternalDir);
                entries.push(path.isAbsolute(rel) ? "./bin" : rel);
                break;
              }
              case "cwdExact": entries.push(projectBin); break;
              case "cwdSlash": entries.push(`${projectBin}/`); break;
              case "cwdMixed": entries.push(isWin ? swapCase(projectBin, caseMask) : `${project}/`); break;
              case "cwdDotDot": entries.push(path.join(project, "x", "..", "bin")); break;
              case "cwdQuoted": entries.push(`"${projectBin}"`); break;
              case "empty": entries.push(""); break;
            }
          }

          const token = `trusted-token-${stats.trustedUsed}`;
          if (includeTrusted) {
            const trustedDir = path.join(runDir, "trusted");
            writeFakeT3(trustedDir, "t3.mjs", token);
            entries.push(trustedDir); // put trusted AFTER untrusted entries
          }

          const { env } = fakeEnv(runDir, { PATH: entries.join(path.delimiter), RELAY_FAKE_TOKEN: token });
          if (!includeTrusted) {
            stats.refused += 1;
            await expectHostError(openHost({ cwd: project, home, env, mode: "attach" }), /T3 CLI not found/i);
          } else {
            stats.trustedUsed += 1;
            const host = await openHost({ cwd: project, home, env, mode: "attach" });
            try {
              await host.prepare();
              assert.equal(server.authorizations.at(-1), `Bearer ${token}`);
            } finally {
              await host.close();
            }
          }
          assert.ok(!fs.existsSync(sentinel), "untrusted PATH entry must never execute");
        } finally {
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<[number, number, ("dot" | "relWin" | "relExternal" | "cwdExact" | "cwdSlash" | "cwdMixed" | "cwdDotDot" | "cwdQuoted" | "empty")[]]>(15, {
      examples: [
        [1, 21845, ["dot", "relWin", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"]],
        [0, 21845, ["dot", "relWin", "relExternal", "cwdExact", "cwdSlash", "cwdMixed", "cwdDotDot", "cwdQuoted", "empty"]],
      ],
    }),
  );

  assert.ok(stats.refused > 0 && stats.trustedUsed > 0);
});

// --- B21: Persistent default home & refusal of unsafe homes ------------------

test("B21: defaultRelayHome is stable across platforms and envs, and never uses ~/.t3 or T3CODE_HOME", () => {
  const seenPlatforms = new Set<string>();
  const userNameArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);

  fc.assert(
    fc.property(
      fc.constantFrom<NodeJS.Platform>("win32", "darwin", "linux"),
      userNameArb,
      fc.constantFrom<"userprofile" | "home" | "both">("userprofile", "home", "both"),
      fc.constantFrom<"absent" | "blank" | "relative" | "absolute">("absent", "blank", "relative", "absolute"),
      fc.constantFrom<"absent" | "blank" | "relative" | "absolute">("absent", "blank", "relative", "absolute"),
      userNameArb,
      (platform, user, homeSource, localMode, xdgMode, t3Tag) => {
        seenPlatforms.add(platform);
        const p = platform === "win32" ? path.win32 : path.posix;
        const homedir = platform === "win32" ? `C:\\Users\\${user}` : platform === "darwin" ? `/Users/${user}` : `/home/${user}`;
        const t3Home = platform === "win32" ? `D:\\t3-${t3Tag}` : `/opt/t3-${t3Tag}`;

        const env: NodeJS.ProcessEnv = { T3CODE_HOME: t3Home };
        if (homeSource === "userprofile" || homeSource === "both") env.USERPROFILE = homedir;
        if (homeSource === "home" || homeSource === "both") env.HOME = homedir;
        if (localMode === "blank") env.LOCALAPPDATA = "   ";
        else if (localMode === "relative") env.LOCALAPPDATA = "Local\\Data";
        else if (localMode === "absolute") env.LOCALAPPDATA = platform === "win32" ? `D:\\AppLocal\\${user}` : `/var/local/${user}`;

        if (xdgMode === "blank") env.XDG_DATA_HOME = " ";
        else if (xdgMode === "relative") env.XDG_DATA_HOME = ".local/share";
        else if (xdgMode === "absolute") env.XDG_DATA_HOME = `/xdg/${user}`;

        const first = defaultRelayHome(env, platform);
        const second = defaultRelayHome({ ...env }, platform);
        const withOtherT3 = defaultRelayHome({ ...env, T3CODE_HOME: p.join(homedir, ".t3") }, platform);
        assert.equal(first, second);
        assert.equal(first, withOtherT3, "T3CODE_HOME must not change defaultRelayHome");

        const dotT3 = p.join(homedir, ".t3");
        const relToT3 = p.relative(dotT3, first);
        const insideT3 = relToT3 === "" || (!relToT3.startsWith(`..${p.sep}`) && relToT3 !== ".." && !p.isAbsolute(relToT3));
        assert.equal(insideT3, false, `defaultRelayHome ${first} must not be inside ${dotT3}`);
        assert.notEqual(first, t3Home);

        const expectedBase =
          platform === "win32"
            ? (localMode === "absolute" ? env.LOCALAPPDATA! : p.join(homedir, "AppData", "Local"))
            : platform === "darwin"
              ? p.join(homedir, "Library", "Application Support")
              : (xdgMode === "absolute" ? env.XDG_DATA_HOME! : p.join(homedir, ".local", "share"));
        assert.equal(first, p.join(expectedBase, "relay", "t3"));
      },
    ),
    options<[NodeJS.Platform, string, "userprofile" | "home" | "both", "absent" | "blank" | "relative" | "absolute", "absent" | "blank" | "relative" | "absolute", string]>(150, {
      examples: [
        ["win32", "user", "both", "absent", "absent", "tag"],
        ["darwin", "user", "both", "absent", "absent", "tag"],
        ["linux", "user", "both", "absent", "absent", "tag"],
      ],
    }),
  );

  assert.deepEqual([...seenPlatforms].sort(), ["darwin", "linux", "win32"]);
});

test("B21: unmarked non-empty, non-directory, and ~/.t3 homes are refused byte-for-byte intact", async (t) => {
  const root = makeTempRoot(t, "relay-b21-refuse-");
  const dead = await deadPid();
  const counts = { unmarked: 0, insideT3: 0, nonDir: 0 };

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<"unmarked" | "insideT3" | "nonDir">("unmarked", "insideT3", "nonDir"),
      fc.stringMatching(/^[a-z0-9_-]{1,10}$/),
      fc.uint8Array({ minLength: 1, maxLength: 64 }),
      fc.boolean(),
      async (kind, fileName, payload, populateT3) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, userHome, log } = fakeEnv(runDir);
        try {
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const bin = writeFakeT3(path.join(runDir, "fakebin"));

          let home: string;
          if (kind === "unmarked") {
            counts.unmarked += 1;
            home = path.join(runDir, "unmarked");
            fs.mkdirSync(path.join(home, "nested"), { recursive: true });
            fs.writeFileSync(path.join(home, `${fileName}.dat`), payload);
            fs.writeFileSync(path.join(home, "nested", "extra.txt"), "keep");
            if (populateT3) writeRuntime(home, { version: 1, pid: dead, port: 4123 });
          } else if (kind === "insideT3") {
            counts.insideT3 += 1;
            home = populateT3 ? path.join(userHome, ".t3", "sub", fileName) : path.join(userHome, ".t3");
            if (populateT3) {
              fs.mkdirSync(home, { recursive: true });
              fs.writeFileSync(path.join(home, `${fileName}.db`), payload);
            }
          } else {
            counts.nonDir += 1;
            home = path.join(runDir, `file-${fileName}`);
            fs.writeFileSync(home, payload);
          }

          const before = snapshotTree(home);
          const existedBefore = fs.existsSync(home);

          await expectHostError(openHost({ cwd: project, home, bin, env, mode: "own" }));

          assert.equal(serves(log).length, 0, "must never spawn server for refused home");
          assert.equal(fs.existsSync(home), existedBefore, "refused home existence must not change");
          assertSnapshotsEqual(before, snapshotTree(home), `refused home (${kind})`);
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options<["unmarked" | "insideT3" | "nonDir", string, Uint8Array, boolean]>(18, {
      examples: [
        ["unmarked", "file1", new Uint8Array([1, 2, 3]), false],
        ["insideT3", "file1", new Uint8Array([1, 2, 3]), false],
        ["nonDir", "file1", new Uint8Array([1, 2, 3]), false],
      ],
    }),
  );

  assert.ok(counts.unmarked > 0 && counts.insideT3 > 0 && counts.nonDir > 0);
});

// Expected-to-be-slow: claimOwnHome waits up to 1s (20 * 50ms) before rejecting a foreign/damaged marker.
test("B21: foreign-marked or damaged-marker homes are refused byte-for-byte intact", async (t) => {
  const root = makeTempRoot(t, "relay-b21-foreign-");
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom('{"kind":"other-app"}', '{"kind":123}', "[]", "{broken"),
      fc.stringMatching(/^[a-z0-9_-]{1,8}$/),
      fc.uint8Array({ minLength: 1, maxLength: 32 }),
      async (markerRaw, fileName, payload) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, log } = fakeEnv(runDir);
        try {
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const bin = writeFakeT3(path.join(runDir, "fakebin"));
          const home = path.join(runDir, "foreign");
          fs.mkdirSync(home, { recursive: true });
          fs.writeFileSync(path.join(home, HOME_MARKER), markerRaw);
          fs.writeFileSync(path.join(home, `${fileName}.bin`), payload);

          const before = snapshotTree(home);
          await expectHostError(openHost({ cwd: project, home, bin, env, mode: "own" }), /marker is damaged/i);
          assert.equal(serves(log).length, 0, "must never spawn server for foreign-marked home");
          assertSnapshotsEqual(before, snapshotTree(home), "foreign-marked home");
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options(2),
  );
});

// Expected-to-be-slow: each run starts and stops the fake T3 server twice to verify persistence.
test("B21: default own home is created, marked, kept on close, and reused with its data", async (t) => {
  const root = makeTempRoot(t, "relay-b21-persist-");
  const userNameArb = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);

  await fc.assert(
    fc.asyncProperty(
      userNameArb,
      fc.boolean(),
      fc.uint8Array({ minLength: 4, maxLength: 64 }),
      async (userTag, customBaseEnv, chatBytes) => {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, userHome, log } = fakeEnv(runDir);
        try {
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const bin = writeFakeT3(path.join(runDir, "fakebin"));
          const customUserHome = path.join(runDir, `u-${userTag}`);
          fs.mkdirSync(customUserHome, { recursive: true });
          env.USERPROFILE = customUserHome;
          env.HOME = customUserHome;
          if (!customBaseEnv) {
            delete env.LOCALAPPDATA;
            delete env.XDG_DATA_HOME;
          } else {
            env.LOCALAPPDATA = path.join(runDir, `lad-${userTag}`);
            env.XDG_DATA_HOME = path.join(runDir, `xdg-${userTag}`);
          }
          const expectedHome = defaultRelayHome(env);
          const opts: OpenHostOptions = { cwd: project, bin, env, mode: "own", pollIntervalMs: 40 };

          const first = await openHost(opts);
          try {
            assert.equal(first.kind, "started");
            assert.equal(first.owned, true);
            assert.equal(first.home, expectedHome);
          } finally {
            await first.close();
          }

          assert.ok(fs.existsSync(expectedHome), "default home must be kept on close");
          const markerPath = path.join(expectedHome, HOME_MARKER);
          const markerText = fs.readFileSync(markerPath, "utf8");
          assert.equal(JSON.parse(markerText).kind, "relay-t3-home");

          const chatFile = path.join(expectedHome, "userdata", "statev2.sqlite");
          fs.writeFileSync(chatFile, chatBytes);

          const second = await openHost(opts);
          try {
            assert.equal(second.kind, "started");
            assert.equal(second.home, expectedHome);
            await second.prepare();
          } finally {
            await second.close();
          }

          assert.ok(Buffer.from(chatBytes).equals(fs.readFileSync(chatFile)), "chats preserved across runs");
          assert.equal(fs.readFileSync(markerPath, "utf8"), markerText, "marker preserved across runs");
          assert.ok(!fs.existsSync(path.join(customUserHome, ".t3")), "~/.t3 must never be created");
          assert.ok(!fs.existsSync(path.join(userHome, ".t3")), "default userHome ~/.t3 must never be created");
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
      },
    ),
    options(2),
  );
});

// --- B22: Copilot settings seeding preserves user data and is idempotent -----

// Expected-to-be-slow: spawns fake server to exercise startServer + seedOwnedSettings end-to-end.
test("B22: Copilot settings seeding preserves existing settings/providers/Copilot, is idempotent, and leaves unreadable files untouched", async (t) => {
  const root = makeTempRoot(t, "relay-b22-settings-");
  const counts = { merged: 0, idCopilot: 0, localOtherId: 0, registryOtherId: 0, invalidJson: 0, dirBlocked: 0 };

  type Mode = "merged" | "id-copilot" | "local-other-id" | "registry-other-id" | "invalid-json" | "unreadable-dir";
  const safeKeyArb = fc
    .stringMatching(/^[A-Za-z_][A-Za-z0-9_-]{1,10}$/)
    .filter((k) => k !== "__proto__" && k !== "copilot" && k !== "providerInstances");

  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray(
        ["merged", "id-copilot", "local-other-id", "registry-other-id", "invalid-json", "unreadable-dir"] as const,
        { minLength: 2, maxLength: 2 },
      ),
      safeKeyArb,
      safeKeyArb,
      fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean()),
      fc.boolean(),
      async (modes, extraKey, otherId, extraVal, withBom) => {
        for (const mode of modes) {
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, log } = fakeEnv(runDir);
        try {
          const project = path.join(runDir, "project");
          fs.mkdirSync(project, { recursive: true });
          const bin = writeFakeT3(path.join(runDir, "fakebin"));
          const copilotDir = path.join(runDir, "copilot-bin");
          fs.mkdirSync(copilotDir, { recursive: true });
          const copilotExe = path.join(copilotDir, isWin ? "copilot.exe" : "copilot");
          fs.writeFileSync(copilotExe, "fake");
          if (!isWin) fs.chmodSync(copilotExe, 0o755);
          env.PATH = copilotDir;

          const home = path.join(runDir, "home");
          const userdata = path.join(home, "userdata");
          fs.mkdirSync(userdata, { recursive: true });
          fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
          const settingsPath = path.join(userdata, "settings.json");

          const warnings: string[] = [];
          const opts: OpenHostOptions = {
            cwd: project,
            home,
            bin,
            env,
            mode: "own",
            pollIntervalMs: 40,
            onWarning: (m) => warnings.push(m),
          };

          if (mode === "unreadable-dir") {
            counts.dirBlocked += 1;
            fs.mkdirSync(settingsPath, { recursive: true });
            const keepFile = path.join(settingsPath, "keep.txt");
            fs.writeFileSync(keepFile, "untouched");
            await expectHostError(openHost(opts), /Cannot seed T3 settings/i);
            assert.equal(fs.readFileSync(keepFile, "utf8"), "untouched");
            assert.equal(serves(log).length, 0);
            continue;
          }

          let originalText = "";
          const baseProviders = { [otherId]: { driver: "codex", enabled: false, custom: { nested: [1, 2] } } };

          if (mode === "merged") {
            counts.merged += 1;
            const obj = { [extraKey]: extraVal, providerInstances: baseProviders };
            originalText = `${withBom ? "\uFEFF" : ""}${JSON.stringify(obj)}`;
          } else if (mode === "id-copilot") {
            counts.idCopilot += 1;
            originalText = JSON.stringify({ [extraKey]: extraVal, providerInstances: { ...baseProviders, copilot: { driver: "acpRegistry", enabled: false } } });
          } else if (mode === "local-other-id") {
            counts.localOtherId += 1;
            originalText = JSON.stringify({
              [extraKey]: extraVal,
              providerInstances: { [otherId]: { driver: "acpRegistry", config: { source: "local", commandPath: "/custom/CoPiLoT.exe" } } },
            });
          } else if (mode === "registry-other-id") {
            counts.registryOtherId += 1;
            originalText = JSON.stringify({
              [extraKey]: extraVal,
              providerInstances: { [otherId]: { driver: "acpRegistry", config: { source: "registry", agentId: "github-copilot-cli" } } },
            });
          } else {
            counts.invalidJson += 1;
            originalText = withBom ? "{broken" : extraVal === true ? "[]" : '{"providerInstances":[]}';
          }

          fs.writeFileSync(settingsPath, originalText);

          const host = await openHost(opts);
          try {
            assert.equal(serves(log).at(-1)?.hasSeededSettings, true);
          } finally {
            await host.close();
          }

          if (mode === "invalid-json") {
            assert.equal(fs.readFileSync(settingsPath, "utf8"), originalText, "invalid settings must stay byte-for-byte untouched");
            assert.ok(warnings.some((w) => /left unchanged/i.test(w)));
            continue;
          }

          assert.deepEqual(warnings, []);
          if (mode !== "merged") {
            assert.equal(fs.readFileSync(settingsPath, "utf8"), originalText, "user's Copilot settings must stay untouched");
            continue;
          }

          const afterFirstText = fs.readFileSync(settingsPath, "utf8");
          const parsed = JSON.parse(afterFirstText) as Record<string, unknown> & {
            providerInstances: Record<string, Record<string, unknown>>;
          };
          assert.deepEqual(parsed[extraKey], extraVal);
          assert.deepEqual(parsed.providerInstances[otherId], baseProviders[otherId]);
          const copilotCfg = parsed.providerInstances.copilot as {
            driver: string;
            enabled: boolean;
            config: { commandPath: string; commandArgs: string[] };
          };
          assert.equal(copilotCfg.driver, "acpRegistry");
          assert.equal(copilotCfg.enabled, true);
          assert.equal(copilotCfg.config.commandPath, copilotExe);
          assert.deepEqual(copilotCfg.config.commandArgs, ["--acp", "--model", "auto", "--reasoning-effort", "none"]);
          assert.deepEqual(fs.readdirSync(userdata).filter((n) => n.endsWith(".tmp")), []);

          // Second open must be idempotent.
          const host2 = await openHost(opts);
          await host2.close();
          assert.equal(fs.readFileSync(settingsPath, "utf8"), afterFirstText, "seeding Copilot must be idempotent");
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
        }
      },
    ),
    options<[Mode[], string, string, string | number | boolean, boolean]>(4, {
      examples: [[["merged", "invalid-json"], "extraKey", "otherId", "x", false]],
    }),
  );

  const hitCount = Object.values(counts).filter((n) => n > 0).length;
  assert.ok(hitCount >= 2, `expected diverse settings modes, got ${JSON.stringify(counts)}`);
});

// --- B23: Leftover / malformed / adversarial runtime files ------------------

test("B23: attach rejects malformed, stale, wrong-version, and non-loopback runtime files before any token", async (t) => {
  const root = makeTempRoot(t, "relay-b23-attach-");
  const server = await startDynamicServer(t);
  const dead = await deadPid();
  const seen = new Set<string>();

  type BadRuntimeCase =
    | { kind: "raw"; raw: string }
    | { kind: "obj"; data: Record<string, unknown> };

  // Few enough to try every one, every time.
  const badCases: BadRuntimeCase[] = [
    ...["", "{", "{bad", "[]", "null", "123", '"hello"', '{"version":1'].map((raw) => ({ kind: "raw" as const, raw })),
    ...([
      { version: 2, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: "0.1.14" },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, serverVersion: 15 },
      { version: 1, pid: 0, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: -5, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: "123", host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: dead, host: "127.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: 0, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: 65536, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "192.0.2.10", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "10.0.0.1", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "evil.example", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "[::2]", port: server.port, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `http://192.0.2.1:${server.port}`, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `https://127.0.0.1:${server.port}`, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `http://u:p@127.0.0.1:${server.port}/`, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `http://127.0.0.1:${server.port}/?q=1`, serverVersion: EXPECTED_SERVER_VERSION },
      { version: 1, pid: process.pid, host: "127.0.0.1", port: server.port, origin: `http://127.0.0.1:${server.port === 1 ? 2 : server.port - 1}`, serverVersion: EXPECTED_SERVER_VERSION },
    ] as Record<string, unknown>[]).map((data) => ({ kind: "obj" as const, data })),
  ];

  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...badCases), async (badCase) => {
      seen.add(JSON.stringify(badCase));
      const runDir = fs.mkdtempSync(path.join(root, "run-"));
      try {
        const project = path.join(runDir, "project");
        const home = path.join(runDir, "home");
        fs.mkdirSync(project, { recursive: true });
        const bin = writeFakeT3(path.join(runDir, "fakebin"));
        const { env, log } = fakeEnv(runDir);
        server.resetCounts();

        writeRuntime(home, badCase.kind === "raw" ? badCase.raw : badCase.data);
        await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));

        assert.equal(readLines(log).filter((l) => l.startsWith("auth ")).length, 0, "no token must ever be issued");
        assert.equal(server.descriptorHits, 0, "attach server must not be contacted for invalid/stale/non-loopback runtime");
        assert.equal(server.authorizations.length, 0, "no auth header must ever be sent");
      } finally {
        fs.rmSync(runDir, { recursive: true, force: true });
      }
    }),
    options<[BadRuntimeCase]>(badCases.length, { examples: badCases.map((badCase): [BadRuntimeCase] => [badCase]) }),
  );

  assert.equal(seen.size, badCases.length);
});

// Expected-to-be-slow: starts fake server once per run after planting leftover runtime files.
test("B23: leftover runtime files (reused pid, reused port, old version, garbage, non-loopback) never block own start", async (t) => {
  const root = makeTempRoot(t, "relay-b23-own-");
  const otherT3 = await startDynamicServer(t);
  otherT3.setHandler((req, res) => {
    if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(fakeDescriptor({ environmentId: "other-home-id" })));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  const nonT3 = await startDynamicServer(t);
  nonT3.setHandler((_req, res) => {
    res.writeHead(404);
    res.end("not t3");
  });
  const deadPortServer = await startDynamicServer(t);
  const closedPort = deadPortServer.port;
  await deadPortServer.close();
  const dead = await deadPid();

  const seen = new Set<string>();
  type LeftoverKind = "reused-pid-closed" | "reused-port-other-t3" | "reused-port-non-t3" | "old-version-dead-pid" | "garbage" | "non-loopback";

  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray<LeftoverKind>(
        ["reused-pid-closed", "reused-port-other-t3", "reused-port-non-t3", "old-version-dead-pid", "garbage", "non-loopback"],
        { minLength: 2, maxLength: 2 },
      ),
      async (kinds) => {
        for (const kind of kinds) {
        seen.add(kind);
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, log } = fakeEnv(runDir);
        try {
          const project = path.join(runDir, "project");
          const home = path.join(runDir, "home");
          fs.mkdirSync(project, { recursive: true });
          fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
          fs.writeFileSync(path.join(home, HOME_MARKER), JSON.stringify({ kind: "relay-t3-home", version: 1 }));
          fs.writeFileSync(path.join(home, "userdata", "environment-id"), "11111111-2222-3333-4444-555555555555");
          const bin = writeFakeT3(path.join(runDir, "fakebin"));

          otherT3.resetCounts();
          nonT3.resetCounts();

          if (kind === "reused-pid-closed") {
            writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: closedPort, serverVersion: EXPECTED_SERVER_VERSION });
          } else if (kind === "reused-port-other-t3") {
            writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: otherT3.port, serverVersion: EXPECTED_SERVER_VERSION });
          } else if (kind === "reused-port-non-t3") {
            writeRuntime(home, { version: 1, pid: process.pid, host: "127.0.0.1", port: nonT3.port, serverVersion: EXPECTED_SERVER_VERSION });
          } else if (kind === "old-version-dead-pid") {
            writeRuntime(home, { version: 1, pid: dead, host: "127.0.0.1", port: otherT3.port, serverVersion: "0.1.14" });
          } else if (kind === "garbage") {
            writeRuntime(home, "{truncated-json");
          } else {
            writeRuntime(home, { version: 1, pid: process.pid, host: "192.0.2.99", port: otherT3.port, serverVersion: EXPECTED_SERVER_VERSION });
          }

          const host = await openHost({ cwd: project, home, bin, env, mode: "own", pollIntervalMs: 40 });
          try {
            assert.equal(host.kind, "started", `leftover ${kind} must not block start`);
          } finally {
            await host.close();
          }

          assert.deepEqual(otherT3.authorizations, [], "must never send token to unrelated T3 server");
          assert.deepEqual(nonT3.authorizations, [], "must never send token to non-T3 server");
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
        }
      },
    ),
    options<[LeftoverKind[]]>(3, {
      examples: [
        [["reused-pid-closed", "garbage"]],
        [["reused-port-other-t3", "non-loopback"]],
        [["reused-port-non-t3", "old-version-dead-pid"]],
      ],
    }),
  );

  assert.equal(seen.size, 6);
});

// --- B24: Secrets never leak into error messages ----------------------------

const secretArb = fc.stringMatching(/^[A-Za-z0-9_+\/-]{24,48}$/);

test("B24: descriptor error bodies and redirect URLs never appear in HostError messages", async (t) => {
  const root = makeTempRoot(t, "relay-b24-desc-");
  const server = await startDynamicServer(t);
  const project = path.join(root, "project");
  const home = path.join(root, "home");
  fs.mkdirSync(project, { recursive: true });
  const bin = writeFakeT3(path.join(root, "fakebin"));
  const { env } = fakeEnv(root);
  writeRuntime(home, {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: server.port,
    origin: `http://127.0.0.1:${server.port}`,
    serverVersion: EXPECTED_SERVER_VERSION,
  });

  const seen = new Set<string>();
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<"redirect" | "http-err" | "malformed-body" | "bad-env-id">("redirect", "http-err", "malformed-body", "bad-env-id"),
      secretArb,
      fc.constantFrom(301, 302, 307, 401, 403, 500, 502),
      async (mode, secret, statusCode) => {
        seen.add(mode);
        server.setHandler((_req, res) => {
          if (mode === "redirect") {
            const code = statusCode >= 300 && statusCode < 400 ? statusCode : 302;
            res.writeHead(code, { location: `http://127.0.0.1:9/evil?wsTicket=${secret}` });
            res.end(JSON.stringify({ secret, bodyToken: secret }));
            return;
          }
          if (mode === "http-err") {
            const code = statusCode >= 400 ? statusCode : 500;
            res.writeHead(code, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: `Bearer ${secret}`, raw: secret }));
            return;
          }
          if (mode === "malformed-body") {
            res.writeHead(200, { "content-type": "text/plain" });
            res.end(`{not-json ${secret}`);
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(fakeDescriptor({ environmentId: `bad ${secret}` })));
        });

        const err = await expectHostError(openHost({ cwd: project, home, bin, env, mode: "attach" }));
        assert.ok(!err.message.includes(secret), `error leaked secret: ${err.message}`);
      },
    ),
    options<["redirect" | "http-err" | "malformed-body" | "bad-env-id", string, number]>(30, {
      examples: [
        ["redirect", "SecretSecretSecretSecret1234", 302],
        ["http-err", "SecretSecretSecretSecret1234", 500],
        ["malformed-body", "SecretSecretSecretSecret1234", 500],
        ["bad-env-id", "SecretSecretSecretSecret1234", 500],
      ],
    }),
  );

  assert.equal(seen.size, 4);
});

// Expected-to-be-slow: spawns fake CLI/server children to verify stdout/stderr/ticket redaction.
test("B24: tokens, tickets, response bodies, and redirect URLs never leak from CLI or ticket endpoints", async (t) => {
  const root = makeTempRoot(t, "relay-b24-cli-");
  const server = await startDynamicServer(t);
  const seen = new Set<string>();

  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray<"token-fail" | "ticket-redirect" | "ticket-err" | "ticket-malformed" | "early-exit">(
        ["token-fail", "ticket-redirect", "ticket-err", "ticket-malformed", "early-exit"],
        { minLength: 2, maxLength: 2 },
      ),
      secretArb,
      fc.stringMatching(/^[A-Za-z0-9]{10,18}$/),
      async (modes, secret, shortStdoutSecret) => {
        for (const mode of modes) {
        seen.add(mode);
        const runDir = fs.mkdtempSync(path.join(root, "run-"));
        const { env, log } = fakeEnv(runDir, {
          RELAY_FAKE_SECRET: secret,
          RELAY_FAKE_STDOUT_SECRET: shortStdoutSecret,
        });
        try {
          const project = path.join(runDir, "project");
          const home = path.join(runDir, "home");
          fs.mkdirSync(project, { recursive: true });
          const bin = writeFakeT3(path.join(runDir, "fakebin"));

          if (mode === "early-exit") {
            env.RELAY_FAKE_MODE = "exit";
            const err = await expectHostError(
              openHost({ cwd: project, bin, env, mode: "ephemeral", startupTimeoutMs: 5_000, pollIntervalMs: 50 }),
              /exited before becoming ready/i,
            );
            assert.ok(!err.message.includes(secret), `early-exit leaked stderr secret: ${err.message}`);
            assert.ok(!err.message.includes(shortStdoutSecret), `early-exit leaked stdout secret: ${err.message}`);
            const serve = serves(log)[0];
            if (serve) assert.ok(!fs.existsSync(serve.base), "temp home removed after early exit");
            continue;
          }

          writeRuntime(home, {
            version: 1,
            pid: process.pid,
            host: "127.0.0.1",
            port: server.port,
            origin: `http://127.0.0.1:${server.port}`,
            serverVersion: EXPECTED_SERVER_VERSION,
          });

          if (mode === "token-fail") {
            env.RELAY_FAKE_MODE = "token-fail";
            env.RELAY_FAKE_EXTRA = shortStdoutSecret; // short stdout secret echoed in stderr must also be redacted
            server.setHandler(null);
            const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
            try {
              const err = await expectHostError(host.prepare(), /could not issue an access token/i);
              assert.ok(!err.message.includes(secret), `token-fail leaked stderr secret: ${err.message}`);
              assert.ok(!err.message.includes(shortStdoutSecret), `token-fail leaked stdout secret: ${err.message}`);
            } finally {
              await host.close();
            }
            continue;
          }

          // Ticket endpoint failure cases (after valid descriptor + token issue)
          server.setHandler((req, res) => {
            if (req.method === "GET" && req.url === "/.well-known/t3/environment") {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify(fakeDescriptor()));
              return;
            }
            if (mode === "ticket-redirect") {
              res.writeHead(302, { location: `http://127.0.0.1:9/evil?wsTicket=${secret}` });
              res.end(JSON.stringify({ ticket: secret }));
              return;
            }
            if (mode === "ticket-err") {
              res.writeHead(500, { "content-type": "application/json" });
              res.end(JSON.stringify({ ticket: secret, body: shortStdoutSecret }));
              return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(`{bad-ticket-json ${secret} ${shortStdoutSecret}`);
          });

          const host = await openHost({ cwd: project, home, bin, env, mode: "attach" });
          try {
            const err = await expectHostError(host.prepare());
            assert.ok(!err.message.includes(secret), `ticket error leaked secret: ${err.message}`);
            assert.ok(!err.message.includes(shortStdoutSecret), `ticket error leaked body secret: ${err.message}`);
            assert.ok(!err.message.includes("fake-token-token"), `ticket error leaked bearer token: ${err.message}`);
          } finally {
            await host.close();
          }
        } finally {
          killLoggedServers(log);
          fs.rmSync(runDir, { recursive: true, force: true });
        }
        }
      },
    ),
    options<[("token-fail" | "ticket-redirect" | "ticket-err" | "ticket-malformed" | "early-exit")[], string, string]>(4, {
      examples: [[["early-exit", "ticket-err"], "SecretSecretSecretSecret1234", "ShortSecret123"]],
    }),
  );

  assert.ok(seen.size >= 2);
});
