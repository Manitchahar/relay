// Link every extracted @t3tools/* package into node_modules after npm ci/install.
// Junctions on Windows, directory symlinks elsewhere. Sources stay outside node_modules so
// Node follows the real path and resolves external dependencies from this app.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { appDir, cacheDir, log, pin, readPin } from "./lib.mjs";

const { commit } = pin();
if (readPin()?.commit !== commit) {
  console.error("[relay-build] .t3src is missing or stale; run `npm run bootstrap` (or `npm run source`) first");
  process.exit(1);
}
const scope = join(appDir, "node_modules", "@t3tools");
mkdirSync(scope, { recursive: true });
const packagesDir = join(cacheDir, "packages");
let linked = 0, kept = 0;
for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const manifest = join(packagesDir, entry.name, "package.json");
  if (!existsSync(manifest)) continue;
  const { name } = JSON.parse(readFileSync(manifest, "utf8"));
  if (typeof name !== "string" || !name.startsWith("@t3tools/")) continue;
  const target = resolve(packagesDir, entry.name);
  const link = join(scope, name.slice("@t3tools/".length));
  const stat = lstatSafe(link);
  if (stat) {
    if (!stat.isSymbolicLink()) throw new Error(`${link} exists and is not a link; refusing to replace it`);
    if (sameTarget(link, target)) { kept++; continue; }
    unlinkSync(link); // removes the link only, never its target
  }
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  linked++;
}
log(`@t3tools links: ${linked} created, ${kept} already current`);

function lstatSafe(path) { try { return lstatSync(path); } catch { return undefined; } }
function sameTarget(link, target) {
  try { return realpathSync(link) === realpathSync(target) || resolve(readlinkSync(link)) === target; } catch { return false; }
}
