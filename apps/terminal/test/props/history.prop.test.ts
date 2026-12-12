// Property tests for historical bugs that B1-B47 did not actually pin down (see ledger/bugs.md).
// Rules B80+ live here. Each was first shown to survive its B-rule test file, then proved
// with the mutant of the same number in mutants/ against this file.
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import {
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProviderInstanceId,
  type ModelSelection,
} from "@t3tools/contracts";
import { renderToString as inkRenderToString } from "ink";
import type { Controller, Data, Engine, Host, Intent, Mutation, Snapshot, View } from "../../src/api.ts";
import { createController, type Turns } from "../../src/controller.ts";
import { localAction } from "../../src/turns.ts";
import { connect } from "../../src/t3/index.ts";
import { Terminal } from "../../src/ui/index.tsx";
import { classifyKey, type KeyContext } from "../../src/ui/keymap.ts";
import type { Key } from "ink";
import { fc, options } from "./support.ts";

// ---------------------------------------------------------------------------
// Shared minimal controller harness (stub Turns returns prepared Data, as in
// controller.prop.test.ts; the controller under test is the real one).
// ---------------------------------------------------------------------------

const CODEX_SEL: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "m" };

function baseData(patch?: Partial<Data>): Data {
  return {
    projects: [{ id: "p1", title: "relay", path: "c:/work/relay" }],
    threads: [{ id: "t1", projectId: "p1", title: "first", status: "idle" }],
    harnesses: [{ id: "codex", label: "Codex", models: [CODEX_SEL] }],
    lines: [],
    requests: [],
    plan: false,
    canSteer: false,
    limited: false,
    ...patch,
  };
}

function fakeController(data: Data, cwd = "c:/work/relay/") {
  const sent: Mutation[] = [];
  const commands: unknown[] = [];
  let listener: (s: Snapshot) => void = () => {};
  const snap = { connection: "ready", shell: {}, data } as unknown as Snapshot;
  const engine: Engine = {
    subscribe(l) {
      listener = l;
      l(snap);
      return () => {
        listener = () => {};
      };
    },
    select() {},
    dispatch(c) {
      commands.push(c);
      return Promise.resolve();
    },
    close: async () => {},
  };
  const turns: Turns = {
    describe: (s) => (s as unknown as { data: Data }).data,
    command: (m) => {
      sent.push(m);
      return { type: "stub" } as never;
    },
    localAction,
    needsHandoff: () => false,
    defaultSelection: () => CODEX_SEL,
  };
  const c = createController(engine, cwd, turns);
  const pushData = (d: Data) =>
    listener({ connection: "ready", shell: {}, data: d } as unknown as Snapshot);
  return { c, sent, commands, pushData };
}

// ---------------------------------------------------------------------------
// B80: y/n keys actually answer a decision dialog (081b8fe added them; B17 only
// asserted that any answer emitted was correctly gated, never that y/n answer).
// ---------------------------------------------------------------------------

const plainKey = (patch: Partial<Key>): Key =>
  ({
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, super: false, hyper: false,
    capsLock: false, numLock: false, eventType: "press",
    ...patch,
  }) as Key;

test("B80: y/Y allows and n/N declines a decision dialog, and no other dialog answers to y/n", async () => {
  const decisionCtx: KeyContext = {
    hasDialog: true, dialogKind: "decision", dialogItemCount: 3, hasFilter: false, hasDetail: true, hasDraft: false,
  };
  await fc.assert(
    fc.property(
      fc.record({ shift: fc.boolean(), capsLock: fc.boolean(), numLock: fc.boolean() }),
      fc.constantFrom("y", "Y", "n", "N"),
      (flags, letter) => {
        const key = plainKey(flags);
        const action = classifyKey(letter, key, decisionCtx);
        assert.deepEqual(
          action,
          { kind: "dialog_answer", id: letter.toLowerCase() === "y" ? "allow" : "decline" },
          `${JSON.stringify(letter)} with ${JSON.stringify(flags)} must answer a decision dialog`,
        );
        // Ctrl/Meta variants are shortcuts, not answers.
        assert.notEqual(classifyKey(letter, plainKey({ ctrl: true }), decisionCtx).kind, "dialog_answer");
        assert.notEqual(classifyKey(letter, plainKey({ meta: true }), decisionCtx).kind, "dialog_answer");
        // Every other dialog kind treats y/n as ordinary dialog input, never an answer.
        for (const kind of ["picker", "confirm", "help"] as const) {
          const other = classifyKey(letter, key, { ...decisionCtx, dialogKind: kind });
          assert.notEqual(other.kind, "dialog_answer", `y/n answered a ${kind} dialog`);
        }
        // Outside a dialog y/n is composer text.
        assert.equal(
          classifyKey(letter, key, { ...decisionCtx, hasDialog: false }).kind,
          "composer_insert",
        );
      },
    ),
    options(100, {
      examples: [
        [{ shift: false, capsLock: false, numLock: false }, "y"],
        [{ shift: true, capsLock: false, numLock: false }, "Y"],
        [{ shift: false, capsLock: false, numLock: false }, "n"],
      ],
    }),
  );
});

