# Start-up and local server ledger

Covers [`src/host.ts`](../../../src/host.ts): finding, downloading, starting, joining and stopping the local T3 server.
Tests: [`host.invariants.test.ts`](../host.invariants.test.ts) and, from I-host-22 on,
[`host-review.test.ts`](../host-review.test.ts). They use real processes, files and sockets with a fake
T3, so most spaces are lists of cases and not whole input spaces: `BOUNDED` is the honest status for them.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-host-1 | Two Relay processes starting at once on one home end up with one server and one owner. | `openOwn`, `tryStartLock` | TESTED | Two real processes, new and already marked home; caught `I-host-1-no-lock` |
| I-host-2 | A crashed window's lock and runtime file never block a start, a live lock is never taken, and another program on the old port is never mistaken for our server. | `tryStartLock`, `probeOwnServer`, `belongsToHome` | BOUNDED | Killed lock holder; closed port, other web server, other T3; caught `I-host-2-foreign-server-joined` |
| I-host-3 | The same when that program does not speak HTTP. | `probeOwnServer` | FIXED | Caught `I-host-3-not-http-busy` |
| I-host-4 | Closing stops only the server Relay started, once, even if it ignores the polite request. | `LocalHost.close`, `terminateChild` | BOUNDED | State exploration, then sequences of prepare/close/crash on a real host of all 4 kinds; caught `I-host-4-server-left-running` |
| I-host-5 | A failed start leaves no process, lock, temporary folder or socket, and no change in a refused home. | `startServer`, `openEphemeral`, `openOwn` | BOUNDED | Every listed failure point; caught `I-host-5-child-left-on-failure`, `I-host-5-temp-home-left` |
| I-host-6 | Tokens have only the two needed rights, stay in memory, go only to this computer and skip any proxy. | `issueToken`, `requestTicket`, `httpRequestOnce` | TESTED | Files, messages, arguments and a proxy that must stay unused; caught `I-host-6-wider-scope` |
| I-host-7 | An invalid time limit is refused, and waits keep to valid ones. | `validateTimeout` | BOUNDED | 5 settings with every class of bad number; caught `I-host-7-nan-timeout` |
| I-host-8 | The download has no time limit: it is 160 MB, shows progress and can be cancelled. | `installRuntime` | TESTED | A download slower than the start limit succeeds. First reported as a bug; a limit would break slow connections |
| I-host-9 | Once quitting, Relay never hands back a connection, in any mode. | `openHost`, `joinOwn`, `addProject` | FIXED | Before, while the server answers, and while a joined server adds the project; caught `I-host-9-attach-ignores-cancel`, `I-host-9-join-ignores-cancel` |
| I-host-10 | The server's address, version and identity are checked before any token is made. | `fetchDescriptor`, `#prepareOnce` | BOUNDED | Listed bad runtime files and descriptions, also after a restart; caught `I-host-10-token-before-check` |
| I-host-11 | A runtime file can only send Relay to this computer. | `normalizeLoopbackHost`, `parseRuntimeState` | BOUNDED | Listed spellings and origins; caught `I-host-11-any-host` |
| I-host-12 | Relay starts a server only in an empty folder or one it marked, and refuses others untouched. | `claimOwnHome` | BOUNDED | Files compared before and after; caught `I-host-12-foreign-home-used` |
| I-host-13 | `~/.t3` is protected also through linked folders and for a home that does not exist yet. | `resolvedPath`, `claimOwnHome` | FIXED | Caught `I-host-13-linked-home` |
| I-host-14 | Spaces, accents, quotes, letter case and trailing separators in paths change nothing, and nothing inside the project is run. | `trustedPathDirs` | BOUNDED | Every listed spelling; caught `I-host-14-project-path-trusted` |
| I-host-15 | Mode, `start`, home kind and the user's server decide the outcome as documented. | `openHost` | BOUNDED | All 225 combinations of the listed values; caught `I-host-15-marked-home-attached` |
| I-host-16 | The old ticket address is tried only after a 404, and only a well-formed ticket is used. | `requestTicket` | BOUNDED | 6 × 3 statuses and the listed bodies; caught `I-host-16-fallback-on-any-error` |
| I-host-17 | Only a complete, correct server description with status 200 is accepted. | `parseDescriptorDocument` | BOUNDED | Listed statuses and bodies; caught `I-host-17-any-status` |
| I-host-18 | Relay's default home is fixed, ignores `T3CODE_HOME` and is never inside `~/.t3`. | `defaultRelayHome` | BOUNDED | All 2,700 combinations of the listed settings on 3 platforms; caught `I-host-18-relative-data-folder` |
| I-host-19 | Every process Relay starts has telemetry off, and settings are written before the server starts. | `issueToken`, `addProject`, `startServer` | BOUNDED | All three kinds of child process; caught `I-host-19-telemetry-on-join` |
| I-host-20 | On Linux and macOS a file named `t3` that may not be run never hides a usable one. | `isRunnable` | FIXED | Runs in CI; skipped on Windows, so there is no stored mutant |
| I-host-21 | Every request to the local server ends within its limit, also if bytes keep dripping in, and the message says why. | `httpRequestOnce` | FIXED | Silent, dripping and endless server; caught `I-host-21-idle-timeout`, `I-host-21-reason-lost` |
| I-host-22 | Quitting during the last readiness check stops the new server too. | `startServer` | FIXED | Caught `I-host-22-quit-while-ready` |
| I-host-23 | After closing, no token is made. | `#prepareOnce` | FIXED | Caught `I-host-23-token-after-close` |
| I-host-25 | A server that cannot start yet, because the previous one is still stopping, is tried again for as long as that may take. | `openOwn` | FIXED | Caught `I-host-25-one-retry` |
| I-host-26 | Closing stops a token command that is still running. | `LocalHost.close`, `issueToken` | FIXED | Caught `I-host-26-token-command-left` |
| I-host-27 | Cancelling a download cleans up also when the home path is relative. | `installRuntime` | FIXED | Caught `I-host-27-relative-home` |
| I-host-28 | Nothing inside the project is run, also when the project or the PATH goes through a link. | `trustedPathDirs` | FIXED | Caught `I-host-28-linked-project`, `I-host-28-link-in-project` |
| I-host-29 | Write-protected settings cost only the Copilot entry, not the start. | `seedOwnedSettings` | FIXED | Caught `I-host-29-write-protected-settings` |

