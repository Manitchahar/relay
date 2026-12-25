// D · Turns: pure mapping between T3 contracts and Relay's display/command shapes. No network.
import {
  CommandId, isCompactionCommandMessage, isListedThreadLineage, MessageId, ProjectId, ProviderInstanceId, RunId, RuntimeRequestId, ThreadId,
} from "@t3tools/contracts";
import { DateTime } from "effect";
import type {
  ModelSelection, OrchestrationV2Command, OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run, OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection, OrchestrationV2ThreadShell, OrchestrationV2TurnItem,
  ServerProvider, ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { resolvePendingHandoff } from "@t3tools/client-runtime/handoff";
import { composerRunsDraftLocally } from "@t3tools/client-runtime/state/composer-dispatch";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { deriveThreadQueueWorkflowState, threadCanSteer } from "@t3tools/client-runtime/state/thread-workflows";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  exhaustedUsageWindow, isUsageLimitsCommand, resolveNewThreadModelSelection, sortUsageWindows,
} from "@t3tools/shared/usageLimits";
import type {
  Data, Harness, Line, LocalAction, Mutation, Project, RequestCard, Snapshot, Thread,
} from "./api.ts";

// ---------------------------------------------------------------------------
// Local input routing
// ---------------------------------------------------------------------------

/** Colon commands are reserved for Relay and never reach a provider. */
const COLON: Readonly<Record<string, LocalAction>> = {
  new: "new", threads: "threads", stop: "stop", requests: "requests", help: "help",
  quit: "quit", actions: "actions", models: "models", usage: "usage",
};

/**
 * Route composer text. Colon commands are Relay-local; T3's client-side slash controls are
 * mirrored (/model, /usage-limits, /plan, /default); the other drafts T3 runs locally
 * (/side, /btw, /clear, /feedback) are blocked as unsupported so they never spend a turn.
 * Everything else, including provider slash commands and "$25", is sent unchanged.
 */
export function localAction(text: string): LocalAction {
  const t = text.trim();
  const colon = /^:([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(t);
  if (colon) {
    const action = COLON[colon[1]!.toLowerCase()];
    return action && !colon[2] ? action : "unsupported";
  }
  if (isUsageLimitsCommand(t)) return "usage";
  if (/^\/model(?:\s|$)/i.test(t)) return "models";
  if (/^\/plan$/i.test(t)) return "plan";
  if (/^\/default$/i.test(t)) return "default";
  // `/plan …` or `/default …` with a prompt would set a mode and send in T3; Relay keeps them apart.
  if (/^\/(?:plan|default)\s/i.test(t)) return "unsupported";
  if (composerRunsDraftLocally({
    text: t, holdsOnlyText: true, sideChat: true, usageLimits: true, codexFeedback: true, freshSession: true,
  })) return "unsupported";
  return "send";
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const newId = () => crypto.randomUUID();

function fail(why: string): never { throw new Error(`Invalid command: ${why}`); }

function selectionOf(s: unknown): ModelSelection {
  if (!s || typeof s !== "object") fail("selection is required");
  const { instanceId, model, options } = s as Partial<ModelSelection>;
  if (typeof instanceId !== "string") fail("selection.instanceId is required");
  if (typeof model !== "string" || !model.trim()) fail("selection.model is required");
  if (options !== undefined && !Array.isArray(options)) fail("selection.options must be a list");
  ProviderInstanceId.make(instanceId);
  if (options === undefined) return s as ModelSelection;
  // T3's decoder accepts only trimmed ids and trimmed-non-empty string or boolean values
  // (contracts model.ts ProviderOptionSelection). Drop anything else rather than fail the
  // message: a bad persisted option must not stop the user sending.
  const valid = (o: unknown): o is { id: string; value: string | boolean } => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    const { id, value } = o as { id?: unknown; value?: unknown };
    return typeof id === "string" && !!id.trim() &&
      (typeof value === "boolean" || (typeof value === "string" && !!value.trim()));
  };
  if (options.every(valid)) return s as ModelSelection; // keep the caller's object untouched
  return { ...(s as ModelSelection), options: options.filter(valid) };
}

const ids = <T>(make: (v: string) => T, value: unknown, name: string): T => {
  if (typeof value !== "string" || !value.trim()) fail(`${name} is required`);
  return make(value);
};

/** Map a Relay mutation to the T3 v2 command the client-runtime helpers would build. Throws on bad input. */
export function command(input: Mutation): OrchestrationV2Command {
  if (!input || typeof input !== "object") fail("mutation is required");
  const threadId = ids(ThreadId.make, input.threadId, "threadId");
  const commandId = CommandId.make(newId());
  switch (input.type) {
    case "create": {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) fail("title is required");
      return {
        type: "thread.create", commandId, createdBy: "user", creationSource: "web",
        threadId, projectId: ids(ProjectId.make, input.projectId, "projectId"), title,
        modelSelection: selectionOf(input.selection),
        // Relay keeps the safer default: new threads ask before acting.
        runtimeMode: "approval-required", interactionMode: "default",
        branch: null, worktreePath: null,
      };
    }
    case "send": {
      if (typeof input.text !== "string" || !input.text.trim()) fail("text is required");
      const modelSelection = selectionOf(input.selection);
      let dispatchMode: Extract<OrchestrationV2Command, { type: "message.dispatch" }>["dispatchMode"];
      switch (input.delivery) {
        case "start": dispatchMode = { type: "start_immediately" }; break;
        case "queue": dispatchMode = { type: "queue_after_active" }; break;
        case "steer": {
          const targetRunId = ids(RunId.make, input.runId, "runId for steer");
          // T3's CommandPolicy never steers a native slash command into a running turn.
          dispatchMode = isSlashCommand({ text: input.text, attachments: [] })
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId };
          break;
        }
        default: fail(`unknown delivery ${String((input as { delivery?: unknown }).delivery)}`);
      }
      return {
        type: "message.dispatch", commandId, createdBy: "user", creationSource: "web",
        threadId, messageId: MessageId.make(newId()), text: input.text, attachments: [],
        modelSelection, dispatchMode,
      };
    }
    case "interrupt":
      // As T3's Stop: queued messages wait until the user sends the next one.
      return { type: "run.interrupt", commandId, threadId, runId: ids(RunId.make, input.runId, "runId"), holdQueue: true };
    case "respond":
      if (typeof input.allow !== "boolean") fail("allow must be true or false");
      return {
        type: "runtime-request.respond", commandId, threadId,
        requestId: ids(RuntimeRequestId.make, input.requestId, "requestId"),
        decision: input.allow ? "accept" : "decline",
      };
    case "mode":
      if (typeof input.plan !== "boolean") fail("plan must be true or false");
      return { type: "thread.interaction-mode.set", commandId, threadId, interactionMode: input.plan ? "plan" : "default" };
    default:
      return fail(`unknown type ${String((input as { type?: unknown }).type)}`);
  }
}

