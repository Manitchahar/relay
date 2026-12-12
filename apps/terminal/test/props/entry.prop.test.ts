// B43–B47: entry point (link invocation, argv, teardown/exit codes, exit
// summary) and the demo engine behaving like the real one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Engine, Snapshot, View } from "../../src/api.ts";
import { createDemo } from "../../src/demo.ts";
import {
  formatExitSummary,
  HELP_TEXT,
  parseArgs,
  runMain,
  teardownStack,
  UsageError,
  type CliOptions,
  type LaunchedStack,
  type LaunchStack,
} from "../../src/main.tsx";
import { fc, options } from "./support.ts";

const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/;
const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const cmd = (v: unknown): OrchestrationV2Command => v as OrchestrationV2Command;
const sel = (instanceId: string, model: string): ModelSelection =>
  ({ instanceId, model }) as unknown as ModelSelection;

/** Deterministic shuffle (mulberry32) so generated permutations replay exactly. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let a = seed >>> 0;
  const rnd = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const wordArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,9}$/);
const pathWordArb = fc.stringMatching(/^[a-z][a-z0-9/.-]{0,12}$/);
const ctrlFragArb = fc.oneof(
  fc.constant("\u001b[31m"), fc.constant("\u0007"), fc.constant("\n"),
  fc.constant("\r"), fc.constant("\u0000"), fc.constant("\u0085"),
  fc.constant("\u202e"), fc.constant("\u001b]0;pwn\u0007"),
);

// ---------------------------------------------------------------------------
// B43: started through a link (how npm installs global commands)
// ---------------------------------------------------------------------------

interface EntryStats { chained: number; fileLinks: number; fileLinkSkips: number; relative: number; lowerDrive: number }
const entryStats: EntryStats = { chained: 0, fileLinks: 0, fileLinkSkips: 0, relative: 0, lowerDrive: 0 };

/** Junction chain of `depth` dir links in a dir whose name has spaces + Unicode. */
async function junctionEntry(dir: string, depth: number): Promise<string> {
  let target = join(APP_ROOT, "src");
  for (let i = 0; i < depth; i++) {
    const link = join(dir, `link ${i} ä`);
    await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    target = link;
  }
  return join(target, "main.tsx");
}

/** File-symlink chain; on Windows this may need privileges, so callers may skip. */
async function fileLinkEntry(dir: string, depth: number): Promise<string> {
  let target = join(APP_ROOT, "src", "main.tsx");
  for (let i = 0; i < depth; i++) {
    const link = join(dir, `relay link ${i} ä.tsx`);
    await symlink(target, link, "file");
    target = link;
  }
  return target;
}

