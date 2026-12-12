// I-host-14: a t3 program inside the opened project is run.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-14-project-path-trusted.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "    if (isInsideOrEqual(resolvedEntry, cwd)) continue;\n", replace: "" },
  { file: "src/host.ts", find: "    if (isInsideOrEqual(await resolvedPath(resolvedEntry), realCwd)) continue;\n", replace: "" },
];
