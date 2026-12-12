// A limit that already reset is shown as still to come.
// Run: node scripts/mutant.mjs test/props/mutants/I-turns-23-past-reset-as-upcoming.mjs test/props/turns.invariants.test.ts
export default [{ file: "src/turns.ts", find: "item.failure.resetAt && Date.parse(item.failure.resetAt) > now\n", replace: "item.failure.resetAt\n" }];