// ---------------------------------------------------------------------------
// B81: the requests picker says what each request is (081b8fe: hint = first line
// of the card detail for decidable requests, "view only" otherwise; exactly one
// decidable request opens its decision dialog directly). B11 only used the hint
// to find an item; it never asserted its content.
// ---------------------------------------------------------------------------

interface ReqSpec { title: string; detail: string; canDecide: boolean }

const reqSpecArb: fc.Arbitrary<ReqSpec> = fc.record({
  title: fc.stringMatching(/^[a-z][a-z0-9 ]{2,14}$/),
  detail: fc.array(fc.stringMatching(/^[a-z][a-z0-9 ]{1,12}$/), { minLength: 1, maxLength: 3 }).map((ls) => ls.join("\n")),
  canDecide: fc.boolean(),
});

test("B81: requests picker hints name the intent of decidable requests and 'view only' for the rest; a lone decidable request opens directly", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(reqSpecArb, { maxLength: 4 }),
      async (specs) => {
        const requests = specs.map((s, i) => ({ id: `q${i}`, ...s }));
        const f = fakeController(baseData({ threadId: "t1", selection: CODEX_SEL, requests }));
        try {
          f.c.act({ type: "threads" });
          f.c.act({ type: "choose", id: "t1" });
          f.pushData(baseData({ threadId: "t1", selection: CODEX_SEL, requests }));
          f.c.act({ type: "requests" });
          const dlg = f.c.getView().dialog;
          const decidable = requests.filter((r) => r.canDecide);
          if (requests.length === 0) {
            assert.equal(dlg, undefined);
            assert.match(f.c.getView().notice ?? "", /No pending requests/);
          } else if (decidable.length === 1) {
            assert.equal(dlg?.kind, "decision", "lone decidable request must open its decision directly");
            assert.equal(dlg?.title, decidable[0]!.title);
          } else {
            assert.equal(dlg?.kind, "picker");
            assert.equal(dlg?.items.length, requests.length);
            for (const [i, item] of dlg!.items.entries()) {
              const req = requests[i]!;
              assert.equal(item.label, req.title);
              assert.equal(
                item.hint,
                req.canDecide ? req.detail.split("\n")[0] : "view only",
                `hint for ${req.id}`,
              );
            }
          }
          assert.equal(f.sent.length, 0, "opening requests must not dispatch anything");
        } finally {
          f.c.dispose();
        }
      },
    ),
    options<[ReqSpec[]]>(40, {
      examples: [
        [[
          { title: "run the tests", detail: "run npm test\nin the repo", canDecide: true },
          { title: "read a secret", detail: "token file", canDecide: false },
        ]],
        [[{ title: "only one", detail: "just this", canDecide: true }]],
        [[]],
        [[ // several decidable: the picker opens and must say what each one is
          { title: "run the tests", detail: "run npm test\nin the repo", canDecide: true },
          { title: "edit a file", detail: "src main", canDecide: true },
          { title: "read a secret", detail: "token file", canDecide: false },
        ]],
      ],
    }),
  );
});

