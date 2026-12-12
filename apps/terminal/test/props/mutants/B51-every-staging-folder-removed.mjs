// B51: cancelling a download also deletes the folder another window is downloading into.
// Run: node scripts/mutant.mjs test/props/mutants/B51-every-staging-folder-removed.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    for (const dir of reported.split(\"\\n\").filter(Boolean)) {", replace: "    for (const dir of (await readdir(versions)).map((name) => path.join(versions, name))) {" },
];
