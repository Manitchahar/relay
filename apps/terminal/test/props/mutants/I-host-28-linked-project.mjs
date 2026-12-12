// I-host-28: a t3 program inside the project is run when the project was opened through a link.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-28-linked-project.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "    if (isInsideOrEqual(await resolvedPath(resolvedEntry), realCwd)) continue;\n", replace: "" },
];
