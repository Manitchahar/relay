// Property tests for describe/command/localAction/needsHandoff/defaultSelection in src/turns.ts.
// Snapshots are derived from a real demo snapshot (helpers copied from test/D-turns.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "effect";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type {
  ModelSelection, OrchestrationV2Command, OrchestrationV2RuntimeRequest, OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem, ServerConfig, ServerProvider,
} from "@t3tools/contracts";
import type { LocalAction, Mutation, Snapshot } from "../../src/api.ts";
import { command, defaultSelection, describe, localAction, needsHandoff } from "../../src/turns.ts";
import { createDemo } from "../../src/demo.ts";
import { fc, options } from "./support.ts";

// --- helpers (copied from D-turns.test.ts) ------------------------------------

function baseSnapshot(): Snapshot {
  let snap: Snapshot | undefined;
  const off = createDemo("C:\\work\\relay").subscribe((s) => { snap = s; });
  off();
  return snap!;
}
const BASE = baseSnapshot();
const NOW = Date.parse("2026-12-11T02:00:00.000Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const fixture = (instanceId: string): ModelSelection => {
  const p = BASE.config!.providers.find((x) => x.instanceId === instanceId)!;
  return { instanceId: p.instanceId, model: p.models.find((m) => m.isDefault)!.slug };
};
const codexSel = fixture("codex");
const claudeSel = fixture("claude");
const copilotSel = fixture("copilot");

function withProviders(s: Snapshot, edit: (p: ServerProvider[]) => ServerProvider[]): Snapshot {
  const config = { ...s.config!, providers: edit([...s.config!.providers]) } as ServerConfig;
  return { ...s, config };
}
function withProjection(s: Snapshot, edit: (p: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection): Snapshot {
  return { ...s, projection: edit(s.projection!) };
}
function withShell(s: Snapshot, threads: Snapshot["shell"] extends infer S ? (S extends { threads: infer T } ? T : never) : never): Snapshot {
  return { ...s, shell: { ...s.shell!, threads } as Snapshot["shell"] } as Snapshot;
}
function stringsOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) stringsOf(x, out);
  return out;
}
const timeOfDay = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");

// --- B36: chat list ------------------------------------------------------------

