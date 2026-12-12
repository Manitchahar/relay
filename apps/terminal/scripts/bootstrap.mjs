// Run after `npm ci` (scripts are disabled by .npmrc): fetch/extract the pinned source, then link.
// Usage: npm run bootstrap [-- --git <local repo with the commit>] [-- --force]
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { appDir } from "./lib.mjs";

const run = (script, args) => execFileSync(process.execPath, [join(appDir, "scripts", script), ...args], { stdio: "inherit", cwd: appDir });
run("source.mjs", process.argv.slice(2));
run("link.mjs", []);