// ---------------------------------------------------------------------------
// Handoff
// ---------------------------------------------------------------------------

const ACTIVE: ReadonlySet<OrchestrationV2Run["status"]> = new Set(["preparing", "starting", "running", "waiting"]);

/**
 * The selection of the thread's last started run, else the thread's persisted selection.
 * Mirrors T3's resolvePendingHandoff baseline (client-runtime handoff.ts): a starting run
 * carrying a committed contextHandoffId already counts, even before it has started.
 */
function currentSelection(p: OrchestrationV2ThreadProjection): ModelSelection {
  return p.runs.findLast((r) => r.status !== "rolled_back" &&
    (r.startedAt !== null || (r.status === "starting" && r.contextHandoffId !== null)))?.modelSelection
    ?? p.thread.modelSelection;
}

/**
 * True when sending with `to` changes harness on a thread that already has history: either T3's
 * own pending-handoff predicate says context will be handed off, or the instance changes within
 * one account (no context handoff, but still a different harness the user should confirm).
 */
export function needsHandoff(snapshot: Snapshot, to: ModelSelection): boolean {
  const p = snapshot.projection;
  if (!p || !p.visibleTurnItems.length) return false;
  if (resolvePendingHandoff(p, to, snapshot.config?.providers ?? [])) return true;
  return currentSelection(p).instanceId !== to.instanceId;
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

// Server text is untrusted: drop terminal control sequences and control characters but keep layout.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(ANSI, "").replace(CONTROL, "");

const DAY = 86_400_000;
/** Local time a person can read: "6:56 AM" today, "Sat 7:30 AM" this week, "Dec 20, 7:30 AM" later. */
function localTime(iso: string, now: number): string | undefined {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return undefined;
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");
  if (at.toDateString() === new Date(now).toDateString()) return time;
  const ahead = at.getTime() - now;
  return ahead > 0 && ahead < 6 * DAY
    ? `${at.toLocaleDateString("en-US", { weekday: "short" })} ${time}`
    : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

function usageText(provider: ServerProvider): string | undefined {
  const limits: ServerProviderUsageLimits | undefined = provider.usageLimits;
  if (!limits || limits.unavailable || limits.needsUsageAccess || !limits.windows.length) return undefined;
  // Defence in depth: the contract bounds usedPercent to [0,100] on decode, but a hand-built
  // snapshot can carry anything. Non-finite values are unknown (window omitted); finite ones
  // are clamped into range.
  const parts = sortUsageWindows(provider.driver, limits.windows).flatMap((w) => {
    if (!Number.isFinite(w.usedPercent)) return [];
    const pct = Math.min(100, Math.max(0, Math.round(w.usedPercent)));
    return [`${clean(w.label).replace(/^(?:Session|Weekly|Monthly)\b/, (x) => x.toLowerCase())} ${pct}% used`];
  });
  return parts.length ? parts.join(" · ") : undefined;
}

/** A usage-limit failure T3 recorded for an instance; resetAt is absent when T3 does not know it. */
interface Failure { instanceId: string; resetAt?: string }

/** Every spent window blocking one model, by T3's own per-provider rules (which report one at a time). */
function blocking(p: ServerProvider, model: string, now: number) {
  const out: ServerProviderUsageLimits["windows"][number][] = [];
  for (let rest = p.usageLimits!;;) {
    const w = exhaustedUsageWindow({ ...p, usageLimits: rest }, now, model);
    if (!w) return out;
    out.push(w);
    rest = { ...rest, windows: rest.windows.filter((x) => x !== w) };
  }
}

/** An instance is limited when every model it offers is, so a cap on one model does not mark them all. */
function limitState(p: ServerProvider, failure: Failure | undefined, now: number): Pick<Harness, "limited" | "resets"> {
  const known = p.usageLimits && !p.usageLimits.unavailable && !p.usageLimits.needsUsageAccess;
  const spent = known ? p.models.map((m) => blocking(p, m.slug, now)) : [];
  const failed = failure?.instanceId === p.instanceId;
  const limited = failed || (spent.length > 0 && spent.every((w) => w.length > 0));
  const future = (times: (string | undefined)[]) =>
    times.filter((t): t is string => !!t && Date.parse(t) > now).sort((a, b) => Date.parse(a) - Date.parse(b));
  // Limited: a model reopens with its last blocking window, the instance with its first model.
  // Otherwise: whichever window resets next.
  const reopen = future(spent.map((ws) => future(ws.map((w) => w.resetsAt)).at(-1)))[0];
  const at = limited
    ? future([reopen, failed ? failure.resetAt : undefined]).at(-1)
    : known ? future(p.usageLimits!.windows.map((w) => w.resetsAt))[0] : undefined;
  const time = at && localTime(at, now);
  return { ...(limited ? { limited } : {}), ...(time ? { resets: `resets ${time}` } : {}) };
}

/**
 * The selection T3 itself would use for a new thread: the project's or server's configured default,
 * or its configured fallback while that default is at a limit. Undefined when nothing usable is set.
 */
export function defaultSelection(snapshot: Snapshot, projectId: string, now = Date.now()): ModelSelection | undefined {
  const config = snapshot.config;
  const project = snapshot.shell?.projects.find((p) => p.id === projectId);
  if (!config) return undefined;
  const id = ProjectId.make(projectId);
  // Older servers may omit the per-project overrides.
  const settings = config.settings?.projectSettingsOverrides
    ? resolveProjectSettings(config.settings, id, project).settings : undefined;
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection: settings?.defaultModelSelection ?? project?.defaultModelSelection ?? null,
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers: config.providers, now, projectId: id, ...(settings ? { settings } : {}),
  });
  const p = config.providers.find((x) => x.instanceId === selection?.instanceId);
  // A default that is still starting up is kept; one that cannot run here is not a usable default.
  return selection && p && p.enabled && p.installed &&
    (p.availability === undefined || p.availability === "available") &&
    (p.auth.status === "authenticated" || p.auth.status === "unknown")
    ? selection : undefined;
}

