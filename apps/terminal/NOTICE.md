# Notices

Relay's terminal client reuses unmodified TypeScript packages from
[T3 Code](https://github.com/pingdotgg/t3code) at release v0.1.15, commit
`4a68c84103da3859d8b363a009216590b1b795ed` (pinned in `package.json` under `t3`). They are MIT
licensed, © 2026 T3 Tools Inc. `npm run bootstrap` extracts them with the upstream `LICENSE` and
`TRADEMARK.md` to the ignored `.t3src/` cache. They are not committed to this repository.

Relay is independent and is not affiliated with or endorsed by T3 Tools Inc. The names
"T3 Code", "T3 Connect" and "T3 Tools", the T3 wordmark and logos are trademarks of their owner
and identify compatible software only. No upstream assets are used.

`npm run build` writes `dist/THIRD_PARTY_NOTICES.md` with the upstream license and the license
text of every npm package bundled into `dist/relay.mjs`. React, Ink, string-width and wrap-ansi are
installed separately from `dist/package.json` and carry their own licenses.
