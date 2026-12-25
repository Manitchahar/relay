// Prove a property test can fail: copy src/ and test/ to a temporary folder, put a bug back there,
// and run one test file against it. This checkout's sources are never touched.
// Usage: node scripts/mutant.mjs <mutation.mjs> <test file> [extra node --test args]
//        node scripts/mutant.mjs --baseline <test file> [args]   only run the unmodified copy (exit 0: it passes)
//        --baseline-proven as the first argument skips that run; scripts/mutants.mjs has done it already
//   mutation.mjs: export default [{ file: "src/controller.ts", find: "exact text", replace: "buggy text" }]
// The unmodified copy must pass first, and a file that crashes before its tests run proves nothing.
// Exits 0 when a test FAILS on the mutant (the bug is caught), 1 when all still pass, 2 when the run
// is not valid evidence either way.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appDir } from "./lib.mjs";

const argv = process.argv.slice(2);
const proven = argv[0] === "--baseline-proven";
if (proven) argv.shift();
const baselineOnly = argv[0] === "--baseline";
const [mutation, testFile, ...args] = argv;
if (!mutation || !testFile) {
  console.error("usage: node scripts/mutant.mjs <mutation.mjs> <test file> [node --test args]");
  process.exit(2);
}
const edits = baselineOnly ? [{}] : (await import(pathToFileURL(resolve(mutation)).href)).default;
if (!Array.isArray(edits) || edits.length === 0) {
  console.error("the mutation file must default-export a non-empty list of edits");
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), "relay-mutant-"));
const links = ["node_modules", ".t3src"];

/** Runs the test file in the copy. `crashed` means it failed outside any test, e.g. a bad import. */
function run() {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", ...args, testFile],
    { cwd: dir, encoding: "utf8", timeout: 300_000, maxBuffer: 64 << 20 });
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  if (result.status === null) return { output, crashed: true, passed: false, why: result.error?.message ?? `ended by ${result.signal}` };
  const failed = [...output.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]);
  const passed = [...output.matchAll(/^\s*ok \d+ - (?!.*# SKIP)(.*)$/gm)].length;
  const file = /\.test\.tsx?$/;
  return { output, passed: result.status === 0 && passed > 0, failed, crashed: result.status !== 0 && failed.every((name) => file.test(name)) };
}

let status = 2;
try {
  for (const entry of ["src", "test", "scripts", "package.json", "tsconfig.json"]) cpSync(join(appDir, entry), join(dir, entry), { recursive: true });
  for (const name of links) symlinkSync(join(appDir, name), join(dir, name), process.platform === "win32" ? "junction" : "dir");
  const before = proven ? undefined : run();
  if (before && !before.passed) {
    console.log(before.output);
    throw new Error("the tests do not pass on the unmodified code, so the mutant would prove nothing");
  }
  if (baselineOnly) {
    console.log(before.output);
    status = 0;
  } else {
    for (const { file, find, replace } of edits) {
      const path = join(dir, file);
      const source = readFileSync(path, "utf8");
      const eol = source.includes("\r\n") ? "\r\n" : "\n";
      const native = (text) => text.replace(/\r?\n/g, eol);
      const count = source.split(native(find)).length - 1;
      if (count !== 1) throw new Error(`${file}: expected the text exactly once, found it ${count} times`);
      writeFileSync(path, source.replace(native(find), () => native(replace)));
    }
    const after = run();
    console.log(after.output);
    if (after.crashed) throw new Error(`the mutant crashed outside any test${after.why ? ` (${after.why})` : ""}; that proves nothing`);
    status = after.passed ? 1 : 0;
    console.log(status === 0 ? `MUTANT CAUGHT by: ${after.failed.join(" | ")}` : "MUTANT SURVIVED: the tests do not detect this bug");
  }
} catch (error) {
  console.error(`INVALID RUN: ${error instanceof Error ? error.message : error}`);
} finally {
  // Remove the links themselves first, so the recursive delete can never reach what they point to.
  for (const name of links) try { unlinkSync(join(dir, name)); } catch { /* never created */ }
  rmSync(dir, { recursive: true, force: true });
}
process.exit(status);