/** Fail closed: an availability/auth value Relay has never seen is not usable. */
function usable(p: ServerProvider): boolean {
  return p.enabled && p.installed && (p.availability === undefined || p.availability === "available") &&
    // T3 keeps offering the models for the one failed check after a good one.
    (p.status === "ready" || p.status === "warning" || (p.status === "error" && p.modelsRetained === true)) &&
    (p.auth.status === "authenticated" || p.auth.status === "unknown");
}

function harnesses(
  providers: readonly ServerProvider[], persisted: readonly ModelSelection[], failure: Failure | undefined, now: number,
): Harness[] {
  const shown = providers.filter((p) => p.enabled);
  // A display name that cleans away to nothing falls back to the instance id.
  const baseLabels = shown.map((p) => clean(p.displayName ?? p.instanceId).trim() || String(p.instanceId));
  const assigned = new Set<string>();
  return shown.map((p, i) => {
    const base = baseLabels[i]!;
    let label = baseLabels.filter((l) => l === base).length > 1 ? `${base} (${p.instanceId})` : base;
    // A raw name that already looks suffixed can collide with an assigned label; keep suffixing.
    while (assigned.has(label)) label = `${label} (${p.instanceId})`;
    assigned.add(label);
    const models = usable(p)
      ? [...p.models].sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault)).map((m): ModelSelection =>
          // A persisted selection keeps its model options (effort, speed…) instead of a bare slug.
          persisted.find((s) => s.instanceId === p.instanceId && s.model === m.slug) ??
            { instanceId: p.instanceId, model: m.slug })
      : [];
    const usage = usageText(p);
    return { id: p.instanceId, label, models, ...(usage === undefined ? {} : { usage }), ...limitState(p, failure, now) };
  });
}

function labelFor(providers: readonly ServerProvider[], instanceId: string | undefined): string | undefined {
  if (!instanceId) return undefined;
  const p = providers.find((x) => x.instanceId === instanceId);
  // An unusable display name falls back to the instance id; if that is unusable too, undefined
  // (callers that must name someone use "The agent").
  return clean(p?.displayName ?? instanceId).trim() || clean(instanceId).trim() || undefined;
}

type Item = OrchestrationV2TurnItem;

/**
 * A pending item Relay cannot answer in place (no runtime request carries it), but T3's web
 * client presents all four as prominent (threadFeed.ts itemIsProminent). Surface its text as a
 * system line, and as a view-only card in `requests`, so a waiting turn is never silent.
 */
