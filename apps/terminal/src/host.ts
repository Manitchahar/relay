// B: local T3 host. Attaches to the user's running loopback server, or starts
// (or joins) Relay's own server in a persistent home that only Relay uses.
// Tokens and one-use socket tickets are minted fresh per prepare() and never
// logged or retained.

import { spawn, execFile, type ChildProcess } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { request as httpRequest } from "node:http";
import { access, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Host, HostOptions } from "./api.ts";

export type { Host, HostOptions };

export const EXPECTED_SERVER_VERSION = "0.1.15";
export const EXPECTED_ORCHESTRATION_PROTOCOL = 2;

const SCOPES = ["orchestration:read", "orchestration:operate"] as const;
const TOKEN_TTL = "5m";
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_TOKEN_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
const MAX_DESCRIPTOR_BYTES = 1_048_576;
const MAX_TICKET_BYTES = 65_536;
const MAX_TOKEN_LENGTH = 4_096;

/** Ownership marker written into every persistent home Relay creates. */
export const HOME_MARKER = ".relay-home.json";
const START_LOCK = ".relay-start.sqlite";

/** "not-running": no usable server behind this home. "early-exit": our child died while starting. */
type HostErrorReason = "not-running" | "early-exit";

export class HostError extends Error {
  readonly reason: HostErrorReason | undefined;
  constructor(message: string, reason?: HostErrorReason) {
    super(message);
    this.name = "HostError";
    this.reason = reason;
  }
}

/**
 * auto: attach to the user's running T3 Code, else Relay's own server.
 * attach: only attach. own: only Relay's own persistent server.
 * ephemeral: a server in a temp home that is deleted on close.
 */
export type HostMode = "auto" | "attach" | "own" | "ephemeral";

/** attached: someone else's server. started/joined: Relay's own, by this window or already running. */
export type HostKind = "attached" | "started" | "joined" | "ephemeral";

export interface LocalT3Host extends Host {
  readonly kind: HostKind;
  readonly home: string;
}

/** HostOptions plus optional internal knobs (used by B tests; defaults are production values). */
export interface OpenHostOptions extends HostOptions {
  env?: NodeJS.ProcessEnv;
  /** Defaults to "own" when `start` is set, otherwise "attach". */
  mode?: HostMode;
  /** Told once, in a short line, which server is being used. */
  onInfo?: (message: string) => void;
  /** Cancels a start in progress; the child is stopped before openHost rejects. */
  signal?: AbortSignal;
  /** Owned-server readiness deadline. Default 30s. */
  startupTimeoutMs?: number;
  /** Per-request HTTP timeout for descriptor/ticket calls. Default 10s. */
  requestTimeoutMs?: number;
  /** Timeout for the token-issuing CLI call. Default 15s. */
  tokenTimeoutMs?: number;
  /** Readiness poll interval for owned servers. Default 250ms. */
  pollIntervalMs?: number;
  /** Grace between SIGTERM and SIGKILL on close. Default 5s. */
  shutdownTimeoutMs?: number;
  /** Download the pinned T3 runtime when it is not cached yet. Default false. */
  install?: boolean;
  /** T3's npm launcher, which does the download. Default: the `t3` dependency. */
  installerPath?: string;
  /** Optional diagnostic callback when an optional provider shim cannot be unwrapped. */
  onWarning?: (message: string) => void;
}

type Descriptor = Awaited<ReturnType<Host["prepare"]>>["descriptor"];

interface RuntimeState {
  pid: number;
  /** Normalized loopback host: "127.0.0.1" or "::1". */
  host: string;
  port: number;
  authority: string;
  httpBaseUrl: string;
}

interface ResolvedExecutable {
  command: string;
  prefixArgs: string[];
  displayPath: string;
}

interface Timeouts {
  startupMs: number;
  requestMs: number;
  tokenMs: number;
  pollMs: number;
  shutdownMs: number;
}

function fail(message: string, reason?: HostErrorReason): never {
  throw new HostError(message, reason);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") return String(code);
  }
  return "unknown";
}

function validateTimeout(name: string, value: number | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < min) {
    fail(`Invalid ${name}: expected a number >= ${min}.`);
  }
  return Math.floor(value);
}

function resolveTimeouts(options: OpenHostOptions): Timeouts {
  return {
    startupMs: validateTimeout("startupTimeoutMs", options.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS, 1),
    requestMs: validateTimeout("requestTimeoutMs", options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 1),
    tokenMs: validateTimeout("tokenTimeoutMs", options.tokenTimeoutMs, DEFAULT_TOKEN_TIMEOUT_MS, 1),
    pollMs: validateTimeout("pollIntervalMs", options.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS, 1),
    shutdownMs: validateTimeout("shutdownTimeoutMs", options.shutdownTimeoutMs, DEFAULT_SHUTDOWN_TIMEOUT_MS, 0),
  };
}

function redactSecrets(text: string, known: readonly string[] = []): string {
  let out = text.replace(/\s+/g, " ").trim();
  for (const secret of known) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  out = out.replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]");
  out = out.replace(/wsTicket=[^&\s"']+/gi, "wsTicket=[redacted]");
  // Long opaque runs are token/ticket-shaped; keep short ordinary words intact.
  out = out.replace(/[A-Za-z0-9_+\/-]{24,}/g, "[redacted]");
  return out.length > 240 ? `${out.slice(0, 240)}…` : out;
}

function diagnosticDetail(text: string, known: readonly string[] = []): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines.slice(-2).join(" ");
  return last ? `: ${redactSecrets(last, known)}` : "";
}

function homedirFor(env: NodeJS.ProcessEnv): string {
  return env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
}

function expandUser(p: string, homedir: string): string {
  if (p === "~") return homedir;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(homedir, p.slice(2));
  return p;
}

function toAbsolute(p: string, homedir: string, base: string): string {
  const expanded = expandUser(p.trim(), homedir);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(base, expanded);
}

