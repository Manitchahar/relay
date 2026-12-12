import { realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Controller, Engine, Host, View } from "./api.ts";
import { createDemo, SEED_THREAD_ID } from "./demo.ts";
import type { HostMode } from "./host.ts";
import { sanitizeControlText, toGraphemes } from "./ui/text.ts";

// ---------------------------------------------------------------------------
// G entry point: parse flags, wire host -> engine -> controller -> UI.
// Live modules (B/C/E/F) are loaded dynamically so --help, argument errors
// and the offline demo work even when a live module is not present yet.
// Rendering uses Ink with exitOnCtrlC disabled: the UI owns Ctrl+C/Ctrl+Q
// (F) and asks us to quit through controller.onQuit; SIGINT/SIGTERM are a
// second path. Every path funnels into one idempotent teardown:
// unmount UI, dispose controller, close engine, close owned host.
// ---------------------------------------------------------------------------

const SUMMARY_MAX_CODE_POINTS = 200;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** One trimmed line with no control characters, safe to print to a terminal. */
function cleanSingleLine(text: string): string {
  return sanitizeControlText(text, { multiline: false }).replace(CONTROL_RE, "").trim();
}

/** At most `max` code points, stopping at a grapheme boundary when one straddles the cut. */
function takeCodePoints(text: string, max: number): string {
  if (max <= 0) return "";
  let out = "";
  let used = 0;
  for (const grapheme of toGraphemes(text)) {
    const count = [...grapheme].length;
    if (used + count > max) break;
    out += grapheme;
    used += count;
  }
  return out;
}

export class UsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    // Messages echo argv (unknown option / extra argument); never let that
    // echo carry terminal control characters or grow without bound.
    super(takeCodePoints(cleanSingleLine(message), SUMMARY_MAX_CODE_POINTS).trimEnd());
    this.name = "UsageError";
  }
}

export interface CliOptions {
  demo: boolean;
  /** Force Relay's own server even when T3 Code is running. */
  start: boolean;
  /** Require a T3 server that is already running. */
  attach: boolean;
  /** Own server in a temporary home that is deleted on quit. */
  ephemeral: boolean;
  t3Home?: string;
  t3Bin?: string;
  project: string;
  help: boolean;
}

export const HELP_TEXT = `Relay terminal — continue one T3 thread across harnesses

Usage:
  relay [options] [project]
  relay --demo [project]

Without options, Relay attaches to your running T3 Code. If it is not running,
Relay starts its own T3 server, or joins the one another Relay window started.
Relay's own server keeps its chats and settings between runs, separate from
T3 Code's, and stops when the window that started it closes.

Options:
  --demo            Offline deterministic demo (no T3 server, no network).
                    Two fixture harnesses; type "approval demo" or
                    "quota demo", or Tab to the other harness and send
                    to see a same-thread handoff.
  --start           Use Relay's own T3 server even if T3 Code is running.
  --attach          Only use a T3 server that is already running; fail if
                    there is none.
  --ephemeral       Start a throwaway T3 server. Its chats are deleted when
                    you quit.
  --t3-home <path>  Use this T3 home. Relay starts a server only in a new or
                    empty folder, or in one it created earlier. With
                    --attach, the home of the running server.
  --t3-bin <path>   Explicit T3 executable (default: T3 Code 0.1.15,
                    downloaded once on first use).
  -h, --help        Show this help and exit.

Arguments:
  [project]         Project folder. Defaults to the current directory.
                    Must match a T3 project (normalized); Relay never
                    silently picks an unrelated folder.

Keys: Enter send, Tab/Shift+Tab harness, Ctrl+B threads, Ctrl+P actions,
Ctrl+R requests, F1/? help, Ctrl+J newline, Ctrl+Q quit. Ctrl+C is handled by the UI.

Exit codes: 0 quit/help, 1 startup/runtime failure, 2 usage error or
no interactive terminal, 130 interrupted while starting. --demo cannot combine
with the server options, --attach with --start/--ephemeral, or --ephemeral
with --t3-home.
`;