function actionableParts(item: Item): { label: string; parts: string[] } | undefined {
  const tidy = (xs: Array<string | undefined>): string[] =>
    [...new Set(xs.map((x) => (x ? clean(x).trim() : "")).filter(Boolean))];
  switch (item.type) {
    case "secret_request":
      return item.secretStatus === "pending"
        ? { label: "secret request", parts: tidy([item.label, item.reason, ...(item.fields ?? []).map((f) => f.label)]) }
        : undefined;
    case "link_request":
      return item.linkStatus === "pending"
        ? { label: "link request", parts: tidy([item.label, item.reason, item.url]) }
        : undefined;
    case "feedback_request": {
      if (item.feedbackStatus !== "pending") return undefined;
      const prev = item.preview as typeof item.preview & { text?: unknown };
      const raw: unknown[] = [prev.text, prev.subject, prev.expected, prev.actual, prev.workaround];
      return { label: "feedback request", parts: tidy(raw.filter((x): x is string => typeof x === "string")) };
    }
    case "handoff_request":
      return item.handoffStatus === "pending"
        ? { label: "handoff", parts: tidy([item.label, item.continuationPrompt]) }
        : undefined;
    default:
      return undefined;
  }
}

function line(item: Item, p: OrchestrationV2ThreadProjection, providers: readonly ServerProvider[], now: number): Line | undefined {
  const runLabel = () => labelFor(providers, p.runs.find((r) => r.id === item.runId)?.providerInstanceId);
  const withLabel = (l: Line, label: string | undefined): Line => (label ? { ...l, label } : l);
  const message = (messageId: string, text: string, streaming = false) => {
    const fromMessage = p.messages.find((m) => m.id === messageId)?.text || "";
    // While streaming, the item text is a growing prefix of the message body; showing the
    // empty-item fallback and then the first chunk would shrink the line. Keep the longer.
    if (streaming && fromMessage.length > text.length) return fromMessage;
    return text || fromMessage;
  };
  switch (item.type) {
    case "user_message":
      return { role: "user", text: clean(message(item.messageId, item.text)) };
    case "assistant_message":
      return withLabel({ role: "assistant", text: clean(message(item.messageId, item.text, item.streaming)) }, runLabel());
    case "proposed_plan":
      return { role: "assistant", text: clean(item.markdown), label: "plan" };
    case "todo_list":
      return { role: "tool", label: "todo", text: item.steps.map((s) => `[${s.status === "completed" ? "x" : " "}] ${clean(s.text)}`).join("\n") };
    case "command_execution":
      return { role: "tool", label: item.status, text: `$ ${clean(item.input)}` };
    case "file_change":
      return { role: "tool", label: item.status, text: `edit ${clean(item.fileName)}${item.additions === undefined ? "" : ` +${item.additions}`}${item.deletions === undefined ? "" : ` -${item.deletions}`}` };
    case "file_search": case "web_search":
      return { role: "tool", label: item.status, text: item.type.replace("_", " ") };
    case "dynamic_tool":
      return { role: "tool", label: item.status, text: clean(item.toolName ?? "tool") };
    case "subagent":
      return { role: "tool", label: item.status, text: `subagent: ${clean(item.prompt).split("\n")[0]!.slice(0, 120)}` };
    case "approval_request": {
      // One intent source: the runtime request's kind, as in T3's derivePendingThreadRequests
      // (client-runtime threadRequests.ts sets requestKind from the request). The item's own
      // requestKind is only the fallback when no runtime request is present.
      const kind = p.runtimeRequests.find((r) => r.id === item.requestId)?.kind ?? item.requestKind;
      return { role: "system", label: "approval", text: `${WANTS[kind] ?? "use a tool"}${item.prompt ? ` · ${clean(item.prompt)}` : ""}` };
    }
    case "user_input_request":
      return { role: "system", label: "question", text: item.questions.map((q) => clean(q.question)).join("\n") };
    case "run_interrupt_request": case "run_interrupt_result": case "system_notice":
      return { role: "system", text: clean(item.message) };
    case "error": {
      // A reset in the past is not upcoming; never phrase it as one.
      const at = item.failure.resetAt && Date.parse(item.failure.resetAt) > now
        ? localTime(item.failure.resetAt, now) : undefined;
      const reset = at ? ` Resets ${at}.` : "";
      return { role: "system", label: item.failure.class === "usage_limit" ? "limit" : "error", text: clean(item.failure.message) + reset };
    }
    case "compaction":
      return { role: "system", text: "Context compacted" };
    case "handoff": {
      const from = item.fromProviderInstanceIds.map((id) => labelFor(providers, id)).join(", ") || "?";
      const to = labelFor(providers, item.toProviderInstanceId) ?? "?";
      return { role: "system", label: "handoff", text: `Context handed off ${from} → ${to}${item.toModel ? ` (${clean(item.toModel)})` : ""}` };
    }
    case "notification":
      return { role: "system", text: clean(item.summary) };
    case "secret_request": case "link_request": case "feedback_request": case "handoff_request": {
      const a = actionableParts(item);
      return a ? { role: "system", label: a.label, text: a.parts.join(" · ") || a.label } : undefined;
    }
    default:
      return undefined;
  }
}

/** Messages waiting for their turn, in the order they will run. A held one waits for the next send. */
function queuedLines(p: OrchestrationV2ThreadProjection): Line[] {
  return deriveThreadQueueWorkflowState(p).queuedRuns.map(({ run, text }): Line => (
    { role: "user", label: run.queueHeld ? "on hold" : "queued", text: clean(text) }));
}