// ---------------------------------------------------------------------------
// B82: a decision dialog names the answering keys ([✓ y] / [✕ n] at 42+ columns
// without a hint of its own; the bare glyphs otherwise — 081b8fe). Only one
// example at one width asserted this before.
// ---------------------------------------------------------------------------

function makeView(overrides?: Partial<View>): View {
  return {
    project: "relay-app",
    thread: "fix parser",
    status: "ready",
    mode: "default",
    harnesses: [{ id: "codex", label: "Codex" }],
    selected: "codex",
    model: "gpt-5.4",
    lines: [{ role: "user", text: "hello" }],
    draft: "",
    busy: false,
    ...overrides,
  };
}

class StubController implements Controller {
  #view: View;
  constructor(view: View) {
    this.#view = view;
  }
  getView = (): View => this.#view;
  subscribe = (): (() => void) => () => {};
  act = (): void => {};
  onQuit = (): (() => void) => () => {};
  dispose = (): void => {};
}

test("B82: decision dialog shows [✓ y]/[✕ n] at 42+ columns (suppressed by an item hint) and bare glyphs below", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 24, max: 100 }),
      fc.option(fc.array(fc.stringMatching(/^[a-z]+$/), { minLength: 1, maxLength: 2 }).map((ws) => ws.join(" "))),
      fc.option(fc.array(fc.stringMatching(/^[a-z]+$/), { minLength: 1, maxLength: 2 }).map((ws) => ws.join(" "))),
      (width, allowHint, declineHint) => {
        const view = makeView({
          dialog: {
            kind: "decision",
            title: "Allow tool?",
            detail: "Run it",
            items: [
              { id: "dismiss", label: "Dismiss" },
              { id: "decline", label: "Decline", ...(declineHint ? { hint: declineHint } : {}) },
              { id: "allow", label: "Allow", ...(allowHint ? { hint: allowHint } : {}) },
            ],
          },
        });
        const out = inkRenderToString(createElement(Terminal, { controller: new StubController(view), columns: width, rows: 24 }), { columns: width });
        const wide = width >= 42;
        if (wide && !allowHint) assert.ok(out.includes("[✓ y]"), `width ${width}: allow cue missing\n${out}`);
        else {
          assert.ok(out.includes("[✓]"), `width ${width}: bare allow glyph missing\n${out}`);
          assert.equal(out.includes("[✓ y]"), false, `width ${width}: y cue shown when it must be suppressed\n${out}`);
        }
        if (wide && !declineHint) assert.ok(out.includes("[✕ n]"), `width ${width}: decline cue missing\n${out}`);
        else {
          assert.ok(out.includes("[✕]"), `width ${width}: bare decline glyph missing\n${out}`);
          assert.equal(out.includes("[✕ n]"), false, `width ${width}: n cue shown when it must be suppressed\n${out}`);
        }
        // At wide widths the hint fits whole; below that it may be truncated or clipped away.
        if (wide && allowHint) assert.ok(out.includes(allowHint), `width ${width}: allow hint lost\n${out}`);
        if (wide && declineHint) assert.ok(out.includes(declineHint), `width ${width}: decline hint lost\n${out}`);
      },
    ),
    options(40, { examples: [[80, null, null], [46, null, null], [30, null, null], [80, "hinted", null]] }),
  );
});

// ---------------------------------------------------------------------------
// B83: startup picks the project whose path matches the folder exactly (modulo
// spelling), otherwise shows the picker — and never dispatches anything while
// deciding (E-controller examples; PLAN interaction contract 1).
// ---------------------------------------------------------------------------

