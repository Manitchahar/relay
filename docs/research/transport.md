# T3 Code Client-Runtime TS Reuse Recipe for a Node CLI Terminal

> For the local terminal start with the [verified session factory](native.md). This document maps the more extensive multi-environment integration for a later phase.

- **Upstream revision inspected**: `4a68c841` (`package.json` manifests `0.1.14`, runtime `0.1.15`), Effect `4.2.0`, Node engine `26.14.0`.
- **Current Python baseline**: `relay/t3.py` (`T3Client`) and `tests/test_t3.py`, since deleted.
- **Goal**: Replace custom JSON-frame WebSocket plumbing with direct TypeScript reuse of `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` from a Node CLI/TUI process.

---

## 1. Architecture & Reuse Boundary

`@t3tools/client-runtime` (`packages/client-runtime/src/`) is a UI-framework-agnostic Effect (`4.2.0`) + `effect/reactivity` (`Atom`) engine shared by `apps/web`, `apps/mobile`, and `apps/mobile-nitro`.

### Why use `Connection.layerWithOptions` (not raw `RpcSession`)
- `packages/client-runtime/package.json` has **no root export**. Subpaths are strict boundaries (`packages/client-runtime/README.md`).
- `@t3tools/client-runtime/rpc` (`src/rpc/index.ts`) exports `client.ts`, `http.ts`, `type WsRpcProtocolClient`, `type RpcSession`, and `BackgroundActivity` — it **does not** export `RpcSessionFactory` (`src/rpc/session.ts`) or `makeWsRpcProtocolClient` (`src/rpc/protocol.ts`).
- `Connection.layerWithOptions(options)` (`@t3tools/client-runtime/connection` -> `src/connection/layer.ts`) is the intended composition root. It wires:
  - `RemoteEnvironmentAuthorization` (`src/authorization/service.ts`)
  - `RpcSession.RpcSessionFactory` (`src/rpc/session.ts`)
  - `ConnectionResolver` (`src/connection/resolver.ts`)
  - `ConnectionDriver` (`src/connection/driver.ts`)
  - `EnvironmentRegistry` (`src/connection/registry.ts`, which spawns per-environment `EnvironmentSupervisor` fibers)
  - `RelayEnvironmentDiscovery` (`src/relay/discovery.ts`) and `ConnectionOnboarding` (`src/connection/onboarding.ts`)

Every RPC helper in `@t3tools/client-runtime/rpc` (`request`, `requestGuarded`, `runStream`, `subscribe`) expects `EnvironmentSupervisor.EnvironmentSupervisor` in its Effect context, which `EnvironmentRegistry.run(environmentId, effect)` / `followStreamInEnvironment(environmentId, stream)` provides.

---

## 2. Exact Package & Subpath Import Map

All three upstream packages set `"type": "module"` and point `"exports"` directly at `./src/*.ts` files (with explicit `.ts` relative specifiers internally).