function lines(p: OrchestrationV2ThreadProjection, providers: readonly ServerProvider[], now: number): Line[] {
  const visible: readonly OrchestrationV2ProjectedTurnItem[] = p.visibleTurnItems;
  // T3 keeps the messages of undone turns, and of queued ones that never started, but
  // shows neither (shared orchestrationV2Timeline.ts).
  const hidden = new Set<string>();
  const active = new Set<string>();
  for (const r of p.runs) {
    if (r.status === "rolled_back" || r.status === "queued" || (r.status === "cancelled" && r.startedAt === null)) hidden.add(r.id);
    else if (ACTIVE.has(r.status)) active.add(r.id);
  }
  if (!visible.length) {
    return p.messages.filter((m) => m.runId === null || !hidden.has(m.runId)).map((m) => ({ role: m.role, text: clean(m.text) }));
  }
  const out: Line[] = [];
  for (const v of [...visible].sort((a, b) => a.position - b.position)) {
    const item = v.item as Item;
    if (item.type === "user_message" && item.inputIntent === "queued_turn" && item.status === "pending") continue; // see queuedLines
    const l = line(item, p, providers, now);
    if (l && (l.text || l.role === "tool")) out.push(l);
  }
  // A message of the running turn whose item has not arrived yet must not vanish when the first
  // visible item lands. One that has an item is shown by it, or hidden on purpose.
  const placed = new Set<string>();
  for (const item of [...p.turnItems, ...visible.map((v) => v.item as Item)]) {
    if (item.type === "user_message" || item.type === "assistant_message") placed.add(item.messageId);
  }
  for (const m of p.messages) {
    if (m.runId === null || !active.has(m.runId) || placed.has(m.id)) continue;
    const text = clean(m.text);
    if (text) out.push({ role: m.role, text });
  }
  return out;
}

const DECIDABLE: ReadonlySet<OrchestrationV2RuntimeRequest["kind"]> =
  new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission"]);

/** What each approval kind lets the agent do, so a bare file name or command is never shown alone. */
const WANTS: Partial<Record<OrchestrationV2RuntimeRequest["kind"], string>> = {
  command: "run a command", "file-read": "read a file", "file-change": "change a file",
  "mcp-elicitation": "use an MCP tool", permission: "get extra permission",
  auth_refresh: "sign in", dynamic_tool_call: "use a tool", user_input: "answer a question",
};
const PREVIEW_LINES = 12;
const PREVIEW_PATHS = 12;
const PREVIEW_LINE_CHARS = 2000;

type EditItem = Extract<Item, { type: "file_change" }>;
// An edit that has not happened yet is still the pending edit (idle included).
const EDIT_PENDING: ReadonlySet<string> = new Set(["idle", "pending", "running", "waiting"]);

/** Every affected path of one edit: rename sources first, then targets, then fileName; deduped. */
function editPaths(e: EditItem): string[] {
  const out: string[] = [];
  const push = (s: string | undefined) => {
    const v = s ? clean(s) : "";
    if (v && !out.includes(v)) out.push(v);
  };
  for (const ch of e.changes ?? []) { push(ch.oldPath); push(ch.path); }
  push(e.fileName);
  return out;
}

/**
 * The changed lines of one edit. A non-blank diff is the preview; otherwise a replace shows
 * removed lines then added lines, a delete only removed lines, and a body-less edit only its
 * +additions −deletions counts. Blank lines are lines: they count toward the bound.
 */
function editPreviewLines(e: EditItem): string[] {
  if (e.diffStr?.trim()) return clean(e.diffStr).split("\n");
  const src = (s: string | undefined, prefix: string) =>
    s ? clean(s).split("\n").map((l) => `${prefix}${l}`) : [];
  const replaced = [...src(e.oldStr, "- "), ...src(e.newStr, "+ ")];
  if (replaced.length) return replaced;
  const counts = [
    e.additions === undefined ? undefined : `+${e.additions}`,
    e.deletions === undefined ? undefined : `-${e.deletions}`,
  ].filter((x): x is string => x !== undefined);
  return counts.length ? [counts.join(" ")] : [];
}

const cutLine = (l: string) =>
  l.length > PREVIEW_LINE_CHARS ? `${l.slice(0, PREVIEW_LINE_CHARS - 1)}…` : l;

/** Does this prompt name one of these paths, in any wording, case or slash direction? */
function promptNames(prompt: string, paths: readonly string[]): boolean {
  const q = prompt.replaceAll("\\", "/").trim().toLowerCase();
  if (!q) return false;
  return paths.some((raw) => {
    const path = raw.replaceAll("\\", "/").trim().toLowerCase();
    if (!path) return false;
    const base = path.split("/").at(-1);
    return path.endsWith(q) || q.includes(path) ||
      (!!base && q.split(/[^a-z0-9_.\-]+/).includes(base));
  });
}

/**
 * The section showing the edits behind one approval: every affected path (bounded, with the
 * hidden count), then at most PREVIEW_LINES preview lines with the exact hidden-line count.
 */
function editSection(edits: readonly EditItem[]): string[] {
  const paths = [...new Set(edits.flatMap(editPaths))];
  const lines = paths.slice(0, PREVIEW_PATHS);
  if (paths.length > PREVIEW_PATHS) lines.push(`… ${paths.length - PREVIEW_PATHS} more files`);
  let shown = 0;
  let hidden = 0;
  for (const e of edits) {
    for (const l of editPreviewLines(e)) {
      if (shown < PREVIEW_LINES) { lines.push(cutLine(l)); shown += 1; } else hidden += 1;
    }
  }
  if (hidden) lines.push(`… ${hidden} more lines`);
  return lines;
}

