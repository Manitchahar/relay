// A message is steered into a turn that is already being stopped, and T3 refuses it.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-15-steers-after-stop.mjs test/props/turns.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "    activeRunId: run.id,\n", replace: "    activeRunId: null,\n" },
];
