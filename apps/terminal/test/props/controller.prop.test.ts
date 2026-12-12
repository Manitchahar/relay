import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Controller, Data, Engine, Harness, Line, Mutation, RequestCard, Snapshot } from "../../src/api.ts";
import { createController, type Turns } from "../../src/controller.ts";
import { command, localAction } from "../../src/turns.ts";
import { fc, options, covering } from "./support.ts";

const codex = { instanceId: "codex", model: "gpt" } as any as ModelSelection;
const codexMini = { instanceId: "codex", model: "gpt-mini" } as any as ModelSelection;
const claude = { instanceId: "claude", model: "opus" } as any as ModelSelection;
const claudeSonnet = { instanceId: "claude", model: "sonnet" } as any as ModelSelection;
const gemini = { instanceId: "gemini", model: "pro" } as any as ModelSelection;

const base = (over: Partial<Data> = {}): Data => ({
  projects: [{ id: "p1", title: "relay", path: "C:\\work\\relay" }, { id: "p2", title: "other", path: "C:\\work\\other" }],
  threads: [{ id: "t1", projectId: "p1", title: "fix", status: "idle" }, { id: "t2", projectId: "p1", title: "other", status: "idle" }],
  harnesses: [{ id: "codex", label: "Codex", models: [codex] }, { id: "claude", label: "Claude", models: [claude], usage: "40%" }],
  lines: [], requests: [], plan: false, canSteer: true, limited: false, ...over,
});

interface PendingDispatch {
  mutation: Mutation;
  resolve(): void;
  reject(e: Error): void;
}

function fake(data: Data = base(), configured?: ModelSelection) {
  const sent: Mutation[] = [];
  const commands: OrchestrationV2Command[] = [];
  const selects: (string | null)[] = [];
  const pending: PendingDispatch[] = [];
  let defaultSel: ModelSelection | undefined = configured;
  let describeHook: ((d: Data) => Data) | undefined;
  let listener: (s: Snapshot) => void = () => {};
  let snap = { connection: "ready", shell: {}, data } as any as Snapshot;
  const engine: Engine = {
    subscribe(l) { listener = l; l(snap); return () => { listener = () => {}; }; },
    select(id) { selects.push(id); },
    dispatch(c) {
      commands.push(c);
      const mutation = sent.at(-1)!;
      return new Promise<void>((resolve, reject) => pending.push({ mutation, resolve, reject }));
    },
    close: async () => {},
  };
  const turns: Turns = {
    describe: (s) => {
      const d = (s as any).data as Data;
      return describeHook ? describeHook(d) : d;
    },
    command: (m) => { sent.push(m); return command(m); },
    localAction,
    needsHandoff: (s, to) => !!(s as any).data.selection && (s as any).data.selection.instanceId !== to.instanceId,
    defaultSelection: () => defaultSel,
  };
  const push = (
    d: { [K in keyof Data]?: Data[K] | undefined },
    conn: Snapshot["connection"] = "ready",
    error?: string,
  ) => {
    const nextData = { ...(snap as any).data, ...d };
    snap = {
      connection: conn,
      ...(error === undefined ? {} : { error }),
      shell: {},
      data: nextData,
    } as any;
    listener(snap);
  };
  const setDefault = (sel: ModelSelection | undefined) => { defaultSel = sel; };
  const setDescribeHook = (fn: ((d: Data) => Data) | undefined) => { describeHook = fn; };
  const getData = () => (snap as any).data as Data;
  const getSnap = () => snap;
  return { engine, turns, sent, commands, selects, pending, push, setDefault, setDescribeHook, getData, getSnap };
}

type Fake = ReturnType<typeof fake>;
type Cmd<M extends object, R> = fc.AsyncCommand<M, R>;

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const settleAt = async (f: Fake, idx: number, ok = true) => {
  const [item] = f.pending.splice(idx, 1);
  if (!item) return undefined;
  if (ok) item.resolve();
  else item.reject(new Error("boom\nsecret"));
  await flush();
  return item.mutation;
};

const sameSel = (a?: ModelSelection, b?: ModelSelection) =>
  !!a && !!b && a.instanceId === b.instanceId && a.model === b.model;

const shownSel = (c: Controller): ModelSelection | undefined => {
  const v = c.getView();
  return v.selected && v.model ? ({ instanceId: v.selected, model: v.model } as ModelSelection) : undefined;
};

// ---------------------------------------------------------------------------
// B7: New-thread harness stability and send selection fidelity
// ---------------------------------------------------------------------------