test("B83: a matching folder selects its project with no dispatch; a non-matching folder gets the picker and still no dispatch", async () => {
  const projectArb = fc.array(
    fc.record({ suffix: fc.stringMatching(/^[a-z]+$/), title: fc.stringMatching(/^[A-Za-z][A-Za-z ]{2,12}$/) }),
    { minLength: 1, maxLength: 3 },
  );
  await fc.assert(
    fc.asyncProperty(projectArb, fc.boolean(), fc.boolean(), async (raw, matched, shouty) => {
      const seen = new Set<string>();
      const projects = raw
        .map((p, i) => ({ id: `p${i}`, title: p.title, path: `c:/work/${p.suffix}-${i}` }))
        .filter((p) => (seen.has(p.path) ? false : (seen.add(p.path), true)));
      if (projects.length === 0) return;
      const data = baseData({ projects, threads: [] });
      if (matched) {
        const pick = projects[0]!;
        let cwd = pick.path;
        if (shouty) cwd = cwd.toUpperCase();
        const f = fakeController(data, `${cwd}/`);
        try {
          assert.equal(f.c.getView().project, pick.title);
          assert.equal(f.c.getView().dialog, undefined, "matched folder must not show the picker");
        } finally {
          f.c.dispose();
        }
        assert.equal(f.sent.length + f.commands.length, 0);
      } else {
        const f = fakeController(data, "d:/somewhere/else");
        try {
          const dlg = f.c.getView().dialog;
          assert.equal(dlg?.title, "Choose project");
          assert.deepEqual(dlg?.items.map((i) => i.id), projects.map((p) => p.id));
          assert.equal(f.c.getView().project, "no project");
          const choice = projects[projects.length - 1]!;
          f.c.act({ type: "choose", id: choice.id });
          assert.equal(f.c.getView().project, choice.title);
        } finally {
          f.c.dispose();
        }
        assert.equal(f.sent.length + f.commands.length, 0);
      }
    }),
    options(40),
  );
});

// ---------------------------------------------------------------------------
// B84: a notice lasts only until the next intent (E-controller example).
// ---------------------------------------------------------------------------

test("B84: any next intent clears a showing notice", async () => {
  const nextArb = fc.constantFrom<Intent>(
    { type: "draft", text: "typed" },
    { type: "cycle", step: 1 },
    { type: "cycle", step: -1 },
    { type: "threads" },
    { type: "actions" },
    { type: "back" },
  );
  await fc.assert(
    fc.property(fc.array(nextArb, { minLength: 1, maxLength: 6 }), (seq) => {
      const f = fakeController(baseData());
      try {
        for (const next of seq) {
          f.c.act({ type: "draft", text: ":nope" });
          f.c.act({ type: "submit" });
          assert.match(f.c.getView().notice ?? "", /nothing was sent/, "setup: unsupported colon command must notice");
          f.c.act(next);
          assert.equal(f.c.getView().notice, undefined, `notice survived intent ${next.type}`);
          f.c.act({ type: "back" });
        }
        assert.equal(f.sent.length, 0);
      } finally {
        f.c.dispose();
      }
    }),
    options(40, { examples: [[[{ type: "draft", text: "" }]], [[{ type: "cycle", step: 1 }]], [[{ type: "threads" }]]] }),
  );
});

// ---------------------------------------------------------------------------
// B85: an incompatible orchestration protocol fails immediately with an
// actionable message and exactly one prepare() — no retries (C-client example).
// ---------------------------------------------------------------------------

test("B85: incompatible protocol versions reject at once, ask prepare() exactly once, and say to update", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 99 }).filter((v) => v !== ORCHESTRATION_PROTOCOL_VERSION),
      async (version) => {
        let prepareCalls = 0;
        const host: Host = {
          owned: true,
          async prepare() {
            prepareCalls += 1;
            return {
              descriptor: {
                environmentId: EnvironmentId.make("env-history-1"),
                label: "History Host",
                platform: { os: "windows", arch: "x64" },
                serverVersion: "0.1.15",
                orchestrationProtocolVersion: version,
                capabilities: { repositoryIdentity: true, connectionProbe: true },
              },
              httpBaseUrl: "http://127.0.0.1:4567",
              socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=history-1",
            };
          },
          async close() {},
        };
        await assert.rejects(
          () => connect(host, { retryBaseDelayMs: 5, retryMaxDelayMs: 10, startupTimeoutMs: 2000 }),
          /newer server|Update T3 Code|not supported by this server|Update your app/i,
          `version ${version} must be refused as incompatible`,
        );
        assert.equal(prepareCalls, 1, `version ${version}: prepare() must be called exactly once`);
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(prepareCalls, 1, `version ${version}: incompatible protocol must not retry`);
      },
    ),
    options(12, { examples: [[1], [3], [0]] }),
  );
});
