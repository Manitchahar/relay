import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..", "..");
const dir = join(here, "mutants");

// The full proof (scripts/mutants.mjs) takes many minutes, so code can move away from a stored bug
// between two runs. This keeps every stored bug ready to be put back.
test("every stored bug still fits the source and names the test that must catch it", async () => {
  const problems: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
    const run = readFileSync(join(dir, name), "utf8").match(/^\/\/ Run: node scripts\/mutant\.mjs test\/props\/mutants\/(\S+) (\S+)/m);
    if (run?.[1] !== name || !existsSync(join(app, run[2]!))) problems.push(`${name}: its Run line is missing or wrong`);
    const { default: edits } = await import(pathToFileURL(join(dir, name)).href) as { default: { file: string; find: string; replace: string }[] };
    const edited = new Map<string, string>();
    for (const { file, find, replace } of edits) {
      const source = edited.get(file) ?? readFileSync(join(app, file), "utf8").replace(/\r\n/g, "\n");
      const count = source.split(find.replace(/\r\n/g, "\n")).length - 1;
      if (count !== 1) problems.push(`${name}: its text is ${count} times in ${file}, not once`);
      edited.set(file, source.replace(find, () => replace));
    }
  }
  assert.deepEqual(problems, []);
});