test("B7: new-thread selection stays pinned across readiness changes and every send matches the view", async () => {
  const ALL_HARNESSES: { id: string; label: string; models: ModelSelection[] }[] = [
    { id: "codex", label: "Codex", models: [codex, codexMini] },
    { id: "claude", label: "Claude", models: [claude, claudeSonnet] },
    { id: "gemini", label: "Gemini", models: [gemini] },
  ];
  const ALL_SELS = [codex, codexMini, claude, claudeSonnet, gemini];
  const hits = { lateReady: 0, sentAfterLateReady: 0, blockedUnready: 0, explicitChange: 0 };

  interface B7Model {
    projectId: string;
    threadId: string | undefined;
    pinned: Map<string, ModelSelection>;
    explicit: Map<string, ModelSelection>;
    readyIds: Set<string>;
    sawLateReadyOnCurrent: boolean;
    inflight: boolean;
    expectedSendSel: ModelSelection | undefined;
    sentCount: number;
  }
  interface B7Real { f: Fake; c: Controller }

  const keyOf = (m: B7Model) => m.threadId ?? `new:${m.projectId}`;

  const harnessSnapshotArb = fc.record({
    order: fc.shuffledSubarray([0, 1, 2], { minLength: 0, maxLength: 3 }),
    readyMask: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
    defaultIdx: fc.oneof(fc.constant(-1), fc.integer({ min: 0, max: ALL_SELS.length - 1 })),
  });

  const pushHarnessesCmd = harnessSnapshotArb.map(({ order, readyMask, defaultIdx }): Cmd<B7Model, B7Real> => ({
    check: () => true,
    async run(m, r) {
      const beforeView = r.c.getView();
      const beforePin = m.pinned.get(m.projectId);
      const harnesses: Harness[] = order.map((idx) => {
        const h = ALL_HARNESSES[idx]!;
        return { id: h.id, label: h.label, models: readyMask[idx] ? h.models : [] };
      });
      const def = defaultIdx >= 0 && harnesses.some((h) => h.id === ALL_SELS[defaultIdx]!.instanceId)
        ? ALL_SELS[defaultIdx]
        : undefined;
      r.f.setDefault(def);
      const prevReady = new Set(m.readyIds);
      m.readyIds = new Set(harnesses.filter((h) => h.models.length > 0).map((h) => h.id));

      r.f.push({ harnesses });
      const afterView = r.c.getView();

      if (m.threadId === undefined) {
        const explicit = m.explicit.get(keyOf(m));
        if (explicit) {
          assert.equal(afterView.selected, explicit.instanceId);
          assert.equal(afterView.model, explicit.model);
        } else if (beforePin) {
          assert.equal(afterView.selected, beforePin.instanceId, "new-thread harness must stay pinned across snapshot updates");
          assert.equal(afterView.model, beforePin.model, "new-thread model must stay pinned across snapshot updates");
          for (const id of m.readyIds) {
            if (!prevReady.has(id) && id !== beforePin.instanceId) {
              hits.lateReady++;
              m.sawLateReadyOnCurrent = true;
            }
          }
        } else if (afterView.selected && afterView.model) {
          if (def && beforeView.selected === undefined) {
            assert.equal(afterView.selected, def.instanceId, "configured default wins when unpinned");
          }
          m.pinned.set(m.projectId, { instanceId: afterView.selected, model: afterView.model } as ModelSelection);
        }
      }
    },
    toString: () => `PushHarnesses(order=${order.join(",")},ready=${readyMask.join(",")})`,
  }));

  const cycleCmd = fc.constantFrom<1 | -1>(1, -1).map((step): Cmd<B7Model, B7Real> => ({
    check: (m) => !m.inflight && m.readyIds.size > 0,
    async run(m, r) {
      const before = shownSel(r.c);
      r.c.act({ type: "cycle", step });
      const after = shownSel(r.c);
      if (after && !sameSel(before, after)) {
        m.explicit.set(keyOf(m), after);
        hits.explicitChange++;
      }
    },
    toString: () => `Cycle(${step})`,
  }));

  const submitCmd = fc.stringMatching(/^[a-z]{1,8}$/).map((text): Cmd<B7Model, B7Real> => ({
    check: (m) => !m.inflight,
    async run(m, r) {
      r.c.act({ type: "draft", text });
      const viewAtEnter = r.c.getView();
      const shown = shownSel(r.c);
      const isShownReady = !!shown && m.readyIds.has(shown.instanceId);
      const prevLen = r.f.sent.length;

      r.c.act({ type: "submit" });

      if (!shown || !isShownReady) {
        assert.equal(r.f.sent.length, prevLen, "unready or missing harness must not send");
        hits.blockedUnready++;
        return;
      }
      if (r.c.getView().dialog?.kind === "confirm") {
        r.c.act({ type: "choose", id: "send" });
      }
      assert.equal(r.f.sent.length, prevLen + 1, "ready harness must initiate create/send");
      const mut = r.f.sent.at(-1)!;
      assert.ok(mut.type === "create" || mut.type === "send");
      assert.deepEqual(mut.selection, { instanceId: viewAtEnter.selected, model: viewAtEnter.model });
      m.inflight = true;
      m.expectedSendSel = mut.selection;
      m.sentCount = r.f.sent.length;
      if (m.sawLateReadyOnCurrent) hits.sentAfterLateReady++;
    },
    toString: () => `Submit(${text})`,
  }));

  const settleCmd = fc.boolean().map((ok): Cmd<B7Model, B7Real> => ({
    check: (m) => m.inflight,
    async run(m, r) {
      const first = await settleAt(r.f, 0, ok);
      if (first?.type === "create") {
        if (ok) {
          assert.equal(r.f.sent.length, m.sentCount + 1, "create completion must dispatch send");
          const sendMut = r.f.sent.at(-1)!;
          assert.equal(sendMut.type, "send");
          assert.deepEqual((sendMut as Extract<Mutation, { type: "send" }>).selection, m.expectedSendSel);
          m.explicit.delete(keyOf(m));
          m.threadId = first.threadId;
          m.explicit.set(first.threadId, m.expectedSendSel!);
          await settleAt(r.f, 0, true);
          r.f.push({ threadId: first.threadId, selection: m.expectedSendSel });
        }
      } else if (first?.type === "send" && ok) {
        r.f.push({ selection: first.selection });
      }
      m.inflight = false;
      m.expectedSendSel = undefined;
    },
    toString: () => `Settle(${ok})`,
  }));

  const switchNewCmd: Cmd<B7Model, B7Real> = {
    check: (m) => !m.inflight && m.threadId !== undefined,
    async run(m, r) {
      r.c.act({ type: "new" });
      m.threadId = undefined;
      const shown = shownSel(r.c);
      const expected = m.explicit.get(keyOf(m)) ?? m.pinned.get(m.projectId);
      if (expected) {
        assert.deepEqual(shown, expected);
      } else if (shown) {
        m.pinned.set(m.projectId, shown);
      }
    },
    toString: () => "NewThread",
  };

  const switchProjectCmd = fc.constantFrom("p1", "p2").map((pid): Cmd<B7Model, B7Real> => ({
    check: (m) => !m.inflight && m.projectId !== pid,
    async run(m, r) {
      r.c.act({ type: "threads" });
      r.c.act({ type: "choose", id: "\0projects" });
      r.c.act({ type: "choose", id: pid });
      m.projectId = pid;
      m.threadId = undefined;
      const after = shownSel(r.c);
      const expected = m.explicit.get(keyOf(m)) ?? m.pinned.get(pid);
      if (expected) assert.deepEqual(after, expected);
      else if (after) m.pinned.set(pid, after);
    },
    toString: () => `SwitchProject(${pid})`,
  }));

  const cmdsArb = fc.commands(
    [pushHarnessesCmd, pushHarnessesCmd, cycleCmd, submitCmd, submitCmd, settleCmd, fc.constant(switchNewCmd), switchProjectCmd],
    { maxCommands: 22, size: "+2" },
  );

  await covering(hits, () => fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 3 }).map((n) => n > 0), // start with codex unready & claude ready (dangerous late-ready setup)
      fc.boolean(),
      cmdsArb,
      async (lateCodex, configuredCodex, cmds) => {
        const initHarnesses: Harness[] = lateCodex
          ? [{ id: "codex", label: "Codex", models: [] }, { id: "claude", label: "Claude", models: [claude, claudeSonnet] }]
          : [{ id: "claude", label: "Claude", models: [claude, claudeSonnet] }, { id: "codex", label: "Codex", models: [codex, codexMini] }];
        const f = fake(base({ harnesses: initHarnesses }), configuredCodex ? codex : undefined);
        const c = createController(f.engine, "c:/work/relay/", f.turns);
        try {
          const initShown = shownSel(c);
          if (configuredCodex) {
            assert.deepEqual(initShown, codex, "configured default must win even before ready");
          }
          const pinned = new Map<string, ModelSelection>();
          if (initShown) pinned.set("p1", initShown);
          const model: B7Model = {
            projectId: "p1",
            threadId: undefined,
            pinned,
            explicit: new Map(),
            readyIds: new Set(initHarnesses.filter((h) => h.models.length > 0).map((h) => h.id)),
            sawLateReadyOnCurrent: false,
            inflight: false,
            expectedSendSel: undefined,
            sentCount: 0,
          };
          await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
        } finally {
          c.dispose();
        }
      },
    ),
    options(60),
  ));

  assert.ok(hits.lateReady > 0, `expected late-ready harness transitions: ${JSON.stringify(hits)}`);
  assert.ok(hits.sentAfterLateReady > 0, `expected sends after a late harness became ready: ${JSON.stringify(hits)}`);
  assert.ok(hits.blockedUnready > 0, `expected blocked sends when shown harness was unready: ${JSON.stringify(hits)}`);
});

// ---------------------------------------------------------------------------
// B8: Esc stop arming, 1.5 s window, dialog close, and :stop
// ---------------------------------------------------------------------------