const VALUE_FLAGS = new Map<string, "t3Home" | "t3Bin">([
  ["--t3-home", "t3Home"],
  ["--t3-bin", "t3Bin"],
]);

export function parseArgs(argv: readonly string[], cwd: string = process.cwd()): CliOptions {
  const opts: CliOptions = { demo: false, start: false, attach: false, ephemeral: false, project: resolve(cwd), help: false };
  const seen = new Set<string>();
  let positional: string | undefined;
  let onlyPositional = false;

  const take = (flag: string): void => {
    if (seen.has(flag)) throw new UsageError(`duplicate option ${flag}`);
    seen.add(flag);
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!onlyPositional && arg === "--") { onlyPositional = true; continue; }
    if (!onlyPositional && (arg === "-h" || arg === "--help")) {
      take("--help");
      opts.help = true;
      continue;
    }
    if (!onlyPositional && arg.startsWith("-") && arg !== "-") {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      if (flag === "--demo" || flag === "--start" || flag === "--attach" || flag === "--ephemeral") {
        take(flag);
        if (inline !== undefined) throw new UsageError(`${flag} does not take a value`);
        opts[flag.slice(2) as "demo" | "start" | "attach" | "ephemeral"] = true;
        continue;
      }
      const key = VALUE_FLAGS.get(flag);
      if (key) {
        take(flag);
        let value = inline;
        if (value === undefined) {
          const next = argv[i + 1];
          if (next === undefined || (next.startsWith("-") && next !== "-")) {
            throw new UsageError(`${flag} requires a path value`);
          }
          value = next;
          i++;
        }
        if (!value.trim()) throw new UsageError(`${flag} requires a non-empty path`);
        opts[key] = resolve(cwd, value);
        continue;
      }
      throw new UsageError(`unknown option ${flag}`);
    }
    if (positional !== undefined) throw new UsageError(`unexpected extra argument ${arg}`);
    positional = arg;
  }

  if (positional !== undefined) {
    if (!positional.trim()) throw new UsageError("project path must not be empty");
    opts.project = resolve(cwd, positional);
  }
  if (opts.demo && (opts.start || opts.attach || opts.ephemeral || opts.t3Home !== undefined || opts.t3Bin !== undefined)) {
    throw new UsageError("--demo cannot be combined with --start, --attach, --ephemeral, --t3-home, or --t3-bin");
  }
  if (opts.attach && (opts.start || opts.ephemeral)) {
    throw new UsageError("--attach cannot be combined with --start or --ephemeral");
  }
  if (opts.ephemeral && opts.t3Home !== undefined) {
    throw new UsageError("--ephemeral cannot be combined with --t3-home");
  }
  return opts;
}

export function hostMode(opts: CliOptions): HostMode {
  if (opts.attach) return "attach";
  if (opts.ephemeral) return "ephemeral";
  return opts.start ? "own" : "auto";
}

export interface InkApp {
  unmount(): void;
  waitUntilExit(): Promise<void>;
}

export interface LaunchedStack {
  host?: Host;
  engine: Engine;
  controller: Controller;
  app: InkApp;
}

export interface LaunchIo {
  /** One line for the user, shown before the UI takes over the screen. */
  notify: (message: string) => void;
  /** Aborted when the user interrupts a launch in progress. */
  signal: AbortSignal;
}

export type LaunchStack = (opts: CliOptions, io: LaunchIo) => Promise<LaunchedStack>;

export interface RunIo {
  cwd?: string;
  /** Defaults to stdin && stdout TTY detection. */
  isTTY?: boolean;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  /** Test seam; defaults to the real host/demo wiring below. */
  launch?: LaunchStack;
  /** Test seam; defaults to stat()-ing the project directory. */
  checkProject?: (project: string) => Promise<void>;
  /** Register SIGINT/SIGTERM handlers. Defaults to true. */
  signals?: boolean;
  /** Test seam: how long one teardown step may take; see StepLimits. */
  limits?: StepLimits;
}

/** Longest wait for each teardown step, in ms. */
export interface StepLimits {
  /** UI, controller and connection: nothing is lost by moving on. */
  step: number;
  /** Stopping T3's server. Its own grace period plus a kill takes up to about 7 s. */
  host: number;
}
const STEP_LIMITS: StepLimits = { step: 3_000, host: 15_000 };

