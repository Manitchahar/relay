# Relay TS build: reusing T3 Code sources through an overlay

Status: research only, 2026-12-12. Nothing here changes product code.

## Upstream pin

| Item | Value |
|---|---|
| Repo | `https://github.com/pingdotgg/t3code` |
| Pinned commit | `4a68c84103da3859d8b363a009216590b1b795ed` (2026-12-07, "fix(server): stop showing 'Connecting to Claude'...") |
| `apps/server` version at that commit | **0.1.14**. The release tag is v0.1.15. The source manifest lags the binary. |
| Package manager | `pnpm@12.26.0` (`packageManager`), with `allowBuilds`, a `catalog:` block, `.pnpmfile.cjs` and `patches/` (including `@cursor__sdk@1.5.5`) |
| Node engine | `26.14.0`. This machine has Node 24.15.0 and no pnpm, only corepack 0.34.6 and npm 11.12.1. |
| Key catalog pins | `effect 4.2.0`, `@effect/platform-node 4.2.0`, `vite-plus 1.9.0`, `@pierre/diffs 1.7.0-beta.4`, `@types/node 24.12.4` |
| Licence | MIT, © 2026 T3 Tools Inc. `TRADEMARK.md` excludes the names "T3 Code", "T3 Connect" and "T3 Tools", the T3 wordmark and logos, and everything in `assets/`. |

**Verified release.** `git ls-remote --tags https://github.com/pingdotgg/t3code refs/tags/v0.1.15` returns the exact pin above. See the [release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15).

## How the packages are shaped (this drives the strategy)

- `@t3tools/contracts` and `@t3tools/client-runtime` are `"private": true`. They are not on npm and have no build step: their `exports` point straight at `./src/*.ts` (client-runtime has 196 subpath exports). Inside the source, imports use explicit `.ts` extensions.
- **contracts**: 88 non-test `.ts` files. Its only runtime dependency is `effect`. Tests pull in `vite-plus/test` and `@effect/vitest`.
- **client-runtime**: its workspace closure is **26 packages, about 950 `.ts` files**. That covers shared, provider-core, provider-cursor/-kiro/-muse/-opencode/-pi/-fx/-acp(-registry), issue-tracker-linear, secret-provider-*, and source-control-* for GitHub, GitLab, Azure, Bitbucket, Forgejo and others. External dependencies include `@cursor/sdk` (patched upstream), `@opencode/*`, `@muse-code/sdk`, `ffi-rs` (native), `three`, `jszip`, `@zip.js/zip.js`, `gt-i18n`, about 15 remark/micromark packages, and `@effect/platform-node`.
- Relay doesn't need most of that closure. It comes along because the package's dependencies are declared for the whole package, not per subpath.

## Verified in an isolated scratch directory (Node 24.15, npm 11.12.1, Windows)

```sh
SRC=<t3code clone>; SHA=4a68c841
mkdir overlay/vendor && cd overlay
git -C "$SRC" archive $SHA packages/contracts | tar -x -C vendor
rm vendor/packages/contracts/src/*.test.ts
# rewrite the manifest: drop devDependencies, catalog:effect -> "4.2.0"
node -e 'const f="vendor/packages/contracts/package.json",j=require("./"+f);delete j.devDependencies;j.dependencies={effect:"4.2.0"};require("fs").writeFileSync(f,JSON.stringify(j,null,2))'
# package.json: {"type":"module","dependencies":{"effect":"4.2.0","@t3tools/contracts":"file:./vendor/packages/contracts"}}
npm install --ignore-scripts      # added 2 packages, 18 s
node probe.ts                      # import * as C from "@t3tools/contracts" -> 2297 exports, ~1.4 s
```

What this showed:
- Plain `npm install` fails on `catalog:` with `EUNSUPPORTEDPROTOCOL`. The manifest has to be rewritten, or pnpm used.
- Node 24's built-in type stripping runs the `.ts` sources without tsx or a build. It works because a `file:` dependency is a junction, so the real path is outside `node_modules`. A copy inside `node_modules` (`npm pack` or a tarball) would fail with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`.
- I didn't try client-runtime: the timebox ran out. Its closure is much larger, so expect `ffi-rs` and patched-SDK friction there.

## Selected build strategy after the second experiment

Use the [verified native session recipe](native.md). npm owns external dependencies. Link the unmodified upstream TypeScript packages after npm install. The earlier manifest rewrite is unnecessary. This avoids installing every provider SDK or maintaining a fork of the server.

The private packages can change between releases. Pin exactly, test each imported subpath, bundle only the client closure, and include the upstream MIT notice. A future import of a patched native SDK requires reassessment against the upstream lockfile. Keep the Relay name and original branding.
