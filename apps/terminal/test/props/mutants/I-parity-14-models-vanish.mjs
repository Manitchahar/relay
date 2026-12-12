// I-parity-14: one failed check removes a harness.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-14-models-vanish.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: " || (p.status === \"error\" && p.modelsRetained === true)", replace: "" },
];
