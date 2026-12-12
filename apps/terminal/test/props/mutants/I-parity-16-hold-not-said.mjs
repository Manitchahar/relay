// I-parity-16: a message on hold looks like one that will run by itself.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-16-hold-not-said.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "run.queueHeld ? \"on hold\" : \"queued\"", replace: "\"queued\"" },
];
