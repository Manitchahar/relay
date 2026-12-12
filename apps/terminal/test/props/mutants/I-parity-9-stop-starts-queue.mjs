// I-parity-9: Stop lets the next queued message start at once.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-9-stop-starts-queue.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: ", holdQueue: true };", replace: " };" },
];
