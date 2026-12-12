// An approval does not say which harness is asking.
// Run: node scripts/mutant.mjs test/props/mutants/B55-approval-without-harness.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "      : `${label} wants to ${WANTS[r.kind] ?? \"use a tool\"}`;", replace: "      : `Wants to ${WANTS[r.kind] ?? \"use a tool\"}`;" }];