test("B36: list is exactly unarchived, undeleted, listed-lineage threads plus the open one, newest first, ties by id as in T3", async () => {
  const seen = { deletedExcluded: 0, openOverrides: 0, ties: 0 };
  const baseThread = BASE.shell!.threads[0]!;
  const timesMs = [0, 1, 3, 7].map((d) => NOW - d * DAY);
  const at = (ms: number) => DateTime.makeUnsafe(iso(ms));
  const spec = fc.record({
    lineageKind: fc.constantFrom("root", "root", "root", "fork", "subagent", "side", "workflow", "rootPlain"),
    archived: fc.constantFrom(false, false, false, true),
    deleted: fc.constantFrom(false, false, false, true),
    hasLatest: fc.constantFrom(true, true, false),
    latestIdx: fc.nat({ max: 2 }),
    updatedIdx: fc.nat({ max: 2 }),
  });
  const caseGen = fc.record({
    specs: fc.array(spec, { minLength: 1, maxLength: 10 }),
    openKind: fc.constantFrom("none", "one", "one", "ghost"),
    openIndex: fc.nat({ max: 9 }),
  });
  const listed = (l: { relationshipToParent: unknown; sideChat?: unknown; workflowStep?: unknown }) =>
    l.relationshipToParent !== "subagent" && l.sideChat !== true && l.workflowStep !== true;

  await fc.assert(fc.property(caseGen, ({ specs, openKind, openIndex }) => {
    const threads = specs.map((sp, i) => {
      const id = ThreadId.make(`thread${i}`);
      const parent = ThreadId.make("thread0");
      const lineage = {
        root: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
        fork: { rootThreadId: id, parentThreadId: parent, relationshipToParent: "fork" as const },
        subagent: { rootThreadId: id, parentThreadId: parent, relationshipToParent: "subagent" as const },
        side: { rootThreadId: id, parentThreadId: null, relationshipToParent: null, sideChat: true },
        workflow: { rootThreadId: id, parentThreadId: null, relationshipToParent: null, workflowStep: true },
        rootPlain: { rootThreadId: id, parentThreadId: null, relationshipToParent: null, sideChat: false, workflowStep: false },
      }[sp.lineageKind]!;
      return {
        ...baseThread, id, title: `Thread ${i}`, lineage,
        archivedAt: sp.archived ? at(timesMs[0]!) : null,
        deletedAt: sp.deleted ? at(timesMs[0]!) : null,
        latestUserMessageAt: sp.hasLatest ? at(timesMs[sp.latestIdx]!) : null,
        updatedAt: at(timesMs[sp.updatedIdx]!),
      };
    });
    const openId = openKind === "one" ? String(threads[openIndex % threads.length]!.id)
      : openKind === "ghost" ? "threadghost" : undefined;
    const rows = threads.map((t, i) => {
      const recency = t.latestUserMessageAt ? Date.parse(iso(timesMs[specs[i]!.hasLatest ? specs[i]!.latestIdx : specs[i]!.updatedIdx]!)) : timesMs[specs[i]!.updatedIdx]!;
      const qualifies = !t.archivedAt && !(t as { deletedAt: unknown }).deletedAt && listed(t.lineage);
      return { id: String(t.id), recency, i, qualifies, deleted: Boolean((t as { deletedAt: unknown }).deletedAt) };
    });
    const expected = rows
      .filter((r) => r.id === openId || r.qualifies)
      .sort((a, b) => b.recency - a.recency || (a.id < b.id ? 1 : -1))
      .map((r) => r.id);
    for (const r of rows) {
      if (r.deleted && !r.qualifies && r.id !== openId) seen.deletedExcluded++;
      if (r.id === openId && !r.qualifies) seen.openOverrides++;
    }
    const inc = rows.filter((r) => expected.includes(r.id));
    if (new Set(inc.map((r) => r.recency)).size < inc.length) seen.ties++;

    let snap: Snapshot;
    const shellThreads = threads as unknown as Snapshot["shell"] extends { threads: infer T } ? T : never;
    if (openId) {
      snap = withShell(withProjection(BASE, (p) => ({ ...p, thread: { ...p.thread, id: ThreadId.make(openId) } })), shellThreads);
    } else {
      const { projection: _drop, ...rest } = BASE;
      snap = withShell({ ...rest } as Snapshot, shellThreads);
    }
    const got = describe(snap, NOW).threads.map((t) => t.id);
    // Decided I-turns-25: an open thread missing from the shell list is synthesized first from
    // the projection, so a ghost open id appears ahead of the shell rows.
    const expectedListed = openKind === "ghost" ? [openId!, ...expected] : expected;
    assert.deepEqual(got, expectedListed, `open=${openId}`);
    assert.equal(new Set(got).size, got.length, "each thread once");
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(100, {
    // One deleted non-open thread, one archived thread forced in as the open thread,
    // and a qualifying thread at the same recency for the tie.
    examples: [[{
      specs: [
        { lineageKind: "root", archived: false, deleted: true, hasLatest: true, latestIdx: 0, updatedIdx: 0 },
        { lineageKind: "root", archived: true, deleted: false, hasLatest: true, latestIdx: 0, updatedIdx: 0 },
        { lineageKind: "root", archived: false, deleted: false, hasLatest: true, latestIdx: 0, updatedIdx: 0 },
      ],
      openKind: "one",
      openIndex: 1,
    }]],
  }));
  assert.ok(seen.deletedExcluded > 0, "deleted-nonopen cases occurred");
  assert.ok(seen.openOverrides > 0, "open thread overriding filters occurred");
  assert.ok(seen.ties > 0, "equal-recency ties occurred");
});

// --- B37: usage text, limited, resets ------------------------------------------

test("B37: usage always says used, unknown limits invent nothing, limited/resets follow exhausted windows", async () => {
  const seen = { limited: 0, unknown: 0, scoped: 0, exhaustedNoReset: 0, resetsShown: 0 };
  const kinds = [
    { id: "session", kind: "session", label: "Session" },
    { id: "weekly", kind: "weekly", label: "Weekly" },
    { id: "monthly", kind: "monthly", label: "Monthly" },
    { id: "custom", kind: "other", label: "Custom" },
  ] as const;
  const resetOffsets: Record<string, number | undefined> = {
    absent: undefined, past: -3600_000, now: 0, soon: 3600_000, days: 3 * DAY, far: 20 * DAY,
  };
  const windowSpec = fc.record({
    kindIdx: fc.nat({ max: 3 }),
    used: fc.oneof(fc.constantFrom(100, 100, 100, 0, 50, 99.4, 99.5, 99.9), fc.float({ min: 0, max: 100, noNaN: true })),
    resetKind: fc.constantFrom("absent", "past", "now", "soon", "days", "far"),
    scope: fc.constantFrom("all", "all", "one", "empty"),
  });
  const caseGen = fc.record({
    mode: fc.constantFrom("known", "known", "known", "missing", "unavailable", "needsAccess", "empty"),
    windows: fc.array(windowSpec, { minLength: 0, maxLength: 3 }),
    modelCount: fc.nat({ max: 2 }),
  });

  await fc.assert(fc.property(caseGen, (c) => {
    const codexBase = BASE.config!.providers.find((p) => p.instanceId === "codex")!;
    const modelTpl = codexBase.models[0]!;
    const models = Array.from({ length: c.modelCount + 1 }, (_, i) => ({ ...modelTpl, slug: `m${i}`, name: `M${i}`, isDefault: i === 0 }));
    const windows = c.windows.map((w) => {
      const k = kinds[w.kindIdx]!;
      const off = resetOffsets[w.resetKind];
      return {
        ...k, usedPercent: w.used,
        ...(off === undefined ? {} : { resetsAt: iso(NOW + off) }),
        ...(w.scope === "one" ? { modelIds: [models[0]!.slug] } : w.scope === "empty" ? { modelIds: [] as string[] } : {}),
      };
    });
    const known = c.mode === "known" || c.mode === "empty";
    const shownWindows = c.mode === "empty" ? [] : windows;
    const snap = withProviders(BASE, (ps) => ps.map((p) => {
      if (p.instanceId !== "codex") return p;
      const limits = { checkedAt: codexBase.usageLimits!.checkedAt, windows: shownWindows };
      if (c.mode === "missing") { const { usageLimits: _u, ...rest } = p; return { ...rest, models } as ServerProvider; }
      if (c.mode === "unavailable") return { ...p, models, usageLimits: { ...limits, unavailable: { reason: "probeFailed" as const } } } as ServerProvider;
      if (c.mode === "needsAccess") return { ...p, models, usageLimits: { ...limits, needsUsageAccess: true } } as ServerProvider;
      return { ...p, models, usageLimits: limits } as ServerProvider;
    }));
    const h = describe(snap, NOW).harnesses.find((x) => x.id === "codex")!;

    if (!known || shownWindows.length === 0) {
      assert.equal(h.usage, undefined, `mode=${c.mode}`);
      assert.equal("usage" in h, false);
    } else {
      assert.ok(h.usage, "known windows show usage");
      const segs = h.usage!.split(" · ");
      assert.equal(segs.length, shownWindows.length);
      segs.forEach((s, i) => {
        assert.ok(s.endsWith("% used"), `segment says used: ${s}`);
        assert.equal(Number(/(\d+)% used$/.exec(s)![1]), Math.round(shownWindows[i]!.usedPercent));
      });
      assert.ok(!h.usage!.includes("left"), "never phrased as remaining");
    }
    assert.ok(!JSON.stringify(h).match(/\d{4}-\d\d-\d\dT/), "no raw ISO time");

    const applicable = (slug: string, w: (typeof shownWindows)[number]) =>
      !("modelIds" in w) || (w.modelIds as string[] | undefined)?.includes(slug);
    const exhaustedFor = (slug: string) => shownWindows.filter((w) =>
      w.usedPercent >= 100 && applicable(slug, w) &&
      (!("resetsAt" in w) || !Number.isFinite(Date.parse(w.resetsAt as string)) || Date.parse(w.resetsAt as string) > NOW));
    const expectedLimited = known && models.length > 0 && models.every((m) => exhaustedFor(m.slug).length > 0);
    assert.equal(h.limited === true, expectedLimited, `limited mode=${c.mode} used=${shownWindows.map((w) => w.usedPercent)}`);

    const futureReset = (w: (typeof shownWindows)[number]) => {
      const r = (w as { resetsAt?: string }).resetsAt;
      return r && Date.parse(r) > NOW ? Date.parse(r) : undefined;
    };
    let expectedReset: number | undefined;
    if (known) {
      if (expectedLimited) {
        const perModel = models.map((m) => {
          const rs = exhaustedFor(m.slug).map(futureReset).filter((x): x is number => x !== undefined);
          return rs.length ? Math.max(...rs) : undefined;
        }).filter((x): x is number => x !== undefined);
        expectedReset = perModel.length ? Math.min(...perModel) : undefined;
      } else {
        const rs = shownWindows.map(futureReset).filter((x): x is number => x !== undefined);
        expectedReset = rs.length ? Math.min(...rs) : undefined;
      }
    }
    assert.equal(h.resets !== undefined, expectedReset !== undefined, `resets presence limited=${expectedLimited}`);
    if (expectedReset !== undefined) {
      assert.ok(h.resets!.startsWith("resets "), h.resets);
      assert.ok(h.resets!.includes(timeOfDay(expectedReset)), `${h.resets} should name ${timeOfDay(expectedReset)}`);
    }
    if (expectedLimited) seen.limited++;
    if (!known) seen.unknown++;
    if (c.windows.some((w) => w.scope !== "all")) seen.scoped++;
    if (c.windows.some((w) => w.used >= 100 && w.resetKind === "absent")) seen.exhaustedNoReset++;
    if (h.resets) seen.resetsShown++;
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(100, {
    // Guarantee coverage of the rare exhausted-window combinations on every seed.
    examples: [
      [{ mode: "known", modelCount: 1, windows: [{ kindIdx: 0, used: 100, resetKind: "soon", scope: "all" }] }],
      [{ mode: "known", modelCount: 0, windows: [{ kindIdx: 0, used: 100, resetKind: "absent", scope: "one" }] }],
      [{ mode: "missing", modelCount: 0, windows: [] }],
      // Numbers that came with "could not check" or "needs access" are not shown.
      [{ mode: "unavailable", modelCount: 0, windows: [{ kindIdx: 0, used: 50, resetKind: "soon", scope: "all" }] }],
      [{ mode: "needsAccess", modelCount: 0, windows: [{ kindIdx: 0, used: 100, resetKind: "soon", scope: "all" }] }],
    ],
  }));
  assert.ok(seen.limited > 0 && seen.unknown > 0 && seen.scoped > 0 && seen.exhaustedNoReset > 0 && seen.resetsShown > 0,
    JSON.stringify(seen));
});

// --- B38: defaultSelection ------------------------------------------------------

test("B38: project default, then server default, fallback only when it cannot run, never an unusable instance", async () => {
  const seen = { fallbackUsed: 0, gateRejected: 0, overrideWins: 0, warningKept: 0 };
  const ghostSel: ModelSelection = { instanceId: ProviderInstanceId.make("ghost"), model: "ghost-model" };
  const selChoice = fc.constantFrom<ModelSelection | null>(codexSel, claudeSel, copilotSel, ghostSel, codexSel, claudeSel, null);
  // Project overrides only apply to instances the server settings know; ghost is covered via server/shell defaults.
  const overrideChoice = fc.constantFrom<ModelSelection | null>(codexSel, claudeSel, copilotSel, null, null);
  const tweak = fc.record({
    enabled: fc.constantFrom(true, true, true, true, false),
    installed: fc.constantFrom(true, true, true, true, false),
    availability: fc.constantFrom("absent", "absent", "available", "unavailable") as fc.Arbitrary<"absent" | "available" | "unavailable">,
    unauth: fc.constantFrom(false, false, false, false, false, true),
    status: fc.constantFrom("ready", "warning") as fc.Arbitrary<"ready" | "warning">,
    exhausted: fc.constantFrom(false, true),
  });
  const freeCase = fc.record({
    tweaks: fc.tuple(tweak, tweak, tweak),
    serverSel: selChoice, shellSel: selChoice, overrideSel: overrideChoice,
    serverFb: selChoice,
    // fallbackModelSelection is a server setting, not project-scoped upstream.
    fbSource: fc.constantFrom("server", "server", "server", "none"),
    projectKnown: fc.boolean(),
  });
  // Bias the dangerous case: a default that cannot run, with a usable distinct fallback configured.
  const instanceSels = [codexSel, claudeSel, copilotSel];
  const fallbackCase = fc.tuple(fc.nat({ max: 2 }), fc.nat({ max: 1 }), tweak, tweak, tweak).map(([ci, off, t0, t1, t2]) => {
    const tweaks = [t0, t1, t2];
    const fi = (ci + 1 + off) % 3;
    tweaks[ci] = { ...tweaks[ci]!, exhausted: true, enabled: true, installed: true, unauth: false, availability: "absent" as const };
    tweaks[fi] = { ...tweaks[fi]!, exhausted: false, enabled: true, installed: true, unauth: false, availability: "absent" as const };
    return {
      tweaks: tweaks as [typeof t0, typeof t0, typeof t0],
      serverSel: instanceSels[ci]!, shellSel: null, overrideSel: null,
      serverFb: instanceSels[fi]!,
      fbSource: "server" as const, projectKnown: ci % 2 === 0,
    };
  });
  const caseGen = fc.oneof(fallbackCase, freeCase);
  const demoPid = BASE.shell!.projects[0]!.id;
  const instances = ["codex", "claude", "copilot"] as const;

  await fc.assert(fc.property(caseGen, (c) => {
    const providers = BASE.config!.providers.map((p, i) => {
      const t = c.tweaks[i]!;
      const limits = t.exhausted
        ? { checkedAt: p.usageLimits?.checkedAt ?? iso(NOW), windows: [{ id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 100, resetsAt: iso(NOW + 3600_000) }] }
        : p.usageLimits;
      return {
        ...p, enabled: t.enabled, installed: t.installed, status: t.status,
        ...(t.availability === "absent" ? {} : { availability: t.availability }),
        auth: { status: t.unauth ? "unauthenticated" as const : "authenticated" as const },
        ...(limits ? { usageLimits: limits } : {}),
      } as ServerProvider;
    });
    const fbSettings = c.fbSource === "server" ? c.serverFb : null;
    const overrideEntry: Record<string, unknown> = {};
    if (c.overrideSel) overrideEntry.defaultModelSelection = c.overrideSel;
    const settings = {
      ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true,
      defaultModelSelection: c.serverSel, fallbackModelSelection: fbSettings,
      providerInstances: Object.fromEntries(BASE.config!.providers.map((p) => [p.instanceId, { driver: p.driver, enabled: true, config: {} }])),
      projectSettingsOverrides: { [demoPid]: overrideEntry },
    };
    const config = { ...BASE.config!, providers, settings } as unknown as ServerConfig;
    const shell = {
      ...BASE.shell!,
      projects: BASE.shell!.projects.map((p) => ({ ...p, defaultModelSelection: c.shellSel })),
    };
    const pid = c.projectKnown ? demoPid : "project:relay-unknown";
    const snap = { ...BASE, config, shell } as unknown as Snapshot;

    // Independent oracle for the stated chain.
    const provOf = (s: ModelSelection | null) => (s ? providers.find((p) => p.instanceId === s.instanceId) : undefined);
    const exhausted = (s: ModelSelection | null) => {
      const p = provOf(s);
      return !!s && !!p?.usageLimits?.windows.some((w) => w.usedPercent >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > NOW));
    };
    const usable = (s: ModelSelection | null) => {
      const p = provOf(s);
      return !!s && !!p && p.enabled && p.installed && p.availability !== "unavailable" && p.auth.status !== "unauthenticated";
    };
    const chain = (c.projectKnown && c.overrideSel ? c.overrideSel : c.serverSel) ?? (c.projectKnown ? c.shellSel : null);
    const fb = c.fbSource === "server" ? c.serverFb : null;
    let expected: ModelSelection | undefined;
    if (chain) {
      let fin: ModelSelection = chain;
      if (fb && provOf(chain) && exhausted(chain) && usable(fb) && !exhausted(fb)) fin = fb;
      expected = usable(fin) ? fin : undefined;
    }
    assert.deepEqual(defaultSelection(snap, pid, NOW), expected);

    if (fb && expected === fb && chain && fb !== chain) seen.fallbackUsed++;
    if (chain && !expected) seen.gateRejected++;
    if (c.projectKnown && c.overrideSel && c.overrideSel !== c.serverSel) seen.overrideWins++;
    const finProv = expected ? provOf(expected) : undefined;
    if (finProv?.status === "warning") seen.warningKept++;
    void instances;
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(100, {
    examples: [
      // Exhausted codex default falls back to usable claude.
      [{
        tweaks: [
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: true },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
        ],
        serverSel: codexSel, shellSel: null, overrideSel: null, serverFb: claudeSel,
        fbSource: "server", projectKnown: true,
      }],
      // Disabled codex default is rejected outright.
      [{
        tweaks: [
          { enabled: false, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
        ],
        serverSel: codexSel, shellSel: null, overrideSel: null, serverFb: null,
        fbSource: "none", projectKnown: true,
      }],
      // Project override wins over the server default, and its warning status is kept.
      [{
        tweaks: [
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "warning", exhausted: false },
          { enabled: true, installed: true, availability: "absent", unauth: false, status: "ready", exhausted: false },
        ],
        serverSel: codexSel, shellSel: null, overrideSel: claudeSel, serverFb: null,
        fbSource: "none", projectKnown: true,
      }],
    ],
  }));
  assert.ok(seen.fallbackUsed > 0, "fallback actually used");
  assert.ok(seen.gateRejected > 0, "unusable instances rejected");
  assert.ok(seen.overrideWins > 0, "project override cases occurred");
  assert.ok(seen.warningKept > 0, "starting (warning) instances kept");
});

// --- B39: localAction ------------------------------------------------------------

const COLON_ORACLE: Record<string, LocalAction> = {
  new: "new", threads: "threads", stop: "stop", requests: "requests", help: "help",
  quit: "quit", actions: "actions", models: "models", usage: "usage",
};
function localOracle(raw: string): LocalAction {
  const t = raw.trim();
  const colon = /^:([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(t);
  if (colon) {
    const a = COLON_ORACLE[colon[1]!.toLowerCase()];
    return a && !colon[2] ? a : "unsupported";
  }
  if (t.toLowerCase() === "/usage-limits") return "usage";
  if (/^\/model(?:\s|$)/i.test(t)) return "models";
  if (/^\/plan$/i.test(t)) return "plan";
  if (/^\/default$/i.test(t)) return "default";
  if (/^\/(?:plan|default)\s/i.test(t)) return "unsupported";
  if (/^\/(?:side|btw)(?=\s|$)/i.test(t)) return "unsupported";
  if (/^\/feedback(?:\s+[\s\S]*)?$/i.test(t)) return "unsupported";
  if (/^\/clear\s*$/i.test(t)) return "unsupported";
  return "send";
}

test("B39: colon commands never reach an agent; money, paths, skills-like and provider slash text is sent; case/whitespace consistent", async () => {
  const seen = { unsupported: 0, send: 0, mirrored: 0, colonArg: 0 };
  const pad = fc.constantFrom("", " ", "  ", "\t", "\n", " \r\n\t ");
  const caseMode = fc.constantFrom("asis", "upper", "lower");
  const applyCase = (s: string, m: string) => (m === "upper" ? s.toUpperCase() : m === "lower" ? s.toLowerCase() : s);
  const cores = fc.oneof(
    fc.tuple(fc.constantFrom(...Object.keys(COLON_ORACLE)), fc.constantFrom("", " now", " arg", "\tx")).map(([w, s]) => `:${w}${s}`),
    fc.constantFrom("frobnicate", "deploy", "x", "new1", "new-thread", "help2", "stop-now", "model", "usage2").map((w) => `:${w}`),
    fc.constantFrom(":)", ":", "::new", ": new", "hello: world", ":123", ":/abs/path", ":stop!", ": stop", ":café"),
    fc.tuple(fc.constantFrom("/model", "/plan", "/default", "/usage-limits"), fc.constantFrom("", " ", " now", " please")).map(([w, s]) => `${w}${s}`),
    fc.constantFrom("/side", "/side what is this", "/SIDe x", "/btw", "/btw x", "/clear", "/CLEAR", "/feedback", "/feedback slow"),
    fc.constantFrom(
      "/compact", "/goal ship it", "/reload-skills", "/src/a.ts is broken", "/models", "/planx", "/defaultx",
      "/clearx", "/sidekick", "/feedbackx", "/usage-limit", "/settings",
      "$25", "$deploy now", "costs $25 a month", "$10k", "€9.99", "($5)", "$5.",
      "C:\\work\\a.ts fix it", "/usr/bin/tool run", "./rel/path.ts",
      "hello world", "fix the bug", "café ☕ déployé", "", "   ", "a/b/c.ts", "@mention hi",
    ),
    fc.string({ unit: "grapheme", minLength: 0, maxLength: 12 }),
  );
  const textGen = fc.tuple(cores, pad, pad, caseMode).map(([core, pre, post, m]) => `${pre}${applyCase(core, m)}${post}`);

  await fc.assert(fc.property(textGen, (text) => {
    const got = localAction(text);
    assert.equal(got, localOracle(text), JSON.stringify(text));
    assert.equal(localAction(` \t\n${text}\n `), got, "whitespace padding must not change routing");
    if (/^[^\x00-\x7F]*$/.test(text) === false && /^[\x00-\x7F]*$/.test(text)) {
      assert.equal(localAction(text.toUpperCase()), got, "ASCII case must not change routing");
      assert.equal(localAction(text.toLowerCase()), got);
    }
    const t = text.trim();
    if (/^:[a-z][\w-]*(?:\s+[\s\S]*)?$/i.test(t)) assert.notEqual(got, "send", "colon command reaches agent");
    if (got === "unsupported") seen.unsupported++;
    if (got === "send") seen.send++;
    if (got === "models" || got === "usage" || got === "plan" || got === "default") seen.mirrored++;
    if (/^:[a-z][\w-]*\s+\S/i.test(t)) seen.colonArg++;
  }), options<[string]>(120, { examples: [["hello world"], ["/model"], [":frobnicate now"]] }));
  assert.ok(seen.unsupported > 0 && seen.send > 0 && seen.mirrored > 0 && seen.colonArg > 0, JSON.stringify(seen));
});

// --- B40: approval cards ---------------------------------------------------------

test("B40: every pending request once, card names harness and intent, file preview full and bounded, only live decidable decide", async () => {
  const seen = { longPreview: 0, notResumable: 0, nonDecidable: 0, fileChange: 0 };
  const kinds = ["command", "file-read", "file-change", "mcp-elicitation", "permission", "user_input", "auth_refresh", "dynamic_tool_call"] as const;
  const decidable = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission"]);
  const reqSpec = fc.record({
    kindIdx: fc.constantFrom(2, 2, 2, 0, 1, 3, 4, 5, 6, 7),
    status: fc.constantFrom("pending", "pending", "pending", "resolved", "expired", "cancelled"),
    capability: fc.constantFrom("live", "live", "message", "not_resumable"),
    hasItem: fc.constantFrom(true, true, false),
    promptKind: fc.constantFrom("basename", "basename", "basename", "sentence", "empty"),
    reason: fc.boolean(),
    fileLines: fc.constantFrom(13, 18, 25, 13, 0, 1, 5, 11, 12),
    bodyKind: fc.constantFrom("diff", "new"),
  });
  const caseGen = fc.record({
    reqs: fc.array(reqSpec, { minLength: 1, maxLength: 4 }),
    instance: fc.constantFrom("codex", "claude"),
  });
  const tplItem = BASE.projection!.turnItems[0]!;
  const mkItem = (id: string, fields: Record<string, unknown>) =>
    ({ ...tplItem, ...fields, id } as unknown as OrchestrationV2TurnItem);

  await fc.assert(fc.property(caseGen, (c) => {
    const label = BASE.config!.providers.find((p) => p.instanceId === c.instance)!.displayName!;
    const items: OrchestrationV2TurnItem[] = [];
    const requests = c.reqs.map((r, i) => {
      const kind = kinds[r.kindIdx]!;
      const id = `req-${i}`;
      const runId = `run-req${i}`;
      const path = `C:\\work\\repo\\dir${i}\\file${i}.txt`;
      const base = `file${i}.txt`;
      const prompt = r.promptKind === "empty" ? undefined : r.promptKind === "basename" ? base : `do thing ${i} ZXQ`;
      const previewLines = Array.from({ length: r.fileLines }, (_, n) => `content ${i} line ${n + 1}`);
      if (r.hasItem && kind === "user_input") {
        items.push(mkItem(`item-${i}`, { type: "user_input_request", requestId: id, runId, questions: [{ id: `q${i}`, header: `HEAD${i}`, question: `QUESTION${i}`, options: [] }] }));
      } else if (r.hasItem) {
        items.push(mkItem(`item-${i}`, {
          type: "approval_request", requestId: id, runId,
          requestKind: decidable.has(kind) ? kind : "command",
          ...(prompt !== undefined ? { prompt } : {}),
          ...(r.reason ? { reason: `REASON${i}` } : {}),
        }));
      }
      if (kind === "file-change") {
        items.push(mkItem(`edit-${i}`, {
          type: "file_change", runId, status: "running", fileName: path,
          ...(r.bodyKind === "diff" ? { diffStr: previewLines.join("\n") } : { newStr: previewLines.join("\n") }),
        }));
      }
      const cap = r.capability === "live" ? { type: "live", providerSessionId: "ps-1" }
        : r.capability === "message" ? { type: "message" }
        : { type: "not_resumable", reason: `CAPREASON${i}` };
      return {
        id, nodeId: "node-1", providerTurnId: null, nativeRequestRef: null, kind, status: r.status,
        responseCapability: cap, createdAt: tplItem.startedAt, resolvedAt: null,
        _prompt: prompt, _reason: r.reason && r.hasItem && kind !== "user_input" ? `REASON${i}` : undefined,
        _path: path, _preview: r.bodyKind === "diff" ? previewLines : previewLines.map((l) => `+ ${l}`),
        _hasItem: r.hasItem,
      } as unknown as OrchestrationV2RuntimeRequest & Record<string, unknown>;
    });
    const snap = withProjection(BASE, (p) => ({
      ...p,
      thread: { ...p.thread, providerInstanceId: ProviderInstanceId.make(c.instance), runtimeMode: "approval-required" as const },
      turnItems: [...p.turnItems, ...items],
      runtimeRequests: requests as unknown as OrchestrationV2RuntimeRequest[],
    }));
    const data = describe(snap, NOW);
    // T3 presents neither sign-in nor tool-call requests, nor a question without its text (I-parity-11).
    const pending = requests.filter((r) => r.status === "pending" && String(r.kind) !== "auth_refresh" &&
      String(r.kind) !== "dynamic_tool_call" && (String(r.kind) !== "user_input" || r._hasItem));
    assert.deepEqual(data.requests.map((x) => x.id), pending.map((r) => String(r.id)), "pending exactly once, in order");

    for (const r of pending) {
      const card = data.requests.find((x) => x.id === r.id)!;
      const kind = String(r.kind);
      assert.equal(card.canDecide, (r.responseCapability as { type: string }).type === "live" && decidable.has(kind), `canDecide ${kind}`);
      assert.ok(card.detail.includes(label), "card names the harness");
      if (decidable.has(kind)) assert.ok(card.title.includes(label) && /wants to \S/.test(card.title), `title: ${card.title}`);
      if (!decidable.has(kind)) seen.nonDecidable++;
      if ((r.responseCapability as { type: string }).type === "not_resumable") {
        seen.notResumable++;
        assert.ok(card.detail.includes(`CAPREASON${String(r.id).slice(4)}`));
      }
      if (r._reason) assert.ok(card.detail.includes(String(r._reason)), "reason in detail");
      if (kind === "user_input" && r._hasItem) {
        const i = String(r.id).slice(4);
        assert.ok(card.detail.includes(`HEAD${i}: QUESTION${i}`), "question in detail");
      }
      if (kind === "file-change") {
        seen.fileChange++;
        const preview = r._preview as string[];
        const lines = card.detail.split("\n");
        if (r._hasItem && r._prompt) {
          // Our prompts that end with the basename (or equal it) match the pending edit.
          const prompt = String(r._prompt);
          const matches = (r._path as string).replaceAll("\\", "/").endsWith(prompt.replaceAll("\\", "/"));
          if (matches) {
            assert.equal(lines[0], r._path, "full path first");
            const shown = Math.min(12, preview.length);
            assert.deepEqual(lines.slice(1, 1 + shown), preview.slice(0, shown), "bounded preview");
            if (preview.length > 12) {
              seen.longPreview++;
              assert.ok(lines.includes(`… ${preview.length - 12} more lines`), `hidden count in ${card.detail}`);
              assert.equal(lines.filter((l) => preview.includes(l)).length, 12, "at most 12 preview lines");
            } else {
              assert.ok(!lines.some((l) => /more lines$/.test(l)), "no hidden-count line when nothing hidden");
            }
          } else {
            assert.ok(card.detail.includes(prompt));
          }
        }
      } else if (r._hasItem && r._prompt && kind !== "user_input") {
        assert.ok(card.detail.includes(String(r._prompt)), "prompt in detail");
      }
    }
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(100, {
    // A long-preview file change, plus a non-decidable, not-resumable request.
    examples: [[{
      reqs: [
        { kindIdx: 2, status: "pending", capability: "live", hasItem: true, promptKind: "basename", reason: false, fileLines: 25, bodyKind: "diff" },
        { kindIdx: 5, status: "pending", capability: "not_resumable", hasItem: true, promptKind: "empty", reason: false, fileLines: 0, bodyKind: "diff" },
      ],
      instance: "codex",
    }], [{
      // Requests that could be decided, but whose session is gone.
      reqs: [
        { kindIdx: 0, status: "pending", capability: "not_resumable", hasItem: true, promptKind: "sentence", reason: false, fileLines: 0, bodyKind: "diff" },
        { kindIdx: 4, status: "pending", capability: "message", hasItem: true, promptKind: "sentence", reason: false, fileLines: 0, bodyKind: "diff" },
      ],
      instance: "claude",
    }]],
  }));
  assert.ok(seen.longPreview > 0 && seen.notResumable > 0 && seen.nonDecidable > 0 && seen.fileChange > 0, JSON.stringify(seen));
});

// --- B41: command() valid ---------------------------------------------------------

const idPart = fc.tuple(fc.constantFrom("a", "b", "t", "r", "p", "x"), fc.array(fc.constantFrom("a", "b", "1", "2", "-", "_"), { maxLength: 7 }))
  .map(([h, rest]) => h + rest.join(""));
const wordCore = fc.array(fc.constantFrom("fix", "ship", "gpt", "model", "x", "café"), { minLength: 1, maxLength: 3 }).map((w) => w.join(" "));
const optGen = fc.option(fc.array(fc.record({
  id: idPart, value: fc.oneof(fc.string({ maxLength: 6 }), fc.integer({ min: -5, max: 5 }), fc.boolean()),
}), { maxLength: 3 }), { nil: undefined });
const selectionGen = fc.record({ instanceId: idPart, model: fc.tuple(wordCore, fc.option(fc.constantFrom("/mini", "-v2"), { nil: "" })).map(([a, b]) => a + b), options: optGen })
  .map((s) => (s.options === undefined ? { instanceId: s.instanceId, model: s.model } : s) as ModelSelection);
const paddedText = fc.tuple(wordCore, fc.constantFrom("", " ", "  lead"), fc.constantFrom("", " ", "\ttrail ")).map(([t, a, b]) => `${a}${t}${b}`);
const slashTexts = fc.constantFrom("/compact", "/compact now", "/goal ship", "/a:b", " /compact ", "/compact-now");
const plainTexts = fc.constantFrom("/src/a.ts fails", "hello there", "/$x", "done", "$25 please", "a/b.ts");

const validMutation = fc.oneof(
  fc.record({ threadId: idPart, projectId: idPart, selection: selectionGen, title: paddedText })
    .map((m): Mutation => ({ type: "create", threadId: m.threadId, projectId: m.projectId, selection: m.selection, title: m.title })),
  fc.record({
    threadId: idPart, selection: selectionGen, delivery: fc.constantFrom("start", "queue", "steer", "steer"),
    text: fc.oneof(paddedText, slashTexts, plainTexts), runId: idPart,
  }).map((m): Mutation => ({ type: "send", threadId: m.threadId, text: m.text, selection: m.selection, delivery: m.delivery, runId: m.runId })),
  fc.record({ threadId: idPart, runId: idPart }).map((m): Mutation => ({ type: "interrupt", threadId: m.threadId, runId: m.runId })),
  fc.record({ threadId: idPart, requestId: idPart, allow: fc.boolean() }).map((m): Mutation => ({ type: "respond", threadId: m.threadId, requestId: m.requestId, allow: m.allow })),
  fc.record({ threadId: idPart, plan: fc.boolean() }).map((m): Mutation => ({ type: "mode", threadId: m.threadId, plan: m.plan })),
);
const isSlashOracle = (text: string) => /^\/[\w:-]+(?:\s|$)/u.test(text.trim());
// Decided I-turns-17 rule: option values T3's decoder rejects (here generated integers and
// blank strings) are dropped; a fully valid selection object passes through untouched.
const expectedSelection = (sel: ModelSelection): ModelSelection => {
  if (!sel.options) return sel;
  const kept = sel.options.filter((o) =>
    typeof o.value === "boolean" || (typeof o.value === "string" && !!o.value.trim()));
  return kept.length === sel.options.length ? sel : { ...sel, options: kept };
};
type Dispatch = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

test("B41: valid mutations map faithfully with fresh ids; slash commands are never steered", async () => {
  const seen = { slashSteer: 0, withOptions: 0 };
  await fc.assert(fc.property(validMutation, (m) => {
    const a = command(m);
    const b = command(m);
    assert.equal(typeof a.commandId, "string");
    assert.ok(a.commandId.length > 0);
    assert.notEqual(a.commandId, b.commandId, "commandId fresh each time");
    assert.equal((a as unknown as { threadId: string }).threadId, m.threadId);
    if (m.type === "create") {
      assert.equal(a.type, "thread.create");
      if (a.type === "thread.create") {
        assert.equal(a.title, m.title.trim());
        assert.equal(a.projectId, m.projectId);
        const expSel = expectedSelection(m.selection);
        assert.deepEqual(a.modelSelection, expSel, "invalid options dropped, valid kept");
        if (expSel === m.selection) assert.equal(a.modelSelection, m.selection, "valid selection object untouched");
      }
    } else if (m.type === "send") {
      assert.equal(a.type, "message.dispatch");
      const d = a as Dispatch;
      const d2 = b as Dispatch;
      assert.notEqual(d.messageId, d2.messageId, "messageId fresh");
      assert.equal(d.text, m.text, "text unchanged");
      const expSel = expectedSelection(m.selection);
      assert.deepEqual(d.modelSelection, expSel, "invalid options dropped, valid kept");
      if (expSel === m.selection) assert.equal(d.modelSelection, m.selection, "valid selection incl options untouched");
      if (m.selection.options) seen.withOptions++;
      const expected = m.delivery === "start" ? { type: "start_immediately" }
        : m.delivery === "queue" ? { type: "queue_after_active" }
        : isSlashOracle(m.text) ? { type: "queue_after_active" } : { type: "steer_active", targetRunId: m.runId };
      assert.deepEqual(d.dispatchMode, expected);
      if (m.delivery === "steer" && isSlashOracle(m.text)) seen.slashSteer++;
    } else if (m.type === "interrupt") {
      assert.equal(a.type, "run.interrupt");
      if (a.type === "run.interrupt") assert.equal(a.runId, m.runId);
    } else if (m.type === "respond") {
      assert.equal(a.type, "runtime-request.respond");
      if (a.type === "runtime-request.respond") {
        assert.equal(a.requestId, m.requestId);
        assert.equal(a.decision, m.allow ? "accept" : "decline");
        assert.equal("answers" in a, false);
      }
    } else {
      assert.equal(a.type, "thread.interaction-mode.set");
      if (a.type === "thread.interaction-mode.set") assert.equal(a.interactionMode, m.plan ? "plan" : "default");
    }
  }), options<[Mutation]>(120, {
    // Always exercise the combination that must queue instead of steering an active run.
    examples: [[{
      type: "send", threadId: "t", runId: "r", delivery: "steer", text: "/compact",
      selection: { instanceId: ProviderInstanceId.make("codex"), model: "m", options: [{ id: "effort", value: "high" }] },
    }]],
  }));
  assert.ok(seen.slashSteer > 0, "slash-steer cases occurred");
  assert.ok(seen.withOptions > 0, "options cases occurred");
});

const GOOD_SEL = { instanceId: "codex", model: "m" };
const corruptions: Array<(c: Record<string, unknown>) => void> = [
  (c) => { c.threadId = ""; },
  (c) => { c.threadId = "   "; },
  (c) => { delete c.threadId; },
  (c) => { c.threadId = 42; },
  (c) => { c.type = "explode"; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "start"; delete c.selection; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "start"; c.selection = { instanceId: "Bad Id", model: "m" }; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "start"; c.selection = { instanceId: "codex", model: "  " }; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "start"; c.selection = { instanceId: "codex", model: "m", options: "high" }; },
  (c) => { c.type = "send"; c.text = "   "; c.delivery = "start"; c.selection = GOOD_SEL; },
  (c) => { c.type = "send"; c.delivery = "start"; c.selection = GOOD_SEL; delete c.text; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "later"; c.selection = GOOD_SEL; },
  (c) => { c.type = "send"; c.text = "x"; c.delivery = "steer"; c.selection = GOOD_SEL; delete c.runId; },
  (c) => { c.type = "create"; c.title = " "; c.projectId = "p1"; c.selection = GOOD_SEL; },
  (c) => { c.type = "create"; c.title = "t"; c.projectId = ""; c.selection = GOOD_SEL; },
  (c) => { c.type = "create"; c.projectId = "p1"; c.selection = GOOD_SEL; delete c.title; },
  (c) => { c.type = "interrupt"; delete c.runId; },
  (c) => { c.type = "respond"; c.requestId = "q1"; c.allow = "yes"; },
  (c) => { c.type = "respond"; c.requestId = ""; c.allow = true; },
  (c) => { c.type = "mode"; delete c.plan; },
  (c) => { c.type = "mode"; c.plan = "yes"; },
];

test("B41: invalid mutation shapes throw and never return a partial command", async () => {
  const gen = fc.oneof(
    fc.constantFrom(null, 42, "send", [], {}),
    fc.tuple(validMutation, fc.nat({ max: corruptions.length - 1 })).map(([m, idx]) => {
      const clone = JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
      corruptions[idx]!(clone);
      return clone;
    }),
  );
  await fc.assert(fc.property(gen, (bad) => {
    assert.throws(() => command(bad as Mutation), Error, JSON.stringify(bad));
  }), options(120));
});

// --- B42: terminal escapes ---------------------------------------------------------

const FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const normalSeg = fc.constantFrom("alpha", "beta", "ZXQMARK", "café", "路径", "🚀", "hello world", "file.txt");
const controlSeg = fc.constantFrom(
  "\u0007", "\u0000", "\u001b[31m", "\u001b[1;2H", "\u001b]8;;http://evil.example\u0007", "\u001b]0;TITLE\u0007",
  "\u009b", "\u007f", "\r\n", "\r", "\u000b", "\u001c",
);
const dirty = fc.tuple(controlSeg, fc.array(fc.oneof(normalSeg, controlSeg), { minLength: 1, maxLength: 5 }))
  .map(([h, rest]) => h + rest.join(""));

test("B42: server text in titles, labels, prompts, reasons, file names, diffs and tool output carries no terminal controls into Data", async () => {
  const seen = { esc: 0 };
  const caseGen = fc.record({
    dProj: dirty, dThread: dirty, dProvider: dirty, dLabel: dirty,
    dUser: dirty, dAssistant: dirty, dPlan: dirty, dTodo: dirty, dCmd: dirty,
    dFile: dirty, dTool: dirty, dSub: dirty, dPrompt: dirty, dReason: dirty,
    dHeader: dirty, dQuestion: dirty, dNotice: dirty, dError: dirty, dSummary: dirty, dModel: dirty,
    dDiffLine: dirty, dCapReason: dirty,
  });
  const tpl = Object.fromEntries(BASE.projection!.turnItems.map((i) => [i.type, i])) as Record<string, OrchestrationV2TurnItem>;
  const mk = (id: string, baseType: string, fields: Record<string, unknown>) =>
    ({ ...(tpl[baseType] ?? BASE.projection!.turnItems[0]!), ...fields, id } as unknown as OrchestrationV2TurnItem);

  await fc.assert(fc.property(caseGen, (c) => {
    if (Object.values(c).some((v) => v.includes("\u001b"))) seen.esc++;
    const diffBody = Array.from({ length: 15 }, (_, i) => `${c.dDiffLine} diffline${i}`).join("\n");
    const items: OrchestrationV2TurnItem[] = [
      mk("i-user", "user_message", { type: "user_message", text: `ZXQMARK ${c.dUser}` }),
      mk("i-asst", "assistant_message", { type: "assistant_message", text: c.dAssistant }),
      mk("i-plan", "assistant_message", { type: "proposed_plan", markdown: c.dPlan, planId: "plan-1" }),
      mk("i-todo", "assistant_message", { type: "todo_list", steps: [{ status: "pending", text: c.dTodo }], planId: "plan-1" }),
      mk("i-cmd", "command_execution", { type: "command_execution", input: c.dCmd, output: c.dCmd, status: "completed" }),
      mk("i-file", "file_change", { type: "file_change", fileName: c.dFile, additions: 1, deletions: 2, status: "completed" }),
      mk("i-tool", "assistant_message", { type: "dynamic_tool", toolName: c.dTool, status: "completed" }),
      mk("i-sub", "assistant_message", { type: "subagent", prompt: c.dSub, status: "completed" }),
      mk("i-appr", "assistant_message", { type: "approval_request", requestId: "req-a1", requestKind: "command", prompt: c.dPrompt, reason: c.dReason, runId: "run-x1", status: "waiting" }),
      mk("i-q", "assistant_message", { type: "user_input_request", requestId: "req-u1", runId: "run-x1", questions: [{ id: "q1", header: c.dHeader, question: c.dQuestion, options: [] }] }),
      mk("i-note", "system_notice", { type: "system_notice", message: c.dNotice }),
      mk("i-err", "assistant_message", { type: "error", failure: { class: "provider_error", message: c.dError, code: "x", retryable: false } }),
      mk("i-sum", "assistant_message", { type: "notification", summary: c.dSummary }),
      mk("i-hand", "assistant_message", { type: "handoff", fromProviderInstanceIds: ["codex"], toProviderInstanceId: "claude", toModel: c.dModel, runId: "run-x1" }),
      mk("i-appr2", "assistant_message", { type: "approval_request", requestId: "req-f1", requestKind: "file-change", prompt: "file.txt", runId: "run-x1", status: "waiting" }),
      mk("i-edit", "file_change", { type: "file_change", runId: "run-x1", status: "running", fileName: `${c.dFile}\\repo\\file.txt`, diffStr: diffBody }),
    ];
    const visible = items.map((item, i) => ({ position: i, visibility: "local" as const, sourceThreadId: BASE.projection!.thread.id, sourceItemId: item.id, item }));
    const cap = (id: string, kind: string, capability: unknown) => ({
      id, nodeId: "node-1", providerTurnId: null, nativeRequestRef: null, kind, status: "pending",
      responseCapability: capability, createdAt: BASE.projection!.turnItems[0]!.startedAt, resolvedAt: null,
    }) as unknown as OrchestrationV2RuntimeRequest;
    const snap = withProviders(
      withProjection(BASE, (p) => ({
        ...p, turnItems: items, visibleTurnItems: visible as typeof p.visibleTurnItems,
        runtimeRequests: [
          cap("req-a1", "command", { type: "live", providerSessionId: "ps-1" }),
          cap("req-u1", "user_input", { type: "not_resumable", reason: c.dCapReason }),
          cap("req-f1", "file-change", { type: "live", providerSessionId: "ps-1" }),
        ],
        thread: { ...p.thread, title: c.dThread },
      })),
      (ps) => ps.map((p) => p.instanceId === "codex" ? {
        ...p, displayName: c.dProvider,
        usageLimits: p.usageLimits ? { ...p.usageLimits, windows: p.usageLimits.windows.map((w, i) => (i === 0 ? { ...w, label: c.dLabel } : w)) } : p.usageLimits,
      } : p),
    );
    const shellSnap: Snapshot = {
      ...snap,
      shell: {
        ...snap.shell!,
        projects: snap.shell!.projects.map((p) => ({ ...p, title: c.dProj })),
        threads: snap.shell!.threads.map((t) => ({ ...t, title: c.dThread })),
      },
    } as unknown as Snapshot;
    const data = describe(shellSnap, NOW);
    for (const s of stringsOf(data)) {
      assert.ok(!FORBIDDEN.test(s), `control char survived in ${JSON.stringify(s)}`);
    }
    assert.ok(JSON.stringify(data).includes("ZXQMARK"), "plain text survives cleaning");
    assert.ok(data.requests.length === 3, "all crafted requests still shown");
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(100, {
    examples: [[{
      dProj: "alpha", dThread: "alpha", dProvider: "alpha", dLabel: "alpha",
      dUser: "\u001b[31malpha", dAssistant: "alpha", dPlan: "alpha", dTodo: "alpha",
      dCmd: "alpha", dFile: "alpha", dTool: "alpha", dSub: "alpha",
      dPrompt: "alpha", dReason: "alpha", dHeader: "alpha", dQuestion: "alpha",
      dNotice: "alpha", dError: "alpha", dSummary: "alpha", dModel: "alpha",
      dDiffLine: "alpha", dCapReason: "alpha",
    }]],
  }));
  assert.ok(seen.esc > 0, "ANSI escape cases occurred");
});

// --- needsHandoff (area coverage) ----------------------------------------------------

test("needsHandoff: no history never hands off; a different instance with history always does; same instance never", async () => {
  const seen = { diffInstance: 0 };
  const caseGen = fc.record({
    hasHistory: fc.boolean(),
    current: fc.constantFrom(codexSel, claudeSel, copilotSel),
    targetInstance: fc.constantFrom("codex", "claude", "copilot", "twin"),
    sameModel: fc.boolean(),
  });
  await fc.assert(fc.property(caseGen, (c) => {
    const target: ModelSelection = {
      instanceId: ProviderInstanceId.make(c.targetInstance),
      model: c.sameModel && c.current.instanceId === c.targetInstance ? c.current.model : fixture("codex").model,
    };
    const snap = withProjection(BASE, (p) => ({
      ...p, runs: [], visibleTurnItems: c.hasHistory ? p.visibleTurnItems : [],
      thread: { ...p.thread, modelSelection: c.current },
    }));
    const expected = c.hasHistory && String(c.current.instanceId) !== c.targetInstance;
    assert.equal(needsHandoff(snap, target), expected);
    if (expected) seen.diffInstance++;
  }), options<[typeof caseGen extends fc.Arbitrary<infer T> ? T : never]>(80, {
    examples: [[{ hasHistory: true, current: codexSel, targetInstance: "claude", sameModel: false }]],
  }));
  assert.ok(seen.diffInstance > 0, "cross-instance cases occurred");
});