| Package / Subpath | Upstream Source | Key Exports to Reuse |
| --- | --- | --- |
| `@t3tools/contracts` | `packages/contracts/src/index.ts` | `WS_METHODS`, `ORCHESTRATION_V2_WS_METHODS`, `ORCHESTRATION_PROTOCOL_VERSION` (`2`), `ORCHESTRATION_PROTOCOL_QUERY_PARAM`, `CLIENT_CAPABILITIES_QUERY_PARAM`, `EnvironmentId`, `ThreadId`, `ProjectId`, `CommandId`, `MessageId`, `AuthStandardClientScopes`, `AuthOrchestrationReadScope`, `AuthOrchestrationOperateScope`, `clientRpcRequiredScopes`, `EnvironmentHttpApi` |
| `@t3tools/client-runtime/connection` | `packages/client-runtime/src/connection/index.ts` | `Connection` (`layer`, `layerWithOptions`), `EnvironmentRegistry` (`EnvironmentRegistry`, `EnvironmentNotRegisteredError`), `EnvironmentSupervisor`, `Connectivity`, `Wakeups`, `CredentialStore`, `ProfileStore`, `PrimaryConnectionTarget`, `PrimaryConnectionRegistration`, `BearerConnectionTarget`, `BearerConnectionRegistration`, `BearerConnectionProfile`, `BearerConnectionCredential`, `ConnectionTransientError`, `ConnectionBlockedError`, `orchestrationProtocolCompatibilityError` |
| `@t3tools/client-runtime/rpc` | `packages/client-runtime/src/rpc/index.ts` | `request`, `requestGuarded`, `runStream`, `runStreamGuarded`, `subscribe`, `subscribeDynamicWithInput`, `currentSession`, `getInitialServerConfig`, `RpcPermissionGuard`, `EnvironmentRpcUnavailableError`, `isRpcClientError`, `isLostTransportCause`, `isAuthorizationFailure`, `layerRemoteHttpClient`, `makeEnvironmentHttpApiGroupClient`, `makeEnvironmentHttpApiUrlBuilder`, `executeEnvironmentHttpRequest`, `type WsRpcProtocolClient`, `type RpcSession` |
| `@t3tools/client-runtime/platform` | `packages/client-runtime/src/platform/index.ts` | `ClientCapabilities` (`CloudSession`, `RelayDeviceIdentity`, `AnalyticsDevice`, `ClientPresentation`, `PrimaryEnvironmentAuth`, `SshEnvironmentGateway`), `Persistence` (`ConnectionTargetStore`, `ConnectionRegistrationStore`, `EnvironmentCacheStore`, `EnvironmentOwnedDataCleanup`), `PlatformConnectionSource` |
| `@t3tools/client-runtime/authorization` | `packages/client-runtime/src/authorization/index.ts` | `RemoteEnvironmentAuthorization`, `TokenStore` (`RemoteDpopAccessTokenStore`), `bootstrapRemoteBearerSession`, `issueRemoteWebSocketTicket`, `resolveRemoteWebSocketConnectionUrl`, `resolveDirectBearerWebSocketConnection` |
| `@t3tools/client-runtime/relay` | `packages/client-runtime/src/relay/index.ts` | `ManagedRelay` (`ManagedRelayClient`, `ManagedRelayDpopSigner`) |
| `@t3tools/client-runtime/environment` | `packages/client-runtime/src/environment/index.ts` | `fetchRemoteEnvironmentDescriptor`, `environmentEndpointUrl` |
| `@t3tools/client-runtime/state/shell` | `packages/client-runtime/src/state/shell.ts` | `makeEnvironmentShellState`, `createEnvironmentShellAtoms`, `ShellSnapshotLoader`, `EMPTY_SHELL_STATE`, `type EnvironmentShellState` |
| `@t3tools/client-runtime/state/threads` | `packages/client-runtime/src/state/threads.ts` | `makeEnvironmentThreadState`, `createEnvironmentThreadStateAtoms`, `BoundedThreadSnapshotLoader`, `ThreadSnapshotLoader`, `ThreadHistoryController`, `type EnvironmentThreadState` |
| `@t3tools/client-runtime/state/server` | `packages/client-runtime/src/state/server.ts` | `makeEnvironmentServerConfigState`, `createServerEnvironmentAtoms`, `type ServerConfigSubscriptionOptions` |
| `@t3tools/client-runtime/state/runtime` | `packages/client-runtime/src/state/runtime.ts` | `followStreamInEnvironment`, `runStreamInEnvironment` |
| `@t3tools/client-runtime/errors` | `packages/client-runtime/src/errors/index.ts` | `errorDisplayMessage`, `markedTextEnglish`, `mFallback` |

**Packaging / Transpilation Gotcha**:
- Importing `@t3tools/client-runtime` from raw `.ts` requires either a bundler (`esbuild`/`tsdown`/`vite-plus`) or Node TS execution with `allowImportingTsExtensions: true` and resolution of workspace packages (`@t3tools/contracts`, `@t3tools/shared`, etc.).
- `@t3tools/client-runtime` depends on `gt-i18n` (`msg`, `mFallback`). In Node without React, `errors/translatable.ts` uses `mFallback` cleanly and has zero DOM/React dependencies.
- All modules under `rpc/`, `connection/`, `authorization/`, `platform/`, `state/shell.ts`, `state/threads.ts`, and `state/server.ts` were verified free of `window`, `localStorage`, `indexedDB`, `navigator`, and `document` globals. (Browser-specific code lives in `apps/web/src/connection/platform.ts`, not in `packages/client-runtime`.)

---

## 3. Missing Host Adapters (Node CLI vs. Web / Mobile)

Upstream provides platform layers for Web (`apps/web/src/connection/platform.ts`), Expo (`apps/mobile/src/connection/platform.ts`), and Nitro (`apps/mobile-nitro/src/connection/platform.ts`), **but no Node CLI platform layer exists**. Even `apps/server/src/cli/runningServer.ts` only builds `HttpApiClient.make(EnvironmentHttpApi)` for one-off HTTP calls rather than reusing `client-runtime`.

To satisfy `Connection.layerWithOptions(...)` + `ShellSnapshotLoader.layer` + `BoundedThreadSnapshotLoader.layer` + `ThreadHistoryController.layer`, a Node CLI host must provide the following Effect services:

