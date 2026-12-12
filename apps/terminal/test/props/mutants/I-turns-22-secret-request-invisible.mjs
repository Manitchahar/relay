// The agent waits for a secret and Relay shows nothing.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-22-secret-request-invisible.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "  return [...cards, ...synthetic];", replace: "  return cards;" }];
