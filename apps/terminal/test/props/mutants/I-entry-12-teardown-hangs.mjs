// One hanging shutdown step keeps Relay open and T3's server running.
// Run: node scripts/mutant.mjs test/props/mutants/I-entry-12-teardown-hangs.mjs test/props/entry.invariants.test.ts
export default [{ file: "src/main.tsx", find: "await Promise.race([Promise.resolve(step()).then(() => true as const), late])", replace: "await Promise.resolve(step()).then(() => true as const)" }];
