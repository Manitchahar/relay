// Put every bug in test/props/mutants back, one at a time, and check that its own test notices.
// Usage: node scripts/mutants.mjs [name filter] [--jobs=2] [--isolated]
// The unmodified code must pass first. By default that is proved once per test file, for all the rules needed
// from it. --isolated proves it again before every bug, with only that rule's tests: slower, but it also
// notices a test that passes only together with its neighbours.
// Each file says how to run it: "// Run: node scripts/mutant.mjs <mutation> <test file>". Its name starts
// with the rule that must catch it, so being caught by some unrelated test does not count.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "./lib.mjs";

const args = process.argv.slice(2);
const jobs = Number(args.find((a) => a.startsWith("--jobs="))?.slice(7) ?? 2);
const isolated = args.includes("--isolated");
const filter = args.find((a) => !a.startsWith("--")) ?? "";
const dir = "test/props/mutants";
const queue = readdirSync(join(appDir, dir)).filter((f) => f.endsWith(".mjs") && f.includes(filter)).sort();
const total = queue.length;
if (total === 0) { console.error("no mutants match"); process.exit(2); }

/** Where a text names a rule: as "B7", or inside a range such as "B1-B4" or "I-turns-6..12". */
function mentions(text, rule) {
  const number = Number(rule.match(/\d+$/)[0]);
  const prefix = rule.slice(0, -String(number).length);
  return [...text.matchAll(/(I-[a-z0-9]+-|B)(\d+)(?:(?:-B|\.\.)(\d+))?/g)]
    .filter(([, p, from, to]) => p === prefix && number >= Number(from) && number <= Number(to ?? from))
    .map(([whole]) => whole);
}

/** What a stored bug needs: its test file, its rule, and the name pattern of the rule's own tests. */
function plan(file) {
  const test = readFileSync(join(appDir, dir, file), "utf8").match(/^\/\/ Run: node scripts\/mutant\.mjs \S+ (\S+)/m)?.[1];
  const rule = file.match(/^(?:B|I-[a-z0-9]+-)\d+/)?.[0];
  if (!test || !rule) return { problem: "BAD FILE: needs a rule in its name and a Run line" };
  // Only the rule's own tests count, so only they need to run.
  const own = [...new Set(mentions(readFileSync(join(appDir, test), "utf8"), rule))];
  if (own.length === 0) return { problem: `BAD FILE: ${test} has no test named ${rule}` };
  return { test, rule, own };
}

const patternOf = (own) => `(${own.map((name) => name.replaceAll(".", "\\.")).join("|")})(?!\\d)`;

function mutant(...argv) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["scripts/mutant.mjs", ...argv], { cwd: appDir });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("close", (code) => resolve({ code, output }));
  });
}

// Per test file, the names of the needed tests that pass on the unmodified code.
const baselines = new Map();
function baseline(test) {
  if (!baselines.has(test)) {
    const own = [...new Set(plans.filter((p) => p.test === test).flatMap((p) => p.own))];
    baselines.set(test, mutant("--baseline", test, `--test-name-pattern=${patternOf(own)}`).then(({ code, output }) =>
      code === 0 ? [...output.matchAll(/^\s*ok \d+ - (?!.*# SKIP)(.*)$/gm)].map((m) => m[1]) : []));
  }
  return baselines.get(test);
}

async function one(file, { problem, test, rule, own }) {
  if (problem) return problem;
  // If the shared run failed or did not pass a test of this rule, the bug gets a baseline of its own.
  const proven = !isolated && (await baseline(test)).some((name) => mentions(name, rule).length > 0);
  const { code, output } = await mutant(...(proven ? ["--baseline-proven"] : []), `${dir}/${file}`, test, `--test-name-pattern=${patternOf(own)}`);
  const verdict = output.match(/^(MUTANT CAUGHT by: .*|MUTANT SURVIVED.*|INVALID RUN: .*)$/m)?.[1] ?? `no verdict, exit ${code}`;
  return code === 0 && mentions(verdict, rule).length > 0 ? undefined : verdict.slice(0, 300);
}

/** Everything a mutant copies. A change halfway would compare a bug with the wrong baseline. */
function sources() {
  const hash = createHash("sha256");
  for (const root of ["src", "test", "scripts", "package.json", "tsconfig.json"]) {
    const names = statSync(join(appDir, root)).isDirectory() ? readdirSync(join(appDir, root), { recursive: true }).sort() : [""];
    for (const name of names) {
      const path = join(appDir, root, name);
      if (statSync(path).isFile()) hash.update(`${root}/${name}\0`).update(readFileSync(path));
    }
  }
  return hash.digest("hex");
}

const plans = queue.map(plan);
const work = queue.map((file, i) => [file, plans[i]]);
const start = sources();

let bad = 0;
await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => {
  for (let next = work.shift(); next; next = work.shift()) {
    const [file, needs] = next;
    const problem = await one(file, needs);
    if (problem) bad += 1;
    console.log(`${problem ? "NOT PROVED" : "caught    "}  ${file}${problem ? `  ${problem}` : ""}`);
  }
}));
if (sources() !== start) {
  console.error("INVALID RUN: the sources changed while the bugs were being tested, so run this again");
  process.exit(2);
}
console.log(`${total - bad} of ${total} bugs are caught by their own test`);
process.exit(bad === 0 ? 0 : 1);