test("B43: --help works however the same entry file is reached, import never starts the app", async () => {
  let runIdx = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        depthSeed: fc.integer({ min: 0, max: 2 }),
        wantFileLink: fc.boolean(),
        styleSeed: fc.integer({ min: 0, max: 2 }),
      }),
      async ({ depthSeed, wantFileLink, styleSeed }) => {
        // The invocation style comes from the generated input (styleSeed), so the
        // mandatory examples below always cover every style in a handful of spawns.
        const idx = runIdx++;
        const depth = [2, 3, 2][idx % 3]! + (depthSeed === 0 ? 1 : 0);
        const style = ["absolute", "relative", "lower-drive"][styleSeed]!;
        const dir = await mkdtemp(join(tmpdir(), "relay prop ünïcödé-"));
        try {
          let entry: string;
          if (wantFileLink) {
            try {
              entry = await fileLinkEntry(dir, depth);
              entryStats.fileLinks++;
            } catch (e) {
              // File symlinks need privileges on Windows; junctions cover the same rule.
              entryStats.fileLinkSkips++;
              console.log(`B43: file symlink unavailable (${(e as NodeJS.ErrnoException).code ?? e}); using junction`);
              entry = await junctionEntry(dir, depth);
            }
          } else {
            entry = await junctionEntry(dir, depth);
          }
          if (depth >= 2) entryStats.chained++;
          let entryArg = entry;
          if (style === "relative") {
            entryArg = relative(APP_ROOT, entry);
            entryStats.relative++;
          } else if (style === "lower-drive" && process.platform === "win32" && /^[A-Z]:[\\/]/.test(entry)) {
            entryArg = entry[0]!.toLowerCase() + entry.slice(1);
            entryStats.lowerDrive++;
          }
          const run = spawnSync(process.execPath, ["--import", "tsx", entryArg, "--help"], {
            cwd: APP_ROOT, encoding: "utf8", timeout: 30_000,
          });
          assert.equal(run.error, undefined, String(run.error));
          assert.equal(run.status, 0, `entry=${entryArg} stderr=${run.stderr}`);
          assert.match(run.stdout, /Usage:/);
          assert.match(run.stdout, /--demo/);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    ),
    options<[{ depthSeed: number; wantFileLink: boolean; styleSeed: number }]>(4, { // one more than the examples, so a random case still runs
      examples: [
        [{ depthSeed: 0, wantFileLink: true, styleSeed: 0 }], // how npm links a global command outside Windows
        [{ depthSeed: 1, wantFileLink: false, styleSeed: 1 }],
        [{ depthSeed: 2, wantFileLink: false, styleSeed: 2 }],
      ],
    }),
  );
  assert.ok(entryStats.chained > 0, "expected at least one chained-link invocation");
  assert.ok(entryStats.relative > 0, "expected at least one relative invocation");
  if (process.platform !== "win32") assert.ok(entryStats.fileLinks > 0, "expected a file-link invocation");
  if (process.platform === "win32") assert.ok(entryStats.lowerDrive > 0, "expected a lower-case drive-letter invocation");

  // Importing (not executing) the module through links must never start the app.
  const dir = await mkdtemp(join(tmpdir(), "relay prop import ä-"));
  try {
    const entry = await junctionEntry(dir, 2);
    const importer = join(dir, "importer.mjs");
    await writeFile(importer, `await import(${JSON.stringify(pathToFileURL(entry).href)});\nawait new Promise((r) => setTimeout(r, 300));\nconsole.log("IMPORTED_OK");\n`);
    const run = spawnSync(process.execPath, ["--import", "tsx", importer], {
      cwd: APP_ROOT, encoding: "utf8", timeout: 30_000,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /IMPORTED_OK/);
    assert.doesNotMatch(run.stdout, /Usage:/);
    assert.equal(run.stderr, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// B44: parseArgs — any argv yields options obeying the rules, or UsageError
// ---------------------------------------------------------------------------

const tokenArb = fc.oneof(
  fc.constantFrom("--demo", "--start", "--attach", "--ephemeral", "--help", "-h", "--", "-", "--unknown", "-x"),
  fc.constantFrom("--t3-home", "--t3-bin"),
  wordArb.map((w) => `--t3-home=${w}`),
  fc.tuple(ctrlFragArb, wordArb, wordArb).map(([c, a, b]) => `--${a}${c}${b}`),
  fc.tuple(ctrlFragArb, wordArb, wordArb).map(([c, a, b]) => `--${a}${c}${b}`),
  fc.tuple(wordArb, ctrlFragArb).map(([w, c]) => `${w}${c}`),
  wordArb,
  fc.constantFrom("", " ", "\u0000abc", "ünïcödé ✦", "--t3-bin=", "--demo=1"),
);
const argvArb = fc.array(tokenArb, { maxLength: 10 });

const parseStats = { ok: 0, usage: 0 };

test("B44: any argument list either parses within the rules or throws only UsageError", async () => {
  const cwd = resolve(APP_ROOT, "prop-base");
  await fc.assert(
    fc.property(argvArb, (argv) => {
      let opts: CliOptions;
      try {
        opts = parseArgs(argv, cwd);
      } catch (e) {
        parseStats.usage++;
        assert.ok(e instanceof UsageError, `argv=${JSON.stringify(argv)} threw ${String(e)}`);
        assert.equal((e as UsageError).exitCode, 2);
        assert.ok(!CTRL_RE.test((e as Error).message), `error carries controls: ${JSON.stringify((e as Error).message)} argv=${JSON.stringify(argv)}`);
        return;
      }
      parseStats.ok++;
      for (const k of ["demo", "start", "attach", "ephemeral", "help"] as const) {
        assert.equal(typeof opts[k], "boolean", k);
      }
      assert.ok(isAbsolute(opts.project), opts.project);
      if (opts.t3Home !== undefined) assert.ok(isAbsolute(opts.t3Home), opts.t3Home);
      if (opts.t3Bin !== undefined) assert.ok(isAbsolute(opts.t3Bin), opts.t3Bin);
      assert.ok(!(opts.demo && (opts.start || opts.attach || opts.ephemeral || opts.t3Home !== undefined || opts.t3Bin !== undefined)), JSON.stringify(opts));
      assert.ok(!(opts.attach && (opts.start || opts.ephemeral)), JSON.stringify(opts));
      assert.ok(!(opts.ephemeral && opts.t3Home !== undefined), JSON.stringify(opts));
    }),
    options<[string[]]>(200, { examples: [[["--demo"]], [["--unknown"]]] }),
  );
  assert.ok(parseStats.ok > 0 && parseStats.usage > 0, `both outcomes must occur: ${JSON.stringify(parseStats)}`);
});

test("B44: error text is free of control characters even when the offending argument carries them", async () => {
  await fc.assert(
    fc.property(
      fc.record({ kind: fc.integer({ min: 0, max: 2 }), ctrl: ctrlFragArb, a: wordArb, b: wordArb }),
      ({ kind, ctrl, a, b }) => {
        const argv =
          kind === 0 ? [`--${a}${ctrl}${b}`] :
          kind === 1 ? ["proj", `${a}${ctrl}${b}`] :
          [`--nope${ctrl}`, `${a}${ctrl}`];
        assert.throws(
          () => parseArgs(argv, resolve(APP_ROOT, "prop-base")),
          (e: unknown) => e instanceof UsageError && !CTRL_RE.test(e.message),
          `argv=${JSON.stringify(argv)}`,
        );
      },
    ),
    options(100),
  );
});

type ValidMode = "plain" | "demo" | "start" | "attach" | "ephemeral";
const validArb = fc.record({
  mode: fc.oneof(fc.constant("plain"), fc.constant("demo"), fc.constant("start"), fc.constant("attach"), fc.constant("ephemeral")),
  help: fc.boolean(),
  positional: fc.option(wordArb, { nil: undefined }),
  home: fc.option(pathWordArb, { nil: undefined }),
  bin: fc.option(pathWordArb, { nil: undefined }),
  homeEq: fc.boolean(),
  binEq: fc.boolean(),
  seed1: fc.integer({ min: 0, max: 2147483647 }),
  seed2: fc.integer({ min: 0, max: 2147483647 }),
});

test("B44: order of independent flags does not matter", async () => {
  const cwd = resolve(APP_ROOT, "prop-base");
  await fc.assert(
    fc.property(validArb, (m) => {
      const mode: ValidMode = m.mode;
      const home = mode === "demo" || mode === "ephemeral" ? undefined : m.home;
      const bin = mode === "demo" ? undefined : m.bin;
      // Shuffle whole units: a space-separated flag and its value stay together.
      const units: string[][] = [];
      if (mode !== "plain") units.push([`--${mode}`]);
      if (home !== undefined) units.push(m.homeEq ? [`--t3-home=${home}`] : ["--t3-home", home]);
      if (bin !== undefined) units.push(m.binEq ? [`--t3-bin=${bin}`] : ["--t3-bin", bin]);
      if (m.help) units.push(["--help"]);
      if (m.positional !== undefined) units.push([m.positional]);
      const tokens = units.flat();
      const expected: CliOptions = {
        demo: mode === "demo", start: mode === "start", attach: mode === "attach",
        ephemeral: mode === "ephemeral", project: m.positional !== undefined ? resolve(cwd, m.positional) : resolve(cwd),
        help: m.help,
        ...(home !== undefined ? { t3Home: resolve(cwd, home) } : {}),
        ...(bin !== undefined ? { t3Bin: resolve(cwd, bin) } : {}),
      };
      assert.deepEqual(parseArgs(tokens, cwd), expected);
      assert.deepEqual(parseArgs(shuffled(units, m.seed1).flat(), cwd), expected);
      assert.deepEqual(parseArgs(shuffled(units, m.seed2).flat(), cwd), expected);
    }),
    options(150),
  );
});

const CONFLICTS: string[][] = [
  ["--demo", "--start"], ["--demo", "--attach"], ["--demo", "--ephemeral"],
  ["--demo", "--t3-home", "home-x"], ["--demo", "--t3-bin", "bin-x"],
  ["--attach", "--start"], ["--attach", "--ephemeral"],
  ["--ephemeral", "--t3-home", "home-x"],
  ["--demo", "--demo"], ["--start", "--start"], ["--help", "-h"],
];

test("B44: conflicting or duplicated modes are always rejected, in any order", async () => {
  const cwd = resolve(APP_ROOT, "prop-base");
  await fc.assert(
    fc.property(
      fc.record({
        pairIdx: fc.integer({ min: 0, max: CONFLICTS.length - 1 }),
        extra: fc.integer({ min: 0, max: 2 }),
        seed: fc.integer({ min: 0, max: 2147483647 }),
      }),
      ({ pairIdx, extra, seed }) => {
        const base = [...CONFLICTS[pairIdx]!];
        const extras: string[][] = [[], ["--help"], ["someproj"]];
        const argv = shuffled([...base, ...extras[extra]!], seed);
        assert.throws(
          () => parseArgs(argv, cwd),
          (e: unknown) => e instanceof UsageError && !CTRL_RE.test(e.message),
          `argv=${JSON.stringify(argv)}`,
        );
      },
    ),
    options(150),
  );
});

test("B44: a flag's missing value is never taken from the next flag", async () => {
  const cwd = resolve(APP_ROOT, "prop-base");
  const tails: string[][] = [
    [], ["--demo"], ["--start"], ["--help"], ["--bogus"], ["--"],
    ["--t3-home", "other"], ["-h"],
  ];
  await fc.assert(
    fc.property(
      fc.record({
        flag: fc.constantFrom("--t3-home", "--t3-bin"),
        tailIdx: fc.integer({ min: 0, max: tails.length + 2 }),
        flagFirst: fc.boolean(),
      }),
      ({ flag, tailIdx, flagFirst }) => {
        let argv: string[];
        if (tailIdx < tails.length) {
          const tail = tails[tailIdx]!;
          // "--" would turn a following flag into a positional, so keep it after the flag.
          argv = flagFirst || tail[0] === "--" ? [flag, ...tail] : [...tail, flag];
        } else if (tailIdx === tails.length) {
          argv = [`${flag}=`];
        } else {
          argv = [`${flag}=  \t `];
        }
        assert.throws(
          () => parseArgs(argv, cwd),
          (e: unknown) => e instanceof UsageError && !CTRL_RE.test(e.message),
          `argv=${JSON.stringify(argv)}`,
        );
      },
    ),
    options(150),
  );
});

// ---------------------------------------------------------------------------
// B45: teardownStack and runMain — every step once, in order; exit codes
// ---------------------------------------------------------------------------

const STEP_NAMES = ["unmount", "dispose", "engine-close", "host-close"] as const;
const tick = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};

interface FakeBits { failMask: number; delayTicks: number; hasHost: boolean; viewThrows: boolean }

function fakeStack(events: string[], bits: FakeBits): { stack: LaunchedStack; captured: { quit?: () => void; resolveExit?: () => void } } {
  const captured: { quit?: () => void; resolveExit?: () => void } = {};
  let resolveExit!: () => void;
  const exited = new Promise<void>((r) => { resolveExit = r; });
  captured.resolveExit = resolveExit;
  const step = (idx: number, name: string, inner?: () => void) => async (): Promise<void> => {
    events.push(STEP_NAMES[idx]!);
    await tick(bits.delayTicks);
    inner?.();
    if (bits.failMask & (1 << idx)) throw (idx % 2 === 0 ? new Error(`${name} boom`) : `${name} string failure`);
  };
  const stack = {
    ...(bits.hasHost ? {
      host: {
        owned: true,
        prepare: async () => { throw new Error("unused"); },
        close: step(3, "host-close"),
      },
    } : {}),
    engine: {
      subscribe: () => () => {},
      select: () => {},
      dispatch: async () => {},
      close: step(2, "engine-close"),
    },
    controller: {
      getView: (): View => {
        if (bits.viewThrows) throw new Error("view unavailable");
        return {
          project: "relay", thread: "Demo\u001b[31m thread", status: "idle", mode: "default",
          harnesses: [{ id: "codex", label: "Codex" }], selected: "codex",
          lines: [], draft: "", busy: false,
        };
      },
      subscribe: () => () => {},
      act: () => {},
      onQuit: (l: () => void) => { captured.quit = l; return () => {}; },
      dispose: step(1, "dispose"),
    },
    app: {
      unmount: step(0, "unmount", () => resolveExit()),
      waitUntilExit: () => exited,
    },
  } as unknown as LaunchedStack;
  return { stack, captured };
}

const expectedTeardown = (hasHost: boolean): string[] =>
  hasHost ? [...STEP_NAMES] : STEP_NAMES.slice(0, 3);

const teardownStats = { multiFail: 0, concurrent: 0 };

test("B45: teardownStack runs every step exactly once in order despite throws, rejects and slowness", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        failMask: fc.integer({ min: 0, max: 15 }),
        delayTicks: fc.integer({ min: 0, max: 3 }),
        hasHost: fc.boolean(),
        concurrent: fc.boolean(),
      }),
      async ({ failMask, delayTicks, hasHost, concurrent }) => {
        const events: string[] = [];
        const { stack } = fakeStack(events, { failMask, delayTicks, hasHost, viewThrows: false });
        const guard = { done: false };
        if (concurrent) {
          teardownStats.concurrent++;
          await Promise.all([teardownStack(stack, guard), teardownStack(stack, guard), teardownStack(stack, guard)]);
        } else {
          await teardownStack(stack, guard);
        }
        assert.deepEqual(events, expectedTeardown(hasHost), `failMask=${failMask}`);
        await teardownStack(stack, guard);
        await teardownStack(stack, guard);
        assert.deepEqual(events, expectedTeardown(hasHost), "repeated teardown must do nothing more");
        const failures = STEP_NAMES.filter((_, i) => failMask & (1 << i)).length;
        if (failures >= 2) teardownStats.multiFail++;
        // A fresh guard is a fresh teardown.
        events.length = 0;
        await teardownStack(stack, { done: false });
        assert.deepEqual(events, expectedTeardown(hasHost));
      },
    ),
    options<[{ failMask: number; delayTicks: number; hasHost: boolean; concurrent: boolean }]>(120, {
      examples: [[{ failMask: 3, delayTicks: 0, hasHost: true, concurrent: true }]],
    }),
  );
  assert.ok(teardownStats.multiFail > 0, "expected multi-failure combinations to occur");
  assert.ok(teardownStats.concurrent > 0, "expected concurrent teardown to occur");
});

