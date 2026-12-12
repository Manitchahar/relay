import {
  applyServerProviderCheckStamps,
  applyServerProviderDeltas,
  applyServerSettingsWirePatch,
  applyUsageLimitSourceCheckStamps,
  expandCompactServerConfig,
  expandProviderModelCapabilities,
  worstHostPressureLevel,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellPatch,
  type OrchestrationV2ThreadStreamItem,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@t3tools/contracts";
import {
  applyThreadStreamItem,
  initialThreadStreamState,
  type ThreadStreamState,
} from "@t3tools/client-runtime/state/thread-stream";
import { mergeWithDefaultKeybindings } from "@t3tools/shared/keybindings";

export interface ShellReducerState {
  readonly snapshot: OrchestrationV2ShellSnapshot | undefined;
  readonly synchronized: boolean;
  readonly needsSnapshot: boolean;
}

export const INITIAL_SHELL_STATE: ShellReducerState = {
  snapshot: undefined,
  synchronized: false,
  needsSnapshot: false,
};

function upsertById<T extends { readonly id: unknown }>(
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

function retainRepositoryIdentity(
  previous: OrchestrationProjectShell | undefined,
  next: OrchestrationProjectShell,
): OrchestrationProjectShell {
  if (
    next.repositoryIdentity == null &&
    previous?.repositoryIdentity != null &&
    previous.workspaceRoot === next.workspaceRoot
  ) {
    return { ...next, repositoryIdentity: previous.repositoryIdentity };
  }
  return next;
}

function patchThreadShell(
  existing: OrchestrationV2ThreadShell,
  patch: OrchestrationV2ThreadShellPatch,
): OrchestrationV2ThreadShell {
  let next: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    next ??= { ...existing };
    next[key] = value;
  }
  return next === undefined ? existing : (next as OrchestrationV2ThreadShell);
}

/**
 * Applies a server config stream event to the current `ServerConfig`.
 * Snapshots replace the config cleanly for the active session.
 */
export function applyConfigStreamEvent(
  current: ServerConfig | undefined,
  event: ServerConfigStreamEvent,
): ServerConfig | undefined {
  switch (event.type) {
    case "compactSnapshot": {
      const expanded = expandCompactServerConfig(event.config);
      // As in T3's client, a compact snapshot is an ordinary one once expanded.
      return applyConfigStreamEvent(current, {
        version: 1,
        type: "snapshot",
        config: event.config.keybindingsOverridesOnly === true
          ? { ...expanded, keybindings: mergeWithDefaultKeybindings(expanded.keybindings) }
          : expanded,
      });
    }
    case "snapshot": {
      const themes = current?.environmentThemes;
      const sources = current?.usageLimitSources;
      const pressure =
        current?.hostPressure !== undefined &&
        event.config.environment.capabilities.hostPressure === true
          ? current.hostPressure
          : undefined;
      return {
        ...event.config,
        ...(themes === undefined ? {} : { environmentThemes: themes }),
        ...(sources === undefined ? {} : { usageLimitSources: sources }),
        ...(pressure === undefined ? {} : { hostPressure: pressure }),
      };
    }
    case "keybindingsUpdated": {
      if (current === undefined) return current;
      const keybindings =
        event.payload.overridesOnly === true
          ? mergeWithDefaultKeybindings(event.payload.keybindings)
          : event.payload.keybindings;
      return {
        ...current,
        keybindings,
        issues: event.payload.issues,
      };
    }
    case "providerStatuses": {
      if (current === undefined) return current;
      const providers =
        event.payload.modelCapabilityProfiles === undefined
          ? event.payload.providers
          : expandProviderModelCapabilities(
              event.payload.providers,
              event.payload.modelCapabilityProfiles,
            );
      return { ...current, providers };
    }
    case "providerStatusDeltas": {
      if (current === undefined) return current;
      const incoming =
        event.payload.modelCapabilityProfiles === undefined
          ? event.payload.providers
          : expandProviderModelCapabilities(
              event.payload.providers,
              event.payload.modelCapabilityProfiles,
            );
      return {
        ...current,
        providers: applyServerProviderDeltas(current.providers, incoming),
      };
    }
    case "settingsUpdated":
      return current === undefined ? current : { ...current, settings: event.payload.settings };
    case "settingsPatched":
      return current === undefined
        ? current
        : {
            ...current,
            settings: applyServerSettingsWirePatch(current.settings, event.payload),
          };
    case "environmentThemesUpdated":
      return current === undefined
        ? current
        : { ...current, environmentThemes: event.payload.themes };
    case "usageLimitSourcesUpdated":
      return current === undefined
        ? current
        : {
            ...current,
            usageLimitSources: event.payload.sources.length > 0 ? event.payload.sources : undefined,
          };
    case "hostPressureUpdated": {
      if (current === undefined) return current;
      if (worstHostPressureLevel(event.payload) === "none") {
        if (current.hostPressure === undefined) return current;
        const { hostPressure: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, hostPressure: event.payload };
    }
    case "discoveryUpdated": {
      if (current === undefined) return current;
      const { payload } = event;
      let next: ServerConfig = current;
      if (payload.availableEditors !== undefined) {
        const {
          availableEditors: _editors,
          shellRevealInFileManager: _reveal,
          shellRevealInFileManagerKind: _revealKind,
          ...rest
        } = next;
        next = {
          ...rest,
          availableEditors: payload.availableEditors,
          ...(payload.shellRevealInFileManager === undefined
            ? {}
            : { shellRevealInFileManager: payload.shellRevealInFileManager }),
          ...(payload.shellRevealInFileManagerKind === undefined
            ? {}
            : { shellRevealInFileManagerKind: payload.shellRevealInFileManagerKind }),
        };
      }
      if (payload.remoteOpenTargets !== undefined) {
        next = { ...next, remoteOpenTargets: payload.remoteOpenTargets };
      }
      if (payload.directEndpoints !== undefined) {
        next = { ...next, directEndpoints: payload.directEndpoints };
      }
      return next;
    }
    case "checkStampsUpdated": {
      if (current === undefined) return current;
      let next = current;
      if (event.payload.providers !== undefined && event.payload.providers.length > 0) {
        next = {
          ...next,
          providers: applyServerProviderCheckStamps(next.providers, event.payload.providers),
        };
      }
      if (
        event.payload.usageLimitSources !== undefined &&
        event.payload.usageLimitSources.length > 0 &&
        next.usageLimitSources !== undefined
      ) {
        next = {
          ...next,
          usageLimitSources: applyUsageLimitSourceCheckStamps(
            next.usageLimitSources,
            event.payload.usageLimitSources,
          ),
        };
      }
      return next;
    }
  }
}

/**
 * Applies a shell stream item (authoritative snapshot, enrichment snapshot, or
 * sequence-ordered delta) to the shell reducer state.
 */
export function applyShellStreamItem(
  state: ShellReducerState,
  item: OrchestrationV2ShellStreamItem,
): ShellReducerState {
  if (item.kind === "snapshot-required") {
    return state.needsSnapshot ? state : { ...state, needsSnapshot: true };
  }
  if (item.kind === "synchronized") {
    // A marker brings no data, so it cannot repair a missed change either.
    if (state.snapshot === undefined || state.needsSnapshot) {
      return { ...state, synchronized: false, needsSnapshot: true };
    }
    const snapshot =
      item.throughSequence !== undefined && item.throughSequence > state.snapshot.snapshotSequence
        ? { ...state.snapshot, snapshotSequence: item.throughSequence }
        : state.snapshot;
    return { snapshot, synchronized: true, needsSnapshot: false };
  }
  if (item.kind === "snapshot") {
    if (item.resolvedRepositoryIdentityRoots === undefined) {
      return {
        snapshot: item.snapshot,
        synchronized: state.synchronized,
        needsSnapshot: false,
      };
    }
    if (state.snapshot === undefined) {
      return state;
    }
    const resolvedRoots = new Set(item.resolvedRepositoryIdentityRoots);
    const nextById = new Map(item.snapshot.projects.map((project) => [project.id, project] as const));
    const projects = state.snapshot.projects.map((project) => {
      const candidate = nextById.get(project.id);
      if (candidate === undefined || candidate.workspaceRoot !== project.workspaceRoot) {
        return project;
      }
      if (resolvedRoots.has(project.workspaceRoot) || (project.repositoryIdentity == null && candidate.repositoryIdentity != null)) {
        return { ...project, repositoryIdentity: candidate.repositoryIdentity };
      }
      return project;
    });
    return {
      ...state,
      snapshot: { ...state.snapshot, projects },
    };
  }

  const snapshot = state.snapshot;
  if (snapshot === undefined || item.sequence <= snapshot.snapshotSequence) {
    return state;
  }

  switch (item.kind) {
    case "cursor":
      return { ...state, snapshot: { ...snapshot, snapshotSequence: item.sequence } };
    case "project.updated": {
      const previous = snapshot.projects.find((project) => project.id === item.project.id);
      const project = retainRepositoryIdentity(previous, item.project);
      return {
        ...state,
        snapshot: {
          ...snapshot,
          snapshotSequence: item.sequence,
          projects: upsertById(snapshot.projects, project),
        },
      };
    }
    case "project.removed":
      return {
        ...state,
        snapshot: {
          ...snapshot,
          snapshotSequence: item.sequence,
          projects: snapshot.projects.filter((project) => project.id !== item.projectId),
        },
      };
    case "thread.updated": {
      const without = (threads: OrchestrationV2ShellSnapshot["threads"]) =>
        threads.filter((thread) => thread.id !== item.thread.id);
      return {
        ...state,
        snapshot: {
          ...snapshot,
          snapshotSequence: item.sequence,
          threads:
            item.location === "active"
              ? upsertById(snapshot.threads, item.thread)
              : without(snapshot.threads),
          archivedThreads: without(snapshot.archivedThreads),
        },
      };
    }
    case "thread.patched": {
      if (item.location !== "active") {
        const without = (threads: OrchestrationV2ShellSnapshot["threads"]) =>
          threads.filter((thread) => thread.id !== item.threadId);
        return {
          ...state,
          snapshot: {
            ...snapshot,
            snapshotSequence: item.sequence,
            threads: without(snapshot.threads),
            archivedThreads: without(snapshot.archivedThreads),
          },
        };
      }
      const existing = snapshot.threads.find((thread) => thread.id === item.threadId);
      if (existing === undefined) {
        return { ...state, needsSnapshot: true };
      }
      return {
        ...state,
        snapshot: {
          ...snapshot,
          snapshotSequence: item.sequence,
          threads: upsertById(snapshot.threads, patchThreadShell(existing, item.patch)),
          archivedThreads: snapshot.archivedThreads.filter((thread) => thread.id !== item.threadId),
        },
      };
    }
    case "thread.removed":
      return {
        ...state,
        snapshot: {
          ...snapshot,
          snapshotSequence: item.sequence,
          threads: snapshot.threads.filter((thread) => thread.id !== item.threadId),
          archivedThreads: snapshot.archivedThreads.filter((thread) => thread.id !== item.threadId),
        },
      };
  }
}

export { initialThreadStreamState, type ThreadStreamState };

/**
 * Applies a thread stream item using the upstream thread-stream reducer and reports
 * when a text-delta could not be applied (e.g. gap or offset mismatch) so the caller
 * can request a fresh thread snapshot.
 */
export function reduceThreadStreamItem(
  state: ThreadStreamState,
  item: OrchestrationV2ThreadStreamItem,
): { readonly state: ThreadStreamState; readonly needsResync: boolean } {
  const next = applyThreadStreamItem(state, item);
  const needsResync =
    item.kind === "text-delta" && item.sequence > state.sequence && next === state;
  return { state: next, needsResync };
}