test("B8: only two consecutive stops within 1.5 s for the same run or :stop interrupt a turn", async () => {
  const hits = { armed: 0, doubleStop: 0, expired: 0, extraEscAfterDialog: 0, runChangedWhileArmed: 0, colonStop: 0 };

  interface B8Model {
    activeRunId: string | undefined;
    modalOpen: boolean;
    armed: { runId: string; armedAt: number } | undefined;
    stoppingRunId: string | undefined;
    now: number;
    nextRunSeq: number;
  }
  interface B8Real { f: Fake; c: Controller }

  const stopPressCmd: Cmd<B8Model, B8Real> = {
    check: () => true,
    async run(m, r) {
      const prevInterrupts = r.f.sent.filter((x) => x.type === "interrupt").length;
      const shouldInterrupt =
        !m.modalOpen &&
        !!m.activeRunId &&
        m.armed?.runId === m.activeRunId &&
        m.now - m.armed.armedAt < 1500 &&
        m.stoppingRunId !== m.activeRunId;

      r.c.act({ type: "stop" });
      const interrupts = r.f.sent.filter((x) => x.type === "interrupt");
      if (shouldInterrupt) {
        assert.equal(interrupts.length, prevInterrupts + 1, "second stop within 1.5s for same run must interrupt");
        assert.equal((interrupts.at(-1) as Extract<Mutation, { type: "interrupt" }>).runId, m.activeRunId);
        m.armed = undefined;
        m.stoppingRunId = m.activeRunId;
        hits.doubleStop++;
      } else {
        assert.equal(interrupts.length, prevInterrupts, "must not interrupt without two in-window stops for same run");
        if (!m.modalOpen && m.activeRunId && m.stoppingRunId !== m.activeRunId) {
          m.armed = { runId: m.activeRunId, armedAt: m.now };
          assert.equal(r.c.getView().notice, "Press Esc again to stop");
          hits.armed++;
        }
      }
    },
    toString: () => "Stop",
  };

  const openDialogCmd = fc.constantFrom<"actions" | "threads" | "help">("actions", "threads", "help").map(
    (type): Cmd<B8Model, B8Real> => ({
      check: (m) => !m.modalOpen,
      async run(m, r) {
        m.armed = undefined;
        r.c.act({ type });
        m.modalOpen = !!r.c.getView().dialog;
      },
      toString: () => `Open(${type})`,
    }),
  );

  const closeDialogAndMaybeEscCmd = fc.integer({ min: 0, max: 3 }).map((n): Cmd<B8Model, B8Real> => {
    const extraEsc = n > 0;
    return {
    check: (m) => m.modalOpen,
    async run(m, r) {
      m.armed = undefined;
      r.c.act({ type: "back" });
      m.modalOpen = false;
      assert.equal(r.c.getView().dialog, undefined);
      if (extraEsc) {
        const prev = r.f.sent.filter((x) => x.type === "interrupt").length;
        r.c.act({ type: "stop" });
        const after = r.f.sent.filter((x) => x.type === "interrupt").length;
        assert.equal(after, prev, "extra Esc after closing dialog must never interrupt");
        if (m.activeRunId && m.stoppingRunId !== m.activeRunId) {
          m.armed = { runId: m.activeRunId, armedAt: m.now };
          hits.extraEscAfterDialog++;
        }
      }
    },
    toString: () => `CloseDialog(extraEsc=${extraEsc})`,
  };
  });

  const otherIntentCmd = fc.constantFrom<"draft" | "cycle">("draft", "cycle").map((kind): Cmd<B8Model, B8Real> => ({
    check: (m) => !m.modalOpen,
    async run(m, r) {
      m.armed = undefined;
      if (kind === "draft") r.c.act({ type: "draft", text: "abc" });
      else r.c.act({ type: "cycle", step: 1 });
    },
    toString: () => `Other(${kind})`,
  }));

  const tickCmd = fc.oneof(
    fc.constantFrom(1, 300, 1499),
    fc.constantFrom(1500, 1501, 2000),
  ).map((ms): Cmd<B8Model, B8Real> => ({
    check: () => true,
    async run(m, r) {
      mock.timers.tick(ms);
      m.now += ms;
      if (m.armed && m.now - m.armed.armedAt >= 1500) {
        m.armed = undefined;
        hits.expired++;
        assert.notEqual(r.c.getView().notice, "Press Esc again to stop", "arming warning should clear after 1.5s");
      }
    },
    toString: () => `Tick(${ms})`,
  }));

  const changeRunCmd = fc.boolean().map((startNew): Cmd<B8Model, B8Real> => ({
    check: () => true,
    async run(m, r) {
      if (m.armed) hits.runChangedWhileArmed++;
      const next = startNew ? `r${++m.nextRunSeq}` : undefined;
      m.activeRunId = next;
      if (next !== m.stoppingRunId) m.stoppingRunId = undefined;
      r.f.push({ activeRunId: next }, r.f.getSnap().connection);
    },
    toString: () => `ChangeRun(start=${startNew})`,
  }));

  const colonStopCmd: Cmd<B8Model, B8Real> = {
    check: (m) => !m.modalOpen,
    async run(m, r) {
      m.armed = undefined;
      const prev = r.f.sent.filter((x) => x.type === "interrupt").length;
      r.c.act({ type: "draft", text: ":stop" });
      r.c.act({ type: "submit" });
      const interrupts = r.f.sent.filter((x) => x.type === "interrupt");
      if (m.activeRunId && m.stoppingRunId !== m.activeRunId) {
        assert.equal(interrupts.length, prev + 1, ":stop must interrupt immediately");
        m.stoppingRunId = m.activeRunId;
        hits.colonStop++;
      } else {
        assert.equal(interrupts.length, prev);
      }
    },
    toString: () => "ColonStop",
  };

  const settleInterruptCmd = fc.boolean().map((ok): Cmd<B8Model, B8Real> => ({
    check: (_m) => true,
    async run(m, r) {
      if (!r.f.pending.length) return;
      const mut = await settleAt(r.f, 0, ok);
      // A late failure for a run that is no longer the one being stopped changes nothing (I-controller-14).
      if (mut?.type === "interrupt" && !ok && mut.runId === m.stoppingRunId) {
        m.stoppingRunId = undefined;
      }
    },
    toString: () => `SettleInterrupt(${ok})`,
  }));

  const cmdsArb = fc.commands(
    [fc.constant(stopPressCmd), fc.constant(stopPressCmd), openDialogCmd, closeDialogAndMaybeEscCmd, closeDialogAndMaybeEscCmd, otherIntentCmd, tickCmd, tickCmd, changeRunCmd, changeRunCmd, fc.constant(colonStopCmd), settleInterruptCmd],
    { maxCommands: 36, size: "+2" },
  );

  await covering(hits, () => fc.assert(
    fc.asyncProperty(cmdsArb, async (cmds) => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const f = fake(base({ threadId: "t1", selection: codex, activeRunId: "r1" }));
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      try {
        const model: B8Model = {
          activeRunId: "r1",
          modalOpen: false,
          armed: undefined,
          stoppingRunId: undefined,
          now: 0,
          nextRunSeq: 1,
        };
        await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
      } finally {
        c.dispose();
        mock.timers.reset();
      }
    }),
    options(60),
  ));

  assert.ok(hits.doubleStop > 0, `expected double-stop within 1.5s: ${JSON.stringify(hits)}`);
  assert.ok(hits.expired > 0, `expected expired arming window: ${JSON.stringify(hits)}`);
  assert.ok(hits.extraEscAfterDialog > 0, `expected extra Esc after closing dialog: ${JSON.stringify(hits)}`);
  assert.ok(hits.runChangedWhileArmed > 0, `expected run change while armed: ${JSON.stringify(hits)}`);
  assert.ok(hits.colonStop > 0, `expected :stop interrupt: ${JSON.stringify(hits)}`);
});

// ---------------------------------------------------------------------------
// B9: Harness-switch confirmation focus and confirmation gate
// ---------------------------------------------------------------------------