const RUN_KINDS = ["usage", "help", "noTTY", "projectFail", "launchFail", "interrupted", "normal", "waitFail"] as const;
type RunKind = (typeof RUN_KINDS)[number];

async function waitUntil(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise<void>((r) => setImmediate(r));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const runStats: Record<RunKind, number> = {
  usage: 0, help: 0, noTTY: 0, projectFail: 0, launchFail: 0, interrupted: 0, normal: 0, waitFail: 0,
};

test("B45: runMain exit codes and teardown follow the rules for every failure combination", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        failMask: fc.integer({ min: 0, max: 15 }),
        delayTicks: fc.integer({ min: 0, max: 2 }),
        hasHost: fc.boolean(),
        viewThrows: fc.boolean(),
        quitMode: fc.integer({ min: 0, max: 2 }),
        kindIdx: fc.integer({ min: 0, max: RUN_KINDS.length - 1 }),
      }),
      async (gen) => {
        const kind: RunKind = RUN_KINDS[gen.kindIdx]!;
        runStats[kind]++;
        const events: string[] = [];
        const out: string[] = [];
        const err: string[] = [];
        let launchCalled = false;
        let capturedQuit: (() => void) | undefined;
        let resolveExitFn: (() => void) | undefined;

        const failBits: FakeBits = { failMask: gen.failMask, delayTicks: gen.delayTicks, hasHost: gen.hasHost, viewThrows: gen.viewThrows };
        const launch: LaunchStack = async (_opts, io2) => {
          launchCalled = true;
          if (kind === "launchFail") {
            io2.notify("relay: using your server (C:\\x\u001b[31m)");
            throw new Error("no t3 server listening");
          }
          if (kind === "interrupted") {
            return new Promise<LaunchedStack>((_res, reject) => {
              io2.signal.addEventListener("abort", () => reject(new Error("Cancelled.")));
              setImmediate(() => process.emit("SIGINT"));
            });
          }
          const { stack, captured } = fakeStack(events, failBits);
          capturedQuit = captured.quit;
          resolveExitFn = captured.resolveExit;
          if (kind === "waitFail") {
            (stack.app as { waitUntilExit: () => Promise<void> }).waitUntilExit = async () => {
              await tick(gen.delayTicks);
              throw new Error("ink died");
            };
          }
          // onQuit is registered by runMain after launch returns; expose it via the stack.
          const origOnQuit = stack.controller.onQuit.bind(stack.controller);
          stack.controller.onQuit = (l: () => void) => { capturedQuit = l; return origOnQuit(l); };
          return stack;
        };

        const argv = kind === "usage" ? ["--bogus"] : kind === "help" ? ["--help"] : ["--demo"];
        const beforeSigint = process.listenerCount("SIGINT");
        const code = await (async (): Promise<number> => {
          const running = runMain(argv, {
            writeOut: (s) => { out.push(s); events.push(`out:${s.trimEnd()}`); },
            writeErr: (s) => { err.push(s); },
            cwd: resolve(APP_ROOT, "prop-base"),
            isTTY: kind !== "noTTY",
            checkProject: kind === "projectFail" ? async () => { throw new Error("missing dir"); } : async () => {},
            launch,
            signals: kind === "interrupted" || (kind === "normal" && gen.quitMode === 2),
          });
          if (kind === "normal") {
            await waitUntil(() => capturedQuit !== undefined, "quit listener registration");
            if (gen.quitMode === 0) {
              capturedQuit!();
              capturedQuit!();
            } else if (gen.quitMode === 1) {
              resolveExitFn!();
            } else {
              process.emit("SIGINT");
            }
          }
          return running;
        })();

        const expectedCode: Record<RunKind, number> = {
          usage: 2, help: 0, noTTY: 2, projectFail: 2, launchFail: 1, interrupted: 130, normal: 0, waitFail: 1,
        };
        assert.equal(code, expectedCode[kind], `kind=${kind} gen=${JSON.stringify(gen)} err=${err.join("")}`);
        if (kind === "usage" || kind === "noTTY" || kind === "projectFail") {
          assert.equal(launchCalled, false, kind);
          assert.deepEqual(events, [], kind);
        }
        if (kind === "help") {
          assert.equal(launchCalled, false);
          assert.equal(out.join(""), HELP_TEXT);
        }
        if (kind === "launchFail") {
          assert.ok(launchCalled);
          assert.deepEqual(events, [], "no stack => no teardown steps");
          assert.match(err.join(""), /no t3 server/);
          assert.ok(!CTRL_RE.test(err.join("").replace(/\n/g, " ")));
        }
        if (kind === "interrupted") {
          assert.deepEqual(err, [], "interrupted start must be quiet");
          assert.equal(process.listenerCount("SIGINT"), beforeSigint);
        }
        if (kind === "normal" || kind === "waitFail") {
          assert.ok(launchCalled);
          const teardownEvents = events.filter((e) => (STEP_NAMES as readonly string[]).includes(e));
          assert.deepEqual(teardownEvents, expectedTeardown(gen.hasHost), `kind=${kind} failMask=${gen.failMask}`);
          const summaryEvents = events.filter((e) => e.startsWith("out:"));
          if (gen.viewThrows) {
            assert.deepEqual(summaryEvents, [], "no view => no summary, teardown still ran");
          } else {
            assert.equal(summaryEvents.length, 1, `kind=${kind} events=${JSON.stringify(events)}`);
            assert.ok(!CTRL_RE.test(summaryEvents[0]!));
            const summaryIdx = events.indexOf(summaryEvents[0]!);
            const lastTeardownIdx = events.lastIndexOf(expectedTeardown(gen.hasHost).at(-1)!);
            assert.ok(summaryIdx > lastTeardownIdx, "summary must print after teardown");
          }
        }
        assert.equal(process.listenerCount("SIGINT"), kind === "interrupted" ? beforeSigint : process.listenerCount("SIGINT"));
      },
    ),
    options<[{ failMask: number; delayTicks: number; hasHost: boolean; viewThrows: boolean; quitMode: number; kindIdx: number }]>(120, {
      // One benign generation per scenario kind, so every kind always occurs.
      examples: RUN_KINDS.map((_, kindIdx): [{ failMask: number; delayTicks: number; hasHost: boolean; viewThrows: boolean; quitMode: number; kindIdx: number }] =>
        [{ failMask: 0, delayTicks: 0, hasHost: true, viewThrows: false, quitMode: 0, kindIdx }]),
    }),
  );
  for (const k of RUN_KINDS) assert.ok(runStats[k] > 0, `scenario ${k} must occur`);
});