/** One printable line. Errors can quote paths and server text, so controls are removed. */
const firstLine = (e: unknown): string =>
  takeCodePoints(cleanSingleLine((e instanceof Error ? e.message : String(e)).trimStart().split(/\r?\n/)[0]!), 600);

/** Format a single sanitized summary line printed after leaving the alternate screen. */
export function formatExitSummary(view: View): string {
  const thread = cleanSingleLine(view.thread) || "new thread";
  const active = view.harnesses.find((h) => h.id === view.selected);
  const rawHarness = active?.label ?? view.selected ?? "";
  const harness = rawHarness ? cleanSingleLine(rawHarness) : "";
  const summary = harness ? `relay · ${thread} · ${harness}` : `relay · ${thread}`;
  if ([...summary].length <= SUMMARY_MAX_CODE_POINTS) return summary;
  // Bound the whole line, then trim so the cut cannot leave trailing
  // whitespace or a dangling "·" separator.
  let bounded = takeCodePoints(summary, SUMMARY_MAX_CODE_POINTS).trimEnd();
  while (bounded.endsWith("·")) bounded = bounded.slice(0, -1).trimEnd();
  return bounded;
}

async function defaultCheckProject(project: string): Promise<void> {
  const info = await stat(project);
  if (!info.isDirectory()) throw new Error("not a directory");
}

async function defaultLaunch(opts: CliOptions, io: LaunchIo): Promise<LaunchedStack> {
  const [{ createController }, ui, ink, react] = await Promise.all([
    import("./controller.ts"),
    import("./ui/index.tsx"),
    import("ink"),
    import("react"),
  ]);
  const Terminal = (ui as { Terminal?: unknown; default?: unknown }).Terminal ??
    (ui as { default?: unknown }).default;
  if (typeof Terminal !== "function") {
    throw new Error("terminal UI module does not export Terminal");
  }
  let host: Host | undefined;
  let engine: Engine;
  if (opts.demo) {
    engine = createDemo(opts.project);
  } else {
    const [{ openHost }, { connect }] = await Promise.all([
      import("./host.ts"),
      import("./t3/index.ts"),
    ]);
    host = await openHost({
      cwd: opts.project,
      ...(opts.t3Home !== undefined ? { home: opts.t3Home } : {}),
      ...(opts.t3Bin !== undefined ? { bin: opts.t3Bin } : {}),
      mode: hostMode(opts),
      install: true,
      onInfo: io.notify,
      onWarning: io.notify,
      signal: io.signal,
    });
    try {
      engine = await connect(host);
      if (io.signal.aborted) {
        await engine.close();
        throw new Error("Cancelled.");
      }
    } catch (e) {
      await host?.close().catch(() => {});
      throw e;
    }
  }
  const controller = createController(engine, opts.project, undefined, opts.demo ? SEED_THREAD_ID : undefined);
  const useAltScreen = Boolean(process.stdout.isTTY);
  const app = ink.render(
    react.createElement(Terminal as never, { controller }),
    {
      exitOnCtrlC: false,
      ...(useAltScreen ? { alternateScreen: true, interactive: true } : {}),
    },
  ) as unknown as InkApp;
  return { ...(host ? { host } : {}), engine, controller, app };
}

export interface TeardownGuard {
  done: boolean;
  running?: Promise<boolean>;
}

/**
 * Run teardown steps once, in order, continuing past a step that fails or hangs: whatever happens to
 * the connection, the server Relay started must still be stopped. A repeated call waits for the first.
 * Resolves to false when stopping the server did not finish in time.
 */