function isInsideOrEqual(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function isExecutableFile(p: string): Promise<boolean> {
  if (!(await isFile(p))) return false;
  if (process.platform === "win32") return true;
  try {
    await access(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A script runs through Node, so only a program itself needs the execute permission. */
function isRunnable(p: string): Promise<boolean> {
  return path.extname(p) === "" ? isExecutableFile(p) : isFile(p);
}

function pathEnvValue(env: NodeJS.ProcessEnv): string {
  if (typeof env.PATH === "string") return env.PATH;
  if (process.platform === "win32") {
    for (const [k, v] of Object.entries(env)) {
      if (k.toUpperCase() === "PATH" && typeof v === "string") return v;
    }
  }
  return "";
}

async function trustedPathDirs(cwd: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const dirs: string[] = [];
  const realCwd = await resolvedPath(cwd);
  for (const rawEntry of pathEnvValue(env).split(path.delimiter)) {
    const entry = rawEntry.trim().replace(/^"|"$/g, "");
    if (!entry || !path.isAbsolute(entry)) continue;
    const resolvedEntry = path.resolve(entry);
    if (isInsideOrEqual(resolvedEntry, cwd)) continue;
    // The same folder can also be reached through a link.
    if (isInsideOrEqual(await resolvedPath(resolvedEntry), realCwd)) continue;
    dirs.push(resolvedEntry);
  }
  return dirs;
}

/** Maps a candidate file to a shell-free spawn command, or explains why it is refused. */
function commandForCandidate(filePath: string): ResolvedExecutable | { reject: string } {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".bat" || ext === ".cmd" || ext === ".ps1") {
    return {
      reject:
        "batch/PowerShell shims are refused (we never use a shell); select the signed t3.exe instead",
    };
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { command: process.execPath, prefixArgs: [filePath], displayPath: filePath };
  }
  if (ext === ".exe" || (ext === "" && process.platform !== "win32")) {
    return { command: filePath, prefixArgs: [], displayPath: filePath };
  }
  if (ext === "") {
    return { reject: "extensionless executables are refused on Windows; select t3.exe" };
  }
  return { reject: `unsupported executable type "${ext}"; select t3.exe` };
}

function namesForLookup(base: string): string[] {
  if (path.extname(base)) return [base];
  return process.platform === "win32"
    ? [`${base}.exe`, `${base}.mjs`, `${base}.js`, `${base}.cjs`]
    : [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`];
}

/**
 * Trusted PATH lookup: only absolute entries, never empty/relative entries
 * (which imply the current directory) and never entries inside the project.
 */
async function lookupOnPath(
  base: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<ResolvedExecutable | null> {
  const names = namesForLookup(base);
  for (const resolvedEntry of await trustedPathDirs(cwd, env)) {
    for (const name of names) {
      const candidate = path.join(resolvedEntry, name);
      if (!(await isRunnable(candidate))) continue;
      const resolved = commandForCandidate(candidate);
      if (!("reject" in resolved)) return resolved;
    }
  }
  return null;
}

export type CopilotResolution =
  | {
      readonly status: "found";
      readonly commandPath: string;
      readonly commandArgs: readonly string[];
      readonly source: string;
    }
  | {
      readonly status: "unresolvable-shim";
      readonly shimPath: string;
      readonly reason: string;
    }
  | { readonly status: "not-found" };

const SHIM_TARGET_EXT = /\.(?:exe|mjs|js|cjs)$/i;
const SHIM_DP0_PREFIX = /^%~?dp0%?[\\/]?/i;

/**
 * Inspects a Windows .cmd/.bat shim without executing a shell to find the
 * underlying .exe or Node entry point (and bundled @github/copilot native binary).
 */
async function resolveWindowsCopilotShim(
  shimPath: string,
): Promise<{ commandPath: string; commandArgs: string[] } | null> {
  let content: string;
  try {
    const info = await stat(shimPath);
    if (!info.isFile() || info.size > 64 * 1024) return null;
    content = await readFile(shimPath, "utf8");
  } catch {
    return null;
  }
  const shimDir = path.dirname(shimPath);
  const candidates: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^@?(?:rem\b|::|echo\b|goto\b|set\b|call\b|if\b)/i.test(line)) continue;
    const tokenPattern = /"([^"]+)"|([^\s"&|<>]+)/g;
    for (const match of line.matchAll(tokenPattern)) {
      const token = (match[1] ?? match[2] ?? "").trim();
      if (!token || !SHIM_TARGET_EXT.test(token)) continue;
      let resolved: string | null = null;
      if (SHIM_DP0_PREFIX.test(token)) {
        resolved = path.resolve(shimDir, token.replace(SHIM_DP0_PREFIX, ""));
      } else if (/^[a-z]:[\\/]/i.test(token)) {
        resolved = path.normalize(token);
      }
      if (!resolved) continue;
      const base = path.basename(resolved).toLowerCase();
      if (base === "node.exe" || base === "node") continue;
      candidates.push(resolved);
    }
  }
  for (const target of candidates) {
    if (!(await isFile(target))) continue;
    const ext = path.extname(target).toLowerCase();
    if (ext === ".exe") {
      return { commandPath: target, commandArgs: ["--acp"] };
    }
    // Check for the @github/copilot native platform binary so T3 identifies
    // the local executable as Copilot (`/^copilot(\.exe)?$/i`) directly.
    const pkgDir = path.dirname(target);
    const platformPkg = `copilot-${process.platform}-${process.arch}`;
    const nativeName = process.platform === "win32" ? "copilot.exe" : "copilot";
    const nativeCandidates = [
      path.join(pkgDir, "node_modules", "@github", platformPkg, nativeName),
      path.join(path.dirname(pkgDir), platformPkg, nativeName),
      path.join(pkgDir, nativeName),
    ];
    for (const nativePath of nativeCandidates) {
      if (await isFile(nativePath)) {
        return { commandPath: nativePath, commandArgs: ["--acp"] };
      }
    }
    return { commandPath: process.execPath, commandArgs: [target, "--acp"] };
  }
  return null;
}

/**
 * Resolves a directly spawnable Copilot ACP command on trusted PATH without
 * using a shell. Unwraps npm .cmd/.bat shims on Windows when possible.
 */
export async function resolveCopilotCommand(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<CopilotResolution> {
  let firstUnresolvable: CopilotResolution | null = null;
  for (const dir of await trustedPathDirs(cwd, env)) {
    if (process.platform === "win32") {
      const exe = path.join(dir, "copilot.exe");
      if (await isFile(exe)) {
        return { status: "found", commandPath: exe, commandArgs: ["--acp"], source: exe };
      }
      for (const ext of [".mjs", ".js", ".cjs"]) {
        const script = path.join(dir, `copilot${ext}`);
        if (await isFile(script)) {
          return {
            status: "found",
            commandPath: process.execPath,
            commandArgs: [script, "--acp"],
            source: script,
          };
        }
      }
      for (const ext of [".cmd", ".bat"]) {
        const shim = path.join(dir, `copilot${ext}`);
        if (!(await isFile(shim))) continue;
        const unwrapped = await resolveWindowsCopilotShim(shim);
        if (unwrapped) {
          return {
            status: "found",
            commandPath: unwrapped.commandPath,
            commandArgs: unwrapped.commandArgs,
            source: shim,
          };
        }
        firstUnresolvable ??= {
          status: "unresolvable-shim",
          shimPath: shim,
          reason: `Found ${shim}, but Node cannot spawn ${ext} shims without a shell and its target executable could not be resolved.`,
        };
      }
    } else {
      const bin = path.join(dir, "copilot");
      if (await isExecutableFile(bin)) {
        return { status: "found", commandPath: bin, commandArgs: ["--acp"], source: bin };
      }
      for (const ext of [".mjs", ".js", ".cjs"]) {
        const script = path.join(dir, `copilot${ext}`);
        if (await isFile(script)) {
          return {
            status: "found",
            commandPath: process.execPath,
            commandArgs: [script, "--acp"],
            source: script,
          };
        }
      }
    }
  }
  return firstUnresolvable ?? { status: "not-found" };
}

/**
 * Copilot over ACP. Its default model comes from the user's own
 * ~/.copilot/settings.json and may no longer be available to the account, which
 * Copilot only reports on the first prompt. `--model auto` overrides that file
 * for this launch. Copilot rejects an effort level together with auto, so the
 * user's saved effort has to be overridden too. The custom model is for accounts
 * where Copilot advertises a model list: T3 then sets "auto" on the session.
 */
function copilotInstance(copilot: Extract<CopilotResolution, { status: "found" }>): Record<string, unknown> {
  return {
    driver: "acpRegistry",
    displayName: "Copilot",
    enabled: true,
    config: {
      source: "local",
      enabled: true,
      commandPath: copilot.commandPath,
      commandArgs: [...copilot.commandArgs, "--model", "auto", "--reasoning-effort", "none"],
      customModels: [{ slug: "auto", name: "Auto" }],
    },
  };
}

/** True when the user already has Copilot under any instance name. */
function definesCopilot(instances: Record<string, unknown>): boolean {
  return Object.entries(instances).some(([id, instance]) => {
    if (id === "copilot") return true;
    if (!isRecord(instance) || instance.driver !== "acpRegistry" || !isRecord(instance.config)) return false;
    const { agentId, commandPath, source } = instance.config;
    return source === "local"
      ? typeof commandPath === "string" && /^copilot(\.exe|\.cmd)?$/i.test(commandPath.split(/[\\/]/).pop() ?? "")
      : agentId === "github-copilot-cli";
  });
}

/** Replaces a file through a temp file in the same folder, so readers never see half of it. */
async function writeFileAtomic(target: string, text: string, mode: number): Promise<void> {
  const temp = `${target}.relay-${process.pid}-${Date.now()}.tmp`;
  try {
    const handle = await open(temp, "wx", mode);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temp, target);
        return;
      } catch (error) {
        // Windows scanners and indexers can hold the target open for a moment.
        if (attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(errorCode(error))) throw error;
        await sleep(50 * (attempt + 1));
      }
    }
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Adds Copilot to a home Relay owns, only when it is not defined there. Everything else is kept. */
async function seedOwnedSettings(
  home: string,
  copilot: Extract<CopilotResolution, { status: "found" }>,
  warn: (message: string) => void,
): Promise<void> {
  const userdataDir = path.join(home, "userdata");
  await mkdir(userdataDir, { recursive: true });
  let settingsPath = path.join(userdataDir, "settings.json");
  let settings: Record<string, unknown> = {};
  let mode = 0o600;
  let text: string | undefined;
  try {
    settingsPath = await realpath(settingsPath); // keep a symlinked settings file a symlink
    mode = (await stat(settingsPath)).mode & 0o777;
    text = await readFile(settingsPath, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  if (text !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      parsed = undefined;
    }
    if (!isRecord(parsed) || (parsed.providerInstances !== undefined && !isRecord(parsed.providerInstances))) {
      warn(`relay: ${settingsPath} could not be read as T3 settings, so it was left unchanged and Copilot was not added.`);
      return;
    }
    settings = parsed;
  }
  const instances = isRecord(settings.providerInstances) ? settings.providerInstances : {};
  if (definesCopilot(instances)) return;
  const next = { ...settings, providerInstances: { ...instances, copilot: copilotInstance(copilot) } };
  try {
    await writeFileAtomic(settingsPath, `${JSON.stringify(next, null, 2)}\n`, mode);
  } catch (error) {
    // T3 can still read a write-protected file, so only Copilot is lost.
    if (!["EPERM", "EACCES", "EROFS"].includes(errorCode(error))) throw error;
    warn(`relay: ${settingsPath} is write-protected, so Copilot was not added.`);
  }
}

async function resolveExplicit(
  raw: string,
  source: string,
  cwd: string,
  homedir: string,
  env: NodeJS.ProcessEnv,
): Promise<ResolvedExecutable> {
  const value = raw.trim();
  const hasSeparator = value.includes("/") || value.includes("\\");
  if (!hasSeparator && !path.isAbsolute(value)) {
    const found = await lookupOnPath(value, cwd, env);
    if (found) return found;
    fail(`T3 CLI "${value}" (${source}) was not found on a trusted PATH. Install T3 v${EXPECTED_SERVER_VERSION} or pass an explicit path.`);
  }
  const filePath = toAbsolute(value, homedir, cwd);
  if (!(await isFile(filePath))) {
    fail(`T3 CLI from ${source} does not exist: ${filePath}. Install T3 v${EXPECTED_SERVER_VERSION} or pass a valid path.`);
  }
  const resolved = commandForCandidate(filePath);
  if ("reject" in resolved) fail(`Refusing ${filePath}: ${resolved.reject}.`);
  return resolved;
}

/**
 * Loaded into T3's launcher: reports each download folder it creates on fd 3. Another Relay or T3
 * may be downloading next to ours, and the folder names do not say whose they are.
 */
const REPORT_DOWNLOAD_FOLDER = `data:text/javascript,${encodeURIComponent(
  'import fs from "node:fs"; const make = fs.mkdtempSync; ' +
    'fs.mkdtempSync = (...args) => { const dir = make(...args); try { fs.writeSync(3, dir + "\\n"); } catch {} return dir; };',
)}`;

/**
 * Runs T3's own npm launcher, which downloads the release for this platform,
 * verifies its checksum and publishes it atomically into the shared cache.
 * Its progress and errors go to stderr, before the UI starts. Returns why it failed.
 */
async function installRuntime(
  options: OpenHostOptions,
  cachedDir: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  let launcher = options.installerPath;
  try {
    launcher ??= createRequire(import.meta.url).resolve("t3/bin/t3.mjs");
  } catch {
    return "T3's installer is missing from this Relay install";
  }
  if (options.signal?.aborted) fail("Cancelled.");
  const versions = path.dirname(cachedDir);
  let reported = "";
  options.onInfo?.(`relay: first run: downloading T3 Code ${EXPECTED_SERVER_VERSION} from its GitHub release (about 160 MB, one time)`);
  const problem = await new Promise<string | undefined>((done) => {
    const child = spawn(process.execPath, ["--import", REPORT_DOWNLOAD_FOLDER, launcher, "--version"], {
      stdio: ["ignore", "ignore", "inherit", "pipe"],
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
      env: {
        // Company networks: honour proxy variables and the system's certificates.
        NODE_USE_ENV_PROXY: "1",
        NODE_USE_SYSTEM_CA: "1",
        ...env,
        DO_NOT_TRACK: "1",
        T3CODE_HOME: path.dirname(path.dirname(versions)),
      },
    });
    child.stdio[3]?.on("data", (chunk: Buffer) => { reported += chunk.toString("utf8"); });
    let error: string | undefined;
    child.on("error", (e) => { error = e.message; if (child.pid === undefined) done(error); });
    child.on("close", (code, signal) => done(code === 0 ? undefined : error ?? `T3's installer stopped (${signal ?? `exit ${code}`})`));
  });
  if (options.signal?.aborted) {
    // A killed launcher cannot remove its own partial download.
    for (const dir of reported.split("\n").filter(Boolean)) {
      if (path.dirname(dir) !== path.resolve(versions) || !path.basename(dir).startsWith(`${EXPECTED_SERVER_VERSION}.staging-`)) continue;
      await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    }
    fail("Cancelled.");
  }
  return problem;
}

async function resolveExecutable(
  options: OpenHostOptions,
  cwd: string,
  homedir: string,
  env: NodeJS.ProcessEnv,
): Promise<ResolvedExecutable> {
  // 1. An explicit bin is a hard requirement: never silently use another binary.
  if (options.bin?.trim()) {
    return resolveExplicit(options.bin, "bin option", cwd, homedir, env);
  }
  // 2. The pinned cached runtime (on Windows the signed
  //    ~/.t3/runtime/versions/0.1.15/t3.exe) wins over ambient configuration:
  //    its version is Relay's pinned server version by construction.
  const cachedDir = path.join(homedir, ".t3", "runtime", "versions", EXPECTED_SERVER_VERSION);
  const cachedNames =
    process.platform === "win32"
      ? ["t3.exe", "t3.mjs", "t3.js", "t3.cjs"]
      : ["t3", "t3.mjs", "t3.js", "t3.cjs"];
  // T3 marks a runtime complete last; without the marker it is half-installed.
  const cachedRuntime = async (): Promise<ResolvedExecutable | undefined> => {
    const marker = await readFile(path.join(cachedDir, ".install-complete"), "utf8").catch(() => "");
    if (marker.trim() !== EXPECTED_SERVER_VERSION) return undefined;
    for (const name of cachedNames) {
      const candidate = path.join(cachedDir, name);
      if (!(await isRunnable(candidate))) continue;
      const resolved = commandForCandidate(candidate);
      if (!("reject" in resolved)) return resolved;
    }
    return undefined;
  };
  const cached = await cachedRuntime();
  if (cached) return cached;
  // 3. Download the pinned runtime. This comes before ambient T3 installs because
  //    those may be another version, which Relay refuses to talk to.
  let installProblem: string | undefined;
  if (options.install) {
    installProblem = await installRuntime(options, cachedDir, env);
    const installed = installProblem ? undefined : await cachedRuntime();
    if (installed) return installed;
  }
  // 4. T3CODE_CLI_PATH is only a hint: desktop installs point it at a .cmd
  //    Electron launcher shim, which we refuse to run through a shell. Honor
  //    it only when it names a directly spawnable executable.
  if (env.T3CODE_CLI_PATH?.trim()) {
    try {
      return await resolveExplicit(env.T3CODE_CLI_PATH, "T3CODE_CLI_PATH", cwd, homedir, env);
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
    }
  }
  // 5. Trusted PATH (absolute entries only, never project-local).
  const onPath = await lookupOnPath("t3", cwd, env);
  if (onPath) return onPath;
  if (options.install) {
    fail(
      `T3 Code ${EXPECTED_SERVER_VERSION} could not be downloaded: ${installProblem ?? "the download is incomplete"}. ` +
        `Check that this computer can reach github.com and run downloaded programs, then start relay again. ` +
        `Or download t3 from https://github.com/pingdotgg/t3code/releases/tag/v${EXPECTED_SERVER_VERSION} and pass it with --t3-bin <path>.`,
    );
  }
  fail(
    `T3 CLI not found. Run "npx t3@${EXPECTED_SERVER_VERSION} --version" once (it caches the runtime Relay uses), then start relay again. ` +
      `Or download t3 from https://github.com/pingdotgg/t3code/releases/tag/v${EXPECTED_SERVER_VERSION} and pass it with --t3-bin <path>.`,
  );
}

function resolveHome(options: HostOptions, cwd: string, homedir: string, env: NodeJS.ProcessEnv): string {
  if (options.home?.trim()) return toAbsolute(options.home, homedir, cwd);
  if (env.T3CODE_HOME?.trim()) return toAbsolute(env.T3CODE_HOME, homedir, cwd);
  return path.join(homedir, ".t3");
}

/** Relay's own persistent T3 home. Never the user's ~/.t3 and never T3CODE_HOME. */
export function defaultRelayHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  const homedir = homedirFor(env);
  const absolute = (value: string | undefined): string | undefined =>
    value?.trim() && p.isAbsolute(value.trim()) ? value.trim() : undefined;
  if (platform === "win32") {
    return p.join(absolute(env.LOCALAPPDATA) ?? p.join(homedir, "AppData", "Local"), "relay", "t3");
  }
  if (platform === "darwin") return p.join(homedir, "Library", "Application Support", "relay", "t3");
  return p.join(absolute(env.XDG_DATA_HOME) ?? p.join(homedir, ".local", "share"), "relay", "t3");
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function normalizeLoopbackHost(raw: unknown): string {
  if (typeof raw !== "string") fail("Invalid T3 server host in runtime file.");
  let host = raw.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1); // URL.hostname keeps brackets
  switch (host) {
    case "localhost":
    case "127.0.0.1":
    case "0.0.0.0":
    case "::":
      return "127.0.0.1";
    case "::1":
      return "::1";
    default:
      return fail("Refusing to connect to a non-loopback T3 host. Relay only talks to a local T3 server.");
  }
}

function parseRuntimeState(text: string, runtimePath: string, checkVersion = true): RuntimeState {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    fail(`Malformed T3 server runtime file at ${runtimePath}: not valid JSON.`);
  }
  if (!isRecord(data)) fail(`Malformed T3 server runtime file at ${runtimePath}: expected a JSON object.`);

  if ("version" in data && data.version !== 1) {
    fail(`Unsupported T3 runtime file version at ${runtimePath}; expected version 1.`);
  }
  if (
    checkVersion &&
    "serverVersion" in data &&
    (typeof data.serverVersion !== "string" || data.serverVersion !== EXPECTED_SERVER_VERSION)
  ) {
    const shown =
      typeof data.serverVersion === "string" && /^[0-9A-Za-z.\-]{1,32}$/.test(data.serverVersion)
        ? ` (${data.serverVersion})`
        : "";
    fail(`Unsupported T3 server version${shown} in ${runtimePath}; Relay expects v${EXPECTED_SERVER_VERSION}. Restart with T3 v${EXPECTED_SERVER_VERSION}.`);
  }

  const pid = data.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    fail(`Invalid pid in T3 server runtime file at ${runtimePath}.`);
  }
  const port = data.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    fail(`Invalid port in T3 server runtime file at ${runtimePath}.`);
  }
  const host = "host" in data && data.host !== undefined ? normalizeLoopbackHost(data.host) : "127.0.0.1";

  if ("origin" in data && data.origin !== undefined) {
    if (typeof data.origin !== "string") fail(`Invalid origin in T3 server runtime file at ${runtimePath}.`);
    let url: URL;
    try {
      url = new URL(data.origin);
    } catch {
      fail(`Invalid origin in T3 server runtime file at ${runtimePath}.`);
    }
    if (
      url.protocol !== "http:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      fail(`Invalid origin in T3 server runtime file at ${runtimePath}.`);
    }
    normalizeLoopbackHost(url.hostname);
    const originPort = url.port ? Number(url.port) : 80;
    if (originPort !== port) {
      fail(`T3 server runtime origin does not match its port in ${runtimePath}; refusing to trust it.`);
    }
  }

  const authority = host === "::1" ? "[::1]" : host;
  return { pid, host, port, authority, httpBaseUrl: `http://${authority}:${port}` };
}

