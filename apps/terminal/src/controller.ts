import type { ModelSelection } from "@t3tools/contracts";
import type {
  Controller, Data, Dialog, Engine, Intent, LocalAction, Mutation, Snapshot, View,
} from "./api.ts";
import * as realTurns from "./turns.ts";

export interface Turns {
  describe(snapshot: Snapshot): Data;
  command(input: Mutation): Parameters<Engine["dispatch"]>[0];
  localAction(text: string): LocalAction;
  needsHandoff(snapshot: Snapshot, to: ModelSelection): boolean;
  defaultSelection(snapshot: Snapshot, projectId: string): ModelSelection | undefined;
}

type Delivery = "start" | "queue" | "steer";
interface Outgoing {
  key: string; projectId: string; threadId: string | undefined; text: string;
  selection: ModelSelection; delivery: Delivery; runId?: string;
}
interface Modal { dialog: Dialog; choose(id: string): void }

const STOP_WINDOW_MS = 1500;
const STOP_WARNING = "Press Esc again to stop";
const HELP = [
  "Enter  send",
  "Ctrl+J, Alt+Enter, Shift+Enter  new line",
  "Tab, Shift+Tab  next or previous harness",
  "Ctrl+B, F2  threads",
  "Ctrl+N  new thread",
  "Ctrl+P  actions",
  "Ctrl+R  answer requests, then y allow or n decline",
  "Esc  close, go back; twice while a turn runs: stop it",
  "Ctrl+C  same as Esc while a turn runs; twice when idle: quit",
  "?, F1  this help (? only while the prompt is empty)",
  "Ctrl+Q  quit",
  "PgUp, PgDn  scroll a page",
  "Ctrl+Up, Ctrl+Down  scroll a line",
  "Ctrl+Home, Ctrl+End  oldest or newest",
  "Up, Down  move the cursor, then earlier prompts",
  "Ctrl+W  delete word",
  "Ctrl+U, Ctrl+K  delete to line start or end",
  "Home, End, Ctrl+A, Ctrl+E  line start or end",
  "",
  ":new  new thread",
  ":threads  choose a thread",
  ":models or /model  choose a model",
  ":usage or /usage-limits  show usage",
  ":requests  answer requests",
  ":actions  all actions",
  ":stop  stop the turn now",
  ":help  this screen",
  ":quit  quit",
  "/plan, /default  set the mode",
].join("\n");

const EMPTY: Data = {
  projects: [], threads: [], harnesses: [], lines: [], requests: [],
  plan: false, canSteer: false, limited: false,
};

const norm = (p: string) => {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[a-z]:/i.test(s) || process.platform === "win32") s = s.toLowerCase();
  return s;
};
const same = (a?: ModelSelection, b?: ModelSelection) =>
  !!a && !!b && a.instanceId === b.instanceId && a.model === b.model;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);