B48 to B53 (where T3 comes from, and cancelling a download) are in [`bugs.md`](bugs.md).

## Counterexamples, all fixed

| Rule | Shortest case | What the user saw |
| --- | --- | --- |
| B49 | A cached runtime folder without `.install-complete` | Relay started a half-installed T3 and failed, every time |
| B51 | Quit during a first download while a second window also downloads | The other window's download was deleted |
| I-host-3 | Crash, then a database or SSH takes the old port and any program the old process number | "is running or starting but does not answer"; Relay could not start |
| I-host-9 | Ctrl+C while Relay attaches or joins | Relay opened anyway, or waited for the project command first |
| I-host-13 | `~/.t3` is a link; `--t3-home ~/.t3/new` | Relay put its own server inside T3 Code's folder |
| I-host-20 | `t3` without execute permission earlier on the PATH | "permission denied" instead of the working T3 |
| I-host-21 | A local server that accepts and never answers | "(unknown)" instead of "(timed out)"; a dripping one held Relay up with no end |
| I-host-22 | Ctrl+C just as the server becomes ready | Relay opened anyway |
| I-host-23, I-host-26 | Quit while Relay reconnects | A T3 command was started, or kept running, after Relay had closed |
| I-host-25 | Reopen while the previous server needs a few seconds to stop | "exited before becoming ready" |
| I-host-28 | Open a project through a linked folder, with its real `bin` on the PATH | A `t3` program from the project was run |
| I-host-29 | `settings.json` is read-only on Windows, Copilot installed | Relay could not start |

I-host-24 was reported and is not a bug: it assumed T3 moves to another port when the requested one is taken. The real
T3 0.1.15 exits with `EADDRINUSE` and writes no runtime file, and Relay then tries again with a new port.

## Not covered

- The real 160 MB download, and T3's own checksum and unpacking. Checked by hand on Windows.
- A crash of the computer, a full disk, and network home folders, where SQLite locks may not work.