// ---------------------------------------------------------------------------
// B46: exit summary (and launch notices) never carry control codes, bounded
// ---------------------------------------------------------------------------

const dirtyTextArb = fc.array(
  fc.oneof(
    wordArb, ctrlFragArb, fc.constantFrom(" ", "  ", "✦", "ünïcödé", "\t", "\n", "\u0007", "x".repeat(120)),
  ),
  { minLength: 1, maxLength: 14 },
).map((parts) => parts.join(""));

const viewArb = fc.record({
  thread: fc.oneof(dirtyTextArb, fc.string({ minLength: 250, maxLength: 1500 }), fc.constant("")),
  label: fc.oneof(dirtyTextArb, fc.constant("")),
  selectedMode: fc.integer({ min: 0, max: 2 }),
  selectedDirty: dirtyTextArb,
});

interface ViewGen { thread: string; label: string; selectedMode: number; selectedDirty: string }

function viewFrom(m: ViewGen): View {
  return {
    project: "relay", thread: m.thread, status: "idle", mode: "default",
    harnesses: [{ id: "h1", label: m.label }, { id: "h2", label: "Other" }],
    ...(m.selectedMode === 0 ? { selected: "h1" } : m.selectedMode === 1 ? { selected: m.selectedDirty } : {}),
    lines: [], draft: "", busy: false,
  };
}

