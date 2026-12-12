// I-host-28: a link inside the project to a folder elsewhere is trusted.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-28-link-in-project.mjs test/props/host-review.test.ts
export default [
  { file: "src/host.ts", find: "    if (isInsideOrEqual(resolvedEntry, cwd)) continue;\n", replace: "" },
];