export function teardownStack(
  stack: LaunchedStack,
  guard: TeardownGuard = { done: false },
  limits: StepLimits = STEP_LIMITS,
): Promise<boolean> {
  guard.done = true;
  return guard.running ??= (async () => {
    const steps: Array<readonly [number, () => Promise<void> | void]> = [
      [limits.step, () => stack.app.unmount()],
      [limits.step, () => stack.controller.dispose()],
      [limits.step, () => stack.engine.close()],
      [limits.host, () => stack.host?.close()],
    ];
    let stopped = true; // after the loop: how the last step, stopping the server, went
    for (const [ms, step] of steps) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), ms); });
      try {
        stopped = await Promise.race([Promise.resolve(step()).then(() => true as const), late]);
      } catch {
        stopped = true; // it failed, but it is over; keep tearing down the rest
      } finally {
        clearTimeout(timer);
      }
    }
    return stopped;
  })();
}

export async function runMain(argv: readonly string[], io: RunIo = {}): Promise<number> {
  const writeOut = io.writeOut ?? ((s: string) => process.stdout.write(s));
  const writeErr = io.writeErr ?? ((s: string) => process.stderr.write(s));

  let opts: CliOptions;
  try {
    opts = parseArgs(argv, io.cwd ?? process.cwd());
  } catch (e) {
    if (e instanceof UsageError) {
      writeErr(`relay: ${e.message}\nRun with --help for usage.\n`);
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    writeOut(HELP_TEXT);
    return 0;
  }
  const interactive = io.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive) {
    writeErr("relay: needs an interactive terminal (stdin and stdout must be a TTY). Run inside a terminal, or use --help.\n");
    return 2;
  }
  try {
    await (io.checkProject ?? defaultCheckProject)(opts.project);
  } catch (e) {
    writeErr(`relay: project ${cleanSingleLine(opts.project)}: ${firstLine(e)}\n`);
    return 2;
  }

  // Signals count from here on: an interrupted start must still stop the server it spawned.
  const signals: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const interrupted = new AbortController();
  const useSignals = io.signals ?? true;
  let onSignal = (): void => interrupted.abort();
  const signalListener = (): void => onSignal();
  const offSignals = (): void => {
    for (const sig of signals) process.removeListener(sig, signalListener);
  };
  if (useSignals) {
    for (const sig of signals) process.on(sig, signalListener);
  }

  let stack: LaunchedStack;
  try {
    stack = await (io.launch ?? defaultLaunch)(opts, {
      notify: (message) => writeErr(`${cleanSingleLine(message)}\n`),
      signal: interrupted.signal,
    });
  } catch (e) {
    offSignals();
    if (interrupted.signal.aborted) return 130;
    writeErr(`relay: ${firstLine(e)}\n`);
    return 1;
  }

  let finish!: (code: number) => void;
  const finished = new Promise<number>((r) => { finish = r; });
  let settled = false;
  const settle = (code: number): void => {
    if (settled) return;
    settled = true;
    finish(code);
  };
  const offQuit = stack.controller.onQuit(() => settle(0));
  onSignal = () => settle(0);
  if (interrupted.signal.aborted) settle(130);

  let code = 0;
  let failure = "";
  try {
    code = await Promise.race([
      stack.app.waitUntilExit().then(() => 0),
      finished,
    ]);
  } catch (e) {
    failure = firstLine(e); // printed once the UI has given the screen back
    code = 1;
  } finally {
    offQuit();
    let summary = "";
    try {
      summary = formatExitSummary(stack.controller.getView());
    } catch {
      // Test doubles may throw from getView(); omit exit summary when unavailable.
    }
    const stopped = await teardownStack(stack, undefined, io.limits);
    offSignals(); // kept until the server is stopped, so a second signal cannot orphan it
    if (failure) writeErr(`relay: ${failure}\n`);
    if (!stopped) writeErr("relay: T3's server did not stop in time and may still be running.\n");
    if (summary) {
      writeOut(`${summary}\n`);
    }
  }
  return code;
}

/** npm's global `relay` command reaches this file through a symlink, so compare real paths. */
function isEntryPoint(entry: string | undefined): boolean {
  if (!entry) return false;
  try {
    return realpathSync.native(entry) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  runMain(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
      // Something that would not close may still hold the process open after everything else is done.
      setTimeout(() => process.exit(code), 1_000).unref();
    },
    (e: unknown) => {
      process.stderr.write(`relay: ${firstLine(e)}\n`);
      process.exitCode = 1;
    },
  );
}