interface EditPlan {
  exact: EditItem[];
  pool: EditItem[];
  baseCount: number;
  // How specifically this card claims its pool: run-filtered beats prompt-only beats
  // unfiltered (exact links outrank all, handled separately). A specific card is not made
  // ambiguous by a less specific card whose unfiltered pool merely contains the same edit.
  rank: number;
}

function requests(p: OrchestrationV2ThreadProjection, providers: readonly ServerProvider[]): RequestCard[] {
  // The latest item of the kind T3 describes the request with. An item of another kind is only
  // used to notice that the two disagree.
  const itemOf = (r: OrchestrationV2RuntimeRequest) => {
    const type = r.kind === "user_input" ? "user_input_request" : "approval_request";
    return p.turnItems.findLast((t) => t.type === type && t.requestId === r.id) ??
      p.turnItems.findLast((t) => "requestId" in t && t.requestId === r.id);
  };
  // T3 presents neither of the first two, nor a question whose text has not arrived
  // (derivePendingThreadRequests).
  const pending = p.runtimeRequests.filter((r) => r.status === "pending" && r.kind !== "auth_refresh" &&
    r.kind !== "dynamic_tool_call" && (r.kind !== "user_input" || itemOf(r)?.type === "user_input_request"));
  const candidates = p.turnItems.filter(
    (t): t is EditItem => t.type === "file_change" && EDIT_PENDING.has(t.status),
  );
  // Link an edit to its request through the ids the contract actually provides: the shared node
  // (request nodeId, the approval item's nodeId, or the node's runtimeRequestId), the shared
  // native tool-call ref (runtime nativeRequestRef / approval item nativeItemRef carry the same
  // native id as the tool item), or a parent link to the approval item. In client-runtime terms
  // resolveV2ItemSupport reaches a file_change's request exactly this way, via its node.
  const exactEdits = (r: OrchestrationV2RuntimeRequest, item: Item | undefined): EditItem[] =>
    candidates.filter((e) => {
      if (e.nodeId && (e.nodeId === r.nodeId || (item?.nodeId && e.nodeId === item.nodeId))) return true;
      if (e.nodeId && p.nodes.some((n) => n.id === e.nodeId && n.runtimeRequestId === r.id)) return true;
      const native = e.nativeItemRef?.nativeId;
      if (native && (native === r.nativeRequestRef?.nativeId || native === item?.nativeItemRef?.nativeId)) return true;
      return !!item && !!e.parentItemId && e.parentItemId === item.id;
    });
  const plans: Array<EditPlan | undefined> = pending.map((r) => {
    if (r.kind !== "file-change") return undefined;
    const item = itemOf(r);
    const exact = exactEdits(r, item);
    let runId: string | null | undefined = item?.runId;
    if (runId === undefined) runId = p.nodes.find((n) => n.id === r.nodeId)?.runId || undefined;
    const base = runId === undefined ? candidates : candidates.filter((e) => e.runId === runId);
    const prompt = item?.type === "approval_request" ? clean(item.prompt ?? "") : "";
    const byPrompt = base.filter((e) => promptNames(prompt, editPaths(e)));
    let pool = byPrompt.length ? byPrompt : base;
    let promptFiltered = byPrompt.length > 0;
    if (!pool.length && base !== candidates) {
      pool = candidates.filter((e) => promptNames(prompt, editPaths(e)));
      promptFiltered = pool.length > 0;
    }
    const rank = (runId === undefined ? 0 : 2) + (promptFiltered ? 1 : 0);
    return { exact, pool, baseCount: Math.max(base.length, pool.length), rank };
  });
  // A non-exact pool that another card of equal or greater specificity also claims is ambiguous:
  // showing it there could put one edit's content on another's card. Exact links win; disjoint
  // pools may all be shown; a lone card may show every pool edit (one approval can cover several
  // files).
  const rankOf = (plan: EditPlan) => (plan.exact.length ? 4 : plan.rank);
  const shownFor = plans.map((plan, i): { edits: EditItem[]; ambiguous: boolean } => {
    if (!plan) return { edits: [], ambiguous: false };
    if (plan.exact.length) return { edits: plan.exact, ambiguous: false };
    if (!plan.pool.length) return { edits: [], ambiguous: false };
    const conflict = plans.some((other, j) =>
      j !== i && !!other && rankOf(other) >= rankOf(plan) &&
      (other.exact.length ? other.exact : other.pool).some((e) => plan.pool.includes(e)));
    return conflict ? { edits: [], ambiguous: true } : { edits: plan.pool, ambiguous: false };
  });
  const labelForRun = (runId: string | null | undefined): string => {
    const instanceId = runId ? p.runs.find((run) => run.id === runId)?.providerInstanceId : undefined;
    return labelFor(providers, instanceId ?? p.thread.providerInstanceId) ?? "The agent";
  };
  const ambiguousLine = (count: number) =>
    `${count} change${count === 1 ? " is" : "s are"} waiting; this card could not be matched to its change.`;
  const cards = pending.map((r, i): RequestCard => {
    const item = itemOf(r);
    const label = labelForRun(item?.runId ?? p.nodes.find((n) => n.id === r.nodeId)?.runId);
    // Never offer Allow/Decline for something that is not a decision about the described action:
    // a linked user-input item needs answers, and an approval item whose kind disagrees with the
    // runtime kind describes a different action than the decision would send. The runtime kind
    // (T3's derivePendingThreadRequests source) names the title and gates the preview.
    const mismatch = (item?.type === "user_input_request" && DECIDABLE.has(r.kind)) ||
      (item?.type === "approval_request" && item.requestKind !== r.kind);
    const canDecide = r.responseCapability.type === "live" && DECIDABLE.has(r.kind) && !mismatch;
    const title = r.kind === "user_input"
      ? `${label} asks a question`
      : `${label} wants to ${WANTS[r.kind] ?? "use a tool"}`;
    const detail: string[] = [];
    const plan = plans[i];
    const shown = shownFor[i]!;
    const editLines = (): void => {
      if (!plan) return;
      if (shown.edits.length) {
        detail.push(...editSection(shown.edits));
        const prompt = item?.type === "approval_request" ? clean(item.prompt ?? "") : "";
        if (prompt && !promptNames(prompt, shown.edits.flatMap(editPaths))) detail.push(prompt);
      } else if (shown.ambiguous) {
        detail.push(ambiguousLine(plan.baseCount || plan.pool.length));
      }
    };
    if (item?.type === "approval_request") {
      const prompt = clean(item.prompt ?? "");
      editLines();
      if (!detail.length && prompt) detail.push(prompt);
      else if (shown.ambiguous && prompt && plan && !promptNames(prompt, plan.pool.flatMap(editPaths))) detail.push(prompt);
      if (item.reason) detail.push(clean(item.reason));
    } else if (item?.type === "user_input_request") {
      detail.push(...item.questions.map((q) => `${clean(q.header)}: ${clean(q.question)}`));
    } else {
      editLines();
    }
    detail.push(`${label} · ${p.thread.runtimeMode}`);
    if (r.responseCapability.type === "not_resumable") detail.push(`Can no longer be answered: ${clean(r.responseCapability.reason)}`);
    return { id: r.id, title, detail: detail.join("\n"), canDecide };
  });
  // Pending actionable items carry no runtime request; give each a view-only card (the controller
  // adds "Answer this in the owning T3 client." for canDecide:false) so the wait is discoverable.
  const synthetic: RequestCard[] = [];
  for (const item of p.turnItems) {
    const a = actionableParts(item);
    if (!a) continue;
    const label = labelForRun(item.runId);
    const title = item.type === "secret_request" ? `${label} wants a secret`
      : item.type === "link_request" ? `${label} wants to link an environment`
      : item.type === "feedback_request" ? `${label} wants feedback`
      : `${label} wants to hand off this thread`;
    synthetic.push({
      id: item.id, title,
      detail: [a.parts.join(" · ") || a.label, `${label} · ${p.thread.runtimeMode}`].join("\n"),
      canDecide: false,
    });
  }
  return [...cards, ...synthetic];
}

