// I-parity-15: new threads act without asking.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-15-full-access.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: "runtimeMode: \"approval-required\", interactionMode: \"default\",", replace: "runtimeMode: \"full-access\", interactionMode: \"default\"," },
];