test("B46: formatExitSummary has no control characters for any view", async () => {
  await fc.assert(
    fc.property(viewArb, (m) => {
      const summary = formatExitSummary(viewFrom(m));
      assert.ok(!CTRL_RE.test(summary), `summary=${JSON.stringify(summary.slice(0, 120))} view=${JSON.stringify(m).slice(0, 200)}`);
      assert.ok(!/[\r\n\t]/.test(summary), JSON.stringify(summary.slice(0, 120)));
      assert.ok(summary.startsWith("relay · "), JSON.stringify(summary.slice(0, 80)));
    }),
    options(200),
  );
});

test("B46: formatExitSummary stays a short, bounded summary for any view", async () => {
  await fc.assert(
    fc.property(viewArb, (m) => {
      const summary = formatExitSummary(viewFrom(m));
      assert.ok([...summary].length <= 200, `summary length ${[...summary].length} view=${JSON.stringify(m).slice(0, 200)}`);
    }),
    options(150),
  );
});

test("B46: formatExitSummary reproduces clean short titles exactly", async () => {
  const phraseArb = fc.array(wordArb, { minLength: 1, maxLength: 4 }).map((w) => w.join(" "));
  await fc.assert(
    fc.property(
      fc.record({ thread: phraseArb, label: fc.option(phraseArb, { nil: undefined }), found: fc.boolean() }),
      ({ thread, label, found }) => {
        const view: View = {
          project: "relay", thread, status: "idle", mode: "default",
          harnesses: label !== undefined ? [{ id: "codex", label }] : [],
          ...(found && label !== undefined ? { selected: "codex" } : {}),
          lines: [], draft: "", busy: false,
        };
        const expected = found && label !== undefined ? `relay · ${thread} · ${label}` : `relay · ${thread}`;
        assert.equal(formatExitSummary(view), expected);
      },
    ),
    options(100),
  );
});

