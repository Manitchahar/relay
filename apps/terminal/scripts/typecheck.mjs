// Typecheck the Relay frontend. tsc necessarily walks the linked upstream sources; their
// diagnostics are reported as upstream exceptions and do not fail the run. Only diagnostics in
// src/ and test/ fail. Usage: npm run typecheck [-- --strict-upstream]
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { appDir } from "./lib.mjs";

const strictUpstream = process.argv.includes("--strict-upstream");
const tsc = join(appDir, "node_modules", "typescript", "bin", "tsc");
// Unchanged files, mostly the linked upstream sources, reuse their last result. tsc still prints every diagnostic.
const state = join(appDir, "typecheck.tsbuildinfo");
const result = spawnSync(process.execPath, [tsc, "-p", appDir, "--pretty", "false", "--incremental", "--tsBuildInfoFile", state], { cwd: appDir, encoding: "utf8", maxBuffer: 64 << 20 });
if (result.error) throw result.error;

// Group continuation lines (indented) with the diagnostic they belong to.
const diagnostics = [];
for (const line of (result.stdout + result.stderr).split(/\r?\n/)) {
  if (!line.trim()) continue;
  if (/^\s/.test(line) && diagnostics.length) diagnostics[diagnostics.length - 1] += "\n" + line;
  else diagnostics.push(line);
}
const isFrontend = (d) => /^(src|test)[\\/]/.test(d);
const frontend = diagnostics.filter(isFrontend);
const upstream = diagnostics.filter((d) => !isFrontend(d));

if (upstream.length) {
  console.log(`Upstream/dependency exceptions (${upstream.length}, not failing):`);
  for (const d of upstream) console.log("  " + d.split("\n")[0]);
}
if (frontend.length) {
  console.log(`Frontend errors (${frontend.length}):`);
  for (const d of frontend) console.log(d);
}
const failed = frontend.length > 0 || (strictUpstream && upstream.length > 0) || (diagnostics.length === 0 && result.status !== 0);
console.log(failed ? "typecheck failed" : `typecheck passed (${frontend.length} frontend errors)`);
process.exit(failed ? 1 : 0);
