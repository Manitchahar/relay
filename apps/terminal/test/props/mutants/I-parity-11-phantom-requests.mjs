// I-parity-11: requests nobody can answer are counted as waiting.
// Run: node scripts/mutant.mjs test/props/mutants/I-parity-11-phantom-requests.mjs test/props/parity.invariants.test.ts
export default [
  { file: "src/turns.ts", find: " && r.kind !== \"auth_refresh\" &&\n    r.kind !== \"dynamic_tool_call\" &&", replace: " &&" },
];