function runtimePathFor(home: string): string {
  return path.join(home, "userdata", "server-runtime.json");
}

async function readRuntimeState(home: string): Promise<RuntimeState> {
  const runtimePath = runtimePathFor(home);
  let text: string;
  try {
    text = await readFile(runtimePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      fail(`No T3 server runtime file at ${runtimePath}; is the T3 server running? Start T3 Code, or run relay without --attach to use Relay's own server.`, "not-running");
    }
    fail(`Cannot read T3 server runtime file at ${runtimePath} (${errorCode(error)}).`);
  }
  const state = parseRuntimeState(text, runtimePath);
  if (!isProcessAlive(state.pid)) {
    fail(
      `Stale T3 server runtime file at ${runtimePath}: process ${state.pid} is not running. ` +
        `Restart T3 before connecting.`,
      "not-running",
    );
  }
  return state;
}

function codedError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

interface HttpResult {
  status: number;
  body: string;
}

/**
 * One direct loopback HTTP request via node:http. No fetch, no proxy env,
 * no redirect following (callers reject 3xx), bounded body, bounded time.
 */
function httpRequestOnce(args: {
  host: string;
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  maxBodyBytes: number;
}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const req = httpRequest(
      {
        host: args.host,
        port: args.port,
        method: args.method,
        path: args.path,
        agent: false,
        headers: { connection: "close", ...(args.headers ?? {}) },
      },
      (res) => {
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > args.maxBodyBytes) {
            req.destroy(codedError("response-too-large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
        res.on("error", reject);
      },
    );
    // For the whole request: a server that keeps sending a little must not hold Relay up either.
    const timer = setTimeout(() => req.destroy(codedError("request-timeout")), args.timeoutMs);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end();
  });
}

