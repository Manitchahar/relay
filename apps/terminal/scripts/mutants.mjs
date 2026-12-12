// Put every bug in test/props/mutants back, one at a time, and check that its own test notices.
// Usage: node scripts/mutants.mjs [name filter] [--jobs=2]
// Each file says how to run it: "// Run: node scripts/mutant.mjs <mutation> <test file>". Its name starts
// with the rule that must catch it, so being caught by some unrelated test does not count.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "./lib.mjs";

const args = process.argv.slice(2);
const jobs = Number(args.find((a) => a.startsWith("--jobs="))?.slice(7) ?? 2);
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

function one(file) {
  const test = readFileSync(join(appDir, dir, file), "utf8").match(/^\/\/ Run: node scripts\/mutant\.mjs \S+ (\S+)/m)?.[1];
  const rule = file.match(/^(?:B|I-[a-z0-9]+-)\d+/)?.[0];
  if (!test || !rule) return Promise.resolve("BAD FILE: needs a rule in its name and a Run line");
  // Only the rule's own tests count, so only they need to run.
  const own = [...new Set(mentions(readFileSync(join(appDir, test), "utf8"), rule))];
  if (own.length === 0) return Promise.resolve(`BAD FILE: ${test} has no test named ${rule}`);
  const pattern = `(${own.map((name) => name.replaceAll(".", "\\.")).join("|")})(?!\\d)`;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["scripts/mutant.mjs", `${dir}/${file}`, test, `--test-name-pattern=${pattern}`], { cwd: appDir });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    child.on("close", (code) => {
      const verdict = output.match(/^(MUTANT CAUGHT by: .*|MUTANT SURVIVED.*|INVALID RUN: .*)$/m)?.[1] ?? `no verdict, exit ${code}`;
      resolve(code === 0 && mentions(verdict, rule).length > 0 ? undefined : verdict.slice(0, 300));
    });
  });
}

let bad = 0;
await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => {
  for (let file = queue.shift(); file; file = queue.shift()) {
    const problem = await one(file);
    if (problem) bad += 1;
    console.log(`${problem ? "NOT PROVED" : "caught    "}  ${file}${problem ? `  ${problem}` : ""}`);
  }
}));
console.log(`${total - bad} of ${total} bugs are caught by their own test`);
process.exit(bad === 0 ? 0 : 1);
