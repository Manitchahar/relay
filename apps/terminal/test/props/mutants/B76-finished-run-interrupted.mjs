// B76: stopping a finished turn marks it as interrupted.
// Run: node scripts/mutant.mjs test/props/mutants/B76-finished-run-interrupted.mjs test/props/entry.invariants.test.ts
export default [
  { file: "src/demo.ts", find: "    if (run.status !== \"running\" && run.status !== \"waiting\") return; // already over\n", replace: "" },
];