async function httpLoopback(state: RuntimeState, args: Parameters<typeof httpRequestOnce>[0]): Promise<HttpResult> {
  try {
    return await httpRequestOnce(args);
  } catch (error) {
    const code = errorCode(error);
    const detail = code === "request-timeout" ? "timed out" : code === "response-too-large" ? "response too large" : code;
    fail(`Cannot reach local T3 server at ${state.httpBaseUrl} (${detail}).`, code === "ECONNREFUSED" ? "not-running" : undefined);
  }
}

function descriptorRequest(state: RuntimeState, timeoutMs: number): Parameters<typeof httpRequestOnce>[0] {
  return {
    host: state.host,
    port: state.port,
    method: "GET",
    path: "/.well-known/t3/environment",
    headers: { accept: "application/json" },
    timeoutMs,
    maxBodyBytes: MAX_DESCRIPTOR_BYTES,
  };
}

function parseDescriptorDocument(
  state: RuntimeState,
  res: HttpResult,
): Record<string, unknown> & { environmentId: string } {
  if (res.status !== 200) {
    fail(
      `Local T3 server at ${state.httpBaseUrl} refused environment discovery (HTTP ${res.status})` +
        `${res.status >= 300 && res.status < 400 ? "; redirects are not followed" : ""}.`,
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    fail("Local T3 server returned a malformed environment descriptor.");
  }
  if (!isRecord(data)) fail("Local T3 server returned a malformed environment descriptor.");
  const environmentId = data.environmentId;
  if (
    typeof environmentId !== "string" ||
    environmentId.trim() !== environmentId ||
    environmentId.length === 0 ||
    environmentId.length > 128 ||
    /\s/.test(environmentId)
  ) {
    fail("Local T3 server returned an invalid environment descriptor (environmentId).");
  }
  return { ...data, environmentId };
}

/**
 * True when the descriptor comes from the server that owns this home. A stale
 * runtime file can name a pid and port that other processes have since reused.
 */
async function belongsToHome(home: string, environmentId: string): Promise<boolean> {
  let expected: string;
  try {
    expected = (await readFile(path.join(home, "userdata", "environment-id"), "utf8")).trim();
  } catch {
    return true; // nothing recorded to compare with
  }
  return !expected || expected === environmentId;
}

async function fetchDescriptor(home: string, state: RuntimeState, timeoutMs: number): Promise<Descriptor> {
  const data = parseDescriptorDocument(state, await httpLoopback(state, descriptorRequest(state, timeoutMs)));
  if (!(await belongsToHome(home, data.environmentId))) {
    fail(`Stale T3 server runtime file in ${home}: another server now answers at ${state.httpBaseUrl}. Restart T3 before connecting.`, "not-running");
  }
  return validateDescriptor(data);
}

function validateDescriptor(data: Record<string, unknown>): Descriptor {
  if (data.orchestrationProtocolVersion !== EXPECTED_ORCHESTRATION_PROTOCOL) {
    fail(
      `Unsupported T3 orchestration protocol from local server; expected ${EXPECTED_ORCHESTRATION_PROTOCOL}. ` +
        `Restart with T3 v${EXPECTED_SERVER_VERSION}.`,
    );
  }
  if (data.serverVersion !== EXPECTED_SERVER_VERSION) {
    fail(`Unsupported T3 server version from local server; expected v${EXPECTED_SERVER_VERSION}. Restart the server with T3 v${EXPECTED_SERVER_VERSION}.`);
  }
  return data as unknown as Descriptor;
}

function issueToken(
  exe: ResolvedExecutable,
  home: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string> {
  // Exactly the two scopes Relay needs for reads and turns; never broader.
  const args = [
    ...exe.prefixArgs,
    "auth", "session", "issue",
    "--base-dir", home,
    "--token-only",
    "--ttl", TOKEN_TTL,
    "--label", "relay",
    "--scope", SCOPES[0],
    "--scope", SCOPES[1],
  ];
  return new Promise((resolve, reject) => {
    execFile(
      exe.command,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024,
        signal,
        cwd,
        // Our own CLI invocation opts out of telemetry like the owned server child.
        env: { ...env, DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false" },
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "");
        const errText = String(stderr ?? "");
        if (error) {
          const errObj = error as { code?: unknown; killed?: boolean; signal?: unknown };
          const timedOut = errObj.killed === true && errObj.signal === "SIGTERM";
          const exitInfo =
            typeof errObj.code === "number"
              ? ` (exit ${errObj.code})`
              : timedOut
                ? " (timed out)"
                : "";
          reject(
            new HostError(
              `T3 could not issue an access token${exitInfo}${diagnosticDetail(errText, [out.trim()])}`,
            ),
          );
          return;
        }
        const token = out.trim();
        if (!token || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
          reject(new HostError("T3 CLI returned an invalid access token."));
          return;
        }
        resolve(token);
      },
    );
  });
}

async function requestTicket(state: RuntimeState, token: string, timeoutMs: number): Promise<string> {
  // Upstream procedure: /rpc first, plain endpoint only as a 404 fallback.
  const paths = ["/api/auth/websocket-ticket/rpc", "/api/auth/websocket-ticket"];
  for (const [i, ticketPath] of paths.entries()) {
    const res = await httpLoopback(state, {
      host: state.host,
      port: state.port,
      method: "POST",
      path: ticketPath,
      headers: { authorization: `Bearer ${token}`, "content-length": "0" },
      timeoutMs,
      maxBodyBytes: MAX_TICKET_BYTES,
    });
    if (res.status === 404 && i === 0) continue;
    if (res.status !== 200) {
      fail(
        `Local T3 server refused a WebSocket ticket (HTTP ${res.status})` +
          `${res.status >= 300 && res.status < 400 ? "; redirects are not followed" : ""}.`,
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(res.body);
    } catch {
      fail("Local T3 server returned a malformed WebSocket ticket response.");
    }
    const ticket = isRecord(data) ? data.ticket : undefined;
    if (typeof ticket !== "string" || !ticket || ticket.length > MAX_TOKEN_LENGTH || /\s/.test(ticket)) {
      fail("Local T3 server returned no usable WebSocket ticket.");
    }
    return ticket;
  }
  return fail("Local T3 server refused a WebSocket ticket (HTTP 404).");
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (childExited(child)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    child.once("exit", done);
    child.once("close", done);
  });
}

async function terminateChild(child: ChildProcess, shutdownMs: number): Promise<void> {
  if (childExited(child)) return;
  const exited = waitForExit(child);
  try {
    child.kill("SIGTERM");
  } catch {
    await exited;
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  const grace = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      resolve();
    }, shutdownMs);
  });
  await Promise.race([
    exited,
    grace.then(async () => {
      // Last resort: never hang close() forever on a stuck child handle.
      await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 2_000))]);
    }),
  ]);
  if (timer) clearTimeout(timer);
}