test("B9: cross-harness sends require confirmation and focus confirm rather than Cancel", async () => {
  const hits = { handoffIdle: 0, handoffBusy: 0, confirmedCross: 0, cancelled: 0, staleBlocked: 0 };

  interface B9Model {
    serverSel: ModelSelection;
    activeRunId: string | undefined;
    confirmedCrossPending: boolean;
    inflight: boolean;
    pendingHandoff: { sel: ModelSelection; text: string; runId: string | undefined } | undefined;
    staleMutated: boolean;
    nextRun: number;
  }
  interface B9Real { f: Fake; c: Controller }

  const cycleCmd: Cmd<B9Model, B9Real> = {
    check: (m) => !m.inflight && !m.activeRunId && !m.pendingHandoff,
    async run(_m, r) {
      r.c.act({ type: "cycle", step: 1 });
    },
    toString: () => "Cycle",
  };

  const toggleRunCmd = fc.boolean().map((busy): Cmd<B9Model, B9Real> => ({
    check: () => true,
    async run(m, r) {
      const next = busy ? `r${++m.nextRun}` : undefined;
      m.activeRunId = next;
      r.f.push({ activeRunId: next }, r.f.getSnap().connection);
    },
    toString: () => `ToggleRun(${busy})`,
  }));

  const submitCmd = fc.stringMatching(/^[a-z]{1,8}$/).map((text): Cmd<B9Model, B9Real> => ({
    check: (m) => !m.inflight && !m.pendingHandoff,
    async run(m, r) {
      r.c.act({ type: "draft", text });
      const sel = shownSel(r.c)!;
      const isHandoff = sel.instanceId !== m.serverSel.instanceId;
      const prevSent = r.f.sent.length;
      r.c.act({ type: "submit" });

      if (r.f.getSnap().connection !== "ready") {
        assert.equal(r.f.sent.length, prevSent, "must not send while disconnected");
        return;
      }
      if (isHandoff) {
        assert.equal(r.f.sent.length, prevSent, "cross-harness send must never dispatch without confirmation");
        const dlg = r.c.getView().dialog;
        assert.ok(dlg, "cross-harness submit must open a confirmation dialog");
        assert.equal(dlg.kind, "confirm");
        const focused = dlg.items[dlg.focus ?? 0]!;
        assert.notEqual(focused.id, "cancel", "handoff confirmation must not focus Cancel");
        if (m.activeRunId) {
          assert.equal(focused.id, "queue");
          assert.ok(!dlg.items.some((i) => i.id === "steer"), "steer must not be offered across harnesses");
          hits.handoffBusy++;
        } else {
          assert.equal(focused.id, "send");
          hits.handoffIdle++;
        }
        m.pendingHandoff = { sel, text, runId: m.activeRunId };
        m.staleMutated = false;
      } else if (!m.activeRunId) {
        assert.equal(r.f.sent.length, prevSent + 1);
        m.inflight = true;
      } else {
        // Same-harness busy dialog: close it cleanly
        assert.equal(r.c.getView().dialog?.kind, "confirm");
        r.c.act({ type: "back" });
      }
    },
    toString: () => `Submit(${text})`,
  }));

  const mutateDuringConfirmCmd = fc.constantFrom<"draft" | "disconnect">("draft", "disconnect").map(
    (kind): Cmd<B9Model, B9Real> => ({
      check: (m) => !!m.pendingHandoff,
      async run(m, r) {
        m.staleMutated = true;
        if (kind === "draft") r.c.act({ type: "draft", text: "changed" });
        else r.f.push({}, "disconnected");
      },
      toString: () => `MutateConfirm(${kind})`,
    }),
  );

  const confirmFocusedCmd: Cmd<B9Model, B9Real> = {
    check: (m) => !!m.pendingHandoff,
    async run(m, r) {
      const dlg = r.c.getView().dialog!;
      const focusedId = dlg.items[dlg.focus ?? 0]!.id;
      const prevSent = r.f.sent.length;
      const h = m.pendingHandoff!;
      const runNow = m.activeRunId;
      m.pendingHandoff = undefined;
      r.c.act({ type: "choose", id: focusedId });

      const staleRun = h.runId === undefined ? runNow !== undefined : (runNow !== undefined && runNow !== h.runId);
      if (m.staleMutated || staleRun) {
        assert.equal(r.f.sent.length, prevSent, "stale confirmation must not send");
        hits.staleBlocked++;
        if (r.f.getSnap().connection !== "ready") r.f.push({}, "ready");
      } else {
        assert.equal(r.f.sent.length, prevSent + 1, "focused confirm choice must send");
        const sent = r.f.sent.at(-1) as Extract<Mutation, { type: "send" }>;
        assert.deepEqual(sent.selection, h.sel);
        m.inflight = true;
        hits.confirmedCross++;
      }
    },
    toString: () => "ConfirmFocused",
  };

  const cancelConfirmCmd = fc.boolean().map((useBack): Cmd<B9Model, B9Real> => ({
    check: (m) => !!m.pendingHandoff,
    async run(m, r) {
      const prevSent = r.f.sent.length;
      const h = m.pendingHandoff!;
      m.pendingHandoff = undefined;
      r.c.act(useBack ? { type: "back" } : { type: "choose", id: "cancel" });
      assert.equal(r.f.sent.length, prevSent, "cancelling handoff must not send");
      if (!m.staleMutated) assert.equal(r.c.getView().draft, h.text);
      if (r.f.getSnap().connection !== "ready") r.f.push({}, "ready");
      hits.cancelled++;
    },
    toString: () => `Cancel(${useBack})`,
  }));

  const settleCmd = fc.boolean().map((ok): Cmd<B9Model, B9Real> => ({
    check: (m) => m.inflight,
    async run(m, r) {
      const mut = await settleAt(r.f, 0, ok);
      if (ok && mut?.type === "send") {
        m.serverSel = mut.selection;
        r.f.push({ selection: mut.selection });
      }
      m.inflight = false;
    },
    toString: () => `Settle(${ok})`,
  }));

  const cmdsArb = fc.commands(
    [fc.constant(cycleCmd), toggleRunCmd, submitCmd, mutateDuringConfirmCmd, mutateDuringConfirmCmd, fc.constant(confirmFocusedCmd), cancelConfirmCmd, settleCmd],
    { maxCommands: 26, size: "+2" },
  );

  await covering(hits, () => fc.assert(
    fc.asyncProperty(fc.boolean(), cmdsArb, async (startBusy, cmds) => {
      const f = fake(base({ threadId: "t1", selection: codex }));
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      // Bias starting on claude so handoff triggers right away, including when a run starts
      c.act({ type: "cycle", step: 1 });
      if (startBusy) f.push({ activeRunId: "r1" });
      try {
        const model: B9Model = {
          serverSel: codex,
          activeRunId: startBusy ? "r1" : undefined,
          confirmedCrossPending: false,
          inflight: false,
          pendingHandoff: undefined,
          staleMutated: false,
          nextRun: 1,
        };
        await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
      } finally {
        c.dispose();
      }
    }),
    options(60),
  ));

  assert.ok(hits.handoffIdle > 0, "expected idle handoff confirm");
  assert.ok(hits.handoffBusy > 0, "expected busy handoff confirm");
  assert.ok(hits.confirmedCross > 0, "expected confirmed cross-harness send");
  assert.ok(hits.cancelled > 0, "expected cancelled handoff");
  assert.ok(hits.staleBlocked > 0, "expected stale handoff blocked");
});

// ---------------------------------------------------------------------------
// B10: Leading blank/odd-whitespace lines, title <= 60 codepoints, no split surrogate pairs, exact text
// ---------------------------------------------------------------------------

