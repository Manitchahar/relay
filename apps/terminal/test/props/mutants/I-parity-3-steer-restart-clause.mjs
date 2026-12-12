// I-parity-3: every provider counts as able to take a message mid-turn.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-3-steer-restart-clause.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "  return threadCanSteer(p, {", replace: "  return true || threadCanSteer(p, {" },
];