test("B46: launch notices are printed sanitized on stderr before the UI", async () => {
  await fc.assert(
    fc.asyncProperty(dirtyTextArb, async (dirty) => {
      const err: string[] = [];
      const code = await runMain([], {
        writeOut: () => {},
        writeErr: (s) => { err.push(s); },
        isTTY: true, cwd: resolve(APP_ROOT, "prop-base"), checkProject: async () => {}, signals: false,
        launch: async (_opts, { notify }) => {
          notify(`relay: starting ${dirty}`);
          throw new Error("stop here");
        },
      });
      assert.equal(code, 1);
      for (const line of err) {
        const body = line.endsWith("\n") ? line.slice(0, -1) : line;
        assert.ok(!CTRL_RE.test(body), JSON.stringify(line));
        assert.ok(!body.includes("\n"), JSON.stringify(line));
      }
      assert.equal(err.length, 2);
    }),
    options(60),
  );
});

// ---------------------------------------------------------------------------
// B47: demo engine behaves like the real one over generated valid sequences
// ---------------------------------------------------------------------------

const DEMO_SELS: ModelSelection[] = [
  sel("codex", "gpt-6.3-astra"),
  sel("claude", "claude-opus-5-5"),
  sel("copilot", "auto"),
];
const NORMAL_TEXTS = ["hello there", "ünïcödé ping ✦", "what does this do?", "continue please", "a  double  space", "short status please"];
const APPROVAL_TEXTS = ["approval demo", "  Approval   DEMO "];
const QUOTA_TEXTS = ["quota demo", "QUOTA demo\n"];

type OpKind = "send" | "sendApproval" | "sendQuota" | "switch" | "approve" | "decline" | "interrupt" | "newThread" | "plan" | "selectThread";
const opArb = fc.record({
  kind: fc.constantFrom(
    "send", "send", "sendApproval", "sendApproval", "sendQuota", "switch", "switch",
    "approve", "decline", "interrupt", "interrupt", "newThread", "plan", "selectThread",
  ) as fc.Arbitrary<OpKind>,
  selIdx: fc.integer({ min: 0, max: 2 }),
  textIdx: fc.integer({ min: 0, max: NORMAL_TEXTS.length - 1 }),
  plan: fc.boolean(),
  selectIdx: fc.integer({ min: 0, max: 5 }),
  switchKind: fc.integer({ min: 0, max: 2 }),
});
interface Op { kind: OpKind; selIdx: number; textIdx: number; plan: boolean; selectIdx: number; switchKind: number }
const seqArb = fc.array(opArb, { minLength: 8, maxLength: 18 });

/** Always run, so the checks below never depend on what the generator happens to pick. */
const op = (kind: OpKind, extra: Partial<Op> = {}): Op =>
  ({ kind, selIdx: 0, textIdx: 0, plan: true, selectIdx: 0, switchKind: 0, ...extra });
const FIXED_SEQUENCES: Op[][] = [
  [op("sendApproval"), op("approve"), op("sendApproval", { textIdx: 1 }), op("decline"), op("sendQuota"), op("switch")],
  [op("sendApproval"), op("send", { selIdx: 1 }), op("sendApproval"), op("approve"), op("interrupt"), op("send")],
  [op("newThread"), op("plan"), op("sendQuota", { textIdx: 1 }), op("interrupt"), op("selectThread"), op("send", { selIdx: 2 })],
];

const demoStats = { answered: 0, doubleProbes: 0, interrupts: 0, newThreads: 0, quotas: 0, approvals: 0, plans: 0 };

/** Timestamp-free semantic view of a snapshot, for determinism comparison. */
function semantic(snap: Snapshot): unknown {
  const p = snap.projection;
  if (!p) return { connection: snap.connection };
  const pick = (o: object): Record<string, unknown> => {
    const r: Record<string, unknown> = {};
    for (const k of ["type", "status", "text", "message", "summary", "input", "output", "requestId", "messageId"]) {
      if (k in o) r[k] = (o as Record<string, unknown>)[k] ?? null;
    }
    return r;
  };
  return {
    connection: snap.connection,
    thread: {
      id: p.thread.id, instance: p.thread.providerInstanceId,
      model: p.thread.modelSelection.model, interaction: p.thread.interactionMode,
    },
    runs: p.runs.map((r) => ({
      id: r.id, ordinal: r.ordinal, status: r.status, instance: r.providerInstanceId,
      model: r.modelSelection.model, handoff: r.contextHandoffId !== null,
    })),
    messages: p.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, runId: m.runId })),
    requests: p.runtimeRequests.map((r) => ({ id: r.id, status: r.status, decision: r.decision ?? null })),
    items: p.turnItems.map(pick),
    handoffs: p.contextHandoffs.map((h) => ({ id: h.id, to: h.targetRunId, summary: h.summaryText })),
    shellThreads: (snap.shell?.threads ?? []).map((t) => ({
      id: t.id, status: t.status, activeRunId: t.activeRunId,
      pending: t.pendingRuntimeRequest?.id ?? null, instance: t.providerInstanceId,
    })),
    providers: (snap.config?.providers ?? []).map((pr) => ({
      id: pr.instanceId,
      weekly: pr.usageLimits?.windows.find((w) => w.kind === "weekly")?.usedPercent ?? null,
    })),
  };
}