test("B10: messages with leading blank/odd-whitespace lines create valid titles <= 60 chars and send unchanged", async () => {
  const hits = { leadingBlankLine: 0, surrogateBoundary: 0, oddWhitespace: 0, whitespaceOnlyBlocked: 0 };

  const oddSpaceChar = fc.constantFrom(" ", "\t", "\u00A0", "\u2003", "\uFEFF");
  const oddEol = fc.constantFrom("\n", "\r\n", "\r", "\u2028", "\u2029");
  const spaceRun = fc.array(oddSpaceChar, { minLength: 0, maxLength: 4 }).map((a) => a.join(""));
  const leadingBlankLines = fc.array(
    fc.tuple(spaceRun, oddEol).map(([s, e]) => s + e),
    { minLength: 0, maxLength: 3 },
  ).map((a) => a.join(""));

  const visibleUnit = fc.oneof(
    fc.constantFrom("a", "b", "x", "1", "Z", "?", "$", "é"),
    fc.constantFrom("😀", "🚀", "𐍈", "🧪"),
  );
  // Include 58..65 codepoints frequently to hit surrogate pairs right at the 60-char boundary
  const firstLineBody = fc.oneof(
    fc.array(fc.oneof(visibleUnit, fc.constant("\u200B"), fc.constant(" "), fc.constant("\u00A0")), { minLength: 1, maxLength: 20 }).map((a) => a.join("")),
    fc.tuple(
      fc.stringMatching(/^[a-z]{58,60}$/),
      fc.constantFrom("😀", "🚀", "𐍈"),
      fc.stringMatching(/^[a-z]{0,5}$/),
    ).map(([pre, emoji, post]) => pre + emoji + post),
    fc.array(fc.constantFrom("😀", "🚀", "a"), { minLength: 59, maxLength: 65 }).map((a) => a.join("")),
  ).filter((s) => s.trim().length > 0 && !/^[:/]/.test(s.trimStart()));

  const trailingBody = fc.oneof(
    fc.constant(""),
    fc.tuple(oddEol, spaceRun, fc.stringMatching(/^[a-z0-9 ]{0,15}$/)).map(([e, s, b]) => e + s + b),
  );

  const visibleMessageArb = fc.tuple(leadingBlankLines, spaceRun, firstLineBody, trailingBody)
    .map(([lead, sp, body, tail]) => lead + sp + body + tail)
    .filter((s) => localAction(s) === "send" && s.trim().length > 0 && s.isWellFormed());

  const whitespaceOnlyArb = fc.array(
    fc.constantFrom(" ", "\t", "\n", "\r\n", "\u2028", "\u00A0"),
    { minLength: 1, maxLength: 8 },
  ).map((a) => a.join(""));

  const draftArb = fc.oneof(
    { weight: 4, arbitrary: visibleMessageArb },
    { weight: 1, arbitrary: whitespaceOnlyArb },
  );

  interface B10Model { inflight: boolean; pendingText: string | undefined; hasThread: boolean }
  interface B10Real { f: Fake; c: Controller }

  const sendDraftCmd = draftArb.map((text): Cmd<B10Model, B10Real> => ({
    check: (m) => !m.inflight && !m.hasThread,
    async run(m, r) {
      const prevLen = r.f.sent.length;
      r.c.act({ type: "draft", text });
      r.c.act({ type: "submit" });

      if (!text.trim()) {
        assert.equal(r.f.sent.length, prevLen, "whitespace-only text must not create or send");
        hits.whitespaceOnlyBlocked++;
        return;
      }

      if (/^[\s\u00A0\uFEFF]*[\n\r\u2028\u2029]/.test(text)) hits.leadingBlankLine++;
      if (/[\r\u2028\u2029\u00A0\u200B]/.test(text)) hits.oddWhitespace++;

      assert.equal(r.f.sent.length, prevLen + 1, `visible text should create thread: ${JSON.stringify(text)}`);
      const created = r.f.sent.at(-1)!;
      assert.equal(created.type, "create");
      const title = (created as Extract<Mutation, { type: "create" }>).title;
      assert.ok(title.trim().length > 0, "title must be non-empty");
      assert.ok([...title].length <= 60, `title exceeded 60 codepoints: ${[...title].length}`);
      assert.ok(title.isWellFormed(), "title must never split a surrogate pair");
      if ([...text.trim().split("\n")[0]!.trim()].length > 60 && title.length > 60) {
        hits.surrogateBoundary++;
      }

      m.inflight = true;
      m.pendingText = text;
    },
    toString: () => `Send(${JSON.stringify(text).slice(0, 24)})`,
  }));

  const settleCmd = fc.boolean().map((ok): Cmd<B10Model, B10Real> => ({
    check: (m) => m.inflight,
    async run(m, r) {
      const created = await settleAt(r.f, 0, ok);
      if (ok && created?.type === "create") {
        const sent = r.f.sent.at(-1) as Extract<Mutation, { type: "send" }>;
        assert.equal(sent.type, "send");
        assert.equal(sent.text, m.pendingText, "sent text must be byte-for-byte unchanged");
        await settleAt(r.f, 0, true);
        m.hasThread = true;
      }
      m.inflight = false;
      m.pendingText = undefined;
    },
    toString: () => `Settle(${ok})`,
  }));

  const newThreadCmd: Cmd<B10Model, B10Real> = {
    check: (m) => !m.inflight && m.hasThread,
    async run(m, r) {
      r.c.act({ type: "new" });
      m.hasThread = false;
    },
    toString: () => "New",
  };

  await covering(hits, () => fc.assert(
    fc.asyncProperty(fc.commands([sendDraftCmd, settleCmd, fc.constant(newThreadCmd)], { maxCommands: 14 }), async (cmds) => {
      const f = fake();
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      try {
        await fc.asyncModelRun(
          () => ({ model: { inflight: false, pendingText: undefined, hasThread: false }, real: { f, c } }),
          cmds,
        );
      } finally {
        c.dispose();
      }
    }),
    options(60),
  ));

  assert.ok(hits.leadingBlankLine > 0, "expected leading blank-line messages");
  assert.ok(hits.oddWhitespace > 0, "expected odd whitespace / line endings");
  assert.ok(hits.surrogateBoundary > 0, "expected astral surrogate-pair boundary titles");
  assert.ok(hits.whitespaceOnlyBlocked > 0, "expected whitespace-only messages blocked");
});

// ---------------------------------------------------------------------------
// B11: Approval answered at most once across thread switches, loading gaps, late projections & failures
// ---------------------------------------------------------------------------

test("B11: each approval gets at most one accepted answer for its owning thread; failures can retry", async () => {
  const REQ_OWNERS: Record<string, string> = { q1: "t1", q2: "t1", q4: "t2" };
  const makeReq = (id: string, canDecide = true): RequestCard => ({ id, title: id, detail: "cmd", canDecide });

  const hits = {
    accepted: 0,
    failedThenRetried: 0,
    revisitedWhileAnswered: 0,
    loadingGapWhileAnswered: 0,
    lateOtherThreadProj: 0,
  };

  interface B11Model {
    uiThreadId: string | undefined;
    projThreadId: string | undefined;
    serverReqs: Map<string, RequestCard[]>; // per-thread still-unacknowledged requests
    accepted: Set<string>;
    inflight: { requestId: string; threadId: string } | undefined;
    failedOnce: Set<string>;
    answeredAndLeft: Set<string>;
  }
  interface B11Real { f: Fake; c: Controller }

  const assertPendingSafe = (m: B11Model, c: Controller) => {
    const v = c.getView();
    if (m.uiThreadId && m.projThreadId === m.uiThreadId) {
      const serverDecidable = (m.serverReqs.get(m.uiThreadId) ?? []).filter(
        (r) => r.canDecide && !m.accepted.has(r.id) && m.inflight?.requestId !== r.id,
      );
      assert.equal(v.pending, serverDecidable.length, "pending count must exclude answered/inflight requests even on stale projection");
    } else {
      assert.equal(v.pending, 0, "must not show pending requests during loading gap or mismatched projection");
    }
  };

  const switchThreadCmd = fc.constantFrom<string | undefined>("t1", "t2", "t1", "t2", undefined).map(
    (target): Cmd<B11Model, B11Real> => ({
      check: () => true,
      async run(m, r) {
        for (const [id, owner] of Object.entries(REQ_OWNERS)) {
          if (m.uiThreadId === owner && target !== owner && m.accepted.has(id)) {
            m.answeredAndLeft.add(id);
          }
        }
        r.c.act({ type: "threads" });
        r.c.act({ type: "choose", id: target ?? "\0new" });
        m.uiThreadId = target;
        assertPendingSafe(m, r.c);
      },
      toString: () => `Switch(${target ?? "new"})`,
    }),
  );

  const pushProjCmd = fc.record({
    tid: fc.constantFrom<"t1" | "t2" | "t3" | undefined>("t1", "t2", undefined),
    catchup: fc.integer({ min: 0, max: 7 }).map((n) => n === 0),
  }).map(({ tid, catchup }): Cmd<B11Model, B11Real> => ({
    check: () => true,
    async run(m, r) {
      if (tid === undefined) {
        m.projThreadId = undefined;
        r.f.push({ threadId: undefined, requests: [] });
        if (m.accepted.size > 0) hits.loadingGapWhileAnswered++;
      } else {
        if (catchup) {
          const kept = (m.serverReqs.get(tid) ?? []).filter((req) => !m.accepted.has(req.id));
          m.serverReqs.set(tid, kept);
        }
        m.projThreadId = tid;
        const reqs = m.serverReqs.get(tid) ?? [];
        r.f.push({ threadId: tid, selection: codex, requests: reqs });
        if (tid !== m.uiThreadId && m.accepted.size > 0) hits.lateOtherThreadProj++;
        if (tid === m.uiThreadId && !catchup) {
          for (const req of reqs) {
            if (m.answeredAndLeft.has(req.id) && m.accepted.has(req.id)) hits.revisitedWhileAnswered++;
          }
        }
      }
      assertPendingSafe(m, r.c);
    },
    toString: () => `Proj(${tid ?? "gap"},catchup=${catchup})`,
  }));

  const pushMatchingProjCmd = fc.integer({ min: 0, max: 9 }).map((n): Cmd<B11Model, B11Real> => {
    const catchup = n === 0;
    return {
    check: (m) => m.uiThreadId !== undefined,
    async run(m, r) {
      const tid = m.uiThreadId!;
      if (catchup) {
        const kept = (m.serverReqs.get(tid) ?? []).filter((req) => !m.accepted.has(req.id));
        m.serverReqs.set(tid, kept);
      }
      m.projThreadId = tid;
      const reqs = m.serverReqs.get(tid) ?? [];
      r.f.push({ threadId: tid, selection: codex, requests: reqs });
      if (!catchup) {
        for (const req of reqs) {
          if (m.answeredAndLeft.has(req.id) && m.accepted.has(req.id)) hits.revisitedWhileAnswered++;
        }
      }
      assertPendingSafe(m, r.c);
    },
    toString: () => `ProjMatch(catchup=${catchup})`,
  };
  });

  const answerCmd = fc.record({
    allow: fc.boolean(),
    dismiss: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
  }).map(({ allow, dismiss }): Cmd<B11Model, B11Real> => ({
    check: () => true,
    async run(m, r) {
      r.c.act({ type: "requests" });
      let dlg = r.c.getView().dialog;
      if (!dlg) {
        assertPendingSafe(m, r.c);
        return;
      }
      if (dlg.kind === "picker") {
        // Pick the first decidable (non-view-only) item if any, else first item
        const item = dlg.items.find((i) => i.hint !== "view only") ?? dlg.items[0]!;
        r.c.act({ type: "choose", id: item.id });
        dlg = r.c.getView().dialog;
        if (!dlg) return;
      }
      assert.equal(dlg.kind, "decision");
      const canDecide = dlg.items.some((i) => i.id === "allow");
      const choice = dismiss || !canDecide ? "dismiss" : allow ? "allow" : "decline";
      const prevLen = r.f.sent.length;
      r.c.act({ type: "choose", id: choice });

      if (choice === "dismiss" || m.inflight) {
        assert.equal(r.f.sent.length, prevLen);
      } else {
        assert.equal(r.f.sent.length, prevLen + 1, "decidable open request must dispatch respond");
        const mut = r.f.sent.at(-1) as Extract<Mutation, { type: "respond" }>;
        assert.equal(mut.type, "respond");
        assert.equal(mut.threadId, REQ_OWNERS[mut.requestId], "response must target the request's owning thread");
        assert.ok(!m.accepted.has(mut.requestId), "must never send a second response for an accepted request");
        if (m.failedOnce.has(mut.requestId)) hits.failedThenRetried++;
        m.inflight = { requestId: mut.requestId, threadId: mut.threadId };
      }
      assertPendingSafe(m, r.c);
    },
    toString: () => `Answer(${dismiss ? "dismiss" : allow})`,
  }));

  const settleCmd = fc.boolean().map((ok): Cmd<B11Model, B11Real> => ({
    check: (m) => !!m.inflight,
    async run(m, r) {
      const inf = m.inflight!;
      await settleAt(r.f, 0, ok);
      m.inflight = undefined;
      if (ok) {
        m.accepted.add(inf.requestId);
        hits.accepted++;
      } else {
        m.failedOnce.add(inf.requestId);
      }
      assertPendingSafe(m, r.c);
    },
    toString: () => `Settle(${ok})`,
  }));

  const cmdsArb = fc.commands(
    [switchThreadCmd, switchThreadCmd, pushProjCmd, pushMatchingProjCmd, pushMatchingProjCmd, answerCmd, answerCmd, settleCmd, settleCmd],
    { maxCommands: 48, size: "+2" },
  );

  await covering(hits, () => fc.assert(
    fc.asyncProperty(fc.boolean(), cmdsArb, async (startOnT1, cmds) => {
      const f = fake(base({
        threads: [
          { id: "t1", projectId: "p1", title: "a", status: "idle" },
          { id: "t2", projectId: "p1", title: "b", status: "idle" },
          { id: "t3", projectId: "p1", title: "c", status: "idle" },
        ],
      }));
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      try {
        const serverReqs = new Map<string, RequestCard[]>([
          ["t1", [makeReq("q1"), makeReq("q2"), makeReq("q3", false)]],
          ["t2", [makeReq("q4")]],
          ["t3", []],
        ]);
        if (startOnT1) {
          c.act({ type: "threads" });
          c.act({ type: "choose", id: "t1" });
          f.push({ threadId: "t1", selection: codex, requests: serverReqs.get("t1") });
        }
        const model: B11Model = {
          uiThreadId: startOnT1 ? "t1" : undefined,
          projThreadId: startOnT1 ? "t1" : undefined,
          serverReqs,
          accepted: new Set(),
          inflight: undefined,
          failedOnce: new Set(),
          answeredAndLeft: new Set(),
        };
        await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
      } finally {
        c.dispose();
      }
    }),
    options(80),
  ));

  assert.ok(hits.accepted > 0, `expected accepted responses: ${JSON.stringify(hits)}`);
  assert.ok(hits.failedThenRetried > 0, `expected failed response retried: ${JSON.stringify(hits)}`);
  assert.ok(hits.revisitedWhileAnswered > 0, `expected revisiting thread with stale answered request: ${JSON.stringify(hits)}`);
  assert.ok(hits.loadingGapWhileAnswered > 0, `expected loading gap while request answered: ${JSON.stringify(hits)}`);
});

