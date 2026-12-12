# Native terminal feasibility

Tested on Windows with Node 24.15.0 and the [T3 Code v0.1.15 release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15). This is the local implementation path. [Build notes](build.md), [transport](transport.md) and [turns](turns.md) provide background.

## Reproduce the experiment

1. Use Git to fetch `4a68c84103da3859d8b363a009216590b1b795ed` from `https://github.com/pingdotgg/t3code`. Verify the resolved commit. Extract `packages/`, `LICENSE` and `TRADEMARK.md` to an ignored source cache. A local Git object store containing that SHA also works via `git archive --format=tar -o <archive> <sha> packages LICENSE TRADEMARK.md`. Never copy a user's working tree or execute install scripts from this checkout.
2. Install exact external dependencies in the terminal app. The smoke test used `effect@4.2.0`, `gt-i18n@2.0.0-samsara.15`, `@noble/hashes@1.8.0` and `@noble/curves@1.9.1`. A transitive 2.x hashes package alone breaks the `@noble/hashes/sha2` import. The UI test used `ink@8.0.0`, `react@19.3.0`, `string-width@8.3.0`, `wrap-ansi@10.0.2`. npm install with scripts disabled worked for these imports.
3. **After npm ci**, link each extracted package named `@t3tools/*` to its absolute source folder under `node_modules/@t3tools/<name>` using a Windows directory junction or POSIX symlink. npm prunes extraneous links. Keep sources in the app directory outside node_modules so Node follows real paths, resolves dependencies upward and can load the raw .ts modules. No edits to T3 manifests. No provider SDK installation. If links are unavailable, use build-time aliases from package exports. Avoid `--preserve-symlinks`.
4. Import `make` via the one private path `.t3src/packages/client-runtime/src/rpc/session.ts`. The public rpc barrel exposes its session type only. Other imports use package exports. Smoke-tested connection, handoff, state/{composer-dispatch,orchestration-v2-projection,thread-stream,thread-requests,usage}. These touch 21 workspace packages, including provider and source-control definitions. Importing a server entry point expands that closure. Audit build inputs on every upgrade.

## Working session sequence

In an empty sample directory start a separate T3 process with a new temporary home, a free port, `--host 127.0.0.1 --no-browser --auto-bootstrap-project-from-cwd --base-dir <home> --port <port>`. Set `DO_NOT_TRACK=1` and `T3CODE_TELEMETRY_ENABLED=false` only in the child environment. Never start a second process against a running home. For a pre-existing process Relay cannot guarantee its telemetry settings. Provider network and data handling remain separate.

Read the loopback endpoint from the owned runtime, GET `/.well-known/t3/environment`, check environment ID, protocol 2 and server version. Use the CLI session and POST ticket procedure in [transport](transport.md). Reject redirects, proxies and off-host endpoints. The ticket is single use. Never log the URL. The following abbreviated Effect program was exercised against the real server.

```ts
// imports: effect/{Effect,Stream}, effect/socket/Socket, PrimaryConnectionTarget
// from @t3tools/client-runtime/connection and make from the private module above
const target = new PrimaryConnectionTarget({environmentId, label, httpBaseUrl, wsBaseUrl})
const program = Effect.gen(function* () {
  const factory = yield* make({omitKeybindings: true, usageLimitSources: true})
  const session = yield* factory.connect({
    environmentId, label, httpBaseUrl, socketUrl, target, descriptor, httpAuthorization: null
  })
  const config = yield* session.initialConfig
  const shell = yield* Stream.runHead(session.client["orchestration.subscribeShell"]({}))
  // Use config.providers and shell.value.snapshot.projects after checking availability.
})
await Effect.runPromise(program.pipe(Effect.scoped,
  Effect.provide(Socket.layerWebSocketConstructorGlobal), Effect.timeout("8 seconds")))
```

The smoke test opened `/ws?orchestrationProtocol=2&wsTicket=<encoded-ticket>` and used only orchestration read and operate scopes. It ran `orchestration.dispatchCommand` with `thread.create` using a real catalog selection, `approval-required`, `default`, null worktree and branch, and the contract's web creation source. `orchestration.subscribeThread({threadId})` produced a snapshot. Passing it to `applyThreadStreamItem(initialThreadStreamState, item)` returned the expected thread ID and mode. The test then removed only that empty thread via `thread.delete` with `onlyIfUnused:true` and stopped its own process. The app must keep the scope and streams open during interaction. Use the timeout for startup only.

The experiment tested loading, authentication, creation, the initial stream and cleanup. It did not exercise paid prompts, server restarts, production packaging or the entire upstream build. Test reconnection by requesting fresh snapshots after losing a session, cancelling old streams, and checking the selected thread again. Never replay an uncertain mutation.

## Terminal design

Use [OpenCode's terminal interaction patterns](https://opencode.ai/docs/cli/tui/) for a single prompt, contextual Ctrl+P palette, transient pickers, and an extra newline key. Keep Relay's identity, full-width layout and Tab harness cycle. No third-party design assets are needed. Ink's `renderToString` produced correct 46, 80 and 120-column output on this machine. Use `useWindowSize`, `usePaste` and `useInput`, bracketed paste as text only, grapheme-aware editing, capped scroll regions and explicit focus in dialogs. Ink 8 has no built-in mouse hook. Optional SGR mouse input must preserve standard terminal selection and restore modes on exit. Keep every action available by keyboard.
