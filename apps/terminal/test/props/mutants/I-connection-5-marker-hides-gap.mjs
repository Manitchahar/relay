// A completion marker hides a missed change in the chat list.
// Run: node scripts/mutant.mjs test/props/mutants/I-connection-5-marker-hides-gap.mjs test/props/connection.invariants.test.ts
export default [{ file: "src/t3/reducers.ts", find: "if (state.snapshot === undefined || state.needsSnapshot) {", replace: "if (state.snapshot === undefined) {" }];