// ---------------------------------------------------------------------------
// B12: At most one send per confirmed Enter; failed send keeps draft & never retries; drafts isolated
// ---------------------------------------------------------------------------

test("B12: at most one send per confirmed Enter, failed sends keep draft without retrying, and drafts stay isolated", async () => {
  const hits = {
    repeatedEnterBlocked: 0,
    sendFailedKeptDraft: 0,
    createFailedKeptDraft: 0,
    editedDuringSendKept: 0,
    draftIsolationChecked: 0,
  };

  interface B12Model {
    currentKey: string; // "new:p1" | "t1" | "t2" | createdId
    drafts: Map<string, string>;
    knownThreads: Set<string>;
    epoch: number;
    confirmedEnters: number;
    sendsDispatched: number;
    inflight: { stage: "create" | "send"; key: string; text: string; createdId?: string; epoch?: number; left?: string } | undefined;
  }
  interface B12Real { f: Fake; c: Controller }

  const keyFor = (tid: string | undefined) => tid ?? "new:p1";

  const editDraftCmd = fc.stringMatching(/^[a-z0-9 ]{0,12}$/).map((text): Cmd<B12Model, B12Real> => ({
    check: () => true,
    async run(m, r) {
      r.c.act({ type: "draft", text });
      m.drafts.set(m.currentKey, text);
      assert.equal(r.c.getView().draft, text);
    },
    toString: () => `Draft(${JSON.stringify(text)})`,
  }));

  const submitCmd: Cmd<B12Model, B12Real> = {
    check: () => true,
    async run(m, r) {
      const draft = m.drafts.get(m.currentKey) ?? "";
      const prevSent = r.f.sent.length;
      r.c.act({ type: "submit" });

      if (m.inflight) {
        assert.equal(r.f.sent.length, prevSent, "repeated Enter while inflight must never dispatch");
        if (draft.trim()) hits.repeatedEnterBlocked++;
        return;
      }
      if (!draft.trim()) {
        assert.equal(r.f.sent.length, prevSent);
        return;
      }
      if (m.currentKey !== "new:p1" && r.f.getData().threadId !== m.currentKey) {
        assert.equal(r.f.sent.length, prevSent, "loading thread must not send");
        return;
      }
      // Existing threads in this test are idle and same-harness
      m.confirmedEnters++;
      assert.equal(r.f.sent.length, prevSent + 1);
      const mut = r.f.sent.at(-1)!;
      if (mut.type === "create") {
        m.inflight = { stage: "create", key: m.currentKey, text: draft, createdId: mut.threadId, epoch: m.epoch };
      } else {
        assert.equal(mut.type, "send");
        m.sendsDispatched++;
        assert.ok(m.sendsDispatched <= m.confirmedEnters, "sends must not exceed confirmed Enters");
        m.inflight = { stage: "send", key: m.currentKey, text: draft };
      }
    },
    toString: () => "Submit",
  };

  const settleCmd = fc.boolean().map((ok): Cmd<B12Model, B12Real> => ({
    check: (m) => !!m.inflight,
    async run(m, r) {
      const inf = m.inflight!;
      const prevSent = r.f.sent.length;
      await settleAt(r.f, 0, ok);

      if (inf.stage === "create") {
        if (!ok) {
          assert.equal(r.f.sent.length, prevSent, "failed create must not send or retry");
          // The failed text is never lost, not even to a message started after coming back.
          const box = m.drafts.get(inf.key);
          if (!box) m.drafts.set(inf.key, inf.left || inf.text);
          else if (inf.left !== undefined && box !== inf.left) m.drafts.set(inf.key, `${inf.left || inf.text}\n\n${box}`);
          assert.equal(r.c.getView().draft, m.drafts.get(m.currentKey) ?? "");
          m.inflight = undefined;
          hits.createFailedKeptDraft++;
          return;
        }
        // New thread graduated from new:p1 to createdId
        const id = inf.createdId!;
        m.knownThreads.add(id);
        const newDraft = m.drafts.get(inf.key);
        if (inf.epoch === m.epoch || (newDraft ?? "") === inf.left) {
          m.drafts.delete(inf.key);
          if (newDraft !== undefined) m.drafts.set(id, newDraft);
        } else if (inf.left) m.drafts.set(id, inf.left); // a message started after coming back stays where it is
        if (inf.epoch === m.epoch) {
          m.currentKey = id;
          m.epoch++;
          r.f.push({ threadId: id, selection: codex });
        }
        // Controller immediately dispatched send
        assert.equal(r.f.sent.length, prevSent + 1);
        m.sendsDispatched++;
        assert.ok(m.sendsDispatched <= m.confirmedEnters);
        m.inflight = { stage: "send", key: id, text: inf.text };
        return;
      }

      // stage === "send"
      assert.equal(r.f.sent.length, prevSent, "send completion/failure must never auto-retry");
      if (ok) {
        if (m.drafts.get(inf.key) === inf.text) m.drafts.delete(inf.key);
        else hits.editedDuringSendKept++;
      } else {
        if (!m.drafts.get(inf.key)) m.drafts.set(inf.key, inf.text);
        hits.sendFailedKeptDraft++;
      }
      assert.equal(r.c.getView().draft, m.drafts.get(m.currentKey) ?? "", "view draft must match model after settle");
      m.inflight = undefined;
    },
    toString: () => `Settle(${ok})`,
  }));

  const switchThreadCmd = fc.constantFrom<string | undefined>(undefined, "t1", "t2").map(
    (tid): Cmd<B12Model, B12Real> => ({
      check: () => true,
      async run(m, r) {
        r.c.act({ type: "threads" });
        r.c.act({ type: "choose", id: tid ?? "\0new" });
        if (tid) r.f.push({ threadId: tid, selection: codex });
        else r.f.push({ threadId: undefined, selection: undefined });
        const nextKey = keyFor(tid);
        const expected = m.drafts.get(nextKey) ?? "";
        assert.equal(r.c.getView().draft, expected, "drafts must never move between threads");
        if (m.currentKey !== nextKey) {
          m.epoch++;
          if (m.inflight?.stage === "create" && m.inflight.key === m.currentKey) m.inflight.left ??= m.drafts.get(m.currentKey) ?? "";
          if (m.drafts.get(m.currentKey) || expected) hits.draftIsolationChecked++;
        }
        m.currentKey = nextKey;
      },
      toString: () => `Switch(${tid ?? "new"})`,
    }),
  );

  await covering(hits, () => fc.assert(
    fc.asyncProperty(
      fc.commands([editDraftCmd, fc.constant(submitCmd), settleCmd, settleCmd, switchThreadCmd], { maxCommands: 26, size: "+2" }),
      async (cmds) => {
      const f = fake();
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      try {
        const model: B12Model = {
          currentKey: "new:p1",
          drafts: new Map(),
          knownThreads: new Set(["t1", "t2"]),
          epoch: 0,
          confirmedEnters: 0,
          sendsDispatched: 0,
          inflight: undefined,
        };
        await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
      } finally {
        c.dispose();
      }
    }),
    options(70),
  ));

  assert.ok(hits.repeatedEnterBlocked > 0, "expected repeated Enter blocked while inflight");
  assert.ok(hits.sendFailedKeptDraft > 0, "expected failed send keeping draft");
  assert.ok(hits.createFailedKeptDraft > 0, "expected failed create keeping draft");
  assert.ok(hits.draftIsolationChecked > 0, "expected draft isolation checked across thread switches");
});