function appendBounded(current: string, chunk: Buffer): string {
  const text = `${current}${chunk.toString("utf8")}`;
  return text.length > 8_192 ? text.slice(-8_192) : text;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class LocalHost implements LocalT3Host {
  readonly owned: boolean;
  readonly kind: HostKind;
  readonly home: string;
  readonly #exe: ResolvedExecutable;
  readonly #cwd: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #timeouts: Timeouts;
  readonly #child: ChildProcess | null;
  readonly #killOnExit: () => void;
  /** Aborted by close(), which also stops a token command that is still running. */
  readonly #closing = new AbortController();
  #closePromise: Promise<void> | null = null;
  #prepareChain: Promise<void> = Promise.resolve();

  constructor(args: {
    kind: HostKind;
    home: string;
    exe: ResolvedExecutable;
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeouts: Timeouts;
    child: ChildProcess | null;
  }) {
    this.owned = args.child !== null;
    this.kind = args.kind;
    this.home = args.home;
    this.#exe = args.exe;
    this.#cwd = args.cwd;
    this.#env = args.env;
    this.#timeouts = args.timeouts;
    this.#child = args.child;
    // Last resort when Relay dies without close(), e.g. an uncaught error.
    this.#killOnExit = () => {
      if (this.#child && !childExited(this.#child)) this.#child.kill("SIGKILL");
    };
    if (this.#child) process.once("exit", this.#killOnExit);
  }

  prepare(): Promise<{ descriptor: Descriptor; httpBaseUrl: string; socketUrl: string }> {
    if (this.#closing.signal.aborted) return Promise.reject(new HostError("Host is closed."));
    const run = () => this.#prepareOnce();
    const task = this.#prepareChain.then(run, run);
    this.#prepareChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async #prepareOnce(): Promise<{ descriptor: Descriptor; httpBaseUrl: string; socketUrl: string }> {
    const open = () => { if (this.#closing.signal.aborted) fail("Host is closed."); };
    open();
    if (this.#child && childExited(this.#child)) {
      fail("Relay's server stopped unexpectedly; quit and run relay again to continue.");
    }
    // Refresh runtime + descriptor so a restarted local server is picked up.
    let state: RuntimeState;
    let descriptor: Descriptor;
    try {
      state = await readRuntimeState(this.home);
      descriptor = await fetchDescriptor(this.home, state, this.#timeouts.requestMs);
    } catch (error) {
      if (this.kind === "joined" && error instanceof HostError && error.reason === "not-running") {
        // The important part comes first: the status line may cut the rest.
        fail("Relay's server stopped; run relay again to continue (the window that started it closed; your chats are saved).", "not-running");
      }
      throw error;
    }
    if (this.#child && state.pid !== this.#child.pid) {
      fail("Owned T3 server runtime pid does not match the process Relay started; refusing to trust it.");
    }
    // Token is single-purpose (ticket minting) and never stored or returned.
    open();
    const token = await issueToken(this.#exe, this.home, this.#cwd, this.#env, this.#timeouts.tokenMs, this.#closing.signal)
      .catch((error: unknown) => { open(); throw error; });
    const ticket = await requestTicket(state, token, this.#timeouts.requestMs);
    open();
    const socketUrl =
      `ws://${state.authority}:${state.port}/ws` +
      `?orchestrationProtocol=${EXPECTED_ORCHESTRATION_PROTOCOL}&wsTicket=${encodeURIComponent(ticket)}`;
    return { descriptor, httpBaseUrl: state.httpBaseUrl, socketUrl };
  }

  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closing.abort();
    this.#closePromise = (async () => {
      // Only ever stop the child this host created. Attached servers and
      // their homes are left exactly as found.
      if (this.#child) {
        await terminateChild(this.#child, this.#timeouts.shutdownMs);
      }
      process.removeListener("exit", this.#killOnExit);
      // Only a temp home created by mkdtemp in openHost is removed.
      if (this.kind === "ephemeral") await removeTempHome(this.home);
    })();
    return this.#closePromise;
  }
}

async function removeTempHome(home: string): Promise<void> {
  try {
    // Windows can hold files for a moment after the server process is gone.
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* best-effort cleanup */
  }
}

async function readMarker(home: string): Promise<"valid" | "invalid" | "absent"> {
  try {
    const data: unknown = JSON.parse(await readFile(path.join(home, HOME_MARKER), "utf8"));
    return isRecord(data) && data.kind === "relay-t3-home" ? "valid" : "invalid";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "absent" : "invalid";
  }
}

async function homeEntries(home: string): Promise<string[] | null> {
  let info;
  try {
    info = await stat(home);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    fail(`Cannot inspect T3 home at ${home} (${errorCode(error)}).`);
  }
  if (!info.isDirectory()) fail(`Refusing to start T3 in ${home}: it exists and is not a directory.`);
  try {
    return await readdir(home);
  } catch (error) {
    fail(`Cannot read T3 home at ${home} (${errorCode(error)}).`);
  }
}

/** The real location of a path, also when its last parts do not exist yet. */
async function resolvedPath(p: string): Promise<string> {
  const full = path.resolve(p);
  try {
    return await realpath(full);
  } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(await resolvedPath(parent), path.basename(full));
  }
}

/**
 * Makes sure `home` is one Relay may run its own server in: an absent or empty
 * folder is created and marked, a marked one is reused, anything else refused.
 */
async function claimOwnHome(home: string, homedir: string): Promise<void> {
  if (isInsideOrEqual(await resolvedPath(home), await resolvedPath(path.join(homedir, ".t3")))) {
    fail(`Refusing to run Relay's own server in ${home}: that folder belongs to T3 Code. Choose another --t3-home.`);
  }
  // Another Relay window may be creating this home right now, so a marker that
  // is still being written gets a moment to appear.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const entries = await homeEntries(home);
    if (entries && entries.length > 0) {
      const marker = await readMarker(home);
      if (marker === "valid") return;
      if (marker === "invalid") {
        await sleep(50);
        continue;
      }
      await refuseUnmarkedHome(home);
    }
    try {
      await mkdir(home, { recursive: true, mode: 0o700 });
      await writeFile(
        path.join(home, HOME_MARKER),
        `${JSON.stringify({ kind: "relay-t3-home", version: 1, createdAt: new Date().toISOString() })}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      return;
    } catch (error) {
      if (errorCode(error) === "EEXIST") continue;
      fail(`Cannot create T3 home at ${home} (${errorCode(error)}).`);
    }
  }
  fail(`Refusing to use ${home}: its ${HOME_MARKER} marker is damaged. Existing data was left untouched.`);
}

async function refuseUnmarkedHome(home: string): Promise<never> {
  let pid: unknown;
  try {
    const parsed: unknown = JSON.parse(await readFile(runtimePathFor(home), "utf8"));
    pid = isRecord(parsed) ? parsed.pid : undefined;
  } catch {
    /* no readable runtime file: the general refusal below applies */
  }
  if (typeof pid === "number" && Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) {
    fail(`A T3 server is already running for home ${home}; refusing to start a second process against it.`);
  }
  return fail(
    `Refusing to start an isolated T3 server in existing non-empty home ${home}; ` +
      `choose an empty directory, or omit --t3-home to use Relay's own. Existing data was left untouched.`,
  );
}

/**
 * Cross-process lock held while a window starts the server. It is an OS file
 * lock taken through SQLite, so it disappears with a crashed process and never
 * goes stale. Returns null while another window holds it.
 */
async function tryStartLock(home: string): Promise<(() => void) | null> {
  const { DatabaseSync } = await import("node:sqlite");
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    db = new DatabaseSync(path.join(home, START_LOCK), { timeout: 0 });
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db?.close();
    const code = (error as { errcode?: unknown }).errcode;
    if (code === 5 || code === 6) return null; // SQLITE_BUSY, SQLITE_LOCKED
    return fail(`Cannot lock Relay's T3 home at ${home} (${errorCode(error)}).`);
  }
  const held = db;
  return () => held.close(); // closing rolls back and releases the lock
}

/**
 * Looks for a live server in a home Relay owns. A leftover runtime file (dead
 * pid, pid or port reused by another process) counts as "none"; "busy" means
 * the recorded process is alive but did not answer in time.
 */
async function probeOwnServer(home: string, timeoutMs: number): Promise<"running" | "none" | "busy"> {
  let state: RuntimeState;
  try {
    const runtimePath = runtimePathFor(home);
    state = parseRuntimeState(await readFile(runtimePath, "utf8"), runtimePath, false);
  } catch {
    return "none";
  }
  if (!isProcessAlive(state.pid)) return "none";
  let res: HttpResult;
  try {
    res = await httpRequestOnce(descriptorRequest(state, timeoutMs));
  } catch (error) {
    // HPE_*: something that does not speak HTTP. That or a huge reply is not T3, so the port was reused.
    const code = errorCode(error);
    return code === "ECONNREFUSED" || code === "response-too-large" || code.startsWith("HPE_") ? "none" : "busy";
  }
  let data: Record<string, unknown> & { environmentId: string };
  try {
    data = parseDescriptorDocument(state, res);
  } catch {
    return "none"; // some other program has this port now
  }
  if (!(await belongsToHome(home, data.environmentId))) return "none";
  validateDescriptor(data); // ours but unsupported: say so instead of starting a second one
  return "running";
}

/** Adds the project folder to a server another window started with its own folder. */
function addProject(
  exe: ResolvedExecutable,
  home: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      exe.command,
      [...exe.prefixArgs, "project", "add", "--base-dir", home, cwd],
      {
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
        cwd,
        env: { ...env, DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false" },
        encoding: "utf8",
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error || /ProjectAlreadyExists/.test(`${stdout}${stderr}`)) resolve(null);
        else resolve(errorCode(error));
      },
    );
  });
}

async function waitForOwnedReady(args: {
  child: ChildProcess;
  home: string;
  expectedPort: number;
  timeouts: Timeouts;
  spawnError: () => string | null;
  stderrTail: () => string;
  signal: AbortSignal | undefined;
}): Promise<void> {
  const { child, home, expectedPort, timeouts } = args;
  const deadline = Date.now() + timeouts.startupMs;
  let lastProblem = `${runtimePathFor(home)} not created yet`;
  while (Date.now() < deadline) {
    if (args.signal?.aborted) fail("Cancelled.");
    const spawnErr = args.spawnError();
    if (spawnErr) fail(`Isolated T3 server could not start (${spawnErr}).`);
    if (child.exitCode !== null || child.signalCode !== null) {
      const how =
        child.exitCode !== null ? `exit ${child.exitCode}` : `signal ${child.signalCode ?? "unknown"}`;
      fail(`Isolated T3 server exited before becoming ready (${how})${diagnosticDetail(args.stderrTail())}.`, "early-exit");
    }
    try {
      const state = await readRuntimeState(home);
      if (state.pid !== child.pid) {
        fail("Server runtime pid does not match the spawned process yet.");
      }
      if (state.port !== expectedPort) {
        fail(`Server runtime port ${state.port} does not match the requested port ${expectedPort}.`);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await fetchDescriptor(home, state, Math.min(timeouts.requestMs, Math.max(50, remaining)));
      const lateSpawnErr = args.spawnError();
      if (lateSpawnErr) fail(`Isolated T3 server could not start (${lateSpawnErr}).`);
      if (child.exitCode !== null || child.signalCode !== null) continue;
      return;
    } catch (error) {
      lastProblem = error instanceof HostError ? redactSecrets(error.message) : "server not ready yet";
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(timeouts.pollMs, remaining));
  }
  fail(
    `Timed out after ${timeouts.startupMs}ms waiting for the isolated T3 server to become ready. ` +
      `Last problem: ${redactSecrets(lastProblem)}`,
  );
}

interface Launch {
  exe: ResolvedExecutable;
  cwd: string;
  homedir: string;
  env: NodeJS.ProcessEnv;
  timeouts: Timeouts;
  info: (message: string) => void;
  warn: (message: string) => void;
  signal: AbortSignal | undefined;
}

/** Spawns T3 in a home Relay owns and waits until it answers. Stops the child on any failure. */
async function startServer(launch: Launch, home: string): Promise<ChildProcess> {
  const { exe, cwd, env, timeouts } = launch;
  const copilot = await resolveCopilotCommand(cwd, env);
  if (copilot.status === "found") {
    try {
      await seedOwnedSettings(home, copilot, launch.warn);
    } catch (error) {
      fail(`Cannot seed T3 settings in ${home} (${errorCode(error)}).`);
    }
  } else if (copilot.status === "unresolvable-shim") {
    launch.warn(`relay: Copilot could not be enabled: ${copilot.reason}`);
  }

  let port: number;
  try {
    port = await getFreePort();
  } catch (error) {
    fail(`Cannot allocate a loopback port for the isolated T3 server (${errorCode(error)}).`);
  }
  if (!port) fail("Cannot allocate a loopback port for the isolated T3 server.");
  if (launch.signal?.aborted) fail("Cancelled.");

  const serverArgs = [
    ...exe.prefixArgs,
    "--host", "127.0.0.1",
    "--no-browser",
    "--auto-bootstrap-project-from-cwd",
    "--base-dir", home,
    "--port", String(port),
  ];
  let spawnError: string | null = null;
  let stderrTail = "";
  let child: ChildProcess;
  try {
    child = spawn(exe.command, serverArgs, {
      shell: false,
      windowsHide: true,
      cwd,
      env: { ...env, DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    fail(`Cannot spawn the isolated T3 server (${errorCode(error)}).`);
  }
  child.on("error", (error) => {
    spawnError = errorCode(error);
  });
  child.stdout?.on("data", () => {
    /* Discard server banner/pairing output; never log it. */
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = appendBounded(stderrTail, chunk);
  });

  try {
    await waitForOwnedReady({
      child,
      home,
      expectedPort: port,
      timeouts,
      spawnError: () => spawnError,
      stderrTail: () => stderrTail,
      signal: launch.signal,
    });
    if (launch.signal?.aborted) fail("Cancelled.");
  } catch (error) {
    // A child that never spawned has no pid and will never emit "exit".
    if (child.pid !== undefined) await terminateChild(child, timeouts.shutdownMs);
    throw error;
  }
  return child;
}

async function openEphemeral(launch: Launch): Promise<LocalHost> {
  let home: string;
  try {
    home = await mkdtemp(path.join(os.tmpdir(), "relay-t3-"));
  } catch (error) {
    fail(`Cannot create a temporary isolated T3 home (${errorCode(error)}).`);
  }
  launch.info("relay: starting a throwaway T3 server; its chats are deleted when you quit");
  try {
    const child = await startServer(launch, home);
    return new LocalHost({ ...launch, kind: "ephemeral", home, child });
  } catch (error) {
    await removeTempHome(home);
    throw error;
  }
}

async function joinOwn(launch: Launch, home: string): Promise<LocalHost> {
  launch.info(`relay: using Relay's own T3 server, already running (chats saved in ${home})`);
  const problem = await addProject(launch.exe, home, launch.cwd, launch.env, launch.timeouts.tokenMs, launch.signal);
  if (launch.signal?.aborted) fail("Cancelled.");
  if (problem) launch.warn(`relay: could not add ${launch.cwd} as a project (${problem}); pick another with Ctrl+B`);
  return new LocalHost({ ...launch, kind: "joined", home, child: null });
}

/** Starts Relay's persistent server, or joins the one another window is running or starting. */
async function openOwn(launch: Launch, home: string): Promise<LocalHost> {
  const { timeouts } = launch;
  await claimOwnHome(home, launch.homedir);
  // Long enough for another window's whole start attempt to finish or fail.
  const deadline = Date.now() + timeouts.startupMs + timeouts.shutdownMs;
  let firstEarlyExit: number | undefined;
  let announced = false;
  for (;;) {
    if (launch.signal?.aborted) fail("Cancelled.");
    const probeMs = Math.min(timeouts.requestMs, 3_000);
    if ((await probeOwnServer(home, probeMs)) === "running") return joinOwn(launch, home);
    const release = await tryStartLock(home);
    if (release) {
      try {
        // The previous lock holder may have finished between the probe and the lock.
        const status = await probeOwnServer(home, probeMs);
        if (status === "running") return await joinOwn(launch, home);
        if (status === "none") {
          if (!announced) launch.info(`relay: starting Relay's own T3 server (chats saved in ${home})`);
          announced = true;
          const child = await startServer(launch, home);
          return new LocalHost({ ...launch, kind: "started", home, child });
        }
      } catch (error) {
        // A window that just closed may still be releasing T3's own data lock, for as long as
        // it gives its server to stop.
        if (!(error instanceof HostError) || error.reason !== "early-exit") throw error;
        firstEarlyExit ??= Date.now();
        if (Date.now() - firstEarlyExit >= timeouts.shutdownMs) throw error;
      } finally {
        release();
      }
    }
    if (Date.now() >= deadline) {
      fail(`Relay's own T3 server in ${home} is running or starting but does not answer. Close other Relay windows and try again.`);
    }
    await sleep(timeouts.pollMs);
  }
}

export async function openHost(options: OpenHostOptions): Promise<LocalT3Host> {
  if (!options || typeof options.cwd !== "string" || !options.cwd.trim()) {
    fail("openHost requires a cwd working directory.");
  }
  const mode = options.mode ?? (options.start ? "own" : "attach");
  const env = options.env ?? process.env;
  const homedir = homedirFor(env);
  const cwd = toAbsolute(options.cwd, homedir, process.cwd());
  let cwdInfo;
  try {
    cwdInfo = await stat(cwd);
  } catch {
    fail(`Working directory does not exist: ${cwd}.`);
  }
  if (!cwdInfo.isDirectory()) fail(`Working directory is not a directory: ${cwd}.`);
  if (options.signal?.aborted) fail("Cancelled.");
  const explicitHome = options.home?.trim() ? toAbsolute(options.home, homedir, cwd) : undefined;
  if (mode === "ephemeral" && explicitHome) fail("A throwaway server cannot use an explicit home.");

  const timeouts = resolveTimeouts(options);
  const exe = await resolveExecutable(options, cwd, homedir, env);
  const launch: Launch = {
    exe,
    cwd,
    homedir,
    env,
    timeouts,
    info: options.onInfo ?? (() => undefined),
    warn: options.onWarning ?? ((message) => process.stderr.write(`${message}\n`)),
    signal: options.signal,
  };

  if (mode === "ephemeral") return openEphemeral(launch);
  const ownHome = explicitHome ?? defaultRelayHome(env);
  if (mode === "own") return openOwn(launch, ownHome);
  // A home Relay created is always handled as Relay's own, never as the user's.
  if (mode === "auto" && explicitHome && (await readMarker(explicitHome)) === "valid") return openOwn(launch, ownHome);

  const home = resolveHome(options, cwd, homedir, env);
  try {
    // Eagerly validate runtime + descriptor so misconfiguration fails at
    // startup instead of on the first connection attempt. No token yet.
    await fetchDescriptor(home, await readRuntimeState(home), timeouts.requestMs);
  } catch (error) {
    if (options.signal?.aborted) fail("Cancelled.");
    if (mode === "attach" || !(error instanceof HostError)) throw error;
    if (error.reason !== "not-running") launch.info(`relay: not using T3 Code in ${home}: ${error.message}`);
    return openOwn(launch, ownHome);
  }
  if (options.signal?.aborted) fail("Cancelled.");
  launch.info(`relay: using your running T3 Code (${home})`);
  return new LocalHost({ ...launch, kind: "attached", home, child: null });
}