async function runDemoSequence(seq: Op[]): Promise<{ results: string[]; finals: [string, unknown][] }> {
  const engine: Engine = createDemo(resolve(APP_ROOT, "prop-base"));
  const snaps: Snapshot[] = [];
  engine.subscribe((s) => { snaps.push(s); });
  const latest = (): Snapshot => snaps[snaps.length - 1]!;
  const knownThreads: string[] = (latest().shell?.threads ?? []).map((t) => t.id);
  assert.ok(knownThreads.length >= 1, "demo must start with a thread");
  let currentThread = knownThreads[0]!;
  let currentSelIdx = 0;

  const msgIdsByThread = new Map<string, string[]>();
  const textByMsgId = new Map<string, string>();
  const reqHistory = new Map<string, { status: string; decision: unknown }>();
  const sentByThread = new Map<string, string[]>();
  const results: string[] = [];

  const validateLatest = (ctx: string): void => {
    const snap = latest();
    if (snap.connection !== "ready" || !snap.projection) return;
    const p = snap.projection;
    const shellThread = snap.shell?.threads.find((t) => t.id === p.thread.id);
    assert.ok(shellThread, `${ctx}: shell must list the projected thread`);
    if (shellThread.activeRunId !== null && shellThread.activeRunId !== undefined) {
      assert.ok(p.runs.some((r) => r.id === shellThread.activeRunId), `${ctx}: active run ${shellThread.activeRunId} must exist`);
    }
    if (shellThread.pendingRuntimeRequest) {
      const req = p.runtimeRequests.find((r) => r.id === shellThread.pendingRuntimeRequest!.id);
      assert.ok(req && req.status === "pending", `${ctx}: shell pending request must be pending`);
      assert.ok(p.turnItems.some((i) => i.type === "approval_request" && "requestId" in i && i.requestId === req!.id), `${ctx}: approval item must exist`);
      assert.ok(shellThread.activeRunId, `${ctx}: pending request implies an active run`);
    }
    // Runs are 1..n in order.
    p.runs.forEach((r, i) => assert.equal(r.ordinal, i + 1, `${ctx}: run ordinal`));
    // Message order never changes; text per id never changes.
    const ids = p.messages.map((m) => m.id);
    const prev = msgIdsByThread.get(p.thread.id);
    if (prev) assert.deepEqual(ids.slice(0, prev.length), prev, `${ctx}: message order changed for ${p.thread.id}`);
    msgIdsByThread.set(p.thread.id, ids);
    for (const m of p.messages) {
      const seen = textByMsgId.get(m.id);
      if (seen !== undefined) assert.equal(m.text, seen, `${ctx}: text lost/changed for ${m.id}`);
      textByMsgId.set(m.id, m.text);
    }
    // No sent user text is lost: sent texts appear in dispatch order.
    const sent = sentByThread.get(p.thread.id) ?? [];
    const userTexts = p.messages.filter((m) => m.role === "user").map((m) => m.text);
    let at = 0;
    for (const want of sent) {
      const found = userTexts.indexOf(want, at);
      assert.ok(found >= at, `${ctx}: sent text lost: ${JSON.stringify(want)}`);
      at = found + 1;
    }
    // Each request is answered at most once: terminal states never change.
    for (const r of p.runtimeRequests) {
      const before = reqHistory.get(r.id);
      if (before && (before.status === "resolved" || before.status === "cancelled")) {
        assert.equal(r.status, before.status, `${ctx}: request ${r.id} answered twice`);
        assert.deepEqual(r.decision ?? null, before.decision, `${ctx}: request ${r.id} decision changed`);
      }
      reqHistory.set(r.id, { status: r.status, decision: r.decision ?? null });
    }
  };

  validateLatest("initial");

  const recordSent = (text: string): void => {
    const list = sentByThread.get(currentThread) ?? [];
    list.push(text);
    sentByThread.set(currentThread, list);
  };

  for (let i = 0; i < seq.length; i++) {
    const op = seq[i]!;
    let outcome = "ok";
    try {
      if (op.kind === "send" || op.kind === "sendApproval" || op.kind === "sendQuota") {
        const text = op.kind === "send" ? NORMAL_TEXTS[op.textIdx]!
          : op.kind === "sendApproval" ? APPROVAL_TEXTS[op.textIdx % APPROVAL_TEXTS.length]!
          : QUOTA_TEXTS[op.textIdx % QUOTA_TEXTS.length]!;
        if (op.kind === "sendQuota") demoStats.quotas++;
        if (op.kind === "sendApproval") demoStats.approvals++;
        currentSelIdx = op.selIdx;
        await engine.dispatch(cmd({
          type: "message.dispatch", commandId: `command:prop-${i}`, threadId: currentThread,
          messageId: `message:prop-${i}`, text, attachments: [],
          modelSelection: DEMO_SELS[op.selIdx], dispatchMode: { type: "start_immediately" },
          createdBy: "user", creationSource: "web",
        }));
        recordSent(text);
      } else if (op.kind === "switch") {
        const other = (currentSelIdx + 1 + op.selIdx) % DEMO_SELS.length;
        if (op.switchKind === 0) {
          const text = NORMAL_TEXTS[op.textIdx]!;
          await engine.dispatch(cmd({
            type: "message.dispatch", commandId: `command:prop-${i}`, threadId: currentThread,
            messageId: `message:prop-${i}`, text, attachments: [],
            modelSelection: DEMO_SELS[other], dispatchMode: { type: "start_immediately" },
            createdBy: "user", creationSource: "web",
          }));
          recordSent(text);
        } else if (op.switchKind === 1) {
          await engine.dispatch(cmd({
            type: "thread.model-selection.set", commandId: `command:prop-${i}`, threadId: currentThread,
            modelSelection: DEMO_SELS[other],
          }));
        } else {
          await engine.dispatch(cmd({
            type: "provider.switch", commandId: `command:prop-${i}`, threadId: currentThread,
            modelSelection: DEMO_SELS[other],
          }));
        }
        currentSelIdx = other;
      } else if (op.kind === "approve" || op.kind === "decline") {
        const snap = latest();
        const pendingId = snap.shell?.threads.find((t) => t.id === currentThread)?.pendingRuntimeRequest?.id;
        if (!pendingId) {
          outcome = "skip-no-pending";
        } else {
          const decision = op.kind === "approve" ? "accept" : "decline";
          await engine.dispatch(cmd({
            type: "runtime-request.respond", commandId: `command:prop-${i}`,
            threadId: currentThread, requestId: pendingId, decision,
          }));
          demoStats.answered++;
          // The same request must never be answerable twice.
          demoStats.doubleProbes++;
          await assert.rejects(engine.dispatch(cmd({
            type: "runtime-request.respond", commandId: `command:prop-${i}-again`,
            threadId: currentThread, requestId: pendingId, decision,
          })), Error, "second answer to the same request must be refused");
        }
      } else if (op.kind === "interrupt") {
        demoStats.interrupts++;
        const snap = latest();
        const p = snap.projection;
        const shellThread = snap.shell?.threads.find((t) => t.id === currentThread);
        const targetRunId = p?.runs[p.runs.length - 1]?.id ?? shellThread?.latestRunId ?? "run:none";
        const pendingBefore = shellThread?.pendingRuntimeRequest?.id;
        const pendingRun = shellThread?.activeRunId;
        await engine.dispatch(cmd({
          type: "run.interrupt", commandId: `command:prop-${i}`, threadId: currentThread, runId: targetRunId,
        }));
        if (pendingBefore && pendingRun === targetRunId) {
          const req = latest().projection?.runtimeRequests.find((r) => r.id === pendingBefore);
          assert.ok(req && req.status === "cancelled", `interrupt must cancel its pending request, got ${req?.status}`);
        }
      } else if (op.kind === "newThread") {
        demoStats.newThreads++;
        const threadId = `thread:prop-${i}`;
        currentSelIdx = op.selIdx;
        await engine.dispatch(cmd({
          type: "thread.create", commandId: `command:prop-${i}`, threadId,
          projectId: "project:relay-demo", title: `Prop thread ${i}`,
          modelSelection: DEMO_SELS[op.selIdx], runtimeMode: "approval-required",
          interactionMode: "default", branch: null, worktreePath: null,
          createdBy: "user", creationSource: "web",
        }));
        knownThreads.push(threadId);
        currentThread = threadId;
      } else if (op.kind === "plan") {
        demoStats.plans++;
        await engine.dispatch(cmd({
          type: "thread.interaction-mode.set", commandId: `command:prop-${i}`,
          threadId: currentThread, interactionMode: op.plan ? "plan" : "default",
        }));
      } else {
        const target = knownThreads[op.selectIdx % knownThreads.length]!;
        engine.select(target);
        currentThread = target;
        const idx = DEMO_SELS.findIndex((s) => s.instanceId === latest().projection?.thread.providerInstanceId);
        if (idx >= 0) currentSelIdx = idx;
      }
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e;
      outcome = `reject:${e instanceof Error ? e.message : String(e)}`;
    }
    results.push(`${op.kind}:${outcome}`);
    validateLatest(`op ${i} ${op.kind}`);
  }

  const finals: [string, unknown][] = [];
  for (const tid of [...knownThreads].sort()) {
    engine.select(tid);
    validateLatest(`final ${tid}`);
    assert.equal(latest().projection?.thread.id, tid);
    finals.push([tid, semantic(latest())]);
  }

  // After close(): every command refused, no more snapshots, close idempotent.
  const countBeforeClose = snaps.length;
  await engine.close();
  await engine.close();
  assert.equal(snaps.length, countBeforeClose, "close must not emit");
  for (const probe of [
    { type: "message.dispatch", commandId: "command:closed-1", threadId: finals[0]![0], messageId: "message:closed", text: "hi", attachments: [], modelSelection: DEMO_SELS[0], dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web" },
    { type: "run.interrupt", commandId: "command:closed-2", threadId: finals[0]![0], runId: "run:none" },
    { type: "thread.create", commandId: "command:closed-3", threadId: "thread:closed", projectId: "project:relay-demo", title: "x", modelSelection: DEMO_SELS[0], runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null },
  ]) {
    await assert.rejects(engine.dispatch(cmd(probe)), /closed/);
  }
  engine.select(finals[0]![0]);
  assert.equal(snaps.length, countBeforeClose, "no snapshots may arrive after close");
  const lateSnaps: Snapshot[] = [];
  engine.subscribe((s) => { lateSnaps.push(s); });
  assert.deepEqual(lateSnaps, [{ connection: "disconnected" }]);

  return { results, finals };
}

test("B47: generated valid command sequences stay consistent, deterministic, and refuse work after close", async () => {
  await fc.assert(
    fc.asyncProperty(seqArb, async (seq) => {
      const first = await runDemoSequence(seq);
      const second = await runDemoSequence(seq);
      assert.deepEqual(second, first, "same sequence must give the same result");
    }),
    options(30, { examples: FIXED_SEQUENCES.map((seq): [Op[]] => [seq]) }),
  );
  assert.ok(demoStats.answered > 0, "expected approvals to be answered");
  assert.ok(demoStats.doubleProbes > 0, "expected double-answer probes");
  assert.ok(demoStats.interrupts > 0, "expected interrupts");
  assert.ok(demoStats.newThreads > 0, "expected new threads");
  assert.ok(demoStats.quotas > 0, "expected quota sends");
  assert.ok(demoStats.approvals > 0, "expected approval sends");
  assert.ok(demoStats.plans > 0, "expected plan-mode changes");
});
