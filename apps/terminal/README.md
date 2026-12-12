# Relay terminal

A terminal client for a local [T3 Code](https://github.com/pingdotgg/t3code)
server (pinned to v0.1.15, commit `4a68c84103da3859d8b363a009216590b1b795ed`).
Start it in a project folder, pick an installed harness, and keep working in
one T3 thread when that harness hits a limit. Relay owns terminal input,
display and connection lifetime; the local T3 executable owns the server,
storage, native provider adapters, model selection, context handoff,
permissions and checkpoints. No provider keys, no analytics, no hosted
service.

## Requirements

- Node.js `>=24.15.0`
- T3 Code v0.1.15 (for live mode; `--demo` does not need it). If it is missing,
  Relay downloads it once, about 160 MB, with T3's own npm installer (`t3`),
  which takes it from the
  [GitHub release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15),
  checks its SHA-256 and caches it in `~/.t3/runtime/versions`. Proxy variables
  and the system's certificates are honoured. If downloads are blocked, get `t3`
  another way and pass it with `--t3-bin`. T3 has no build for Intel Macs.
- For live mode, at least one of Codex, Claude Code or Copilot CLI, installed and
  signed in
- Git and `tar` on `PATH` to build from source (`npm run bootstrap` fetches the
  pinned T3 sources)
- An interactive terminal (stdin and stdout must be TTYs; `--help` works
  anywhere)

## Setup

```sh
npm ci
npm run bootstrap   # once: fetch/link the pinned T3 sources (@t3tools/*)
```

To get a `relay` command you can run in any folder, build it and install the
result:

```sh
npm run build
npm install -g ./dist
```

Lines starting with `[relay-build]` are progress, even where PowerShell prints
them in red. The global command links to `dist`, so a rebuild updates it.

## Usage

```sh
npm run dev -- [options] [project]     # from a source checkout
node --import tsx src/main.tsx --help  # same entry point, direct form
relay [options] [project]              # bundled build (dist/relay.mjs)
```

| Option | Meaning |
| --- | --- |
| `--demo` | Offline deterministic demo. No T3 server, no network. Three fixture harnesses (Codex, Claude, Copilot) on one seed thread. |
| `--start` | Use Relay's own T3 server even if T3 Code is running. |
| `--attach` | Only use a T3 server that is already running; fail if there is none. |
| `--ephemeral` | Start a throwaway T3 server. Its home is deleted when you quit. |
| `--t3-home <path>` | Use this T3 home. Relay starts a server only in a new or empty folder, or in one it created earlier. With `--attach`, the home of the running server. |
| `--t3-bin <path>` | Explicit T3 executable. Without it, Relay uses the cached v0.1.15 runtime, downloading it on first use. |
| `-h`, `--help` | Print help and exit 0. |
| `[project]` | Project folder, default current directory. The normalized path must match a T3 project; Relay shows a picker rather than silently choosing an unrelated folder. |

`--t3-home=<path>` and `--t3-bin=<path>` also work. Unknown flags, missing values, duplicate
flags, extra positionals, `--demo` with any server option, `--attach` with
`--start`/`--ephemeral`, and `--ephemeral` with `--t3-home` are usage errors
(exit 2), and so are a missing project folder and running without an interactive
terminal. Startup/runtime failures exit 1, interrupting a start exits 130, and
quitting and `--help` exit 0.

```sh
relay /path/to/my-project       # your running T3 Code, else Relay's own server
relay --start                   # always Relay's own server
relay --ephemeral               # nothing is kept
relay --demo                                   # try the handoff flow offline
```

## Which server Relay uses

Plain `relay` attaches to your running T3 Code (`T3CODE_HOME`, default
`~/.t3`). If it is not running, or runs a version Relay does not support, Relay
uses its own T3 server. One line before the UI starts says which. With `--attach`
it fails instead.

Your folder must already be a project in your running T3 Code; otherwise Relay
lists the projects it has. Relay's own server adds the folder by itself.

Relay's own server keeps its projects, chats and settings between runs in:

| System | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\relay\t3` |
| macOS | `~/Library/Application Support/relay/t3` |
| Linux | `$XDG_DATA_HOME/relay/t3`, default `~/.local/share/relay/t3` |

- It is separate from T3 Code: chats do not move between the two. Only the
  downloaded T3 program is shared, in `~/.t3/runtime`.
- Relay marks the homes it creates with `.relay-home.json` and refuses to start
  a server in any other non-empty folder.
- A second Relay window joins the server that is already running, also when both
  start at once, and adds its own folder as a project.
- Only the window that started the server stops it. Other windows then show
  "Relay's server stopped; run relay again to continue". They reconnect by
  themselves once another window has started it again.
- If Relay is killed instead of quit, its server can stay running. The next
  window joins it, but does not stop it.

### Copilot

When Copilot CLI is on `PATH` and Relay's home has no Copilot provider yet, Relay
adds one to `userdata/settings.json` in that home. An existing Copilot entry is
never changed; to turn Copilot off, set its `enabled` to `false` rather than
deleting it.

Relay starts Copilot with `--model auto --reasoning-effort none`, so Copilot
picks the model. Without this it uses the model saved in
`~/.copilot/settings.json`, and if your account no longer has that model, every
message fails. Copilot refuses auto together with a saved effort level, hence the
second flag. To use a specific model, change `commandArgs` in Relay's home.

## Demo fixtures

In `--demo` mode every command completes synchronously against synthetic
T3-shaped snapshots:

- **Handoff** — press Tab to the other harness and send: the same thread
  continues with a context-handoff item.
- **Approval** — send a message containing `approval`: a pending command approval appears;
  allow or decline it from the requests dialog.
- **Quota** — send a message containing `quota`: the turn fails with `usage_limit`, the
  thread shows its reset/recovery state and that harness pins at 100% weekly.
  Tab to the other harness and send to continue the same thread.

## Keys

| Key | Action |
| --- | --- |
| Enter | Send |
| Ctrl+J, Alt+Enter, Shift+Enter | New line |
| Tab, Shift+Tab | Next or previous harness; in a dialog, move the selection |
| Ctrl+R | Answer an agent's request, then `y` to allow or `n` to decline |
| Ctrl+B or F2, Ctrl+N | Threads, new thread |
| Ctrl+P | All actions |
| Esc | Close or go back; twice while a turn runs: stop it |
| Ctrl+C | Same as Esc while a turn runs; twice when idle: quit |
| ? (empty message) or F1 | Help, with every key and `:` command |
| Ctrl+Q | Quit |

Text starting with `:` is a Relay command. Text starting with `/` goes to the
selected agent, except `/model`, `/usage-limits`, `/plan` and `/default`, which
Relay handles as T3 Code does.

On quit, Relay restores the terminal and tears down in order: unmount UI,
dispose controller, close engine, stop the T3 server if this window started it.

## Develop

```sh
npm test            # all module tests (test/<letter>-*.test.ts)
npm run test:a      # build/bootstrap checks only
npm run typecheck   # src/ + test/ diagnostics only
npm run build       # standalone dist/relay.mjs + notices
```

Layout: `src/main.tsx` is the entry point (flags, wiring, signal-safe
teardown); `src/demo.ts` is the offline engine; `src/host.ts`, `src/t3/`,
`src/turns.ts`, `src/controller.ts` and `src/ui/` implement live mode behind
the interfaces in `src/api.ts`.