| Service | Package / Module | Required in Local Node CLI? | Node CLI Implementation Strategy |
| --- | --- | --- | --- |
| `Socket.WebSocketConstructor` | `effect/socket/Socket` | **Yes** | `Socket.layerWebSocketConstructorGlobal` (Node 22+/26 built-in `WebSocket`) if using `wsTicket` (default), OR `NodeSocket.layerWebSocketConstructor` from `@effect/platform-node` (uses `ws`) if enabling `directWebSocketHeaders: true`. |
| `HttpClient.HttpClient` | `effect/http` | **Yes** | `layerRemoteHttpClient(fetchNoProxy)` from `@t3tools/client-runtime/rpc` (see Windows loopback proxy note below). |
| `PlatformConnectionSource` | `@t3tools/client-runtime/platform` | **Yes** | Emit `PrimaryConnectionRegistration` (for `PRIMARY_LOCAL_ENVIRONMENT_ID` or descriptor's `environmentId`) or `BearerConnectionRegistration` on startup. |
| `ClientCapabilities.PrimaryEnvironmentAuth` | `@t3tools/client-runtime/platform` | **Yes** | Return `{ bearerToken: Effect.succeedSome(token) }` (issued via `t3 auth session issue`). |
| `ClientCapabilities.ClientPresentation` | `@t3tools/client-runtime/platform` | **Yes** | `{ metadata: { label: "relay-cli", deviceType: "desktop", os: process.platform } }`. |
| `ClientCapabilities.CloudSession` | `@t3tools/client-runtime/platform` | Stub | `{ identity: Effect.succeedNone, clerkToken: Effect.fail(ConnectionBlockedError("authentication")) }`. |
| `ClientCapabilities.RelayDeviceIdentity` | `@t3tools/client-runtime/platform` | Stub | `{ deviceId: Effect.succeedNone }`. |
| `ClientCapabilities.SshEnvironmentGateway` | `@t3tools/client-runtime/platform` | Stub | Fail `provision`/`prepare` with `ConnectionBlockedError({ reason: "unsupported", ... })`; `disconnect: () => Effect.void`. |
| `Connectivity.Connectivity` | `@t3tools/client-runtime/connection` | **Yes** | `{ status: Effect.succeed("online"), changes: Stream.empty }` (Node has no `navigator.onLine`). |
| `ConnectionWakeups.ConnectionWakeups` | `@t3tools/client-runtime/connection` | **Yes** | `{ changes: Stream.empty }` (or emit `"network-changed"` / `"credentials-changed"` on user/signal triggers). |
| `Persistence.ConnectionTargetStore` & `ConnectionRegistrationStore` | `@t3tools/client-runtime/platform` | **Yes** | In-memory `Layer.sync` store (for ephemeral CLI sessions) or JSON file under `~/.relay/`. |
| `Persistence.EnvironmentCacheStore` | `@t3tools/client-runtime/platform` | **Yes** | In-memory `Map` or JSON/SQLite cache; returning `Option.none()` on `load*` disables disk caching cleanly. |
| `ConnectionCredentialStore` | `@t3tools/client-runtime/connection` | **Yes** | Built-in `CredentialStore.layerMemory()`! |
| `ConnectionProfileStore` | `@t3tools/client-runtime/connection` | **Yes** | Simple `Map`-backed `ProfileStore.make(...)`. |
| `TokenStore.RemoteDpopAccessTokenStore` | `@t3tools/client-runtime/authorization` | Stub | `get: () => Effect.succeedNone`, `put: () => Effect.void`, `remove: () => Effect.void`. |
| `ManagedRelay.ManagedRelayClient` & `ManagedRelayDpopSigner` | `@t3tools/client-runtime/relay` | **Required by DI** | `Connection.layer` builds `RelayEnvironmentDiscovery.layer` and `RemoteEnvironmentAuthorization`, which `yield*` both services. Stub them if not using T3 Connect cloud relay (`listEnvironments: () => Effect.succeed([])`, `createProof: () => Effect.fail(...)`). |

> **Important DI gotcha**: `Connection.layerWithOptions` runs `adoptDiscoveredEnvironments()` on startup, which subscribes to `RelayEnvironmentDiscovery.state` and calls `discovery.refresh` after 10s (`platformApplied` timeout) if `PlatformConnectionSource` hasn't emitted yet. Stubbing `ManagedRelayClient.listEnvironments` to `Effect.succeed([])` prevents background noise and errors when offline/local-only.

---

## 4. Discovery, Auth Handshake & Minimal Scopes

### 4.1 Local Server Discovery (`server-runtime.json`)
Matches `apps/server/src/serverRuntimeState.ts` (`PersistedServerRuntimeState`) and `relay/t3.py`:
- Path: `<baseDir>/userdata/server-runtime.json` (where default `baseDir` is `~/.t3` or `T3CODE_HOME` / `--base-dir`).
- Schema (`version: 1`):
  ```ts
  {
    version: 1,
    pid: number,
    host?: string,
    privateNetworkOnly?: boolean,
    port: number,
    origin: string,
    serverVersion: string,
    managedPolicy?: ...
  }
  ```
- **Liveness guard** (`readLiveServerRuntimeState` in `serverRuntimeState.ts`): Always verify `isProcessAlive(pid)` via `process.kill(pid, 0)` (treating `EPERM` as alive) before trusting `port`/`origin`, because a crashed server leaves `server-runtime.json` behind and another process may claim the port.

### 4.2 Token Issuance & WebSocket Auth Flow
1. **Issue short-lived scoped bearer token** via T3 CLI (`apps/server/src/cli/auth.ts`):
   ```bash
   t3 auth session issue --base-dir <baseDir> --token-only --ttl 12h --label relay --scope orchestration:read --scope orchestration:operate
   ```
   *(If connecting with a pairing token instead of local CLI, use `bootstrapRemoteBearerSession({ httpBaseUrl, credential, scopes, clientMetadata })` against `POST /oauth/token`.)*
2. **WebSocket upgrade auth** (`RemoteEnvironmentAuthorization.authorizeBearer` in `src/authorization/service.ts` + `apps/server/src/ws.ts:4735`):
   - **Default (`directWebSocketHeaders: false`)**: Calls `POST /api/auth/websocket-ticket/rpc` (`Authorization: Bearer <token>`, falling back to `/api/auth/websocket-ticket` on `404` via `issueWebSocketTicketWithFallback`) to mint a one-use `wsTicket`, then appends `?wsTicket=<ticket>` to `ws://<host>:<port>/ws`. Works with standard `globalThis.WebSocket`.
   - **Header mode (`directWebSocketHeaders: true`)**: Calls `resolveDirectBearerWebSocketConnection` and passes `socketHeaders: { authorization: "Bearer <token>" }` directly on the WS upgrade (no extra HTTP round-trip per reconnect). **Only enable** when `Socket.WebSocketConstructor` accepts `{ headers }` (e.g. `@effect/platform-node`'s `ws`-backed constructor).

### 4.3 Minimal Scopes (`packages/contracts/src/auth.ts` & `clientRpcPermissions.ts`)
`apps/server/src/ws.ts` enforces `RpcScopeAuthorization` per RPC method and checks `permissions` (`AuthGrantScope`).

- **Read-only (`list`, `projects`, `threads`, `snapshot`, `diff`, `search`)**:
  - `["orchestration:read"]`
- **Core interactive parity (matches `relay/t3.py` `SCOPES` + `mcpClientScopes("auto")`)**:
  - `["orchestration:read", "orchestration:operate"]`
  - Covers `server.getConfig`, `server.probe`, `orchestration.subscribeShell`, `orchestration.subscribeThread`, `orchestration.getThreadProjection`, `orchestration.dispatchCommand` (`thread.create`, `message.dispatch`, `run.interrupt`, `runtime-request.respond`, `thread.delete`, `thread.archive`, `checkpoint.rollback`), `orchestration.launchThread`, `orchestration.forceStopThread`, HTTP `/api/orchestration/*`.
- **Extended TUI parity scopes** (add only as features are enabled; enforced by `CLIENT_GUARDED_RPC_SCOPES` & `clientRpcRequiredScopes(method, input)` in `packages/contracts/src/clientRpcPermissions.ts`):
  - File mentions / `@` search / browse: `filesystem:read` (write: `filesystem:write`)
  - Embedded PTY (`/term`): `terminal:read`, `terminal:operate` (also required by `workspace.approveLayoutCommands` & `workflows.saveDefinition`)
  - Git / PRs / Worktrees: `source-control:write` (note: `git.runStackedAction` with `create_pr`/`commit_push_pr` also requires `orchestration:read`; `git.preparePullRequestThread` in `worktree` mode also requires `orchestration:operate`)
  - Settings / Providers / Updates: `settings:write`, `providers:manage`, `environment:maintain`
  - Diagnostics / Telemetry: `diagnostics:read`
  - Peer links / Guest shares: `access:read`, `access:write` (note `guestShareCreate` requires `[access:write, orchestration:read]`)
  - `AuthStandardClientScopes` bundles all non-relay-config scopes; avoid requesting it for minimal CLI clients.

---

## 5. RPC Transport, Protocol Negotiation, Errors & Reconnects

### 5.1 Wire Handshake & Framing (`rpc/session.ts`, `compatibility.ts`, `socketFrameParts.ts`)
`ConnectionResolver` + `RpcSessionFactory` automatically append required query parameters to `/ws`:
- `orchestrationProtocol=2` (`ORCHESTRATION_PROTOCOL_QUERY_PARAM`, `ORCHESTRATION_PROTOCOL_VERSION = 2`)
- `clientCapabilities=settingsSecretReferences,httpUsageLimitSources` (`CLIENT_CAPABILITIES_QUERY_PARAM`)
- `frameParts=1` (`SOCKET_FRAME_PARTS_QUERY_PARAM`)
- `ackWindow=4` (`SOCKET_ACK_WINDOW_QUERY_PARAM`, `DEFAULT_SOCKET_ACK_WINDOW = 4`)

Key behaviors handled automatically by `RpcSession` (`src/rpc/session.ts`):
- **Chunked Large Frames**: `joinSocketFrameParts` reassembles `\u001e` (`PART_PREFIX`)-prefixed UTF-8 frame parts (`48 KiB` chunks) and emits a synthetic `{"_tag":"Pong"}` per intermediate part so liveness timers do not expire during large snapshots.
- **Windowed ACKs**: `SOCKET_BYTE_WINDOWED_STREAMS` (`terminal.attach`, `terminal.observe`) stay 1-for-1 ACKed; all other streams batch `Ack` frames every `effectiveAckWindow` (up to `4`) chunks.
- **Idle-only Client Pings**: `withIdleOnlyClientPings` disables `RpcClient.makeProtocolSocket`'s built-in ping timer (`Duration.infinity`) and sends `{"_tag":"Ping"}` after `pingInterval` (default `5s`, `10s` in web/mobile) of inbound silence, failing the socket if no frame arrives within `PING_TIMEOUT` (`15s`).

### 5.2 Error Classification & Reconnect Lifecycle
- **Protocol `426` Mismatch**: Server returns HTTP `426` (`orchestration_protocol_incompatible`) if `orchestrationProtocol !== "2"`. `ConnectionResolver` checks `orchestrationProtocolCompatibilityError(descriptor)` from `/.well-known/t3/environment` *before* opening `/ws`, producing `ConnectionBlockedError({ reason: "unsupported", serverUpdateRequired? })` — supervisor stops retrying instead of spinning.
- **Auth / Permission Errors**:
  - `EnvironmentAuthorizationError` (missing scope or revoked session) -> `ConnectionBlockedError({ reason: "permission" })` or `isAuthorizationFailure(cause)`.
  - `isHostCredentialRefusal(error)` identifies `hop: "server"` + `"authentication" | "permission"` (excluding `clock_skew`) so the client knows to re-issue/re-pair credentials.
- **Transient Disconnects & Backoff (`EnvironmentSupervisor`, `src/connection/supervisor.ts`)**:
  - Phases: `"available" -> "connecting" ("preparing" | "opening" | "synchronizing") -> "connected" | "backoff" | "offline" | "blocked"`.
  - Exponential jittered backoff from `RETRY_BASE_DELAY_MS` (`1_000 ms`) up to `RETRY_MAX_DELAY_MS` (`300_000 ms`), resetting if the previous session stayed healthy `>= 30_000 ms` (`BACKOFF_RESET_AFTER_MS`). Rapid drop after establish uses `SESSION_LOSS_RETRY_DELAY_MS` (`250 ms`).
  - Timeouts: `CONNECTION_ESTABLISHMENT_TIMEOUT = 15s`, `synchronizationTimeout = 75s`.
- **In-flight Mutation Safety (`isLostTransportCause`)**:
  - If the socket drops before a command (`orchestration.dispatchCommand`) receives its `Exit`, `isLostTransportCause(cause)` is `true` — the server may or may not have applied the command (`commandId` idempotency / shell `commandHistoryInvalidated` check applies before retrying).
- **Durable Subscriptions (`subscribe` / `subscribeDynamicWithInput`)**:
  - Automatically switches streams via `Stream.switchMap` whenever `supervisor.session` changes, retrying expected failures (`retryExpectedFailureAfter: "250 millis"`) without dropping downstream UI state.

---

## 6. Read APIs, Subscriptions & Reconciliation

### 6.1 Calling Unary RPCs & Commands
From `@t3tools/client-runtime/rpc`, executed inside `registry.run(environmentId, ...)`:
```ts
// Catalog (replaces T3Client.catalog())
const config = yield* request(WS_METHODS.serverGetConfig, {});

// Dispatch command (thread.create, message.dispatch, run.interrupt, runtime-request.respond, thread.delete)
const { sequence } = yield* request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  commandId: CommandId.make(`relay-${crypto.randomUUID()}`),
  type: "message.dispatch",
  threadId,
  messageId: MessageId.make(crypto.randomUUID()),
  text,
  attachments: [],
  createdBy: "user",
  creationSource: "web",
  modelSelection: { instanceId: provider, model },
  dispatchMode: { type: "start_immediately" },
  deliveryIntent: "auto",
});
```
*(Or use `requestGuarded` when invoking client-guarded tags in `ClientGuardedRpcTag` like `terminal.*`, `filesystem.*`, `vcs.*`, `forceStopThread` — provide `RpcPermissionGuard` or let `request` handle unguarded `orchestration.*` / `server.*` methods.)*

### 6.2 Shell Sync & Reconciliation (`@t3tools/client-runtime/state/shell`)
`makeEnvironmentShellState()` (or `createEnvironmentShellAtoms(runtime)`) replaces `T3Client._shell()` (`first("orchestration.subscribeShell", ...)`):
- **Wire Optimization**: `WsRpcClientGroup` (`src/rpc/clientGroup.ts`) wraps `orchestration.subscribeShell` with `ThreadShellReusingUnchanged` (caches last 64 decoded `OrchestrationV2ThreadShell`s by `wire` equality).
- **Pipelined HTTP + WS Handshake**:
  1. On `openingSession`, `ShellSnapshotLoader` (`GET /api/orchestration/shell?compactShell=1&compactIds=1&resumeFrom=<seq>`) runs concurrently with `orchestration.subscribeShell({ afterSequence, ... })`.
  2. Socket events are buffered behind `initialConfig` verification (`environmentId` + `omitIdleSubagents` / `omitOlderSettled` flags) so mismatched environments or flag differences never corrupt local state.
  3. If HTTP returns `OrchestrationV2ShellResumable`, the socket replays deltas from `snapshotSequence`; if `snapshot-required` arrives or `applyShellStreamEventsWithStatus` hits `missingPatchTarget`, it clears `origin` and requests a fresh full snapshot.
  4. `SHELL_SYNC_COMPLETION_TIMEOUT` watchdog recovers stalled syncs cleanly.
- **Consuming without React**:
  ```ts
  // Inside registry.run(environmentId, ...) in a Scope:
  const shellRef = yield* makeEnvironmentShellState();
  // Read anytime or subscribe to Stream:
  const shellState = yield* SubscriptionRef.get(shellRef);
  ```
  Or instantiate `AtomRegistry.make()` (`effect/reactivity`) and read `createEnvironmentShellAtoms(runtime).stateValueAtom(environmentId)` via `atomRegistry.subscribe(...)` — `Atom` in `effect/reactivity` does **not** require React.

### 6.3 Thread Projection, Streaming & History (`@t3tools/client-runtime/state/threads`)
`makeEnvironmentThreadState(threadId, resumeCache)` replaces `T3Client.snapshot(threadId)`:
- **Initial Load**:
  - When `config.threadSnapshotPagination === true` and HTTP `ThreadHistoryController` is provided, cold open can skip HTTP and take the bounded socket snapshot directly; otherwise `BoundedThreadSnapshotLoader` fetches `GET /api/orchestration/threads/:threadId/bounded?compactTurnItems=1&dedupeBodies=1&compactIds=1&compactItemBodies=1&pruneOffWindowMessages=1&deferWork=1&deferTurns=1` (returning `"present" | "missing" | "unavailable"` — a `404` marks `"deleted"` and retries with backoff if waiting for creation).
- **Delta Catch-up & Text-Delta Resync**:
  - Tracks `lastSequence`; on reconnect subscribes to `orchestration.subscribeThread({ threadId, afterSequence })`.
  - Applies `event` and `text-delta` items atomically via `applyOrchestrationV2ProjectionEvent` and `applyOrchestrationV2ThreadTextDelta`.
  - If a `text-delta` offset/target mismatches local state, it increments `deltaResyncs`, sets `forceSnapshot = true`, and re-requests a fresh snapshot (falling back to full thread events after `MAX_TEXT_DELTA_RESYNCS = 2`).
- **Pending Work & History Read APIs**:
  - `ThreadHistoryController.loadEarlier(environmentId, threadId, throughEntryId, workAnchorId, range)` paginates `/api/orchestration/threads/:threadId/history` (`fetchEnvironmentThreadHistoryPage`) and expands deferred turns/work folds.
  - `ThreadHistoryController.reconcilePendingWork` queries settled turn items after reconnect/interrupt so stale `"running"` rows never stick.
  - Full transcript export: `fetchEnvironmentThreadTranscript` (`GET /api/orchestration/threads/:threadId/transcript`, `60_000 ms` timeout).

### 6.4 Server Config & Provider Catalog (`@t3tools/client-runtime/state/server`)
`makeEnvironmentServerConfigState()` (or `createServerEnvironmentAtoms(runtime)`):
- Consumes `session.subscribeServerConfig` (which uses `RpcSession`'s `serverConfigReplayEvents` cache + `expandServerConfigStreamEvent` + `applyServerProviderDeltas`).
- Automatically falls back to a full non-delta `subscribeServerConfig` stream on the same socket if a `providerStatusDeltas` patch lacks a baseline entry.

---

## 7. Windows & Node CLI Gotchas

1. **Loopback Normalization & Proxy Bypass**:
   - `server-runtime.json` may record `host: "0.0.0.0"`, `"::"`, `"localhost"`, or `"::1"`. Map wildcard hosts to `"127.0.0.1"` / `"[::1]"` (matching `apps/server/src/serverRuntimeState.ts` `runtimeOriginForConfig` and `relay/t3.py` `_runtime()`).
   - Never forward loopback HTTP/WS traffic through `HTTP_PROXY` / `HTTPS_PROXY`. If Node's `fetch` uses a proxy agent in the environment, supply a loopback-direct `fetch` wrapper to `layerRemoteHttpClient(fetchFn)`.
2. **Spawning `t3` on Windows (`t3.exe` vs `t3.cmd`)**:
   - Locate executable via `process.env.T3CODE_CLI_PATH`, explicit `--t3-exe`, or `PATH` (default desktop install path observed in `tests/test_t3.py`: `Path.home() / ".t3" / "runtime" / "versions" / "0.1.15" / "t3.exe"`).
   - Pass `windowsHide: true` to `node:child_process.execFile` (Node equivalent of `subprocess.CREATE_NO_WINDOW`) so TUI/background spawns do not flash a console window.
   - `.exe` binaries run directly via `execFile(exe, args, { windowsHide: true })` without `shell: true`. If the resolved binary is a `.cmd` npm shim (`t3.cmd`), `execFile` on Windows fails with `EINVAL` unless invoked via `cmd.exe /d /s /c` (with `apps/server/src/cli/invocation.ts`-style quoting) or resolving the underlying `.exe`/node entrypoint.
3. **WebSocket Constructor & `directWebSocketHeaders`**:
   - Node's built-in `globalThis.WebSocket` (Undici) ignores non-standard `{ headers }` options in the constructor. Leave `directWebSocketHeaders` `false` (default) when using `Socket.layerWebSocketConstructorGlobal` so `wsTicket` handles auth. Only enable `directWebSocketHeaders: true` when providing `NodeSocket.layerWebSocketConstructor` (`@effect/platform-node`, backed by `ws`).
4. **Windows `process.kill(pid, 0)` Liveness**:
   - `isProcessAlive(pid)` in `apps/server/src/serverRuntimeState.ts` catches errors and treats `error.code === "EPERM"` as alive; reuse this exact check when reading `server-runtime.json`.
5. **No Browser Lifecycle / Network Events**:
   - `Connectivity` must default to `"online"` (not `"unknown"` or browser `navigator.onLine`); `Wakeups` should stay `Stream.empty` unless hooked to terminal focus/resume events or manual `/reconnect` (`registry.retryNow(environmentId)`).
6. **File-backed vs. Ephemeral Persistence**:
   - Do not persist bearer tokens to disk unless encrypted/user-scoped; `CredentialStore.layerMemory()` + in-memory `ConnectionTargetStore` mirrors `relay/t3.py`'s ephemeral credential posture.

---

## 8. Implementation Recipe & Test Plan

### 8.1 Minimal TS Implementation Recipe (`Node` CLI)
1. **Create `src/t3/platform.ts`** (Node host adapters):
   - Discover `server-runtime.json`, check `isProcessAlive(pid)`, normalize loopback `httpBaseUrl` / `wsBaseUrl`.
   - Spawn `t3 auth session issue --base-dir <dir> --token-only --ttl 12h --label relay --scope orchestration:read --scope orchestration:operate` (`windowsHide: true`).
   - Fetch `/.well-known/t3/environment` via `fetchRemoteEnvironmentDescriptor` to get the exact `environmentId` (or use `PRIMARY_LOCAL_ENVIRONMENT_ID` for `PrimaryConnectionTarget`).
   - Build `layerNodeClientPlatform`:
     - `Socket.layerWebSocketConstructorGlobal` (or `NodeSocket.layerWebSocketConstructor`)
     - `layerRemoteHttpClient(globalThis.fetch)`
     - `Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.empty })`
     - `Wakeups.layer({ changes: Stream.empty })`
     - `PlatformConnectionSource` emitting `[new PrimaryConnectionRegistration({ target: new PrimaryConnectionTarget({ environmentId, label, httpBaseUrl, wsBaseUrl }) })]`
     - `ClientCapabilities.PrimaryEnvironmentAuth` (`bearerToken: Effect.succeedSome(token)`), `ClientPresentation`, stubbed `CloudSession`, `RelayDeviceIdentity`, `SshEnvironmentGateway`
     - `CredentialStore.layerMemory()`, in-memory `ProfileStore`, `ConnectionTargetStore`, `ConnectionRegistrationStore`, `EnvironmentCacheStore`, `RemoteDpopAccessTokenStore`, stubbed `ManagedRelay`
2. **Compose runtime in `src/t3/runtime.ts`**:
   ```ts
   const layerApp = Layer.mergeAll(
     ShellSnapshotLoader.layer,
     BoundedThreadSnapshotLoader.layer,
     ThreadHistoryController.layer,
   ).pipe(
     Layer.provideMerge(
       Connection.layerWithOptions({
         pingInterval: "10 seconds",
         providerCatalogsOnDemand: true,
         providerStatusDeltas: true,
         sparseSettings: true,
         omitKeybindings: true, // or keybindingsOverridesOnly: true if TUI binds keys
       }),
     ),
     Layer.provideMerge(layerNodeClientPlatform),
   );
   ```
   Build with `ManagedRuntime.make(layerApp)` (disposing via `await runtime.dispose()` on `SIGINT`/`SIGTERM` or exit).
3. **Consume state & RPCs in `src/t3/client.ts`**:
   - Wait for `EnvironmentRegistry.entries` / `supervisor.state` phase `"connected"` (failing fast on `phase === "blocked"`).
   - Inside `registry.run(environmentId, Effect.scoped(...))`:
     - Subscribe to `makeEnvironmentShellState()` for live project/thread lists.
     - Subscribe to `makeEnvironmentThreadState(threadId)` for live messages, runs, `runtimeRequests`, and `turnItems` (no extra `getThreadProjection` round-trip needed for approvals since `turnItems` and `runtimeRequests` stay synchronized in `EnvironmentThreadState.data`).
     - Dispatch commands (`thread.create`, `message.dispatch`, `run.interrupt`, `runtime-request.respond`, `thread.delete`) via `request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, ...)`.
     - Expose `ThreadHistoryController.loadEarlier(...)` and `fetchEnvironmentThreadTranscript(...)` for scrollback/export.

### 8.2 Verification & Test Plan
Mirror both upstream `client-runtime` unit tests and [tests/test_t3.py](../../tests/test_t3.py):
1. **Unit / Protocol Tests (Vitest / `@effect/vitest`, no live server)**:
   - Mock `Socket.WebSocketConstructor` + `HttpClient` + `TestClock` (pattern from `packages/client-runtime/src/rpc/session.test.ts` and `state/shell-sync.test.ts`):
     - Verify `orchestrationProtocol=2`, `frameParts=1`, `ackWindow=4`, and `wsTicket` query params on `/ws` (and `Authorization` header when `directWebSocketHeaders: true`).
     - Verify `\u001e` multi-part frame reassembly + idle `{"_tag":"Ping"}` / `PING_TIMEOUT` (`15s`) socket drop + reconnect backoff.
     - Verify `HTTP 426` on `/ws` or incompatible descriptor produces `ConnectionBlockedError(reason: "unsupported")` without retry loops.
     - Verify `ShellSnapshotLoader` + `subscribeShell` reconciliation (`snapshot-required` recovery) and `BoundedThreadSnapshotLoader` + `subscribeThread` (`afterSequence` catch-up + `text-delta` mismatch resync).
     - Verify `orchestration.dispatchCommand` payload shapes (`thread.create`, `message.dispatch` plain/steer/queue, `run.interrupt`, `runtime-request.respond`, `thread.delete`) and `isLostTransportCause` handling.
2. **Windows / Host Adapter Tests**:
   - `server-runtime.json` parsing: missing file, dead PID (`process.kill(pid, 0)`), `0.0.0.0` / `::` normalization to `127.0.0.1` / `[::1]`.
   - Scope-denial test (`EnvironmentAuthorizationError` when token lacks `orchestration:operate`).
3. **Live Integration Tests** (gated on `RELAY_T3_BASE_DIR` & `RELAY_T3_EXE`, matching [tests/test_t3.py](../../tests/test_t3.py)):
   - Connect via `Connection.layerWithOptions`, read `serverGetConfig` catalog, verify live shell `projects` & `threads`, `thread.create` -> `makeEnvironmentThreadState` snapshot (`idle`, empty messages/approvals) -> `thread.delete`, verify unknown-thread handling, dispose/reconnect cleanly.