/** T3's own rule, for the turn that runs now. Slash commands are never steered; the controller sees to that. */
function steerable(p: OrchestrationV2ThreadProjection, run: OrchestrationV2Run | undefined): boolean {
  if (!run) return false;
  const message = p.messages.find((m) => m.id === run.userMessageId);
  return threadCanSteer(p, {
    activeRunId: run.id,
    compactCommandIsActive: !!message && isCompactionCommandMessage(message),
    compactionRunning: p.turnItems.some((t) => t.runId === run.id && t.type === "compaction" && t.status === "running"),
  });
}

function limitedRun(p: OrchestrationV2ThreadProjection | undefined): boolean {
  const last = p?.runs.at(-1);
  return !!last && last.status === "failed" &&
    p!.turnItems.some((t) => t.type === "error" && t.runId === last.id && t.failure.class === "usage_limit");
}

/** T3 starts a fresh server with one empty thread of its own; say so instead of showing it as the user's. */
function threadTitle(t: OrchestrationV2ThreadShell): string {
  const title = clean(t.title) || "untitled";
  return t.createdBy === "system" && t.creationSource === "server" && !t.itemCount && !t.latestUserMessageAt
    ? `${title} (empty, made by T3)` : title;
}

/** In T3's sidebar order, the threads a person opens: not archived, and not a subagent, side chat or workflow step (unless it is open now). */
function listed(threads: readonly OrchestrationV2ThreadShell[], openId: string | undefined) {
  const iso = (at: DateTime.Utc) => DateTime.formatIso(at);
  const order = new Map(sortThreads(threads.map((t) => ({
    id: t.id, createdAt: iso(t.createdAt), updatedAt: iso(t.updatedAt),
    latestUserMessageAt: t.latestUserMessageAt && iso(t.latestUserMessageAt),
    ...(t.latestUserAuthoredMessageAt === undefined ? {}
      : { latestUserAuthoredMessageAt: t.latestUserAuthoredMessageAt && iso(t.latestUserAuthoredMessageAt) }),
  })), "updated_at").map((t, i) => [t.id, i]));
  return threads.filter((t) => t.id === openId || (!t.archivedAt && !t.deletedAt && isListedThreadLineage(t.lineage)))
    .sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

// Every streamed text update describes the whole snapshot again, but the shell reducer keeps the same
// threads array until a thread really changes. So the sorted rows are kept for that array.
const threadRowsCache = new WeakMap<readonly OrchestrationV2ThreadShell[], { openId: string | undefined; rows: readonly Thread[] }>();

function threadRows(threads: readonly OrchestrationV2ThreadShell[], openId: string | undefined): Thread[] {
  let hit = threadRowsCache.get(threads);
  if (!hit || hit.openId !== openId) {
    const rows = listed(threads, openId).map((t) => ({
      id: t.id, projectId: t.projectId, title: threadTitle(t),
      status: t.pendingRuntimeRequest ? `${t.status} · request` : t.status,
    }));
    hit = { openId, rows };
    threadRowsCache.set(threads, hit);
  }
  return hit.rows.map((row) => ({ ...row })); // callers own their rows
}

export function describe(snapshot: Snapshot, now = Date.now()): Data {
  const providers = snapshot.config?.providers ?? [];
  const shell = snapshot.shell;
  const p = snapshot.projection;
  const projects: Project[] = (shell?.projects ?? []).map((x) => ({ id: x.id, title: clean(x.title), path: x.workspaceRoot }));
  const shellThread: OrchestrationV2ThreadShell | undefined = p ? shell?.threads.find((t) => t.id === p.thread.id) : undefined;
  const threads: Thread[] = threadRows(shell?.threads ?? [], p?.thread.id);
  // The open thread is listed even when no shell snapshot has landed (or it omits this thread):
  // synthesize its row from the projection, first, until the shell catches up.
  if (p && !shellThread) {
    const status = p.runs.some((r) => ACTIVE.has(r.status)) ? "running" : "idle";
    const pendingRequest = p.runtimeRequests.some((r) => r.status === "pending");
    threads.unshift({
      id: p.thread.id, projectId: p.thread.projectId, title: clean(p.thread.title) || "untitled",
      status: pendingRequest ? `${status} · request` : status,
    });
  }
  const persisted = [p?.thread.modelSelection, shellThread?.modelSelection].filter((s): s is ModelSelection => !!s);
  // Shell and projection arrive on independent streams and can disagree transiently. T3 derives
  // the active run from the projection runs, never from the shell's activeRunId
  // (client-runtime threadExecution.ts deriveThreadStructureRuntime: latestMatchingRun over the
  // runs), so Relay does the same: the projection's latest activity run, or none.
  const activeId = p?.runs.findLast((r) => ACTIVE.has(r.status))?.id ?? null;
  const recovery = shellThread?.limitRecovery ?? p?.thread.limitRecovery;
  const failed = !activeId && (shellThread
    ? shellThread.status === "failed" && shellThread.lastErrorClass === "usage_limit"
    : limitedRun(p));
  const resetAt = shellThread?.usageLimitResetAt ?? recovery?.resetAt;
  // A limit whose reset time has passed no longer blocks the harness.
  const resetPassed = !!(resetAt && Date.parse(resetAt) <= now);
  // The thread is limited only for the exact selection whose run failed (instance and model):
  // the controller gates sends with the same instance+model comparison, and a T3 limit may
  // cover one model only. The failed run's own selection is the source, not the thread's
  // (possibly since switched) selection.
  const failedSelection: ModelSelection | undefined = !p ? undefined
    : (shellThread?.latestRunId ? p.runs.find((r) => r.id === shellThread.latestRunId)?.modelSelection : undefined) ??
      p.runs.findLast((r) => r.status === "failed" &&
        p.turnItems.some((t) => t.type === "error" && t.runId === r.id && t.failure.class === "usage_limit"))?.modelSelection ??
      currentSelection(p);
  const mergedSelection = shellThread?.modelSelection ?? p?.thread.modelSelection;
  const limited = failed && !resetPassed && !!mergedSelection && !!failedSelection &&
    mergedSelection.instanceId === failedSelection.instanceId && mergedSelection.model === failedSelection.model;
  const failure: Failure | undefined = p && failed && !resetPassed && failedSelection
    ? { instanceId: failedSelection.instanceId, ...(resetAt ? { resetAt } : {}) } : undefined;
  const data: Data = {
    projects, threads, harnesses: harnesses(providers, persisted, failure, now),
    lines: [], requests: [], plan: false, canSteer: false, limited: false,
  };
  if (!p) return data;

  const thread = { ...p.thread, ...(shellThread ? { interactionMode: shellThread.interactionMode, runtimeMode: shellThread.runtimeMode, modelSelection: shellThread.modelSelection } : {}) };
  const active = activeId ? p.runs.find((r) => r.id === activeId) : undefined;

  return {
    ...data,
    threadId: p.thread.id,
    selection: thread.modelSelection,
    lines: [...lines(p, providers, now), ...queuedLines(p)],
    requests: requests(p, providers),
    mode: `${thread.interactionMode} · ${thread.runtimeMode}`,
    plan: thread.interactionMode === "plan",
    ...(activeId ? { activeRunId: activeId } : {}),
    canSteer: !!activeId && steerable(p, active),
    limited,
    ...(p.thread.deletedAt ? { closed: "deleted" as const } : p.thread.archivedAt ? { closed: "archived" as const } : {}),
    // Only a scheduled automatic resume races a manual send; an armed snooze does not. A reset
    // in the past is never presented as upcoming.
    ...(failed && recovery?.autoResume && Date.parse(recovery.resetAt) > now
      ? { recovery: `auto-resume at ${localTime(recovery.resetAt, now) ?? "the next reset"}` } : {}),
  };
}
