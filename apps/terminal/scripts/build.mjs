// Bundle the Relay terminal into a standalone Node entry under dist/.
// Private @t3tools sources, effect and other pure-JS dependencies are bundled. React, Ink and
// their text helpers stay external npm dependencies listed in the generated dist/package.json.
// Notices for every bundled package are generated from the esbuild metafile.
// Usage: npm run build [-- --entry src/main.tsx] [-- --outdir dist] [-- --minify]
import { build } from "esbuild";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { appDir, cacheDir, log, pin, readManifest, readPin } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const entry = resolve(appDir, flag("--entry", "src/main.tsx"));
const outdir = resolve(appDir, flag("--outdir", "dist"));
const minify = args.includes("--minify");

const EXTERNAL = ["ink", "react", "react-devtools-core", "string-width", "t3", "wrap-ansi"];

const t3 = pin();
if (readPin()?.commit !== t3.commit) fail("source cache missing or stale: run `npm run bootstrap` first");
if (!existsSync(entry)) fail(`entry not found: ${relative(appDir, entry)}`);

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
const outfile = join(outdir, "relay.mjs");

const result = await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  jsx: "automatic",
  minify,
  sourcemap: false,
  legalComments: "none", // full license texts go to THIRD_PARTY_NOTICES.md instead
  metafile: true,
  logLevel: "warning",
  // Upstream package tsconfigs extend a root tsconfig that is intentionally not extracted.
  tsconfig: join(appDir, "tsconfig.json"),
  logOverride: { "tsconfig.json": "silent" },
  external: EXTERNAL.flatMap((name) => [name, `${name}/*`]),
  // Bundled CommonJS code may call require(); give ESM output a real one.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __relayCreateRequire } from \"node:module\";\nconst require = __relayCreateRequire(import.meta.url);" },
  define: { "process.env.NODE_ENV": "\"production\"" },
}).catch(() => fail("bundle failed; see errors above"));
chmodSync(outfile, 0o755);

const packages = bundledPackages(result.metafile);
writeFileSync(join(outdir, "THIRD_PARTY_NOTICES.md"), notices(packages));
writeFileSync(join(outdir, "package.json"), JSON.stringify(distManifest(), null, 2) + "\n");
writeFileSync(join(outdir, "BUILD.json"), JSON.stringify({
  entry: relative(appDir, entry).split(sep).join("/"),
  t3: { repository: t3.repository, tag: t3.tag, commit: t3.commit },
  external: EXTERNAL,
  bundled: packages.map(({ name, version, license }) => ({ name, version, license })),
}, null, 2) + "\n");
const size = readFileSync(outfile).length;
log(`built ${relative(appDir, outfile)} (${(size / 1024).toFixed(0)} KiB, ${packages.length} bundled packages)`);

function fail(message) { console.error(`[relay-build] ${message}`); process.exit(1); }

// Map every bundled input file to its owning package (npm or extracted upstream).
function bundledPackages(metafile) {
  const found = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const file = isAbsolute(input) ? input : resolve(appDir, input);
    const root = packageRoot(file);
    if (!root || found.has(root)) continue;
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (root === appDir) continue;
    found.set(root, { root, name: manifest.name ?? basename(root), version: manifest.version ?? "0.0.0", license: licenseOf(manifest), upstream: isInside(root, cacheDir) });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function packageRoot(file) {
  let dir = dirname(file);
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (manifest.name || dir === appDir) return realpathSync(dir);
    }
    dir = dirname(dir);
  }
  return undefined;
}

function isInside(child, parent) {
  const rel = relative(realpathSync(parent), child);
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
}

function licenseOf(manifest) {
  if (typeof manifest.license === "string") return manifest.license;
  if (manifest.license?.type) return manifest.license.type;
  return "SEE LICENSE FILE";
}

function licenseText(root) {
  const file = readdirSync(root).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  return file ? readFileSync(join(root, file), "utf8").trim() : undefined;
}

function notices(packages) {
  const upstreamLicense = readFileSync(join(cacheDir, "LICENSE"), "utf8").trim();
  const upstream = packages.filter((p) => p.upstream);
  const npm = packages.filter((p) => !p.upstream);
  const out = [
    "# Third-party notices",
    "",
    "Relay is an independent client and is not affiliated with or endorsed by T3 Tools Inc.",
    "\"T3 Code\", \"T3 Connect\", \"T3 Tools\" and the T3 marks are trademarks of their owner and",
    "are used here only to identify compatible software (see the upstream TRADEMARK.md).",
    "",
    `## T3 Code workspace packages (${t3.repository} @ ${t3.commit}, ${t3.tag})`,
    "",
    "Bundled unmodified: " + upstream.map((p) => p.name).join(", "),
    "",
    "```text", upstreamLicense, "```",
    "",
    "## Bundled npm packages",
    "",
  ];
  for (const p of npm) {
    const text = licenseText(p.root);
    out.push(`### ${p.name}@${p.version} (${p.license})`, "");
    out.push(text ? "```text\n" + text + "\n```" : `License: ${p.license}. No license file is shipped by this package.`, "");
  }
  out.push("## External runtime dependencies", "", "Installed by npm from dist/package.json and distributed with their own licenses: " + EXTERNAL.join(", ") + ".", "");
  return out.join("\n");
}

function distManifest() {
  const app = readManifest();
  const dependencies = {};
  for (const name of EXTERNAL) if (app.dependencies?.[name]) dependencies[name] = app.dependencies[name];
  return {
    name: app.name, version: app.version, private: true, description: app.description, license: app.license,
    type: "module", bin: { relay: "relay.mjs" }, engines: app.engines, dependencies,
    t3: { repository: t3.repository, tag: t3.tag, commit: t3.commit },
  };
}
