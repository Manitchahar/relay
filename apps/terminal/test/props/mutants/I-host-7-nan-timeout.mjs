// I-host-7: a timeout that is not a number is accepted.
// Run: node scripts/mutant.mjs test/props/mutants/I-host-7-nan-timeout.mjs test/props/host.invariants.test.ts
export default [
  { file: "src/host.ts", find: "  if (!Number.isFinite(value) || value < min) {", replace: "  if (value < min) {" },
];