// ---------------------------------------------------------------------------
// B13: Thread errors shown while ready; stale lines from another thread hidden
// ---------------------------------------------------------------------------

test("B13: thread errors are never hidden while ready and lines from another thread are never shown", async () => {
  const hits = { readyWithErrorAndBusy: 0, staleLinesHidden: 0, matchingLinesShown: 0 };

  interface B13Model {
    uiThreadId: string | undefined;
    projThreadId: string | undefined;
    projLines: Line[];
    conn: Snapshot["connection"];
    error: string | undefined;
  }
  interface B13Real { f: Fake; c: Controller }

  const assertViewSafe = (m: B13Model, c: Controller) => {
    const v = c.getView();
    if (m.conn === "ready" && m.error) {
      assert.ok(v.status.includes(m.error), `expected error ${JSON.stringify(m.error)} in ready status ${JSON.stringify(v.status)}`);
    } else if (m.conn !== "ready") {
      assert.ok(v.status.startsWith(m.conn));
      if (m.error) assert.ok(v.status.includes(m.error));
    }
    if (m.projThreadId !== m.uiThreadId || m.uiThreadId === undefined) {
      assert.deepEqual(v.lines, [], "stale or non-matching thread lines must be hidden");
      if (m.projLines.length > 0) hits.staleLinesHidden++;
    } else {
      assert.deepEqual(v.lines, m.projLines);
      if (m.projLines.length > 0) hits.matchingLinesShown++;
    }
  };

  const switchCmd = fc.constantFrom<string | undefined>(undefined, "t1", "t2").map(
    (tid): Cmd<B13Model, B13Real> => ({
      check: () => true,
      async run(m, r) {
        r.c.act({ type: "threads" });
        r.c.act({ type: "choose", id: tid ?? "\0new" });
        m.uiThreadId = tid;
        assertViewSafe(m, r.c);
      },
      toString: () => `Switch(${tid ?? "new"})`,
    }),
  );

  const pushSnapCmd = fc.record({
    conn: fc.oneof({ weight: 3, arbitrary: fc.constant<"ready">("ready") }, { weight: 1, arbitrary: fc.constantFrom<"connecting" | "disconnected">("connecting", "disconnected") }),
    error: fc.option(fc.constantFrom("Thread updates failed; retrying", "Projection error 500"), { freq: 2 }),
    projTid: fc.constantFrom<string | undefined>("t1", "t2", undefined),
    lineText: fc.option(fc.stringMatching(/^[a-z]{2,8}$/), { freq: 3 }),
    activeRunId: fc.option(fc.constant("r1"), { freq: 2 }),
    recovery: fc.option(fc.constant("retry at 12:00"), { freq: 2 }),
  }).map(({ conn, error, projTid, lineText, activeRunId, recovery }): Cmd<B13Model, B13Real> => ({
    check: () => true,
    async run(m, r) {
      const lines: Line[] = lineText && projTid ? [{ role: "user", text: `${projTid}:${lineText}` }] : [];
      m.conn = conn;
      m.error = error ?? undefined;
      m.projThreadId = projTid;
      m.projLines = lines;
      if (conn === "ready" && m.error && (activeRunId || recovery)) hits.readyWithErrorAndBusy++;
      r.f.push(
        {
          threadId: projTid,
          selection: projTid ? codex : undefined,
          lines,
          activeRunId: activeRunId ?? undefined,
          recovery: recovery ?? undefined,
        },
        conn,
        m.error,
      );
      assertViewSafe(m, r.c);
    },
    toString: () => `Push(${conn},err=${Boolean(error)},proj=${projTid ?? "none"})`,
  }));

  await covering(hits, () => fc.assert(
    fc.asyncProperty(fc.commands([switchCmd, pushSnapCmd], { maxCommands: 20 }), async (cmds) => {
      const f = fake(base({ threadId: "t1", selection: codex, lines: [{ role: "assistant", text: "init" }] }));
      const c = createController(f.engine, "c:/work/relay/", f.turns);
      try {
        const model: B13Model = {
          uiThreadId: undefined,
          projThreadId: "t1",
          projLines: [{ role: "assistant", text: "init" }],
          conn: "ready",
          error: undefined,
        };
        assertViewSafe(model, c);
        await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
      } finally {
        c.dispose();
      }
    }),
    options(60),
  ));

  assert.ok(hits.readyWithErrorAndBusy > 0, "expected ready connection with error alongside active run/recovery");
  assert.ok(hits.staleLinesHidden > 0, "expected stale lines hidden across thread switch");
  assert.ok(hits.matchingLinesShown > 0, "expected matching thread lines shown");
});

// ---------------------------------------------------------------------------
// B14: Limit warnings shown before sending and sends blocked on limited threads
// ---------------------------------------------------------------------------