/** `startThread` opens that thread instead of a new one, when it is in this folder's project. */
export function createController(
  engine: Engine, cwd: string, turns: Turns = realTurns, startThread?: string,
): Controller {
  const listeners = new Set<() => void>();
  const quitters = new Set<() => void>();
  const drafts = new Map<string, string>();
  const selections = new Map<string, ModelSelection>();
  // New-thread default per project, fixed once shown so a provider becoming ready cannot change it.
  const pinned = new Map<string, ModelSelection>();
  const responded = new Map<string, string>(); // request id -> thread it was answered in
  let snapshot: Snapshot = { connection: "connecting" };
  let data: Data = EMPTY;
  let projectId: string | undefined;
  let threadId: string | undefined;
  let modal: Modal | undefined;
  let notice: string | undefined;
  let inflight = false;
  let stopping: string | undefined;
  let armed: { run: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let pickedProject = false;
  let epoch = 0; // bumps on project/thread change; guards async completions
  // The new thread being created, and the follow-up text typed for it before the user went elsewhere.
  let creating: { key: string; left?: string } | undefined;
  let disposed = false;
  let view: View;

  const key = () => threadId ?? `new:${projectId ?? ""}`;
  const harnessLabel = (s?: ModelSelection) =>
    data.harnesses.find((h) => h.id === s?.instanceId)?.label ?? s?.instanceId ?? "?";
  const ready = () => data.harnesses.filter((h) => h.models.length > 0);
  const project = () => data.projects.find((p) => p.id === projectId);
  const thread = () => data.threads.find((t) => t.id === threadId);
  const current = () => (data.threadId === threadId ? data : EMPTY);

  function selection(): ModelSelection | undefined {
    const own = selections.get(key());
    if (own) return own;
    if (threadId) return current().selection; // unknown until the thread loads; never guess
    if (!projectId) return undefined;
    let pin = pinned.get(projectId);
    if (!pin) {
      pin = turns.defaultSelection(snapshot, projectId) ?? ready()[0]?.models[0];
      if (pin) pinned.set(projectId, pin);
    }
    return pin;
  }

  function limitStatus(sel: ModelSelection | undefined): string | undefined {
    const h = data.harnesses.find((x) => x.id === sel?.instanceId);
    const d = current();
    // A limit can cover one model only, so another model of the same harness may still work.
    if (!sel || !(h?.limited || (d.limited && same(sel, d.selection)))) return undefined;
    const others = ready().some((x) => x.id !== sel.instanceId && !x.limited);
    return [`${harnessLabel(sel)} limit reached`, h?.resets, others ? "Tab to switch" : undefined].filter(Boolean).join(" · ");
  }

  function build(): View {
    const d = current();
    const sel = selection();
    const busy = inflight || !!d.activeRunId;
    const status = snapshot.connection !== "ready"
      ? snapshot.connection + (snapshot.error ? `: ${snapshot.error}` : "")
      : snapshot.error ? snapshot.error
      : d.recovery ? `recovering: ${d.recovery}`
      : inflight ? "sending"
      : d.activeRunId ? (stopping === d.activeRunId ? "stopping" : "running")
      : limitStatus(sel) ?? "idle";
    const open = d.requests.filter((r) => !responded.has(r.id));
    const pending = open.length;
    return {
      draftKey: key(),
      project: project()?.title ?? "no project",
      thread: thread()?.title ?? (threadId ? threadId : "new thread"),
      status: pending ? `${status} · ${pending} request${pending > 1 ? "s" : ""}` : status,
      mode: d.mode ?? (d.plan ? "plan" : "default"),
      harnesses: data.harnesses.filter((h) => h.models.length > 0 || h.id === sel?.instanceId).map((h) => ({
        id: h.id, label: h.label,
        ...(h.limited ? { limited: true } : {}),
        ...(h.usage === undefined ? {} : { usage: h.usage }),
        ...(h.resets === undefined ? {} : { resets: h.resets }),
      })),
      ...(sel ? { selected: sel.instanceId, model: sel.model } : {}),
      lines: d.lines, draft: drafts.get(key()) ?? "",
      ...(modal ? { dialog: modal.dialog } : {}),
      ...(notice === undefined ? {} : { notice }),
      busy,
      pending: open.filter((r) => r.canDecide).length,
    };
  }

  function notify() {
    if (disposed) return;
    view = build();
    for (const l of [...listeners]) {
      if (disposed) return; // an earlier listener closed this controller
      l();
    }
  }

  function open(dialog: Dialog, choose: (id: string) => void) { modal = { dialog, choose }; }
  function close() { modal = undefined; }

  function leave() {
    if (creating?.key === key()) creating.left ??= drafts.get(key()) ?? "";
    epoch++;
  }
  function setThread(id: string | undefined) {
    if (id === threadId) return;
    leave(); threadId = id; close();
    engine.select(id ?? null);
  }
  function enterProject(id: string) {
    if (id === projectId) return;
    const before = key();
    const first = projectId === undefined;
    leave(); projectId = id;
    if (!first) return;
    // Text typed before any project was known belongs to the one chosen now.
    const text = drafts.get(before);
    drafts.delete(before);
    if (text && !drafts.get(key())) drafts.set(key(), text);
  }
  function setProject(id: string) {
    enterProject(id);
    setThread(undefined);
  }

  /** Once, when the projects are first known: open the one for this folder, or ask which. */
  function offerProject() {
    if (projectId || pickedProject || !data.projects.length) return;
    const match = data.projects.find((p) => norm(p.path) === norm(cwd));
    if (match) {
      enterProject(match.id); pickedProject = true;
      if (data.threads.some((t) => t.id === startThread && t.projectId === projectId)) setThread(startThread);
    }
    else if (!modal) { pickedProject = true; openProjects(); }
  }

  function openProjects() {
    open({ kind: "picker", title: "Choose project", detail: `No exact match for ${cwd}`,
      items: data.projects.map((p) => ({ id: p.id, label: p.title, hint: p.path })) },
    (id) => { pickedProject = true; setProject(id); notice = undefined; });
  }

  function openThreads() {
    if (!projectId) return openProjects();
    const items = [{ id: "\0new", label: "New thread (draft)" },
      ...data.threads.filter((t) => t.projectId === projectId)
        .map((t) => ({ id: t.id, label: t.title, hint: t.status })),
      { id: "\0projects", label: "Switch project…" }];
    open({ kind: "picker", title: "Threads", items }, (id) => {
      if (id === "\0new") setThread(undefined);
      else if (id === "\0projects") openProjects();
      else if (data.threads.some((t) => t.id === id && t.projectId === projectId)) setThread(id);
      else notice = "That thread is no longer available";
    });
  }

  const usageHint = (h: Data["harnesses"][number]) =>
    [h.usage, h.limited ? h.resets ?? "limit reached" : undefined].filter(Boolean).join(" · ");

  function openModels() {
    if (inflight) { notice = "Still sending; wait"; return; }
    const items = ready().flatMap((h) => h.models.map((m, i) => ({
      id: `${h.id}\0${m.model}`, label: `${h.label} · ${m.model}`, ...(i === 0 && usageHint(h) ? { hint: usageHint(h) } : {}) })));
    const sel = selection();
    const focus = Math.max(0, items.findIndex((i) => i.id === `${sel?.instanceId}\0${sel?.model}`));
    open({ kind: "picker", title: "Model", items, focus }, (id) => {
      if (inflight) { notice = "Still sending; wait"; return; }
      const [inst, model] = id.split("\0");
      const m = ready().find((h) => h.id === inst)?.models.find((x) => x.model === model);
      if (m) selections.set(key(), m);
    });
  }

  function openRequests() {
    const reqs = current().requests.filter((r) => !responded.has(r.id));
    if (!reqs.length) { notice = "No pending requests"; return; }
    const decidable = reqs.filter((r) => r.canDecide);
    if (decidable.length === 1) return openRequest(decidable[0]!.id);
    open({ kind: "picker", title: "Requests", items: reqs.map((r) => ({ id: r.id, label: r.title, hint: r.canDecide ? r.detail.split("\n")[0]! : "view only" })) },
      (id) => openRequest(id));
  }

  function openRequest(id: string) {
    const r = current().requests.find((x) => x.id === id);
    if (!r) { notice = "Request no longer pending"; return; }
    const items = [{ id: "dismiss", label: "Dismiss (leave pending)" }];
    if (r.canDecide) items.push({ id: "decline", label: "Decline" }, { id: "allow", label: "Allow" });
    open({ kind: "decision", title: r.title, detail: r.canDecide ? r.detail : `${r.detail}\nAnswer this in the owning T3 client.`, items },
      (choice) => { if (choice !== "dismiss") respond(id, choice === "allow"); });
  }

  function openActions() {
    const d = current();
    const items = [
      { id: "threads", label: "Threads" }, { id: "new", label: "New thread" },
      { id: "models", label: "Model" }, { id: "usage", label: "Usage" },
      { id: d.plan ? "default" : "plan", label: d.plan ? "Default mode" : "Plan mode" },
      { id: "requests", label: "Requests" },
    ];
    if (d.activeRunId) items.push({ id: "stop", label: "Stop turn" });
    items.push({ id: "help", label: "Help" }, { id: "quit", label: "Quit" });
    open({ kind: "picker", title: "Actions", items }, (id) => local(id as LocalAction));
  }

  function local(action: LocalAction) {
    close();
    switch (action) {
      case "threads": return openThreads();
      case "new": return projectId ? setThread(undefined) : openProjects();
      case "models": return openModels();
      case "actions": return openActions();
      case "requests": return openRequests();
      case "stop": return stop();
      case "quit": for (const q of [...quitters]) q(); return;
      case "usage": {
        const u = data.harnesses.map((h) => `${h.label}: ${usageHint(h) || "unknown"}`).join(" · ");
        notice = u || "Usage unknown"; return;
      }
      case "plan": case "default": return setMode(action === "plan");
      case "help": return open({ kind: "help", title: "Help", detail: HELP, items: [] }, () => {});
      default: notice = "Not available in Relay yet; nothing was sent";
    }
  }

  async function dispatch(m: Mutation) {
    if (disposed || snapshot.connection !== "ready") throw new Error("Not connected");
    return engine.dispatch(turns.command(m));
  }

  function mutate(m: Mutation, label: string, failed?: () => void) {
    if (inflight) { notice = "Still sending; wait"; return; }
    inflight = true;
    dispatch(m).catch((e) => {
      failed?.();
      if (!disposed) notice = `${label} failed: ${message(e)}. Nothing was retried.`;
    }).finally(() => { inflight = false; notify(); });
  }

  function setMode(plan: boolean) {
    if (!threadId) { notice = "Mode applies after the thread starts"; return; }
    mutate({ type: "mode", threadId, plan }, "Mode change");
  }

  function respond(requestId: string, allow: boolean) {
    const d = current();
    if (!threadId || !d.requests.some((r) => r.id === requestId && r.canDecide)) {
      notice = "Request no longer pending"; return;
    }
    if (responded.has(requestId)) return;
    if (inflight) { notice = "Still sending; wait"; return; }
    responded.set(requestId, threadId);
    mutate({ type: "respond", threadId, requestId, allow }, "Response", () => responded.delete(requestId));
  }

  function disarm() {
    clearTimeout(armed?.timer); armed = undefined;
    if (notice === STOP_WARNING) notice = undefined;
  }

  /** Esc: the first press only warns, so closing a dialog with one press too many cannot stop a turn. */
  function pressStop() {
    const run = current().activeRunId;
    if (!run || stopping === run) return stop();
    if (armed?.run === run) return stop();
    disarm();
    notice = STOP_WARNING;
    const timer = setTimeout(() => {
      const shown = notice === STOP_WARNING;
      disarm();
      if (shown) notify();
    }, STOP_WINDOW_MS);
    timer.unref?.();
    armed = { run, timer };
  }

  function stop() {
    const run = current().activeRunId;
    disarm();
    if (!threadId || !run) { notice = inflight ? "Still sending; nothing to stop yet" : "Nothing running"; return; }
    if (stopping === run) return;
    stopping = run;
    if (data.lines.some((l) => l.label === "queued")) notice = "Queued messages wait until you send the next one";
    dispatch({ type: "interrupt", threadId, runId: run }).catch((e) => {
      if (disposed || stopping !== run) return; // that turn is over or no longer on screen
      stopping = undefined; notice = `Stop failed: ${message(e)}`; notify();
    });
  }

  function send(o: Outgoing) {
    if (inflight) { notice = "Still sending; wait"; return; }
    inflight = true; notice = undefined;
    const at = epoch;
    const title = [...o.text.trim().split("\n")[0]!.trim()].slice(0, 60).join("");
    let tid = o.threadId;
    const run = async () => {
      if (!tid) {
        const id = crypto.randomUUID();
        const mine: typeof creating = creating = { key: o.key };
        await dispatch({ type: "create", threadId: id, projectId: o.projectId, selection: o.selection, title });
        if (disposed) return;
        tid = id;
        // Thread exists now: move local state to it even if the send fails.
        // If the user went away, came back to "new thread" and started another message, that one stays.
        const d = drafts.get(o.key);
        if (at === epoch || (d ?? "") === mine.left) {
          drafts.delete(o.key); selections.delete(o.key);
          if (d !== undefined) drafts.set(id, d);
        } else if (mine.left) drafts.set(id, mine.left);
        selections.set(id, o.selection);
        if (at === epoch && !disposed) { threadId = id; epoch++; engine.select(id); }
      }
      await dispatch({
        type: "send", threadId: tid, text: o.text, selection: o.selection, delivery: o.delivery,
        ...(o.runId === undefined ? {} : { runId: o.runId }),
      });
      const k = tid;
      if (drafts.get(k) === o.text) drafts.delete(k);
    };
    run().catch((e) => {
      // The failed text is always still there: alone, or above another message started meanwhile.
      const left = tid ? undefined : creating?.left;
      const k = tid ?? o.key;
      const d = drafts.get(k);
      if (!d) drafts.set(k, left || o.text);
      else if (left !== undefined && d !== left) drafts.set(k, `${left || o.text}\n\n${d}`);
      if (!disposed) notice = `Send failed: ${message(e)}. Draft kept; nothing was resent.`;
    }).finally(() => { inflight = false; creating = undefined; notify(); });
  }

  function submit() {
    const text = drafts.get(key()) ?? "";
    if (!text.trim()) return;
    const action = turns.localAction(text);
    if (action !== "send") {
      if (action !== "unsupported") drafts.delete(key());
      return local(action);
    }
    if (inflight) { notice = "Still sending; wait"; return; }
    if (snapshot.connection !== "ready") { notice = "Not connected; draft kept"; return; }
    if (!projectId) return openProjects();
    if (data.limited) data = turns.describe(snapshot); // the limit may have reset since the last update
    if (threadId && data.threadId !== threadId) { notice = "Thread still loading; draft kept"; return; }
    const d = current();
    if (d.closed) { notice = `This thread is ${d.closed}; draft kept. :new starts another`; return; }
    if (d.recovery) { notice = `Server recovery in progress (${d.recovery}); wait before sending`; return; }
    const sel = selection();
    if (!sel) { notice = "No ready harness"; return; }
    if (!ready().some((h) => h.id === sel.instanceId)) {
      notice = `${harnessLabel(sel)} is not ready; draft kept. Wait, or Tab to switch`; return;
    }
    if (d.limited && same(sel, d.selection)) { notice = "Limit reached; Tab to choose another harness, then Enter"; return; }
    const handoff = !!threadId && turns.needsHandoff(snapshot, sel);
    const base: Outgoing = { key: key(), projectId, threadId, text, selection: sel, delivery: "start" };
    const route = `${harnessLabel(d.selection)} → ${harnessLabel(sel)} (${sel.model})`;
    const at = epoch;
    const offered = () => ready().some((h) => h.models.some((m) => same(m, sel)));
    const wasOffered = offered(); // a thread may run a model its harness no longer lists
    const still = () => {
      const now = current();
      return at === epoch && snapshot.connection === "ready" && now.threadId === base.threadId &&
        !now.recovery && now.limited === d.limited &&
        (now.selection === d.selection || same(now.selection, d.selection)) &&
        drafts.get(base.key) === text && same(selection(), sel) &&
        ready().some((h) => h.id === sel.instanceId) && offered() === wasOffered &&
        (!!threadId && turns.needsHandoff(snapshot, sel)) === handoff; // never hand off without saying so
    };

    if (d.activeRunId) {
      const runId = d.activeRunId;
      const steer = d.canSteer && same(sel, d.selection) && !handoff && !text.trimStart().startsWith("/");
      const items = [{ id: "cancel", label: "Cancel" }, { id: "queue", label: "Queue after this turn" }];
      if (steer) items.push({ id: "steer", label: "Steer current turn" });
      open({ kind: "confirm", focus: 1, title: "Turn running", ...(handoff ? { detail: `Switch ${route}` } : {}), items }, (id) => {
        if (id === "cancel") return;
        if (!still()) { notice = "Draft or harness changed; press Enter again"; return; }
        const now = current().activeRunId;
        if (now && now !== runId) { notice = "A different turn is running now; press Enter again"; return; }
        if (now && id === "steer" && !current().canSteer) { notice = "Steering is unavailable; press Enter again"; return; }
        send(now ? { ...base, delivery: id as Delivery, runId } : base);
      });
      return;
    }
    if (handoff) {
      open({ kind: "confirm", focus: 1, title: "Switch harness?", detail: `${route}\nThe thread continues on the new harness.`,
        items: [{ id: "cancel", label: "Cancel" }, { id: "send", label: "Switch and send" }] }, (id) => {
        if (id !== "send") return;
        if (!still()) { notice = "Draft or harness changed; press Enter again"; return; }
        if (current().activeRunId) { notice = "A turn started; press Enter again"; return; }
        send(base);
      });
      return;
    }
    send(base);
  }

  function cycle(step: 1 | -1) {
    const hs = ready();
    if (!hs.length) return;
    if (inflight || current().activeRunId) { notice = "Harness locked while a turn runs"; return; }
    const i = hs.findIndex((h) => h.id === selection()?.instanceId);
    const next = i < 0 ? hs.at(step > 0 ? 0 : -1)! : hs[(i + step + hs.length) % hs.length]!;
    const prior = selection();
    selections.set(key(), next.models.find((m) => m.model === prior?.model) ?? next.models[0]!);
  }

  function act(intent: Intent) {
    if (disposed) return;
    notice = undefined; // a notice lasts until the next intent
    if (intent.type !== "stop") disarm();
    if (modal) {
      if (intent.type === "choose") {
        const m = modal; close();
        if (m.dialog.items.some((i) => i.id === intent.id)) m.choose(intent.id);
      } else if (intent.type === "back") close();
      else if (intent.type === "quit") local("quit");
      else if (intent.type === "draft") drafts.set(key(), intent.text);
      // Other keys are owned by the dialog.
      if (!modal) offerProject(); // it waits while another dialog is open
      return notify();
    }
    switch (intent.type) {
      case "draft": drafts.set(key(), intent.text); break;
      case "cycle": cycle(intent.step); break;
      case "submit": submit(); break;
      case "stop": pressStop(); break;
      case "back": case "choose": break;
      default: local(intent.type);
    }
    notify();
  }

  function onSnapshot(s: Snapshot) {
    if (disposed) return;
    snapshot = s;
    try { data = s.shell || s.projection ? turns.describe(s) : { ...EMPTY }; }
    catch (e) { data = { ...EMPTY }; notice = `Display error: ${message(e)}`; }
    if (stopping && stopping !== data.activeRunId) stopping = undefined;
    if (armed && (s.connection !== "ready" || current().activeRunId !== armed.run)) disarm();
    // Only the loaded thread's projection can prove an answered request is gone.
    for (const [id, thread] of responded) {
      if (thread === data.threadId && !data.requests.some((r) => r.id === id)) responded.delete(id);
    }
    offerProject();
    notify();
  }

  view = build();
  const unsubscribe = engine.subscribe(onSnapshot);

  return {
    getView: () => view,
    subscribe(l) { listeners.add(l); return () => listeners.delete(l); },
    act,
    onQuit(l) { quitters.add(l); return () => quitters.delete(l); },
    dispose() { disposed = true; disarm(); unsubscribe(); listeners.clear(); quitters.clear(); },
  };
}