test("B14: limited harnesses warn before sending and block unsafe sends on limited threads", async () => {
  const hits = { warnedIdle: 0, blockedThreadLimit: 0, pickerHinted: 0, clearedAfterSwitch: 0 };

  interface B14Model {
    threadId: string | undefined;
    threadSel: string | undefined;
    codexLimited: boolean;
    claudeLimited: boolean;
    threadLimited: boolean;
    codexResets: string | undefined;
    claudeResets: string | undefined;
  }
  interface B14Real { f: Fake; c: Controller }

  const checkStatus = (m: B14Model, c: Controller) => {
    const v = c.getView();
    const sel = v.selected;
    const hLimited = sel === "codex" ? m.codexLimited : sel === "claude" ? m.claudeLimited : false;
    const hResets = sel === "codex" ? m.codexResets : sel === "claude" ? m.claudeResets : undefined;
    const tLimited = m.threadId !== undefined && m.threadLimited && sel !== undefined && sel === m.threadSel;
    if (hLimited || tLimited) {
      assert.ok(v.status.includes("limit reached"), `expected limit warning in status, got ${JSON.stringify(v.status)}`);
      if (hLimited) {
        const h = v.harnesses.find((x) => x.id === sel);
        assert.equal(h?.limited, true);
      }
      if (hResets) assert.ok(v.status.includes(hResets));
      const otherNonLimited = (sel === "codex" && !m.claudeLimited) || (sel === "claude" && !m.codexLimited);
      if (otherNonLimited) assert.ok(v.status.includes("Tab to switch"));
      hits.warnedIdle++;
    } else {
      assert.equal(v.status, "idle");
      hits.clearedAfterSwitch++;
    }
  };

  interface Limits {
    codexLimited: boolean; claudeLimited: boolean; threadLimited: boolean;
    codexResets: string | null; claudeResets: string | null;
  }
  const pushLimits = ({ codexLimited, claudeLimited, threadLimited, codexResets, claudeResets }: Limits): Cmd<B14Model, B14Real> => ({
    check: () => true,
    async run(m, r) {
      m.codexLimited = codexLimited;
      m.claudeLimited = claudeLimited;
      m.threadLimited = threadLimited;
      m.codexResets = codexResets ?? undefined;
      m.claudeResets = claudeResets ?? undefined;
      const harnesses: Harness[] = [
        {
          id: "codex", label: "Codex", models: [codex],
          ...(codexLimited ? { limited: true, usage: "session 100% used" } : {}),
          ...(codexResets ? { resets: codexResets } : {}),
        },
        {
          id: "claude", label: "Claude", models: [claude], usage: "40%",
          ...(claudeLimited ? { limited: true } : {}),
          ...(claudeResets ? { resets: claudeResets } : {}),
        },
      ];
      if (m.threadId === undefined) m.threadSel = undefined;
      r.f.push({
        harnesses,
        ...(m.threadId !== undefined
          ? { threadId: m.threadId, selection: m.threadSel === "claude" ? claude : codex, limited: threadLimited }
          : { threadId: undefined, selection: undefined, limited: false }),
      });
      checkStatus(m, r.c);
    },
    toString: () => `PushLimits(codex=${codexLimited},claude=${claudeLimited},t=${threadLimited})`,
  });
  const pushLimitsCmd = fc.record({
    codexLimited: fc.boolean(),
    claudeLimited: fc.boolean(),
    threadLimited: fc.boolean(),
    codexResets: fc.option(fc.constant("resets 6:56 AM"), { freq: 2 }),
    claudeResets: fc.option(fc.constant("resets 8:00 AM"), { freq: 2 }),
  }).map(pushLimits);

  const cycleCmd: Cmd<B14Model, B14Real> = {
    check: () => true,
    async run(m, r) {
      r.c.act({ type: "cycle", step: 1 });
      checkStatus(m, r.c);
    },
    toString: () => "Cycle",
  };

  const switchThread = (tid: string | undefined): Cmd<B14Model, B14Real> => ({
    check: () => true,
    async run(m, r) {
      r.c.act({ type: "threads" });
      r.c.act({ type: "choose", id: tid ?? "\0new" });
      m.threadId = tid;
      m.threadSel = tid ? "codex" : undefined;
      r.f.push(tid ? { threadId: "t1", selection: codex, limited: m.threadLimited } : { threadId: undefined, selection: undefined, limited: false });
      checkStatus(m, r.c);
    },
    toString: () => `Switch(${tid ?? "new"})`,
  });
  const switchThreadCmd = fc.constantFrom<string | undefined>(undefined, "t1").map(switchThread);

  const checkPickerCmd: Cmd<B14Model, B14Real> = {
    check: () => true,
    async run(m, r) {
      r.c.act({ type: "draft", text: "/model" });
      r.c.act({ type: "submit" });
      const dlg = r.c.getView().dialog!;
      assert.equal(dlg.kind, "picker");
      if (m.codexLimited) {
        assert.match(dlg.items[0]!.hint ?? "", /limit reached|resets/);
        hits.pickerHinted++;
      }
      r.c.act({ type: "back" });
    },
    toString: () => "ModelPicker",
  };

  const attemptSendCmd: Cmd<B14Model, B14Real> = {
    check: () => true,
    async run(m, r) {
      const sel = shownSel(r.c)!;
      const prevSent = r.f.sent.length;
      r.c.act({ type: "draft", text: "go on" });
      r.c.act({ type: "submit" });

      if (m.threadId !== undefined && m.threadLimited && sel.instanceId === m.threadSel) {
        assert.equal(r.f.sent.length, prevSent, "must not send on a limited thread with same harness");
        assert.match(r.c.getView().notice ?? "", /Limit/);
        assert.equal(r.c.getView().draft, "go on");
        hits.blockedThreadLimit++;
      } else {
        if (r.c.getView().dialog?.kind === "confirm") {
          r.c.act({ type: "back" });
        }
        // Settle any dispatched create/send cleanly so we stay idle
        while (r.f.pending.length > 0) {
          const mut = await settleAt(r.f, 0, true);
          if (mut?.type === "create") {
            m.threadId = mut.threadId;
            m.threadSel = mut.selection.instanceId;
            m.threadLimited = false;
            r.f.push({ threadId: mut.threadId, selection: mut.selection, limited: false });
          }
        }
      }
    },
    toString: () => "AttemptSend",
  };

  await covering(hits, () => fc.assert(
    fc.asyncProperty(
      fc.commands([pushLimitsCmd, fc.constant(cycleCmd), switchThreadCmd, fc.constant(checkPickerCmd), fc.constant(attemptSendCmd)], { maxCommands: 18 }),
      async (cmds) => {
        const f = fake(base({
          harnesses: [
            { id: "codex", label: "Codex", models: [codex], limited: true, usage: "session 100% used", resets: "resets 6:56 AM" },
            { id: "claude", label: "Claude", models: [claude], usage: "40%" },
          ],
        }));
        const c = createController(f.engine, "c:/work/relay/", f.turns);
        try {
          const model: B14Model = {
            threadId: undefined,
            threadSel: undefined,
            codexLimited: true,
            claudeLimited: false,
            threadLimited: false,
            codexResets: "resets 6:56 AM",
            claudeResets: undefined,
          };
          checkStatus(model, c);
          await fc.asyncModelRun(() => ({ model, real: { f, c } }), cmds);
        } finally {
          c.dispose();
        }
      },
    ),
    options<[Iterable<Cmd<B14Model, B14Real>>]>(60, {
      // A limited chat: the picker says so, sending is blocked, and another harness clears the warning.
      examples: [[[
        switchThread("t1"),
        pushLimits({ codexLimited: true, claudeLimited: false, threadLimited: true, codexResets: "resets 6:56 AM", claudeResets: null }),
        checkPickerCmd, attemptSendCmd, cycleCmd, attemptSendCmd,
      ]]],
    }),
  ));

  assert.ok(hits.warnedIdle > 0, "expected idle limit warnings");
  assert.ok(hits.blockedThreadLimit > 0, "expected blocked sends on limited thread");
  assert.ok(hits.pickerHinted > 0, "expected limit hint in model picker");
  assert.ok(hits.clearedAfterSwitch > 0, "expected warning cleared on non-limited harness");
});
